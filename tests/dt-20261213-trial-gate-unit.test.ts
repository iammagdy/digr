import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { startModelGate } from "../agent/src/modelGate";
import { createWorkerSpendGate, gatedModelFetch, workerSpendGateFromEnv } from "../agent/src/spendGateWiring";
import { spendGateOf } from "../agent/src/spendGateKeys";
import { createMemorySpendGate, gateAfter, gateBefore, type ReserveRequest, type SpendGate } from "../src/lib/server/spendGate/gate";
import { modelRequestBound } from "../src/lib/server/spendGate/modelBound";
import { chainGates, createTrialSpendGate, readTrialStanding, trialModelBody, trialPhaseOf, type TrialRpcClient } from "../src/lib/server/spendGate/trialGate";
import { MODEL_HAIKU } from "../src/lib/agentMission/constants";

/**
 * DT-20261213 PR-B2: the worker's trial gate (PLAN.md §B5, binding fix B1, D-0612 G1/G4), offline. The database is a fake of the B1 SQL's replies
 * (tests/sql/trial-gate.local-pg.test.ts proves the SQL itself); the model API is a fake on 127.0.0.1; global fetch fails loudly.
 */
const loopbackFetch: typeof fetch = globalThis.fetch.bind(globalThis);
const realFetch: typeof fetch = (input, init) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(input))) throw new Error("only loopback requests are allowed in this file");
  return loopbackFetch(input, init);
};
vi.stubGlobal("fetch", () => { throw new Error("a real network call was attempted"); });

const USER = "7f1c2a9e-0d4b-4c8e-9a51-2b7d3e6f8a10";
const ADMIN = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const M = "msn_trialb2_01";
const TRIAL_RPC = new Set(["trial_call_reserve_atomic", "trial_call_settle_atomic"]);

type Reply = { data: unknown; error: { message?: string } | null };
/** A fake of the B1 SQL replies: enforce refuses past `capUsd` (account_day); shadow admits and records would_refuse. */
function fakeTrialDb(o: { account?: boolean | "error" | "slow"; limits?: Record<string, unknown> | "error"; capUsd?: number; reserve?: "error" | "slow" | "ok" } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const open = new Map<string, number>();
  const settled = new Map<string, number | null>();
  let used = 0;
  const limits = o.limits === "error" ? null : { mode: "enforce", maxOutputTokens: 8192, ...(o.limits ?? {}) };
  const ok = (data: unknown): Promise<Reply> => Promise.resolve({ data, error: null });
  const err = (): Promise<Reply> => Promise.resolve({ data: null, error: { message: "function does not exist" } });
  const never = () => new Promise<Reply>(() => undefined);
  const client: TrialRpcClient = {
    rpc(fn, args) {
      calls.push({ fn, args });
      if (fn === "trial_account") return o.account === "error" ? err() : o.account === "slow" ? never() : ok(o.account ?? true);
      if (fn === "trial_limits") return limits ? ok(limits) : err();
      if (fn === "trial_call_reserve_atomic") {
        if (o.reserve === "error") return err();
        if (o.reserve === "slow") return never();
        const key = String(args.p_key);
        const bound = Number(args.p_bound_usd);
        if (open.has(key) || settled.has(key)) return ok({ ok: true, trial: true, id: key, replay: true });
        const over = used + bound > (o.capUsd ?? 0.4) + 1e-12;
        if (over && limits?.mode === "enforce") return ok({ ok: false, trial: true, reason: "account_day" });
        open.set(key, bound); used += bound;
        return ok({ ok: true, trial: true, id: key, ...(over ? { shadow: true, would_refuse: "account_day" } : {}) });
      }
      if (fn === "trial_call_settle_atomic") {
        const key = String(args.p_key);
        if (settled.has(key)) return ok({ ok: true, replay: true });
        if (!open.has(key)) return ok({ ok: false });
        const bound = open.get(key)!;
        open.delete(key); settled.set(key, args.p_actual as number | null);
        used += (args.p_actual === null ? bound : Math.min(Number(args.p_actual), bound)) - bound;
        return ok({ ok: true });
      }
      return err();
    },
  };
  return { client, calls, of: (fn: string) => calls.filter((c) => c.fn === fn), trialCalls: () => calls.filter((c) => TRIAL_RPC.has(c.fn)), used: () => used, settled };
}

/** A fake model API answering JSON with usage, recording the raw body it was sent. */
function jsonUpstream() {
  const sent: string[] = [];
  const inner = vi.fn(async (_input: string, init?: RequestInit) => {
    sent.push(String(init?.body));
    return new Response(JSON.stringify({ id: "m", type: "message", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 200, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { inner, sent };
}
const URL_MSG = "https://api.anthropic.com/v1/messages";
const body = (maxTokens?: number) => ({ model: MODEL_HAIKU, ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }), messages: [{ role: "user", content: "say done" }] });
const post = (b: unknown) => ({ method: "POST", headers: { "content-type": "application/json", "x-api-key": "k" }, body: JSON.stringify(b) });

/** A fake Anthropic upstream on 127.0.0.1 for the SDK proxy (modelGate.ts): streams an answer and records the raw body. */
async function streamUpstream() {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
      seen.push(raw);
      const j = JSON.parse(raw || "{}");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (t: string, d: object) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: j.model, content: [], usage: { input_tokens: 100, output_tokens: 1 } } });
      ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } });
      ev("message_stop", {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}
async function childRequest(env: Record<string, string>, b: Record<string, unknown>) {
  const r = await realFetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }, body: JSON.stringify(b) });
  return { status: r.status, text: await r.text() };
}

const trialWorker = (db: ReturnType<typeof fakeTrialDb>, o: Partial<Parameters<typeof createWorkerSpendGate>[0]> = {}) =>
  createWorkerSpendGate({ mode: "off", gate: null, apiKey: "real-key", trial: { client: db.client, timeoutMs: 200 }, ...o });
const ownMission = (status = "executing") => ({ id: M, user_id: USER, created_by: USER, status });
/** The bound of a body exactly as it was sent (binding fix B1: the reserve bound = modelRequestBound(sent body)). */
const boundOfSent = (raw: string, cap = 8192) => { const b = modelRequestBound(JSON.parse(raw), Buffer.byteLength(raw, "utf8"), { maxOutputTokens: cap }); if (!b.ok) throw new Error(b.detail); return b; };

describe("PR-B2 scope: only a trial account's own (or NULL-created) mission is gated; every other mission is byte-identical", () => {
  it("a paying account's mission: one trial_account read at admit, then 0 trial rpc and the body sent byte for byte", async () => {
    const db = fakeTrialDb({ account: false });
    const sg = trialWorker(db);
    expect(await sg.admit(ownMission())).toBe("ungated");
    expect(sg.active(M)).toBe(false);
    expect(spendGateOf({ spendGate: sg }, M)).toEqual({});
    expect(sg.context(M)).toEqual({ gate: null, mode: "off" });
    const up = jsonUpstream();
    const init = post(body(128_000));
    const r = await sg.modelFetch(M, up.inner as never)(URL_MSG, init);
    expect(r.status).toBe(200);
    expect(up.inner.mock.calls[0][1]).toBe(init);
    expect(up.sent[0]).toBe(JSON.stringify(body(128_000)));
    expect(db.of("trial_account")).toHaveLength(1);
    expect(db.trialCalls()).toHaveLength(0);
    expect(db.of("trial_limits")).toHaveLength(0);
    sg.finish(M);
  });

  it("an admin-created mission (created_by set and not the owner) is exempt without any rpc", async () => {
    const db = fakeTrialDb();
    const sg = trialWorker(db);
    expect(await sg.admit({ id: M, user_id: USER, created_by: ADMIN, status: "planning" })).toBe("ungated");
    expect(sg.active(M)).toBe(false);
    expect(db.calls).toHaveLength(0);
  });

  it("CR-G2-B1 D-1: a NULL created_by mission (an add-on row) is checked and gated like the customer's own", async () => {
    const db = fakeTrialDb();
    const sg = trialWorker(db);
    expect(await sg.admit({ id: M, user_id: USER, created_by: null, status: "executing" })).toBe("gated");
    expect(sg.active(M)).toBe(true);
    expect(db.of("trial_account")).toEqual([{ fn: "trial_account", args: { p_uid: USER } }]);
    expect(await readTrialStanding(db.client, { user_id: USER, created_by: null })).toMatchObject({ trial: true });
    expect(await readTrialStanding(db.client, { user_id: USER, created_by: ADMIN })).toEqual({ trial: false });
  });

  it("the env gate off and no database client: no gate at all (as before); with a client the worker builds the trial scope only", () => {
    expect(workerSpendGateFromEnv({}, null)).toBeNull();
    const db = fakeTrialDb();
    const g = workerSpendGateFromEnv({}, db.client)!;
    expect(g).toMatchObject({ mode: "off", scope: "trial" });
    expect(g.active(M)).toBe(false);
    expect(db.calls).toHaveLength(0);
  });

  it("the admission phase comes from the claimed row: planning → plan, every other claim → run", async () => {
    expect(trialPhaseOf("planning")).toBe("plan");
    expect(trialPhaseOf("executing")).toBe("run");
    for (const [status, phase] of [["planning", "plan"], ["executing", "run"]] as const) {
      const db = fakeTrialDb();
      const sg = trialWorker(db);
      await sg.admit(ownMission(status));
      const ctx = sg.context(M);
      const b = await gateBefore(ctx, { key: `k-${status}`, kind: "provider", op: "treg:x", boundUsd: 0.01, missionId: M, ttlSeconds: 60 });
      expect(b.proceed).toBe(true);
      expect(db.of("trial_call_reserve_atomic")[0].args).toMatchObject({ p_phase: phase, p_kind: "provider", p_user_id: USER, p_mission_id: M, p_bound_usd: 0.01 });
    }
  });
});

describe("PR-B2 trial ENFORCE: binding fix B1, max_tokens = min(body.max_tokens ?? setting, setting) and the bound of the body actually sent", () => {
  it("direct requests (gatedModelFetch): every body sent has max_tokens ≤ 8192 and the reserved bound = modelRequestBound(sent body)", async () => {
    const db = fakeTrialDb({ capUsd: 10 });
    const sg = trialWorker(db);
    await sg.admit(ownMission());
    expect(sg.context(M).mode).toBe("enforce");
    const up = jsonUpstream();
    const f = sg.modelFetch(M, up.inner as never);
    for (const asked of [128_000, 8192, 1000, undefined]) expect((await f(URL_MSG, post(body(asked)))).status).toBe(200);
    const reserves = db.of("trial_call_reserve_atomic");
    expect(reserves).toHaveLength(4);
    up.sent.forEach((raw, i) => {
      const sent = JSON.parse(raw);
      expect(sent.max_tokens).toBeLessThanOrEqual(8192);
      const b = boundOfSent(raw);
      expect(reserves[i].args).toMatchObject({ p_bound_usd: b.usd, p_max_tokens: sent.max_tokens, p_model: MODEL_HAIKU, p_input_bytes: Buffer.byteLength(raw, "utf8"), p_kind: "model" });
    });
    expect(up.sent.map((s) => JSON.parse(s).max_tokens)).toEqual([8192, 8192, 1000, 8192]);
    // a body already under the cap is sent byte for byte
    expect(up.sent[2]).toBe(JSON.stringify(body(1000)));
    expect(db.of("trial_call_settle_atomic")).toHaveLength(4);
  });

  it("the SDK proxy (modelGate.ts): the child is capped at 8192, each request is rewritten and reserved at the bound of what is sent", async () => {
    const db = fakeTrialDb({ capUsd: 10 });
    const up = await streamUpstream();
    const sg = trialWorker(db, { upstreamBaseUrl: up.url, fetchFn: realFetch as never });
    await sg.admit(ownMission());
    const mg = sg.modelGateFor(M);
    expect(mg.mode).toBe("enforce");
    const run = await mg.start();
    expect(run.childEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe("8192");
    for (const asked of [128_000, 500, undefined]) expect((await childRequest(run.childEnv, body(asked))).status).toBe(200);
    await run.close();
    const reserves = db.of("trial_call_reserve_atomic");
    expect(reserves).toHaveLength(3);
    expect(up.seen.map((s) => JSON.parse(s).max_tokens)).toEqual([8192, 500, 8192]);
    up.seen.forEach((raw, i) => expect(reserves[i].args).toMatchObject({ p_bound_usd: boundOfSent(raw).usd, p_max_tokens: JSON.parse(raw).max_tokens, p_input_bytes: Buffer.byteLength(raw, "utf8") }));
    expect(db.of("trial_call_settle_atomic")).toHaveLength(3);
    await up.close();
  });

  it("a lower stored setting wins, and the env cap wins when it is lower still", async () => {
    const db = fakeTrialDb({ capUsd: 10, limits: { maxOutputTokens: 2048 } });
    const up = jsonUpstream();
    const sg = trialWorker(db);
    await sg.admit(ownMission());
    await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(128_000)));
    expect(JSON.parse(up.sent[0]).max_tokens).toBe(2048);
    const db2 = fakeTrialDb({ capUsd: 10 });
    const sg2 = trialWorker(db2, { maxOutputTokens: 1024 });
    await sg2.admit(ownMission());
    await sg2.modelFetch(M, up.inner as never)(URL_MSG, post(body(128_000)));
    expect(JSON.parse(up.sent[1]).max_tokens).toBe(1024);
    const sg3 = trialWorker(fakeTrialDb({ capUsd: 10 }), { maxOutputTokens: 16_000 });
    await sg3.admit(ownMission());
    await sg3.modelFetch(M, up.inner as never)(URL_MSG, post(body(128_000)));
    expect(JSON.parse(up.sent[2]).max_tokens).toBe(8192);
  });

  it("at the cap: the refused call is NOT sent (403 direct, 400 to the SDK child) and nothing more is reserved", async () => {
    const one = boundOfSent(JSON.stringify(body(8192))).usd;
    const db = fakeTrialDb({ capUsd: one * 2.5 });
    const up = jsonUpstream();
    const sg = trialWorker(db);
    await sg.admit(ownMission());
    const f = sg.modelFetch(M, up.inner as never);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await f(URL_MSG, post(body(8192)))).status);
    // the fake API reports a small charge, so each settle frees most of its bound: settle unknown (a cut answer) keeps the whole bound
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(2);
    const before = up.inner.mock.calls.length;
    const sg2 = trialWorker(fakeTrialDb({ capUsd: one * 0.5 }));
    await sg2.admit(ownMission());
    expect((await sg2.modelFetch(M, up.inner as never)(URL_MSG, post(body(8192)))).status).toBe(403);
    expect(up.inner.mock.calls.length).toBe(before);
    const s = sg2.finish(M);
    expect(s).toMatchObject({ refused: 1, refusal_reasons: { over_ceiling: 1 } });
  });

  it("a provider call whose bound is unknown is refused in enforce and never reaches the database", async () => {
    const db = fakeTrialDb();
    const sg = trialWorker(db);
    await sg.admit(ownMission());
    const b = await gateBefore(sg.context(M), { refuse: "no_safe_bound", detail: "no maximum for this route", op: "contextdev.unknown" });
    expect(b).toMatchObject({ proceed: false, reason: "no_safe_bound" });
    expect(db.trialCalls()).toHaveLength(0);
  });
});

describe("PR-B2 trial SHADOW (D-0612 G1, G4): the body is never rewritten, max_tokens is recorded, nothing is refused", () => {
  it("SDK proxy and direct requests: forwarded as sent, the SDK's own max_tokens recorded, no child cap", async () => {
    const db = fakeTrialDb({ limits: { mode: "shadow" }, capUsd: 0.000001 });
    const up = await streamUpstream();
    const sg = trialWorker(db, { upstreamBaseUrl: up.url, fetchFn: realFetch as never });
    await sg.admit(ownMission());
    expect(sg.context(M).mode).toBe("observe");
    const mg = sg.modelGateFor(M);
    expect(mg.mode).toBe("observe");
    const run = await mg.start();
    expect(run.childEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBeUndefined();
    expect((await childRequest(run.childEnv, body(32_000))).status).toBe(200);
    await run.close();
    expect(up.seen[0]).toBe(JSON.stringify(body(32_000)));
    expect(db.of("trial_call_reserve_atomic")[0].args).toMatchObject({ p_max_tokens: 32_000, p_model: MODEL_HAIKU });
    const json = jsonUpstream();
    const init = post(body(128_000));
    expect((await sg.modelFetch(M, json.inner as never)(URL_MSG, init)).status).toBe(200);
    expect(json.inner.mock.calls[0][1]?.body).toBe(init.body);
    expect(db.of("trial_call_reserve_atomic")[1].args).toMatchObject({ p_max_tokens: 128_000 });
    expect(trialModelBody).toBeDefined();
    await up.close();
  });

  it("the SDK proxy in OBSERVE ignores fillMaxTokens: a body with no max_tokens is forwarded as sent and noted as what enforce would refuse", async () => {
    const up = await streamUpstream();
    const events: string[] = [];
    const db = fakeTrialDb({ limits: { mode: "shadow" } });
    const g = createTrialSpendGate({ client: db.client, userId: USER, missionId: M, phase: "run", mode: "shadow" });
    const h = await startModelGate({ upstreamBaseUrl: up.url, apiKey: "k", gate: g, mode: "observe", missionId: M, maxOutputTokens: 8192, fillMaxTokens: true, fetchFn: realFetch as never, onEvent: (e) => events.push(e.type) });
    expect((await childRequest(h.childEnv, body(undefined))).status).toBe(200);
    await h.close();
    expect(up.seen[0]).toBe(JSON.stringify(body(undefined)));
    expect(events).toContain("model_gate.observed_refusal");
    await up.close();
  });

  it("a database error or a slow reply in shadow admits the call (sent, no record)", async () => {
    for (const reserve of ["error", "slow"] as const) {
      const db = fakeTrialDb({ limits: { mode: "shadow" }, reserve });
      const up = jsonUpstream();
      const sg = trialWorker(db);
      await sg.admit(ownMission());
      expect((await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(1000)))).status).toBe(200);
      expect(up.inner).toHaveBeenCalledTimes(1);
      expect(db.of("trial_call_settle_atomic")).toHaveLength(0);
    }
  });

  it("the SQL's own mode test: only 'enforce' enforces; a bad stored cap falls back to 8192", async () => {
    const db = fakeTrialDb({ limits: { mode: "Enforce", maxOutputTokens: "lots" } });
    expect(await readTrialStanding(db.client, { user_id: USER, created_by: USER })).toEqual({ trial: true, mode: "shadow", maxOutputTokens: 8192 });
  });
});

describe("PR-B2 fail-closed admit (PLAN.md §B5): an rpc error or a slow reply blocks every paid call of the mission", () => {
  for (const [name, o] of [["trial_account error", { account: "error" }], ["trial_account slow", { account: "slow" }], ["trial_limits error", { limits: "error" }]] as const) {
    it(name, async () => {
      const db = fakeTrialDb(o as Parameters<typeof fakeTrialDb>[0]);
      const up = jsonUpstream();
      const sg = trialWorker(db);
      expect(await sg.admit(ownMission())).toBe("blocked");
      expect(sg.active(M)).toBe(true);
      expect(sg.context(M)).toMatchObject({ gate: null, mode: "enforce" });
      expect((await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(1000)))).status).toBe(403);
      const b = await gateBefore(sg.context(M), { key: "p1", kind: "provider", op: "treg:x", boundUsd: 0.01, missionId: M, ttlSeconds: 60 });
      expect(b).toMatchObject({ proceed: false, reason: "gate_unavailable" });
      expect(sg.modelGateFor(M).mode).toBe("enforce");
      expect(up.inner).not.toHaveBeenCalled();
      expect(db.trialCalls()).toHaveLength(0);
    });
  }

  it("a reserve error or a slow reply in enforce refuses the call", async () => {
    for (const reserve of ["error", "slow"] as const) {
      const db = fakeTrialDb({ reserve });
      const up = jsonUpstream();
      const sg = trialWorker(db);
      await sg.admit(ownMission());
      expect((await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(1000)))).status).toBe(403);
      expect(up.inner).not.toHaveBeenCalled();
    }
  });
});

describe("PR-B2 chainGates: both reserve; when the second refuses, the first settles 0", () => {
  const recording = (inner: SpendGate) => {
    const log: string[] = [];
    const g: SpendGate = {
      reserve: async (r) => { log.push(`reserve:${r.key}`); return inner.reserve(r); },
      settle: async (id, a) => { log.push(`settle:${id}:${a}`); return inner.settle(id, a); },
      stop: async () => undefined,
    };
    return { g, log };
  };
  const req: ReserveRequest = { key: "k1", kind: "model", op: "model:x", boundUsd: 0.05, missionId: M, ttlSeconds: 60 };
  const T0 = Date.now();

  it("b refuses → a's reservation is settled at 0 and the refusal is b's; a refuses → b is never asked", async () => {
    const w = createMemorySpendGate();
    w.owner.issueGrant({ id: "g1", ceilingUsd: 1, perOpMaxUsd: 0.5, perMissionMaxUsd: 1, kinds: ["provider", "model"], opensAt: T0 - 60_000, closesAt: T0 + 3_600_000, issuedBy: "owner", reason: "b2" });
    const a = recording(w.gate);
    const db = fakeTrialDb({ capUsd: 0.01 });
    const b = createTrialSpendGate({ client: db.client, userId: USER, missionId: M, phase: "run", mode: "enforce" });
    const r = await chainGates(a.g, b).reserve(req);
    expect(r).toMatchObject({ ok: false, reason: "over_ceiling", detail: "trial:account_day" });
    expect(a.log).toEqual(["reserve:k1", expect.stringMatching(/^settle:.+:0$/)]);
    expect(w.owner.grant("g1")).toMatchObject({ reservedUsd: 0, spentUsd: 0 });
    const refusing: SpendGate = { reserve: async () => ({ ok: false, reason: "over_ceiling" }), settle: async () => ({ ok: false, reason: "unknown_reservation" }), stop: async () => undefined };
    const db2 = fakeTrialDb();
    const r2 = await chainGates(refusing, createTrialSpendGate({ client: db2.client, userId: USER, missionId: M, phase: "run", mode: "enforce" })).reserve(req);
    expect(r2).toMatchObject({ ok: false, reason: "over_ceiling" });
    expect(db2.calls).toHaveLength(0);
  });

  it("both admit → one settle settles both with the same charge", async () => {
    const w = createMemorySpendGate();
    w.owner.issueGrant({ id: "g1", ceilingUsd: 1, perOpMaxUsd: 0.5, perMissionMaxUsd: 1, kinds: ["provider", "model"], opensAt: T0 - 60_000, closesAt: T0 + 3_600_000, issuedBy: "owner", reason: "b2" });
    const db = fakeTrialDb();
    const c = chainGates(w.gate, createTrialSpendGate({ client: db.client, userId: USER, missionId: M, phase: "run", mode: "enforce" }));
    const r = await c.reserve(req);
    expect(r.ok).toBe(true);
    const s = await c.settle(r.ok ? r.reservationId : "", 0.02);
    expect(s).toMatchObject({ ok: true, countedUsd: 0.02 });
    expect(w.owner.grant("g1")).toMatchObject({ spentUsd: 0.02, reservedUsd: 0 });
    expect(db.settled.get("k1")).toBe(0.02);
  });

  it("through the worker: env ENFORCE + trial enforce at the cap → refused, the env grant keeps nothing", async () => {
    const w = createMemorySpendGate();
    w.owner.issueGrant({ id: "g1", ceilingUsd: 1, perOpMaxUsd: 0.5, perMissionMaxUsd: 1, kinds: ["provider", "model"], opensAt: T0 - 60_000, closesAt: T0 + 3_600_000, issuedBy: "owner", reason: "b2" });
    const db = fakeTrialDb({ capUsd: 0.000001 });
    const up = jsonUpstream();
    const sg = createWorkerSpendGate({ mode: "enforce", gate: w.gate, apiKey: "k", trial: { client: db.client, timeoutMs: 200 } });
    await sg.admit(ownMission());
    expect((await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(1000)))).status).toBe(403);
    expect(up.inner).not.toHaveBeenCalled();
    expect(w.owner.grant("g1")).toMatchObject({ reservedUsd: 0, spentUsd: 0 });
  });

  it("through the worker: env OBSERVE + trial enforce → the env refusal does not stop the call; the trial cap still does", async () => {
    const db = fakeTrialDb({ capUsd: 10 });
    const up = jsonUpstream();
    const sg = createWorkerSpendGate({ mode: "observe", gate: createMemorySpendGate().gate, apiKey: "k", trial: { client: db.client, timeoutMs: 200 } });
    await sg.admit(ownMission());
    expect(sg.context(M).mode).toBe("enforce");
    expect((await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(1000)))).status).toBe(200);
    expect(db.of("trial_call_reserve_atomic")).toHaveLength(1);
    expect(sg.summary(M).would_refuse).toBe(1);
  });

  it("a paying mission with the env gate on is exactly the round-62 path: 0 trial rpc per call", async () => {
    const w = createMemorySpendGate();
    w.owner.issueGrant({ id: "g1", ceilingUsd: 1, perOpMaxUsd: 0.5, perMissionMaxUsd: 1, kinds: ["provider", "model"], opensAt: T0 - 60_000, closesAt: T0 + 3_600_000, issuedBy: "owner", reason: "b2" });
    const db = fakeTrialDb({ account: false });
    const up = jsonUpstream();
    const sg = createWorkerSpendGate({ mode: "enforce", gate: w.gate, apiKey: "k", maxOutputTokens: 4000, trial: { client: db.client } });
    await sg.admit(ownMission());
    await sg.modelFetch(M, up.inner as never)(URL_MSG, post(body(128_000)));
    expect(JSON.parse(up.sent[0]).max_tokens).toBe(4000);
    expect(db.trialCalls()).toHaveLength(0);
  });
});

describe("PR-B2 settle: unknown charge keeps the bound; a settle of an unrecorded call is a no-op", () => {
  it("unknown charge → p_actual null; {trial:false} → no settle rpc", async () => {
    const db = fakeTrialDb();
    const g = createTrialSpendGate({ client: db.client, userId: USER, missionId: M, phase: "run", mode: "enforce" });
    const r = await g.reserve({ key: "u1", kind: "model", op: "model:x", boundUsd: 0.05, missionId: M, ttlSeconds: 60 });
    expect(await g.settle(r.ok ? r.reservationId : "", null)).toMatchObject({ ok: true, countedUsd: 0.05, overrunUsd: 0 });
    expect(db.of("trial_call_settle_atomic")[0].args).toEqual({ p_key: "u1", p_actual: null });
    const paying: TrialRpcClient = { rpc: (fn, args) => { db.calls.push({ fn, args }); return Promise.resolve({ data: { ok: true, trial: false }, error: null }); } };
    const g2 = createTrialSpendGate({ client: paying, userId: USER, missionId: M, phase: "run", mode: "enforce" });
    const before = db.calls.length;
    const r2 = await g2.reserve({ key: "u2", kind: "model", op: "model:x", boundUsd: 0.05, missionId: M, ttlSeconds: 60 });
    expect(r2.ok).toBe(true);
    await g2.settle(r2.ok ? r2.reservationId : "", 0.01);
    expect(db.calls.length - before).toBe(1);
    const ctx = { gate: g, mode: "enforce" as const };
    const b = await gateBefore(ctx, { key: "u3", kind: "chat", op: "chat", boundUsd: 0.01, missionId: M, ttlSeconds: 60 });
    await gateAfter(ctx, b, 0.5);
    expect(db.of("trial_call_reserve_atomic").at(-1)!.args).toMatchObject({ p_kind: "model" });
  });

  it("gatedModelFetch with no trial option is unchanged (no fill): a body without max_tokens is refused in enforce", async () => {
    const up = jsonUpstream();
    const w = createMemorySpendGate();
    const f = gatedModelFetch({ gate: w.gate, mode: "enforce" }, M, { inner: up.inner as never });
    expect((await f(URL_MSG, post(body(undefined)))).status).toBe(403);
    expect(up.inner).not.toHaveBeenCalled();
  });
});
