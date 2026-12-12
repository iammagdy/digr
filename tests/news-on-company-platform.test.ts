import { describe, expect, it } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { B2B_OPERATIONS, buildCapabilityRegistry, discoverCapabilities, isOtherOperationCapability, operationOfCapability, researchNeedOf } from "../src/lib/agentMission/capabilities";
import { classifyNoCardEnd, sourcesAvailableOf } from "../src/lib/agentMission/refusal";
import { handsOverToB2B, acceptOf } from "../agent/src/llmPlanner/run";
import { planWithLlm, type LlmPlannerDeps, type PlannerModel } from "../agent/src/llmPlanner/planner";
import { needFromPlannerUnderstanding } from "../agent/src/runMission";
import { withCardAudit } from "../agent/src/cardAudit";

/**
 * DT-20261206-realestate-news-refusal. A live request, «اجمع لي ٢٠ خبر عن قطاع العقارات في مصر خلال آخر أسبوعين»: the planner filed the news step on the catalog's `companies` platform (company news is filed there), the hand-over read the
 * platform key, the company path read the step as a company list, the plan check refused every news stage, and the customer was told «مصادرنا لا تخدم هذا الطلب» with 32 sources available. The model is scripted (deterministic fixtures, NOT a measure of
 * the real model); these tests prove what CODE does with the step: no network, no provider call, no production row.
 */
const catalog = loadTregCatalog();
const registry = () => buildCapabilityRegistry(catalog, { isAllowed: () => true, webKeys: { firecrawl: true, contextdev: true } as never });
const WORDS = "اجمع لي ٢٠ خبر عن قطاع العقارات في مصر خلال آخر أسبوعين";
const step = (key: string, platform: string, capability: string, over: Record<string, unknown> = {}) => ({ key, title_ar: key, platform, capability, parent: null, deliver: true, count: { total: 20, per_parent: null, all: false }, source: null, topic: "العقارات في مصر", search_terms: ["العقارات"], period: { from: "2026-11-20", to: "2026-12-05" }, country: "EG", language: null, ...over });
const understood = (steps: unknown[], companyCount: { value: number; quote: string; size_text: string } | null = null) => ({
  decision: "plan", understanding_ar: "جمع ٢٠ خبرًا حديثًا عن قطاع العقارات في مصر خلال آخر أسبوعين.", assumptions_ar: [], missing: [], accepts_available: false, company_count: companyCount?.value ?? null, ...(companyCount ? { company_ask: companyCount } : {}),
  people_of_companies: { asked: false, title_ar: "", per_company: null, per_company_text: "", companies_text: "", contact_kinds: [] }, steps,
});
const row = (i: number) => ({ id: `n${i}`, title: `خبر ${i}`, url: `https://example.test/${i}`, publisher: "ناشر", published_date: "2026-12-01" });

describe("the registry says what a capability IS (structure, never a word of the customer)", () => {
  it("must-pass: company news is a news search; the capabilities of the company and people path are the company path's", () => {
    expect(operationOfCapability("companies.news")).toBe("web.search");
    for (const cap of ["companies.news", "web.search.news", "google.serp.news", "google.serp.maps", "x.search.posts"]) expect(isOtherOperationCapability(cap), cap).toBe(true);
    for (const cap of ["companies.search", "companies.businesses.search", "companies.emails.list", "companies.employees", "people.search", "people.decision_makers", "companies.enrich"]) expect(isOtherOperationCapability(cap), cap).toBe(false);
    expect([...B2B_OPERATIONS].sort()).toEqual(["companies.discover", "company.contacts", "company.enrich", "people.discover"]);
  });
  it("counter: a capability with no operation stays as it was (finders, lookups, company details are not «another operation»)", () => {
    for (const cap of ["people.email.find", "people.phone.find", "companies.lookup", "companies.funding", "companies.news.feed", "companies.news.detail", "", null, undefined]) expect(isOtherOperationCapability(cap as never), String(cap)).toBe(false);
  });
});

describe("the hand-over reads what the step does, not the platform key alone", () => {
  const over = (...s: Array<[string, string]>) => ({ steps: s.map(([platform, capability]) => ({ platform, capability })) });
  it("must-pass: a news step filed on the `companies` platform is NOT handed over; the same news on a web platform is not either", () => {
    expect(handsOverToB2B(over(["companies", "companies.news"]))).toBe(false);
    expect(handsOverToB2B(over(["web", "web.search.news"]))).toBe(false);
    expect(handsOverToB2B(over(["google", "google.serp.news"]))).toBe(false);
  });
  it("counter: everything the company path plans is handed over exactly as before", () => {
    expect(handsOverToB2B(over(["companies", "companies.search"]))).toBe(true);
    expect(handsOverToB2B(over(["companies", "companies.businesses.search"]))).toBe(true);
    expect(handsOverToB2B(over(["companies", "companies.emails.list"]))).toBe(true);
    expect(handsOverToB2B(over(["people", "people.search"]))).toBe(true);
    expect(handsOverToB2B(over(["people", "people.email.find"]))).toBe(true);
    expect(handsOverToB2B(over(["people", "people.phone.find"]))).toBe(true);
    expect(handsOverToB2B(over(["companies", "companies.lookup"]))).toBe(true);
    expect(handsOverToB2B({ steps: [{ platform: "companies" }, { platform: "people", capability: null }] })).toBe(true);
    expect(handsOverToB2B({ steps: [{ platform: "linkedin", capability: "linkedin.company.people" }] })).toBe(true);
  });
  it("counter: companies + news in ONE request is still the company path's (the news is its own item there)", () => {
    expect(handsOverToB2B(over(["companies", "companies.search"], ["companies", "companies.news"]))).toBe(true);
    expect(handsOverToB2B({ steps: [], people_of_companies: { asked: true } }, true)).toBe(true);
    expect(handsOverToB2B({ steps: [], people_of_companies: { asked: true } }, false)).toBe(false);
  });
});

describe("planWithLlm: the real-estate news request (the catalog is the real one; the model is scripted)", () => {
  async function plan(platform: string, capability: string, endpointId: string, params: Record<string, unknown>) {
    const answers: Record<string, unknown[]> = {
      request_plan: [understood([step("news", platform, capability)])],
      tool_choice: [{ options: [{ endpoint_id: endpointId, params, cursor_input: null, parent_input: null, more_params: [] }] }],
      field_map: [{ fields: { id: ["id"], title: ["title"], link: ["url"], source: ["publisher"], posted_at: ["published_date"] } }],
    };
    const model: PlannerModel = async ({ tool }) => { const next = (answers[tool.name] ?? []).shift(); return next === undefined ? null : { input: next as never, costUsd: 0.001 }; };
    const deps = {
      model, catalog, access: null, today: "2026-12-05", accept: acceptOf(catalog, null),
      probe: async () => ({ ok: true, call_id: "call_0001", http_status: 200, rows_in_page: 20, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "call_0001" }),
      readPage: async () => ({ output: { data: { items: Array.from({ length: 20 }, (_, i) => row(i)), nextCursor: null } } }),
    } as unknown as LlmPlannerDeps;
    return planWithLlm({ words: [WORDS], request: "" }, deps);
  }
  it("must-pass: the news step on the `companies` platform is planned: one news stage, 20 items, never handed over", async () => {
    const r = await plan("companies", "companies.news", "akta.companies.news", { industry: "real estate", countries: "EG", start_date: "2026-11-20", end_date: "2026-12-05", limit: 20 });
    expect(r.kind).toBe("plan");
    if (r.kind !== "plan") return;
    expect(r.plan.stages.map((s) => `${s.key}:${s.endpoint_id}:${s.planned_rows}`)).toEqual(["news:akta.companies.news:20"]);
    expect(r.plan.price.deliveredRows).toBe(20);
  });
  it("must-pass (the tourism case): the same news step on a web news source is still planned", async () => {
    const r = await plan("google", "google.serp.news", "crawl4ai.google.serp.news", { query: "السياحة في مصر", country: "EG", limit: 20 });
    expect(r.kind).toBe("plan");
    if (r.kind === "plan") expect(r.plan.stages.map((s) => s.endpoint_id)).toEqual(["crawl4ai.google.serp.news"]);
  });
  it("counter: a request for a LIST OF COMPANIES is still handed over (never planned here)", async () => {
    const model: PlannerModel = async ({ tool }) => (tool.name === "request_plan" ? { input: understood([step("companies", "companies", "companies.search", { count: { total: 25, per_parent: null, all: false } })], { value: 25, quote: "٢٥ شركة", size_text: "" }) as never, costUsd: 0.001 } : null);
    const r = await planWithLlm({ words: ["عايز ٢٥ شركة برمجيات في مصر"], request: "", countConfirmed: { companies: 25, per_company: null } }, { model, catalog, access: null, today: "2026-12-05", accept: acceptOf(catalog, null) } as unknown as LlmPlannerDeps);
    expect(r).toMatchObject({ kind: "cannot", detail: "handed_over" });
  });
});

describe("the legacy path, when a request does reach it, reads the news step as news (never as a company list)", () => {
  it("must-pass: companies/companies.news → a web need; its search stage is served by the sources that accept a query (an industry or a query), never by the one that needs a company domain", () => {
    const base = researchNeedOf({ request: WORDS, semantic: false });
    const need = needFromPlannerUnderstanding(base, understood([step("news", "companies", "companies.news")]) as never, { understoodPeople: null, forceCompaniesOnly: false, isRecoveryRetry: false } as never);
    expect(need.kind).toBe("web");
    const d = discoverCapabilities(need, registry());
    expect(d.status).toBe("supported");
    const search = d.stages.find((s) => s.stage.operation === "web.search")!;
    const ids = search.eligible.map((e) => e.id);
    expect(ids).toContain("akta.companies.news");
    expect(ids).not.toContain("treg.companies.news");
    expect(ids).not.toContain("predictleads.companies.news_events");
  });
  it("pin (Code Reviewer N1): the `hasWebStep` edit reads the registry's web operation, so a news or organic search filed on a google or bing platform now gives a web need (it was `unknown`); the companies list is untouched", () => {
    const base = researchNeedOf({ request: WORDS, semantic: false });
    const opts = { understoodPeople: null, forceCompaniesOnly: false, isRecoveryRetry: false } as never;
    for (const [platform, capability] of [["google", "google.serp.news"], ["google", "google.serp.organic"], ["bing", "bing.serp.organic"]] as const) {
      expect(needFromPlannerUnderstanding(base, understood([step("news", platform, capability)]) as never, opts).kind, `${platform}/${capability}`).toBe("web");
    }
  });
  it("counter: a companies list step still gives the companies need", () => {
    const base = researchNeedOf({ request: "عايز ٢٥ شركة برمجيات في مصر", semantic: false });
    const need = needFromPlannerUnderstanding(base, understood([step("companies", "companies", "companies.search", { count: { total: 25, per_parent: null, all: false } })]) as never, { understoodPeople: null, forceCompaniesOnly: false, isRecoveryRetry: false } as never);
    expect(need.kind).toBe("companies");
  });
});

describe("the card audit is for company cards: a news stage on the `companies` platform is not one", () => {
  it("must-pass: no audit model call for a plan whose only stage reads company news", async () => {
    let called = 0;
    const out = await withCardAudit({ plan: { stages: [{ key: "news", deliver: true, endpoint_id: "akta.companies.news", columns: [] }] } as never, said: [WORDS], model: (async () => { called += 1; return null; }) as never, catalog });
    expect(called).toBe(0);
    expect(out.outcome).toBe("skipped");
  });
});

describe("the honest end: our own plan refusals are never «our sources do not serve this» while the sources exist", () => {
  const base = { claim: "unsupported" as const, endedWithoutAnswer: false, calls: [], planRejections: { count: 3, last: "formal" as const } };
  it("must-pass: formal refusals, no real call, validated sources for every stage → internal (ours, flagged), reason names the count", () => {
    expect(classifyNoCardEnd({ ...base, sourcesAvailable: true })).toEqual({ cls: "internal", reason: "plan_invalid_after_3_rejections" });
  });
  it("counter: the same with no validated source (or not told) stays «unsupported»", () => {
    expect(classifyNoCardEnd({ ...base })).toEqual({ cls: "unsupported", reason: "not_served" });
    expect(classifyNoCardEnd({ ...base, sourcesAvailable: false })).toEqual({ cls: "unsupported", reason: "not_served" });
  });
  it("counter: a DATA refusal, no refusal at all, and rows-returned keep their classes", () => {
    expect(classifyNoCardEnd({ ...base, planRejections: { count: 2, last: "data" }, sourcesAvailable: true })).toEqual({ cls: "unsupported", reason: "not_served" });
    expect(classifyNoCardEnd({ claim: "unsupported", endedWithoutAnswer: false, calls: [], sourcesAvailable: true })).toEqual({ cls: "unsupported", reason: "not_served" });
    expect(classifyNoCardEnd({ ...base, calls: [{ status: "ok", rows_returned: 5 }] })).toEqual({ cls: "internal", reason: "plan_invalid_after_3_rejections" });
  });
});

describe("sourcesAvailableOf: true only when EVERY stage has a validated source (closes the `some` instead of `every` mutant)", () => {
  const stage = (n: number) => ({ eligible: Array.from({ length: n }, (_, i) => i) });
  it("one stage with sources and one without → false", () => { expect(sourcesAvailableOf({ stages: [stage(2), stage(0)] })).toBe(false); });
  it("every stage with sources → true", () => { expect(sourcesAvailableOf({ stages: [stage(1), stage(3)] })).toBe(true); });
  it("no stages → false", () => { expect(sourcesAvailableOf({ stages: [] })).toBe(false); });
  it("no discovery (null or undefined) → false", () => { expect(sourcesAvailableOf(null)).toBe(false); expect(sourcesAvailableOf(undefined)).toBe(false); });
});
