-- DT-20261214-welcome-grant-admin W3a (PLAN-W-v1 §W3a + PLAN-W-v2 P2-6, P2-7, P2-10, P2-11): the bulk welcome grant for OLD accounts.
-- - A preview lists the eligible accounts (max 50) and stores the list hash for 10 minutes. It never grants.
-- - Only the CTO, as postgres and after Megz confirms, inserts the confirmation row of a list hash. The app can never confirm a list.
-- - admin_bulk_start starts ONE run per preview (one UPDATE statement, P2-6). admin_bulk_grant_one grants one account through the
--   W2a admin_welcome_grant_internal, with a fixed request id per (list, account), so a re-run replays and never grants twice.
-- - The W2a engine and the W2a functions are not redefined here. No credit_ledger write in this file.
-- - Fully idempotent (the apply-twice probe re-applies this file over itself).
-- Applied by the CTO on prod after a snapshot, before the merge. Rollback = handoff rollback.sql (order W4a → W3a → W2a).

-- §1 Tables. RLS on, no policies; writes only through the SECURITY DEFINER functions below.
CREATE TABLE IF NOT EXISTS public.signup_bonus_bulk_previews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_hash text NOT NULL CHECK (list_hash ~ '^[0-9a-f]{64}$'),
  user_ids uuid[] NOT NULL CHECK (cardinality(user_ids) BETWEEN 1 AND 50),
  admin_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  started_at timestamptz
);
CREATE INDEX IF NOT EXISTS signup_bonus_bulk_previews_admin_hash ON public.signup_bonus_bulk_previews (admin_id, list_hash, id DESC);

-- A preview row is never removed, and only started_at changes, once, from empty to a time (admin_bulk_start).
CREATE OR REPLACE FUNCTION public.block_bulk_preview_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.started_at IS NULL AND NEW.started_at IS NOT NULL
     AND NEW.id = OLD.id AND NEW.list_hash = OLD.list_hash AND NEW.user_ids = OLD.user_ids AND NEW.admin_id = OLD.admin_id
     AND NEW.created_at = OLD.created_at AND NEW.expires_at = OLD.expires_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'signup_bonus_bulk_previews: only the start of a run may change a row' USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_bulk_preview_mutation ON public.signup_bonus_bulk_previews;
CREATE TRIGGER trg_block_bulk_preview_mutation
BEFORE UPDATE OR DELETE ON public.signup_bonus_bulk_previews
FOR EACH ROW EXECUTE FUNCTION public.block_bulk_preview_mutation();
DROP TRIGGER IF EXISTS trg_block_bulk_preview_truncate ON public.signup_bonus_bulk_previews;
CREATE TRIGGER trg_block_bulk_preview_truncate
BEFORE TRUNCATE ON public.signup_bonus_bulk_previews
FOR EACH STATEMENT EXECUTE FUNCTION public.block_bulk_preview_mutation();
ALTER TABLE public.signup_bonus_bulk_previews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.signup_bonus_bulk_previews FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.signup_bonus_bulk_previews TO service_role;

CREATE TABLE IF NOT EXISTS public.signup_bonus_bulk_confirmations (
  list_hash text PRIMARY KEY CHECK (list_hash ~ '^[0-9a-f]{64}$'),
  user_count integer NOT NULL CHECK (user_count BETWEEN 1 AND 50),
  decision_ref text NOT NULL CHECK (decision_ref ~ '^D-[0-9]{4}$'),
  confirmed_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.block_bulk_confirmation_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RAISE EXCEPTION 'signup_bonus_bulk_confirmations is append-only' USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS trg_block_bulk_confirmation_mutation ON public.signup_bonus_bulk_confirmations;
CREATE TRIGGER trg_block_bulk_confirmation_mutation
BEFORE UPDATE OR DELETE ON public.signup_bonus_bulk_confirmations
FOR EACH ROW EXECUTE FUNCTION public.block_bulk_confirmation_mutation();
DROP TRIGGER IF EXISTS trg_block_bulk_confirmation_truncate ON public.signup_bonus_bulk_confirmations;
CREATE TRIGGER trg_block_bulk_confirmation_truncate
BEFORE TRUNCATE ON public.signup_bonus_bulk_confirmations
FOR EACH STATEMENT EXECUTE FUNCTION public.block_bulk_confirmation_mutation();
ALTER TABLE public.signup_bonus_bulk_confirmations ENABLE ROW LEVEL SECURITY;
-- The app can never confirm a list (not even read the table): only the CTO inserts here, as postgres.
REVOKE ALL ON TABLE public.signup_bonus_bulk_confirmations FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.block_bulk_preview_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.block_bulk_confirmation_mutation() FROM PUBLIC, anon, authenticated, service_role;

-- §2 The ONE list hash: sha256 of the distinct ids, sorted as text, joined by ','. NULL for an empty list.
CREATE OR REPLACE FUNCTION public.signup_bonus_list_hash(p_user_ids uuid[])
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT encode(sha256(convert_to(string_agg(d.id::text, ',' ORDER BY d.id::text), 'UTF8')), 'hex')
  FROM (SELECT DISTINCT x AS id FROM unnest(p_user_ids) AS t(x) WHERE x IS NOT NULL) d
$$;
REVOKE ALL ON FUNCTION public.signup_bonus_list_hash(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- §3 Preview: never grants. The eligible accounts (sorted), the skipped ones with a fixed reason code, and the day's room.
CREATE OR REPLACE FUNCTION public.admin_bulk_preview(p_admin_id uuid, p_user_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_ids uuid[];
  v_from timestamptz;
  v_ok uuid[];
  v_skipped jsonb;
  v_hash text;
  v_points numeric;
  v_cap integer;
  v_used integer;
  v_expires timestamptz;
BEGIN
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');
  END IF;
  SELECT coalesce(array_agg(d.id ORDER BY d.id::text), '{}'::uuid[]) INTO v_ids
  FROM (SELECT DISTINCT x AS id FROM unnest(coalesce(p_user_ids, '{}'::uuid[])) AS t(x) WHERE x IS NOT NULL) d;
  IF cardinality(v_ids) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'empty');
  END IF;
  IF cardinality(v_ids) > 50 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many');
  END IF;
  -- W3 is the old-account tool: no start date = no old/new line = fail closed.
  SELECT (s.value #>> '{}')::timestamptz INTO v_from FROM public.settings_private s WHERE s.key = 'signup_bonus_from';
  IF v_from IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_start_date');
  END IF;

  WITH c AS (
    SELECT i.id, i.ord, u.id IS NOT NULL AS found, u.email_confirmed_at, u.banned_until, u.created_at,
           lower(btrim(coalesce(u.email, ''))) AS email
    FROM unnest(v_ids) WITH ORDINALITY AS i(id, ord)
    LEFT JOIN auth.users u ON u.id = i.id
  ), r AS (
    SELECT c.id, c.ord,
      CASE
        WHEN NOT c.found THEN 'no_user'
        WHEN c.email_confirmed_at IS NULL THEN 'unconfirmed'
        WHEN c.banned_until IS NOT NULL AND c.banned_until > now() THEN 'suspended'
        WHEN EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'signup_' || c.id::text) THEN 'already_granted'
        WHEN c.email ~* '^guest_[0-9a-f]{32}@diger\.tech$' OR split_part(c.email, '@', 2) IN ('diger.tech', '') THEN 'guest_or_internal'
        WHEN EXISTS (SELECT 1 FROM public.topups WHERE user_id = c.id AND status = 'approved')
          OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE user_id = c.id AND type = 'topup') THEN 'paid_account'
        WHEN EXISTS (SELECT 1 FROM public.signup_bonus_claims k WHERE k.user_id = c.id) THEN 'already_claimed'
        WHEN EXISTS (SELECT 1 FROM public.disposable_email_domains dd WHERE dd.domain = split_part(c.email, '@', 2)) THEN 'disposable_domain'
        WHEN EXISTS (SELECT 1 FROM public.signup_bonus_claims k
                     WHERE k.email_key = encode(sha256(convert_to(public.signup_email_key(c.email), 'UTF8')), 'hex')) THEN 'email_key_used'
        WHEN EXISTS (SELECT 1 FROM public.signup_bonus_exclusions e WHERE e.user_id = c.id) THEN 'excluded'
        WHEN c.created_at IS NULL OR c.created_at >= v_from THEN 'new_account'
      END AS reason
    FROM c
  )
  SELECT array_agg(r.id ORDER BY r.ord) FILTER (WHERE r.reason IS NULL),
         coalesce(jsonb_agg(jsonb_build_object('user_id', r.id, 'reason', r.reason) ORDER BY r.ord) FILTER (WHERE r.reason IS NOT NULL), '[]'::jsonb)
  INTO v_ok, v_skipped
  FROM r;

  IF v_ok IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'none_eligible', 'skipped', v_skipped);
  END IF;

  v_hash := public.signup_bonus_list_hash(v_ok);
  v_expires := now() + interval '10 minutes';
  INSERT INTO public.signup_bonus_bulk_previews (list_hash, user_ids, admin_id, expires_at)
  VALUES (v_hash, v_ok, p_admin_id, v_expires);

  SELECT (value #>> '{}')::numeric INTO v_points FROM public.settings_private WHERE key = 'signup_bonus_points';
  SELECT (value #>> '{}')::integer INTO v_cap FROM public.settings_private WHERE key = 'signup_bonus_daily_cap';
  v_cap := coalesce(v_cap, 10);
  SELECT count(*) INTO v_used FROM public.signup_bonus_claims
  WHERE granted AND source <> 'backfill'
    AND created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc');

  RETURN jsonb_build_object(
    'ok', true,
    'list_hash', v_hash,
    'user_ids', to_jsonb(v_ok),
    'count', cardinality(v_ok),
    'points_each', v_points,
    'total_points', v_points * cardinality(v_ok),
    'remaining_today', greatest(v_cap - v_used, 0),
    'confirmed', EXISTS (SELECT 1 FROM public.signup_bonus_bulk_confirmations bc
                         WHERE bc.list_hash = v_hash AND bc.user_count = cardinality(v_ok)),
    'expires_at', v_expires,
    'skipped', v_skipped);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_bulk_preview(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_preview(uuid, uuid[]) TO service_role;

-- §4 Start: the hash of exactly these ids, a confirmation for it, then ONE statement marks the newest open preview started (P2-6).
CREATE OR REPLACE FUNCTION public.admin_bulk_start(p_admin_id uuid, p_list_hash text, p_user_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_n integer;
  v_id bigint;
BEGIN
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');
  END IF;
  SELECT count(DISTINCT x) INTO v_n FROM unnest(coalesce(p_user_ids, '{}'::uuid[])) AS t(x) WHERE x IS NOT NULL;
  IF p_list_hash IS NULL OR p_list_hash !~ '^[0-9a-f]{64}$' OR v_n NOT BETWEEN 1 AND 50
     OR public.signup_bonus_list_hash(p_user_ids) IS DISTINCT FROM p_list_hash THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'token_mismatch');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.signup_bonus_bulk_confirmations bc WHERE bc.list_hash = p_list_hash AND bc.user_count = v_n) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'list_not_confirmed');
  END IF;
  UPDATE public.signup_bonus_bulk_previews SET started_at = now()
  WHERE id = (SELECT p.id FROM public.signup_bonus_bulk_previews p
              WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash AND p.started_at IS NULL AND p.expires_at > now()
              ORDER BY p.id DESC LIMIT 1)
    AND started_at IS NULL
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'token_expired');
  END IF;
  RETURN jsonb_build_object('ok', true, 'list_hash', p_list_hash, 'count', v_n);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_bulk_start(uuid, text, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_start(uuid, text, uuid[]) TO service_role;

-- §5 One account of a started, confirmed list: every check again, then the W2a admin grant (its own transaction per call).
CREATE OR REPLACE FUNCTION public.admin_bulk_grant_one(
  p_admin_id uuid,
  p_list_hash text,
  p_user_ids uuid[],
  p_user_id uuid,
  p_reason_code text,
  p_note text,
  p_override_cap boolean,
  p_override_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_n integer;
BEGIN
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'not_admin');
  END IF;
  SELECT count(DISTINCT x) INTO v_n FROM unnest(coalesce(p_user_ids, '{}'::uuid[])) AS t(x) WHERE x IS NOT NULL;
  IF p_list_hash IS NULL OR p_list_hash !~ '^[0-9a-f]{64}$' OR v_n NOT BETWEEN 1 AND 50
     OR public.signup_bonus_list_hash(p_user_ids) IS DISTINCT FROM p_list_hash THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'token_mismatch');
  END IF;
  IF p_user_id IS NULL OR NOT (p_user_id = ANY (p_user_ids)) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'not_in_list');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.signup_bonus_bulk_confirmations bc WHERE bc.list_hash = p_list_hash AND bc.user_count = v_n) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'list_not_confirmed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.signup_bonus_bulk_previews p
                 WHERE p.admin_id = p_admin_id AND p.list_hash = p_list_hash
                   AND p.started_at IS NOT NULL AND p.started_at > now() - interval '15 minutes') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'token_expired');
  END IF;
  -- A fixed request id per (list, account): a re-run of the same list replays, never grants twice. No acknowledgement in bulk.
  RETURN public.admin_welcome_grant_internal(p_admin_id, p_user_id, p_reason_code, p_note,
                                             'bk_' || left(p_list_hash, 24) || '_' || replace(p_user_id::text, '-', ''),
                                             p_override_cap, p_override_reason, '{}'::text[], p_list_hash);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_bulk_grant_one(uuid, text, uuid[], uuid, text, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bulk_grant_one(uuid, text, uuid[], uuid, text, text, boolean, text) TO service_role;
