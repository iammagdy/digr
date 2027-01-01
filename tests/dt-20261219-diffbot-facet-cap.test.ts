import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/functions/shared/tregClient", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/functions/shared/tregClient")>()), maxTregAttempts: (o: { token?: string; singleAttempt?: boolean }) => (o.token || o.singleAttempt ? 1 : 4) }));
// no live key: the real client reads this fake key (the transport below is a stub, nothing leaves the process)
vi.mock("../src/lib/server/providerKeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/server/providerKeys")>()),
  resolveProviderKey: vi.fn(async () => ({ key: "test-token-not-a-secret", source: "env", storeState: "absent" })),
}));

import { createGateway, estimateCallUsd, type Gateway } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import type { CallPhase } from "../agent/src/types";
import { executeTregCall, type TregCallOptions, type TregCallResult } from "../src/functions/shared/tregClient";
import { callMoney, callMoneyCapUsd, createJobCallBudget, type JobCallBudget } from "../src/lib/server/callBudget";
import { lookupCandidates, type LookupKind } from "../src/lib/server/adminLookup";
import { getValidatedAdditions } from "../src/lib/treg/blockList";
import { billRequestCapUsd, sealBillRows } from "../src/lib/treg/billRows";
import { DECLARED_PRICE_CORRECTIONS, loadTregCatalog, loadTregPriceBaseline, PINNED_PRICE_IDS, type SyncedPriceSince, type TregCatalog } from "../src/lib/treg/catalog";
import { EndpointCircuitBreaker, setCircuitBreaker } from "../src/lib/treg/circuitBreaker";
import { validatePriceSyncFile } from "../src/lib/treg/priceSyncFile";
import { cappedCallOf } from "../src/lib/treg/requestCap";
import { buildLiveServicesCatalog } from "../src/lib/liveServicesCatalog";
import { callEstimateUsd, declaredRequestCapUsd, declaredRowUsd, unitCost } from "../src/lib/modelPlanner/pricing";
import { resetExplorationMemoryForTesting, runSampleCall } from "../src/lib/modelPlanner/exploration";
import { oneCall, stepParams } from "../src/lib/modelPlanner/stageCall";
import { planNeedsRequote, priceChangedSince } from "../src/lib/agentMission/catalogPriceGuard";
import { approveMission, repriceStoredPlan } from "../src/lib/agentMission/lifecycle";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import { priceMissionByCode } from "../src/lib/agentMission/price";
import { fakeRecorder, NOT_ADMIN, tregResult, USER_ID } from "./helpers/agentHarness";
import { fakeMoneyClient } from "./helpers/agentMoney";
import { createMemoryDb } from "./helpers/memoryDb";
import { rev9Catalog, REV9_SYNC_FILE } from "./helpers/rev9Catalog";

/**
 * DT-20261219-diffbot-facet-cap (Tier A, revision 9): a facet query is billed at 4x the record price (0.1196 USD instead of 0.0299), a rate our bill does not price.
 * The bill now declares `request_cap_x: 1.2`: ONE request carries at most 1.2 x the call's own estimate, so TREG refuses a facet query with a free 402 (`route_max_cost`).
 * The ids are named ONLY as test pins of the revision-9 data; no rule in the code names them or reads the word "facet".
 * The fake TREG lives in this test only: TREG's published rule, hold = (the query contains "facet" ? 0.1196 : 0.0299) x the sealed `size`; a header below the hold is a 402 with charge 0, else the hold is billed.
 */
const catalog = loadTregCatalog();
const CO = "diffbot.companies.search";
const PEOPLE = "diffbot.people.search";
const IDS = [CO, PEOPLE];
const ICY = "icypeas.companies.search";
const NORMAL_Q = "type:Organization name:acme";
const FACET_Q = "type:Organization facet:industries";
const ep = (id: string) => catalog.byId.get(id)!;
const DIR = path.join(process.cwd(), "data", "treg");
const NEW_TEXT = readFileSync(path.join(DIR, "price_sync.json"), "utf8");
const SYNC = JSON.parse(NEW_TEXT) as { revision: number; entries: Array<Record<string, any>> };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** TREG's hold of one request (USD). */
const holdOf = (query: unknown, size: unknown) => (String(query ?? "").includes("facet") ? 0.1196 : 0.0299) * (Number(size ?? 10) || 10);
const cap12 = (rows: number) => Math.ceil(Number((1.2 * 0.0299 * rows * 1e6).toFixed(3))) / 1e6;
const route402 = (): TregCallResult => ({ ok: false, httpStatus: 402, tregCallId: "t402", costMicro: 0, latencyMs: 5, data: { error: { code: "route_max_cost" } }, error: "route_max_cost", isRouteMaxCost: true, isPlatformBalanceLow: false });
const recordsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Acme ${i}`, type: "Organization" }));

beforeEach(() => { setCircuitBreaker(new EndpointCircuitBreaker()); vi.spyOn(console, "warn").mockImplementation(() => undefined); vi.spyOn(console, "info").mockImplementation(() => undefined); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.spyOn(console, "log").mockImplementation(() => undefined); });
afterEach(() => { setCircuitBreaker(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A gateway on the real catalog and the fake TREG (the harness of tests/dt-20261218-treg-rev8-holds.test.ts). */
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
function rig(moneyUsd: number, phase: CallPhase = "execution", cat: TregCatalog = catalog, real = false) {
  const store = createMemoryStore();
  store.missions.set("m1", newMission({ id: "m1", user_id: USER_ID, request_text: "x", status: "executing", job_id: "j1" }));
  const rec = fakeRecorder({ dailyCapUsd: 1000 });
  const seen: TregCallOptions[] = [];
  const call = vi.fn(async (o: TregCallOptions) => {
    seen.push(o);
    const p = o.params as Record<string, unknown>;
    const hold = holdOf(p.query, p.size);
    if (!(Number(o.routeMaxCostUsd) >= hold - 1e-9)) return route402();
    return tregResult(recordsOf(Number(p.size ?? 10)), hold);
  });
  const budget = createJobCallBudget({ ceilingUsd: moneyUsd, spentUsd: 0 });
  const gateway = createGateway({ store, client: CLIENT, missionId: "m1", userId: USER_ID, jobId: "j1", phase, access: NOT_ADMIN, catalog: cat, budget, recorder: rec.recorder, commit: rec.commit, ...(real ? {} : { call }), defaultPurpose: "t", counter: { seq: 0 } });
  return { gateway, seen, call, store, budget, rec };
}
type GatewayRig = ReturnType<typeof rig>;
const headerOf = (r: GatewayRig) => Number(r.seen[0].routeMaxCostUsd);
/** Every ledger back at its start: nothing spent or held in the job budget, every recorder row committed at 0. */
const ledgersAtStart = (r: GatewayRig, moneyUsd: number) => {
  expect(r.budget.spentUsd()).toBe(0);
  expect(r.budget.leftUsd(0)).toBeCloseTo(moneyUsd, 9);
  for (const row of r.rec.rows) expect(row.committedUsd).toBe(0);
};

/** The real client with a stubbed transport (the TREG URL is https://treg.to/call/<id>; a GET carries the params in the query string). */
function fakeTransport(mode: "treg" | "credit" = "treg") {
  const sent: Array<{ id: string; header: number; params: Record<string, string> }> = [];
  const fetchFn = vi.fn(async (url: unknown, init: { headers: Record<string, string>; body?: string }) => {
    const u = new URL(String(url));
    const id = u.pathname.split("/call/")[1];
    const params: Record<string, string> = init.body ? JSON.parse(init.body) : Object.fromEntries(u.searchParams.entries());
    const header = Number(init.headers["X-Treg-Route-Max-Cost"]);
    sent.push({ id, header, params });
    if (mode === "credit") return new Response(JSON.stringify({ error: { code: "insufficient_credits", message: "provider account out of credit" } }), { status: 402 });
    const hold = holdOf(params.query, params.size);
    if (!(header >= hold - 1e-9)) return new Response(JSON.stringify({ error: { code: "route_max_cost" } }), { status: 402 });
    return new Response(JSON.stringify({ data: recordsOf(Number(params.size ?? 10)) }), { status: 200, headers: { "x-treg-cost-micro": String(Math.round(hold * 1e6)), "x-treg-call-id": "c_ok" } });
  });
  vi.stubGlobal("fetch", fetchFn);
  return { sent, fetchFn };
}

/** A stored stage step as validate.ts writes it: the 10-row call estimate (0.299) in `facts.callEstimateUsd`, the page size at `size`. */
const stageStep = (id: string, query: string, callEstimate = 0.299) => ({
  endpointId: id, params: [{ name: "query", value: query, source: "customer_text", quote: query }], fieldMap: { pagination: { kind: "none" } },
  facts: { method: ep(id).method, scope: ep(id).scope, callEstimateUsd: callEstimate, limitName: "size", limitMax: 100 },
}) as any;
const stageInput = (budget: JobCallBudget) => ({ jobId: "job1", userId: USER_ID, step: 0, callBudget: budget }) as any;
const FIRST = { next: null, page: 1, offset: 0 };
async function stageCall(id: string, query: string, pageRows: number, moneyUsd: number, deps: { call?: (o: TregCallOptions) => Promise<TregCallResult> } = {}) {
  const budget = createJobCallBudget({ ceilingUsd: moneyUsd, spentUsd: 0 });
  const step = stageStep(id, query);
  const out = await oneCall({} as any, step, stepParams(step, null, FIRST, pageRows), stageInput(budget), deps, "");
  return { out, budget };
}

describe("R the data: revision 9, two entries declare `request_cap_x: 1.2`, nothing else moved", () => {
  it("the 2 diffbot search entries carry the cap on sealed rows; unit, price and rows unchanged", () => {
    // DT-20261219-treg-undercharge-sweep: the file is at revision 10 now and 735 more entries declare a cap (tests/dt-20261219-treg-undercharge-sweep.test.ts); the 2 diffbot entries are the ones at sinceRev 9
    expect(SYNC.revision).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11)
    const capped = SYNC.entries.filter((e) => e.now?.bill?.request_cap_x !== undefined && e.sinceRev === 9);
    expect(capped.map((e) => e.id).sort()).toEqual(IDS);
    for (const e of capped) {
      expect(e.now).toEqual({ unit: "record", usd: 0.0299, bill: { rows: { path: "size", default: 10, max: 100, send: true }, request_cap_x: 1.2 } });
      expect([e.since, e.sinceRev]).toEqual(["2026-12-19", 9]);
    }
  });
});

describe("M1 MUST-PASS: a facet query is refused for free on the gateway, any size, any money, any phase", () => {
  const cases = IDS.flatMap((id) => [10, 50, 100].flatMap((size) => [5, 50, 500].flatMap((money) => (["planning", "execution"] as CallPhase[]).map((phase) => [id, size, money, phase] as const))));
  it.each(cases)("%s size %i money %i %s", async (id, size, money, phase) => {
    const r = rig(money, phase);
    const res = await r.gateway.tregCall({ endpoint_id: id, params: { query: FACET_Q, size } });
    expect(r.call).toHaveBeenCalled();
    for (const o of r.seen) expect(Number(o.routeMaxCostUsd)).toBeLessThanOrEqual(cap12(size));
    expect(await r.call.mock.results[0].value).toMatchObject({ httpStatus: 402, isRouteMaxCost: true });
    expect(res).toMatchObject({ ok: false, failed: true, http_status: 402 });
    ledgersAtStart(r, money);
  });
});

describe("M1b both caps declared: the smaller one bounds the header", () => {
  const withMaxCall = (maxCallUsd: number) => { const c = loadTregCatalog({ syncFile: path.join(DIR, "price_sync.json") }); const e = c.byId.get(CO)!; e.cost = { ...e.cost!, max_call_usd: maxCallUsd }; return c; };
  it("a larger declared max-call cap (2.4) does not lift the 1.2x bill cap: a facet query is still a free 402 at header 0.3588", async () => {
    const r = rig(500, "execution", withMaxCall(2));
    expect(await r.gateway.tregCall({ endpoint_id: CO, params: { query: FACET_Q, size: 10 } })).toMatchObject({ ok: false, failed: true, http_status: 402 });
    expect(headerOf(r)).toBe(0.3588);
    ledgersAtStart(r, 500);
  });
  it("a smaller declared max-call cap (0.3) wins over the bill cap (0.3588)", async () => {
    const r = rig(500, "execution", withMaxCall(0.25));
    await r.gateway.tregCall({ endpoint_id: CO, params: { query: NORMAL_Q, size: 10 } });
    expect(headerOf(r)).toBe(0.3);
  });
});

describe("M2/M3 a normal query: header bound by the cap and never below the estimate; billed exactly the estimate", () => {
  it.each(IDS.flatMap((id) => [[id, 10, 0.3588, 0.299], [id, 50, 1.794, 1.495], [id, 100, 3.588, 2.99]] as const))("%s size %i", async (id, size, capUsd, estUsd) => {
    const r = rig(500);
    const res = await r.gateway.tregCall({ endpoint_id: id, params: { query: NORMAL_Q, size } });
    expect(res.ok).toBe(true);
    expect(r.seen).toHaveLength(1);
    expect(headerOf(r)).toBe(Math.min(callMoney(500, estimateCallUsd(ep(id), { query: NORMAL_Q, size }, catalog), 4)!.perRequestUsd, capUsd));
    expect(headerOf(r)).toBe(capUsd);
    expect(headerOf(r)).toBeGreaterThanOrEqual(estUsd);
    expect(r.budget.spentUsd()).toBeCloseTo(estUsd, 9);
  });
  it("M3 the estimate, the declared row price, the unit cost and the quote equal origin/main's numbers (hard-coded from 60065d16)", () => {
    for (const id of IDS) {
      const uc = unitCost(ep(id), catalog)!;
      expect(uc).toEqual({ usd: 0.0299, unit: "record", basis: "catalog", sealedRows: 10 });
      expect([10, 50, 100].map((size) => estimateCallUsd(ep(id), { query: NORMAL_Q, size }, catalog))).toEqual([0.299, 1.4949999999999999, 2.9899999999999998]);
      expect(estimateCallUsd(ep(id), { query: NORMAL_Q }, catalog)).toBe(0.299);
      expect([1, 10, 48].map((rpp) => declaredRowUsd(ep(id), uc, rpp, 5))).toEqual([0.299, 0.0598, 0.28704]);
      expect(callEstimateUsd(uc, 10)).toBe(0.299);
    }
    const quote = (rows: number) => { const q = priceMissionByCode([{ rows, costPerRowUsd: 0.0299, deliver: true }]); return [q.unitPricePoints, q.reservePoints, q.maxChargePoints]; };
    expect([10, 50, 100, 1000].map(quote)).toEqual([[171.6, 1974, 1716], [165.88, 9539, 8294], [165.165, 18994, 16517], [164.5215, 189200, 164522]]);
  });
});

describe("M4 every header path: exploration and the stage call", () => {
  beforeEach(() => { process.env.TREG_TOKEN = "t"; resetExplorationMemoryForTesting(); });
  const ctx = () => ({ customerText: `ابحث ${FACET_Q}`, access: { isAdmin: false, verifiedBusiness: false }, catalog, samples: new Map(), stats: { madeCalls: 0 } });
  it.each(IDS)("exploration %s: a facet sample is a free 402 at a header of exactly the cap of the rows asked", async (id) => {
    const seen: TregCallOptions[] = [];
    const call = vi.fn(async (o: TregCallOptions) => { seen.push(o); const p = o.params as Record<string, unknown>; return Number(o.routeMaxCostUsd) >= holdOf(p.query, p.size) - 1e-9 ? tregResult(recordsOf(Number(p.size)), holdOf(p.query, p.size)) : route402(); });
    const out = await runSampleCall({ id, params: [{ name: "query", value: FACET_Q, source: "customer_text", quote: FACET_Q }] as any }, ctx() as any, { client: createMemoryDb(), requestId: `r_${id}`, userId: "u", call, requestCapUsd: 0.5 });
    expect(seen).toHaveLength(1);
    const rows = Number((seen[0].params as Record<string, unknown>).size);
    expect(rows).toBeGreaterThanOrEqual(1);
    expect(rows).toBeLessThanOrEqual(10);
    expect(Number(seen[0].routeMaxCostUsd)).toBe(cap12(rows));
    expect(Number(seen[0].routeMaxCostUsd)).toBeLessThanOrEqual(0.3588);
    expect(out.ok).toBe(false);
    expect(out.costUsd).toBe(0);
  });
  it.each(IDS.flatMap((id) => [[id, 3, 0.10764], [id, 25, 0.897]] as const))("stage %s pageRows %i: a facet query is a free 402 at header %d", async (id, pageRows, header) => {
    const t = fakeTransport();
    const { out, budget } = await stageCall(id, FACET_Q, pageRows, 50);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].header).toBe(header);
    expect(t.sent[0].header).toBeLessThanOrEqual(1.2 * 0.0299 * pageRows + 1e-12);
    expect(out.result).toMatchObject({ ok: false, httpStatus: 402, isRouteMaxCost: true });
    expect([out.costMicro, budget.spentUsd(), budget.leftUsd(0)]).toEqual([0, 0, 50]);
  });
});

describe("[A1] the stage matrix: the rows sent are priced and capped (never the step's 10-row estimate)", () => {
  const S1_HEADER: Record<number, number> = { 1: 0.03588, 3: 0.10764, 13: 0.46644, 25: 0.897, 50: 1.794, 100: 3.588 };
  const s1 = [...[1, 3, 13, 25, 50, 100].flatMap((rows) => [50, 500].map((money) => [rows, money])), [13, 5], [25, 5], [50, 5]] as Array<[number, number]>;
  it.each(IDS.flatMap((id) => s1.map(([rows, money]) => [id, rows, money] as const)))("S1 normal %s pageRows %i money %i: accepted at the [A1] header, billed 0.0299 x rows", async (id, pageRows, money) => {
    const t = fakeTransport();
    const { out, budget } = await stageCall(id, NORMAL_Q, pageRows, money);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].header).toBe(S1_HEADER[pageRows]);
    expect(Number(t.sent[0].params.size)).toBe(pageRows);
    expect(out.ok).toBe(true);
    expect(out.costMicro).toBe(Math.round(0.0299 * pageRows * 1e6));
    expect(budget.spentUsd()).toBeCloseTo(0.0299 * pageRows, 9);
  });
  it.each(IDS.flatMap((id) => [1, 2, 3, 10, 50, 100].flatMap((rows) => [5, 50, 500].map((money) => [id, rows, money] as const))))("S2 facet %s pageRows %i money %i: a free 402, nothing spent or held", async (id, pageRows, money) => {
    const t = fakeTransport();
    const { out, budget } = await stageCall(id, FACET_Q, pageRows, money);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].header).toBeLessThanOrEqual(1.2 * 0.0299 * pageRows + 1e-12);
    expect(out.result).toMatchObject({ ok: false, httpStatus: 402, isRouteMaxCost: true });
    expect([budget.spentUsd(), budget.leftUsd(0)]).toEqual([0, money]);
  });
  it.each(IDS)("S3 %s pageRows 25 money 50: the client gets the estimate of 25 rows (0.7475) and the cap 0.897", async (id) => {
    const seen: TregCallOptions[] = [];
    await stageCall(id, NORMAL_Q, 25, 50, { call: async (o) => { seen.push(o); return tregResult(recordsOf(25), 0.7475); } });
    expect(seen).toHaveLength(1);
    expect(seen[0].callEstimateUsd).toBeCloseTo(0.7475, 12);
    expect(seen[0].callEstimateUsd).not.toBe(0.299);
    expect(seen[0].requestCapUsd).toBe(0.897);
    expect(seen[0].params).toEqual({ query: NORMAL_Q, size: 25 });
  });
  it("S4 another per-record id on the stage path: the options are main's (the step's estimate, no cap, params not re-sealed); only the 2 ids are capped", async () => {
    const seen: TregCallOptions[] = [];
    const budget = createJobCallBudget({ ceilingUsd: 50, spentUsd: 0 });
    const icyEstimate = callEstimateUsd(unitCost(ep(ICY), catalog)!);
    const step = { ...stageStep(ICY, "x", icyEstimate), facts: { method: ep(ICY).method, scope: ep(ICY).scope, callEstimateUsd: icyEstimate } };
    const params = { query: "x", pagination: { size: 25 } };
    await oneCall({} as any, step, params, stageInput(budget), { call: async (o) => { seen.push(o); return tregResult([], 0.0095); } }, "");
    expect(seen[0]).toEqual({ endpointId: ICY, method: ep(ICY).method, params, userId: USER_ID, jobId: "job1", stepId: "step_0", page: 1, timeoutMs: 12_000, endpointScope: ep(ICY).scope, callBudget: budget, callEstimateUsd: icyEstimate, headerFromBudget: true });
    expect(seen[0].params).toBe(params);
    // DT-20261219-treg-undercharge-sweep: every id whose entry declares a cap is capped on the stage path now; every other id still gets main's options
    const capIds = new Set(SYNC.entries.filter((e) => e.now?.bill?.request_cap_x !== undefined).map((e) => e.id as string));
    expect(capIds.has(ICY)).toBe(false);
    for (const e of catalog.endpoints) expect(cappedCallOf(e.id, { size: 10 }) !== null, e.id).toBe(capIds.has(e.id));
  });
  it.each(IDS)("S5 low money %s: pageRows 50, money 1 → a budget stop, 0 requests, nothing spent (the deliberate change of §2.1)", async (id) => {
    const t = fakeTransport();
    const { out, budget } = await stageCall(id, NORMAL_Q, 50, 1);
    expect(out.result.budgetStopped).toBe(true);
    expect(t.fetchFn).not.toHaveBeenCalled();
    expect(budget.spentUsd()).toBe(0);
  });
});

function card(endpointId: string, revision: number): PricedPlan {
  const rows = 50;
  const stages: PricedStage[] = [{
    key: "co", title_ar: "شركات", endpoint_id: endpointId, parent_key: null, expected_rows: rows, planned_rows: rows, measured_cost_per_row_usd: 0.0299, measured_from_calls: [],
    deliver: true, columns: [], sample_rows: [], measured_by: [],
  }];
  return { summary_ar: "شركات", stages, price: { ...priceMissionByCode([{ rows, costPerRowUsd: 0.0299, deliver: true }]), pricedUnder: revision } };
}

describe("M5/M6 cards", () => {
  it.each(IDS)("M5 %s: an unapproved card priced under revision 8 or 7 → plan_changed with 0 money calls; the re-quote is the same price", async (id) => {
    for (const rev of [7, 8]) {
      const old = card(id, rev);
      expect(planNeedsRequote(old, catalog), String(rev)).toBe(true);
      const { client, calls, ledger } = fakeMoneyClient();
      expect(await approveMission(client, { plan: old, id: "msn_facet", user_id: "user_test" }), String(rev)).toMatchObject({ ok: false, code: "plan_changed" });
      expect(calls, String(rev)).toEqual([]);
      expect(ledger.map((row) => row.type), String(rev)).toEqual(["topup"]);
      const again = repriceStoredPlan(old);
      expect(again.pricedUnder).toBe(20); // DT-20270101-PRICE-REV20 CHANGED: revision 20, +15 entries (stamp and count only for this assertion). Earlier: DT-20261230-TREG-DRIFT CHANGED: revision 19, +21 entries (stamp and count only for this assertion); earlier: DT-20261229-PRICE-REV18 CHANGED (D-0982): revision 18, +25 entries (stamp and count only for this assertion); OPS-TREG-price-rev17 (D-0838): revision 17 (stamp only for this assertion); // OPS-TREG-price-rev16 (D-0810): revision 16 (4 price_sync entries sinceRev 16 + 3 limadata declared corrections sinceRev 16; stamp only for this assertion); // OPS-TREG-price-rev15 (D-0796): revision 15 (22 DFS per_result entries rewritten to a per-record price with a call fee, sinceRev 15; stamp only for this assertion); // OPS-TREG-price-rev14 (PART 2, D-0788): revision 14 (Akta cap-only, DFS serp organic 0.004, 3 leadsforge ids priced; DFS + leadsforge sinceRev 14, stamp only for this assertion); OPS-TREG-price-rev13 (A1, D-0781): revision 13 (7 Findymail finder rows, sinceRev 13; the employees price moved by the declared correction, sinceRev 13); OPS-TREG-price-rev12: revision 12 (13 TREG price rises, 2 hold ids, 2 SpyFu row maxima, all sinceRev 12); OPS-TREG-cloro-reprice: revision 11 (5 Cloro prices lose TREG's sync surcharge, sinceRev 11); DT-20261219-treg-undercharge-sweep: revision 10
      expect([again.unitPricePoints, again.maxChargePoints, again.reservePoints]).toEqual([old.price.unitPricePoints, old.price.maxChargePoints, old.price.reservePoints]);
    }
    expect(planNeedsRequote(card(id, 9), catalog)).toBe(false);
  });
  it.each(IDS)("M6 %s: an approved revision-8 card keeps its price; no funded contract, so delivery is unfunded and capped like any card", async (id) => {
    expect(getValidatedAdditions().byId.get(id)).toBeUndefined();
    const approved = card(id, 8);
    const before = JSON.stringify(approved);
    const normal = rig(50);
    expect((await normal.gateway.tregCall({ endpoint_id: id, params: { query: NORMAL_Q, size: 25 } })).ok).toBe(true);
    expect(headerOf(normal)).toBeLessThanOrEqual(0.897);
    expect(normal.budget.spentUsd()).toBeCloseTo(0.7475, 9);
    const facet = rig(50);
    expect(await facet.gateway.tregCall({ endpoint_id: id, params: { query: FACET_Q, size: 25 } })).toMatchObject({ ok: false, failed: true, http_status: 402 });
    ledgersAtStart(facet, 50);
    fakeTransport();
    expect((await stageCall(id, NORMAL_Q, 25, 50)).out).toMatchObject({ ok: true, costMicro: 747_500 });
    const f = await stageCall(id, FACET_Q, 25, 50);
    expect([f.out.ok, f.out.costMicro, f.budget.spentUsd()]).toEqual([false, 0, 0]);
    expect(JSON.stringify(approved)).toBe(before);
    expect(approved.price.pricedUnder).toBe(8);
  });
});

describe("M7 the validator", () => {
  const baseline = loadTregPriceBaseline();
  const withEntry = (edit: (e: Record<string, any>) => void) => { const copy = structuredClone(SYNC); edit(copy.entries.find((e) => e.id === CO)!); return copy; };
  const check = (data: unknown) => () => validatePriceSyncFile(data, baseline, PINNED_PRICE_IDS);
  it("refuses 0.99, 3.01, a string, NaN, 1.234 and 1.005", () => {
    for (const v of [0.99, 3.01, "1.2", Number.NaN, 1.234, 1.005]) expect(check(withEntry((e) => { e.now.bill.request_cap_x = v; })), String(v)).toThrow(`invalid bill request cap for ${CO}`);
  });
  it("accepts 1, 1.1, 1.15, 1.2, 2.01 and 3, and every two-decimal value from 1.00 to 3.00", () => {
    for (const v of [1, 1.1, 1.15, 1.2, 2.01, 3]) expect(check(withEntry((e) => { e.now.bill.request_cap_x = v; })), String(v)).not.toThrow();
    let valid = 0;
    for (let i = 100; i <= 300; i++) { expect(check(withEntry((e) => { e.now.bill.request_cap_x = i / 100; })), String(i / 100)).not.toThrow(); valid++; }
    expect(valid).toBe(201);
  });
  // DT-20261219-treg-undercharge-sweep C1: a cap with no rows is allowed now (the call's estimate reads the gateway's default page of 10 rows); rows that are neither sent nor counted are still refused
  it("refuses a cap on rows that are neither sealed nor counted (rows.send absent); accepts a cap with no rows or on a counted list", () => {
    expect(check(withEntry((e) => { e.now.bill = { request_cap_x: 1.2 }; }))).not.toThrow();
    expect(check(withEntry((e) => { delete e.now.bill.rows.send; }))).toThrow(`invalid bill request cap for ${CO}`);
    expect(check(withEntry((e) => { e.now.bill.rows = { path: "size", default: null, max: 100, count: "items" }; }))).not.toThrow();
    expect(check(withEntry((e) => { e.now.bill.rows = { path: "size", default: 10, max: 100, count: "items" }; }))).toThrow(/invalid price sync/);
  });
});

describe("[A1] the breaker: a price-cap 402 is not a source failure", () => {
  const SIBLINGS = [CO, PEOPLE, "diffbot.companies.enrich"];
  const opts = (cb: EndpointCircuitBreaker, query = FACET_Q): TregCallOptions => ({ endpointId: CO, method: "GET", params: { query, size: 10 }, userId: "u", jobId: "j", stepId: "s", page: 1, routeMaxCostUsd: 0.3588, singleAttempt: true, circuitBreaker: cb });
  it("C6 a route_max_cost 402 leaves every diffbot id closed and writes no alert (client, gateway, stage call)", async () => {
    fakeTransport();
    const cb = new EndpointCircuitBreaker();
    const res = await executeTregCall(opts(cb));
    expect(res).toMatchObject({ httpStatus: 402, isRouteMaxCost: true, costMicro: 0 });
    for (const id of SIBLINGS) { expect(cb.getState(id), id).toBe("closed"); expect(cb.isAvailable(id), id).toBe(true); }
    expect(cb.getAlertLogs()).toEqual([]);
    const shared = new EndpointCircuitBreaker();
    setCircuitBreaker(shared);
    const g = rig(50, "execution", catalog, true);
    expect(await g.gateway.tregCall({ endpoint_id: CO, params: { query: FACET_Q, size: 10 } })).toMatchObject({ ok: false, failed: true, http_status: 402 });
    await stageCall(CO, FACET_Q, 10, 50);
    for (const id of SIBLINGS) expect(shared.getState(id), id).toBe("closed");
    expect(shared.getAlertLogs()).toEqual([]);
  });
  it("C6 counter: a credit 402 (not route_max_cost) trips the provider as on main, with exactly 1 credit_exhaustion alert", async () => {
    fakeTransport("credit");
    const cb = new EndpointCircuitBreaker();
    const res = await executeTregCall(opts(cb, NORMAL_Q));
    expect(res).toMatchObject({ httpStatus: 402, isRouteMaxCost: false });
    for (const id of SIBLINGS) expect(cb.getState(id), id).toBe("open");
    expect(cb.getAlertLogs().map((a) => a.type)).toEqual(["credit_exhaustion"]);
  });
  it("C6b 3 route_max_cost 402s in a row stay closed", async () => {
    fakeTransport();
    const cb = new EndpointCircuitBreaker();
    for (let i = 0; i < 3; i++) expect(await executeTregCall({ ...opts(cb), stepId: `s${i}` })).toMatchObject({ isRouteMaxCost: true });
    expect(cb.getState(CO)).toBe("closed");
    expect(cb.getAlertLogs()).toEqual([]);
  });
});

/** DT-20261219-treg-undercharge-sweep: these counter-cases compare main before this change (revision 8) with main after it (revision 9, tests/fixtures/treg-price-sync-rev9.json); revision 10 is tested in tests/dt-20261219-treg-undercharge-sweep.test.ts. */
const REV9_TEXT = readFileSync(REV9_SYNC_FILE, "utf8");
const REV9 = rev9Catalog();
/** origin/main's price-sync bytes, rebuilt from the revision-9 file (the cap removed, the stamp back to revision 7 / file revision 8) and proved by its sha256. */
const OLD_TEXT = REV9_TEXT
  .replaceAll(`          },\n          "request_cap_x": 1.2\n        }`, `          }\n        }`)
  .replaceAll(`"since": "2026-12-19",\n      "sinceRev": 9`, `"since": "2026-12-18",\n      "sinceRev": 7`)
  .replace(`"revision": 9,`, `"revision": 8,`);
const oldCatalog = (): TregCatalog => rev9Catalog(OLD_TEXT);
const syncedOf = (text: string): SyncedPriceSince[] => (JSON.parse(text).entries as Array<{ id: string; sinceRev?: number; was: { usd: number | null } }>).filter((e) => typeof e.sinceRev === "number").map((e) => ({ id: e.id, sinceRev: e.sinceRev!, wasUsd: e.was.usd }));

describe("counter-cases: nothing else moves", () => {
  const OLD = oldCatalog();
  it("C1 the old bytes are origin/main's; every other id has the same cost, estimate and declared cap and no bill cap; priceChangedSince moves only the 2 ids (to 9)", () => {
    expect(sha(OLD_TEXT)).toBe("159d323b0aca01bdc004801c0ce9849b2ce4cacc707d8b7a51e1256a34cbd3fa");
    expect(OLD.endpoints.length).toBe(REV9.endpoints.length);
    let others = 0;
    for (const e of REV9.endpoints) {
      const was = OLD.byId.get(e.id)!;
      if (IDS.includes(e.id)) { expect(billRequestCapUsd(was, 0.299)).toBeNull(); expect(billRequestCapUsd(e, 0.299)).toBe(0.3588); continue; }
      others++;
      expect(e.cost, e.id).toEqual(was.cost);
      expect(billRequestCapUsd(e, 1), e.id).toBeNull();
      expect(declaredRequestCapUsd(e), e.id).toBe(declaredRequestCapUsd(was));
      const uc = unitCost(e, REV9); const ucWas = unitCost(was, OLD);
      expect(uc, e.id).toEqual(ucWas);
      if (uc && ucWas) expect(callEstimateUsd(uc), e.id).toBe(callEstimateUsd(ucWas));
    }
    expect(others).toBe(REV9.endpoints.length - 2);
    const now = priceChangedSince(REV9, DECLARED_PRICE_CORRECTIONS, syncedOf(REV9_TEXT));
    const was = priceChangedSince(OLD, DECLARED_PRICE_CORRECTIONS, syncedOf(OLD_TEXT));
    const moved = [...new Set([...now.keys(), ...was.keys()])].filter((id) => now.get(id) !== was.get(id)).sort();
    expect(moved).toEqual(IDS);
    for (const id of IDS) expect([was.get(id), now.get(id)]).toEqual([7, 9]);
  });
  it("C2 callMoneyCapUsd is main's; a non-capped id's gateway header at money 500 is main's (icypeas 0.19)", async () => {
    expect([0, 0.001, 0.0025, 0.299, 1, 10].map(callMoneyCapUsd)).toEqual([0.05, 0.05, 0.05, 5.9799999999999995, 20, 200]);
    const r = rig(500);
    await r.gateway.tregCall({ endpoint_id: ICY, params: { query: "x" } });
    expect(headerOf(r)).toBe(0.19);
  });
  it("C3 the /services change list: 0 pagePrice rows change", () => {
    const rowsOf = (c: TregCatalog) => new Map(buildLiveServicesCatalog(c).sectors.flatMap((s) => s.platforms.flatMap((p) => p.services.map((x) => [`${p.slug}|${x.nameAr}`, JSON.stringify(x.pagePrice ?? null)] as const))));
    const before = rowsOf(OLD); const after = rowsOf(REV9);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    const changed = [...after].filter(([k, v]) => before.get(k) !== v).map(([k]) => k);
    expect(changed).toEqual([]);
    expect(after.size).toBeGreaterThan(1000);
  });
  it("C4 the diffbot enrich entries are byte-identical and carry no cap", () => {
    for (const e of SYNC.entries.filter((x) => x.id.startsWith("diffbot.") && x.id.endsWith(".enrich"))) {
      const was = (JSON.parse(OLD_TEXT).entries as Array<Record<string, any>>).find((x) => x.id === e.id);
      expect(e, e.id).toEqual(was);
      expect(billRequestCapUsd(ep(e.id), 1), e.id).toBeNull();
    }
  });
  it("C5 a hold above the cap wins: the header is never below TREG's hold", async () => {
    const copy = structuredClone(SYNC);
    copy.entries.find((e) => e.id === CO)!.now.hold_usd = 0.5;
    const dir = mkdtempSync(path.join(tmpdir(), "facet-cap-hold-"));
    writeFileSync(path.join(dir, "price_sync.json"), JSON.stringify(copy));
    const held = loadTregCatalog({ syncFile: path.join(dir, "price_sync.json") });
    const r = rig(50, "execution", held);
    await r.gateway.tregCall({ endpoint_id: CO, params: { query: NORMAL_Q, size: 10 } });
    expect(headerOf(r)).toBeGreaterThanOrEqual(0.5);
    expect(callMoney(50, 0.1, 4, { perRequestCapUsd: 0.12, holdUsd: 0.5 })!.perRequestUsd).toBeGreaterThanOrEqual(0.5);
  });
  // DT-20261219-treg-undercharge-sweep C6: adminLookup now sends a capped id's header from the call bound, so capped ids may be offered at revision 10 (tested in tests/dt-20261219-treg-undercharge-sweep.test.ts); on main's revision 9 the rule held
  it("C9 adminLookup never offered an id that declares a request cap at revision 9 (it passed a unit price as the estimate)", () => {
    for (const kind of ["phone", "email", "social_url"] as LookupKind[]) for (const c of lookupCandidates(kind, REV9)) expect(REV9.byId.get(c.id)!.cost?.bill?.request_cap_x, c.id).toBeUndefined();
  });
});

