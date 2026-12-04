-- PROPOSAL, NOT A MIGRATION (DT-retention-90-job, D-0461). Applied by the production owner AFTER
-- supabase/migrations/20261205010000_retention_90_dry_run.sql and its read-only readiness check, before the merge.
-- One daily pg_cron job at 02:30 UTC that calls the DRY-RUN route /api/cron/retention with the cron secret. Same pattern and the same two
-- Vault secrets as the existing jobs (diger-cron-secret, diger-app-base-url, docs/proposals/treg-key-pool/04_treg_pool_cron.sql);
-- it creates no secret and no extension. The platform cron list (vercel.json) stays the daily watchdog only.
-- The route counts and writes one audit row; it deletes nothing. Stop: RETENTION_MODE=off, or the unschedule line at the end.
CREATE OR REPLACE FUNCTION public.diger_retention_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_secret text;
  v_base text;
BEGIN
  BEGIN
    SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'diger-cron-secret';
    SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'diger-app-base-url';
    IF coalesce(v_secret, '') = '' OR coalesce(v_base, '') = '' THEN RETURN; END IF;
    PERFORM net.http_get(
      url := rtrim(v_base, '/') || '/api/cron/retention',
      headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret),
      timeout_milliseconds := 55000
    );
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a failed tick never breaks the scheduler; the next day tries again
  END;
END;
$$;
REVOKE ALL ON FUNCTION public.diger_retention_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.diger_retention_tick() TO service_role;

DO $$
BEGIN
  PERFORM cron.unschedule('diger-retention-dry-run') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'diger-retention-dry-run');
  PERFORM cron.schedule('diger-retention-dry-run', '30 2 * * *', 'select public.diger_retention_tick()');
END $$;

-- Stop for good: SELECT cron.unschedule('diger-retention-dry-run'); DROP FUNCTION public.diger_retention_tick();
