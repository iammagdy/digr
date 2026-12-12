-- NOT APPLIED. DT-20261212-iran-split-p0 A: the ONLY rollback of the item settlement (A-PLAN v3.1, HoCR r3 closure, D-0570). Ops and test 10d run this same file.
-- Run the four steps IN ORDER, each on its own. No money logic of its own: step 4 is the 20261204010000 finalizer body verbatim.
-- Migration 20261212020000 is NEVER removed: the guarded accept, agent_quote_item_itemized, agent_item_settlement_admit_locked, agent_item_settlement_ready(),
-- agent_claim_mission_core and both agent_claim_mission forms stay; the switch row stays {"on":false}; the 2 heartbeat columns stay. No ledger row is touched.

-- STEP 1: switch off. Always this UPDATE of the existing row (never DELETE + INSERT): it returns only after every in-flight itemized acceptance (which holds the
-- row FOR SHARE) has committed or rolled back. From here on every itemized acceptance gets settle_unavailable with no write.
UPDATE public.agent_settings SET value = '{"on":false}'::jsonb, updated_at = now() WHERE key = 'item_settlement_admission';

-- STEP 2: drain. Repeat until it returns 0, with AT LEAST ONE NEW WORKER still running (only the 3-argument claim takes these jobs).
-- Not drained = an accepted itemized quote whose job has no delivery receipt and is not a whole watchdog release (failed + rel_ = reserved_credits + no chg_).
-- A bare job status is never proof.
SELECT count(*) AS not_drained
FROM public.plans_quotes q
JOIN public.jobs j ON j.id = 'job_quote_' || md5(q.id)
WHERE q.status = 'accepted'
  AND public.agent_quote_item_itemized(q.items -> 0)
  AND NOT EXISTS (SELECT 1 FROM public.agent_delivery_receipts r WHERE r.job_id = j.id)
  AND NOT (j.status = 'failed'
           AND EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'rel_' || j.id AND l.type = 'release' AND l.delta = j.reserved_credits)
           AND NOT EXISTS (SELECT 1 FROM public.credit_ledger l WHERE l.id = 'chg_' || j.id));

-- STEP 3: revert the TS PR (web and worker). Old workers call the 2-argument claim (the guarded wrapper: legacy jobs only); old web calls the same-signature guarded accept.

-- STEP 4: the 20261204010000 finalizer body (verbatim), then drop the items settle. Nothing else is dropped or restored.
BEGIN;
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

REVOKE ALL ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) TO service_role;
DROP FUNCTION public.settle_job_by_items_atomic(text, jsonb, numeric, text);
COMMIT;
