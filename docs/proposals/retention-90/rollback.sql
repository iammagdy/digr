-- Rollback of supabase/migrations/20261205010000_retention_90_dry_run.sql (DT-retention-90-job, dry run only).
-- Nothing was deleted by that migration or by its cron runner, so nothing needs restoring. Stop the runner first (RETENTION_MODE=off).
BEGIN;
DROP FUNCTION IF EXISTS public.retention_run_finish(bigint, jsonb);
DROP FUNCTION IF EXISTS public.retention_run_start(timestamptz, integer, boolean);
DROP FUNCTION IF EXISTS public.retention_dry_run_jobs(timestamptz, timestamptz, text, integer);
DROP FUNCTION IF EXISTS public.retention_dry_run_missions(timestamptz, timestamptz, text, integer);
DROP FUNCTION IF EXISTS public.retention_job_blocker(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_job_anchor(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_job_objects(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_mission_blocker(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_mission_anchor(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_mission_objects(text, timestamptz);
DROP FUNCTION IF EXISTS public.retention_family(text);
DROP FUNCTION IF EXISTS public.retention_check_cutoff(timestamptz);
DROP TABLE IF EXISTS public.retention_runs;
DROP FUNCTION IF EXISTS public.retention_codes_ok(jsonb, text);
COMMIT;
