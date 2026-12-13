-- DT-20261213-trial-points PR-A1: one free trial grant per confirmed real e-mail (GRANT-PROTECTION items 1-4, 8).
-- Not applied by the author: CTO applies after merge. The grant stays OFF (signup_bonus_enabled = false) until
-- the trial caps run in enforce mode (PLAN v2.1 «Capacity»; PR-B adds the enforce check to the grant).
--
-- Lock order (PLAN v2.1 L0), the same in every function here:
--   (1) per user  hashtextextended('signup_' || uid, 0)
--   (2) e-mail    hashtextextended('signup_key:' || email_key, 0)
--   (3) daily     hashtextextended('signup_bonus_daily', 0)
-- approve_topup_atomic takes only (1), after its own topup row lock (20261213100100); nothing here locks a topup
-- row, so there is no cycle.

-- 1. Settings (read by SQL only; nothing comes from a request).
INSERT INTO public.settings_private (key, value) VALUES
  ('signup_bonus_enabled', 'false'::jsonb),
  ('signup_bonus_points', '300'::jsonb),
  ('signup_bonus_daily_cap', '10'::jsonb),
  ('signup_bonus_from', to_jsonb(now()))
ON CONFLICT (key) DO NOTHING;

-- 2. Typed credit kind: side-table constraint swap (the ledger itself is not altered).
DO $$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.credit_ledger_kinds'::regclass AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE public.credit_ledger_kinds DROP CONSTRAINT %I', v_name);
  END LOOP;
END;
$$;
ALTER TABLE public.credit_ledger_kinds
  ADD CONSTRAINT credit_ledger_kinds_kind_check
  CHECK (kind IN ('topup_instapay', 'promo_code', 'admin_grant', 'signup_bonus'));

-- 3. Tables. RLS on, no policies, service_role only.
CREATE TABLE IF NOT EXISTS public.signup_bonus_claims (
  email_key text PRIMARY KEY,               -- sha256 hex of public.signup_email_key(email); no address stored
  email_domain text NOT NULL,               -- domain only, for monitoring
  user_id uuid NOT NULL UNIQUE,             -- NO foreign key: deleting the account never deletes the claim
  ledger_id text,                           -- 'signup_<uid>' when granted, null when refused (paid_account)
  granted boolean NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_signup_bonus_claims_day ON public.signup_bonus_claims (created_at) WHERE granted;

CREATE TABLE IF NOT EXISTS public.signup_bonus_events (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN (
    'grant_error', 'daily_cap', 'daily_cap_warn', 'disabled', 'guest_or_internal', 'disposable_domain', 'email_key_used',
    'paid_account'
  )),
  source text NOT NULL,
  detail text,                              -- SQLSTATE for grant_error, '<grants>/<cap>' for daily_cap_warn; never an address or a name
  created_at timestamptz NOT NULL DEFAULT now(),
  alerted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_signup_bonus_events_user ON public.signup_bonus_events (user_id, reason, created_at);
CREATE INDEX IF NOT EXISTS idx_signup_bonus_events_pending ON public.signup_bonus_events (id) WHERE alerted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_signup_bonus_events_warn ON public.signup_bonus_events (created_at) WHERE reason = 'daily_cap_warn';

CREATE TABLE IF NOT EXISTS public.disposable_email_domains (
  domain text PRIMARY KEY CHECK (domain = lower(btrim(domain)) AND domain <> '')
);
-- Seeded by ops before the grant goes live (pre-enable checklist); no word list in code.

ALTER TABLE public.signup_bonus_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signup_bonus_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.disposable_email_domains ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.signup_bonus_claims FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.signup_bonus_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.disposable_email_domains FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.signup_bonus_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.signup_bonus_claims TO service_role;
GRANT SELECT ON TABLE public.signup_bonus_events TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.disposable_email_domains TO service_role;

-- Claims are append-only (copy of block_credit_kind_mutation).
CREATE OR REPLACE FUNCTION public.block_signup_claim_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'signup_bonus_claims is append-only. UPDATE and DELETE operations are forbidden.';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_signup_claim_mutation ON public.signup_bonus_claims;
CREATE TRIGGER trg_block_signup_claim_mutation
BEFORE UPDATE OR DELETE ON public.signup_bonus_claims
FOR EACH ROW EXECUTE FUNCTION public.block_signup_claim_mutation();

-- Events: the only allowed change is setting alerted_at once.
CREATE OR REPLACE FUNCTION public.block_signup_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.alerted_at IS NULL AND NEW.alerted_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.user_id = OLD.user_id AND NEW.reason = OLD.reason AND NEW.source = OLD.source
     AND NEW.detail IS NOT DISTINCT FROM OLD.detail AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'signup_bonus_events is append-only except alerted_at.';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_signup_event_mutation ON public.signup_bonus_events;
CREATE TRIGGER trg_block_signup_event_mutation
BEFORE UPDATE OR DELETE ON public.signup_bonus_events
FOR EACH ROW EXECUTE FUNCTION public.block_signup_event_mutation();

-- 4. E-mail key: lower + trim; drop a +tag; gmail/googlemail: drop dots and use gmail.com.
CREATE OR REPLACE FUNCTION public.signup_email_key(p_email text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_at int;
  v_local text;
  v_domain text;
BEGIN
  v_at := length(v_email) - strpos(reverse(v_email), '@') + 1;
  IF strpos(v_email, '@') = 0 THEN
    RETURN v_email;
  END IF;
  v_local := substr(v_email, 1, v_at - 1);
  v_domain := substr(v_email, v_at + 1);
  v_local := regexp_replace(v_local, '\+.*$', '');
  IF v_domain IN ('gmail.com', 'googlemail.com') THEN
    v_local := replace(v_local, '.', '');
    v_domain := 'gmail.com';
  END IF;
  RETURN v_local || '@' || v_domain;
END;
$$;

-- One event per user, reason and UTC day (the dashboard retry must not flood the alert e-mail).
CREATE OR REPLACE FUNCTION public.signup_bonus_log(p_user_id uuid, p_reason text, p_source text, p_detail text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  INSERT INTO public.signup_bonus_events (user_id, reason, source, detail)
  SELECT p_user_id, p_reason, p_source, p_detail
  WHERE NOT EXISTS (
    SELECT 1 FROM public.signup_bonus_events e
    WHERE e.user_id = p_user_id AND e.reason = p_reason
      AND e.created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc')
  );
END;
$$;

-- 5. The grant. The only writer of 'signup_<uid>' ledger rows.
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

    -- Step 3: settings.
    SELECT (value #>> '{}')::boolean INTO v_enabled FROM public.settings_private WHERE key = 'signup_bonus_enabled';
    SELECT (value #>> '{}')::numeric INTO v_points FROM public.settings_private WHERE key = 'signup_bonus_points';
    SELECT (value #>> '{}')::integer INTO v_cap FROM public.settings_private WHERE key = 'signup_bonus_daily_cap';
    IF v_enabled IS NOT TRUE THEN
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

-- 6. The real confirmation path: the same transition guard as the welcome trigger (20261013170000), and nothing
--    in here may ever stop the auth.users write.
CREATE OR REPLACE FUNCTION public.signup_bonus_on_confirm()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  BEGIN
    IF NEW.email_confirmed_at IS NULL THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.email_confirmed_at IS NOT NULL THEN
        RETURN NEW;
      END IF;
    END IF;
    PERFORM public.grant_signup_bonus_atomic(NEW.id, 'trigger');
  EXCEPTION WHEN OTHERS THEN
    RETURN NEW;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_email_confirmed_signup_bonus ON auth.users;
CREATE TRIGGER on_email_confirmed_signup_bonus
AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users
FOR EACH ROW
WHEN (NEW.email_confirmed_at IS NOT NULL)
EXECUTE FUNCTION public.signup_bonus_on_confirm();

-- 7a. Bulk callers (sweep, backfill) hold every advisory lock they took until their one transaction commits. So they
--     never WAIT on a user or e-mail key lock: a contended user is skipped and retried next run (P1-2, no 40P01).
CREATE OR REPLACE FUNCTION public.signup_bonus_try_locks(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('signup_' || p_user_id::text, 0)) THEN
    RETURN false;
  END IF;
  SELECT lower(btrim(coalesce(u.email, ''))) INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  RETURN pg_try_advisory_xact_lock(hashtextextended(
    'signup_key:' || encode(sha256(convert_to(public.signup_email_key(coalesce(v_email, '')), 'UTF8')), 'hex'), 0));
END;
$$;

-- 7. Retry net (watchdog cron): confirmed real users with no grant and no claim that either failed before
--    (grant_error / daily_cap / disabled) or confirmed after the start date. Old accounts with no event are A5's.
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

-- 8. Backfill (CTO runs it after merge, bounded by p_limit). Confirmed real users created before the start date
--    with no claim. Paying ones get a granted=false claim, so a delete-and-re-register can never collect later.
CREATE OR REPLACE FUNCTION public.signup_bonus_backfill(p_limit integer, p_dry_run boolean)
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
  v_candidates integer;
  v_paying integer;
  v_granted integer := 0;
  v_paid integer := 0;
  v_other integer := 0;
  v_skipped integer := 0;
BEGIN
  -- CR-G2-A-r2 D-1: a real run checks the kill switch FIRST, like the sweep: while it is not on, nothing is touched
  -- (no event, no claim, no grant), so old users are never pre-selected for the sweep. The dry run stays allowed.
  IF p_dry_run IS FALSE THEN
    SELECT (value #>> '{}')::boolean INTO v_enabled FROM public.settings_private WHERE key = 'signup_bonus_enabled';
    IF v_enabled IS NOT TRUE THEN
      RETURN jsonb_build_object('dry_run', false, 'disabled', true, 'candidates', 0, 'granted', 0);
    END IF;
  END IF;
  SELECT (value #>> '{}')::timestamptz INTO v_from FROM public.settings_private WHERE key = 'signup_bonus_from';
  IF v_from IS NULL THEN
    RETURN jsonb_build_object('error', 'no_start_date');
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.signup_backfill_ids (id uuid PRIMARY KEY, paying boolean) ON COMMIT DROP;
  TRUNCATE pg_temp.signup_backfill_ids;
  INSERT INTO pg_temp.signup_backfill_ids (id, paying)
  SELECT u.id,
         EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = u.id AND t.status = 'approved')
         OR EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = u.id AND l.type = 'topup')
  FROM auth.users u
  WHERE u.email_confirmed_at IS NOT NULL
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND u.created_at < v_from
    AND split_part(lower(btrim(coalesce(u.email, ''))), '@', 2) NOT IN ('', 'diger.tech')
    AND NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'signup_' || u.id::text)
    AND NOT EXISTS (SELECT 1 FROM public.signup_bonus_claims c WHERE c.user_id = u.id)
  ORDER BY u.created_at, u.id
  LIMIT greatest(coalesce(p_limit, 0), 0);

  SELECT count(*), count(*) FILTER (WHERE paying) INTO v_candidates, v_paying FROM pg_temp.signup_backfill_ids;
  IF p_dry_run IS NOT FALSE THEN
    RETURN jsonb_build_object('dry_run', true, 'candidates', v_candidates, 'paying', v_paying,
                              'free', v_candidates - v_paying);
  END IF;

  FOR v_uid IN SELECT id FROM pg_temp.signup_backfill_ids ORDER BY id LOOP
    IF NOT public.signup_bonus_try_locks(v_uid) THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_res := public.grant_signup_bonus_atomic(v_uid, 'backfill');
    IF (v_res ->> 'granted')::boolean THEN
      v_granted := v_granted + 1;
    ELSIF v_res ->> 'reason' = 'paid_account' THEN
      v_paid := v_paid + 1;
    ELSE
      v_other := v_other + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('dry_run', false, 'candidates', v_candidates, 'granted', v_granted,
                            'paid_account', v_paid, 'other', v_other, 'skipped', v_skipped);
END;
$$;

-- 9. The alert flusher marks what it e-mailed (the only allowed event update).
CREATE OR REPLACE FUNCTION public.signup_bonus_mark_alerted(p_ids bigint[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.signup_bonus_events SET alerted_at = now()
  WHERE id = ANY (coalesce(p_ids, '{}'::bigint[])) AND alerted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.signup_email_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_email_key(text) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_log(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_on_confirm() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.signup_bonus_try_locks(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.signup_bonus_sweep(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_bonus_sweep(integer) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_backfill(integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_bonus_backfill(integer, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_mark_alerted(bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_bonus_mark_alerted(bigint[]) TO service_role;
