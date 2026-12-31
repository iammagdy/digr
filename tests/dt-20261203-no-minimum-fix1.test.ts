import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_SOURCE_UNIT_POINTS, chargeAtUnit, reserveAtUnit } from "../src/lib/missionPricing";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { createGateway } from "../agent/src/gateway";
import { executionGatewayLimitsOf, providerFreeScopeOf } from "../agent/src/engine/sourceGateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { priceMissionByCode, settlementCharge, type StagePriceInput } from "../src/lib/agentMission/price";
import { stagePriceInputs, unprovenOptionIdsOf, validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { freeAlternativeIdsOf } from "../src/lib/agentMission/foundation/alternatives";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { tregResult } from "./helpers/agentFakeWorld";

/**
 * DT-20261203-no-minimum FIX 1 (HoCR pre-check r1 P0; D-0430 / CTO-RULINGS-v3 R-P0-4): the provider-free unit is sold only when EVERY tool a stage may run (its own and every fallback of its recipe) is
 * proven free from the catalog's price and the measured page; the proof is stored with the plan, re-pricing and approval read it unchanged, and the execution gateway of a plan sold as provider-free
 * admits no other source. Real catalog, fakes only: `fetch` throws.
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const catalog = loadTregCatalog();
const F = FREE_SOURCE_UNIT_POINTS;
const WHO = "00000000-0000-0000-0000-0000000000ab";
const ep = (id: string): CatalogEndpoint => {
  const e = catalog.byId.get(id);
  if (!e) throw new Error(`not in the catalog: ${id}`);
  return e;
};
// the HoCR reproduction: the catalog's documented free YouTube search, and the separately measured paid YouTube search of another provider
const FREE_YT = "youtube.youtube.search.videos";
const PAID_YT = "crawl4ai.youtube.search.videos";
// two documented free people searches (a free-only recipe with a distinct fallback), and a paid one
const FREE_PEOPLE = "dropleads.people.search";
const FREE_PEOPLE_2 = "quickenrich.people.search"; // CHANGED (OPS-TREG-price-rev14, PART 2, D-0788): was leadsforge.people.search, which is now priced (0.0245 a call, D-0785) and so no longer a documented free fallback; quickenrich.people.search is another documented free people search, the test logic is untouched

type Alt = { option: any; mapCode: string; sample?: { rowsPerPage: number; chargedUsd: number; checkedParams: Record<string, unknown> }; rowsPerPage?: number };
/** DT-20261230-held-card-guard: a stored recipe gives every required input of its tool (the planner's checkOptions drops an option that does not). */
const requiredOf = (e: CatalogEndpoint): Record<string, unknown> => Object.fromEntries(e.inputs.filter((i) => i.required && i.name !== "q").map((i) => [i.name, i.name === "part" ? "snippet" : "x"]));
function option(e: CatalogEndpoint, q: string, more: Record<string, unknown>[] = []) {
  return { endpoint: e, params: { q, ...requiredOf(e) }, cursor: null, parent: null, more, notCarried: [] };
}
/** One built step of two delivered videos (or people) with its recipe's fallbacks, as the planner builds it. */
function step(primary: CatalogEndpoint, alts: Alt[], more: Record<string, unknown>[] = [], rows = 2): any {
  return {
    step: { key: "items", title_ar: "الفيديوهات", platform: primary.platform, capability: primary.capability ?? `${primary.platform}.search`, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: option(primary, "ذكاء اصطناعي", more),
    mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true,
    ...(alts.length > 0 ? { alternates: alts } : {}),
  };
}
/** DT-20261204-free-route-price (D-0445 P0-1): a free primary is free only on its OWN measured page with a known charge of exactly 0 (the planner always measures it); the fixtures of a free recipe carry it. */
const measured = (b: any): any => ({ ...b, sample: { rowsPerPage: 10, chargedUsd: 0, checkedParams: b.option.params } });
/** DT-20261204-free-route-price (D-0440, CASES M14): a free primary whose own options are not all free now defaults to its free side; the customer's paid sources switch runs exactly the recipe measured. */
const withPaid = (plan: PricedPlan): PricedPlan => {
  const r = applyPlanEdits(plan, { stages: [{ key: plan.stages[0].key, paid_sources: true }] });
  if (!r.ok) throw new Error(r.errorAr);
  return r.plan;
};
const alt = (e: CatalogEndpoint, chargedUsd?: number): Alt => ({ option: option(e, "AI"), mapCode: "return []", rowsPerPage: 10, ...(chargedUsd !== undefined ? { sample: { rowsPerPage: 10, chargedUsd, checkedParams: { q: "AI" } } } : {}) });
function assemble(b: any, cat: TregCatalog = catalog): PricedPlan {
  return planner.assemblePlan({ understanding_ar: "فيديوهات عن الذكاء الاصطناعي", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], undefined, cat);
}
/** The same plan priced with the free-rate switch off (no generation marker): the ordinary no-minimum formula on the same stored inputs. */
const ordinary = (plan: PricedPlan) => priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps), { settings: plan.price.settings, freeSourceUnitPoints: null });
const approve = (plan: PricedPlan) => approveMission(fakeMoneyClient().client, { id: "msn_nomin_fix1", user_id: WHO, plan });

function executionGateway(plan: PricedPlan, cat: TregCatalog = catalog, chargeUsd = 0.0009) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_nomin_fix1", user_id: USER_ID, request_text: "test", status: "executing" });
  store.missions.set(mission.id, mission);
  const { recorder, commit } = fakeRecorder({});
  const client: any = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const call = vi.fn(async () => tregResult({ results: [{ id: "r1", title: "row 1" }] }, chargeUsd));
  const scope = providerFreeScopeOf(plan, cat);
  const budget = createJobCallBudget({ ceilingUsd: 0.0094545, spentUsd: 0 });
  // exactly as runMission builds the execution gateway of a plan sold as provider-free
  const gateway = createGateway({ ...executionGatewayLimitsOf(plan, cat), store, client, missionId: mission.id, userId: USER_ID, jobId: "job_nomin_fix1", phase: "execution", access: NOT_ADMIN, catalog: cat, budget, recorder, commit, call, defaultPurpose: "test", counter: { seq: 0 } } as any);
  return { gateway, call, scope, budget };
}

describe("FIX 1 case 1: a free primary with a PAID alternate in the same stage is NOT provider-free", () => {
  it.each([
    ["measured on its own page (HoCR repro: $0.0009 a page)", alt(ep(PAID_YT), 0.0009)],
    ["priced from the catalog only (no sample)", alt(ep(PAID_YT))],
  ])("alternate %s: ordinary no-minimum price, no proof, no free scope", (_id, paid) => {
    const plan = assemble(step(ep(FREE_YT), [paid]));
    expect(plan.stages[0].measured_cost_per_row_usd).toBe(0);
    expect(plan.stages[0].engine?.alternatives?.map((a) => a.endpoint_id)).toContain(PAID_YT);
    expect(plan.stages[0].free_option_ids).toBeUndefined();
    expect(unprovenOptionIdsOf(plan.stages[0])).toEqual([PAID_YT]);
    expect(plan.price.providerFree).toBeUndefined();
    // the ordinary formula on the same stored inputs (HoCR's control: 35.75 a row, max 72), never 5.5 / 11 / 13
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([ordinary(plan).unitPricePoints, ordinary(plan).maxChargePoints, ordinary(plan).reservePoints]);
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints]).toEqual([35.75, 72]);
    expect(plan.price.minApplied).toBe(false);
    // re-pricing and approval read the stored plan unchanged: still the ordinary price
    expect(repriceStoredPlan(plan)).toMatchObject({ maxChargePoints: 72, reservePoints: plan.price.reservePoints });
    expect(repriceStoredPlan(plan).providerFree).toBeUndefined();
    expect(providerFreeScopeOf(plan, catalog)).toBeNull();
  });

  it("a plan forged as provider-free with that paid alternate: its stage is sealed as not proven, so it contributes no tool; every call is refused before any request", async () => {
    const plan = assemble(step(ep(FREE_YT), [alt(ep(PAID_YT), 0.0009)]));
    const forged = { ...plan, price: { ...plan.price, providerFree: true as const } } as PricedPlan;
    const { gateway, call, scope } = executionGateway(forged);
    expect(plan.stages[0].paid_option_seen).toBe(true);
    expect([...scope!]).toEqual([]);
    const paid = await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } });
    expect(paid).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
    expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q: "AI" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("FIX 1 case 2: the same recipe with free-only options IS provider-free (5.5, ceil(5.5 x delivered))", () => {
  it("free primary + its own other queries (same free tool): 5.5, max 11, hold 13", async () => {
    const plan = assemble(measured(step(ep(FREE_YT), [], [{ q: "AI" }, { q: "machine learning" }])));
    expect(plan.stages[0].engine?.alternatives?.length).toBe(2);
    expect(unprovenOptionIdsOf(plan.stages[0])).toEqual([]);
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, F, chargeAtUnit(2, F), reserveAtUnit(2, F)]);
    expect([chargeAtUnit(2, F), reserveAtUnit(2, F)]).toEqual([11, 13]);
    expect(repriceStoredPlan(plan)).toMatchObject({ providerFree: true, maxChargePoints: 11, reservePoints: 13 });
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: 13, unitPricePoints: F });
  });

  it("free primary + a DISTINCT free fallback: the proof is sealed, carried through re-pricing and approval, and is the gateway's whole scope", async () => {
    const plan = assemble(measured(step(ep(FREE_PEOPLE), [alt(ep(FREE_PEOPLE_2), 0)])));
    expect(plan.stages[0].free_option_ids).toEqual([FREE_PEOPLE_2]);
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, F, 11, 13]);
    const stored = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    expect(repriceStoredPlan(stored)).toMatchObject({ providerFree: true, maxChargePoints: 11, reservePoints: 13 });
    expect(await approve(stored)).toMatchObject({ ok: true, reservePoints: 13 });
    const { gateway, call, scope } = executionGateway(stored);
    expect([...scope!].sort()).toEqual([FREE_PEOPLE, FREE_PEOPLE_2]);
    expect(await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
  });

  it("the comments compiler seals the same proof: only next sources whose catalog card costs nothing", () => {
    const card = (endpointId: string, costUsdPerPage: number) => ({ endpointId, costUsdPerPage, page: { observedRowsPerPage: 20 } }) as any;
    const a = (c: any) => ({ card: c, entry: { endpoint_id: c.endpointId } }) as any;
    expect(freeAlternativeIdsOf(card("p", 0), [a(card("free2", 0)), a(card("paid", 0.001)), a(card("p", 0)), a(card("mixed", 0)), a(card("mixed", 0.002))])).toEqual(["free2"]);
  });
});

describe("FIX 1 case 3: an option with an unknown or missing cost is NOT provider-free", () => {
  it.each([
    ["no price in the catalog (cost null)", { cost: null }],
    ["no cost field at all", { cost: undefined }],
  ])("alternate with %s", (_id, over) => {
    const unknown = { ...ep(FREE_PEOPLE_2), id: "fixture.people.unknown_cost", ...over } as unknown as CatalogEndpoint;
    const cat = { ...catalog, endpoints: [...catalog.endpoints, unknown], byId: new Map([...catalog.byId, [unknown.id, unknown]]) } as TregCatalog;
    const plan = assemble(step(ep(FREE_PEOPLE), [alt(unknown, 0)]), cat);
    expect(plan.stages[0].free_option_ids).toBeUndefined();
    expect(plan.price.providerFree).toBeUndefined();
    expect(plan.price.maxChargePoints).toBe(ordinary(plan).maxChargePoints);
  });

  it("a stored free plan whose recipe gains a tool the proof does not list re-prices at the ordinary price (the proof is never widened)", () => {
    const plan = assemble(step(ep(FREE_PEOPLE), [alt(ep(FREE_PEOPLE_2), 0)]));
    const edited = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    edited.stages[0].engine!.alternatives!.push({ ...edited.stages[0].engine!.alternatives![0], endpoint_id: PAID_YT });
    expect(unprovenOptionIdsOf(edited.stages[0])).toEqual([PAID_YT]);
    expect(repriceStoredPlan(edited).providerFree).toBeUndefined();
    expect(repriceStoredPlan(edited).maxChargePoints).toBe(ordinary(edited).maxChargePoints);
  });

  it("the price input: one unproven option on any stage turns the whole mission to the ordinary price", () => {
    const free: StagePriceInput[] = [{ rows: 2, costPerRowUsd: 0, deliver: true }, { rows: 4, costPerRowUsd: 0, deliver: true }];
    expect(priceMissionByCode(free).providerFree).toBe(true);
    const one = [free[0], { ...free[1], unprovenOptions: true as const }];
    expect(priceMissionByCode(one).providerFree).toBeUndefined();
    expect(priceMissionByCode(one).maxChargePoints).toBe(priceMissionByCode(free, { freeSourceUnitPoints: null }).maxChargePoints);
  });
});

/** A one-stage plan built by validateAndPricePlan over a recorded call. */
function onePostsPlan(rows: number, settings?: { markup: number; minChargePoints: number }): PricedPlan {
  const calls = new Map([["call_0001", { id: "call_0001", endpointId: "x.x.search-posts-all", ok: true, costUsd: 0.01, rows: 10 }]]);
  const lookup: PlanLookup = { call: (id) => calls.get(id) ?? null, evidenceText: () => "9000 https://x.example/p/9000", endpointAllowed: () => true };
  const checked = validateAndPricePlan({
    summary_ar: "ستحصل على منشورات في ورقة واحدة.",
    stages: [{ key: "posts", title_ar: "المنشورات", endpoint_id: "x.x.search-posts-all", expected_rows: rows, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }], sample_rows: [{ id: "9000", text: "x", url: "https://x.example/p/9000" }], measured_by: ["call_0001"] }],
    assumptions_ar: [], notes_ar: [],
  }, lookup);
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  const plan = checked.plan;
  if (settings) plan.price = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps), { settings, freeSourceUnitPoints: null });
  return plan;
}

describe("FIX 1 cases 4 and 5: the approved hold and the settlement", () => {
  it("case 4: one free row approved: max 6, hold 7; delivered 1 -> charge 6, return 1; delivered 0 -> charge 0, return 7", async () => {
    const plan = onePostsPlan(1);
    plan.stages = plan.stages.map((s) => ({ ...s, measured_cost_per_row_usd: 0 }));
    plan.price = priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps));
    expect([plan.price.providerFree, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, 6, 7]);
    const approved = await approve(plan);
    expect(approved).toMatchObject({ ok: true, reservePoints: 7, unitPricePoints: F });
    const at = (delivered: number) => settlementCharge({ deliveredUnits: delivered, unitPricePoints: F, reservedPoints: 7, maxChargePoints: plan.price.maxChargePoints });
    expect(at(1)).toEqual({ chargedPoints: 6, releasedPoints: 1 });
    expect(at(0)).toEqual({ chargedPoints: 0, releasedPoints: 7 });
  });

  it("case 5: an old stored 200-minimum plan: max 200, hold 209, full delivery charges 200 as stored", async () => {
    const plan = onePostsPlan(20, { markup: 10, minChargePoints: 200 });
    expect([plan.price.maxChargePoints, plan.price.reservePoints, plan.price.minApplied]).toEqual([200, 209, true]);
    expect(repriceStoredPlan(plan)).toMatchObject({ maxChargePoints: 200, reservePoints: 209 });
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: 209 });
    expect(settlementCharge({ deliveredUnits: 20, unitPricePoints: plan.price.unitPricePoints, reservedPoints: 209, maxChargePoints: 200 })).toEqual({ chargedPoints: 200, releasedPoints: 9 });
  });
});

/**
 * P0 COMMIT (CTO decision under D-0257, HoCR pre-check r2): the proof is per RETAINED OPTION (every query variant of every tool, the free primary's own included, with its own measured page), and a plan sold as
 * provider-free runs under a zero-spend guard independent of that proof.
 */
const variantStep = (chargedUsd: number) => {
  const variant = { part: "snippet", q: "AI" };
  const b = step(ep(FREE_YT), [], [variant]);
  b.sample = { rowsPerPage: 1, chargedUsd: 0, checkedParams: b.option.params };
  b.variantSamples = new Map([[variant, { rowsPerPage: 1, chargedUsd, checkedParams: variant }]]);
  return b;
};

describe("P0 case 1: HoCR r2 repro: a free primary query + a PAID measured query variant on the SAME endpoint id", () => {
  it("NOT provider-free: ordinary price (max 72), the paid evidence sealed and kept through re-pricing and approval", async () => {
    // D-0440 / M14: the default is now the free side (the paid variant dropped); the customer's paid sources switch runs this exact recipe at the ordinary price
    const plan = withPaid(assemble(variantStep(0.0009)));
    expect(plan.stages[0].engine?.alternatives?.map((a) => a.endpoint_id)).toEqual([FREE_YT]);
    expect([plan.stages[0].measured_cost_per_row_usd, plan.stages[0].paid_option_seen, plan.stages[0].free_alternatives]).toEqual([0, true, undefined]);
    expect(plan.price.providerFree).toBeUndefined();
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([ordinary(plan).unitPricePoints, 72, ordinary(plan).reservePoints]);
    const stored = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    expect(repriceStoredPlan(stored)).toMatchObject({ maxChargePoints: 72 });
    expect(repriceStoredPlan(stored).providerFree).toBeUndefined();
    expect(await approve(stored)).toMatchObject({ ok: true, reservePoints: plan.price.reservePoints });
    expect(providerFreeScopeOf(stored, catalog)).toBeNull();
  });

  it("the same plan with a FORGED free marker: the paid variant (and the stage) is refused before any request, 0 transport calls", async () => {
    const plan = withPaid(assemble(variantStep(0.0009)));
    const forged = { ...plan, price: { ...plan.price, providerFree: true as const } } as PricedPlan;
    const { gateway, call } = executionGateway(forged);
    expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q: "AI" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("P0 case 2: the identical recipe whose same-id variant measured exactly 0 IS provider-free", () => {
  it("5.5, max 11, hold 13; the proof counts every retained option and survives a JSON round trip, re-pricing and approval", async () => {
    const plan = assemble(variantStep(0));
    expect([plan.stages[0].paid_option_seen, plan.stages[0].free_alternatives]).toEqual([undefined, 1]);
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, F, 11, 13]);
    const stored = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    expect(repriceStoredPlan(stored)).toMatchObject({ providerFree: true, maxChargePoints: 11, reservePoints: 13 });
    expect(await approve(stored)).toMatchObject({ ok: true, reservePoints: 13 });
    // a variant added to the stored recipe after the proof was sealed is not counted by it: the ordinary price
    const grown = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    grown.stages[0].engine!.alternatives!.push({ ...grown.stages[0].engine!.alternatives![0], params: { part: "snippet", q: "more" } });
    expect(repriceStoredPlan(grown).providerFree).toBeUndefined();
  });
});

describe("P0 case 3: the r1 repro (a distinct paid fallback) is unchanged", () => {
  it("35.75 a row, max 72", () => {
    const plan = assemble(step(ep(FREE_YT), [alt(ep(PAID_YT), 0.0009)]));
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints]).toEqual([undefined, 35.75, 72]);
  });
});

describe("P0 case 4: a variant (or the primary) with an UNKNOWN measured charge is NOT provider-free", () => {
  it.each([["the variant's page", "variant"], ["the primary's page", "primary"]])("unknown charge on %s", (_id, where) => {
    const b = variantStep(0);
    if (where === "variant") b.variantSamples = new Map([[b.option.more[0], { rowsPerPage: 1, chargedUsd: Number.NaN, checkedParams: b.option.more[0] }]]);
    else b.sample = { ...b.sample, chargedUsd: Number.NaN };
    // D-0440 / M14: a variant whose charge is unknown is dropped from the free default; the paid sources side keeps the sealed evidence
    const plan = where === "variant" ? withPaid(assemble(b)) : assemble(b);
    expect(plan.stages[0].paid_option_seen).toBe(true);
    expect(plan.price.providerFree).toBeUndefined();
    expect(plan.price.maxChargePoints).toBe(ordinary(plan).maxChargePoints);
  });
});

describe("P0 case 5: the zero-spend guard of a plan sold as provider-free, independent of the proof", () => {
  it("a forged proof that lists a PAID tool: the call is refused on its pre-call estimate, 0 transport calls", async () => {
    const plan = assemble(step(ep(FREE_PEOPLE), [alt(ep(FREE_PEOPLE_2), 0)]));
    const forged = JSON.parse(JSON.stringify(plan)) as PricedPlan;
    forged.stages[0].engine!.alternatives!.push({ ...forged.stages[0].engine!.alternatives![0], endpoint_id: PAID_YT, params: { query: "AI" } });
    forged.stages[0].free_option_ids = [FREE_PEOPLE_2, PAID_YT];
    forged.stages[0].free_alternatives = forged.stages[0].engine!.alternatives!.length;
    expect(forged.price.providerFree).toBe(true);
    const { gateway, call, scope } = executionGateway(forged);
    expect(scope!.has(PAID_YT)).toBe(true);
    expect(await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
  });

  it("a free call that unexpectedly reports a positive charge: no further provider call; the settlement never passes the quote", async () => {
    const plan = assemble(variantStep(0));
    expect(plan.price.providerFree).toBe(true);
    const { gateway, call } = executionGateway(plan, catalog, 0.0009);
    const first = await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q: "AI" } });
    expect(first).toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(1);
    expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q: "AI 2" } })).toMatchObject({ ok: false, refused: "free_plan_charged" });
    expect(call).toHaveBeenCalledTimes(1);
    // settled at the sealed unit on what was delivered, capped by the card: 2 delivered -> 11 of the 13 held, never more than the quote
    expect(settlementCharge({ deliveredUnits: 2, unitPricePoints: F, reservedPoints: 13, maxChargePoints: plan.price.maxChargePoints })).toEqual({ chargedPoints: 11, releasedPoints: 2 });
    expect(settlementCharge({ deliveredUnits: 50, unitPricePoints: F, reservedPoints: 13, maxChargePoints: plan.price.maxChargePoints }).chargedPoints).toBe(11);
  });

  it("free calls with a zero charge keep running", async () => {
    const plan = assemble(variantStep(0));
    const { gateway, call } = executionGateway(plan, catalog, 0);
    for (const q of ["a", "b", "c"]) expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { part: "snippet", q } })).toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(3);
  });
});

describe("P0 case 6: async companion polls need their own proof of zero cost", () => {
  // a free async start (fixture: the catalog has none today) whose companion poll is a real catalog poll documented free, and the same start with a poll of unknown price
  const realFreePoll = catalog.endpoints.find((e) => e.id === "dataforseo.x.app-data-apple-app-info-task-get-advanced")!;
  const start = (id: string, poll: string) => ({ ...ep(FREE_PEOPLE), id, async: true, async_config: { poll: { endpoint: poll, param: { in: "query", name: "id" } } } }) as unknown as CatalogEndpoint;
  const unknownPoll = { ...realFreePoll, id: "fixture.poll.unknown", cost: null } as unknown as CatalogEndpoint;
  const cat = { ...catalog, endpoints: [...catalog.endpoints, start("fixture.async.free", realFreePoll.id), start("fixture.async.unknownpoll", unknownPoll.id), unknownPoll], byId: new Map([...catalog.byId, ["fixture.async.free", start("fixture.async.free", realFreePoll.id)], ["fixture.async.unknownpoll", start("fixture.async.unknownpoll", unknownPoll.id)], [unknownPoll.id, unknownPoll]]) } as TregCatalog;
  const freePlanOn = (id: string) => {
    const plan = assemble(step(ep(FREE_PEOPLE), []));
    plan.stages[0].endpoint_id = id;
    plan.stages[0].engine = { ...plan.stages[0].engine!, endpoint_id: id };
    return plan;
  };
  it("a documented-free poll joins the scope and runs; a poll without a zero-cost proof is not admitted", async () => {
    expect(realFreePoll).toBeDefined();
    const ok = freePlanOn("fixture.async.free");
    expect(ok.price.providerFree).toBe(true);
    expect([...providerFreeScopeOf(ok, cat)!].sort()).toEqual(["fixture.async.free", realFreePoll.id].sort());
    const { gateway, call } = executionGateway(ok, cat, 0);
    expect(await gateway.tregCall({ endpoint_id: realFreePoll.id, params: { id: "task_1" } })).not.toMatchObject({ refused: expect.stringMatching(/free_plan|outside_free_plan/) });
    expect(call).toHaveBeenCalledTimes(1);
    const bad = freePlanOn("fixture.async.unknownpoll");
    expect(providerFreeScopeOf(bad, cat)!.has(unknownPoll.id)).toBe(false);
    const g2 = executionGateway(bad, cat, 0);
    expect(await g2.gateway.tregCall({ endpoint_id: unknownPoll.id, params: { id: "task_1" } })).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(g2.call).not.toHaveBeenCalled();
  });
});
