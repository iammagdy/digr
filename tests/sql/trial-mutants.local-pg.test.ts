import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, scratchPgTarget } from "./localPg";
import { buildTemplate, dropDatabase, expectKilled, runMutant, type Mutant } from "./helpers/mutantDb";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261213-trial-points PR-B1 money mutants (PLAN v2.1 §5 R1-R7, R11, R13, R15; D-0612 G6 E1/E2; plus one per
 * remaining cap/slot rule, D-0274). Each mutant is applied to a copy of the template and must turn its scenario red
 * with exactly its invariant field. Set TRIAL_MUTANTS_LOG=<file> to append one line per mutant.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const CAPS = "supabase/migrations/20261213110000_trial_caps.sql";
const RELEASE_ADDON = "supabase/migrations/20261213110100_trial_release_addon.sql";

/** PR-B7 (CTO D-0621 GAP 2 (a)): an add-on whose accept committed but whose row says nothing (job_id, quote_id null):
 * only the res_ hold of 'quote_addon_'||mission proves money moved, so its run admission must stay counted. */
const releaseProofAddon: S.Scenario = async ({ a }) => {
  await S.reset(a);
  const u = randomUUID();
  await a.query(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())`, [u, `u${u.slice(0, 8)}@example.com`]);
  const m = `msn_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  await a.query(`INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ($1, $2, $2, 'synthetic add-on', 'plan_ready', $3::jsonb)`,
    [m, u, JSON.stringify({ price: { modelCostUsd: 0.05 } })]);
  const one = async (sql: string, params: unknown[]) => (await a.query(sql, params)).rows[0]?.r;
  S.inv("release_proof_addon", (await one(`SELECT public.trial_admit_atomic($1, 'run', 'att_addon') r`, [m]))?.owned === true, "the attempt owns the admission");
  await a.query(`INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('res_job_quote_' || md5('quote_addon_' || $1), $2, -10, 'reserve', 'hold')`, [m, u]);
  S.inv("release_proof_addon", (await one(`SELECT public.trial_release_admission_atomic($1, 'att_addon') r`, [m]))?.released === false, "an add-on res_ hold exists: not_proved");
  S.inv("release_proof_addon", Number((await one(`SELECT count(*) r FROM public.trial_admissions WHERE mission_id = $1 AND state = 'open'`, [m]))) === 1, "it stays counted");
};

export const MUTANTS: Mutant[] = [
  { id: "R1", file: CAPS, field: "pool_day_used", scenario: S.raceOneHeadroom,
    from: "  PERFORM pg_advisory_xact_lock(hashtextextended('trial_pool', 0));", to: "  NULL;" },
  { id: "R2", file: CAPS, field: "pool_model_used", scenario: S.parallelTen,
    from: "CASE WHEN tc.state = 'open' THEN tc.bound_usd ELSE", to: "CASE WHEN tc.state = 'open' THEN coalesce(tc.actual_usd, 0) ELSE" },
  { id: "R3", file: CAPS, field: "edge_fit", scenario: S.edge,
    from: "<= (p_lim ->> 'accountDayUsd')::numeric", to: "< (p_lim ->> 'accountDayUsd')::numeric" },
  { id: "R3b", file: CAPS, field: "edge_fit", scenario: S.edge,
    from: "  IF (u.account_model + u.account_provider + p_add_model + p_add_provider <= (p_lim ->> 'accountDayUsd')::numeric) IS NOT TRUE THEN\n    RETURN 'account_day';\n  END IF;\n", to: "" },
  { id: "R4", file: CAPS, field: "pool_split", scenario: S.poolSplit,
    from: "(u.pool_provider + p_add_provider <= (p_lim ->> 'poolProviderUsd')::numeric)",
    to: "(u.pool_model + u.pool_provider + p_add_model + p_add_provider <= (p_lim ->> 'poolProviderUsd')::numeric)" },
  { id: "R5", file: CAPS, field: "paying_lock", scenario: S.payingAccount,
    from: "  IF NOT public.trial_account(p_user_id) THEN", to: "  PERFORM public.trial_pool_lock();\n  IF NOT public.trial_account(p_user_id) THEN" },
  { id: "R6", file: CAPS, field: "slot_count", scenario: S.needsInputTakesNoSlot,
    from: "  INSERT INTO public.trial_admissions (mission_id, user_id, phase, day, est_model, est_provider, attempt_id, would_refuse)",
    to: "  INSERT INTO public.trial_plan_slots (mission_id, user_id) VALUES (p_mission_id, v_user) ON CONFLICT DO NOTHING;\n  INSERT INTO public.trial_admissions (mission_id, user_id, phase, day, est_model, est_provider, attempt_id, would_refuse)" },
  { id: "R7", file: CAPS, field: "priced_slots", scenario: S.slotsThreePlans,
    from: "      IF v_priced >= v_slots THEN", to: "      IF v_priced > v_slots THEN" },
  { id: "R11", file: CAPS, field: "stale_admission_admitted", scenario: S.crossMidnight,
    from: "WHERE a.mission_id = p_mission_id AND a.phase = p_phase AND a.state = 'open' AND a.day = v_today;",
    to: "WHERE a.mission_id = p_mission_id AND a.phase = p_phase AND a.state = 'open' ORDER BY a.day DESC LIMIT 1;" },
  { id: "R13", file: CAPS, field: "unknown_actual", scenario: S.settleRules,
    from: "SET actual_usd = p_actual,", to: "SET actual_usd = coalesce(p_actual, 0)," },
  { id: "R15", file: CAPS, field: "run_est", scenario: S.runEstimate,
    from: "    v_est_model := greatest(coalesce((v_plan -> 'price' ->> 'modelCostUsd')::numeric, (v_lim ->> 'runEstModelUsd')::numeric), (v_lim ->> 'runEstModelUsd')::numeric);",
    to: "    SELECT m.reserved_points / 5500 INTO v_est_model FROM public.missions m WHERE m.id = p_mission_id;" },
  // D-0612 G6: each mode check goes red without it.
  // W2a (PLAN-W-v2 P1-2): the grant body now lives in the core; E2's backfill is put back by re-applying the later files.
  { id: "E1", file: S.W2A_MIGRATION, mutatedFn: S.CORE_FN, field: "grant_mode_gate", scenario: S.grantModeGate,
    from: "    IF v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce' THEN\n      -- CR-G2-A-r3 D-2",
    to: "    IF v_enabled IS NOT TRUE THEN\n      -- CR-G2-A-r3 D-2" },
  { id: "E2", file: CAPS, reapply: [S.NEW_ONLY_MIGRATION, S.W2A_MIGRATION], mutatedFn: "public.signup_bonus_backfill(integer,boolean)",
    field: "backfill_mode_gate", scenario: S.backfillModeGate,
    from: "    IF v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce' THEN\n      RETURN jsonb_build_object('dry_run', false, 'disabled', true",
    to: "    IF v_enabled IS NOT TRUE THEN\n      RETURN jsonb_build_object('dry_run', false, 'disabled', true" },
  // The other cap and slot rules (D-0274: mutants on every cap/slot rule).
  { id: "X1-maxcall", file: CAPS, field: "edge_fit", scenario: S.edge,
    from: "  IF p_bound_usd > (v_lim ->> 'maxCallUsd')::numeric THEN", to: "  IF false THEN" },
  { id: "X2-plan-admission-slots", file: CAPS, field: "plan_admission_refused", scenario: S.slotsThreePlans,
    from: "    IF NOT v_has_slot AND v_priced_count >= (v_lim ->> 'planSlots')::integer THEN", to: "    IF false THEN" },
  { id: "X3-pool-model", file: CAPS, field: "pool_split", scenario: S.poolSplit,
    from: "  IF (u.pool_model + p_add_model <= (p_lim ->> 'poolModelUsd')::numeric) IS NOT TRUE THEN", to: "  IF false THEN" },
  { id: "X4-overrun-trip", file: CAPS, field: "overrun_trip", scenario: S.settleRules,
    from: "    INSERT INTO public.trial_pool_trips (day, reason, call_id) VALUES (v_today, 'overrun', p_key) ON CONFLICT (day) DO NOTHING;\n", to: "" },
  { id: "X5-trip-check", file: CAPS, field: "overrun_trip", scenario: S.settleRules,
    from: "  IF EXISTS (SELECT 1 FROM public.trial_pool_trips t WHERE t.day = v_today) THEN\n    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'pool_tripped'); END IF;\n    v_would := coalesce(v_would, 'pool_tripped');\n  END IF;\n\n  SELECT c.id",
    to: "  SELECT c.id" },
  { id: "X6-paying-ledger-half", file: CAPS, field: "trial_scope", scenario: S.t0Scope,
    from: "     OR EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_uid AND l.type = 'topup')", to: "" },
  { id: "X7-headroom", file: CAPS, field: "over_estimate", scenario: S.overEstimate,
    from: "      + coalesce((SELECT sum(h.hm) FROM h WHERE h.user_id = p_user), 0),", to: "," },
  { id: "X8-publish-allow-list", file: CAPS, field: "publish_unknown_key", scenario: S.publishAllowList,
    from: "    IF NOT v_key = ANY (c_allowed) THEN", to: "    IF false THEN" },
  { id: "X9-publish-slot-insert", file: CAPS, field: "priced_slots", scenario: S.slotsThreePlans,
    from: "      INSERT INTO public.trial_plan_slots (mission_id, user_id) VALUES (p_mission_id, v_user);\n", to: "" },
  { id: "X10-release-job-proof", file: CAPS, field: "release_proof", scenario: S.releaseProof,
    from: "     OR v_job IS NOT NULL\n", to: "" },
  { id: "X11-release-hold-proof", file: CAPS, field: "release_proof", scenario: S.releaseProof,
    from: "     OR (v_quote IS NOT NULL AND EXISTS (\n           SELECT 1 FROM public.credit_ledger l WHERE l.id = 'res_job_quote_' || md5(v_quote))) THEN",
    to: " THEN" },
  { id: "X12-shadow-refuses", file: CAPS, field: "shadow_admits", scenario: S.shadowTwins,
    from: "  v_enforce boolean := (public.trial_limits() ->> 'mode') = 'enforce';\n  v_today date := (now() AT TIME ZONE 'utc')::date;\n  v_m_user uuid;",
    to: "  v_enforce boolean := true;\n  v_today date := (now() AT TIME ZONE 'utc')::date;\n  v_m_user uuid;" },
  { id: "X13-resume-flag", file: CAPS, field: "resume_admission", scenario: S.crossMidnight,
    from: "        v_resume := v_m_status IN ('approved', 'executing')", to: "        v_resume := false AND v_m_status IN ('approved', 'executing')" },
  { id: "X14-paying-mission-gated", file: CAPS, field: "paying_lock", scenario: S.payingAccount,
    from: "  IF (v_created_by IS NOT NULL AND v_created_by <> v_user) OR NOT public.trial_account(v_user) THEN", to: "  IF (v_created_by IS NOT NULL AND v_created_by <> v_user) THEN" },
  { id: "Z1-null-created-by-exempt-admit", file: CAPS, field: "created_by_scope", scenario: S.createdByScope,
    from: "  IF (v_created_by IS NOT NULL AND v_created_by <> v_user) OR NOT public.trial_account(v_user) THEN", to: "  IF v_created_by IS DISTINCT FROM v_user OR NOT public.trial_account(v_user) THEN" },
  { id: "Z2-null-created-by-exempt-reserve", file: CAPS, field: "created_by_scope", scenario: S.createdByScope,
    from: "    ELSIF v_m_created_by IS NOT NULL AND v_m_created_by <> v_m_user THEN", to: "    ELSIF v_m_created_by IS DISTINCT FROM v_m_user THEN" },
  { id: "Z3-null-created-by-exempt-publish", file: CAPS, field: "created_by_scope", scenario: S.createdByScope,
    from: "  v_trial := (v_created_by IS NULL OR v_created_by = v_user) AND public.trial_account(v_user);", to: "  v_trial := v_created_by IS NOT DISTINCT FROM v_user AND public.trial_account(v_user);" },
  { id: "X15-release-addon-hold-proof", file: RELEASE_ADDON, field: "release_proof_addon", scenario: releaseProofAddon,
    from: "\n     OR EXISTS (\n           SELECT 1 FROM public.credit_ledger l WHERE l.id = 'res_job_quote_' || md5('quote_addon_' || p_mission_id))", to: "" },
];

/** W2a: re-applying CAPS puts its old grant body back, so the null mutant re-applies PR-F and W2a after it (the live chain). */
const NULL_MUTANT = (scenario: S.Scenario, id: string): Mutant => ({
  id: `null_${id}`, file: CAPS, reapply: [S.NEW_ONLY_MIGRATION, S.W2A_MIGRATION], field: "-", scenario,
  from: "-- 5. The one pool lock (L0 step 2).", to: "-- 5. The one pool lock (L0 step 2).",
});
/** PR-B7: re-applying CAPS would put the B1 release body back over the B7 one, so the B7 scenario's null mutant re-applies the B7 migration itself. */
const RELEASE_ADDON_FN = "CREATE OR REPLACE FUNCTION public.trial_release_admission_atomic(p_mission_id text, p_attempt_id text)";
const NULL_RELEASE_ADDON: Mutant = { id: "null_releaseProofAddon", file: RELEASE_ADDON, field: "-", scenario: releaseProofAddon, from: RELEASE_ADDON_FN, to: RELEASE_ADDON_FN };

/** PR-C1 (CTO D-0622): the sample continuation mutants (PLAN v2.1 S1/S4/S7/S8/S9-SQL/S10, T1 trigger, F1 finalize fail-closed),
 * applied to a copy of the sample template (every migration, the missions tables, then S.loadSampleSchema). */
const SAMPLE_FILE = S.SAMPLE_MIGRATION;
export const SAMPLE_MUTANTS: Mutant[] = [
  { id: "S1", file: SAMPLE_FILE, field: "continuation_rows", scenario: S.samplePricing,
    from: "'rows', v_full_rows - r.billable_units", to: "'rows', v_full_rows" },
  { id: "S4", file: SAMPLE_FILE, field: "continuation_missions", scenario: S.sampleRetry,
    from: "  v_id := 'msn_' || left(encode(sha256(convert_to('sample-continue:' || p_source_id, 'UTF8')), 'hex'), 20);",
    to: "  v_id := 'msn_' || left(md5(random()::text || clock_timestamp()::text), 20);" },
  { id: "S7", file: SAMPLE_FILE, field: "queued_without_marker", scenario: S.sampleClaim,
    from: "'queued', jsonb_build_object('sampleContinuation', jsonb_build_object(", to: "'queued', jsonb_build_object('pendingContinuation', jsonb_build_object(" },
  { id: "S8", file: SAMPLE_FILE, field: "no_topup_refused", scenario: S.sampleTopup,
    from: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'\n                 AND l.created_at > (v_terms ->> 'at')::timestamptz) THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'no_topup');\n  END IF;\n",
    to: "" },
  { id: "S9-SQL", file: SAMPLE_FILE, field: "partial_proof_refused", scenario: S.sampleProof,
    from: "jsonb_array_length(v_keys) = r.billable_units", to: "jsonb_array_length(v_keys) >= 1" },
  { id: "S10", file: SAMPLE_FILE, field: "sum_charged", scenario: S.samplePricing,
    from: "      v_expected := greatest(0, least(ceil(((v_cont ->> 'prior_rows')::numeric + v_billed) * (v_cont ->> 'unit_points')::numeric)\n        - (v_cont ->> 'prior_charged')::numeric, (v_cont ->> 'remainder_points')::numeric));\n",
    to: "" },
  { id: "T1", file: SAMPLE_FILE, field: "marker_kept", scenario: S.sampleMarkerKept,
    from: "CREATE TRIGGER missions_keep_sample_continuation BEFORE UPDATE OF plan ON public.missions FOR EACH ROW EXECUTE FUNCTION public.missions_keep_sample_continuation();",
    to: "SELECT 1;" },
  { id: "F1", file: SAMPLE_FILE, field: "base_unchanged", scenario: S.sampleBase,
    from: "    IF v_cont IS NOT NULL THEN\n      IF v_price", to: "    IF true THEN\n      IF v_price" },
];
const SAMPLE_ANCHOR = "DROP TRIGGER IF EXISTS missions_keep_sample_continuation ON public.missions;";
const NULL_SAMPLE = (scenario: S.Scenario, id: string): Mutant => ({ id: `null_${id}`, file: SAMPLE_FILE, field: "-", scenario, from: SAMPLE_ANCHOR, to: SAMPLE_ANCHOR });

const log = (line: string) => { if (process.env.TRIAL_MUTANTS_LOG) appendFileSync(process.env.TRIAL_MUTANTS_LOG, `${new Date().toISOString()} ${line}\n`); };

describe.skipIf(!scratchPgTarget())("trial money mutants (PR-B1 SQL harness)", () => {
  const template = `trial_base_${process.pid}`;
  beforeAll(() => buildTemplate(template), 180_000);
  afterAll(() => dropDatabase(template));

  it("self-test (a): the null mutant is GREEN for every scenario", async () => {
    for (const [name, scenario] of Object.entries({ ...S.ALL, releaseProofAddon })) {
      const r = await runMutant(name === "releaseProofAddon" ? NULL_RELEASE_ADDON : NULL_MUTANT(scenario, name), { template });
      log(`null ${name} ${r.outcome}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 600_000);

  it("self-test (b): a broken setup fails the harness (text absent; sessions on two databases; template missing)", async () => {
    const absent: Mutant = { ...MUTANTS[0], id: "selftest_absent", from: "this text is not in the migration" };
    await expect(expectKilled(absent, { template })).rejects.toThrow(/expected exactly 1 match, found 0/);
    const twice: Mutant = { ...MUTANTS[0], id: "selftest_twice", from: "SECURITY DEFINER" };
    await expect(expectKilled(twice, { template })).rejects.toThrow(/expected exactly 1 match/);
    await expect(expectKilled({ ...MUTANTS[0], id: "selftest_split" }, { template, sessionBDatabase: "postgres" })).rejects.toThrow(/sessions not on/);
    await expect(expectKilled({ ...MUTANTS[0], id: "selftest_notemplate" }, { template: `${template}_missing` })).rejects.toThrow();
    // A scenario that fails with another field does not count as killed.
    await expect(expectKilled({ ...MUTANTS[0], field: "some_other_field" }, { template })).rejects.toThrow(/wrong invariant/);
    // W2a (PLAN-W-v2 P1-2): a mutant whose function body a later file puts back, and a missing re-apply file, fail the harness.
    const shadowed: Mutant = { ...MUTANTS[0], id: "selftest_shadowed", file: S.W2A_MIGRATION, mutatedFn: S.CORE_FN,
      from: "  -- W2a B1:", to: "  -- W2a B1:" };
    await expect(expectKilled(shadowed, { template })).rejects.toThrow(/did not change/);
    await expect(expectKilled({ ...MUTANTS[0], id: "selftest_noreapply", reapply: ["supabase/migrations/missing.sql"] }, { template }))
      .rejects.toThrow(/reapply file missing/);
    log("selftest ok");
  }, 300_000);

  for (const m of MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field}`);
    }, 120_000);
  }
});

describe.skipIf(!scratchPgTarget())("trial sample continuation mutants (PR-C1 SQL harness)", () => {
  const template = `trial_sample_${process.pid}`;
  beforeAll(async () => {
    buildTemplate(template);
    const c = await S.connectTo(template);
    try { await S.loadSampleSchema(c); } finally { await c.end(); }
  }, 180_000);
  afterAll(() => dropDatabase(template));

  it("self-test: the null mutant is GREEN for every sample scenario", async () => {
    for (const [name, scenario] of Object.entries(S.SAMPLE)) {
      const r = await runMutant(NULL_SAMPLE(scenario, name), { template });
      log(`null ${name} ${r.outcome}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 600_000);

  for (const m of SAMPLE_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field}`);
    }, 180_000);
  }
});

/** PR-D (O-TRIAL-PRE-ENFORCE; PLAN-D §4 + HoCR Gate 1 P2 1-4): mutants on the hardening migration, re-applied over the same sample template
 * (which already holds it last). The test-side guards of the re-arm are killed through a call with the source proof broken: a row that may not
 * be re-armed must replay before any check. Equivalent by construction (stated in GATES, not counted): the same guards in the UPDATE WHERE and
 * the ROW_COUNT check (the row is held FOR UPDATE since the test, in the same transaction), and continue's `rows <= 0` (sample_terms answers first). */
const HARD_FILE = S.SAMPLE_HARDENING_MIGRATION;
export const HARDENING_MUTANTS: Mutant[] = [
  { id: "D1", file: HARD_FILE, field: "terms_too_many_rows", scenario: S.sampleTooManyRows,
    from: "  IF r.billable_units >= v_full_rows THEN", to: "  IF r.billable_units > v_full_rows THEN" },
  { id: "D2", file: HARD_FILE, field: "terms_too_many_rows", scenario: S.sampleTooManyRows,
    from: "  IF r.billable_units >= v_full_rows THEN", to: "  IF false THEN" },
  { id: "D3", file: HARD_FILE, field: "nothing_left", scenario: S.sampleNothingLeft,
    from: "CASE WHEN v_terms ->> 'reason' IN ('not_eligible', 'nothing_left') THEN v_terms ->> 'reason' ELSE",
    to: "CASE WHEN v_terms ->> 'reason' = 'not_eligible' THEN 'not_eligible' ELSE" },
  { id: "R1", file: HARD_FILE, field: "rearm_terminal", scenario: S.sampleRearm,
    from: "    v_rearm := true;", to: "    RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true);" },
  { id: "R2a", file: HARD_FILE, field: "rearm_no_money", scenario: S.sampleRearmNoMoney,
    from: "       OR v_ex_job IS NOT NULL OR v_ex_quote IS NOT NULL\n", to: "       OR false\n" },
  { id: "R3a", file: HARD_FILE, field: "rearm_open_kept", scenario: S.sampleRearmOpenKept,
    from: "       OR NOT COALESCE(v_ex_status IN ('unserved', 'cancelled', 'failed'), false)\n", to: "       OR false\n" },
  { id: "R4", file: HARD_FILE, field: "rearm_rechecks", scenario: S.sampleRearmRechecks,
    from: "  IF v_terms -> 'complete' IS DISTINCT FROM 'true'::jsonb THEN", to: "  IF NOT v_rearm AND v_terms -> 'complete' IS DISTINCT FROM 'true'::jsonb THEN" },
  { id: "R5", file: HARD_FILE, field: "rearm_marker_equal", scenario: S.sampleRearmMarker,
    from: "    IF v_ex_marker IS DISTINCT FROM v_marker THEN", to: "    IF false THEN" },
  { id: "R6a", file: HARD_FILE, field: "rearm_lease", scenario: S.sampleRearmLease,
    from: "       OR (v_ex_lease IS NOT NULL AND v_ex_lease >= now())\n", to: "       OR false\n" },
  { id: "R7a", file: HARD_FILE, field: "rearm_same_user", scenario: S.sampleRearmOtherUser,
    from: "    IF v_ex_user IS DISTINCT FROM p_user_id\n", to: "    IF false\n" },
  { id: "R8a", file: HARD_FILE, field: "rearm_no_money", scenario: S.sampleRearmNoMoney,
    from: "       OR EXISTS (SELECT 1 FROM public.plans_quotes q", to: "       OR false AND EXISTS (SELECT 1 FROM public.plans_quotes q" },
  // the C1 / C3 mutants retargeted to the same lines in the new file (the live layer after PR-D)
  { id: "S1n", file: HARD_FILE, field: "continuation_rows", scenario: S.samplePricing,
    from: "'rows', v_full_rows - r.billable_units", to: "'rows', v_full_rows" },
  { id: "S4n", file: HARD_FILE, field: "continuation_missions", scenario: S.sampleRetry,
    from: "  v_id := 'msn_' || left(encode(sha256(convert_to('sample-continue:' || p_source_id, 'UTF8')), 'hex'), 20);",
    to: "  v_id := 'msn_' || left(md5(random()::text || clock_timestamp()::text), 20);" },
  { id: "S7n", file: HARD_FILE, field: "queued_without_marker", scenario: S.sampleClaim,
    from: "'queued', jsonb_build_object('sampleContinuation', v_marker));", to: "'queued', jsonb_build_object('pendingContinuation', v_marker));" },
  { id: "S8n", file: HARD_FILE, field: "no_topup_refused", scenario: S.sampleTopup,
    from: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'\n                 AND l.created_at > (v_terms ->> 'at')::timestamptz) THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'no_topup');\n  END IF;\n",
    to: "" },
  { id: "S9n", file: HARD_FILE, field: "partial_proof_refused", scenario: S.sampleProof,
    from: "jsonb_array_length(v_keys) = r.billable_units", to: "jsonb_array_length(v_keys) >= 1" },
  { id: "H5n", file: HARD_FILE, field: "source_completed", scenario: S.sampleSourceCompleted,
    from: "  FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;\n  IF NOT FOUND OR v_status IS DISTINCT FROM 'completed' OR",
    to: "  FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;\n  IF NOT FOUND OR v_status IS NULL OR" },
  { id: "H10n", file: HARD_FILE, field: "topup_same_user", scenario: S.sampleTopupOtherUser,
    from: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'",
    to: "  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.type = 'topup'" },
];
const HARD_ANCHOR = "GRANT EXECUTE ON FUNCTION public.continue_sample_atomic(text, uuid) TO service_role;";
const NULL_HARD = (scenario: S.Scenario, id: string): Mutant => ({ id: `nullh_${id}`, file: HARD_FILE, field: "-", scenario, from: HARD_ANCHOR, to: HARD_ANCHOR });

describe.skipIf(!scratchPgTarget())("trial sample hardening mutants (PR-D SQL harness)", () => {
  const template = `trial_hard_${process.pid}`;
  beforeAll(async () => {
    buildTemplate(template);
    const c = await S.connectTo(template);
    try { await S.loadSampleSchema(c); } finally { await c.end(); }
  }, 180_000);
  afterAll(() => dropDatabase(template));

  it("self-test: the null mutant on the new file is GREEN for every hardening, sample and pin scenario", async () => {
    for (const [name, scenario] of Object.entries({ ...S.SAMPLE_HARDENING, ...S.SAMPLE, ...S.SAMPLE_PINS })) {
      const r = await runMutant(NULL_HARD(scenario, name), { template });
      log(`nullh ${name} ${r.outcome}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  for (const m of HARDENING_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field}`);
    }, 180_000);
  }
});

/** PR-E (O-TRIAL-BUILD-E, D-0624; PLAN-E §4 + HoCR Gate 1 P2-1/P2-4): mutants on the sample_after_topup migration, re-applied over the same sample
 * template (which holds it last). IDs TU1-TU8 (TU for top-up; T1 is the C1 trigger mutant and R1-R7 clash already, HoCR G2-D P2-3). TU6 goes red on the pg_stat_activity advisory wait, not on the timing of the result. */
const TOPUP_FILE = S.SAMPLE_TOPUP_MIGRATION;
export const TOPUP_MUTANTS: Mutant[] = [
  { id: "TU1", file: TOPUP_FILE, field: "sample_after_topup", scenario: S.sampleAfterTopup,
    from: "    IF EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup')\n       OR EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = p_user_id AND t.status = 'approved') THEN",
    to: "    IF false THEN" },
  { id: "TU2", file: TOPUP_FILE, field: "continuation_untouched", scenario: S.sampleContinuationPaying,
    from: "  IF mission.plan -> 'price_pin' ->> 'kind' = 'sample' THEN", to: "  IF mission.plan -> 'price_pin' ->> 'kind' IS NOT NULL THEN" },
  { id: "TU3", file: TOPUP_FILE, field: "unpinned_untouched", scenario: S.sampleUnpinnedPaying,
    from: "  IF mission.plan -> 'price_pin' ->> 'kind' = 'sample' THEN", to: "  IF true OR mission.plan -> 'price_pin' ->> 'kind' = 'sample' THEN" },
  { id: "TU4", file: TOPUP_FILE, field: "approve_same_user", scenario: S.sampleAfterTopupOtherUser,
    from: "WHERE l.user_id = p_user_id AND l.type = 'topup')", to: "WHERE l.type = 'topup')" },
  { id: "TU4b", file: TOPUP_FILE, field: "approve_same_user", scenario: S.sampleAfterTopupOtherUser,
    from: "WHERE t.user_id = p_user_id AND t.status = 'approved'", to: "WHERE t.status = 'approved'" },
  { id: "TU5", file: TOPUP_FILE, field: "sample_trial_approves", scenario: S.sampleTrialApproves,
    from: "l.user_id = p_user_id AND l.type = 'topup')", to: "l.user_id = p_user_id)" },
  { id: "TU6", file: TOPUP_FILE, field: "topup_race", scenario: S.sampleTopupRace,
    from: "    PERFORM pg_advisory_xact_lock(hashtextextended('signup_' || p_user_id::text, 0));\n", to: "" },
  { id: "TU7", file: TOPUP_FILE, field: "sample_after_topup", scenario: S.sampleAfterTopup,
    from: "'error', 'stale_plan', 'reason', 'sample_after_topup'", to: "'error', 'sample_after_topup'" },
  { id: "TU8", file: TOPUP_FILE, field: "topup_parity", scenario: S.sampleAfterApprovedTopup,
    from: "\n       OR EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = p_user_id AND t.status = 'approved')", to: "" },
];
const TOPUP_ANCHOR = "  -- Legacy accept could commit before attaching the mission. Leave that hold for reconciliation.";
const NULL_TOPUP = (scenario: S.Scenario, id: string): Mutant => ({ id: `nullt_${id}`, file: TOPUP_FILE, field: "-", scenario, from: TOPUP_ANCHOR, to: TOPUP_ANCHOR });

describe.skipIf(!scratchPgTarget())("trial sample_after_topup mutants (PR-E SQL harness)", () => {
  const template = `trial_topup_${process.pid}`;
  beforeAll(async () => {
    buildTemplate(template);
    const c = await S.connectTo(template);
    try { await S.loadSampleSchema(c); } finally { await c.end(); }
  }, 180_000);
  afterAll(() => dropDatabase(template));

  it("self-test: the null mutant on the new file is GREEN for every sample_after_topup, hardening and sample scenario", async () => {
    for (const [name, scenario] of Object.entries({ ...S.SAMPLE_AFTER_TOPUP, ...S.SAMPLE_HARDENING, ...S.SAMPLE })) {
      const r = await runMutant(NULL_TOPUP(scenario, name), { template });
      log(`nullt ${name} ${r.outcome}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  for (const m of TOPUP_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field} :: ${r.message.slice(0, 120)}`);
    }, 180_000);
  }
});

/** PR-F (O-TRIAL-PR-F, D-0626; PLAN-F §4 + HoCR G1-F P2-2): mutants on the new-accounts-only migration, re-applied over a copy of the full
 * template (which holds it last). Each scenario runs on its own copy (whole-table counts, P2-6). IDs AG (age); no clash with R/E/X/Z/S/T/D/H/TU. */
// W2a (PLAN-W-v2 P1-2): the grant age block now runs in signup_bonus_grant_core (W2a file); the sweep stays in the PR-F file,
// re-applied with W2a after it. mutatedFn makes the harness fail when the mutated body is not the live one.
const AGE_FILE = S.W2A_MIGRATION;
const SWEEP_FILE = S.NEW_ONLY_MIGRATION;
const SWEEP_FN = "public.signup_bonus_sweep(integer)";
const AGE_SOURCE = readFileSync(path.resolve(__dirname, "../..", AGE_FILE), "utf8");
const AGE_BLOCK = AGE_SOURCE.slice(AGE_SOURCE.indexOf("    -- D-0626 (PR-F) new accounts only"), AGE_SOURCE.indexOf("    -- Step 3: settings.\n"));
const SWITCH_END = "      RETURN jsonb_build_object('granted', false, 'reason', 'disabled');\n    END IF;\n";
const AFTER_BLOCK = AGE_SOURCE.slice(AGE_SOURCE.indexOf("    -- Step 3: settings.\n"), AGE_SOURCE.indexOf(SWITCH_END) + SWITCH_END.length);
const OLD_RETURN = "        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');";
export const AGE_MUTANTS: Mutant[] = [
  { id: "AG1", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "old_account", scenario: S.newOnlyOldAllSources, from: AGE_BLOCK, to: "" },
  { id: "AG2", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "age_boundary", scenario: S.newOnlyAgeBoundary,
    from: "SELECT u.created_at >= (SELECT", to: "SELECT u.created_at > (SELECT" },
  { id: "AG3", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "backfill_unchanged", scenario: S.newOnlyBackfill,
    from: "    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS", to: "    IF p_source IS NOT NULL THEN\n      IF NOT EXISTS" },
  { id: "AG4", file: SWEEP_FILE, reapply: [S.W2A_MIGRATION], mutatedFn: SWEEP_FN, field: "sweep_skips_old", scenario: S.newOnlyOldNotSwept,
    from: "      AND u.created_at >= v_from\n", to: "" },
  { id: "AG5", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "from_null_closed", scenario: S.newOnlyFromNull,
    from: "      IF NOT EXISTS (SELECT 1 FROM public.settings_private s WHERE s.key = 'signup_bonus_from' AND s.value #>> '{}' IS NOT NULL) THEN\n        PERFORM public.signup_bonus_log(p_user_id, 'grant_error', p_source, 'no_start_date');\n        RETURN jsonb_build_object('granted', false, 'reason', 'grant_error');\n      END IF;\n",
    to: "" },
  { id: "AG6", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "created_null_closed", scenario: S.newOnlyCreatedNull,
    from: "WHERE u.id = p_user_id), false) THEN", to: "WHERE u.id = p_user_id), true) THEN" },
  { id: "AG7", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "old_account", scenario: S.newOnlyOldAllSources,
    from: OLD_RETURN, to: `        PERFORM public.signup_bonus_log(p_user_id, 'disabled', p_source, NULL);\n${OLD_RETURN}` },
  { id: "AG8", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "old_account", scenario: S.newOnlyOldAllSources,
    from: "    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS", to: "    IF p_source NOT IN ('backfill', 'admin', 'sweep') THEN\n      IF NOT EXISTS" },
  { id: "AG9", file: SWEEP_FILE, reapply: [S.W2A_MIGRATION], mutatedFn: SWEEP_FN, field: "age_boundary", scenario: S.newOnlyAgeBoundary,
    from: "      AND u.created_at >= v_from\n", to: "      AND u.created_at > v_from\n" },
  { id: "AG10", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "old_no_event_off", scenario: S.newOnlyOldSwitchOff,
    from: AGE_BLOCK + AFTER_BLOCK, to: AFTER_BLOCK + AGE_BLOCK },
  { id: "AG11", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "from_null_closed", scenario: S.newOnlyFromNull,
    from: " AND s.value #>> '{}' IS NOT NULL) THEN", to: ") THEN" },
  { id: "AG12", file: AGE_FILE, mutatedFn: S.CORE_FN, field: "from_null_closed", scenario: S.newOnlyFromNull,
    from: "        PERFORM public.signup_bonus_log(p_user_id, 'grant_error', p_source, 'no_start_date');\n", to: "" },
];
const AGE_ANCHOR = "GRANT EXECUTE ON FUNCTION public.admin_manual_add_atomic(uuid, uuid, numeric, text, text, text, numeric) TO service_role;";
const NULL_AGE = (scenario: S.Scenario, id: string): Mutant => ({ id: `nulla_${id}`, file: AGE_FILE, field: "-", scenario, from: AGE_ANCHOR, to: AGE_ANCHOR });

describe.skipIf(!scratchPgTarget())("signup bonus new-accounts-only mutants (PR-F SQL harness)", () => {
  const template = `trial_age_${process.pid}`;
  beforeAll(() => buildTemplate(template), 180_000);
  afterAll(() => dropDatabase(template));

  it("the extracted age block and switch check are the ones in the file", () => {
    expect(AGE_BLOCK.startsWith("    -- D-0626 (PR-F)") && AGE_BLOCK.endsWith("    END IF;\n\n")).toBe(true);
    expect(AFTER_BLOCK.endsWith(SWITCH_END)).toBe(true);
  });

  it("self-test: the null mutant on the new file is GREEN for every PR-F scenario and the grant/backfill mode gates", async () => {
    for (const [name, scenario] of Object.entries({ ...S.NEW_ONLY, grantModeGate: S.grantModeGate, backfillModeGate: S.backfillModeGate })) {
      const r = await runMutant(NULL_AGE(scenario, name), { template });
      log(`nulla ${name} ${r.outcome}${r.outcome === "green" ? "" : ` ${JSON.stringify(r).slice(0, 300)}`}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  for (const m of AGE_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field} :: ${r.message.slice(0, 120)}`);
    }, 180_000);
  }
});
