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

describe.skipIf(!scratchPgTarget())("S4 C1: the aggregate daily provider cap on a real Postgres", () => {
  let db: ScratchDb;
  const reserve = (provider: string, est: number, cap: number) => JSON.parse(db.sql(`${S} select public.reserve_provider_spend_atomic(NULL, '${provider}', ${est}, ${cap})`));
  const reserveAsync = async (provider: string, est: number, cap: number) => JSON.parse(await db.sqlAsync(`${S} select public.reserve_provider_spend_atomic(NULL, '${provider}', ${est}, ${cap})`));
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

    // two concurrent sessions fight for the last 0.1: exactly ONE is admitted (the advisory lock serialises them)
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => reserveAsync(["treg", "firecrawl", "contextdev"][i % 3], 0.1, 100)));
    expect(results.filter((r) => r.allowed === true)).toHaveLength(1);
    expect(results.filter((r) => r.allowed === false).every((r) => r.reason === "aggregate_cap")).toBe(true);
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
