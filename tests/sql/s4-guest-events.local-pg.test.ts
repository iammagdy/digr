import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";

/**
 * DT-20261222-S4 B1: the real guest migration (20261222121000_guest_start_limits.sql) on a scratch Postgres (set DIGR_TEST_PG). Skipped when none is configured; GitHub CI runs it.
 * Only made-up hashes and made-up costs. Never touches Supabase.
 */
const S = "SET ROLE service_role;";
const H = (n: number) => `${String(n).padStart(2, "0")}${"ab".repeat(31)}`; // 64 hex-like characters
const json = (db: ScratchDb, call: string) => JSON.parse(db.sql(`${S} select ${call}`));
const admit = (db: ScratchDb, kind: string, hash: string, ipLimit = 3, globalLimit = 150) =>
  json(db, `public.admit_guest_event('${kind}','${hash}',${ipLimit},${globalLimit})`);
const rows = (db: ScratchDb, where = "true") => Number(db.sql(`select count(*) from public.guest_events where ${where}`));
const reset = (db: ScratchDb) => db.sql("truncate public.guest_events; truncate public.llm_usage");

describe.skipIf(!scratchPgTarget())("S4 B1: guest_events + admit_guest_event + guest_llm_spend_today on a real Postgres", () => {
  let db: ScratchDb;
  beforeAll(() => { db = createScratchDb(); }, 120000);
  afterAll(() => db?.drop());

  it("the migration ran: the table and both functions exist", () => {
    expect(db.sql("select to_regclass('public.guest_events') is not null")).toBe("t");
    expect(db.sql("select count(*) from pg_proc where proname in ('admit_guest_event','guest_llm_spend_today')")).toBe("2");
  });

  it("only the service role can run the functions or read the table (RLS on, no grant for the others)", () => {
    expect(db.sql("select relrowsecurity from pg_class where oid = 'public.guest_events'::regclass")).toBe("t");
    for (const role of ["anon", "authenticated"]) {
      expect(db.sql(`select has_function_privilege('${role}', 'public.admit_guest_event(text,text,integer,integer)', 'EXECUTE')`)).toBe("f");
      expect(db.sql(`select has_function_privilege('${role}', 'public.guest_llm_spend_today()', 'EXECUTE')`)).toBe("f");
      expect(db.sql(`select has_table_privilege('${role}', 'public.guest_events', 'SELECT')`)).toBe("f");
      expect(db.sql(`select has_table_privilege('${role}', 'public.guest_events', 'INSERT')`)).toBe("f");
    }
    expect(db.sql("select has_function_privilege('service_role', 'public.admit_guest_event(text,text,integer,integer)', 'EXECUTE')")).toBe("t");
    expect(db.sql("select has_function_privilege('service_role', 'public.guest_llm_spend_today()', 'EXECUTE')")).toBe("t");
  });

  it("a connection gets exactly its limit of starts, then 'ip'; another connection is not affected; a refusal is not recorded", () => {
    reset(db);
    for (let i = 1; i <= 3; i++) expect(admit(db, "start", H(1))).toMatchObject({ allowed: true, ip_count: i });
    expect(admit(db, "start", H(1))).toMatchObject({ allowed: false, reason: "ip", count: 3 });
    expect(rows(db, `ip_hash = '${H(1)}'`)).toBe(3);
    expect(admit(db, "start", H(2))).toMatchObject({ allowed: true, ip_count: 1 });
  });

  it("the platform-wide limit refuses with 'global' and records nothing", () => {
    reset(db);
    expect(admit(db, "start", H(1), 10, 2).allowed).toBe(true);
    expect(admit(db, "start", H(2), 10, 2).allowed).toBe(true);
    expect(admit(db, "start", H(3), 10, 2)).toMatchObject({ allowed: false, reason: "global", count: 2 });
    expect(rows(db)).toBe(2);
  });

  it("the per-connection check comes before the global one", () => {
    reset(db);
    admit(db, "start", H(1), 1, 1);
    expect(admit(db, "start", H(1), 1, 1).reason).toBe("ip");
  });

  it("start and turn are counted apart; the turn limit works with the biggest platform number the app sends", () => {
    reset(db);
    for (let i = 0; i < 3; i++) expect(admit(db, "start", H(1)).allowed).toBe(true);
    for (let i = 0; i < 12; i++) expect(admit(db, "turn", H(1), 12, 2147483647).allowed).toBe(true);
    expect(admit(db, "turn", H(1), 12, 2147483647)).toMatchObject({ allowed: false, reason: "ip" });
    expect(admit(db, "start", H(1)).reason).toBe("ip");
  });

  it("a limit of zero refuses every event", () => {
    reset(db);
    expect(admit(db, "start", H(1), 0, 150)).toMatchObject({ allowed: false, reason: "ip" });
    expect(admit(db, "start", H(1), 3, 0)).toMatchObject({ allowed: false, reason: "global" });
  });

  it("bad input is refused as bad_input and records nothing", () => {
    reset(db);
    expect(admit(db, "start", "tooshort").reason).toBe("bad_input");
    expect(admit(db, "start", "unknown").reason).toBe("bad_input"); // the bare word: the app hashes it, so it never reaches here
    expect(admit(db, "login", H(1)).reason).toBe("bad_input");
    expect(admit(db, "start", H(1), -1, 150).reason).toBe("bad_input");
    expect(admit(db, "start", H(1), 3, -1).reason).toBe("bad_input");
    expect(json(db, "public.admit_guest_event('start',NULL,3,150)").reason).toBe("bad_input");
    expect(json(db, `public.admit_guest_event('start','${H(1)}',NULL,150)`).reason).toBe("bad_input");
    expect(rows(db)).toBe(0);
  });

  it("a 64-character hash (what the app sends, also for the 'unknown' bucket) is accepted", () => {
    reset(db);
    const unknown = "a".repeat(64);
    expect(admit(db, "start", unknown).allowed).toBe(true);
  });

  it("rolling 24 hours: 23 h old counts, 24.5 h old does not count but is still kept, 26 h old is pruned at the next call", () => {
    reset(db);
    db.sql(`insert into public.guest_events (kind, ip_hash, created_at) values
      ('start','${H(1)}', now() - interval '23 hours'),
      ('start','${H(1)}', now() - interval '24 hours 30 minutes'),
      ('start','${H(1)}', now() - interval '26 hours')`);
    expect(admit(db, "start", H(1), 2, 150)).toMatchObject({ allowed: true, ip_count: 2 }); // only the 23 h row counted, plus this one
    expect(rows(db, "created_at < now() - interval '25 hours'")).toBe(0); // the 26 h row went
    expect(rows(db, "created_at < now() - interval '24 hours'")).toBe(1); // the 24.5 h row is still there (retention is about 25 h)
    expect(admit(db, "start", H(1), 2, 150)).toMatchObject({ allowed: false, reason: "ip", count: 2 });
  });

  it("the stored row holds the hash only (no dots, no colons: not an address)", () => {
    reset(db);
    admit(db, "start", H(7));
    expect(db.sql("select count(*) from public.guest_events where ip_hash !~ '^[0-9a-f]+$'")).toBe("0");
  });

  it("concurrent calls: 8 at once with a limit of 3 admit exactly 3 (one lock)", async () => {
    reset(db);
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      db.sqlAsync(`${S} select (public.admit_guest_event('start','${H(9)}',3,150)->>'allowed')`)));
    expect(results.filter((r) => r === "true")).toHaveLength(3);
    expect(rows(db, `ip_hash = '${H(9)}'`)).toBe(3);
  }, 60000);

  describe("guest_llm_spend_today", () => {
    const usage = (userId: string | null, reason: string | null, cost: number, when = "now()") =>
      `insert into public.llm_usage (user_id, tokens_in, tokens_out, model, reason, cost_usd, created_at) values (${userId ? `'${userId}'` : "NULL"}, 1, 1, 'm', ${reason === null ? "NULL" : `'${reason}'`}, ${cost}, ${when})`;
    const spend = (extra = "") => Number(db.sql(`${extra}${S} select public.guest_llm_spend_today()`));
    const USER = "00000000-0000-0000-0000-0000000000b1";

    it("sums only guest rows (no user id, reason guest_...) of today; a real user's row, another reason, a lookalike reason and yesterday's row do not count", () => {
      reset(db);
      db.sql(`insert into auth.users (id,email) values ('${USER}','u@t') on conflict do nothing`);
      db.sql(usage(null, "guest_chat", 0.25));
      db.sql(usage(null, "guest_agent", 0.5));
      db.sql(usage(USER, "guest_chat", 9)); // a real user: never a guest row
      db.sql(usage(null, "chat", 9)); // no guest_ prefix
      db.sql(usage(null, "guestXchat", 9)); // the underscore is a literal underscore, not "any character"
      db.sql(usage(null, null, 9));
      db.sql(usage(null, "guest_chat", 9, "(date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc') - interval '1 minute'")); // yesterday, UTC
      expect(spend()).toBeCloseTo(0.75, 6);
    });
    it("nothing today is zero, not null", () => {
      reset(db);
      expect(db.sql(`${S} select public.guest_llm_spend_today()`)).toBe("0");
    });
    it("the day is the UTC day whatever the session time zone is", () => {
      reset(db);
      db.sql(usage(null, "guest_chat", 0.4));
      db.sql(usage(null, "guest_chat", 7, "(date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc') - interval '1 second'"));
      for (const zone of ["UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        expect(spend(`SET timezone = '${zone}'; `), zone).toBeCloseTo(0.4, 6);
      }
    });
  });
});
