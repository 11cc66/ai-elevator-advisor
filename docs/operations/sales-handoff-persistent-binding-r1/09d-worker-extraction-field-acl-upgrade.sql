-- Narrow upgrade for Worker-derived structured extraction fields.
-- Apply only to an approved isolated or formal target before runtime cutover.

\set ON_ERROR_STOP on

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'elevator_worker_runtime_v2'
  ) THEN
    RAISE EXCEPTION 'required Worker runtime role is missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.extraction_field') IS NULL THEN
    RAISE EXCEPTION 'required extraction_field table is missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$precheck$;

GRANT INSERT ON public."extraction_field"
TO "elevator_worker_runtime_v2";

DO $postcheck$
BEGIN
  IF NOT has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.extraction_field',
    'INSERT'
  ) THEN
    RAISE EXCEPTION 'Worker extraction_field INSERT grant is missing'
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_worker_runtime_v2',
       'public.extraction_field',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public.extraction_field',
       'DELETE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public.extraction_field',
       'TRUNCATE'
     ) THEN
    RAISE EXCEPTION 'Worker extraction_field write set is too broad'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
