import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertScratchPgTarget, scratchPgTarget } from "./localPg";
import { buildTemplate, dropDatabase, expectKilled, runMutant, type Mutant } from "./helpers/mutantDb";
import * as G from "./helpers/grantEmailScenarios";
import type { Scenario } from "./helpers/trialScenarios";

/**
 * DT-20261214-welcome-grant-admin W4a (PLAN-W-v1 T4.1-T4.8 + PLAN-W-v2 T4.4a-e, T4.11, T4.12; mutants M23-M27, M29-M36, M38-M40
 * and M52-M61). Every scenario runs on its own copy of the template (the null mutant re-applies the W4a file over itself), then
 * each mutant must turn its scenario red on exactly its field. Set TRIAL_MUTANTS_LOG=<file> to append one line per run.
 */
if (process.env.DIGER_PROOF === "1") {
  const target = process.env.DIGR_TEST_PG || process.env.DIGER_TEST_PG;
  if (!target) throw new Error("DIGER_PROOF=1 requires DIGR_TEST_PG (scratch PostgreSQL host:port)");
  assertScratchPgTarget(target);
}

const W = G.W4A_MIGRATION;
const DELIVERABLE = "public.grant_email_deliverable(uuid)";
const REPLACES = "public.grant_email_replaces_welcome(uuid)";
const WELCOME = "public.send_welcome_email()";
const CLAIM = "public.grant_email_outbox_claim(integer)";
const FINISH = "public.grant_email_outbox_finish(bigint,text,text)";
const RESEND = "public.admin_grant_email_resend(uuid,bigint,text)";
const ANCHOR = "GRANT EXECUTE ON FUNCTION public.admin_grant_email_resend(uuid, bigint, text) TO service_role;";
const WINDOW = "ELSIF v_wref IS NULL AND r.created_at - v_wsent >= interval '10 minutes' THEN";
const HELD = "    IF NOT public.grant_email_deliverable(r.user_id) THEN\n      UPDATE public.grant_email_outbox o SET status = 'held_test_only', status_reason = 'mode_test_only' WHERE o.id = r.id;\n      CONTINUE;\n    END IF;\n";
const GUEST = "    IF v_email ~ '^guest_[0-9a-f]{32}@diger\\.tech$' OR v_email LIKE '%@diger.tech' THEN\n      UPDATE public.grant_email_outbox o SET status = 'skipped', status_reason = 'guest_or_internal' WHERE o.id = r.id;\n      CONTINUE;\n    END IF;\n";
const EXHAUSTED = "    IF r.status = 'sending' AND r.attempts >= 5 THEN\n      UPDATE public.grant_email_outbox o SET status = 'failed', status_reason = 'unknown_exhausted' WHERE o.id = r.id;\n      CONTINUE;\n    END IF;\n";
const DELIVERABLE_TAIL = "  IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' THEN\n    RETURN false;\n  END IF;\n  RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) a(e) WHERE jsonb_typeof(a.e) = 'string' AND lower(btrim(a.e #>> '{}')) = v_email);\nEXCEPTION WHEN OTHERS THEN\n  RETURN false;\nEND;";
const NESTED = "    begin\n      if public.grant_email_replaces_welcome(new.id) then\n        return new;\n      end if;\n    exception when others then\n      null;                       -- W4a: any error here falls through to the welcome send\n    end;\n";
const TOO_SOON = "  IF greatest(r.sent_at, r.last_resend_at) > now() - interval '24 hours' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'resend_too_soon');\n  END IF;\n";

export const W4A_MUTANTS: Mutant[] = [
  // P1-4 / T4.1: the welcome trigger must run after the grant trigger and skip for a deliverable gift.
  { id: "M23", file: W, field: "one_email_gift", scenario: G.geGiftOnly,
    from: "create trigger zz_on_email_confirmed_send_welcome", to: "create trigger on_email_confirmed_send_welcome" },
  { id: "M34", file: W, mutatedFn: WELCOME, field: "one_email_gift", scenario: G.geGiftOnly, from: G.W4A_BLOCK, to: "" },
  { id: "M25", file: W, mutatedFn: CLAIM, field: "one_email_gift", scenario: G.geGiftOnly,
    from: "      INSERT INTO public.welcome_email_log (user_id, grant_ref) VALUES (r.user_id, r.grant_ref) ON CONFLICT (user_id) DO NOTHING;\n", to: "" },
  // T4.3 test_only: the skip and the claim both honour the mode; the allow-list compare ignores case and spaces.
  { id: "M24", file: W, mutatedFn: REPLACES, field: "test_only_real", scenario: G.geTestOnly,
    from: "\n         AND public.grant_email_deliverable(p_user_id);", to: ";" },
  { id: "M27", file: W, mutatedFn: DELIVERABLE, field: "test_only_real", scenario: G.geTestOnly,
    from: "lower(btrim(a.e #>> '{}')) = v_email", to: "(a.e #>> '{}') = v_email" },
  { id: "M33", file: W, mutatedFn: CLAIM, field: "test_only_real", scenario: G.geTestOnly, from: HELD, to: "" },
  // P1-1 T4.4a-e: the 10-minute rule.
  { id: "M30", file: W, mutatedFn: CLAIM, field: "window10", scenario: G.geWindow, from: "r.created_at - v_wsent >=", to: "now() - v_wsent >=" },
  { id: "M31", file: W, mutatedFn: CLAIM, field: "window10", scenario: G.geWindow, from: WINDOW, to: "ELSIF v_wref IS NULL THEN" },
  { id: "M32", file: W, mutatedFn: CLAIM, field: "window10", scenario: G.geWindow, from: WINDOW, to: "ELSIF false THEN" },
  // T4.6 (+P2-4): mode off, the 15-minute re-claim, the rejection cap, the unknown cap.
  { id: "M26", file: W, mutatedFn: CLAIM, field: "mode_off", scenario: G.geStates,
    from: "  IF v_mode IS NULL OR v_mode NOT IN ('test_only', 'on') THEN\n    RETURN;\n  END IF;\n  FOR r IN", to: "  FOR r IN" },
  { id: "M40", file: W, mutatedFn: CLAIM, field: "unknown_exhausted", scenario: G.geStates, from: EXHAUSTED, to: "" },
  { id: "M52", file: W, mutatedFn: FINISH, field: "reject_cap", scenario: G.geStates, from: "WHEN r.attempts >= 3 THEN 'failed'", to: "WHEN r.attempts >= 2 THEN 'failed'" },
  { id: "M53", file: W, mutatedFn: CLAIM, field: "unknown_retry", scenario: G.geStates,
    from: "(o.status = 'sending' AND o.claimed_at < now() - interval '15 minutes')", to: "o.status = 'sending'" },
  // T4.8 (+P2-1, P2-3): the resend.
  { id: "M29", file: W, mutatedFn: RESEND, field: "resend", scenario: G.geResend, from: TOO_SOON, to: "" },
  { id: "M39", file: W, mutatedFn: RESEND, field: "resend", scenario: G.geResend,
    from: "greatest(r.sent_at, r.last_resend_at) >", to: "coalesce(r.sent_at, r.last_resend_at) >" },
  { id: "M54", file: W, mutatedFn: RESEND, field: "resend", scenario: G.geResend,
    from: "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');\n  END IF;\n  IF p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request_id');",
    to: "  IF p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request_id');" },
  { id: "M55", file: W, mutatedFn: CLAIM, field: "resend", scenario: G.geResend,
    from: "idempotency_key := 'grant-' || r.grant_ref || '-' || r.resend_count::text;", to: "idempotency_key := 'grant-' || r.grant_ref || '-0';" },
  { id: "M56", file: W, mutatedFn: RESEND, field: "resend", scenario: G.geResend,
    from: "IF v_audit.action = 'email_resend' AND v_audit.admin_id = p_admin_id AND v_audit.result ->> 'outbox_id' = p_outbox_id::text THEN",
    to: "IF v_audit.action = 'email_resend' AND v_audit.admin_id = p_admin_id THEN" },
  // P1-3 T4.11: an error never drops the welcome, the claim never raises.
  { id: "M35", file: W, mutatedFn: WELCOME, field: "welcome_on_error", scenario: G.geWelcomeOnError,
    from: NESTED, to: "    if public.grant_email_replaces_welcome(new.id) then\n      return new;\n    end if;\n" },
  { id: "M36", file: W, mutatedFn: DELIVERABLE, field: "never_raises", scenario: G.geNeverRaises,
    from: DELIVERABLE_TAIL, to: "  RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) a(e) WHERE jsonb_typeof(a.e) = 'string' AND lower(btrim(a.e #>> '{}')) = v_email);\nEND;" },
  // P2-2 T4.12: guest and internal addresses are skipped first.
  { id: "M38", file: W, mutatedFn: CLAIM, field: "guest_skipped", scenario: G.geGuest, from: GUEST, to: "" },
  // HoCR G2-W4a P2-1 / P2-3 survivors (H15, H20, H21) and the other side of the 10:00 edge.
  { id: "M58", file: W, mutatedFn: REPLACES, field: "welcome_kind", scenario: G.geKindPinned,
    from: "WHERE o.user_id = p_user_id AND o.kind = 'welcome_gift')", to: "WHERE o.user_id = p_user_id)" },
  { id: "M59", file: W, mutatedFn: CLAIM, field: "window_edge", scenario: G.geWindowEdge,
    from: "r.created_at - v_wsent >= interval '10 minutes'", to: "r.created_at - v_wsent > interval '10 minutes'" },
  { id: "M60", file: W, mutatedFn: CLAIM, field: "window_edge", scenario: G.geWindowEdge,
    from: "r.created_at - v_wsent >= interval '10 minutes'", to: "r.created_at - v_wsent >= interval '9 minutes 59 seconds'" },
  { id: "M61", file: W, mutatedFn: DELIVERABLE, field: "mode_off_allow", scenario: G.geModeOffAllow,
    from: "  IF v_mode IS DISTINCT FROM 'test_only' THEN\n    RETURN false;\n  END IF;\n", to: "" },
  // Privileges: the two internal helpers stay closed to every API role.
  { id: "M57", file: W, field: "privileges", scenario: G.gePrivileges,
    from: "REVOKE ALL ON FUNCTION public.grant_email_deliverable(uuid) FROM PUBLIC, anon, authenticated, service_role;",
    to: "REVOKE ALL ON FUNCTION public.grant_email_deliverable(uuid) FROM PUBLIC, anon, authenticated;\nGRANT EXECUTE ON FUNCTION public.grant_email_deliverable(uuid) TO service_role;" },
];

const NULL_W = (scenario: Scenario, id: string): Mutant => ({ id: `nullg_${id}`, file: W, field: "-", scenario, from: ANCHOR, to: ANCHOR });
const log = (line: string) => { if (process.env.TRIAL_MUTANTS_LOG) appendFileSync(process.env.TRIAL_MUTANTS_LOG, `${new Date().toISOString()} ${line}\n`); };

describe.skipIf(!scratchPgTarget())("grant e-mail outbox W4a (SQL scenarios + mutants)", () => {
  const template = `wge_base_${process.pid}`;
  beforeAll(async () => {
    buildTemplate(template);
    await G.prepareW4aTemplate(template);
  }, 240_000);
  afterAll(() => dropDatabase(template));

  it("every W4a scenario is GREEN on the migration as written", async () => {
    for (const [name, scenario] of Object.entries(G.GRANT_EMAIL)) {
      const r = await runMutant(NULL_W(scenario, name), { template });
      log(`nullg ${name} ${r.outcome}${r.outcome === "green" ? "" : ` ${JSON.stringify(r).slice(0, 400)}`}`);
      expect(r, name).toEqual({ outcome: "green" });
    }
  }, 900_000);

  it("every W4a mutant is unique and names a W4a scenario", () => {
    expect(new Set(W4A_MUTANTS.map((m) => m.id)).size).toBe(W4A_MUTANTS.length);
    expect(W4A_MUTANTS.every((m) => Object.values(G.GRANT_EMAIL).includes(m.scenario))).toBe(true);
  });

  for (const m of W4A_MUTANTS) {
    it(`mutant ${m.id} turns red on ${m.field}`, async () => {
      const r = await expectKilled(m, { template });
      log(`${m.id} red ${r.field} :: ${r.message.slice(0, 120)}`);
    }, 180_000);
  }
});
