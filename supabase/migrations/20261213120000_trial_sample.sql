-- DT-20261213-trial-points PR-C1: the sample continuation in SQL (PLAN v2.1 §C3, §C5 SQL proof, §C6; CTO D-0622).
-- Not applied by the author: CTO applies after HoCR GREEN + QA PASS. Rollback: handoff rollback.sql (the 20261204010000
-- finalize body, then the new functions and the trigger dropped).
--
-- 1. sample_terms: the money facts of a sample, read from the receipt and the ledger only (never from the customer).
-- 2. continue_sample_atomic: ONE transaction creates the continuation mission, queued WITH its marker.
-- 3. sample_continuation_status: the card's read of the same facts.
-- 4. finalize_agent_delivery_atomic: the 20261204010000 body byte for byte plus ONE branch (C6: cumulative rounding).
-- 5. missions_keep_sample_continuation: a plan update may never add, drop or change the marker (the last defence).
-- Every function: service_role only; anon and authenticated get no EXECUTE.

-- 1. The terms of a sample (the source mission's pin and its job). The proof is complete only when the receipt holds
-- one non-empty key row per billable row, no key in two rows, the keys' sha, at most 5,000 rows, and the charge the
-- receipt states is the charge the ledger holds. The sample time is the receipt's created_at: the receipt is written
-- in the same transaction as the chg_ row (finalize), so it is the chg_ time, and it exists when the sample charged 0.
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
  RETURN jsonb_build_object('complete', true, 'user_id', r.user_id, 'at', r.created_at,
    'prior_rows', r.billable_units, 'prior_charged', r.charged_credits,
    'rows', v_full_rows - r.billable_units, 'unit_points', v_unit, 'full_price_points', v_full_price,
    'remainder_points', v_full_price - r.charged_credits, 'proof_sha', r.binding ->> 'sample_keys_sha');
END;
$$;

-- 2. The continuation, in ONE transaction (P0-4): the marker is inside the claimable row, so no committed state has a
-- queued continuation without it. A replay returns the same id; a failed insert leaves nothing.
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
  v_existing text;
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
  SELECT m.id INTO v_existing FROM public.missions m WHERE m.id = v_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', true);
  END IF;

  v_terms := public.sample_terms(v_plan -> 'price_pin', v_job);
  IF v_terms -> 'complete' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN jsonb_build_object('ok', false, 'reason', CASE WHEN v_terms ->> 'reason' = 'not_eligible' THEN 'not_eligible' ELSE 'sample_proof_missing' END);
  END IF;
  -- a paid top-up AFTER the sample (server-checked; a top-up before it never counts)
  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = p_user_id AND l.type = 'topup'
                 AND l.created_at > (v_terms ->> 'at')::timestamptz) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_topup');
  END IF;
  IF (v_terms ->> 'rows')::integer <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'nothing_left');
  END IF;

  INSERT INTO public.missions (id, user_id, created_by, request_text, status, plan)
  VALUES (v_id, p_user_id, p_user_id, v_request, 'queued', jsonb_build_object('sampleContinuation', jsonb_build_object(
    'of', p_source_id, 'rows', (v_terms ->> 'rows')::integer, 'unit_points', v_terms -> 'unit_points',
    'full_price_points', v_terms -> 'full_price_points', 'prior_rows', v_terms -> 'prior_rows',
    'prior_charged', v_terms -> 'prior_charged', 'remainder_points', v_terms -> 'remainder_points',
    'proof_sha', v_terms -> 'proof_sha')));
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'replayed', false);
END;
$$;

-- 3. The card's read (C5): complete only when a continuation can be offered; the top-up is reported, not required.
CREATE OR REPLACE FUNCTION public.sample_continuation_status(p_source_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user uuid;
  v_status text;
  v_plan jsonb;
  v_job text;
  v_terms jsonb;
BEGIN
  SELECT m.user_id, m.status, m.plan, m.job_id INTO v_user, v_status, v_plan, v_job
  FROM public.missions m WHERE m.id = p_source_id;
  IF NOT FOUND OR v_status IS DISTINCT FROM 'completed' OR v_job IS NULL
     OR v_plan -> 'price_pin' ->> 'kind' IS DISTINCT FROM 'sample' THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'not_eligible');
  END IF;
  v_terms := public.sample_terms(v_plan -> 'price_pin', v_job);
  IF v_terms -> 'complete' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN v_terms - 'detail';
  END IF;
  IF (v_terms ->> 'rows')::integer <= 0 THEN
    RETURN jsonb_build_object('complete', false, 'reason', 'nothing_left');
  END IF;
  RETURN jsonb_build_object('complete', true, 'rows', v_terms -> 'rows', 'remainder_points', v_terms -> 'remainder_points',
    'prior_rows', v_terms -> 'prior_rows', 'prior_charged', v_terms -> 'prior_charged', 'unit_points', v_terms -> 'unit_points',
    'full_price_points', v_terms -> 'full_price_points',
    'topped_up', EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.user_id = v_user AND l.type = 'topup'
                         AND l.created_at > (v_terms ->> 'at')::timestamptz));
END;
$$;

-- 4. finalize: 20261204010000 byte for byte, plus the C6 branch (marked C6). A continuation is charged
-- ceil((S + d) x u) - C, never above its remainder, so sample + continuation = ceil((S + d) x u) <= P for every d.
-- Since ceil(a + b) <= ceil(a) + ceil(b), the branch only lowers a charge; every other mission takes the old path.
CREATE OR REPLACE FUNCTION public.finalize_agent_delivery_atomic(
  p_mission_id text, p_worker_id text, p_delivery jsonb, p_mode text, p_trial_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  ctx record;
  a public.agent_delivery_attempts%ROWTYPE;
  r public.agent_delivery_receipts%ROWTYPE;
  v_job_id text;
  v_result jsonb;
  v_count int := 0;
  v_billed int := 0;
  v_cap constant numeric := 25000;
  v_charge numeric := 0;
  v_expected numeric := 0;
  v_disposition text := 'released';
  v_prefix text;
  v_csv_path text;
  v_xlsx_path text;
  v_stage jsonb;
  v_price jsonb;
  v_weights jsonb;
  v_split jsonb;
  v_weighted boolean := false;
  v_num numeric;
  v_den numeric;
  v_sold numeric;
  v_cont jsonb; -- C6
  v_release_reason text := 'تعذّر حفظ ملفات النتيجة، فعاد الحجز المؤقت كاملًا.';
BEGIN
  SELECT * INTO ctx FROM public.agent_delivery_lock(p_mission_id, p_worker_id);
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','unowned_or_unlinked'); END IF;
  v_job_id := (ctx.job).id;
  SELECT * INTO r FROM public.agent_delivery_receipts WHERE job_id = v_job_id;
  IF FOUND THEN
    IF (p_mode = 'deliver' AND p_delivery IS NOT DISTINCT FROM r.binding AND r.binding IS NOT NULL)
       OR (p_mode = 'release_unsettled' AND p_delivery IS NULL) THEN
      RETURN jsonb_build_object('success',true,'kind',r.disposition,'charged_credits',r.charged_credits,
        'refunded_credits',r.refunded_credits,'replayed',true,'receipt',public.agent_delivery_receipt_json(r));
    END IF;
    RETURN jsonb_build_object('success',false,'error','receipt_conflict');
  END IF;

  SELECT * INTO a FROM public.agent_delivery_attempts WHERE job_id = v_job_id;
  IF NOT FOUND OR a.mission_id IS DISTINCT FROM p_mission_id OR p_trial_id IS NULL
     OR a.trial_id IS DISTINCT FROM p_trial_id OR a.trial_worker IS DISTINCT FROM p_worker_id THEN
    RETURN jsonb_build_object('success',false,'error','expired_trial');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'res_' || v_job_id AND job_id = v_job_id
                 AND user_id = (ctx.job).user_id AND type = 'reserve' AND delta = -(ctx.job).reserved_credits)
     OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'chg_' || v_job_id)
     OR (ctx.job).status = 'completed' THEN
    RETURN jsonb_build_object('success',false,'error','unbound_money');
  END IF;

  IF p_mode = 'release_unsettled' THEN
    IF p_delivery IS NOT NULL OR a.phase <> 'release_only' OR a.trial_mode IS DISTINCT FROM 'release_unsettled' THEN
      RETURN jsonb_build_object('success',false,'error','not_release_trial');
    END IF;
  ELSIF p_mode = 'deliver' THEN
    IF a.phase <> 'verifying' OR a.trial_mode IS DISTINCT FROM 'verify' OR NOT a.trial_verified
       OR a.delivery IS NULL OR a.delivery IS DISTINCT FROM p_delivery
       OR (ctx.job).status IS DISTINCT FROM 'running' OR (ctx.job).step IS DISTINCT FROM 0
       OR EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'rel_' || v_job_id) THEN
      RETURN jsonb_build_object('success',false,'error','delivery_binding_mismatch');
    END IF;
    IF NOT COALESCE(p_delivery -> 'version' = '1'::jsonb
      AND p_delivery ->> 'physical_units' ~ '^[0-9]{1,5}$' AND p_delivery ->> 'billable_units' ~ '^[0-9]{1,5}$'
      AND p_delivery ->> 'cost_usd' ~ '^[0-9]{1,9}(\.[0-9]{1,6})?$'
      AND jsonb_typeof(p_delivery -> 'counts') = 'object', false) THEN
      RETURN jsonb_build_object('success',false,'error','invalid_delivery');
    END IF;
    v_count := (p_delivery ->> 'physical_units')::integer;
    v_billed := (p_delivery ->> 'billable_units')::integer;
    IF v_billed > v_count OR v_count > (ctx.job).target_volume_max
       OR EXISTS (SELECT 1 FROM jsonb_each_text(p_delivery -> 'counts') WHERE value !~ '^[0-9]{1,5}$' OR value IS NULL) THEN
      RETURN jsonb_build_object('success',false,'error','invalid_counts');
    END IF;
    IF v_count <> COALESCE((SELECT sum(value::integer) FROM jsonb_each_text(p_delivery -> 'counts')),0) THEN
      RETURN jsonb_build_object('success',false,'error','invalid_counts');
    END IF;
    IF v_count = 0 THEN
      IF a.candidate -> 'empty' IS DISTINCT FROM 'true'::jsonb OR p_delivery ->> 'xlsx_sha' IS NOT NULL
         OR p_delivery ->> 'csv_sha' IS NOT NULL OR p_delivery ->> 'xlsx_path' IS NOT NULL
         OR p_delivery ->> 'csv_path' IS NOT NULL THEN
        RETURN jsonb_build_object('success',false,'error','invalid_empty_output');
      END IF;
    ELSE
      IF NOT COALESCE(p_delivery ->> 'xlsx_sha' ~ '^[0-9a-f]{64}$' AND p_delivery ->> 'csv_sha' ~ '^[0-9a-f]{64}$', false) THEN
        RETURN jsonb_build_object('success',false,'error','invalid_output_hash');
      END IF;
      v_prefix := (ctx.job).user_id::text || '/' || v_job_id || '/sealed/' || (p_delivery ->> 'xlsx_sha');
      v_xlsx_path := v_prefix || '/result.xlsx';
      v_csv_path := v_prefix || '/result.csv';
      IF p_delivery ->> 'xlsx_path' IS DISTINCT FROM v_xlsx_path OR p_delivery ->> 'csv_path' IS DISTINCT FROM v_csv_path THEN
        RETURN jsonb_build_object('success',false,'error','invalid_output_path');
      END IF;
    END IF;
    v_release_reason := COALESCE(p_delivery ->> 'release_reason', 'لم يُسلَّم شيء من هذه المهمة، فعاد الحجز المؤقت كاملًا.');

    v_stage := NULLIF(p_delivery -> 'stage_units','null'::jsonb);
    v_price := ctx.quote_item -> 'stageUnitsPoints';
    IF v_price IS NOT NULL AND v_billed > 0 THEN
      IF NOT COALESCE(v_stage ->> 'base' ~ '^[0-9]{1,5}$' AND v_stage ->> 'estimated' ~ '^[0-9]{1,5}$', false) THEN
        RETURN jsonb_build_object('success',false,'error','invalid_stage_counts');
      END IF;
      IF (v_stage ->> 'base')::integer + (v_stage ->> 'estimated')::integer <> v_billed THEN
        RETURN jsonb_build_object('success',false,'error','invalid_stage_counts');
      END IF;
      v_expected := ceil((v_stage ->> 'base')::numeric * (v_price ->> 'base')::numeric
        + (v_stage ->> 'estimated')::numeric * (v_price ->> 'estimated')::numeric);
    ELSE
      IF v_price IS NULL AND v_stage IS NOT NULL THEN
        RETURN jsonb_build_object('success',false,'error','unexpected_stage_counts');
      END IF;
      v_expected := ceil(v_billed * (ctx.job).unit_price);
      -- DT-20261203-blended-settle (D-0429), THE ONE NEW BRANCH: a quote sealed with per-stage weights and a delivery that states the billable rows of each stage settle by weight. Weights that are not
      -- well formed, or a delivery from a worker that does not state the split, settle on the one unit exactly as before (never refused, so no job is stuck). A split that IS stated for well-formed
      -- weights must be exact (known stages, whole numbers, none above the stage's rows in the file, the sum = the billed rows), else nothing is written.
      -- (The worker states the split only when it lowers the charge, so a full delivery keeps the manifest, the functions and the ledger rows of before.)
      v_weights := ctx.quote_item -> 'stageWeights';
      v_split := p_delivery -> 'stage_billable';
      -- fix 1: a delivery that does not state the split (a manifest of a worker from before it) under a quote sealed with weights is still settled by weight when the split is certain: every delivered row
      -- billed (billable = physical), so each stage's billable rows are its rows in the file. Counts that are not all weighted stages with whole numbers leave it on the one unit (never refused).
      IF v_split IS NULL AND v_billed = v_count AND jsonb_typeof(v_weights) = 'object' AND jsonb_typeof(p_delivery -> 'counts') = 'object'
         AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(p_delivery -> 'counts') e WHERE NOT (v_weights ? e.key) OR e.value IS NULL OR e.value !~ '^[0-9]{1,5}$')
         AND (SELECT COALESCE(sum(e.value::integer), 0) FROM jsonb_each_text(p_delivery -> 'counts') e) = v_billed THEN
        v_split := p_delivery -> 'counts';
      END IF;
      IF v_price IS NULL AND v_billed > 0 AND jsonb_typeof(v_weights) = 'object' AND jsonb_typeof(v_split) = 'object' THEN
        IF (SELECT count(*) FROM jsonb_each(v_weights)) >= 2
           AND NOT EXISTS (SELECT 1 FROM jsonb_each(v_weights) e WHERE NOT COALESCE(jsonb_typeof(e.value) = 'object'
             AND e.value ->> 'w' ~ '^[1-9][0-9]{0,15}$' AND e.value ->> 'rows' ~ '^[1-9][0-9]{0,8}$', false))
           AND (ctx.job).unit_price * 1000000 = trunc((ctx.job).unit_price * 1000000) THEN
          v_weighted := (SELECT sum((e.value ->> 'rows')::numeric) FROM jsonb_each(v_weights) e) = (ctx.job).target_volume_max;
        END IF;
      END IF;
      IF v_weighted THEN
        IF EXISTS (SELECT 1 FROM jsonb_each_text(v_split) e WHERE NOT (v_weights ? e.key) OR e.value IS NULL OR e.value !~ '^[0-9]{1,5}$') THEN
          RETURN jsonb_build_object('success',false,'error','invalid_stage_counts');
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_each_text(v_split) e WHERE e.value::integer > COALESCE((p_delivery -> 'counts' ->> e.key)::integer, 0))
           OR (SELECT COALESCE(sum(e.value::integer), 0) FROM jsonb_each_text(v_split) e) <> v_billed THEN
          RETURN jsonb_build_object('success',false,'error','invalid_stage_counts');
        END IF;
        SELECT sum(COALESCE((v_split ->> e.key)::numeric, 0) * (e.value ->> 'w')::numeric), sum((e.value ->> 'rows')::numeric * (e.value ->> 'w')::numeric),
               sum((e.value ->> 'rows')::numeric)
          INTO v_num, v_den, v_sold FROM jsonb_each(v_weights) e;
        -- ceil(unit x D x num / den) in whole millionths of a point: an exact integer division, no fraction is rounded
        v_expected := div((ctx.job).unit_price * 1000000 * v_sold * v_num + 1000000 * v_den - 1, 1000000 * v_den);
        -- only a LOWER charge goes the weighted way; any other delivery (full, the same share everywhere, the cheaper stage short) is settled by settle_job_atomic exactly as before
        IF v_expected >= ceil(v_billed * (ctx.job).unit_price) THEN
          v_weighted := false;
          v_expected := ceil(v_billed * (ctx.job).unit_price);
        END IF;
      END IF;
    END IF;
    -- C6 (DT-20261213-trial-points PLAN §C6, P0-6): a sample continuation (the marker continue_sample_atomic wrote; the
    -- trigger keeps it) is charged by cumulative rounding. No stage or weighted pricing with it, and a marker that is not
    -- well formed refuses before anything is written (fail closed).
    v_cont := (ctx.mission).plan -> 'sampleContinuation';
    IF v_cont IS NOT NULL THEN
      IF v_price IS NOT NULL OR v_stage IS NOT NULL OR v_weighted OR NOT COALESCE(jsonb_typeof(v_cont) = 'object'
         AND jsonb_typeof(v_cont -> 'prior_rows') = 'number' AND v_cont ->> 'prior_rows' ~ '^[0-9]{1,5}$'
         AND jsonb_typeof(v_cont -> 'prior_charged') = 'number' AND v_cont ->> 'prior_charged' ~ '^[0-9]{1,9}$'
         AND jsonb_typeof(v_cont -> 'remainder_points') = 'number' AND v_cont ->> 'remainder_points' ~ '^[0-9]{1,9}$'
         AND jsonb_typeof(v_cont -> 'unit_points') = 'number' AND v_cont ->> 'unit_points' ~ '^[0-9]{1,9}(\.[0-9]{1,6})?$'
         AND v_cont ->> 'unit_points' !~ '^0+(\.0+)?$', false) THEN
        RETURN jsonb_build_object('success',false,'error','invalid_sample_continuation');
      END IF;
      v_expected := greatest(0, least(ceil(((v_cont ->> 'prior_rows')::numeric + v_billed) * (v_cont ->> 'unit_points')::numeric)
        - (v_cont ->> 'prior_charged')::numeric, (v_cont ->> 'remainder_points')::numeric));
    END IF;
    v_expected := least(v_expected, ceil(v_billed * (ctx.job).unit_price), (ctx.job).reserved_credits, v_cap);
    v_result := public.complete_chunk(v_job_id,0,'completed',v_billed,(p_delivery ->> 'cost_usd')::numeric);
    IF v_result -> 'success' IS DISTINCT FROM 'true'::jsonb OR v_result -> 'already_completed' IS DISTINCT FROM 'false'::jsonb
       OR v_result ->> 'job_id' IS DISTINCT FROM v_job_id OR v_result -> 'delivered_units' IS DISTINCT FROM to_jsonb(v_billed) THEN
      RAISE EXCEPTION 'Unconfirmed delivery completion';
    END IF;
  ELSE
    RETURN jsonb_build_object('success',false,'error','invalid_mode');
  END IF;

  IF v_billed > 0 THEN
    v_disposition := 'settled';
    IF v_stage IS NOT NULL THEN
      v_result := public.settle_job_by_stage_atomic(v_job_id,v_stage,v_cap,v_csv_path);
    ELSIF v_weighted THEN
      v_result := public.settle_job_by_weights_atomic(v_job_id,v_split,v_cap,v_csv_path);
    ELSIF v_cont IS NOT NULL THEN -- C6: settle_job_atomic's own least(raw, reserved, cap) then charges exactly v_expected
      v_result := public.settle_job_atomic(v_job_id,least(v_cap,v_expected),v_csv_path);
    ELSE
      v_result := public.settle_job_atomic(v_job_id,v_cap,v_csv_path);
    END IF;
    IF v_result -> 'success' IS DISTINCT FROM 'true'::jsonb OR v_result -> 'already_settled' IS DISTINCT FROM 'false'::jsonb
       OR v_result ->> 'job_id' IS DISTINCT FROM v_job_id OR v_result -> 'charged_credits' IS DISTINCT FROM to_jsonb(v_expected) THEN
      RAISE EXCEPTION 'Unconfirmed delivery settlement';
    END IF;
    v_charge := v_expected;
  ELSE
    v_result := public.release_job_atomic(v_job_id,v_release_reason,true);
    IF v_result -> 'success' IS DISTINCT FROM 'true'::jsonb OR v_result ->> 'job_id' IS DISTINCT FROM v_job_id
       OR v_result -> 'released_credits' IS DISTINCT FROM to_jsonb((ctx.job).reserved_credits) THEN
      RAISE EXCEPTION 'Unconfirmed delivery release';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'rel_' || v_job_id AND job_id = v_job_id
                 AND user_id = (ctx.job).user_id AND type = 'release' AND delta = (ctx.job).reserved_credits)
     OR (v_charge = 0 AND EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'chg_' || v_job_id))
     OR (v_charge > 0 AND NOT EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = 'chg_' || v_job_id
       AND job_id = v_job_id AND user_id = (ctx.job).user_id AND type = 'charge' AND delta = -v_charge)) THEN
    RAISE EXCEPTION 'Delivery ledger verification failed';
  END IF;
  INSERT INTO public.agent_delivery_receipts (
    job_id, mission_id, user_id, disposition, snapshot_sha, xlsx_sha, csv_sha, xlsx_path, csv_path,
    physical_units, billable_units, charged_credits, refunded_credits, binding
  ) VALUES (
    v_job_id,p_mission_id,(ctx.job).user_id,v_disposition,p_delivery ->> 'snapshot_sha',p_delivery ->> 'xlsx_sha',
    p_delivery ->> 'csv_sha',v_xlsx_path,v_csv_path,v_count,v_billed,v_charge,(ctx.job).reserved_credits-v_charge,p_delivery
  ) RETURNING * INTO r;
  RETURN jsonb_build_object('success',true,'kind',r.disposition,'charged_credits',r.charged_credits,
    'refunded_credits',r.refunded_credits,'replayed',false,'receipt',public.agent_delivery_receipt_json(r));
END;
$$;

-- 5. The marker is born only at the insert above. A plan update that adds, drops or changes it is refused.
CREATE OR REPLACE FUNCTION public.missions_keep_sample_continuation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF (OLD.plan -> 'sampleContinuation') IS DISTINCT FROM (NEW.plan -> 'sampleContinuation') THEN
    RAISE EXCEPTION 'sample_continuation_locked';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sample_terms(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sample_terms(jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.continue_sample_atomic(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.continue_sample_atomic(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.sample_continuation_status(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sample_continuation_status(text) TO service_role;
REVOKE ALL ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.missions_keep_sample_continuation() FROM PUBLIC, anon, authenticated;

-- LAST: the trigger on missions (in a scratch run without the missions table only these two lines fail).
DROP TRIGGER IF EXISTS missions_keep_sample_continuation ON public.missions;
CREATE TRIGGER missions_keep_sample_continuation BEFORE UPDATE OF plan ON public.missions FOR EACH ROW EXECUTE FUNCTION public.missions_keep_sample_continuation();
