-- Verification for SQL 65 (industry pilot post-survey selection + recheck).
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
      'sales_command.app_sales_post_survey_selection_bind_v1(jsonb,bytea,text,text,text,text,integer,text,text)'
    ),
    to_regprocedure(
      'sales_command.app_sales_request_survey_recheck_v1(jsonb,bytea,text,text,text,text)'
    )
  ] LOOP
    IF v_fn IS NULL THEN
      RAISE EXCEPTION 'survey selection command function is missing'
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
      RAISE EXCEPTION 'survey selection command owner or ACL drifted: %', v_fn
        USING ERRCODE = '42501';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2', v_fn, 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute survey selection command: %', v_fn
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  SELECT pg_get_functiondef(to_regprocedure(
           'sales_command.app_sales_post_survey_selection_bind_v1(jsonb,bytea,text,text,text,text,integer,text,text)'
         )) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_norm) = 0
     OR position('REPORT_NOT_CONFIRMED' IN v_norm) = 0
     OR position('CONTEXT_STALE' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'survey selection bind command lost authorization guard'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
           'sales_command.app_sales_request_survey_recheck_v1(jsonb,bytea,text,text,text,text)'
         )) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_norm) = 0
     OR position('NOT_CONFIRMED' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'survey recheck command lost authorization guard'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_table IN ARRAY ARRAY[
    'public."survey_field_verification"',
    'public."survey_recheck_request"',
    'public."signed_contract_archive"'
  ] LOOP
    IF NOT has_table_privilege(
      'elevator_web_runtime_v2', v_table, 'SELECT'
    )
       OR NOT has_table_privilege(
      'elevator_web_runtime_v2', v_table, 'INSERT'
    ) THEN
      RAISE EXCEPTION 'Web cannot read/write %', v_table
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

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'sales_security'
      AND t.relname = 'actor_claim_consumption'
      AND c.conname = 'actor_claim_consumption_operation_check'
      AND pg_get_constraintdef(c.oid) LIKE '%SURVEY_POST_SURVEY_SELECTION_BIND%'
      AND pg_get_constraintdef(c.oid) LIKE '%SURVEY_FIELD_RECHECK_REQUEST%'
  ) THEN
    RAISE EXCEPTION 'claim operation allowlist missing new operations'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;

COMMIT;