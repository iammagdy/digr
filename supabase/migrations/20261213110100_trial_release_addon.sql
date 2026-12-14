-- DT-20261213-trial-points PR-B7: the release proof also covers the add-on's money (CTO D-0621 GAP 2 option (a)).
-- Not applied by the author: CTO applies after HoCR GREEN + QA PASS. Rollback: handoff rollback.sql (the B1 body).
--
-- An add-on accept writes its reserve as 'res_job_quote_' || md5('quote_addon_' || mission id)
-- (addonSettlement.ts addonQuoteId/addonJobId) and leaves missions.job_id / missions.quote_id untouched, so the B1
-- proof could not see it. This adds that one EXISTS; everything else is the B1 body byte for byte. Same signature,
-- same grants (service_role only; anon/authenticated get no EXECUTE).
-- B6 release an approval's run admission ONLY on proof that no money moved for it (mission quote OR its add-on).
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
           SELECT 1 FROM public.credit_ledger l WHERE l.id = 'res_job_quote_' || md5(v_quote)))
     OR EXISTS (
           SELECT 1 FROM public.credit_ledger l WHERE l.id = 'res_job_quote_' || md5('quote_addon_' || p_mission_id)) THEN
    RETURN jsonb_build_object('released', false, 'reason', 'not_proved');
  END IF;
  UPDATE public.trial_admissions SET state = 'released', closed_at = now() WHERE id = v_adm_id;
  RETURN jsonb_build_object('released', true);
END;
$$;

REVOKE ALL ON FUNCTION public.trial_release_admission_atomic(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trial_release_admission_atomic(text, text) TO service_role;
