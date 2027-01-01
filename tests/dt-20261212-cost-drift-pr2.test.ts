import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { applyPriceCorrections, CATALOG_PRICE_REV, DECLARED_PRICE_CORRECTIONS, loadTregCatalog, parseCatalog, QUOTE_FLOOR_IDS, type TregCatalog } from "../src/lib/treg/catalog";
import { PRICE_SYNC_SHA256 } from "../src/lib/treg/priceRev";
import { callEstimateUsd, declaredFloorRowUsd, declaredRequestCapUsd, declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { stageCostPerRawRowUsd } from "../agent/src/llmPlanner/planner";
import { createGateway, estimateCallUsd } from "../agent/src/gateway";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { stagePriceInputs, validateAndPricePlan, type PlanLookup, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { tregPricingOf } from "../src/lib/agentMission/capabilities/registry";
import { B2B_CARDS } from "../src/lib/agentMission/stage3/b2bCards";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import type { TregCallOptions, TregCallResult } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, USER_ID, tregResult } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { R20_CHANGED } from "./helpers/rev20";

/**
 * DT-20261212-catalog-cost-drift PR-2 (D-0555; D-0549 tomba per real page, D-0551 anyapi measured average; card numbers D-0554). Revision 5 corrects three declared prices, and every quoting path prices a corrected
 * endpoint at the larger of its saved sample and the declared basis (r2 P0-2). Every other endpoint is byte-identical. No network.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
const catalog = loadTregCatalog();
const AIARK = "aiark.people.search";
const TOMBA = "tomba.companies.search.reveal";
const ANYAPI = "anyapi.web.crawl";
const NEW = [AIARK, TOMBA, ANYAPI];
const DIR = `${process.cwd()}/data/treg/`;
const fresh = (): TregCatalog => parseCatalog(JSON.parse(readFileSync(`${DIR}treg_catalog_sellable.json`, "utf8")), JSON.parse(readFileSync(`${DIR}treg_write_actions.json`, "utf8")));

/** The model-first card of one stage: the planner's own per-row cost and the one pricing function. */
const card = (id: string, rowsPerPage: number, rows: number, chargedUsd?: number) => {
  const b = { option: { endpoint: catalog.byId.get(id)!, params: {}, more: [] }, rowsPerPage, step: {}, ...(chargedUsd !== undefined ? { sample: { rowsPerPage, chargedUsd } } : {}) } as never;
  const p = priceMissionByCode([{ rows, costPerRowUsd: stageCostPerRawRowUsd(b, catalog, rows), deliver: true }]);
  return [p.unitPricePoints, p.maxChargePoints, p.reservePoints];
};

describe("revision 5: the three declared corrections, applied at load", () => {
  it("the revision pins move together: CATALOG_PRICE_REV, price_sync.json revision and its sha256, the corrections file revision (5 here; 6 since DT-20261216-treg-repricing; 7 since DT-20261218-treg-price-holds)", () => {
    expect(CATALOG_PRICE_REV).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649)
    const bytes = readFileSync(`${DIR}price_sync.json`);
    expect(JSON.parse(bytes.toString("utf8")).revision).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20 (stamp only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11; DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 // DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18 (stamp only);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PRICE_SYNC_SHA256);
    expect(JSON.parse(readFileSync(`${DIR}declared_price_corrections.json`, "utf8")).revision).toBe(6);
  });
  it("the loaded catalog holds the corrected tuples; the floor set is exactly the three", () => {
    expect(catalog.byId.get(AIARK)!.cost).toMatchObject({ unit: "result", usd: 0.0026335, type: "per_result" });
    expect(catalog.byId.get(TOMBA)!.cost).toMatchObject({ unit: "call", usd: 0.0089, type: "per_success", per: 1, page_priced: true, rows_per_page_measured: 48, failed_or_empty_billed: "empty page not billed" });
    expect(catalog.byId.get(ANYAPI)!.cost).toMatchObject({ unit: "result", usd: 0.00125, type: "per_result", min_call_usd: 0.0045, max_call_usd: 0.0347, reported_charge: { path: "costUsd" } });
    // DT-20261218-treg-price-holds (D-0649, Gate 1 P2-7): the crawl correction declares a floor since revision 7 (its 0.0019 USD minimum per crawl), so the floor set is the three plus crawl
    // DT-20261219-treg-undercharge-sweep C7 (revision 10): the floor set also holds every price_sync entry that declares `now.quote_floor` (45 ids, tested in tests/dt-20261219-treg-undercharge-sweep.test.ts)
    const syncFloors = (JSON.parse(readFileSync(`${DIR}price_sync.json`, "utf8")) as { entries: Array<{ id: string; now?: { quote_floor?: true } }> }).entries.filter((e) => e.now?.quote_floor === true).map((e) => e.id);
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-4): 45 -> 47, the 2 icypeas search ids now declare quote_floor (revision 16); pinned exactly, never a floor
    expect(syncFloors).toHaveLength(47);
    expect(syncFloors).toEqual(expect.arrayContaining(["icypeas.companies.search", "icypeas.people.search"]));
    // OPS-TREG-price-rev16 CHANGED (D-0810): + the 3 limadata declared floors (corrections with quoteFloor, sinceRev 16); the set is 54 = 3 + crawl + 47 + 3
    const LIMADATA_FLOORS = ["limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"];
    expect(QUOTE_FLOOR_IDS.size).toBe(54);
    expect([...QUOTE_FLOOR_IDS].sort()).toEqual([...NEW, "crawl4ai.web.crawl", ...syncFloors, ...LIMADATA_FLOORS].sort());
  });
  it("a fresh snapshot takes every correction once; a second pass is already correct; a drifted type throws", () => {
    const c = fresh();
    expect(applyPriceCorrections(c).map((r) => r.state)).toEqual(DECLARED_PRICE_CORRECTIONS.map(() => "applied"));
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-4): the 3 limadata corrections of revision 16 add a `basis` only, so their old tuple (record, 0.002) still matches the corrected object and the second pass reports `applied` for exactly those 3; the cost after pass 2 deep-equals the cost after pass 1 (a no-op in effect); the 17 older ones stay `already_correct`
    const costs = (x: TregCatalog) => JSON.stringify(x.endpoints.map((e) => [e.id, e.cost, e.inputs]));
    const afterPass1 = costs(c);
    const LIMADATA_R16 = ["limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"];
    expect(DECLARED_PRICE_CORRECTIONS.filter((x) => x.sinceRev === 16).map((x) => x.id)).toEqual(LIMADATA_R16);
    expect(applyPriceCorrections(c).map((r) => [r.id, r.state])).toEqual(DECLARED_PRICE_CORRECTIONS.map((x) => [x.id, LIMADATA_R16.includes(x.id) ? "applied" : "already_correct"]));
    expect(costs(c)).toBe(afterPass1);
    const d = fresh();
    (d.byId.get(TOMBA) as unknown as { cost: Record<string, unknown> }).cost = { ...d.byId.get(TOMBA)!.cost, type: "per_result" };
    expect(() => applyPriceCorrections(d)).toThrow(/tomba\.companies\.search\.reveal/);
  });
  it("billed on empty: anyapi's words say billed, tomba's empty page is not, aiark unchanged", () => {
    expect(tregPricingOf(catalog.byId.get(ANYAPI)!).billedOnFailure).toBe(true);
    expect(tregPricingOf(catalog.byId.get(TOMBA)!).billedOnFailure).toBe(false);
    expect(tregPricingOf(catalog.byId.get(AIARK)!).billedOnFailure).toBe(false);
  });
});

describe("the card numbers (D-0554), from the planner's own pricing on the loaded catalog", () => {
  it.each([
    ["aiark 50 rows, unchanged", AIARK, 1, 50, [20.259525, 1013, 1165]],
    ["tomba 3 rows", TOMBA, 48, 3, [45.045, 136, 156]],
    ["tomba 10 rows", TOMBA, 48, 10, [13.5135, 136, 156]],
    ["tomba 50 rows", TOMBA, 48, 50, [2.75573, 138, 159]],
    ["anyapi 3 pages, unchanged", ANYAPI, 3, 3, [34.558334, 104, 120]],
    ["anyapi 10 pages", ANYAPI, 10, 10, [16.0875, 161, 186]],
  ] as const)("%s", (_label, id, rpp, rows, want) => {
    expect(card(id, rpp, rows)).toEqual(want);
  });
  it("a cheaper sample never prices below the declared basis (anyapi: a pre-correction $0.0045 ten-page sample still quotes 16.0875)", () => {
    expect(card(ANYAPI, 10, 10, 0.0045)).toEqual([16.0875, 161, 186]);
    expect(card(TOMBA, 48, 50, 0.000178 * 48)).toEqual([2.75573, 138, 159]);
  });
  it("a dearer sample still wins (the larger of the two)", () => {
    expect(card(ANYAPI, 10, 10, 0.03)[0]).toBeGreaterThan(16.0875);
  });
});

describe("aiark: per result at parity, size 1 is the legal outbound call", () => {
  const e = catalog.byId.get(AIARK)!;
  it("explicit size 1: the estimate and the bound are the old price (0.0026335); an omitted size is 10 rows (10x)", () => {
    expect(estimateCallUsd(e, { size: 1 }, catalog)).toBe(0.0026335);
    expect(estimateCallUsd(e, {}, catalog)).toBeCloseTo(0.026335, 12);
  });
  it("the gateway refuses a call with no size (the size input is required) and calls no provider", async () => {
    const w = world({ call: async () => tregResult({ content: [] }, 0) });
    const r = await w.gateway.tregCall({ endpoint_id: AIARK, params: { page: 0, query: "x" } });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toMatch(/missing_params/);
    expect(w.call).not.toHaveBeenCalled();
  });
});

describe("anyapi: billed per page with a per-call minimum, and a per-request cap", () => {
  const e = catalog.byId.get(ANYAPI)!;
  it("the estimate of a call is never below $0.0045 (an empty answer is billed), and is $0.00125 a page above it", () => {
    for (let n = 1; n <= 10; n += 1) expect(estimateCallUsd(e, { url: "https://a.example", limit: n }, catalog)).toBeCloseTo(Math.max(0.0045, 0.00125 * n), 12);
    expect(callEstimateUsd(unitCost(e, catalog)!, 1)).toBe(0.0045);
  });
  it("the request cap is 1.2 x $0.0347 = $0.04164; no other endpoint has one", () => {
    expect(declaredRequestCapUsd(e)).toBe(0.04164);
    expect(catalog.endpoints.filter((x) => declaredRequestCapUsd(x) !== null).map((x) => x.id)).toEqual([ANYAPI]);
  });
  it("the gateway holds at most $0.04164 per request for anyapi, not the money left", async () => {
    const w = world({ budgetUsd: 5, call: async () => tregResult({ pages: [{ url: "https://a.example" }] }, 0.0125) });
    await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
    expect(w.call).toHaveBeenCalled();
    const sent = Number((w.call.mock.calls[0][0] as TregCallOptions).routeMaxCostUsd);
    expect(sent).toBeLessThanOrEqual(0.04164);
    expect(sent).toBeGreaterThanOrEqual(0.0347);
  });
});

describe("P0-2: every quoting path prices a corrected id at the larger of its saved sample and the declared basis", () => {
  it("the floor per raw row: tomba a page over min(48, rows); anyapi max($0.00125, $0.0045 / pages a call); aiark its record price; 0 for any other id", () => {
    expect(declaredFloorRowUsd(TOMBA, 3)).toBeCloseTo(0.0089 / 3, 15);
    expect(declaredFloorRowUsd(TOMBA, 500)).toBeCloseTo(0.0089 / 48, 15);
    expect(declaredFloorRowUsd(ANYAPI, 2)).toBeCloseTo(0.00225, 15);
    expect(declaredFloorRowUsd(ANYAPI, 50)).toBe(0.00125);
    expect(declaredFloorRowUsd(AIARK, 50)).toBe(0.0026335);
    expect(declaredFloorRowUsd("findymail.search.employees", 3)).toBe(0);
  });

  const stage = (endpoint: string, rows: number, costPerRow: number): PricedStage => ({ key: "s", title_ar: "x", endpoint_id: endpoint, planned_rows: rows, expected_rows: rows, deliver: true, parent_key: null, columns: [], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: costPerRow }) as unknown as PricedStage;
  it("stagePriceInputs (every re-price, edit, approval and funding schedule): a sample below the floor is lifted to it; one above it is kept; another endpoint is untouched", () => {
    expect(stagePriceInputs([stage(ANYAPI, 10, 0.00045)])[0].costPerRowUsd).toBe(0.00125);
    expect(stagePriceInputs([stage(ANYAPI, 10, 0.003)])[0].costPerRowUsd).toBe(0.003);
    expect(stagePriceInputs([stage(TOMBA, 50, 0.000178)])[0].costPerRowUsd).toBeCloseTo(0.0089 / 48, 15);
    expect(stagePriceInputs([stage("findymail.search.employees", 10, 0.00001)])[0].costPerRowUsd).toBe(0.00001);
  });

  // the OLD LOOP: the plan is priced from the recorded calls the model cites (agent/src/tools.ts lookup.call)
  const oldLoop = (endpoint: string, rows: number, call: { costUsd: number; rows: number }) => {
    const calls = new Map([["call_0001", { id: "call_0001", endpointId: endpoint, ok: true, costUsd: call.costUsd, rows: call.rows, durationMs: 1000 }]]);
    const lookup: PlanLookup = { call: (id) => calls.get(id) ?? null, evidenceText: () => "p1 https://a.example/p1 page one", endpointAllowed: () => true };
    const checked = validateAndPricePlan({
      summary_ar: "ستحصل على صفحات الموقع.",
      stages: [{ key: "pages", title_ar: "صفحات الموقع", endpoint_id: endpoint, expected_rows: rows, parent_key: null, deliver: true, columns: [{ key: "url", title_ar: "الرابط" }, { key: "text", title_ar: "النص" }], sample_rows: [{ id: "p1", url: "https://a.example/p1", text: "page one" }], measured_by: ["call_0001"] }],
    }, lookup);
    if (!checked.ok) throw new Error(checked.issues.join("; "));
    return checked.plan;
  };
  it("old loop, anyapi: a pre-correction sample ($0.0045 for 10 pages) resumed after the correction quotes as a sample at the declared basis; a cheaper new sample too; a dearer one quotes higher", () => {
    const atBasis = oldLoop(ANYAPI, 10, { costUsd: 0.0125, rows: 10 }).price;
    const stale = oldLoop(ANYAPI, 10, { costUsd: 0.0045, rows: 10 }).price;
    const cheaper = oldLoop(ANYAPI, 10, { costUsd: 0.002, rows: 10 }).price;
    const dearer = oldLoop(ANYAPI, 10, { costUsd: 0.03, rows: 10 }).price;
    for (const p of [stale, cheaper]) expect([p.unitPricePoints, p.maxChargePoints, p.reservePoints]).toEqual([atBasis.unitPricePoints, atBasis.maxChargePoints, atBasis.reservePoints]);
    expect(dearer.unitPricePoints).toBeGreaterThan(atBasis.unitPricePoints);
    expect(stale.pricedUnder).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9); DT-20261218-treg-rev8-holds: revision 8 (3 TREG row bills with sinceRev 8: icypeas x2, leadsforge phone bulk); DT-20261218-treg-price-holds: revision 7 (D-0649); DT-20261216-treg-repricing: revision 6 (44 crawl4ai prices rose to TREG's live price)
  });
  it("old loop, tomba: a pre-correction page ($0.000178 x 48 rows) prices as one page at $0.0089", () => {
    const atBasis = oldLoop(TOMBA, 50, { costUsd: 0.0089, rows: 48 }).price;
    const stale = oldLoop(TOMBA, 50, { costUsd: 0.000178 * 48, rows: 48 }).price;
    expect([stale.unitPricePoints, stale.reservePoints]).toEqual([atBasis.unitPricePoints, atBasis.reservePoints]);
  });

  it("a fresh approval of the floored card re-prices to the same numbers and is approved; a stored card that kept the raw sample's price is refused plan_changed", async () => {
    const plan = { ...oldLoop(ANYAPI, 10, { costUsd: 0.0045, rows: 10 }) } as PricedPlan;
    const again = repriceStoredPlan(plan);
    expect([again.unitPricePoints, again.reservePoints, again.deliveredRows]).toEqual([plan.price.unitPricePoints, plan.price.reservePoints, plan.price.deliveredRows]);
    const ok = await approveMission(fakeMoneyClient({ balance: 10_000 }).client, { id: "msn_cd2_ok", user_id: "u_cd2", plan });
    expect(ok.ok).toBe(true);
    const raw = priceMissionByCode([{ rows: 10, costPerRowUsd: 0.00045, deliver: true }], { settings: plan.price.settings });
    const forged = { ...plan, price: { ...plan.price, unitPricePoints: raw.unitPricePoints, maxChargePoints: raw.maxChargePoints, reservePoints: raw.reservePoints } } as PricedPlan;
    const refused = await approveMission(fakeMoneyClient({ balance: 10_000 }).client, { id: "msn_cd2_no", user_id: "u_cd2", plan: forged });
    expect(refused).toMatchObject({ ok: false, code: "plan_changed" });
  });

  it("the B2B companies card reads tomba's catalog price ($0.0089 a call) and its stage costs one page over the rows it collects", () => {
    const b2b = B2B_CARDS.find((c) => c.endpointId === TOMBA)!;
    expect([b2b.costUsd, b2b.costUnit]).toEqual([0.0089, "call"]);
  });
});

describe("re-quote: a revision-4 card that depends on a corrected id is re-quoted; nothing else is", () => {
  const cardAt = (endpoint: string, rev: number) => ({ stages: [{ endpoint_id: endpoint }], price: { pricedUnder: rev } }) as never;
  it("aiark, tomba and anyapi cards under revision 4 re-quote (the old direct aiark card by design); under revision 5 they do not", () => {
    for (const id of NEW) {
      expect(planNeedsRequote(cardAt(id, 4)), id).toBe(true);
      expect(planNeedsRequote(cardAt(id, 5)), id).toBe(false);
    }
  });
  it("the routed people search (aiark is a sibling) keeps its worst-sibling price, so its revision-4 cards are not re-quoted; an unrelated card is not", () => {
    expect(catalog.byId.get("treg.people.search")!.siblings).toContain(AIARK);
    expect(planNeedsRequote(cardAt("treg.people.search", 4))).toBe(false);
    // OPS-TREG-price-rev13 (A1, D-0781): findymail.search.employees is no longer "unrelated" (its price moved at revision 13, so a revision-4 card on it is re-quoted, proven in tests/ops-treg-price-rev13.test.ts); the unrelated counter is a live companies source no revision ever touched
    expect(planNeedsRequote(cardAt("openmart.companies.search", 4))).toBe(false);
  });
  it("revision 5 changed exactly the three ids", () => {
    expect([...priceChangedSince(catalog)].filter(([, rev]) => rev === 5).map(([id]) => id).sort()).toEqual([...NEW].sort());
  });
});

describe("counter-case: every other endpoint is byte-identical", () => {
  it("a fresh snapshot with the revision-5 corrections differs from one without them in exactly the three endpoints", () => {
    const withAll = fresh();
    applyPriceCorrections(withAll);
    const without = fresh();
    applyPriceCorrections(without, DECLARED_PRICE_CORRECTIONS.filter((c) => c.sinceRev !== 5));
    const diff = withAll.endpoints.filter((e) => JSON.stringify(e) !== JSON.stringify(without.byId.get(e.id))).map((e) => e.id).sort();
    expect(diff).toEqual([...NEW].sort());
  });
  it("for every other endpoint: no declared minimum, no floor, no cap, and the declared basis is the old formula", () => {
    // DT-20261218-treg-price-holds (D-0649): the revision-7 endpoints (a declared bill, the crawl minimum) have their own tests (tests/dt-20261218-treg-price-holds.test.ts)
    const rev7 = new Set([...priceChangedSince(catalog)].filter(([, rev]) => rev === 7 || rev === 9).map(([id]) => id)); // DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9): the 2 diffbot search ids (sinceRev 7 -> 9, a declared request cap) are tested in tests/dt-20261219-diffbot-facet-cap.test.ts
    // DT-20261219-treg-undercharge-sweep (revision 10, D-0651): the 113 revision-10 ids and every id whose entry declares a request cap (622 cap-only B2 entries) have their own tests (tests/dt-20261219-treg-undercharge-sweep.test.ts)
    const capped = (JSON.parse(readFileSync(`${DIR}price_sync.json`, "utf8")) as { entries: Array<{ id: string; now?: { bill?: { request_cap_x?: number } } }> }).entries.filter((e) => e.now?.bill?.request_cap_x !== undefined).map((e) => e.id);
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-4): the 5 ids that declare a floor since revision 16 (2 icypeas search ids, 3 limadata search ids) are named exactly, no wildcard and no provider filter; `tests/ops-treg-price-rev16.test.ts` tests them
    const REV16_FLOOR_IDS = ["icypeas.companies.search", "icypeas.people.search", "limadata.companies.search", "limadata.people.employees.search", "limadata.people.search"];
    // OPS-TREG-price-rev16 (D-0810): the 2 influencersclub ids were revision-10 ids (a floor since revision 10) and are re-stamped sinceRev 16 (a row path), so they stay in the swept set by name; their floor is tested in tests/dt-20261219-treg-undercharge-sweep.test.ts and tests/ops-treg-price-rev16.test.ts
    const INFLUENCERSCLUB_R16 = ["influencersclub.creators.search", "influencersclub.creators.similar"];
    const swept = new Set([...[...priceChangedSince(catalog)].filter(([, rev]) => rev === 10).map(([id]) => id), ...INFLUENCERSCLUB_R16, ...capped]);
    for (const e of catalog.endpoints) {
      if (NEW.includes(e.id) || rev7.has(e.id) || R20_CHANGED.includes(e.id) || // DT-20270101-PRICE-REV20 CHANGED: the 11 re-priced PredictLeads ids were exempt here as revision-7 rows; they now carry sinceRev 20 (their values: tests/dt-20270101-treg-price-rev20.test.ts)
           swept.has(e.id) || REV16_FLOOR_IDS.includes(e.id)) continue;
      const uc = unitCost(e, catalog);
      expect(declaredFloorRowUsd(e.id, 7), e.id).toBe(0);
      expect(declaredRequestCapUsd(e), e.id).toBeNull();
      if (!uc) continue;
      expect(uc.minCallUsd, e.id).toBeUndefined();
      for (const rpp of [1, 3, 10, 48]) expect(declaredRowUsd(e, uc, rpp, 5), e.id).toBe(uc.unit === "record" ? uc.usd : uc.usd / rpp);
      expect(callEstimateUsd(uc, 10), e.id).toBe(uc.unit === "call" ? uc.usd : uc.usd * 10);
    }
  });
});

/** The gateway on fakes (tests/dt-0119-11-header-money.test.ts's harness). */
function world(o: { budgetUsd?: number; call: (x: TregCallOptions) => Promise<TregCallResult> }) {
  const MISSION = "msn_cd2";
  const store = createMemoryStore();
  store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_cd2" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const call = vi.fn(o.call);
  const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const gateway = createGateway({
    store, client: CLIENT, missionId: MISSION, userId: USER_ID, jobId: "job_cd2", phase: "execution", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: o.budgetUsd ?? 5, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "test", counter: { seq: 0 },
  } as never);
  return { gateway, call };
}
