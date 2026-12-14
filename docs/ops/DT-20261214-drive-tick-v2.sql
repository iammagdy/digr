-- DT-20261214-vercel-cpu PART A  |  APPLY  |  PROPOSAL: NOT applied. CTO applies it (Supabase SQL editor) AFTER the snapshot in A-snapshot-before.sql.
-- public.drive_jobs_tick(): same schedule (cron job 'diger-drive-jobs', every minute, NOT touched), same Vault secrets, same net.http_get; it now calls /api/cron/drive ONLY when the route has work,
-- and on a tick with no call it refreshes driver_heartbeat.last_tick_at itself (the column the page reads: DRIVER_LIVE_WINDOW_MS = 3 min in src/lib/driverMode.ts, so «تقدر تقفل الصفحة» stays true while idle).
-- R2 (Gate 1, P1-1): driver_heartbeat.updated_at is NEVER written by SQL, so it stays "the last time the ROUTE itself answered". When it is older than 15 minutes, the idle tick makes ONE proof call
--   (about 96 calls a day, not 1 440). A broken route (wrong secret, wrong base URL, crash) leaves updated_at old, so EVERY tick calls and last_tick_at is no longer refreshed by SQL: the page stops promising within 3 minutes.
-- R2 (Gate 1, P1-2): the cron job's role must still be able to EXECUTE after REVOKE FROM PUBLIC (checked before any change and granted + re-checked after); today's ACL is recorded on the legacy copy so A-rollback.sql restores it exactly.
-- R3 (Gate 1 round 2, P1-3): a trigger or rule on public.driver_heartbeat that fires on UPDATE could set updated_at itself and so hide a broken route: step 0 STOPS before any change if one exists (A-snapshot-before.sql lists them).
-- R3: the whole script is ONE transaction (BEGIN ... COMMIT): if any step raises, nothing is changed (if your client leaves the failed transaction open, run ROLLBACK;).
-- It reads jobs, job_groups, plans_quotes, job_events, notifications, vault.decrypted_secrets and writes ONLY driver_heartbeat.last_tick_at. No money table, function or column is written or called. Idempotent: run twice = same result.
-- Fail-open: any unexpected error in the "is there work" check = "work" = the call is made (today's behaviour), so a schema surprise can never stop the driver.

BEGIN;

-- 0. Pre-check (changes nothing): the cron job exists with a role, so the privilege check after the apply has something to check.
DO $pre$
DECLARE
  v_user text;
BEGIN
  SELECT j.username INTO v_user FROM cron.job j WHERE j.jobname = 'diger-drive-jobs';
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'cron job diger-drive-jobs not found (or it has no username): stop, nothing was changed (run A-snapshot-before.sql and look at the cron row)';
  END IF;
END
$pre$;

-- 0b. (R3, P1-3) No trigger or rule on driver_heartbeat may fire on an UPDATE of last_tick_at: it could set updated_at too and the 15-minute proof call would never fire. Superset on purpose: any enabled non-internal UPDATE trigger
--     (a row/statement trigger with no column list, or with last_tick_at in its column list) and any UPDATE rule stops the apply. Tell the planner; do not edit the trigger yourself.
DO $trg$
DECLARE
  v_t record;
BEGIN
  IF to_regclass('public.driver_heartbeat') IS NULL THEN
    RETURN;  -- no table: the tick fails open (a call every minute), nothing to guard
  END IF;
  FOR v_t IN
    SELECT t.tgname AS name FROM pg_trigger t
    WHERE t.tgrelid = to_regclass('public.driver_heartbeat') AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND (t.tgtype & 16) <> 0
      AND (cardinality(t.tgattr::int2[]) = 0 OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.tgrelid AND a.attname = 'last_tick_at' AND a.attnum = ANY (t.tgattr::int2[])))
    UNION ALL
    SELECT r.rulename FROM pg_rewrite r WHERE r.ev_class = to_regclass('public.driver_heartbeat') AND r.rulename <> '_RETURN' AND r.ev_type = '2'
  LOOP
    RAISE EXCEPTION 'driver_heartbeat has an UPDATE trigger or rule (%) that may set updated_at: stop, nothing was changed (tell the planner; run A-snapshot-before.sql section 3b)', v_t.name;
  END LOOP;
END
$trg$;

-- 1. Keep today's function: public.drive_jobs_tick_legacy() is a byte-identical copy of the function that is live NOW (created ONCE; a second run keeps the first copy). A.rollback restores from it.
DO $legacy$
DECLARE
  v_oid oid := to_regprocedure('public.drive_jobs_tick()');
  v_def text;
  v_src text;
  v_acl text;
  v_owner text;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'public.drive_jobs_tick() does not exist: stop (nothing to replace)';
  END IF;
  IF to_regprocedure('public.drive_jobs_tick_legacy()') IS NULL THEN
    SELECT pg_get_functiondef(p.oid), p.prosrc, coalesce(p.proacl::text, 'NULL'), pg_get_userbyid(p.proowner) INTO v_def, v_src, v_acl, v_owner FROM pg_proc p WHERE p.oid = v_oid;
    IF position('DT-20261214-vercel-cpu v2' IN v_src) > 0 THEN
      RAISE EXCEPTION 'drive_jobs_tick() is already v2 and there is no legacy copy: stop, restore from the CTO snapshot (A-snapshot-before.sql output)';
    END IF;
    EXECUTE regexp_replace(v_def, 'FUNCTION public\.drive_jobs_tick\(\)', 'FUNCTION public.drive_jobs_tick_legacy()');
    EXECUTE 'REVOKE ALL ON FUNCTION public.drive_jobs_tick_legacy() FROM PUBLIC, anon, authenticated';
    -- today's ACL, exactly as it is now ('NULL' = the default: owner + PUBLIC): A-rollback.sql restores it from here
    EXECUTE format('COMMENT ON FUNCTION public.drive_jobs_tick_legacy() IS %L', 'DT-20261214-vercel-cpu original acl=' || v_acl || ' owner=' || v_owner);
  END IF;
END
$legacy$;

-- 2. The new function.
CREATE OR REPLACE FUNCTION public.drive_jobs_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
-- DT-20261214-vercel-cpu v2
DECLARE
  v_secret text;
  v_base text;
  v_due boolean := false;
  v_x boolean;
BEGIN
  BEGIN
    SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'diger-cron-secret';
    SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'diger-app-base-url';
    IF coalesce(v_secret, '') = '' OR coalesce(v_base, '') = '' THEN
      RETURN;  -- not configured: no call and NO heartbeat (as before: the driver looks off, the honest side)
    END IF;

    -- Is there anything the route would do? (each rule mirrors the route; a superset is allowed, a miss is not)
    BEGIN
      -- (a) a job to resume: src/app/api/cron/drive/route.ts (status, lease, MAX_IDLE_MS 25 min, MIN_IDLE_MS 15 s, next_attempt_at)
      SELECT EXISTS (
        SELECT 1 FROM public.jobs j
        WHERE j.status IN ('queued', 'running')
          AND (j.lease_until IS NULL OR j.lease_until < now())
          AND j.updated_at > now() - interval '25 minutes'
          AND j.updated_at < now() - interval '15 seconds'
          AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now())
      ) INTO v_x;
      v_due := v_due OR v_x;

      -- (b) a stalled-job notice that was not sent yet: src/lib/server/jobStallNotifier.ts (STALL_AFTER_MS 10 min, no live lease, a customer, notice id notif_stalled_<job id>)
      IF NOT v_due THEN
        SELECT EXISTS (
          SELECT 1 FROM public.jobs j
          WHERE j.status IN ('queued', 'running')
            AND j.user_id IS NOT NULL
            AND j.updated_at < now() - interval '10 minutes'
            AND (j.lease_until IS NULL OR j.lease_until <= now())
            AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = 'notif_stalled_' || j.id)
        ) INTO v_x;
        v_due := v_due OR v_x;
      END IF;

      -- (c) an open job group: reconcileJobGroups (src/lib/server/multiProvider/jobGroups.ts) claims it when its part is quiet QUIET_SECONDS (180 s) or its deadline passed; a superset: any OPEN group. Table may not be installed.
      IF NOT v_due AND to_regclass('public.job_groups') IS NOT NULL THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.job_groups g WHERE g.status = ''open'')' INTO v_x;
        v_due := v_due OR v_x;
      END IF;

      -- (d) the chain final line safety net: src/lib/server/multiProvider/finalLineBackfill.ts (accepted quote of the last 7 days, ONE item, capabilitySlug = CHAIN_CAPABILITY_SLUG, not a group quote (params.split.v = 3),
      --     its job job_quote_<md5(quote id)> completed and quiet 180 s, and no job_events message that starts with «المسلَّم »)
      IF NOT v_due THEN
        SELECT EXISTS (
          SELECT 1 FROM public.plans_quotes q
          JOIN public.jobs j ON j.id = 'job_quote_' || md5(q.id::text)
          WHERE q.status = 'accepted'
            AND q.created_at >= now() - interval '7 days'
            AND jsonb_typeof(q.items::jsonb) = 'array'
            AND jsonb_array_length(q.items::jsonb) = 1
            AND (q.items::jsonb) -> 0 ->> 'capabilitySlug' = 'mp-business-contacts'
            AND coalesce((q.items::jsonb) -> 0 -> 'params' -> 'split' ->> 'v', '') <> '3'
            AND j.status = 'completed'
            AND j.updated_at <= now() - interval '180 seconds'
            AND NOT EXISTS (SELECT 1 FROM public.job_events e WHERE e.job_id = j.id AND e.message LIKE 'المسلَّم %')
        ) INTO v_x;
        v_due := v_due OR v_x;
      END IF;

      -- (e) PROOF CALL (R2, Gate 1 P1-1): the route itself has not answered for 15 minutes (updated_at is written only by the route), or there is no heartbeat row: one call proves that the secret, the URL and the route still work.
      --     A missing table or column raises here and lands in the fail-open handler below (= call).
      IF NOT v_due THEN
        SELECT NOT EXISTS (SELECT 1 FROM public.driver_heartbeat h WHERE h.id = 1 AND h.updated_at >= now() - interval '15 minutes') INTO v_x;
        v_due := v_due OR v_x;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_due := true;  -- fail-open: today's behaviour
    END;

    IF v_due THEN
      -- the route writes the heartbeat itself, both columns (proof that the app answered with the right secret)
      PERFORM net.http_get(
        url := rtrim(v_base, '/') || '/api/cron/drive',
        headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret),
        timeout_milliseconds := 55000
      );
    ELSE
      -- nothing to do and the route answered in the last 15 minutes: refresh ONLY last_tick_at (the column the page reads). updated_at is the route's own proof and is never written here.
      UPDATE public.driver_heartbeat SET last_tick_at = now() WHERE id = 1;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;  -- a failed tick must never break the scheduler; the next minute tries again
  END;
END;
$fn$;

REVOKE ALL ON FUNCTION public.drive_jobs_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.drive_jobs_tick() TO service_role;

-- 3. The cron job's role must still be able to run it (R2, P1-2): if today's right came from PUBLIC, grant it to that role; if it still cannot run it, stop loudly (the driver must never die silently).
DO $acl$
DECLARE
  v_user text;
BEGIN
  SELECT j.username INTO v_user FROM cron.job j WHERE j.jobname = 'diger-drive-jobs';
  IF NOT has_function_privilege(v_user, 'public.drive_jobs_tick()', 'EXECUTE') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.drive_jobs_tick() TO %I', v_user);
    RAISE NOTICE 'granted EXECUTE on drive_jobs_tick() to the cron role % (it had the right through PUBLIC)', v_user;
  END IF;
  IF NOT has_function_privilege(v_user, 'public.drive_jobs_tick()', 'EXECUTE') THEN
    RAISE EXCEPTION 'the cron role % cannot execute drive_jobs_tick(): run A-rollback.sql now', v_user;
  END IF;
END
$acl$;
-- the cron job 'diger-drive-jobs' (* * * * *, select public.drive_jobs_tick()) is NOT touched.

COMMIT;
