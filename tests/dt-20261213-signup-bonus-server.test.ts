import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createScratchDb, scratchPgTarget, type ScratchDb } from "./sql/localPg";

/**
 * DT-20261213-trial-points PR-A2 (PLAN test 2b): the REAL route handlers (POST /api/trial/grant, GET /api/wallet/balance,
 * GET /api/cron/watchdog) against the REAL migrations in a scratch Postgres (DIGR_TEST_PG). The Supabase clients are a thin
 * adapter that turns rpc / from().select() into SQL on that database as service_role; e-mail is a fake sendPlatformEmail.
 * Skipped without a scratch database.
 */
const state = vi.hoisted(() => ({
  db: null as null | { sqlAsync: (s: string) => Promise<string> },
  sessionUser: null as null | Record<string, unknown>,
  sent: [] as { template: string; to: string; vars: Record<string, string>; key?: string }[],
  rpcCalls: [] as string[],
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
          const sql = `select coalesce(json_agg(t), '[]') from (select ${cols} from public.${ident(table)}${where.length ? ` where ${where.join(" and ")}` : ""}${order}${limit}) t`;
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
          const out = await state.db!.sqlAsync(`select json_build_object('id', id, 'email', email, 'email_confirmed_at', email_confirmed_at) from auth.users where id = ${lit(id)}`);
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
vi.mock("@/lib/server/jobStallNotifier", () => ({ notifyStalledJobs: vi.fn(async () => ({ considered: 0, notified: 0 })) }));
vi.mock("@/lib/server/multiProvider/jobGroups", () => ({ reconcileJobGroups: vi.fn(async () => null) }));
vi.mock("@/lib/server/driverHeartbeat", () => ({ readDriverLastTick: vi.fn(async () => new Date().toISOString()) }));

import { POST as grantPOST } from "../src/app/api/trial/grant/route";
import { GET as balanceGET } from "../src/app/api/wallet/balance/route";
import { GET as watchdogGET } from "../src/app/api/cron/watchdog/route";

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
  const cron = () => watchdogGET(new NextRequest("http://localhost/api/cron/watchdog", { headers: { authorization: "Bearer scratch-cron-secret" } }));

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
    expect((await c1.json()).signupBonus).toBeTruthy();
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
});
