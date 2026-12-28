/**
 * A4a closed choices (DT-20261227-trust-data). Fake model, no network.
 * Fail-first on base 4a612776, green on the A4a head.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RAW_PATH } from "../agent/src/gateway";
import { DEFAULT_COUNT, GENERIC_QUESTION_AR, planWithLlm, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { UNDERSTAND_SCHEMA } from "../agent/src/llmPlanner/prompts";
import { LLM_PLANNER_STATE_FILE, runLlmPlanning } from "../agent/src/llmPlanner/run";
import { strictJsonSchema } from "../agent/src/review";
import { newMission } from "../agent/src/memoryStore";
import { CLARIFY_QUESTION_AR, clarifyOf, readConditions } from "../src/lib/agentMission/semantic/conditions";
import { loadTregCatalog } from "../src/lib/treg/catalog";

const catalog = loadTregCatalog();
const NOW = Date.parse("2026-03-15T10:00:00Z");
const ENDPOINT = "octen.web.search.news";

const baseAnswer = {
  accepts_available: false,
  assumptions_ar: [] as string[],
  unavailable_parts: [] as unknown[],
  company_count: { value: 0, quote: "", size_text: "" },
  people_of_companies: { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] as string[] },
};

function step(over: Record<string, unknown> = {}) {
  return {
    key: "posts",
    title_ar: "المنشورات",
    platform: "web",
    capability: "web.search.news",
    parent: null,
    deliver: true,
    count: { total: null, per_parent: null, all: false },
    source: null,
    topic: null,
    search_terms: [] as string[],
    period: { from: "2026-03-01", to: "2026-03-31" },
    ...over,
  };
}

function askCount(total: number | null, choices: unknown[], missing: string[] = ["count"]) {
  return {
    ...baseAnswer,
    decision: "ask",
    missing,
    understanding_ar: "منشورات في مارس.",
    question_ar: "تحب نجمع كام منشور؟",
    options_ar: choices,
    steps: [step(total === null ? {} : { count: { total, per_parent: null, all: false } })],
  };
}

function planCount(total: number | null, extraSteps: unknown[] = []) {
  return {
    ...baseAnswer,
    decision: "plan",
    missing: [] as string[],
    understanding_ar: "منشورات في مارس.",
    steps: [step(total === null ? {} : { count: { total, per_parent: null, all: false } }), ...extraSteps],
  };
}

const toolChoice = { options: [{ endpoint_id: ENDPOINT, params_json: JSON.stringify({ query: "مارس" }) }] };
const fieldMap = { fields: { id: ["url"], title: ["title"], link: ["url"] }, extra: [] as unknown[] };

function rows(n: number): Array<Record<string, string>> {
  return Array.from({ length: n }, (_, i) => ({ title: `عنوان ${i + 1}`, url: `https://example.com/p/${i + 1}` }));
}

function modelOf(queues: Record<string, unknown[]>): PlannerModel {
  return async ({ tool }) => {
    const next = (queues[tool.name] ?? []).shift();
    return next === undefined ? null : { input: next, costUsd: 0 };
  };
}

function deps(model: PlannerModel, pageRows: number, hasMore: boolean) {
  const page = { data: { results: rows(pageRows) } };
  let n = 0;
  const saved = new Map<string, unknown>();
  return {
    catalog,
    access: null,
    today: "2026-03-15",
    model,
    probe: async () => {
      n += 1;
      const call_id = `a4a_${n}`;
      saved.set(call_id, page);
      return { ok: true as const, call_id, http_status: 200, rows_in_page: pageRows, has_more: hasMore, next_cursor: hasMore ? "next" : null, shape: null, first_rows: [], warnings: [], saved: call_id };
    },
    readPage: async (id: string) => saved.get(id) ?? null,
  };
}

describe("A4a closed choices", () => {
  it("clear-10: a confirmed 10 in March 2026 plans, and the day token 10 is not named", async () => {
    const src = readFileSync("src/lib/agentMission/semantic/conditions.ts", "utf8");
    const namedLine = src.split("\n").find((line) => line.includes("const named ="));
    expect(namedLine, "a day-only part is not named").toContain("one.part.m !== undefined");
    const reading = readConditions("هات ١٠ منشورات في مارس ٢٠٢٦", "", NOW);
    expect(reading.period.status).toBe("resolved");
    if (reading.period.status === "resolved") {
      expect(reading.period.from).toBe("2026-03-01");
      expect(reading.period.to).toBe("2026-03-31");
    }
    const choice = (value: number, label: string) => ({ stepKey: "posts", kind: "count", value, label });
    const ask = askCount(10, [choice(10, "عشرة"), choice(20, "عشرون")]);
    const r = await planWithLlm({ words: ["هات ١٠ منشورات في مارس ٢٠٢٦"], request: "هات ١٠ منشورات في مارس ٢٠٢٦", scoutAllowed: false }, deps(modelOf({
      request_plan: [ask, ask],
      tool_choice: [toolChoice],
      field_map: [fieldMap],
    }), 10, true));
    expect(r.kind, JSON.stringify(r.kind === "cannot" ? r.detail : r.kind)).toBe("plan");
    if (r.kind === "plan") expect(r.plan.stages[0]?.planned_rows).toBe(10);
  });

  it("clear-21: a confirmed 21 and a resolved period plans, with no question", async () => {
    const choice = (value: number, label: string) => ({ stepKey: "posts", kind: "count", value, label });
    const ask = askCount(21, [choice(21, "واحد وعشرون"), choice(10, "عشرة")]);
    const r = await planWithLlm({ words: ["هات ٢١ منشور في مارس ٢٠٢٦"], request: "هات ٢١ منشور في مارس ٢٠٢٦", scoutAllowed: false }, deps(modelOf({
      request_plan: [ask, ask],
      tool_choice: [toolChoice],
      field_map: [fieldMap],
    }), 21, true));
    expect(r.kind).toBe("plan");
    if (r.kind === "plan") expect(r.plan.stages[0]?.planned_rows).toBe(21);
  });

  it("page-50: a confirmed 50 plans when the source has a next page of 50 rows", async () => {
    const choice = (value: number, label: string) => ({ stepKey: "posts", kind: "count", value, label });
    const ask = askCount(50, [choice(50, "خمسون"), choice(25, "خمسة وعشرون")]);
    const r = await planWithLlm({ words: ["هات ٥٠ منشور في مارس ٢٠٢٦"], request: "هات ٥٠ منشور في مارس ٢٠٢٦" }, deps(modelOf({
      request_plan: [ask, ask],
      tool_choice: [toolChoice],
      field_map: [fieldMap],
    }), 50, true));
    expect(r.kind).toBe("plan");
    if (r.kind === "plan") {
      expect(r.plan.stages[0]?.planned_rows).toBe(50);
      expect(r.plan.stages[0]?.planned_rows).not.toBe(20);
    }
  });

  it("no-number: a delivered root with no count and no answer is a question, never a plan of 20", async () => {
    const r = await planWithLlm({ words: ["هات منشورات في مارس ٢٠٢٦"], request: "هات منشورات في مارس ٢٠٢٦", scoutAllowed: false }, deps(modelOf({
      request_plan: [planCount(null), planCount(null)],
      tool_choice: [toolChoice],
      field_map: [fieldMap],
    }), 50, true));
    expect(r.kind).toBe("question");
    if (r.kind === "plan") expect(r.plan.stages.some((s) => s.planned_rows === 20)).toBe(false);
    if (r.kind === "question") {
      expect(r.options_ar.join(" ")).not.toMatch(/20|٢٠/);
      expect(r.question_ar === GENERIC_QUESTION_AR || r.options_ar.length >= 2).toBe(true);
    }
  });

  it("replay: the stored option is planned once, and a restart does not ask again", async () => {
    const choice = (value: number, label: string) => ({ stepKey: "posts", kind: "count", value, label, target: "total" });
    const ask = askCount(null, [choice(10, "عشرة"), choice(30, "ثلاثون")]);
    const plan = planCount(null);
    const files = new Map<string, string>();
    const store = {
      getFile: async (_m: string, p: string) => files.get(p) ?? null,
      putFile: async (_m: string, p: string, t: string, _mime?: string) => { files.set(p, t); },
      addEvent: async () => undefined,
    };
    const page = { data: { results: rows(30) } };
    let n = 0;
    let probeStore: { putFile: (m: string, p: string, t: string, mime?: string) => Promise<void> } = store;
    const gateway = {
      tregCall: async () => {
        n += 1;
        const id = `replay_${n}`;
        await probeStore.putFile("msn_a4a", RAW_PATH(id), JSON.stringify(page), "application/json");
        return { ok: true as const, call_id: id, http_status: 200, rows_in_page: 30, has_more: true, next_cursor: "next", shape: null, first_rows: [], warnings: [], saved: id };
      },
    };
    const queues: Record<string, unknown[]> = {
      request_plan: [ask, plan],
      tool_choice: [toolChoice],
      field_map: [fieldMap],
    };
    const mission = newMission({ id: "msn_a4a", user_id: "u", request_text: "هات منشورات في مارس ٢٠٢٦", answer_text: null });
    const first = await runLlmPlanning({
      mission, store: store as never, gateway: gateway as never, catalog, access: null, now: NOW,
      words: { current: ["هات منشورات في مارس ٢٠٢٦"], earlier: [] } as never,
      model: modelOf(queues),
    });
    expect(first.kind).toBe("question");
    if (first.kind === "question") expect(first.options_ar.length).toBeGreaterThanOrEqual(2);
    const saved = files.get(LLM_PLANNER_STATE_FILE);
    expect(saved).toBeTruthy();
    const reloaded = new Map<string, string>([[LLM_PLANNER_STATE_FILE, saved!]]);
    const store2 = {
      getFile: async (_m: string, p: string) => reloaded.get(p) ?? null,
      putFile: async (_m: string, p: string, t: string, _mime?: string) => { reloaded.set(p, t); },
      addEvent: async () => undefined,
    };
    probeStore = store2;
    const mission2 = newMission({ id: "msn_a4a", user_id: "u", request_text: "هات منشورات في مارس ٢٠٢٦", answer_text: "ثلاثون" });
    const second = await runLlmPlanning({
      mission: mission2, store: store2 as never, gateway: gateway as never, catalog, access: null, now: NOW,
      words: { current: ["هات منشورات في مارس ٢٠٢٦"], earlier: [] } as never,
      model: modelOf(queues),
    });
    expect(second.kind, JSON.stringify(second.kind === "cannot" ? second.detail : second.kind)).toBe("plan");
    if (second.kind === "plan") expect(second.plan.stages[0]?.planned_rows).toBe(30);
  });

  it("restart writes per_parent for a child cap and does not write that number onto total", async () => {
    const files = new Map<string, string>([[LLM_PLANNER_STATE_FILE, JSON.stringify({
      asked: [{
        question_ar: "كام تعليق على كل منشور؟",
        answer: "أربعة",
        choices: [{ stepKey: "posts", kind: "count", value: 4, label: "أربعة", target: "per_parent" }],
      }],
    })]]);
    const store = {
      getFile: async (_m: string, p: string) => files.get(p) ?? null,
      putFile: async (_m: string, p: string, t: string, _mime?: string) => { files.set(p, t); },
      addEvent: async () => undefined,
    };
    const page = { data: { results: rows(10) } };
    let n = 0;
    const gateway = {
      tregCall: async () => {
        n += 1;
        const id = `cap_${n}`;
        await store.putFile("msn_cap", RAW_PATH(id), JSON.stringify(page), "application/json");
        return { ok: true as const, call_id: id, http_status: 200, rows_in_page: 10, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: id };
      },
    };
    const r = await runLlmPlanning({
      mission: newMission({ id: "msn_cap", user_id: "u", request_text: "هات ١٠ منشورات", answer_text: null }),
      store: store as never, gateway: gateway as never, catalog, access: null, now: NOW,
      words: { current: ["هات ١٠ منشورات"], earlier: [] } as never,
      model: modelOf({ request_plan: [planCount(10)], tool_choice: [toolChoice], field_map: [fieldMap] }),
    });
    expect(r.kind).toBe("plan");
    if (r.kind === "plan") {
      expect(r.understanding.steps[0]?.count.per_parent).toBe(4);
      expect(r.understanding.steps[0]?.count.total).toBe(10);
      expect(r.plan.stages[0]?.planned_rows).toBe(10);
    }
  });

  it("name: «عن حرب أكتوبر» is not a period and not a compiled clarify", () => {
    const reading = readConditions("عن حرب أكتوبر", "", NOW);
    expect(reading.period.status).toBe("none");
    expect(clarifyOf(reading)).toEqual([]);
  });

  it("resolved-type: compiled.ts still indexes the existing clarify record, with no new code", () => {
    expect(Object.keys(CLARIFY_QUESTION_AR).sort()).toEqual(["country_many", "language_unsupported", "period_crossing", "period_invalid", "period_several", "period_year"]);
    const compiled = readFileSync("agent/src/compiled.ts", "utf8");
    expect(compiled).toContain("CLARIFY_QUESTION_AR[openClarify[0].code]");
    expect(compiled).not.toContain("period_or_name");
    expect(DEFAULT_COUNT).toBe(20);
  });
});

/**
 * PR 969 P0. The scripted request_plan answer is kept only when it matches the real strict schema.
 * Each case below is red on 725dfc24.
 */
const STRICT_PLAN = strictJsonSchema(UNDERSTAND_SCHEMA);

function matchesSchema(schema: unknown, value: unknown): boolean {
  if (!schema || typeof schema !== "object") return true;
  const s = schema as Record<string, unknown>;
  if (Array.isArray(s.enum) && s.type === undefined) return s.enum.includes(value);
  if (s.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const obj = value as Record<string, unknown>;
    const props = (s.properties && typeof s.properties === "object" ? s.properties : {}) as Record<string, unknown>;
    const required = Array.isArray(s.required) ? s.required.filter((k): k is string => typeof k === "string") : [];
    if (required.some((key) => !Object.prototype.hasOwnProperty.call(obj, key))) return false;
    if (s.additionalProperties === false && Object.keys(obj).some((key) => !Object.prototype.hasOwnProperty.call(props, key))) return false;
    return Object.entries(props).every(([key, prop]) => !Object.prototype.hasOwnProperty.call(obj, key) || matchesSchema(prop, obj[key]));
  }
  if (s.type === "array") {
    if (!Array.isArray(value)) return false;
    return s.items ? value.every((item) => matchesSchema(s.items, item)) : true;
  }
  if (s.type === "string") return typeof value === "string" && (!Array.isArray(s.enum) || s.enum.includes(value));
  if (s.type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (s.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (s.type === "boolean") return typeof value === "boolean";
  return true;
}

const people = { asked: false, title_ar: "", per_company: 0, per_company_text: "", companies_text: "", contact_kinds: [] as string[] };
const company = { value: 0, quote: "", size_text: "" };

function strictStep(over: Record<string, unknown> = {}) {
  return {
    key: "posts",
    title_ar: "المنشورات",
    platform: "web",
    capability: "web.search.news",
    deliver: true,
    count: { all: false },
    search_terms: ["مارس"],
    exclude: [] as string[],
    ...over,
  };
}

function strictPlan(steps: unknown[], over: Record<string, unknown> = {}) {
  return {
    decision: "plan",
    missing: [] as string[],
    understanding_ar: "منشورات في مارس.",
    steps,
    accepts_available: false,
    assumptions_ar: [] as string[],
    unavailable_parts: [] as unknown[],
    company_count: company,
    people_of_companies: people,
    ...over,
  };
}

function choice(label: string, value: string, target = "total", stepKey = "posts") {
  return { label, step_key: stepKey, target, value };
}

function strictAsk(options: unknown[], steps: unknown[], missing: string[] = ["count"]) {
  return strictPlan(steps, {
    decision: "ask",
    missing,
    question_ar: "تحب نجمع كام؟",
    options_ar: options,
  });
}

function schemaModel(queues: Record<string, unknown[]>): PlannerModel {
  return async ({ tool }) => {
    const next = (queues[tool.name] ?? []).shift();
    if (next === undefined) return null;
    if (tool.name === "request_plan" && !matchesSchema(STRICT_PLAN, next)) return null;
    return { input: next, costUsd: 0 };
  };
}

function memoryStore(files: Map<string, string>, settings?: Record<string, unknown>) {
  return {
    getFile: async (_m: string, p: string) => files.get(p) ?? null,
    putFile: async (_m: string, p: string, t: string) => { files.set(p, t); },
    addEvent: async () => undefined,
    ...(settings ? { readSettings: async () => settings } : {}),
  };
}

function gatewayOf(pageFor: (endpointId: string) => { page: unknown; rows: number; more: boolean }, files: Map<string, string>, missionId: string) {
  let n = 0;
  const seen: string[] = [];
  return {
    seen,
    gateway: {
      tregCall: async (req: { endpoint_id: string }) => {
        n += 1;
        seen.push(req.endpoint_id);
        const id = `p0_${n}`;
        const body = pageFor(req.endpoint_id);
        await files.set(RAW_PATH(id), JSON.stringify(body.page));
        return { ok: true as const, call_id: id, http_status: 200, rows_in_page: body.rows, has_more: body.more, next_cursor: body.more ? "next" : null, shape: null, first_rows: [], warnings: [], saved: id };
      },
    },
  };
}

const newsPage = (n: number, more: boolean) => (_id: string) => ({ page: { data: { results: rows(n) } }, rows: n, more });

async function runTurn(args: {
  id: string;
  files: Map<string, string>;
  words: string[];
  answer: string | null;
  model: PlannerModel;
  pageFor: (endpointId: string) => { page: unknown; rows: number; more: boolean };
  settings?: Record<string, unknown>;
}) {
  const gw = gatewayOf(args.pageFor, args.files, args.id);
  const result = await runLlmPlanning({
    mission: newMission({ id: args.id, user_id: "u", request_text: args.words[0] ?? "", answer_text: args.answer }),
    store: memoryStore(args.files, args.settings) as never,
    gateway: gw.gateway as never,
    catalog,
    access: null,
    now: NOW,
    words: { current: args.words, earlier: [] } as never,
    model: args.model,
  });
  return { result, seen: gw.seen };
}

const postRow = (i: number) => ({ id: `p${i}`, title: `منشور عن الذكاء الاصطناعي ${i}`, selftext: "نص المنشور", author: `user${i}`, subreddit: "egypt", created_utc: 1785167578 + i, url: `https://www.reddit.com/r/egypt/comments/p${i}/x/`, permalink: `/r/egypt/comments/p${i}/x/`, score: 10 + i, num_comments: 5 });
const commentRow = (i: number) => ({ id: `c${i}`, text: `تعليق ${i}`, author: `u${i}`, created: "2026-08-31T09:51:27Z", score: i, parent_ref: postRow(i % 3).url });
const choicePosts = { options: [{ endpoint_id: "scrapecreators.reddit.search.posts", params: { query: "الذكاء الاصطناعي", sort: "relevance" }, cursor_input: "after", parent_input: null, more_params: [] }] };
const choiceComments = { options: [{ endpoint_id: "crawl4ai.reddit.post.comments", params: { limit: 100 }, cursor_input: null, parent_input: { param: "url", from_field: "link" }, more_params: [] }] };
const mapPosts = { fields: { id: ["id"], text: ["selftext"], title: ["title"], author: ["author"], posted_at: ["created_utc"], link: ["url"], likes: ["score"], comments_count: ["num_comments"] }, extra: [{ key: "subreddit", title_ar: "المجتمع", path: ["subreddit"] }] };
const mapComments = { fields: { id: ["id"], text: ["text"], author: ["author"], posted_at: ["created"], likes: ["score"] }, extra: [{ key: "post_url", title_ar: "post", path: ["parent_ref"] }] };

function commentSteps(childCount: Record<string, unknown>) {
  return [
    strictStep({ key: "posts", title_ar: "المنشورات", platform: "reddit", capability: "reddit.search.posts", count: { total: 3, all: false }, topic: "الذكاء الاصطناعي", search_terms: ["الذكاء الاصطناعي"] }),
    strictStep({ key: "comments", title_ar: "التعليقات", platform: "reddit", capability: "reddit.post.comments", parent: "posts", count: childCount, search_terms: [] }),
  ];
}

function redditPage(endpointId: string) {
  if (endpointId.includes("comments")) return { page: { meta: { partial: false }, rows: [0, 1, 2, 3, 4].map(commentRow) }, rows: 5, more: false };
  return { page: { success: true, posts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(postRow), after: null }, rows: 10, more: false };
}

describe("A4a P0 closed binding", () => {
  it("a strict 30 pick is published when the next plan repeats that total", async () => {
    const ask = strictAsk([choice("ثلاثون", "30"), choice("عشرة", "10")], [strictStep()]);
    const plan = strictPlan([strictStep({ count: { total: 30, all: false } })]);
    const queues = { request_plan: [ask, plan], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    const first = await runTurn({ id: "p0_30", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(first.result.kind).toBe("question");
    const second = await runTurn({ id: "p0_30", files, words: ["هات منشورات"], answer: "ثلاثون", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") expect(second.result.plan.stages[0]?.planned_rows).toBe(30);
  });

  it("an omitted total stays on the picked 30, not 20, with another page of 30", async () => {
    const ask = strictAsk([choice("ثلاثون", "30"), choice("عشرة", "10")], [strictStep()]);
    const plan = strictPlan([strictStep()]);
    const queues = { request_plan: [ask, plan], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    await runTurn({ id: "p0_omit30", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    const second = await runTurn({ id: "p0_omit30", files, words: ["هات منشورات"], answer: "ثلاثون", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") {
      expect(second.result.plan.stages[0]?.planned_rows).toBe(30);
      expect(second.result.plan.stages[0]?.planned_rows).not.toBe(20);
    }
  });

  it("an omitted total stays on the picked 10, not 20", async () => {
    const ask = strictAsk([choice("عشرة", "10"), choice("ثلاثون", "30")], [strictStep()]);
    const plan = strictPlan([strictStep()]);
    const queues = { request_plan: [ask, plan], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    await runTurn({ id: "p0_omit10", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    const second = await runTurn({ id: "p0_omit10", files, words: ["هات منشورات"], answer: "عشرة", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") expect(second.result.plan.stages[0]?.planned_rows).toBe(10);
  });

  it("index 2 selects the second shown choice when it is not that choice's value", async () => {
    const ask = strictAsk([choice("عشرة", "10"), choice("ثلاثون", "30")], [strictStep()]);
    const plan = strictPlan([strictStep()]);
    const queues = { request_plan: [ask, plan], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    await runTurn({ id: "p0_idx", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    const second = await runTurn({ id: "p0_idx", files, words: ["هات منشورات"], answer: "2", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") expect(second.result.plan.stages[0]?.planned_rows).toBe(30);
  });

  it("picking 30 twice asks once, then plans 30", async () => {
    const ask = strictAsk([choice("ثلاثون", "30"), choice("عشرة", "10")], [strictStep()]);
    const again = strictAsk([choice("ثلاثون", "30"), choice("عشرة", "10")], [strictStep()]);
    const queues = { request_plan: [ask, again], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    const first = await runTurn({ id: "p0_twice", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(first.result.kind).toBe("question");
    const second = await runTurn({ id: "p0_twice", files, words: ["هات منشورات"], answer: "ثلاثون", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    expect(second.result.asked).toBe(1);
    if (second.result.kind === "plan") expect(second.result.plan.stages[0]?.planned_rows).toBe(30);
  });

  it("an empty-option ask is not shown again and does not spend a second question", async () => {
    const ask = strictAsk([], [strictStep()]);
    const queues = { request_plan: [ask, strictAsk([], [strictStep()])], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    const first = await runTurn({ id: "p0_empty", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(8, false) });
    expect(first.result.kind).toBe("question");
    const second = await runTurn({ id: "p0_empty", files, words: ["هات منشورات"], answer: "تمام", model: schemaModel(queues), pageFor: newsPage(8, false) });
    expect(second.result.kind).toBe("cannot");
    if (second.result.kind === "cannot") expect(second.result.detail).toBe("too_many_questions");
    expect(second.result.asked).toBe(1);
  });

  it("a renamed step does not consume the pick and does not publish 20", async () => {
    const ask = strictAsk([choice("ثلاثون", "30"), choice("عشرة", "10")], [strictStep()]);
    const renamed = strictPlan([strictStep({ key: "items" })]);
    const queues = { request_plan: [ask, renamed], tool_choice: [toolChoice], field_map: [fieldMap] };
    const files = new Map<string, string>();
    await runTurn({ id: "p0_rename", files, words: ["هات منشورات"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    const second = await runTurn({ id: "p0_rename", files, words: ["هات منشورات"], answer: "ثلاثون", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("question");
    expect(second.result.asked).toBe(2);
    const saved = JSON.parse(files.get(LLM_PLANNER_STATE_FILE) ?? "{}") as { asked?: Array<{ choiceApplied?: boolean }> };
    expect(saved.asked?.some((row) => row.choiceApplied === true)).toBe(false);
  });

  it("a resolved March 2026 string period ask is not shown", async () => {
    const ask = {
      ...strictPlan([strictStep({ count: { total: 10, all: false } })]),
      decision: "ask",
      missing: ["period"],
      question_ar: "أي شهر تقصد؟",
      options_ar: ["مارس ٢٠٢٦", "شهر تاني"],
    };
    const files = new Map<string, string>();
    const got = await runTurn({
      id: "p0_march",
      files,
      words: ["هات ١٠ منشورات في مارس ٢٠٢٦"],
      answer: null,
      model: modelOf({ request_plan: [ask, ask], tool_choice: [toolChoice], field_map: [fieldMap] }),
      pageFor: newsPage(10, true),
      settings: { semantic_normalization_v1: true },
    });
    expect(got.result.kind).toBe("plan");
    if (got.result.kind === "plan") expect(got.result.plan.stages[0]?.planned_rows).toBe(10);
  });

  it("a schema-valid period ask is not shown once March 2026 is resolved", async () => {
    const ask = strictAsk(
      [choice("مارس", "2026-03-01/2026-03-31", "period"), choice("أبريل", "2026-04-01/2026-04-30", "period")],
      [strictStep({ count: { total: 10, all: false } })],
      ["period"],
    );
    const files = new Map<string, string>();
    const got = await runTurn({
      id: "p0_march_obj",
      files,
      words: ["هات ١٠ منشورات في مارس ٢٠٢٦"],
      answer: null,
      model: schemaModel({ request_plan: [ask], tool_choice: [toolChoice], field_map: [fieldMap] }),
      pageFor: newsPage(10, true),
      settings: { semantic_normalization_v1: true },
    });
    expect(got.result.kind).toBe("plan");
    if (got.result.kind === "plan") expect(got.result.plan.stages[0]?.planned_rows).toBe(10);
  });

  it("a null count is asked again once and shows 2 to 4 options", async () => {
    const plan = strictPlan([strictStep()]);
    const ask = strictAsk([choice("عشرة", "10"), choice("ثلاثون", "30")], [strictStep()]);
    let probes = 0;
    const saved = new Map<string, unknown>();
    const r = await planWithLlm(
      { words: ["هات منشورات في مارس ٢٠٢٦"], request: "هات منشورات في مارس ٢٠٢٦", scoutAllowed: false },
      {
        ...deps(schemaModel({ request_plan: [plan, ask], tool_choice: [toolChoice], field_map: [fieldMap] }), 8, true),
        probe: async () => {
          probes += 1;
          saved.set(`q_${probes}`, { data: { results: rows(8) } });
          return { ok: true as const, call_id: `q_${probes}`, http_status: 200, rows_in_page: 8, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: `q_${probes}` };
        },
        readPage: async (id: string) => saved.get(id) ?? null,
      },
    );
    expect(r.kind).toBe("question");
    if (r.kind === "question") {
      expect(r.options_ar.length).toBeGreaterThanOrEqual(2);
      expect(r.options_ar.length).toBeLessThanOrEqual(4);
      expect(r.options_ar.join(" ")).not.toMatch(/20|٢٠/);
    }
    expect(probes).toBe(1);
  });

  it("a typed Arabic-Indic number plans that total when the replan omits it", async () => {
    const plan = strictPlan([strictStep()]);
    const queues = { request_plan: [plan, plan, plan], tool_choice: [toolChoice, toolChoice], field_map: [fieldMap, fieldMap] };
    const files = new Map<string, string>();
    const first = await runTurn({ id: "p0_free", files, words: ["هات منشورات في مارس ٢٠٢٦"], answer: null, model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(first.result.kind).toBe("question");
    if (first.result.kind === "question") expect(first.result.options_ar).toEqual([]);
    const second = await runTurn({ id: "p0_free", files, words: ["هات منشورات في مارس ٢٠٢٦"], answer: "٣٠", model: schemaModel(queues), pageFor: newsPage(30, true) });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") expect(second.result.plan.stages[0]?.planned_rows).toBe(30);
  });

  async function commentsPlan(childCount: Record<string, unknown>, answer = "أربعة") {
    const ask = strictAsk(
      [choice("أربعة", "4", "per_parent", "comments"), choice("اثنان", "2", "per_parent", "comments")],
      commentSteps({ all: false }),
    );
    const plan = strictPlan(commentSteps(childCount));
    const queues = {
      request_plan: [ask, plan],
      tool_choice: [choicePosts, choiceComments],
      field_map: [mapPosts, mapComments],
      judge_sample: [{ matching_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
    };
    const files = new Map<string, string>();
    const first = await runTurn({ id: "p0_c", files, words: ["هات ٣ منشورات وتعليقات"], answer: null, model: schemaModel(queues), pageFor: redditPage });
    const second = await runTurn({ id: "p0_c", files, words: ["هات ٣ منشورات وتعليقات"], answer, model: schemaModel(queues), pageFor: redditPage });
    return { first, second };
  }

  it("four comments per post stay 12 when the next plan repeats per_parent 4", async () => {
    const { second } = await commentsPlan({ per_parent: 4, all: false });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") {
      const posts = second.result.plan.stages.find((s) => s.key === "posts");
      const comments = second.result.plan.stages.find((s) => s.key === "comments");
      expect(posts?.planned_rows).toBe(3);
      expect(comments?.planned_rows).toBe(12);
    }
  });

  it("an omitted child count stays at 4 per post, so 3 posts publish 12 comments", async () => {
    const { second } = await commentsPlan({ all: false });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") {
      const posts = second.result.plan.stages.find((s) => s.key === "posts");
      const comments = second.result.plan.stages.find((s) => s.key === "comments");
      expect(posts?.planned_rows).toBe(3);
      expect(comments?.planned_rows).toBe(12);
      expect(comments?.planned_rows).not.toBe(60);
    }
  });

  it("a contradicted total of 4 loses to per_parent 4, so 3 posts publish 12 comments", async () => {
    const { second } = await commentsPlan({ total: 4, all: false });
    expect(second.result.kind).toBe("plan");
    if (second.result.kind === "plan") {
      const comments = second.result.plan.stages.find((s) => s.key === "comments");
      expect(comments?.planned_rows).toBe(12);
      expect(comments?.planned_rows).not.toBe(4);
    }
  });
});
