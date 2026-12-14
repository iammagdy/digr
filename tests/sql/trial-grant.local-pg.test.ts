import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";

/**
 * DT-20261213-trial-points PR-A1: the free trial grant (GRANT-PROTECTION §7, PLAN v2.1 A1/A2/L0) on the REAL
 * migrations in a scratch Postgres (DIGR_TEST_PG). Never Supabase. Skipped when no scratch database is configured;
 * with DIGER_PROOF=1 and no target it THROWS.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const S = "SET ROLE service_role;";
const FAULT = "bh_scratch_fault";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const nextId = () => {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
};
const hex32 = (s: string) => createHash("md5").update(s).digest("hex");

/** One interactive psql session; send() resolves with that statement's output. */
class Session {
  private p: ChildProcessWithoutNullStreams;
  private buf = "";
  private n = 0;
  private waiters: { mark: string; res: (s: string) => void }[] = [];
  all = "";
  constructor(dbname: string) {
    const t = scratchPgTarget()!;
    this.p = spawn("psql", ["-h", t.host, "-p", t.port, "-U", "postgres", "-X", "-q", "-At", "-d", dbname], { stdio: ["pipe", "pipe", "pipe"] });
    const on = (d: Buffer) => { this.buf += d.toString("utf8"); this.all += d.toString("utf8"); this.flush(); };
    this.p.stdout.on("data", on);
    this.p.stderr.on("data", on);
  }
  private flush() {
    for (;;) {
      const w = this.waiters[0];
      if (!w) return;
      const i = this.buf.indexOf(w.mark);
      if (i < 0) return;
      const out = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + w.mark.length);
      this.waiters.shift();
      w.res(out);
    }
  }
  send(sql: string): Promise<string> {
    const mark = `__DONE_${++this.n}__`;
    return new Promise((res) => {
      this.waiters.push({ mark, res });
      this.p.stdin.write(`${sql}\n\\echo ${mark}\n`);
    });
  }
  private closed = false;
  close() {
    if (this.closed) return;
    this.closed = true;
    this.p.stdin.on("error", () => { /* the psql process is gone */ });
    try { this.p.stdin.write("\\q\n"); this.p.kill("SIGKILL"); } catch { /* best effort */ }
  }
}

describe.skipIf(!scratchPgTarget())("trial grant: one grant per confirmed real address (real Postgres)", () => {
  let db: ScratchDb;
  let dbname = "";
  let migrationDefaults = "";
  beforeAll(() => {
    db = createScratchDb();
    dbname = db.sql("select current_database()");
    migrationDefaults = db.sql(`select string_agg(key || '=' || value::text, ',' order by key) from public.settings_private
      where key in ('signup_bonus_enabled', 'signup_bonus_daily_cap', 'signup_bonus_points')`);
    db.sql(`UPDATE public.settings_private SET value = 'true'::jsonb WHERE key = 'signup_bonus_enabled'`);
    db.sql(`UPDATE public.settings_private SET value = '100000'::jsonb WHERE key = 'signup_bonus_daily_cap'`);
    // PR-B1 (D-0612 G6): the grant also needs trial_limits.mode = 'enforce'; the migration writes 'shadow'.
    db.sql(`UPDATE public.settings_private SET value = value || '{"mode":"enforce"}'::jsonb WHERE key = 'trial_limits'`);
    // Scratch-only fail-once fault: the next signup_ ledger insert after arming raises. A sequence (not a flag
    // row) counts the attempts, because the raise rolls back any table write made by the fault itself.
    db.sql(`CREATE SEQUENCE public.${FAULT}_seq; CREATE TABLE public.${FAULT}_arm (at bigint NOT NULL)`);
    db.sql(`CREATE OR REPLACE FUNCTION public.${FAULT}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id LIKE 'signup\\_%' AND nextval('public.${FAULT}_seq') = (SELECT max(at) FROM public.${FAULT}_arm) THEN
          RAISE EXCEPTION 'scratch fault' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END $$`);
    db.sql(`CREATE TRIGGER ${FAULT} BEFORE INSERT ON public.credit_ledger FOR EACH ROW EXECUTE FUNCTION public.${FAULT}()`);
  }, 180000);
  afterAll(() => db?.drop());

  const json = (call: string) => JSON.parse(db.sql(`${S} select ${call}`));
  const grant = (u: string, src = "dashboard") => json(`public.grant_signup_bonus_atomic('${u}','${src}')`);
  const setSetting = (key: string, raw: string) =>
    db.sql(`UPDATE public.settings_private SET value = '${raw}'::jsonb WHERE key = '${key}'`);
  /** Insert an auth user. confirmed=true fires the INSERT trigger like an auto-confirmed sign-up. */
  const user = (email: string, opts: { confirmed?: boolean; createdDaysAgo?: number } = {}) => {
    const id = nextId();
    const created = opts.createdDaysAgo ? `now() - interval '${opts.createdDaysAgo} days'` : "now()";
    db.sql(`INSERT INTO auth.users (id, email, created_at, email_confirmed_at)
            VALUES ('${id}', '${email}', ${created}, ${opts.confirmed ? "now()" : "null"})`);
    return id;
  };
  const confirm = (u: string) => db.sql(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = '${u}'`);
  const grantRows = (u: string) => Number(db.sql(`select count(*) from credit_ledger where id = 'signup_${u}'`));
  const balance = (u: string) => Number(db.sql(`select coalesce(sum(delta),0) from credit_ledger where user_id = '${u}'`));
  const events = (u: string, reason: string) =>
    Number(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}' and reason = '${reason}'`));
  const todayGranted = () => Number(db.sql(`select count(*) from signup_bonus_claims where granted and source <> 'backfill'
      and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`));

  /** A holds aCall in an open transaction; B (its own backend) must be blocked BY A before A commits. */
  async function race(aCall: string, bCall: string) {
    const A = new Session(dbname); const B = new Session(dbname);
    try {
      await A.send(S); await B.send(S);
      const pid = async (s: Session) => Number((await s.send("SELECT pg_backend_pid();")).split("\n").pop());
      const aPid = await pid(A); const bPid = await pid(B);
      expect(aPid).not.toBe(bPid);
      await A.send("BEGIN;");
      const aRaw = await A.send(`SELECT ${aCall};`);
      const bP = B.send(`SELECT ${bCall};`);
      let pending = true; bP.then(() => { pending = false; });
      const blockedBy = () => db.sql(`SELECT pg_blocking_pids(${bPid}) @> ARRAY[${aPid}]`) === "t";
      let seen = false;
      for (let i = 0; i < 60 && !seen; i++) { seen = blockedBy(); if (!seen) await sleep(100); }
      const bWasBlocked = seen && pending;
      await A.send("COMMIT;");
      const bRaw = await bP;
      expect(A.all + B.all).not.toMatch(/deadlock detected/i);
      const parse = (s: string) => { try { return JSON.parse(s.split("\n").filter((l) => l.startsWith("{")).pop() || "null"); } catch { return null; } };
      return { a: parse(aRaw), b: parse(bRaw), aRaw, bRaw, bWasBlocked };
    } finally { A.close(); B.close(); }
  }

  it("PR-F (D-0626): the applied grant and sweep are the new-accounts-only bodies (a silently failed apply cannot pass)", () => {
    // W2a (PLAN-W-v2 P1-2): the body runs in signup_bonus_grant_core; the public grant is the wrapper that calls it.
    expect(db.sql(`select prosrc like '%''old_account''%' and prosrc like '%''no_start_date''%' from pg_proc where oid = 'public.signup_bonus_grant_core(uuid,text,boolean,uuid)'::regprocedure`)).toBe("t");
    expect(db.sql(`select prosrc like '%public.signup_bonus_grant_core(p_user_id, p_source, false, NULL)%' from pg_proc where oid = 'public.grant_signup_bonus_atomic(uuid,text)'::regprocedure`)).toBe("t");
    expect(db.sql(`select prosrc like '%AND u.created_at >= v_from%' from pg_proc where oid = 'public.signup_bonus_sweep(integer)'::regprocedure`)).toBe("t");
  });

  it("sign-up then confirm grants the setting's points once: one ledger row, one kind row, one claim", () => {
    const u = user("first.user@example.com");
    expect(balance(u)).toBe(0);
    confirm(u);
    expect(grantRows(u)).toBe(1);
    expect(balance(u)).toBe(300);
    expect(db.sql(`select type || '|' || note from credit_ledger where id = 'signup_${u}'`)).toBe("grant|نقاط التجربة المجانية");
    expect(db.sql(`select kind from credit_ledger_kinds where ledger_id = 'signup_${u}'`)).toBe("signup_bonus");
    expect(db.sql(`select kind from credit_ledger_typed where id = 'signup_${u}'`)).toBe("signup_bonus");
    expect(db.sql(`select granted || '|' || source || '|' || email_domain from signup_bonus_claims where user_id = '${u}'`)).toBe("true|trigger|example.com");
    expect(db.sql(`select count(*) from signup_bonus_claims where email_key ~ '@'`)).toBe("0");
  });

  it("no confirmation, no grant", () => {
    const u = user("never.confirms@example.com");
    expect(grant(u)).toMatchObject({ granted: false, reason: "unconfirmed" });
    expect(balance(u)).toBe(0);
  });

  it("the rpc twice in a row grants once; replays are not logged", () => {
    const u = user("twice@example.com", { confirmed: true });
    expect(grantRows(u)).toBe(1);
    expect(grant(u)).toMatchObject({ granted: false, already: true });
    expect(grant(u, "sweep")).toMatchObject({ granted: false, already: true });
    expect(grantRows(u)).toBe(1);
    expect(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}'`)).toBe("0");
  });

  it("two sessions on one user at once: B waits on A's user lock and gets already", async () => {
    // A confirmed user inserted with the trigger off, so both sessions race on the first grant.
    const v = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${v}', 'race.one@example.com', now())`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    const r = await race(`public.grant_signup_bonus_atomic('${v}','verify')`, `public.grant_signup_bonus_atomic('${v}','dashboard')`);
    expect(r.bWasBlocked).toBe(true);
    expect(r.a).toMatchObject({ granted: true });
    expect(r.b).toMatchObject({ granted: false, already: true });
    expect(grantRows(v)).toBe(1);
  }, 30000);

  it("gmail dots, googlemail and +tags are one address: no second grant, email_key_used logged", () => {
    const a = user("abc@gmail.com", { confirmed: true });
    expect(grantRows(a)).toBe(1);
    for (const email of ["a.b.c@gmail.com", "abc+1@gmail.com", "A.B.C+promo@GoogleMail.com", "  abc@GMAIL.com "]) {
      const u = user(email, { confirmed: true });
      expect(grantRows(u)).toBe(0);
      expect(events(u, "email_key_used")).toBe(1);
    }
    // A dot outside gmail is a different address.
    const x = user("a.bc@example.org", { confirmed: true });
    const y = user("abc@example.org", { confirmed: true });
    expect(grantRows(x) + grantRows(y)).toBe(2);
  });

  it("a guest address with is_guest removed from metadata, and any diger.tech address, get nothing", () => {
    const g = user(`guest_${hex32("g1")}@diger.tech`, { confirmed: true });
    expect(db.sql(`select raw_user_meta_data::text from auth.users where id = '${g}'`)).toBe("{}");
    expect(grantRows(g)).toBe(0);
    expect(events(g, "guest_or_internal")).toBe(1);
    const staff = user("x@diger.tech", { confirmed: true });
    expect(grantRows(staff)).toBe(0);
    expect(grant(staff)).toMatchObject({ granted: false, reason: "guest_or_internal" });
    expect(events(staff, "guest_or_internal")).toBe(1); // one per user, reason and day
  });

  it("a disposable domain gets nothing and the sign-up itself still succeeds", () => {
    db.sql(`INSERT INTO public.disposable_email_domains (domain) VALUES ('mailinator.test')`);
    const u = user("someone@mailinator.test", { confirmed: true });
    expect(db.sql(`select count(*) from auth.users where id = '${u}' and email_confirmed_at is not null`)).toBe("1");
    expect(grantRows(u)).toBe(0);
    expect(events(u, "disposable_domain")).toBe(1);
  });

  it("role authenticated (and anon) cannot call the grant or the sweep", () => {
    const u = user("self.serve@example.com");
    for (const role of ["authenticated", "anon"]) {
      expect(() => db.sql(`SET ROLE ${role}; select public.grant_signup_bonus_atomic('${u}','dashboard')`)).toThrow(/permission denied/);
      expect(() => db.sql(`SET ROLE ${role}; select public.signup_bonus_sweep(10)`)).toThrow(/permission denied/);
      expect(() => db.sql(`SET ROLE ${role}; select count(*) from public.signup_bonus_claims`)).toThrow(/permission denied/);
    }
  });

  it("fail-once fault during confirm: auth update succeeds, balance 0, one pending grant_error; the sweep grants exactly once", () => {
    const u = user("fault.once@example.com");
    db.sql(`INSERT INTO public.${FAULT}_arm SELECT nextval('public.${FAULT}_seq') + 1`);
    confirm(u);
    expect(db.sql(`select count(*) from auth.users where id = '${u}' and email_confirmed_at is not null`)).toBe("1");
    expect(balance(u)).toBe(0);
    expect(events(u, "grant_error")).toBe(1);
    expect(db.sql(`select reason || '|' || detail || '|' || (alerted_at is null) from signup_bonus_events where user_id = '${u}'`))
      .toBe("grant_error|P0001|true");
    expect(db.sql(`select count(*) from signup_bonus_claims where user_id = '${u}'`)).toBe("0");
    const first = json("public.signup_bonus_sweep(200)");
    expect(first.granted).toBeGreaterThanOrEqual(1);
    expect(grantRows(u)).toBe(1);
    expect(balance(u)).toBe(300);
    json("public.signup_bonus_sweep(200)");
    expect(grantRows(u)).toBe(1);
    // The flusher marks alerted once; a second mark is a no-op; the row is otherwise immutable.
    const id = db.sql(`select id from signup_bonus_events where user_id = '${u}' and reason = 'grant_error'`);
    expect(json(`public.signup_bonus_mark_alerted(ARRAY[${id}]::bigint[])`)).toBe(1);
    expect(json(`public.signup_bonus_mark_alerted(ARRAY[${id}]::bigint[])`)).toBe(0);
    expect(() => db.sql(`update signup_bonus_events set reason = 'daily_cap' where id = ${id}`)).toThrow(/append-only/);
    expect(() => db.sql(`delete from signup_bonus_events where id = ${id}`)).toThrow(/append-only/);
  });

  it("a malformed setting is caught INSIDE the handler: grant_error event (22P02), auth update alive, the sweep retries once fixed (P1-3)", () => {
    const u = user("bad.setting@example.com");
    setSetting("signup_bonus_points", '"abc"');
    try {
      confirm(u);
      expect(db.sql(`select count(*) from auth.users where id = '${u}' and email_confirmed_at is not null`)).toBe("1");
      expect(grantRows(u)).toBe(0);
      expect(db.sql(`select detail from signup_bonus_events where user_id = '${u}' and reason = 'grant_error' order by id limit 1`)).toBe("22P02");
      expect(grant(u)).toMatchObject({ granted: false, reason: "grant_error" });
    } finally {
      setSetting("signup_bonus_points", "300");
    }
    json("public.signup_bonus_sweep(200)");
    expect(grantRows(u)).toBe(1);
    expect(grant(u)).toMatchObject({ already: true });
  });

  it("a deleted account keeps its claim (no foreign key); the same address re-registered gets nothing", () => {
    const u = user("leaver@example.com", { confirmed: true });
    expect(grantRows(u)).toBe(1);
    expect(db.sql(`select count(*) from pg_constraint where conrelid = 'public.signup_bonus_claims'::regclass and contype = 'f'`)).toBe("0");
    // Hard delete of the auth row (FK checks off only for this statement's session, as an operator purge would).
    db.sql(`SET session_replication_role = replica; DELETE FROM auth.users WHERE id = '${u}'`);
    expect(db.sql(`select count(*) from signup_bonus_claims where user_id = '${u}'`)).toBe("1");
    expect(() => db.sql(`delete from signup_bonus_claims where user_id = '${u}'`)).toThrow(/append-only/);
    const again = user("Leaver+new@example.com", { confirmed: true });
    expect(grantRows(again)).toBe(0);
    expect(events(again, "email_key_used")).toBe(1);
  });

  it("A1 daily cap: B blocked on A's daily lock; at cap 1 exactly one grant, the other daily_cap; next UTC day the sweep grants", async () => {
    const p = nextId(); const q = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${p}','cap.p@example.com',now()),('${q}','cap.q@example.com',now())`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    setSetting("signup_bonus_daily_cap", String(todayGranted() + 1));
    try {
      const r = await race(`public.grant_signup_bonus_atomic('${p}','verify')`, `public.grant_signup_bonus_atomic('${q}','verify')`);
      expect(r.bWasBlocked).toBe(true);
      expect(r.a).toMatchObject({ granted: true });
      expect(r.b).toMatchObject({ granted: false, reason: "daily_cap" });
      expect(grantRows(p) + grantRows(q)).toBe(1);
      expect(db.sql(`select count(*) from credit_ledger_kinds where ledger_id in ('signup_${p}','signup_${q}')`)).toBe("1");
      expect(db.sql(`select count(*) from signup_bonus_claims where granted and user_id in ('${p}','${q}')`)).toBe("1");
      expect(events(q, "daily_cap")).toBe(1);
      // Test clock: move today's counted claims to yesterday (append-only trigger off for this scratch step only).
      db.sql(`ALTER TABLE signup_bonus_claims DISABLE TRIGGER trg_block_signup_claim_mutation;
              UPDATE signup_bonus_claims SET created_at = created_at - interval '1 day';
              ALTER TABLE signup_bonus_claims ENABLE TRIGGER trg_block_signup_claim_mutation`);
      json("public.signup_bonus_sweep(200)");
      expect(grantRows(q)).toBe(1);
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  }, 30000);

  it("A1 counter-case: at cap 2 the same race grants both (B still waits on the daily lock)", async () => {
    const p = nextId(); const q = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${p}','cap2.p@example.com',now()),('${q}','cap2.q@example.com',now())`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    setSetting("signup_bonus_daily_cap", String(todayGranted() + 2));
    try {
      const r = await race(`public.grant_signup_bonus_atomic('${p}','verify')`, `public.grant_signup_bonus_atomic('${q}','verify')`);
      expect(r.bWasBlocked).toBe(true);
      expect(r.a).toMatchObject({ granted: true });
      expect(r.b).toMatchObject({ granted: true });
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  }, 30000);

  it("disabled: no grant and a disabled event; points come from the setting (123); re-enabled, the sweep grants", () => {
    setSetting("signup_bonus_enabled", "false");
    let u = "";
    try {
      u = user("while.off@example.com", { confirmed: true });
      expect(grantRows(u)).toBe(0);
      expect(events(u, "disabled")).toBe(1);
      expect(json("public.signup_bonus_sweep(200)")).toMatchObject({ disabled: true, granted: 0 });
    } finally {
      setSetting("signup_bonus_enabled", "true");
    }
    setSetting("signup_bonus_points", "123");
    try {
      json("public.signup_bonus_sweep(200)");
      expect(db.sql(`select delta from credit_ledger where id = 'signup_${u}'`)).toBe("123");
    } finally {
      setSetting("signup_bonus_points", "300");
    }
  });

  const topup = (u: string, id: string, status = "pending") =>
    db.sql(`INSERT INTO public.topups (id, user_id, amount_egp, reference, sender_name, sender_phone, receipt_file_id, status)
            VALUES ('${id}', '${u}', 100, 'ref_${id}', 'n', '0100', 'f', '${status}')`);

  it("A2 (PR-F D-0626): an old paying account gets old_account from the trigger and the dashboard (no claim, no event); the backfill seals it, no grant", () => {
    const u = user("old.payer@example.com", { createdDaysAgo: 40 });
    topup(u, `tp_${seq}`);
    json(`public.approve_topup_atomic('tp_${seq}', NULL)`);
    db.sql(`UPDATE auth.users SET email_confirmed_at = now() - interval '39 days' WHERE id = '${u}'`); // trigger: old_account
    expect(grantRows(u)).toBe(0);
    expect(grant(u)).toMatchObject({ granted: false, reason: "old_account" });
    expect(db.sql(`select count(*) from signup_bonus_claims where user_id = '${u}'`)).toBe("0");
    expect(Number(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}'`))).toBe(0);
    json("public.signup_bonus_backfill(1000, false)");
    expect(grantRows(u)).toBe(0);
    expect(db.sql(`select granted || '|' || coalesce(ledger_id,'null') || '|' || source from signup_bonus_claims where user_id = '${u}'`)).toBe("false|null|backfill");
  });

  it("A2 race: grant holds the user lock, approve_topup waits → grant first, then the top-up (one each)", async () => {
    const u = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${u}','race.grant.first@example.com',now())`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    topup(u, "tp_race_a");
    const r = await race(`public.grant_signup_bonus_atomic('${u}','dashboard')`, `public.approve_topup_atomic('tp_race_a', NULL)`);
    expect(r.bWasBlocked).toBe(true);
    expect(r.a).toMatchObject({ granted: true });
    expect(r.b).toMatchObject({ success: true, already_approved: false });
    expect(grantRows(u)).toBe(1);
    expect(db.sql(`select count(*) from credit_ledger where id = 'top_tp_race_a'`)).toBe("1");
  }, 30000);

  it("A2 race reverse: approve_topup holds, the grant waits → paid_account, no grant", async () => {
    const u = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${u}','race.approve.first@example.com',now())`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    topup(u, "tp_race_b");
    const r = await race(`public.approve_topup_atomic('tp_race_b', NULL)`, `public.grant_signup_bonus_atomic('${u}','dashboard')`);
    expect(r.bWasBlocked).toBe(true);
    expect(r.a).toMatchObject({ success: true });
    expect(r.b).toMatchObject({ granted: false, reason: "paid_account" });
    expect(grantRows(u)).toBe(0);
    expect(db.sql(`select granted from signup_bonus_claims where user_id = '${u}'`)).toBe("f");
  }, 30000);

  it("A2 counter-case (PR-F D-0626): an old free account (promo grant only) gets nothing from the trigger, dashboard, verify or sweep; only the backfill grants it, once", () => {
    const u = user("old.free@example.com", { createdDaysAgo: 50 });
    db.sql(`INSERT INTO credit_ledger (id, user_id, delta, type, note) VALUES ('promo_OLD_${seq}', '${u}', 50, 'grant', 'promo')`);
    db.sql(`UPDATE auth.users SET email_confirmed_at = now() - interval '49 days' WHERE id = '${u}'`); // trigger: old_account
    expect(grantRows(u)).toBe(0);
    for (const src of ["dashboard", "verify", "sweep"]) expect(grant(u, src), src).toMatchObject({ granted: false, reason: "old_account" });
    expect(db.sql(`select count(*) from signup_bonus_claims where user_id = '${u}'`)).toBe("0");
    expect(Number(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}'`))).toBe(0);
    json("public.signup_bonus_sweep(200)");
    expect(grantRows(u)).toBe(0);
    json("public.signup_bonus_backfill(1000, false)");
    expect(grantRows(u)).toBe(1);
    // the age check runs before the replay check: a backfilled old account answers old_account (not already), and nothing is written
    expect(grant(u)).toMatchObject({ granted: false, reason: "old_account" });
    json("public.signup_bonus_backfill(1000, false)");
    expect(grantRows(u)).toBe(1);
    expect(balance(u)).toBe(350);
  });

  it("backfill: dry run counts only; real run grants a free old user once and gives a paying one a granted=false claim; 2nd run 0", () => {
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    const free = nextId(); const paying = nextId(); const guest = nextId();
    db.sql(`INSERT INTO auth.users (id, email, created_at, email_confirmed_at) VALUES
      ('${free}','backfill.free@example.com', now() - interval '60 days', now() - interval '59 days'),
      ('${paying}','backfill.pay@example.com', now() - interval '60 days', now() - interval '59 days'),
      ('${guest}','guest_${hex32("bf")}@diger.tech', now() - interval '60 days', now() - interval '59 days')`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    topup(paying, "tp_bf", "approved");
    db.sql(`INSERT INTO credit_ledger (id, user_id, delta, type, note) VALUES ('top_tp_bf', '${paying}', 1000, 'topup', 't')`);
    const ledgerBefore = db.sql("select count(*) from credit_ledger");
    const dry = json("public.signup_bonus_backfill(1000, true)");
    expect(dry).toMatchObject({ dry_run: true, candidates: 2, paying: 1, free: 1 });
    expect(db.sql("select count(*) from credit_ledger")).toBe(ledgerBefore);
    expect(db.sql(`select count(*) from signup_bonus_claims where user_id in ('${free}','${paying}')`)).toBe("0");
    const real = json("public.signup_bonus_backfill(1000, false)");
    expect(real).toMatchObject({ dry_run: false, candidates: 2, granted: 1, paid_account: 1 });
    expect(grantRows(free)).toBe(1);
    expect(grantRows(paying)).toBe(0);
    expect(grantRows(guest)).toBe(0);
    expect(db.sql(`select source from signup_bonus_claims where user_id = '${free}'`)).toBe("backfill");
    expect(db.sql(`select granted from signup_bonus_claims where user_id = '${paying}'`)).toBe("f");
    expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ candidates: 0, granted: 0 });
  });

  it("backfill is neither capped nor counted toward the daily cap", () => {
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    const ids = [nextId(), nextId(), nextId()];
    db.sql(`INSERT INTO auth.users (id, email, created_at, email_confirmed_at) VALUES ${ids
      .map((id, i) => `('${id}','bf.cap${i}@example.com', now() - interval '70 days', now() - interval '69 days')`).join(",")}`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    const before = todayGranted();
    setSetting("signup_bonus_daily_cap", String(before));
    try {
      expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ granted: 3 });
      expect(todayGranted()).toBe(before);
      // The 3 backfill grants left room for exactly one normal grant at cap before + 1.
      setSetting("signup_bonus_daily_cap", String(before + 1));
      const fresh = user("after.backfill@example.com", { confirmed: true });
      expect(grantRows(fresh)).toBe(1);
      const late = user("after.backfill.2@example.com", { confirmed: true });
      expect(grantRows(late)).toBe(0);
      expect(events(late, "daily_cap")).toBe(1);
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  });

  it("e-mail changed after the grant and re-confirmed: still one grant", () => {
    const u = user("mover@example.com", { confirmed: true });
    expect(grantRows(u)).toBe(1);
    db.sql(`UPDATE auth.users SET email = 'mover.new@example.net', email_confirmed_at = null WHERE id = '${u}'`);
    confirm(u);
    expect(grant(u)).toMatchObject({ already: true });
    expect(grantRows(u)).toBe(1);
  });

  it("a guest that converts to a real address and confirms gets exactly one grant on the SAME user id", () => {
    const u = user(`guest_${hex32("conv")}@diger.tech`, { confirmed: true });
    expect(grantRows(u)).toBe(0);
    db.sql(`UPDATE auth.users SET email = 'converted@example.com' WHERE id = '${u}'`);
    expect(grant(u, "verify")).toMatchObject({ granted: true });
    expect(grant(u, "dashboard")).toMatchObject({ already: true });
    expect(grantRows(u)).toBe(1);
    expect(db.sql(`select user_id from signup_bonus_claims where ledger_id = 'signup_${u}'`)).toBe(u);
  });

  it("an unknown source is refused before any read", () => {
    const u = user("src@example.com");
    expect(grant(u, "client")).toMatchObject({ granted: false, reason: "bad_source" });
  });

  /** An auth user inserted with the confirmation trigger off (no automatic grant). */
  const quietUser = (email: string, createdSql = "now()", confirmedSql = "now()") => {
    const id = nextId();
    db.sql(`ALTER TABLE auth.users DISABLE TRIGGER on_email_confirmed_signup_bonus`);
    db.sql(`INSERT INTO auth.users (id, email, created_at, email_confirmed_at) VALUES ('${id}', '${email}', ${createdSql}, ${confirmedSql})`);
    db.sql(`ALTER TABLE auth.users ENABLE TRIGGER on_email_confirmed_signup_bonus`);
    return id;
  };
  const userLock = (u: string) => `pg_advisory_xact_lock(hashtextextended('signup_${u}', 0))`;
  const keyLock = (email: string) =>
    `pg_advisory_xact_lock(hashtextextended('signup_key:' || encode(sha256(convert_to(public.signup_email_key('${email}'), 'UTF8')), 'hex'), 0))`;
  const lastJson = (s: string) => { try { return JSON.parse(s.split("\n").filter((l) => l.startsWith("{")).pop() || "null"); } catch { return null; } };

  it("approve_topup_atomic on a missing id still answers topup_not_found (P1-1)", () => {
    expect(json(`public.approve_topup_atomic('top_nope_${seq}', NULL)`)).toMatchObject({ success: false, error: "topup_not_found" });
  });

  it("the sweep never waits on a user or e-mail key lock held by a live grant: it skips them, no 40P01, one grant each (P1-2)", async () => {
    const first = quietUser("sweep.first@example.com");
    const held = quietUser("sweep.held@example.com");
    const keyHeld = quietUser("sweep.key.held@example.com");
    const D = new Session(dbname); const W = new Session(dbname);
    try {
      await D.send(S); await W.send(S);
      await D.send("BEGIN;");
      await D.send(`SELECT ${userLock(held)}, ${keyLock("sweep.key.held@example.com")};`);
      await W.send("BEGIN;");
      let sweepRaw: string | null = null;
      const sweepP = W.send("SELECT public.signup_bonus_sweep(200);").then((r) => { sweepRaw = r; return r; });
      for (let i = 0; i < 50 && sweepRaw === null; i++) await sleep(100);
      const returnedWhileHeld = sweepRaw !== null;
      if (!returnedWhileHeld) {
        // The sweep waits on D's lock: end both sessions now so no lock outlives this test, and fail at once.
        D.close(); W.close();
        expect(returnedWhileHeld).toBe(true);
      }
      // D now finishes its own grant: it needs the daily lock the sweep's open transaction holds.
      const dP = D.send(`SELECT public.grant_signup_bonus_atomic('${held}','dashboard');`);
      await sleep(300);
      await sweepP;
      await W.send("COMMIT;");
      const dRaw = await dP;
      await D.send("COMMIT;");
      expect(returnedWhileHeld).toBe(true);
      expect(lastJson(sweepRaw ?? "")).toMatchObject({ skipped: 2 });
      expect(lastJson(dRaw)).toMatchObject({ granted: true });
    } finally { D.close(); W.close(); }
    expect(db.sql(`select count(*) from signup_bonus_events where detail = '40P01'`)).toBe("0");
    expect(grantRows(first)).toBe(1);
    expect(grantRows(held)).toBe(1);
    expect(grantRows(keyHeld)).toBe(0);
    json("public.signup_bonus_sweep(200)");
    expect(grantRows(keyHeld)).toBe(1);
    expect(grantRows(held)).toBe(1);
  }, 30000);

  it("the backfill skips a user whose lock is held (counted as skipped) and grants it on the next run (P1-2)", async () => {
    const old = quietUser("backfill.held@example.com", "now() - interval '80 days'", "now() - interval '79 days'");
    const D = new Session(dbname);
    try {
      await D.send(S); await D.send("BEGIN;"); await D.send(`SELECT ${userLock(old)};`);
      const W = new Session(dbname);
      try {
        await W.send(S);
        let raw: string | null = null;
        const p = W.send("SELECT public.signup_bonus_backfill(1000, false);").then((r) => { raw = r; return r; });
        for (let i = 0; i < 50 && raw === null; i++) await sleep(100);
        const returnedWhileHeld = raw !== null;
        await D.send("COMMIT;");
        await p;
        expect(returnedWhileHeld).toBe(true);
        expect(lastJson(raw ?? "")).toMatchObject({ skipped: 1 });
      } finally { W.close(); }
    } finally { D.close(); }
    expect(grantRows(old)).toBe(0);
    expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ granted: 1 });
    expect(grantRows(old)).toBe(1);
  }, 30000);

  it("each half of the paid check alone blocks the grant: an approved top-up only, or a top-up ledger row only (P2-2)", () => {
    const a = quietUser("paid.topup.only@example.com");
    topup(a, `tp_only_${seq}`, "approved");
    expect(grant(a)).toMatchObject({ granted: false, reason: "paid_account" });
    const b = quietUser("paid.ledger.only@example.com");
    db.sql(`INSERT INTO credit_ledger (id, user_id, delta, type, note) VALUES ('top_ledger_only_${seq}', '${b}', 100, 'topup', 't')`);
    expect(grant(b)).toMatchObject({ granted: false, reason: "paid_account" });
    expect(grantRows(a) + grantRows(b)).toBe(0);
  });

  it("the e-mail key lock: two users of one address at once, B waits and gets email_key_used (not a grant_error) (P2-3)", async () => {
    const a = quietUser("same.key@gmail.com");
    const b = quietUser("s.ame.key+x@googlemail.com");
    const r = await race(`public.grant_signup_bonus_atomic('${a}','backfill')`, `public.grant_signup_bonus_atomic('${b}','backfill')`);
    expect(r.bWasBlocked).toBe(true);
    expect(r.a).toMatchObject({ granted: true });
    expect(r.b).toMatchObject({ granted: false, reason: "email_key_used" });
    expect(events(b, "grant_error")).toBe(0);
  }, 30000);

  it("backfill with p_dry_run NULL is a dry run: counts only, writes nothing (P2-3)", () => {
    quietUser("dry.null@example.com", "now() - interval '90 days'", "now() - interval '89 days'");
    const before = db.sql("select count(*) from credit_ledger") + "|" + db.sql("select count(*) from signup_bonus_claims");
    expect(json("public.signup_bonus_backfill(1000, NULL)")).toMatchObject({ dry_run: true });
    expect(db.sql("select count(*) from credit_ledger") + "|" + db.sql("select count(*) from signup_bonus_claims")).toBe(before);
  });

  it("a suspended account gets no points from any path (grant, trigger, sweep, backfill); reactivated, the sweep grants it once", () => {
    const now1 = quietUser("ban.now@example.com");
    const old1 = quietUser("ban.old@example.com", "now() - interval '90 days'", "now() - interval '89 days'");
    db.sql(`UPDATE auth.users SET banned_until = now() + interval '7 days' WHERE id in ('${now1}','${old1}')`);
    expect(grant(now1, "verify")).toMatchObject({ granted: false, reason: "suspended" });
    const conf = nextId();
    db.sql(`INSERT INTO auth.users (id, email, banned_until) VALUES ('${conf}', 'ban.trigger@example.com', now() + interval '7 days')`);
    db.sql(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = '${conf}'`);
    json("public.signup_bonus_sweep(1000)");
    json("public.signup_bonus_backfill(1000, false)");
    for (const u of [now1, old1, conf]) {
      expect(grantRows(u)).toBe(0);
      expect(db.sql(`select count(*) from signup_bonus_claims where user_id = '${u}'`)).toBe("0");
      expect(db.sql(`select count(*) from signup_bonus_events where user_id = '${u}'`)).toBe("0");
    }
    db.sql(`UPDATE auth.users SET banned_until = now() - interval '1 minute' WHERE id = '${now1}'`);
    json("public.signup_bonus_sweep(1000)");
    json("public.signup_bonus_sweep(1000)");
    expect(grantRows(now1)).toBe(1);
  });

  // ---- D-0609: daily cap 10 by default, kill switch off, early warning at half the cap ----
  /** Test clock: today's claims and events become yesterday's (append-only triggers off for this scratch step only). */
  const newUtcDay = () =>
    db.sql(`ALTER TABLE signup_bonus_claims DISABLE TRIGGER trg_block_signup_claim_mutation;
            ALTER TABLE signup_bonus_events DISABLE TRIGGER trg_block_signup_event_mutation;
            UPDATE signup_bonus_claims SET created_at = created_at - interval '1 day'
              WHERE created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
            UPDATE signup_bonus_events SET created_at = created_at - interval '1 day'
              WHERE created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
            ALTER TABLE signup_bonus_events ENABLE TRIGGER trg_block_signup_event_mutation;
            ALTER TABLE signup_bonus_claims ENABLE TRIGGER trg_block_signup_claim_mutation`);
  const warnsToday = () => db.sql(`select count(*) || ':' || coalesce(string_agg(detail, ','), '') from signup_bonus_events
      where reason = 'daily_cap_warn' and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`);

  it("migration defaults (D-0609): kill switch OFF, daily cap 10, 300 points; no code path turns the switch on", () => {
    expect(migrationDefaults).toBe("signup_bonus_daily_cap=10,signup_bonus_enabled=false,signup_bonus_points=300");
    expect(db.sql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosrc ilike '%signup_bonus_enabled%' and p.prosrc ~* '(update|insert)[^;]*settings_private'`)).toBe("0");
  });

  it("no cap setting at all → the fallback is 10 (not 200): 10 grants, the 11th is daily_cap", () => {
    newUtcDay();
    db.sql(`DELETE FROM public.settings_private WHERE key = 'signup_bonus_daily_cap'`);
    try {
      const ids = Array.from({ length: 11 }, (_, i) => quietUser(`fallback.${i}@example.com`));
      const out = ids.map((u) => grant(u, "verify"));
      expect(out.filter((o) => o.granted).length).toBe(10);
      expect(out[10]).toMatchObject({ granted: false, reason: "daily_cap" });
    } finally {
      db.sql(`INSERT INTO public.settings_private (key, value) VALUES ('signup_bonus_daily_cap', '100000'::jsonb)`);
    }
  });

  it("at cap 10: grants 1-4 no warn, grant 5 exactly one warn (5/10), grants 6-10 no more, the 11th is daily_cap; a new UTC day warns again", () => {
    newUtcDay();
    setSetting("signup_bonus_daily_cap", "10");
    try {
      const ids = Array.from({ length: 11 }, (_, i) => quietUser(`warn.${i}@example.com`));
      ids.slice(0, 10).forEach((u, i) => {
        expect(grant(u, i % 2 ? "dashboard" : "verify")).toMatchObject({ granted: true });
        expect(warnsToday()).toBe(i + 1 < 5 ? "0:" : "1:5/10");
      });
      expect(grant(ids[10], "verify")).toMatchObject({ granted: false, reason: "daily_cap" });
      expect(warnsToday()).toBe("1:5/10");
      newUtcDay();
      const next = Array.from({ length: 5 }, (_, i) => quietUser(`warn.next.${i}@example.com`));
      next.forEach((u) => expect(grant(u, "verify")).toMatchObject({ granted: true }));
      expect(warnsToday()).toBe("1:5/10");
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  });

  it("at cap 1: the first grant warns once (ceil(1/2) = 1), the second is refused with daily_cap and no second warn", () => {
    newUtcDay();
    setSetting("signup_bonus_daily_cap", "1");
    try {
      const a = quietUser("warn.cap1.a@example.com"); const b = quietUser("warn.cap1.b@example.com");
      expect(grant(a, "verify")).toMatchObject({ granted: true });
      expect(warnsToday()).toBe("1:1/1");
      expect(grant(b, "verify")).toMatchObject({ granted: false, reason: "daily_cap" });
      expect(warnsToday()).toBe("1:1/1");
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  });

  it("backfill grants never count and never warn; the kill switch OFF means no grant, no warn, no count", () => {
    newUtcDay();
    setSetting("signup_bonus_daily_cap", "2");
    try {
      const olds = [0, 1, 2].map((i) => quietUser(`warn.bf.${i}@example.com`, "now() - interval '90 days'", "now() - interval '89 days'"));
      expect(json("public.signup_bonus_backfill(1000, false)").granted).toBeGreaterThanOrEqual(3);
      olds.forEach((u) => expect(grantRows(u)).toBe(1));
      expect(todayGranted()).toBe(0);
      expect(warnsToday()).toBe("0:");
      setSetting("signup_bonus_enabled", "false");
      const off = quietUser("warn.off@example.com");
      expect(grant(off, "verify")).toMatchObject({ granted: false, reason: "disabled" });
      expect(todayGranted()).toBe(0);
      expect(warnsToday()).toBe("0:");
      setSetting("signup_bonus_enabled", "true");
      expect(grant(off, "verify")).toMatchObject({ granted: true });
      expect(warnsToday()).toBe("1:1/2");
    } finally {
      setSetting("signup_bonus_enabled", "true");
      setSetting("signup_bonus_daily_cap", "100000");
    }
  });

  it("two parallel grants crossing the threshold write exactly one warn (B waits on the daily lock)", async () => {
    newUtcDay();
    setSetting("signup_bonus_daily_cap", "4");
    try {
      expect(grant(quietUser("warn.race.0@example.com"), "verify")).toMatchObject({ granted: true });
      expect(warnsToday()).toBe("0:");
      const p = quietUser("warn.race.p@example.com"); const q = quietUser("warn.race.q@example.com");
      const r = await race(`public.grant_signup_bonus_atomic('${p}','verify')`, `public.grant_signup_bonus_atomic('${q}','dashboard')`);
      expect(r.bWasBlocked).toBe(true);
      expect(r.a).toMatchObject({ granted: true });
      expect(r.b).toMatchObject({ granted: true });
      expect(warnsToday()).toBe("1:2/4");
    } finally {
      setSetting("signup_bonus_daily_cap", "100000");
    }
  }, 30000);
  it("G3: the confirm trigger never blocks the auth.users write, even when the grant function itself cannot run", () => {
    db.sql(`ALTER FUNCTION public.grant_signup_bonus_atomic(uuid, text) RENAME TO grant_signup_bonus_atomic_g3`);
    let u = "";
    let confirmError = "";
    try {
      u = quietUser("g3.wrapper@example.com", "now()", "null");
      try { confirm(u); } catch (e) { confirmError = String(e); }
    } finally {
      db.sql(`ALTER FUNCTION public.grant_signup_bonus_atomic_g3(uuid, text) RENAME TO grant_signup_bonus_atomic`);
    }
    expect(confirmError).toBe("");
    expect(db.sql(`select email_confirmed_at is not null from auth.users where id = '${u}'`)).toBe("t");
    expect(grantRows(u)).toBe(0);
    // Counter-case: with the function back, the same confirm path grants once.
    const v = quietUser("g3.wrapper.ok@example.com", "now()", "null");
    confirm(v);
    expect(grantRows(v)).toBe(1);
  });

  it("D-1: a real backfill while the switch is OFF touches nothing (no event, no claim, no grant), also after enable + sweep; the dry run still counts", () => {
    const olds = [0, 1].map((i) => quietUser(`d1.old.${i}@example.com`, "now() - interval '120 days'", "now() - interval '119 days'"));
    const inList = olds.map((u) => `'${u}'`).join(",");
    const mineEvents = () => Number(db.sql(`select count(*) from signup_bonus_events where user_id in (${inList})`));
    const mineClaims = () => Number(db.sql(`select count(*) from signup_bonus_claims where user_id in (${inList})`));
    const mineGrants = () => Number(db.sql(`select count(*) from credit_ledger where id in (${olds.map((u) => `'signup_${u}'`).join(",")})`));
    const allEvents = () => db.sql("select count(*) from signup_bonus_events");
    const allLedger = () => db.sql("select count(*) from credit_ledger");
    setSetting("signup_bonus_enabled", "false");
    try {
      const eventsBefore = allEvents(); const ledgerBefore = allLedger();
      expect(json("public.signup_bonus_backfill(1000, true)")).toMatchObject({ dry_run: true, candidates: 2, free: 2 });
      const real = json("public.signup_bonus_backfill(1000, false)");
      expect(real).toMatchObject({ dry_run: false, disabled: true, granted: 0 });
      expect(allEvents()).toBe(eventsBefore);
      expect(allLedger()).toBe(ledgerBefore);
      expect(mineEvents()).toBe(0);
      expect(mineClaims()).toBe(0);
    } finally {
      setSetting("signup_bonus_enabled", "true");
    }
    json("public.signup_bonus_sweep(200)");
    expect(mineEvents()).toBe(0);
    expect(mineGrants()).toBe(0);
    expect(mineClaims()).toBe(0);
    // Counter-case: once the switch is on, the real backfill grants them once.
    expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ dry_run: false, granted: 2 });
    expect(mineGrants()).toBe(2);
  });
  it("D-2: a backfill grant call while the switch is OFF leaves no 'disabled' event, so enable + sweep grants nothing; a NEW account's other sources still log it; ON backfill grants once", () => {
    const old = quietUser("d2.old@example.com", "now() - interval '130 days'", "now() - interval '129 days'");
    const banned = quietUser("d2.banned@example.com", "now() - interval '130 days'", "now() - interval '129 days'");
    db.sql(`UPDATE auth.users SET banned_until = now() + interval '30 days' WHERE id = '${banned}'`);
    const viaDashboard = quietUser("d2.dash@example.com", "now() - interval '130 days'", "now() - interval '129 days'");
    const freshDashboard = quietUser("d2.fresh@example.com", "now()", "now()");
    setSetting("signup_bonus_enabled", "false");
    try {
      // The call a running backfill makes after the switch went OFF mid-run (CR-G2-A-r3 probe P4).
      expect(grant(old, "backfill")).toMatchObject({ granted: false, reason: "disabled" });
      expect(events(old, "disabled")).toBe(0);
      // PR-F (D-0626, HoCR G1-F P2-4): an OLD account's dashboard call is old_account and logs nothing ...
      expect(grant(viaDashboard, "dashboard")).toMatchObject({ granted: false, reason: "old_account" });
      expect(events(viaDashboard, "disabled")).toBe(0);
      // ... while a NEW account's dashboard (and verify/trigger) still log 'disabled', so the sweep retry design is unchanged.
      expect(grant(freshDashboard, "dashboard")).toMatchObject({ granted: false, reason: "disabled" });
      expect(events(freshDashboard, "disabled")).toBe(1);
    } finally {
      setSetting("signup_bonus_enabled", "true");
    }
    const swept = json("public.signup_bonus_sweep(200)");
    expect(swept.disabled).toBeUndefined();
    expect(grantRows(old)).toBe(0);
    expect(grantRows(viaDashboard)).toBe(0);
    expect(grantRows(freshDashboard)).toBe(1);
    // Counter-case: once ON, the real backfill grants both old users once, uncapped, no paid, the suspended one never.
    const counted = todayGranted();
    expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ dry_run: false, granted: 2, paid_account: 0 });
    expect(grantRows(old)).toBe(1);
    expect(grantRows(viaDashboard)).toBe(1);
    expect(grantRows(banned)).toBe(0);
    expect(todayGranted()).toBe(counted);
    expect(json("public.signup_bonus_backfill(1000, false)")).toMatchObject({ granted: 0 });
    expect(grantRows(old)).toBe(1);
    db.sql(`UPDATE auth.users SET banned_until = null WHERE id = '${banned}'`);
    json("public.signup_bonus_backfill(1000, false)");
  });

  it("N1: a JSON null or a missing signup_bonus_enabled row is OFF: real backfill disabled:true, a confirm grants 0", () => {
    const shapes: Array<[string, () => void]> = [
      ["json null", () => setSetting("signup_bonus_enabled", "null")],
      ["row missing", () => db.sql(`DELETE FROM public.settings_private WHERE key = 'signup_bonus_enabled'`)],
    ];
    for (const [label, apply] of shapes) {
      const old = quietUser(`n1.old.${label.replace(" ", "")}@example.com`, "now() - interval '140 days'", "now() - interval '139 days'");
      apply();
      try {
        expect(json("public.signup_bonus_backfill(1000, false)"), label).toMatchObject({ dry_run: false, disabled: true, granted: 0 });
        expect(grantRows(old), label).toBe(0);
        const fresh = user(`n1.fresh.${label.replace(" ", "")}@example.com`);
        confirm(fresh);
        expect(grantRows(fresh), label).toBe(0);
        expect(json("public.signup_bonus_sweep(200)"), label).toMatchObject({ disabled: true, granted: 0 });
      } finally {
        db.sql(`INSERT INTO public.settings_private (key, value) VALUES ('signup_bonus_enabled', 'true'::jsonb)
                ON CONFLICT (key) DO UPDATE SET value = 'true'::jsonb`);
      }
      json("public.signup_bonus_backfill(1000, false)");
      json("public.signup_bonus_sweep(200)");
    }
  });
});
