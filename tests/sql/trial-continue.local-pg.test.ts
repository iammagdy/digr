import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261213-trial-points PR-C1: the sample continuation (PLAN v2.1 test 9 and the SQL half of test 10; CTO D-0622) on the REAL
 * migrations in a scratch Postgres (DIGR_TEST_PG). Never Supabase. The scenario bodies live in helpers/trialScenarios.ts (SAMPLE),
 * so the mutant harness runs the very same checks.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const C1_FUNCTIONS = ["sample_terms(jsonb,text)", "continue_sample_atomic(text,uuid)", "sample_continuation_status(text)", "missions_keep_sample_continuation()"];

describe.skipIf(!scratchPgTarget())("trial sample continuation on scratch PostgreSQL (PR-C1, PR-D hardening, PR-E sample_after_topup)", () => {
  let db: ScratchDb;
  let ctx: S.Ctx;
  const extra: Client[] = [];

  beforeAll(async () => {
    db = createScratchDb();
    db.sql(readFileSync("docs/proposals/agent-worker/01_agent_tables.sql", "utf8"));
    const database = db.sql("SELECT current_database()");
    const open = async () => { const c = await S.connectTo(database); extra.push(c); return c; };
    await S.loadSampleSchema(await open());
    ctx = { database, a: await open(), b: await open(), open };
  }, 180_000);

  afterAll(async () => {
    await S.closeSide();
    await Promise.all(extra.map((c) => c.end().catch(() => undefined)));
    db?.drop();
  });

  it("the migration applied: every C1 function and the one trigger exist", () => {
    for (const f of C1_FUNCTIONS) expect(db.sql(`SELECT to_regprocedure('public.${f}') IS NOT NULL`), f).toBe("t");
    expect(db.sql(`SELECT string_agg(tgname, ',') FROM pg_trigger WHERE tgrelid = 'public.missions'::regclass AND NOT tgisinternal
      AND tgname LIKE '%sample%'`)).toBe("missions_keep_sample_continuation");
  });

  it("PR-D: the hardening migration is the live body of sample_terms and continue_sample_atomic", () => {
    expect(S.SAMPLE_HARDENING_MIGRATION).toBe("supabase/migrations/20261214100000_trial_sample_hardening.sql");
    expect(db.sql(`SELECT position('too_many_rows' IN prosrc) > 0 FROM pg_proc WHERE oid = 'public.sample_terms(jsonb,text)'::regprocedure`)).toBe("t");
    expect(db.sql(`SELECT position('rearmed' IN prosrc) > 0 FROM pg_proc WHERE oid = 'public.continue_sample_atomic(text,uuid)'::regprocedure`)).toBe("t");
  });

  it("PR-E: the sample_after_topup migration is the live body of accept_mission_quote_atomic", () => {
    expect(S.SAMPLE_TOPUP_MIGRATION).toBe("supabase/migrations/20261214110000_trial_sample_after_topup.sql");
    expect(db.sql(`SELECT position('sample_after_topup' IN prosrc) > 0 AND position('signup_' IN prosrc) > 0 FROM pg_proc
      WHERE oid = 'public.accept_mission_quote_atomic(text,uuid,uuid,jsonb,timestamptz,text,text,jsonb,numeric,text[],timestamptz,integer)'::regprocedure`)).toBe("t");
  });

  for (const [name, run] of Object.entries({ ...S.SAMPLE, ...S.SAMPLE_HARDENING, ...S.SAMPLE_AFTER_TOPUP })) {
    it(name, async () => { await run(ctx); }, 180_000);
  }
});
