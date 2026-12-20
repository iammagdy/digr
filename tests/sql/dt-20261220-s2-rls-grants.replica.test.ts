import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { replicaAvailable, startReplica, type ReplicaDb } from "../helpers/replicaDb";

/**
 * DT-20261220-S2 (RLS + grants hardening) on a REAL local PostgreSQL server (never Supabase).
 * Each database is rebuilt from the Supabase-like stub, prod's out-of-repo `ensure_rls` stand-in, all repo migrations
 * EXCEPT S2, and the two owner-applied proposals prod has. This is the pre-S2 prod picture.
 * Then the test applies the S2 file, re-applies it, and rolls it back.
 * Ported from the scratch proof (architect/work/DT-20261220-S2-rls-grants/harness/s2-proof.mjs, lockprobe-r2.mjs, vcheck.mjs).
 * It is skipped visibly where no PostgreSQL server binary exists (see replicaAvailable).
 */
const ROOT = path.resolve(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const S2 = "20261220130000_s2_rls_grants_hardening.sql";
const APPLY = read(`supabase/migrations/${S2}`);
const ROLLBACK = read("docs/proposals/s2-rls-grants/01_s2_rls_grants_hardening.rollback.sql");
const VERIFY_BEFORE = read("docs/proposals/s2-rls-grants/00_verify_before_apply.sql");
const VERIFY_AFTER = read("docs/proposals/s2-rls-grants/02_verify_after_apply.sql");
const STUB = read("tests/sql/helpers/s2/supabase-stub.sql");
const PROD_TRIGGER = read("tests/sql/helpers/s2/prod-event-trigger.sql");
const EXTRA = ["docs/proposals/agent-worker/01_agent_tables.sql", "docs/proposals/avatars/01_profiles_avatar_path.sql"];
// Supabase-only extensions are not on a plain PostgreSQL server; the stub provides the objects the migrations use.
const STRIP = [/create extension if not exists "pg_net" with schema "extensions";/gi, /create extension if not exists "supabase_vault" with schema "vault";/gi, /create extension if not exists "supabase_vault";/gi];

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const API_BAD = ["TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];

type Db = { c: PoolClient; pool: Pool; q: (sql: string, params?: unknown[]) => Promise<any[]> };
type Asr = { ok: true; rows: any[]; affected: number } | { ok: false; err: string };

describe.skipIf(!replicaAvailable())("DT-20261220-S2: RLS + grants hardening on a real PostgreSQL", () => {
  let server: ReplicaDb;
  const dbs: Db[] = [];
  let n = 0;

  /** A fresh database in the pre-S2 prod state (prodTrigger=false: a rebuild from the repo alone). */
  async function boot(prodTrigger = true): Promise<Db> {
    const name = `s2_${process.pid}_${++n}`;
    await server.exec(`CREATE DATABASE ${name}`);
    const pool = new Pool({ host: "127.0.0.1", port: server.port, user: "postgres", database: name, max: 1 });
    const c = await pool.connect();
    const run = async (sql: string) => { try { await c.query(sql); return true; } catch { await c.query("ROLLBACK").catch(() => undefined); return false; } };
    await c.query(STUB);
    if (prodTrigger) await c.query(PROD_TRIGGER);
    const files = readdirSync(path.join(ROOT, "supabase/migrations")).filter((f) => f.endsWith(".sql") && f !== S2).sort();
    const strip = (sql: string) => STRIP.reduce((s, re) => s.replace(re, "-- stripped for the test"), sql);
    const pending: string[] = [];
    for (const f of files) if (!(await run(strip(read(`supabase/migrations/${f}`))))) pending.push(f);
    for (const x of EXTRA) expect(await run(read(x)), x).toBe(true);
    for (const f of pending) await run(strip(read(`supabase/migrations/${f}`)));
    const db: Db = { c, pool, q: async (sql, params) => (await c.query(sql, params as any[])).rows };
    dbs.push(db);
    return db;
  }

  async function as(db: Db, role: "anon" | "authenticated", sub: string, sql: string): Promise<Asr> {
    try {
      await db.c.query("BEGIN");
      await db.c.query(`SET LOCAL ROLE ${role}`);
      await db.c.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub]);
      const r = await db.c.query(sql);
      await db.c.query("ROLLBACK");
      return { ok: true, rows: r.rows, affected: r.rowCount ?? 0 };
    } catch (e) {
      await db.c.query("ROLLBACK").catch(() => undefined);
      return { ok: false, err: (e as Error).message };
    }
  }
  const denied = (r: Asr) => !r.ok && /permission denied/.test(r.err);

  async function seed(db: Db) {
    await db.c.query(`
      INSERT INTO auth.users (id, email) VALUES ('${A}', 'a@example.test'), ('${B}', 'b@example.test') ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles (id, email) VALUES ('${A}', 'a@example.test'), ('${B}', 'b@example.test') ON CONFLICT DO NOTHING;
      INSERT INTO public.conversations (id, user_id, title) VALUES ('c_a', '${A}', 'A'), ('c_b', '${B}', 'B');
      INSERT INTO public.messages (id, conversation_id, user_id, role, content_ar, quote) VALUES
        ('m_a', 'c_a', '${A}', 'user', 'x', NULL), ('m_a2', 'c_a', '${A}', 'assistant', 'y', '{"total":1}'), ('m_b', 'c_b', '${B}', 'user', 'z', NULL);
      INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('l_a', '${A}', 100, 'topup', 's2'), ('l_b', '${B}', 50, 'topup', 's2');
      INSERT INTO public.notifications (id, user_id, title, body) VALUES ('n_a', '${A}', 't', 'b'), ('n_b', '${B}', 't', 'b');
      INSERT INTO public.settings_private (key, value) VALUES ('s2_probe', '"x"') ON CONFLICT DO NOTHING;
      INSERT INTO public.settings_public (key, value) VALUES ('s2_pub', '1') ON CONFLICT DO NOTHING;`);
  }

  const tableGrants = async (db: Db) => (await db.q(`SELECT c.relname||':'||a.grantee::regrole::text||':'||a.privilege_type x
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole) ORDER BY 1`)).map((r) => r.x as string);
  const columnGrants = async (db: Db) => (await db.q(`SELECT c.relname||'.'||att.attname||':'||a.grantee::regrole::text||':'||a.privilege_type x
    FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(att.attacl) a
    WHERE n.nspname = 'public' AND att.attacl IS NOT NULL AND att.attnum > 0 AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole) ORDER BY 1`)).map((r) => r.x as string);
  const withOption = async (db: Db) => (await db.q(`SELECT c.relname||':'||a.grantee::regrole::text||':'||a.privilege_type||':'||a.is_grantable x
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE n.nspname = 'public' AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole) ORDER BY 1`)).map((r) => r.x as string);
  const defaultAcl = async (db: Db) => (await db.q(`SELECT pg_get_userbyid(d.defaclrole)||':'||d.defaclobjtype::text||':'||coalesce(n.nspname,'*')||':'||a.grantee::regrole::text||':'||a.privilege_type||':'||a.is_grantable x
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE a.grantee <> 0 ORDER BY 1`)).map((r) => r.x as string);
  const serviceGrants = async (db: Db) => (await db.q(`SELECT c.relname||':'||a.privilege_type x FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE n.nspname = 'public' AND a.grantee = 'service_role'::regrole ORDER BY 1`)).map((r) => r.x as string);
  const fnHash = async (db: Db) => (await db.q(`SELECT md5(string_agg(p.proname||pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''), '' ORDER BY p.oid)) h
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.prorettype <> 'event_trigger'::regtype`))[0].h;
  const policyHash = async (db: Db) => (await db.q("SELECT md5(string_agg(tablename||policyname||cmd||coalesce(qual,'')||coalesce(with_check,''), '' ORDER BY tablename, policyname)) h FROM pg_policies WHERE schemaname = 'public'"))[0].h;
  const rlsOff = async (db: Db) => (await db.q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity ORDER BY 1`)).map((r) => r.relname as string);
  const tableSet = (g: string[], t: string) => g.filter((x) => x.startsWith(`${t}:`)).map((x) => x.slice(t.length + 1)).sort().join(" ");

  /** I1-I11: the state S2 must produce. */
  async function invariants(db: Db) {
    const g = await tableGrants(db);
    const cg = await columnGrants(db);
    expect(g.filter((x) => API_BAD.includes(x.split(":")[2])), "I1 no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN").toEqual([]);
    expect(await db.q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND a.grantee = 0`), "I2 no PUBLIC grants").toEqual([]);
    expect(tableSet(g, "credit_ledger"), "I3").toBe("authenticated:SELECT");
    expect(tableSet(g, "settings_private"), "I4").toBe("");
    expect(tableSet(g, "conversations"), "I5").toBe("authenticated:SELECT");
    expect(cg.filter((x) => x.startsWith("conversations.")), "I5 columns").toEqual(["conversations.title:authenticated:UPDATE"]);
    expect(tableSet(g, "messages"), "I6").toBe("authenticated:SELECT");
    expect(tableSet(g, "profiles"), "I7").toBe("authenticated:SELECT");
    expect(cg.filter((x) => x.startsWith("profiles.")), "I7 columns").toEqual(["profiles.avatar_path:authenticated:UPDATE"]);
    expect(await rlsOff(db), "I8 RLS on everywhere").toEqual([]);
    expect(await db.q(`SELECT a.privilege_type FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      WHERE n.nspname = 'public' AND d.defaclobjtype = 'r' AND d.defaclrole = current_user::regrole AND a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
        AND a.privilege_type = ANY($1)`, [API_BAD]), "I9 default privileges").toEqual([]);
    expect((await db.q("SELECT count(*)::int n FROM pg_event_trigger WHERE evtname = 'ensure_rls' AND evtenabled <> 'D'"))[0].n, "I10").toBe(1);
    expect((await db.q("SELECT has_function_privilege('anon', 'public.rls_auto_enable()', 'EXECUTE') a, has_function_privilege('authenticated', 'public.rls_auto_enable()', 'EXECUTE') b"))[0], "I11").toEqual({ a: false, b: false });
  }

  /** F1-F13: what the site's user clients do (readers.md); must keep working. */
  async function flows(db: Db) {
    const u = (sql: string) => as(db, "authenticated", A, sql);
    const rowsOf = (r: Asr) => { if (!r.ok) throw new Error(r.err); return r.rows; };
    const affected = (r: Asr) => { if (!r.ok) throw new Error(r.err); return r.affected; };
    expect(rowsOf(await u("SELECT id FROM public.conversations ORDER BY id")).map((x) => x.id), "F1").toEqual(["c_a"]);
    expect(affected(await u(`UPDATE public.conversations SET title = 'new' WHERE id = 'c_a' AND user_id = '${A}'`)), "F2").toBe(1);
    expect(affected(await u("UPDATE public.conversations SET title = 'x' WHERE id = 'c_b'")), "F3").toBe(0);
    expect(rowsOf(await u(`SELECT conversation_id, quote FROM public.messages WHERE user_id = '${A}' AND quote IS NOT NULL`)), "F4").toHaveLength(1);
    expect(rowsOf(await u("SELECT count(*)::int n FROM public.messages"))[0].n, "F5").toBe(2);
    expect(rowsOf(await u("SELECT * FROM public.profiles")).map((x) => x.id), "F6").toEqual([A]);
    expect(affected(await u(`UPDATE public.profiles SET avatar_path = '${A}/avatar.png' WHERE id = '${A}'`)), "F7").toBe(1);
    expect(affected(await u(`UPDATE public.profiles SET avatar_path = NULL WHERE id = '${A}'`)), "F8").toBe(1);
    expect(rowsOf(await u(`SELECT delta FROM public.credit_ledger WHERE user_id = '${A}'`)).map((x) => Number(x.delta)), "F9").toEqual([100]);
    expect(rowsOf(await u("SELECT count(*)::int n FROM public.credit_ledger"))[0].n, "F10").toBe(1);
    expect(affected(await u("UPDATE public.notifications SET read = true WHERE id = 'n_a'")), "F11").toBe(1);
    expect(rowsOf(await as(db, "anon", "", "SELECT value FROM public.settings_public WHERE key = 's2_pub'")), "F12").toHaveLength(1);
    expect((await u("SELECT id FROM public.missions LIMIT 1")).ok, "F13").toBe(true);
  }

  /** C1-C12: what S2 closes by privilege. */
  async function closed(db: Db) {
    const u = (sql: string) => as(db, "authenticated", A, sql);
    const a = (sql: string) => as(db, "anon", "", sql);
    const results = {
      C1: denied(await a("TRUNCATE public.conversations CASCADE")),
      C2: denied(await u("TRUNCATE public.messages")),
      C3: denied(await u("TRUNCATE public.profiles CASCADE")),
      C4: denied(await u(`INSERT INTO public.credit_ledger (id, user_id, delta, type) VALUES ('evil', '${A}', 1000000, 'topup')`)),
      C5: denied(await a("SELECT * FROM public.credit_ledger")),
      C6: denied(await u("SELECT * FROM public.settings_private")),
      C7: denied(await u(`INSERT INTO public.messages (id, conversation_id, user_id, role, content_ar) VALUES ('m_x', 'c_a', '${A}', 'user', 'x')`)),
      C8: denied(await u(`DELETE FROM public.profiles WHERE id = '${A}'`)),
      C9: denied(await u(`UPDATE public.conversations SET user_id = '${B}' WHERE id = 'c_a'`)),
      C10: denied(await u(`UPDATE public.profiles SET email = 'x' WHERE id = '${A}'`)),
      C11: denied(await a("SELECT * FROM public.profiles")),
      C12: denied(await u("DELETE FROM public.conversations WHERE id = 'c_a'")),
    };
    return results;
  }

  /** The apply file up to its COMMIT, for reading pg_locks inside the open transaction. */
  const applyBody = () => APPLY.slice(0, APPLY.lastIndexOf("COMMIT;"));
  const exclusiveLocks = async (db: Db) => (await db.q(`SELECT DISTINCT c.relname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE l.pid = pg_backend_pid() AND n.nspname = 'public' AND l.mode = 'AccessExclusiveLock' ORDER BY 1`)).map((r) => r.relname as string);

  let main: Db;
  let before: { t: string[]; c: string[]; s: string[]; f: string; p: string; d: string[] };
  let failFirst: Record<string, boolean>;

  beforeAll(async () => {
    server = await startReplica();
    main = await boot();
    await seed(main);
    failFirst = await closed(main);
    before = { t: await tableGrants(main), c: await columnGrants(main), s: await serviceGrants(main), f: await fnHash(main), p: await policyHash(main), d: await defaultAcl(main) };
  }, 300_000);

  afterAll(async () => {
    for (const db of dbs) { db.c.release(); await db.pool.end().catch(() => undefined); }
    await server?.stop();
  });

  it("fail-first: before S2, TRUNCATE, ledger INSERT and private-settings SELECT are NOT refused by privilege", () => {
    expect(failFirst.C1).toBe(false);
    expect(failFirst.C4).toBe(false);
    expect(failFirst.C6).toBe(false);
  });

  it("locks: on the prod state (RLS already on) the apply takes no AccessExclusiveLock on any table, and lock_timeout is 5s", async () => {
    const db = await boot();
    await db.c.query(applyBody());
    const strong = await exclusiveLocks(db);
    const timeout = (await db.q("SHOW lock_timeout"))[0].lock_timeout;
    await db.c.query("ROLLBACK");
    expect(strong).toEqual([]);
    expect(timeout).toBe("5s");
    // counter-case: a table with RLS off is locked (and enabled); only that one
    await db.c.query("ALTER TABLE public.jobs DISABLE ROW LEVEL SECURITY");
    await db.c.query(applyBody());
    const strong2 = await exclusiveLocks(db);
    await db.c.query("ROLLBACK");
    expect(strong2).toEqual(["jobs"]);
  }, 300_000);

  it("verify files: each is ONE statement with ONE result set (the Supabase editor shows only the last one)", async () => {
    for (const [file, sql] of [["00_", VERIFY_BEFORE], ["02_", VERIFY_AFTER]] as const) {
      const r = await main.c.query(sql);
      expect(Array.isArray(r), `${file} gave several result sets`).toBe(false);
      expect(r.fields.map((f) => f.name), file).toEqual(["check_id", "result", "detail"]);
    }
    const pre = (await main.c.query(VERIFY_BEFORE)).rows;
    expect(pre.filter((r) => r.result === "STOP"), "00_ on the pre-S2 prod state").toEqual([]);
    expect(pre.find((r) => r.check_id === "V9")?.result).toBe("PASS");
    const preAfter = (await main.c.query(VERIFY_AFTER)).rows;
    expect(preAfter.filter((r) => r.result === "FAIL").map((r) => r.check_id), "02_ before the apply (fail-first)").toEqual(["A2", "A3", "A4", "A5", "A6", "A7", "A8", "A11"]);
  });

  it("apply: invariants I1-I11, closed C1-C12, user flows F1-F13, nothing else changes (K1-K4), 02_ all PASS", async () => {
    await main.c.query(APPLY);
    await invariants(main);
    expect(Object.entries(await closed(main)).filter(([, ok]) => !ok).map(([k]) => k)).toEqual([]);
    await flows(main);
    expect(await serviceGrants(main), "K1 service_role").toEqual(before.s);
    expect(await fnHash(main), "K2 function bodies + ACLs").toBe(before.f);
    expect(await policyHash(main), "K3 policies").toBe(before.p);
    expect((await main.c.query(VERIFY_AFTER)).rows.filter((r) => r.result !== "PASS")).toEqual([]);
    expect((await main.c.query(VERIFY_BEFORE)).rows.filter((r) => r.result === "STOP" || r.result === "REVIEW")).toEqual([]);
    await main.c.query("CREATE TABLE public.s2_new_after (id int)");
    expect((await main.q("SELECT c.relrowsecurity r, has_table_privilege('anon', 'public.s2_new_after', 'TRUNCATE') t FROM pg_class c WHERE c.oid = 'public.s2_new_after'::regclass"))[0], "K6").toEqual({ r: true, t: false });
    await main.c.query("DROP TABLE public.s2_new_after");
  }, 120_000);

  it("re-apply is a no-op and the snapshot is kept and not readable by anon", async () => {
    const once = { t: await tableGrants(main), c: await columnGrants(main) };
    const snap = (await main.q("SELECT count(*)::int n FROM s2_rollback.grants_before"))[0].n;
    await main.c.query(APPLY);
    expect({ t: await tableGrants(main), c: await columnGrants(main) }).toEqual(once);
    expect((await main.q("SELECT count(*)::int n FROM s2_rollback.grants_before"))[0].n).toBe(snap);
    expect(denied(await as(main, "anon", "", "SELECT * FROM s2_rollback.grants_before"))).toBe(true);
  });

  it("rollback restores table, column and default privileges exactly, keeps RLS and prod's trigger, and the site still works", async () => {
    await main.c.query(ROLLBACK);
    expect(await tableGrants(main), "B1").toEqual(before.t);
    expect(await columnGrants(main), "B2").toEqual(before.c);
    expect(await rlsOff(main), "B3").toEqual([]);
    expect((await main.q("SELECT count(*)::int n FROM pg_event_trigger WHERE evtname = 'ensure_rls'"))[0].n, "B4").toBe(1);
    expect(await defaultAcl(main), "B5 default privileges").toEqual(before.d);
    await flows(main);
  });

  it("snapshot: one privilege from two grantors does not break the apply, and WITH GRANT OPTION comes back on rollback", async () => {
    const db = await boot();
    await db.c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 's2_other_grantor') THEN CREATE ROLE s2_other_grantor NOLOGIN; END IF; END $$;
      GRANT SELECT ON public.notes TO s2_other_grantor WITH GRANT OPTION;
      SET ROLE s2_other_grantor; GRANT SELECT ON public.notes TO anon; RESET ROLE;
      GRANT SELECT ON public.conversations TO authenticated WITH GRANT OPTION;`);
    expect((await db.q("SELECT count(*)::int n FROM aclexplode((SELECT relacl FROM pg_class WHERE oid = 'public.notes'::regclass)) a WHERE a.grantee = 'anon'::regrole AND a.privilege_type = 'SELECT'"))[0].n).toBe(2);
    const opt = await withOption(db);
    await db.c.query(APPLY);
    expect((await db.q("SELECT count(*)::int n FROM s2_rollback.grants_before WHERE relname = 'conversations' AND grantee = 'authenticated' AND privilege_type = 'SELECT' AND is_grantable"))[0].n).toBe(1);
    await db.c.query(ROLLBACK);
    expect(await withOption(db)).toEqual(opt);
  }, 300_000);

  it("rebuild from the repo alone: S2 installs ensure_rls, a new table gets RLS, and the rollback removes only what S2 created", async () => {
    const db = await boot(false);
    await seed(db);
    expect((await rlsOff(db)).length, "fail-first: tables without RLS").toBeGreaterThan(0);
    await db.c.query(APPLY);
    await invariants(db);
    await db.c.query("CREATE TABLE public.s2_new_fresh (id int)");
    expect((await db.q("SELECT relrowsecurity r FROM pg_class WHERE oid = 'public.s2_new_fresh'::regclass"))[0].r).toBe(true);
    await db.c.query(ROLLBACK);
    expect((await db.q("SELECT count(*)::int n FROM pg_event_trigger WHERE evtname = 'ensure_rls'"))[0].n).toBe(0);
  }, 300_000);
});
