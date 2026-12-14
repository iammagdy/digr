import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, scratchPgTarget } from "./localPg";
import { buildTemplate, dropDatabase, expectKilled, runMutant, type Mutant } from "./helpers/mutantDb";
import * as S from "./helpers/trialScenarios";

/**
 * DT-20261214-welcome-grant-admin W3a (PLAN-W-v1 §W3a T3.1-T3.5 + PLAN-W-v2 P2-6, P2-7). Every scenario runs on its own copy of the full
 * template (the null mutant re-applies the W3a file over itself), then each mutant must turn its scenario red on exactly its field.
 * Set TRIAL_MUTANTS_LOG=<file> to append one line per run.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const W = S.W3A_MIGRATION;
const W2A = S.W2A_MIGRATION;
const HASH = "public.signup_bonus_list_hash(uuid[])";
const PREVIEW = "public.admin_bulk_preview(uuid,uuid[])";
const START = "public.admin_bulk_start(uuid,text,uuid[])";
const ONE = "public.admin_bulk_grant_one(uuid,text,uuid[],uuid,text,text,boolean,text)";
const PREVIEW_TRIGGER = "public.block_bulk_preview_mutation()";
const INTERNAL = "public.admin_welcome_grant_internal(uuid,uuid,text,text,text,boolean,text,text[],text)";
const ANCHOR = "GRANT EXECUTE ON FUNCTION public.admin_bulk_grant_one(uuid, text, uuid[], uuid, text, text, boolean, text) TO service_role;";
const RECOMPUTE = "\n     OR public.signup_bonus_list_hash(p_user_ids) IS DISTINCT FROM p_list_hash THEN\n";
const CONFIRMED = "IF NOT EXISTS (SELECT 1 FROM public.signup_bonus_bulk_confirmations bc WHERE bc.list_hash = p_list_hash AND bc.user_count = v_n) THEN\n";
const OPEN_PREVIEW = "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.started_at IS NULL AND p.expires_at > now()\n              ORDER BY p.id DESC LIMIT 1)\n    AND started_at IS NULL\n";
const REQUEST_ID = "'bk_' || left(p_list_hash, 24) || '_' || replace(p_user_id::text, '-', '')";
const PAID_WHEN = "WHEN EXISTS (SELECT 1 FROM public.topups WHERE user_id = c.id AND status = 'approved')\n          OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE user_id = c.id AND type = 'topup') THEN 'paid_account'";
const OUTBOX_PERSONAL = "INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');";

export const W3A_MUTANTS: Mutant[] = [
  // T3.2: the token is the hash of exactly these ids.
  { id: "B19", file: W, mutatedFn: START, field: "token", scenario: S.bkToken,
    from: `${RECOMPUTE}    RETURN jsonb_build_object('ok', false, 'reason', 'token_mismatch');`, to: ` THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'token_mismatch');` },
  { id: "B19g", file: W, mutatedFn: ONE, field: "token", scenario: S.bkToken,
    from: `${RECOMPUTE}    RETURN jsonb_build_object('granted', false, 'reason', 'token_mismatch');`, to: ` THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'token_mismatch');` },
  { id: "B19b", file: W, mutatedFn: HASH, field: "token", scenario: S.bkToken,
    from: "string_agg(d.id::text, ',' ORDER BY d.id::text), 'UTF8')), 'hex')\n  FROM (SELECT DISTINCT x AS id", to: "string_agg(d.id::text, ','), 'UTF8')), 'hex')\n  FROM (SELECT x AS id" },
  { id: "B19c", file: W, mutatedFn: PREVIEW, field: "preview_exact", scenario: S.bkPreviewExact,
    from: "v_hash := public.signup_bonus_list_hash(v_ok);", to: "v_hash := public.signup_bonus_list_hash(p_user_ids);" },
  // T3.2: 10 minutes, one start per preview (P2-6), 15 minutes of grants.
  { id: "B20", file: W, mutatedFn: START, field: "token", scenario: S.bkToken, from: " AND p.expires_at > now()\n", to: "\n" },
  { id: "B20b", file: W, mutatedFn: START, field: "token", scenario: S.bkToken,
    from: OPEN_PREVIEW, to: "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.expires_at > now()\n              ORDER BY p.id DESC LIMIT 1)\n" },
  { id: "B20c", file: W, mutatedFn: START, field: "token", scenario: S.bkToken,
    from: OPEN_PREVIEW, to: OPEN_PREVIEW.replace("\n    AND started_at IS NULL\n", "\n") },
  { id: "B20d", file: W, mutatedFn: ONE, field: "token", scenario: S.bkToken,
    from: "AND p.started_at IS NOT NULL AND p.started_at > now() - interval '15 minutes')", to: "AND p.started_at IS NOT NULL)" },
  // T3.3: the confirmation, for this count, gates the start AND every grant.
  { id: "B21", file: W, mutatedFn: ONE, field: "confirm", scenario: S.bkConfirm,
    from: `${CONFIRMED}    RETURN jsonb_build_object('granted', false, 'reason', 'list_not_confirmed');`, to: "IF false THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'list_not_confirmed');" },
  { id: "B21b", file: W, mutatedFn: START, field: "confirm", scenario: S.bkConfirm,
    from: `${CONFIRMED}    RETURN jsonb_build_object('ok', false, 'reason', 'list_not_confirmed');`, to: "IF false THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'list_not_confirmed');" },
  { id: "B21c", file: W, mutatedFn: START, field: "confirm", scenario: S.bkConfirm,
    from: `${CONFIRMED}    RETURN jsonb_build_object('ok', false, 'reason', 'list_not_confirmed');`,
    to: "IF NOT EXISTS (SELECT 1 FROM public.signup_bonus_bulk_confirmations bc WHERE bc.list_hash = p_list_hash) THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'list_not_confirmed');" },
  { id: "B21d", file: W, mutatedFn: ONE, field: "not_in_list", scenario: S.bkNotInList,
    from: "IF p_user_id IS NULL OR NOT (p_user_id = ANY (p_user_ids)) THEN", to: "IF p_user_id IS NULL THEN" },
  { id: "B22", file: W, mutatedFn: PREVIEW, field: "max50", scenario: S.bkMax50,
    from: "  IF cardinality(v_ids) > 50 THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'too_many');\n  END IF;\n", to: "" },
  // Who: only an admin, only on the admin's own preview.
  { id: "B23", file: W, mutatedFn: PREVIEW, field: "not_admin", scenario: S.bkNotAdmin,
    from: "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');\n  END IF;\n  SELECT coalesce(array_agg",
    to: "  SELECT coalesce(array_agg" },
  { id: "B23b", file: W, mutatedFn: START, field: "not_admin", scenario: S.bkNotAdmin,
    from: "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.started_at IS NULL", to: "WHERE p.list_hash = p_list_hash AND p.started_at IS NULL" },
  { id: "B23c", file: W, mutatedFn: ONE, field: "not_admin", scenario: S.bkNotAdmin,
    from: "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash\n                   AND p.started_at IS NOT NULL", to: "WHERE p.list_hash = p_list_hash\n                   AND p.started_at IS NOT NULL" },
  // Refused with a reason: paid, guest/internal, already granted, new, excluded.
  { id: "B24", file: W, mutatedFn: PREVIEW, field: "skip_reasons", scenario: S.bkSkipReasons, from: PAID_WHEN, to: "WHEN false THEN 'paid_account'" },
  { id: "B24b", file: W, mutatedFn: PREVIEW, field: "skip_reasons", scenario: S.bkSkipReasons,
    from: "OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE user_id = c.id AND type = 'topup') THEN 'paid_account'", to: "THEN 'paid_account'" },
  { id: "B25", file: W, mutatedFn: PREVIEW, field: "skip_reasons", scenario: S.bkSkipReasons,
    from: "WHEN c.email ~* '^guest_[0-9a-f]{32}@diger\\.tech$' OR split_part(c.email, '@', 2) IN ('diger.tech', '') THEN", to: "WHEN false THEN" },
  { id: "B26", file: W, mutatedFn: PREVIEW, field: "preview_exact", scenario: S.bkPreviewExact,
    from: "WHEN EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'signup_' || c.id::text) THEN 'already_granted'", to: "WHEN false THEN 'already_granted'" },
  { id: "B27", file: W, mutatedFn: PREVIEW, field: "preview_exact", scenario: S.bkPreviewExact,
    from: "WHEN c.created_at IS NULL OR c.created_at >= v_from THEN 'new_account'", to: "WHEN false THEN 'new_account'" },
  { id: "B28", file: W, mutatedFn: PREVIEW, field: "preview_exact", scenario: S.bkPreviewExact,
    from: "WHEN EXISTS (SELECT 1 FROM public.signup_bonus_exclusions e WHERE e.user_id = c.id) THEN 'excluded'", to: "WHEN false THEN 'excluded'" },
  // The preview never grants; one account never gets two welcome gifts (bulk + single + manual).
  { id: "B37", file: W, mutatedFn: PREVIEW, field: "preview_no_grant", scenario: S.bkPreviewExact,
    from: "  VALUES (v_hash, v_ok, p_admin_id, v_expires);\n",
    to: "  VALUES (v_hash, v_ok, p_admin_id, v_expires);\n  PERFORM public.admin_welcome_grant_internal(p_admin_id, v_ok[1], 'eligible_old_account', NULL, 'pv_' || left(v_hash, 40), false, NULL, '{}'::text[], NULL);\n" },
  { id: "B38", file: W, mutatedFn: PREVIEW, field: "one_gift", scenario: S.bkOneGift,
    from: "WHEN EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'signup_' || c.id::text) THEN 'already_granted'", to: "WHEN false THEN 'already_granted'" },
  // HoCR W3a P2-1 (his surviving H2, H7, H8): a late exclusion, two lists of the same admin at once.
  { id: "B39", file: W, mutatedFn: ONE, field: "late_exclusion", scenario: S.bkLateExclusion,
    from: "p_override_cap, p_override_reason, '{}'::text[], p_list_hash);",
    to: "p_override_cap, p_override_reason, ARRAY(SELECT e.kind FROM public.signup_bonus_exclusions e WHERE e.user_id = p_user_id), p_list_hash);" },
  { id: "B40", file: W, mutatedFn: START, field: "cross_list", scenario: S.bkCrossList,
    from: "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.started_at IS NULL AND p.expires_at > now()",
    to: "WHERE p.admin_id = p_admin_id AND p.started_at IS NULL AND p.expires_at > now()" },
  { id: "B41", file: W, mutatedFn: ONE, field: "cross_list", scenario: S.bkCrossList,
    from: "WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash\n                   AND p.started_at IS NOT NULL",
    to: "WHERE p.admin_id = p_admin_id\n                   AND p.started_at IS NOT NULL" },
  // HoCR W3a P2-2 (his H3-H6): the remaining preview reasons and the 10-minute life.
  { id: "B42", file: W, mutatedFn: PREVIEW, field: "preview_reasons", scenario: S.bkPreviewReasons,
    from: "WHEN EXISTS (SELECT 1 FROM public.signup_bonus_claims k WHERE k.user_id = c.id) THEN 'already_claimed'", to: "WHEN false THEN 'already_claimed'" },
  { id: "B43", file: W, mutatedFn: PREVIEW, field: "preview_reasons", scenario: S.bkPreviewReasons,
    from: "WHEN EXISTS (SELECT 1 FROM public.disposable_email_domains dd WHERE dd.domain = split_part(c.email, '@', 2)) THEN 'disposable_domain'",
    to: "WHEN false THEN 'disposable_domain'" },
  { id: "B44", file: W, mutatedFn: PREVIEW, field: "preview_reasons", scenario: S.bkPreviewReasons,
    from: "WHEN EXISTS (SELECT 1 FROM public.signup_bonus_claims k\n                     WHERE k.email_key",
    to: "WHEN false AND EXISTS (SELECT 1 FROM public.signup_bonus_claims k\n                     WHERE k.email_key" },
  { id: "B45", file: W, mutatedFn: PREVIEW, field: "preview_reasons", scenario: S.bkPreviewReasons,
    from: "v_expires := now() + interval '10 minutes';", to: "v_expires := now() + interval '10 days';" },
  // The cap.
  { id: "B29", file: W, mutatedFn: PREVIEW, field: "cap", scenario: S.bkCap, from: "greatest(v_cap - v_used, 0)", to: "v_cap - v_used" },
  { id: "B29b", file: W, mutatedFn: PREVIEW, field: "cap", scenario: S.bkCap, from: "greatest(v_cap - v_used, 0)", to: "greatest(v_cap, 0)" },
  { id: "B30", file: W, mutatedFn: ONE, field: "cap", scenario: S.bkCap,
    from: "                                             p_override_cap, p_override_reason,", to: "                                             true, 'forced',"},
  // P2-7: a re-run of the same token replays; the request id is fixed per (list, account).
  { id: "B31", file: W, mutatedFn: ONE, field: "rerun", scenario: S.bkRerun, from: REQUEST_ID, to: "'bk_' || replace(gen_random_uuid()::text, '-', '')" },
  // T3.5 privileges and the append-only tables.
  { id: "B32", file: W, field: "privileges", scenario: S.bkPrivileges,
    from: "REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated, service_role;",
    to: "REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated, service_role;\nGRANT INSERT ON TABLE public.signup_bonus_bulk_confirmations TO service_role;" },
  { id: "B32b", file: W, field: "privileges", scenario: S.bkPrivileges,
    from: "REVOKE ALL ON FUNCTION public.signup_bonus_list_hash(uuid[]) FROM PUBLIC, anon, authenticated, service_role;",
    to: "REVOKE ALL ON FUNCTION public.signup_bonus_list_hash(uuid[]) FROM PUBLIC, anon, authenticated, service_role;\nGRANT EXECUTE ON FUNCTION public.signup_bonus_list_hash(uuid[]) TO authenticated;" },
  { id: "B33", file: W, mutatedFn: PREVIEW_TRIGGER, field: "append_only", scenario: S.bkAppendOnly,
    from: "  RAISE EXCEPTION 'signup_bonus_bulk_previews: only the start of a run may change a row' USING ERRCODE = '42501';", to: "  RETURN coalesce(NEW, OLD);" },
  // One account = one transaction (the W2a internal behind grant_one swallows its outbox failure: the account keeps a half grant).
  { id: "B34", file: W2A, mutatedFn: INTERNAL, field: "atomic_one", scenario: S.bkCrashAtomic,
    from: `  ${OUTBOX_PERSONAL}\n  -- 12.`, to: `  BEGIN\n    ${OUTBOX_PERSONAL}\n  EXCEPTION WHEN OTHERS THEN NULL;\n  END;\n  -- 12.`, reapply: [W] },
  // T2.20 for W3a: no ledger write here, no W2a function redefined here.
  { id: "B35", file: W, mutatedFn: ONE, field: "no_ledger_insert", scenario: S.bkNoLedgerInsert,
    from: "  -- A fixed request id per (list, account)",
    to: "  IF false THEN\n    INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('x', p_user_id, 0, 'grant', 'x');\n  END IF;\n  -- A fixed request id per (list, account)" },
  { id: "B36", file: W, mutatedFn: "public.block_grant_email_outbox_delete()", field: "w2a_untouched", scenario: S.bkNoLedgerInsert,
    from: ANCHOR, to: `${ANCHOR}\nCREATE OR REPLACE FUNCTION public.block_grant_email_outbox_delete()\nRETURNS trigger\nLANGUAGE plpgsql\nSET search_path TO 'public', 'pg_temp'\nAS $$\nBEGIN\n  RETURN OLD;\nEND;\n$$;` },
];

const NULL_W = (scenario: S.Scenario, id: string): Mutant => ({ id: `nullb_${id}`, file: W, field: "-", scenario, from: ANCHOR, to: ANCHOR });
const log = (line: string) => { if (process.env.TRIAL_MUTANTS_LOG) appendFileSync(process.env.TRIAL_MUTANTS_LOG, `${new Date().toISOString()} ${line}\n`); };

describe.skipIf(!scratchPgTarget())("welcome grant bulk W3a (SQL scenarios + mutants)", () => {
  const template = `wgb_base_${process.pid}`;
  beforeAll(() => buildTemplate(template), 180_000);
  afterAll(() => dropDatabase(template));

  it("every W3a scenario is GREEN on the migration as written", async () => {
    for (const [name, scenario] of Object.entries(S.WELCOME_BULK)) {
      const r = await runMutant(NULL_W(scenario, name), { template });
      log(`nullb ${name} ${r.outcome}${r.outcome === "green" ? "" : ` ${JSON.stringify(r).slice(0, 400)}`}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  it("every W3a mutant names a scenario field that exists", () => {
    expect(new Set(W3A_MUTANTS.map((m) => m.id)).size).toBe(W3A_MUTANTS.length);
    expect(W3A_MUTANTS.every((m) => Object.values(S.WELCOME_BULK).includes(m.scenario))).toBe(true);
  });

  for (const m of W3A_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field} :: ${r.message.slice(0, 120)}`);
    }, 180_000);
  }
});
