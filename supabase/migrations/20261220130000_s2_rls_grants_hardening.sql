-- DT-20261220-S2: RLS + grants hardening for the API roles (anon, authenticated). Owner-applied only (D-0669).
-- Idempotent: a second run changes nothing. Touches ONLY privileges of PUBLIC/anon/authenticated and RLS flags.
-- It never touches service_role, policies, functions' bodies, rows or money functions.
--   (1) RLS ENABLE on the 19 original tables + any public table still without RLS (prod: 0 such tables).
--   (2) credit_ledger: authenticated SELECT only (own rows by policy); settings_private: nothing for API roles.
--   (3) TRUNCATE, REFERENCES, TRIGGER (and MAINTAIN on PG17+) revoked from PUBLIC/anon/authenticated on every public table,
--       and from the default privileges the running role (postgres) gives new public tables.
--   (4) conversations / messages / profiles narrowed to the verbs the site's user clients use (readers.md):
--       conversations SELECT + UPDATE(title); messages SELECT; profiles SELECT + UPDATE(avatar_path, if the column exists).
--   (5) ensure_rls -> rls_auto_enable() installed ONLY when missing (prod's own out-of-repo copy is left untouched).
-- Rollback: docs/proposals/s2-rls-grants/01_s2_rls_grants_hardening.rollback.sql replays the snapshot taken below in the same transaction.
-- Locks (HoCR G1 P1-1): ENABLE RLS runs only on a table whose RLS is OFF (prod: none), so on prod no table gets an
-- AccessExclusiveLock; REVOKE/GRANT take light locks only. lock_timeout 5s: if a lock is busy the whole apply fails
-- cleanly (nothing changes) and the owner simply re-runs it, instead of the live site queueing behind it.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 0. Snapshot of every API-role privilege before this change (first apply only), in a schema PostgREST does not expose.
CREATE SCHEMA IF NOT EXISTS s2_rollback;
REVOKE ALL ON SCHEMA s2_rollback FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON SCHEMA s2_rollback FROM anon, authenticated';
END $$;
CREATE TABLE IF NOT EXISTS s2_rollback.grants_before (
  kind text NOT NULL CHECK (kind IN ('table', 'column', 'default', 'event_trigger')),
  relname text NOT NULL,
  colname text NOT NULL DEFAULT '',
  grantee text NOT NULL,
  privilege_type text NOT NULL,
  is_grantable boolean NOT NULL DEFAULT false,
  taken_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, relname, colname, grantee, privilege_type, is_grantable)
);
REVOKE ALL ON s2_rollback.grants_before FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON s2_rollback.grants_before FROM anon, authenticated';
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM s2_rollback.grants_before) THEN
    -- DISTINCT: the same privilege granted to the same role by two grantors is one row (no PK clash).
    INSERT INTO s2_rollback.grants_before (kind, relname, colname, grantee, privilege_type, is_grantable)
    SELECT DISTINCT 'table', c.relname, '', CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, a.privilege_type, a.is_grantable
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (a.grantee = 0 OR a.grantee::regrole::text IN ('anon', 'authenticated'))
    UNION ALL
    SELECT DISTINCT 'column', c.relname, att.attname, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END, a.privilege_type, a.is_grantable
    FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(att.attacl) a
    WHERE n.nspname = 'public' AND att.attnum > 0 AND NOT att.attisdropped AND att.attacl IS NOT NULL
      AND (a.grantee = 0 OR a.grantee::regrole::text IN ('anon', 'authenticated'))
    UNION ALL
    SELECT DISTINCT 'default', 'tables', '', a.grantee::regrole::text, a.privilege_type, a.is_grantable
    FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE n.nspname = 'public' AND d.defaclobjtype = 'r' AND d.defaclrole = current_user::regrole
      AND a.grantee <> 0 AND a.grantee::regrole::text IN ('anon', 'authenticated')
    UNION ALL
    SELECT DISTINCT 'event_trigger', evtname, '', '-', 'exists', false FROM pg_event_trigger WHERE evtname = 'ensure_rls';
    -- marker row so an empty snapshot is still "taken"
    INSERT INTO s2_rollback.grants_before (kind, relname, colname, grantee, privilege_type)
    VALUES ('event_trigger', '__snapshot__', '', '-', 'taken');
  END IF;
END $$;

-- 1. RLS on the 19 original tables (20261012122004_tables_and_indexes.sql), then any public table still without it.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles', 'credit_ledger', 'topups', 'jobs', 'job_events',
    'plans_quotes', 'conversations', 'messages', 'notes', 'artifact_versions',
    'notifications', 'admin_audit_log', 'provider_costs', 'settings_public', 'settings_private',
    'capability_registry', 'llm_usage', 'templates', 'capability_requests'
  ] LOOP
    -- ALTER ... ENABLE takes an AccessExclusiveLock even when RLS is already on: run it only where RLS is OFF.
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = format('public.%I', t)::regclass) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  LOOP
    RAISE NOTICE 'S2: enabling RLS on %', r.t;
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.t);
  END LOOP;
END $$;

-- 3. TRUNCATE / REFERENCES / TRIGGER (/ MAINTAIN) off for API roles on every public relation, and in default privileges.
--    Postgres: TRUNCATE ignores row policies; only this privilege gates it.
DO $$
DECLARE
  r record;
  privs text := CASE WHEN current_setting('server_version_num')::int >= 170000
                     THEN 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN' ELSE 'TRUNCATE, REFERENCES, TRIGGER' END;
BEGIN
  FOR r IN SELECT c.oid::regclass AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    EXECUTE format('REVOKE %s ON TABLE %s FROM PUBLIC, anon, authenticated', privs, r.t);
  END LOOP;
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE %s ON TABLES FROM anon, authenticated', privs);
END $$;

-- 2. Money + private settings.
REVOKE ALL ON TABLE public.credit_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.credit_ledger TO authenticated;      -- readBalance.ts:36, dashboard/topup/page.tsx:161 (policy: own rows)
REVOKE ALL ON TABLE public.settings_private FROM PUBLIC, anon, authenticated;   -- no user-client reader (readers.md)

-- 4. Exactly what the user clients use (readers.md). REVOKE ALL on a table also drops its column grants.
REVOKE ALL ON TABLE public.conversations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.conversations TO authenticated;      -- chat/page.tsx:413,973; requests/page.tsx:209
GRANT UPDATE (title) ON TABLE public.conversations TO authenticated;   -- chat/page.tsx:1063 (policy: own rows)

REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.messages TO authenticated;           -- chat/page.tsx:427,986,1513; requests/page.tsx:215,224

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;           -- chat/page.tsx:382; avatarClient.ts:57
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'avatar_path') THEN
    GRANT UPDATE (avatar_path) ON TABLE public.profiles TO authenticated;   -- avatarClient.ts:115,138 (policy: own row)
  END IF;
END $$;

-- 5. ensure_rls -> rls_auto_enable(): create only when missing, so a rebuild from the repo gets the same safety net
--    as prod. Prod's existing function and trigger are NOT replaced.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable' AND p.pronargs = 0) THEN
    EXECUTE $fn$
      CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger LANGUAGE plpgsql
      SET search_path = pg_catalog AS $body$
      DECLARE cmd record;
      BEGIN
        FOR cmd IN SELECT * FROM pg_event_trigger_ddl_commands()
                   WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                     AND object_type IN ('table', 'partitioned table') AND schema_name = 'public'
        LOOP
          EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', cmd.object_identity);
        END LOOP;
      END $body$
    $fn$;
  END IF;
  EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated';
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'ensure_rls') THEN
    EXECUTE 'CREATE EVENT TRIGGER ensure_rls ON ddl_command_end '
         || 'WHEN TAG IN (''CREATE TABLE'', ''CREATE TABLE AS'', ''SELECT INTO'') '
         || 'EXECUTE FUNCTION public.rls_auto_enable()';
  END IF;
END
$do$;

COMMIT;
