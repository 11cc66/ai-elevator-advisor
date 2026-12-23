-- Read-only preflight. Run against the intended isolated database clone first.
-- Do not include credentials or connection strings in captured evidence.

SELECT current_database() AS database_name,
       current_user AS execution_role,
       current_setting('server_version') AS server_version;

SELECT n.nspname AS schema_name, r.rolname AS owner
FROM pg_namespace AS n
JOIN pg_roles AS r ON r.oid = n.nspowner
WHERE n.nspname IN ('public', 'sales_security', 'sales_command')
ORDER BY n.nspname;

SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolcanlogin,
       rolinherit, rolreplication, rolbypassrls
FROM pg_roles
WHERE rolname IN (
  'elevator_owner',
  'elevator_migration',
  'elevator_web_runtime_v2',
  'elevator_worker_runtime_v2',
  'elevator_sales_definer',
  'elevator_app'
)
ORDER BY rolname;

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN (
    'building_requirement',
    'selection_run',
    'sales_handoff',
    'sales_follow_up_note'
  )
ORDER BY tablename, indexname;

SELECT conrelid::regclass AS relation,
       conname,
       contype,
       convalidated,
       pg_get_constraintdef(oid, true) AS definition
FROM pg_constraint
WHERE conrelid IN (
  'public."building_requirement"'::regclass,
  'public."selection_run"'::regclass,
  'public."sales_handoff"'::regclass,
  'public."sales_follow_up_note"'::regclass
)
ORDER BY conrelid::regclass::text, conname;

SELECT p.oid::regprocedure AS exact_signature,
       r.rolname AS owner,
       p.prosecdef,
       p.proconfig,
       p.proacl
FROM pg_proc AS p
JOIN pg_roles AS r ON r.oid = p.proowner
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname IN ('sales_security', 'sales_command')
ORDER BY p.oid::regprocedure::text;

SELECT gid, prepared, owner, database, transaction
FROM pg_prepared_xacts
ORDER BY prepared;

SELECT pid, usename, application_name, state, backend_start, xact_start
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid()
ORDER BY backend_start;

SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('selection_run', 'sales_handoff', 'sales_follow_up_note')
  AND column_name IN (
    'requirementProjectId',
    'boundRequirementId',
    'boundSelectionRunId',
    'selectionRunProjectId',
    'selectionRunRequirementId',
    'createPayload',
    'requestKey',
    'operationType',
    'protocolVersion',
    'requestPayload',
    'statusAfter'
  )
ORDER BY table_name, column_name;
