\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  IF to_regclass('public.survey_attendance_checklist_item') IS NULL THEN
    RAISE EXCEPTION 'survey attendance checklist table is missing'
      USING ERRCODE='42P01';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_attendance_checklist_item_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'survey attendance checklist guard is missing'
      USING ERRCODE='23514';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_add_survey_checklist_item_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_sales_mark_survey_checklist_received_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_get_survey_attendance_checklist_v1(jsonb,bytea,text,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'survey checklist command missing: %',v_signature
        USING ERRCODE='42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey checklist command: %',
        v_signature USING ERRCODE='42501';
    END IF;
    IF has_function_privilege(
      'elevator_worker_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) OR has_function_privilege(
      'elevator_maintenance_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'non-Web runtime can execute survey checklist command: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF has_table_privilege(
    'elevator_web_runtime_v2',
    'public.survey_attendance_checklist_item',
    'SELECT'
  ) OR has_table_privilege(
    'elevator_web_runtime_v2',
    'public.survey_attendance_checklist_item',
    'INSERT'
  ) OR has_table_privilege(
    'elevator_web_runtime_v2',
    'public.survey_attendance_checklist_item',
    'UPDATE'
  ) THEN
    RAISE EXCEPTION 'Web has direct survey checklist table privilege'
      USING ERRCODE='42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_add_survey_checklist_item_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('"assignedToId" IS DISTINCT FROM v_actor' IN v_definition)=0
     OR position('CHECKLIST_ITEM_EXISTS' IN v_definition)=0
     OR position('v_claim.response_payload->>''outcome''' IN v_definition)=0
     OR position(
          'v_claim.response_payload->>''handoffId''=p_handoff_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''attendanceId''=p_attendance_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''salesUserId''=v_actor'
          IN v_definition
        )=0
     OR position('CONTEXT_STALE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist add authorization is invalid'
      USING ERRCODE='23514';
  END IF;
  IF position('FOR UPDATE' IN v_definition)=0
     OR position('CHECKLIST_FROZEN' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position('consume_sales_actor_claim_v3' IN v_definition)
     OR position('survey_document_submission' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist add freeze guard is invalid'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_mark_survey_checklist_received_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('CHECKLIST_ITEM_ALREADY_RECEIVED' IN v_definition)=0
     OR position('v_claim.response_payload->>''outcome''' IN v_definition)=0
     OR position(
          'v_claim.response_payload->>''handoffId''=p_handoff_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''salesUserId''=v_actor'
          IN v_definition
        )=0
     OR position('FOR UPDATE' IN v_definition)=0
     OR position('SURVEY_CHECKLIST_RECEIVE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist receive authorization is invalid'
      USING ERRCODE='23514';
  END IF;
  IF position('FOR UPDATE' IN v_definition)=0
     OR position('CHECKLIST_FROZEN' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position('consume_sales_actor_claim_v3' IN v_definition)
     OR position('survey_document_submission' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist receive freeze guard is invalid'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_survey_attendance_checklist_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('project.read' IN v_definition)=0
     OR position('survey.appointment.respond' IN v_definition)=0
     OR position('project.manage' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist read authorization is invalid'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'SURVEY_ATTENDANCE_CHECKLIST_VERIFICATION_PASS' AS result;
