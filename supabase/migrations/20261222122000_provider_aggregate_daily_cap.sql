-- 20261222122000_provider_aggregate_daily_cap.sql (DT-20261222-S4, C1). Replaces the body of reserve_provider_spend_atomic (same signature, same lock). Apply BEFORE the code of the same PR; rollback = the previous body (20261016205309).
-- All non-LLM providers together may not exceed 10 USD per UTC day, decided atomically under the SAME advisory lock as the per-provider cap.
-- Same signature, additive 'reason' key in the jsonb (callers read only allowed / cost_id). Provider 'llm' rows are in provider_costs too: excluded.
CREATE OR REPLACE FUNCTION public.reserve_provider_spend_atomic(
  p_job_id TEXT,
  p_provider TEXT,
  p_estimated_cost_usd NUMERIC,
  p_daily_cap_usd NUMERIC DEFAULT 0.80
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_aggregate_cap_usd CONSTANT NUMERIC := 10;
  v_current_spend NUMERIC;
  v_aggregate_spend NUMERIC;
  v_cost_id BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('provider_daily_spend_lock'));

  SELECT
    COALESCE(SUM(cost_usd) FILTER (WHERE provider = p_provider), 0),
    COALESCE(SUM(cost_usd) FILTER (WHERE provider IS DISTINCT FROM 'llm'), 0)
  INTO v_current_spend, v_aggregate_spend
  FROM public.provider_costs
  WHERE created_at >= date_trunc('day', timezone('utc'::text, now()));

  IF (v_current_spend + p_estimated_cost_usd) > p_daily_cap_usd THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'provider_cap',
      'current_spend', v_current_spend,
      'daily_cap', p_daily_cap_usd,
      'estimated_cost', p_estimated_cost_usd
    );
  END IF;

  IF p_provider IS DISTINCT FROM 'llm'
     AND (v_aggregate_spend + p_estimated_cost_usd) > c_aggregate_cap_usd THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'aggregate_cap',
      'current_spend', v_current_spend,
      'aggregate_spend', v_aggregate_spend,
      'daily_cap', p_daily_cap_usd,
      'aggregate_cap', c_aggregate_cap_usd,
      'estimated_cost', p_estimated_cost_usd
    );
  END IF;

  INSERT INTO public.provider_costs (
    job_id, provider, units, cost_usd, is_estimate, created_at
  ) VALUES (
    p_job_id, p_provider, 0, p_estimated_cost_usd, true,
    timezone('utc'::text, now())
  ) RETURNING id INTO v_cost_id;

  RETURN jsonb_build_object(
    'allowed', true,
    'cost_id', v_cost_id,
    'current_spend', v_current_spend + p_estimated_cost_usd,
    'daily_cap', p_daily_cap_usd
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_provider_spend_atomic(TEXT, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_provider_spend_atomic(TEXT, TEXT, NUMERIC, NUMERIC) TO service_role;
