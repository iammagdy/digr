-- DT-20261212-iran-split-p0 A (A-PLAN v3.1 §3e/§3f, D-0567/D-0570): acceptance under the admission switch's lock + the claim proves the producer IN THE CALL.
-- Forward-only, applied AFTER 20261212010000. No table, column or data change. This migration is NEVER removed (v3.1 rollback keeps it installed with admission off):
-- see docs/proposals/agent-worker/item-settlement-rollback.sql.
-- Switch-off is ALWAYS this UPDATE of the existing row (never DELETE + INSERT), so it waits for every acceptance holding the row FOR SHARE:
--   UPDATE public.agent_settings SET value = '{"on":false}'::jsonb WHERE key = 'item_settlement_admission';
-- Switch-on (first time): INSERT ... ON CONFLICT (key) DO UPDATE.
BEGIN;

-- Guard: the live 2-argument agent_claim_mission was applied by hand from docs/proposals/agent-worker/02_agent_claim_function.sql. Replace it only when its body is that
-- file (md5 computed in local PG) or this migration's own wrapper (re-apply). Any other body: nothing is applied; the owner reports.
DO $guard$
DECLARE v_md5 text;
BEGIN
  SELECT md5(pg_get_functiondef('public.agent_claim_mission(text,integer)'::regprocedure)) INTO v_md5;
  IF v_md5 IS NULL OR v_md5 NOT IN ('725b400e480fdd9514c3d70adeaeae0d', '4dc63755fecee275314a1d0a4b1cf138') THEN
    RAISE EXCEPTION 'agent_claim_mission(text,integer) has an unknown live body (md5 %): not replaced', v_md5;
  END IF;
END
$guard$;

-- The same "itemized" test the finalizer uses (20261212010000 v_itemized).
CREATE OR REPLACE FUNCTION public.agent_quote_item_itemized(p_item jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(p_item ? 'itemSettlement', false)
      OR COALESCE(p_item -> 'stageUnitsPoints' = '{"base":"item_settlement_v1","estimated":"item_settlement_v1"}'::jsonb, false);
$$;

CREATE OR REPLACE FUNCTION public.agent_item_settlement_admit_locked() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_on boolean;
BEGIN
  -- the row lock is held until the CALLER's transaction ends: switch-off (an UPDATE of this row) waits for it
  SELECT COALESCE((value ->> 'on') = 'true', false) INTO v_on
  FROM public.agent_settings WHERE key = 'item_settlement_admission' FOR SHARE;
  IF NOT COALESCE(v_on, false) THEN RETURN false; END IF;   -- row absent or off: closed
  RETURN COALESCE(public.agent_item_settlement_ready(), false);
END $$;

CREATE OR REPLACE FUNCTION public.accept_mission_quote_atomic(
  p_mission_id text,
  p_user_id uuid,
  p_actor_id uuid,
  p_expected_plan jsonb,
  p_expected_updated_at timestamptz,
  p_quote_id text,
  p_quote_hash text,
  p_items jsonb,
  p_total_points numeric,
  p_output_formats text[],
  p_expires_at timestamptz,
  p_lease_seconds integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  mission public.missions%ROWTYPE;
  created jsonb;
  accepted jsonb;
  claimed jsonb;
  refusal text;
  job text;
  reserve numeric;
  unit_price numeric;
  linked integer;
BEGIN
  SELECT * INTO mission
  FROM public.missions
  WHERE id = p_mission_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_plan_ready');
  END IF;
  IF mission.status IN ('approved', 'executing') AND mission.job_id IS NOT NULL AND mission.quote_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_approved');
  END IF;
  IF mission.status <> 'plan_ready' OR mission.job_id IS NOT NULL OR mission.quote_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_plan_ready');
  END IF;
  IF p_expected_plan IS NULL OR p_expected_updated_at IS NULL
     OR mission.plan IS DISTINCT FROM p_expected_plan
     OR mission.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('success', false, 'error', 'stale_plan');
  END IF;

  IF mission.plan ? 'addon' OR p_actor_id IS NULL OR p_lease_seconds IS DISTINCT FROM 21600
     OR p_quote_id IS NULL OR p_quote_id !~ '^quote_[0-9a-f]{24}$'
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'quote_failed');
  END IF;
  IF jsonb_array_length(p_items) <> 1
     OR p_items -> 0 ->> 'missionId' IS DISTINCT FROM p_mission_id
     OR p_items -> 0 ->> 'endpointId' IS DISTINCT FROM 'agent-mission'
     OR p_items -> 0 ->> 'capabilitySlug' IS DISTINCT FROM 'agent-mission' THEN
    RETURN jsonb_build_object('success', false, 'error', 'quote_failed');
  END IF;

  -- DT-20261212-iran-split-p0 A (v3): an itemized item takes a hold only under the admission row's lock (held to this transaction's end).
  IF public.agent_quote_item_itemized(p_items -> 0) AND NOT COALESCE(public.agent_item_settlement_admit_locked(), false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'settle_unavailable');
  END IF;

  -- Legacy accept could commit before attaching the mission. Leave that hold for reconciliation.
  IF EXISTS (
    SELECT 1 FROM public.plans_quotes
    WHERE user_id = p_user_id AND status = 'accepted'
      AND items @> jsonb_build_array(jsonb_build_object(
        'missionId', p_mission_id, 'endpointId', 'agent-mission', 'capabilitySlug', 'agent-mission'))
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'approval_pending');
  END IF;

  unit_price := (p_items -> 0 ->> 'unitPricePoints')::numeric;
  BEGIN
    created := public.create_quote_atomic(
      p_user_id, p_quote_id, p_quote_hash, p_items, p_total_points,
      p_output_formats, p_expires_at, ARRAY[]::text[]);
    IF created ->> 'success' IS DISTINCT FROM 'true' OR created ->> 'already_created' = 'true' THEN
      refusal := 'quote_failed';
      RAISE SQLSTATE 'P7130';
    END IF;

    accepted := public.accept_quote_atomic(p_quote_id, p_user_id, p_quote_hash);
    IF accepted ->> 'success' IS DISTINCT FROM 'true' THEN
      refusal := CASE accepted ->> 'error'
        WHEN 'insufficient_balance' THEN 'insufficient_balance'
        WHEN 'concurrency_limit' THEN 'concurrency_limit'
        WHEN 'quote_expired' THEN 'quote_expired'
        ELSE 'accept_failed' END;
      RAISE SQLSTATE 'P7130';
    END IF;

    job := accepted ->> 'job_id';
    reserve := (accepted ->> 'reserved_credits')::numeric;
    IF job IS NULL OR accepted ->> 'quote_id' IS DISTINCT FROM p_quote_id
       OR reserve IS DISTINCT FROM p_total_points THEN
      RAISE EXCEPTION 'Invalid mission quote acceptance';
    END IF;
    claimed := public.claim_job_chunk(job, 0, p_lease_seconds);
    IF claimed ->> 'claimed' IS DISTINCT FROM 'true' THEN
      refusal := 'claim_failed';
      RAISE SQLSTATE 'P7130';
    END IF;

    UPDATE public.missions
    SET approved_at = now(), approved_by = p_actor_id, status = 'approved',
        worker_id = NULL, lease_until = NULL, job_id = job, quote_id = p_quote_id,
        reserved_points = reserve, unit_price_points = unit_price, error = NULL, updated_at = now()
    WHERE id = p_mission_id AND user_id = p_user_id AND status = 'plan_ready';
    GET DIAGNOSTICS linked = ROW_COUNT;
    IF linked <> 1 THEN
      RAISE EXCEPTION 'Mission approval did not attach exactly one job';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P7130' THEN
    -- Leaving the subtransaction by exception rolled back every money and job write.
    RETURN jsonb_build_object('success', false, 'error', refusal);
  END;

  RETURN jsonb_build_object('success', true, 'job_id', job, 'quote_id', p_quote_id,
    'reserved_credits', reserve);
END;
$function$;

REVOKE ALL ON FUNCTION public.accept_mission_quote_atomic(
  text, uuid, uuid, jsonb, timestamptz, text, text, jsonb, numeric, text[], timestamptz, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_mission_quote_atomic(
  text, uuid, uuid, jsonb, timestamptz, text, text, jsonb, numeric, text[], timestamptz, integer
) TO service_role;

-- The claim: one body (02_agent_claim_function.sql line for line + the itemized filter on both branches), two entry points.
CREATE OR REPLACE FUNCTION public.agent_claim_mission_core(p_worker_id text, p_lease_seconds integer, p_item_capable boolean)
RETURNS SETOF public.missions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id text;
  v_status text;
BEGIN
  IF p_worker_id IS NULL OR btrim(p_worker_id) = '' THEN
    RAISE EXCEPTION 'worker id is required';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 10 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'lease must be 10 to 3600 seconds';
  END IF;

  SELECT m.id, m.status INTO v_id, v_status
  FROM public.missions m
  WHERE ((m.status IN ('queued', 'approved') AND (m.lease_until IS NULL OR m.lease_until < now()))
      OR (m.status IN ('planning', 'executing') AND m.lease_until < now()))
    AND (p_item_capable
         OR m.quote_id IS NULL
         OR NOT COALESCE((SELECT public.agent_quote_item_itemized(q.items -> 0) FROM public.plans_quotes q WHERE q.id = m.quote_id), false))
  ORDER BY m.created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.missions m
  SET status = CASE WHEN v_status IN ('queued', 'planning') THEN 'planning' ELSE 'executing' END,
      worker_id = p_worker_id,
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE m.id = v_id
  RETURNING m.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.agent_claim_mission(p_worker_id text, p_lease_seconds integer DEFAULT 120)
RETURNS SETOF public.missions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- old-build entry point: never returns an itemized job
  RETURN QUERY SELECT * FROM public.agent_claim_mission_core(p_worker_id, p_lease_seconds, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.agent_claim_mission(p_worker_id text, p_lease_seconds integer, p_caps jsonb)
RETURNS SETOF public.missions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- the cap is an argument of the claiming process's own call: only a build with the item_billable producer sends it
  RETURN QUERY SELECT * FROM public.agent_claim_mission_core(p_worker_id, p_lease_seconds,
    COALESCE(jsonb_typeof(p_caps) = 'array' AND p_caps ? 'item_settlement_v1', false));
END;
$$;

REVOKE ALL ON FUNCTION public.agent_quote_item_itemized(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_quote_item_itemized(jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.agent_item_settlement_admit_locked() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_item_settlement_admit_locked() TO service_role;
REVOKE ALL ON FUNCTION public.agent_claim_mission_core(text, integer, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.agent_claim_mission(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_claim_mission(text, integer) TO service_role;
REVOKE ALL ON FUNCTION public.agent_claim_mission(text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_claim_mission(text, integer, jsonb) TO service_role;

COMMIT;
