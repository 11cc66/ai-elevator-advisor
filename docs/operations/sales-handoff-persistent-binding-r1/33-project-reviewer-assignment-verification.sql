\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_definition text;
BEGIN
  IF to_regprocedure(
       'sales_command.app_assign_project_reviewer_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_revoke_project_reviewer_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'project reviewer command is missing'
      USING ERRCODE='42883';
  END IF;
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_assign_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_revoke_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute project reviewer commands'
      USING ERRCODE='42501';
  END IF;
  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_assign_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_assign_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) OR has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_revoke_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_revoke_project_reviewer_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute project reviewer commands'
      USING ERRCODE='42501';
  END IF;
  IF has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','INSERT'
     ) OR has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','UPDATE'
     ) OR has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','DELETE'
     ) THEN
    RAISE EXCEPTION 'Web has direct user_role write privilege'
      USING ERRCODE='42501';
  END IF;
  IF NOT has_table_privilege(
       'elevator_sales_definer','public."user_role"','SELECT'
     ) OR NOT has_table_privilege(
       'elevator_sales_definer','public."user_role"','INSERT'
     ) OR NOT has_table_privilege(
       'elevator_sales_definer','public."user_role"','DELETE'
     ) OR has_table_privilege(
       'elevator_sales_definer','public."user_role"','UPDATE'
     ) THEN
    RAISE EXCEPTION 'sales definer user_role privilege scope is invalid'
      USING ERRCODE='42501';
  END IF;
  IF position(
       'PROJECT_REVIEWER_ASSIGN'
       IN pg_get_constraintdef((
         SELECT oid FROM pg_constraint
         WHERE conname='actor_claim_consumption_operation_check'
       ))
     )=0
     OR position(
       'PROJECT_REVIEWER_REVOKE'
       IN pg_get_constraintdef((
         SELECT oid FROM pg_constraint
         WHERE conname='actor_claim_consumption_operation_check'
       ))
     )=0 THEN
    RAISE EXCEPTION 'project reviewer claim operations are missing'
      USING ERRCODE='23514';
  END IF;
  IF position(
       'PROJECT_REVIEWER_ASSIGN'
       IN pg_get_constraintdef((
         SELECT oid FROM pg_constraint
         WHERE conname='r2_audit_operation_check'
       ))
     )=0
     OR position(
       'PROJECT_REVIEWER_REVOKE'
       IN pg_get_constraintdef((
         SELECT oid FROM pg_constraint
         WHERE conname='r2_audit_operation_check'
       ))
     )=0 THEN
    RAISE EXCEPTION 'project reviewer audit operations are missing'
      USING ERRCODE='23514';
  END IF;
  IF (
    SELECT count(*)
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='QUOTE_REVIEWER'
      AND rp."permissionCode" IN ('project.read','quote.review')
  )<>2 OR (
    SELECT count(*)
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='QUOTE_REVIEWER'
  )<>2 OR (
    SELECT count(*)
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SURVEY_REVIEWER'
      AND rp."permissionCode" IN ('project.read','survey.review')
  )<>2 OR (
    SELECT count(*)
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SURVEY_REVIEWER'
  )<>2 THEN
    RAISE EXCEPTION 'reviewer roles have unexpected permission scope'
      USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SYSTEM_ADMIN'
      AND rp."permissionCode" IN ('quote.review','survey.review')
  ) THEN
    RAISE EXCEPTION 'SYSTEM_ADMIN unexpectedly has reviewer permission'
      USING ERRCODE='23514';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_assign_project_reviewer_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('project.manage' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('append_r2_audit_event_v3' IN v_definition)=0
     OR position('FOR UPDATE' IN v_definition)=0
     OR position('INVALID_REVIEWER_ROLE' IN v_definition)=0
     OR position('INVALID_REVIEWER_USER' IN v_definition)=0
     OR position('v_claim.receipt_type' IN v_definition)=0
     OR position('v_replayed_outcome' IN v_definition)=0
     OR position('actor_has_permission_v2' IN v_definition)
        > position('v_claim.receipt_type' IN v_definition) THEN
    RAISE EXCEPTION 'project reviewer assignment command guard is incomplete'
      USING ERRCODE='23514';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_revoke_project_reviewer_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('project.manage' IN v_definition)=0
     OR position('consume_sales_actor_claim_v3' IN v_definition)=0
     OR position('append_r2_audit_event_v3' IN v_definition)=0
     OR position('FOR UPDATE' IN v_definition)=0
     OR position('DELETE FROM public."user_role"' IN v_definition)=0
     OR position('v_claim.receipt_type' IN v_definition)=0
     OR position('v_replayed_revoked' IN v_definition)=0
     OR position('jsonb_typeof(v_claim.response_payload->''revoked'')'
       IN v_definition)=0
     OR position('actor_has_permission_v2' IN v_definition)
        > position('v_claim.receipt_type' IN v_definition) THEN
    RAISE EXCEPTION 'project reviewer revocation command guard is incomplete'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'PROJECT_REVIEWER_ASSIGNMENT_VERIFICATION_PASS' AS result;
