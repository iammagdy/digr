import { describe, expect, it, vi } from "vitest";

// the client can make 4 requests (the call and 3 key-pool hops), as in tests/dt-0119-11-attempts.test.ts
vi.mock("../src/functions/shared/tregClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/functions/shared/tregClient")>()), maxTregAttempts: (o: { token?: string; singleAttempt?: boolean }) => (o.token || o.singleAttempt ? 1 : 4) }));

import { createGateway, estimateCallUsd, RAW_PATH, type Gateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { ItemStore } from "../agent/src/items/itemStore";
import { runEngine } from "../agent/src/engine/run";
import { buildTools } from "../agent/src/tools";
import { callMoney, callMoneyCapUsd, createJobCallBudget, floorMicroUsd, type CallMoney } from "../src/lib/server/callBudget";
import { createMemorySpendGate, type GateEvent } from "../src/lib/server/spendGate/gate";
import { holdUsdOf, loadTregCatalog, parseCatalog, type CatalogEndpoint } from "../src/lib/treg/catalog";
import { applyPriceSync, MAX_HOLD_USD, validatePriceSyncFile, type PriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { buildPriceSync } from "../src/lib/treg/priceSync";
import { unitCost } from "../src/lib/modelPlanner/pricing";
import type { TregCallOptions } from "../src/functions/shared/tregClient";
import type { EngineSpec, PricedPlan } from "../src/lib/agentMission/plan";
import { CHILD_COLUMNS } from "../src/lib/agentMission/foundation/toolCards";
import { fakeRecorder, makeHarness, NOT_ADMIN, USER_ID, tregResult } from "./helpers/agentHarness";

/**
 * DT-20261216-treg-hold-header (Tier A, plan architect/work/DT-20261216-treg-hold-header/PLAN.md, Gate 1 r1 GREEN): TREG holds `max(estimate, worst_case)` per call and refuses a header below it (a free 402).
 * The hold is catalog data (price_sync `now.hold_usd` → `cost.hold_usd`); one request carries at least the hold only when the approved money covers it, else the source is skipped before any call ("hold_above_money").
 * The ids below are named ONLY as test pins of the rev-6 data (the code reads no name).
 */
const STRUCTURED = "crawl4ai.web.extract.structured";
const BATCH = "crawl4ai.web.extract.batch";
const JUDGE = "openrouter.ai-judge.decide";
const catalog = loadTregCatalog();

/** callMoney of origin/main aa08fe5e BEFORE this change, copied verbatim: the no-hold counter-case is compared with it. */
function callMoneyBefore(leftUsd: number, estimateUsd: number, maxAttempts: number, options: { maxShare?: number; perRequestCapUsd?: number | null } = {}): CallMoney | null {
  const share = options.maxShare !== undefined && options.maxShare > 0 && options.maxShare < 1 ? options.maxShare : 1;
  const need = floorMicroUsd(estimateUsd);
  const left = floorMicroUsd(Math.min(Math.max(Number(leftUsd) * share, Math.min(Number(leftUsd), need)), callMoneyCapUsd(estimateUsd)));
  const cap = typeof options.perRequestCapUsd === "number" && options.perRequestCapUsd > 0 ? Math.max(floorMicroUsd(options.perRequestCapUsd), need) : Number.POSITIVE_INFINITY;
  let attempts = Math.max(1, Math.floor(maxAttempts) || 1);
  let per = Math.min(floorMicroUsd(left / attempts), cap);
  if (per < need && attempts > 1) { attempts = 1; per = Math.min(left, cap); }
  if (!(per > 0) || per < need) return null;
  return { perRequestUsd: per, attempts, holdUsd: Number((per * attempts).toFixed(6)) };
}

const SWEEP_EST = [0, 0.0001, 0.0005, 0.001, 0.0026335, 0.00375, 0.0095, 0.01, 0.05, 0.2];
const SWEEP_LEFT = [0, 0.0004, 0.001, 0.004, 0.0111, 0.02, 0.05, 0.0925, 0.1, 0.15, 0.185, 0.2, 0.4, 1, 5];
const SWEEP_ATTEMPTS = [1, 2, 4];
const SWEEP_SHARE: Array<number | undefined> = [undefined, 0.5];
const SWEEP_CAP: Array<number | null> = [null, 0.006, 0.03];
const sweep = function* () {
  for (const est of SWEEP_EST) for (const left of SWEEP_LEFT) for (const attempts of SWEEP_ATTEMPTS) for (const maxShare of SWEEP_SHARE) for (const perRequestCapUsd of SWEEP_CAP)
    yield { est, left, attempts, options: { ...(maxShare !== undefined ? { maxShare } : {}), ...(perRequestCapUsd !== null ? { perRequestCapUsd } : {}) } };
};
const shape = (m: CallMoney | null) => (m ? `${m.perRequestUsd}x${m.attempts}` : null);

describe("T1 (must-pass): one request carries at least TREG's hold, only when the money left (after the planning half) covers it", () => {
  // [tool, estimate, hold, phase, attempts, money left, header x attempts | null (skipped before any call)]; PLAN.md §3 and Gate 1 ladder.log
  it.each([
    ["structured", 0.01, 0.05, "execution", 1, 0.02, null], ["structured", 0.01, 0.05, "execution", 1, 0.05, "0.05x1"], ["structured", 0.01, 0.05, "execution", 1, 0.1, "0.1x1"], ["structured", 0.01, 0.05, "execution", 1, 0.4, "0.2x1"],
    ["structured", 0.01, 0.05, "execution", 4, 0.02, null], ["structured", 0.01, 0.05, "execution", 4, 0.05, "0.05x1"], ["structured", 0.01, 0.05, "execution", 4, 0.0925, "0.0925x1"], ["structured", 0.01, 0.05, "execution", 4, 0.1, "0.1x1"],
    ["structured", 0.01, 0.05, "execution", 4, 0.2, "0.05x4"], ["structured", 0.01, 0.05, "execution", 4, 0.4, "0.05x4"],
    ["batch", 0.0095, 0.0925, "execution", 1, 0.05, null], ["batch", 0.0095, 0.0925, "execution", 1, 0.0925, "0.0925x1"], ["batch", 0.0095, 0.0925, "execution", 4, 0.05, null], ["batch", 0.0095, 0.0925, "execution", 4, 0.0925, "0.0925x1"],
    ["batch", 0.0095, 0.0925, "execution", 4, 0.1, "0.1x1"], ["batch", 0.0095, 0.0925, "execution", 4, 0.2, "0.19x1"], ["batch", 0.0095, 0.0925, "execution", 4, 0.4, "0.19x1"],
    ["judge", 0.0005, 0.0111, "execution", 4, 0.01, null], ["judge", 0.0005, 0.0111, "execution", 4, 0.02, "0.02x1"], ["judge", 0.0005, 0.0111, "execution", 4, 0.2, "0.0125x4"],
    ["structured", 0.01, 0.05, "planning", 1, 0.05, null], ["structured", 0.01, 0.05, "planning", 1, 0.1, "0.05x1"], ["structured", 0.01, 0.05, "planning", 4, 0.05, null], ["structured", 0.01, 0.05, "planning", 4, 0.1, "0.05x1"],
    ["structured", 0.01, 0.05, "planning", 4, 0.185, "0.0925x1"], ["structured", 0.01, 0.05, "planning", 4, 0.2, "0.1x1"], ["structured", 0.01, 0.05, "planning", 4, 0.4, "0.05x4"],
    ["batch", 0.0095, 0.0925, "planning", 1, 0.15, null], ["batch", 0.0095, 0.0925, "planning", 4, 0.1, null], ["batch", 0.0095, 0.0925, "planning", 4, 0.185, "0.0925x1"], ["batch", 0.0095, 0.0925, "planning", 4, 0.2, "0.1x1"],
    ["batch", 0.0095, 0.0925, "planning", 4, 0.4, "0.19x1"], ["hold above the per-call cap", 0.001, 0.3, "execution", 4, 1, "0.3x1"], ["hold above the per-call cap", 0.001, 0.3, "execution", 4, 0.2, null], ["judge", 0.0005, 0.0111, "planning", 4, 0.02, null], ["judge", 0.0005, 0.0111, "planning", 4, 0.05, "0.025x1"],
  ] as const)("%s est %s hold %s, %s, %s attempts, %s left → %s", (_tool, est, hold, phase, attempts, left, expected) => {
    const money = callMoney(left, est, attempts, { ...(phase === "planning" ? { maxShare: 0.5 } : {}), holdUsd: hold });
    expect(shape(money)).toBe(expected);
    if (money) expect(money.holdUsd).toBe(Number((money.perRequestUsd * money.attempts).toFixed(6)));
  });
  it("a per-request cap below the hold is raised to the hold (callMoney's own contract, not only the gateway's): 0.05x1, never a header under the hold", () => {
    expect(shape(callMoney(1, 0.001, 4, { perRequestCapUsd: 0.01, holdUsd: 0.05 }))).toBe("0.05x1");
    expect(shape(callMoney(0.04, 0.001, 4, { perRequestCapUsd: 0.01, holdUsd: 0.05 }))).toBeNull();
  });
});

describe("T2 (counter-case): no hold is exactly today's callMoney", () => {
  it("2700 combinations (estimate x money left x attempts x planning share x request cap): absent and 0 give the old result, field by field", () => {
    let n = 0;
    for (const { est, left, attempts, options } of sweep()) {
      const before = callMoneyBefore(left, est, attempts, options);
      expect(callMoney(left, est, attempts, options), JSON.stringify({ est, left, attempts, options })).toEqual(before);
      expect(callMoney(left, est, attempts, { ...options, holdUsd: 0 })).toEqual(before);
      n += 1;
    }
    expect(n).toBe(SWEEP_EST.length * SWEEP_LEFT.length * SWEEP_ATTEMPTS.length * SWEEP_SHARE.length * SWEEP_CAP.length);
    expect(n).toBe(2700);
  });
});

describe("T3: with a hold, a small job never reserves more than its money, the planning half or the per-call cap", () => {
  it("every combination x holds {0.0111, 0.05, 0.0925, 0.3}: header >= hold, header x attempts <= money left x share, <= max(per-call cap, hold); a hold-free admission that fails stays refused", () => {
    let admitted = 0;
    for (const hold of [0.0111, 0.05, 0.0925, 0.3]) {
      for (const { est, left, attempts, options } of sweep()) {
        const m = callMoney(left, est, attempts, { ...options, holdUsd: hold });
        const share = options.maxShare ?? 1;
        if (callMoneyBefore(left, est, attempts, options) === null) expect(m, "the hold never admits what the estimate does not").toBeNull();
        if (!m) continue;
        admitted += 1;
        expect(m.perRequestUsd).toBeGreaterThanOrEqual(hold);
        // the hold is above the estimate here or it is the estimate's own floor: either way the reservation fits the money left after the share (or the money left when the estimate itself is the floor)
        expect(m.holdUsd).toBeLessThanOrEqual(Math.max(left * share, Math.min(left, floorMicroUsd(est))) + 1e-9);
        expect(m.holdUsd).toBeLessThanOrEqual(Math.max(callMoneyCapUsd(est), hold) + 1e-9);
      }
    }
    expect(admitted).toBeGreaterThan(500);
  });
});

/** A gateway on the real catalog (rev 6 price_sync with its holds), a memory spend gate and a fake daily recorder, like tests/dt-0119-11-attempts.test.ts. */
const T0 = Date.now();
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig(o: { budgetUsd: number; phase?: "planning" | "execution"; grantUsd?: number; dailyCapUsd?: number; chargeUsd?: number }) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: o.dailyCapUsd ?? 100 });
  const budget = createJobCallBudget({ ceilingUsd: o.budgetUsd, spentUsd: 0 });
  const sg = createMemorySpendGate();
  if (o.grantUsd !== undefined) sg.owner.issueGrant({ id: "g1", ceilingUsd: o.grantUsd, perOpMaxUsd: 1, perMissionMaxUsd: 5, kinds: ["provider"], opensAt: T0 - 60_000, closesAt: T0 + 3_600_000 } as never);
  const reserves: Array<{ key: string; usd: number }> = [];
  const gate = { ...sg.gate, reserve: async (req: Parameters<typeof sg.gate.reserve>[0]) => { reserves.push({ key: req.key, usd: req.boundUsd }); return sg.gate.reserve(req); } };
  const events: GateEvent[] = [];
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (opts: TregCallOptions) => { seen.push(opts); return tregResult([{ name: "A" }], o.chargeUsd ?? 0.002); });
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase: o.phase ?? "execution", access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "t", counter: { seq: 0 }, ...(o.grantUsd !== undefined ? { spendGate: { gate, mode: "enforce" as const, onEvent: (e: GateEvent) => { events.push(e); } } } : {}) });
  return { gateway, seen, reserves, budget, rec, call, grant: () => sg.owner.grant("g1")!, events, store };
}
const askStructured = (r: ReturnType<typeof rig>) => r.gateway.tregCall({ endpoint_id: STRUCTURED, params: { url: "https://example.test/a", instruction: "the title" } });
const askBatch = (r: ReturnType<typeof rig>) => r.gateway.tregCall({ endpoint_id: BATCH, params: { urls: ["https://example.test/a"] } });
const refusedOf = (res: Awaited<ReturnType<Gateway["tregCall"]>>) => ("refused" in res ? res.refused : null);
/** Nothing is left held anywhere: the job's money, the daily ledger and the owner's grant. */
const nothingHeld = (r: ReturnType<typeof rig>, budgetUsd: number) => {
  expect(r.budget.leftUsd(0)).toBe(budgetUsd);
  expect(r.budget.spentUsd()).toBe(0);
  expect(r.rec.rows.every((row) => row.committedUsd === 0)).toBe(true);
  if (r.reserves.length) expect(r.grant().reservedUsd + r.grant().spentUsd).toBe(0);
};

describe("T4: the gateway skips a source whose hold does not fit BEFORE any call, and sends a header >= the hold when it fits", () => {
  it("the catalog carries the holds of rev 6 (data only) and nothing for other sources", () => {
    expect([STRUCTURED, BATCH, JUDGE].map((id) => holdUsdOf(catalog.byId.get(id)))).toEqual([0.05, 0.0925, 0.0111]);
    expect(holdUsdOf(catalog.byId.get("findymail.search.employees"))).toBe(0);
    // DT-20261219-treg-undercharge-sweep (rev 10): dataforseo.x.ai-optimization-chat-gpt-llm-responses-live carries TREG's published hold 0.02925 (its price 0.0292488 rounds under it)
    // DT-20261230-TREG-DRIFT CHANGED (revision 19): keywords-for-app is priced per record now and carries no hold_usd (6 -> 5)
    expect(catalog.endpoints.filter((e) => holdUsdOf(e) > 0).map((e) => e.id).sort()).toEqual([BATCH, STRUCTURED, JUDGE, "dataforseo.x.ai-optimization-chat-gpt-llm-responses-live", "anyapi.tiktok.video_transcript_full"].sort()); // OPS-TREG-price-rev12 (revision 12): + the transcript hold 0.095 and the keywords-for-app hold 0.132 (hold-only, no price moves)
    expect(estimateCallUsd(catalog.byId.get(STRUCTURED)!, { url: "https://example.test/a" }, catalog)).toBe(0.01);
  });
  it("money that covers the estimate (0.01) but not the hold (0.05): hold_above_money, 0 provider calls, nothing held on any ledger", async () => {
    const r = rig({ budgetUsd: 0.04 });
    const res = await askStructured(r);
    expect(refusedOf(res)).toBe("hold_above_money");
    expect((res as { message: string }).message).toContain("NOT called");
    expect(r.call).not.toHaveBeenCalled();
    nothingHeld(r, 0.04);
  });
  it("P1-1 / T4 case: money that does not cover the call's own estimate stays over_budget (the run stops as 'budget', never moves to the next source)", async () => {
    const r = rig({ budgetUsd: 0.005 });
    expect(refusedOf(await askStructured(r))).toBe("over_budget");
    expect(r.call).not.toHaveBeenCalled();
  });
  it("P1-1: a stage limit below the call's own estimate stays over_budget (the hold is not the cause)", async () => {
    const r = rig({ budgetUsd: 1 });
    const res = await r.gateway.tregCall({ endpoint_id: STRUCTURED, params: { url: "https://example.test/a" }, spend_limit_usd: 0.005 });
    expect(refusedOf(res)).toBe("over_budget");
    expect(r.call).not.toHaveBeenCalled();
    nothingHeld(r, 1);
  });
  it("a stage limit between the estimate and the hold: hold_above_money", async () => {
    const r = rig({ budgetUsd: 1 });
    expect(refusedOf(await r.gateway.tregCall({ endpoint_id: STRUCTURED, params: { url: "https://example.test/a" }, spend_limit_usd: 0.03 }))).toBe("hold_above_money");
    expect(r.call).not.toHaveBeenCalled();
  });
  it("money exactly at the hold: ONE request with header 0.05 (no key-pool hop), 0.05 reserved", async () => {
    const r = rig({ budgetUsd: 0.05, grantUsd: 5 });
    expect((await askStructured(r)).ok).toBe(true);
    expect(Number(r.seen[0].routeMaxCostUsd)).toBe(0.05);
    expect(r.seen[0].singleAttempt).toBe(true);
    expect(r.reserves.map((x) => x.usd)).toEqual([0.05]);
    expect(r.rec.rows[0].reservedUsd).toBe(0.05);
  });
  it("ample money: header 0.05 x 4 attempts = the per-call cap 0.2, reserved on the job, the daily ledger and the grant", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 5 });
    const res = await askStructured(r);
    expect(res.ok).toBe(true);
    expect(Number(r.seen[0].routeMaxCostUsd)).toBe(0.05);
    expect(r.reserves.map((x) => x.usd)).toEqual([0.2]);
    expect(r.rec.rows[0].reservedUsd).toBe(0.2);
    expect((res as { reserved_usd?: number }).reserved_usd).toBe(0.2);
  });
  it("every rung of the ladder is at or above the hold: a grant with room 0.06 gets one request of 0.05, never a smaller header", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 0.06 });
    expect((await askStructured(r)).ok).toBe(true);
    expect(r.reserves.every((x) => x.usd >= 0.05)).toBe(true);
    expect(Number(r.seen[0].routeMaxCostUsd)).toBeGreaterThanOrEqual(0.05);
  });
  it("P1-1: the grant has room for the estimate (0.03) but not the hold: hold_above_money (next source); the probe is released, nothing stays reserved", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 0.03 });
    const res = await askStructured(r);
    expect(refusedOf(res)).toBe("hold_above_money");
    expect(r.call).not.toHaveBeenCalled();
    expect(r.reserves.filter((x) => x.key.endsWith(":hold_probe")).map((x) => x.usd)).toEqual([0.01]);
    expect(r.reserves.filter((x) => !x.key.endsWith(":hold_probe")).every((x) => x.usd >= 0.05)).toBe(true);
    nothingHeld(r, 1);
    expect(r.store.calls[0].refused_reason).toContain("spend_gate:over_ceiling");
  });
  it("P1-1 counter: the grant's room is below the call's own estimate (0.005 < 0.01): spend_gate stays spend_gate (the stage stops as today)", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 0.005 });
    expect(refusedOf(await askStructured(r))).toBe("spend_gate");
    expect(r.call).not.toHaveBeenCalled();
    nothingHeld(r, 1);
  });
  it("P1-1 counter: a source with no hold never probes and keeps its spend_gate refusal", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 0.0001 });
    const res = await r.gateway.tregCall({ endpoint_id: "findymail.search.employees", params: { website: "acme.example", job_titles: ["CEO"], count: 1 } });
    expect(refusedOf(res)).toBe("spend_gate");
    expect(r.reserves.some((x) => x.key.endsWith(":hold_probe"))).toBe(false);
  });
  it("the daily cap is full for every source: daily_cap is never relabelled", async () => {
    const r = rig({ budgetUsd: 1, dailyCapUsd: 0.03 });
    expect(refusedOf(await askStructured(r))).toBe("daily_cap");
    expect(r.call).not.toHaveBeenCalled();
  });
  it("planning keeps half: 0.15 left takes structured (0.075 x 1 >= 0.05) but skips batch (half 0.075 < 0.0925), 0 calls for the skip", async () => {
    const s = rig({ budgetUsd: 0.15, phase: "planning" });
    expect((await askStructured(s)).ok).toBe(true);
    expect(Number(s.seen[0].routeMaxCostUsd)).toBe(0.075);
    const b = rig({ budgetUsd: 0.15, phase: "planning" });
    expect(refusedOf(await askBatch(b))).toBe("hold_above_money");
    expect(b.call).not.toHaveBeenCalled();
    nothingHeld(b, 0.15);
    const c = rig({ budgetUsd: 0.185, phase: "planning" });
    expect((await askBatch(c)).ok).toBe(true);
    expect(Number(c.seen[0].routeMaxCostUsd)).toBe(0.0925);
  });
});

describe("T6: a charge above the hold is booked in full (TREG bills it)", () => {
  it("header 0.05, charge 0.2: the job counts 0.2, the daily ledger commits 0.2, the gate notes the overrun, the next call sees the money less 0.2", async () => {
    const r = rig({ budgetUsd: 1, grantUsd: 5, chargeUsd: 0.2 });
    const before = r.budget.leftUsd(0)!;
    const res = await r.gateway.tregCall({ endpoint_id: STRUCTURED, params: { url: "https://example.test/a" } });
    expect(res.ok).toBe(true);
    expect(r.budget.spentUsd()).toBe(0.2);
    expect(r.rec.rows[0].committedUsd).toBe(0.2);
    expect(r.budget.leftUsd(0)).toBe(Number((before - 0.2).toFixed(6)));
    // the grant reserved 0.2 (0.05 x 4) and was billed 0.2: no overrun here; a 4-attempt reservation exactly covers it. One request at the hold with a larger charge is an overrun:
    const one = rig({ budgetUsd: 0.05, grantUsd: 5, chargeUsd: 0.2 });
    expect((await askStructured(one)).ok).toBe(true);
    expect(one.budget.spentUsd()).toBe(0.2);
    expect(one.events.some((e) => e.type === "spend_gate.bound_violated")).toBe(true);
  });
});

describe("T5: the hold rides the validated price-sync data path", () => {
  const id = "test.direct";
  const stored = { id, kind: "direct", scope: "public", inputs: [], siblings: [], cost: { usd: 0.000495, unit: "record", per: 1, type: "per_result" } } as unknown as CatalogEndpoint;
  const baseline = () => parseCatalog({ endpoints: [structuredClone(stored)] }, []);
  const fileWith = (now: Record<string, unknown>): PriceSyncFile => ({ revision: 2, entries: [{ id, was: { unit: "record", usd: 0.000495 }, now: { unit: "record", usd: 0.000495, ...now } as never, since: "2026-12-18" }] });
  it.each([
    ["equal to the price", 0.000495], ["below the price", 0.0004], ["above 1 USD", 1.01], ["not a number", Number.NaN], ["a string", "0.05"], ["not exact to the nano-dollar", 0.0500000001], ["zero", 0], ["negative", -0.05],
  ])("rejects a hold %s", (_why, hold) => {
    expect(() => validatePriceSyncFile(fileWith({ hold_usd: hold }), baseline(), new Set())).toThrow(`invalid hold for ${id}`);
  });
  it("accepts a hold-only entry (same price) up to 1 USD, and applies it to the endpoint cost; no hold leaves the cost as it was", () => {
    expect(MAX_HOLD_USD).toBe(1);
    for (const hold of [0.05, 1]) {
      const c = baseline();
      applyPriceSync(c, fileWith({ hold_usd: hold }), new Set());
      expect(c.byId.get(id)!.cost).toMatchObject({ usd: 0.000495, hold_usd: hold });
      expect(holdUsdOf(c.byId.get(id))).toBe(hold);
    }
    const plain = baseline();
    applyPriceSync(plain, fileWith({}), new Set());
    expect(plain.byId.get(id)!.cost).not.toHaveProperty("hold_usd");
  });
  const live = (usd: number) => ({ kind: "live" as const, endpoint: { id, cost: { ...stored.cost, usd }, input: {} } });
  it("the builder carries a prior hold with a new price, and keeps the entry as it is at the same price", () => {
    const prior = fileWith({ hold_usd: 0.002 });
    const moved = buildPriceSync(baseline(), prior, new Map([[id, live(0.001)]]), new Set(), "2026-12-19");
    expect(moved.rows[0].reason).toBe("apply");
    expect(moved.file.entries[0].now).toEqual({ unit: "record", usd: 0.001, hold_usd: 0.002 });
    const same = buildPriceSync(baseline(), prior, new Map([[id, live(0.000495)]]), new Set(), "2026-12-19");
    expect(same.file).toBe(prior);
  });
  it("Gate 1 P2-2: a new price at or above the carried hold is HELD with a clear reason, never written (the file stays loadable)", () => {
    const prior = fileWith({ hold_usd: 0.001 });
    for (const usd of [0.001, 0.00148]) {
      const built = buildPriceSync(baseline(), prior, new Map([[id, live(usd)]]), new Set(), "2026-12-19");
      expect(built.rows[0]).toMatchObject({ state: "held", reason: "hold_not_above_price" });
      expect(built.file).toBe(prior);
      expect(() => validatePriceSyncFile(built.file, baseline(), new Set())).not.toThrow();
    }
  });
});

describe("T8: customer points do not move with a hold (quotes read the price, never the hold)", () => {
  it("unitCost and the call estimate of the three hold sources are the same with and without cost.hold_usd", () => {
    for (const id of [STRUCTURED, BATCH, JUDGE]) {
      const e = catalog.byId.get(id)!;
      const { hold_usd: _drop, ...cost } = e.cost!;
      const bare = { ...e, cost } as CatalogEndpoint;
      expect(unitCost(e, catalog), id).toEqual(unitCost(bare, catalog));
      expect(estimateCallUsd(e, {}, catalog), id).toBe(estimateCallUsd(bare, {}, catalog));
    }
  });
});

/** T7: the run engine on a synthetic plan (made-up sources and pages, the production engine), the shape of tests/round16-alternatives-engine.test.ts. */
const NOW = Date.parse("2026-12-18T12:00:00Z");
const MAIN = "syn.main.comments";
const ALT1 = "syn.alt1.comments";
const MAP = { map_code: "return inputs.page", map_file_id: "page" };
const comment = (prefix: string, i: number) => ({ id: `${prefix}${i}`, text: `تعليق ${prefix}${i}`, author: "كاتب", posted_at: "2026-12-17T10:00:00.000Z", likes: 0, replies_count: null, language: "ar" });
const rows = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => comment(prefix, i + 1));
const parent = { id: "p0", text: "منشور", link: "https://example.test/p0", comments: 30 };
function planOf(alternatives: EngineSpec["alternatives"]): PricedPlan {
  return {
    summary_ar: "x",
    stages: [
      { key: "posts", title_ar: "المنشورات", endpoint_id: "syn.parents", expected_rows: 1, planned_rows: 1, parent_key: null, deliver: true, columns: [{ key: "text", title_ar: "النص" }, { key: "link", title_ar: "الرابط" }, { key: "comments", title_ar: "عدد التعليقات" }], sample_rows: [], measured_by: [], measured_cost_per_row_usd: 0, yield_share: 1, review_share: 0, pinned_rows: [parent], engine: { endpoint_id: "syn.parents", params: {}, cursor_param: null, ...MAP, parent_binding: null, built_by: "code" } },
      { key: "comments", title_ar: "التعليقات", endpoint_id: MAIN, expected_rows: 30, planned_rows: 30, parent_key: "posts", per_parent_rows: 30, deliver: true, columns: CHILD_COLUMNS.map((c) => ({ ...c })), sample_rows: [], measured_by: [], measured_cost_per_row_usd: 0.0003, yield_share: 1, review_share: 0, parent_pins: ["p0"], engine: { endpoint_id: MAIN, params: {}, cursor_param: "cursor", ...MAP, parent_binding: { param: "url", from: "link" }, built_by: "code", alternatives } },
    ],
    price: { deliveredRows: 30 },
    compiled: { by: "compiler", platform: "instagram", promises: {}, conditions: { named: false, period: false, language: false, country: false, topic: false } },
  } as unknown as PricedPlan;
}
async function runWith(mainRefusal: string) {
  const store = createMemoryStore();
  const calls: string[] = [];
  let seq = 0;
  const gateway = {
    async tregCall(input: { endpoint_id?: unknown }) {
      const endpoint = String(input.endpoint_id);
      calls.push(endpoint);
      if (endpoint === MAIN) return { ok: false as const, call_id: "", refused: mainRefusal, message: "x" };
      const callId = `call_${String((seq += 1)).padStart(4, "0")}`;
      await store.putFile("msn_hold", RAW_PATH(callId), JSON.stringify(rows("a-", 30)), "application/json");
      return { ok: true as const, call_id: callId, http_status: 200, rows_in_page: 30, has_more: false, next_cursor: null, shape: null, first_rows: [], warnings: [], saved: "" };
    },
  } as unknown as Gateway;
  const items = await ItemStore.open(store, "msn_hold");
  const outcome = await runEngine({ items, store, plan: planOf([{ endpoint_id: ALT1, params: {}, cursor_param: "after", ...MAP, parent_binding: { param: "post", from: "link" } }]), missionId: "msn_hold", gateway, sandbox: async (_c, inputs) => ({ ok: true, resultJson: JSON.stringify(Object.values(inputs)[0]), logs: [] }), addEvent: async () => undefined, now: () => NOW, deadlineMs: NOW + 3_600_000, sleep: async () => undefined, redesignStages: new Set(["posts", "comments"]) });
  return { outcome, calls, delivered: items.acceptedRows("comments").length };
}

describe("T7: hold_above_money moves to the next source; a budget refusal still stops", () => {
  it("engine: the main source is skipped for its hold, the alternative delivers the 30 (stop reason is not budget/refused)", async () => {
    const r = await runWith("hold_above_money");
    expect(r.calls).toContain(ALT1);
    expect(r.delivered).toBe(30);
    expect(r.outcome.stops.comments).not.toMatch(/^(budget|refused)$/);
  });
  it("engine counter: over_budget on the main source stops the stage as 'budget', the alternative is NOT called", async () => {
    const r = await runWith("over_budget");
    expect(r.calls).not.toContain(ALT1);
    expect(r.outcome.stops.comments).toBe("budget");
  });
  it("planning (Gate 1 P2-3): the refusal names next_sources, counts the source as tried, and a second ask in the same pass is answered without the gateway", async () => {
    const h = makeHarness({ budgetUsd: 0.05 });
    const tool = buildTools(h.ctx).find((t) => t.name === "treg_call")!;
    const first = (await tool.handler({ endpoint_id: STRUCTURED, params: { url: "https://example.test/a", instruction: "the title" }, why: "the structured extract of the page" })) as Record<string, unknown>;
    expect(first).toMatchObject({ ok: false, refused: "hold_above_money" });
    expect(Array.isArray(first.next_sources)).toBe(true);
    expect(first.next_sources).not.toContain(STRUCTURED);
    expect(h.ctx.state.tried.has(STRUCTURED)).toBe(true);
    expect(h.call).not.toHaveBeenCalled();
    const recorded = h.store.calls.length;
    const second = (await tool.handler({ endpoint_id: STRUCTURED, params: { url: "https://example.test/b" }, why: "the structured extract of the page" })) as Record<string, unknown>;
    expect(second).toMatchObject({ ok: false, refused: "hold_above_money" });
    expect(h.store.calls.length).toBe(recorded);
    expect(h.call).not.toHaveBeenCalled();
  });
});
