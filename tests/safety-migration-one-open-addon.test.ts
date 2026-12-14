import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ENDED_STATUSES, OPEN_STATUSES } from "../src/lib/agentMission/stage4/addonRow";
import { classifyInsertError } from "../src/lib/agentMission/stage4/addonRowStore";
import { solo, type Row } from "./helpers/scheduledWorld";
import { addonRowOf } from "./helpers/reviewQuoteWorld";

/**
 * SAFETY ROUND, PR C: THE PREPARED MIGRATION (NOT APPLIED) is held to its documented shape by tests that ALWAYS run (no database needed), and the model of the index is held to what the REAL PostgreSQL 16 did when the migration was run on a disposable local database
 * (docs/STAGE-4-ONE-OPEN-ADDON-INDEX-VERIFICATION.txt: 51 checks, produced by scripts/verify/verify-one-open-addon-index.sh). The SQL itself is verified by that script (it needs a scratch PostgreSQL: `DIGR_TEST_PG=<socket>:<port>`); no test here is skipped.
 */
const ROOT = process.cwd();
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const FILE = readdirSync(MIGRATIONS).filter((f) => f.endsWith("_one_open_addon_per_file.sql"));
const sql = (): string => readFileSync(path.join(MIGRATIONS, FILE[0]), "utf8");
/** The statements, without comments. */
const code = (): string => sql().replace(/--[^\n]*/g, "");
/** The statements without comments AND without the text of string literals (a message or a comment-on text may name a word a statement must not use). */
const statements = (): string => code().replace(/'(?:[^']|'')*'/g, "''");

/** D-0098: does this migration name the missions table? A left boundary only (see the test of the rule below); `--` comments are not text. */
const namesTheMissionsTable = (sql: string): boolean => /(?<![a-z0-9])missions/i.test(sql.replace(/--[^\n]*/g, ""));

const ATOMIC_MISSION_APPROVAL = "20261121010000_accept_mission_quote_atomic.sql";
const ATOMIC_AGENT_DELIVERY = "20261122010000_finalize_agent_delivery_atomic.sql";
const RETENTION_DRY_RUN = "20261205010000_retention_90_dry_run.sql";
const TRIAL_CAPS = "20261213110000_trial_caps.sql";
const TRIAL_RELEASE_ADDON = "20261213110100_trial_release_addon.sql";
const TRIAL_SAMPLE = "20261213120000_trial_sample.sql";
const TRIAL_SAMPLE_HARDENING = "20261214100000_trial_sample_hardening.sql";
const TRIAL_SAMPLE_AFTER_TOPUP = "20261214110000_trial_sample_after_topup.sql";
const SIGNUP_NEW_ONLY = "20261214120000_signup_bonus_new_accounts_only.sql";
const WELCOME_GRANT_ADMIN = "20261215100000_welcome_grant_admin.sql";
const WELCOME_GRANT_BULK = "20261215110000_welcome_grant_bulk.sql";
const violatesLaterMigrationGuard = (filename: string, source: string): boolean =>
  filename === TRIAL_CAPS ? trialCapsShapeErrors(source).length > 0
    : filename === TRIAL_RELEASE_ADDON ? trialReleaseAddonShapeErrors(source).length > 0
    : filename === TRIAL_SAMPLE ? trialSampleShapeErrors(source).length > 0
    : filename === TRIAL_SAMPLE_HARDENING ? trialSampleHardeningShapeErrors(source).length > 0
    : filename === TRIAL_SAMPLE_AFTER_TOPUP ? trialSampleAfterTopupShapeErrors(source).length > 0
    : filename === SIGNUP_NEW_ONLY ? signupNewOnlyShapeErrors(source).length > 0
    : filename === WELCOME_GRANT_ADMIN ? welcomeGrantAdminShapeErrors(source).length > 0
    : filename === WELCOME_GRANT_BULK ? welcomeGrantBulkShapeErrors(source).length > 0
    : filename !== ATOMIC_MISSION_APPROVAL && filename !== ATOMIC_AGENT_DELIVERY && filename !== RETENTION_DRY_RUN && namesTheMissionsTable(source);
/** D-0461: the retention dry run may READ missions; it must not change the table, its indexes, triggers or policies, nor write any row except its own audit. */
const retentionDryRunShapeErrors = (source: string): string[] => {
  const s = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const errors: string[] = [];
  if (/one_open_addon/i.test(s)) errors.push("names one_open_addon");
  if (/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY)\b[^;]*\bmissions/i.test(s)) errors.push("changes missions DDL");
  if (/\b(?:CREATE|ALTER|DROP)\s+(?:OR REPLACE\s+)?(?:TRIGGER|POLICY|RULE)\b/i.test(s)) errors.push("creates a trigger, policy or rule");
  for (const m of s.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|MERGE\s+INTO)\s+([a-z_."]+)/gi)) {
    if (m[1].toLowerCase() !== "public.retention_runs") errors.push(`writes ${m[1]}`);
  }
  if (/\bDELETE\b|\bTRUNCATE\b/i.test(s)) errors.push("holds DELETE or TRUNCATE");
  return errors;
};

/**
 * D-0613: the trial caps migration (DT-20261213 PR-B1) may READ missions rows (locks) and write them in ONE place only: the G3 allow-listed
 * dynamic UPDATE inside trial_publish_plan_atomic (D-0612). It must not name one_open_addon, change the table (DDL, trigger, policy, rule),
 * nor INSERT/DELETE/TRUNCATE/MERGE missions. Any other mention fails. The carve-out is for this exact file name and this shape only.
 */
const TRIAL_CAPS_PUBLISH_UPDATE = "UPDATE public.missions AS m SET %s FROM jsonb_populate_record(NULL::public.missions, $1) AS r WHERE m.id = $2";
const TRIAL_CAPS_PUBLISH_FN = "CREATE OR REPLACE FUNCTION public.trial_publish_plan_atomic(";
const TRIAL_CAPS_CAST = "PERFORM jsonb_populate_record(NULL::public.missions, p_patch);";
const TRIAL_CAPS_LOCK = /\bSELECT\s[^;]*?\sFROM public\.missions m WHERE m\.id = p_mission_id FOR UPDATE;/gi;
const isMissions = (target: string): boolean => /^(?:"?public"?\s*\.\s*)?"?missions"?$/i.test(target);
const trialCapsShapeErrors = (source: string): string[] => {
  const s = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const errors: string[] = [];
  if (/one_open_addon/i.test(s)) errors.push("names one_open_addon");
  if (/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY|RULE)\b[^;]*\bmissions/i.test(s)) errors.push("changes missions DDL, a trigger, a policy or a rule on it");
  const writes = [...s.matchAll(/\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|MERGE\s+INTO)\s+(?:ONLY\s+)?((?:"?[a-z_]+"?\s*\.\s*)?"?[a-z_]+"?)/gi)].filter((m) => isMissions(m[2]));
  for (const m of writes) if (!/^UPDATE$/i.test(m[1])) errors.push(`${m[1].replace(/\s+/g, " ").toUpperCase()} on missions`);
  const updates = writes.filter((m) => /^UPDATE$/i.test(m[1]));
  if (updates.length !== 1) errors.push(`${updates.length} UPDATEs of missions (exactly 1 allowed)`);
  const at = s.indexOf(TRIAL_CAPS_PUBLISH_UPDATE);
  if (at < 0 || s.indexOf(TRIAL_CAPS_PUBLISH_UPDATE, at + 1) >= 0) errors.push("the publish UPDATE is not there exactly once");
  const fn = s.indexOf(TRIAL_CAPS_PUBLISH_FN);
  const fnEnd = fn < 0 ? -1 : s.indexOf("$$;", fn);
  if (fn < 0 || at < fn || at > fnEnd) errors.push("the publish UPDATE is not inside trial_publish_plan_atomic");
  // every other mention is a read: the row locks (SELECT … FOR UPDATE) and the type check of the patch
  const locks = [...s.matchAll(TRIAL_CAPS_LOCK)];
  for (const l of locks) if (/\b(?:INSERT|DELETE|TRUNCATE|MERGE)\b|\bUPDATE\b(?! ?;$)/i.test(l[0].replace(/ FOR UPDATE;$/i, ""))) errors.push(`a lock that is not a read: ${l[0]}`);
  const remaining = s.split(TRIAL_CAPS_PUBLISH_UPDATE).join("").split(TRIAL_CAPS_CAST).join("").replace(TRIAL_CAPS_LOCK, "");
  if (namesTheMissionsTable(remaining)) errors.push("names missions outside a read or the publish UPDATE");
  return errors;
};

/**
 * D-0621 (PR-B7, GAP 2 (a)): the trial release migration redefines trial_release_admission_atomic only. It may READ missions in exactly ONE
 * place, the row lock (the D-0613 lock shape), and nowhere write, change or otherwise name it. Carve-out for this exact file name and shape only.
 */
const trialReleaseAddonShapeErrors = (source: string): string[] => {
  const s = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const errors: string[] = [];
  if (/one_open_addon/i.test(s)) errors.push("names one_open_addon");
  if (/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY|RULE)\b[^;]*\bmissions/i.test(s)) errors.push("changes missions DDL, a trigger, a policy or a rule on it");
  const writes = [...s.matchAll(/\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|MERGE\s+INTO)\s+(?:ONLY\s+)?((?:"?[a-z_]+"?\s*\.\s*)?"?[a-z_]+"?)/gi)].filter((m) => isMissions(m[2]));
  for (const m of writes) errors.push(`${m[1].replace(/\s+/g, " ").toUpperCase()} on missions`);
  const locks = [...s.matchAll(TRIAL_CAPS_LOCK)];
  if (locks.length !== 1) errors.push(`${locks.length} row locks of missions (exactly 1 allowed)`);
  for (const l of locks) if (/\b(?:INSERT|DELETE|TRUNCATE|MERGE)\b|\bUPDATE\b(?! ?;$)/i.test(l[0].replace(/ FOR UPDATE;$/i, ""))) errors.push(`a lock that is not a read: ${l[0]}`);
  if (namesTheMissionsTable(s.replace(TRIAL_CAPS_LOCK, ""))) errors.push("names missions outside the row lock");
  if (!/CREATE OR REPLACE FUNCTION public\.trial_release_admission_atomic\(p_mission_id text, p_attempt_id text\)/i.test(s)) errors.push("does not redefine trial_release_admission_atomic(text, text)");
  return errors;
};

/**
 * D-0622 (PR-C1): the trial sample migration may name missions only in these exact statements: ONE INSERT of the continuation (literal
 * status 'queued', the marker in the same row, no ON CONFLICT) inside continue_sample_atomic, the 3 fixed reads, and ONE trigger
 * BEFORE UPDATE OF plan (dropped first for a re-run) whose function may only RAISE or RETURN NEW (exact body) and its REVOKE.
 * Nothing else may write, change or name the table. Carve-out for this exact file name and this shape only.
 */
const TRIAL_SAMPLE_INSERT = "INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES (v_id, p_user_id, p_user_id, v_request, 'queued', jsonb_build_object('sampleContinuation', jsonb_build_object( 'of', p_source_id, 'rows', (v_terms ->> 'rows')::integer, 'unit_points', v_terms -> 'unit_points', 'full_price_points', v_terms -> 'full_price_points', 'prior_rows', v_terms -> 'prior_rows', 'prior_charged', v_terms -> 'prior_charged', 'remainder_points', v_terms -> 'remainder_points', 'proof_sha', v_terms -> 'proof_sha')));";
const TRIAL_SAMPLE_READS = [
  "SELECT m.status, m.plan, m.job_id, m.request_text INTO v_status, v_plan, v_job, v_request FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;",
  "SELECT m.id INTO v_existing FROM public.missions m WHERE m.id = v_id;",
  "SELECT m.user_id, m.status, m.plan, m.job_id INTO v_user, v_status, v_plan, v_job FROM public.missions m WHERE m.id = p_source_id;",
];
const TRIAL_SAMPLE_TRIGGER = [
  "CREATE OR REPLACE FUNCTION public.missions_keep_sample_continuation() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$ BEGIN IF (OLD.plan -> 'sampleContinuation') IS DISTINCT FROM (NEW.plan -> 'sampleContinuation') THEN RAISE EXCEPTION 'sample_continuation_locked'; END IF; RETURN NEW; END; $$;",
  "REVOKE ALL ON FUNCTION public.missions_keep_sample_continuation() FROM PUBLIC, anon, authenticated;",
  "DROP TRIGGER IF EXISTS missions_keep_sample_continuation ON public.missions;",
  "CREATE TRIGGER missions_keep_sample_continuation BEFORE UPDATE OF plan ON public.missions FOR EACH ROW EXECUTE FUNCTION public.missions_keep_sample_continuation();",
];
const TRIAL_SAMPLE_CONTINUE_FN = "CREATE OR REPLACE FUNCTION public.continue_sample_atomic(";
const trialSampleShapeErrors = (source: string): string[] => {
  const s = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const errors: string[] = [];
  const count = (text: string) => s.split(text).length - 1;
  if (/one_open_addon/i.test(s)) errors.push("names one_open_addon");
  if (/\bON CONFLICT\b/i.test(s)) errors.push("holds ON CONFLICT");
  if (/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|POLICY|RULE)\b[^;]*\bmissions/i.test(s)) errors.push("changes missions DDL, a policy or a rule on it");
  if ([...s.matchAll(/\b(?:CREATE|ALTER|DROP)\s+(?:OR REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/gi)].length !== 2) errors.push("not exactly one trigger (one DROP IF EXISTS, one CREATE)");
  const writes = [...s.matchAll(/\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|MERGE\s+INTO)\s+(?:ONLY\s+)?((?:"?[a-z_]+"?\s*\.\s*)?"?[a-z_]+"?)/gi)].filter((m) => isMissions(m[2]));
  for (const m of writes) if (!/^INSERT\s+INTO$/i.test(m[1])) errors.push(`${m[1].replace(/\s+/g, " ").toUpperCase()} on missions`);
  if (writes.filter((m) => /^INSERT/i.test(m[1])).length !== 1) errors.push("not exactly one INSERT into missions");
  for (const text of [TRIAL_SAMPLE_INSERT, ...TRIAL_SAMPLE_READS, ...TRIAL_SAMPLE_TRIGGER]) if (count(text) !== 1) errors.push(`not there exactly once: ${text.slice(0, 60)}`);
  const at = s.indexOf(TRIAL_SAMPLE_INSERT);
  const fn = s.indexOf(TRIAL_SAMPLE_CONTINUE_FN);
  const fnEnd = fn < 0 ? -1 : s.indexOf("$$;", fn);
  if (fn < 0 || at < fn || at > fnEnd) errors.push("the INSERT is not inside continue_sample_atomic");
  let rest = s;
  for (const text of [TRIAL_SAMPLE_INSERT, ...TRIAL_SAMPLE_READS, ...TRIAL_SAMPLE_TRIGGER]) rest = rest.split(text).join("");
  if (namesTheMissionsTable(rest)) errors.push("names missions outside the allowed statements");
  return errors;
};

/**
 * D-0623 + the C4b HoCR P2-1 re-arm (PR-D): the hardening migration redefines sample_terms and continue_sample_atomic only. It may name
 * missions only in these exact statements, all inside continue_sample_atomic: the source read (the C1 text), the continuation read (FOR
 * UPDATE), ONE INSERT (literal 'queued', the marker in the row, no ON CONFLICT) and ONE re-arm UPDATE (literal 'queued', the marker, only
 * from unserved/cancelled/failed, only with no job, no quote and no live lease). No trigger, DDL, policy, rule, DELETE/TRUNCATE/MERGE;
 * the status read, finalize and the trigger function are not redefined; the too_many_rows branch is inside sample_terms exactly once.
 * Carve-out for this exact file name and this shape only.
 */
const TRIAL_HARD_READ = "SELECT m.user_id, m.status, m.job_id, m.quote_id, m.lease_until, m.plan -> 'sampleContinuation' INTO v_ex_user, v_ex_status, v_ex_job, v_ex_quote, v_ex_lease, v_ex_marker FROM public.missions m WHERE m.id = v_id FOR UPDATE;";
const TRIAL_HARD_INSERT = "INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES (v_id, p_user_id, p_user_id, v_request, 'queued', jsonb_build_object('sampleContinuation', v_marker));";
const TRIAL_HARD_UPDATE = "UPDATE public.missions m SET status = 'queued', plan = jsonb_build_object('sampleContinuation', v_marker), plan_public = NULL, question_ar = NULL, summary_ar = NULL, error = NULL, worker_id = NULL, lease_until = NULL, reserved_points = NULL, unit_price_points = NULL, updated_at = now() WHERE m.id = v_id AND m.user_id = p_user_id AND m.status IN ('unserved', 'cancelled', 'failed') AND m.job_id IS NULL AND m.quote_id IS NULL AND (m.lease_until IS NULL OR m.lease_until < now());";
const TRIAL_HARD_BRANCH = "IF r.billable_units >= v_full_rows THEN RETURN jsonb_build_object('complete', false, 'reason', 'nothing_left', 'detail', 'too_many_rows'); END IF;";
const TRIAL_HARD_TERMS_FN = "CREATE OR REPLACE FUNCTION public.sample_terms(p_pin jsonb, p_job_id text)";
const TRIAL_HARD_CONTINUE_FN = "CREATE OR REPLACE FUNCTION public.continue_sample_atomic(p_source_id text, p_user_id uuid)";
const trialSampleHardeningShapeErrors = (source: string): string[] => {
  const s = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const errors: string[] = [];
  const count = (text: string) => s.split(text).length - 1;
  const body = (head: string): [number, number] => { const at = s.indexOf(head); return [at, at < 0 ? -1 : s.indexOf("$$;", at)]; };
  const inside = (text: string, [from, to]: [number, number]) => { const at = s.indexOf(text); return from >= 0 && at > from && at < to; };
  if (/one_open_addon/i.test(s)) errors.push("names one_open_addon");
  if (/\bON CONFLICT\b/i.test(s)) errors.push("holds ON CONFLICT");
  if (/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|POLICY|RULE)\b/i.test(s)) errors.push("holds DDL, a policy or a rule");
  if (/\b(?:CREATE|ALTER|DROP)\s+(?:OR REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\b/i.test(s)) errors.push("holds a trigger");
  if (/\bDELETE\b|\bTRUNCATE\b|\bMERGE\b/i.test(s)) errors.push("holds DELETE, TRUNCATE or MERGE");
  const writes = [...s.matchAll(/\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|MERGE\s+INTO)\s+(?:ONLY\s+)?((?:"?[a-z_]+"?\s*\.\s*)?"?[a-z_]+"?)/gi)].filter((m) => isMissions(m[2]));
  if (writes.filter((m) => /^INSERT/i.test(m[1])).length !== 1) errors.push("not exactly one INSERT into missions");
  if (writes.filter((m) => /^UPDATE$/i.test(m[1])).length !== 1) errors.push("not exactly one UPDATE of missions");
  const allowed = [TRIAL_SAMPLE_READS[0], TRIAL_HARD_READ, TRIAL_HARD_INSERT, TRIAL_HARD_UPDATE];
  for (const text of [...allowed, TRIAL_HARD_BRANCH, TRIAL_HARD_TERMS_FN, TRIAL_HARD_CONTINUE_FN]) if (count(text) !== 1) errors.push(`not there exactly once: ${text.slice(0, 60)}`);
  const cont = body(TRIAL_HARD_CONTINUE_FN);
  for (const text of allowed) if (!inside(text, cont)) errors.push(`not inside continue_sample_atomic: ${text.slice(0, 60)}`);
  if (!inside(TRIAL_HARD_BRANCH, body(TRIAL_HARD_TERMS_FN))) errors.push("the too_many_rows branch is not inside sample_terms");
  if (count("CREATE OR REPLACE FUNCTION") !== 2 || /\bFUNCTION\s+public\.(?:sample_continuation_status|finalize_agent_delivery_atomic|missions_keep_sample_continuation)\s*\(/i.test(s.replace(/\b(?:REVOKE|GRANT)\b[^;]*;/gi, ""))) {
    errors.push("redefines a function other than sample_terms and continue_sample_atomic");
  }
  let rest = s;
  for (const text of allowed) rest = rest.split(text).join("");
  if (namesTheMissionsTable(rest)) errors.push("names missions outside the allowed statements");
  return errors;
};

/**
 * D-0624 (PR-E): the sample_after_topup migration is the 20261121010000 approval file byte for byte (after its leading `--` header) plus
 * ONE block right after the stale_plan check: a sample-pinned mission of a user who has topped up (a ledger 'topup' row or an approved
 * topups row, as trial_account reads it) is refused under the per-user signup_ lock, before any money call. Nothing else may differ.
 * Carve-out for this exact file name and this shape only.
 */
const TRIAL_TOPUP_BLOCK = [
  "  -- D-0624 sample_after_topup: a trial sample is never held for a user who has topped up (\"paying\" exactly as trial_account",
  "  -- reads it: a ledger 'topup' row or an approved topups row). The per-user lock (L0 step 1, the one approve_topup_atomic takes)",
  "  -- orders this read against a top-up being approved now. A refusal writes nothing and moves no money.",
  "  IF mission.plan -> 'price_pin' ->> 'kind' = 'sample' THEN",
  "    PERFORM pg_advisory_xact_lock(hashtextextended('signup_' || p_user_id::text, 0));",
  "    IF EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup')",
  "       OR EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = p_user_id AND t.status = 'approved') THEN",
  "      RETURN jsonb_build_object('success', false, 'error', 'stale_plan', 'reason', 'sample_after_topup');",
  "    END IF;",
  "  END IF;",
  "",
].join("\n");
const TRIAL_TOPUP_AFTER = "    RETURN jsonb_build_object('success', false, 'error', 'stale_plan');\n  END IF;\n";
const trialSampleAfterTopupShapeErrors = (source: string): string[] => {
  const original = readFileSync(path.join(MIGRATIONS, ATOMIC_MISSION_APPROVAL), "utf8");
  const errors: string[] = [];
  const lines = source.split("\n");
  let head = 0;
  while (head < lines.length && lines[head].startsWith("--")) head += 1;
  const body = lines.slice(head).join("\n");
  const blocks = body.split(TRIAL_TOPUP_BLOCK).length - 1;
  if (blocks !== 1) errors.push(`the sample_after_topup block is there ${blocks} times, not once`);
  if (body.split(TRIAL_TOPUP_AFTER + TRIAL_TOPUP_BLOCK).length - 1 !== 1) errors.push("the block is not right after the stale_plan check");
  if (body.replace(TRIAL_TOPUP_BLOCK, () => "") !== original) errors.push("without the block it is not the 20261121010000 file byte for byte");
  // (iii) named for a clear error; each already follows from the byte-equality above
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const named: Array<[string, RegExp]> = [
    ["DDL", /\b(?:CREATE|ALTER|DROP)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY|RULE|VIEW|SEQUENCE)\b/gi],
    ["a function definition", /\bCREATE\s+(?:OR REPLACE\s+)?FUNCTION\b/gi],
    ["a write", /\b(?:UPDATE|INSERT\s+INTO|DELETE|TRUNCATE|MERGE)\b/gi],
    ["SECURITY DEFINER", /\bSECURITY\s+DEFINER\b/gi],
    ["a GRANT to PUBLIC, anon or authenticated", /\bGRANT\b[^;]*\bTO\b[^;]*\b(?:PUBLIC|anon|authenticated)\b/gi],
  ];
  for (const [name, re] of named) {
    if ((strip(source).match(re) ?? []).length !== (strip(original).match(re) ?? []).length) errors.push(`${name} differs from 20261121010000`);
  }
  return errors;
};

/**
 * D-0626 (PR-F): the new-accounts-only migration never names missions, so D-0098 alone would let ANY body through under this name. This
 * branch is stricter, for this exact file name: after the leading `--` lines it must be the live grant (20261213110000 section 15) plus the
 * age block once, before its settings step, then the live sweep (20261213100000 section 7) plus the age predicate once, after the
 * email_key_used line, then the four privilege lines. Nothing else.
 */
const SIGNUP_AGE_BLOCK = [
  "    -- D-0626 (PR-F) new accounts only: an account created before signup_bonus_from never gets the gift from the trigger,",
  "    -- verify, the dashboard or the sweep. No claim, no ledger row, no event: nothing to alert and nothing for the sweep to",
  "    -- retry. Only the backfill (a separate Megz decision) may grant an old account. No start date: fail closed + alert.",
  "    IF p_source <> 'backfill' THEN",
  "      IF NOT EXISTS (SELECT 1 FROM public.settings_private s WHERE s.key = 'signup_bonus_from' AND s.value #>> '{}' IS NOT NULL) THEN",
  "        PERFORM public.signup_bonus_log(p_user_id, 'grant_error', p_source, 'no_start_date');",
  "        RETURN jsonb_build_object('granted', false, 'reason', 'grant_error');",
  "      END IF;",
  "      IF NOT coalesce((SELECT u.created_at >= (SELECT (s.value #>> '{}')::timestamptz FROM public.settings_private s",
  "                                               WHERE s.key = 'signup_bonus_from')",
  "                       FROM auth.users u WHERE u.id = p_user_id), false) THEN",
  "        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');",
  "      END IF;",
  "    END IF;",
  "",
  "",
].join("\n");
const SIGNUP_AGE_BEFORE = "    -- Step 3: settings.\n";
const SIGNUP_SWEEP_LINE = [
  "      -- D-0626 (PR-F): only accounts created on or after the start date; an old account is never a candidate (no start: none).",
  "      AND u.created_at >= v_from",
  "",
].join("\n");
const SIGNUP_SWEEP_AFTER = "      AND NOT EXISTS (SELECT 1 FROM public.signup_bonus_events e WHERE e.user_id = u.id AND e.reason = 'email_key_used')\n";
const SIGNUP_PRIVILEGES = [
  "REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;",
  "REVOKE ALL ON FUNCTION public.signup_bonus_sweep(integer) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.signup_bonus_sweep(integer) TO service_role;",
  "",
].join("\n");
/** The text of one CREATE FUNCTION in a migration on main, up to its closing `$$;` (exactly one definition there). */
const functionText = (file: string, head: string): string => {
  const text = readFileSync(path.join(MIGRATIONS, file), "utf8");
  const at = text.indexOf(head);
  if (at < 0 || text.indexOf(head, at + 1) >= 0) throw new Error(`${head} is not in ${file} exactly once`);
  return text.slice(at, text.indexOf("\n$$;\n", at) + 4);
};
const signupNewOnlyShapeErrors = (source: string): string[] => {
  const grant = functionText(TRIAL_CAPS, "CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic(");
  const sweep = functionText("20261213100000_signup_bonus.sql", "CREATE OR REPLACE FUNCTION public.signup_bonus_sweep(");
  const errors: string[] = [];
  const lines = source.split("\n");
  let head = 0;
  while (head < lines.length && lines[head].startsWith("--")) head += 1;
  const body = lines.slice(head).join("\n");
  const count = (text: string, part: string) => text.split(part).length - 1;
  if (count(body, SIGNUP_AGE_BLOCK) !== 1) errors.push(`the age block is there ${count(body, SIGNUP_AGE_BLOCK)} times, not once`);
  if (count(body, SIGNUP_AGE_BLOCK + SIGNUP_AGE_BEFORE) !== 1) errors.push("the age block is not right before the settings step");
  if (count(body, SIGNUP_SWEEP_LINE) !== 1) errors.push(`the sweep predicate is there ${count(body, SIGNUP_SWEEP_LINE)} times, not once`);
  if (count(body, SIGNUP_SWEEP_AFTER + SIGNUP_SWEEP_LINE) !== 1) errors.push("the sweep predicate is not right after the email_key_used line");
  const original = `${grant}\n\n${sweep}\n\n${SIGNUP_PRIVILEGES}`;
  if (body.replace(SIGNUP_AGE_BLOCK, () => "").replace(SIGNUP_SWEEP_LINE, () => "") !== original) {
    errors.push("without the two blocks it is not the live grant, the live sweep and their privileges byte for byte");
  }
  // named for a clear error; each already follows from the byte-equality above
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
  const named: Array<[string, RegExp]> = [
    ["DDL", /\b(?:CREATE|ALTER|DROP)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY|RULE|VIEW|SEQUENCE|EXTENSION)\b/gi],
    ["a function definition", /\bCREATE\s+(?:OR REPLACE\s+)?FUNCTION\b/gi],
    ["a write", /\b(?:UPDATE|INSERT\s+INTO|DELETE|TRUNCATE|MERGE)\b/gi],
    ["SECURITY DEFINER", /\bSECURITY\s+DEFINER\b/gi],
    ["a GRANT to PUBLIC, anon or authenticated", /\bGRANT\b[^;]*\bTO\b[^;]*\b(?:PUBLIC|anon|authenticated)\b/gi],
  ];
  for (const [name, re] of named) {
    if ((strip(source).match(re) ?? []).length !== (strip(original).match(re) ?? []).length) errors.push(`${name} differs from the live bodies`);
  }
  if (namesTheMissionsTable(source)) errors.push("names missions");
  return errors;
};

/**
 * DT-20261214-welcome-grant-admin W2a (PLAN-W-v2 P1-2, D-0257): the one grant engine is the merged PR-F grant body, byte for byte, renamed
 * signup_bonus_grant_core with exactly these six marked blocks. Nothing else in the file may write the ledger, grant EXECUTE to a
 * client role, or touch missions. The carve-out is for this exact file name and this shape only.
 */
const W2A_CORE_HEAD = "CREATE OR REPLACE FUNCTION public.signup_bonus_grant_core(p_user_id uuid, p_source text, p_override_cap boolean, p_actor_id uuid)\n";
const W2A_BLOCKS: Array<[string, string]> = [
  ["CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic(p_user_id uuid, p_source text)\n", W2A_CORE_HEAD],
  ["  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill') THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');\n  END IF;\n",
    "  -- W2a B1: 'admin' is a source; an actor goes with 'admin' only; the cap override with 'admin' only.\n  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill', 'admin')\n     OR (p_source = 'admin') <> (p_actor_id IS NOT NULL)\n     OR (coalesce(p_override_cap, false) AND p_source <> 'admin') THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');\n  END IF;\n"],
  ["    IF p_source <> 'backfill' THEN\n      IF NOT EXISTS",
    "    -- W2a B2: the admin grant skips the age block (old accounts by design, PLAN-v1 W2).\n    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS"],
  ["      IF v_used >= v_cap THEN\n",
    "      -- W2a B3: only an admin grant with the override passes a full day; it still counts (the count above is unchanged).\n      IF v_used >= v_cap AND NOT (p_source = 'admin' AND p_override_cap IS TRUE) THEN\n"],
  ["VALUES (v_ledger_id, 'signup_bonus', NULL);", "VALUES (v_ledger_id, 'signup_bonus', p_actor_id); -- W2a B4"],
  ["    VALUES (v_key, v_domain, p_user_id, v_ledger_id, true, p_source);\n",
    "    VALUES (v_key, v_domain, p_user_id, v_ledger_id, true, p_source);\n    -- W2a B5: the auto gift queues «هدية ترحيب ليك» in the same transaction (the admin wrapper queues its own e-mail).\n    IF p_source IN ('trigger', 'verify', 'dashboard', 'sweep') THEN\n      INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v_ledger_id, p_user_id, 'welcome_gift');\n    END IF;\n"],
  ["    RETURN jsonb_build_object('granted', true, 'points', v_points);\n",
    "    -- W2a B6: the wrappers need the ledger id and whether the override was used.\n    RETURN jsonb_build_object('granted', true, 'points', v_points, 'ledger_id', v_ledger_id,\n                              'over_cap', p_source <> 'backfill' AND v_used >= v_cap);\n"],
];
const W2A_WRAPPER = [
  "CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic(p_user_id uuid, p_source text)",
  "RETURNS jsonb",
  "LANGUAGE plpgsql",
  "SECURITY DEFINER",
  "SET search_path TO 'public', 'pg_temp'",
  "AS $$",
  "BEGIN",
  "  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill') THEN",
  "    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');",
  "  END IF;",
  "  RETURN public.signup_bonus_grant_core(p_user_id, p_source, false, NULL) - 'ledger_id' - 'over_cap';",
  "END;",
  "$$;",
  "REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;",
  "",
].join("\n");
/** The engine as it must be: the PR-F grant on main with the six blocks, each applied exactly once. */
const w2aExpectedCore = (): string => W2A_BLOCKS.reduce((text, [from, to]) => {
  if (text.split(from).length - 1 !== 1) throw new Error(`a W2a block anchor is not in the PR-F grant exactly once: ${from.slice(0, 60)}`);
  return text.replace(from, () => to);
}, functionText(SIGNUP_NEW_ONLY, "CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic("));
const welcomeGrantAdminShapeErrors = (source: string): string[] => {
  const errors: string[] = [];
  const count = (text: string, part: string) => text.split(part).length - 1;
  const core = w2aExpectedCore();
  if (count(source, core) !== 1) errors.push("the engine is not the PR-F grant plus the six blocks, byte for byte, exactly once");
  if (count(source, W2A_CORE_HEAD) !== 1) errors.push("signup_bonus_grant_core is defined more than once");
  if (count(source, "REVOKE ALL ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;") !== 1) {
    errors.push("the engine's EXECUTE is not revoked from every role");
  }
  if (count(source, W2A_WRAPPER) !== 1) errors.push("the public grant is not the exact wrapper (refuses 'admin', PR-F's result, same privileges)");
  if (count(source, "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n") !== 2) errors.push("the two admin entry points do not both check the admin role");
  const rest = source.replace(core, () => "");
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/'(?:[^']|'')*'/g, "''").replace(/\s+/g, " ");
  const named: Array<[string, RegExp]> = [
    ["a credit_ledger write outside the engine", /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+public\.credit_ledger\b/gi],
    ["a GRANT to PUBLIC, anon or authenticated", /\bGRANT\b[^;]*\bTO\b[^;]*\b(?:PUBLIC|anon|authenticated)\b/gi],
    ["a GRANT on the engine or the internal grant", /\bGRANT\b[^;]*\b(?:signup_bonus_grant_core|admin_welcome_grant_internal)\b/gi],
    ["a DROP other than its own triggers", /\bDROP\s+(?!TRIGGER IF EXISTS trg_block_)/gi],
    ["an UPDATE, DELETE or TRUNCATE statement", /\b(?:UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE\s+(?:TABLE\s+)?public\.)/gi],
    ["an exception handler outside the engine", /\bEXCEPTION\s+WHEN\b/gi],
  ];
  for (const [name, re] of named) if ((strip(rest).match(re) ?? []).length > 0) errors.push(name);
  const definers = count(source, "SECURITY DEFINER\n");
  if (definers !== count(source, "SECURITY DEFINER\nSET search_path TO 'public', 'pg_temp'\n")) errors.push("a SECURITY DEFINER function without the fixed search_path");
  if (namesTheMissionsTable(source)) errors.push("names missions");
  return errors;
};

/**
 * W3a (D-0257): the bulk migration may write ONE table row kind only: the start mark of a preview, in the one P2-6 statement. It writes no
 * ledger row, redefines no core or W2a function, grants nothing to the app beyond its three entry points and SELECT on the previews, and
 * can never let the app confirm a list.
 */
const W3A_START_UPDATE = "  UPDATE public.signup_bonus_bulk_previews SET started_at = now()\n  WHERE id = (SELECT p.id FROM public.signup_bonus_bulk_previews p\n"
  + "              WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.started_at IS NULL AND p.expires_at > now()\n"
  + "              ORDER BY p.id DESC LIMIT 1)\n    AND started_at IS NULL\n  RETURNING id INTO v_id;\n";
const welcomeGrantBulkShapeErrors = (source: string): string[] => {
  const errors: string[] = [];
  const count = (text: string, part: string) => text.split(part).length - 1;
  if (count(source, W3A_START_UPDATE) !== 1) errors.push("the start is not the ONE P2-6 statement, exactly once");
  if (count(source, "  RETURN public.admin_welcome_grant_internal(p_admin_id, p_user_id, p_reason_code, p_note,\n") !== 1) {
    errors.push("the bulk grant does not go through the W2a internal grant exactly once");
  }
  if (count(source, "  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n") !== 3) errors.push("the three entry points do not all check the admin role");
  if (count(source, "REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated, service_role;") !== 1) {
    errors.push("the confirmations are not revoked from every role");
  }
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/'(?:[^']|'')*'/g, "''").replace(/\s+/g, " ");
  const rest = strip(source.replace(W3A_START_UPDATE, () => ""));
  const named: Array<[string, RegExp]> = [
    ["a credit_ledger write", /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+public\.credit_ledger\b/gi],
    ["a GRANT to PUBLIC, anon or authenticated", /\bGRANT\b[^;]*\bTO\b[^;]*\b(?:PUBLIC|anon|authenticated)\b/gi],
    ["a GRANT on the engine, the internal grant, the hash helper, a trigger function or the confirmations",
      /\bGRANT\b[^;]*\b(?:signup_bonus_grant_core|admin_welcome_grant_internal|signup_bonus_list_hash|block_bulk_\w+|signup_bonus_bulk_confirmations)\b/gi],
    ["a write right on the previews", /\bGRANT\s+(?!SELECT ON TABLE public\.signup_bonus_bulk_previews TO service_role;)[^;]*\bsignup_bonus_bulk_previews\b/gi],
    ["a core or W2a function redefined", /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.(?:signup_bonus_grant_core|admin_welcome_grant_internal|admin_grant_signup_bonus|admin_manual_add_atomic|grant_signup_bonus_atomic|admin_grant_credit_atomic|block_admin_grant_audit_mutation|block_grant_email_outbox_delete)\b/gi],
    ["a DROP other than its own triggers", /\bDROP\s+(?!TRIGGER IF EXISTS trg_block_)/gi],
    ["an UPDATE, DELETE or TRUNCATE statement", /\b(?:UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE\s+(?:TABLE\s+)?public\.)/gi],
    ["a trigger disabled", /\bDISABLE\s+(?:ROW\s+LEVEL\s+SECURITY|TRIGGER)\b/gi],
    ["an exception handler", /\bEXCEPTION\s+WHEN\b/gi],
  ];
  for (const [name, re] of named) if ((rest.match(re) ?? []).length > 0) errors.push(name);
  if (count(source, "SECURITY DEFINER\n") !== count(source, "SECURITY DEFINER\nSET search_path TO 'public', 'pg_temp'\n")) {
    errors.push("a SECURITY DEFINER function without the fixed search_path");
  }
  if (namesTheMissionsTable(source)) errors.push("names missions");
  return errors;
};

describe("the migration file", () => {
  it("there is exactly one, named the way the Supabase CLI names a migration (a timestamp, then the name), and it sorts AFTER every other migration", () => {
    expect(FILE).toHaveLength(1);
    expect(FILE[0]).toMatch(/^\d{14}_one_open_addon_per_file\.sql$/);
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    // it sorts after EVERY migration that existed when it was written (the last one before it is the quote-and-settle migration); a migration added LATER (DT-20261118-06 admin_campaigns,
    // D-0094 point 2) may follow it. D-0167 and D-0185 carve out the validated wrappers below.
    expect(all.indexOf(FILE[0])).toBe(all.indexOf("20261104222000_record_production_quote_and_settle.sql") + 1);
    for (const later of all.slice(all.indexOf(FILE[0]) + 1)) {
      expect(violatesLaterMigrationGuard(later, readFileSync(path.join(MIGRATIONS, later), "utf8")), later).toBe(false);
    }
  });
  it("D-0167 permits only the owned atomic approval transition and leaves the open add-on index alone", () => {
    const wrapper = readFileSync(path.join(MIGRATIONS, ATOMIC_MISSION_APPROVAL), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
    expect(wrapper).not.toMatch(/one_open_addon/i);
    expect(wrapper).not.toMatch(/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY)\b[^;]*\bmissions/i);
    expect(OPEN_STATUSES).toEqual(expect.arrayContaining(["plan_ready", "approved"]));

    const rowType = /\bmission public\.missions%ROWTYPE;/gi;
    const lock = /\bSELECT \* INTO mission FROM public\.missions WHERE id = p_mission_id AND user_id = p_user_id FOR UPDATE;/gi;
    const update = /\bUPDATE public\.missions SET ([^;]+?) WHERE id = p_mission_id AND user_id = p_user_id AND status = 'plan_ready';/gi;
    expect([...wrapper.matchAll(rowType)]).toHaveLength(1);
    expect([...wrapper.matchAll(lock)]).toHaveLength(1);
    const updates = [...wrapper.matchAll(update)];
    expect(updates).toHaveLength(1);
    expect(updates[0][1]).toMatch(/(?:^|,)\s*status = 'approved'(?:,|$)/i);
    expect(updates[0][1]).not.toMatch(/\bplan\b/i);
    expect(wrapper).toMatch(/\bIF mission\.plan \? 'addon' OR[\s\S]*?RETURN jsonb_build_object\('success', false, 'error', 'quote_failed'\); END IF;/i);
    expect(namesTheMissionsTable(wrapper.replace(rowType, "").replace(lock, "").replace(update, ""))).toBe(false);
  });
  it("D-0185 permits only the delivery foreign keys, ownership lock and guarded park on missions", () => {
    const delivery = readFileSync(path.join(MIGRATIONS, ATOMIC_AGENT_DELIVERY), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
    expect(delivery).not.toMatch(/one_open_addon/i);
    expect(OPEN_STATUSES).toEqual(expect.arrayContaining(["executing", "approved"]));

    const foreignKeys = ["attempts", "receipts"].map((table) =>
      `CREATE TABLE public.agent_delivery_${table} ( job_id text PRIMARY KEY REFERENCES public.jobs(id), mission_id text NOT NULL UNIQUE REFERENCES public.missions(id),`);
    const lockSignature = "CREATE FUNCTION public.agent_delivery_lock(p_mission_id text, p_worker_id text) RETURNS TABLE (mission public.missions, job public.jobs, quote_item jsonb)";
    const ownedLock = [
      "SELECT m.* INTO mission FROM public.missions AS m WHERE m.id = p_mission_id FOR UPDATE;",
      "IF NOT FOUND OR mission.status IS DISTINCT FROM 'executing' OR mission.approved_at IS NULL",
      "OR mission.plan IS NULL OR p_worker_id IS NULL OR btrim(p_worker_id) = ''",
      "OR mission.worker_id IS DISTINCT FROM p_worker_id OR mission.lease_until IS NULL",
      "OR mission.lease_until <= clock_timestamp() THEN RETURN; END IF;",
    ].join(" ");
    const park = [
      "UPDATE public.missions m SET status = 'approved', worker_id = NULL, lease_until = a.next_at, updated_at = v_now",
      "WHERE m.id = p_mission_id AND m.worker_id = p_worker_id;",
    ].join(" ");
    const [lockHeader, lockBody, , , attemptHeader, attemptBody] = delivery.split("$$");
    expect(lockHeader).toContain(lockSignature);
    expect(lockBody).toContain(ownedLock);
    expect(attemptHeader).toContain("CREATE FUNCTION public.claim_agent_delivery_attempt_atomic(");
    expect(attemptBody).toMatch(/^ DECLARE [^$]+? BEGIN SELECT \* INTO ctx FROM public\.agent_delivery_lock\(p_mission_id, p_worker_id\); IF NOT FOUND THEN RETURN jsonb_build_object\('kind', 'error', 'error', 'unowned_or_unlinked'\); END IF;/i);
    expect(attemptBody).toContain([
      "IF p_operation = 'park' THEN",
      "IF a.next_at IS NULL OR (a.phase = 'release_only' AND a.release_count = 2) THEN",
      "RETURN jsonb_build_object('kind','exhausted','progress',to_jsonb(a)); END IF;",
      park,
    ].join(" "));

    let remaining = delivery;
    for (const allowed of [...foreignKeys, lockSignature, ownedLock, park]) {
      expect(remaining).toContain(allowed);
      remaining = remaining.replace(allowed, "");
    }
    expect(remaining).not.toMatch(/\b(?:ALTER|DROP|CREATE)\s+(?:(?:OR REPLACE|UNIQUE|TEMP(?:ORARY)?|UNLOGGED|CONSTRAINT)\s+)*(?:TABLE|INDEX|TRIGGER|POLICY)\b[^;]*\bmissions/i);
    expect(namesTheMissionsTable(remaining)).toBe(false);
    expect(violatesLaterMigrationGuard("20261122010001_finalize_agent_delivery_atomic.sql", delivery)).toBe(true);
  });
  it("D-0461 permits the retention dry-run migration by its exact name only, and only as a reader of missions that writes nothing but its own audit", () => {
    const source = readFileSync(path.join(MIGRATIONS, RETENTION_DRY_RUN), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(violatesLaterMigrationGuard(RETENTION_DRY_RUN, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261205010001_retention_90_dry_run.sql", source)).toBe(true);
    expect(retentionDryRunShapeErrors(source)).toEqual([]);
    // the shape check bites (each line alone is refused)
    for (const bad of [
      "UPDATE public.missions SET status = status;", "ALTER TABLE public.missions ADD COLUMN purged_at timestamptz;", "CREATE INDEX missions_x ON public.missions (id);",
      "DELETE FROM public.mission_events;", "INSERT INTO public.jobs (id) VALUES ('x');", "CREATE TRIGGER t BEFORE INSERT ON public.jobs FOR EACH ROW EXECUTE FUNCTION f();",
      "DROP INDEX public.missions_one_open_addon_per_file;", "UPDATE storage.objects SET name = name;",
    ]) expect(retentionDryRunShapeErrors(`${source}\n${bad}`), bad).not.toEqual([]);
  });
  it("D-0613 permits the trial caps migration by its exact name only: it reads missions, and writes it only through the publish UPDATE", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_CAPS), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(trialCapsShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(TRIAL_CAPS, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261213110001_trial_caps.sql", source)).toBe(true);
    // the reads are what D-0613 lists: five row locks and the type check of the patch
    const flat = source.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "").replace(/\s+/g, " ");
    expect([...flat.matchAll(TRIAL_CAPS_LOCK)]).toHaveLength(5);
    expect(flat.split(TRIAL_CAPS_CAST)).toHaveLength(2);
  });
  it("D-0613 the trial caps shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_CAPS), "utf8");
    const publishFn = source.indexOf("CREATE OR REPLACE FUNCTION public.trial_publish_plan_atomic(");
    const mutants: Array<[string, string]> = [
      ["ALTER TABLE", `${source}\nALTER TABLE public.missions ADD COLUMN trial_x int;`],
      ["second UPDATE", `${source}\nUPDATE public.missions SET status = status WHERE id = 'x';`],
      ["DELETE", `${source}\nDELETE FROM public.missions WHERE id = 'x';`],
      ["INSERT", `${source}\nINSERT INTO public.missions (id) VALUES ('x');`],
      ["TRUNCATE", `${source}\nTRUNCATE public.missions;`],
      ["MERGE", `${source}\nMERGE INTO public.missions m USING t ON false WHEN NOT MATCHED THEN DO NOTHING;`],
      ["unqualified UPDATE", `${source}\nUPDATE missions SET plan = NULL;`],
      ["CREATE INDEX", `${source}\nCREATE INDEX missions_trial_x ON public.missions (id);`],
      ["CREATE TRIGGER", `${source}\nCREATE TRIGGER trial_t BEFORE UPDATE ON public.missions FOR EACH ROW EXECUTE FUNCTION f();`],
      ["CREATE POLICY", `${source}\nCREATE POLICY trial_p ON public.missions USING (true);`],
      ["CREATE RULE", `${source}\nCREATE RULE trial_r AS ON UPDATE TO public.missions DO INSTEAD NOTHING;`],
      ["one_open_addon", `${source}\nDROP INDEX IF EXISTS public.idx_one_open_addon;`],
      ["other mention", `${source}\nGRANT SELECT ON public.missions TO anon;`],
      ["publish UPDATE moved out of its function", source.slice(0, publishFn) + source.slice(publishFn).replace("public.trial_publish_plan_atomic(", "public.trial_publish_plan_other(")],
      ["lock turned into a write", source.replace("FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;", "FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE; DELETE FROM public.missions WHERE id = p_mission_id;")],
    ];
    for (const [name, bad] of mutants) {
      expect(trialCapsShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(TRIAL_CAPS, bad), name).toBe(true);
    }
  });
  it("D-0621 permits the trial release migration by its exact name only: one row lock of missions, no write", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_RELEASE_ADDON), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(trialReleaseAddonShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(TRIAL_RELEASE_ADDON, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261213110101_trial_release_addon.sql", source)).toBe(true);
  });
  it("D-0621 the trial release shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_RELEASE_ADDON), "utf8");
    const lock = "FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;";
    const mutants: Array<[string, string]> = [
      ["ALTER TABLE", `${source}\nALTER TABLE public.missions ADD COLUMN trial_x int;`],
      ["UPDATE", `${source}\nUPDATE public.missions SET status = status WHERE id = 'x';`],
      ["unqualified UPDATE", `${source}\nUPDATE missions SET plan = NULL;`],
      ["DELETE", `${source}\nDELETE FROM public.missions WHERE id = 'x';`],
      ["INSERT", `${source}\nINSERT INTO public.missions (id) VALUES ('x');`],
      ["TRUNCATE", `${source}\nTRUNCATE public.missions;`],
      ["MERGE", `${source}\nMERGE INTO public.missions m USING t ON false WHEN NOT MATCHED THEN DO NOTHING;`],
      ["CREATE INDEX", `${source}\nCREATE INDEX missions_trial_x ON public.missions (id);`],
      ["CREATE TRIGGER", `${source}\nCREATE TRIGGER trial_t BEFORE UPDATE ON public.missions FOR EACH ROW EXECUTE FUNCTION f();`],
      ["CREATE POLICY", `${source}\nCREATE POLICY trial_p ON public.missions USING (true);`],
      ["CREATE RULE", `${source}\nCREATE RULE trial_r AS ON UPDATE TO public.missions DO INSTEAD NOTHING;`],
      ["one_open_addon", `${source}\nDROP INDEX IF EXISTS public.idx_one_open_addon;`],
      ["other mention", `${source}\nGRANT SELECT ON public.missions TO anon;`],
      ["second lock", source.replace(lock, `${lock} PERFORM 1 FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;`)],
      ["lock turned into a write", source.replace(lock, `${lock} DELETE FROM public.missions WHERE id = p_mission_id;`)],
      ["another function", source.replace("public.trial_release_admission_atomic(p_mission_id text, p_attempt_id text)", "public.trial_release_other(p_mission_id text, p_attempt_id text)")],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(trialReleaseAddonShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(TRIAL_RELEASE_ADDON, bad), name).toBe(true);
    }
  });
  it("D-0622 permits the trial sample migration by its exact name only: one INSERT, 3 fixed reads, one trigger", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(trialSampleShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(TRIAL_SAMPLE, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261213120001_trial_sample.sql", source)).toBe(true);
  });
  it("D-0622 the trial sample shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE), "utf8");
    const insert = "INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan)";
    const read = "SELECT m.id INTO v_existing FROM public.missions m WHERE m.id = v_id;";
    const trigger = "CREATE TRIGGER missions_keep_sample_continuation BEFORE UPDATE OF plan ON public.missions FOR EACH ROW EXECUTE FUNCTION public.missions_keep_sample_continuation();";
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const mutants: Array<[string, string]> = [
      ["second INSERT", `${source}\nINSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ('x', NULL, NULL, 'x', 'queued', NULL);`],
      ["another status", once("v_request, 'queued', jsonb_build_object(", "v_request, 'approved', jsonb_build_object(")],
      ["ON CONFLICT", once("'proof_sha', v_terms -> 'proof_sha')));", "'proof_sha', v_terms -> 'proof_sha'))) ON CONFLICT (id) DO NOTHING;")],
      ["another column", once(insert, "INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan, approved_at)")],
      ["marker not in the row", once("jsonb_build_object('sampleContinuation', jsonb_build_object(", "jsonb_build_object('pending', jsonb_build_object(")],
      ["INSERT moved out of continue_sample_atomic", once("CREATE OR REPLACE FUNCTION public.continue_sample_atomic(", "CREATE OR REPLACE FUNCTION public.continue_sample_other(")],
      ["UPDATE", `${source}\nUPDATE public.missions SET status = status WHERE id = 'x';`],
      ["unqualified UPDATE", `${source}\nUPDATE missions SET plan = NULL;`],
      ["DELETE", `${source}\nDELETE FROM public.missions WHERE id = 'x';`],
      ["TRUNCATE", `${source}\nTRUNCATE public.missions;`],
      ["MERGE", `${source}\nMERGE INTO public.missions m USING t ON false WHEN NOT MATCHED THEN DO NOTHING;`],
      ["ALTER TABLE", `${source}\nALTER TABLE public.missions ADD COLUMN trial_x int;`],
      ["CREATE INDEX", `${source}\nCREATE INDEX missions_trial_x ON public.missions (id);`],
      ["CREATE POLICY", `${source}\nCREATE POLICY trial_p ON public.missions USING (true);`],
      ["CREATE RULE", `${source}\nCREATE RULE trial_r AS ON UPDATE TO public.missions DO INSTEAD NOTHING;`],
      ["GRANT", `${source}\nGRANT SELECT ON public.missions TO anon;`],
      ["one_open_addon", `${source}\nDROP INDEX IF EXISTS public.idx_one_open_addon;`],
      ["second trigger", `${source}\nCREATE TRIGGER trial_t BEFORE UPDATE ON public.missions FOR EACH ROW EXECUTE FUNCTION f();`],
      ["trigger on another table", `${source}\nCREATE TRIGGER trial_t BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION f();`],
      ["AFTER trigger", once(trigger, trigger.replace("BEFORE UPDATE OF plan", "AFTER UPDATE OF plan"))],
      ["trigger on every column", once(trigger, trigger.replace("BEFORE UPDATE OF plan", "BEFORE UPDATE"))],
      ["trigger function writes NEW.plan", once("  RETURN NEW;\nEND;\n$$;", "  NEW.plan := NEW.plan - 'sampleContinuation';\n  RETURN NEW;\nEND;\n$$;")],
      ["trigger function returns NULL", once("  RETURN NEW;\nEND;\n$$;", "  RETURN NULL;\nEND;\n$$;")],
      ["read turned into a write", once(read, `${read} DELETE FROM public.missions WHERE id = v_id;`)],
      ["read without its fixed filter", once(read, "SELECT m.id INTO v_existing FROM public.missions m WHERE m.user_id = p_user_id LIMIT 1;")],
      ["a fourth read", once(read, `${read} PERFORM 1 FROM public.missions m WHERE m.id = v_id;`)],
      ["ON CONFLICT elsewhere", `${source}\nINSERT INTO public.trial_alerts (id) VALUES ('x') ON CONFLICT DO NOTHING;`],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(trialSampleShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(TRIAL_SAMPLE, bad), name).toBe(true);
    }
  });
  it("D-0623 permits the trial sample hardening migration by its exact name only: 2 reads, one INSERT, one re-arm UPDATE", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE_HARDENING), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(trialSampleHardeningShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(TRIAL_SAMPLE_HARDENING, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261214100001_trial_sample_hardening.sql", source)).toBe(true);
    expect(violatesLaterMigrationGuard(TRIAL_SAMPLE, source)).toBe(true);
  });
  it("D-0623 the hardening shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE_HARDENING), "utf8");
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const where = "      AND m.status IN ('unserved', 'cancelled', 'failed')\n";
    const money = "      AND m.job_id IS NULL AND m.quote_id IS NULL\n";
    const update = "    UPDATE public.missions m SET status = 'queued',";
    const mutants: Array<[string, string]> = [
      ["UPDATE to another status", once(update, "    UPDATE public.missions m SET status = 'approved',")],
      ["UPDATE from any status", once(where, "")],
      ["UPDATE from an open status", once(where, "      AND m.status IN ('unserved', 'cancelled', 'failed', 'plan_ready')\n")],
      ["UPDATE without the job / quote guard", once(money, "")],
      ["UPDATE without the quote guard", once(money, "      AND m.job_id IS NULL\n")],
      ["UPDATE without the lease guard", once("      AND (m.lease_until IS NULL OR m.lease_until < now());", ";")],
      ["UPDATE that clears the job", once("unit_price_points = NULL, updated_at = now()", "unit_price_points = NULL, job_id = NULL, updated_at = now()")],
      ["UPDATE outside continue_sample_atomic", once("CREATE OR REPLACE FUNCTION public.continue_sample_atomic(p_source_id text, p_user_id uuid)", "CREATE OR REPLACE FUNCTION public.continue_sample_other(p_source_id text, p_user_id uuid)")],
      ["second UPDATE", `${source}\nUPDATE public.missions SET status = 'queued' WHERE id = 'x';`],
      ["second INSERT", `${source}\nINSERT INTO public.missions (id, user_id, created_by, request_text, status, plan) VALUES ('x', NULL, NULL, 'x', 'queued', NULL);`],
      ["INSERT with another status", once("v_request, 'queued', jsonb_build_object(", "v_request, 'approved', jsonb_build_object(")],
      ["ON CONFLICT", once("jsonb_build_object('sampleContinuation', v_marker));", "jsonb_build_object('sampleContinuation', v_marker)) ON CONFLICT (id) DO NOTHING;")],
      ["DELETE", `${source}\nDELETE FROM public.missions WHERE id = 'x';`],
      ["DELETE elsewhere", `${source}\nDELETE FROM public.trial_alerts WHERE id = 'x';`],
      ["TRUNCATE", `${source}\nTRUNCATE public.missions;`],
      ["trigger", `${source}\nCREATE TRIGGER trial_t BEFORE UPDATE ON public.missions FOR EACH ROW EXECUTE FUNCTION f();`],
      ["trigger dropped", `${source}\nDROP TRIGGER IF EXISTS missions_keep_sample_continuation ON public.missions;`],
      ["ALTER TABLE", `${source}\nALTER TABLE public.missions ADD COLUMN trial_x int;`],
      ["ALTER another table", `${source}\nALTER TABLE public.profiles ADD COLUMN trial_x int;`],
      ["GRANT on missions", `${source}\nGRANT SELECT ON public.missions TO anon;`],
      ["one_open_addon", `${source}\nDROP INDEX IF EXISTS public.idx_one_open_addon;`],
      ["status function redefined", `${source}\nCREATE OR REPLACE FUNCTION public.sample_continuation_status(p_source_id text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;`],
      ["finalize redefined", `${source}\nCREATE OR REPLACE FUNCTION public.finalize_agent_delivery_atomic(a text) RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;`],
      ["branch removed", once("  IF r.billable_units >= v_full_rows THEN\n", "  IF false THEN\n")],
      ["branch moved out of sample_terms", once("CREATE OR REPLACE FUNCTION public.sample_terms(p_pin jsonb, p_job_id text)", "CREATE OR REPLACE FUNCTION public.sample_terms_other(p_pin jsonb, p_job_id text)")],
      ["a third read", once("  v_rearm := true;", "  v_rearm := true; PERFORM 1 FROM public.missions m WHERE m.id = v_id;")],
      ["re-arm read without FOR UPDATE", once("FROM public.missions m WHERE m.id = v_id FOR UPDATE;", "FROM public.missions m WHERE m.id = v_id;")],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(trialSampleHardeningShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(TRIAL_SAMPLE_HARDENING, bad), name).toBe(true);
    }
  });
  it("D-0624 permits the sample_after_topup migration by its exact name only: the approval file plus one guard block", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE_AFTER_TOPUP), "utf8");
    expect(namesTheMissionsTable(source)).toBe(true);
    expect(trialSampleAfterTopupShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(TRIAL_SAMPLE_AFTER_TOPUP, source)).toBe(false);
    expect(violatesLaterMigrationGuard("20261214110001_trial_sample_after_topup.sql", source)).toBe(true);
    expect(violatesLaterMigrationGuard(TRIAL_SAMPLE_HARDENING, source)).toBe(true);
  });
  it("D-0624 the sample_after_topup shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, TRIAL_SAMPLE_AFTER_TOPUP), "utf8");
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const quote = "    created := public.create_quote_atomic(\n";
    const mutants: Array<[string, string]> = [
      ["block removed", once(TRIAL_TOPUP_BLOCK, "")],
      ["block twice", once(TRIAL_TOPUP_BLOCK, TRIAL_TOPUP_BLOCK + TRIAL_TOPUP_BLOCK)],
      ["block moved after create_quote_atomic", once(quote, TRIAL_TOPUP_BLOCK + quote).replace(TRIAL_TOPUP_BLOCK, () => "")],
      ["lock line removed", once("    PERFORM pg_advisory_xact_lock(hashtextextended('signup_' || p_user_id::text, 0));\n", "")],
      ["ledger type changed", once("l.type = 'topup')", "l.type = 'grant')")],
      ["ledger user predicate removed", once("WHERE l.user_id = p_user_id AND l.type", "WHERE l.type")],
      ["topups parity branch removed", once("\n       OR EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = p_user_id AND t.status = 'approved')", "")],
      ["sample scope widened", once("->> 'kind' = 'sample' THEN", "->> 'kind' IS NOT NULL THEN")],
      ["another error code", once("'error', 'stale_plan', 'reason', 'sample_after_topup'", "'error', 'sample_after_topup'")],
      ["SECURITY DEFINER", once("SECURITY INVOKER\n", "SECURITY DEFINER\n")],
      ["GRANT to authenticated", `${source}\nGRANT EXECUTE ON FUNCTION public.accept_mission_quote_atomic(text, uuid, uuid, jsonb, timestamptz, text, text, jsonb, numeric, text[], timestamptz, integer) TO authenticated;`],
      ["an extra UPDATE of missions", once("    PERFORM pg_advisory_xact_lock(", "    UPDATE public.missions SET updated_at = now() WHERE id = p_mission_id;\n    PERFORM pg_advisory_xact_lock(")],
      ["a header line that is code", `CREATE TABLE public.trial_x (id int);\n${source}`],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(trialSampleAfterTopupShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(TRIAL_SAMPLE_AFTER_TOPUP, bad), name).toBe(true);
    }
    // the same body under any other name is still refused by D-0098
    expect(violatesLaterMigrationGuard("20261214110000_accept_mission_quote_atomic.sql", source)).toBe(true);
  });
  it("D-0626 permits the new-accounts-only migration by its exact name only: the live grant and sweep plus one block each", () => {
    const source = readFileSync(path.join(MIGRATIONS, SIGNUP_NEW_ONLY), "utf8");
    expect(signupNewOnlyShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(SIGNUP_NEW_ONLY, source)).toBe(false);
  });
  it("D-0626 the new-accounts-only shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, SIGNUP_NEW_ONLY), "utf8");
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const switchEnd = "      RETURN jsonb_build_object('granted', false, 'reason', 'disabled');\n    END IF;\n";
    const mutants: Array<[string, string]> = [
      ["age block removed", once(SIGNUP_AGE_BLOCK, "")],
      ["age block twice", once(SIGNUP_AGE_BLOCK, SIGNUP_AGE_BLOCK + SIGNUP_AGE_BLOCK)],
      ["age block moved after the switch check", once(switchEnd, switchEnd + SIGNUP_AGE_BLOCK).replace(SIGNUP_AGE_BLOCK, () => "")],
      ["boundary widened", once("SELECT u.created_at >= (SELECT", "SELECT u.created_at > (SELECT")],
      ["NULL comparison passes", once("WHERE u.id = p_user_id), false) THEN", "WHERE u.id = p_user_id), true) THEN")],
      ["backfill no longer the only exemption", once("    IF p_source <> 'backfill' THEN\n      IF NOT EXISTS", "    IF p_source NOT IN ('backfill', 'sweep') THEN\n      IF NOT EXISTS")],
      ["no start date passes", once("        RETURN jsonb_build_object('granted', false, 'reason', 'grant_error');\n      END IF;\n      IF NOT coalesce", "      END IF;\n      IF NOT coalesce")],
      ["JSON null start date passes", once(" AND s.value #>> '{}' IS NOT NULL) THEN", ") THEN")],
      ["sweep predicate removed", once(SIGNUP_SWEEP_LINE, "")],
      ["sweep predicate boundary", once("      AND u.created_at >= v_from\n", "      AND u.created_at > v_from\n")],
      ["an event for an old account", once("        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');", "        PERFORM public.signup_bonus_log(p_user_id, 'disabled', p_source, NULL);\n        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');")],
      ["an extra claim insert", once("        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');", "        INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source) VALUES ('x', 'x', p_user_id, NULL, false, p_source);\n        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');")],
      ["GRANT to authenticated", `${source}GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO authenticated;\n`],
      ["privileges dropped", once(SIGNUP_PRIVILEGES, "")],
      ["a header line that is code", `CREATE TABLE public.signup_x (id int);\n${source}`],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(signupNewOnlyShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(SIGNUP_NEW_ONLY, bad), name).toBe(true);
    }
  });
  it("D-0257 permits the W2a welcome-grant migration by its exact name only: the PR-F grant plus six blocks, wrappers that write no ledger row", () => {
    const source = readFileSync(path.join(MIGRATIONS, WELCOME_GRANT_ADMIN), "utf8");
    expect(welcomeGrantAdminShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(WELCOME_GRANT_ADMIN, source)).toBe(false);
  });
  it("D-0257 the W2a shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, WELCOME_GRANT_ADMIN), "utf8");
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const mutants: Array<[string, string]> = [
      ["the age block skips every source", once("    IF p_source NOT IN ('backfill', 'admin') THEN\n      IF NOT EXISTS", "    IF p_source NOT IN ('backfill', 'admin', 'sweep') THEN\n      IF NOT EXISTS")],
      ["the override without 'admin'", once("\n     OR (coalesce(p_override_cap, false) AND p_source <> 'admin')", "")],
      ["the cap passes every admin grant", once("NOT (p_source = 'admin' AND p_override_cap IS TRUE)", "NOT (p_source = 'admin')")],
      ["no actor recorded", once("'signup_bonus', p_actor_id); -- W2a B4", "'signup_bonus', NULL); -- W2a B4")],
      ["the paid check skipped for admin", once("    IF EXISTS (SELECT 1 FROM public.topups", "    IF p_source <> 'admin' AND EXISTS (SELECT 1 FROM public.topups")],
      ["the wrapper accepts 'admin'", once("'sweep', 'backfill') THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');\n  END IF;\n  RETURN public.signup_bonus_grant_core",
        "'sweep', 'backfill', 'admin') THEN\n    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');\n  END IF;\n  RETURN public.signup_bonus_grant_core")],
      ["the wrapper leaks ledger_id", once(" - 'ledger_id' - 'over_cap';", " - 'over_cap';")],
      ["the engine granted to service_role", `${source}GRANT EXECUTE ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) TO service_role;\n`],
      ["the internal grant granted to service_role", `${source}GRANT EXECUTE ON FUNCTION public.admin_welcome_grant_internal(uuid, uuid, text, text, text, boolean, text, text[], text) TO service_role;\n`],
      ["the manual add granted to authenticated", `${source}GRANT EXECUTE ON FUNCTION public.admin_manual_add_atomic(uuid, uuid, numeric, text, text, text, numeric) TO authenticated;\n`],
      ["a second ledger writer", once("  v := public.admin_grant_credit_atomic(p_admin_id, p_user_id, p_points, p_note, p_request_id);\n",
        "  INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('adm_' || p_request_id, p_user_id, p_points, 'grant', p_note);\n  v := public.admin_grant_credit_atomic(p_admin_id, p_user_id, p_points, p_note, p_request_id);\n")],
      ["the manual add admin check removed", once("  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('success', false, 'error', 'not_admin');",
        "  IF false THEN\n    RETURN jsonb_build_object('success', false, 'error', 'not_admin');")],
      ["the outbox insert swallowed", once("  INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');\n  RETURN v;\nEND;",
        "  BEGIN\n    INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');\n  EXCEPTION WHEN OTHERS THEN NULL;\n  END;\n  RETURN v;\nEND;")],
      ["a table dropped", `${source}DROP TABLE IF EXISTS public.signup_bonus_exclusions;\n`],
      ["an audit row removed", `${source}DELETE FROM public.admin_grant_audit;\n`],
      ["a definer without search_path", once("SECURITY DEFINER\nSET search_path TO 'public', 'pg_temp'\nAS $$\nBEGIN\n  RETURN public.admin_welcome_grant_internal(", "SECURITY DEFINER\nAS $$\nBEGIN\n  RETURN public.admin_welcome_grant_internal(")],
      ["names missions", `${source}-- ok\nSELECT 1 FROM public.missions LIMIT 0;\n`],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(welcomeGrantAdminShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(WELCOME_GRANT_ADMIN, bad), name).toBe(true);
    }
    // the same file under any other name is still refused by D-0098 only if it names missions; it must at least not pass the W2a branch by name
    expect(violatesLaterMigrationGuard("20261215100000_other.sql", `${source}SELECT 1 FROM public.missions LIMIT 0;\n`)).toBe(true);
  });
  it("D-0257 permits the W3a bulk migration by its exact name only: one start statement, no ledger write, no W2a function redefined", () => {
    const source = readFileSync(path.join(MIGRATIONS, WELCOME_GRANT_BULK), "utf8");
    expect(welcomeGrantBulkShapeErrors(source)).toEqual([]);
    expect(violatesLaterMigrationGuard(WELCOME_GRANT_BULK, source)).toBe(false);
  });
  it("D-0257 the W3a shape check bites: each mutated copy is refused, by the shape check and by the guard", () => {
    const source = readFileSync(path.join(MIGRATIONS, WELCOME_GRANT_BULK), "utf8");
    const once = (from: string, to: string) => { expect(source.split(from).length - 1, from).toBe(1); return source.replace(from, () => to); };
    const mutants: Array<[string, string]> = [
      ["the start without the outer re-check (P2-6)", once("              ORDER BY p.id DESC LIMIT 1)\n    AND started_at IS NULL\n", "              ORDER BY p.id DESC LIMIT 1)\n")],
      ["the start in two statements", once(W3A_START_UPDATE, "  SELECT p.id INTO v_id FROM public.signup_bonus_bulk_previews p WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash"
        + " AND p.started_at IS NULL AND p.expires_at > now() ORDER BY p.id DESC LIMIT 1;\n  UPDATE public.signup_bonus_bulk_previews SET started_at = now() WHERE id = v_id;\n")],
      ["a second preview update", `${source}UPDATE public.signup_bonus_bulk_previews SET started_at = NULL;\n`],
      ["the grant bypasses the W2a internal grant", once("  RETURN public.admin_welcome_grant_internal(p_admin_id, p_user_id, p_reason_code, p_note,\n",
        "  RETURN public.admin_grant_signup_bonus(p_admin_id, p_user_id, p_reason_code, p_note,\n")],
      ["a ledger write", once("  -- A fixed request id per (list, account)",
        "  INSERT INTO public.credit_ledger (id, user_id, delta, type, note) VALUES ('x', p_user_id, 0, 'grant', 'x');\n  -- A fixed request id per (list, account)")],
      ["the preview admin check removed", once("  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN\n    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');\n  END IF;\n  SELECT coalesce",
        "  SELECT coalesce")],
      ["the app may confirm a list", `${source}GRANT INSERT ON TABLE public.signup_bonus_bulk_confirmations TO service_role;\n`],
      ["the confirmations not revoked from the app", once("REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated, service_role;",
        "REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated;")],
      ["the app may write the previews", `${source}GRANT UPDATE ON TABLE public.signup_bonus_bulk_previews TO service_role;\n`],
      ["the hash helper granted", `${source}GRANT EXECUTE ON FUNCTION public.signup_bonus_list_hash(uuid[]) TO service_role;\n`],
      ["the preview granted to authenticated", once("GRANT EXECUTE ON FUNCTION public.admin_bulk_preview(uuid, uuid[]) TO service_role;",
        "GRANT EXECUTE ON FUNCTION public.admin_bulk_preview(uuid, uuid[]) TO service_role, authenticated;")],
      ["the internal grant granted", `${source}GRANT EXECUTE ON FUNCTION public.admin_welcome_grant_internal(uuid, uuid, text, text, text, boolean, text, text[], text) TO service_role;\n`],
      ["a W2a function redefined", `${source}CREATE OR REPLACE FUNCTION public.block_grant_email_outbox_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END; $$;\n`],
      ["the core redefined", `${source}CREATE OR REPLACE FUNCTION public.signup_bonus_grant_core(p uuid) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n`],
      ["a table dropped", `${source}DROP TABLE IF EXISTS public.signup_bonus_bulk_confirmations;\n`],
      ["a confirmation removed", `${source}DELETE FROM public.signup_bonus_bulk_confirmations;\n`],
      ["a trigger disabled", `${source}ALTER TABLE public.signup_bonus_bulk_previews DISABLE TRIGGER trg_block_bulk_preview_mutation;\n`],
      ["an exception handler", once("  -- A fixed request id per (list, account)", "  BEGIN\n    PERFORM 1;\n  EXCEPTION WHEN OTHERS THEN NULL;\n  END;\n  -- A fixed request id per (list, account)")],
      ["a definer without search_path", once("SECURITY DEFINER\nSET search_path TO 'public', 'pg_temp'\nAS $$\nDECLARE\n  v_role text;\n  v_n integer;\n  v_id bigint;",
        "SECURITY DEFINER\nAS $$\nDECLARE\n  v_role text;\n  v_n integer;\n  v_id bigint;")],
      ["names missions", `${source}-- ok\nSELECT 1 FROM public.missions LIMIT 0;\n`],
    ];
    for (const [name, bad] of mutants) {
      expect(bad, name).not.toBe(source);
      expect(welcomeGrantBulkShapeErrors(bad), name).not.toEqual([]);
      expect(violatesLaterMigrationGuard(WELCOME_GRANT_BULK, bad), name).toBe(true);
    }
  });
  it("D-0098 still rejects another later migration even when it contains the same SQL", () => {
    const wrapper = readFileSync(path.join(MIGRATIONS, ATOMIC_MISSION_APPROVAL), "utf8");
    expect(violatesLaterMigrationGuard("20261122010000_accept_mission_quote_atomic.sql", wrapper)).toBe(true);
  });
  // DT-20261118-06 PR 2 (BUG HUNTER Gate 1 P1-3 CONFIRMED D-0098's intent: «any naming of the missions table»): FIX1 matched the letters «missions» ANYWHERE, so a later migration that merely holds «admissions» or «permissions» failed this test.
  // The rule is now a LEFT boundary only: the word must not continue a letter or a digit on its left. `public.missions`, `"missions"`, `missions_one_open_addon_per_file`, `missions_idx` and `agent_missions` (the underscore is not in the class) still fail;
  // `admissions`, `permissions`, `submissions` pass. The `i` flag stays (a quoted "Missions"), `--` comments are stripped as before, a block comment is NOT stripped (a false positive that is accepted: it can only fail, never pass).
  it("the rule that no later migration names the missions table: every case D-0098 names fails, words that merely contain the letters pass", () => {
    const table: Array<[string, boolean]> = [
      ["ALTER TABLE public.missions ADD COLUMN x int;", true], ['SELECT * FROM "missions";', true], ["DROP INDEX missions_one_open_addon_per_file;", true], ["CREATE INDEX missions_idx ON t(a);", true],
      ["CREATE TABLE agent_missions (id int);", true], ["UPDATE Missions SET a = 1;", true], ["UPDATE MISSIONS SET a = 1;", true], ["/* missions */ SELECT 1;", true], ["SELECT 1 FROM public . missions", true], ["(missions)", true], ["CREATE TABLE missions2 (id int);", true],
      ["-- the missions table is not touched here\nSELECT 1;", false], ["COMMENT ON TABLE t IS 'admissions';", false], ["GRANT permissions TO r;", false], ["CREATE TABLE submissions (id int);", false], ["SELECT 'remissions'", false], ["SELECT 1;", false],
    ];
    for (const [sql, names] of table) expect(namesTheMissionsTable(sql), sql).toBe(names);
  });
  it("it creates ONE unique partial index on the key plan->addon->>of, with the key and the deny-list of the four ENDED statuses in the predicate, if not exists", () => {
    const c = code().replace(/\s+/g, " ");
    expect(c).toContain("CREATE UNIQUE INDEX IF NOT EXISTS missions_one_open_addon_per_file ON public.missions ((plan->'addon'->>'of')) WHERE (plan->'addon'->>'of') IS NOT NULL AND status NOT IN ('completed', 'failed', 'unserved', 'cancelled');");
    // exactly ONE persistent index: the other two statements build the REFERENCE index on a session-local temp table (the audit guard compares an existing object of that name with it)
    const indexes = [...c.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF NOT EXISTS\s+)?(\S+)\s+ON\s+(\S+)/gi)].map((m) => `${m[1]} on ${m[2]}`);
    expect(indexes.filter((i) => !i.startsWith("one_open_addon_ref_idx"))).toEqual(["missions_one_open_addon_per_file on public.missions"]);
    expect(indexes.filter((i) => i.startsWith("one_open_addon_ref_idx")).every((i) => i === "one_open_addon_ref_idx on one_open_addon_ref")).toBe(true);
    expect(c).not.toMatch(/CONCURRENTLY/i);
  });
  it("the four ended statuses are the code's: completed + ENDED_STATUSES, and together with the six open ones they are exactly the ten statuses of the table's CHECK", () => {
    const ended = ["completed", ...ENDED_STATUSES].sort();
    expect(ended).toEqual(["cancelled", "completed", "failed", "unserved"]);
    const check = readFileSync(path.join(ROOT, "docs", "proposals", "agent-worker", "01_agent_tables.sql"), "utf8").match(/status\s+text[^\n]*CHECK \(status IN \(([^)]*)\)\)/)![1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    expect([...OPEN_STATUSES, ...ended].sort()).toEqual(check);
    for (const s of ended) expect(sql()).toContain(`'${s}'`);
    for (const s of OPEN_STATUSES) expect(code(), `the open status ${s} is never named: it is held by the deny-list`).not.toContain(`'${s}'`);
  });
  it("it only creates the index: no data statement, no table, function, policy or grant, no money table, no CONCURRENTLY", () => {
    // the ONLY table statements are the reference temp table of the audit guard: created TEMP and ON COMMIT DROP, named one_open_addon_ref, dropped at once. Everything else is checked as before.
    const tableStatements = statements().match(/(?:CREATE\s+TEMP\s+TABLE|DROP\s+TABLE)[^;]*;/gi) ?? [];
    expect(tableStatements.map((t) => t.replace(/\s+/g, " "))).toEqual(Array(2).fill(["CREATE TEMP TABLE one_open_addon_ref (LIKE public.missions) ON COMMIT DROP;", "DROP TABLE one_open_addon_ref;"]).flat());
    const c = statements().replace(/(?:CREATE\s+TEMP\s+TABLE|DROP\s+TABLE)[^;]*;/gi, "");
    expect(c).not.toMatch(/\b(DELETE|TRUNCATE|DROP|ALTER|GRANT|REVOKE|CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|TABLE|POLICY|TRIGGER|VIEW))\b/i);
    expect(c).not.toMatch(/\bINSERT\b|\bUPDATE\b\s+\S+\s+SET/i);
    expect(c).not.toMatch(/credit_ledger|public\.jobs|topups|plans_quotes|profiles|provider_costs/);
  });
  it("it stops with an exception, and changes nothing, when: the table is missing, `plan` is not jsonb, or a file already has two open add-ons", () => {
    const c = code().replace(/\s+/g, " ");
    expect(c).toContain("to_regclass('public.missions') IS NULL");
    expect(c).toMatch(/IF v_type IS DISTINCT FROM 'jsonb' THEN RAISE EXCEPTION/);
    expect(c).toMatch(/HAVING count\(\*\) > 1/);
    // three preconditions + (before the statement: the existing object of that name must be exactly the guard: 1 kind + 1 comparison) + (after it: 1 missing + 1 kind + 1 comparison)
    expect((c.match(/RAISE EXCEPTION/g) ?? []).length).toBe(8);
    // the checks come BEFORE the index
    expect(c.indexOf("RAISE EXCEPTION")).toBeLessThan(c.indexOf("CREATE UNIQUE INDEX IF NOT EXISTS missions_one_open_addon_per_file"));
  });
  it("AUDIT (PR #398): an existing object named like the guard is accepted ONLY if it is exactly the guard, before AND after the statement; the comment goes on the proved index only", () => {
    const c = code().replace(/\s+/g, " ");
    const guardBlocks = c.split("DO $$").filter((b) => b.includes("one_open_addon_ref"));
    expect(guardBlocks).toHaveLength(2);
    // the same comparison in both blocks, and it covers every property that makes the index the guard
    const comparison = (b: string) => b.slice(b.indexOf("SELECT e.indrelid"), b.indexOf("DROP TABLE one_open_addon_ref"));
    expect(comparison(guardBlocks[0])).toBe(comparison(guardBlocks[1]));
    for (const part of ["e.indrelid = 'public.missions'::regclass", "e.indisunique", "e.indisvalid", "e.indisready", "e.indislive", "e.indnkeyatts = r.indnkeyatts", "e.indkey::text = r.indkey::text", "e.indclass::text", "e.indcollation::text", "e.indoption::text", "ec.relam = rc.relam", "ec.relpersistence = 'p'", "pg_get_expr(e.indexprs, e.indrelid)", "pg_get_expr(e.indpred, e.indrelid)"]) expect(comparison(guardBlocks[0]), part).toContain(part);
    expect(guardBlocks[0]).toContain("IF v_kind IS DISTINCT FROM 'i' THEN");
    expect(guardBlocks[0]).toContain("IF v_same IS NOT TRUE THEN");
    expect(guardBlocks[0]).toContain("with a different definition");
    // order: preconditions, guard before, the statement, guard after, the comment
    const at = (needle: string) => c.indexOf(needle);
    expect(at("HAVING count(*) > 1")).toBeLessThan(at("one_open_addon_ref (LIKE"));
    expect(at("CREATE TEMP TABLE one_open_addon_ref")).toBeLessThan(at("CREATE UNIQUE INDEX IF NOT EXISTS missions_one_open_addon_per_file"));
    expect(at("CREATE UNIQUE INDEX IF NOT EXISTS missions_one_open_addon_per_file")).toBeLessThan(c.lastIndexOf("CREATE TEMP TABLE one_open_addon_ref"));
    expect(c.lastIndexOf("CREATE TEMP TABLE one_open_addon_ref")).toBeLessThan(at("COMMENT ON INDEX"));
  });
  it("its rollback is written in the file and is one DROP INDEX of that name (a comment on the index)", () => {
    expect(sql()).toContain("Rollback: DROP INDEX public.missions_one_open_addon_per_file;");
  });
  it("it says it is NOT applied, and the same statement is the one the Stage E document proposed (text equality, whitespace aside)", () => {
    expect(sql()).toMatch(/NOT APPLIED/);
    const proposal = readFileSync(path.join(ROOT, "docs", "STAGE-4-CONCURRENCY.md"), "utf8").match(/create unique index if not exists missions_one_open_addon_per_file[\s\S]*?;\n/i)![0];
    const norm = (t: string) => t.replace(/\s+/g, " ").replace(/, /g, ",").replace(/\(\(plan->'addon'->>'of'\)\)/g, "((plan->'addon'->>'of'))").toLowerCase().trim();
    const statement = code().match(/CREATE UNIQUE INDEX IF NOT EXISTS[\s\S]*?;/)![0];
    expect(norm(statement)).toBe(norm(proposal));
  });
});

describe("the verification script and its recorded evidence", () => {
  it("the script exists, is executable, REFUSES to run without DIGR_TEST_PG (exit 2, it reads no other connection setting), and names no production setting", () => {
    const script = path.join(ROOT, "scripts", "verify", "verify-one-open-addon-index.sh");
    expect(existsSync(script)).toBe(true);
    const r = spawnSync("bash", [script], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NODE_ENV: "test" }, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stdout).toMatch(/set DIGR_TEST_PG/);
    const text = readFileSync(script, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(text).not.toMatch(/DATABASE_URL|SUPABASE_|\.env|service_role_key|POSTGRES_URL/i);
    expect(execFileSync("bash", ["-n", script], { encoding: "utf8" })).toBe("");
  });
  it("the recorded transcript is complete: 51 checks, none failed, and it covers the refusals, the allowances, the preconditions, the race, the lock, the rollback and the pre-checks", () => {
    const t = readFileSync(path.join(ROOT, "docs", "STAGE-4-ONE-OPEN-ADDON-INDEX-VERIFICATION.txt"), "utf8");
    expect(t).toMatch(/=== 51 passed, 0 failed/);
    expect(t).not.toMatch(/^FAIL/m);
    for (const needle of ["the migration raises", "existing violators", "a SECOND open add-on of the same file is refused", "REOPENING an ended row", "exactly ONE open add-on row", "CONCURRENTLY cannot run inside a transaction block", "rollback is one DROP INDEX", "check 1 (rows that would violate the index)", "200,000 rows"]) expect(t).toContain(needle);
  });
  it("the error messages used by the classification tests are the ones in the transcript", () => {
    const t = readFileSync(path.join(ROOT, "docs", "STAGE-4-ONE-OPEN-ADDON-INDEX-VERIFICATION.txt"), "utf8");
    expect(t).toContain('duplicate key value violates unique constraint "missions_one_open_addon_per_file"');
    expect(t).toContain("engine order when ONE insert violates BOTH (same id AND the file is open): UNIQUE missions_pkey");
    expect(classifyInsertError({ code: "23505", message: 'duplicate key value violates unique constraint "missions_pkey"' }).by).toBe("same_id");
  });
});

describe("the MODEL of the index (tests/helpers/scheduledWorld.ts) behaves as the REAL PostgreSQL did (the cases of the transcript)", () => {
  const MISSION = "msn_5851abc92a1e6645a9cd";
  const ME = "u-1";
  const base = (id: string, status: string, of = MISSION, extra: Record<string, unknown> = {}): Row => ({ ...addonRowOf({ status, kind: "review", base: 1, of }), id, request_text: "request text", job_id: null, approved_at: null, ...extra });
  const insert = (rows: Row[], row: Row) => solo({ objects: {}, uniqueOpenIndex: true, seed: rows }, async (c) => (await c.from("missions").insert(row)).error).then((r) => r.value as { code: string; message: string } | null);
  const by = (e: { code: string; message: string } | null) => (e ? (classifyInsertError(e).by ?? "other") : "ok");

  it("a second open add-on of a file is refused as «other_open»; a started status holds the slot too", async () => {
    expect(by(await insert([base("msn_r1aaaaaa", "queued")], base("msn_r2aaaaaa", "plan_ready")))).toBe("other_open");
    for (const s of ["approved", "executing", "needs_input", "planning"]) expect(by(await insert([base("msn_r1aaaaaa", "queued")], base(`msn_h${s.slice(0, 3)}aaaaaa`, s))), s).toBe("other_open");
  });
  it("a different file is independent; an ended row never holds the slot; the same id is the primary key's", async () => {
    expect(by(await insert([base("msn_r1aaaaaa", "queued")], base("msn_r3aaaaaa", "queued", "msn_fileB")))).toBe("ok");
    for (const s of ["completed", "failed", "unserved", "cancelled"]) expect(by(await insert([base("msn_r1aaaaaa", "queued")], base(`msn_e${s.slice(0, 3)}aaaaaa`, s))), s).toBe("ok");
    expect(by(await insert([base("msn_r1aaaaaa", "queued")], base("msn_r1aaaaaa", "completed", "msn_fileC")))).toBe("same_id");
  });
  it("the real engine reported the PRIMARY KEY when one insert violated both (same id AND the file open); the model does too", async () => {
    expect(by(await insert([base("msn_r1aaaaaa", "queued")], base("msn_r1aaaaaa", "queued")))).toBe("same_id");
  });
  it("after the open row ends a new open add-on of the file is allowed; REOPENING an ended row while another is open is refused; open-to-open updates are never refused", async () => {
    const run = (fn: (c: any) => Promise<unknown>, seed: Row[]) => solo({ objects: {}, uniqueOpenIndex: true, seed }, fn).then((r) => r.value as { error: { message: string } | null });
    const ended = base("msn_r1aaaaaa", "cancelled"); const open = base("msn_r4aaaaaa", "queued");
    const reopen = await run(async (c) => c.from("missions").update({ status: "queued" }).eq("id", "msn_r1aaaaaa"), [ended, open]);
    expect(reopen.error?.message ?? "").toContain("missions_one_open_addon_per_file");
    const step = await run(async (c) => c.from("missions").update({ status: "approved" }).eq("id", "msn_r4aaaaaa"), [ended, open]);
    expect(step.error).toBeNull();
    const exec = await run(async (c) => c.from("missions").update({ status: "executing" }).eq("id", "msn_r4aaaaaa"), [ended, base("msn_r4aaaaaa", "approved")]);
    expect(exec.error).toBeNull();
  });
  it("ordinary research missions (no add-on key) and rows with no valid add-on key are unlimited, as in the real engine", async () => {
    const ordinary = (id: string): Row => ({ id, user_id: ME, request_text: "request text", status: "queued", plan: { stages: [] }, job_id: null, approved_at: null });
    expect(by(await insert([ordinary("msn_ord00001"), ordinary("msn_ord00002")], ordinary("msn_ord00003")))).toBe("ok");
    const noKey = (id: string, plan: unknown): Row => ({ id, user_id: ME, request_text: "request text", status: "queued", plan, job_id: null, approved_at: null });
    for (const plan of [{ addon: null }, { addon: "text" }, { addon: [] }, { addon: {} }, { addon: { of: null } }]) expect(by(await insert([noKey("msn_mal00001", plan)], noKey("msn_mal00002", plan))), JSON.stringify(plan)).toBe("ok");
  });
});
