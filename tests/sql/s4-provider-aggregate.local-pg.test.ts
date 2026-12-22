import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";

/**
 * S4 C1 on a real scratch Postgres (set DIGR_TEST_PG; skipped visibly when none is set). Nothing connects to Supabase.
 * All non-LLM providers together may not exceed 10 USD per UTC day, decided under the SAME advisory lock as the per-provider cap.
 * The tests run in order on ONE database and build on each other (the ledger is append-only, so rows are never removed).
 */
const MIGRATION = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261222122000_provider_aggregate_daily_cap.sql"), "utf8");
const S = "SET ROLE service_role;";
const DAY_START = "(date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')";
const RESERVE_LINE = (provider: string, est: number, cap: number) => `select 'R=' || public.reserve_provider_spend_atomic(NULL, '${provider}', ${est}, ${cap})::text;\n`;

/**
 * A real two-session race (skill: two-session race tests). Session A reserves inside an OPEN transaction, so it holds the advisory lock; session B then reserves.
 * The test PROVES B is waiting on A (pg_blocking_pids(B) contains A, and A holds an advisory lock) and that B has no answer yet, and only then commits A.
 * Without the lock B is never blocked and the proof fails; a timing guess is never used as evidence.
 */
async function provenRace(db: ScratchDb, first: [string, number, number], second: [string, number, number]) {
  const a = db.open();
  const b = db.open();
  try {
    for (const session of [a, b]) session.send(`SET ROLE service_role;\nselect 'PID=' || pg_backend_pid();\n`);
    const aPid = Number((await a.waitFor(/PID=(\d+)/))[1]);
    const bPid = Number((await b.waitFor(/PID=(\d+)/))[1]);
    expect(aPid).not.toBe(bPid);

    a.send(`BEGIN;\n${RESERVE_LINE(...first)}`);
    const resultA = JSON.parse((await a.waitFor(/R=(\{.*\})/))[1]);
    // A's transaction is still open and holds the advisory lock
    expect(Number(db.sql(`select count(*) from pg_locks where pid = ${aPid} and locktype = 'advisory' and granted`))).toBeGreaterThanOrEqual(1);

    b.send(RESERVE_LINE(...second));
    let blockers = "";
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      blockers = db.sql(`select coalesce(array_to_string(pg_blocking_pids(${bPid}), ','), '')`);
      if (blockers.split(",").includes(String(aPid))) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!blockers.split(",").includes(String(aPid))) throw new Error(`session B (pid ${bPid}) is not waiting on session A (pid ${aPid}): pg_blocking_pids = [${blockers}]. The reserve takes no lock.`);
    // B is blocked: it has not answered yet, A has not committed yet
    expect(b.has(/R=/)).toBe(false);

    a.send("COMMIT;\n");
    const resultB = JSON.parse((await b.waitFor(/R=(\{.*\})/))[1]);
    return { resultA, resultB, aPid, bPid };
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

describe.skipIf(!scratchPgTarget())("S4 C1: the aggregate daily provider cap on a real Postgres", () => {
  let db: ScratchDb;
  const reserve = (provider: string, est: number, cap: number) => JSON.parse(db.sql(`${S} select public.reserve_provider_spend_atomic(NULL, '${provider}', ${est}, ${cap})`));
  const seed = (provider: string, usd: number, when = "now()") => db.sql(`insert into provider_costs (provider, units, cost_usd, created_at) values ('${provider}', 1, ${usd}, ${when})`);
  const todayNonLlm = () => Number(db.sql(`select coalesce(sum(cost_usd),0) from provider_costs where provider <> 'llm' and created_at >= ${DAY_START}`));
  const rowCount = () => Number(db.sql("select count(*) from provider_costs"));
  /** Adds one row so that today's non-LLM total becomes exactly `usd`. */
  const topUpTo = (usd: number) => { const gap = Math.round((usd - todayNonLlm()) * 1e6) / 1e6; expect(gap).toBeGreaterThanOrEqual(0); if (gap > 0) seed("contextdev", gap); expect(todayNonLlm()).toBeCloseTo(usd, 6); };

  beforeAll(() => { db = createScratchDb(); }, 180000);
  afterAll(() => db?.drop());

  it("the new body is the live one (the migration ran) and keeps its signature, security and grants", () => {
    expect(db.sql("select prosrc like '%aggregate_cap%' from pg_proc where proname='reserve_provider_spend_atomic'")).toBe("t");
    const row = db.sql(`select has_function_privilege('anon','public.reserve_provider_spend_atomic(text,text,numeric,numeric)','execute'), has_function_privilege('authenticated','public.reserve_provider_spend_atomic(text,text,numeric,numeric)','execute'), has_function_privilege('service_role','public.reserve_provider_spend_atomic(text,text,numeric,numeric)','execute'), prosecdef from pg_proc where proname='reserve_provider_spend_atomic'`);
    expect(row).toBe("f|f|t|t");
    // applying it twice changes nothing
    db.sql(MIGRATION);
    expect(db.sql("select count(*) from pg_proc where proname='reserve_provider_spend_atomic'")).toBe("1");
  });

  it("a normal day (about 2 USD in total) allows every call, and yesterday's rows are not counted today", () => {
    // 200 USD yesterday (the last second of the previous UTC day) must not count
    seed("firecrawl", 100, `${DAY_START} - interval '1 second'`);
    seed("contextdev", 100, `${DAY_START} - interval '1 second'`);
    expect(todayNonLlm()).toBe(0);
    for (const [provider, est, cap] of [["treg", 0.5, 0.8], ["firecrawl", 0.7, 2], ["contextdev", 0.8, 2]] as const) {
      expect(reserve(provider, est, cap)).toMatchObject({ allowed: true });
    }
    expect(todayNonLlm()).toBeCloseTo(2.0, 6);
  });

  it("over the aggregate by one call is denied with reason aggregate_cap and writes nothing; landing exactly on 10 is allowed", async () => {
    topUpTo(9.9);
    const before = rowCount();
    const denied = reserve("firecrawl", 0.2, 100);
    expect(denied).toMatchObject({ allowed: false, reason: "aggregate_cap", aggregate_cap: 10 });
    expect(Number(denied.aggregate_spend)).toBeCloseTo(9.9, 6);
    expect(rowCount()).toBe(before);

    // two sessions fight for the last 0.1: A holds the advisory lock in an open transaction, B is PROVEN to wait on it (pg_blocking_pids), then A commits
    // and B is refused. Exactly ONE is admitted. (Without the lock B is never blocked and provenRace throws.)
    const { resultA, resultB } = await provenRace(db, ["treg", 0.1, 100], ["firecrawl", 0.1, 100]);
    expect(resultA).toMatchObject({ allowed: true });
    expect(resultB).toMatchObject({ allowed: false, reason: "aggregate_cap" });
    expect(Number(resultB.aggregate_spend)).toBeCloseTo(10.0, 6);
    expect(todayNonLlm()).toBeCloseTo(10.0, 6);
    expect(rowCount()).toBe(before + 1);

    // the day is full: even a tiny call is refused
    expect(reserve("treg", 0.001, 100)).toMatchObject({ allowed: false, reason: "aggregate_cap" });
  }, 120000);

  it("LLM rows are in provider_costs too but never count toward the aggregate, and an LLM reserve is not aggregate-limited", () => {
    seed("llm", 50);
    expect(todayNonLlm()).toBeCloseTo(10.0, 6);
    // a non-LLM call is still refused for the aggregate, not because of the LLM 50 USD
    expect(reserve("firecrawl", 0.001, 100)).toMatchObject({ allowed: false, reason: "aggregate_cap" });
    expect(Number(reserve("firecrawl", 0.001, 100).aggregate_spend)).toBeCloseTo(10.0, 6);
    // the LLM path is untouched by the aggregate (its own limits live elsewhere)
    expect(reserve("llm", 0.1, 100)).toMatchObject({ allowed: true });
  });

  it("the per-provider cap is decided first: its reason wins when both caps are exceeded", () => {
    expect(reserve("treg", 0.01, 0.01)).toMatchObject({ allowed: false, reason: "provider_cap" });
    expect(reserve("treg", 0.01, 100)).toMatchObject({ allowed: false, reason: "aggregate_cap" });
  });
});

/**
 * G2-QA r2 (O-S4-FIX946). A SECOND database so these tests do not disturb the chained state above. The session time zone is set INSIDE the statement,
 * so the result does not depend on the PGTZ of the test run (CI and the server differ): the day boundary is the UTC midnight in every zone.
 */
describe.skipIf(!scratchPgTarget())("S4 C1: the UTC day boundary in any session time zone, and the per-provider race", () => {
  let db: ScratchDb;
  const reserveIn = (tz: string, provider: string, est: number, cap: number) => JSON.parse(db.sql(`SET TIME ZONE '${tz}'; ${S} select public.reserve_provider_spend_atomic(NULL, '${provider}', ${est}, ${cap})`));
  const seed = (provider: string, usd: number, when: string) => db.sql(`insert into provider_costs (provider, units, cost_usd, created_at) values ('${provider}', 1, ${usd}, ${when})`);
  const todayNonLlm = () => Number(db.sql(`select coalesce(sum(cost_usd),0) from provider_costs where provider <> 'llm' and created_at >= ${DAY_START}`));

  beforeAll(() => { db = createScratchDb(); }, 180000);
  afterAll(() => db?.drop());

  it("a session WEST of UTC (America/Los_Angeles): spend from the first hours of the UTC day still counts (no under-count)", () => {
    seed("contextdev", 9, `${DAY_START} + interval '1 second'`);
    expect(todayNonLlm()).toBeCloseTo(9, 6);
    const denied = reserveIn("America/Los_Angeles", "firecrawl", 1.2, 100);
    expect(denied).toMatchObject({ allowed: false, reason: "aggregate_cap" });
    expect(Number(denied.aggregate_spend)).toBeCloseTo(9, 6);
  });

  it("a session EAST of UTC (Africa/Cairo): yesterday's last second is NOT counted today (no over-count)", () => {
    seed("treg", 100, `${DAY_START} - interval '1 second'`);
    seed("firecrawl", 100, `${DAY_START} - interval '1 second'`);
    const allowed = reserveIn("Africa/Cairo", "treg", 0.5, 0.8);
    expect(allowed).toMatchObject({ allowed: true });
    // the same answer in UTC
    expect(reserveIn("UTC", "firecrawl", 0.2, 2)).toMatchObject({ allowed: true });
  });

  it("the stamped row time is the real time in every session zone (not shifted by the zone offset)", () => {
    for (const tz of ["Africa/Cairo", "America/Los_Angeles", "UTC"]) {
      const result = reserveIn(tz, "contextdev", 0.001, 100);
      expect(result).toMatchObject({ allowed: true });
      expect(db.sql(`select abs(extract(epoch from (now() - created_at))) < 120 from provider_costs where id = ${result.cost_id}`)).toBe("t");
    }
  });

  it("per-provider cap race: B is proven to wait on A's lock, then is refused with provider_cap (LLM rows, so the aggregate plays no part)", async () => {
    seed("llm", 0.75, "now()");
    const { resultA, resultB } = await provenRace(db, ["llm", 0.05, 0.8], ["llm", 0.05, 0.8]);
    expect(resultA).toMatchObject({ allowed: true });
    expect(resultB).toMatchObject({ allowed: false, reason: "provider_cap" });
    expect(Number(db.sql("select sum(cost_usd) from provider_costs where provider = 'llm' and created_at >= " + DAY_START))).toBeCloseTo(0.8, 6);
  }, 60000);
});
