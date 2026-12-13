import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createScratchDb, scratchPgTarget, type ScratchDb } from "./sql/localPg";

/**
 * DT-20261213-trial-points PR-A2 (PLAN test 2b): the REAL route handlers (POST /api/trial/grant, GET /api/wallet/balance,
 * GET /api/cron/signup-bonus) against the REAL migrations in a scratch Postgres (DIGR_TEST_PG). The Supabase clients are a thin
 * adapter that turns rpc / from().select() into SQL on that database as service_role; e-mail is a fake sendPlatformEmail.
 * Skipped without a scratch database.
 */
const state = vi.hoisted(() => ({
  db: null as null | { sqlAsync: (s: string) => Promise<string> },
  sessionUser: null as null | Record<string, unknown>,
  sent: [] as { template: string; to: string; vars: Record<string, string>; key?: string }[],
  rpcCalls: [] as string[],
  /** test switches: the sign-in service fails, the grant rpc hangs, every rpc of this name answers {error} */
  authDown: false,
  hangGrant: false,
  failRpc: "" as string,
}));

const lit = (v: unknown): string => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return v.length ? `ARRAY[${v.map(lit).join(",")}]` : "'{}'";
  return `'${String(v).replace(/'/g, "''")}'`;
};
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad identifier ${s}`);
  return s;
};

/** service_role SQL over the scratch database, shaped like a supabase-js client (only what these routes use). */
function pgAdmin() {
  const run = async (sql: string) => state.db!.sqlAsync(`SET ROLE service_role; ${sql}`);
  const builder = (table: string) => {
    const where: string[] = [];
    let cols = "*";
    let order = "";
    let limit = "";
    let unsupported = false;
    let single = false;
    const b: any = {
      select: (c = "*") => { cols = c.split(",").map((x) => ident(x.trim())).join(", "); return b; },
      eq: (c: string, v: unknown) => { where.push(`${ident(c)} = ${lit(v)}`); return b; },
      is: (c: string, v: null) => { where.push(`${ident(c)} is ${v === null ? "null" : lit(v)}`); return b; },
      in: (c: string, v: unknown[]) => { where.push(v.length ? `${ident(c)} in (${v.map(lit).join(",")})` : "false"); return b; },
      not: (c: string, op: string, v: unknown) => { if (op !== "is" || v !== null) unsupported = true; where.push(`${ident(c)} is not null`); return b; },
      lte: (c: string, v: unknown) => { where.push(`${ident(c)} <= ${lit(v)}`); return b; },
      lt: (c: string, v: unknown) => { where.push(`${ident(c)} < ${lit(v)}`); return b; },
      gte: (c: string, v: unknown) => { where.push(`${ident(c)} >= ${lit(v)}`); return b; },
      or: () => { unsupported = true; return b; }, // the watchdog's stale-jobs filter: no stale jobs in this database
      order: (c: string, o?: { ascending?: boolean }) => { order = ` order by ${ident(c)} ${o?.ascending === false ? "desc" : "asc"}`; return b; },
      limit: (n: number) => { limit = ` limit ${Number(n)}`; return b; },
      maybeSingle: () => { single = true; return b; },
      single: () => { single = true; return b; },
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
      delete: () => ({ eq: async () => ({ data: null, error: null }) }),
      then: (res: (v: any) => unknown, rej?: (e: unknown) => unknown) => {
        const p = (async () => {
          if (unsupported) return { data: single ? null : [], error: null };
          const sql = `select coalesce(jsonb_agg(t), '[]') from (select ${cols} from public.${ident(table)}${where.length ? ` where ${where.join(" and ")}` : ""}${order}${limit}) t`;
          try {
            const rows = JSON.parse((await run(sql)).split("\n").pop() || "[]");
            return { data: single ? rows[0] ?? null : rows, error: null };
          } catch (e: any) {
            return { data: null, error: { message: String(e?.message || e) } };
          }
        })();
        return p.then(res, rej);
      },
    };
    return b;
  };
  return {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      state.rpcCalls.push(name);
      if (name === state.failRpc) return { data: null, error: { message: "scratch rpc down" } };
      if (name === "grant_signup_bonus_atomic" && state.hangGrant) return new Promise(() => {});
      const params = Object.entries(args).map(([k, v]) => `${ident(k)} => ${k === "p_ids" ? `${lit(v)}::bigint[]` : lit(v)}`).join(", ");
      try {
        const out = await run(`select to_jsonb(public.${ident(name)}(${params}))`);
        return { data: JSON.parse(out.split("\n").pop() || "null"), error: null };
      } catch (e: any) {
        return { data: null, error: { message: String(e?.message || e) } };
      }
    },
    from: builder,
    auth: {
      admin: {
        getUserById: async (id: string) => {
          if (state.authDown) return { data: { user: null }, error: { message: "auth down" } };
          const out = await state.db!.sqlAsync(`select json_build_object('id', id, 'email', email, 'email_confirmed_at', email_confirmed_at, 'banned_until', banned_until) from auth.users where id = ${lit(id)}`);
          return { data: { user: out ? JSON.parse(out) : null }, error: null };
        },
        listUsers: async () => ({ data: { users: [] }, error: null }),
        deleteUser: async () => ({ error: null }),
      },
    },
    storage: { from: () => ({ list: async () => ({ data: [] }), remove: async () => ({}) }) },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createServerSideClient: vi.fn(async () => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: state.sessionUser }, error: state.sessionUser ? null : { message: "no session" } })) },
  })),
  createAdminClient: vi.fn(() => pgAdmin()),
}));
vi.mock("@/lib/server/sendPlatformEmail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/server/sendPlatformEmail")>()),
  sendPlatformEmail: vi.fn(async (template: string, to: string, vars: Record<string, string>, key?: string) => {
    state.sent.push({ template, to, vars, key });
    return { ok: true };
  }),
}));

import { POST as grantPOST } from "../src/app/api/trial/grant/route";
import { GET as balanceGET } from "../src/app/api/wallet/balance/route";
import { GET as cronGET } from "../src/app/api/cron/signup-bonus/route";
import { buildGrantAlertVars, resetSignupBonusAlertMemory, SIGNUP_BONUS_DASHBOARD_TIMEOUT_MS } from "../src/lib/server/signupBonus";

const FAULT = "bh_scratch_fault";
let seq = 0;
const nextId = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, "0")}`;

describe.skipIf(!scratchPgTarget())("trial grant through the real routes (verify call, dashboard retry, cron sweep + one alert)", () => {
  let db: ScratchDb;
  const ENV0 = { alert: process.env.ADMIN_ALERT_EMAIL, cron: process.env.CRON_SECRET };
  beforeAll(() => {
    db = createScratchDb();
    state.db = db;
    db.sql(`UPDATE public.settings_private SET value = 'true'::jsonb WHERE key = 'signup_bonus_enabled'`);
    // PR-B1 (D-0612 G6): the grant also needs trial_limits.mode = 'enforce'; the migration writes 'shadow'.
    db.sql(`UPDATE public.settings_private SET value = value || '{"mode":"enforce"}'::jsonb WHERE key = 'trial_limits'`);
    // A high cap so the D-0609 early warning (half the cap) only appears in the test that asks for it.
    db.sql(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    db.sql(`CREATE SEQUENCE public.${FAULT}_seq; CREATE TABLE public.${FAULT}_arm (at bigint NOT NULL)`);
    db.sql(`CREATE OR REPLACE FUNCTION public.${FAULT}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id LIKE 'signup\\_%' AND nextval('public.${FAULT}_seq') = (SELECT max(at) FROM public.${FAULT}_arm) THEN
          RAISE EXCEPTION 'scratch fault' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END $$`);
    db.sql(`CREATE TRIGGER ${FAULT} BEFORE INSERT ON public.credit_ledger FOR EACH ROW EXECUTE FUNCTION public.${FAULT}()`);
    process.env.CRON_SECRET = "scratch-cron-secret";
  }, 180000);
  afterAll(() => {
    db?.drop();
    if (ENV0.alert === undefined) delete process.env.ADMIN_ALERT_EMAIL; else process.env.ADMIN_ALERT_EMAIL = ENV0.alert;
    if (ENV0.cron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = ENV0.cron;
  });
  beforeEach(() => {
    state.sent.length = 0;
    state.rpcCalls.length = 0;
    state.authDown = false;
    state.hangGrant = false;
    state.failRpc = "";
    resetSignupBonusAlertMemory();
    process.env.ADMIN_ALERT_EMAIL = "ops-alerts@example.test";
  });

  /** A confirmed account whose confirmation trigger did not grant (as after a failed trigger run). */
  const confirmedUser = (email: string, confirmed = true) => {
    const id = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${id}', '${email}', ${confirmed ? "now()" : "null"})`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    return id;
  };
  const sessionAs = (id: string, email: string, confirmed = true) => {
    state.sessionUser = { id, email, email_confirmed_at: confirmed ? new Date().toISOString() : null, user_metadata: {} };
  };
  const grantRows = (u: string) => Number(db.sql(`select count(*) from credit_ledger where id = 'signup_${u}'`));
  const post = (body?: unknown) =>
    grantPOST(new NextRequest("http://localhost/api/trial/grant", { method: "POST", ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }));
  const balance = () => balanceGET(new NextRequest("http://localhost/api/wallet/balance"));
  const cron = () => cronGET(new NextRequest("http://localhost/api/cron/signup-bonus", { headers: { authorization: "Bearer scratch-cron-secret" } }));
  const events = (u: string, reason: string) => Number(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}' and reason = '${reason}'`));

  it("fail-once on /api/trial/grant: 200 ok, one grant_error, ONE admin e-mail and alerted_at set; the dashboard grants once; two cron runs change nothing", async () => {
    const u = confirmedUser("route.fault@example.com");
    sessionAs(u, "route.fault@example.com");
    db.sql(`INSERT INTO public.${FAULT}_arm SELECT nextval('public.${FAULT}_seq') + 1`);

    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(grantRows(u)).toBe(0);
    expect(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}' and reason = 'grant_error'`)).toBe("1");
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ template: "job-update", to: "ops-alerts@example.test" });
    expect(JSON.stringify(state.sent[0].vars)).not.toContain("route.fault");
    expect(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}' and alerted_at is not null`)).toBe("1");

    const b = await balance();
    expect(await b.json()).toMatchObject({ success: true, balance: 300, userId: u });
    expect(grantRows(u)).toBe(1);

    const c1 = await cron();
    expect(c1.status).toBe(200);
    expect((await c1.json()).sweep).toBeTruthy();
    await cron();
    expect(grantRows(u)).toBe(1);
    expect(state.sent).toHaveLength(1);
    expect(await (await balance()).json()).toMatchObject({ balance: 300 });
  }, 60000);

  it("the route reads no body: {points: 9999} posted → the setting's 300", async () => {
    const u = confirmedUser("route.body@example.com");
    sessionAs(u, "route.body@example.com");
    await post({ points: 9999, p_source: "backfill", user_id: nextId() });
    expect(db.sql(`select delta || '|' || (select source from signup_bonus_claims where user_id = '${u}') from credit_ledger where id = 'signup_${u}'`)).toBe("300|verify");
  });

  it("an unconfirmed session and a guest session never reach the grant rpc (route and dashboard)", async () => {
    const u = confirmedUser("route.unconfirmed@example.com", false);
    sessionAs(u, "route.unconfirmed@example.com", false);
    await post();
    await balance();
    expect(state.rpcCalls).not.toContain("grant_signup_bonus_atomic");
    const g = confirmedUser("guest_0123456789abcdef0123456789abcdef@diger.tech");
    sessionAs(g, "guest_0123456789abcdef0123456789abcdef@diger.tech");
    await post();
    await balance();
    expect(state.rpcCalls).not.toContain("grant_signup_bonus_atomic");
    expect(grantRows(u) + grantRows(g)).toBe(0);
  });

  it("ADMIN_ALERT_EMAIL unset: the event is kept with alerted_at null and nothing throws; set again, the cron sends it once", async () => {
    delete process.env.ADMIN_ALERT_EMAIL;
    const u = confirmedUser("route.noalert@example.com");
    sessionAs(u, "route.noalert@example.com");
    db.sql(`INSERT INTO public.${FAULT}_arm SELECT nextval('public.${FAULT}_seq') + 1`);
    const res = await post();
    expect(await res.json()).toEqual({ ok: true });
    expect(state.sent).toHaveLength(0);
    expect(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}' and reason = 'grant_error' and alerted_at is null`)).toBe("1");
    process.env.ADMIN_ALERT_EMAIL = "ops-alerts@example.test";
    await cron();
    expect(state.sent).toHaveLength(1);
    expect(grantRows(u)).toBe(1); // the sweep retried it (it has a grant_error event)
    await cron();
    expect(state.sent).toHaveLength(1);
  }, 60000);

  it("the dashboard does not call the grant again once the grant row exists", async () => {
    const u = confirmedUser("route.once@example.com");
    sessionAs(u, "route.once@example.com");
    await balance();
    expect(grantRows(u)).toBe(1);
    state.rpcCalls.length = 0;
    await balance();
    await balance();
    expect(state.rpcCalls).not.toContain("grant_signup_bonus_atomic");
  });

  it("a suspended account gets no points: the route, the dashboard and the cron never grant it, and no alert goes out", async () => {
    const u = confirmedUser("route.suspended@example.com");
    db.sql(`UPDATE auth.users SET banned_until = now() + interval '7 days' WHERE id = '${u}'`);
    sessionAs(u, "route.suspended@example.com");
    expect(await (await post()).json()).toEqual({ ok: true });
    await balance();
    expect(state.rpcCalls).not.toContain("grant_signup_bonus_atomic");
    await cron();
    expect(grantRows(u)).toBe(0);
    expect(state.sent).toHaveLength(0);
    db.sql(`UPDATE auth.users SET banned_until = now() - interval '1 minute' WHERE id = '${u}'`);
    await balance();
    expect(grantRows(u)).toBe(1); // reactivated: the next dashboard load grants once
  }, 60000);

  it("the ban cannot be checked (sign-in service down): fails closed on the route and the dashboard, no rpc, no grant", async () => {
    const u = confirmedUser("route.authdown@example.com");
    sessionAs(u, "route.authdown@example.com");
    state.authDown = true;
    expect(await (await post()).json()).toEqual({ ok: true });
    expect(await (await balance()).json()).toMatchObject({ success: true, userId: u });
    expect(state.rpcCalls).not.toContain("grant_signup_bonus_atomic");
    expect(grantRows(u)).toBe(0);
  }, 60000);

  it("rpc_error (no event row can exist): the verify call alerts the admin directly, once per hour; the sweep's rpc_error alerts too", async () => {
    const u = confirmedUser("route.rpcdown@example.com");
    sessionAs(u, "route.rpcdown@example.com");
    state.failRpc = "grant_signup_bonus_atomic";
    await post();
    await post();
    const direct = state.sent.filter((m) => m.key?.startsWith("signup-bonus-rpc-error:verify:"));
    expect(direct).toHaveLength(1);
    expect(direct[0]).toMatchObject({ template: "job-update", to: "ops-alerts@example.test" });
    expect(JSON.stringify(direct[0].vars)).not.toContain("route.rpcdown");
    expect(grantRows(u)).toBe(0);
    state.failRpc = "signup_bonus_sweep";
    const res = await cron();
    expect(res.status).toBe(200);
    expect((await res.json()).sweep).toEqual({ error: "rpc_error" });
    expect(state.sent.filter((m) => m.key?.startsWith("signup-bonus-rpc-error:sweep:"))).toHaveLength(1);
    await cron();
    expect(state.sent.filter((m) => m.key?.startsWith("signup-bonus-rpc-error:sweep:"))).toHaveLength(1);
  }, 60000);

  it("the daily cap is told at most once per UTC day: a second capped account the same day is marked without an e-mail", async () => {
    db.sql(`UPDATE public.settings_private SET value = '0'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    try {
      const a = confirmedUser("route.cap.a@example.com");
      sessionAs(a, "route.cap.a@example.com");
      await post();
      expect(events(a, "daily_cap")).toBe(1);
      await cron();
      expect(state.sent).toHaveLength(1);
      expect(state.sent[0].vars.Subject).toContain("الحد اليومي");
      const b = confirmedUser("route.cap.b@example.com");
      sessionAs(b, "route.cap.b@example.com");
      await post();
      await cron();
      expect(events(b, "daily_cap")).toBeGreaterThanOrEqual(1);
      expect(state.sent).toHaveLength(1);
      expect(db.sql(`select count(*) from signup_bonus_events where reason = 'daily_cap' and alerted_at is null`)).toBe("0");
    } finally {
      db.sql(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    }
  }, 60000);

  it("D-0609 early warning: today's grants reach half the cap → ONE admin e-mail with the count, never repeated the same day", async () => {
    await cron(); // earlier cases' pending retries and alerts first, so only this case's e-mails are counted below
    state.sent.length = 0;
    const usedToday = Number(db.sql(`select count(*) from signup_bonus_claims where granted and source <> 'backfill'
      and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`));
    const cap = 2 * (usedToday + 2);
    db.sql(`UPDATE public.settings_private SET value = '${cap}'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    try {
      const a = confirmedUser("route.warn.a@example.com");
      sessionAs(a, "route.warn.a@example.com");
      await post();
      expect(grantRows(a)).toBe(1);
      await cron();
      expect(state.sent).toHaveLength(0);
      const b = confirmedUser("route.warn.b@example.com");
      sessionAs(b, "route.warn.b@example.com");
      await post();
      expect(grantRows(b)).toBe(1);
      expect(events(b, "daily_cap_warn")).toBe(1);
      await cron();
      expect(state.sent).toHaveLength(1);
      expect(state.sent[0]).toMatchObject({ template: "job-update", to: "ops-alerts@example.test" });
      expect(state.sent[0].vars.Subject).toContain("نصف الحد اليومي");
      expect(state.sent[0].vars.Lead).toContain("نصف الحد اليومي");
      const toAr = (n: number) => String(n).replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
      expect(state.sent[0].vars.Lead).toContain(`منح اليوم ${toAr(usedToday + 2)} من ${toAr(cap)}`);
      expect(state.sent[0].vars.Lead).toContain("يمكن رفع الحد اليومي قبل أي حملة (الإعداد signup_bonus_daily_cap).");
      expect(state.sent[0].vars.Lead).not.toContain("من الإعدادات");
      expect(JSON.stringify(state.sent[0].vars)).not.toContain("route.warn");
      const c = confirmedUser("route.warn.c@example.com");
      sessionAs(c, "route.warn.c@example.com");
      await post();
      expect(grantRows(c)).toBe(1);
      expect(events(c, "daily_cap_warn")).toBe(0);
      await cron();
      expect(state.sent).toHaveLength(1);
      expect(db.sql(`select count(*) from signup_bonus_events where reason = 'daily_cap_warn' and alerted_at is null`)).toBe("0");
    } finally {
      db.sql(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    }
  }, 60000);

  it("the dashboard grant is bounded by 2 s by default: a hanging grant never holds the balance", async () => {
    expect(SIGNUP_BONUS_DASHBOARD_TIMEOUT_MS).toBe(2000);
    const u = confirmedUser("route.hang@example.com");
    sessionAs(u, "route.hang@example.com");
    state.hangGrant = true;
    const t0 = Date.now();
    const b = await balance();
    const took = Date.now() - t0;
    expect(await b.json()).toMatchObject({ success: true, userId: u });
    expect(state.rpcCalls).toContain("grant_signup_bonus_atomic");
    expect(took).toBeGreaterThanOrEqual(1900);
    expect(took).toBeLessThan(3000);
  }, 60000);
});

describe("grant alert hint wording (CR-G2-A-r3 N2/N3)", () => {
  const HINT = "يمكن رفع الحد اليومي قبل أي حملة (الإعداد signup_bonus_daily_cap).";
  const row = (reason: "grant_error" | "daily_cap" | "daily_cap_warn", detail: string | null = null) =>
    ({ id: 1, reason, source: "sweep", created_at: "2026-12-13T10:00:00Z", detail });

  it("a malformed warn detail takes the fallback line, still with the setting-name hint and no settings-screen pointer", () => {
    const lead = buildGrantAlertVars([row("daily_cap_warn", "garbage")], "https://example.test").Lead;
    expect(lead).toContain("منح اليوم وصل إلى نصف الحد اليومي.");
    expect(lead).toContain(HINT);
    expect(lead).not.toContain("من الإعدادات");
  });

  it("no hint without a warn row", () => {
    const vars = buildGrantAlertVars([row("grant_error"), row("daily_cap")], "https://example.test");
    expect(JSON.stringify(vars)).not.toContain("signup_bonus_daily_cap");
    expect(JSON.stringify(vars)).not.toContain("قبل أي حملة");
  });
});
