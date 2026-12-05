\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_bad text;
  v_save_definition text;
  v_submit_definition text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)',
    'sales_command.app_sales_submit_quote_draft_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
    'sales_command.app_sales_review_quote_draft_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'quote command missing: %', v_signature
        USING ERRCODE = '42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',
      to_regprocedure(v_signature),
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute quote command: %', v_signature
        USING ERRCODE = '42501';
    END IF;
    IF has_function_privilege(
      'elevator_worker_runtime_v2',
      to_regprocedure(v_signature),
      'EXECUTE'
    ) OR has_function_privilege(
      'elevator_maintenance_runtime_v2',
      to_regprocedure(v_signature),
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'non-Web runtime can execute quote command: %', v_signature
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  SELECT denied.table_name
  INTO v_bad
  FROM (
    VALUES
      ('public."quotation_draft"'),
      ('public."quotation_draft_version"'),
      ('public."quotation_draft_line"'),
      ('public."quotation_draft_review"')
  ) AS denied(table_name)
  WHERE has_table_privilege(
      'elevator_web_runtime_v2', denied.table_name, 'SELECT'
    )
    OR has_table_privilege(
      'elevator_web_runtime_v2', denied.table_name, 'INSERT'
    )
    OR has_table_privilege(
      'elevator_web_runtime_v2', denied.table_name, 'UPDATE'
    )
    OR has_table_privilege(
      'elevator_web_runtime_v2', denied.table_name, 'DELETE'
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Web has direct quote table privilege on %', v_bad
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'quotation_draft_context_key'
      AND indexdef LIKE '%"projectId", "handoffId", "requirementId", "selectionRunId"%'
  ) THEN
    RAISE EXCEPTION 'exact quote context unique index is missing'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS t
    JOIN pg_class AS c ON c.oid = t.tgrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'quotation_draft_review'
      AND t.tgname = 'quotation_draft_review_guard'
      AND NOT t.tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS t
    JOIN pg_class AS c ON c.oid = t.tgrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'quotation_draft_review'
      AND t.tgname = 'quotation_draft_review_binding_guard'
      AND NOT t.tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS t
    JOIN pg_class AS c ON c.oid = t.tgrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'quotation_draft_version'
      AND t.tgname = 'quotation_draft_version_review_binding_guard'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'quote review append-only or binding trigger is missing'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)'
  )) INTO v_save_definition;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_submit_quote_draft_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_submit_definition;

  IF regexp_count(
       v_save_definition,
       'v_handoff\."assignedToId" IS DISTINCT FROM v_actor'
     ) < 2
     OR regexp_count(
       v_submit_definition,
       'v_handoff\."assignedToId" IS DISTINCT FROM v_actor'
     ) < 2 THEN
    RAISE EXCEPTION
      'quote replay branches must revalidate handoff assignment'
      USING ERRCODE = '23514';
  END IF;

  IF position('::bigint' IN v_save_definition) = 0
     OR position('v_subtotal::integer' IN v_save_definition) = 0
     OR position('v_tax::integer' IN v_save_definition) = 0
     OR position('v_total::integer' IN v_save_definition) = 0 THEN
    RAISE EXCEPTION
      'quote totals must aggregate as bigint before integer conversion'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_operation_check'
      AND pg_get_constraintdef(oid)
        LIKE '%QUOTE_REVIEW_LIST%'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_scope_check'
      AND pg_get_constraintdef(oid)
        LIKE '%QUOTE_REVIEW_LIST%'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'r2_audit_operation_check'
      AND pg_get_constraintdef(oid)
        LIKE '%QUOTE_REVIEW%'
  ) THEN
    RAISE EXCEPTION 'quote review claim or audit scope checks are missing'
      USING ERRCODE = '23514';
  END IF;

  SELECT v.id::text
  INTO v_bad
  FROM public."quotation_draft_version" AS v
  LEFT JOIN public."quotation_draft_line" AS l ON l."versionId" = v.id
  GROUP BY v.id, v."subtotalAmountMinor", v."taxAmountMinor",
           v."totalAmountMinor"
  HAVING
    v."totalAmountMinor" <> v."subtotalAmountMinor" + v."taxAmountMinor"
    OR coalesce(sum(l."amountMinor")
      FILTER (WHERE l.category <> 'TAX'),0) <> v."subtotalAmountMinor"
    OR coalesce(sum(l."amountMinor")
      FILTER (WHERE l.category = 'TAX'),0) <> v."taxAmountMinor"
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'quote totals mismatch for version %', v_bad
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT "draftId", max(version) AS version
      FROM public."quotation_draft_version"
      GROUP BY "draftId"
    ) AS latest
    JOIN public."quotation_draft_version" AS v
      ON v."draftId" = latest."draftId"
     AND v.version = latest.version
    WHERE v.status = 'SUPERSEDED'
  ) THEN
    RAISE EXCEPTION 'latest quote version cannot be SUPERSEDED'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;

SELECT 'SALES_QUOTE_VERIFICATION_PASS' AS result;
