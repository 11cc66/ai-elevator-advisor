-- Narrow upgrade for the append-only field-review trigger's parent row lock.
-- Apply only to an approved isolated or formal target before runtime cutover.

\set ON_ERROR_STOP on

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM pg_roles
       WHERE rolname = 'elevator_web_runtime_v2'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles
       WHERE rolname = 'elevator_worker_runtime_v2'
     ) THEN
    RAISE EXCEPTION 'required runtime role is missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.extraction_field') IS NULL THEN
    RAISE EXCEPTION 'required extraction_field table is missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$precheck$;

GRANT UPDATE ("id") ON public."extraction_field"
TO "elevator_web_runtime_v2";

DO $postcheck$
DECLARE
  v_web_update_columns text[];
  v_worker_update_columns text[];
BEGIN
  SELECT COALESCE(
    array_agg(a.attname::text ORDER BY a.attname),
    ARRAY[]::text[]
  )
  INTO v_web_update_columns
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_attribute AS a ON a.attrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname = 'extraction_field'
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND has_column_privilege(
      'elevator_web_runtime_v2', c.oid, a.attname, 'UPDATE'
    );
  IF v_web_update_columns IS DISTINCT FROM ARRAY['id']::text[] THEN
    RAISE EXCEPTION 'Web extraction_field UPDATE columns mismatch: %',
      v_web_update_columns
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    array_agg(a.attname::text ORDER BY a.attname),
    ARRAY[]::text[]
  )
  INTO v_worker_update_columns
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_attribute AS a ON a.attrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relname = 'extraction_field'
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND has_column_privilege(
      'elevator_worker_runtime_v2', c.oid, a.attname, 'UPDATE'
    );
  IF v_worker_update_columns IS DISTINCT FROM ARRAY[]::text[] THEN
    RAISE EXCEPTION 'Worker extraction_field UPDATE columns mismatch: %',
      v_worker_update_columns
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public.extraction_field',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public.extraction_field',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public.extraction_field',
       'DELETE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public.extraction_field',
       'TRUNCATE'
     ) THEN
    RAISE EXCEPTION 'Web extraction_field write set is too broad'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
