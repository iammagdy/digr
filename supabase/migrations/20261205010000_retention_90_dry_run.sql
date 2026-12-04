-- DT-retention-90-job (D-0460, D-0461): the 90-day retention job, DRY RUN ONLY.
-- This file COUNTS what a later, separately approved live job could delete. It deletes nothing, it writes no row except its own
-- counts-only audit (public.retention_runs), and it adds no column, index, trigger or policy to any existing table.
-- Every read function is STABLE: PostgreSQL refuses INSERT/UPDATE/DELETE inside a STABLE function.
-- Applied by the production owner BEFORE the app is merged (D-0461); rollback: docs/proposals/retention-90/rollback.sql.
BEGIN;

-- The allowlists of the audit (no free text is ever stored).
CREATE FUNCTION public.retention_codes_ok(p jsonb, p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p) = 'object' AND NOT EXISTS (
    SELECT 1 FROM jsonb_each(p) e
    WHERE e.key <> ALL (CASE p_kind
            WHEN 'blocker' THEN ARRAY['not_found','addon_row','status_open','delivery_attempt','job_missing','job_open',
                                      'no_delivery_evidence','object_time_missing','too_recent']
            WHEN 'error'   THEN ARRAY['rpc_timeout','db_timeout','db_permission','cutoff_guard','bad_limit','bad_counts','rpc_error','unexpected']
            ELSE ARRAY[]::text[] END)
       OR jsonb_typeof(e.value) <> 'number'
       OR (e.value)::numeric <> trunc((e.value)::numeric)
       OR (e.value)::numeric < 0 OR (e.value)::numeric > 1000000000)
$$;

CREATE TABLE public.retention_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  mode text NOT NULL DEFAULT 'dry_run' CHECK (mode = 'dry_run'),
  live_requested boolean NOT NULL DEFAULT false,
  cutoff timestamptz NOT NULL,
  page_limit integer NOT NULL CHECK (page_limit BETWEEN 1 AND 200),
  complete boolean,
  pages integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  mission_roots_scanned integer NOT NULL DEFAULT 0 CHECK (mission_roots_scanned >= 0),
  mission_roots_eligible integer NOT NULL DEFAULT 0 CHECK (mission_roots_eligible >= 0),
  mission_objects integer NOT NULL DEFAULT 0 CHECK (mission_objects >= 0),
  jobs_scanned integer NOT NULL DEFAULT 0 CHECK (jobs_scanned >= 0),
  jobs_eligible integer NOT NULL DEFAULT 0 CHECK (jobs_eligible >= 0),
  job_objects integer NOT NULL DEFAULT 0 CHECK (job_objects >= 0),
  error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  blocked jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (public.retention_codes_ok(blocked, 'blocker')),
  errors jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (public.retention_codes_ok(errors, 'error'))
);
ALTER TABLE public.retention_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retention_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.retention_runs TO service_role;

-- The 90-day guard: called FIRST by every function that takes a cutoff.
CREATE FUNCTION public.retention_check_cutoff(p_cutoff timestamptz) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_cutoff IS NULL OR p_cutoff > now() - interval '90 days' THEN
    RAISE EXCEPTION 'retention_cutoff_too_recent' USING ERRCODE = 'P0001', HINT = 'retention_guard_cutoff';
  END IF;
END $$;

-- A root mission and its add-on rows (plan.addon.of = root), with their jobs.
CREATE FUNCTION public.retention_family(p_root text) RETURNS TABLE (mission_id text, job_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.id, m.job_id FROM public.missions m WHERE m.id = p_root
  UNION
  SELECT a.id, a.job_id FROM public.missions a WHERE a.plan ? 'addon' AND a.plan->'addon'->>'of' = p_root
$$;

-- Every Storage object of the family. starts_with + the trailing slash, never LIKE (`_` is a LIKE wildcard in every mission id).
CREATE FUNCTION public.retention_mission_objects(p_root text, p_cutoff timestamptz)
RETURNS TABLE (bucket_id text, name text, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  RETURN QUERY
  WITH fam AS (SELECT f.mission_id, f.job_id FROM public.retention_family(p_root) f),
  prefixes AS (
    SELECT 'agent-missions'::text AS b, fam.mission_id || '/' AS pre FROM fam
    UNION SELECT 'results', m.user_id::text || '/' || fam.job_id || '/' FROM fam, public.missions m WHERE m.id = p_root AND fam.job_id IS NOT NULL
    UNION SELECT 'results', j.user_id::text || '/' || j.id || '/' FROM fam JOIN public.jobs j ON j.id = fam.job_id
    UNION SELECT 'partials', fam.job_id || '/' FROM fam WHERE fam.job_id IS NOT NULL
  )
  SELECT DISTINCT o.bucket_id, o.name, o.created_at, o.updated_at
  FROM storage.objects o JOIN prefixes p ON o.bucket_id = p.b AND starts_with(o.name, p.pre)
  WHERE o.bucket_id IN ('agent-missions', 'results', 'partials');
END $$;

-- The latest time anything happened to any resource of the family (NULL only when the mission does not exist).
CREATE FUNCTION public.retention_mission_anchor(p_root text, p_cutoff timestamptz) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v timestamptz;
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  WITH fam AS (SELECT f.mission_id, f.job_id FROM public.retention_family(p_root) f),
  jobs_of AS (SELECT fam.job_id FROM fam WHERE fam.job_id IS NOT NULL)
  SELECT GREATEST(
    (SELECT max(GREATEST(x.created_at, x.updated_at)) FROM fam JOIN public.missions x ON x.id = fam.mission_id),
    (SELECT max(e.created_at) FROM public.mission_events e WHERE e.mission_id IN (SELECT fam.mission_id FROM fam)),
    (SELECT max(c.created_at) FROM public.mission_calls c WHERE c.mission_id IN (SELECT fam.mission_id FROM fam)),
    (SELECT max(r.created_at) FROM public.agent_delivery_receipts r
      WHERE r.mission_id IN (SELECT fam.mission_id FROM fam) OR r.job_id IN (SELECT jobs_of.job_id FROM jobs_of)),
    (SELECT max(GREATEST(j.created_at, j.updated_at)) FROM public.jobs j WHERE j.id IN (SELECT jobs_of.job_id FROM jobs_of)),
    (SELECT max(je.created_at) FROM public.job_events je WHERE je.job_id IN (SELECT jobs_of.job_id FROM jobs_of)),
    (SELECT max(av.created_at) FROM public.artifact_versions av WHERE av.job_id IN (SELECT jobs_of.job_id FROM jobs_of)),
    (SELECT max(GREATEST(o.created_at, o.updated_at)) FROM public.retention_mission_objects(p_root, p_cutoff) o)
  ) INTO v;
  RETURN v;
END $$;

-- NULL = eligible; otherwise the first blocker code (fail-closed).
CREATE FUNCTION public.retention_mission_blocker(p_root text, p_cutoff timestamptz) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m public.missions%ROWTYPE; v_anchor timestamptz;
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  SELECT * INTO m FROM public.missions WHERE id = p_root;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF m.plan IS NOT NULL AND m.plan ? 'addon' THEN RETURN 'addon_row'; END IF;
  IF EXISTS (SELECT 1 FROM public.retention_family(p_root) f JOIN public.missions x ON x.id = f.mission_id
             WHERE x.status NOT IN ('completed', 'failed', 'unserved', 'cancelled')) THEN RETURN 'status_open'; END IF;
  IF EXISTS (SELECT 1 FROM public.agent_delivery_attempts d
             WHERE d.mission_id IN (SELECT f.mission_id FROM public.retention_family(p_root) f)
                OR d.job_id IN (SELECT f.job_id FROM public.retention_family(p_root) f WHERE f.job_id IS NOT NULL)) THEN RETURN 'delivery_attempt'; END IF;
  IF EXISTS (SELECT 1 FROM public.retention_family(p_root) f
             WHERE f.job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = f.job_id)) THEN RETURN 'job_missing'; END IF;
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id IN (SELECT f.job_id FROM public.retention_family(p_root) f WHERE f.job_id IS NOT NULL)
             AND j.status IN ('queued', 'running')) THEN RETURN 'job_open'; END IF;
  IF EXISTS (SELECT 1 FROM public.retention_family(p_root) f JOIN public.missions x ON x.id = f.mission_id
             WHERE x.status = 'completed'
               AND NOT EXISTS (SELECT 1 FROM public.agent_delivery_receipts r WHERE r.mission_id = x.id OR (x.job_id IS NOT NULL AND r.job_id = x.job_id))
               AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE x.job_id IS NOT NULL AND j.id = x.job_id AND j.status = 'completed')) THEN
    RETURN 'no_delivery_evidence';
  END IF;
  IF EXISTS (SELECT 1 FROM public.retention_mission_objects(p_root, p_cutoff) o WHERE o.created_at IS NULL OR o.updated_at IS NULL) THEN
    RETURN 'object_time_missing';
  END IF;
  v_anchor := public.retention_mission_anchor(p_root, p_cutoff);
  IF v_anchor IS NULL OR v_anchor >= p_cutoff THEN RETURN 'too_recent'; END IF;
  RETURN NULL;
END $$;

-- Legacy jobs (no mission points at them).
CREATE FUNCTION public.retention_job_objects(p_job text, p_cutoff timestamptz)
RETURNS TABLE (bucket_id text, name text, created_at timestamptz, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  RETURN QUERY
  WITH prefixes AS (
    SELECT 'results'::text AS b, j.user_id::text || '/' || j.id || '/' AS pre FROM public.jobs j WHERE j.id = p_job
    UNION SELECT 'partials', j.id || '/' FROM public.jobs j WHERE j.id = p_job
  )
  SELECT DISTINCT o.bucket_id, o.name, o.created_at, o.updated_at
  FROM storage.objects o JOIN prefixes p ON o.bucket_id = p.b AND starts_with(o.name, p.pre)
  WHERE o.bucket_id IN ('results', 'partials');
END $$;

CREATE FUNCTION public.retention_job_anchor(p_job text, p_cutoff timestamptz) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v timestamptz;
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  SELECT GREATEST(
    (SELECT GREATEST(j.created_at, j.updated_at) FROM public.jobs j WHERE j.id = p_job),
    (SELECT max(je.created_at) FROM public.job_events je WHERE je.job_id = p_job),
    (SELECT max(av.created_at) FROM public.artifact_versions av WHERE av.job_id = p_job),
    (SELECT max(GREATEST(o.created_at, o.updated_at)) FROM public.retention_job_objects(p_job, p_cutoff) o)
  ) INTO v;
  RETURN v;
END $$;

CREATE FUNCTION public.retention_job_blocker(p_job text, p_cutoff timestamptz) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.jobs%ROWTYPE; v_anchor timestamptz;
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  SELECT * INTO j FROM public.jobs WHERE id = p_job;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF j.status NOT IN ('completed', 'failed', 'refused') THEN RETURN 'status_open'; END IF;
  IF EXISTS (SELECT 1 FROM public.agent_delivery_attempts d WHERE d.job_id = p_job) THEN RETURN 'delivery_attempt'; END IF;
  IF EXISTS (SELECT 1 FROM public.retention_job_objects(p_job, p_cutoff) o WHERE o.created_at IS NULL OR o.updated_at IS NULL) THEN
    RETURN 'object_time_missing';
  END IF;
  v_anchor := public.retention_job_anchor(p_job, p_cutoff);
  IF v_anchor IS NULL OR v_anchor >= p_cutoff THEN RETURN 'too_recent'; END IF;
  RETURN NULL;
END $$;

-- One dry-run page of root missions: aggregates only; the cursor is the last (created_at, id) of the page.
CREATE FUNCTION public.retention_dry_run_missions(p_cutoff timestamptz, p_after_created timestamptz, p_after_id text, p_limit integer)
RETURNS TABLE (next_created timestamptz, next_id text, scanned integer, eligible integer, objects integer, blocked jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'retention_bad_limit' USING ERRCODE = 'P0001', HINT = 'retention_guard_limit';
  END IF;
  RETURN QUERY
  WITH page AS (
    SELECT m.id, m.created_at FROM public.missions m
    WHERE NOT (m.plan IS NOT NULL AND m.plan ? 'addon') AND m.created_at < p_cutoff
      AND (p_after_id IS NULL OR (m.created_at, m.id) > (p_after_created, p_after_id))
    ORDER BY m.created_at, m.id LIMIT p_limit),
  judged AS (SELECT page.id, page.created_at, public.retention_mission_blocker(page.id, p_cutoff) AS b FROM page)
  SELECT (SELECT j.created_at FROM judged j ORDER BY j.created_at DESC, j.id DESC LIMIT 1),
         (SELECT j.id FROM judged j ORDER BY j.created_at DESC, j.id DESC LIMIT 1),
         (SELECT count(*)::integer FROM judged),
         (SELECT count(*)::integer FROM judged WHERE judged.b IS NULL),
         (SELECT COALESCE(sum((SELECT count(*) FROM public.retention_mission_objects(j.id, p_cutoff))), 0)::integer FROM judged j WHERE j.b IS NULL),
         (SELECT COALESCE(jsonb_object_agg(g.b, g.n), '{}'::jsonb) FROM (SELECT judged.b, count(*)::integer AS n FROM judged WHERE judged.b IS NOT NULL GROUP BY judged.b) g);
END $$;

-- One dry-run page of legacy jobs (no mission has job_id = the job).
CREATE FUNCTION public.retention_dry_run_jobs(p_cutoff timestamptz, p_after_created timestamptz, p_after_id text, p_limit integer)
RETURNS TABLE (next_created timestamptz, next_id text, scanned integer, eligible integer, objects integer, blocked jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'retention_bad_limit' USING ERRCODE = 'P0001', HINT = 'retention_guard_limit';
  END IF;
  RETURN QUERY
  WITH page AS (
    SELECT j.id, j.created_at FROM public.jobs j
    WHERE j.created_at < p_cutoff
      AND NOT EXISTS (SELECT 1 FROM public.missions m WHERE m.job_id = j.id)
      AND (p_after_id IS NULL OR (j.created_at, j.id) > (p_after_created, p_after_id))
    ORDER BY j.created_at, j.id LIMIT p_limit),
  judged AS (SELECT page.id, page.created_at, public.retention_job_blocker(page.id, p_cutoff) AS b FROM page)
  SELECT (SELECT x.created_at FROM judged x ORDER BY x.created_at DESC, x.id DESC LIMIT 1),
         (SELECT x.id FROM judged x ORDER BY x.created_at DESC, x.id DESC LIMIT 1),
         (SELECT count(*)::integer FROM judged),
         (SELECT count(*)::integer FROM judged WHERE judged.b IS NULL),
         (SELECT COALESCE(sum((SELECT count(*) FROM public.retention_job_objects(x.id, p_cutoff))), 0)::integer FROM judged x WHERE x.b IS NULL),
         (SELECT COALESCE(jsonb_object_agg(g.b, g.n), '{}'::jsonb) FROM (SELECT judged.b, count(*)::integer AS n FROM judged WHERE judged.b IS NOT NULL GROUP BY judged.b) g);
END $$;

-- The ONLY two writers of this file; both touch public.retention_runs only.
CREATE FUNCTION public.retention_run_start(p_cutoff timestamptz, p_page_limit integer, p_live_requested boolean) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v bigint;
BEGIN
  PERFORM public.retention_check_cutoff(p_cutoff);
  IF p_page_limit IS NULL OR p_page_limit < 1 OR p_page_limit > 200 THEN
    RAISE EXCEPTION 'retention_bad_limit' USING ERRCODE = 'P0001', HINT = 'retention_guard_limit';
  END IF;
  INSERT INTO public.retention_runs (cutoff, page_limit, live_requested) VALUES (p_cutoff, p_page_limit, COALESCE(p_live_requested, false))
  RETURNING id INTO v;
  RETURN v;
END $$;

CREATE FUNCTION public.retention_run_finish(p_run bigint, p_counts jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_counts IS NULL OR jsonb_typeof(p_counts) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_object_keys(p_counts) k
       WHERE k <> ALL (ARRAY['complete','pages','mission_roots_scanned','mission_roots_eligible','mission_objects','jobs_scanned',
                             'jobs_eligible','job_objects','error_count','blocked','errors'])) THEN
    RAISE EXCEPTION 'retention_bad_counts' USING ERRCODE = 'P0001', HINT = 'retention_guard_counts';
  END IF;
  UPDATE public.retention_runs SET
    complete = (p_counts->>'complete')::boolean,
    pages = COALESCE((p_counts->>'pages')::integer, 0),
    mission_roots_scanned = COALESCE((p_counts->>'mission_roots_scanned')::integer, 0),
    mission_roots_eligible = COALESCE((p_counts->>'mission_roots_eligible')::integer, 0),
    mission_objects = COALESCE((p_counts->>'mission_objects')::integer, 0),
    jobs_scanned = COALESCE((p_counts->>'jobs_scanned')::integer, 0),
    jobs_eligible = COALESCE((p_counts->>'jobs_eligible')::integer, 0),
    job_objects = COALESCE((p_counts->>'job_objects')::integer, 0),
    error_count = COALESCE((p_counts->>'error_count')::integer, 0),
    blocked = COALESCE(p_counts->'blocked', '{}'::jsonb),
    errors = COALESCE(p_counts->'errors', '{}'::jsonb),
    finished_at = now()
  WHERE id = p_run AND finished_at IS NULL;
END $$;

DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'retention\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.retention_dry_run_missions(timestamptz, timestamptz, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.retention_dry_run_jobs(timestamptz, timestamptz, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.retention_run_start(timestamptz, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.retention_run_finish(bigint, jsonb) TO service_role;

COMMIT;
