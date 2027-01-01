import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/functions/shared/tregClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/functions/shared/tregClient")>()), maxTregAttempts: (o: { token?: string; singleAttempt?: boolean }) => (o.token || o.singleAttempt ? 1 : 4) }));

import { createGateway, estimateCallUsd, type Gateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { isSellable, loadTregCatalog, loadTregPriceBaseline, SYNCED_PRICE_SINCE } from "../src/lib/treg/catalog";
import { CATALOG_PRICE_REV } from "../src/lib/treg/priceRev";
import { declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261218-treg-rev8-holds (Tier A, revision 8): the Phase 2 drift run found ids where TREG reserves more rows than we estimated (hold_above_estimate).
 * Revision 8 adds TREG's published row bill to 3 ids through the same `now.bill` data as revision 7 (no new code path, no name in code); unit and price stay as they were.
 * The ids are named ONLY as test pins of the revision-8 data. The TREG hold below is TREG's published bill (public metadata, read 2026-12-18): unit price x the rows the request reserves.
 */
const catalog = loadTregCatalog();
const ICY_CO = "icypeas.companies.search";
const ICY_PEOPLE = "icypeas.people.search";
const PHONE = "leadsforge.people.phone.find.bulk";
const REV8_IDS = [ICY_CO, ICY_PEOPLE, PHONE].sort();
const SYNC = JSON.parse(readFileSync("data/treg/price_sync.json", "utf8")) as { revision: number; entries: Array<Record<string, any>> };
const REV8 = SYNC.entries.filter((e) => e.sinceRev === 8);
// OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): the 2 icypeas search entries are re-stamped sinceRev 16 (a block of 50 rows, a floor), so the sinceRev-8 set shrinks to the leadsforge phone bulk; the 3 ids stay the revision-8 ids and the icypeas pair is checked under its revision-16 stamp (tests/ops-treg-price-rev16.test.ts proves the rest)
const REV8_ALL = SYNC.entries.filter((e) => [ICY_CO, ICY_PEOPLE, PHONE].includes(e.id));
const ep = (id: string) => catalog.byId.get(id)!;

/** TREG's published bill: `pagination.size` (default 100, max 200) x 0.00038 USD for icypeas; the people list x 0.245 USD (max 500) for the phone bulk. */
const tregHoldUsd = (id: string, params: Record<string, any>): number => {
  if (id === PHONE) return (Array.isArray(params.people) && params.people.length > 0 ? params.people.length : 500) * 0.245;
  const size = params.pagination?.size;
  return Math.min(typeof size === "number" && size >= 1 ? Math.floor(size) : 100, 200) * 0.00038;
};
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ first_name: `p${i}`, domain: "a.example" }));

describe("R1 the data: 3 entries at sinceRev 8, a bill only, unit and price unchanged", () => {
  it("revision 8 (9 since DT-20261219-diffbot-facet-cap), 116 entries; the 3 new ones carry TREG's published rows and nothing else moved", () => {
    expect([CATALOG_PRICE_REV, SYNC.revision, SYNC.entries.length]).toEqual([20, 20, 971]); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-RETIRED-41: +40 withdrawal-only entries (count only). Earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14; the entry count 851 -> 855); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11, 846 entries (+ 5 Cloro rows at sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10, 841 entries (+ 113 rows of revision 10, + 622 cap-only rows); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9)
    expect(REV8.map((e) => e.id)).toEqual([PHONE]); // OPS-TREG-price-rev16 CHANGED: 3 -> the leadsforge id alone
    expect(REV8_ALL.map((e) => e.id).sort()).toEqual(REV8_IDS);
    expect(REV8_ALL.filter((e) => e.sinceRev === 16).map((e) => e.id).sort()).toEqual([ICY_CO, ICY_PEOPLE]);
    const baseline = loadTregPriceBaseline();
    for (const e of REV8_ALL) {
      const was = baseline.byId.get(e.id)!.cost!;
      expect(e.was, e.id).toEqual({ unit: was.unit, usd: was.usd });
      expect([e.now.unit, e.now.usd], e.id).toEqual([was.unit, was.usd]);
      // DT-20261219-treg-undercharge-sweep B2: leadsforge phone bulk also gains the cap-only request_cap_x (no price move, sinceRev stays 8)
      expect(Object.keys(e.now.bill), e.id).toEqual(e.id === "leadsforge.people.phone.find.bulk" ? ["rows", "request_cap_x"] : ["rows", "block"]); // OPS-TREG-price-rev16 CHANGED: the icypeas bill gains `block` (50)
      expect(e.since, e.id).toBe(e.id === PHONE ? "2026-12-18" : "2026-12-24");
    }
    expect(REV8_ALL.find((e) => e.id === ICY_CO)!.now.bill).toEqual({ rows: { path: "pagination.size", default: 100, max: 200 }, block: 50 }); // OPS-TREG-price-rev16 CHANGED (D-0810): + block 50
    expect(REV8_ALL.find((e) => e.id === ICY_PEOPLE)!.now.bill).toEqual({ rows: { path: "pagination.size", default: 100, max: 200 }, block: 50 }); // OPS-TREG-price-rev16 CHANGED (D-0810): + block 50
    expect(REV8.find((e) => e.id === PHONE)!.now.bill).toEqual({ rows: { path: "people", default: null, max: 500, count: "items" }, request_cap_x: 1.2 }); // DT-20261219-treg-undercharge-sweep B2: + the cap-only request_cap_x
  });
  it("no `send`: the customer row price is unchanged (no sealed rows, block or fee)", () => {
    for (const id of REV8_IDS) {
      const uc = unitCost(ep(id), catalog)!;
      // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): icypeas blockRows is 50 now (TREG bills 1 credit per started block of 50 rows); the call fee and sealed rows stay undefined; the leadsforge id is unchanged
      expect([uc.blockRows, uc.callFeeUsd, uc.sealedRows], id).toEqual([id === PHONE ? undefined : 50, undefined, undefined]);
      // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): a 10-row page of icypeas starts a whole block of 50 (0.019 USD), so its per-row rate is 0.0019; a full block (50 rows) and 100 rows are the old 0.00038 per row; the leadsforge id is unchanged
      if (id === PHONE) expect(declaredRowUsd(ep(id), uc, 10, 50), id).toBeCloseTo(uc.usd, 12);
      else {
        expect(declaredRowUsd(ep(id), uc, 10, 50), id).toBeCloseTo(0.0019, 12);
        expect(declaredRowUsd(ep(id), uc, 50, 50), id).toBeCloseTo(0.00038, 12);
        expect(declaredRowUsd(ep(id), uc, 100, 100), id).toBeCloseTo(0.00038, 12);
      }
    }
  });
  it("COUNTER: the retired companyenrich scroll ids stay withdrawn and are never sold (no entry in revision 8)", () => {
    const scroll = [...(catalog.withdrawnIds ?? [])].filter((id) => id.startsWith("companyenrich.") && id.endsWith(".scroll"));
    expect(scroll).toHaveLength(3);
    for (const id of scroll) { expect(isSellable(id, catalog), id).toBe(false); expect(REV8.some((e) => e.id === id), id).toBe(false); }
  });
});

describe("R2 MUST-PASS: our estimate >= TREG's hold at rows 1, default (absent), max and over max", () => {
  it.each([
    [ICY_CO, {}], [ICY_CO, { pagination: {} }], [ICY_CO, { pagination: { size: 1 } }], [ICY_CO, { pagination: { size: 100 } }], [ICY_CO, { pagination: { size: 200 } }], [ICY_CO, { pagination: { size: 5000 } }],
    [ICY_PEOPLE, {}], [ICY_PEOPLE, { pagination: { size: 1 } }], [ICY_PEOPLE, { pagination: { size: 100 } }], [ICY_PEOPLE, { pagination: { size: 200 } }],
    [PHONE, { people: people(1) }], [PHONE, { people: people(10) }], [PHONE, { people: people(500) }], [PHONE, {}],
  ] as const)("%s %j", (id, params) => {
    const est = estimateCallUsd(ep(id), { query: "x", ...params } as Record<string, unknown>, catalog);
    expect(est).toBeGreaterThanOrEqual(tregHoldUsd(id, params as Record<string, any>) - 1e-12);
  });
  it("the exact numbers: icypeas absent 0.038 (was 0.0038, a free 402), phone 11 people 2.695 (was 2.45, a free 402)", () => {
    expect(estimateCallUsd(ep(ICY_CO), { query: "x" }, catalog)).toBeCloseTo(0.038, 12);
    expect(estimateCallUsd(ep(ICY_CO), { query: "x", pagination: { size: 5 } }, catalog)).toBeCloseTo(0.019, 12); // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): 0.0019 -> 0.019, 5 rows still start one block of 50 (1 credit); icypeas absent stays 0.038 (100 rows = 2 blocks)
    expect(estimateCallUsd(ep(PHONE), { people: people(11) }, catalog)).toBeCloseTo(2.695, 12);
  });
});

/** A gateway on the real catalog and a fake TREG that records the request (as in tests/dt-20261218-treg-price-holds.test.ts). */
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig(budgetUsd = 200) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 1000 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], 0.001); });
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase: "execution", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: budgetUsd, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, store };
}
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);

describe("R3 the gateway: nothing is written into the request; a phone list over 500 is refused before any call", () => {
  it("icypeas without pagination is sent as asked (no `send`), its call is estimated at TREG's default 100 rows", async () => {
    const r = rig();
    await r.gateway.tregCall({ endpoint_id: ICY_CO, params: { query: "x" } });
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0].params?.pagination).toBeUndefined();
    expect(r.store.calls.find((c) => c.endpoint_id === ICY_CO)!.estimate_usd).toBeCloseTo(0.038, 12);
    await r.gateway.tregCall({ endpoint_id: ICY_PEOPLE, params: { query: "x", pagination: { size: 250 } } });
    expect(r.seen[1].params?.pagination).toEqual({ size: 200 }); // above TREG's max: clamped (the rev-7 seal), not refused with a 400
  });
  it("phone bulk: 501 people → missing_params, 0 calls; 2 people are sent as is", async () => {
    const r = rig();
    expect(refusedOf(await r.gateway.tregCall({ endpoint_id: PHONE, params: { people: people(501) } }))).toBe("missing_params");
    expect(r.call).not.toHaveBeenCalled();
    await r.gateway.tregCall({ endpoint_id: PHONE, params: { people: people(2) } });
    expect((r.seen[0].params?.people as unknown[]).length).toBe(2);
  });
});

function plan(endpointId: string, usd: number, revision: number): PricedPlan {
  const rows = endpointId === PHONE ? 5 : 50; // 50 phones (0.245 USD each) would pass the 25,000-point job cap of the fake money client
  const stages: PricedStage[] = [{
    key: "people", title_ar: "أشخاص", endpoint_id: endpointId, parent_key: null,
    expected_rows: rows, planned_rows: rows, measured_cost_per_row_usd: usd, measured_from_calls: [],
    deliver: true, columns: [], sample_rows: [], measured_by: [],
  }];
  return { summary_ar: "أشخاص", stages, price: { ...priceMissionByCode([{ rows, costPerRowUsd: usd, deliver: true }]), pricedUnder: revision } };
}
const mission = (stored: PricedPlan) => ({ plan: stored, id: "msn_rev8", user_id: "user_test" });

describe("R4 cards: an unapproved card priced before revision 8 on a changed id is re-quoted with 0 money calls; approved work keeps its price", () => {
  it("exactly the leadsforge id takes effect at 8 (the 2 icypeas ids moved to 16); the revision-7 ids stay at 7", () => {
    const since = priceChangedSince(catalog);
    expect([...since].filter(([, r]) => r === 8).map(([id]) => id).sort()).toEqual([PHONE]); // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): the sinceRev-8 set shrinks to leadsforge only
    expect(SYNCED_PRICE_SINCE.filter((s) => s.sinceRev === 8).map((s) => s.id).sort()).toEqual([PHONE]);
    expect([...since].filter(([id]) => [ICY_CO, ICY_PEOPLE].includes(id)).sort()).toEqual([[ICY_CO, 16], [ICY_PEOPLE, 16]]);
    expect(since.get("leadsforge.people.email.find.bulk")).toBe(7);
  });
  it.each(REV8_IDS)("%s: a stale card → plan_changed before any reserve (0 money calls); a card priced under the id's current revision approves at its shown hold", async (id) => {
    const usd = unitCost(ep(id), catalog)!.usd;
    // OPS-TREG-price-rev16 CHANGED (D-0810, HoCR G1-r1 P1-5): both halves kept. The icypeas pair is stale under every revision below 16 (8 and 15 too), the leadsforge id below 8; the current card is priced under 16 / 8
    const stale = id === PHONE ? [1, 6, 7] : [1, 6, 7, 8, 15];
    const currentRev = id === PHONE ? 8 : 16;
    for (const rev of stale) {
      expect(planNeedsRequote(plan(id, usd, rev), catalog), String(rev)).toBe(true);
      const { client, calls, ledger } = fakeMoneyClient();
      expect(await approveMission(client, mission(plan(id, usd, rev))), String(rev)).toMatchObject({ ok: false, code: "plan_changed" });
      expect(calls, String(rev)).toEqual([]);
      expect(ledger.map((row) => row.type), String(rev)).toEqual(["topup"]);
    }
    const current = plan(id, usd, currentRev);
    expect(planNeedsRequote(current, catalog)).toBe(false);
    const { client } = fakeMoneyClient();
    expect(await approveMission(client, mission(current))).toMatchObject({ ok: true, reservePoints: current.price.reservePoints });
  });
  it.each(REV8_IDS)("%s: the re-quote of a revision-7 card is the same price (rate unchanged), only the stamp moves", (id) => {
    const usd = unitCost(ep(id), catalog)!.usd;
    const old = plan(id, usd, 7);
    const again = repriceStoredPlan(old);
    expect(again.pricedUnder).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10 (D-0651: 113 TREG price rows with sinceRev 10, 622 cap-only rows with no price move); DT-20261219-diffbot-facet-cap: revision 9 (2 diffbot search caps, sinceRev 9)
    expect([again.unitPricePoints, again.maxChargePoints, again.reservePoints]).toEqual([old.price.unitPricePoints, old.price.maxChargePoints, old.price.reservePoints]);
  });
  it("COUNTER: a revision-7 card on an id revision 8 did not touch is not re-quoted", () => {
    expect(planNeedsRequote(plan("leadsforge.people.email.find.bulk", 0.0245, 7), catalog)).toBe(false);
    expect(planNeedsRequote(plan("aviato.companies.search", 0.000178, 1), catalog)).toBe(false);
  });
});
