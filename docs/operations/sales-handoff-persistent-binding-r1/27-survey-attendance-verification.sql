\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  IF to_regclass('public.survey_attendance_record') IS NULL THEN
    RAISE EXCEPTION 'survey attendance table is missing'
      USING ERRCODE='42P01';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_attendance_record_append_only'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'survey attendance append-only trigger is missing'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname='survey_attendance_record_appointmentId_key'
      AND relkind='i'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname='survey_attendance_record_appointmentId_projectId_key'
      AND relkind='i'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE relname='survey_attendance_record_salesUserId_requestKey_key'
      AND relkind='i'
  ) THEN
    RAISE EXCEPTION 'survey attendance uniqueness is missing'
      USING ERRCODE='23514';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_record_survey_attendance_v1(jsonb,bytea,text,text,text,text,text,text,text)',
    'sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'survey attendance command missing: %',v_signature
        USING ERRCODE='42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey attendance command: %',
        v_signature USING ERRCODE='42501';
    END IF;
    IF has_function_privilege(
      'elevator_worker_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) OR has_function_privilege(
      'elevator_maintenance_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'non-Web runtime can execute survey attendance command: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF has_table_privilege(
    'elevator_web_runtime_v2','public.survey_attendance_record','SELECT'
  ) OR has_table_privilege(
    'elevator_web_runtime_v2','public.survey_attendance_record','INSERT'
  ) THEN
    RAISE EXCEPTION 'Web has direct survey attendance table privilege'
      USING ERRCODE='42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_record_survey_attendance_v1(jsonb,bytea,text,text,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('"assignedToId" IS DISTINCT FROM v_actor' IN v_definition)=0
     OR position('APPOINTMENT_NOT_CONFIRMED' IN v_definition)=0
     OR position('APPOINTMENT_STALE' IN v_definition)=0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition)=0
     OR position('ATTENDANCE_ALREADY_RECORDED' IN v_definition)=0
     OR position('r.id=v_claim.receipt_id' IN v_definition)=0
     OR position(
          'v_claim.response_payload->>''handoffId''=p_handoff_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''appointmentId''=p_appointment_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''salesUserId''=v_actor'
          IN v_definition
        )=0
     OR position('SURVEY_ATTENDANCE_CREATE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey attendance write authorization is invalid'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('project.read' IN v_definition)=0
     OR position('survey.appointment.respond' IN v_definition)=0
     OR position('project.manage' IN v_definition)=0
     OR position('v_handoff."assignedToId"=v_actor' IN v_definition)=0
     OR position('v_response.action<>''CONFIRM''' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey attendance read authorization is invalid'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'SURVEY_ATTENDANCE_VERIFICATION_PASS' AS result;
