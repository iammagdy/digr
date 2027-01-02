import { describe, expect, it } from "vitest";
import { directWebEndpoints } from "../agent/src/llmPlanner/catalogView";
import {
  planWithLlm,
  type PlannerModel,
  type PriorScoutStepSnapshot,
} from "../agent/src/llmPlanner/planner";
import { filterVerdict } from "../src/lib/agentMission/filters";
import { COPY } from "../src/lib/agentMission/gapLines";
import { customerPlanView, type PricedPlan } from "../src/lib/agentMission/plan";
import { loadTregCatalog } from "../src/lib/treg/catalog";

const catalog = loadTregCatalog();
const PERIOD = { from: "2026-12-01", to: "2027-01-01" };
const TODAY = "2027-01-02";
const NOW_MS = Date.parse("2027-01-02T21:59:59.000Z");

const SERPER_NEWS = "serper.google.serp.news";
const SEARCH1_NEWS = "search1api.web.news";
const YT_SEARCH = "crawl4ai.youtube.search.videos";
const YT_COMMENTS = "scrapecreators.youtube.video.comments";

function stepOf(plan: PricedPlan, key = "news") {
  const s = plan.stages.find((st) => st.key === key);
  if (!s) throw new Error(`missing stage ${key}`);
  return s;
}

function mappedKeysOf(plan: PricedPlan, key = "news"): string[] {
  return ((stepOf(plan, key).engine as unknown as { mapped_keys?: string[] } | undefined)?.mapped_keys ?? []);
}

function altMappedKeysOf(plan: PricedPlan, key = "news"): string[][] {
  const alts = (stepOf(plan, key).engine as unknown as { alternatives?: Array<{ mapped_keys?: string[] }> } | undefined)?.alternatives ?? [];
  return alts.map((a) => a.mapped_keys ?? []);
}

function makeModel(queues: Record<string, unknown[]>, counter?: { calls: number }): PlannerModel {
  return async ({ tool }) => {
    if (counter) counter.calls += 1;
    const list = queues[tool.name];
    const next = list ? list.shift() : undefined;
    return next === undefined ? null : { input: next, costUsd: 0.001 };
  };
}

describe("DT-20270102-undated-sources Part 1 (T1-T4)", () => {
  it("T1: undated primary + dated old second pushed into sampleRows emits GAP_NONE_DATE, no period filter, delivers undated rows", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ أخبار عن الطاقة الشمسية خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 10, per_parent: null, all: false },
          source: null,
          topic: "الطاقة الشمسية",
          search_terms: ["الطاقة الشمسية"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "الطاقة الشمسية", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "الطاقة الشمسية" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["published_at"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [0, 1, 2, 3, 4] },
        { matching_indices: [0, 1, 2, 3, 4] },
      ],
    });

    const r = await planWithLlm(
      { words: ["عايز ١٠ أخبار عن الطاقة الشمسية خلال آخر شهر"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          n += 1;
          const call_id = `t1_${n}`;
          if (id === SERPER_NEWS) {
            pages.set(call_id, {
              news: Array.from({ length: 5 }, (_, i) => ({
                title: `خبر بلا تاريخ ${i + 1}`,
                url: `https://ex.test/p${i + 1}`,
              })),
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: Array.from({ length: 5 }, (_, i) => ({
              title: `خبر قديم ${i + 1}`,
              url: `https://ex.test/s${i + 1}`,
              published_at: `2020-01-1${i}T00:00:00Z`,
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const stage = stepOf(r.plan);
    expect(r.plan.compiled?.conditions?.period).toBe(false);
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(r.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
    expect(customerPlanView(r.plan).notes_ar).toContain(COPY.GAP_NONE_DATE);
    expect(mappedKeysOf(r.plan)).not.toContain("posted_at");
    // Execution accepts undated primary rows with the stage filters
    const delivered = { id: "https://ex.test/p1", title: "خبر بلا تاريخ ١", link: "https://ex.test/p1" };
    expect(filterVerdict(stage.filters, delivered, { textKey: "title", now: NOW_MS, cairoDays: true })).toBeNull();
  });

  it.each([
    {
      name: "(a) posted_at with unreadable Arabic value 'غير معروف'",
      withMore: false,
      items: Array.from({ length: 10 }, (_, i) => ({
        title: `خبر ${i}`,
        url: `https://ex.test/a/${i}`,
        posted_at: "غير معروف",
      })),
      fieldMap: { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] },
      expectedKeep: ["id", "text", "link"],
      expectedStrip: ["posted_at"],
    },
    {
      name: "(b) created_at 'غير معروف' + posted_at 'N/A' + place + lang + b.option.more",
      withMore: true,
      items: Array.from({ length: 10 }, (_, i) => ({
        title: `خبر ${i}`,
        url: `https://ex.test/b/${i}`,
        created_at: "غير معروف",
        posted_at: "N/A",
        place: "مصر",
        lang: "ar",
      })),
      fieldMap: {
        fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"], language: ["lang"] },
        extra: [
          { key: "created_at", title_ar: "تاريخ الإنشاء", path: ["created_at"] },
          { key: "place", title_ar: "المكان", path: ["place"] },
        ],
      },
      expectedKeep: ["id", "text", "link", "language", "x_place"],
      expectedStrip: ["posted_at", "x_created_at"],
    },
  ])("T2: unparseable date keys stripped across engine.mapped_keys & option.more ($name)", async ({ withMore, items, fieldMap, expectedKeep, expectedStrip }) => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ أخبار عن التصدير خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 10, per_parent: null, all: false },
          source: null,
          topic: "التصدير",
          search_terms: ["التصدير", "الصادرات"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [{
          endpoint_id: SERPER_NEWS,
          params_json: JSON.stringify({ q: "التصدير", num: 10 }),
          ...(withMore ? { more_params_json: [JSON.stringify({ q: "الصادرات", num: 10 })] } : {}),
        }],
      }],
      field_map: [fieldMap],
      judge_sample: [{ matching_indices: items.map((_, i) => i) }],
    });

    const r = await planWithLlm(
      { words: ["عايز ١٠ أخبار عن التصدير خلال آخر شهر"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        probe: async () => {
          n += 1;
          const call_id = `t2_${n}`;
          pages.set(call_id, { news: items });
          return { ok: true, call_id, http_status: 200, rows_in_page: items.length, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const stage = stepOf(r.plan);
    const engineKeys = mappedKeysOf(r.plan);
    for (const k of expectedKeep) expect(engineKeys).toContain(k);
    for (const k of expectedStrip) expect(engineKeys).not.toContain(k);
    if (withMore) {
      const alts = altMappedKeysOf(r.plan);
      expect(alts.length).toBeGreaterThan(0);
      for (const altKeys of alts) {
        for (const k of expectedKeep) expect(altKeys).toContain(k);
        for (const k of expectedStrip) expect(altKeys).not.toContain(k);
      }
    }
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(r.plan.compiled?.conditions?.period).toBe(false);
    expect(r.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
  });

  it("T3(a): dated off-topic primary promotes undated second (with unreadable posted_at) at 2943 -> mapped_keys drops date key", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ أخبار عن البورصة خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 10, per_parent: null, all: false },
          source: null,
          topic: "البورصة المصرية",
          search_terms: ["البورصة المصرية"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "البورصة المصرية", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "البورصة المصرية" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [] }, // primary 100% off-topic -> empty sampleRows (primaryWasEmpty = true)
        { matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }, // second promoted at 2943
      ],
    });

    const r = await planWithLlm(
      { words: ["عايز ١٠ أخبار عن البورصة المصرية خلال آخر شهر"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          n += 1;
          const call_id = `t3a_${n}`;
          if (id === SERPER_NEWS) {
            pages.set(call_id, {
              news: Array.from({ length: 10 }, (_, i) => ({
                title: `رياضة ${i}`,
                url: `https://ex.test/p/${i}`,
                posted_at: "2026-12-15T10:00:00Z",
              })),
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: Array.from({ length: 10 }, (_, i) => ({
              title: `خبر البورصة ${i}`,
              url: `https://ex.test/s/${i}`,
              posted_at: "غير معروف",
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const stage = stepOf(r.plan);
    expect(stage.endpoint_id).toBe(SEARCH1_NEWS);
    expect(mappedKeysOf(r.plan)).not.toContain("posted_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(r.plan.compiled?.conditions?.period).toBe(false);
    expect(r.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
  });

  it("T3(b): webTools primary undated (unreadable posted_at) -> R3-A otherWeb drops date key", async () => {
    const webTools = directWebEndpoints({ firecrawl: true, contextdev: true });
    expect(webTools.length).toBeGreaterThanOrEqual(2);
    const firstWeb = webTools[0]!;
    const secondWeb = webTools[1]!;
    const pages = new Map<string, unknown>();
    let n = 0;

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ نتائج ويب عن الذكاء الاصطناعي خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "web",
          title_ar: "نتائج الويب",
          platform: "web",
          capability: "web.search",
          parent: null,
          deliver: true,
          count: { total: 10, per_parent: null, all: false },
          source: null,
          topic: "الذكاء الاصطناعي",
          search_terms: ["الذكاء الاصطناعي"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [{ endpoint_id: firstWeb.id, params_json: JSON.stringify({ query: "الذكاء الاصطناعي", limit: 10 }) }],
      }],
      field_map: [{
        fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] },
        extra: [{ key: "created_at", title_ar: "تاريخ الإنشاء", path: ["created_at"] }],
      }],
      judge_sample: [{ matching_indices: Array.from({ length: 9 }, (_, i) => i) }],
    });

    const r = await planWithLlm(
      { words: ["عايز ١٠ مقالات ويب عن الذكاء الاصطناعي خلال آخر شهر"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        webTools,
        probe: async () => {
          n += 1;
          const call_id = `t3b_${n}`;
          pages.set(call_id, {
            results: Array.from({ length: 9 }, (_, i) => ({
              title: `مقال ${i}`,
              url: `https://ex.test/w/${i}`,
              created_at: "غير معروف",
              posted_at: "N/A",
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 9, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const stage = stepOf(r.plan, "web");
    const alts = (stage.engine as unknown as { alternatives?: Array<{ endpoint_id: string; mapped_keys?: string[] }> } | undefined)?.alternatives ?? [];
    const otherAlt = alts.find((a) => a.endpoint_id === secondWeb.id);
    expect(otherAlt).toBeDefined();
    expect(otherAlt?.mapped_keys).not.toContain("posted_at");
    expect(otherAlt?.mapped_keys).not.toContain("x_created_at");
    expect(mappedKeysOf(r.plan, "web")).not.toContain("posted_at");
    expect(mappedKeysOf(r.plan, "web")).not.toContain("x_created_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(r.plan.compiled?.conditions?.period).toBe(false);
    expect(r.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
  });

  it("T4(a): two-turn scout snapshot saves empty ownDateKeys and Turn 2 emits GAP_NONE_DATE despite pushed dated second rows", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const turn1Model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ٥٠ خبرًا عن الطاقة خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "الطاقة", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "الطاقة" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["published_at"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [0, 1] },
        { matching_indices: [0, 1] },
      ],
      scout_report: [{
        message_ar: "وجدنا ٤ أخبار فقط عن الطاقة في مواقع الأخبار.",
        options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }],
      }],
    });

    const t1 = await planWithLlm(
      { words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر"], request: "", scoutAllowed: true },
      {
        model: turn1Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          n += 1;
          const call_id = `t4a_${n}`;
          if (id === SERPER_NEWS) {
            pages.set(call_id, {
              news: [
                { title: "طاقة بلا تاريخ ١", url: "https://ex.test/t4a/1" },
                { title: "طاقة بلا تاريخ ٢", url: "https://ex.test/t4a/2" },
              ],
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: [
              { title: "طاقة ثانية ١", url: "https://ex.test/t4a/3", published_at: "2026-12-20T00:00:00Z" },
              { title: "طاقة ثانية ٢", url: "https://ex.test/t4a/4", published_at: "2026-12-21T00:00:00Z" },
            ],
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(t1.kind).toBe("question");
    if (t1.kind !== "question") return;
    expect(t1.scoutSnapshot?.length).toBe(1);
    expect((t1.scoutSnapshot![0] as PriorScoutStepSnapshot & { ownDateKeys?: string[] }).ownDateKeys).toEqual([]);

    const turn2Model = makeModel({
      request_plan: [{
        decision: "plan",
        accepts_available: true,
        understanding_ar: "تسليم الموجود من أخبار الطاقة.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
    });

    const t2 = await planWithLlm(
      {
        words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر", "سلّمني الموجود فقط"],
        request: "",
        priorScout: t1.scoutSnapshot,
      },
      {
        model: turn2Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async () => { throw new Error("unexpected probe on Turn 2 snapshot restore"); },
        readPage: async () => null,
      },
    );

    expect(t2.kind).toBe("plan");
    if (t2.kind !== "plan") return;
    const stage = stepOf(t2.plan);
    expect(stage.planned_rows).toBe(4);
    expect(mappedKeysOf(t2.plan)).not.toContain("posted_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(t2.plan.compiled?.conditions?.period).toBe(false);
    expect(t2.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
  });

  it("T4(b): older-worker snapshot (ownDateKeys: undefined, unreadable posted_at in sampleRows) recomputes ownDateKeys and emits GAP_NONE_DATE", async () => {
    const oldSnap: PriorScoutStepSnapshot = {
      stepKey: "news",
      title_ar: "الأخبار",
      platform: "google",
      capability: "google.serp.news",
      topic: "الطاقة",
      sourceValue: null,
      requestText: "سلّمني الموجود فقط",
      endpointId: SERPER_NEWS,
      params: { q: "الطاقة", num: 10 },
      cursor: null,
      more: [],
      notCarried: [],
      mapCode: 'return (inputs.page?.news||[]).map(x=>({id:x.url,title:x.title,link:x.url,posted_at:x.posted_at}));',
      columns: [
        { key: "title", title_ar: "العنوان" },
        { key: "posted_at", title_ar: "تاريخ النشر" },
        { key: "link", title_ar: "الرابط" },
      ],
      carryKeys: [],
      found: 3,
      requested: 50,
      acceptedIds: ["https://ex.test/old/1", "https://ex.test/old/2", "https://ex.test/old/3"],
      sampleRows: [
        { id: "https://ex.test/old/1", title: "قديم ١", link: "https://ex.test/old/1", posted_at: "غير معروف" },
        { id: "https://ex.test/old/2", title: "قديم ٢", link: "https://ex.test/old/2", posted_at: "N/A" },
        { id: "https://ex.test/old/3", title: "قديم ٣", link: "https://ex.test/old/3", posted_at: "" },
      ],
      rowsPerPage: 3,
      callIds: ["old_call_1"],
      chargedUsd: 0.001,
      examinedCount: 3,
      stopReason: "terminal_cursor",
      relatedAccounts: [],
    };

    const turn2Model = makeModel({
      request_plan: [{
        decision: "plan",
        accepts_available: true,
        understanding_ar: "تسليم الموجود من أخبار الطاقة.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
    });

    const r = await planWithLlm(
      {
        words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر", "سلّمني الموجود فقط"],
        request: "",
        priorScout: [oldSnap],
      },
      {
        model: turn2Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async () => { throw new Error("unexpected probe"); },
        readPage: async () => null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    const stage = stepOf(r.plan);
    expect(stage.planned_rows).toBe(3);
    expect(mappedKeysOf(r.plan)).not.toContain("posted_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(r.plan.compiled?.conditions?.period).toBe(false);
    expect(r.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
  });

  it("F5: T4(a) snapshot after JSON round-trip with ownDateKeys deleted still drops period filter and passes first undated row", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const turn1Model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ٥٠ خبرًا عن الطاقة خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "الطاقة", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "الطاقة" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["published_at"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [0, 1] },
        { matching_indices: [0, 1] },
      ],
      scout_report: [{
        message_ar: "وجدنا ٤ أخبار فقط عن الطاقة في مواقع الأخبار.",
        options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }],
      }],
    });

    const t1 = await planWithLlm(
      { words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر"], request: "", scoutAllowed: true },
      {
        model: turn1Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          n += 1;
          const call_id = `f5_${n}`;
          if (id === SERPER_NEWS) {
            pages.set(call_id, {
              news: [
                { title: "طاقة بلا تاريخ ١", url: "https://ex.test/f5/1" },
                { title: "طاقة بلا تاريخ ٢", url: "https://ex.test/f5/2" },
              ],
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: [
              { title: "طاقة ثانية ١", url: "https://ex.test/f5/3", published_at: "2026-12-20T00:00:00Z" },
              { title: "طاقة ثانية ٢", url: "https://ex.test/f5/4", published_at: "2026-12-21T00:00:00Z" },
            ],
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(t1.kind).toBe("question");
    if (t1.kind !== "question") return;
    const snap = JSON.parse(JSON.stringify(t1.scoutSnapshot)) as Array<PriorScoutStepSnapshot & { ownDateKeys?: string[] }>;
    delete snap[0]!.ownDateKeys;

    const turn2Model = makeModel({
      request_plan: [{
        decision: "plan",
        accepts_available: true,
        understanding_ar: "تسليم الموجود من أخبار الطاقة.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
    });

    const t2 = await planWithLlm(
      {
        words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر", "سلّمني الموجود فقط"],
        request: "",
        priorScout: snap,
      },
      {
        model: turn2Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async () => { throw new Error("unexpected probe on Turn 2 snapshot restore"); },
        readPage: async () => null,
      },
    );

    expect(t2.kind).toBe("plan");
    if (t2.kind !== "plan") return;
    const stage = stepOf(t2.plan);
    expect(stage.planned_rows).toBe(4);
    expect(mappedKeysOf(t2.plan)).not.toContain("posted_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(false);
    expect(t2.plan.notes_ar).toContain(COPY.GAP_NONE_DATE);
    expect(filterVerdict(stage.filters, snap[0]!.sampleRows[0]!, { textKey: "title", now: NOW_MS, cairoDays: true })).toBeNull();
  });

  it("Stays: old snapshot without ownDateKeys where posted_at IS in columns and rows have readable dates keeps the period filter", async () => {
    const pages = new Map<string, unknown>();
    let n = 0;

    const turn1Model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ٥٠ خبرًا عن الطاقة خلال آخر شهر.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
      tool_choice: [{
        options: [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "الطاقة", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "الطاقة" }) },
        ],
      }],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] },
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["published_at"] }, extra: [] },
      ],
      judge_sample: [
        { matching_indices: [0, 1] },
        { matching_indices: [0, 1] },
      ],
      scout_report: [{
        message_ar: "وجدنا ٤ أخبار فقط عن الطاقة في مواقع الأخبار.",
        options: [{ kind: "take_found", stem_ar: "سلّمني الموجود فقط" }],
      }],
    });

    const t1 = await planWithLlm(
      { words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر"], request: "", scoutAllowed: true },
      {
        model: turn1Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          n += 1;
          const call_id = `stays_${n}`;
          if (id === SERPER_NEWS) {
            pages.set(call_id, {
              news: [
                { title: "طاقة ١", url: "https://ex.test/st/1" },
                { title: "طاقة ٢", url: "https://ex.test/st/2" },
              ],
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: [
              { title: "طاقة ٣", url: "https://ex.test/st/3", published_at: "2026-12-20T00:00:00Z" },
              { title: "طاقة ٤", url: "https://ex.test/st/4", published_at: "2026-12-21T00:00:00Z" },
            ],
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 2, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(t1.kind).toBe("question");
    if (t1.kind !== "question") return;
    const snap = JSON.parse(JSON.stringify(t1.scoutSnapshot)) as Array<PriorScoutStepSnapshot & { ownDateKeys?: string[] }>;
    delete snap[0]!.ownDateKeys;
    snap[0]!.columns.push({ key: "posted_at", title_ar: "تاريخ النشر" });
    for (const row of snap[0]!.sampleRows) {
      row.posted_at = "2026-12-20T00:00:00Z";
    }

    const turn2Model = makeModel({
      request_plan: [{
        decision: "plan",
        accepts_available: true,
        understanding_ar: "تسليم الموجود من أخبار الطاقة.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 50, per_parent: null, all: false },
          source: null,
          topic: "الطاقة",
          search_terms: ["الطاقة"],
          period: PERIOD,
        }],
      }],
    });

    const t2 = await planWithLlm(
      {
        words: ["عايز ٥٠ خبر عن الطاقة خلال آخر شهر", "سلّمني الموجود فقط"],
        request: "",
        priorScout: snap,
      },
      {
        model: turn2Model,
        catalog,
        access: null,
        today: TODAY,
        probe: async () => { throw new Error("unexpected probe on Turn 2 snapshot restore"); },
        readPage: async () => null,
      },
    );

    expect(t2.kind).toBe("plan");
    if (t2.kind !== "plan") return;
    const stage = stepOf(t2.plan);
    expect(stage.planned_rows).toBe(4);
    expect(mappedKeysOf(t2.plan)).toContain("posted_at");
    expect((stage.filters ?? []).some((f) => f.kind === "period")).toBe(true);
    expect(t2.plan.notes_ar).not.toContain(COPY.GAP_NONE_DATE);
  });
});

describe("DT-20270102-undated-sources Guards (G1)", () => {
  it.each([
    {
      name: "period: null keeps unreadable posted_at in mapped_keys (untouched vs main)",
      period: null,
      secondDated: false,
      extraNonDate: false,
      expectPeriodCondition: false,
      expectPostedAt: true,
      expectedModelCalls: 3, // request_plan + tool_choice + field_map
      expectedProbeCalls: 1,
    },
    {
      name: "all dated with period preserves period filter and mapped_keys",
      period: PERIOD,
      secondDated: false,
      extraNonDate: false,
      expectPeriodCondition: true,
      expectPostedAt: true,
      expectedModelCalls: 4, // + judge_sample
      expectedProbeCalls: 1,
    },
    {
      name: "[B1] dated first + dated second bringing extra non-date key preserves extra non-date key in mapped_keys",
      period: PERIOD,
      secondDated: true,
      extraNonDate: true,
      expectPeriodCondition: true,
      expectPostedAt: true,
      expectedModelCalls: 6, // request_plan + tool_choice + 2 field_map + 2 judge_sample
      expectedProbeCalls: 2,
    },
  ])("G1 root guard: $name", async ({ period, secondDated, extraNonDate, expectPeriodCondition, expectPostedAt, expectedModelCalls, expectedProbeCalls }) => {
    const pages = new Map<string, unknown>();
    const modelCounter = { calls: 0 };
    let probeCalls = 0;

    const options = secondDated
      ? [
          { endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "التقنية", num: 10 }) },
          { endpoint_id: SEARCH1_NEWS, params_json: JSON.stringify({ query: "التقنية" }) },
        ]
      : [{ endpoint_id: SERPER_NEWS, params_json: JSON.stringify({ q: "التقنية", num: 10 }) }];

    const fieldMaps = secondDated
      ? [
          { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] },
          {
            fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] },
            extra: extraNonDate ? [{ key: "category_tag", title_ar: "التصنيف", path: ["tag"] }] : [],
          },
        ]
      : [{ fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] }];

    const judges = secondDated
      ? [{ matching_indices: [0, 1, 2, 3, 4] }, { matching_indices: [0, 1, 2, 3, 4] }]
      : [{ matching_indices: Array.from({ length: 10 }, (_, i) => i) }];

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ أخبار عن التقنية.",
        assumptions_ar: [],
        steps: [{
          key: "news",
          title_ar: "الأخبار",
          platform: "google",
          capability: "google.serp.news",
          parent: null,
          deliver: true,
          count: { total: 10, per_parent: null, all: false },
          source: null,
          topic: period ? "التقنية" : null,
          search_terms: period ? ["التقنية"] : [],
          period,
        }],
      }],
      tool_choice: [{ options }],
      field_map: fieldMaps,
      ...(period ? { judge_sample: judges } : {}),
    }, modelCounter);

    const r = await planWithLlm(
      { words: [period ? "عايز ١٠ أخبار عن التقنية خلال آخر شهر" : "عايز ١٠ أخبار"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          probeCalls += 1;
          const call_id = `g1_${probeCalls}`;
          if (id === SERPER_NEWS) {
            const count = secondDated ? 5 : 10;
            pages.set(call_id, {
              news: Array.from({ length: count }, (_, i) => ({
                title: `خبر ${i}`,
                url: `https://ex.test/g1/${i}`,
                posted_at: period === null ? "غير معروف" : "2026-12-20T00:00:00Z",
              })),
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: count, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            results: Array.from({ length: 5 }, (_, i) => ({
              title: `ثاني ${i}`,
              url: `https://ex.test/g1s/${i}`,
              posted_at: "2026-12-22T00:00:00Z",
              tag: "اقتصاد",
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 5, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(modelCounter.calls).toBe(expectedModelCalls);
    expect(probeCalls).toBe(expectedProbeCalls);
    expect(r.plan.compiled?.conditions?.period).toBe(expectPeriodCondition);
    const keys = mappedKeysOf(r.plan);
    if (expectPostedAt) expect(keys).toContain("posted_at");
    else expect(keys).not.toContain("posted_at");
    if (extraNonDate) expect(keys).toContain("x_category_tag");
  });

  it("G1 lookup + child guard: lookup step and child step with period stay identical to base with 0 extra calls", async () => {
    const pages = new Map<string, unknown>();
    const modelCounter = { calls: 0 };
    let probeCalls = 0;

    const model = makeModel({
      request_plan: [{
        decision: "plan",
        understanding_ar: "جمع ١٠ تعليقات على فيديو واحد في يوتيوب خلال آخر شهر.",
        assumptions_ar: [],
        steps: [
          {
            key: "video",
            title_ar: "الفيديو",
            platform: "youtube",
            capability: "youtube.search.videos",
            parent: null,
            deliver: false,
            count: { total: 1, per_parent: null, all: false },
            source: null,
            topic: "مراجعة المنتج",
            search_terms: ["مراجعة المنتج"],
            period: PERIOD,
          },
          {
            key: "comments",
            title_ar: "التعليقات",
            platform: "youtube",
            capability: "youtube.video.comments",
            parent: "video",
            deliver: true,
            count: { total: 10, per_parent: null, all: false },
            source: null,
            topic: null,
            search_terms: [],
            period: PERIOD,
          },
        ],
      }],
      tool_choice: [
        { options: [{ endpoint_id: YT_SEARCH, params_json: JSON.stringify({ query: "مراجعة المنتج" }) }] },
        { options: [{ endpoint_id: YT_COMMENTS, params_json: JSON.stringify({ url: "https://youtube.com/watch?v=abc" }), parent_input: { param: "url", from_field: "link" } }] },
      ],
      field_map: [
        { fields: { id: ["url"], title: ["title"], link: ["url"], posted_at: ["posted_at"] }, extra: [] },
        { fields: { id: ["id"], text: ["text"], posted_at: ["posted_at"] }, extra: [] },
      ],
      pick_item: [{ index: 0, why: "matches" }],
      judge_sample: [{ matching_indices: [0] }],
    }, modelCounter);

    const r = await planWithLlm(
      { words: ["عايز ١٠ تعليقات على فيديو مراجعة المنتج خلال آخر شهر"], request: "" },
      {
        model,
        catalog,
        access: null,
        today: TODAY,
        probe: async (id) => {
          probeCalls += 1;
          const call_id = `g1_lc_${probeCalls}`;
          if (id === YT_SEARCH) {
            pages.set(call_id, {
              rows: [{ title: "مراجعة المنتج", url: "https://youtube.com/watch?v=abc", posted_at: "غير معروف" }],
            });
            return { ok: true, call_id, http_status: 200, rows_in_page: 1, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
          }
          pages.set(call_id, {
            comments: Array.from({ length: 10 }, (_, i) => ({
              id: `c_${i}`,
              text: `تعليق ${i}`,
              posted_at: "غير معروف",
            })),
          });
          return { ok: true, call_id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: call_id };
        },
        readPage: async (id) => pages.get(id) ?? null,
      },
    );

    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(probeCalls).toBe(2);
    expect(modelCounter.calls).toBe(7); // request_plan + 2 tool_choice + 2 field_map + pick_item + judge_sample(video)
    const commentsStage = stepOf(r.plan, "comments");
    expect((commentsStage.engine as unknown as { mapped_keys?: string[] }).mapped_keys).toContain("posted_at");
    expect((commentsStage.filters ?? []).some((f) => f.kind === "period")).toBe(true);
    expect(r.plan.compiled?.conditions?.period).toBe(true);
  });
});
