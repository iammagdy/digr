import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDriver, type FakeStep } from "../agent/src/fakeDriver";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { CAPABILITY_SCOPE_OPTIONS_AR, ITEMS_SCOPE_OPTIONS_AR, itemsScopeQuestionOf, needFromPlannerUnderstanding, runPlanning } from "../agent/src/runMission";
import { readRunState } from "../agent/src/runState";
import { listedStageKeysOf, runEngine } from "../agent/src/engine/run";
import { UNDERSTAND_TOOL } from "../agent/src/llmPlanner/prompts";
import type { UnderstoodStep, Understanding } from "../agent/src/llmPlanner/planner";
import { buildCapabilityRegistry, discoverCapabilities, stagesOfNeed, unplannedItemStages, type ResearchNeed } from "../src/lib/agentMission/capabilities";
import { CAPABILITY_DISCOVERY_FLAG_KEY } from "../src/lib/agentMission/capabilities";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { itemKeysOfStages, stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { carriedRevision, priceMissionByCode, type MissionPriceResult } from "../src/lib/agentMission/price";
import { planStageWeights, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { chargeForDelivered } from "../src/lib/agentMission/price";
import { loadTregCatalog } from "../src/lib/treg/catalog";
import { NOT_ADMIN, USER_ID, fakeRecorder, makeHarness, tregResult } from "./helpers/agentHarness";
import { buildTools } from "../agent/src/tools";
import { itemStageWeightsOf } from "../src/lib/agentMission/stageWeights";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { COMPANIES, SLUGS, ccolumns, linkedinOf, why } from "./helpers/a1World";
import { callIds, lastOutputId, type Results } from "./helpers/agentFakeWorld";
import { firstOutputId } from "./helpers/agentRelevance";
import { seedCountConfirmation } from "./helpers/countSeed";

/**
 * DT-20261205-mixed-items AMEND-1 (Gate 1 r1: HoCR P0-1, P0-2; Code Reviewer N1, N2). Synthetic stages, ids and rows only; the money is the fake client; no provider or model is called.
 * P0-1: a card of several understood items is the sum of its items, each priced exactly as its own one-item card (its tariff, its free rule); a one-item card and an all-free card are priced as before.
 * P0-2: an item keeps its count under a parent the chain adds, and a plan covers each item by its own delivered stage with its count (a bridge covers nothing).
 * N1: no path publishes a card that drops an understood item: the customer chooses (continue with what is covered, priced; or cancel), nothing held.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());
const catalog = loadTregCatalog();

// ------------------------------------------------------------------------------------------------ P0-1 pricing
const stage = (key: string, rows: number, usd: number, parent_key: string | null = null, endpoint_id = `fixture.${key}`): PricedStage => ({
  key, title_ar: "عناصر", planned_rows: rows, expected_rows: rows, parent_key, deliver: true, endpoint_id,
  columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: usd,
} as unknown as PricedStage);
const alone = (st: PricedStage[]): MissionPriceResult => priceMissionByCode(stagePriceInputs(st));
const byItems = (st: PricedStage[]): MissionPriceResult => priceMissionByCode(stagePriceInputs(st), { byItems: true });
const basket = (st: PricedStage[]): MissionPriceResult => priceMissionByCode(stagePriceInputs(st));
const PAID = () => stage("companies", 25, 0.0004);
const FREE = () => stage("news", 1, 0);

describe("P0-1: a card of several items is the sum of its items, each priced as its own card", () => {
  it("must-pass paid + free: max and reserve are the standalone sums (HoCR 127/146 + 6/7 = 133/153), never the basket's 199/228", () => {
    const a = alone([PAID()]);
    const b = alone([FREE()]);
    expect([a.maxChargePoints, a.reservePoints, b.maxChargePoints, b.reservePoints]).toEqual([127, 146, 6, 7]);
    expect(b.providerFree).toBe(true);
    const card = byItems([PAID(), FREE()]);
    expect([card.maxChargePoints, card.reservePoints]).toEqual([133, 153]);
    expect(card.items?.map((i) => [i.stageKeys, i.maxChargePoints, i.reservePoints, i.providerFree ?? false])).toEqual([[["companies"], 127, 146, false], [["news"], 6, 7, true]]);
    // Gate 2 r1 (D-0542): the one unit is the items' EXACT units over the rows (never their rounded-up charges), so a full delivery charges at most the sum, and under one point less per extra item
    expect(chargeForDelivered(card.deliveredRows, card.unitPricePoints)).toBe(132);
    // the basket (every card that is not several understood items, and every quote before this) is unchanged
    expect([basket([PAID(), FREE()]).maxChargePoints, basket([PAID(), FREE()]).reservePoints]).toEqual([199, 228]);
  });
  it("must-pass two paid items: the sum of the two standalone cards", () => {
    const x = stage("companies", 10, 0.00894);
    const y = stage("news", 10, 0.049);
    const card = byItems([x, y]);
    expect(card.maxChargePoints).toBe(alone([x]).maxChargePoints + alone([y]).maxChargePoints);
    expect(card.reservePoints).toBe(alone([x]).reservePoints + alone([y]).reservePoints);
    expect(card.deliveredRows).toBe(20);
    // Gate 2 r1 (D-0542): exact units, so the full charge is the sum less under one point per extra item (3330 of 3331)
    expect(chargeForDelivered(20, card.unitPricePoints)).toBe(card.maxChargePoints - 1);
  });
  it("an item with a child (companies → people) is priced as its own two-stage card inside the sum", () => {
    const companies = stage("companies", 10, 0.002);
    const people = stage("people", 30, 0.01, "companies");
    const news = stage("news", 50, 0.001);
    const card = byItems([companies, people, news]);
    expect(card.maxChargePoints).toBe(alone([companies, people]).maxChargePoints + alone([news]).maxChargePoints);
    expect(card.items?.map((i) => i.stageKeys)).toEqual([["companies", "people"], ["news"]]);
  });
  it("must-pass counter: a one-item card is unchanged to the point (with or without the flag)", () => {
    for (const st of [[PAID()], [stage("companies", 10, 0.002), stage("people", 30, 0.01, "companies")]]) {
      expect(byItems(st)).toEqual(alone(st));
      expect(byItems(st).items).toBeUndefined();
    }
    expect(itemKeysOfStages([PAID()])).toBeNull();
  });
  it("must-pass counter: an all-free card keeps the one free basket, as today", () => {
    const st = [stage("companies", 5, 0), stage("news", 7, 0)];
    expect(byItems(st)).toEqual(basket(st));
    expect(byItems(st).providerFree).toBe(true);
  });
  it("a stored card re-prices as it was sealed: by items when it carries its items, as the basket when it was quoted before (generation marker)", () => {
    const st = [PAID(), FREE()];
    const sealed = { stages: st, price: byItems(st) } as unknown as PricedPlan;
    expect(carriedRevision(sealed.price).byItems).toBe(true);
    expect(repriceStoredPlan(sealed)).toEqual(sealed.price);
    const old = { stages: st, price: basket(st) } as unknown as PricedPlan;
    expect(carriedRevision(old.price).byItems).toBe(false);
    expect(repriceStoredPlan(old)).toEqual(old.price);
  });
  it("settlement: each item is charged its own price for what it delivered (full = the sum; a short item never costs more than its own card)", () => {
    const x = stage("companies", 10, 0.00894);
    const y = stage("news", 10, 0.049);
    const plan = { stages: [x, y], price: byItems([x, y]) } as unknown as PricedPlan;
    const w = planStageWeights(plan)!;
    const unitOf = (k: string) => plan.price.items!.find((i) => i.stageKeys.includes(k))!.unitPricePoints;
    // Gate 2 r1 (D-0542): each stage weighs its OWN item's EXACT unit (56.32 and 276.65 points, in nano-points), never its rounded-up charge / rows (564/10) nor the basket's cost weights
    expect([unitOf("companies"), unitOf("news")]).toEqual([56.32, 276.65]);
    expect(w).toEqual({ companies: { w: 56_320_000_000, rows: 10 }, news: { w: 276_650_000_000, rows: 10 } });
    expect(w).toEqual(itemStageWeightsOf(plan, plan.price.items!));
    const charge = (c: number, n: number) => weightedSettlementCharge({ unitPricePoints: plan.price.unitPricePoints, weights: w, billable: { companies: c, news: n }, reservedPoints: plan.price.reservePoints });
    expect(charge(10, 10)).toBe(plan.price.maxChargePoints - 1);
    for (const [c, n] of [[10, 5], [5, 10], [0, 10], [10, 0], [3, 7]]) expect(charge(c, n), `${c}+${n}`).toBeLessThanOrEqual(Math.ceil(c * unitOf("companies") + n * unitOf("news")));
    // only the dearer item delivered: its own price, lowered further by the card's one-unit term (the existing D-0429 min), never above it
    expect(charge(0, 10)).toBe(Math.min(Math.ceil(10 * unitOf("news")), Math.ceil(10 * plan.price.unitPricePoints)));
    expect(charge(10, 0)).toBe(Math.ceil(10 * unitOf("companies")));
  });
  it("approval: the code prices the card again item by item; the quote carries each stage's own weight and the hold is the sum", async () => {
    const x = stage("companies", 10, 0.00894);
    const y = stage("news", 10, 0.049);
    const plan = { summary_ar: "شركات وأخبار", stages: [x, y], price: byItems([x, y]) } as unknown as PricedPlan;
    const money = fakeMoneyClient({ balance: 10_000 });
    const r = await approveMission(money.client, { id: "msn_amend_a", user_id: "fixture-user", plan });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.reservePoints).toBe(alone([x]).reservePoints + alone([y]).reservePoints);
    const quote = money.calls.find((c) => c.name === "create_quote_atomic");
    expect(quote?.args.p_items[0].stageWeights).toEqual(planStageWeights(plan));
    // a stored item price that is not the code's is refused (nothing held)
    const tampered = { ...plan, price: { ...plan.price, items: plan.price.items!.map((i, k) => (k === 0 ? { ...i, maxChargePoints: i.maxChargePoints + 1 } : i)) } } as PricedPlan;
    const money2 = fakeMoneyClient({ balance: 10_000 });
    expect((await approveMission(money2.client, { id: "msn_amend_b", user_id: "fixture-user", plan: tampered })).ok).toBe(false);
    expect(money2.calls.map((c) => c.name)).toEqual([]);
  });
  it("the engine runs a tariffed item of the card under its own funded schedule (no tariff: nothing listed)", () => {
    const plan = { stages: [PAID(), FREE()], price: { ...byItems([PAID(), FREE()]), items: [{ stageKeys: ["companies"], deliveredRows: 25, unitPricePoints: 5, maxChargePoints: 125, reservePoints: 125, listedRate: { unitPoints: 5, nounAr: "شركة" } }, { stageKeys: ["news"], deliveredRows: 1, unitPricePoints: 6, maxChargePoints: 6, reservePoints: 7 }] } } as unknown as PricedPlan;
    expect([...listedStageKeysOf(plan)]).toEqual(["companies"]);
    expect([...listedStageKeysOf({ price: byItems([PAID(), FREE()]) } as unknown as PricedPlan)]).toEqual([]);
  });
  it("the engine never runs a tariffed item of the card without its funded schedule: that stage waits for a new plan, no page is read", async () => {
    const st = { ...PAID(), engine: { kind: "fixture" } } as unknown as PricedStage;
    const plan = { stages: [st, FREE()], price: { ...byItems([PAID(), FREE()]), items: [{ stageKeys: ["companies"], deliveredRows: 25, unitPricePoints: 5, maxChargePoints: 125, reservePoints: 125, listedRate: { unitPoints: 5, nounAr: "شركة" } }, { stageKeys: ["news"], deliveredRows: 1, unitPricePoints: 6, maxChargePoints: 6, reservePoints: 7 }] } } as unknown as PricedPlan;
    const gateway = new Proxy({}, { get: () => { throw new Error("no page may be read"); } });
    const items = { counts: () => ({ accepted: 0, new: 0, duplicates: 0, pending: 0 }), stage: () => ({ sourceRows: 0 }), commit: async () => undefined, pending: () => [] };
    const out = await runEngine({ items, plan, gateway, onlyStages: new Set(["companies"]), store: createMemoryStore(), missionId: "msn_amend_engine", sandbox: async () => { throw new Error("no code"); }, addEvent: async () => undefined, deadlineMs: Date.now() + 60_000 } as never);
    expect(out.stops).toEqual({ companies: "need_new_plan" });
  });
});

// ------------------------------------------------------------------------------------------------ P0-2 coverage
const ustep = (key: string, platform: string, capability: string, total: number | null, parent: string | null = null): UnderstoodStep => ({
  key, title_ar: key, platform, capability, parent, deliver: true, count: { total, per_parent: null, all: false }, search_terms: [], source: null, topic: null, period: null,
} as UnderstoodStep);
const understanding = (steps: UnderstoodStep[]): Understanding => ({ decision: "plan", understanding_ar: "x", accepts_available: false, steps } as unknown as Understanding);
const base: ResearchNeed = {
  kind: "companies", platforms: [], comments: false, replies: false, reviews: false, websites: false, contacts: { email: false, phone: false }, people: false, count: 50,
  conditions: { period: false, country: false, language: false }, privacy: "ok", unsupportedPlatform: null, topic: null, source: "words",
};
const opts = { understoodPeople: null, understoodCompanies: undefined, forceCompaniesOnly: false, isRecoveryRetry: false };
function discovered(steps: UnderstoodStep[], cat = catalog) {
  const h = makeHarness({ phase: "planning" });
  const need = needFromPlannerUnderstanding(base, understanding(steps), opts);
  const d = discoverCapabilities(need, buildCapabilityRegistry(cat ?? h.catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never }));
  const at = (key: string) => d.stages.find((s) => s.stage.key === key)!;
  const plan = (key: string, stageKey: string, rows: number, parent: string | null = null, deliver = true) => ({ key, endpoint_id: at(stageKey).eligible[0].id, parent_key: parent, expected_rows: rows, deliver });
  return { need, d, at, plan };
}
/** The catalog less exactly the sources discovery finds for the places the reviews hang under (no name list): the reviews capability stays listed, but no plan can deliver the reviews. */
function noReviews() {
  const { d } = discovered([CO(10), REV(200)]);
  const ids = new Set(d.stages.find((s) => s.stage.operation === "places.discover")!.eligible.map((e) => e.id));
  expect(ids.size).toBeGreaterThan(0);
  const endpoints = catalog.endpoints.filter((e) => !ids.has(e.id));
  return { ...catalog, count: endpoints.length, endpoints, byId: new Map(endpoints.map((e) => [e.id, e] as const)) } as typeof catalog;
}
const CO = (n = 10) => ustep("companies", "companies", "companies.search", n);
const REV = (n = 200) => ustep("reviews", "google", "google.maps.reviews", n);

describe("P0-2: each item's count follows it, and a plan covers each item by its own stage with its count", () => {
  it("the propose_plan guard sends back an item planned with another count (naming the count) and an item stage that is not delivered (the full plan: TP's «BOTH items» counter)", async () => {
    const h = makeHarness({ phase: "planning" });
    const u = understanding([ustep("companies", "companies", "companies.search", 25), ustep("news", "web", "web.search.news", 50)]);
    const d = discoverCapabilities(needFromPlannerUnderstanding(base, u, opts), buildCapabilityRegistry(h.catalog, { isAllowed: () => true, webKeys: { firecrawl: false, contextdev: false } as never }));
    h.ctx.capabilities = d;
    h.ctx.plannerUnderstanding = u as never;
    const idOf = (k: string) => d.stages.find((s) => s.stage.key === k)!.eligible[0].id;
    const newsKey = d.stages.find((s) => s.stage.key !== "companies")!.stage.key;
    const st = (key: string, stageKey: string, rows: number, deliver = true) => ({ key, title_ar: key, endpoint_id: idOf(stageKey), expected_rows: rows, parent_key: null, deliver, columns: [{ key: "name", title_ar: "الاسم" }] });
    const propose = (stages: unknown[]) => buildTools(h.ctx).find((t) => t.name === "propose_plan")!.handler({ summary_ar: "ستحصل على الشركات والأخبار.", stages }) as Promise<{ ok: boolean; issues?: string[] }>;
    const short = await propose([st("companies", "companies", 25), st("news", newsKey, 20)]);
    expect(short.ok).toBe(false);
    expect(short.issues?.join(" ")).toContain("plan exactly 50");
    const hidden = await propose([st("companies", "companies", 25), st("news", newsKey, 50, false)]);
    expect(hidden.ok).toBe(false);
    expect(hidden.issues?.join(" ")).not.toContain("plan exactly");
  });
  it("must-pass «١٠ شركات + ٢٠٠ تقييم»: the reviews stage carries 200 under the added places stage; the places bridge carries no count", () => {
    const { need, d } = discovered([CO(10), REV(200)]);
    const stages = stagesOfNeed(need);
    expect(Object.fromEntries(stages.map((s) => [s.operation, s.volume]))).toEqual({ "companies.discover": 10, "places.discover": null, "places.reviews": 200 });
    expect(d.stages.filter((s) => s.stage.item === true).map((s) => [s.stage.operation, s.stage.itemId])).toEqual([["companies.discover", "companies"], ["places.reviews", "reviews"]]);
  });
  it("a place-only bridge does not cover the reviews; the reviews stage with 200 does; with another count it does not", () => {
    const { d, plan } = discovered([CO(10), REV(200)]);
    const places = d.stages.find((s) => s.stage.operation === "places.discover")!.stage.key;
    const reviews = d.stages.find((s) => s.stage.operation === "places.reviews")!.stage.key;
    const bridge = [plan("companies", "companies", 10), plan("places", places, 20)];
    expect(unplannedItemStages(bridge, d).map((u) => [u.stage.stage.operation, u.why])).toEqual([["places.reviews", "missing"]]);
    expect(unplannedItemStages([...bridge, plan("reviews", reviews, 200, "places")], d)).toEqual([]);
    expect(unplannedItemStages([...bridge, plan("reviews", reviews, 120, "places")], d).map((u) => [u.why, u.planned])).toEqual([["count", 120]]);
    // a reviews stage that is not delivered covers nothing
    expect(unplannedItemStages([...bridge, plan("reviews", reviews, 200, "places", false)], d).map((u) => u.why)).toEqual(["missing"]);
  });
  it("one plan stage stands for one item: a single news stage never covers two news items", () => {
    const { d, plan } = discovered([CO(10), ustep("n1", "web", "web.search.news", 20), ustep("n2", "web", "web.search.news", 20)]);
    const news = d.stages.filter((s) => s.stage.operation !== "companies.discover").map((s) => s.stage.key);
    expect(news).toHaveLength(2);
    expect(unplannedItemStages([plan("companies", "companies", 10), plan("news", news[0], 20)], d)).toHaveLength(1);
    expect(unplannedItemStages([plan("companies", "companies", 10), plan("news", news[0], 20), plan("news2", news[1], 20)], d)).toEqual([]);
  });
  it("must-pass: reviews with no deliverable source → the honest closed choice before any plan, nothing held (the run, below)", () => {
    const { d } = discovered([CO(10), REV(200)], noReviews());
    expect(d.stages.find((s) => s.stage.operation === "places.reviews")?.eligible ?? []).toEqual([]);
    expect(d.status).toBe("partial");
  });
});

// ------------------------------------------------------------------------------------------------ N1 the whole run
const CAP = "companies.search";
const NEWS_CAP = "web.search.news";
const NEWS_EP = "crawl4ai.google.serp.news";
const page = { data: { companies: SLUGS.map((slug, i) => ({ id: linkedinOf(slug), name: `Soft ${i}`, website_url: `${slug}.com.eg`, linkedin_url: linkedinOf(slug), country: "EG", city: "Cairo", industry: "Software Development", description: "software company in Egypt" })) } };
const newsPage = { data: { news: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, title: `AI news item ${i} about models`, url: `https://news.example/${i}`, source: "example", date: "2026-12-01" })) } };
const WORDS = "عايز ٢٥ شركة برمجيات في مصر و٥٠ خبر عن الذكاء الاصطناعي";
const u = (withNews = true) => ({
  decision: "plan", understanding_ar: "شركات وأخبار", accepts_available: false, companies_count: 25,
  steps: [
    { key: "companies", title_ar: "شركات برمجيات في مصر", platform: "companies", capability: CAP, parent: "", deliver: true, count: { total: 25, all: false }, topic: "software", search_terms: ["software"], country: "EG" },
    ...(withNews ? [{ key: "news", title_ar: "أخبار الذكاء الاصطناعي", platform: "web", capability: NEWS_CAP, parent: "", deliver: true, count: { total: 50, all: false }, topic: "ai", search_terms: ["ai"] }] : []),
  ],
});
const sample: FakeStep[] = [
  { tool: "catalog_search", args: { words: ["companies", "search"], limit: 5 } },
  { tool: "treg_call", args: { endpoint_id: COMPANIES, params: { query: "software", page: 1 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[0]}.data.companies.map(r => ({ id: r.linkedin_url, name: r.name, industry: r.industry || '', city: r.city || '', website: r.website_url || '', linkedin: r.linkedin_url || '' }))`, files: [callIds(r)[0]] }) },
];
const newsSample: FakeStep[] = [
  { tool: "treg_call", args: { endpoint_id: NEWS_EP, params: { query: "artificial intelligence", limit: 25 }, why } },
  { tool: "run_code", args: (r: Results) => ({ code: `return inputs.${callIds(r)[1]}.data.news.map(r => ({ id: r.id, title: r.title, url: r.url, source: r.source, date: r.date }))`, files: [callIds(r)[1]] }) },
];
const both: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات وأخبار الذكاء الاصطناعي.", stages: [
  { key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: String(r.find((x) => x.tool === "run_code" && x.result.output_id)?.result.output_id) },
  { key: "news", title_ar: "أخبار الذكاء الاصطناعي", endpoint_id: NEWS_EP, expected_rows: 50, parent_key: null, deliver: true, columns: [{ key: "title", title_ar: "العنوان" }, { key: "url", title_ar: "الرابط" }, { key: "source", title_ar: "المصدر" }, { key: "date", title_ar: "التاريخ" }], measured_by: [callIds(r)[1]], yield_from: lastOutputId(r), relevance: { subject_ar: "الذكاء الاصطناعي", terms: ["AI"], context_terms: ["news", "models"], exclude_terms: [], text_columns: ["title"], full_name_is_enough: true } },
] }) };
const companiesOnly: FakeStep = { tool: "propose_plan", args: (r: Results) => ({ summary_ar: "ستحصل على شركات برمجيات في مصر.", stages: [{ key: "companies", title_ar: "شركات برمجيات في مصر", endpoint_id: COMPANIES, expected_rows: 25, parent_key: null, deliver: true, columns: ccolumns, measured_by: [callIds(r)[0]], yield_from: firstOutputId(r) }] }) };

async function go(steps: FakeStep[], o: { answer?: string | null; withNews?: boolean; store?: ReturnType<typeof createMemoryStore>; id?: string; words?: string; understanding?: unknown; companies?: number; cat?: typeof catalog } = {}) {
  const store = o.store ?? createMemoryStore();
  store.settings[CAPABILITY_DISCOVERY_FLAG_KEY] = { user_ids: [USER_ID] };
  const money = fakeMoneyClient();
  const rec = fakeRecorder();
  const id = o.id ?? "msn_amend_run";
  const answer = o.answer === undefined ? "٢٥ شركة" : o.answer;
  const existing = store.missions.get(id);
  const m = existing ? Object.assign(existing, { status: "planning", answer_text: answer }) : newMission({ id, user_id: USER_ID, status: "planning", request_text: o.words ?? WORDS, ...(answer ? { answer_text: answer } : {}) });
  store.missions.set(m.id, m);
  if (!existing) await seedCountConfirmation(store, m.id, m.request_text, { companies: o.companies ?? 25 });
  const driver = createFakeDriver(steps);
  const logs: string[] = [];
  const call = vi.fn(async (c: any) => (c.endpointId === NEWS_EP ? tregResult(newsPage, 0.002) : tregResult(page, 0.0005)));
  const plannerModel = vi.fn(async ({ tool }: { tool: { name: string } }) => (tool.name === UNDERSTAND_TOOL ? { input: JSON.parse(JSON.stringify(o.understanding ?? u(o.withNews !== false))), costUsd: 0.001 } : null));
  await runPlanning({ store, client: money.client, catalog: o.cat ?? catalog, driver, recorder: rec.recorder, commit: rec.commit, call: call as never, plannerModel: plannerModel as never,
    models: { planning: "claude-haiku-5-5", execution: "claude-haiku-5-5" }, resolveAccess: async () => NOT_ADMIN, notify: async () => undefined, log: (l: string) => logs.push(l) } as never, m);
  return { mission: store.missions.get(m.id)!, store, money, plannerModel, call, logs };
}
const QUESTION = "نقدر نجهّز خطة تشمل شركات برمجيات في مصر، لكن جمع أخبار الذكاء الاصطناعي مش متاح حاليًا، تحب نكمّل؟";
const asksItems = (r: Awaited<ReturnType<typeof go>>) => {
  expect(r.mission.status).toBe("needs_input");
  expect(r.mission.question_ar).toBe(QUESTION);
  expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual(["كمّل بالمتاح", "ألغِ الطلب"]);
  expect(r.mission.plan ?? null).toBeNull();
  expect(r.money.calls.map((c) => c.name)).toEqual([]);
};

describe("N1: no path publishes a card that silently drops an understood item", () => {
  it("the copy (COPY.md, approved): the exact rendered question for one example; a name with a digit or Latin is never inserted", () => {
    expect(itemsScopeQuestionOf(["شركات برمجيات في مصر"], ["أخبار الذكاء الاصطناعي"])).toBe(QUESTION);
    expect(ITEMS_SCOPE_OPTIONS_AR).toEqual(["كمّل بالمتاح", "ألغِ الطلب"]);
    expect(itemsScopeQuestionOf(["Soft companies"], ["أخبار"])).toBeNull();
    expect(itemsScopeQuestionOf([], ["أخبار"])).toBeNull();
    expect(itemsScopeQuestionOf(["شركات"], ["أخبار ٥"])).toBeNull();
    expect(itemsScopeQuestionOf(["شركات؟"], ["أخبار"])).toBeNull();
  });
  it("must-pass: the model proposes companies only three times → the closed choice, never plan_ready companies-only; nothing held", async () => {
    asksItems(await go([...sample, companiesOnly, companiesOnly, companiesOnly]));
  });
  it("must-pass: the model proposes companies only once and stops → the same choice", async () => {
    asksItems(await go([...sample, companiesOnly]));
  });
  it("the model never proposes (samples only) → the same choice", async () => {
    asksItems(await go([...sample]));
  });
  it("must-pass «كمّل بالمتاح» → the kept priced companies card, no new planning, nothing held yet", async () => {
    const first = await go([...sample, companiesOnly]);
    asksItems(first);
    const r = await go([], { answer: "كمّل بالمتاح", store: first.store });
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => [s.key, s.planned_rows])).toEqual([["companies", 25]]);
    expect((r.mission.plan as PricedPlan).price.reservePoints).toBeGreaterThan(0);
    expect(r.plannerModel).not.toHaveBeenCalled();
    expect(r.call).not.toHaveBeenCalled();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
    expect((await readRunState(r.store, r.mission.id)).itemsScope).toBe("answered");
  });
  it("«كمّل بالمتاح» on a kept plan whose count the proof no longer covers → the count is asked again, the plan is never shown", async () => {
    const first = await go([...sample, companiesOnly]);
    const kept = JSON.parse(String(await first.store.getFile(first.mission.id, "state/items-scope.json")));
    kept.plan.stages[0].planned_rows = 30; kept.plan.stages[0].expected_rows = 30;
    await first.store.putFile(first.mission.id, "state/items-scope.json", JSON.stringify(kept), "application/json");
    const r = await go([], { answer: "كمّل بالمتاح", store: first.store });
    expect(r.mission.status).not.toBe("plan_ready");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("must-pass «ألغِ الطلب» → cancelled, nothing charged, no planning", async () => {
    const first = await go([...sample, companiesOnly]);
    const r = await go([], { answer: "ألغِ الطلب", store: first.store });
    expect(r.mission.status).toBe("cancelled");
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.plannerModel).not.toHaveBeenCalled();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("must-pass both items proposed → plan_ready with both stages, priced item by item (the sum of the two standalone cards)", async () => {
    const r = await go([...sample, ...newsSample, both]);
    expect(r.mission.status).toBe("plan_ready");
    const plan = r.mission.plan as PricedPlan;
    expect(plan.stages.map((s) => [s.key, s.planned_rows])).toEqual([["companies", 25], ["news", 50]]);
    expect(plan.price.items?.map((i) => i.stageKeys)).toEqual([["companies"], ["news"]]);
    const standalone = plan.stages.map((s) => priceMissionByCode(stagePriceInputs([s], plan.contact_steps), { settings: plan.price.settings }));
    expect(plan.price.maxChargePoints).toBe(standalone.reduce((n, p) => n + p.maxChargePoints, 0));
    expect(plan.price.reservePoints).toBe(standalone.reduce((n, p) => n + p.reservePoints, 0));
  });
  it("must-pass «١٠ شركات + ٢٠٠ تقييم» with no source for the reviews → the honest closed choice before any planning: no plan, no partial card, nothing held, no provider call", async () => {
    const understanding = { decision: "plan", understanding_ar: "شركات وتقييمات", accepts_available: false, companies_count: 10, steps: [
      { key: "companies", title_ar: "شركات مقاولات في مصر", platform: "companies", capability: CAP, parent: "", deliver: true, count: { total: 10, all: false }, topic: "construction", search_terms: ["construction"], country: "EG" },
      { key: "reviews", title_ar: "تقييمات", platform: "google", capability: "google.maps.reviews", parent: "", deliver: true, count: { total: 200, all: false }, topic: null, search_terms: [] },
    ] };
    const r = await go([...sample, companiesOnly], { words: "عايز ١٠ شركات مقاولات في مصر و٢٠٠ تقييم", answer: "١٠ شركات", understanding, companies: 10, cat: noReviews() });
    expect(r.mission.status).toBe("needs_input");
    expect((r.mission.plan_public as { question_options?: string[] }).question_options).toEqual([...CAPABILITY_SCOPE_OPTIONS_AR]);
    expect(r.mission.plan ?? null).toBeNull();
    expect(r.mission.reserved_points ?? 0).toBe(0);
    expect(r.call).not.toHaveBeenCalled();
    expect(r.money.calls.map((c) => c.name)).toEqual([]);
  });
  it("counter: a companies-only request → the recovery card exactly as today (no question)", async () => {
    const r = await go([...sample, companiesOnly], { withNews: false });
    expect(r.mission.status).toBe("plan_ready");
    expect((r.mission.plan as PricedPlan).stages.map((s) => s.key)).toEqual(["companies"]);
    expect((r.mission.plan as PricedPlan).price.items).toBeUndefined();
  });
  it("counter: a companies-only request whose model stops with no proposal → the company recovery runs as today", async () => {
    const r = await go([...sample], { withNews: false });
    expect(r.mission.status).toBe("plan_ready");
    expect((await readRunState(r.store, r.mission.id)).itemsScope).toBeUndefined();
  });
});
