-- Forward ACL candidate for the append-only document diff manual review
-- ledger. This file is intended for an isolated database until a formal
-- runtime ACL approval is granted.

DO $$
BEGIN
  IF to_regclass(
    'public.document_diff_manual_review'
  ) IS NULL THEN
    RAISE EXCEPTION
      'document_diff_manual_review table is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'elevator_web_runtime_v2'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'elevator_worker_runtime_v2'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'elevator_maintenance_runtime_v2'
  ) THEN
    RAISE EXCEPTION 'required runtime roles are missing';
  END IF;

  REVOKE ALL ON TABLE public.document_diff_manual_review
    FROM
      "elevator_web_runtime_v2",
      "elevator_worker_runtime_v2",
      "elevator_maintenance_runtime_v2";

  GRANT SELECT, INSERT
    ON TABLE public.document_diff_manual_review
    TO "elevator_web_runtime_v2";

  IF NOT has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) OR NOT has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'INSERT'
  ) THEN
    RAISE EXCEPTION 'Web review ledger read/write grant is missing';
  END IF;

  IF has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'UPDATE'
  ) OR has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'DELETE'
  ) OR has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'TRUNCATE'
  ) THEN
    RAISE EXCEPTION 'Web review ledger write set is too broad';
  END IF;

  IF has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) OR has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'INSERT'
  ) OR has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'UPDATE'
  ) OR has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'DELETE'
  ) OR has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'TRUNCATE'
  ) OR has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) OR has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'INSERT'
  ) OR has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'UPDATE'
  ) OR has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'DELETE'
  ) OR has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'TRUNCATE'
  ) THEN
    RAISE EXCEPTION 'Worker or Maintenance review ledger access is too broad';
  END IF;
END
$$;

SELECT
  current_database() AS database_name,
  has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) AS web_select,
  has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'INSERT'
  ) AS web_insert,
  has_table_privilege(
    'elevator_web_runtime_v2',
    'public.document_diff_manual_review',
    'UPDATE'
  ) AS web_update,
  has_table_privilege(
    'elevator_worker_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) AS worker_select,
  has_table_privilege(
    'elevator_maintenance_runtime_v2',
    'public.document_diff_manual_review',
    'SELECT'
  ) AS maintenance_select;
