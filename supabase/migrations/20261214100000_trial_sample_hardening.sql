-- DT-20261213-trial-points PR-D (O-TRIAL-PRE-ENFORCE): D-0623 sample_terms hardening + the C4b HoCR P2-1 re-arm.
-- Not applied by the author: CTO applies after HoCR GREEN + QA PASS, before the enforce switch.
-- Rollback: handoff rollback.sql (re-applies the two C1 bodies from 20261213120000 verbatim).
--
-- 1. sample_terms: the 20261213120000 body byte for byte plus ONE branch (D-0623): a valid proof whose billable rows
--    reach the pinned full rows is not complete ('nothing_left', detail 'too_many_rows'). A complete result always has
--    rows >= 1.
-- 2. continue_sample_atomic: the 20261213120000 body plus (a) 'nothing_left' passed through, (b) the marker built once,
--    (c) the re-arm: a continuation at the fixed id that was never approved (no job, no quote, no accepted quote),
--    belongs to the caller, ended unserved/cancelled/failed and holds no lease is queued again with the SAME marker,
--    after the SAME checks as a fresh creation. Anything else replays unchanged. Its old events and costs stay.
-- sample_continuation_status, finalize_agent_delivery_atomic and the trigger are not touched. No DDL, no DELETE.
-- Every function: service_role only; anon and authenticated get no EXECUTE.

CREATE OR REPLACE FUNCTION public.sample_terms(p_pin jsonb, p_job_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  r public.agent_delivery_receipts%ROWTYPE;
  v_keys jsonb;
  v_chg numeric;
  v_full_rows integer;
  v_full_price numeric;
  v_unit numeric;
BEGIN
  IF NOT COALESCE(jsonb_typeof(p_pin) = 'object' AND p_pin ->> 'kind' = 'sample'
     AND jsonb_typeof(p_pin -> 'full_rows') = 'number' AND p_pin ->> 'full_rows' ~ '^[1-9][0-9]{0,4}$'
     AND jsonb_typeof(p_pin -> 'full_price_points') = 'number' AND p_pin ->> 'full_price_points' ~ '^[0-9]{1,9}$'
     AND jsonb_typeof(p_pin -> 'unit_points') = 'number' AND p_pin ->> 'unit_points' ~ '^[0-9]{1,9}(\.[0-9]{1,6})?$', false) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'not_eligible');
  END IF;
  v_full_rows := (p_pin ->> 'full_rows')::integer;
  v_full_price := (p_pin ->> 'full_price_points')::numeric;
  v_unit := (p_pin ->> 'unit_points')::numeric;
  IF v_unit <= 0 OR p_job_id IS NULL THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'not_eligible');
  END IF;

  SELECT * INTO r FROM public.agent_delivery_receipts WHERE job_id = p_job_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'no_receipt');
  END IF;
  v_keys := r.binding -> 'sample_keys';
  IF NOT (r.disposition = 'settled' OR (r.disposition = 'released' AND r.billable_units = 0)) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'not_settled');
  END IF;
  IF r.billable_units > 5000 THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'too_large');
  END IF;
  IF NOT COALESCE(CASE WHEN jsonb_typeof(v_keys) = 'array' THEN jsonb_array_length(v_keys) = r.billable_units ELSE false END, false) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'keys_count');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_keys) AS row_keys(v)
             WHERE CASE WHEN jsonb_typeof(row_keys.v) = 'array' THEN jsonb_array_length(row_keys.v) = 0
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(row_keys.v) AS k(v)
                                WHERE jsonb_typeof(k.v) IS DISTINCT FROM 'string' OR length(k.v #>> '{}') = 0)
                   ELSE true END) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'keys_shape');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_keys) WITH ORDINALITY AS row_keys(v, n),
                         jsonb_array_elements_text(row_keys.v) AS k(key)
             GROUP BY k.key HAVING count(DISTINCT row_keys.n) > 1) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'keys_duplicate');
  END IF;
  IF NOT COALESCE(r.binding ->> 'sample_keys_sha' ~ '^[0-9a-f]{64}$', false) THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'sha_missing');
  END IF;
  SELECT -l.delta INTO v_chg FROM public.credit_ledger l
  WHERE l.id = 'chg_' || p_job_id AND l.job_id = p_job_id AND l.user_id = r.user_id AND l.type = 'charge';
  IF (v_chg IS NULL AND (r.charged_credits <> 0 OR EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'chg_' || p_job_id)))
     OR (v_chg IS NOT NULL AND v_chg <> r.charged_credits) OR v_full_price - r.charged_credits < 0 THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'sample_proof_missing', 'detail', 'amount_mismatch');
  END IF;
  IF r.billable_units >= v_full_rows THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'nothing_left', 'detail', 'too_many_rows');
  END IF;
  RETURN jsonb_build_object('complete', true, 'user_id', r.user_id, 'at', r.created_at,
    'prior_rows', r.billable_units, 'prior_charged', r.charged_credits,
    'rows', v_full_rows - r.billable_units, 'unit_points', v_unit, 'full_price_points', v_full_price,
    'remainder_points', v_full_price - r.charged_credits, 'proof_sha', r.binding ->> 'sample_keys_sha');
END;
$$;

-- 2. The continuation, in ONE transaction. A replay returns the same id; a failed insert leaves nothing. A never-approved
-- continuation that ended (unserved/cancelled/failed) is re-armed in place: same id, same marker, run columns cleared.
CREATE OR REPLACE FUNCTION public.continue_sample_atomic(p_source_id text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_status text;
  v_plan jsonb;
  v_job text;
  v_request text;
  v_terms jsonb;
  v_id text;
  v_ex_user uuid;
  v_ex_status text;
  v_ex_job text;
  v_ex_quote text;
  v_ex_lease timestamptz;
  v_ex_marker jsonb;
  v_rearm boolean := false;
  v_marker jsonb;
  v_count integer;
BEGIN
  IF p_source_id IS NULL OR p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_eligible');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sample_cont:' || p_source_id, 0));
  SELECT m.status, m.plan, m.job_id, m.request_text INTO v_status, v_plan, v_job, v_request
  FROM public.missions m WHERE m.id = p_source_id AND m.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_status IS DISTINCT FROM 'completed' OR v_job IS NULL
     OR v_plan -> 'price_pin' ->> 'kind' IS DISTINCT FROM 'sample' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_eligible');
  END IF;

  v_id := 'msn_' || left(encode(sha256(convert_to('sample-continue:' || p_source_id, 'UTF8')), 'hex'), 20);
  SELECT m.user_id, m.status, m.job_id, m.quote_id, m.lease_until, m.plan -> 'sampleContinuation'
    INTO v_ex_user, v_ex_status, v_ex_job, v_ex_quote, v_ex_lease, v_ex_marker
  FROM public.missions m WHERE m.id = v_id FOR UPDATE;
  IF FOUND THEN
    -- re-arm only a row that never moved money and is not running; everything else replays as before
    IF v_ex_user IS DISTINCT FROM p_user_id
       OR NOT COALESCE(v_ex_status IN ('unserved', 'cancelled', 'failed'), false)
       OR v_ex_job IS NOT NULL OR v_ex_quote IS NOT NULL
       OR (v_ex_lease IS NOT NULL AND v_ex_lease >= now())
       OR EXISTS (SELECT 1 FROM public.plans_quotes q WHERE q.user_id = p_user_id AND q.status = 'accepted'
                  AND q.items @> jsonb_build_array(jsonb_build_object('missionId', v_id))) THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true);
    END IF;
    v_rearm := true;
  END IF;

  v_terms := public.sample_terms(v_plan -> 'price_pin', v_job);
  IF v_terms -> 'complete' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN jsonb_build_object('ok', false, 'reason', CASE WHEN v_terms ->> 'reason' IN ('not_eligible', 'nothing_left') THEN v_terms ->> 'reason' ELSE 'sample_proof_missing' END);
  END IF;
  -- a paid top-up AFTER the sample (server-checked; a top-up before it never counts)
  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'
                 AND l.created_at > (v_terms ->> 'at')::timestamptz) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_topup');
  END IF;
  IF (v_terms ->> 'rows')::integer <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'nothing_left');
  END IF;

  v_marker := jsonb_build_object(
    'of', p_source_id, 'rows', (v_terms ->> 'rows')::integer, 'unit_points', v_terms -> 'unit_points',
    'full_price_points', v_terms -> 'full_price_points', 'prior_rows', v_terms -> 'prior_rows',
    'prior_charged', v_terms -> 'prior_charged', 'remainder_points', v_terms -> 'remainder_points',
    'proof_sha', v_terms -> 'proof_sha');

  IF v_rearm THEN
    -- the receipt and the ledger are immutable, so a different marker means tampering: fail closed (replay)
    IF v_ex_marker IS DISTINCT FROM v_marker THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true);
    END IF;
    UPDATE public.missions m SET status = 'queued', plan = jsonb_build_object('sampleContinuation', v_marker),
      plan_public = NULL, question_ar = NULL, summary_ar = NULL, error = NULL, worker_id = NULL, lease_until = NULL,
      reserved_points = NULL, unit_price_points = NULL, updated_at = now()
    WHERE m.id = v_id AND m.user_id = p_user_id
      AND m.status IN ('unserved', 'cancelled', 'failed')
      AND m.job_id IS NULL AND m.quote_id IS NULL
      AND (m.lease_until IS NULL OR m.lease_until < now());
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count IS DISTINCT FROM 1 THEN
      RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true);
    END IF;
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true, 'rearmed', true);
  END IF;

  INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan)
  VALUES (v_id, p_user_id, p_user_id, v_request, 'queued', jsonb_build_object('sampleContinuation', v_marker));
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.sample_terms(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sample_terms(jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.continue_sample_atomic(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.continue_sample_atomic(text, uuid) TO service_role;
