import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_SOURCE_UNIT_POINTS, normalizeMissionPricingSettings } from "../src/lib/missionPricing";
import { loadTregCatalog, type CatalogEndpoint, type TregCatalog } from "../src/lib/treg/catalog";
import * as planner from "../agent/src/llmPlanner/planner";
import { createGateway } from "../agent/src/gateway";
import { executionGatewayLimitsOf } from "../agent/src/engine/sourceGateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { priceMissionByCode, settlementCharge } from "../src/lib/agentMission/price";
import { repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import type { PricedPlan } from "../src/lib/agentMission/plan";
import { executeTregCall, type TregCallOptions } from "../src/functions/shared/tregClient";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";
import { tregResult } from "./helpers/agentFakeWorld";

/**
 * DT-20261204-no-minimum-2 Part 1 (B1, D-0434 / D-0437): a plan sold as provider-free authorizes ZERO spend ON THE WIRE. Every call it makes goes out like the documented-free poll: no job hold, no budget
 * reserve, `X-Treg-Route-Max-Cost: 0`. Paid and listed plans keep today's ceiling, hold and reserve. No price changes: listed services keep their reviewed tariff; 5.5 stays for non-listed provider-free plans.
 * Real catalog, fakes only: `fetch` throws unless a test replaces it with a recording fake.
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

const catalog = loadTregCatalog();
const F = FREE_SOURCE_UNIT_POINTS;
const FREE_YT = "youtube.youtube.search.videos";
const PAID_YT = "crawl4ai.youtube.search.videos";
const FREE_COMMENTS = "youtube.youtube.video.comments";
// the execution budget runMission gives a 2-row provider-free plan (hold 13 points); the paid control uses the same ceiling so only the plan kind differs
const CEILING_USD = 0.0094545;
const ep = (id: string): CatalogEndpoint => {
  const e = catalog.byId.get(id);
  if (!e) throw new Error(`not in the catalog: ${id}`);
  return e;
};
const option = (e: CatalogEndpoint, q: string) => ({ endpoint: e, params: { q }, cursor: null, parent: null, more: [], notCarried: [] });
function step(primary: CatalogEndpoint, alts: unknown[] = [], rows = 2): any {
  return {
    step: { key: "items", title_ar: "الفيديوهات", platform: primary.platform, capability: primary.capability ?? `${primary.platform}.search`, parent: null, deliver: true, count: { total: rows, per_parent: null, all: false } },
    option: option(primary, "ذكاء اصطناعي"), mapCode: "return []", columns: [{ key: "id", title_ar: "المعرّف" }], carryKeys: [], sampleRows: [{ id: "1" }], rowsPerPage: 10, callIds: ["call_0001"], hasMore: true,
    ...(alts.length > 0 ? { alternates: alts } : {}),
  };
}
const paidAlt = { option: option(ep(PAID_YT), "AI"), mapCode: "return []", rowsPerPage: 10, sample: { rowsPerPage: 10, chargedUsd: 0.0009, checkedParams: { q: "AI" } } };
const assemble = (b: any, listed?: { unitPoints: number; nounAr: string }, cat: TregCatalog = catalog): PricedPlan =>
  planner.assemblePlan({ understanding_ar: "فيديوهات عن الذكاء الاصطناعي", assumptions_ar: [], steps: [b.step] } as any, [b], [], undefined, [],
    listed ? ({ stageKey: b.step.key, rate: listed, settings: normalizeMissionPricingSettings(undefined), catalog: cat } as any) : undefined, cat);
const freePlan = () => assemble(step(ep(FREE_YT)));
const paidPlan = () => assemble(step(ep(FREE_YT), [paidAlt]));

/** The execution gateway exactly as runMission builds it (`executionGatewayLimitsOf`), with a transport that records what each call was allowed to cost and what the job held meanwhile. */
function executionGateway(plan: PricedPlan, options: { chargeUsd?: number; cat?: TregCatalog; transport?: (o: TregCallOptions) => Promise<any> } = {}) {
  const cat = options.cat ?? catalog;
  const store = createMemoryStore();
  const mission = newMission({ id: "msn_nomin2", user_id: USER_ID, request_text: "test", status: "executing" });
  store.missions.set(mission.id, mission);
  const { recorder, commit, rows } = fakeRecorder({});
  const client: any = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
  const budget = createJobCallBudget({ ceilingUsd: CEILING_USD, spentUsd: 0 });
  const wire: Array<{ endpointId: string; routeMaxCostUsd: unknown; jobLeftUsd: number | null }> = [];
  const call = vi.fn(async (o: TregCallOptions) => {
    wire.push({ endpointId: o.endpointId, routeMaxCostUsd: o.routeMaxCostUsd, jobLeftUsd: budget.leftUsd(0) });
    return options.transport ? options.transport(o) : tregResult({ results: [{ id: "r1", title: "row 1" }] }, options.chargeUsd ?? 0);
  });
  const gateway = createGateway({ ...executionGatewayLimitsOf(plan, cat), store, client, missionId: mission.id, userId: USER_ID, jobId: "job_nomin2", phase: "execution", access: NOT_ADMIN, catalog: cat, budget, recorder, commit, call, defaultPurpose: "test", counter: { seq: 0 } } as any);
  return { gateway, call, wire, budget, rows };
}
const ytCall = (q: string) => ({ endpoint_id: FREE_YT, params: { part: "snippet", q } });

/** The real TREG client over a recording `fetch`: what actually goes on the wire. */
function wireRecorder() {
  const headers: Array<Record<string, string>> = [];
  const fetchRec = vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
    headers.push({ ...init.headers });
    return new Response(JSON.stringify({ results: [{ id: "r1", title: "row 1" }] }), { status: 200, headers: { "content-type": "application/json", "x-treg-cost-micro": "0", "x-treg-call-id": "c1" } });
  });
  vi.stubGlobal("fetch", fetchRec);
  const transport = (o: TregCallOptions) => executeTregCall({ ...o, token: "test-token", baseUrl: "http://treg.invalid" });
  return { headers, fetchRec, transport };
}

describe("L1: HoCR first-call ceiling: a provider-free plan's calls go out with a ZERO ceiling", () => {
  it("first call: routeMaxCostUsd 0, the job holds nothing, the daily ledger reserves 0 (on 44d5f038 it was 0.009454 on all three)", async () => {
    const plan = freePlan();
    expect([plan.price.providerFree, plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([true, F, 11, 13]);
    const { gateway, wire, rows, budget } = executionGateway(plan);
    expect(await gateway.tregCall(ytCall("AI"))).toMatchObject({ ok: true });
    expect(wire).toHaveLength(1);
    expect(wire[0]).toMatchObject({ endpointId: FREE_YT, routeMaxCostUsd: 0 });
    // nothing of the job's money was held while the call was in flight
    expect(wire[0].jobLeftUsd).toBeCloseTo(0.009454, 6);
    expect(rows.map((r) => r.reservedUsd)).toEqual([0]);
    expect(budget.spentUsd()).toBe(0);
  });

  it("header spy: the REAL TREG client sends `X-Treg-Route-Max-Cost: 0` on every call of the free plan", async () => {
    const { headers, transport } = wireRecorder();
    const { gateway } = executionGateway(freePlan(), { transport });
    for (const q of ["a", "b", "c"]) expect(await gateway.tregCall(ytCall(q))).toMatchObject({ ok: true });
    expect(headers.map((h) => h["X-Treg-Route-Max-Cost"])).toEqual(["0", "0", "0"]);
  });
});

describe("L2: a free-only plan still runs, including its documented-free async poll", () => {
  it("three zero-charge calls: all ok, each with ceiling 0", async () => {
    const { gateway, call, wire } = executionGateway(freePlan());
    for (const q of ["a", "b", "c"]) expect(await gateway.tregCall(ytCall(q))).toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(3);
    expect(wire.map((w) => w.routeMaxCostUsd)).toEqual([0, 0, 0]);
  });

  it("a free async start and its documented-free poll both run at ceiling 0", async () => {
    const realFreePoll = catalog.endpoints.find((e) => e.id === "dataforseo.x.app-data-apple-app-info-task-get-advanced")!;
    expect(realFreePoll).toBeDefined();
    const start = { ...ep(FREE_YT), id: "fixture.async.free", async: true, async_config: { poll: { endpoint: realFreePoll.id, param: { in: "query", name: "id" } } } } as unknown as CatalogEndpoint;
    const cat = { ...catalog, endpoints: [...catalog.endpoints, start], byId: new Map([...catalog.byId, [start.id, start]]) } as TregCatalog;
    const plan = assemble(step(ep(FREE_YT)), undefined, cat);
    plan.stages[0].endpoint_id = start.id;
    plan.stages[0].engine = { ...plan.stages[0].engine!, endpoint_id: start.id };
    expect(plan.price.providerFree).toBe(true);
    const { gateway, call, wire } = executionGateway(plan, { cat });
    expect(await gateway.tregCall({ endpoint_id: start.id, params: { part: "snippet", q: "AI" } })).not.toMatchObject({ refused: expect.anything() });
    expect(await gateway.tregCall({ endpoint_id: realFreePoll.id, params: { id: "task_1" } })).not.toMatchObject({ refused: expect.anything() });
    expect(call).toHaveBeenCalledTimes(2);
    expect(wire.map((w) => w.routeMaxCostUsd)).toEqual([0, 0]);
  });
});

describe("L3: the provider still reports a charge under ceiling 0", () => {
  it("the charge is recorded on the job's budget BEFORE any retry; the next call is refused `free_plan_charged`; the settlement never passes the quote", async () => {
    const plan = freePlan();
    const { gateway, call, budget, wire } = executionGateway(plan, { chargeUsd: 0.0009 });
    expect(await gateway.tregCall(ytCall("AI"))).toMatchObject({ ok: true });
    expect(wire[0].routeMaxCostUsd).toBe(0);
    expect(budget.spentUsd()).toBeCloseTo(0.0009, 9);
    expect(await gateway.tregCall(ytCall("AI 2"))).toMatchObject({ ok: false, refused: "free_plan_charged" });
    expect(call).toHaveBeenCalledTimes(1);
    expect(settlementCharge({ deliveredUnits: 2, unitPricePoints: F, reservedPoints: 13, maxChargePoints: plan.price.maxChargePoints })).toEqual({ chargedPoints: 11, releasedPoints: 2 });
  });
});

describe("L4–L6: no price changes (D-0437)", () => {
  it("L4 live case A: listed YouTube keyword search on a documented-free endpoint, 2 rows: unit 5, max 10, hold 10 (= 44d5f038, = live)", () => {
    const b = step(ep(FREE_YT));
    b.sample = { rowsPerPage: 10, chargedUsd: 0, checkedParams: b.option.params };
    const plan = assemble(b, { unitPoints: 5, nounAr: "فيديو" });
    expect(plan.price.providerFree).toBeUndefined();
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints, plan.price.reservePoints]).toEqual([5, 10, 10]);
    expect(plan.price.listedRate?.unitPoints).toBe(5);
    expect(executionGatewayLimitsOf(plan, catalog)).not.toHaveProperty("zeroSpendOnly");
  });

  it("L4m: a listed free stage WITHOUT sealed funding (no measured sample) is still the listed tariff, never 5.5", () => {
    const plan = assemble(step(ep(FREE_YT)), { unitPoints: 5, nounAr: "فيديو" });
    expect(plan.stages[0].execution_funding).toBeUndefined();
    expect(plan.price.providerFree).toBeUndefined();
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints]).toEqual([5, 10]);
    expect(repriceStoredPlan(plan)).toMatchObject({ unitPricePoints: 5, maxChargePoints: 10 });
  });

  it("L5: 1,000 listed YouTube comments with a free primary: unit 0.275, max 275", () => {
    const b = step(ep(FREE_COMMENTS), [], 1000);
    const plan = assemble(b, { unitPoints: 0.275, nounAr: "تعليق" });
    expect(plan.price.providerFree).toBeUndefined();
    expect([plan.price.unitPricePoints, plan.price.maxChargePoints]).toEqual([0.275, 275]);
  });

  it("L6: non-listed provider-free: 2 rows 5.5 / 11 / 13; 1 row 6 / 7, delivered 1 -> 6 back 1, delivered 0 -> 0", () => {
    const two = freePlan();
    expect([two.price.unitPricePoints, two.price.maxChargePoints, two.price.reservePoints]).toEqual([F, 11, 13]);
    const one = priceMissionByCode([{ rows: 1, costPerRowUsd: 0, deliver: true }]);
    expect([one.providerFree, one.maxChargePoints, one.reservePoints]).toEqual([true, 6, 7]);
    expect(settlementCharge({ deliveredUnits: 1, unitPricePoints: F, reservedPoints: 7, maxChargePoints: 6 })).toEqual({ chargedPoints: 6, releasedPoints: 1 });
    expect(settlementCharge({ deliveredUnits: 0, unitPricePoints: F, reservedPoints: 7, maxChargePoints: 6 })).toEqual({ chargedPoints: 0, releasedPoints: 7 });
  });
});

describe("L7: paid plans keep today's ceiling, hold and reserve", () => {
  it.each([
    ["its paid source", PAID_YT, { query: "AI" }],
    ["a documented-free source of the same paid plan", FREE_YT, { part: "snippet", q: "AI" }],
  ])("a paid plan calling %s: ceiling 0.009454, held while in flight, daily reservation 0.009454 (the values measured on 44d5f038)", async (_n, endpoint_id, params) => {
    const plan = paidPlan();
    expect(plan.price.providerFree).toBeUndefined();
    expect(executionGatewayLimitsOf(plan, catalog)).not.toHaveProperty("zeroSpendOnly");
    const { gateway, wire, rows, budget } = executionGateway(plan);
    expect(await gateway.tregCall({ endpoint_id, params })).toMatchObject({ ok: true });
    expect(wire.map((w) => w.routeMaxCostUsd)).toEqual([0.009454]);
    expect(wire[0].jobLeftUsd).toBe(0);
    expect(rows.map((r) => r.reservedUsd)).toEqual([0.009454]);
    expect(budget.spentUsd()).toBe(0);
  });

  it("header spy: the real TREG client sends the paid ceiling unchanged ('0.009454')", async () => {
    const { headers, transport } = wireRecorder();
    const { gateway } = executionGateway(paidPlan(), { transport });
    expect(await gateway.tregCall({ endpoint_id: PAID_YT, params: { query: "AI" } })).toMatchObject({ ok: true });
    expect(headers.map((h) => h["X-Treg-Route-Max-Cost"])).toEqual(["0.009454"]);
  });

  it("a legacy stored 200-minimum plan keeps 200 / 209 / 200", () => {
    const legacy = priceMissionByCode([{ rows: 20, costPerRowUsd: 0.001, deliver: true }], { settings: { markup: 10, minChargePoints: 200 } as any, freeSourceUnitPoints: null });
    expect([legacy.maxChargePoints, legacy.reservePoints]).toEqual([200, 209]);
    expect(settlementCharge({ deliveredUnits: 20, unitPricePoints: legacy.unitPricePoints, reservedPoints: 209, maxChargePoints: 200 }).chargedPoints).toBe(200);
  });
});
