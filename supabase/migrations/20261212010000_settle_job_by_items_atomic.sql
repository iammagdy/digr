-- DT-20261212-iran-split-p0 A (A-PLAN v3.1 Step 3a-3c; D-0566/D-0570): a card of two or more items where an item is a tree (a follow-up stage) settles EACH ITEM at its own standalone price.
-- Before: such a card could only be one basket at one blended unit (10,860 booked for the historical 100/250/0 delivery, where the trees alone charge 6,371); it was fenced (D-0484).
--
-- (a) NEW settle_job_by_items_atomic: the body of settle_job_by_weights_atomic (20261204010000) with ONE change, marked below. The per-item contract is read from the accepted quote
--     (`items[0].itemSettlement`, sealed at approval by src/lib/agentMission/itemSettlement.ts, hash-bound) together with the mode lock (`stageUnitsPoints` = item_settlement_v1, so an OLDER finalizer refuses
--     every billed delivery of such a quote before any write). Per item: LEAST(ceil(u x D x sum(n x w) / (1e6 x sum(rows x w))), ceil(u x n / 1e6), reserve_i, cap), 0 when n = 0; the charge is
--     LEAST(the sum, the hold, the cap). NO grant: only the SECURITY DEFINER finalizer calls it (its counts always come from the verified, bound delivery).
-- (b) CREATE OR REPLACE finalize_agent_delivery_atomic: the 20261204010000 body with ONE new branch (marked) placed first, and one more ELSIF in the settle call. An itemized quote must come with an exact
--     `item_billable` (every contract key, whole numbers, none above min(physical, planned rows), sum = billed), else `invalid_item_settlement` before any write. A delivery that states `item_billable`
--     under any other quote: `unexpected_item_billable`. Every other quote takes the existing lines unchanged.
-- (c) agent_worker_heartbeat.caps / caps_at (additive, nullable) + agent_item_settlement_ready(): the switch `agent_settings.item_settlement_admission` is on AND a live worker exists AND every live
--     worker proved the producer in its last beat. The switch row is absent after the apply: admission starts CLOSED.
--
-- Idempotent (CREATE OR REPLACE, ADD COLUMN IF NOT EXISTS, REVOKE/GRANT), forward-only, no data rewritten. NOT APPLIED by the team: the owner applies it, then 20261212020000, BEFORE the TS deploy.
-- Rollback (v3.1): docs/proposals/agent-worker/item-settlement-rollback.sql (switch off -> drain -> revert TS -> the 20261204010000 finalizer + DROP settle_job_by_items_atomic). 20261212020000 stays.
BEGIN;

CREATE OR REPLACE FUNCTION public.settle_job_by_items_atomic(p_job_id text, p_units jsonb, p_points_cap numeric DEFAULT 25000, p_result_file_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_job RECORD;
  v_raw_charge NUMERIC;
  v_final_charge NUMERIC;
  v_rel_exists BOOLEAN;
  v_chg_exists BOOLEAN;
  v_quote public.plans_quotes%ROWTYPE;
  v_item jsonb;
  v_contract jsonb;
  v_ok boolean;
  v_keys bigint;
  v_distinct bigint;
  v_rows numeric;
  v_reserve numeric;
BEGIN
  SELECT * INTO v_job
  FROM public.jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job % not found', p_job_id;
  END IF;

  IF v_job.status = 'completed' THEN
    RETURN jsonb_build_object(
      'success', true,
      'already_settled', true,
      'job_id', p_job_id,
      'charged_credits', v_job.charged_credits,
      'delivered_units', v_job.delivered_units
    );
  END IF;

  IF v_job.status != 'running' THEN
    RAISE EXCEPTION 'Cannot settle job % with status % (must be running)', p_job_id, v_job.status;
  END IF;

  IF v_job.lease_until IS NOT NULL AND v_job.lease_until > timezone('utc'::text, now()) THEN
    IF v_job.current_cursor = 'completed' OR
       COALESCE(v_job.delivered_units, 0) >= v_job.target_volume_max THEN
      UPDATE public.jobs
      SET lease_until = NULL,
          updated_at = timezone('utc'::text, now())
      WHERE id = p_job_id;
    ELSE
      RAISE EXCEPTION 'Cannot settle job % while active chunk lease is held until %', p_job_id, v_job.lease_until;
    END IF;
  END IF;

  IF v_job.unit_price IS NULL OR v_job.unit_price <= 0 THEN
    RAISE EXCEPTION 'Job % has invalid unit_price: %', p_job_id, v_job.unit_price;
  END IF;

  IF v_job.reserved_credits IS NULL OR v_job.reserved_credits <= 0 THEN
    RAISE EXCEPTION 'Job % has invalid reserved_credits', p_job_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.credit_ledger WHERE id = ('res_' || p_job_id)) THEN
    RAISE EXCEPTION 'Reserve record res_% does not exist for job %', p_job_id, p_job_id;
  END IF;

  -- THE ONLY NEW PART (DT-20261212-iran-split-p0 A), checked BEFORE any ledger row is written: the billable rows of each stage come from the caller (the finalizer: the bound delivery), the CONTRACT of
  -- each item comes from the accepted quote the job was created from (server-built and hash-bound: the caller cannot set it). Every test is written NOT COALESCE(<ok>, false), so a NULL refuses.
  SELECT * INTO v_quote FROM public.plans_quotes
  WHERE 'job_quote_' || md5(id) = p_job_id AND user_id = v_job.user_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Accepted quote for job % not found', p_job_id; END IF;
  IF v_quote.status <> 'accepted' THEN RAISE EXCEPTION 'Quote for job % is not accepted', p_job_id; END IF;
  v_item := v_quote.items -> 0;
  v_contract := v_item -> 'itemSettlement';
  -- the contract: v 1, two or more items, each with unit_micro, reserve and stages (key -> w, rows), all positive whole numbers; stage keys unique across items; the rows add up to the job's volume and
  -- the reserves to the hold; no per-stage weights; the mode lock in stageUnitsPoints (exact)
  v_ok := COALESCE(v_contract -> 'v' = '1'::jsonb AND jsonb_typeof(v_contract -> 'items') = 'array' AND jsonb_array_length(v_contract -> 'items') >= 2
    AND v_item -> 'stageWeights' IS NULL AND v_item -> 'stageUnitsPoints' = '{"base":"item_settlement_v1","estimated":"item_settlement_v1"}'::jsonb, false);
  IF v_ok THEN
    v_ok := NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE NOT COALESCE(jsonb_typeof(i) = 'object'
      AND i ->> 'unit_micro' ~ '^[1-9][0-9]{0,15}$' AND i ->> 'reserve' ~ '^[1-9][0-9]{0,8}$' AND jsonb_typeof(i -> 'stages') = 'object', false));
  END IF;
  IF v_ok THEN
    v_ok := NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE NOT EXISTS (SELECT 1 FROM jsonb_each(i -> 'stages')))
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e WHERE NOT COALESCE(jsonb_typeof(e.value) = 'object'
        AND e.value ->> 'w' ~ '^[1-9][0-9]{0,15}$' AND e.value ->> 'rows' ~ '^[1-9][0-9]{0,8}$', false));
  END IF;
  IF v_ok THEN
    SELECT count(*), count(DISTINCT e.key), sum((e.value ->> 'rows')::numeric) INTO v_keys, v_distinct, v_rows
      FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e;
    SELECT sum((i ->> 'reserve')::numeric) INTO v_reserve FROM jsonb_array_elements(v_contract -> 'items') i;
    v_ok := COALESCE(v_keys = v_distinct AND v_rows = v_job.target_volume_max::numeric AND v_reserve = v_job.reserved_credits, false);
  END IF;
  IF NOT COALESCE(v_ok, false) THEN
    RAISE EXCEPTION 'Quote for job % has no item settlement', p_job_id;
  END IF;
  -- the billable rows per stage: an object whose keys are EXACTLY the contract's stages, whole numbers of at most 5 digits, none above the stage's planned rows, adding up to the rows the job recorded
  IF NOT COALESCE(jsonb_typeof(p_units) = 'object', false)
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_units) u(key) WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE (i -> 'stages') ? u.key))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e WHERE NOT COALESCE(CASE WHEN jsonb_typeof(p_units -> e.key) = 'number'
       AND p_units ->> e.key ~ '^[0-9]{1,5}$' THEN (p_units ->> e.key)::numeric <= (e.value ->> 'rows')::numeric ELSE false END, false)) THEN
    RAISE EXCEPTION 'Invalid delivered units per item for job %', p_job_id;
  END IF;
  IF NOT COALESCE((SELECT sum((p_units ->> e.key)::numeric) FROM jsonb_object_keys(p_units) e(key)) = COALESCE(v_job.delivered_units, 0), false) THEN
    RAISE EXCEPTION 'Delivered units per item do not match job %', p_job_id;
  END IF;


  SELECT EXISTS(
    SELECT 1 FROM public.credit_ledger WHERE id = ('rel_' || p_job_id)
  ) INTO v_rel_exists;

  IF NOT v_rel_exists THEN
    INSERT INTO public.credit_ledger (
      id,
      user_id,
      delta,
      type,
      job_id,
      note,
      created_at
    )
    VALUES (
      'rel_' || p_job_id,
      v_job.user_id,
      v_job.reserved_credits,
      'release',
      p_job_id,
      'إرجاع الحجز عند التسوية النهائية للمهمة',
      timezone('utc'::text, now())
    );
  END IF;

  -- the charge: each item at its OWN standalone settlement, LEAST(ceil(u x D x sum(n x w) / (1e6 x sum(rows x w))), ceil(u x n / 1e6), reserve_i, cap) as exact integer divisions (0 for an item that
  -- delivered nothing), summed; never above the hold or the cap (below). No card-wide one-unit term: a global ceiling cannot stand in for per-item ceilings
  SELECT COALESCE(sum(CASE WHEN t.n = 0 THEN 0 ELSE LEAST(div(t.u * t.d * t.num + 1000000 * t.den - 1, 1000000 * t.den), div(t.u * t.n + 1000000 - 1, 1000000), t.reserve, p_points_cap) END), 0)
    INTO v_raw_charge
    FROM (SELECT i.ord, (i.value ->> 'unit_micro')::numeric AS u, (i.value ->> 'reserve')::numeric AS reserve,
                 sum((p_units ->> e.key)::numeric) AS n, sum((e.value ->> 'rows')::numeric) AS d,
                 sum((p_units ->> e.key)::numeric * (e.value ->> 'w')::numeric) AS num, sum((e.value ->> 'rows')::numeric * (e.value ->> 'w')::numeric) AS den
            FROM jsonb_array_elements(v_contract -> 'items') WITH ORDINALITY AS i(value, ord), jsonb_each(i.value -> 'stages') e
           GROUP BY i.ord, i.value) t;
  v_final_charge := LEAST(v_raw_charge, v_job.reserved_credits, p_points_cap);

  SELECT EXISTS(
    SELECT 1 FROM public.credit_ledger WHERE id = ('chg_' || p_job_id)
  ) INTO v_chg_exists;

  IF NOT v_chg_exists AND v_final_charge > 0 THEN
    INSERT INTO public.credit_ledger (
      id,
      user_id,
      delta,
      type,
      job_id,
      note,
      created_at
    )
    VALUES (
      'chg_' || p_job_id,
      v_job.user_id,
      -v_final_charge,
      'charge',
      p_job_id,
      'خصم تكلفة النتائج المسلمة',
      timezone('utc'::text, now())
    );
  END IF;

  UPDATE public.jobs
  SET status = 'completed',
      charged_credits = v_final_charge,
      result_file_id = COALESCE(p_result_file_id, result_file_id),
      lease_until = NULL,
      updated_at = timezone('utc'::text, now())
  WHERE id = p_job_id;

  RETURN jsonb_build_object(
    'success', true,
    'already_settled', false,
    'job_id', p_job_id,
    'user_id', v_job.user_id,
    'reserved_credits', v_job.reserved_credits,
    'charged_credits', v_final_charge,
    'delivered_units', v_job.delivered_units,
    'stage_units', p_units
  );
END;
$function$;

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
  v_itemized boolean := false;
  v_items jsonb;
  v_contract jsonb;
  v_ok boolean;
  v_keys bigint;
  v_distinct bigint;
  v_rows numeric;
  v_reserve numeric;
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
    -- DT-20261212-iran-split-p0 A, THE ONE NEW BRANCH (placed first): a quote sealed with an item contract OR the mode lock is itemized. Its delivery must state `item_billable` exactly (every contract key,
    -- whole numbers, none above min(physical, planned rows), physical counts outside the contract only at 0, sum = billed), for a zero delivery too; anything else returns invalid_item_settlement
    -- BEFORE complete_chunk (no write at all). The charge is each item's standalone settlement summed, LEAST(that, the hold, the cap): NO ceil(billed x unit) term.
    v_itemized := COALESCE(ctx.quote_item ? 'itemSettlement', false) OR COALESCE(ctx.quote_item -> 'stageUnitsPoints' = '{"base":"item_settlement_v1","estimated":"item_settlement_v1"}'::jsonb, false);
    IF NOT v_itemized AND p_delivery ? 'item_billable' THEN
      RETURN jsonb_build_object('success',false,'error','unexpected_item_billable');
    END IF;
    IF v_itemized THEN
      v_items := p_delivery -> 'item_billable';
      v_contract := ctx.quote_item -> 'itemSettlement';
      -- the mode is checked apart from the contract: one without the other refuses (the contract check below requires both)
      v_ok := COALESCE(v_contract -> 'v' = '1'::jsonb AND jsonb_typeof(v_contract -> 'items') = 'array' AND jsonb_array_length(v_contract -> 'items') >= 2
        AND ctx.quote_item -> 'stageWeights' IS NULL AND ctx.quote_item -> 'stageUnitsPoints' = '{"base":"item_settlement_v1","estimated":"item_settlement_v1"}'::jsonb, false);
      IF v_ok THEN
        v_ok := NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE NOT COALESCE(jsonb_typeof(i) = 'object'
          AND i ->> 'unit_micro' ~ '^[1-9][0-9]{0,15}$' AND i ->> 'reserve' ~ '^[1-9][0-9]{0,8}$' AND jsonb_typeof(i -> 'stages') = 'object', false));
      END IF;
      IF v_ok THEN
        v_ok := NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE NOT EXISTS (SELECT 1 FROM jsonb_each(i -> 'stages')))
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e WHERE NOT COALESCE(jsonb_typeof(e.value) = 'object'
            AND e.value ->> 'w' ~ '^[1-9][0-9]{0,15}$' AND e.value ->> 'rows' ~ '^[1-9][0-9]{0,8}$', false));
      END IF;
      IF v_ok THEN
        SELECT count(*), count(DISTINCT e.key), sum((e.value ->> 'rows')::numeric) INTO v_keys, v_distinct, v_rows
          FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e;
        SELECT sum((i ->> 'reserve')::numeric) INTO v_reserve FROM jsonb_array_elements(v_contract -> 'items') i;
        v_ok := COALESCE(v_keys = v_distinct AND v_rows = (ctx.job).target_volume_max::numeric AND v_reserve = (ctx.job).reserved_credits, false);
      END IF;
      v_ok := COALESCE(v_ok AND v_stage IS NULL AND jsonb_typeof(v_items) = 'object', false);
      IF v_ok THEN
        v_ok := NOT EXISTS (SELECT 1 FROM jsonb_object_keys(v_items) u(key) WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE (i -> 'stages') ? u.key))
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i, jsonb_each(i -> 'stages') e WHERE NOT COALESCE(CASE WHEN jsonb_typeof(v_items -> e.key) = 'number' AND v_items ->> e.key ~ '^[0-9]{1,5}$'
            THEN (v_items ->> e.key)::integer <= LEAST(COALESCE(p_delivery -> 'counts' ->> e.key, '0')::integer, (e.value ->> 'rows')::integer) ELSE false END, false))
          AND NOT EXISTS (SELECT 1 FROM jsonb_each_text(p_delivery -> 'counts') c WHERE c.value <> '0'
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_contract -> 'items') i WHERE (i -> 'stages') ? c.key));
      END IF;
      IF v_ok THEN
        v_ok := COALESCE((SELECT sum((v_items ->> k.key)::integer) FROM jsonb_object_keys(v_items) k(key)) = v_billed, false);
      END IF;
      IF NOT COALESCE(v_ok, false) THEN
        RETURN jsonb_build_object('success',false,'error','invalid_item_settlement');
      END IF;
      SELECT COALESCE(sum(CASE WHEN t.n = 0 THEN 0 ELSE LEAST(div(t.u * t.d * t.num + 1000000 * t.den - 1, 1000000 * t.den), div(t.u * t.n + 1000000 - 1, 1000000), t.reserve, v_cap) END), 0)
        INTO v_expected
        FROM (SELECT i.ord, (i.value ->> 'unit_micro')::numeric AS u, (i.value ->> 'reserve')::numeric AS reserve,
                     sum((v_items ->> e.key)::numeric) AS n, sum((e.value ->> 'rows')::numeric) AS d,
                     sum((v_items ->> e.key)::numeric * (e.value ->> 'w')::numeric) AS num, sum((e.value ->> 'rows')::numeric * (e.value ->> 'w')::numeric) AS den
                FROM jsonb_array_elements(v_contract -> 'items') WITH ORDINALITY AS i(value, ord), jsonb_each(i.value -> 'stages') e
               GROUP BY i.ord, i.value) t;
      v_expected := least(v_expected, (ctx.job).reserved_credits, v_cap);
    ELSE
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
    END IF;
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
    ELSIF v_itemized THEN
      v_result := public.settle_job_by_items_atomic(v_job_id,v_items,v_cap,v_csv_path);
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

-- (c) v2: the worker's proof of the item producer, per beat (additive, nullable: no row changes), and the admission it gates. 90 s = the admin page's «alive» rule (agent/src/worker.ts).
-- caps_at = beat_at: the proof holds only for the beat that wrote it; an old build upserts beat_at alone, so a stale caps from an earlier new build on the same worker id no longer counts.
ALTER TABLE IF EXISTS public.agent_worker_heartbeat
  ADD COLUMN IF NOT EXISTS caps jsonb, ADD COLUMN IF NOT EXISTS caps_at timestamptz;

CREATE OR REPLACE FUNCTION public.agent_item_settlement_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT (value ->> 'on') = 'true' FROM public.agent_settings WHERE key = 'item_settlement_admission'), false)
     AND EXISTS (SELECT 1 FROM public.agent_worker_heartbeat WHERE beat_at > now() - interval '90 seconds')
     AND NOT EXISTS (SELECT 1 FROM public.agent_worker_heartbeat h WHERE h.beat_at > now() - interval '90 seconds'
           AND NOT COALESCE(jsonb_typeof(h.caps) = 'array' AND h.caps ? 'item_settlement_v1' AND h.caps_at = h.beat_at, false));
$$;

-- (a) has NO grant: only the SECURITY DEFINER finalizer (its owner) calls it
REVOKE ALL ON FUNCTION public.settle_job_by_items_atomic(text, jsonb, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_agent_delivery_atomic(text,text,jsonb,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.agent_item_settlement_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_item_settlement_ready() TO service_role;
COMMIT;
