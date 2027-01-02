import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { planWithLlm, runMap, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { createReviewer, formatJudgeRowText, hasReadableJudgeText } from "../agent/src/review";
import { executionSpecFor, readJudged, saveJudged } from "../agent/src/researchSpec";
import { ingestRows, type IngestDeps } from "../agent/src/items/ingest";
import { ItemStore } from "../agent/src/items/itemStore";
import { createMemoryStore } from "../agent/src/memoryStore";
import { buildMissionFiles } from "../agent/src/workbook";
import { AGENT_REVIEW_ROW_CHARS } from "../src/lib/agentMission/constants";
import { billedUnits } from "../src/lib/agentMission/billableRows";
import { stagePriceInputs, type PricedPlan } from "../src/lib/agentMission/plan";
import { publicPlanOf } from "../src/lib/agentMission/overLimit";
import { priceMissionByCode } from "../src/lib/agentMission/price";

const catalog = loadTregCatalog();
const TOPIC = "الذكاء الاصطناعي";
const ON_TOPIC = (i: number) => `${TOPIC} في الصناعة ${i}`;

function fakePlannerModel(opts: {
  request: string;
  step: Record<string, unknown>;
  toolOptions: unknown[];
  fieldMapFor: (user: string) => Record<string, unknown>;
  prompts: string[][];
}): { model: PlannerModel; judgeCalls: number } {
  let judgeCalls = 0;
  return {
    model: (async ({ tool, user }) => {
      if (tool.name === "request_plan") {
        return { input: { decision: "plan", understanding_ar: opts.request, steps: [opts.step], assumptions_ar: [] }, costUsd: 0.001 };
      }
      if (tool.name === "tool_choice") {
        return { input: { options: opts.toolOptions }, costUsd: 0.001 };
      }
      if (tool.name === "field_map") {
        return { input: opts.fieldMapFor(String(user)), costUsd: 0.001 };
      }
      if (tool.name === "judge_sample") {
        judgeCalls += 1;
        const rowsPart = String(user).split("Rows:\n").at(-1) ?? "";
        const lines = rowsPart.split("\n").filter((s) => /^\d+\. /.test(s)).map((s) => s.replace(/^\d+\. /, ""));
        opts.prompts.push(lines);
        const matching_indices = lines.flatMap((line, i) => (line.includes(TOPIC) ? [i] : []));
        return { input: { matching_indices }, costUsd: 0.001 };
      }
      return null;
    }) as PlannerModel,
    get judgeCalls() {
      return judgeCalls;
    },
  };
}

type ReviewMode = "truth" | "absent" | "budget" | "no";

async function runIngest(stage: any, rows: unknown[], mode: ReviewMode = "truth", plan?: PricedPlan, raw = true) {
  const items = await ItemStore.open(createMemoryStore(), "msn_jst");
  const asked: Array<{ id: string; text: string }> = [];
  const reviewer: IngestDeps["reviewer"] = mode === "absent" ? undefined : {
    budgetUsd: 1,
    state: async () => ({ stop: mode === "budget" ? "budget" : null }) as never,
    review: async (input) => {
      asked.push(...input.rows);
      if (mode === "budget") return new Map();
      return new Map(input.rows.map((r) => [r.id, mode === "truth" && r.text.includes(TOPIC)]));
    },
  };
  const usedPlan: PricedPlan = plan ?? ({ summary_ar: "خطة.", stages: [stage], compiled: { by: "compiler" }, price: priceMissionByCode(stagePriceInputs([stage])) } as PricedPlan);
  await ingestRows({ items, plan: usedPlan, ...(reviewer ? { reviewer } : {}), addEvent: async () => undefined }, stage, rows, { raw, silent: true });
  const accepted = items.acceptedRows(stage.key).map((r) => String(r.id));
  const excluded = new Map(items.excludedItems(stage.key).map((x) => [x.id, x.reason]));
  const counts = items.counts(stage.key);
  const billed = billedUnits({ delivered: accepted.length, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as never).deliveredUnits;
  return { accepted, excluded, pending: counts.pending, billed, asked, askedIds: asked.map((r) => r.id), items };
}

const directStage = (overrides: Record<string, unknown> = {}, sampleRows: Array<Record<string, unknown>> = [], acceptedIds: string[] = ["a"]) => ({
  key: "posts",
  title_ar: "المنشورات",
  parent_key: null,
  planned_rows: 10,
  expected_rows: 10,
  endpoint_id: "scrapecreators.reddit.search.posts",
  measured_cost_per_row_usd: 0.01,
  deliver: true,
  yield_share: 1,
  review_share: 0,
  columns: ["id", "text", "x_details", "x_company", "username"].map((key) => ({ key, title_ar: key })),
  sample_rows: sampleRows,
  relevance: { judge: "model" as const, text_columns: ["text"], subject_ar: TOPIC, terms: [TOPIC], review: true, accepted_ids: acceptedIds },
  filters: [],
  ...overrides,
});

describe("DT-20270102-judge-sees-text", () => {
  it("T1: unmapped title + extra description keeps cheap job source at planning and delivers all 10 at execution", async () => {
    const prompts: string[][] = [];
    const probeCalls: string[] = [];
    const pages = new Map<string, unknown>();
    const byId = new Map<string, unknown>();
    const step = {
      key: "jobs", platform: "companies", capability: "companies.jobs.search", title_ar: "الوظائف",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر وظائف عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "blitzapi.jobs.search", params: { job: { title: "AI" }, max_results: 10 }, params_json: '{"job":{"title":"AI"},"max_results":10}', cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "predictleads.jobs.discover", params: { title: "AI", limit: 10 }, params_json: '{"title":"AI","limit":10}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: (user) => user.includes("blitzapi.jobs.search")
        ? { fields: { id: ["id"], link: ["url"] }, extra: [{ key: "job_title", title_ar: "الوظيفة", path: ["attributes", "role_label"] }, { key: "job_description", title_ar: "الوصف", path: ["attributes", "details"] }] }
        : { fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] },
      prompts,
    });
    const probe = async (id: string) => {
      const call_id = `c_${probeCalls.push(id)}`;
      const isSecond = id === "predictleads.jobs.discover";
      const rows = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `p${i}`, url: `https://example.org/p${i}`, text: ON_TOPIC(i) }
        : { id: `j${i}`, url: `https://example.org/j${i}`, attributes: { role_label: `مهندس ${i}`, details: ON_TOPIC(i) } });
      const page = isSecond ? { data: rows } : { results: rows };
      pages.set(call_id, page);
      byId.set(id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: isSecond ? 0.01 : 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر وظائف عن ${TOPIC}`, words: [`عشر وظائف عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    expect(probeCalls).toEqual(["blitzapi.jobs.search", "predictleads.jobs.discover"]);
    const stage = res.plan.stages[0];
    expect(stage.endpoint_id).toBe("blitzapi.jobs.search");
    expect(stage.sample_examined).toBe(10);
    expect(stage.sample_matching).toBe(10);
    expect(prompts[0]).toHaveLength(10);
    expect(prompts[0]![0]).toContain(TOPIC);

    const mapped = runMap(stage.engine.map_code, byId.get(stage.endpoint_id));
    const delivery = await runIngest(stage, mapped, "truth", res.plan);
    expect(delivery.billed).toBe(10);
    expect(delivery.excluded.size).toBe(0);
    expect(delivery.askedIds).toEqual(["j0", "j1", "j2", "j3", "j4", "j5", "j6", "j7", "j8", "j9"]);
  });

  it("T2: thin mapped text (< 60 chars) appends extra job description and clips at 500 chars", async () => {
    const prompts: string[][] = [];
    const probeCalls: string[] = [];
    const pages = new Map<string, unknown>();
    const longDesc = `${ON_TOPIC(0)} ${"تفصيل ".repeat(120)}`;
    const step = {
      key: "jobs", platform: "companies", capability: "companies.jobs.search", title_ar: "الوظائف",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر وظائف عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "blitzapi.jobs.search", params: { job: { title: "AI" }, max_results: 10 }, params_json: '{"job":{"title":"AI"},"max_results":10}', cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "predictleads.jobs.discover", params: { title: "AI", limit: 10 }, params_json: '{"title":"AI","limit":10}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: (user) => user.includes("blitzapi.jobs.search")
        ? { fields: { id: ["id"], text: ["company_label"], link: ["url"] }, extra: [{ key: "job_description", title_ar: "الوصف", path: ["attributes", "details"] }] }
        : { fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] },
      prompts,
    });
    const probe = async (id: string) => {
      const call_id = `c_${probeCalls.push(id)}`;
      const isSecond = id === "predictleads.jobs.discover";
      const rows = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `p${i}`, url: `https://example.org/p${i}`, text: ON_TOPIC(i) }
        : { id: `j${i}`, url: `https://example.org/j${i}`, company_label: "شركة", attributes: { details: longDesc } });
      const page = isSecond ? { data: rows } : { results: rows };
      pages.set(call_id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: isSecond ? 0.01 : 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر وظائف عن ${TOPIC}`, words: [`عشر وظائف عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    expect(probeCalls).toEqual(["blitzapi.jobs.search", "predictleads.jobs.discover"]);
    expect(res.plan.stages[0].endpoint_id).toBe("blitzapi.jobs.search");
    expect(res.plan.stages[0].sample_examined).toBe(10);
    expect(res.plan.stages[0].sample_matching).toBe(10);
    expect(prompts[0]![0]).toMatch(/^شركة — /);
    expect(prompts[0]![0]).toContain(TOPIC);
    expect(prompts[0]![0]!.length).toBe(AGENT_REVIEW_ROW_CHARS + 1);
    expect(prompts[0]![0]!.endsWith("…")).toBe(true);
  });

  it("T3: execution spec.text_columns parity across empty, thin, rich, and allowFallback=false", () => {
    const emptyTextRow = { id: "1", text: "", x_job_description: ON_TOPIC(1) };
    const thinTextRow = { id: "2", text: "شركة", x_job_description: ON_TOPIC(2) };
    const richTextRow = { id: "3", text: "منشور طويل يحتوي على تفاصيل كاملة حول الموضوع المطلوب في البحث العلمي الحديث", x_job_description: "نص إضافي" };

    expect(formatJudgeRowText(emptyTextRow, ["text"])).toBe(ON_TOPIC(1));
    expect(formatJudgeRowText(thinTextRow, ["text"])).toBe(`شركة — ${ON_TOPIC(2)}`);
    expect(formatJudgeRowText(richTextRow, ["text"])).toBe(richTextRow.text);
    expect(formatJudgeRowText(emptyTextRow, ["text"], { allowFallback: false })).toBe("");
    expect(formatJudgeRowText(thinTextRow, ["text"], { allowFallback: false })).toBe("شركة");
  });

  it("T4a: when first source has only unreadable rows and second replaces it, stored counts are second's own (10 and 10)", async () => {
    const prompts: string[][] = [];
    const probeCalls: string[] = [];
    const pages = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "crawl4ai.reddit.search.posts", params: { query: "ذكاء اصطناعي", sort: "new" }, params_json: '{"query":"ذكاء اصطناعي","sort":"new"}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: () => ({ fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] }),
      prompts,
    });
    const probe = async (id: string) => {
      const call_id = `c_${probeCalls.push(id)}`;
      const isSecond = id === "crawl4ai.reddit.search.posts";
      const posts = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `b${i}`, url: `https://reddit.com/b${i}`, created_utc: 1785167578 + i, score: i + 1, text: ON_TOPIC(i) }
        : { id: `a${i}`, url: `https://reddit.com/a${i}`, created_utc: 1785167578 + i, score: i + 1 });
      const page = { success: true, posts, after: null };
      pages.set(call_id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    expect(probeCalls).toEqual(["scrapecreators.reddit.search.posts", "crawl4ai.reddit.search.posts"]);
    expect(res.plan.stages[0].endpoint_id).toBe("crawl4ai.reddit.search.posts");
    expect(res.plan.stages[0].sample_examined).toBe(10);
    expect(res.plan.stages[0].sample_matching).toBe(10);
    expect(fake.judgeCalls).toBe(2);
  });

  it.each(["standard_text", "extra_only"] as const)("T4b (%s): mixed 7/10 batch keeps sample_examined=10, sample_matching=7, yield_share=0.7, and exact price", async (mode) => {
    const prompts: string[][] = [];
    const pages = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: () => mode === "standard_text"
        ? { fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] }
        : { fields: { id: ["id"], link: ["url"] }, extra: [{ key: "details", title_ar: "التفاصيل", path: ["attributes", "details"] }] },
      prompts,
    });
    const probe = async () => {
      const call_id = "c_1";
      const posts = Array.from({ length: 10 }, (_, i) => {
        const base = { id: `m${i}`, url: `https://reddit.com/m${i}`, created_utc: 1785167578 + i, score: i + 1 };
        if ([0, 4, 8].includes(i)) return base;
        return mode === "standard_text" ? { ...base, text: ON_TOPIC(i) } : { ...base, attributes: { details: ON_TOPIC(i) } };
      });
      pages.set(call_id, { success: true, posts, after: null });
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(prompts[0]).toHaveLength(10);
    expect(stage.sample_examined).toBe(10);
    expect(stage.sample_matching).toBe(7);
    expect(stage.yield_share).toBeCloseTo(0.7, 5);
    expect(res.plan.price).toEqual(priceMissionByCode(stagePriceInputs(res.plan.stages)));
  });

  it.each([
    { name: "long post >= 60 ignores extra", row: { text: "هذا منشور طويل ومتكامل عن الاقتصاد الرقمي والتقنية الحديثة في المنطقة العربية", x_extra: "ملحق" }, keys: undefined, opts: undefined, want: "هذا منشور طويل ومتكامل عن الاقتصاد الرقمي والتقنية الحديثة في المنطقة العربية" },
    { name: "short post < 60 with no extra (planning)", row: { text: "منشور قصير عن السفر", author: "أحمد", username: "ahmed" }, keys: undefined, opts: undefined, want: "منشور قصير عن السفر" },
    { name: "short post < 60 with no extra (execution)", row: { text: "منشور قصير عن السفر", author: "أحمد", username: "ahmed" }, keys: ["text"], opts: undefined, want: "منشور قصير عن السفر" },
    { name: "news title + text", row: { title: "عنوان الخبر", text: "تفاصيل الخبر الكاملة عن موضوع مهم للغاية في الاقتصاد العالمي" }, keys: undefined, opts: undefined, want: "عنوان الخبر — تفاصيل الخبر الكاملة عن موضوع مهم للغاية في الاقتصاد العالمي" },
    { name: "author/username trap with short text", row: { text: "خبر", author: "كاتب مشهور", username: "writer_one" }, keys: ["text"], opts: undefined, want: "خبر" },
    { name: "allowFallback=false keeps primary only", row: { text: "قصير", x_details: ON_TOPIC(1) }, keys: ["text"], opts: { allowFallback: false }, want: "قصير" },
    { name: "multi-extra long first clips at 500 chars", row: { text: "", x_first: "أ".repeat(510), x_second: ON_TOPIC(1) }, keys: ["text"], opts: undefined, want: `${"أ".repeat(AGENT_REVIEW_ROW_CHARS)}…` },
  ])("T5 counter-case: $name", ({ row, keys, opts, want }) => {
    expect(formatJudgeRowText(row, keys, opts)).toBe(want);
  });

  it.each([
    ["empty", "", false],
    ["spaces", "   \n\t ", false],
    ["url only", "https://example.com/a/b?c=1", false],
    ["mention only", "@some_account_name", false],
    ["iso date", "2027-01-02T12:00:00Z", false],
    ["digits only", "1234567890", false],
    ["readable text", "منشور قصير", true],
  ] as const)("T5 hasReadableJudgeText(%s)", (_label, input, expected) => {
    expect(hasReadableJudgeText(input)).toBe(expected);
  });

  it("T5b: text_required (writtenOnly) keeps allowFallback=false and leaves star-only rows no_text", async () => {
    const stage = directStage({ text_required: true, sample_rows: [{ id: "s1", text: "", title: "مكان س", x_details: ON_TOPIC(1) }] }, [], ["s1"]);
    const rows = [
      { id: "s1", text: "", title: "مكان س", x_details: ON_TOPIC(1) },
      { id: "s2", text: `مكان رائع ${ON_TOPIC(2)}`, title: "مكان س", x_details: "ملحق" },
    ];
    const res = await runIngest(stage, rows, "truth");
    expect(res.accepted).toEqual(["s2"]);
    expect(res.excluded.get("s1")).toBe("no_text");
    expect(res.asked).toEqual([{ id: "s2", text: `مكان رائع ${ON_TOPIC(2)}` }]);
    expect(res.billed).toBe(1);
  });

  it("T6: whole-path extra-only delivery + direct ingestRows with forced accepted_ids", async () => {
    const pages = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: () => ({ fields: { id: ["id"], link: ["url"] }, extra: [{ key: "details", title_ar: "التفاصيل", path: ["attributes", "details"] }] }),
      prompts: [],
    });
    const probe = async () => {
      const posts = Array.from({ length: 10 }, (_, i) => i < 6
        ? { id: `a${i}`, url: `https://reddit.com/a${i}`, attributes: { details: ON_TOPIC(i) } }
        : { id: `u${i}`, url: `https://reddit.com/u${i}` });
      const page = { success: true, posts, after: null };
      pages.set("c_1", page);
      return { ok: true, call_id: "c_1", http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: "c_1" };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(stage.relevance.accepted_ids).toEqual(["a0", "a1", "a2", "a3", "a4", "a5"]);
    expect(stage.sample_rows.map((r: any) => r.id)).toEqual(["a0", "a1", "a2"]);
    expect(stage.sample_rows[0].x_details).toBe(ON_TOPIC(0));

    const mapped = [...runMap(stage.engine.map_code, pages.get("c_1")), { id: "another", link: "https://reddit.com/another" }];
    const dTruth = await runIngest(stage, mapped, "truth", res.plan);
    expect(dTruth.accepted).toEqual(["a0", "a1", "a2", "a3", "a4", "a5"]);
    expect(dTruth.billed).toBe(6);
    expect(dTruth.askedIds).toEqual(["a0", "a1", "a2", "a3", "a4", "a5"]);
    for (const badId of ["u6", "u7", "u8", "u9", "another"]) {
      expect(dTruth.excluded.get(badId)).toBe("no_text");
    }

    // Direct ingestRows without planning: forced accepted_ids with extra-only rows always require a current yes
    const forcedStage = directStage({}, [{ id: "d0", text: "", x_details: ON_TOPIC(0) }], ["d0", "d1", "d2"]);
    const forcedRows = [
      { id: "d0", text: "", x_details: ON_TOPIC(0) },
      { id: "d1", text: "", x_details: ON_TOPIC(1) },
      { id: "d2", text: "", x_details: ON_TOPIC(2) },
    ];
    const forcedTruth = await runIngest(forcedStage, forcedRows, "truth");
    expect(forcedTruth.askedIds).toEqual(["d0", "d1", "d2"]);
    expect(forcedTruth.accepted).toEqual(["d0", "d1", "d2"]);
    expect(forcedTruth.billed).toBe(3);

    const forcedNo = await runIngest(forcedStage, forcedRows, "no");
    expect(forcedNo.askedIds).toEqual(["d0", "d1", "d2"]);
    expect(forcedNo.accepted).toEqual([]);
    expect(forcedNo.billed).toBe(0);
    expect(forcedNo.excluded.get("d0")).toBe("review_no");
    expect(forcedNo.excluded.get("d1")).toBe("review_no");
    expect(forcedNo.excluded.get("d2")).toBe("review_no");

    const forcedBudget = await runIngest(forcedStage, forcedRows, "budget");
    expect(forcedBudget.askedIds).toEqual(["d0", "d1", "d2"]);
    expect(forcedBudget.accepted).toEqual([]);
    expect(forcedBudget.billed).toBe(0);
    expect(forcedBudget.pending).toBe(3);
  });

  it.each([
    ["saved sample id", "a", true],
    ["non-sample accepted id", "b", false],
  ] as const)("T7 (%s): planning-accepted ID re-read with only unrelated x_company never reuses planning yes", async (_label, id, inSample) => {
    const sampleRows = inSample ? [{ id, text: ON_TOPIC(1), x_company: "شركة أخرى" }] : [];
    const stage = directStage({}, sampleRows, ["a", "b"]);
    const incoming = [{ id, text: "", x_company: "شركة أخرى" }];

    const absent = await runIngest(stage, incoming, "absent");
    expect(absent.accepted).toEqual([]);
    expect(absent.billed).toBe(0);
    expect(absent.excluded.get(id)).toBe("not_reviewed");
    expect(absent.pending).toBe(0);

    const budget = await runIngest(stage, incoming, "budget");
    expect(budget.accepted).toEqual([]);
    expect(budget.billed).toBe(0);
    expect(budget.excluded.size).toBe(0);
    expect(budget.pending).toBe(1);
    expect(budget.askedIds).toEqual([id]);

    const rejected = await runIngest(stage, incoming, "no");
    expect(rejected.accepted).toEqual([]);
    expect(rejected.billed).toBe(0);
    expect(rejected.excluded.get(id)).toBe("review_no");
    expect(rejected.askedIds).toEqual([id]);
  });

  it("T7a (real createReviewer + saved verdict): promoted row with saved yes and budget 0 makes 0 calls, accepts 0, bills 0, leaves 1 pending", async () => {
    const mission = { id: "msn_t7a", request_text: TOPIC, answer_text: null };
    const store = createMemoryStore();
    const spec = await executionSpecFor(store, mission, null);
    await saveJudged(store, mission.id, spec.sig, new Map([["a", true]]));
    const known = await readJudged(store, mission.id, spec.sig);
    expect(known.get("a")).toBe(true);
    let calls = 0;
    const reviewer = createReviewer({ store, missionId: mission.id, spec, requestText: TOPIC, known, budgetUsd: 0, call: async () => { calls++; return null; } });
    const stage = directStage({}, [{ id: "a", text: ON_TOPIC(1) }], ["a"]);
    const items = await ItemStore.open(store, mission.id);
    await ingestRows({ items, plan: { stages: [stage], compiled: { by: "compiler" } } as any, reviewer, addEvent: async () => {} }, stage as any, [{ id: "a", text: "", x_company: "شركة أخرى" }], { raw: true, silent: true });
    const accepted = items.acceptedRows(stage.key).length;
    const billed = billedUnits({ delivered: accepted, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as any).deliveredUnits;
    expect(calls).toBe(0);
    expect(accepted).toBe(0);
    expect(billed).toBe(0);
    expect(items.counts(stage.key).pending).toBe(1);
  });

  it("T7b (real createReviewer + saved verdict): promoted row with saved yes, budget, and a no verdict makes 1 call and excludes review_no", async () => {
    const mission = { id: "msn_t7b", request_text: TOPIC, answer_text: null };
    const store = createMemoryStore();
    const spec = await executionSpecFor(store, mission, null);
    await saveJudged(store, mission.id, spec.sig, new Map([["a", true]]));
    const known = await readJudged(store, mission.id, spec.sig);
    let calls = 0;
    const reviewer = createReviewer({
      store,
      missionId: mission.id,
      spec,
      requestText: TOPIC,
      known,
      budgetUsd: 1,
      call: async () => {
        calls++;
        return { text: "[0]", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
      },
    });
    const stage = directStage({}, [{ id: "a", text: ON_TOPIC(1) }], ["a"]);
    const items = await ItemStore.open(store, mission.id);
    await ingestRows({ items, plan: { stages: [stage], compiled: { by: "compiler" } } as any, reviewer, addEvent: async () => {} }, stage as any, [{ id: "a", text: "", x_company: "شركة أخرى" }], { raw: true, silent: true });
    const accepted = items.acceptedRows(stage.key).length;
    const billed = billedUnits({ delivered: accepted, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as any).deliveredUnits;
    expect(calls).toBe(1);
    expect(accepted).toBe(0);
    expect(billed).toBe(0);
    expect(items.excludedItems(stage.key).map((x) => [x.id, x.reason])).toEqual([["a", "review_no"]]);
  });

  it("T7c (counter-case, real createReviewer + saved verdict): ordinary row with standard text needing review reuses saved yes with 0 calls", async () => {
    const mission = { id: "msn_t7c", request_text: TOPIC, answer_text: null };
    const store = createMemoryStore();
    const spec = await executionSpecFor(store, mission, null);
    await saveJudged(store, mission.id, spec.sig, new Map([["a", true]]));
    const known = await readJudged(store, mission.id, spec.sig);
    let calls = 0;
    const reviewer = createReviewer({ store, missionId: mission.id, spec, requestText: TOPIC, known, budgetUsd: 0, call: async () => { calls++; return null; } });
    const stage = directStage({}, [], []);
    const items = await ItemStore.open(store, mission.id);
    await ingestRows({ items, plan: { stages: [stage], compiled: { by: "compiler" } } as any, reviewer, addEvent: async () => {} }, stage as any, [{ id: "a", text: ON_TOPIC(1) }], { raw: true, silent: true });
    const accepted = items.acceptedRows(stage.key).length;
    const billed = billedUnits({ delivered: accepted, unbilledTotal: 0, unbilledInGroup: 0, stageCounts: null } as any).deliveredUnits;
    expect(calls).toBe(0);
    expect(accepted).toBe(1);
    expect(billed).toBe(1);
    expect(items.counts(stage.key).pending).toBe(0);
  });

  it("T8: identical extra-only card sample is asked (yes accepts and bills 1, no gives review_no and bills 0); other three cases stay", async () => {
    const sample = { id: "a", text: "", x_details: ON_TOPIC(1) };

    const identicalYes = await runIngest(directStage({}, [sample], ["a"]), [sample], "truth");
    expect(identicalYes.askedIds).toEqual(["a"]);
    expect(identicalYes.accepted).toEqual(["a"]);
    expect(identicalYes.billed).toBe(1);

    const identicalNo = await runIngest(directStage({}, [sample], ["a"]), [sample], "no");
    expect(identicalNo.askedIds).toEqual(["a"]);
    expect(identicalNo.accepted).toEqual([]);
    expect(identicalNo.billed).toBe(0);
    expect(identicalNo.excluded.get("a")).toBe("review_no");

    const changed = await runIngest(directStage({}, [sample], ["a"]), [{ id: "a", text: "", x_details: "كرة القدم" }], "no");
    expect(changed.askedIds).toEqual(["a"]);
    expect(changed.accepted).toEqual([]);
    expect(changed.billed).toBe(0);
    expect(changed.excluded.get("a")).toBe("review_no");

    const notAcceptedAtPlanning = await runIngest(directStage({}, [sample], []), [sample], "no");
    expect(notAcceptedAtPlanning.askedIds).toEqual(["a"]);
    expect(notAcceptedAtPlanning.accepted).toEqual([]);
    expect(notAcceptedAtPlanning.billed).toBe(0);
    expect(notAcceptedAtPlanning.excluded.get("a")).toBe("review_no");

    const sampleHadStandardText = await runIngest(
      directStage({}, [{ id: "a", text: ON_TOPIC(1), x_details: ON_TOPIC(1) }], ["a"]),
      [sample],
      "no",
    );
    expect(sampleHadStandardText.askedIds).toEqual(["a"]);
    expect(sampleHadStandardText.accepted).toEqual([]);
    expect(sampleHadStandardText.billed).toBe(0);
  });

  it("T9 (R2 counter-case): short standard text + changed extra column matches main for absent, budget stop, and card sample", async () => {
    const prev = { id: "a", text: "شركة", x_details: ON_TOPIC(1) };
    const changed = { id: "a", text: "شركة", x_details: "كرة القدم" };

    const absent = await runIngest(directStage({}, [], ["a"]), [changed], "absent");
    expect(absent.accepted).toEqual(["a"]);
    expect(absent.billed).toBe(1);
    expect(absent.askedIds).toEqual([]);

    const budget = await runIngest(directStage({}, [], ["a"]), [changed], "budget");
    expect(budget.accepted).toEqual(["a"]);
    expect(budget.billed).toBe(1);
    expect(budget.askedIds).toEqual(["a"]);

    const cardSample = await runIngest(directStage({}, [prev], ["a"]), [changed], "no");
    expect(cardSample.accepted).toEqual(["a"]);
    expect(cardSample.billed).toBe(1);
    expect(cardSample.askedIds).toEqual([]);
  });

  it("T10 (R3): company / non-model stage sends only spec.text_columns to reviewer and never promotes no_text", async () => {
    const companyStage = directStage({
      relevance: { entity: true, text_columns: ["text"], subject_ar: "شركات تقنية", terms: ["تقنية"], review: true },
    });
    const rows = [
      { id: "c1", text: "المركز", x_details: `شركة برمجيات ${ON_TOPIC(1)}`, x_place: "القاهرة" },
      { id: "c2", text: "", x_details: `شركة برمجيات ${ON_TOPIC(2)}` },
    ];
    const res = await runIngest(companyStage, rows, "truth", undefined, false);
    expect(res.asked).toEqual([{ id: "c1", text: "المركز" }]);
    expect(res.excluded.get("c2")).toBe("no_text");
    expect(res.accepted).toEqual([]);
    expect(res.billed).toBe(0);
  });

  it("T11 (R4): x_author and x_username never reach judge text", () => {
    expect(formatJudgeRowText({ id: "xx", text: "", x_author: "أحمد محمد", x_username: "ahmed_user", x_details: ON_TOPIC(1) })).toBe(ON_TOPIC(1));
    const metaOnly = formatJudgeRowText({ id: "xx", text: "", x_author: "أحمد محمد", x_username: "ahmed_user" });
    expect(metaOnly).toBe("");
    expect(hasReadableJudgeText(metaOnly)).toBe(false);
  });

  it("T12: two sources with different extra columns (A has text only no match, B has x_details only) keep x_details and deliver all 10", async () => {
    const pages = new Map<string, unknown>();
    const byId = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "crawl4ai.reddit.search.posts", params: { query: "ذكاء اصطناعي", sort: "new" }, params_json: '{"query":"ذكاء اصطناعي","sort":"new"}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: (user) => user.includes("scrapecreators.reddit.search.posts")
        ? { fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] }
        : { fields: { id: ["id"], link: ["url"] }, extra: [{ key: "details", title_ar: "التفاصيل", path: ["attributes", "details"] }] },
      prompts: [],
    });
    const probe = async (id: string) => {
      const isSecond = id === "crawl4ai.reddit.search.posts";
      const call_id = isSecond ? "c_2" : "c_1";
      const posts = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `b${i}`, url: `https://reddit.com/b${i}`, attributes: { details: ON_TOPIC(i) } }
        : { id: `a${i}`, url: `https://reddit.com/a${i}`, text: `كرة القدم ${i}` });
      const page = { success: true, posts, after: null };
      pages.set(call_id, page);
      byId.set(id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(stage.endpoint_id).toBe("crawl4ai.reddit.search.posts");
    expect(stage.columns.some((c: any) => c.key === "x_details")).toBe(true);
    expect(stage.sample_rows[0]?.x_details).toBe(ON_TOPIC(0));

    const mapped = runMap(stage.engine.map_code, byId.get(stage.endpoint_id));
    const delivery = await runIngest(stage, mapped, "truth", res.plan);
    expect(delivery.accepted).toHaveLength(10);
    expect(delivery.billed).toBe(10);
    expect(delivery.excluded.size).toBe(0);
    expect(delivery.askedIds).toEqual(["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"]);
  });

  it("T13: a replaced source keeps held columns and their required flag while appending missing columns", async () => {
    const pages = new Map<string, unknown>();
    const byId = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC], fields_wanted: ["اسم الكاتب"],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "crawl4ai.reddit.search.posts", params: { query: "ذكاء اصطناعي", sort: "new" }, params_json: '{"query":"ذكاء اصطناعي","sort":"new"}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: (user) => user.includes("scrapecreators.reddit.search.posts")
        ? { fields: { id: ["id"], text: ["text"], link: ["url"], author: ["who"] }, extra: [], required_columns: ["author"] }
        : { fields: { id: ["id"], link: ["url"], text: ["text"], author: ["who"] }, extra: [{ key: "details", title_ar: "التفاصيل", path: ["attributes", "details"] }] },
      prompts: [],
    });
    const probe = async (id: string) => {
      const isSecond = id === "crawl4ai.reddit.search.posts";
      const call_id = isSecond ? "c_2" : "c_1";
      const posts = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `b${i}`, url: `https://reddit.com/b${i}`, text: ON_TOPIC(i), who: `كاتب ${i}`, attributes: { details: ON_TOPIC(i) } }
        : { id: `a${i}`, url: `https://reddit.com/a${i}`, text: `كرة القدم ${i}`, who: `ناشر ${i}` });
      const page = { success: true, posts, after: null };
      pages.set(call_id, page);
      byId.set(id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );

    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(stage.endpoint_id).toBe("crawl4ai.reddit.search.posts");
    expect(stage.columns.find((c: any) => c.key === "author")?.required).toBe(true);
    expect(stage.columns.some((c: any) => c.key === "x_details")).toBe(true);
    const mapped = (runMap(stage.engine.map_code, byId.get(stage.endpoint_id)) as any[]).map((r, i) => i >= 5 ? { ...r, author: "" } : r);
    const d = await runIngest(stage, mapped, "truth", res.plan);
    expect(d.accepted).toHaveLength(5);
    expect(d.billed).toBe(5);
    for (let i = 5; i < 10; i++) expect(d.excluded.get(`b${i}`)).toBe("missing_core");
  });

  it("Array (web highlights): ten web articles whose topic is only in array mapped to text give a plan with 10 matches", async () => {
    const prompts: string[][] = [];
    const pages = new Map<string, unknown>();
    const request = `عشر مقالات عن ${TOPIC}`;
    const step = { key: "articles", platform: "web", capability: "web.search", title_ar: "مقالات", topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC], period: null, count: { total: 10, per_parent: null, all: false } };
    const params = { query: TOPIC, count: 10, extraction: { extraction_mode: "highlights" } };
    const fake = fakePlannerModel({
      request,
      step,
      toolOptions: [{ endpoint_id: "you.web.search.highlights", params, params_json: JSON.stringify(params), cursor_input: null, parent_input: null, more_params: [] }],
      fieldMapFor: () => ({ fields: { id: ["url"], link: ["url"], title: ["title"], text: ["contents", "highlights"] }, extra: [] }),
      prompts,
    });
    const probe = async () => {
      const call_id = "c_1";
      const web = Array.from({ length: 10 }, (_, i) => ({ url: `https://example.org/article/${i}`, title: `تقرير الصناعة ${i}`, description: "تقرير", contents: { highlights: [ON_TOPIC(i), "تفاصيل"] } }));
      pages.set(call_id, { results: { web }, metadata: {} });
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };
    const r: any = await planWithLlm({ request, words: [request], scoutAllowed: false } as any, { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id) } as any);
    expect(r.kind).toBe("plan");
    const st = r.plan.stages[0];
    expect(st.sample_matching).toBe(10);
  });

  it("Array (mixed 7/10): array batch keeps sample_examined=10, sample_matching=7, yield_share=0.7, and exact price", async () => {
    const prompts: string[][] = [];
    const pages = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: () => ({ fields: { id: ["id"], text: ["text"], link: ["url"] }, extra: [] }),
      prompts,
    });
    const probe = async () => {
      const call_id = "c_1";
      const posts = Array.from({ length: 10 }, (_, i) => {
        const base = { id: `m${i}`, url: `https://reddit.com/m${i}`, created_utc: 1785167578 + i, score: i + 1 };
        if ([0, 4, 8].includes(i)) return base;
        return { ...base, text: [ON_TOPIC(i), "تفاصيل"] };
      });
      pages.set(call_id, { success: true, posts, after: null });
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };
    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );
    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(prompts[0]).toHaveLength(10);
    expect(stage.sample_examined).toBe(10);
    expect(stage.sample_matching).toBe(7);
    expect(stage.yield_share).toBeCloseTo(0.7, 5);
    expect(res.plan.price).toEqual(priceMissionByCode(stagePriceInputs(res.plan.stages)));
  });

  it("Array (delivery): array body reaches reviewer as on main and bills 1", async () => {
    const d = await runIngest(directStage({}, [], []), [{ id: "a", text: [ON_TOPIC(1), "تفاصيل"] }]);
    expect(d.asked).toEqual([{ id: "a", text: `${ON_TOPIC(1)},تفاصيل` }]);
    expect(d.billed).toBe(1);
  });

  it("Array (non-model): company / non-model stage sends comma-joined array text to reviewer", async () => {
    const st = directStage({ relevance: { entity: true, text_columns: ["text"], subject_ar: "شركات تقنية", terms: ["تقنية"], review: true } });
    const d = await runIngest(st, [{ id: "c1", text: ["المركز", "الوطني"], x_details: TOPIC }], "truth", undefined, false);
    expect(d.asked[0]?.text).toBe("المركز,الوطني");
  });

  async function runReplacementExtraHeadings(extra: Array<{ key: string; title_ar: string; path: string[] }>) {
    const pages = new Map<string, unknown>();
    const byId = new Map<string, unknown>();
    const step = {
      key: "posts", platform: "reddit", capability: "reddit.search.posts", title_ar: "المنشورات",
      topic: TOPIC, source: null, parent: null, deliver: true, search_terms: [TOPIC], fields_wanted: ["اسم الكاتب"],
      period: null, count: { total: 10, per_parent: null, all: false },
    };
    const fake = fakePlannerModel({
      request: `عشر منشورات عن ${TOPIC}`,
      step,
      toolOptions: [
        { endpoint_id: "scrapecreators.reddit.search.posts", params: { query: TOPIC, sort: "relevance" }, params_json: `{"query":"${TOPIC}","sort":"relevance"}`, cursor_input: null, parent_input: null, more_params: [] },
        { endpoint_id: "crawl4ai.reddit.search.posts", params: { query: "ذكاء اصطناعي", sort: "new" }, params_json: '{"query":"ذكاء اصطناعي","sort":"new"}', cursor_input: null, parent_input: null, more_params: [] },
      ],
      fieldMapFor: (user) => user.includes("scrapecreators.reddit.search.posts")
        ? { fields: { id: ["id"], text: ["text"], link: ["url"], author: ["who"] }, extra: [], required_columns: ["author"] }
        : { fields: { id: ["id"], link: ["url"], text: ["text"], author: ["who"] }, extra },
      prompts: [],
    });
    const probe = async (id: string) => {
      const isSecond = id === "crawl4ai.reddit.search.posts";
      const call_id = isSecond ? "c_2" : "c_1";
      const posts = Array.from({ length: 10 }, (_, i) => isSecond
        ? { id: `b${i}`, url: `https://reddit.com/b${i}`, text: ON_TOPIC(i), who: `كاتب ${i}`, attributes: { details: `تفصيل مستقل ${i}`, second: `ملاحظة أخرى ${i}` } }
        : { id: `a${i}`, url: `https://reddit.com/a${i}`, text: `كرة القدم ${i}`, who: `ناشر ${i}` });
      const page = { success: true, posts, after: null };
      pages.set(call_id, page);
      byId.set(id, page);
      return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, charge_usd: 0.001, shape: null, first_rows: [], warnings: [], saved: call_id };
    };

    const res: any = await planWithLlm(
      { request: `عشر منشورات عن ${TOPIC}`, words: [`عشر منشورات عن ${TOPIC}`], scoutAllowed: false } as any,
      { model: fake.model, probe, catalog, today: "2027-01-02", access: null, readPage: async (id: string) => pages.get(id), log: () => undefined } as any,
    );
    expect(res.kind).toBe("plan");
    const stage = res.plan.stages[0];
    expect(stage.endpoint_id).toBe("crawl4ai.reddit.search.posts");
    expect(stage.columns.find((c: any) => c.key === "author")?.required).toBe(true);

    const mapped = runMap(stage.engine.map_code, byId.get(stage.endpoint_id)) as any[];
    const d = await runIngest(stage, mapped, "truth", res.plan);
    expect(d.accepted).toHaveLength(10);
    const card = publicPlanOf(res.plan);
    const file = await buildMissionFiles(res.plan, { posts: d.items.acceptedRows("posts") });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.xlsx as any);
    const xlsxValues = book.worksheets.flatMap((ws) => ws.getSheetValues().flat().filter(Boolean).map((v) => String(v)));
    return { card, file, xlsxValues };
  }

  it.each([
    { label: "a: endpoint id heading", title: "تفاصيل crawl4ai.reddit.search.posts", forbidden: "crawl4ai.reddit.search.posts", expected: "تفاصيل إضافية ٢", safe: false },
    { label: "b: Arabic provider name heading", title: "نتيجة تريج", forbidden: "تريج", expected: "تفاصيل إضافية ٢", safe: false },
    { label: "c: safe heading", title: "التفاصيل العامة", forbidden: null, expected: "التفاصيل العامة", safe: true },
  ])("T14 ($label) + d: replacement source extra heading checked on card, XLSX, and CSV while keeping both column values", async ({ title, forbidden, expected }) => {
    const { card, file, xlsxValues } = await runReplacementExtraHeadings([
      { key: "details", title_ar: title, path: ["attributes", "details"] },
      { key: "second", title_ar: "تفاصيل إضافية ١", path: ["attributes", "second"] },
    ]);

    const cardCols = card.stages[0].columns;
    const cardHeading = cardCols.find((c: any) => c.key === "x_details")?.title_ar;
    const cardSecond = cardCols.find((c: any) => c.key === "x_second")?.title_ar;
    expect(cardHeading).toBe(expected);
    expect(cardSecond).toBe("تفاصيل إضافية ١");
    expect(xlsxValues).toContain(expected);
    expect(xlsxValues).toContain("تفاصيل إضافية ١");
    expect(file.csv).toContain(expected);
    expect(file.csv).toContain("تفاصيل إضافية ١");

    if (forbidden) {
      expect(JSON.stringify(card)).not.toContain(forbidden);
      expect(JSON.stringify(card)).not.toContain(title);
      expect(xlsxValues.join("\n")).not.toContain(forbidden);
      expect(xlsxValues.join("\n")).not.toContain(title);
      expect(file.csv).not.toContain(forbidden);
      expect(file.csv).not.toContain(title);
    }

    // d: both extra columns keep their values on card, reopened XLSX, and CSV
    expect((card.stages[0].sample_rows[0] as any).x_details).toBe("تفصيل مستقل 0");
    expect((card.stages[0].sample_rows[0] as any).x_second).toBe("ملاحظة أخرى 0");
    expect(xlsxValues).toContain("تفصيل مستقل 0");
    expect(xlsxValues).toContain("ملاحظة أخرى 0");
    expect(file.csv).toContain("تفصيل مستقل 0");
    expect(file.csv).toContain("ملاحظة أخرى 0");
  });

  it("T14 (e): two unsafe headings in one replacement source get two different replacement names and both columns are kept", async () => {
    const { card, file, xlsxValues } = await runReplacementExtraHeadings([
      { key: "details", title_ar: "تفاصيل crawl4ai.reddit.search.posts", path: ["attributes", "details"] },
      { key: "second", title_ar: "نتيجة تريج", path: ["attributes", "second"] },
    ]);

    const cardCols = card.stages[0].columns;
    const h1 = cardCols.find((c: any) => c.key === "x_details")?.title_ar;
    const h2 = cardCols.find((c: any) => c.key === "x_second")?.title_ar;
    expect(h1).toBe("تفاصيل إضافية ١");
    expect(h2).toBe("تفاصيل إضافية ٢");
    expect(h1).not.toBe(h2);

    for (const h of [h1!, h2!]) {
      expect(xlsxValues).toContain(h);
      expect(file.csv).toContain(h);
    }
    for (const forbidden of ["crawl4ai.reddit.search.posts", "تريج"]) {
      expect(JSON.stringify(card)).not.toContain(forbidden);
      expect(xlsxValues.join("\n")).not.toContain(forbidden);
      expect(file.csv).not.toContain(forbidden);
    }
    expect((card.stages[0].sample_rows[0] as any).x_details).toBe("تفصيل مستقل 0");
    expect((card.stages[0].sample_rows[0] as any).x_second).toBe("ملاحظة أخرى 0");
    expect(xlsxValues).toContain("تفصيل مستقل 0");
    expect(xlsxValues).toContain("ملاحظة أخرى 0");
    expect(file.csv).toContain("تفصيل مستقل 0");
    expect(file.csv).toContain("ملاحظة أخرى 0");
  });
});
