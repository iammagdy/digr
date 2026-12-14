import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, scratchPgTarget } from "./localPg";
import { buildTemplate, dropDatabase, expectKilled, runMutant, type Mutant } from "./helpers/mutantDb";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261214-welcome-grant-admin W2a (PLAN-W-v1 T2.1-T2.15, T2.20 + PLAN-W-v2 P1-2, P2-1, P2-8, P2-9 + HoCR G2 W2a P2-1..P2-4).
 * Every scenario runs on its own copy of the full template (the null mutant re-applies the W2a file over itself), then each
 * mutant must turn its scenario red on exactly its invariant field. Set TRIAL_MUTANTS_LOG=<file> to append one line per run.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const W = S.W2A_MIGRATION;
const CORE = S.CORE_FN;
const WRAPPER = "public.grant_signup_bonus_atomic(uuid,text)";
const INTERNAL = "public.admin_welcome_grant_internal(uuid,uuid,text,text,text,boolean,text,text[],text)";
const MANUAL = "public.admin_manual_add_atomic(uuid,uuid,numeric,text,text,text,numeric)";
const ANCHOR = "GRANT EXECUTE ON FUNCTION public.admin_manual_add_atomic(uuid, uuid, numeric, text, text, text, numeric) TO service_role;";
const OUTBOX_PERSONAL = "INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');";
const MANUAL_CALL = "  v := public.admin_grant_credit_atomic(p_admin_id, p_user_id, p_points, p_note, p_request_id);\n";
const PAID = "EXISTS (SELECT 1 FROM public.topups WHERE user_id = p_user_id AND status = 'approved')\n       OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE user_id = p_user_id AND type = 'topup')";
const MANUAL_REPLAY = "    IF v_audit.action = 'manual_add' AND v_audit.user_id = p_user_id AND v_audit.admin_id = p_admin_id\n       AND v_audit.points = p_points THEN";
const ONE_GIFT_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS grant_email_outbox_one_welcome_gift ON public.grant_email_outbox (user_id) WHERE kind = 'welcome_gift';";
const NOTE_CHECK = "  IF length(v_note) > 200 OR (p_reason_code = 'other' AND coalesce(length(v_note), 0) < 3) THEN";
const AUTO_OUTBOX = "INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v_ledger_id, p_user_id, 'welcome_gift');";

export const W2A_MUTANTS: Mutant[] = [
  { id: "M1", file: W, mutatedFn: WRAPPER, field: "privileges", scenario: S.wgPrivileges,
    from: "  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill') THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');\n  END IF;\n  RETURN public.signup_bonus_grant_core(p_user_id, p_source, false, NULL)",
    to: "  RETURN public.signup_bonus_grant_core(p_user_id, p_source, false, CASE WHEN p_source = 'admin' THEN p_user_id END)" },
  { id: "M2", file: W, mutatedFn: CORE, field: "admin_old", scenario: S.wgOldAccount,
    from: "    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS", to: "    IF p_source NOT IN ('backfill') THEN\n      IF NOT EXISTS" },
  { id: "M3", file: W, mutatedFn: CORE, field: "admin_old", scenario: S.wgOldAccount,
    from: "    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS",
    to: "    IF p_source NOT IN ('backfill', 'admin', 'trigger', 'verify', 'dashboard', 'sweep') THEN\n      IF NOT EXISTS" },
  // v1 M4 (the wrapper passes an override) cannot be written without also breaking B1; this is the B1 half it relied on.
  { id: "M4", file: W, mutatedFn: CORE, field: "privileges", scenario: S.wgPrivileges,
    from: "\n     OR (coalesce(p_override_cap, false) AND p_source <> 'admin')", to: "" },
  { id: "M5", file: W, mutatedFn: CORE, field: "cap_override", scenario: S.wgCap,
    from: "      IF v_used >= v_cap AND NOT (p_source = 'admin' AND p_override_cap IS TRUE) THEN",
    to: "      IF v_used >= v_cap AND NOT (p_source = 'admin') THEN" },
  { id: "M6", file: W, mutatedFn: CORE, field: "admin_counts", scenario: S.wgCapCounts,
    from: "      WHERE granted AND source <> 'backfill'\n", to: "      WHERE granted AND source NOT IN ('backfill', 'admin')\n" },
  { id: "M7", file: W, mutatedFn: CORE, field: "switch_off", scenario: S.wgSwitchOff,
    from: "    IF v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce' THEN\n      -- CR-G2-A-r3 D-2",
    to: "    IF p_source <> 'admin' AND (v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce') THEN\n      -- CR-G2-A-r3 D-2" },
  { id: "M8", file: W, mutatedFn: CORE, field: "paid_refused", scenario: S.wgPaying,
    from: `    IF ${PAID} THEN`, to: `    IF p_source <> 'admin' AND (${PAID}) THEN` },
  { id: "M9", file: W, mutatedFn: INTERNAL, field: "not_admin", scenario: S.wgNotAdmin,
    from: "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'not_admin');",
    to: "  IF false THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'not_admin');" },
  { id: "M9b", file: W, mutatedFn: MANUAL, field: "not_admin", scenario: S.wgNotAdmin,
    from: "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('success', false, 'error', 'not_admin');",
    to: "  IF false THEN\n    RETURN jsonb_build_object('success', false, 'error', 'not_admin');" },
  { id: "M10", file: W, mutatedFn: INTERNAL, field: "cap_override", scenario: S.wgCap,
    from: "  IF coalesce(p_override_cap, false) AND coalesce(length(btrim(p_override_reason)), 0) NOT BETWEEN 3 AND 200 THEN", to: "  IF false THEN" },
  { id: "M11", file: W, mutatedFn: INTERNAL, field: "request_id_conflict", scenario: S.wgConflict,
    from: "    IF v_audit.action = 'welcome_grant' AND v_audit.user_id = p_user_id AND v_audit.admin_id = p_admin_id THEN", to: "    IF true THEN" },
  { id: "M12", file: W, field: "append_only", scenario: S.wgAppendOnly,
    from: "CREATE TRIGGER trg_block_admin_grant_audit_mutation\nBEFORE UPDATE OR DELETE ON public.admin_grant_audit\nFOR EACH ROW EXECUTE FUNCTION public.block_admin_grant_audit_mutation();", to: "SELECT 1;" },
  { id: "M12b", file: W, field: "append_only", scenario: S.wgAppendOnly,
    from: "CREATE TRIGGER trg_block_admin_grant_audit_truncate\nBEFORE TRUNCATE ON public.admin_grant_audit\nFOR EACH STATEMENT EXECUTE FUNCTION public.block_admin_grant_audit_mutation();", to: "SELECT 1;" },
  { id: "M12c", file: W, field: "append_only", scenario: S.wgAppendOnly,
    from: "CREATE TRIGGER trg_block_grant_email_outbox_delete\nBEFORE DELETE ON public.grant_email_outbox\nFOR EACH ROW EXECUTE FUNCTION public.block_grant_email_outbox_delete();", to: "SELECT 1;" },
  { id: "M12d", file: W, field: "append_only", scenario: S.wgAppendOnly,
    from: "CREATE TRIGGER trg_block_grant_email_outbox_truncate\nBEFORE TRUNCATE ON public.grant_email_outbox\nFOR EACH STATEMENT EXECUTE FUNCTION public.block_grant_email_outbox_delete();", to: "SELECT 1;" },
  { id: "M13", file: W, mutatedFn: INTERNAL, field: "atomic", scenario: S.wgAtomic,
    from: `  ${OUTBOX_PERSONAL}\n  -- 12.`, to: `  BEGIN\n    ${OUTBOX_PERSONAL}\n  EXCEPTION WHEN OTHERS THEN NULL;\n  END;\n  -- 12.` },
  { id: "M13b", file: W, mutatedFn: MANUAL, field: "atomic", scenario: S.wgAtomic,
    from: `  ${OUTBOX_PERSONAL}\n  RETURN v;\nEND;`, to: `  BEGIN\n    ${OUTBOX_PERSONAL}\n  EXCEPTION WHEN OTHERS THEN NULL;\n  END;\n  RETURN v;\nEND;` },
  { id: "M14", file: W, mutatedFn: MANUAL, field: "typed_check", scenario: S.wgTyped,
    from: "  IF p_points > 1000 AND p_typed_points", to: "  IF p_points >= 1000 AND p_typed_points" },
  { id: "M14b", file: W, mutatedFn: MANUAL, field: "typed_check", scenario: S.wgTyped,
    from: "  IF p_points > 1000 AND p_typed_points IS DISTINCT FROM p_points THEN", to: "  IF false THEN" },
  { id: "M15", file: W, mutatedFn: MANUAL, field: "no_ledger_insert", scenario: S.wgNoLedgerInsert,
    from: MANUAL_CALL,
    to: "  INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('adm_' || p_request_id, p_user_id, p_points, 'grant', p_note);\n  v := jsonb_build_object('success', true, 'ledger_id', 'adm_' || p_request_id, 'points', p_points);\n" },
  { id: "M16", file: W, mutatedFn: MANUAL, field: "cap_override", scenario: S.wgCap,
    from: MANUAL_CALL,
    to: `${MANUAL_CALL}  INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)\n  VALUES (md5(p_request_id), 'example.com', p_user_id, 'adm_' || p_request_id, true, 'admin');\n` },
  { id: "M17", file: W, mutatedFn: CORE, field: "auto_parity", scenario: S.wgAutoParity,
    from: "    IF p_source IN ('trigger', 'verify', 'dashboard', 'sweep') THEN\n      INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v_ledger_id, p_user_id, 'welcome_gift');\n    END IF;\n",
    to: "" },
  { id: "M18", file: W, mutatedFn: INTERNAL, field: "exclusions", scenario: S.wgExclusions,
    from: "  IF v_kind IS NOT NULL AND NOT (v_kind = ANY (coalesce(p_ack_warnings, '{}'::text[]))) THEN", to: "  IF false THEN" },
  { id: "M28", file: W, field: "privileges", scenario: S.wgPrivileges,
    from: "REVOKE ALL ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;",
    to: "REVOKE ALL ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;\nGRANT EXECUTE ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) TO service_role;" },
  { id: "M37", file: W, mutatedFn: MANUAL, field: "request_id_conflict", scenario: S.wgConflict,
    from: MANUAL_REPLAY, to: "    IF v_audit.action = 'manual_add' AND v_audit.user_id = p_user_id\n       AND v_audit.points = p_points THEN" },
  { id: "M41", file: W, mutatedFn: CORE, field: "cap_override", scenario: S.wgCap,
    from: "VALUES (v_ledger_id, 'signup_bonus', p_actor_id); -- W2a B4", to: "VALUES (v_ledger_id, 'signup_bonus', NULL); -- W2a B4" },
  { id: "M42", file: W, mutatedFn: CORE, field: "cap_override", scenario: S.wgCap,
    from: "'over_cap', p_source <> 'backfill' AND v_used >= v_cap);", to: "'over_cap', false);" },
  { id: "M43", file: W, mutatedFn: MANUAL, field: "request_id_conflict", scenario: S.wgConflict,
    from: MANUAL_REPLAY, to: "    IF v_audit.action = 'manual_add' AND v_audit.user_id = p_user_id AND v_audit.admin_id = p_admin_id THEN" },
  { id: "M44", file: W, mutatedFn: WRAPPER, field: "auto_parity", scenario: S.wgAutoParity,
    from: " - 'ledger_id' - 'over_cap';", to: ";" },
  // HoCR G2 W2a P2-1..P2-4 (X1-X6). The template already holds the index, so the index mutant drops it (a bare removal would leave it).
  { id: "M45", file: W, field: "one_welcome_gift", scenario: S.wgOneGift,
    from: ONE_GIFT_INDEX, to: "DROP INDEX IF EXISTS public.grant_email_outbox_one_welcome_gift;" },
  { id: "M46", file: W, mutatedFn: MANUAL, field: "old_route_conflict", scenario: S.wgOldRouteConflict,
    from: "  IF (v ->> 'already_granted')::boolean THEN\n    RETURN jsonb_build_object('success', false, 'error', 'request_id_conflict');\n  END IF;\n", to: "" },
  { id: "M47", file: W, mutatedFn: INTERNAL, field: "reason_note", scenario: S.wgReasonNote,
    from: "  IF p_reason_code IS NULL OR p_reason_code NOT IN ('eligible_old_account', 'signup_glitch', 'admin_exception', 'other') THEN", to: "  IF false THEN" },
  { id: "M48", file: W, mutatedFn: INTERNAL, field: "reason_note", scenario: S.wgReasonNote,
    from: NOTE_CHECK, to: "  IF false THEN" },
  { id: "M49", file: W, mutatedFn: INTERNAL, field: "reason_note", scenario: S.wgReasonNote,
    from: NOTE_CHECK, to: "  IF length(v_note) > 200 THEN" },
  { id: "M50", file: W, mutatedFn: MANUAL, field: "reason_note", scenario: S.wgReasonNote,
    from: "  IF p_reason_code IS NULL OR p_reason_code NOT IN ('order_compensation', 'special_welcome_gift', 'balance_adjustment', 'other') THEN", to: "  IF false THEN" },
  { id: "M51", file: W, mutatedFn: CORE, field: "auto_atomic", scenario: S.wgAutoAtomic,
    from: `      ${AUTO_OUTBOX}\n`, to: `      BEGIN\n        ${AUTO_OUTBOX}\n      EXCEPTION WHEN OTHERS THEN NULL;\n      END;\n` },
];

const NULL_W = (scenario: S.Scenario, id: string): Mutant => ({ id: `nullw_${id}`, file: W, field: "-", scenario, from: ANCHOR, to: ANCHOR });
const log = (line: string) => { if (process.env.TRIAL_MUTANTS_LOG) appendFileSync(process.env.TRIAL_MUTANTS_LOG, `${new Date().toISOString()} ${line}\n`); };

describe.skipIf(!scratchPgTarget())("welcome grant admin W2a (SQL scenarios + mutants)", () => {
  const template = `wga_base_${process.pid}`;
  beforeAll(() => buildTemplate(template), 180_000);
  afterAll(() => dropDatabase(template));

  it("every W2a scenario is GREEN on the migration as written", async () => {
    for (const [name, scenario] of Object.entries(S.WELCOME_ADMIN)) {
      const r = await runMutant(NULL_W(scenario, name), { template });
      log(`nullw ${name} ${r.outcome}${r.outcome === "green" ? "" : ` ${JSON.stringify(r).slice(0, 400)}`}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  it("every W2a mutant names a scenario field that exists", () => {
    expect(new Set(W2A_MUTANTS.map((m) => m.id)).size).toBe(W2A_MUTANTS.length);
    expect(W2A_MUTANTS.every((m) => Object.values(S.WELCOME_ADMIN).includes(m.scenario))).toBe(true);
  });

  for (const m of W2A_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field} :: ${r.message.slice(0, 120)}`);
    }, 180_000);
  }
});
