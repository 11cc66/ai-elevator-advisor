\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_propose_survey_appointment_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_customer_respond_survey_appointment_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'survey appointment command missing: %',v_signature
        USING ERRCODE='42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey appointment command: %',
        v_signature USING ERRCODE='42501';
    END IF;
    IF has_function_privilege(
      'elevator_worker_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) OR has_function_privilege(
      'elevator_maintenance_runtime_v2',to_regprocedure(v_signature),'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'non-Web runtime can execute survey appointment command: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF has_table_privilege('elevator_web_runtime_v2',
       'public.survey_appointment','SELECT')
     OR has_table_privilege('elevator_web_runtime_v2',
       'public.survey_appointment','INSERT')
     OR has_table_privilege('elevator_web_runtime_v2',
       'public.survey_appointment_response','SELECT')
     OR has_table_privilege('elevator_web_runtime_v2',
       'public.survey_appointment_response','INSERT') THEN
    RAISE EXCEPTION 'Web has direct survey appointment table privilege'
      USING ERRCODE='42501';
  END IF;
  IF to_regclass('survey_appointment_id_project_key') IS NULL
     OR to_regclass('survey_appointment_sales_request_key') IS NULL
     OR to_regclass('survey_appointment_response_appointment_key') IS NULL
     OR to_regclass('survey_appointment_response_appointment_project_key') IS NULL
     OR to_regclass('survey_appointment_response_customer_request_key') IS NULL THEN
    RAISE EXCEPTION 'survey appointment uniqueness is missing'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_appointment_append_only' AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_appointment_response_append_only' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'survey appointment append-only trigger is missing'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_propose_survey_appointment_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('"assignedToId" IS DISTINCT FROM v_actor' IN v_definition)=0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition)=0
     OR position('v_proposed <= clock_timestamp()' IN v_definition)=0
     OR position('NOT v_latest.expired' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey appointment proposal lacks authorization or context guards'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_customer_respond_survey_appointment_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('survey.appointment.respond' IN v_definition)=0
     OR position('v_latest_id IS DISTINCT FROM p_appointment_id' IN v_definition)=0
     OR position('APPOINTMENT_CONTEXT_STALE' IN v_definition)=0
     OR position('APPOINTMENT_EXPIRED' IN v_definition)=0
     OR position('v_appointment."proposedAt"<=clock_timestamp()' IN v_definition)=0
     OR position('r.id=v_claim.receipt_id' IN v_definition)=0
     OR position('r."projectId"=p_project_id' IN v_definition)=0
     OR position('r."appointmentId"=p_appointment_id' IN v_definition)=0
     OR position('r."customerUserId"=v_actor' IN v_definition)=0
     OR position(
          'v_claim.response_payload->>''projectId''=p_project_id'
          IN v_definition
        )=0
     OR position(
          'v_claim.response_payload->>''appointmentId''=p_appointment_id'
          IN v_definition
        )=0
     OR position('r."requestKey"=v_request' IN v_definition)>0
     OR position('personnel' IN lower(v_definition))>0 THEN
    RAISE EXCEPTION 'survey appointment response guard is invalid'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text)'
  )) INTO v_definition;
  IF position('project.read' IN v_definition)=0
     OR position('RESCHEDULE_REQUESTED' IN v_definition)=0
     OR position('EXPIRED' IN v_definition)=0
     OR position('v_handoff."assignedToId"=v_actor' IN v_definition)=0
     OR position('survey.appointment.respond' IN v_definition)=0
     OR position('project.manage' IN v_definition)=0
     OR position('''REJECTED'',''SURVEY_APPOINTMENT_LIST''' IN v_definition)=0
     OR position('survey_report' IN lower(v_definition))>0 THEN
    RAISE EXCEPTION 'survey appointment list authorization is invalid'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'SURVEY_APPOINTMENT_VERIFICATION_PASS' AS result;
