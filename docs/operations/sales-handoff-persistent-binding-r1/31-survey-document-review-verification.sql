\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  IF to_regclass('public.survey_document_submission') IS NULL
     OR to_regclass('public.survey_document_review') IS NULL THEN
    RAISE EXCEPTION 'survey document review table is missing'
      USING ERRCODE='42P01';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_document_submission_guard'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_document_review_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'survey document review append-only guard is missing'
      USING ERRCODE='23514';
  END IF;
  IF position(
    'SURVEY_DOCUMENT_REVIEW_SUBMIT'
    IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conname='actor_claim_consumption_operation_check'
    ))
  )=0 OR position(
    'SURVEY_DOCUMENT_REVIEW_DECIDE'
    IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conname='r2_audit_operation_check'
    ))
  )=0 THEN
    RAISE EXCEPTION 'survey document review claim or audit operation is missing'
      USING ERRCODE='23514';
  END IF;
  IF position(
    'SURVEY_DOCUMENT_REVIEW_LIST'
    IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conname='actor_claim_consumption_scope_check'
    ))
  )=0 THEN
    RAISE EXCEPTION 'survey document review list claim scope is missing'
      USING ERRCODE='23514';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('''sales-handoff-project:'' || v_project' IN v_definition)=0
     OR position('INSERT INTO sales_security.actor_claim_consumption'
       IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position(
          'INSERT INTO sales_security.actor_claim_consumption'
          IN v_definition
        ) THEN
    RAISE EXCEPTION 'shared sales claim consumer lacks project lock ordering'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.role_permission rp
    JOIN public.role r ON r.id=rp."roleId"
    WHERE r.code='SURVEY_REVIEWER' AND rp."permissionCode"='survey.review'
  ) THEN
    RAISE EXCEPTION 'SURVEY_REVIEWER permission assignment is missing'
      USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.role_permission rp
    JOIN public.role r ON r.id=rp."roleId"
    WHERE r.code='SYSTEM_ADMIN' AND rp."permissionCode"='survey.review'
  ) THEN
    RAISE EXCEPTION 'SYSTEM_ADMIN must not receive survey.review'
      USING ERRCODE='23514';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_submit_survey_document_review_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_sales_review_survey_document_review_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_get_survey_document_review_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_get_customer_survey_document_review_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_list_survey_document_reviews_v1(jsonb,bytea,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'survey document review command is missing: %',v_signature
        USING ERRCODE='42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey document review command: %',
        v_signature USING ERRCODE='42501';
    END IF;
    IF has_function_privilege(
      'elevator_worker_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) OR has_function_privilege(
      'elevator_maintenance_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'non-Web runtime can execute survey document review command: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.survey_document_submission',
    'public.survey_document_review'
  ] LOOP
    IF has_table_privilege('elevator_web_runtime_v2',v_signature,'SELECT')
       OR has_table_privilege('elevator_web_runtime_v2',v_signature,'INSERT')
       OR has_table_privilege('elevator_web_runtime_v2',v_signature,'UPDATE')
       OR has_table_privilege('elevator_worker_runtime_v2',v_signature,'SELECT')
       OR has_table_privilege('elevator_maintenance_runtime_v2',v_signature,'SELECT') THEN
      RAISE EXCEPTION 'runtime role has direct document review table privilege: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_submit_survey_document_review_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('v_handoff."assignedToId" IS DISTINCT FROM v_actor'
       IN v_definition)=0
     OR position('CHECKLIST_INCOMPLETE' IN v_definition)=0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position('consume_sales_actor_claim_v3' IN v_definition)
     OR position('FOR UPDATE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey document submission guard is incomplete'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_review_survey_document_review_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('survey.review' IN v_definition)=0
     OR position('SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN' IN v_definition)=0
     OR position('SURVEY_DOCUMENT_ALREADY_REVIEWED' IN v_definition)=0
     OR position('publicRequirement' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position('consume_sales_actor_claim_v3' IN v_definition)
     OR position('FOR UPDATE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey document review decision guard is incomplete'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_customer_survey_document_review_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('project.read' IN v_definition)=0
     OR position('survey.appointment.respond' IN v_definition)=0
     OR position('publicRequirement' IN v_definition)=0
     OR position('reviewerUserId' IN v_definition)>0 THEN
    RAISE EXCEPTION 'customer document review response has invalid authority or fields'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_list_survey_document_reviews_v1(jsonb,bytea,text)'
  )) INTO v_definition;
  IF position('survey.review' IN v_definition)=0
     OR position('s."submittedByUserId"<>v_actor' IN v_definition)=0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey document review list scope is incomplete'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'SURVEY_DOCUMENT_REVIEW_VERIFICATION_PASS' AS result;
