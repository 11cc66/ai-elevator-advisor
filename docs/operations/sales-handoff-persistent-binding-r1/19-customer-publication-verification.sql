\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_customer_definition text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'publication command missing: %',v_signature
        USING ERRCODE = '42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',
      to_regprocedure(v_signature),
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute publication command: %',v_signature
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
      RAISE EXCEPTION 'non-Web runtime can execute publication command: %',
        v_signature USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'Web has direct publication table privilege'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'quotation_draft_publication'
      AND indexname = 'quotation_draft_publication_version_key'
      AND indexdef LIKE 'CREATE UNIQUE INDEX%'
  ) THEN
    RAISE EXCEPTION 'publication version uniqueness is missing'
      USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_draft_publication_guard'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_draft_publication_binding_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'publication immutability or binding trigger is missing'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."quotation_draft_publication" AS pub
    JOIN public."quotation_draft_version" AS qv
      ON qv."id" = pub."versionId"
    JOIN public."quotation_draft" AS qd
      ON qd."id" = qv."draftId"
    WHERE qv.status <> 'INTERNAL_REVIEW_APPROVED'
       OR qd."projectId" <> pub."projectId"
       OR qd."handoffId" <> pub."handoffId"
       OR qd."requirementId" <> pub."requirementId"
       OR qd."selectionRunId" <> pub."selectionRunId"
  ) THEN
    RAISE EXCEPTION 'publication row is not bound to an approved exact context'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
  )) INTO v_customer_definition;
  IF position('quotation_draft_review' IN v_customer_definition) > 0
     OR position('sales_follow_up_note' IN v_customer_definition) > 0
     OR position('reviewerUserId' IN v_customer_definition) > 0
     OR position('reason' IN v_customer_definition) > 0 THEN
    RAISE EXCEPTION 'customer publication read can expose internal review data'
      USING ERRCODE = '23514';
  END IF;
  IF position('actor_has_permission_v2' IN v_customer_definition) = 0
     OR position('project.read' IN v_customer_definition) = 0
     OR position('pub."projectId" = p_project_id' IN v_customer_definition) = 0 THEN
    RAISE EXCEPTION 'customer publication read lacks project-scope authorization'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;

SELECT 'CUSTOMER_QUOTE_PUBLICATION_VERIFICATION_PASS' AS result;
