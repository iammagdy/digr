import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_SOURCE_UNIT_POINTS, chargeAtUnit, reserveAtUnit } from "../src/lib/missionPricing";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { createGateway } from "../agent/src/gateway";
import { providerFreeScopeOf } from "../agent/src/engine/sourceGateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { priceMissionByCode, settlementCharge, type StagePriceInput } from "../src/lib/agentMission/price";
import { stagePriceInputs, unprovenOptionIdsOf, validateAndPricePlan, type PlanLookup, type PricedPlan } from "../src/lib/agentMission/plan";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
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
const FREE_PEOPLE_2 = "leadsforge.people.search";

type Alt = { option: any; mapCode: string; sample?: { rowsPerPage: number; chargedUsd: number; checkedParams: Record<string, unknown> }; rowsPerPage?: number };
function option(e: CatalogEndpoint, q: string, more: Record<string, unknown>[] = []) {
  return { endpoint: e, params: { q }, cursor: null, parent: null, more, notCarried: [] };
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
const alt = (e: CatalogEndpoint, chargedUsd?: number): Alt => ({ option: option(e, "AI"), mapCode: "return []", rowsPerPage: 10, ...(chargedUsd !== undefined ? { sample: { rowsPerPage: 10, chargedUsd, checkedParams: { q: "AI" } } } : {}) });
function assemble(b: any, cat: TregCatalog = catalog): PricedPlan {
  return planner.assemblePlan({ understanding_ar: "فيديوهات عن الذكاء الاصطناعي", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [], undefined, cat);
}
/** The same plan priced with the free-rate switch off (no generation marker): the ordinary no-minimum formula on the same stored inputs. */
const ordinary = (plan: PricedPlan) => priceMissionByCode(stagePriceInputs(plan.stages, plan.contact_steps), { settings: plan.price.settings, freeSourceUnitPoints: null });
const approve = (plan: PricedPlan) => approveMission(fakeMoneyClient().client, { id: "msn_nomin_fix1", user_id: WHO, plan });

function executionGateway(plan: PricedPlan, cat: TregCatalog = catalog) {
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_nomin_fix1", user_id: USER_ID, request_text: "test", status: "executing" });
  store.missions.set(mission.id, mission);
  const { recorder, commit } = fakeRecorder({});
  const client: any = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const call = vi.fn(async () => tregResult({ results: [{ id: "r1", title: "row 1" }] }, 0.0009));
  const scope = providerFreeScopeOf(plan, cat);
  const budget = createJobCallBudget({ ceilingUsd: 0.0094545, spentUsd: 0 });
  const gateway = createGateway({ ...(scope ? { onlyEndpointIds: scope } : {}), store, client, missionId: mission.id, userId: USER_ID, jobId: "job_nomin_fix1", phase: "execution", access: NOT_ADMIN, catalog: cat, budget, recorder, commit, call, defaultPurpose: "test", counter: { seq: 0 } } as any);
  return { gateway, call, scope };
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

  it("a plan forged as provider-free with that paid alternate: the gateway refuses the paid call before any request; the plan's own free tool is not refused by this rule", async () => {
    const plan = assemble(step(ep(FREE_YT), [alt(ep(PAID_YT), 0.0009)]));
    const forged = { ...plan, price: { ...plan.price, providerFree: true as const } } as PricedPlan;
    const { gateway, call, scope } = executionGateway(forged);
    expect([...scope!]).toEqual([FREE_YT]);
    const paid = await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } });
    expect(paid).toMatchObject({ ok: false, refused: "outside_free_plan" });
    expect(call).not.toHaveBeenCalled();
    // the plan's own free tool is not refused by this rule (it may still meet its own ordinary checks)
    expect(await gateway.tregCall({ endpoint_id: FREE_YT, params: { q: "AI" } })).not.toMatchObject({ refused: "outside_free_plan" });
  });
});

describe("FIX 1 case 2: the same recipe with free-only options IS provider-free (5.5, ceil(5.5 x delivered))", () => {
  it("free primary + its own other queries (same free tool): 5.5, max 11, hold 13", async () => {
    const plan = assemble(step(ep(FREE_YT), [], [{ q: "AI" }, { q: "machine learning" }]));
    expect(plan.stages[0].engine?.alternatives?.length).toBe(2);
    expect(unprovenOptionIdsOf(plan.stages[0])).toEqual([]);
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, F, chargeAtUnit(2, F), reserveAtUnit(2, F)]);
    expect([chargeAtUnit(2, F), reserveAtUnit(2, F)]).toEqual([11, 13]);
    expect(repriceStoredPlan(plan)).toMatchObject({ providerFree: true, maxChargePoints: 11, reservePoints: 13 });
    expect(await approve(plan)).toMatchObject({ ok: true, reservePoints: 13, unitPricePoints: F });
  });

  it("free primary + a DISTINCT free fallback: the proof is sealed, carried through re-pricing and approval, and is the gateway's whole scope", async () => {
    const plan = assemble(step(ep(FREE_PEOPLE), [alt(ep(FREE_PEOPLE_2), 0)]));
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
