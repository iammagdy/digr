-- DT-20261213-trial-points PR-F (D-0626, O-TRIAL-PR-F): the 300 signup gift for NEW accounts only.
-- An account created before settings_private.signup_bonus_from gets {granted:false, reason:'old_account'} from every
-- source except the backfill: no claim, no ledger row, no event (so no alert and no sweep retry). Giving old accounts the
-- gift stays a separate decision (D-0627) and runs only through signup_bonus_backfill, unchanged here.
-- Byte copies of the live bodies (20261213110000_trial_caps.sql section 15 grant; 20261213100000_signup_bonus.sql
-- section 7 sweep) plus exactly one block each. No table, constraint, data or other function changes.
-- Applied by the CTO on prod after a snapshot, BEFORE the merge order (a merge applies migrations); rollback = handoff
-- rollback.sql (the two live bodies verbatim).
CREATE OR REPLACE FUNCTION public.grant_signup_bonus_atomic(p_user_id uuid, p_source text)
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
  IF p_source IS NULL OR p_source NOT IN ('trigger', 'verify', 'dashboard', 'sweep', 'backfill') THEN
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
    IF p_source <> 'backfill' THEN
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
      IF v_used >= v_cap THEN
        PERFORM public.signup_bonus_log(p_user_id, 'daily_cap', p_source, NULL);
        RETURN jsonb_build_object('granted', false, 'reason', 'daily_cap');
      END IF;
    END IF;

    INSERT INTO public.credit_ledger (id, user_id, delta, type, note)
    VALUES (v_ledger_id, p_user_id, v_points, 'grant', 'نقاط التجربة المجانية');
    INSERT INTO public.credit_ledger_kinds (ledger_id, kind, actor_id) VALUES (v_ledger_id, 'signup_bonus', NULL);
    INSERT INTO public.signup_bonus_claims (email_key, email_domain, user_id, ledger_id, granted, source)
    VALUES (v_key, v_domain, p_user_id, v_ledger_id, true, p_source);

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

    RETURN jsonb_build_object('granted', true, 'points', v_points);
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

CREATE OR REPLACE FUNCTION public.signup_bonus_sweep(p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_from timestamptz;
  v_enabled boolean;
  v_uid uuid;
  v_res jsonb;
  v_tried integer := 0;
  v_granted integer := 0;
  v_skipped integer := 0;
BEGIN
  SELECT (value #>> '{}')::boolean INTO v_enabled FROM public.settings_private WHERE key = 'signup_bonus_enabled';
  IF v_enabled IS NOT TRUE THEN
    RETURN jsonb_build_object('tried', 0, 'granted', 0, 'skipped', 0, 'disabled', true);
  END IF;
  SELECT (value #>> '{}')::timestamptz INTO v_from FROM public.settings_private WHERE key = 'signup_bonus_from';

  FOR v_uid IN
    SELECT u.id FROM auth.users u
    WHERE u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND split_part(lower(btrim(coalesce(u.email, ''))), '@', 2) NOT IN ('', 'diger.tech')
      AND NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'signup_' || u.id::text)
      AND NOT EXISTS (SELECT 1 FROM public.signup_bonus_claims c WHERE c.user_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM public.disposable_email_domains d
                      WHERE d.domain = split_part(lower(btrim(u.email)), '@', 2))
      AND NOT EXISTS (SELECT 1 FROM public.signup_bonus_events e WHERE e.user_id = u.id AND e.reason = 'email_key_used')
      -- D-0626 (PR-F): only accounts created on or after the start date; an old account is never a candidate (no start: none).
      AND u.created_at >= v_from
      AND (
        EXISTS (SELECT 1 FROM public.signup_bonus_events e
                WHERE e.user_id = u.id AND e.reason IN ('grant_error', 'daily_cap', 'disabled'))
        OR (v_from IS NOT NULL AND u.email_confirmed_at >= v_from)
      )
    ORDER BY u.email_confirmed_at, u.id
    LIMIT greatest(coalesce(p_limit, 200), 0)
  LOOP
    IF NOT public.signup_bonus_try_locks(v_uid) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_tried := v_tried + 1;
    v_res := public.grant_signup_bonus_atomic(v_uid, 'sweep');
    IF (v_res ->> 'granted')::boolean THEN
      v_granted := v_granted + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('tried', v_tried, 'granted', v_granted, 'skipped', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_sweep(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_bonus_sweep(integer) TO service_role;
