import { afterEach, describe, expect, it, vi } from "vitest";
import { createGateway, RAW_PATH, type GatewayCallResult } from "../agent/src/gateway";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { callTregWithAsync } from "../agent/src/asyncTreg";
import { runEngine } from "../agent/src/engine/run";
import { createSourceGateway, stageScopeOf } from "../agent/src/engine/sourceGateway";
import { ItemStore } from "../agent/src/items/itemStore";
import { acceptOf } from "../agent/src/llmPlanner/run";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { applyEndpointMetadataOverlay, loadTregCatalog, type TregCatalog } from "../src/lib/treg/catalog";
import { jobConfigOf, jobMaxTotalMsOf, JOB_MAX_TOTAL_S } from "../src/lib/treg/asyncJobs";
import { EndpointCircuitBreaker, getCircuitBreaker, setCircuitBreaker } from "../src/lib/treg/circuitBreaker";
import type { TregCallOptions, TregCallResult } from "../src/functions/shared/tregClient";
import type { PricedPlan, PricedStage } from "../src/lib/agentMission/plan";
import overlay from "../data/treg/endpoint_metadata_overlay.json";
import { fakeRecorder, NOT_ADMIN, USER_ID } from "./helpers/agentHarness";

/**
 * O-GH-LIST (PLAN r2 §6 + G1 r2 N1-N4): the Fiber GitHub -> LinkedIn job, end to end on fakes ($0, no network). The REAL gateway, journal, engine, asyncTreg breaker path and loaded
 * catalog (the overlay's async_config); a fake Fiber that follows the documented contract (PLAN §6): the trigger answers ONLY {output:{githubAgentRunId}} plus a charge header of
 * 5 credits (= $0.10) per person sent; the poll answers that run only (unknown id -> 404), STARTED until the job is done, then DONE pages of `pageSize` (1-100, default 10) with
 * hasMore/nextCursor; one listed person in ten is a miss (no row). A virtual job clock: no test waits the real poll interval.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const catalog = loadTregCatalog();
const TRIGGER = "fiber-ai.people.github.to_linkedin.trigger";
const POLL = "fiber-ai.people.github.to_linkedin.poll";
const CRAWL = "crawl4ai.web.crawl";
const CRAWL_POLL = "crawl4ai.web.crawl.status";
const PERSON_USD = 0.1;
const CLIENT = { from: () => ({ insert: async () => ({ error: null }), update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ gte: () => ({ lt: async () => ({ data: [], error: null }) }) }) }) }) };
const people = (n: number, tag = "u") => Array.from({ length: n }, (_, i) => ({ githubUsername: `${tag}${i}` }));
const fiberParams = (n: number, tag = "u") => ({ people: people(n, tag), outputType: "linkedin" });
/** person i is a miss when i % 10 === 4 (one in ten: 300 -> 270, 5 -> 4, 2 -> 2) */
const isMiss = (i: number) => i % 10 === 4;

interface FiberOpts {
  /** ms after the trigger when the job is DONE (default: 1 ms, the first poll sees DONE); Infinity = never */
  doneAfterMs?: number;
  submit?: "ok" | 402 | 500 | "no_id";
  /** the job ends FAILED instead of DONE */
  jobFails?: boolean;
  /** a DONE page with this cursor answers 400 */
  failCursor?: string;
}

function fakeFiber(o: FiberOpts = {}) {
  let t = 1_900_000_000_000;
  const clock = { now: () => t, sleep: async (ms: number) => { t += Math.max(ms, 1); } };
  const runs = new Map<string, { people: Array<{ githubUsername: string }>; at: number }>();
  const sent: TregCallOptions[] = [];
  const res = (data: unknown, costMicro: number, http = 200): TregCallResult => ({ ok: http === 200, httpStatus: http, tregCallId: `t${sent.length}`, costMicro, latencyMs: 1, data, isRouteMaxCost: http === 402, isPlatformBalanceLow: false, ...(http === 200 ? {} : { error: `http_${http}` }) });
  const call = vi.fn(async (w: TregCallOptions): Promise<TregCallResult> => {
    sent.push(w);
    t += 10;
    const p = (w.params ?? {}) as Record<string, unknown>;
    if (w.endpointId === TRIGGER) {
      const list = (p.people ?? []) as Array<{ githubUsername: string }>;
      if (o.submit === 402 || o.submit === 500) return res(null, 0, o.submit);
      const id = `run-${runs.size + 1}`;
      runs.set(id, { people: list, at: t });
      return res(o.submit === "no_id" ? { output: { accepted: true } } : { output: { githubAgentRunId: id } }, Math.round(list.length * PERSON_USD * 1e6));
    }
    if (w.endpointId !== POLL) throw new Error(`unexpected endpoint ${w.endpointId}`);
    const run = runs.get(String(p.githubAgentRunId));
    if (!run) return res({ error: "run not found" }, 0, 404);
    const size = p.pageSize === undefined ? 10 : Number(p.pageSize);
    if (!Number.isInteger(size) || size < 1 || size > 100) return res({ error: "pageSize" }, 0, 400);
    if (t - run.at < (o.doneAfterMs ?? 1)) return res({ output: { status: "STARTED" } }, 0);
    if (o.jobFails) return res({ output: { status: "FAILED" } }, 0);
    const cursor = p.cursor === undefined ? "0" : String(p.cursor);
    if (o.failCursor !== undefined && cursor === o.failCursor) return res({ error: "bad page" }, 0, 400);
    const rows = run.people.flatMap((x, i) => (isMiss(i) ? [] : [{ id: x.githubUsername, github: x.githubUsername, linkedin: `https://linkedin.com/in/${x.githubUsername}` }]));
    const from = Number(cursor);
    const data = rows.slice(from, from + size);
    const hasMore = from + size < rows.length;
    return res({ output: { status: "DONE", data, hasMore, nextCursor: hasMore ? String(from + size) : null } }, 0);
  });
  return { call, clock, sent, triggers: () => sent.filter((w) => w.endpointId === TRIGGER), polls: () => sent.filter((w) => w.endpointId === POLL), advance: (ms: number) => { t += ms; } };
}
type Fiber = ReturnType<typeof fakeFiber>;
type Store = ReturnType<typeof createMemoryStore>;

function world(f: Fiber, o: { store?: Store; missionId?: string; phase?: "planning" | "execution"; counter?: { seq: number }; spendGate?: unknown } = {}) {
  const store = o.store ?? createMemoryStore();
  const missionId = o.missionId ?? "msn_ghl";
  const phase = o.phase ?? "execution";
  if (!store.missions.has(missionId)) store.missions.set(missionId, newMission({ id: missionId, user_id: USER_ID, request_text: "x", status: phase === "planning" ? "planning" : "executing", job_id: "job_ghl" }));
  const rec = fakeRecorder({ dailyCapUsd: 500 });
  const reserve = vi.spyOn(rec.recorder, "reserve");
  const budget = createJobCallBudget({ ceilingUsd: 100, spentUsd: 0 });
  const counter = o.counter ?? { seq: 0 };
  const gateway = createGateway({
    store, client: CLIENT, missionId, userId: USER_ID, jobId: phase === "execution" ? "job_ghl" : null, phase, access: NOT_ADMIN, catalog, budget, recorder: rec.recorder, commit: rec.commit,
    call: f.call, defaultPurpose: "test", counter, jobClock: f.clock, ...(o.spendGate ? { spendGate: o.spendGate } : {}),
  } as Parameters<typeof createGateway>[0]);
  const run = (params: Record<string, unknown>, endpoint_id = TRIGGER) => gateway.tregCall({ endpoint_id, params });
  return { store, missionId, rec, reserve, budget, gateway, counter, run };
}
const committed = (w: ReturnType<typeof world>) => w.rec.rows.map((r) => r.committedUsd);
const journalFiles = async (store: Store, missionId = "msn_ghl") => [...(await store.listFiles(missionId, "job-journal/planning")), ...(await store.listFiles(missionId, "job-journal/execution"))].map((f) => f.name).sort();
function logSpy() {
  const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const tagged = (tag: string) => spy.mock.calls.map((a) => String(a[0])).filter((l) => l.includes(`"tag":"${tag}"`)).map((l) => JSON.parse(l) as Record<string, unknown>);
  return { spy, tagged };
}
afterEach(() => { vi.restoreAllMocks(); setCircuitBreaker(null); });

/** a store whose create-only writes fail for paths ending in `suffix` (`times` times; Infinity = always); `mode` reject = throws, created_false = answers created:false */
function failingWrites(suffix: string, mode: "reject" | "created_false", times = Number.POSITIVE_INFINITY) {
  const store = createMemoryStore();
  const real = store.putNewStrict.bind(store);
  let left = times;
  const attempts: string[] = [];
  store.putNewStrict = (async (missionId: string, path: string, content: string, type: string) => {
    if (path.endsWith(suffix)) {
      attempts.push(path);
      if (left > 0) { left -= 1; if (mode === "reject") throw new Error("disk full"); return { created: false }; }
    }
    return real(missionId, path, content, type);
  }) as typeof store.putNewStrict;
  return { store, attempts };
}

/** a one-stage engine plan over the fiber trigger (the engine reads the gateway's saved rows with an identity map) */
function fiberPlan(n: number, key = "people"): PricedPlan {
  const stage = {
    key, title_ar: "حسابات لينكدإن", endpoint_id: TRIGGER, expected_rows: n, planned_rows: n, parent_key: null, deliver: true,
    columns: [{ key: "linkedin", title_ar: "لينكدإن" }], sample_rows: [], measured_by: [], measured_from_calls: [], measured_cost_per_row_usd: PERSON_USD,
    engine: { endpoint_id: TRIGGER, params: fiberParams(n), cursor_param: null, map_code: "return inputs.page", map_file_id: "page", parent_binding: null },
  } as unknown as PricedStage;
  return { summary_ar: "حسابات", stages: [stage], price: { deliveredRows: n, unitPricePoints: 10, reservePoints: 10 * n + 10, maxChargePoints: 10 * n, totalCostUsd: n * PERSON_USD, costPerFinalRowUsd: PERSON_USD, overCap: false } } as unknown as PricedPlan;
}
const ident = async (_code: string, inputs: Record<string, unknown>) => ({ ok: true as const, resultJson: JSON.stringify(Object.values(inputs)[0] ?? []), logs: [] });
async function engineRun(w: ReturnType<typeof world>, plan: PricedPlan, f: Fiber, viaSources = false) {
  const items = await ItemStore.open(w.store, w.missionId);
  const gatewayCalls: GatewayCallResult[] = [];
  const gateway = { ...w.gateway, tregCall: async (input: Parameters<typeof w.gateway.tregCall>[0]) => { const r = await w.gateway.tregCall(input); gatewayCalls.push(r); return r; } } as typeof w.gateway;
  const sources = viaSources ? createSourceGateway({ gateway, scope: stageScopeOf(plan), budget: w.budget, catalog, store: w.store, missionId: w.missionId }) : undefined;
  const outcome = await runEngine({ items, store: w.store, plan, missionId: w.missionId, gateway, sandbox: ident, addEvent: async () => undefined, deadlineMs: Number.MAX_SAFE_INTEGER, now: f.clock.now, sleep: async () => undefined, ...(sources ? { sources } : {}) });
  return { outcome, items, gatewayCalls };
}

describe("the data: the overlay's job config on the loaded catalog", () => {
  it("the trigger is a valid charge_at_submit job with pages, its poll is POST and free; max_total is capped at JOB_MAX_TOTAL_S", () => {
    const cfg = jobConfigOf(catalog.byId.get(TRIGGER)!)!;
    expect(cfg).toMatchObject({ job_only: true, charge_at_submit: true, poll: { endpoint: POLL }, page: { size_param: "pageSize", size: 100, cursor_param: "cursor" } });
    expect(jobMaxTotalMsOf(cfg)).toBe(1_800_000);
    expect(jobMaxTotalMsOf({ ...cfg, max_total: 99_999 })).toBe(JOB_MAX_TOTAL_S * 1000);
    expect(catalog.byId.get(POLL)).toMatchObject({ method: "POST" });
  });
});

describe("F1.1 paging on the same run id", () => {
  it("R5-300 (kills MJ1): ONE trigger with 300 persons; every poll carries run-1 and pageSize 100; 3 pages on the cursor chain; 270 rows; the charge is the trigger's header", async () => {
    const f = fakeFiber();
    const w = world(f);
    const r = await w.run(fiberParams(300));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(f.triggers()).toHaveLength(1);
    expect((f.triggers()[0].params as { people: unknown[] }).people).toHaveLength(300);
    expect(f.polls().every((p) => (p.params as Record<string, unknown>).githubAgentRunId === "run-1" && (p.params as Record<string, unknown>).pageSize === 100)).toBe(true);
    expect(f.polls().map((p) => (p.params as Record<string, unknown>).cursor ?? null)).toEqual([null, "100", "200"]);
    expect(f.polls().every((p) => p.method === "POST" && p.routeMaxCostUsd === 0)).toBe(true);
    const rows = JSON.parse((await w.store.getFile(w.missionId, RAW_PATH((r as { call_id: string }).call_id)))!) as Array<{ id: string }>;
    expect(rows).toHaveLength(270);
    expect(new Set(rows.map((x) => x.id)).size).toBe(270);
    expect((r as { charge_usd?: number }).charge_usd).toBeCloseTo(30, 9);
    expect(committed(w)).toEqual([30]);
  });

  it("R5-5 and R5-2: one trigger each, 4 and 2 rows (one miss in five), charge = the trigger's header", async () => {
    for (const [n, rows] of [[5, 4], [2, 2]] as const) {
      const f = fakeFiber();
      const w = world(f);
      const r = await w.run(fiberParams(n));
      expect(r.ok).toBe(true);
      expect(f.triggers()).toHaveLength(1);
      expect((r as { rows_in_page?: number }).rows_in_page).toBe(rows);
      expect(committed(w)[0]).toBeCloseTo(n * PERSON_USD, 9);
    }
  });

  it("R5-FAIL-PAGE: DONE, page 2 answers 400: page 1's rows delivered (partial), one treg_job_partial line, charge = the trigger's header", async () => {
    const logs = logSpy();
    const f = fakeFiber({ failCursor: "100" });
    const w = world(f);
    const r = await w.run(fiberParams(300));
    expect(r.ok).toBe(true);
    expect((r as { rows_in_page?: number }).rows_in_page).toBe(100);
    expect(logs.tagged("treg_job_partial")).toEqual([{ tag: "treg_job_partial", endpointId: TRIGGER, pages: 1, rows: 100 }]);
    expect(f.triggers()).toHaveLength(1);
    expect(committed(w)[0]).toBeCloseTo(30, 9);
  });
});

describe("F1.2 failures after (and before) the submit", () => {
  it.each([402, 500] as const)("R5-FAIL-SUBMIT %s: nothing comes back, nothing is booked beyond the answer, one trigger; the stage ends without a second trigger", async (status) => {
    const f = fakeFiber({ submit: status });
    const w = world(f);
    const { outcome, gatewayCalls } = await engineRun(w, fiberPlan(5), f);
    expect(outcome.stops.people).toBe("failed");
    expect(f.triggers()).toHaveLength(1);
    expect(f.polls()).toHaveLength(0);
    expect(gatewayCalls[0]).toMatchObject({ ok: false, failed: true, http_status: status });
    // a failed submit has no job file: any retry (the engine's, or a later call) is refused before send (an intent alone = a job that may be running)
    expect(gatewayCalls.slice(1).every((c) => "refused" in c && c.refused === "job_in_flight")).toBe(true);
    expect(await w.run(fiberParams(5))).toMatchObject({ ok: false, refused: "job_in_flight" });
    expect(f.triggers()).toHaveLength(1);
    expect(w.budget.spentUsd()).toBe(0);
  });

  it("R5-FAIL-JOB: the poll answers FAILED: 0 rows, final, booked = the trigger's header (charge_at_submit)", async () => {
    const f = fakeFiber({ jobFails: true });
    const w = world(f);
    const r = await w.run(fiberParams(5));
    expect(r).toMatchObject({ ok: false, failed: true, final: true });
    expect(r).not.toHaveProperty("resumable");
    expect(committed(w)[0]).toBeCloseTo(0.5, 9);
    expect(f.triggers()).toHaveLength(1);
  });

  it("R5-NO-ID (kills MJ9): the trigger answers ok with no run id: final, the stage ends after ONE gateway call; a later call of the same params is refused job_in_flight with nothing sent", async () => {
    const f = fakeFiber({ submit: "no_id" });
    const w = world(f);
    const { outcome, gatewayCalls } = await engineRun(w, fiberPlan(5), f);
    expect(outcome.stops.people).toBe("failed");
    expect(gatewayCalls).toHaveLength(1);
    expect(gatewayCalls[0]).toMatchObject({ ok: false, failed: true, final: true });
    const again = await w.run(fiberParams(5));
    expect(again).toMatchObject({ ok: false, refused: "job_in_flight" });
    expect(f.triggers()).toHaveLength(1);
  });

  it("R5-INTENT-FAIL / G1 r2 N3: the intent write fails (throws, or is not created): 0 triggers, refused job_in_flight, the hold is released (booked 0), the STAGE ends failed and the run is not aborted; an alert line", async () => {
    for (const mode of ["reject", "created_false"] as const) {
      const logs = logSpy();
      const { store } = failingWrites(".intent.json", mode);
      const f = fakeFiber();
      const w = world(f, { store });
      const { outcome, gatewayCalls } = await engineRun(w, fiberPlan(5), f);
      expect(f.sent).toHaveLength(0);
      expect(gatewayCalls[0]).toMatchObject({ ok: false, refused: "job_in_flight" });
      expect(outcome.stops.people).toBe("failed");
      expect(outcome.aborted).toBeNull();
      expect(w.rec.rows.every((r) => r.committedUsd === 0)).toBe(true);
      expect(w.budget.spentUsd()).toBe(0);
      expect(logs.tagged("treg_job_journal_failed").map((l) => l.file)).toEqual(["intent"]);
      logs.spy.mockRestore();
    }
  });

  it("R5-JOURNAL-FAIL (G1 r2 N4/T1): the job-file write fails twice (retried once, then an alert): the timed-out call is final, not resumable; the stage ends; exactly 1 trigger", async () => {
    const logs = logSpy();
    const { store, attempts } = failingWrites(".job.json", "reject");
    const f = fakeFiber({ doneAfterMs: Number.POSITIVE_INFINITY });
    const w = world(f, { store });
    const { outcome, gatewayCalls } = await engineRun(w, fiberPlan(5), f);
    expect(attempts).toHaveLength(2);
    expect(logs.tagged("treg_job_journal_failed").map((l) => l.file)).toEqual(["job"]);
    expect(gatewayCalls).toHaveLength(1);
    expect(gatewayCalls[0]).toMatchObject({ ok: false, failed: true, final: true });
    expect(gatewayCalls[0]).not.toHaveProperty("resumable");
    expect(outcome.stops.people).toBe("failed");
    expect(f.triggers()).toHaveLength(1);
    expect(committed(w)[0]).toBeCloseTo(0.5, 9);
  });

  it("G1 r2 N4/T1: a job-file write that fails ONCE is retried and the job stays resumable (no alert)", async () => {
    const logs = logSpy();
    const { store, attempts } = failingWrites(".job.json", "reject", 1);
    const f = fakeFiber({ doneAfterMs: 200_000 });
    const w = world(f, { store });
    const first = await w.run(fiberParams(5));
    expect(attempts).toHaveLength(2);
    expect(first).toMatchObject({ ok: false, resumable: true });
    expect(logs.tagged("treg_job_journal_failed")).toHaveLength(0);
    expect((await w.run(fiberParams(5))).ok).toBe(true);
    expect(f.triggers()).toHaveLength(1);
  });
});

describe("F1.2 resume: a timed-out job is read again for $0, never submitted twice", () => {
  it.each(["off", "on"] as const)("R5-RESUME spend gate %s (kills MJ2, MJ3, MJ4): call 1 resumable and books the header; call 2 sends no trigger, reserves 0, polls with max cost 0, books 0, delivers", async (gate) => {
    const gateReserve = vi.fn(async (_req: { boundUsd: number }) => ({ ok: true as const, reservationId: `r${gateReserve.mock.calls.length}` }));
    const spendGate = gate === "on" ? { gate: { reserve: gateReserve, settle: async () => ({ ok: true, state: "settled", countedUsd: 0, overrunUsd: 0, replay: false }), stop: async () => undefined }, mode: "enforce" } : undefined;
    const f = fakeFiber({ doneAfterMs: 200_000 });
    const w = world(f, { spendGate });
    const first = await w.run(fiberParams(5));
    expect(first).toMatchObject({ ok: false, failed: true, resumable: true, http_status: 504 });
    expect(committed(w)).toHaveLength(1);
    expect(committed(w)[0]).toBeCloseTo(0.5, 9);
    const pollsBefore = f.polls().length;
    w.reserve.mockClear();
    const gateCallsBefore = gateReserve.mock.calls.length;
    const second = await w.run(fiberParams(5));
    expect(second.ok, JSON.stringify(second)).toBe(true);
    expect((second as { rows_in_page?: number }).rows_in_page).toBe(4);
    expect(f.triggers()).toHaveLength(1);
    expect(w.reserve.mock.calls.map((c) => c[0].estimatedUsd)).toEqual([0]);
    expect(f.polls().slice(pollsBefore).length).toBeGreaterThan(0);
    expect(f.polls().slice(pollsBefore).every((p) => p.routeMaxCostUsd === 0 && (p.params as Record<string, unknown>).githubAgentRunId === "run-1")).toBe(true);
    expect(committed(w)).toHaveLength(2);
    expect(committed(w)[1]).toBe(0);
    expect((second as { charge_usd?: number }).charge_usd).toBe(0);
    if (gate === "on") expect(gateReserve.mock.calls.slice(gateCallsBefore).map((c) => c[0].boundUsd)).toEqual([0.000001]);
  });

  it("R5-RESTART: the worker is thrown away after call 1 (new gateway, same store, the call counter continues): still ONE trigger in total", async () => {
    const f = fakeFiber({ doneAfterMs: 200_000 });
    const store = createMemoryStore();
    const a = world(f, { store });
    expect(await a.run(fiberParams(5))).toMatchObject({ resumable: true });
    const b = world(f, { store, counter: { seq: a.counter.seq } });
    const r = await b.run(fiberParams(5));
    expect(r.ok).toBe(true);
    expect(f.triggers()).toHaveLength(1);
    expect(committed(b)).toEqual([0]);
  });

  it("R5-PLAN-RESUME (G1 r2 N2): the planning sample of 3 times out; the next planning call of the same sample resumes (not refused repeat_sample), no second trigger; execution uses its own journal", async () => {
    const f = fakeFiber({ doneAfterMs: 200_000 });
    const store = createMemoryStore();
    const plan = world(f, { store, phase: "planning" });
    expect(await plan.run(fiberParams(3))).toMatchObject({ ok: false, resumable: true });
    const again = await plan.run(fiberParams(3));
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(f.triggers()).toHaveLength(1);
    const files = await journalFiles(store);
    expect(files.every((p) => p.startsWith("job-journal/planning/"))).toBe(true);
    expect(files).toHaveLength(2);
    const exec = world(f, { store, phase: "execution", counter: plan.counter });
    store.missions.get("msn_ghl")!.status = "executing";
    expect(await exec.run(fiberParams(3))).toMatchObject({ ok: false, resumable: true });
    expect(f.triggers()).toHaveLength(2);
    expect((await journalFiles(store)).filter((p) => p.startsWith("job-journal/execution/"))).toHaveLength(2);
  });

  it("G1 r2 N2 (the exemption bites): after two planning samples with rows, reading the first job again is a resume (no trigger, $0), not refused repeat_sample; a NEW sample is still refused", async () => {
    const f = fakeFiber();
    const w = world(f, { phase: "planning" });
    expect((await w.run(fiberParams(3, "a"))).ok).toBe(true);
    expect((await w.run(fiberParams(3, "b"))).ok).toBe(true);
    const again = await w.run(fiberParams(3, "a"));
    expect(again.ok, JSON.stringify(again)).toBe(true);
    expect(f.triggers()).toHaveLength(2);
    expect(committed(w).at(-1)).toBe(0);
    expect(await w.run(fiberParams(3, "c"))).toMatchObject({ ok: false, refused: "repeat_sample" });
    expect(f.triggers()).toHaveLength(2);
  });

  it("R5-EXPIRE (kills MJ6): a job that never finishes: resumable until max_total, then final; one more forced call is refused job_expired with nothing sent; exactly 1 trigger; booked = the header only", async () => {
    const f = fakeFiber({ doneAfterMs: Number.POSITIVE_INFINITY });
    const w = world(f);
    const { outcome, gatewayCalls } = await engineRun(w, fiberPlan(5), f);
    expect(outcome.stops.people).toBe("failed");
    expect(gatewayCalls.at(-1)).toMatchObject({ ok: false, final: true });
    expect(gatewayCalls.slice(0, -1).every((c) => (c as { resumable?: boolean }).resumable === true)).toBe(true);
    expect(gatewayCalls.length).toBeGreaterThan(5);
    const sentBefore = f.sent.length;
    f.advance(60_000);
    const forced = await w.run(fiberParams(5));
    expect(forced).toMatchObject({ ok: false, refused: "job_expired" });
    expect(f.sent.length).toBe(sentBefore);
    expect(f.triggers()).toHaveLength(1);
    const booked = w.rec.rows.reduce((n, r) => n + (r.committedUsd ?? 0), 0);
    expect(booked).toBeCloseTo(0.5, 9);
    expect(w.budget.spentUsd()).toBeCloseTo(0.5, 9);
  });

  it("R5-RACE (kills MJ8): two gateways on one store send the same call at once: one intent is created, the other call is refused before send; exactly 1 trigger", async () => {
    const f = fakeFiber();
    const store = createMemoryStore();
    const counter = { seq: 0 };
    const a = world(f, { store, counter });
    const b = world(f, { store, counter });
    const [ra, rb] = await Promise.all([a.run(fiberParams(5)), b.run(fiberParams(5))]);
    const outcomes = [ra, rb].map((r) => ("refused" in r ? r.refused : r.ok ? "ok" : "failed")).sort();
    expect(outcomes).toEqual(["job_in_flight", "ok"]);
    expect(f.triggers()).toHaveLength(1);
  });
});

describe("P0-2 the breaker: a resumable answer is not a source fault", () => {
  it("R5-LONG (kills MJ5, MJ7): DONE only after 5 x 180 s through the engine and the REAL breaker: calls 1-5 resumable, call 6 delivers; 1 trigger; the breaker stays closed and another mission's trigger is not refused", async () => {
    const cb = new EndpointCircuitBreaker({});
    setCircuitBreaker(cb);
    const f = fakeFiber({ doneAfterMs: 5 * 180_000 + 1_000 });
    const w = world(f);
    const { outcome, gatewayCalls, items } = await engineRun(w, fiberPlan(5), f, true);
    expect(gatewayCalls.map((c) => (c.ok ? "ok" : (c as { resumable?: boolean }).resumable ? "resumable" : "other"))).toEqual(["resumable", "resumable", "resumable", "resumable", "resumable", "ok"]);
    expect(outcome.stops.people).not.toBe("failed");
    expect(items.acceptedRows("people")).toHaveLength(4);
    expect(f.triggers()).toHaveLength(1);
    expect(getCircuitBreaker()).toBe(cb);
    expect(cb.isAvailable(TRIGGER)).toBe(true);
    const other = world(f, { missionId: "msn_other" });
    const r = await callTregWithAsync({ catalog, store: other.store, missionId: other.missionId }, (id, p) => other.gateway.tregCall({ endpoint_id: id, params: p }), TRIGGER, fiberParams(2, "o"));
    expect("refused" in r ? r.refused : "sent").toBe("sent");
  });

  it("breaker unchanged: a final 5xx job answer and a non-job 5xx still call recordFailure; a resumable answer does not", async () => {
    const cb = new EndpointCircuitBreaker({});
    const rec = vi.spyOn(cb, "recordFailure");
    const store = createMemoryStore();
    const deps = { catalog, store, missionId: "m", circuitBreaker: cb };
    await callTregWithAsync(deps, async () => ({ ok: false, call_id: "c1", failed: true, http_status: 502, message: "x", final: true }) as GatewayCallResult, TRIGGER, {});
    await callTregWithAsync(deps, async () => ({ ok: false, call_id: "c2", failed: true, http_status: 500, message: "x" }) as GatewayCallResult, "anyapi.x.search.posts", {});
    await callTregWithAsync(deps, async () => ({ ok: false, call_id: "c3", failed: true, http_status: 504, message: "x", resumable: true }) as GatewayCallResult, TRIGGER, {});
    expect(rec.mock.calls.map((c) => [c[0], c[1]])).toEqual([[TRIGGER, 502], ["anyapi.x.search.posts", 500]]);
  });
});

describe("G1 r2 N1: a job source WITHOUT charge_at_submit keeps today's behaviour exactly (crawl4ai pin)", () => {
  function crawlFake(status: "done" | "running") {
    let t = 1_000_000;
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; } };
    const sent: TregCallOptions[] = [];
    const call = vi.fn(async (w: TregCallOptions): Promise<TregCallResult> => {
      sent.push(w);
      const base = { ok: true, httpStatus: 200, tregCallId: `t${sent.length}`, latencyMs: 1, isRouteMaxCost: false, isPlatformBalanceLow: false };
      if (w.endpointId !== CRAWL_POLL) return { ...base, costMicro: 1000, data: { data: { job_id: `j${sent.length}`, status: "pending" } } };
      return { ...base, costMicro: 0, data: status === "done" ? { status: "done", results: [{ url: "https://a.example", title: "a", markdown: "a" }], usage: { cost: 1 } } : { status: "running" } };
    });
    return { call, clock, sent };
  }
  function crawlWorld(status: "done" | "running") {
    const c = crawlFake(status);
    const store = createMemoryStore();
    store.missions.set("msn_c", newMission({ id: "msn_c", user_id: USER_ID, request_text: "x", status: "executing", job_id: "job_c" }));
    const rec = fakeRecorder({ dailyCapUsd: 100 });
    const gateway = createGateway({ store, client: CLIENT, missionId: "msn_c", userId: USER_ID, jobId: "job_c", phase: "execution", access: NOT_ADMIN, catalog, budget: createJobCallBudget({ ceilingUsd: 1, spentUsd: 0 }), recorder: rec.recorder, commit: rec.commit, call: c.call, defaultPurpose: "t", counter: { seq: 0 }, jobClock: c.clock } as Parameters<typeof createGateway>[0]);
    return { ...c, store, rec, gateway };
  }
  const params = { url: "https://a.example", max_pages: 1 };

  it("its config has no charge_at_submit; its polls are GET with params exactly {job_id}, no page or size keys, no max cost 0; no journal file is written", async () => {
    expect(jobConfigOf(catalog.byId.get(CRAWL)!)?.charge_at_submit).toBeUndefined();
    const w = crawlWorld("done");
    const r = await w.gateway.tregCall({ endpoint_id: CRAWL, params });
    expect(r.ok).toBe(true);
    const polls = w.sent.filter((s) => s.endpointId === CRAWL_POLL);
    expect(polls.length).toBeGreaterThan(0);
    const param = jobConfigOf(catalog.byId.get(CRAWL)!)!.poll.param.name;
    for (const p of polls) {
      expect(p.method).toBe("GET");
      expect(p.params).toEqual({ [param]: "j1" });
      expect(p.routeMaxCostUsd).not.toBe(0);
    }
    expect(await journalFiles(w.store, "msn_c")).toEqual([]);
  });

  it("the parent retry is unchanged: a timed-out crawl4ai job is submitted AGAIN on the next call (no job_expired, no job_in_flight, no resumable/final marker), and its timeout books the whole reservation as today", async () => {
    const w = crawlWorld("running");
    const r1 = await w.gateway.tregCall({ endpoint_id: CRAWL, params });
    const r2 = await w.gateway.tregCall({ endpoint_id: CRAWL, params });
    for (const r of [r1, r2]) {
      expect(r).toMatchObject({ ok: false, failed: true });
      expect(r).not.toHaveProperty("refused");
      expect(r).not.toHaveProperty("resumable");
      expect(r).not.toHaveProperty("final");
    }
    expect(w.sent.filter((s) => s.endpointId === CRAWL)).toHaveLength(2);
    expect(w.rec.rows.map((x) => x.committedUsd)).toEqual(w.rec.rows.map((x) => x.reservedUsd));
    expect(await journalFiles(w.store, "msn_c")).toEqual([]);
  });
});

describe("F1.3 the loader rule for an overlay async_config", () => {
  const ov = overlay as unknown as Record<string, Record<string, unknown>>;
  const fakeCatalog = (triggerAsync: unknown, withPoll = true) => ({ byId: new Map<string, unknown>([[TRIGGER, { ...structuredClone(catalog.byId.get(TRIGGER)), async_config: triggerAsync }], ...(withPoll ? [[POLL, structuredClone(catalog.byId.get(POLL))] as [string, unknown]] : [])]) }) as unknown as TregCatalog;
  const withOverlay = (cfg: unknown, run: () => void) => {
    const saved = ov[TRIGGER].async_config;
    ov[TRIGGER].async_config = cfg;
    try { run(); } finally { ov[TRIGGER].async_config = saved; }
  };
  it("the shipped overlay loads onto a snapshot without an async_config", () => {
    const c = fakeCatalog(null);
    applyEndpointMetadataOverlay(c);
    expect((c.byId.get(TRIGGER) as { async_config: unknown }).async_config).toEqual(ov[TRIGGER].async_config);
  });
  it("throws when the snapshot already has an async_config", () => {
    expect(() => applyEndpointMetadataOverlay(fakeCatalog({ id_from: "x" }))).toThrow(/already has an async_config/);
  });
  it("throws when the overlay's async_config is not a valid job config", () => {
    withOverlay({ ...(ov[TRIGGER].async_config as object), status: undefined }, () => expect(() => applyEndpointMetadataOverlay(fakeCatalog(null))).toThrow(/not a valid job config/));
    withOverlay({ ...(ov[TRIGGER].async_config as object), page: { cursor_param: "cursor", cursor_from: "output.nextCursor", has_more_from: "output.hasMore", size_param: "pageSize", size: 5000 } }, () => expect(() => applyEndpointMetadataOverlay(fakeCatalog(null))).toThrow(/not a valid job config/));
  });
  it("throws when the poll endpoint is not in the snapshot", () => {
    expect(() => applyEndpointMetadataOverlay(fakeCatalog(null, false))).toThrow(/poll endpoint is not in the snapshot/);
  });
});

describe("R5-NO-ASYNC: without the overlay's async_config the step hands over (the single-provider fallback is honest)", () => {
  it("on a catalog copy without the trigger's async_config the GitHub list step is handed over; on the loaded catalog it is accepted", () => {
    const step = { key: "people", title_ar: "حسابات", platform: "people", capability: "people.github.to_linkedin", parent: null, deliver: true, count: { total: null, per_parent: null, all: false } };
    const u = { decision: "plan", steps: [step], people_of_companies: { asked: false } } as never;
    const endpoints = catalog.endpoints.map((e) => (e.id === TRIGGER ? { ...e, async_config: null } : e));
    const copy = { ...catalog, endpoints, byId: new Map(endpoints.map((e) => [e.id, e])) } as TregCatalog;
    expect(acceptOf(copy, NOT_ADMIN)(u)).toBe(false);
    expect(acceptOf(catalog, NOT_ADMIN)(u)).toBe(true);
  });
});
