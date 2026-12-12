import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approveMission, weightedSettlementReady } from "../src/lib/agentMission/lifecycle";
import { stagePriceInputs, type PricedPlan, type PricedStage } from "../src/lib/agentMission/plan";
import { chargeForDelivered, priceMissionByCode, type MissionPriceResult } from "../src/lib/agentMission/price";
import { planStageWeights, weightedSettlementCharge } from "../src/lib/agentMission/stageWeights";
import { fakeMoneyClient } from "./helpers/agentMoney";

/**
 * DT-20261205-mixed-items P0-1 (HoCR Gate 2 r1, D-0542). A card of several items settles each item at its OWN sealed unit, never at its rounded-up charge spread over its rows.
 * Fixture: 10 companies + 10 news (0.00894 / 0.049 USD a row): units 56.32 / 276.65, charges 564 / 2767, hold 3830. Synthetic ids and rows only; the money is the fake client (the SQL's arithmetic).
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
beforeEach(() => vi.stubEnv("JOB_MAX_POINTS_CAP", ""));
afterEach(() => vi.unstubAllEnvs());

const stage = (key: string, rows: number, usd: number, parent_key: string | null = null): PricedStage => ({
  key, title_ar: "عناصر", planned_rows: rows, expected_rows: rows, parent_key, deliver: true, endpoint_id: `fixture.${key}`,
  columns: [{ key: "name", title_ar: "الاسم" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: usd,
} as unknown as PricedStage);
const byItems = (st: PricedStage[]): MissionPriceResult => priceMissionByCode(stagePriceInputs(st), { byItems: true });
const STAGES = () => [stage("companies", 10, 0.00894), stage("news", 10, 0.049)];
const PLAN = (): PricedPlan => ({ summary_ar: "شركات وأخبار", stages: STAGES(), price: byItems(STAGES()) } as unknown as PricedPlan);
const itemOf = (plan: PricedPlan, key: string) => plan.price.items!.find((i) => i.stageKeys.includes(key))!;
// each item's own price for what it delivered (its sealed unit, the item priced as its own card)
const ownPrice = (plan: PricedPlan, c: number, n: number) => chargeForDelivered(c, itemOf(plan, "companies").unitPricePoints) + chargeForDelivered(n, itemOf(plan, "news").unitPricePoints);
const charge = (plan: PricedPlan, c: number, n: number) => weightedSettlementCharge({ unitPricePoints: plan.price.unitPricePoints, weights: planStageWeights(plan)!, billable: { companies: c, news: n }, reservedPoints: plan.price.reservePoints });

async function settled(c: number, n: number) {
  const money = fakeMoneyClient({ balance: 10_000 });
  const approved = await approveMission(money.client, { id: "msn_p0settle", user_id: "fixture-user", plan: PLAN() });
  if (!approved.ok) throw new Error(`not approved: ${approved.code}`);
  await money.client.rpc("complete_chunk", { p_job_id: approved.jobId, p_expected_step: 0, p_new_cursor: "completed", p_new_delivered_units: c + n, p_cost_usd: 0 });
  const r = await money.client.rpc("settle_job_by_weights_atomic", { p_job_id: approved.jobId, p_units: { companies: c, news: n } });
  return { approved, money, charged: r.data?.charged_credits as number };
}

describe("P0-1 Gate 2 r1: a card of several items charges each item at its own sealed unit", () => {
  it("the fixture's sealed numbers (units, charges, hold)", () => {
    const plan = PLAN();
    expect(plan.price.items!.map((i) => [i.unitPricePoints, i.maxChargePoints, i.reservePoints])).toEqual([[56.32, 564, 648], [276.65, 2767, 3182]]);
    expect([plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([564 + 2767, 3830]);
  });

  it("(1) 3 companies, 0 news: 169 = chargeForDelivered(3, the companies item's own unit 56.32), through approval and the settle function (was 170)", async () => {
    const plan = PLAN();
    expect(chargeForDelivered(3, itemOf(plan, "companies").unitPricePoints)).toBe(169);
    expect(charge(plan, 3, 0)).toBe(169);
    const s = await settled(3, 0);
    expect(s.charged).toBe(chargeForDelivered(3, itemOf(plan, "companies").unitPricePoints));
    expect(s.money.ledger.filter((r) => r.job_id === s.approved.jobId).map((r) => [r.id.slice(0, 4), r.delta])).toEqual([["res_", -3830], ["rel_", 3830], ["chg_", -169]]);
  });

  it("(2) a full delivery charges at most the sum of the item prices (under one point less per extra item), nothing billed charges 0, every charge within the hold and the cap", async () => {
    const plan = PLAN();
    const sum = itemOf(plan, "companies").maxChargePoints + itemOf(plan, "news").maxChargePoints;
    expect(sum).toBe(564 + 2767);
    const full = (await settled(10, 10)).charged;
    // the existing weighted SQL cannot charge both the rounded-up sum at full and each item's own price at every partial (D-0542 report): a full delivery is ceil(10 x 56.32 + 10 x 276.65) = ceil(3329.7) = 3330 ≤ 3331
    expect(full).toBe(charge(plan, 10, 10));
    expect(full).toBeLessThanOrEqual(sum);
    expect(full).toBeGreaterThanOrEqual(sum - (plan.price.items!.length - 1));
    expect(full).toBe(3330);
    expect(charge(plan, 0, 0)).toBe(0);
    for (let c = 0; c <= 10; c++) for (let n = 0; n <= 10; n++) {
      const x = charge(plan, c, n);
      expect(x).toBeLessThanOrEqual(plan.price.reservePoints);
      expect(x).toBeLessThanOrEqual(25_000);
    }
  });

  it("(3) all 121 pairs: every charge ≤ Σ per-item ceil(n_i × u_i), 0 cases above (the settle function agrees with the mirror)", async () => {
    const plan = PLAN();
    const above: string[] = [];
    for (let c = 0; c <= 10; c++) for (let n = 0; n <= 10; n++) if (charge(plan, c, n) > ownPrice(plan, c, n)) above.push(`${c}/${n}`);
    expect(above).toEqual([]);
    for (const [c, n] of [[3, 0], [3, 3], [0, 7], [9, 1], [10, 9], [1, 10]]) expect((await settled(c, n)).charged, `${c}/${n}`).toBe(charge(plan, c, n));
  });

  it("(4) an itemized card is never held without its exact weights AND a weighted settlement that answers: refused, nothing held (never the one unit: 500 for 3/0)", async () => {
    const plan = PLAN();
    // the one unit would charge 3 companies the blended 166.55 each: 500, not 169
    expect(chargeForDelivered(3, plan.price.unitPricePoints)).toBe(500);
    // a database without 20261204010000: the probe says «not ready», nothing is quoted or held
    const old = fakeMoneyClient({ balance: 10_000, withoutWeightedSettlement: true });
    expect(await weightedSettlementReady(old.client)).toBe(false);
    expect(await approveMission(old.client, { id: "msn_p0settle_old", user_id: "fixture-user", plan })).toEqual({ ok: false, code: "settle_unavailable", messageAr: expect.any(String) });
    // only the two probes (the one above and approval's): no quote, no hold
    expect(old.calls.map((c) => [c.name, c.args.p_job_id])).toEqual([["settle_job_by_weights_atomic", "probe"], ["settle_job_by_weights_atomic", "probe"]]);
    expect(old.ledger.filter((r) => r.job_id)).toEqual([]);
    // the probe failing in any other way (network, a throw) is «not ready» too
    const broken = fakeMoneyClient({ balance: 10_000 });
    const realRpc = broken.client.rpc;
    broken.client.rpc = async (name: string, args: any) => { if (name === "settle_job_by_weights_atomic") throw new Error("network"); return realRpc(name, args); };
    expect((await approveMission(broken.client, { id: "msn_p0settle_net", user_id: "fixture-user", plan })).ok).toBe(false);
    expect(broken.ledger.filter((r) => r.job_id)).toEqual([]);
    // an item whose weight cannot be computed (two delivered stages in one item, a row count that is not the item's): no weights, refused before any call
    const odd = { ...plan, price: { ...plan.price, items: plan.price.items!.map((i, k) => (k === 0 ? { ...i, deliveredRows: 9 } : i)) } } as PricedPlan;
    expect(planStageWeights(odd)).toBeNull();
    // the ready database holds it and the quote carries the exact weights
    const ok = fakeMoneyClient({ balance: 10_000 });
    expect(await weightedSettlementReady(ok.client)).toBe(true);
    expect((await approveMission(ok.client, { id: "msn_p0settle_ok", user_id: "fixture-user", plan })).ok).toBe(true);
    expect(ok.calls.find((c) => c.name === "create_quote_atomic")?.args.p_items[0].stageWeights).toEqual({ companies: { w: 56_320_000_000, rows: 10 }, news: { w: 276_650_000_000, rows: 10 } });
  });

  it("(5) a card that is not itemized is neither probed nor refused on a database without the weighted settlement (as before)", async () => {
    const st = STAGES();
    const blended = { summary_ar: "شركات وأخبار", stages: st, price: priceMissionByCode(stagePriceInputs(st)) } as unknown as PricedPlan;
    expect(blended.price.items).toBeUndefined();
    const old = fakeMoneyClient({ balance: 10_000, withoutWeightedSettlement: true });
    expect((await approveMission(old.client, { id: "msn_p0settle_blend", user_id: "fixture-user", plan: blended })).ok).toBe(true);
    expect(old.calls.map((c) => c.name)).not.toContain("settle_job_by_weights_atomic");
  });
});
