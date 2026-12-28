import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261227-trust-data A4M slice M1 (C7, PLAN-A4M 2.3-2.5, CTO D-0878): A COMPILED ONE-ROOT COUNT PLAN GETS THE PLAIN SMALLER-COUNT OFFER.
 * The fixture is the stored plan of the live card (`tests/fixtures/trial-compiled-x-500.json`, synthetic): 500 tweets, unit 0.478157, max 240, hold 275.
 * A paying wallet below 275 used to see top_up only (`reducibleCountBasket` is null for every compiled plan); it now sees the largest count whose hold fits, at the unit
 * the SAME price code gives that count (a smaller plan spreads the fixed model estimate over fewer rows, so its unit is higher). No new price function, no points-policy change.
 * Replayed numbers (real fixture): wallet 120 -> 98 (unit 1.064749, hold 120), 150 -> 175 (0.743728, 150), 226 -> 373 (0.526846, 226, max 197).
 * No provider, no model, no network, no real money.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });
// the production hold cap (25,000): the suite default is a 600-point test cap
vi.stubEnv("JOB_MAX_POINTS_CAP", "");

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { reservePointsFor } from "../src/lib/agentMission/price";
import { sampleBasketOf, type PricedPlan } from "../src/lib/agentMission/plan";
import { repriceStoredPlan, settleMission } from "../src/lib/agentMission/lifecycle";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import { affordableVersionOf, publicPlanOf, sampleVersionOf } from "../src/lib/agentMission/overLimit";
import { approveForCustomer, loadCustomerMission, smallerVersionForCustomer } from "../src/lib/agentMission/customerActions";
import { USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient, withAtomicMissionApproval } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";

const STORED = JSON.parse(readFileSync("tests/fixtures/trial-compiled-x-500.json", "utf8")) as PricedPlan;
const fresh = (): PricedPlan => structuredClone(STORED);
const WALLET = 226;
const U = 0.478157;

type Standing = "paying" | "enforce" | "shadow";
function world(plan: PricedPlan, balance: number, standing: Standing, mission = "msn_a4m_c7_0001") {
  const db = createMemoryDb();
  const money = fakeMoneyClient({ balance });
  const atomic = withAtomicMissionApproval(db, money);
  db.seed("missions", [{ id: mission, user_id: USER_ID, created_by: USER_ID, status: "plan_ready", request_text: "طلب تجريبي", plan, plan_public: publicPlanOf(plan), unit_price_points: plan.price.unitPricePoints, reserved_points: plan.price.reservePoints, updated_at: "2026-12-28T10:00:00.000Z", created_at: "2026-12-28T09:00:00.000Z" }]);
  const rpc = async (name: string, args: any) => {
    if (name === "trial_account") return { data: standing !== "paying", error: null };
    if (name === "trial_limits") return { data: { mode: standing === "enforce" ? "enforce" : "shadow", maxOutputTokens: 8192 }, error: null };
    return atomic.rpc(name, args);
  };
  const client: any = { from: (t: string) => { if (t === "credit_ledger") db.tables.set(t, money.ledger.map((row) => ({ ...row, user_id: USER_ID }))); return db.from(t); }, rpc };
  return { db, money, client, mission, row: () => db.rows("missions").find((m: any) => m.id === mission) };
}
type World = ReturnType<typeof world>;
const view = async (w: World) => (await loadCustomerMission(w.client, { id: w.mission, userId: USER_ID }) as any).view;
const versionOf = (v: any): unknown => (v && typeof v === "object" ? ("approvalVersion" in v ? v.approvalVersion : Object.values(v).map(versionOf).find((x) => x !== undefined)) : undefined);
const select = async (w: World, offer?: unknown) => {
  const v = await view(w);
  const o = v.affordability.offer;
  return smallerVersionForCustomer(w.client, { id: w.mission, userId: USER_ID, approvalVersion: versionOf(v), offer: offer !== undefined ? offer : o && { kind: o.kind, count: o.count, reservePoints: o.reservePoints } });
};
const approveNow = async (w: World) => approveForCustomer(w.client, { id: w.mission, userId: USER_ID, isGuest: false, emailVerified: true, approvalVersion: versionOf(await view(w)) }) as any;
const mutate = (f: (p: any) => void) => () => { const p = fresh() as any; f(p); return p as PricedPlan; };
const child = (p: any) => ({ ...structuredClone(p.stages[0]), key: "ai_replies", parent_key: p.stages[0].key, per_parent_rows: 5, planned_rows: p.stages[0].planned_rows * 5, expected_rows: p.stages[0].planned_rows * 5 });

/** the plan edited to `count` rows and priced by the one price code (what the offer and the saved card are made of) */
function priced(count: number) {
  const edited = applyPlanEdits(fresh(), { count });
  if (!edited.ok) throw new Error("edit refused");
  return repriceStoredPlan(edited.plan);
}
/** the largest count whose hold fits, by brute force over every smaller count (independent of the binary search) */
function largestFitting(wallet: number): number {
  let best = 0;
  for (let n = 499; n >= 1; n -= 1) {
    const p = priced(n);
    if (!p.overCap && p.reservePoints <= wallet && p.deliveredRows === n) { best = n; break; }
  }
  return best;
}

afterEach(() => vi.restoreAllMocks());

describe("A4M M1 the plain smaller-count offer on a compiled one-root plan", () => {
  it("M1-1 paying wallet 226: kind count, 373 rows, hold <= 226, and the plan at 374 holds more than 226", () => {
    const stored = repriceStoredPlan(fresh());
    expect({ rows: stored.deliveredRows, unit: stored.unitPricePoints, max: stored.maxChargePoints, reserve: stored.reservePoints }).toEqual({ rows: 500, unit: U, max: 240, reserve: 275 });
    const offer = affordableVersionOf(fresh(), WALLET);
    if (!offer) throw new Error("no offer");
    expect(offer.kind).toBe("count");
    expect(offer.count).toBe(373);
    expect(offer.count).toBe(largestFitting(WALLET));
    expect(offer.plan.price.reservePoints).toBeLessThanOrEqual(WALLET);
    expect(offer.plan.price.reservePoints).toBe(226);
    expect(offer.plan.price.maxChargePoints).toBe(197);
    expect(offer.plan.price.unitPricePoints).toBeCloseTo(0.526846, 6);
    expect(offer.plan.price.deliveredRows).toBe(373);
    expect(priced(374).reservePoints).toBeGreaterThan(WALLET);
    // the compiled card stays the compiled card: same mark, one stage, no pin
    expect(offer.plan.compiled).toEqual(STORED.compiled);
    expect(offer.plan.price_pin).toBeUndefined();
  });

  it("M1-2 the view at wallet 226: mode offer, count 373, the reserve of the candidate itself", async () => {
    const w = world(fresh(), WALLET, "paying", "msn_a4m_c7_m12");
    const v = await view(w);
    const candidate = affordableVersionOf(fresh(), WALLET)!;
    expect(v.affordability.mode).toBe("offer");
    expect(v.affordability.offer).toMatchObject({ kind: "count", count: 373, reservePoints: candidate.plan.price.reservePoints, maxChargePoints: candidate.plan.price.maxChargePoints });
    expect(v.affordability.offer.sample).toBeUndefined();
    expect(w.money.calls).toEqual([]);
  });

  it("M1-3 selecting that exact offer saves the 373-row card, re-priced, plan_ready, nothing held, ledger unchanged", async () => {
    const w = world(fresh(), WALLET, "paying", "msn_a4m_c7_m13");
    const before = w.money.ledger.map((r) => ({ ...r }));
    expect(await select(w)).toMatchObject({ ok: true, status: "plan_ready" });
    const stored = w.row().plan as PricedPlan;
    const price = repriceStoredPlan(stored);
    expect(stored.stages).toHaveLength(1);
    // HoCR E2: the runner stops on planned_rows; compiled.promises[root].n stays 500 (applyPlanEdits does not update it) and nothing in agent/src reads the exact promise n at runtime
    expect(stored.stages[0].planned_rows).toBe(373);
    expect((stored.compiled as any).promises[stored.stages[0].key].n).toBe(500);
    expect([price.deliveredRows, price.reservePoints, price.maxChargePoints]).toEqual([373, 226, 197]);
    // the saved price object is the re-priced one (its carried revision stamp is the stored card's, the golden shows 5): the numbers are equal
    expect([stored.price.deliveredRows, stored.price.reservePoints, stored.price.maxChargePoints, stored.price.unitPricePoints]).toEqual([373, 226, 197, price.unitPricePoints]);
    expect(w.row().status).toBe("plan_ready");
    expect([w.row().reserved_points, w.row().unit_price_points]).toEqual([226, stored.price.unitPricePoints]);
    expect(w.money.calls).toEqual([]);
    expect(w.money.ledger).toEqual(before);
    expect(w.money.jobs.size).toBe(0);
  });

  it("M1-4 then approve at wallet 226 succeeds, holds exactly the smaller reserve, and a settle at the planned 373 rows charges at most the max", async () => {
    const w = world(fresh(), WALLET, "paying", "msn_a4m_c7_m14");
    expect(await select(w)).toMatchObject({ ok: true });
    const r = await approveNow(w);
    expect(r).toMatchObject({ ok: true, reservePoints: 226 });
    const held = w.money.ledger.filter((l) => l.type === "reserve").reduce((n, l) => n + l.delta, 0);
    expect(held).toBe(-226);
    expect(w.money.balance()).toBe(0);
    const plan = w.row().plan as PricedPlan;
    // HoCR E2: settled at the planned rows only; nothing is asserted for rows above planned (the runner stops at planned_rows)
    const settled = await settleMission(w.money.client, { jobId: r.jobId, deliveredUnits: 373, unitPricePoints: plan.price.unitPricePoints, reservedPoints: 226, costUsd: 0.01, resultPath: null });
    if (!settled.ok || settled.kind !== "settled") throw new Error("expected settled");
    expect(settled.chargedPoints).toBeLessThanOrEqual(plan.price.maxChargePoints);
    expect(settled.chargedPoints).toBeGreaterThan(0);
    expect(w.money.balance()).toBe(226 - settled.chargedPoints);
  });

  it("M1-5 approving the full 500-row card at wallet 226 is refused 402 affordability_changed: plan_ready, no hold, and the next view carries the offer", async () => {
    const w = world(fresh(), WALLET, "paying", "msn_a4m_c7_m15");
    const before = w.money.ledger.map((r) => ({ ...r }));
    const r = await approveNow(w);
    expect(r).toMatchObject({ ok: false, status: 402, code: "affordability_changed" });
    expect(w.row().status).toBe("plan_ready");
    expect(isDeepStrictEqual(w.row().plan, STORED)).toBe(true);
    expect(w.money.calls.filter((c) => c.name === "create_quote_atomic")).toEqual([]);
    expect(w.money.ledger).toEqual(before);
    expect((await view(w)).affordability.offer).toMatchObject({ kind: "count", count: 373 });
  });

  it.each([[120, 98, 1.064749], [150, 175, 0.743728], [226, 373, 0.526846]])("M1-6 wallet %i is offered %i tweets at unit %f, hold = wallet", async (wallet, count, unit) => {
    expect(largestFitting(wallet)).toBe(count);
    const offer = affordableVersionOf(fresh(), wallet)!;
    expect(offer).toMatchObject({ kind: "count", count });
    expect(offer.plan.price.unitPricePoints).toBeCloseTo(unit, 6);
    expect(offer.plan.price.reservePoints).toBe(wallet);
    const w = world(fresh(), wallet, "paying", `msn_a4m_c7_m16_${wallet}`);
    expect((await view(w)).affordability.offer).toMatchObject({ kind: "count", count, reservePoints: wallet });
  });
});

describe("A4M M1 counters: everything else is as before", () => {
  it("wallet >= 275: mode ready, no offer; below one whole point: top_up, no offer", async () => {
    const ready = await view(world(fresh(), 275, "paying", "msn_a4m_c7_ready"));
    expect(ready.affordability.mode).toBe("ready");
    expect(ready.affordability.offer).toBeUndefined();
    const empty = await view(world(fresh(), 0, "paying", "msn_a4m_c7_empty"));
    expect(empty.affordability.mode).toBe("top_up");
    expect(empty.affordability.offer).toBeUndefined();
  });

  it("a trial account in enforce keeps the sample offer (410 rows, sample present), not the plain count", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const offer = (await view(world(fresh(), WALLET, "enforce", "msn_a4m_c7_trial"))).affordability.offer;
    expect(offer).toMatchObject({ kind: "count", count: 410, reservePoints: 226, maxChargePoints: 197, sample: { fullRows: 500, fullPricePoints: 240, restUpToPoints: 43 } });
  });

  it("a plan that carries a sample pin gets no plain count offer", () => {
    const s = sampleVersionOf(fresh(), WALLET);
    if (!s.ok) throw new Error(s.reason);
    const pinned = s.version.plan;
    expect(pinned.price_pin?.kind).toBe("sample");
    expect(sampleBasketOf(pinned)).not.toBeNull();
    expect(affordableVersionOf(pinned, 100)).toBeNull();
  });

  const SHAPES: Array<[string, () => PricedPlan]> = [
    ["a counter promise", mutate((p) => { p.compiled.promises.ai_tweets = { type: "counter", n: 500 }; })],
    ["an open promise", mutate((p) => { p.compiled.promises.ai_tweets = { type: "open" }; })],
    ["several promises", mutate((p) => { p.compiled.promises.other = { type: "exact", n: 10 }; })],
    ["open replies", mutate((p) => { p.stages[0].replies_open = true; })],
    ["a replies switch off", mutate((p) => { p.replies_off = true; })],
    ["a child stage", mutate((p) => { p.stages.push(child(p)); })],
    ["a per-post shape (posts + comments, exact / counter, 2 steps)", mutate((p) => {
      p.compiled.platform = "facebook";
      p.stages.push(child(p));
      p.compiled.promises = { ai_tweets: { type: "exact", n: 500 }, ai_replies: { type: "counter" } };
      p.compiled.llm.steps.push({ ...p.compiled.llm.steps[0], key: "ai_replies" });
    })],
    ["an estimated stage", mutate((p) => { p.stages[0].estimated = true; })],
  ];
  it.each(SHAPES)("%s: no plain count offer (affordableVersionOf is null, the view has no offer)", async (name, make) => {
    expect(affordableVersionOf(make(), WALLET)).toBeNull();
    const w = world(make(), WALLET, "paying", `msn_a4m_c7_shape_${name.replace(/[^a-z0-9]+/gi, "_")}`);
    expect((await view(w)).affordability.offer).toBeUndefined();
  });

  it("a stale offer (372 rows, or another reserve) is 409 affordability_changed and the card is untouched", async () => {
    for (const offer of [{ kind: "count", count: 372, reservePoints: 226 }, { kind: "count", count: 373, reservePoints: 225 }]) {
      const w = world(fresh(), WALLET, "paying", `msn_a4m_c7_stale_${offer.count}_${offer.reservePoints}`);
      expect(await select(w, offer)).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
      expect(isDeepStrictEqual(w.row().plan, STORED)).toBe(true);
      expect(w.money.calls).toEqual([]);
    }
  });

  it("the wallet changed between the offer and the click: 409, the card is untouched", async () => {
    for (const delta of [+60, -26]) {
      const w = world(fresh(), WALLET, "paying", `msn_a4m_c7_wallet_${delta}`);
      const offer = (await view(w)).affordability.offer;
      w.money.ledger.push({ id: `move_${delta}`, delta, type: delta > 0 ? "topup" : "charge" });
      const r = await smallerVersionForCustomer(w.client, { id: w.mission, userId: USER_ID, approvalVersion: versionOf(await view(w)), offer: { kind: offer.kind, count: offer.count, reservePoints: offer.reservePoints } });
      expect(r).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
      expect(isDeepStrictEqual(w.row().plan, STORED)).toBe(true);
    }
  });

  it("the points policy is unchanged: the settings are the stored ones and every offered hold is reservePointsFor(count, unit)", () => {
    const base = repriceStoredPlan(fresh());
    for (let wallet = 20; wallet <= 274; wallet += 9) {
      const offer = affordableVersionOf(fresh(), wallet);
      if (!offer) continue;
      const p = offer.plan.price;
      expect(p.settings).toEqual(base.settings);
      expect(offer.plan.price.settings).toEqual(STORED.price.settings);
      expect(p.reservePoints).toBe(reservePointsFor(offer.count, p.unitPricePoints));
      expect(p.reservePoints).toBeLessThanOrEqual(wallet);
      // the next count up never fits (the offer is the largest)
      expect(priced(offer.count + 1).reservePoints).toBeGreaterThan(wallet);
    }
  });
});

describe("A4M M1 side effect (HoCR G2-960 P1-1): a compiled one-root card above the hold cap in force", () => {
  // the env may only LOWER the 25,000 cap (jobPointsCap.ts). At 200 the 500-tweet card (hold 275) is above the cap in force. `affordabilityOf` → `fitsCap` → `affordableVersionOf(plan, capPoints)`
  // now finds the compiled smaller count, so a wallet below every hold sees top_up (on main: edit / limitedBy cap, no offer). No hold above the balance, no charge above the max.
  const CAP = 200;
  afterEach(() => { vi.stubEnv("JOB_MAX_POINTS_CAP", ""); });

  it("SE-1 wallet 82 (below the 1-row hold 83): top_up, the full card is refused with nothing held; topped up to 200: the 305-row offer holds 200 and settles at most its max", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(CAP));
    expect(priced(1).reservePoints).toBe(83);
    expect(affordableVersionOf(fresh(), CAP)).toMatchObject({ kind: "count", count: 305, plan: { price: { reservePoints: 200, maxChargePoints: 174 } } });
    const w = world(fresh(), 82, "paying", "msn_a4m_c7_se1");
    const v = await view(w);
    expect(v.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet" });
    expect(v.affordability.offer).toBeUndefined();
    expect(await approveNow(w)).toMatchObject({ ok: false, status: 409, code: "affordability_changed" });
    expect(w.money.ledger.filter((l) => l.type === "reserve")).toEqual([]);
    expect(w.money.calls.filter((c) => c.name === "create_quote_atomic")).toEqual([]);
    expect(w.row().status).toBe("plan_ready");
    w.money.ledger.push({ id: "se1_topup", delta: CAP - 82, type: "topup" });
    const after = await view(w);
    expect(after.affordability).toMatchObject({ mode: "offer", limitedBy: "cap", offer: { kind: "count", count: 305, reservePoints: 200, maxChargePoints: 174 } });
    expect(after.affordability.offer.sample).toBeUndefined();
    expect(await select(w)).toMatchObject({ ok: true, status: "plan_ready" });
    const r = await approveNow(w);
    expect(r).toMatchObject({ ok: true, reservePoints: 200 });
    expect(w.money.ledger.filter((l) => l.type === "reserve").reduce((n, l) => n + l.delta, 0)).toBe(-200);
    expect(w.money.balance()).toBe(0);
    const plan = w.row().plan as PricedPlan;
    expect(plan.stages[0].planned_rows).toBe(305);
    const settled = await settleMission(w.money.client, { jobId: r.jobId, deliveredUnits: 305, unitPricePoints: plan.price.unitPricePoints, reservedPoints: 200, costUsd: 0.01, resultPath: null });
    if (!settled.ok || settled.kind !== "settled") throw new Error("expected settled");
    expect(settled.chargedPoints).toBeLessThanOrEqual(plan.price.maxChargePoints);
    expect(plan.price.maxChargePoints).toBe(174);
  });

  it("SE-2 wallet 1000 (above the cap): offer limitedBy cap, 305 rows, hold 200 <= cap", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(CAP));
    const v = await view(world(fresh(), 1000, "paying", "msn_a4m_c7_se2"));
    expect(v.affordability).toMatchObject({ mode: "offer", limitedBy: "cap", offer: { kind: "count", count: 305, reservePoints: 200, maxChargePoints: 174 } });
  });

  it("SE-3 a trial account in enforce, wallet 150, card above the cap (no sample can help): the plain count 175 at hold 150, no sample", async () => {
    vi.stubEnv("JOB_MAX_POINTS_CAP", String(CAP));
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const offer = (await view(world(fresh(), 150, "enforce", "msn_a4m_c7_se3"))).affordability.offer;
    expect(offer).toMatchObject({ kind: "count", count: 175, reservePoints: 150, maxChargePoints: 131 });
    expect(offer.sample).toBeUndefined();
  });

  it("SE-4 counter: the production cap (env unset), wallet 82: top_up as on main (the full card fits the cap)", async () => {
    const v = await view(world(fresh(), 82, "paying", "msn_a4m_c7_se4"));
    expect(v.affordability).toMatchObject({ mode: "top_up", limitedBy: "wallet" });
    expect(v.affordability.offer).toBeUndefined();
  });
});
