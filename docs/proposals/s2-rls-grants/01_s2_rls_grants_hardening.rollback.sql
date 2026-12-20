-- DT-20261220-S2 ROLLBACK. Owner-applied only (D-0669). Restores EVERY anon/authenticated/PUBLIC privilege on public
-- relations, their columns, and the running role's default table privileges, exactly as snapshotted by the apply file
-- (s2_rollback.grants_before). It does NOT disable RLS (prod had RLS ON on 75/75 before S2; turning it off would open a hole).
-- It drops ensure_rls/rls_auto_enable ONLY if the snapshot shows they did not exist before S2 (never on prod).
-- Stops with an error if the snapshot is missing. A privilege that was WITH GRANT OPTION is restored WITH GRANT OPTION
-- (snapshot column is_grantable); the grantor becomes the role that runs this file.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  r record;
  allp text[] := CASE WHEN current_setting('server_version_num')::int >= 170000
                      THEN ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']
                      ELSE ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] END;
BEGIN
  IF to_regclass('s2_rollback.grants_before') IS NULL
     OR NOT EXISTS (SELECT 1 FROM s2_rollback.grants_before WHERE relname = '__snapshot__') THEN
    RAISE EXCEPTION 'S2 rollback: snapshot s2_rollback.grants_before missing; nothing changed';
  END IF;

  -- a) table level: revoke what is not in the snapshot, grant what is.
  FOR r IN
    SELECT c.oid::regclass AS t, c.relname, g.grantee
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('PUBLIC'), ('anon'), ('authenticated')) g(grantee)
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND EXISTS (SELECT 1 FROM s2_rollback.grants_before b WHERE b.kind = 'table' AND b.relname = c.relname)
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM %s', r.t, r.grantee);
  END LOOP;
  FOR r IN
    SELECT DISTINCT c.oid::regclass AS t, b.grantee, b.privilege_type, b.is_grantable
    FROM s2_rollback.grants_before b
    JOIN pg_class c ON c.relname = b.relname JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE b.kind = 'table' AND b.privilege_type = ANY (allp)
  LOOP
    EXECUTE format('GRANT %s ON TABLE %s TO %s%s', r.privilege_type, r.t, r.grantee, CASE WHEN r.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  -- b) column level (REVOKE ALL above already cleared column grants of snapshotted tables).
  FOR r IN
    SELECT DISTINCT c.oid::regclass AS t, b.colname, b.grantee, b.privilege_type, b.is_grantable
    FROM s2_rollback.grants_before b
    JOIN pg_class c ON c.relname = b.relname JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE b.kind = 'column'
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = b.colname AND NOT a.attisdropped)
  LOOP
    EXECUTE format('GRANT %s (%I) ON TABLE %s TO %s%s', r.privilege_type, r.colname, r.t, r.grantee, CASE WHEN r.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  -- c) default privileges of the running role for new public tables.
  FOR r IN SELECT DISTINCT grantee, privilege_type, is_grantable FROM s2_rollback.grants_before WHERE kind = 'default' AND privilege_type = ANY (allp)
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT %s ON TABLES TO %s%s', r.privilege_type, r.grantee, CASE WHEN r.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  -- d) event trigger: drop only what S2 created on a database that did not have it.
  IF NOT EXISTS (SELECT 1 FROM s2_rollback.grants_before WHERE kind = 'event_trigger' AND relname = 'ensure_rls') THEN
    EXECUTE 'DROP EVENT TRIGGER IF EXISTS ensure_rls';
    EXECUTE 'DROP FUNCTION IF EXISTS public.rls_auto_enable()';
  END IF;
END $$;

-- The snapshot is kept (s2_rollback) so the rollback can be re-run; drop it by hand once S2 is final:
--   DROP SCHEMA s2_rollback CASCADE;

COMMIT;
