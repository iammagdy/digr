/**
 * A4a closed choices (DT-20261227-trust-data). Fake model, no network.
 * Fail-first on base 4a612776, green on the A4a head.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RAW_PATH } from "../agent/src/gateway";
import { DEFAULT_COUNT, GENERIC_QUESTION_AR, planWithLlm, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { LLM_PLANNER_STATE_FILE, runLlmPlanning } from "../agent/src/llmPlanner/run";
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
