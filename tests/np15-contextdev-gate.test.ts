import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { contextDevAdapter } from "../src/lib/server/multiProvider/adapters/contextdev";
import { firecrawlAdapter } from "../src/lib/server/multiProvider/adapters/firecrawl";
import { burstOf } from "../src/lib/server/multiProvider/httpCall";
import { __resetProviderGatesForTests, effectiveGateLimit, envLimitFor, providerGateFor } from "../src/lib/server/multiProvider/concurrencyGate";
import { PROVIDER_FACTS } from "../src/lib/multiProvider/catalog";
import { createMemoryRecorder } from "./helpers/multiProviderFakes";
import { createJobCallBudget } from "../src/lib/server/callBudget";
import { createMemoryStore, newMission } from "../agent/src/memoryStore";
import { createWebGateway } from "../agent/src/webGateway";
import { fakeRecorder, USER_ID } from "./helpers/agentHarness";
import { buildInspection } from "../src/lib/server/adminMissionInspector";
import { customerMissionView } from "../src/lib/agentMission/customerView";
import { customerPlanView } from "../src/lib/agentMission/plan";
import type { AdapterContext } from "../src/lib/server/multiProvider/adapterTypes";

/**
 * NP-15 (Megz): only 2 requests of Context.dev at the same moment; the 3rd waits its turn.
 * The gate is a FIFO in one PROCESS: at most `processConcurrencyCap` requests in flight, nothing dropped, and a slot freed on every path.
 * Everything here is FAKE: no network (the global fetch throws), no provider, no money, no SQL.
 */
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const KEY = "SECRET-KEY-VALUE-123456";
const SCRAPE_OK = { url: "https://acme.example/", markdown: { requested: true, success: true, data: "# the page" }, key_metadata: { credits_consumed: 1 } };
const SEARCH_OK = { results: [{ url: "https://acme.example/a", title: "a", description: "d" }], key_metadata: { credits_consumed: 1 } };

const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
/** Waits (a bounded number of microtask rounds) until the controlled fetch has started the call `n`; false when it never did. */
const waitForGate = async (gates: Array<unknown>, n: number) => { for (let k = 0; k < 500 && gates.length <= n; k++) await flush(20); return gates.length > n; };
const abortError = () => { const e = new Error("aborted"); e.name = "AbortError"; return e; };

type Plan = { status?: number; json?: any; headers?: Record<string, string>; throwIt?: boolean; auto?: boolean };

/**
 * A fetch the test controls: it records WHICH call started (its tag), the calls in flight, and every call waits for the test to let it finish.
 * The request stays «in flight» until its body is read: a slot that is freed before the body is read would let a third request out.
 */
function controlledFetch(plan?: (n: number) => Plan, opts?: { ignoreAbort?: boolean }) {
  const gates: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const order: Array<number | null> = [];
  let inFlight = 0;
  let peak = 0;
  const fetchFn = vi.fn(async (url: string, init?: RequestInit, tag?: number) => {
    const n = order.length;
    order.push(tag ?? null);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    let counted = true;
    const dec = () => { if (counted) { counted = false; inFlight -= 1; } };
    let release!: () => void;
    let fail!: (e: unknown) => void;
    const done = new Promise<void>((res, rej) => { release = res; fail = rej; });
    gates.push({ resolve: release, reject: fail });
    const signal = init?.signal;
    if (signal && !opts?.ignoreAbort) {
      if (signal.aborted) fail(abortError());
      else signal.addEventListener("abort", () => fail(abortError()), { once: true });
    }
    const p = plan?.(n) ?? {};
    try {
      if (!p.auto) await done;
      if (p.throwIt) throw new Error("the network is down");
      const status = p.status ?? 200;
      const body = p.json ?? (String(url).includes("/search") ? SEARCH_OK : SCRAPE_OK);
      return { status, ok: status < 300, headers: new Headers(p.headers ?? {}), json: async () => { await flush(5); dec(); return body; } } as unknown as Response;
    } catch (error) {
      dec();
      throw error;
    }
  });
  return { fetchFn, gates, order, started: () => order.length, peak: () => peak };
}

/** A fetch that answers at once (the cases where the gate is not the subject). */
function answerFetch(plan?: (n: number) => Plan) {
  let n = 0;
  const fetchFn = vi.fn(async (url: string, _init?: RequestInit) => {
    const i = n++;
    const p = plan?.(i) ?? {};
    if (p.throwIt) throw new Error("the network is down");
    const status = p.status ?? 200;
    const body = p.json ?? (String(url).includes("/search") ? SEARCH_OK : SCRAPE_OK);
    return { status, ok: status < 300, headers: new Headers(p.headers ?? {}), json: async () => body } as unknown as Response;
  });
  return { fetchFn };
}

const ctx = (fetchFn: any, recorder: any, over: Partial<AdapterContext> = {}): AdapterContext => ({ apiKey: KEY, fetchFn, recorder, jobId: "job_1", ...over });

/** The same context, but its fetch says WHICH call it is (the order the calls really started in). */
const taggedCtx = (base: AdapterContext, tag: number): AdapterContext => ({ ...base, fetchFn: ((url: string, init?: RequestInit) => (base.fetchFn as any)(url, init, tag)) as any });

/** The web gateway of the worker, with the controlled fetch. */
function webSetup(fetchFn: any, missionId = "msn_np15a") {
  const store = createMemoryStore();
  const mission = newMission({ id: missionId, user_id: USER_ID, status: "planning" });
  store.missions.set(mission.id, mission);
  const rec = fakeRecorder({ dailyCapUsd: 5 });
  const budget = createJobCallBudget({ ceilingUsd: 5, spentUsd: 0 });
  const web = createWebGateway({ store, missionId: mission.id, jobId: null, phase: "planning", budget, recorder: rec.recorder, providerKey: async () => KEY, fetchFn, counter: { seq: 0 } });
  return { store, mission, rec, budget, web };
}

beforeEach(() => { __resetProviderGatesForTests(); });

describe("NP-15: the per-process gate of Context.dev", () => {
  it("G1: five parallel calls: never more than two in flight, and they are answered in the order they were made", async () => {
    const { fetchFn, gates, order, peak } = controlledFetch();
    const { recorder } = createMemoryRecorder();
    const base = ctx(fetchFn, recorder);
    const results: any[] = [];
    const calls = [0, 1, 2, 3, 4].map((i) => contextDevAdapter.run("page.read", { url: `https://acme.example/${i}` }, taggedCtx(base, i)).then((r) => { results.push(r); return r; }));
    await flush();
    expect(peak()).toBe(2);
    expect(order).toEqual([0, 1]);
    for (let i = 0; i < 5; i++) {
      expect(await waitForGate(gates, i)).toBe(true);
      gates[i].resolve();
      await flush();
    }
    const done = await Promise.all(calls);
    expect(done.every((r) => r.ok)).toBe(true);
    // the calls started in the order they were made (nobody jumped the queue)
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(peak()).toBe(2);
    expect(results.length).toBe(5);
    const gate = providerGateFor("contextdev", 2)!;
    expect(gate.inFlight()).toBe(0);
    expect(gate.waiting()).toBe(0);
  });

  it("G2: a call that throws, one that answers 500 and one that answers 429 each free their slot", async () => {
    const { fetchFn, gates, started } = controlledFetch((n) => (n === 0 ? { throwIt: true } : n === 1 ? { status: 500, json: { error: "x" } } : { status: 429, json: { error: "slow down" } }));
    const { recorder } = createMemoryRecorder();
    const calls = [0, 1, 2].map((i) => contextDevAdapter.run("page.read", { url: `https://acme.example/${i}` }, ctx(fetchFn, recorder)));
    await flush();
    expect(started()).toBe(2);
    expect(await waitForGate(gates, 1)).toBe(true);
    gates[0].resolve();
    await flush();
    expect(started()).toBe(3);
    expect(await waitForGate(gates, 2)).toBe(true);
    gates[1].resolve();
    gates[2].resolve();
    const [a, b, c] = await Promise.all(calls);
    expect(a.errorCode).toBe("network");
    expect(b.errorCode).toBe("server_error");
    expect(c.errorCode).toBe("rate_limited");
    expect(providerGateFor("contextdev", 2)!.inFlight()).toBe(0);
  });

  it("G3: a call that times out frees its slot, and the wait for a slot is not counted in the provider timeout", async () => {
    const { fetchFn, gates, started } = controlledFetch((n) => (n === 2 ? { auto: true } : {}));
    const { recorder } = createMemoryRecorder();
    // the first call is short: it dies of its own timeout; the third answers at once as soon as it gets a slot
    const a = contextDevAdapter.run("page.read", { url: "https://acme.example/a" }, ctx(fetchFn, recorder, { timeoutMs: 100 }));
    const b = contextDevAdapter.run("page.read", { url: "https://acme.example/b" }, ctx(fetchFn, recorder, { timeoutMs: 5_000 }));
    const c = contextDevAdapter.run("page.read", { url: "https://acme.example/c" }, ctx(fetchFn, recorder, { timeoutMs: 5_000 }));
    await flush();
    expect(started()).toBe(2);
    await new Promise((r) => setTimeout(r, 200));
    const ra = await a;
    expect(ra.errorCode).toBe("timeout");
    // the slot of the dead call is free: the waiting call starts
    expect(started()).toBe(3);
    expect(await waitForGate(gates, 2)).toBe(true);
    gates[1].resolve();
    const rb = await b;
    const rc = await c;
    expect(rb.ok).toBe(true);
    expect(rc.ok).toBe(true);
    // the call really waited for a slot (about 100 ms) ...
    expect(rc.gateWaitMs).toBeGreaterThan(50);
    // ... and that wait is NOT part of the call itself (the provider timeout starts when the slot is won)
    expect(rc.durationMs).toBeLessThan(50);
    expect(providerGateFor("contextdev", 2)!.inFlight()).toBe(0);
  });

  it("G4: a hung call that ignores the abort signal has its slot taken back after the timeout and the grace", async () => {
    vi.useFakeTimers();
    try {
      const { fetchFn, gates, started } = controlledFetch(undefined, { ignoreAbort: true });
      const { recorder } = createMemoryRecorder();
      const a = contextDevAdapter.run("page.read", { url: "https://acme.example/a" }, ctx(fetchFn, recorder));
      const b = contextDevAdapter.run("page.read", { url: "https://acme.example/b" }, ctx(fetchFn, recorder));
      const c = contextDevAdapter.run("page.read", { url: "https://acme.example/c" }, ctx(fetchFn, recorder));
      await flush();
      expect(started()).toBe(2);
      // the hung call keeps its slot until its timeout (20s) plus the grace (5s)
      await vi.advanceTimersByTimeAsync(20_000);
      await flush();
      expect(started()).toBe(2);
      await vi.advanceTimersByTimeAsync(5_000 + 50);
      await flush();
      expect(started()).toBe(3);
      expect(await waitForGate(gates, 2)).toBe(true);
      gates[1].resolve();
      gates[2].resolve();
      const rb = await b;
      const rc = await c;
      expect(rb.ok).toBe(true);
      expect(rc.ok).toBe(true);
      // the late answer of the hung call frees nothing a second time
      gates[0].resolve();
      await flush();
      const gate = providerGateFor("contextdev", 2)!;
      expect(gate.inFlight()).toBe(0);
      expect(gate.waiting()).toBe(0);
      void a;
    } finally { vi.useRealTimers(); }
  });

  it("G5: the burst flag of the answer is read from the header or from the body", async () => {
    const { fetchFn } = answerFetch((n) => (n === 0 ? { headers: { "x-ratelimit-burst": "true" } } : n === 1 ? { json: { ...SCRAPE_OK, key_metadata: { credits_consumed: 1, burst: true } } } : { json: { ...SCRAPE_OK, key_metadata: { credits_consumed: 1, burst: false } } }));
    const { recorder } = createMemoryRecorder();
    const c = ctx(fetchFn, recorder);
    const first = await contextDevAdapter.run("page.read", { url: "https://acme.example/1" }, c);
    expect(first.burst).toBe(true);
    const second = await contextDevAdapter.run("page.read", { url: "https://acme.example/2" }, c);
    expect(second.burst).toBe(true);
    const third = await contextDevAdapter.run("page.read", { url: "https://acme.example/3" }, c);
    expect(third.burst).toBe(false);
    expect(burstOf({ httpStatus: 200, json: { key_metadata: { burst: true } }, headers: new Headers() })).toBe(true);
    expect(burstOf(null)).toBeUndefined();
  });

  it("G6: an answer with no burst flag and a call that did not wait carry neither field", async () => {
    const { fetchFn } = answerFetch();
    const { recorder } = createMemoryRecorder();
    const r = await contextDevAdapter.run("page.read", { url: "https://acme.example/1" }, ctx(fetchFn, recorder));
    expect("burst" in r).toBe(false);
    expect("gateWaitMs" in r).toBe(false);
  });

  it("G7: the web gateway records the burst flag and the wait of the call, in the admin digest only", async () => {
    const withBurst = answerFetch(() => ({ headers: { "x-ratelimit-burst": "true" } }));
    const t1 = webSetup(withBurst.fetchFn, "msn_np15g7a");
    await t1.web.webScrape({ url: "https://acme.example/contact" });
    expect(t1.store.calls[0].params_digest).toMatchObject({ _burst: true });
    const withoutBurst = answerFetch();
    const t2 = webSetup(withoutBurst.fetchFn, "msn_np15g7b");
    await t2.web.webScrape({ url: "https://acme.example/contact" });
    expect(Object.keys(t2.store.calls[0].params_digest as Record<string, unknown>)).not.toContain("_burst");
    // a call that waited for a slot says how long it waited
    const slow = controlledFetch();
    const t3 = webSetup(slow.fetchFn, "msn_np15g7c");
    const a = t3.web.webScrape({ url: "https://acme.example/one" });
    const b = t3.web.webScrape({ url: "https://acme.example/two" });
    const c = t3.web.webScrape({ url: "https://acme.example/three" });
    await flush();
    expect(await waitForGate(slow.gates, 1)).toBe(true);
    slow.gates[0].resolve();
    await flush();
    expect(await waitForGate(slow.gates, 2)).toBe(true);
    slow.gates[1].resolve();
    await flush();
    slow.gates[2].resolve();
    await Promise.all([a, b, c]);
    const waited = t3.store.calls.map((row) => (row.params_digest as Record<string, unknown>)._gate_wait_ms).filter((v) => typeof v === "number");
    expect(waited.length).toBeGreaterThan(0);
    expect(Math.max(...(waited as number[]))).toBeGreaterThan(0);
  });

  it("G8: the gate changes nothing about the charges: the same calls cost the same with the cap and without it", async () => {
    const run = async () => {
      const { fetchFn } = answerFetch();
      const t = webSetup(fetchFn, "msn_np15g8");
      await t.web.webScrape({ url: "https://acme.example/one" });
      await t.web.webScrape({ url: "https://acme.example/two" });
      await t.web.webScrape({ url: "https://acme.example/three" });
      await t.web.webSearch({ provider: "contextdev", query: "شركات مقاولات" });
      await t.web.webSearch({ provider: "contextdev", query: "شركات كهروميكانيكا" });
      return t;
    };
    const withGate = await run();
    const facts = PROVIDER_FACTS.contextdev;
    const cap = facts.processConcurrencyCap;
    facts.processConcurrencyCap = undefined;
    try {
      const withoutGate = await run();
      const rows = (t: any) => t.rec.rows.map((r: any) => ({ provider: r.provider, capabilityId: r.capabilityId, status: r.status, units: r.units, committedUsd: r.committedUsd }));
      expect(rows(withGate)).toEqual(rows(withoutGate));
      expect(withGate.budget.spentUsd()).toBeCloseTo(withoutGate.budget.spentUsd(), 9);
      expect(withGate.rec.rows.length).toBe(withoutGate.rec.rows.length);
    } finally { facts.processConcurrencyCap = cap; }
  });

  it("G9: ONE gate for the whole process: two missions at the same moment never have more than two calls in flight", async () => {
    const { fetchFn, gates, peak } = controlledFetch();
    const t1 = webSetup(fetchFn, "msn_np15g9a");
    const t2 = webSetup(fetchFn, "msn_np15g9b");
    const calls = [
      t1.web.webScrape({ url: "https://acme.example/1" }),
      t1.web.webScrape({ url: "https://acme.example/2" }),
      t1.web.webScrape({ url: "https://acme.example/3" }),
      t2.web.webScrape({ url: "https://acme.example/4" }),
      t2.web.webScrape({ url: "https://acme.example/5" }),
      t2.web.webScrape({ url: "https://acme.example/6" }),
    ];
    await flush();
    expect(peak()).toBe(2);
    const gate = providerGateFor("contextdev", 2)!;
    expect(gate.waiting()).toBeGreaterThan(0);
    // let every call finish, one after the other
    for (let i = 0; i < 6; i++) {
      expect(await waitForGate(gates, i)).toBe(true);
      gates[i].resolve();
      await flush();
    }
    await Promise.all(calls);
    expect(peak()).toBe(2);
    expect(gate.inFlight()).toBe(0);
  });

  it("G10: the admin inspector shows the burst flag and the wait of the call", () => {
    const out = buildInspection({
      mission: { id: "msn_np15g10", status: "planning", created_at: "2026-12-20T00:00:00Z" },
      events: [],
      calls: [
        { id: "msn_np15g10:call_0001", phase: "planning", endpoint_id: "contextdev.scrape", status: "ok", http_status: 200, rows_returned: 1, cost_usd: 0.00254, duration_ms: 300, params_digest: { url: "https://acme.example/", _burst: true, _gate_wait_ms: 120 }, created_at: "2026-12-20T00:00:01Z" },
        { id: "msn_np15g10:call_0002", phase: "planning", endpoint_id: "contextdev.scrape", status: "ok", http_status: 200, rows_returned: 1, cost_usd: 0.00254, duration_ms: 300, params_digest: { url: "https://acme.example/two" }, created_at: "2026-12-20T00:00:02Z" },
      ],
      callTotal: 2,
      now: new Date("2026-12-20T00:01:00Z"),
    });
    const calls = (out as any).calls;
    expect(calls[0].burst).toBe(true);
    expect(calls[0].gateWaitMs).toBe(120);
    expect(calls[1].burst).toBeNull();
    expect(calls[1].gateWaitMs).toBeNull();
  });
});

describe("NP-15: the other providers and the other paths are not touched", () => {
  it("C1: Firecrawl and TREG are not throttled", async () => {
    const { fetchFn, gates, peak } = controlledFetch();
    const { recorder } = createMemoryRecorder();
    const calls = [0, 1, 2, 3, 4].map((i) => firecrawlAdapter.run("page.read", { url: `https://acme.example/${i}` }, ctx(fetchFn, recorder)));
    await flush();
    expect(peak()).toBe(5);
    for (let i = 0; i < 5; i++) { expect(await waitForGate(gates, i)).toBe(true); gates[i].resolve(); await flush(); }
    expect((await Promise.all(calls)).length).toBe(5);
    expect(PROVIDER_FACTS.firecrawl.processConcurrencyCap).toBeUndefined();
    expect(PROVIDER_FACTS.treg.processConcurrencyCap).toBeUndefined();
    expect(providerGateFor("firecrawl", undefined)).toBeNull();
  });

  it("C2: a call the daily cap refuses takes no slot and sends nothing", async () => {
    const { fetchFn, peak } = controlledFetch();
    const recorder = { reserve: async () => ({ allowed: false, costId: null, reason: "cap" as const }), commit: async () => undefined };
    const r = await contextDevAdapter.run("page.read", { url: "https://acme.example/1" }, ctx(fetchFn, recorder as any));
    expect(r.errorCode).toBe("cap_reached");
    expect(peak()).toBe(0);
    expect(providerGateFor("contextdev", 2)!.inFlight()).toBe(0);
  });

  it("C3: the customer never sees the burst flag nor the wait", () => {
    const view = customerMissionView({
      mission: { id: "msn_np15c3", status: "planning", question_ar: "شركات", plan_public: null, reserved_points: 0, unit_price_points: 1, delivered_units: 0, charged_points: 0, summary_ar: null, files: null, created_at: "2026-12-20T00:00:00Z" },
      events: [],
      callsMade: 3,
      now: Date.parse("2026-12-20T00:01:00Z"),
    });
    expect(JSON.stringify(view)).not.toContain("burst");
    expect(JSON.stringify(view)).not.toContain("gate_wait_ms");
    const plan = customerPlanView({ summary_ar: "شركات", price: { deliveredRows: 0 }, stages: [] } as any);
    expect(JSON.stringify(plan)).not.toContain("burst");
    expect(JSON.stringify(plan)).not.toContain("gate_wait_ms");
  });

  it("C4: the key is in no record and no result", async () => {
    const { fetchFn } = answerFetch();
    const { recorder, rows } = createMemoryRecorder();
    const r = await contextDevAdapter.run("page.read", { url: "https://acme.example/1" }, ctx(fetchFn, recorder));
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(JSON.stringify(rows)).not.toContain(KEY);
    const t = webSetup(fetchFn, "msn_np15c4");
    await t.web.webScrape({ url: "https://acme.example/contact" });
    expect(JSON.stringify(t.store.calls)).not.toContain(KEY);
    expect(JSON.stringify(t.rec.rows)).not.toContain(KEY);
  });

  it("C5: the page lock of the gateway does not deadlock with the gate", async () => {
    const { fetchFn, gates } = controlledFetch();
    const t = webSetup(fetchFn, "msn_np15c5");
    const a = t.web.webScrape({ url: "https://acme.example/same" });
    const b = t.web.webScrape({ url: "https://acme.example/same" });
    let done = 0;
    const finish = async () => {
      while (done < 2) {
        if (!(await waitForGate(gates, done))) break;
        gates[done].resolve();
        done += 1;
        await flush();
      }
    };
    await finish();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.ok).toBe(true);
    expect(rb.ok).toBe(true);
  });

  it("the gate is not re-entrant: nothing inside the gated block calls runRecordedCall again (a nested acquire would deadlock)", () => {
    const source = readFileSync(new URL("../src/lib/server/multiProvider/httpCall.ts", import.meta.url), "utf8");
    const from = source.indexOf("const slot = gate ?");
    const to = source.indexOf("const durationMs");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const gated = source.slice(from, to);
    expect(gated).toContain("slot?.release()");
    expect(gated).not.toContain("runRecordedCall");
  });

  it("C6: the env value lowers the cap and never raises it", () => {
    expect(effectiveGateLimit(2, undefined)).toBe(2);
    expect(effectiveGateLimit(2, "1")).toBe(1);
    expect(effectiveGateLimit(2, "5")).toBe(2);
    expect(effectiveGateLimit(2, "x")).toBe(2);
    expect(effectiveGateLimit(undefined, "1")).toBeUndefined();
    expect(effectiveGateLimit(2, "")).toBe(2);
    // the env value of Context.dev never reaches another provider
    expect(envLimitFor("contextdev", { CONTEXTDEV_MAX_IN_FLIGHT: "1" })).toBe("1");
    expect(envLimitFor("firecrawl", { CONTEXTDEV_MAX_IN_FLIGHT: "1" })).toBeUndefined();
  });

  it("C7: a fast call that comes late never overtakes an earlier queued call", async () => {
    const { fetchFn, gates, order } = controlledFetch();
    const { recorder } = createMemoryRecorder();
    const base = ctx(fetchFn, recorder);
    const first = contextDevAdapter.run("page.read", { url: "https://acme.example/first" }, taggedCtx(base, 0));
    const second = contextDevAdapter.run("page.read", { url: "https://acme.example/second" }, taggedCtx(base, 1));
    const third = contextDevAdapter.run("page.read", { url: "https://acme.example/third" }, taggedCtx(base, 2));
    const fourth = contextDevAdapter.run("page.read", { url: "https://acme.example/fourth" }, taggedCtx(base, 3));
    await flush();
    expect(order).toEqual([0, 1]);
    expect(await waitForGate(gates, 1)).toBe(true);
    // the first call is freed: the SECOND (queued earlier) starts, not the last one in the queue
    gates[0].resolve();
    await flush();
    expect(order).toEqual([0, 1, 2]);
    expect(await waitForGate(gates, 2)).toBe(true);
    gates[1].resolve();
    await flush();
    expect(order).toEqual([0, 1, 2, 3]);
    expect(await waitForGate(gates, 3)).toBe(true);
    gates[2].resolve();
    await flush();
    gates[3].resolve();
    const [a, b, c, d] = await Promise.all([first, second, third, fourth]);
    expect([a, b, c, d].every((r) => r.ok)).toBe(true);
  });
});
