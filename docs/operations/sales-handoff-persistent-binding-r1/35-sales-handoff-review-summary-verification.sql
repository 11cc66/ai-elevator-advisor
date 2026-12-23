BEGIN;

SET LOCAL search_path = pg_catalog;

DO $verify$
DECLARE
  v_relation text;
  v_runtime text;
  v_function text;
  v_default text;
  v_constraint text;
BEGIN
  IF to_regclass('public."sales_handoff_review_snapshot"') IS NULL
     OR to_regclass('public."sales_handoff_review_snapshot_item"') IS NULL THEN
    RAISE EXCEPTION 'review snapshot tables are missing'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure(
       'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_preview_sales_handoff_review_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_create_handoff_v3(jsonb,bytea,text,text,text,public."SalesHandoffReviewShareMode",text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_sales_handoff_review_summary_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'review summary functions are missing'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_lock_sales_handoff_review_context_v1(text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'raw Web lock wrapper is still installed'
      USING ERRCODE = '42501';
  END IF;

  IF pg_get_functiondef(
       'public.guard_sales_handoff_review_snapshot_v1()'::regprocedure
     ) NOT LIKE '%NEW."creationTransactionId" := txid_current()%' THEN
    RAISE EXCEPTION 'snapshot trigger does not enforce the current transaction ID'
      USING ERRCODE = '23514';
  END IF;

  IF strpos(
       pg_get_functiondef(
         'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)'::regprocedure
       ),
       'file.confirm'
     ) >= strpos(
       pg_get_functiondef(
         'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)'::regprocedure
       ),
       'lock_sales_handoff_review_context_v1'
     ) THEN
    RAISE EXCEPTION 'review lock authorization is not ordered before locking'
      USING ERRCODE = '42501';
  END IF;

  IF pg_get_functiondef(
       'sales_command.app_get_sales_handoff_review_summary_v1(jsonb,bytea,text,text)'::regprocedure
     ) LIKE '%project.manage%'
     OR pg_get_functiondef(
       'sales_command.app_get_sales_handoff_review_summary_v1(jsonb,bytea,text,text)'::regprocedure
     ) NOT LIKE '%handoff."assignedToId" = v_actor%' THEN
    RAISE EXCEPTION 'review summary owner authorization is invalid'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_expr(adbin, adrelid)
  INTO v_default
  FROM pg_attrdef
  WHERE adrelid = 'public."sales_handoff_review_snapshot"'::regclass
    AND adnum = (
      SELECT attnum
      FROM pg_attribute
      WHERE attrelid = 'public."sales_handoff_review_snapshot"'::regclass
        AND attname = 'creationTransactionId'
    );
  IF v_default IS NULL OR v_default NOT LIKE '%txid_current()%' THEN
    RAISE EXCEPTION 'snapshot creation transaction default is invalid'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS index_record
    WHERE index_record.indexrelid =
      'public.sales_handoff_review_snapshot_handoff_key'::regclass
      AND index_record.indisunique
      AND index_record.indisvalid
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_index AS index_record
    WHERE index_record.indexrelid =
      'public.sales_handoff_review_snapshot_item_snapshot_field_key'::regclass
      AND index_record.indisunique
      AND index_record.indisvalid
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_index AS index_record
    WHERE index_record.indexrelid =
      'public.sales_handoff_review_snapshot_identity_key'::regclass
      AND index_record.indisunique
      AND index_record.indisvalid
  ) THEN
    RAISE EXCEPTION 'snapshot unique indexes are invalid'
      USING ERRCODE = '23505';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff_review_snapshot"'::regclass
      AND tgname = 'sales_handoff_review_snapshot_guard'
      AND tgenabled <> 'D'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff_review_snapshot_item"'::regclass
      AND tgname = 'sales_handoff_review_snapshot_item_guard'
      AND tgenabled <> 'D'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff_review_snapshot"'::regclass
      AND tgname = 'sales_handoff_review_snapshot_no_truncate'
      AND tgenabled <> 'D'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff_review_snapshot_item"'::regclass
      AND tgname = 'sales_handoff_review_snapshot_item_no_truncate'
      AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'snapshot immutability triggers are missing or disabled'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_constraintdef(oid)
  INTO v_constraint
  FROM pg_constraint
  WHERE conrelid = 'sales_security.actor_claim_consumption'::regclass
    AND conname = 'actor_claim_consumption_operation_check';
  IF v_constraint IS NULL
     OR v_constraint NOT LIKE '%SALES_HANDOFF_REVIEW_PREVIEW%'
     OR v_constraint NOT LIKE '%SALES_HANDOFF_REVIEW_SUMMARY%' THEN
    RAISE EXCEPTION 'Claim operation allowlist is incomplete'
      USING ERRCODE = '23514';
  END IF;

  FOREACH v_relation IN ARRAY ARRAY[
    'sales_handoff_review_snapshot',
    'sales_handoff_review_snapshot_item'
  ] LOOP
    FOREACH v_runtime IN ARRAY ARRAY[
      'elevator_web_runtime_v2',
      'elevator_worker_runtime_v2',
      'elevator_maintenance_runtime_v2'
    ] LOOP
      IF has_table_privilege(
           v_runtime, format('public.%I', v_relation), 'SELECT'
         )
         OR has_table_privilege(
           v_runtime, format('public.%I', v_relation), 'INSERT'
         )
         OR has_table_privilege(
           v_runtime, format('public.%I', v_relation), 'UPDATE'
         )
         OR has_table_privilege(
           v_runtime, format('public.%I', v_relation), 'DELETE'
         )
         OR has_table_privilege(
           v_runtime, format('public.%I', v_relation), 'TRUNCATE'
         ) THEN
        RAISE EXCEPTION '% retains direct privilege on public.%',
          v_runtime, v_relation
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END LOOP;

  IF has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_security', 'USAGE'
     )
     OR has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_security.lock_sales_handoff_review_context_v1(text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web can access the private sales security schema'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_function IN ARRAY ARRAY[
    'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)',
    'sales_command.app_preview_sales_handoff_review_v1(jsonb,bytea,text,text,text)',
    'sales_command.app_sales_create_handoff_v3(jsonb,bytea,text,text,text,public."SalesHandoffReviewShareMode",text,text,text)',
    'sales_command.app_get_sales_handoff_review_summary_v1(jsonb,bytea,text,text)'
  ] LOOP
    IF NOT has_function_privilege(
         'elevator_web_runtime_v2', v_function, 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Web is missing EXECUTE on %', v_function
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web retains the legacy handoff create command'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_table_privilege(
       'elevator_sales_definer',
       'public.sales_handoff_review_snapshot',
       'SELECT,INSERT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public.sales_handoff_review_snapshot_item',
       'SELECT,INSERT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer', 'public.file', 'projectId', 'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.file_version',
       'detectedMimeType',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.file_extraction',
       'status',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.extraction_field',
       'fieldLabel',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.document_diff_manual_review',
       'reviewStatus',
       'SELECT'
     ) THEN
    RAISE EXCEPTION 'sales definer privileges are incomplete'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;

SELECT 'PASS sales handoff review summary catalog, constraints and ACL';

ROLLBACK;
