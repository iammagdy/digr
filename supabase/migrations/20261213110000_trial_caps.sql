-- DT-20261213-trial-points PR-B1: trial caps in SQL (PLAN v2.1 T0, B1-B4, B6 release, «Capacity»; CTO D-0612).
-- Not applied by the author: CTO applies after merge. The mode starts as 'shadow': every trial function records what
-- enforce would do and admits (D-0612 G4). The CTO switches to 'enforce' only when the shadow data allows it.
--
-- Lock order (PLAN v2.1 L0), the same in every trial function here:
--   (1) the mission row FOR UPDATE (when there is a mission), then (2) public.trial_pool_lock().
-- A paying account, an admin mission or a free re-run leaves before the pool lock and writes nothing.
--
-- Also here (D-0612 G6): the grant and the real backfill stay off until trial_limits.mode = 'enforce'.
-- Both are byte copies of 20261213100000_signup_bonus.sql plus only that check (diff in the PR-B1 handoff GATES).

-- 1. Settings (read by SQL only; nothing comes from a request).
INSERT INTO public.settings_private (key, value) VALUES
  ('trial_limits', jsonb_build_object(
    'mode', 'shadow',
    'enabled', true,
    'planSlots', 3,
    'accountDayUsd', 0.40,
    'poolModelUsd', 2,
    'poolProviderUsd', 1,
    'planEstModelUsd', 0.15,
    'planEstProviderUsd', 0.02,
    'runEstModelUsd', 0.05,
    'runEstProviderUsd', 0.05,
    'maxCallUsd', 0.40,
    'maxOutputTokens', 8192,
    'exemptUserIds', '[]'::jsonb))
ON CONFLICT (key) DO NOTHING;

-- 2. Tables. RLS on, no policies, service_role only. No foreign key to missions (the trial rows outlive any edit).
CREATE TABLE IF NOT EXISTS public.trial_admissions (
  id bigserial PRIMARY KEY,
  mission_id text NOT NULL,
  user_id uuid NOT NULL,
  phase text NOT NULL CHECK (phase IN ('plan', 'run')),
  day date NOT NULL,
  est_model numeric(12,6) NOT NULL CHECK (est_model >= 0),
  est_provider numeric(12,6) NOT NULL CHECK (est_provider >= 0),
  attempt_id text,
  resume boolean NOT NULL DEFAULT false,      -- a run admission re-taken on a later day (binding fix B1)
  would_refuse text,                          -- shadow: the reason enforce would have refused with
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS trial_admissions_open_uniq ON public.trial_admissions (mission_id, phase, day) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS trial_admissions_day_idx ON public.trial_admissions (day) WHERE state = 'open';

CREATE TABLE IF NOT EXISTS public.trial_calls (
  id text PRIMARY KEY,                        -- the gate's reservation key (idempotent)
  user_id uuid NOT NULL,
  mission_id text,
  admission_id bigint,
  kind text NOT NULL CHECK (kind IN ('model', 'provider')),
  day date NOT NULL,
  bound_usd numeric(12,6) NOT NULL CHECK (bound_usd > 0),
  actual_usd numeric(12,6),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'settled')),
  would_refuse text,                          -- shadow (Capacity): what enforce would have answered
  model text,
  max_tokens integer,
  input_bytes integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE INDEX IF NOT EXISTS trial_calls_day_idx ON public.trial_calls (day);
CREATE INDEX IF NOT EXISTS trial_calls_user_day_idx ON public.trial_calls (user_id, day);
CREATE INDEX IF NOT EXISTS trial_calls_admission_idx ON public.trial_calls (admission_id) WHERE admission_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.trial_pool_trips (
  day date PRIMARY KEY,
  reason text NOT NULL,
  call_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.trial_alerts (
  id bigserial PRIMARY KEY,
  reason text NOT NULL,                       -- 'overrun' or 'shadow:<reason>'
  call_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  alerted_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.trial_plan_slots (
  mission_id text PRIMARY KEY,
  user_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'priced' CHECK (state IN ('priced', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trial_plan_slots_user_idx ON public.trial_plan_slots (user_id) WHERE state = 'priced';

ALTER TABLE public.trial_admissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_pool_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trial_plan_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trial_admissions, public.trial_calls, public.trial_pool_trips, public.trial_alerts, public.trial_plan_slots
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.trial_admissions_id_seq, public.trial_alerts_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.trial_admissions, public.trial_calls, public.trial_pool_trips, public.trial_alerts,
  public.trial_plan_slots TO service_role;
GRANT USAGE ON SEQUENCE public.trial_admissions_id_seq, public.trial_alerts_id_seq TO service_role;

-- 3. Settings reader: the stored object over the migration defaults (a missing key keeps its default).
CREATE OR REPLACE FUNCTION public.trial_limits()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_stored jsonb;
BEGIN
  SELECT s.value INTO v_stored FROM public.settings_private s WHERE s.key = 'trial_limits';
  RETURN jsonb_build_object(
    'mode', 'shadow', 'enabled', true, 'planSlots', 3, 'accountDayUsd', 0.40, 'poolModelUsd', 2, 'poolProviderUsd', 1,
    'planEstModelUsd', 0.15, 'planEstProviderUsd', 0.02, 'runEstModelUsd', 0.05, 'runEstProviderUsd', 0.05,
    'maxCallUsd', 0.40, 'maxOutputTokens', 8192, 'exemptUserIds', '[]'::jsonb)
    || CASE WHEN jsonb_typeof(v_stored) = 'object' THEN v_stored ELSE '{}'::jsonb END;
END;
$$;

-- 4. T0: who is in trial. Paying = an approved topup OR a 'topup' ledger row (either half of an approval counts).
CREATE OR REPLACE FUNCTION public.trial_account(p_uid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_lim jsonb := public.trial_limits();
BEGIN
  IF p_uid IS NULL THEN
    RETURN true;                              -- no account to clear: treated as trial, never as paying
  END IF;
  IF v_lim -> 'enabled' = 'false'::jsonb THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.topups t WHERE t.user_id = p_uid AND t.status = 'approved')
     OR EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_uid AND l.type = 'topup') THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(v_lim -> 'exemptUserIds') = 'array' AND (v_lim -> 'exemptUserIds') ? p_uid::text THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

-- 5. The one pool lock (L0 step 2). Every trial decision takes it after its paying/admin exit.
CREATE OR REPLACE FUNCTION public.trial_pool_lock()
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('trial_pool', 0));
END;
$$;

-- 6. B3 used on a day: a call counts its bound while open and its actual (else its bound) once settled; an open
--    admission of that day adds the headroom it still holds per kind.
CREATE OR REPLACE FUNCTION public.trial_used(p_user uuid, p_day date)
RETURNS TABLE (account_model numeric, account_provider numeric, pool_model numeric, pool_provider numeric)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  WITH c AS (
    SELECT tc.user_id, tc.admission_id, tc.kind,
           CASE WHEN tc.state = 'open' THEN tc.bound_usd ELSE coalesce(tc.actual_usd, tc.bound_usd) END AS amt
    FROM public.trial_calls tc
    WHERE tc.day = p_day
  ), h AS (
    SELECT a.user_id,
           greatest(0, a.est_model - coalesce((SELECT sum(c.amt) FROM c WHERE c.admission_id = a.id AND c.kind = 'model'), 0)) AS hm,
           greatest(0, a.est_provider - coalesce((SELECT sum(c.amt) FROM c WHERE c.admission_id = a.id AND c.kind = 'provider'), 0)) AS hp
    FROM public.trial_admissions a
    WHERE a.state = 'open' AND a.day = p_day
  )
  SELECT
    coalesce((SELECT sum(c.amt) FROM c WHERE c.user_id = p_user AND c.kind = 'model'), 0)
      + coalesce((SELECT sum(h.hm) FROM h WHERE h.user_id = p_user), 0),
    coalesce((SELECT sum(c.amt) FROM c WHERE c.user_id = p_user AND c.kind = 'provider'), 0)
      + coalesce((SELECT sum(h.hp) FROM h WHERE h.user_id = p_user), 0),
    coalesce((SELECT sum(c.amt) FROM c WHERE c.kind = 'model'), 0) + coalesce((SELECT sum(h.hm) FROM h), 0),
    coalesce((SELECT sum(c.amt) FROM c WHERE c.kind = 'provider'), 0) + coalesce((SELECT sum(h.hp) FROM h), 0);
$$;

-- 7. The money check: used + the extra still fits every cap ('≤' admits an exact fit). NULL = fits.
CREATE OR REPLACE FUNCTION public.trial_refusal(p_user uuid, p_day date, p_add_model numeric, p_add_provider numeric, p_lim jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  u record;
BEGIN
  SELECT * INTO u FROM public.trial_used(p_user, p_day);
  IF (u.account_model + u.account_provider + p_add_model + p_add_provider <= (p_lim ->> 'accountDayUsd')::numeric) IS NOT TRUE THEN
    RETURN 'account_day';
  END IF;
  IF (u.pool_model + p_add_model <= (p_lim ->> 'poolModelUsd')::numeric) IS NOT TRUE THEN
    RETURN 'pool_model';
  END IF;
  IF (u.pool_provider + p_add_provider <= (p_lim ->> 'poolProviderUsd')::numeric) IS NOT TRUE THEN
    RETURN 'pool_provider';
  END IF;
  RETURN NULL;
END;
$$;

-- 8. Shadow record of a refusal enforce would have made (D-0612 G4). The caller then admits.
CREATE OR REPLACE FUNCTION public.trial_shadow_alert(p_reason text, p_call_id text)
RETURNS void
LANGUAGE sql
SET search_path TO ''
AS $$
  INSERT INTO public.trial_alerts (reason, call_id) VALUES ('shadow:' || p_reason, p_call_id);
$$;

-- 9. B4.1 admission (planning: before the planner runs; run: at approval).
CREATE OR REPLACE FUNCTION public.trial_admit_atomic(p_mission_id text, p_phase text, p_attempt_id text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_lim jsonb := public.trial_limits();
  v_enforce boolean := (public.trial_limits() ->> 'mode') = 'enforce';
  v_today date := (now() AT TIME ZONE 'utc')::date;
  v_user uuid;
  v_created_by uuid;
  v_status text;
  v_plan jsonb;
  v_open record;
  v_priced_count integer;
  v_has_slot boolean;
  v_est_model numeric;
  v_est_provider numeric;
  v_reason text;
  v_would text;
BEGIN
  IF p_phase IS NULL OR p_phase NOT IN ('plan', 'run') THEN
    RAISE EXCEPTION 'trial_admit_atomic: phase must be plan or run' USING ERRCODE = '22023';
  END IF;
  SELECT m.user_id, m.created_by, m.status, m.plan INTO v_user, v_created_by, v_status, v_plan
  FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'no_mission');
  END IF;
  IF (v_created_by IS NOT NULL AND v_created_by <> v_user) OR NOT public.trial_account(v_user) THEN
    RETURN jsonb_build_object('ok', true, 'trial', false);
  END IF;

  PERFORM public.trial_pool_lock();

  IF EXISTS (SELECT 1 FROM public.trial_pool_trips t WHERE t.day = v_today) THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'pool_tripped'); END IF;
    v_would := coalesce(v_would, 'pool_tripped');
  END IF;

  SELECT a.id, a.attempt_id INTO v_open FROM public.trial_admissions a
  WHERE a.mission_id = p_mission_id AND a.phase = p_phase AND a.day = v_today AND a.state = 'open';
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'trial', true, 'reused', true,
                              'owned', v_open.attempt_id IS NOT DISTINCT FROM p_attempt_id AND p_attempt_id IS NOT NULL);
  END IF;

  IF p_phase = 'plan' THEN
    SELECT count(*) INTO v_priced_count FROM public.trial_plan_slots s WHERE s.user_id = v_user AND s.state = 'priced';
    v_has_slot := EXISTS (SELECT 1 FROM public.trial_plan_slots s WHERE s.mission_id = p_mission_id AND s.state = 'priced');
    IF NOT v_has_slot AND v_priced_count >= (v_lim ->> 'planSlots')::integer THEN
      IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'plans'); END IF;
      v_would := coalesce(v_would, 'plans');
    END IF;
    v_est_model := (v_lim ->> 'planEstModelUsd')::numeric;
    v_est_provider := (v_lim ->> 'planEstProviderUsd')::numeric;
  ELSE
    IF v_status IS DISTINCT FROM 'plan_ready' THEN
      IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'not_plan_ready'); END IF;
      v_would := coalesce(v_would, 'not_plan_ready');
    END IF;
    v_est_model := greatest(coalesce((v_plan -> 'price' ->> 'modelCostUsd')::numeric, (v_lim ->> 'runEstModelUsd')::numeric), (v_lim ->> 'runEstModelUsd')::numeric);
    v_est_provider := greatest(coalesce((v_plan -> 'price' ->> 'providerCostUsd')::numeric, (v_lim ->> 'runEstProviderUsd')::numeric), (v_lim ->> 'runEstProviderUsd')::numeric);
  END IF;

  v_reason := public.trial_refusal(v_user, v_today, v_est_model, v_est_provider, v_lim);
  IF v_reason IS NOT NULL THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', v_reason); END IF;
    v_would := coalesce(v_would, v_reason);
  END IF;

  INSERT INTO public.trial_admissions (mission_id, user_id, phase, day, est_model, est_provider, attempt_id, would_refuse)
  VALUES (p_mission_id, v_user, p_phase, v_today, v_est_model, v_est_provider, p_attempt_id, v_would);
  IF v_would IS NOT NULL THEN
    PERFORM public.trial_shadow_alert(v_would, NULL);
    RETURN jsonb_build_object('ok', true, 'trial', true, 'owned', true, 'shadow', true, 'would_refuse', v_would);
  END IF;
  RETURN jsonb_build_object('ok', true, 'trial', true, 'owned', true);
END;
$$;

-- 10. B4.2 the per-call gate. p_model / p_max_tokens / p_input_bytes are recorded only (D-0612 G1: never rewritten).
CREATE OR REPLACE FUNCTION public.trial_call_reserve_atomic(
  p_key text, p_user_id uuid, p_mission_id text, p_phase text, p_kind text, p_bound_usd numeric,
  p_model text DEFAULT NULL, p_max_tokens integer DEFAULT NULL, p_input_bytes integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_lim jsonb := public.trial_limits();
  v_enforce boolean := (public.trial_limits() ->> 'mode') = 'enforce';
  v_today date := (now() AT TIME ZONE 'utc')::date;
  v_m_user uuid;
  v_m_created_by uuid;
  v_m_status text;
  v_m_plan jsonb;
  v_m_job text;
  v_input text;
  v_prev record;
  v_adm record;
  v_adm_id bigint;
  v_new_est_model numeric := 0;
  v_new_est_provider numeric := 0;
  v_resume boolean := false;
  v_remaining numeric;
  v_need numeric;
  v_reason text;
  v_would text;
BEGIN
  -- Input checks, before any lock. Enforce refuses; shadow admits with no row (nothing valid to record).
  IF p_key IS NULL OR p_key = '' OR p_bound_usd IS NULL OR p_bound_usd <= 0 THEN
    v_input := 'bound_invalid';
  ELSIF p_kind IS NULL OR p_kind NOT IN ('model', 'provider') THEN
    v_input := 'kind_invalid';
  ELSIF p_user_id IS NULL THEN
    v_input := 'mismatch';
  ELSIF p_mission_id IS NOT NULL AND (p_phase IS NULL OR p_phase NOT IN ('plan', 'run')) THEN
    v_input := 'phase_invalid';
  END IF;
  IF v_input IS NULL AND p_mission_id IS NOT NULL THEN
    SELECT m.user_id, m.created_by, m.status, m.plan, m.job_id INTO v_m_user, v_m_created_by, v_m_status, v_m_plan, v_m_job
    FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;
    IF NOT FOUND OR v_m_user IS DISTINCT FROM p_user_id THEN
      v_input := 'mismatch';
    ELSIF v_m_created_by IS NOT NULL AND v_m_created_by <> v_m_user THEN
      RETURN jsonb_build_object('ok', true, 'trial', false);
    END IF;
  END IF;
  IF v_input IS NOT NULL THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', v_input); END IF;
    PERFORM public.trial_shadow_alert(v_input, p_key);
    RETURN jsonb_build_object('ok', true, 'trial', true, 'shadow', true, 'would_refuse', v_input, 'recorded', false);
  END IF;
  IF p_bound_usd > (v_lim ->> 'maxCallUsd')::numeric THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'bound_invalid'); END IF;
    v_would := 'bound_invalid';
  END IF;
  IF NOT public.trial_account(p_user_id) THEN
    RETURN jsonb_build_object('ok', true, 'trial', false);
  END IF;

  PERFORM public.trial_pool_lock();

  IF EXISTS (SELECT 1 FROM public.trial_pool_trips t WHERE t.day = v_today) THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'pool_tripped'); END IF;
    v_would := coalesce(v_would, 'pool_tripped');
  END IF;

  SELECT c.id, c.would_refuse INTO v_prev FROM public.trial_calls c WHERE c.id = p_key;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'trial', true, 'id', p_key, 'replay', true);
  END IF;

  IF p_mission_id IS NOT NULL THEN
    -- Today's open admission only: an older day's open admission never counts (D-0603(2)).
    SELECT a.id, a.est_model, a.est_provider INTO v_adm FROM public.trial_admissions a
    WHERE a.mission_id = p_mission_id AND a.phase = p_phase AND a.state = 'open' AND a.day = v_today;
    IF FOUND THEN
      v_adm_id := v_adm.id;
      SELECT greatest(0, (CASE WHEN p_kind = 'model' THEN v_adm.est_model ELSE v_adm.est_provider END)
                         - coalesce(sum(CASE WHEN c.state = 'open' THEN c.bound_usd ELSE coalesce(c.actual_usd, c.bound_usd) END), 0))
      INTO v_remaining
      FROM public.trial_calls c WHERE c.admission_id = v_adm.id AND c.kind = p_kind;
    ELSE
      -- Admit for today inline with the B4.1 money rules (no slot step). A run past an earlier day is a resume.
      IF p_phase = 'plan' THEN
        v_new_est_model := (v_lim ->> 'planEstModelUsd')::numeric;
        v_new_est_provider := (v_lim ->> 'planEstProviderUsd')::numeric;
      ELSIF v_m_status = 'plan_ready' THEN
        v_new_est_model := greatest(coalesce((v_m_plan -> 'price' ->> 'modelCostUsd')::numeric, (v_lim ->> 'runEstModelUsd')::numeric), (v_lim ->> 'runEstModelUsd')::numeric);
        v_new_est_provider := greatest(coalesce((v_m_plan -> 'price' ->> 'providerCostUsd')::numeric, (v_lim ->> 'runEstProviderUsd')::numeric), (v_lim ->> 'runEstProviderUsd')::numeric);
      ELSE
        v_new_est_model := (v_lim ->> 'runEstModelUsd')::numeric;
        v_new_est_provider := (v_lim ->> 'runEstProviderUsd')::numeric;
        v_resume := v_m_status IN ('approved', 'executing') AND v_m_job IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.trial_admissions a
          WHERE a.mission_id = p_mission_id AND a.phase = 'run' AND a.day < v_today);
      END IF;
      v_remaining := CASE WHEN p_kind = 'model' THEN v_new_est_model ELSE v_new_est_provider END;
    END IF;
  ELSE
    v_remaining := 0;
  END IF;

  v_need := greatest(0, p_bound_usd - v_remaining);
  v_reason := public.trial_refusal(p_user_id, v_today,
    v_new_est_model + CASE WHEN p_kind = 'model' THEN v_need ELSE 0 END,
    v_new_est_provider + CASE WHEN p_kind = 'provider' THEN v_need ELSE 0 END,
    v_lim);
  IF v_reason IS NOT NULL THEN
    IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', v_reason); END IF;
    v_would := coalesce(v_would, v_reason);
  END IF;

  IF p_mission_id IS NOT NULL AND v_adm_id IS NULL THEN
    INSERT INTO public.trial_admissions (mission_id, user_id, phase, day, est_model, est_provider, resume, would_refuse)
    VALUES (p_mission_id, p_user_id, p_phase, v_today, v_new_est_model, v_new_est_provider, v_resume, v_would)
    RETURNING id INTO v_adm_id;
  END IF;
  INSERT INTO public.trial_calls (id, user_id, mission_id, admission_id, kind, day, bound_usd, would_refuse, model, max_tokens, input_bytes)
  VALUES (p_key, p_user_id, p_mission_id, v_adm_id, p_kind, v_today, p_bound_usd, v_would, p_model, p_max_tokens, p_input_bytes);
  IF v_would IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'trial', true, 'id', p_key, 'shadow', true, 'would_refuse', v_would);
  END IF;
  RETURN jsonb_build_object('ok', true, 'trial', true, 'id', p_key);
END;
$$;

-- 11. B4.3 settle one call. NULL actual = unknown: the bound keeps counting. actual > bound = incident: trip + alert.
CREATE OR REPLACE FUNCTION public.trial_call_settle_atomic(p_key text, p_actual numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'utc')::date;
  v_call record;
BEGIN
  IF p_actual IS NOT NULL AND p_actual < 0 THEN
    RAISE EXCEPTION 'trial_call_settle_atomic: actual must not be negative' USING ERRCODE = '22023';
  END IF;
  PERFORM public.trial_pool_lock();
  SELECT c.id, c.state, c.bound_usd INTO v_call FROM public.trial_calls c WHERE c.id = p_key FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  IF v_call.state = 'settled' THEN
    RETURN jsonb_build_object('ok', true, 'replay', true);
  END IF;
  UPDATE public.trial_calls SET actual_usd = p_actual, state = 'settled', settled_at = now() WHERE id = p_key;
  IF p_actual IS NOT NULL AND p_actual > v_call.bound_usd THEN
    INSERT INTO public.trial_pool_trips (day, reason, call_id) VALUES (v_today, 'overrun', p_key) ON CONFLICT (day) DO NOTHING;
    INSERT INTO public.trial_alerts (reason, call_id) VALUES ('overrun', p_key);
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 12. B4.4 close the admissions whose phase ended. A run admission stays open while the run can still start or go on.
CREATE OR REPLACE FUNCTION public.trial_settle_atomic(p_mission_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_status text;
  v_n integer;
BEGIN
  SELECT m.status INTO v_status FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_mission');
  END IF;
  PERFORM public.trial_pool_lock();
  UPDATE public.trial_admissions a SET state = 'closed', closed_at = now()
  WHERE a.mission_id = p_mission_id AND a.state = 'open'
    AND ((a.phase = 'plan' AND v_status NOT IN ('planning', 'needs_input'))
      OR (a.phase = 'run' AND v_status NOT IN ('plan_ready', 'approved', 'executing')));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'closed', v_n);
END;
$$;

-- 13. B6 release an approval's run admission ONLY on proof that no money moved for it.
CREATE OR REPLACE FUNCTION public.trial_release_admission_atomic(p_mission_id text, p_attempt_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_status text;
  v_job text;
  v_quote text;
  v_adm_id bigint;
BEGIN
  SELECT m.status, m.job_id, m.quote_id INTO v_status, v_job, v_quote
  FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('released', false, 'reason', 'not_proved');
  END IF;
  PERFORM public.trial_pool_lock();
  SELECT a.id INTO v_adm_id FROM public.trial_admissions a
  WHERE a.mission_id = p_mission_id AND a.phase = 'run' AND a.state = 'open'
    AND p_attempt_id IS NOT NULL AND a.attempt_id = p_attempt_id
  ORDER BY a.day DESC LIMIT 1;
  IF v_adm_id IS NULL
     OR v_status IS DISTINCT FROM 'plan_ready'
     OR v_job IS NOT NULL
     OR (v_quote IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.credit_ledger l WHERE l.id = 'res_job_quote_' || md5(v_quote))) THEN
    RETURN jsonb_build_object('released', false, 'reason', 'not_proved');
  END IF;
  UPDATE public.trial_admissions SET state = 'released', closed_at = now() WHERE id = v_adm_id;
  RETURN jsonb_build_object('released', true);
END;
$$;

-- 14. B1/B3 publish a priced plan and claim its slot in ONE transaction (D-0612 G3 = (a)). p_patch is a jsonb of
--     mission columns, checked against a fixed allow-list; an unknown key or a value that does not cast raises and
--     nothing is written. Non-trial missions get the update only, as today.
CREATE OR REPLACE FUNCTION public.trial_publish_plan_atomic(p_mission_id text, p_patch jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  c_allowed constant text[] := ARRAY['status', 'plan', 'plan_public', 'unit_price_points', 'reserved_points',
                                     'planning_llm_usd', 'worker_id', 'lease_until', 'updated_at'];
  v_lim jsonb := public.trial_limits();
  v_enforce boolean := (public.trial_limits() ->> 'mode') = 'enforce';
  v_key text;
  v_set text;
  v_user uuid;
  v_created_by uuid;
  v_priced integer;
  v_slots integer;
  v_trial boolean;
  v_would text;
BEGIN
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'trial_publish_plan_atomic: patch must be an object' USING ERRCODE = '22023';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_patch) LOOP
    IF NOT v_key = ANY (c_allowed) THEN
      RAISE EXCEPTION 'trial_publish_plan_atomic: column % is not allowed', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF p_patch ->> 'status' IS DISTINCT FROM 'plan_ready' THEN
    RAISE EXCEPTION 'trial_publish_plan_atomic: status must be plan_ready' USING ERRCODE = '22023';
  END IF;
  PERFORM jsonb_populate_record(NULL::public.missions, p_patch);   -- every value casts to its column type, or raises

  SELECT m.user_id, m.created_by INTO v_user, v_created_by FROM public.missions m WHERE m.id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_mission');
  END IF;
  v_trial := (v_created_by IS NULL OR v_created_by = v_user) AND public.trial_account(v_user);

  IF v_trial THEN
    PERFORM public.trial_pool_lock();
    IF NOT EXISTS (SELECT 1 FROM public.trial_plan_slots s WHERE s.mission_id = p_mission_id) THEN
      SELECT count(*) INTO v_priced FROM public.trial_plan_slots s WHERE s.user_id = v_user AND s.state = 'priced';
      v_slots := (v_lim ->> 'planSlots')::integer;
      IF v_priced >= v_slots THEN
        IF v_enforce THEN RETURN jsonb_build_object('ok', false, 'trial', true, 'reason', 'plans'); END IF;
        v_would := 'plans';
      END IF;
      INSERT INTO public.trial_plan_slots (mission_id, user_id) VALUES (p_mission_id, v_user);
    END IF;
  END IF;

  SELECT string_agg(format('%I = r.%I', k, k), ', ') INTO v_set FROM jsonb_object_keys(p_patch) AS k;
  IF NOT p_patch ? 'updated_at' THEN
    v_set := v_set || ', updated_at = now()';
  END IF;
  EXECUTE format('UPDATE public.missions AS m SET %s FROM jsonb_populate_record(NULL::public.missions, $1) AS r WHERE m.id = $2', v_set)
  USING p_patch, p_mission_id;

  IF v_would IS NOT NULL THEN
    PERFORM public.trial_shadow_alert(v_would, NULL);
    RETURN jsonb_build_object('ok', true, 'trial', true, 'shadow', true, 'would_refuse', v_would);
  END IF;
  RETURN jsonb_build_object('ok', true, 'trial', v_trial);
END;
$$;

REVOKE ALL ON FUNCTION public.trial_limits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_limits() TO service_role;
REVOKE ALL ON FUNCTION public.trial_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_account(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.trial_pool_lock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trial_used(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_used(uuid, date) TO service_role;
REVOKE ALL ON FUNCTION public.trial_refusal(uuid, date, numeric, numeric, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trial_shadow_alert(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trial_admit_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_admit_atomic(text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.trial_call_reserve_atomic(text, uuid, text, text, text, numeric, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_call_reserve_atomic(text, uuid, text, text, text, numeric, text, integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.trial_call_settle_atomic(text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_call_settle_atomic(text, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.trial_settle_atomic(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_settle_atomic(text) TO service_role;
REVOKE ALL ON FUNCTION public.trial_release_admission_atomic(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_release_admission_atomic(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.trial_publish_plan_atomic(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_publish_plan_atomic(text, jsonb) TO service_role;

-- 15. D-0612 G6: the grant and the real backfill stay off until trial_limits.mode = 'enforce'. Byte copies of
--     20261213100000_signup_bonus.sql (sections 5 and 8) plus only the mode read and the widened switch condition.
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

CREATE OR REPLACE FUNCTION public.signup_bonus_backfill(p_limit integer, p_dry_run boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_from timestamptz;
  v_enabled boolean;
  v_mode text;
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
    SELECT value ->> 'mode' INTO v_mode FROM public.settings_private WHERE key = 'trial_limits';
    IF v_enabled IS NOT TRUE OR v_mode IS DISTINCT FROM 'enforce' THEN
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

REVOKE ALL ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus_atomic(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.signup_bonus_backfill(integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.signup_bonus_backfill(integer, boolean) TO service_role;
