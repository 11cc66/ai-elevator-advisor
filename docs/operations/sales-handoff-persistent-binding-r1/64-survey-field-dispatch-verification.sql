-- Verification for SQL 63 (industry pilot field survey commands).
BEGIN;

DO $verify$
DECLARE
  v_fn regprocedure;
  v_def text;
  v_norm text;
  v_table text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    to_regprocedure(
      'sales_command.app_sales_dispatch_survey_v1(jsonb,bytea,text,text,text,text,text,text)'
    ),
    to_regprocedure(
      'sales_command.app_surveyor_submit_field_report_v1(jsonb,bytea,text,text,timestamptz,text,jsonb,text,text,text,jsonb,text)'
    ),
    to_regprocedure(
      'sales_command.app_survey_field_report_review_v1(jsonb,bytea,text,text,text,text,text)'
    )
  ] LOOP
    IF v_fn IS NULL THEN
      RAISE EXCEPTION 'survey field command function is missing'
        USING ERRCODE = '42883';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid = v_fn
        AND (
          pg_get_userbyid(p.proowner) IS DISTINCT FROM 'elevator_sales_definer'
          OR NOT p.prosecdef
          OR p.proconfig IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM unnest(p.proconfig) cfg
            WHERE cfg = 'search_path=pg_catalog'
          )
          OR has_function_privilege(
            'elevator_worker_runtime_v2', p.oid, 'EXECUTE'
          )
          OR has_function_privilege(
            'elevator_maintenance_runtime_v2', p.oid, 'EXECUTE'
          )
          OR EXISTS (
            SELECT 1 FROM aclexplode(p.proacl) acl
            WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
          )
        )
    ) THEN
      RAISE EXCEPTION 'survey field command owner or ACL drifted: %', v_fn
        USING ERRCODE = '42501';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2', v_fn, 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey field command: %', v_fn
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  SELECT pg_get_functiondef(to_regprocedure(
           'sales_command.app_sales_dispatch_survey_v1(jsonb,bytea,text,text,text,text,text,text)'
         )) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_norm) = 0
     OR position('APPOINTMENT_NOT_CONFIRMED' IN v_norm) = 0
     OR position('CONSUME' IN v_norm) = 0 AND position('consume_sales_actor_claim_v3' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'survey dispatch command lost authorization guard'
      USING ERRCODE = '42501';
  END IF;

  IF position('SURVEYOR_QUALIFIED' IN v_norm) = 0
     OR position('INVALID_SURVEYOR_USER' IN v_norm) = 0
     OR position('v_surveyor_qualified IS NOT TRUE' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'survey dispatch command lost surveyor qualification guard'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
           'sales_command.app_surveyor_submit_field_report_v1(jsonb,bytea,text,text,timestamptz,text,jsonb,text,text,text,jsonb,text)'
         )) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('v_dispatch."surveyorUserId" IS DISTINCT FROM v_actor' IN v_norm) = 0
     OR position('survey.execute' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'field report command lost surveyor authorization guard'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
           'sales_command.app_survey_field_report_review_v1(jsonb,bytea,text,text,text,text,text)'
         )) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('survey.review' IN v_norm) = 0
     OR position('SELF_REVIEW_FORBIDDEN' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'field report review command lost independence guard'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_table IN ARRAY ARRAY[
    'public."survey_dispatch"',
    'public."survey_field_report"',
    'public."survey_field_report_review"'
  ] LOOP
    IF NOT has_table_privilege(
      'elevator_web_runtime_v2', v_table, 'SELECT'
    ) THEN
      RAISE EXCEPTION 'Web cannot read %', v_table USING ERRCODE = '42501';
    END IF;
    IF has_table_privilege(
         'elevator_web_runtime_v2', v_table, 'INSERT'
       )
       OR has_table_privilege(
         'elevator_web_runtime_v2', v_table, 'UPDATE'
       )
       OR has_table_privilege(
         'elevator_web_runtime_v2', v_table, 'DELETE'
       ) THEN
      RAISE EXCEPTION 'Web has direct write privilege on %', v_table
        USING ERRCODE = '42501';
    END IF;
    IF NOT has_table_privilege(
      'elevator_sales_definer', v_table, 'INSERT'
    ) THEN
      RAISE EXCEPTION 'sales definer cannot write %', v_table
        USING ERRCODE = '42501';
    END IF;
    IF has_table_privilege(
         'elevator_worker_runtime_v2', v_table, 'SELECT'
       )
       OR has_table_privilege(
         'elevator_maintenance_runtime_v2', v_table, 'SELECT'
       ) THEN
      RAISE EXCEPTION 'unexpected runtime privilege on %', v_table
        USING ERRCODE = '42501';
    END IF;
  END LOOP;
END;
$verify$;

COMMIT;