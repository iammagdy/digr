-- DT-20261214-welcome-grant-admin W2a (PLAN-W-v1 §1-§5 + PLAN-W-v2 P1-1(b), P1-2, P2-1, P2-8, P2-9): the admin welcome
-- grant and the manual add, on ONE grant engine.
-- - public.signup_bonus_grant_core = byte copy of the merged PR-F grant_signup_bonus_atomic body
--   (20261214120000_signup_bonus_new_accounts_only.sql) plus exactly six marked blocks (-- W2a B1 … B6).
-- - grant_signup_bonus_atomic keeps its signature and privileges, refuses 'admin' and returns PR-F's exact jsonb.
-- - Admin entry points check the admin role in SQL first (P2-1); audit + outbox rows are written in the SAME transaction
--   as the grant, with no exception handler around them.
-- - Fully idempotent (the mutant harness and the apply-twice probe re-apply this file over itself).
-- - E-mail sending is NOT here (W4a). grant_emails_mode ships as 'test_only' with an EMPTY allow-list.
-- Applied by the CTO on prod after a snapshot, before the merge (same as PR-F). Rollback = handoff rollback.sql.

-- §1 Tables. RLS on, no policies; writes only through the SECURITY DEFINER functions below.
CREATE TABLE IF NOT EXISTS public.admin_grant_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id text NOT NULL UNIQUE CHECK (request_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  action text NOT NULL CHECK (action IN ('welcome_grant', 'manual_add', 'email_resend')),
  admin_id uuid NOT NULL,
  user_id uuid NOT NULL,
  points numeric,
  reason_code text NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 200),
  override_cap boolean NOT NULL DEFAULT false,
  override_reason text,
  ack_warnings text[] NOT NULL DEFAULT '{}',
  list_hash text CHECK (list_hash IS NULL OR list_hash ~ '^[0-9a-f]{64}$'),
  ledger_id text,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_grant_audit_override_reason CHECK (
    NOT override_cap OR (action = 'welcome_grant' AND length(btrim(coalesce(override_reason, ''))) BETWEEN 3 AND 200))
);
CREATE INDEX IF NOT EXISTS admin_grant_audit_user ON public.admin_grant_audit (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.block_admin_grant_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'admin_grant_audit is append-only. UPDATE, DELETE and TRUNCATE operations are forbidden.';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_admin_grant_audit_mutation ON public.admin_grant_audit;
CREATE TRIGGER trg_block_admin_grant_audit_mutation
BEFORE UPDATE OR DELETE ON public.admin_grant_audit
FOR EACH ROW EXECUTE FUNCTION public.block_admin_grant_audit_mutation();
DROP TRIGGER IF EXISTS trg_block_admin_grant_audit_truncate ON public.admin_grant_audit;
CREATE TRIGGER trg_block_admin_grant_audit_truncate
BEFORE TRUNCATE ON public.admin_grant_audit
FOR EACH STATEMENT EXECUTE FUNCTION public.block_admin_grant_audit_mutation();
ALTER TABLE public.admin_grant_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_grant_audit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.admin_grant_audit TO service_role;

-- D-0629: written by the CTO via SQL only.
CREATE TABLE IF NOT EXISTS public.signup_bonus_exclusions (
  user_id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('excluded', 'test')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.signup_bonus_exclusions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.signup_bonus_exclusions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.signup_bonus_exclusions TO service_role;

CREATE TABLE IF NOT EXISTS public.grant_email_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_ref text NOT NULL UNIQUE CHECK (grant_ref ~ '^(signup_[0-9a-f-]{36}|adm_[A-Za-z0-9_-]{8,64})$'),
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('welcome_gift', 'personal')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'held_test_only', 'skipped', 'failed')),
  status_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
  last_resend_at timestamptz,
  provider_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS grant_email_outbox_open ON public.grant_email_outbox (id) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS grant_email_outbox_user ON public.grant_email_outbox (user_id);
-- PLAN-W-v2 P1-1(b): never two gift e-mails for one user.
CREATE UNIQUE INDEX IF NOT EXISTS grant_email_outbox_one_welcome_gift ON public.grant_email_outbox (user_id) WHERE kind = 'welcome_gift';

-- A queue row is never removed; its status is its history.
CREATE OR REPLACE FUNCTION public.block_grant_email_outbox_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'grant_email_outbox rows are never removed. DELETE and TRUNCATE operations are forbidden.';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_grant_email_outbox_delete ON public.grant_email_outbox;
CREATE TRIGGER trg_block_grant_email_outbox_delete
BEFORE DELETE ON public.grant_email_outbox
FOR EACH ROW EXECUTE FUNCTION public.block_grant_email_outbox_delete();
DROP TRIGGER IF EXISTS trg_block_grant_email_outbox_truncate ON public.grant_email_outbox;
CREATE TRIGGER trg_block_grant_email_outbox_truncate
BEFORE TRUNCATE ON public.grant_email_outbox
FOR EACH STATEMENT EXECUTE FUNCTION public.block_grant_email_outbox_delete();
ALTER TABLE public.grant_email_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.grant_email_outbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.grant_email_outbox TO service_role;

REVOKE ALL ON FUNCTION public.block_admin_grant_audit_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.block_grant_email_outbox_delete() FROM PUBLIC, anon, authenticated, service_role;

-- The allow-list holds lower-case test addresses. Only the CTO edits it via SQL. No API ever returns it.
INSERT INTO public.settings_private (key, value) VALUES
  ('grant_emails_mode', to_jsonb('test_only'::text)),
  ('grant_emails_test_allowlist', '[]'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- §2 The one grant engine. EXECUTE revoked from every role, service_role included.
CREATE OR REPLACE FUNCTION public.signup_bonus_grant_core(p_user_id uuid, p_source text, p_override_cap boolean, p_actor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email text;
  v_confirmed timestamptz;
  v_banned timestamptz;
  v_enabled boolean;
  v_mode text;
  v_points numeric;
  v_cap integer;
  v_key text;
  v_domain text;
  v_ledger_id text;
  v_used integer;
BEGIN
  -- W2a B1: 'admin' is a source; an actor goes with 'admin' only; the cap override with 'admin' only.
  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill', 'admin')
     OR (p_source = 'admin') <> (p_actor_id IS NOT NULL)
     OR (coalesce(p_override_cap, false) AND p_source <> 'admin') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');
  END IF;

  -- Everything after the source check runs inside the handler (P1-3): a malformed setting or any database error
  -- leaves a grant_error event (SQLSTATE in detail), which is alerted and retried by the sweep.
  BEGIN
    -- Step 1-2: the auth row only (never metadata).
    SELECT u.email, u.email_confirmed_at, u.banned_until INTO v_email, v_confirmed, v_banned FROM auth.users u WHERE u.id = p_user_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'no_user');
    END IF;
    IF v_confirmed IS NULL THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'unconfirmed');
    END IF;
    -- A suspended account never receives points (CTO addendum to O-TRIAL-FIX1). No event: nothing to alert; the sweep
    -- skips it while banned and picks it up again once reactivated.
    IF v_banned IS NOT NULL AND v_banned > now() THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'suspended');
    END IF;

    -- D-0626 (PR-F) new accounts only: an account created before signup_bonus_from never gets the gift from the trigger,
    -- verify, the dashboard or the sweep. No claim, no ledger row, no event: nothing to alert and nothing for the sweep to
    -- retry. Only the backfill (a separate Megz decision) may grant an old account. No start date: fail closed + alert.
    -- W2a B2: the admin grant skips the age block (old accounts by design, PLAN-v1 W2).
    IF p_source NOT IN ('backfill', 'admin') THEN
      IF NOT EXISTS (SELECT 1 FROM public.settings_private s WHERE s.key = 'signup_bonus_from' AND s.value #>> '{}' IS NOT NULL) THEN
        PERFORM public.signup_bonus_log(p_user_id, 'grant_error', p_source, 'no_start_date');
        RETURN jsonb_build_object('granted', false, 'reason', 'grant_error');
      END IF;
      IF NOT coalesce((SELECT u.created_at >= (SELECT (s.value #>> '{}')::timestamptz FROM public.settings_private s
                                               WHERE s.key = 'signup_bonus_from')
                       FROM auth.users u WHERE u.id = p_user_id), false) THEN
        RETURN jsonb_build_object('granted', false, 'reason', 'old_account');
      END IF;
    END IF;

    -- Step 3: settings.
    SELECT (value #>> '{}')::boolean INTO v_enabled FROM public.settings_private WHERE key = 'signup_bonus_enabled';
    SELECT (value #>> '{}')::numeric INTO v_points FROM public.settings_private WHERE key = 'signup_bonus_points';
    SELECT (value #>> '{}')::integer INTO v_cap FROM public.settings_private WHERE key = 'signup_bonus_daily_cap';
    SELECT value ->> 'mode' INTO v_mode FROM public.settings_private WHERE key = 'trial_limits';
    IF v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce' THEN
      -- CR-G2-A-r3 D-2: a backfill call never leaves a 'disabled' event (the sweep would grant it later); the switch
      -- flipped OFF during a real backfill run must not pre-select the rest of the batch.
      IF p_source <> 'backfill' THEN PERFORM public.signup_bonus_log(p_user_id, 'disabled', p_source, NULL); END IF;
      RETURN jsonb_build_object('granted', false, 'reason', 'disabled');
    END IF;
    IF v_points IS NULL OR v_points <= 0 OR v_points <> trunc(v_points) THEN
      RAISE EXCEPTION 'signup_bonus_points must be a positive integer' USING ERRCODE = '22023';
    END IF;
    v_cap := coalesce(v_cap, 10);

    v_ledger_id := 'signup_' || p_user_id::text;
    v_email := lower(btrim(coalesce(v_email, '')));
    v_domain := split_part(v_email, '@', 2);

    -- (1) per-user lock, then replay and the paid check (v2.1 A2).
    PERFORM pg_advisory_xact_lock(hashtextextended('signup_' || p_user_id::text, 0));

    IF EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = v_ledger_id) THEN
      RETURN jsonb_build_object('granted', false, 'already', true);
    END IF;
    IF EXISTS (SELECT 1 FROM public.signup_bonus_claims WHERE user_id = p_user_id) THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed');
    END IF;

    -- Step 4: address checks on auth.users.email only.
    IF v_email ~* '^guest_[0-9a-f]{32}@diger\.tech$' OR v_domain = 'diger.tech' OR v_domain = '' THEN
      PERFORM public.signup_bonus_log(p_user_id, 'guest_or_internal', p_source, NULL);
      RETURN jsonb_build_object('granted', false, 'reason', 'guest_or_internal');
    END IF;

    v_key := encode(sha256(convert_to(public.signup_email_key(v_email), 'UTF8')), 'hex');

    -- Paying account (any source, any age): one claim granted=false, never a grant.
    IF EXISTS (SELECT 1 FROM public.topups WHERE user_id = p_user_id AND status = 'approved')
       OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE user_id = p_user_id AND type = 'topup') THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('signup_key:' || v_key, 0));
      INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)
      VALUES (v_key, v_domain, p_user_id, NULL, false, p_source)
      ON CONFLICT (email_key) DO NOTHING;
      PERFORM public.signup_bonus_log(p_user_id, 'paid_account', p_source, NULL);
      RETURN jsonb_build_object('granted', false, 'reason', 'paid_account');
    END IF;

    IF EXISTS (SELECT 1 FROM public.disposable_email_domains WHERE domain = v_domain) THEN
      PERFORM public.signup_bonus_log(p_user_id, 'disposable_domain', p_source, NULL);
      RETURN jsonb_build_object('granted', false, 'reason', 'disposable_domain');
    END IF;

    -- (2) e-mail key lock: one grant per real address, forever (the claim outlives the account).
    PERFORM pg_advisory_xact_lock(hashtextextended('signup_key:' || v_key, 0));
    IF EXISTS (SELECT 1 FROM public.signup_bonus_claims WHERE email_key = v_key) THEN
      PERFORM public.signup_bonus_log(p_user_id, 'email_key_used', p_source, NULL);
      RETURN jsonb_build_object('granted', false, 'reason', 'email_key_used');
    END IF;

    -- (3) daily lock held to commit, THEN the count (v2.1 A1). Backfill is neither capped nor counted.
    IF p_source <> 'backfill' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('signup_bonus_daily', 0));
      SELECT count(*) INTO v_used FROM public.signup_bonus_claims
      WHERE granted AND source <> 'backfill'
        AND created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc');
      -- W2a B3: only an admin grant with the override passes a full day; it still counts (the count above is unchanged).
      IF v_used >= v_cap AND NOT (p_source = 'admin' AND p_override_cap IS TRUE) THEN
        PERFORM public.signup_bonus_log(p_user_id, 'daily_cap', p_source, NULL);
        RETURN jsonb_build_object('granted', false, 'reason', 'daily_cap');
      END IF;
    END IF;

    INSERT INTO public.credit_ledger (id, user_id, delta, type, note)
    VALUES (v_ledger_id, p_user_id, v_points, 'grant', 'نقاط التجربة المجانية');
    INSERT INTO public.credit_ledger_kinds (ledger_id, kind, actor_id) VALUES (v_ledger_id, 'signup_bonus', p_actor_id); -- W2a B4
    INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)
    VALUES (v_key, v_domain, p_user_id, v_ledger_id, true, p_source);
    -- W2a B5: the auto gift queues «هدية ترحيب ليك» in the same transaction (the admin wrapper queues its own e-mail).
    IF p_source IN ('trigger', 'verify', 'dashboard', 'sweep') THEN
      INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v_ledger_id, p_user_id, 'welcome_gift');
    END IF;

    -- (4) Early warning (D-0609): today's counted grants reached half the cap → ONE daily_cap_warn per UTC day, whoever
    -- triggers it. Still under the daily lock (3), so two grants crossing the threshold at once write one row.
    IF p_source <> 'backfill' AND v_used + 1 >= ceil(v_cap / 2.0) THEN
      INSERT INTO public.signup_bonus_events (user_id, reason, source, detail)
      SELECT p_user_id, 'daily_cap_warn', p_source, (v_used + 1)::text || '/' || v_cap::text
      WHERE NOT EXISTS (
        SELECT 1 FROM public.signup_bonus_events e
        WHERE e.reason = 'daily_cap_warn'
          AND e.created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')
      );
    END IF;

    -- W2a B6: the wrappers need the ledger id and whether the override was used.
    RETURN jsonb_build_object('granted', true, 'points', v_points, 'ledger_id', v_ledger_id,
                              'over_cap', p_source <> 'backfill' AND v_used >= v_cap);
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.signup_bonus_events (user_id, reason, source, detail)
      VALUES (p_user_id, 'grant_error', p_source, SQLSTATE);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN jsonb_build_object('granted', false, 'reason', 'grant_error');
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.signup_bonus_grant_core(uuid, text, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- §3 The public auto path: same signature, same privileges, PR-F's exact result (no ledger_id / over_cap keys).
CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic(p_user_id uuid, p_source text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_source');
  END IF;
  RETURN public.signup_bonus_grant_core(p_user_id, p_source, false, NULL) - 'ledger_id' - 'over_cap';
END;
$$;
REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;

-- §4 The admin welcome grant (single now; the W3a bulk calls the same internal function).
CREATE OR REPLACE FUNCTION public.admin_welcome_grant_internal(
  p_admin_id uuid,
  p_user_id uuid,
  p_reason_code text,
  p_note text,
  p_request_id text,
  p_override_cap boolean,
  p_override_reason text,
  p_ack_warnings text[],
  p_list_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_note text;
  v_audit public.admin_grant_audit%ROWTYPE;
  v_kind text;
  v jsonb;
  v_over boolean;
BEGIN
  -- 1. Admin first (PLAN-W-v2 P2-1): nothing is locked, read or replayed for a non-admin.
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'not_admin');
  END IF;
  -- 2. Request id.
  IF p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_request_id');
  END IF;
  -- 3. Reason, note, list hash.
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'no_user');
  END IF;
  IF p_reason_code IS NULL OR p_reason_code NOT IN ('eligible_old_account', 'signup_glitch', 'admin_exception', 'other') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_reason');
  END IF;
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  IF length(v_note) > 200 OR (p_reason_code = 'other' AND coalesce(length(v_note), 0) < 3) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_note');
  END IF;
  IF p_list_hash IS NOT NULL AND p_list_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'bad_list_hash');
  END IF;
  -- 4. Override reason.
  IF coalesce(p_override_cap, false) AND coalesce(length(btrim(p_override_reason)), 0) NOT BETWEEN 3 AND 200 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'override_reason_required');
  END IF;
  -- 5. One request id = one action, across every admin money function.
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_req:' || p_request_id, 0));
  -- 6. Replay.
  SELECT * INTO v_audit FROM public.admin_grant_audit WHERE request_id = p_request_id;
  IF FOUND THEN
    IF v_audit.action = 'welcome_grant' AND v_audit.user_id = p_user_id AND v_audit.admin_id = p_admin_id THEN
      RETURN v_audit.result || jsonb_build_object('replay', true);
    END IF;
    RETURN jsonb_build_object('granted', false, 'reason', 'request_id_conflict');
  END IF;
  -- 7. Exclusions (D-0629): an explicit acknowledgement is needed; nothing is written without it.
  SELECT e.kind INTO v_kind FROM public.signup_bonus_exclusions e WHERE e.user_id = p_user_id;
  IF v_kind IS NOT NULL AND NOT (v_kind = ANY (coalesce(p_ack_warnings, '{}'::text[]))) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'needs_ack', 'warning', v_kind);
  END IF;
  -- 8. The engine.
  v := public.signup_bonus_grant_core(p_user_id, 'admin', coalesce(p_override_cap, false), p_admin_id);
  -- 9. Refusal: no audit row, no outbox row; the request id stays reusable.
  IF (v ->> 'granted') IS DISTINCT FROM 'true' THEN
    IF v ? 'already' THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'already_granted');
    END IF;
    RETURN v;
  END IF;
  v_over := coalesce((v ->> 'over_cap')::boolean, false);
  -- 10-11. Same transaction, no handler: a failure here rolls back the ledger, kinds and claim rows too.
  INSERT INTO public.admin_grant_audit (request_id, action, admin_id, user_id, points, reason_code, note, override_cap,
                                        override_reason, ack_warnings, list_hash, ledger_id, result)
  VALUES (p_request_id, 'welcome_grant', p_admin_id, p_user_id, (v ->> 'points')::numeric, p_reason_code, v_note, v_over,
          CASE WHEN v_over THEN btrim(p_override_reason) END, coalesce(p_ack_warnings, '{}'::text[]), p_list_hash,
          v ->> 'ledger_id', v);
  INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');
  -- 12.
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_welcome_grant_internal(uuid, uuid, text, text, text, boolean, text, text[], text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_grant_signup_bonus(
  p_admin_id uuid,
  p_user_id uuid,
  p_reason_code text,
  p_note text,
  p_request_id text,
  p_override_cap boolean,
  p_override_reason text,
  p_ack_warnings text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN public.admin_welcome_grant_internal(p_admin_id, p_user_id, p_reason_code, p_note, p_request_id,
                                             p_override_cap, p_override_reason, p_ack_warnings, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_grant_signup_bonus(uuid, uuid, text, text, text, boolean, text, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_grant_signup_bonus(uuid, uuid, text, text, text, boolean, text, text[]) TO service_role;

-- §5 Manual add (R4): reuses admin_grant_credit_atomic, the only manual ledger writer. Writes no claim (the cap is untouched).
CREATE OR REPLACE FUNCTION public.admin_manual_add_atomic(
  p_admin_id uuid,
  p_user_id uuid,
  p_points numeric,
  p_reason_code text,
  p_note text,
  p_request_id text,
  p_typed_points numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_audit public.admin_grant_audit%ROWTYPE;
  v jsonb;
BEGIN
  -- Admin first (PLAN-W-v2 P2-1).
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_admin');
  END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_request_id');
  END IF;
  IF p_reason_code IS NULL OR p_reason_code NOT IN ('order_compensation', 'special_welcome_gift', 'balance_adjustment', 'other') THEN
    RETURN jsonb_build_object('success', false, 'error', 'bad_reason');
  END IF;
  -- Above 1000 points the typed number must match (exactly 1000 needs none).
  IF p_points > 1000 AND p_typed_points IS DISTINCT FROM p_points THEN
    RETURN jsonb_build_object('success', false, 'error', 'typed_mismatch');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_req:' || p_request_id, 0));
  SELECT * INTO v_audit FROM public.admin_grant_audit WHERE request_id = p_request_id;
  IF FOUND THEN
    IF v_audit.action = 'manual_add' AND v_audit.user_id = p_user_id AND v_audit.admin_id = p_admin_id
       AND v_audit.points = p_points THEN
      RETURN v_audit.result || jsonb_build_object('replay', true);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'request_id_conflict');
  END IF;
  v := public.admin_grant_credit_atomic(p_admin_id, p_user_id, p_points, p_note, p_request_id);
  IF (v ->> 'success') IS DISTINCT FROM 'true' THEN
    RETURN v;
  END IF;
  -- That ledger row was made earlier by the old credit route with this id, without our audit: write nothing.
  IF (v ->> 'already_granted')::boolean THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_id_conflict');
  END IF;
  INSERT INTO public.admin_grant_audit (request_id, action, admin_id, user_id, points, reason_code, note, override_cap,
                                        override_reason, ack_warnings, list_hash, ledger_id, result)
  VALUES (p_request_id, 'manual_add', p_admin_id, p_user_id, p_points, p_reason_code, btrim(p_note), false,
          NULL, '{}'::text[], NULL, v ->> 'ledger_id', v);
  INSERT INTO public.grant_email_outbox (grant_ref, user_id, kind) VALUES (v ->> 'ledger_id', p_user_id, 'personal');
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_manual_add_atomic(uuid, uuid, numeric, text, text, text, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manual_add_atomic(uuid, uuid, numeric, text, text, text, numeric) TO service_role;
