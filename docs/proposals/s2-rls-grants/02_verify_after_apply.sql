-- DT-20261220-S2: READ-ONLY check AFTER the apply. ONE SELECT, so the Supabase SQL editor shows its single result table
-- (there is no BEGIN/ROLLBACK wrapper, because the editor would show only the ROLLBACK). It writes nothing.
-- Columns: check_id | result | detail. Every row should say PASS. Then re-run 00_verify_before_apply.sql and compare
-- V4/V5/V6/V9 with the saved "before" output.
-- On a FAIL (HoCR G1 P2-3):
--   A3, A4, A5, A6, A7 or A12 FAIL, or any smoke test FAIL -> run the rollback file now, then report to CTO.
--   any other FAIL (A1, A2, A8, A9, A10, A11, A13)    -> KEEP the apply (the site is not affected), report to CTO.
--     e.g. A8 can FAIL when prod's table defaults come from another role; rolling back would undo good changes.

WITH tg AS (
  SELECT c.relname, r.rolname AS grantee, a.privilege_type
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a
  LEFT JOIN pg_roles r ON r.oid = a.grantee
  WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
    AND (r.rolname IN ('anon','authenticated') OR a.grantee = 0)
), cg AS (
  SELECT c.relname, a.attname, r.rolname AS grantee, x.privilege_type
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(a.attacl) x JOIN pg_roles r ON r.oid = x.grantee
  WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped AND r.rolname IN ('anon','authenticated')
), t AS (
  SELECT relname, string_agg(grantee||':'||privilege_type, ',' ORDER BY grantee, privilege_type) AS g
  FROM tg GROUP BY relname
), checks(id, what, ok, got) AS (
  VALUES
  ('A1','RLS on every public table',
     NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity), NULL::text),
  ('A2','no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN for anon/authenticated/PUBLIC',
     NOT EXISTS (SELECT 1 FROM tg WHERE privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN')),
     (SELECT count(*)::text FROM tg WHERE privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'))),
  ('A3','credit_ledger = authenticated:SELECT only',
     coalesce((SELECT g FROM t WHERE relname='credit_ledger'),'') = 'authenticated:SELECT',
     (SELECT g FROM t WHERE relname='credit_ledger')),
  ('A4','settings_private = nothing',
     (SELECT g FROM t WHERE relname='settings_private') IS NULL
       AND NOT EXISTS (SELECT 1 FROM cg WHERE relname='settings_private'),
     (SELECT g FROM t WHERE relname='settings_private')),
  ('A5','conversations = authenticated:SELECT + column UPDATE(title)',
     coalesce((SELECT g FROM t WHERE relname='conversations'),'') = 'authenticated:SELECT'
       AND (SELECT string_agg(grantee||':'||privilege_type||':'||attname, ',' ORDER BY attname) FROM cg
            WHERE relname='conversations' AND privilege_type <> 'SELECT') = 'authenticated:UPDATE:title',
     (SELECT g FROM t WHERE relname='conversations')),
  ('A6','messages = authenticated:SELECT only',
     coalesce((SELECT g FROM t WHERE relname='messages'),'') = 'authenticated:SELECT'
       AND NOT EXISTS (SELECT 1 FROM cg WHERE relname='messages' AND privilege_type <> 'SELECT'),
     (SELECT g FROM t WHERE relname='messages')),
  ('A7','profiles = authenticated:SELECT + column UPDATE(avatar_path)',
     coalesce((SELECT g FROM t WHERE relname='profiles'),'') = 'authenticated:SELECT'
       AND (SELECT string_agg(grantee||':'||privilege_type||':'||attname, ',' ORDER BY attname) FROM cg
            WHERE relname='profiles' AND privilege_type <> 'SELECT') = 'authenticated:UPDATE:avatar_path',
     (SELECT g FROM t WHERE relname='profiles')),
  ('A8','default privileges of run role give API roles no TRUNCATE/REFERENCES/TRIGGER on new tables',
     NOT EXISTS (SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace
                 CROSS JOIN LATERAL aclexplode(d.defaclacl) x JOIN pg_roles r ON r.oid=x.grantee
                 WHERE n.nspname='public' AND d.defaclobjtype='r' AND d.defaclrole = current_user::regrole
                   AND r.rolname IN ('anon','authenticated')
                   AND x.privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN')), NULL),
  ('A9','event trigger ensure_rls enabled',
     EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname='ensure_rls' AND evtenabled <> 'D'), NULL),
  ('A10','rls_auto_enable() not executable by anon/authenticated',
     NOT has_function_privilege('anon','public.rls_auto_enable()','EXECUTE')
       AND NOT has_function_privilege('authenticated','public.rls_auto_enable()','EXECUTE'), NULL),
  ('A11','rollback snapshot present (s2_rollback.grants_before + marker)',
     CASE WHEN to_regclass('s2_rollback.grants_before') IS NULL THEN false
          ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM s2_rollback.grants_before WHERE relname = ''__snapshot__''', false, true, '')))[1]::text = '1' END,
     NULL),
  ('A12','service_role still has ALL on credit_ledger/conversations/messages/profiles',
     (SELECT bool_and(has_table_privilege('service_role', ('public.'||x)::regclass, 'SELECT,INSERT,UPDATE,DELETE'))
      FROM unnest(ARRAY['credit_ledger','conversations','messages','profiles','settings_private']) x), NULL),
  ('A13','no FORCE RLS introduced',
     NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE n.nspname='public' AND c.relforcerowsecurity), NULL)
)
SELECT id AS check_id, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result,
       what || coalesce(' | got: ' || got, '') AS detail
FROM checks ORDER BY length(id), id;
