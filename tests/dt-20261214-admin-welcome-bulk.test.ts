import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DT-20261214-welcome-grant-admin W3a: the two bulk routes of the «منح الترحيب» tab (preview and run).
 * Non-admin 403 with no database call; the session's admin id only; the run grants in the sorted order, one call per account, stops at the
 * first list-wide refusal and reports what it did not try; `resume` skips the start (P2-7); bodies and logs hold ids, codes and counts only
 * (no '@'). The SQL rules themselves are proven by tests/sql/welcome-grant-bulk.local-pg.test.ts.
 */
const state = vi.hoisted(() => ({
  user: null as any,
  rpcCalls: [] as Array<{ fn: string; args: any }>,
  rpcImpl: null as null | ((fn: string, args: any) => { data: any; error: any }),
  audits: [] as any[],
}));

vi.mock("../src/lib/supabase/server", () => {
  const client = {
    rpc: async (fn: string, args: any) => { state.rpcCalls.push({ fn, args }); return state.rpcImpl ? state.rpcImpl(fn, args) : { data: null, error: null }; },
    from: (table: string) => ({ insert: async (row: any) => { if (table === "admin_audit_log") state.audits.push(row); return { error: null }; } }),
  };
  return {
    createServerSideClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }),
    createAdminClient: () => client,
  };
});

import { POST as previewRoute } from "../src/app/api/admin/welcome-grants/bulk/preview/route";
import { POST as runRoute } from "../src/app/api/admin/welcome-grants/bulk/run/route";

const ADMIN = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "boss@diger.test", app_metadata: { role: "admin" }, user_metadata: {} };
const U = ["33333333-3333-4333-8333-333333333333", "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const SORTED = [...U].sort();
const HASH = "a".repeat(64);
const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const preview = (body: Record<string, unknown> = {}) => previewRoute(post("/api/admin/welcome-grants/bulk/preview", { userIds: U, ...body }));
const run = (body: Record<string, unknown> = {}) =>
  runRoute(post("/api/admin/welcome-grants/bulk/run", { listHash: HASH, userIds: U, reasonCode: "eligible_old_account", note: "", ...body }));
const granted = (points = 300) => ({ data: { granted: true, points, over_cap: false, ledger_id: "signup_x" }, error: null });
const refused = (reason: string) => ({ data: { granted: false, reason }, error: null });
const started = { data: { ok: true, list_hash: HASH, count: 3 }, error: null };
const grantCalls = () => state.rpcCalls.filter((c) => c.fn === "admin_bulk_grant_one");

let logs: string[] = [];
beforeEach(() => {
  state.user = ADMIN;
  state.rpcCalls = [];
  state.audits = [];
  state.rpcImpl = null;
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  }
});
afterEach(() => vi.restoreAllMocks());

async function read(res: Response) {
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}
/** No address anywhere: not in the body, not in a log line (the database rows below carry addresses on purpose). */
function expectNoAddress(text: string) {
  expect(text).not.toContain("@");
  for (const line of logs) expect(line).not.toContain("@");
}

describe("W3a bulk: who may call", () => {
  for (const [name, call] of [["preview", preview], ["run", run]] as const) {
    it(`${name}: a signed-in non-admin gets 403 and no database function is called`, async () => {
      state.user = { id: "44444444-4444-4444-8444-444444444444", email: "c@x.test", app_metadata: { role: "user" }, user_metadata: { role: "admin" } };
      expect((await call({ adminId: ADMIN.id })).status).toBe(403);
      expect(state.rpcCalls).toEqual([]);
      expect(state.audits).toEqual([]);
    });
    it(`${name}: no session gets 401`, async () => {
      state.user = null;
      expect((await call()).status).toBe(401);
      expect(state.rpcCalls).toEqual([]);
    });
  }

  it("the admin id sent to the database is the session's, never one from the body", async () => {
    state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? started : granted());
    await preview({ adminId: "55555555-5555-4555-8555-555555555555" });
    await run({ adminId: "55555555-5555-4555-8555-555555555555" });
    expect(state.rpcCalls.length).toBeGreaterThan(1);
    for (const c of state.rpcCalls) expect(c.args.p_admin_id).toBe(ADMIN.id);
  });

  it("the database's not_admin answer is a 403 and stops the run before any grant", async () => {
    state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? { data: { ok: false, reason: "not_admin" }, error: null } : granted());
    const { status, body } = await read(await run());
    expect(status).toBe(403);
    expect(body.reason).toBe("not_admin");
    expect(grantCalls()).toEqual([]);
  });
});

describe("W3a bulk preview", () => {
  it("returns the list hash (P2-11 copy step), the sorted ids and the skipped ones with codes; no address even if the database sends one", async () => {
    state.rpcImpl = () => ({
      data: {
        ok: true, list_hash: HASH, user_ids: SORTED.slice(0, 2), count: 2, points_each: 300, total_points: 600, remaining_today: 7,
        confirmed: false, expires_at: "2026-12-14T10:10:00Z",
        skipped: [{ user_id: SORTED[2], reason: "paid_account", email: "victim@example.com" }, { user_id: "x@y", reason: "guest_or_internal" }],
      },
      error: null,
    });
    const { status, body, text } = await read(await preview());
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, listHash: HASH, userIds: SORTED.slice(0, 2), count: 2, pointsEach: 300, points: 600, remainingToday: 7, confirmed: false });
    expect(body.skipped).toEqual([{ userId: SORTED[2], reason: "paid_account", messageAr: expect.any(String) }]);
    expect(state.rpcCalls).toEqual([{ fn: "admin_bulk_preview", args: { p_admin_id: ADMIN.id, p_user_ids: U } }]);
    expectNoAddress(text);
  });

  it("a refusal keeps its fixed code; an unknown database reason becomes 'other'", async () => {
    for (const [raw, want, status] of [["too_many", "too_many", 400], ["none_eligible", "none_eligible", 400], ["no_start_date", "no_start_date", 400],
      ["boom@example.com", "other", 400]] as const) {
      state.rpcImpl = () => ({ data: { ok: false, reason: raw }, error: null });
      const { status: s, body, text } = await read(await preview());
      expect([s, body.reason]).toEqual([status, want]);
      expect(body.listHash).toBeNull();
      expectNoAddress(text);
    }
  });

  it("refuses an empty list, a non-uuid id and an oversized body without calling the database", async () => {
    for (const userIds of [[], ["not-a-uuid"], Array.from({ length: 101 }, () => U[0]), "x"]) {
      expect((await preview({ userIds })).status).toBe(400);
    }
    expect(state.rpcCalls).toEqual([]);
  });

  it("a missing migration is a 503; a database error is a 500 with its code only", async () => {
    state.rpcImpl = () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function public.admin_bulk_preview" } });
    expect((await preview()).status).toBe(503);
    state.rpcImpl = () => ({ data: null, error: { code: "XX000", message: "secret detail a@b.c" } });
    const { status, text } = await read(await preview());
    expect(status).toBe(500);
    expectNoAddress(text);
    expect(logs.some((l) => l.includes("code=XX000"))).toBe(true);
  });
});

describe("W3a bulk run", () => {
  it("starts once, then ONE grant call per account in the sorted order, with the same sorted list every time", async () => {
    state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? started : granted());
    const { status, body, text } = await read(await run({ note: " ملاحظة ", overrideCap: true, overrideReason: " حملة " }));
    expect(status).toBe(200);
    expect(state.rpcCalls.map((c) => c.fn)).toEqual(["admin_bulk_start", ...SORTED.map(() => "admin_bulk_grant_one")]);
    expect(state.rpcCalls[0].args).toEqual({ p_admin_id: ADMIN.id, p_list_hash: HASH, p_user_ids: SORTED });
    expect(grantCalls().map((c) => c.args.p_user_id)).toEqual(SORTED);
    for (const c of grantCalls()) {
      expect(c.args).toMatchObject({ p_list_hash: HASH, p_user_ids: SORTED, p_reason_code: "eligible_old_account", p_note: "ملاحظة",
        p_override_cap: true, p_override_reason: "حملة" });
    }
    expect(body).toMatchObject({ ok: true, granted: 3, replayed: 0, refused: [], notAttempted: 0, points: 900 });
    expect(state.audits).toHaveLength(1);
    expectNoAddress(text);
  });

  it("per-account refusals are reported with codes and the run goes on", async () => {
    state.rpcImpl = (fn, args) => {
      if (fn === "admin_bulk_start") return started;
      if (args.p_user_id === SORTED[0]) return refused("paid_account");
      if (args.p_user_id === SORTED[1]) return refused("already_granted");
      return granted();
    };
    const { body, text } = await read(await run());
    expect(grantCalls()).toHaveLength(3);
    expect(body).toMatchObject({ ok: true, granted: 1, notAttempted: 0 });
    expect(body.refused).toEqual([
      { userId: SORTED[0], reason: "paid_account", messageAr: expect.any(String) },
      { userId: SORTED[1], reason: "already_granted", messageAr: expect.any(String) },
    ]);
    expectNoAddress(text);
  });

  for (const stop of ["daily_cap", "token_expired", "list_not_confirmed", "disabled"]) {
    it(`stops at the first '${stop}' and reports the accounts it did not try`, async () => {
      state.rpcImpl = (fn, args) => (fn === "admin_bulk_start" ? started : args.p_user_id === SORTED[0] ? granted() : refused(stop));
      const { status, body } = await read(await run());
      expect(status).toBe(400);
      expect(grantCalls()).toHaveLength(2);
      expect(body).toMatchObject({ ok: false, reason: stop, granted: 1, refused: [], notAttempted: 2 });
    });
  }

  for (const reason of ["token_mismatch", "token_expired", "list_not_confirmed"]) {
    it(`a start refused with '${reason}' grants nothing`, async () => {
      state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? { data: { ok: false, reason }, error: null } : granted());
      const { body } = await read(await run());
      expect(body).toMatchObject({ ok: false, reason, granted: 0, notAttempted: 3 });
      expect(grantCalls()).toEqual([]);
      expect(state.audits).toEqual([]);
    });
  }

  it("resume skips the start: the same token re-runs, replays count apart from new grants (P2-7)", async () => {
    state.rpcImpl = (fn, args) => (fn === "admin_bulk_start" ? started
      : args.p_user_id === SORTED[2] ? granted() : { data: { granted: true, points: 300, replay: true }, error: null });
    const { body } = await read(await run({ resume: true }));
    expect(state.rpcCalls.map((c) => c.fn)).not.toContain("admin_bulk_start");
    expect(body).toMatchObject({ ok: true, granted: 1, replayed: 2, points: 300 });
  });

  // HoCR W3a P2-3: only the JSON value true overrides the cap or resumes; a truthy look-alike is "no".
  for (const truthy of ["true", 1, "yes", {}, [true]] as unknown[]) {
    it(`overrideCap ${JSON.stringify(truthy)} is not an override: every grant call sends false`, async () => {
      state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? started : granted());
      await run({ overrideCap: truthy, overrideReason: "حملة" });
      expect(grantCalls()).toHaveLength(3);
      for (const c of grantCalls()) expect(c.args.p_override_cap).toBe(false);
    });
    it(`resume ${JSON.stringify(truthy)} is not a resume: the run starts first`, async () => {
      state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? started : granted());
      await run({ resume: truthy });
      expect(state.rpcCalls.map((c) => c.fn)).toEqual(["admin_bulk_start", ...SORTED.map(() => "admin_bulk_grant_one")]);
    });
  }

  it("a database error mid-run stops with a 500, keeps the counts, and logs the code only", async () => {
    state.rpcImpl = (fn, args) => (fn === "admin_bulk_start" ? started
      : args.p_user_id === SORTED[1] ? { data: null, error: { code: "40001", message: "x@y.z" } } : granted());
    const { status, body, text } = await read(await run());
    expect(status).toBe(500);
    expect(body).toMatchObject({ ok: false, reason: "failed", granted: 1, notAttempted: 2 });
    expectNoAddress(text);
    expect(logs.some((l) => l.includes("code=40001"))).toBe(true);
  });

  it("refuses a bad hash, an empty or >50 list and non-uuid ids without calling the database", async () => {
    for (const body of [{ listHash: "ABC" }, { listHash: HASH.toUpperCase() }, { userIds: [] }, { userIds: ["nope"] },
      { userIds: Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`) }]) {
      expect((await run(body)).status).toBe(400);
    }
    expect(state.rpcCalls).toEqual([]);
  });

  it("the log line is one fixed code and counts", async () => {
    state.rpcImpl = (fn) => (fn === "admin_bulk_start" ? started : granted());
    await run();
    expect(logs.filter((l) => l.startsWith("[money:admin_bulk_run]"))).toEqual(["[money:admin_bulk_run] reason=done granted=3 replayed=0 over_cap=0 refused=0 not_attempted=0"]);
  });
});
