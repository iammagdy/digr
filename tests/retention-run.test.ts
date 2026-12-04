import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETENTION_DAYS, RETENTION_RPCS } from "../src/lib/retention/constants";
import { retentionDb, type RetentionDb, type RetentionRpc } from "../src/lib/retention/db";
import { handleRetentionCron } from "../src/lib/retention/handler";
import { errorCodeOf, liveRequested, pageOf, retentionModeOf, runRetentionDryRun } from "../src/lib/retention/run";

/**
 * DT-retention-90-job (D-0460, D-0461), Part B: the DRY-RUN runner. Fakes only (`fetch` throws). Synthetic ids and paths only.
 * RB = behaviour, RE = no raw error text anywhere (P0-3), RB7 = schema not applied yet (D-0461 P0-1).
 */
const fetchSpy = vi.fn(() => { throw new Error("a real call was attempted"); });
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); vi.stubEnv("CRON_SECRET", "cron-secret-fixture"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

const U = "00000000-0000-4000-8000-0000000000a1";
const LEAKS = ["msn_ret", "agent-missions/", "results/", "0000000000a1", "job_ret", "call_0001", "Object not found", "secret-path"];
type Call = { name: RetentionRpc; args: Record<string, unknown> };
const page = (scanned: number, next: string | null, extra: Record<string, unknown> = {}) =>
  [{ next_created: next ? "2026-08-01T00:00:00.123456+00:00" : null, next_id: next, scanned, eligible: scanned, objects: scanned * 2, blocked: {}, ...extra }];

/** A fake RetentionDb: answers per function name from a queue (or a function), records every call. */
function fakeDb(answers: Partial<Record<RetentionRpc, Array<unknown> | ((args: Record<string, unknown>) => unknown)>>) {
  const calls: Call[] = [];
  const db: RetentionDb = {
    async rpc(name, args) {
      calls.push({ name, args });
      const a = answers[name];
      const next = typeof a === "function" ? a(args) : a?.shift();
      if (next instanceof Error) throw next;
      if (next && typeof next === "object" && "then" in (next as object)) return next as Promise<{ data: unknown; error: unknown }>;
      return (next ?? { data: null, error: null }) as { data: unknown; error: unknown };
    },
  };
  return { db, calls };
}
const ok = (data: unknown) => ({ data, error: null });
const req = (url = "https://app.example/api/cron/retention", secret: string | null = "cron-secret-fixture") =>
  new NextRequest(url, { headers: secret ? { authorization: `Bearer ${secret}` } : {} });
const allText = (spies: Array<ReturnType<typeof vi.spyOn>>, ...more: unknown[]) =>
  JSON.stringify([...spies.flatMap((s) => s.mock.calls), ...more]);

describe("RB1 modes and page size", () => {
  it("only `off` stops; unset, empty, `live` and anything else run the dry run; live is only recorded", () => {
    for (const v of [undefined, "", "live", "LIVE ", "yes", "dry_run"]) expect(retentionModeOf(v), String(v)).toBe("dry_run");
    for (const v of ["off", " OFF "]) expect(retentionModeOf(v)).toBe("off");
    expect([liveRequested("live"), liveRequested(" LIVE "), liveRequested(undefined), liveRequested("yes")]).toEqual([true, true, false, false]);
    expect([pageOf("0"), pageOf("abc"), pageOf("999"), pageOf("10"), pageOf(undefined), pageOf("1.5"), pageOf("200")]).toEqual([50, 50, 50, 10, 50, 50, 200]);
  });
});

describe("RB2 paging", () => {
  it("follows the cursor exactly (microseconds kept as text), sums every page and finishes once with complete = true", async () => {
    const { db, calls } = fakeDb({
      retention_run_start: [ok(7)],
      retention_dry_run_missions: [ok(page(3, "msn_retpage02")), ok(page(3, "msn_retpage05")), ok(page(1, "msn_retpage06", { blocked: { too_recent: 1 } }))],
      retention_dry_run_jobs: [ok(page(0, null))],
      retention_run_finish: [ok(null)],
    });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const c = await runRetentionDryRun(db, { page: 3, liveRequested: false, nowMs: Date.parse("2026-12-05T00:00:00Z") });
    const pages = calls.filter((x) => x.name === "retention_dry_run_missions").map((x) => [x.args.p_after_created, x.args.p_after_id]);
    expect(pages).toEqual([[null, null], ["2026-08-01T00:00:00.123456+00:00", "msn_retpage02"], ["2026-08-01T00:00:00.123456+00:00", "msn_retpage05"]]);
    expect(c).toMatchObject({ complete: true, pages: 4, mission_roots_scanned: 7, mission_roots_eligible: 7, mission_objects: 14, jobs_scanned: 0, blocked: { too_recent: 1 }, error_count: 0 });
    const fin = calls.find((x) => x.name === "retention_run_finish")!;
    expect(fin.args.p_run).toBe(7);
    expect(fin.args.p_counts).toEqual({ complete: true, pages: 4, mission_roots_scanned: 7, mission_roots_eligible: 7, mission_objects: 14, jobs_scanned: 0, jobs_eligible: 0, job_objects: 0, error_count: 0, blocked: { too_recent: 1 }, errors: {} });
    expect(calls.map((x) => x.name).filter((n, i, a) => a.indexOf(n) === i)).toEqual(["retention_run_start", "retention_dry_run_missions", "retention_dry_run_jobs", "retention_run_finish"]);
  });
});

describe("RB3 budget and per-call deadline", () => {
  it("with less than one call deadline + the finish reserve left, no page is read and the run is still finished with complete = false", async () => {
    let t = 0;
    const { db, calls } = fakeDb({ retention_run_start: [ok(1)], retention_run_finish: [ok(null)] });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const c = await runRetentionDryRun(db, { page: 50, liveRequested: false, nowMs: Date.now(), budgetMs: 9_999, now: () => t });
    expect(calls.map((x) => x.name)).toEqual(["retention_run_start", "retention_run_finish"]);
    expect(c.complete).toBe(false);
    expect((calls[1].args.p_counts as { complete: boolean }).complete).toBe(false);
  });
  it("a page that never answers is abandoned at 8 s (its signal is aborted), counted rpc_timeout, and the jobs kind is not started", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const { db, calls } = fakeDb({
      retention_run_start: [ok(1)],
      retention_dry_run_missions: [new Promise(() => undefined)],
      retention_run_finish: [ok(null)],
    });
    const rpc = db.rpc.bind(db);
    db.rpc = (n, a, s) => { if (n === "retention_dry_run_missions") seen = s; return rpc(n, a, s); };
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const run = runRetentionDryRun(db, { page: 50, liveRequested: false, nowMs: Date.now(), budgetMs: 45_000, now: () => 0 });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(calls.map((x) => x.name)).toEqual(["retention_run_start", "retention_dry_run_missions"]);
    await vi.advanceTimersByTimeAsync(2);
    const c = await run;
    expect(seen?.aborted).toBe(true);
    expect(c.errors).toEqual({ rpc_timeout: 1 });
    expect(c.complete).toBe(false);
    expect(calls.map((x) => x.name)).toEqual(["retention_run_start", "retention_dry_run_missions", "retention_run_finish"]);
  });
});

describe("RB4 cutoff", () => {
  it("sends now − 90 days exactly; 90 is the published promise", async () => {
    const nowMs = Date.parse("2026-12-05T02:30:00.000Z");
    const { db, calls } = fakeDb({ retention_run_start: [ok(1)], retention_dry_run_missions: [ok(page(0, null))], retention_dry_run_jobs: [ok(page(0, null))], retention_run_finish: [ok(null)] });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    await runRetentionDryRun(db, { page: 50, liveRequested: false, nowMs });
    for (const c of calls.filter((x) => x.name !== "retention_run_finish")) expect(c.args.p_cutoff, c.name).toBe("2026-09-06T02:30:00.000Z");
    expect(RETENTION_DAYS).toBe(90);
    expect(readFileSync("src/lib/legalText.ts", "utf8")).toContain("٩٠ يومًا");
  });
});

describe("RB5 the route", () => {
  const counted = () => fakeDb({ retention_run_start: [ok(1)], retention_dry_run_missions: [ok(page(0, null))], retention_dry_run_jobs: [ok(page(0, null))], retention_run_finish: [ok(null)] });
  beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => undefined); });
  it("a missing or wrong secret is 401 and nothing is called", async () => {
    const { db, calls } = counted();
    for (const r of [req(undefined, null), req(undefined, "wrong-secret-fixtur")]) expect((await handleRetentionCron(r, () => db, {})).status).toBe(401);
    expect(calls).toEqual([]);
  });
  it("`off` calls nothing at all", async () => {
    const make = vi.fn(() => counted().db);
    const res = await handleRetentionCron(req(), make, { RETENTION_MODE: "off" });
    expect(await res.json()).toEqual({ success: true, mode: "off" });
    expect(make).not.toHaveBeenCalled();
  });
  it("a query asking for live/purge changes nothing; RETENTION_MODE=live runs the same dry run and only records the request", async () => {
    const seq = async (url: string, env: Record<string, string | undefined>) => {
      const f = counted();
      const res = await handleRetentionCron(req(url), () => f.db, env);
      // the cutoff follows the clock (ms apart between runs); everything else must be identical
      return { body: await res.json(), calls: f.calls.map((c) => ({ name: c.name, args: { ...c.args, p_cutoff: typeof c.args.p_cutoff } as Record<string, unknown> })) };
    };
    const plain = await seq("https://app.example/api/cron/retention", {});
    const query = await seq("https://app.example/api/cron/retention?mode=live&purge=1&RETENTION_MODE=live", {});
    const live = await seq("https://app.example/api/cron/retention", { RETENTION_MODE: "live" });
    expect(plain.body.mode).toBe("dry_run");
    expect(query.calls).toEqual(plain.calls);
    expect(live.calls.map((c) => c.name)).toEqual(plain.calls.map((c) => c.name));
    expect(live.calls[0].args.p_live_requested).toBe(true);
    expect(plain.calls[0].args.p_live_requested).toBe(false);
    expect(live.body).toMatchObject({ mode: "dry_run", live_requested: true });
  });
});

describe("RB6 only allowlisted blocker codes are merged", () => {
  it("a path-like key from the server is dropped", async () => {
    const { db, calls } = fakeDb({
      retention_run_start: [ok(1)],
      retention_dry_run_missions: [ok(page(1, null, { blocked: { too_recent: 2, "agent-missions/msn_ret00001/x": 1, job_open: "3" } }))],
      retention_dry_run_jobs: [ok(page(0, null))], retention_run_finish: [ok(null)],
    });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    await runRetentionDryRun(db, { page: 50, liveRequested: false, nowMs: Date.now() });
    expect((calls.at(-1)!.args.p_counts as { blocked: unknown }).blocked).toEqual({ too_recent: 2 });
  });
});

describe("RB7 the schema is not applied yet (D-0461): every function is missing", () => {
  it("the route answers 200 with rpc_error counted, calls nothing after the failed start, counts nothing, and echoes no raw text", async () => {
    const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function public.retention_run_start(p_cutoff, p_live_requested, p_page_limit) in the schema cache", details: "Searched for agent-missions/msn_ret00001/secret-path", hint: null } };
    const { db, calls } = fakeDb({ retention_run_start: () => missing, retention_dry_run_missions: () => missing, retention_dry_run_jobs: () => missing, retention_run_finish: () => missing });
    const spies = [vi.spyOn(console, "info").mockImplementation(() => undefined), vi.spyOn(console, "error").mockImplementation(() => undefined), vi.spyOn(console, "warn").mockImplementation(() => undefined), vi.spyOn(console, "log").mockImplementation(() => undefined)];
    const res = await handleRetentionCron(req(), () => db, {});
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, mode: "dry_run", complete: false, errors: { rpc_error: 1 }, error_count: 1, mission_roots_scanned: 0, jobs_scanned: 0, pages: 0 });
    expect(calls.map((c) => c.name)).toEqual(["retention_run_start"]);
    expect(allText(spies, body)).not.toMatch(/schema cache|retention_run_start\(|secret-path|msn_ret/);
  });
});

describe("RE: no raw error text reaches the audit, the console or the response (P0-3)", () => {
  const spiesOn = () => (["info", "error", "warn", "log", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined));
  const leakFree = (text: string) => { for (const l of LEAKS) expect(text, l).not.toContain(l); };

  it("RE1 a page error carrying a path in message and details → only {rpc_error: 1} in the audit, nothing raw anywhere", async () => {
    const spies = spiesOn();
    const { db, calls } = fakeDb({
      retention_run_start: [ok(1)],
      retention_dry_run_missions: [{ data: null, error: { message: "Object not found: agent-missions/msn_ret00001/raw/call_0001.json", details: `results/${U}/job_ret00001/x.xlsx`, hint: null, code: "XX000" } }],
      retention_dry_run_jobs: [ok(page(0, null))], retention_run_finish: [ok(null)],
    });
    const res = await handleRetentionCron(req(), () => db, {});
    const body = await res.json();
    const fin = calls.find((c) => c.name === "retention_run_finish")!;
    expect((fin.args.p_counts as { errors: unknown }).errors).toEqual({ rpc_error: 1 });
    leakFree(allText(spies, body, fin.args));
  });
  it("RE2 thrown errors with paths: an Error → rpc_error, a string → unexpected, an AbortError → rpc_timeout; nothing raw anywhere", async () => {
    const spies = spiesOn();
    const abort = Object.assign(new Error(`aborted while reading agent-missions/msn_ret00001/secret-path`), { name: "AbortError" });
    const { db, calls } = fakeDb({
      retention_run_start: [ok(1)],
      retention_dry_run_missions: [new Error(`boom at agent-missions/msn_ret00001/raw/call_0001.json for ${U}`)],
      retention_dry_run_jobs: [ok(page(0, null))], retention_run_finish: [ok(null)],
    });
    const r1 = await runRetentionDryRun(db, { page: 50, liveRequested: false, nowMs: Date.now() });
    expect(r1.errors).toEqual({ rpc_error: 1 });
    const thrower = (value: unknown): RetentionDb => ({ async rpc(name) { if (name === "retention_run_start") throw value; return ok(null); } });
    const r2 = await runRetentionDryRun(thrower(`results/${U}/job_ret00001/secret-path`), { page: 50, liveRequested: false, nowMs: Date.now() });
    expect(r2.errors).toEqual({ unexpected: 1 });
    const r3 = await runRetentionDryRun(thrower(abort), { page: 50, liveRequested: false, nowMs: Date.now() });
    expect(r3.errors).toEqual({ rpc_timeout: 1 });
    leakFree(allText(spies, r1, r2, r3, calls.map((c) => c.args)));
  });
  it("RE3 an error thrown OUTSIDE the rpc wrapper (building the client) → 500 with the constant body; the console holds only a code", async () => {
    const spies = spiesOn();
    const res = await handleRetentionCron(req(), () => { throw new Error(`Missing key while opening agent-missions/msn_ret00001/secret-path for ${U}`); }, {});
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"success":false,"error":"retention_failed"}');
    const text = allText(spies);
    leakFree(text);
    expect(spies[1].mock.calls).toEqual([["[retention] failed", "rpc_error"]]);
  });
  it("RE3b a start-rpc error is counts, not a 500", async () => {
    spiesOn();
    const { db } = fakeDb({ retention_run_start: [{ data: null, error: { code: "42501", message: "permission denied for agent-missions/msn_ret00001", hint: null } }] });
    const res = await handleRetentionCron(req(), () => db, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, errors: { db_permission: 1 }, complete: false });
  });
  it("RE4 errorCodeOf reads only name, code and hint: message/details/stack getters that throw are never touched", () => {
    const touched: string[] = [];
    const e = new Proxy({}, { get(_t, k) { touched.push(String(k)); if (k === "message" || k === "details" || k === "stack") throw new Error("read"); return k === "code" ? "P0001" : k === "hint" ? "retention_guard_cutoff" : undefined; } });
    expect(errorCodeOf(e)).toBe("cutoff_guard");
    expect(touched.sort()).toEqual(["code", "hint", "name"]);
    expect(errorCodeOf({ code: "57014" })).toBe("db_timeout");
    expect(errorCodeOf({ code: "23514" })).toBe("bad_counts");
    expect(errorCodeOf({ code: "P0001", hint: "retention_guard_limit" })).toBe("bad_limit");
    expect(errorCodeOf({ code: "P0001", hint: "something else" })).toBe("rpc_error");
    expect(errorCodeOf(null)).toBe("unexpected");
  });
});

describe("retentionDb: the narrow door", () => {
  it("passes the abort signal to the builder and refuses any name outside the four", async () => {
    const seen: Array<[string, unknown]> = [];
    const client = { rpc: (fn: string, args: Record<string, unknown>) => ({ abortSignal: (s: AbortSignal) => { seen.push([fn, s]); return Promise.resolve(ok(args)); } }) };
    const db = retentionDb(client);
    const signal = new AbortController().signal;
    for (const n of RETENTION_RPCS) await db.rpc(n, {}, signal);
    expect(seen.map((s) => s[0])).toEqual([...RETENTION_RPCS]);
    expect(seen.every((s) => s[1] === signal)).toBe(true);
    await expect(db.rpc("retention_purge_mission" as RetentionRpc, {}, signal)).rejects.toThrow("retention_rpc_forbidden");
    expect(Object.keys(db)).toEqual(["rpc"]);
  });
});
