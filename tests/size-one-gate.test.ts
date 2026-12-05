import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import { companyNounOf, type CountProof } from "../src/lib/agentMission/countEvidence";
import { capabilitiesOf } from "../agent/src/llmPlanner/catalogView";
import { acceptOf } from "../agent/src/llmPlanner/run";
import { companyCountGate, planWithLlm, workerCountAsk, type LlmPlannerDeps, type LlmPlannerInput, type PlannerModel, type UnderstoodStep, type Understanding } from "../agent/src/llmPlanner/planner";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import { NOT_ADMIN } from "./helpers/agentHarness";

/**
 * DT-20261205-size-one-pr (D-0468): the planner's count gate. The model is a fake that returns a fixed understanding; the probe (every send) is a spy. Synthetic requests only.
 */

beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const COMPANIES_CAP = "companies.search";
const PEOPLE_CAP = [...PEOPLE_OF_COMPANY_CAPABILITIES].sort().find((c) => capabilitiesOf(catalog, NOT_ADMIN, c.split(".")[0]).has(c))!;

const companiesStep = (total: number | null): UnderstoodStep => ({
  key: "companies", title_ar: "شركات البرمجيات", platform: "companies", capability: COMPANIES_CAP, parent: null, deliver: true,
  count: { total, per_parent: null, all: false }, search_terms: ["برمجيات"], source: null, topic: null, period: null,
});
const peopleStep = (per: number | null, total: number | null = null): UnderstoodStep => ({
  key: "pp", title_ar: "المديرين", platform: PEOPLE_CAP.split(".")[0], capability: PEOPLE_CAP, parent: "companies", deliver: true,
  count: { total, per_parent: per, all: false }, search_terms: [], source: null, topic: null, period: null,
});
const planAnswer = (steps: UnderstoodStep[], company_count: { value: number; quote: string; size_text: string }, people?: Record<string, unknown>) => ({
  decision: "plan", understanding_ar: "شركات.", accepts_available: false, missing: [], steps, company_count,
  people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [], ...(people ?? {}) },
});

function run(words: string, answer: unknown, extra: Partial<LlmPlannerInput> = {}, cat = catalog) {
  const sends: string[] = [];
  const proofs: CountProof[] = [];
  const model: PlannerModel = async ({ tool }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(answer)), costUsd: 0.001 } : null);
  const deps: LlmPlannerDeps = {
    model, catalog: cat, access: NOT_ADMIN, today: "2026-12-05",
    probe: async (endpointId) => { sends.push(endpointId); throw new Error("send stopped by the test"); },
    readPage: async () => null, accept: acceptOf(cat, NOT_ADMIN), onCountProof: (p) => { proofs.push(p); },
  };
  const result = planWithLlm({ words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words, ...extra }, deps).catch((e: unknown) => ({ kind: "threw", e }) as const);
  return result.then((r) => ({ r: r as any, sends, proofs }));
}

describe("the catalog gives one company noun today (the evidence path exists)", () => {
  it("companyNounOf(catalog) is «شركة»", () => { expect(companyNounOf(catalog.endpoints)?.singular).toBe("شركة"); });
});

describe("D-0468 2 through the planner (0 sends on every question)", () => {
  it("counter: «عايز ١٠ شركات برمجيات» → proof 10, no count question", async () => {
    const { r, proofs } = await run("عايز ١٠ شركات برمجيات", planAnswer([companiesStep(10)], { value: 10, quote: "١٠ شركات", size_text: "" }));
    expect(proofs).toEqual([{ companies: 10 }]);
    expect(r.countAsk).toBeUndefined();
  });
  it("A1: «خمسة وعشرين شركة … بحد أقصى ٢٠ موظف» → Q[25], 0 sends", async () => {
    const words = "عايز خمسة وعشرين شركة برمجيات في مصر بحد أقصى ٢٠ موظف";
    const { r, sends, proofs } = await run(words, planAnswer([companiesStep(25)], { value: 25, quote: "خمسة وعشرين شركة", size_text: "بحد أقصى ٢٠ موظف" }));
    expect(r.kind).toBe("question");
    expect(r.options_ar).toEqual(["٢٥ شركة"]);
    expect(sends).toEqual([]);
    expect(proofs).toEqual([]);
  });
  it("A1b: the model reads 20 → open question, never 20", async () => {
    const words = "عايز خمسة وعشرين شركة برمجيات في مصر بحد أقصى ٢٠ موظف";
    const { r, sends } = await run(words, planAnswer([companiesStep(20)], { value: 20, quote: "٢٠", size_text: "بحد أقصى ٢٠ موظف" }));
    expect(r.kind).toBe("question");
    expect(r.options_ar).toEqual([]);
    expect(sends).toEqual([]);
  });
  it("range «عايز من ١٠ إلى حد أقصى ٢٠ شركة» → Q[10, 20]", async () => {
    const { r, sends } = await run("عايز من ١٠ إلى حد أقصى ٢٠ شركة", planAnswer([companiesStep(20)], { value: 20, quote: "٢٠ شركة", size_text: "" }));
    expect(r.options_ar).toEqual(["١٠ شركات", "٢٠ شركة"]);
    expect(sends).toEqual([]);
  });
  it("negation «مش ٢٠ شركة، ٢٥» → Q[20, 25]", async () => {
    const { r, sends } = await run("مش ٢٠ شركة، ٢٥", planAnswer([companiesStep(25)], { value: 25, quote: "٢٥", size_text: "" }));
    expect(r.options_ar).toEqual(["٢٠ شركة", "٢٥ شركة"]);
    expect(sends).toEqual([]);
  });
  it("size «١٠ شركات من ٥١ لـ٢٠٠ موظف» → Q[10]", async () => {
    const { r, sends } = await run("١٠ شركات من ٥١ لـ٢٠٠ موظف", planAnswer([companiesStep(10)], { value: 10, quote: "١٠ شركات", size_text: "من ٥١ لـ٢٠٠ موظف" }));
    expect(r.options_ar).toEqual(["١٠ شركات"]);
    expect(sends).toEqual([]);
  });
  it("B1 / R5 control: «عايز ٥٠ شركة سوفتوير في مصر» plans 50 with no question", async () => {
    const { r, proofs } = await run("عايز ٥٠ شركة سوفتوير في مصر", planAnswer([companiesStep(50)], { value: 50, quote: "٥٠ شركة", size_text: "" }));
    expect(proofs).toEqual([{ companies: 50 }]);
    expect(r.countAsk).toBeUndefined();
  });
  it("B1q (M29 fake): the same words with a quote lacking the count phrase → Q[50], 0 sends", async () => {
    const { r, sends, proofs } = await run("عايز ٥٠ شركة سوفتوير في مصر", planAnswer([companiesStep(50)], { value: 50, quote: "شركات سوفتوير", size_text: "" }));
    expect(r.options_ar).toEqual(["٥٠ شركة"]);
    expect(sends).toEqual([]);
    expect(proofs).toEqual([]);
  });
  it("D-0468 1: a catalog with no company noun → «١٠ شركات» is asked, 0 sends", async () => {
    const noNoun = { ...catalog, endpoints: catalog.endpoints.map((e) => (e.capability === "companies.search" ? { ...e, item_noun_ar: undefined } : e)) } as typeof catalog;
    expect(companyNounOf(noNoun.endpoints)).toBeNull();
    const { r, sends } = await run("عايز ١٠ شركات برمجيات", planAnswer([companiesStep(10)], { value: 10, quote: "١٠ شركات", size_text: "" }), {}, noNoun);
    expect(r.kind).toBe("question");
    expect(r.countAsk).toBeDefined();
    expect(sends).toEqual([]);
  });
});

describe("people per company (D-0467) and the stamped totals (D-0468 4)", () => {
  it("A16: «١٠ شركات بحد أقصى ٢٠٠ موظف» + a people step per 200 → combined question, 200 never proposed", async () => {
    const words = "عايز ١٠ شركات بحد أقصى ٢٠٠ موظف ومن كل شركة المديرين";
    const { r, sends } = await run(words, planAnswer([companiesStep(10), peopleStep(200)], { value: 10, quote: "١٠ شركات", size_text: "" }, { asked: true, title_ar: "المديرين", per_company: 200 }));
    expect(r.countAsk?.kind).toBe("combined");
    expect(JSON.stringify(r.countAsk?.values ?? [])).not.toContain("200");
    expect(sends).toEqual([]);
  });
  it("B13: «١٠ شركات … و٣ مديرين من كل شركة» → combined Q proposing 10 + 3", async () => {
    const words = "عايز ١٠ شركات عقارات في دبي و٣ مديرين من كل شركة";
    const { r, sends } = await run(words, planAnswer([companiesStep(10), peopleStep(3)], { value: 10, quote: "١٠ شركات", size_text: "" }, { asked: true, title_ar: "المديرين", per_company: 3 }));
    expect(r.countAsk?.values).toEqual([{ companies: 10, per_company: 3 }]);
    expect(sends).toEqual([]);
  });
  it("A15: a confirmed 10×3 stamps the people total 30 over a stale 80", () => {
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [companiesStep(10), peopleStep(8, 80)], company_ask: { value: 10, quote: "", size_text: "" },
      people_of_companies: { asked: true, title_ar: "المديرين", per_company: 8, per_company_text: "", companies_text: "", contact_kinds: [] } } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["x"], request: "x", ownWords: true, storedSizeSaid: [], countConfirmed: { companies: 10, per_company: 3 }, countRequestText: "x" }, catalog);
    expect(g.kind).toBe("pass");
    if (g.kind !== "pass") return;
    expect(g.proof).toEqual({ companies: 10, per_company: 3 });
    expect(g.value.steps.find((s) => s.key === "pp")?.count).toEqual({ total: 30, per_parent: 3, all: false });
    expect(g.value.steps.find((s) => s.key === "companies")?.count.total).toBe(10);
  });
  it("a company-only confirmation with a people step newly present → combined question", () => {
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [companiesStep(10), peopleStep(3)], company_ask: { value: 10, quote: "", size_text: "" } } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["x"], request: "x", ownWords: true, storedSizeSaid: [], countConfirmed: { companies: 10, per_company: null }, countRequestText: "x" }, catalog);
    expect(g.kind).toBe("ask");
    if (g.kind === "ask") expect(g.ask.kind).toBe("combined");
  });
  it("B21: two company roots → open question", () => {
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [companiesStep(10), { ...companiesStep(10), key: "c2" }] } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["عايز ١٠ شركات"], request: "x", ownWords: true, storedSizeSaid: [], countRequestText: "x" }, catalog);
    expect(g.kind === "ask" && g.ask.open).toBe(true);
  });
  it("B12: a non-company request is not gated", () => {
    const tweets = { ...companiesStep(50), platform: "x", capability: "x.search.posts" } as UnderstoodStep;
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [tweets] } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["عايز ٥٠ تغريدة"], request: "x", ownWords: true, storedSizeSaid: [], countRequestText: "x" }, catalog);
    expect(g).toMatchObject({ kind: "pass", proof: null });
  });
  it("B16 / M16: the chat rewrite is never read for a count (ownWords false)", () => {
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [companiesStep(20)], company_ask: { value: 20, quote: "٢٠ شركة", size_text: "" } } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["عايز ٢٠ شركة"], request: "عايز ٢٠ شركة", ownWords: false, storedSizeSaid: [], countRequestText: "عايز ٢٠ شركة" }, catalog);
    expect(g.kind).toBe("ask");
  });
  it("B19b: a failed stored-conditions read → a number off the noun is never offered (it may be the size)", async () => {
    const { r, sends } = await run("عايز ٢٠ شركة بحد أقصى ٥٠ موظف", planAnswer([companiesStep(20)], { value: 20, quote: "٢٠ شركة", size_text: "" }), { storedSizeSaid: null });
    expect(r.options_ar).toEqual(["٢٠ شركة"]);
    expect(sends).toEqual([]);
  });
  it("B19: a failed stored-conditions read counts as a size request (fail closed)", () => {
    const u = { decision: "plan", understanding_ar: "", accepts_available: false, steps: [companiesStep(10), peopleStep(3)], company_ask: { value: 10, quote: "١٠ شركات", size_text: "" },
      people_of_companies: { asked: true, title_ar: "المديرين", per_company: 3, per_company_text: "", companies_text: "", contact_kinds: [] } } as unknown as Understanding;
    const g = companyCountGate(u, { words: ["عايز ١٠ شركات و٣ مديرين من كل شركة"], request: "x", ownWords: true, storedSizeSaid: null, countRequestText: "x" }, catalog);
    expect(g.kind).toBe("ask");
  });
});

describe("A9 / M23: the gate runs AFTER the route check (a step the route moves into the company search is gated)", () => {
  const MAPS = JSON.parse(readFileSync(new URL("./fixtures/route-card/r1-understanding-maps.json", import.meta.url), "utf8")) as Record<string, unknown>;
  const TERMS = { kind: ["company", "business", "organization"], conditions: [{ name: "industry", synonyms: ["sector", "category", "keyword"] }, { name: "country", synonyms: ["location", "region", "nation"] }] };
  const OFFERED = { choice: "A", why: "industry and country can be filtered", understanding_ar: "قائمة شركات.", assumptions_ar: [] };
  function routed(understanding: Record<string, unknown>) {
    const sends: string[] = [];
    const model: PlannerModel = async ({ tool }) => tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(understanding)), costUsd: 0.001 }
      : tool.name === "route_terms" ? { input: TERMS, costUsd: 0 } : tool.name === "route_check" ? { input: OFFERED, costUsd: 0 } : null;
    const deps: LlmPlannerDeps = { model, catalog, access: NOT_ADMIN, today: "2026-12-05", probe: async (id) => { sends.push(id); throw new Error("send stopped by the test"); }, readPage: async () => null, accept: acceptOf(catalog, NOT_ADMIN) };
    return { deps, sends };
  }
  it("A9: «خمسة وعشرين مكتب محاسبة» on the map search, moved by the route into the company search → the count question, 0 sends", async () => {
    const words = "عايز خمسة وعشرين مكتب محاسبة في القاهرة";
    const w = routed(MAPS);
    const r = await planWithLlm({ words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words }, w.deps) as any;
    expect(r.kind).toBe("question");
    expect(r.countAsk).toBeDefined();
    expect(w.sends).toEqual([]);
  });
  it("A9c control: «عايز ٢٥ شركة …» with the model's quote → no count question, handed to the company path", async () => {
    const words = "عايز ٢٥ شركة محاسبة في القاهرة";
    const w = routed({ ...MAPS, company_count: { value: 25, quote: "٢٥ شركة", size_text: "" } });
    const r = await planWithLlm({ words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words }, w.deps) as any;
    expect(r.countAsk).toBeUndefined();
    expect(r).toMatchObject({ kind: "cannot", detail: "handed_over" });
  });
});

describe("M26: the check before a probe, reached alone (a root step the gate does not see as a company list, whose chosen tool lists companies)", () => {
  const LIST_ID = "tomba.companies.similar";
  const step: UnderstoodStep = { key: "domains", title_ar: "مواقع شركات البرمجيات", platform: "companies", capability: "companies.domain.find", parent: null, deliver: true,
    count: { total: 30, per_parent: null, all: false }, search_terms: ["برمجيات"], source: { kind: "account", value: "example.com" }, topic: "برمجيات", period: null };
  function picked(listId: string) {
    const sends: string[] = [];
    const model: PlannerModel = async ({ tool }) => tool.name === UNDERSTAND_TOOL ? { input: { decision: "plan", understanding_ar: "شركات.", accepts_available: false, missing: [], steps: [step] }, costUsd: 0.001 }
      : tool.name === "tool_choice" ? { input: { options: [{ endpoint_id: listId, params: { domain: "example.com" } }] }, costUsd: 0 } : null;
    const deps: LlmPlannerDeps = { model, catalog, access: NOT_ADMIN, today: "2026-12-05", probe: async (id) => { sends.push(id); throw new Error("send stopped by the test"); }, readPage: async () => null };
    return { deps, sends };
  }
  it("the gate before the route sees no company root; the chosen company search is NOT probed: the count question, 0 sends", async () => {
    expect(catalog.endpoints.some((e) => e.id === LIST_ID)).toBe(true);
    const w = picked(LIST_ID);
    const words = "عايز مواقع شركات برمجيات في مصر";
    const r = await planWithLlm({ words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words }, w.deps) as any;
    expect(r.kind).toBe("question");
    expect(r.countAsk).toBeDefined();
    expect(w.sends).toEqual([]);
  });
});

describe("p0push2 F1: the count question offers only the company item's own count (never another item's number)", () => {
  const newsStep = (key: string, total: number): UnderstoodStep => ({ key, title_ar: "أخبار الذكاء الاصطناعي", platform: "bing", capability: "bing.serp.news", parent: null, deliver: true,
    count: { total, per_parent: null, all: false }, search_terms: ["الذكاء الاصطناعي"], source: null, topic: "الذكاء الاصطناعي", period: null });
  const R11 = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
  it("must-pass R11: 25 companies + 50 news → the question offers 25 only; the news step keeps 50; 0 sends", async () => {
    const { r, sends } = await run(R11, planAnswer([companiesStep(25), newsStep("news", 50)], { value: 25, quote: "٢٥ شركة", size_text: "" }));
    expect(r.kind).toBe("question");
    expect(r.countAsk.values).toEqual([{ companies: 25, per_company: null }]);
    expect(r.understanding.steps.find((x: UnderstoodStep) => x.key === "news").count.total).toBe(50);
    expect(sends).toEqual([]);
  });
  it("F2 pin: the same request with the model's own keys («software_companies» / «ai_news») is gated by the step's structured fields (platform/capability), not its key: the same question, 0 sends", async () => {
    const { r, sends } = await run(R11, planAnswer([{ ...companiesStep(25), key: "software_companies" }, newsStep("ai_news", 50)], { value: 25, quote: "٢٥ شركة", size_text: "" }));
    expect(r.kind).toBe("question");
    expect(r.countAsk.values).toEqual([{ companies: 25, per_company: null }]);
    expect(sends).toEqual([]);
  });
  it("counter R13: «١٠ شركات + ٢٠٠ تقييم» never offers 200 companies", () => {
    const words = "عايز ١٠ شركات + ٢٠٠ تقييم";
    const u = { decision: "plan", understanding_ar: "", steps: [companiesStep(10), { ...newsStep("reviews", 200), capability: "companies.reviews", platform: "companies", parent: "companies", count: { total: 200, per_parent: null, all: false } }], company_ask: { value: 10, quote: "١٠ شركات", size_text: "" } } as unknown as Understanding;
    const g = companyCountGate(u, { words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words }, catalog);
    expect(g.kind).toBe("ask");
    if (g.kind === "ask") expect(g.ask.values.map((v) => v.companies)).toEqual([10]);
  });
  it("counter R8: «… ومدير من كل شركة والحد الأقصى ٢٠٠ موظف» never offers 200 per company (10 companies)", async () => {
    const words = "عايز ١٠ شركات برمجيات في مصر ومدير من كل شركة والحد الأقصى ٢٠٠ موظف";
    const { r } = await run(words, planAnswer([companiesStep(10), peopleStep(1)], { value: 10, quote: "١٠ شركات", size_text: "الحد الأقصى ٢٠٠ موظف" }, { asked: true, per_company: 1 }));
    expect(r.countAsk.kind).toBe("combined");
    expect(r.countAsk.values.map((v: { companies: number }) => v.companies)).toEqual([10]);
    expect(r.countAsk.values.some((v: { per_company: number | null }) => v.per_company === 200)).toBe(false);
  });
  it("counter R6: «١٠ شركات عقارات في دبي و٣ مديرين من كل شركة» still offers 10 + 3", async () => {
    const words = "عايز ١٠ شركات عقارات في دبي و٣ مديرين من كل شركة";
    const { r } = await run(words, planAnswer([companiesStep(10), peopleStep(3)], { value: 10, quote: "١٠ شركات", size_text: "" }, { asked: true, per_company: 3 }));
    expect(r.countAsk.values).toEqual([{ companies: 10, per_company: 3 }]);
  });
});

describe("p0push2 F1 (the worker's own count question)", () => {
  it("with the planner's understanding, the worker's question never offers another item's number (R11: 25 only, not the news 50)", () => {
    const words = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
    const news: UnderstoodStep = { key: "ai_news", title_ar: "أخبار", platform: "bing", capability: "bing.serp.news", parent: null, deliver: true, count: { total: 50, per_parent: null, all: false }, search_terms: [], source: null, topic: null, period: null };
    const u = { decision: "plan", understanding_ar: "", steps: [{ ...companiesStep(25), key: "software_companies" }, news] } as unknown as Understanding;
    const ask = workerCountAsk({ said: [words], storedSizeSaid: [], requestText: words, catalog, understanding: u, peopleWanted: false, proof: null });
    expect(ask.values.map((v) => v.companies)).toEqual([25]);
  });
  it("the company root's own count is never treated as another item's (a count not written before the noun is still offered)", () => {
    const words = "عايز شركات برمجيات عددها ٢٥";
    const u = { decision: "plan", understanding_ar: "", steps: [companiesStep(25)] } as unknown as Understanding;
    const ask = workerCountAsk({ said: [words], storedSizeSaid: [], requestText: words, catalog, understanding: u, peopleWanted: false, proof: null });
    expect(ask.values.map((v) => v.companies)).toEqual([25]);
  });
});

describe("p0push2 F2: a company root the gate does not see (any key, a non-company-list capability) cannot lead to a send or a hold without the proof", () => {
  const LIST_ID = "tomba.companies.similar";
  it("root keyed «software_companies» on a capability that is not a company list, whose chosen tool lists companies → the count question before any probe, 0 sends", async () => {
    const step: UnderstoodStep = { key: "software_companies", title_ar: "شركات البرمجيات", platform: "companies", capability: "companies.domain.find", parent: null, deliver: true,
      count: { total: 25, per_parent: null, all: false }, search_terms: ["برمجيات"], source: { kind: "account", value: "example.com" }, topic: "برمجيات", period: null };
    const sends: string[] = [];
    const model: PlannerModel = async ({ tool }) => tool.name === UNDERSTAND_TOOL ? { input: { decision: "plan", understanding_ar: "شركات.", accepts_available: false, missing: [], steps: [step] }, costUsd: 0.001 }
      : tool.name === "tool_choice" ? { input: { options: [{ endpoint_id: LIST_ID, params: { domain: "example.com" } }] }, costUsd: 0 } : null;
    const words = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
    const r = await planWithLlm({ words: [words], request: words, ownWords: true, storedSizeSaid: [], countRequestText: words }, { model, catalog, access: NOT_ADMIN, today: "2026-12-05", probe: async (id) => { sends.push(id); throw new Error("send stopped by the test"); }, readPage: async () => null }) as any;
    expect(r.kind).toBe("question");
    expect(r.countAsk).toBeDefined();
    expect(sends).toEqual([]);
  });
});
