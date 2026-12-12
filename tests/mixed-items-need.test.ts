import { describe, expect, it, vi } from "vitest";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { PEOPLE_OF_COMPANY_CAPABILITIES } from "../src/lib/agentMission/childSources";
import { buildCapabilityRegistry, discoverCapabilities, needOfUnderstoodItems, stagesOfNeed, type ResearchNeed } from "../src/lib/agentMission/capabilities";
import { needFromPlannerUnderstanding } from "../agent/src/runMission";
import { carriesOtherItems, carriesSeveralItems, itemRootsOf, objectivesOfUnderstanding, settledForCompaniesOnly } from "../agent/src/understoodItems";
import type { UnderstoodStep, Understanding } from "../agent/src/llmPlanner/planner";
import { capabilitiesOf } from "../agent/src/llmPlanner/catalogView";
import { NOT_ADMIN } from "./helpers/agentHarness";

/**
 * DT-20261205-mixed-items. «٢٥ شركة و٥٠ خبر»: every understood item is its own chain of stages with its own count; a count answer never means «drop the other items». Pure: synthetic understandings (the planning model's
 * structured steps), the real catalog and registry, no model, no network.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const COMPANIES_CAP = "companies.search";
const NEWS_CAP = "web.search.news";
const REVIEWS_CAP = "google.maps.reviews";
const PEOPLE_CAP = [...PEOPLE_OF_COMPANY_CAPABILITIES].sort().find((c) => capabilitiesOf(catalog, NOT_ADMIN, c.split(".")[0]).has(c))!;

const step = (key: string, platform: string, capability: string, total: number | null, parent: string | null = null, over: Partial<UnderstoodStep> = {}): UnderstoodStep => ({
  key, title_ar: key, platform, capability, parent, deliver: true, count: { total, per_parent: null, all: false }, search_terms: [], source: null, topic: null, period: null, ...over,
});
const companies = (n: number | null = 25) => step("companies", "companies", COMPANIES_CAP, n);
const news = (n: number | null = 50) => step("news", "web", NEWS_CAP, n);
const reviews = (n: number | null = 200) => step("reviews", "google", REVIEWS_CAP, n);
const people = (per = 3) => step("pp", PEOPLE_CAP.split(".")[0], PEOPLE_CAP, 30, "companies", { count: { total: 30, per_parent: per, all: false } });
const understanding = (steps: UnderstoodStep[], extra: Record<string, unknown> = {}): Understanding => ({ decision: "plan", understanding_ar: "x", accepts_available: false, steps, ...extra } as unknown as Understanding);

const base: ResearchNeed = {
  kind: "companies", platforms: [], comments: false, replies: false, reviews: false, websites: false, contacts: { email: false, phone: false }, people: false, count: 50,
  conditions: { period: false, country: false, language: false }, privacy: "ok", unsupportedPlatform: null, topic: "شركات برمجيات خبر الذكاء", source: "words",
};
const opts = (over: Partial<Parameters<typeof needFromPlannerUnderstanding>[2]> = {}) => ({ understoodPeople: null, understoodCompanies: undefined, forceCompaniesOnly: false, isRecoveryRetry: false, ...over });
const registry = () => buildCapabilityRegistry(catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never });
const volumes = (n: ResearchNeed) => Object.fromEntries(stagesOfNeed(n).map((s) => [s.key, s.volume]));

describe("the items of an understanding (structured steps only)", () => {
  it("must-pass: companies + news are two items; companies + reviews are two items", () => {
    expect(carriesSeveralItems(understanding([companies(), news()]))).toBe(true);
    expect(carriesSeveralItems(understanding([companies(10), reviews(200)]))).toBe(true);
  });
  it("counter: companies only, companies + people (10 + 30) and one non-company item are ONE item", () => {
    expect(carriesSeveralItems(understanding([companies()]))).toBe(false);
    expect(carriesSeveralItems(understanding([companies(10), people(3)]))).toBe(false);
    expect(carriesSeveralItems(understanding([news()]))).toBe(false);
    expect(carriesOtherItems(understanding([companies(), people()]))).toBe(false);
  });
  it("counter: a people step written with NO parent still belongs to the companies (never an item of its own)", () => {
    const orphan = { ...people(), parent: null };
    expect(carriesSeveralItems(understanding([companies(10), orphan]))).toBe(false);
    expect(objectivesOfUnderstanding(understanding([companies(10), orphan])).objectives.find((o) => o.id === "pp")?.parent).toBe("companies");
  });
  it("a step no data operation serves is an item and an unsupported objective (never dropped); two company lists stay «companies only»", () => {
    const odd = step("odd", "amazon", "amazon.search.products", 5);
    expect(carriesOtherItems(understanding([companies(), odd]))).toBe(true);
    expect(objectivesOfUnderstanding(understanding([companies(), odd])).objectives.map((o) => o.operation)).toEqual(["companies.discover", "unsupported"]);
    expect(carriesOtherItems(understanding([companies(10), { ...companies(10), key: "companies2" }]))).toBe(false);
  });
  it("the items are the root steps in the understanding's order, whatever the order they were written in", () => {
    expect(itemRootsOf(understanding([news(), companies()])).map((s) => s.key)).toEqual(["news", "companies"]);
  });
  it("each root item keeps its own count (not «all», not null)", () => {
    expect(objectivesOfUnderstanding(understanding([companies(25), news(50)])).counts).toEqual({ companies: 25, news: 50 });
    expect(objectivesOfUnderstanding(understanding([companies(25), news(null)])).counts).toEqual({ companies: 25 });
    expect(objectivesOfUnderstanding(understanding([companies(25), { ...news(50), count: { total: 50, per_parent: null, all: true } }])).counts).toEqual({ companies: 25 });
  });
});

describe("«the request settled for the companies only» is never said of a request with another item", () => {
  const a = (understanding: Understanding | null, over: Partial<Parameters<typeof settledForCompaniesOnly>[0]> = {}) => settledForCompaniesOnly({ force: false, hasAnswer: true, isRecoveryRetry: false, understoodPeople: null, understanding, ...over });
  it("must-pass: companies + news after the count answer → NOT settled for the companies only (so no false line, and the plan check sees the news)", () => {
    expect(a(understanding([companies(), news()]))).toBe(false);
    expect(a(understanding([companies(), news()]), { force: true })).toBe(false);
  });
  it("counter: companies only after an answer, or after the explicit choice, is settled as today; no answer is not", () => {
    expect(a(understanding([companies()]))).toBe(true);
    expect(a(understanding([companies()]), { hasAnswer: false, force: true })).toBe(true);
    expect(a(understanding([companies()]), { hasAnswer: false })).toBe(false);
    expect(a(null)).toBe(true);
  });
  it("counter: a people ask, or the retry of the people, is never settled for the companies only", () => {
    expect(a(understanding([companies(), people()]), { understoodPeople: { title_ar: "المديرين" } })).toBe(false);
    expect(a(understanding([companies()]), { isRecoveryRetry: true })).toBe(false);
  });
});

describe("needFromPlannerUnderstanding: every understood item is carried forward", () => {
  it("must-pass «٢٥ شركة و٥٠ خبر»: a mixed need with two chains; volumes 25 and 50 (not the one count 50 on the first chain)", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(25), news(50)]), opts({ understoodCompanies: { title_ar: "x", topic: null, search_terms: [], country: null, expected_rows: 25 } }));
    expect(n.kind).toBe("mixed");
    expect((n.objectives ?? []).map((o) => [o.id, o.operation, o.parent])).toEqual([["companies", "companies.discover", null], ["news", "web.search", null]]);
    expect(volumes(n)).toEqual({ companies: 25, web_results: 50 });
    expect(n.unresolved).toEqual([]);
  });
  it("must-pass «١٠ شركات + ٢٠٠ تقييم»: two chains (companies, reviews of places), volumes 10 and 200 (AMEND-1 N2: the 200 follows the reviews under the added places stage; the bridge carries no count)", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(10), reviews(200)]), opts());
    expect(n.kind).toBe("mixed");
    const stages = stagesOfNeed(n);
    expect(stages.filter((s) => s.parentKey === null).map((s) => s.operation)).toEqual(["companies.discover", "places.discover"]);
    expect(volumes(n).companies).toBe(10);
    expect(stages.find((s) => s.operation === "places.reviews")?.parentKey).toBe("places");
    expect(stages.find((s) => s.operation === "places.reviews")?.volume).toBe(200);
    expect(stages.find((s) => s.operation === "places.discover")?.volume).toBeNull();
    expect(stages.filter((s) => s.item === true).map((s) => s.operation)).toEqual(["companies.discover", "places.reviews"]);
  });
  it("the order of the items does not matter: news first, companies second → the same two counts", () => {
    const n = needFromPlannerUnderstanding(base, understanding([news(50), companies(25)]), opts());
    expect(volumes(n)).toEqual({ web_results: 50, companies: 25 });
  });
  it("three items (companies + news + reviews) → three chains", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(25), news(50), reviews(200)]), opts());
    expect(stagesOfNeed(n).filter((s) => s.parentKey === null)).toHaveLength(3);
  });
  it("companies + people + news: the people hang on the companies, the news is its own chain; the people asked by the answer without a people step are added", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(10), people(3), news(50)]), opts({ understoodPeople: { title_ar: "المديرين" } as never }));
    expect(stagesOfNeed(n).map((s) => [s.key, s.parentKey])).toEqual([["companies", null], ["company_people", "companies"], ["web_results", null]]);
    const noStep = needFromPlannerUnderstanding(base, understanding([companies(10), news(50)]), opts({ understoodPeople: { title_ar: "المديرين" } as never }));
    expect(stagesOfNeed(noStep).map((s) => s.operation)).toEqual(["companies.discover", "people.discover", "web.search"]);
  });
  it("an explicit «without the people» choice drops ONLY the people stage: the news stays (never «companies only»)", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(10), people(3), news(50)]), opts({ forceCompaniesOnly: true }));
    expect(stagesOfNeed(n).map((s) => s.operation)).toEqual(["companies.discover", "web.search"]);
  });
  it("counter: companies only → exactly the need of today (one chain, no objectives, the one count)", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(25)]), opts({ understoodCompanies: { title_ar: "x", topic: null, search_terms: [], country: null, expected_rows: 25 } }));
    expect(n.kind).toBe("companies");
    expect(n.objectives).toBeUndefined();
    expect(n.count).toBe(50);
    expect(volumes(n)).toEqual({ companies: 50 });
  });
  it("counter: companies + people per company (10 + 30) → exactly the need of today (companies with people, no objectives)", () => {
    const n = needFromPlannerUnderstanding({ ...base, count: 10 }, understanding([companies(10), people(3)]), opts({ understoodPeople: { title_ar: "المديرين" } as never }));
    expect(n).toMatchObject({ kind: "companies", people: true });
    expect(n.objectives).toBeUndefined();
    expect(stagesOfNeed(n).map((s) => s.key)).toEqual(["companies", "company_people"]);
  });
  it("counter: a single non-company item → the need of today", () => {
    const n = needFromPlannerUnderstanding({ ...base, kind: "unknown", count: 50 }, understanding([news(50)]), opts());
    expect(n.objectives).toBeUndefined();
  });
  it("counter: the brief-mode reading (objectives from the chat) keeps its one count on the first chain (no itemCount anywhere)", () => {
    const viaBrief = needOfUnderstoodItems([], {}, base.conditions);
    expect(viaBrief.objectives ?? []).toEqual([]);
    const objs = objectivesOfUnderstanding(understanding([companies(25), news(50)])).objectives;
    const withoutCounts = needOfUnderstoodItems(objs, {}, base.conditions);
    expect((withoutCounts.objectives ?? []).some((o) => o.itemCount !== undefined)).toBe(false);
  });
});

describe("discovery of the mixed need (real catalog and registry)", () => {
  it("must-pass: both chains are served, each with a validated capability, volumes 25 and 50", () => {
    const n = needFromPlannerUnderstanding(base, understanding([companies(25), news(50)]), opts());
    const d = discoverCapabilities(n, registry());
    expect(d.status).toBe("supported");
    expect(d.stages.map((s) => [s.stage.key, s.stage.volume, s.eligible.length > 0])).toEqual([["companies", 25, true], ["web_results", 50, true]]);
  });
  it("counter: a news source nobody can serve → partial, the reason and the closed scope in the messages (the part is named, the companies stay)", () => {
    const noWeb = buildCapabilityRegistry({ ...catalog, endpoints: catalog.endpoints.filter((e) => !/^(web\.search|google\.serp\.news|google\.serp\.organic|bing\.serp\.organic|web\.search\.news|companies\.news)$/.test(e.capability ?? "")) } as typeof catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never });
    const d = discoverCapabilities(needFromPlannerUnderstanding(base, understanding([companies(25), news(50)]), opts()), noWeb);
    expect(d.status).toBe("partial");
    expect(d.unsupported.map((u) => u.operation)).toEqual(["web.search"]);
    expect(d.messageAr).toContain("لا نقدر حاليًا على جمع");
    expect(d.alternativeAr).toContain("هل يناسبك هذا النطاق");
    expect(d.stages.find((s) => s.stage.key === "companies")?.selected).not.toBeNull();
  });
  it("counter: a step no operation serves → partial with the unresolved sentence, the companies stay", () => {
    const d = discoverCapabilities(needFromPlannerUnderstanding(base, understanding([companies(25), step("odd", "amazon", "amazon.search.products", 5)]), opts()), registry());
    expect(d.status).toBe("partial");
    expect(d.messageAr).toContain("جزءًا منه لا يطابق");
    expect(d.alternativeAr).toContain("بدون هذا الجزء");
  });
});
