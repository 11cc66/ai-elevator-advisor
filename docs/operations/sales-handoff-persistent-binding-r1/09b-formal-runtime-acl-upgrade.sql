-- Narrow upgrade from the pre-publication-fix formal ACL.
-- This does not rerun the full 09 ACL reset. It changes only:
--   * Web UPDATE privileges on public.file and public.file_version;
--   * Worker/Maintenance write privileges on the five P1-3 chain tables;
--   * Worker/Maintenance SELECT privileges on those five tables.
--
-- Run as the approved DBA after 09/09a and before formal cutover.

\set ON_ERROR_STOP on

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles
                 WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles
                    WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles
                    WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required runtime role is missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.file') IS NULL
     OR to_regclass('public.file_version') IS NULL
     OR to_regclass('public.file_upload_intent') IS NULL
     OR to_regclass('public.file_upload_attempt') IS NULL
     OR to_regclass('public.storage_object_binding') IS NULL
     OR to_regclass('public.storage_object_lifecycle') IS NULL
     OR to_regclass('public.storage_object_operation') IS NULL THEN
    RAISE EXCEPTION 'required file lifecycle table is missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$roles$;

-- Remove only Web UPDATE grants on these two tables, including any stale
-- column grants. Other table, sequence, function and schema grants remain
-- untouched.
REVOKE UPDATE ON public."file"
FROM "elevator_web_runtime_v2";
REVOKE UPDATE ON public."file_version"
FROM "elevator_web_runtime_v2";

DO $clear_web_column_updates$
DECLARE
  v_table text;
  v_column text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['file', 'file_version']::text[]
  LOOP
    FOR v_column IN
      SELECT a.attname
      FROM pg_attribute AS a
      WHERE a.attrelid = format('public.%I', v_table)::regclass
        AND a.attnum > 0
        AND NOT a.attisdropped
    LOOP
      EXECUTE format(
        'REVOKE UPDATE (%I) ON public.%I FROM %I',
        v_column,
        v_table,
        'elevator_web_runtime_v2'
      );
    END LOOP;
  END LOOP;
END;
$clear_web_column_updates$;

GRANT UPDATE ("currentVersionId", "updatedAt")
ON public."file"
TO "elevator_web_runtime_v2";

GRANT UPDATE (
  "integrityStatus",
  "lastIntegrityVerifiedAt",
  "recognitionStatus",
  "updatedAt"
)
ON public."file_version"
TO "elevator_web_runtime_v2";

-- Worker and Maintenance need to read the P1-3 invariant chain because the
-- deferred trigger functions are SECURITY INVOKER. They never need to write
-- those tables.
DO $clear_lifecycle_writes$
DECLARE
  v_table text;
  v_column text;
  v_role text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'file_upload_intent',
    'file_upload_attempt',
    'storage_object_binding',
    'storage_object_lifecycle',
    'storage_object_operation'
  ]::text[]
  LOOP
    FOREACH v_role IN ARRAY ARRAY[
      'elevator_worker_runtime_v2',
      'elevator_maintenance_runtime_v2'
    ]::text[]
    LOOP
      EXECUTE format(
        'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM %I',
        v_table,
        v_role
      );

      FOR v_column IN
        SELECT a.attname
        FROM pg_attribute AS a
        WHERE a.attrelid = format('public.%I', v_table)::regclass
          AND a.attnum > 0
          AND NOT a.attisdropped
      LOOP
        EXECUTE format(
          'REVOKE INSERT (%I), UPDATE (%I) ON public.%I FROM %I',
          v_column,
          v_column,
          v_table,
          v_role
        );
      END LOOP;
    END LOOP;
  END LOOP;
END;
$clear_lifecycle_writes$;

GRANT SELECT ON
  public."file_upload_intent",
  public."file_upload_attempt",
  public."storage_object_binding",
  public."storage_object_lifecycle",
  public."storage_object_operation"
TO "elevator_worker_runtime_v2",
   "elevator_maintenance_runtime_v2";

DO $postcheck$
DECLARE
  v_actual_columns text[];
  v_forbidden_tables text[];
  v_role text;
BEGIN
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
      'elevator_web_runtime_v2', c.oid, a.attname, 'UPDATE'
    );
  IF v_actual_columns IS DISTINCT FROM
       ARRAY['currentVersionId', 'updatedAt']::text[] THEN
    RAISE EXCEPTION 'upgraded Web File UPDATE set is incorrect: %',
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
      'elevator_web_runtime_v2', c.oid, a.attname, 'UPDATE'
    );
  IF v_actual_columns IS DISTINCT FROM
       ARRAY[
         'integrityStatus',
         'lastIntegrityVerifiedAt',
         'recognitionStatus',
         'updatedAt'
       ]::text[] THEN
    RAISE EXCEPTION 'upgraded Web FileVersion UPDATE set is incorrect: %',
      v_actual_columns
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_web_runtime_v2', 'public.file', 'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public.file_version', 'UPDATE'
     ) THEN
    RAISE EXCEPTION 'upgraded Web role retains table-wide UPDATE'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_role IN ARRAY ARRAY[
    'elevator_worker_runtime_v2',
    'elevator_maintenance_runtime_v2'
  ]::text[]
  LOOP
    SELECT COALESCE(
      array_agg(table_name ORDER BY table_name),
      ARRAY[]::text[]
    )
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
    WHERE NOT has_table_privilege(
            v_role,
            format('public.%I', table_name),
            'SELECT'
          )
       OR has_any_column_privilege(
            v_role,
            format('public.%I', table_name),
            'INSERT'
          )
       OR has_any_column_privilege(
            v_role,
            format('public.%I', table_name),
            'UPDATE'
          )
       OR has_table_privilege(
            v_role,
            format('public.%I', table_name),
            'DELETE'
          )
       OR has_table_privilege(
            v_role,
            format('public.%I', table_name),
            'TRUNCATE'
          );
    IF cardinality(v_forbidden_tables) > 0 THEN
      RAISE EXCEPTION
        'lifecycle ACL upgrade mismatch for %: %',
        v_role,
        v_forbidden_tables
        USING ERRCODE = '42501';
    END IF;
  END LOOP;
END;
$postcheck$;

COMMIT;
