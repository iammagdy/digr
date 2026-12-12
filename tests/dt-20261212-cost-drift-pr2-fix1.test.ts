import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTregCatalog, type TregCatalog } from "../src/lib/treg/catalog";
import { declaredFloorRowUsd, declaredRequestCapUsd, stageQuoteFloorCostUsd } from "../src/lib/modelPlanner/pricing";
import { assemblePlan, stageQuoteFloorOf } from "../agent/src/llmPlanner/planner";
import { createGateway } from "../agent/src/gateway";
import { applyPlanEdits } from "../src/lib/agentMission/planEdit";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import { callMoney, createJobCallBudget } from "../src/lib/server/callBudget";
import { classifyTregCharge } from "../src/lib/server/tregCharge";
import { declaredBodyChargeMicro, declaredReportedCharge } from "../src/lib/treg/reportedCharge";
import { executeTregCall, type TregCallOptions, type TregCallResult } from "../src/functions/shared/tregClient";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { fakeRecorder, NOT_ADMIN, USER_ID, tregResult } from "./helpers/agentHarness";

/**
 * DT-20261212-catalog-cost-drift PR-2 fix 1 (D-0561): the three P0s of Gate 2 r1 on #815 (head 6ccabfc4). No network: the transport is driven with a stubbed fetch.
 *  P0-1 the declared per-request ceiling is applied after the planning share of the ORIGINAL money left (never halved);
 *  P0-2 a count edit recomputes a count-specific declared floor at the new count (an edit to N = a fresh card at N);
 *  P0-3 a billed not-found answer that reports its charge at the endpoint's DECLARED body path is booked, never free.
 */
const catalog = loadTregCatalog();
const TOMBA = "tomba.companies.search.reveal";
const ANYAPI = "anyapi.web.crawl";
const ANYAPI_DEAREST = 0.0347;
const CAP = 0.04164;

function world(o: { phase: "planning" | "execution"; budgetUsd: number; call: (x: TregCallOptions) => Promise<TregCallResult> }) {
  const MISSION = "msn_cdf1";
  const store = createMemoryStore();
  store.missions.set(MISSION, newMission({ id: MISSION, user_id: USER_ID, request_text: "x", status: o.phase === "planning" ? "planning" : "executing", job_id: "job_cdf1" }));
  const rec = fakeRecorder({ dailyCapUsd: 100 });
  const call = vi.fn(o.call);
  const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const gateway = createGateway({
    store, client: CLIENT, missionId: MISSION, userId: USER_ID, jobId: "job_cdf1", phase: o.phase, access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: o.budgetUsd, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call, defaultPurpose: "test", counter: { seq: 0 },
  } as never);
  return { gateway, call, rows: rec.rows, commit: rec.commit };
}

/** A provider that bills the documented dearest crawl only when the header covers it, and refuses (402) otherwise. */
const dearestCrawl = async (x: TregCallOptions): Promise<TregCallResult> =>
  Number(x.routeMaxCostUsd) + 1e-12 >= ANYAPI_DEAREST ? tregResult({ pages: [{ url: "https://a.example" }] }, ANYAPI_DEAREST) : ({ ...tregResult(null, 0), ok: false, httpStatus: 402, error: "route_max_cost", isRouteMaxCost: true } as TregCallResult);

describe("P0-1: the declared per-request ceiling comes after the planning share of the original money", () => {
  it("(a) planning with the normal $0.20 unspent: the $0.0347 call goes out (head 6ccabfc4 advertised $0.02082 and got a 402)", async () => {
    const w = world({ phase: "planning", budgetUsd: 0.2, call: dearestCrawl });
    const r = await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
    expect(w.call).toHaveBeenCalledTimes(1);
    const sent = Number((w.call.mock.calls[0][0] as TregCallOptions).routeMaxCostUsd);
    expect(sent).toBeGreaterThanOrEqual(ANYAPI_DEAREST);
    expect(sent).toBeLessThanOrEqual(CAP);
    expect(r.ok).toBe(true);
  });
  it("(b) execution with enough money: the call goes out with a header in [$0.0347, $0.04164]", async () => {
    const w = world({ phase: "execution", budgetUsd: 0.2, call: dearestCrawl });
    const r = await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
    const sent = Number((w.call.mock.calls[0][0] as TregCallOptions).routeMaxCostUsd);
    expect([r.ok, sent >= ANYAPI_DEAREST, sent <= CAP]).toEqual([true, true, true]);
  });
  it("(c) not enough money for the call's own estimate: refused before anything is sent", async () => {
    for (const phase of ["planning", "execution"] as const) {
      const w = world({ phase, budgetUsd: 0.01, call: dearestCrawl });
      const r = await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
      expect(r.ok, phase).toBe(false);
      expect(w.call, phase).not.toHaveBeenCalled();
    }
  });
  it("the reservation on the ledger is the advertised header times the attempts (one attempt here)", async () => {
    const w = world({ phase: "planning", budgetUsd: 0.2, call: dearestCrawl });
    await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
    const sent = Number((w.call.mock.calls[0][0] as TregCallOptions).routeMaxCostUsd);
    expect(w.rows[0].reservedUsd).toBe(sent);
  });
  it("(d) with retries: the header is capped per request, the hold is header x attempts, and never passes the (shared) money", () => {
    const need = 0.0125;
    for (const left of [0.05, 0.1, 0.2, 1, 5]) for (const attempts of [1, 2, 3, 4]) for (const maxShare of [0.5, undefined]) {
      const m = callMoney(left, need, attempts, { ...(maxShare ? { maxShare } : {}), perRequestCapUsd: CAP });
      if (!m) continue;
      expect(m.perRequestUsd).toBeLessThanOrEqual(CAP);
      expect(m.perRequestUsd).toBeGreaterThanOrEqual(need);
      expect(m.holdUsd).toBeCloseTo(m.perRequestUsd * m.attempts, 9);
      expect(m.holdUsd).toBeLessThanOrEqual(Math.max(left * (maxShare ?? 1), need) + 1e-9);
    }
    // planning, $0.20 left, 3 attempts: the share is taken from the original money first ($0.10 / 3), then the ceiling
    expect(callMoney(0.2, need, 3, { maxShare: 0.5, perRequestCapUsd: CAP })).toEqual(callMoney(0.2, need, 3, { maxShare: 0.5 }));
    // $1 left: the ceiling binds per request; three requests hold 3 x $0.04164
    expect(callMoney(1, need, 3, { maxShare: 0.5, perRequestCapUsd: CAP })).toEqual({ perRequestUsd: CAP, attempts: 3, holdUsd: 0.12492 });
  });
  it("(e) no ceiling: callMoney is exactly as before; a capless endpoint's planning header is the base formula", async () => {
    for (const left of [0.004, 0.02, 0.2, 3]) for (const est of [0.001, 0.0089, 0.03]) for (const a of [1, 3]) for (const o of [{}, { maxShare: 0.5 }]) {
      expect(callMoney(left, est, a, { ...o, perRequestCapUsd: null })).toEqual(callMoney(left, est, a, o));
    }
    expect(declaredRequestCapUsd(catalog.byId.get(TOMBA)!)).toBeNull();
    const w = world({ phase: "planning", budgetUsd: 0.2, call: async () => tregResult({ data: { companies: [] } }, 0) });
    await w.gateway.tregCall({ endpoint_id: TOMBA, params: { query: "software" } });
    const sent = Number((w.call.mock.calls[0][0] as TregCallOptions).routeMaxCostUsd);
    expect(sent).toBe(callMoney(0.2, 0.0089, 1, { maxShare: 0.5 })!.perRequestUsd);
  });
});

describe("P0-2: a count edit prices exactly like a fresh card at the new count", () => {
  const tomba = catalog.byId.get(TOMBA)!;
  const built = (total: number, chargedUsd = 0.0089) => ({
    step: { key: "companies", title_ar: "الشركات", platform: tomba.platform, capability: tomba.capability, parent: null, deliver: true, count: { total, per_parent: null, all: false } },
    option: { endpoint: tomba, params: { query: "software" }, cursor: null, parent: null, more: [], notCarried: [] },
    mapCode: "return []", columns: [{ key: "name", title_ar: "الاسم" }], carryKeys: [], sampleRows: [{ name: "a" }], rowsPerPage: 48, callIds: ["call_0001"], hasMore: true,
    sample: { rowsPerPage: 48, chargedUsd, checkedParams: { query: "software" } },
  });
  const fresh = (n: number, chargedUsd?: number): PricedPlan => assemblePlan({ understanding_ar: "شركات برمجيات", assumptions_ar: [], steps: [built(n, chargedUsd).step] } as never, [built(n, chargedUsd) as never], [], undefined, [], undefined, catalog);
  const nums = (p: PricedPlan) => [p.price.unitPricePoints, p.price.maxChargePoints, p.price.reservePoints];
  const edited = (from: number, to: number, chargedUsd?: number) => {
    const r = applyPlanEdits(fresh(from, chargedUsd), { count: to }, { catalog });
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.plan;
  };

  it("the fresh cards are D-0554's (3: 45.045/136/156; 10: 13.5135/136/156; 50: 2.75573/138/159), and carry their quote floor", () => {
    expect(nums(fresh(3))).toEqual([45.045, 136, 156]);
    expect(nums(fresh(10))).toEqual([13.5135, 136, 156]);
    expect(nums(fresh(50))).toEqual([2.75573, 138, 159]);
    expect(fresh(3).stages[0].quote_floor).toEqual({ endpoint_id: TOMBA, observed_usd: (0.0089 / 48) * 1.3, rows_per_call: 48, overlap: 1.3 });
  });
  it.each([[3, 10], [3, 50], [10, 3], [50, 10], [10, 50], [50, 3]])("(a) edit %i -> %i equals a fresh card at the new count (head 6ccabfc4: 3 -> 10 gave 28.361667/284/327)", (from, to) => {
    const e = edited(from, to);
    expect(nums(e)).toEqual(nums(fresh(to)));
    expect(e.stages[0].measured_cost_per_row_usd).toBe(fresh(to).stages[0].measured_cost_per_row_usd);
  });
  it("(a) approval re-prices the edited card at the edited numbers, not at the stale 3-row floor", () => {
    const e = edited(3, 10);
    const again = repriceStoredPlan(e);
    expect([again.unitPricePoints, again.maxChargePoints, again.reservePoints]).toEqual([13.5135, 136, 156]);
  });
  it("(b) a real higher observed sample still wins after an edit", () => {
    const dear = 0.5; // $0.5 for a 48-row page: above the floor at every count here
    const e = edited(3, 10, dear);
    expect(e.stages[0].measured_cost_per_row_usd).toBeCloseTo((dear / 48) * 1.3, 15);
    expect(nums(e)).toEqual(nums(fresh(10, dear)));
  });
  it("(c) a cheaper sample never goes under the floor after an edit", () => {
    const e = edited(3, 10, 0.000178 * 48);
    expect(e.stages[0].measured_cost_per_row_usd).toBeCloseTo((0.0089 / 10) * 1.3, 15);
    expect(nums(e)).toEqual([13.5135, 136, 156]);
  });
  it("the B2B writer's floor (no sample, no overlap) recomputes to the declared floor at the new count", () => {
    const st = { endpoint_id: TOMBA, quote_floor: { endpoint_id: TOMBA, observed_usd: 0, rows_per_call: null, overlap: 1 } };
    for (const n of [3, 10, 48, 50, 500]) expect(stageQuoteFloorCostUsd(st, n, catalog)).toBe(declaredFloorRowUsd(TOMBA, n, catalog));
  });
  it("(d) a stage with no declared floor, or a floor recorded for another endpoint, or a malformed one: no recompute (null), its stored cost is kept", () => {
    expect(stageQuoteFloorCostUsd({ endpoint_id: "exa.web.search.news", quote_floor: { endpoint_id: "exa.web.search.news", observed_usd: 0, rows_per_call: 10, overlap: 1.3 } }, 10, catalog)).toBeNull();
    expect(stageQuoteFloorCostUsd({ endpoint_id: TOMBA, quote_floor: { endpoint_id: ANYAPI, observed_usd: 0, rows_per_call: 10, overlap: 1.3 } }, 10, catalog)).toBeNull();
    for (const bad of [null, {}, { endpoint_id: TOMBA, observed_usd: -1, rows_per_call: 48, overlap: 1.3 }, { endpoint_id: TOMBA, observed_usd: 0, rows_per_call: 0, overlap: 1.3 }, { endpoint_id: TOMBA, observed_usd: 0, rows_per_call: 48, overlap: 0.5 }]) {
      expect(stageQuoteFloorCostUsd({ endpoint_id: TOMBA, quote_floor: bad }, 10, catalog)).toBeNull();
    }
    const other = catalog.byId.get("exa.web.search.news")!;
    expect(stageQuoteFloorOf({ option: { endpoint: other }, rowsPerPage: 10 } as never, catalog)).toBeUndefined();
  });
  it("(d) an edit on an uncorrected endpoint's card: no quote_floor is written and the edit is exactly as before (stored cost kept)", () => {
    const news = catalog.byId.get("exa.web.search.news")!;
    const b = { ...built(5), step: { ...built(5).step, key: "news", title_ar: "الأخبار", platform: news.platform, capability: news.capability }, option: { ...built(5).option, endpoint: news }, rowsPerPage: 10, sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: {} } };
    const plan = assemblePlan({ understanding_ar: "أخبار", assumptions_ar: [], steps: [b.step] } as never, [b as never], [], undefined, [], undefined, catalog);
    expect(plan.stages[0].quote_floor).toBeUndefined();
    const r = applyPlanEdits(plan, { count: 8 }, { catalog });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.plan.stages[0].measured_cost_per_row_usd).toBe(plan.stages[0].measured_cost_per_row_usd);
  });
});

describe("P0-3: a charge the answer reports at the endpoint's DECLARED body path is booked, also on a 404", () => {
  const origEnv = process.env;
  afterEach(() => { process.env = origEnv; vi.unstubAllGlobals(); });
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    process.env = { ...origEnv, TREG_LIVE: "true", TREG_TOKEN: "test_token", NODE_ENV: "test" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers })));
  };
  const send = (endpointId: string, header = 0.04164) => executeTregCall({ endpointId, method: "POST", params: { url: "https://a.example", limit: 10 }, userId: "u_cdf1", jobId: "job_cdf1", token: "test_token", routeMaxCostUsd: header, skipControlProbe: true });

  it("the declaration is read from the correction data (no endpoint named in code): only the endpoint that declares a path has one", () => {
    expect(declaredReportedCharge(ANYAPI)).toEqual({ path: ["costUsd"], maxCallUsd: 0.0347 });
    expect(catalog.endpoints.filter((e) => declaredReportedCharge(e.id) !== null).map((e) => e.id)).toEqual([ANYAPI]);
  });
  it("(a) a 404 {costUsd: 0.0125, pages: []} with no cost header books $0.0125 (base and head 6ccabfc4 booked $0)", async () => {
    answer(404, { costUsd: 0.0125, pages: [] });
    const r = await send(ANYAPI);
    expect(r.ok).toBe(false);
    expect(r.chargedMicroReported).toBe(12_500);
    expect(classifyTregCharge(r)).toEqual({ known: true, usd: 0.0125 });
  });
  it("(a) a headerless 200 with an empty list and a reported charge books it too", async () => {
    answer(200, { costUsd: 0.0045, pages: [] });
    expect(classifyTregCharge(await send(ANYAPI))).toEqual({ known: true, usd: 0.0045 });
  });
  it("(a) through the gateway: the provider ledger commits $0.0125, not $0, and the job budget counts it", async () => {
    answer(404, { costUsd: 0.0125, pages: [] });
    const w = world({ phase: "execution", budgetUsd: 0.2, call: (x) => executeTregCall({ ...x, token: "test_token", skipControlProbe: true }) });
    await w.gateway.tregCall({ endpoint_id: ANYAPI, params: { url: "https://a.example", limit: 10 } });
    expect(w.rows[0].committedUsd).toBe(0.0125);
  });
  it("(b) a header and a body together: the header wins, one charge, never the sum", async () => {
    answer(404, { costUsd: 0.0125, pages: [] }, { "x-treg-cost-micro": "9000" });
    const r = await send(ANYAPI);
    expect(r.chargedMicroReported).toBeUndefined();
    expect(classifyTregCharge(r)).toEqual({ known: true, usd: 0.009 });
  });
  it("(c) an endpoint that declares no body path: a 404 with the same body stays a free refusal, exactly as on base", async () => {
    answer(404, { costUsd: 0.0125, pages: [] });
    const r = await send(TOMBA);
    expect(r.chargedMicroReported).toBeUndefined();
    expect(r.costUnreported).toBe(true);
    expect(classifyTregCharge(r)).toEqual({ known: true, usd: 0 });
  });
  it("(d) an invalid, negative or huge body value is no report: the 404 falls back to the reservation rule (a free refusal), a 200 to UNKNOWN", async () => {
    for (const v of ["0.0125", -0.01, 1e9, 0.05, null, Number.NaN]) {
      answer(404, { costUsd: v, pages: [] });
      const r = await send(ANYAPI);
      expect(r.chargedMicroReported, String(v)).toBeUndefined();
      expect(classifyTregCharge(r), String(v)).toEqual({ known: true, usd: 0 });
    }
    answer(200, { costUsd: -1, pages: [] });
    expect(classifyTregCharge(await send(ANYAPI))).toEqual({ known: false });
  });
  it("(d) the ceiling is the header the request was sent with, else 1.2 x the declared dearest call", () => {
    expect(declaredBodyChargeMicro(ANYAPI, { costUsd: 0.02 }, 0.015)).toBeNull();
    expect(declaredBodyChargeMicro(ANYAPI, { costUsd: 0.015 }, 0.015)).toBe(15_000);
    expect(declaredBodyChargeMicro(ANYAPI, { costUsd: 0.04 }, null)).toBe(40_000);
    expect(declaredBodyChargeMicro(ANYAPI, { costUsd: 0.042 }, null)).toBeNull();
    expect(declaredBodyChargeMicro(TOMBA, { costUsd: 0.01 }, 1)).toBeNull();
    expect(declaredBodyChargeMicro(ANYAPI, { nested: { costUsd: 0.01 } }, 1)).toBeNull();
  });
});
