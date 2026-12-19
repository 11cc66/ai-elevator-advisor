-- Read-only identity and ACL verification.
-- Run separately as each approved LOGIN:
--   psql ... -v expected_session_role=elevator_web_login_v2
--              -v expected_runtime_role=elevator_web_runtime_v2
--              -f 10-runtime-identity-verification.sql

\set ON_ERROR_STOP on

SELECT set_config(
  'elevator.expected_session_role',
  :'expected_session_role',
  false
);
SELECT set_config(
  'elevator.expected_runtime_role',
  :'expected_runtime_role',
  false
);

SELECT
  current_database() AS database_name,
  session_user AS session_role,
  current_user AS runtime_role,
  current_setting('elevator.expected_session_role') AS expected_session_role,
  current_setting('elevator.expected_runtime_role') AS expected_runtime_role;

DO $identity$
DECLARE
  v_actual_columns text[];
  v_forbidden_tables text[];
BEGIN
  IF session_user IS DISTINCT FROM
       current_setting('elevator.expected_session_role')
     OR current_user IS DISTINCT FROM
       current_setting('elevator.expected_runtime_role') THEN
    RAISE EXCEPTION
      'runtime identity mismatch: session_user=%, current_user=%',
      session_user, current_user
      USING ERRCODE = '42501';
  END IF;

  IF current_user <> 'elevator_owner' THEN
    IF has_database_privilege(
         current_user, current_database(), 'CREATE'
       )
       OR has_schema_privilege(current_user, 'public', 'CREATE')
       OR has_schema_privilege(current_user, 'sales_security', 'USAGE') THEN
      RAISE EXCEPTION
        'runtime identity has forbidden DDL/private-schema access'
        USING ERRCODE = '42501';
    END IF;

    IF pg_has_role(current_user, 'elevator_owner', 'MEMBER')
       OR pg_has_role(
         current_user, 'elevator_sales_definer', 'MEMBER'
       ) THEN
      RAISE EXCEPTION
        'runtime identity can reach owner or sales definer'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF current_user = 'elevator_web_runtime_v2' THEN
    SELECT COALESCE(
      array_agg(a.attname::text ORDER BY a.attname),
      ARRAY[]::text[]
    )
    INTO v_actual_columns
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'file'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND has_column_privilege(
        current_user, c.oid, a.attname, 'UPDATE'
      );
    IF v_actual_columns IS DISTINCT FROM
         ARRAY['currentVersionId', 'updatedAt']::text[] THEN
      RAISE EXCEPTION
        'Web File UPDATE column set mismatch: %',
        v_actual_columns
        USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(
      array_agg(a.attname::text ORDER BY a.attname),
      ARRAY[]::text[]
    )
    INTO v_actual_columns
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'file_version'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND has_column_privilege(
        current_user, c.oid, a.attname, 'UPDATE'
      );
    IF v_actual_columns IS DISTINCT FROM
         ARRAY[
           'integrityStatus',
           'lastIntegrityVerifiedAt',
           'recognitionStatus',
           'updatedAt'
         ]::text[] THEN
      RAISE EXCEPTION
        'Web FileVersion UPDATE column set mismatch: %',
        v_actual_columns
        USING ERRCODE = '42501';
    END IF;

    IF NOT has_table_privilege(
         current_user, 'public."session"', 'INSERT'
       )
       OR NOT has_table_privilege(
         current_user, 'public."building_requirement"', 'INSERT'
       )
       OR NOT has_column_privilege(
         current_user, 'public."file_version"', 'integrityStatus', 'UPDATE'
       )
       OR NOT has_column_privilege(
         current_user,
         'public."file_version"',
         'lastIntegrityVerifiedAt',
         'UPDATE'
       )
       OR NOT has_column_privilege(
         current_user, 'public."file_version"', 'recognitionStatus', 'UPDATE'
       )
       OR NOT has_column_privilege(
         current_user, 'public."file_version"', 'updatedAt', 'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."file_version"', 'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."file_extraction"', 'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."sales_handoff"', 'SELECT'
       )
       OR has_any_column_privilege(
         current_user, 'public."customer"', 'UPDATE'
       )
       OR NOT has_column_privilege(
         current_user,
         'public."file"',
         'currentVersionId',
         'UPDATE'
       )
       OR NOT has_column_privilege(
         current_user,
         'public."file"',
         'updatedAt',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."file"', 'UPDATE'
       )
       OR NOT has_schema_privilege(current_user, 'pgboss', 'USAGE')
       OR has_schema_privilege(current_user, 'pgboss', 'CREATE') THEN
      RAISE EXCEPTION 'Web runtime ACL contract mismatch'
        USING ERRCODE = '42501';
    END IF;
  ELSIF current_user = 'elevator_worker_runtime_v2' THEN
    SELECT COALESCE(array_agg(table_name ORDER BY table_name), ARRAY[]::text[])
    INTO v_forbidden_tables
    FROM unnest(
      ARRAY[
        'file_upload_intent',
        'file_upload_attempt',
        'storage_object_binding',
        'storage_object_lifecycle',
        'storage_object_operation'
      ]::text[]
    ) AS table_name
    WHERE has_any_column_privilege(
            current_user,
            format('public.%I', table_name),
            'INSERT'
          )
       OR has_any_column_privilege(
            current_user,
            format('public.%I', table_name),
            'UPDATE'
          )
       OR has_table_privilege(
            current_user,
            format('public.%I', table_name),
            'DELETE'
          )
       OR has_table_privilege(
            current_user,
            format('public.%I', table_name),
            'TRUNCATE'
          );
    IF cardinality(v_forbidden_tables) > 0 THEN
      RAISE EXCEPTION
        'Worker retains write privileges on P1-3 tables: %',
        v_forbidden_tables
        USING ERRCODE = '42501';
    END IF;

    IF NOT has_table_privilege(
         current_user, 'public."file_extraction"', 'UPDATE'
       )
       OR NOT has_table_privilege(
         current_user, 'public."audit_log"', 'INSERT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."storage_object_lifecycle"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."storage_object_operation"',
         'SELECT'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_lifecycle"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_lifecycle"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_operation"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_operation"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."sales_handoff"', 'SELECT'
       )
       OR NOT has_schema_privilege(current_user, 'pgboss', 'USAGE')
       OR has_schema_privilege(current_user, 'pgboss', 'CREATE') THEN
      RAISE EXCEPTION 'Worker runtime ACL contract mismatch'
        USING ERRCODE = '42501';
    END IF;
  ELSIF current_user = 'elevator_maintenance_runtime_v2' THEN
    SELECT COALESCE(array_agg(table_name ORDER BY table_name), ARRAY[]::text[])
    INTO v_forbidden_tables
    FROM unnest(
      ARRAY[
        'file_upload_intent',
        'file_upload_attempt',
        'storage_object_binding',
        'storage_object_lifecycle',
        'storage_object_operation'
      ]::text[]
    ) AS table_name
    WHERE has_any_column_privilege(
            current_user,
            format('public.%I', table_name),
            'INSERT'
          )
       OR has_any_column_privilege(
            current_user,
            format('public.%I', table_name),
            'UPDATE'
          )
       OR has_table_privilege(
            current_user,
            format('public.%I', table_name),
            'DELETE'
          )
       OR has_table_privilege(
            current_user,
            format('public.%I', table_name),
            'TRUNCATE'
          );
    IF cardinality(v_forbidden_tables) > 0 THEN
      RAISE EXCEPTION
        'Maintenance retains write privileges on P1-3 tables: %',
        v_forbidden_tables
        USING ERRCODE = '42501';
    END IF;

    IF NOT has_table_privilege(
         current_user, 'public."system_metadata"', 'UPDATE'
       )
       OR NOT has_table_privilege(
         current_user, 'public."file_extraction"', 'UPDATE'
       )
       OR NOT has_table_privilege(
         current_user, 'public."audit_log"', 'INSERT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."storage_object_binding"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."storage_object_lifecycle"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."storage_object_operation"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'SELECT'
       )
       OR NOT has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'SELECT'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_binding"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_lifecycle"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."storage_object_operation"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'INSERT'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_intent"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user,
         'public."file_upload_attempt"',
         'UPDATE'
       )
       OR has_table_privilege(
         current_user, 'public."sales_handoff"', 'SELECT'
       )
       OR has_schema_privilege(current_user, 'pgboss', 'USAGE') THEN
      RAISE EXCEPTION 'Maintenance runtime ACL contract mismatch'
        USING ERRCODE = '42501';
    END IF;
  ELSIF current_user = 'elevator_pgboss_owner' THEN
    IF NOT has_schema_privilege(current_user, 'pgboss', 'CREATE')
       OR has_schema_privilege(current_user, 'public', 'CREATE')
       OR has_table_privilege(
         current_user, 'public."sales_handoff"', 'SELECT'
       ) THEN
      RAISE EXCEPTION 'pg-boss installer identity ACL contract mismatch'
        USING ERRCODE = '42501';
    END IF;
  ELSIF current_user = 'elevator_owner' THEN
    IF session_user IS DISTINCT FROM
         'elevator_migration_login_v2'
       OR NOT has_database_privilege(
         current_user, current_database(), 'CREATE'
       )
       OR NOT has_schema_privilege(current_user, 'public', 'CREATE')
       OR EXISTS (
         SELECT 1
         FROM pg_roles
         WHERE rolname = 'elevator_owner'
           AND (
             rolsuper
             OR rolcreatedb
             OR rolcreaterole
             OR rolreplication
             OR rolbypassrls
           )
       )
       OR pg_has_role(
         'elevator_owner',
         'elevator_sales_definer',
         'MEMBER'
       )
       OR pg_has_role(
         'elevator_owner',
         'elevator_pgboss_owner',
         'MEMBER'
       )
       OR pg_has_role(
         'elevator_owner',
         'elevator_web_runtime_v2',
         'MEMBER'
       )
       OR pg_has_role(
         'elevator_owner',
         'elevator_worker_runtime_v2',
         'MEMBER'
       )
       OR pg_has_role(
         'elevator_owner',
         'elevator_maintenance_runtime_v2',
         'MEMBER'
       ) THEN
      RAISE EXCEPTION 'migration identity is not operating as owner'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'unexpected runtime role %', current_user
      USING ERRCODE = '42501';
  END IF;
END;
$identity$;

SELECT
  CASE WHEN current_user = 'elevator_web_runtime_v2' THEN
    ARRAY(
      SELECT a.attname::text
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      JOIN pg_attribute AS a ON a.attrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = 'file'
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND has_column_privilege(
          current_user, c.oid, a.attname, 'UPDATE'
        )
      ORDER BY a.attname
    )
  ELSE ARRAY[]::text[] END AS web_file_update_columns,
  CASE WHEN current_user = 'elevator_web_runtime_v2' THEN
    ARRAY(
      SELECT a.attname::text
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      JOIN pg_attribute AS a ON a.attrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = 'file_version'
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND has_column_privilege(
          current_user, c.oid, a.attname, 'UPDATE'
        )
      ORDER BY a.attname
    )
  ELSE ARRAY[]::text[] END AS web_file_version_update_columns,
  has_any_column_privilege(
    current_user, 'public."customer"', 'UPDATE'
  ) AS customer_column_update,
  has_table_privilege(
    current_user, 'public."sales_handoff"', 'SELECT'
  ) AS sales_handoff_select,
  has_table_privilege(
    current_user, 'public."sales_handoff"', 'INSERT'
  ) AS sales_handoff_insert,
  has_table_privilege(
    current_user, 'public."sales_handoff"', 'UPDATE'
  ) AS sales_handoff_update,
  has_table_privilege(
    current_user, 'public."sales_handoff"', 'DELETE'
  ) AS sales_handoff_delete,
  has_schema_privilege(
    current_user, 'sales_security', 'USAGE'
  ) AS sales_security_usage;

SELECT
  has_table_privilege(
    current_user, 'public."file_extraction"', 'SELECT'
  ) AS file_extraction_select,
  has_table_privilege(
    current_user, 'public."file_extraction"', 'UPDATE'
  ) AS file_extraction_update,
  has_table_privilege(
    current_user, 'public."audit_log"', 'INSERT'
  ) AS audit_log_insert,
  has_schema_privilege(
    current_user, 'pgboss', 'USAGE'
  ) AS pgboss_usage;
