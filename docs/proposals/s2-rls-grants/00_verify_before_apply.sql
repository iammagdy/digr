-- DT-20261220-S2: READ-ONLY check. Run it BEFORE the apply, and again AFTER it (02_ says when).
-- The owner (Megz) runs it in the Supabase SQL editor. It is ONE SELECT, so the editor shows its single result table.
-- It writes nothing. There is no BEGIN/ROLLBACK wrapper, because the editor would show only the ROLLBACK.
-- Columns: check_id | result | detail.
--   result = STOP   -> do NOT apply; send the full output to CTO.
--   result = PASS   -> fine.
--   result = INFO   -> save it with the output (compare before/after).
--   result = REVIEW (V9 only) -> a reviewer must explain the row, else it is a STOP.
WITH
pub_rel AS (
  SELECT c.oid, c.relname, c.relkind, c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
),
api AS (SELECT oid, rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')),
-- V1b: S2 runs ALTER/REVOKE/GRANT on every public relation and on rls_auto_enable(). The running role must own them
--      (or be a member of the owner). Otherwise ALTER stops with "must be owner" (safe, but it blocks the apply),
--      and a REVOKE by a non-owner silently does nothing.
not_owned AS (
  SELECT relname || ' (owner ' || pg_get_userbyid(relowner) || ')' AS what FROM pub_rel
  WHERE NOT pg_has_role(current_user, relowner, 'MEMBER')
  UNION ALL
  SELECT p.oid::regprocedure::text || ' (owner ' || pg_get_userbyid(p.proowner) || ')'
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable' AND NOT pg_has_role(current_user, p.proowner, 'MEMBER')
),
v9 AS (
  SELECT n.nspname AS schema, p.oid::regprocedure::text AS fn, p.prosecdef AS security_definer,
         (p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND p.prosrc ~* '\mexecute\M') AS dynamic_sql,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog','information_schema')
    AND p.prokind IN ('f','p')
    AND p.prorettype <> 'trigger'::regtype AND p.prorettype <> 'event_trigger'::regtype
    AND ( (has_schema_privilege('anon', n.oid, 'USAGE') AND has_function_privilege('anon', p.oid, 'EXECUTE'))
       OR (has_schema_privilege('authenticated', n.oid, 'USAGE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) )
    AND (p.prosecdef OR p.prosrc ~* '\mexecute\M')
),
avatar_col AS (
  SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.profiles') AND attname = 'avatar_path' AND NOT attisdropped
),
out(ord, check_id, result, detail) AS (
  -- V1 server + who runs it (MAINTAIN exists on PG17+; the default-privilege revoke covers this role only)
  SELECT 10, 'V1', 'INFO',
         'server_version_num=' || current_setting('server_version_num') || ' run_as=' || current_user
         || ' run_as_bypassrls=' || (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user)::text
  UNION ALL
  SELECT 11, 'V1b owner', CASE WHEN EXISTS (SELECT 1 FROM not_owned) THEN 'STOP' ELSE 'PASS' END,
         coalesce('not owned by ' || current_user || ': ' || (SELECT string_agg(what, ', ' ORDER BY what) FROM not_owned),
                  'every public relation and rls_auto_enable() is owned by ' || current_user || ' (or a role it is a member of)')
  UNION ALL
  -- V2 RLS picture on public tables. Expected before: total=75 rls_on=75 forced=0
  SELECT 20, 'V2', 'INFO',
         'total=' || count(*) || ' rls_on=' || count(*) FILTER (WHERE relrowsecurity) || ' forced=' || count(*) FILTER (WHERE relforcerowsecurity)
  FROM pub_rel WHERE relkind IN ('r','p')
  UNION ALL
  -- V3 tables WITHOUT RLS (STOP if any)
  SELECT 30, 'V3', CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'STOP' END,
         coalesce('RLS OFF on: ' || string_agg(relname, ', ' ORDER BY relname), 'every public table has RLS on')
  FROM pub_rel WHERE relkind IN ('r','p') AND NOT relrowsecurity
  UNION ALL
  -- V4 grants on the 5 key tables (before: wide; after: see 02_)
  SELECT 40, 'V4 ' || table_name || ' ' || grantee, 'INFO', string_agg(privilege_type, ',' ORDER BY privilege_type)
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public' AND grantee IN ('anon','authenticated','PUBLIC')
    AND table_name IN ('credit_ledger','settings_private','conversations','messages','profiles')
  GROUP BY table_name, grantee
  UNION ALL
  -- V4b grants to PUBLIC/anon/authenticated on a public relation made by a role OTHER than its owner. The S2 REVOKEs run
  --     as the owner and cannot remove such a grant, so 02_ would FAIL. STOP if any; no row = PASS.
  SELECT 45, 'V4b grantor', CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'STOP' END,
         coalesce('granted by a non-owner: ' || string_agg(DISTINCT c.relname || ' ' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END
                  || ':' || x.privilege_type || ' by ' || pg_get_userbyid(x.grantor), ', '),
                  'every API-role grant was made by the relation owner')
  FROM pub_rel c CROSS JOIN LATERAL aclexplode(c.relacl) x
  WHERE (x.grantee = 0 OR x.grantee IN (SELECT oid FROM api)) AND x.grantor <> c.relowner
  UNION ALL
  -- V5 dangerous verbs for API roles on ANY public relation (after: no V5 row)
  SELECT 50, 'V5 ' || x.privilege_type || ' ' || r.rolname, 'INFO', count(*)::text || ' relations'
  FROM pub_rel c CROSS JOIN LATERAL aclexplode(c.relacl) x JOIN api r ON r.oid = x.grantee
  WHERE x.privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN')
  GROUP BY x.privilege_type, r.rolname
  UNION ALL
  -- V6 column-level grants for API roles (pg_attribute.attacl = only real column grants)
  SELECT 60, 'V6 ' || c.relname || '.' || a.attname, 'INFO',
         r.rolname || ':' || x.privilege_type || CASE WHEN x.is_grantable THEN ' (grantable)' ELSE '' END
  FROM pg_attribute a JOIN pub_rel c ON c.oid = a.attrelid
  CROSS JOIN LATERAL aclexplode(a.attacl) x JOIN api r ON r.oid = x.grantee
  WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
  UNION ALL
  -- V6b (A3): authenticated UPDATE on profiles.avatar_path must exist BEFORE the apply (the avatar feature uses it)
  SELECT 61, 'V6b avatar_path',
         CASE WHEN NOT EXISTS (SELECT 1 FROM avatar_col) THEN 'STOP'
              WHEN has_column_privilege('authenticated', 'public.profiles', 'avatar_path', 'UPDATE') THEN 'PASS' ELSE 'STOP' END,
         CASE WHEN NOT EXISTS (SELECT 1 FROM avatar_col) THEN 'profiles.avatar_path column missing'
              ELSE 'authenticated UPDATE(avatar_path) on profiles' END
  UNION ALL
  -- V7 default privileges in public (who creates tables -> what API roles get)
  SELECT 70, 'V7 ' || pg_get_userbyid(d.defaclrole) || ' ' || d.defaclobjtype::text, 'INFO', d.defaclacl::text
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  WHERE n.nspname = 'public' OR d.defaclnamespace = 0
  UNION ALL
  -- V8 event trigger + function body (item 5). Save the body text in the handoff (it is not in the repo).
  SELECT 80, 'V8 trigger', CASE WHEN EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'ensure_rls') THEN 'PASS' ELSE 'STOP' END,
         coalesce((SELECT string_agg(evtname || ' ' || evtevent || ' enabled=' || evtenabled::text || ' tags=' || coalesce(evttags::text, '-')
                                     || ' fn=' || evtfoid::regprocedure::text, ' | ' ORDER BY evtname) FROM pg_event_trigger),
                  'no event trigger (ensure_rls expected on prod)')
  UNION ALL
  SELECT 81, 'V8 body ' || p.oid::regprocedure::text, 'INFO',
         'owner=' || pg_get_userbyid(p.proowner) || ' acl=' || coalesce(p.proacl::text, 'default') || E'\n' || pg_get_functiondef(p.oid)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
  UNION ALL
  -- V9 item 6: every function anon/authenticated can EXECUTE (in schemas they can USE) that is SECURITY DEFINER or runs
  --    dynamic SQL. Each such row is REVIEW: a reviewer explains it, or it is a STOP. No such row = PASS.
  SELECT 90, 'V9 ' || schema || '.' || fn, 'REVIEW',
         'security_definer=' || security_definer || ' dynamic_sql=' || dynamic_sql || ' anon_exec=' || anon_exec || ' auth_exec=' || auth_exec
  FROM v9
  UNION ALL
  SELECT 91, 'V9', 'PASS', 'no API-executable SECURITY DEFINER / dynamic-SQL function'
  WHERE NOT EXISTS (SELECT 1 FROM v9)
  UNION ALL
  -- V10 snapshot schema (before: absent; after: present)
  SELECT 100, 'V10', 'INFO', 'snapshot_schema_exists=' || (to_regnamespace('s2_rollback') IS NOT NULL)::text
)
SELECT check_id, result, detail FROM out ORDER BY ord, check_id;
