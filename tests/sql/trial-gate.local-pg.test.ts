import { readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, createScratchDb, scratchPgTarget, type ScratchDb } from "./localPg";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261213-trial-points PR-B1: the trial caps (PLAN v2.1 §4 tests 3-4; D-0612 G3, G4, G6) on the REAL migrations
 * in a scratch Postgres (DIGR_TEST_PG). Never Supabase. Every case runs in enforce; each refusal has a shadow twin.
 * The scenario bodies live in helpers/trialScenarios.ts so the mutant harness runs the very same checks.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const TRIAL_FUNCTIONS = [
  "trial_limits()", "trial_account(uuid)", "trial_used(uuid,date)", "trial_admit_atomic(text,text,text)",
  "trial_call_reserve_atomic(text,uuid,text,text,text,numeric,text,integer,integer)", "trial_call_settle_atomic(text,numeric)",
  "trial_settle_atomic(text)", "trial_release_admission_atomic(text,text)", "trial_publish_plan_atomic(text,jsonb)",
];
const INTERNAL = ["trial_pool_lock()", "trial_refusal(uuid,date,numeric,numeric,jsonb)", "trial_shadow_alert(text,text)"];
const TABLES = ["trial_admissions", "trial_calls", "trial_pool_trips", "trial_alerts", "trial_plan_slots"];

describe.skipIf(!scratchPgTarget())("trial caps on scratch PostgreSQL (PR-B1)", () => {
  let db: ScratchDb;
  let ctx: S.Ctx;
  const extra: Client[] = [];
  let defaults = "";

  beforeAll(async () => {
    db = createScratchDb();
    db.sql(readFileSync("docs/proposals/agent-worker/01_agent_tables.sql", "utf8"));
    db.sql("GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role");
    defaults = db.sql(`SELECT value::text FROM public.settings_private WHERE key = 'trial_limits'`);
    const database = db.sql("SELECT current_database()");
    const open = async () => { const c = await S.connectTo(database); extra.push(c); return c; };
    ctx = { database, a: await open(), b: await open(), open };
  }, 180_000);

  afterAll(async () => {
    await S.closeSide();
    await Promise.all(extra.map((c) => c.end().catch(() => undefined)));
    db?.drop();
  });

  it("the migration applied: every trial function and table exists (createScratchDb swallows migration errors)", () => {
    for (const f of [...TRIAL_FUNCTIONS, ...INTERNAL]) expect(db.sql(`SELECT to_regprocedure('public.${f}') IS NOT NULL`), f).toBe("t");
    for (const t of TABLES) expect(db.sql(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${t}'::regclass`), t).toBe("t");
  });

  it("migration defaults: mode shadow, the S3 numbers, maxOutputTokens 8192", () => {
    expect(JSON.parse(defaults)).toEqual({ ...S.DEFAULT_LIMITS });
  });

  it("privileges: service_role only; anon and authenticated get nothing", () => {
    for (const f of TRIAL_FUNCTIONS) {
      expect(db.sql(`SELECT concat_ws(',', has_function_privilege('anon','public.${f}','EXECUTE'),
        has_function_privilege('authenticated','public.${f}','EXECUTE'), has_function_privilege('service_role','public.${f}','EXECUTE'))`), f).toBe("f,f,t");
    }
    for (const f of INTERNAL) {
      expect(db.sql(`SELECT concat_ws(',', has_function_privilege('anon','public.${f}','EXECUTE'),
        has_function_privilege('authenticated','public.${f}','EXECUTE'))`), f).toBe("f,f");
    }
    for (const t of TABLES) {
      expect(db.sql(`SELECT concat_ws(',', has_table_privilege('anon','public.${t}','SELECT'), has_table_privilege('authenticated','public.${t}','SELECT'),
        has_table_privilege('anon','public.${t}','INSERT'))`), t).toBe("f,f,f");
    }
    expect(db.sql(`SELECT count(*) FROM pg_policies WHERE tablename LIKE 'trial\\_%'`)).toBe("0");
    expect(db.sql(`SELECT count(*) FROM pg_proc WHERE proname = 'trial_price_slot_atomic'`)).toBe("0");
  });

  it("service_role can run the gate end to end", () => {
    const u = "00000000-0000-4000-8000-00000000b001";
    db.sql(`INSERT INTO auth.users (id, email) VALUES ('${u}', 'svc@example.com')`);
    const r = JSON.parse(db.sql(`SET ROLE service_role; SELECT public.trial_call_reserve_atomic('svc_k1', '${u}', NULL, NULL, 'model', 0.01)`));
    expect(r).toMatchObject({ ok: true, trial: true });
    expect(JSON.parse(db.sql(`SET ROLE service_role; SELECT public.trial_call_settle_atomic('svc_k1', 0.005)`))).toEqual({ ok: true });
  });

  const cases: [string, S.Scenario][] = [
    ["T0: guest, unconfirmed, pending, granted, promo, pending/rejected topup are trial; approved topup (either half) and exempt are not", S.t0Scope],
    ["slots: a needs_input turn with two model calls takes no slot and both calls count", S.needsInputTakesNoSlot],
    ["slots: prices 1-3 claim slots; the 4th planning admission and the 4th publish are refused 'plans'; a re-price keeps its slot", S.slotsThreePlans],
    ["over-estimate: used 0.23, est 0.17, calls 0.10 + 0.07 ok, the next 0.05 → account_day; used ≤ 0.40", S.overEstimate],
    ["cross-midnight: yesterday's open admission never admits (pool full → pool_model, no row); with room a NEW resume admission today", S.crossMidnight],
    ["pool split: model pool full → model refused, provider admitted; and the reverse", S.poolSplit],
    ["edge: used + bound = cap admits; + 0.000001 refuses; a bound over maxCallUsd is bound_invalid", S.edge],
    ["settle: actual < bound counts actual; null counts the bound; replay; overrun → trip + alert, later trial calls pool_tripped, paying unaffected", S.settleRules],
    ["run estimate from the DB plan price (0.12 / 0.03), floored at the settings, never points ÷ 5500", S.runEstimate],
    ["trial scope v2.1: a guest's 3 plans carry over after converting; an unconfirmed account's count survives confirmation", S.scopeV21],
    ["paying account: trial:false everywhere, no pool lock inside an open transaction, trial tables and provider_limits unchanged", S.payingAccount],
    ["race (test 4): B blocks on A's pool lock (pg_blocking_pids); headroom for one → exactly one admitted", S.raceOneHeadroom],
    ["race (test 4): 10 parallel reservations, 10 trial users, headroom 3 → exactly 3 open calls, Σ bound ≤ cap", S.parallelTen],
    ["G3 publish: each runMission.ts publish field set (637/1454/1568/2073) stores exactly; an unknown key, a bad cast or another status raises and writes nothing", S.publishAllowList],
    ["B3 publish: a fault on the missions update after the slot insert rolls back (0 slots, not plan_ready)", S.publishFault],
    ["B3 publish: two backends, last slot → exactly one plan_ready, the other 'plans', 3 slots", S.publishRace],
    ["B6 release: only the owner attempt, plan_ready, no job, no res_ hold; everything else not_proved and still counted", S.releaseProof],
    ["B4.4 settle: closes a plan admission once planning ended and a run admission once the run ended", S.settleAdmissions],
    ["created_by scope (CR-G2-B1 D-1): NULL and own = trial, admin-created = exempt; NULL cannot pass the account cap", S.createdByScope],
    ["G4 shadow twins: trip, account_day, plan slot (admission + publish) and the approval admit with a shadow record; enforce refuses", S.shadowTwins],
    ["G6 grant: shadow (or no trial_limits row) → disabled with the switch on; enforce → granted", S.grantModeGate],
    ["G6 backfill: shadow real run → disabled, no event/claim/grant; dry run counts; enforce real run grants", S.backfillModeGate],
    ["B4 website: an account-level reserve (no mission id) on a plan_ready mission opens 0 run admissions; with the id it opens one", S.websiteAccountLevel],
  ];
  for (const [name, scenario] of cases) {
    it(name, async () => {
      await scenario(ctx);
    }, 60_000);
  }
});
