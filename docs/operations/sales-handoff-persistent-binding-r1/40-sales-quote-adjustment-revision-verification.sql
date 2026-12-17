DO $verify$
DECLARE
  v_definition text;
BEGIN
  IF to_regclass('public."quotation_draft_revision"') IS NULL THEN
    RAISE EXCEPTION 'quotation draft revision table is missing'
      USING ERRCODE = '42P01';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'revisionId'
  ) THEN
    RAISE EXCEPTION 'quotation draft version revision link is missing'
      USING ERRCODE = '42703';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'quotation_draft_revision'
      AND indexname = 'quotation_draft_revision_source_response_key'
      AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
  )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'quotation_draft_revision'
         AND indexname = 'quotation_draft_revision_source_publication_key'
         AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
     ) THEN
    RAISE EXCEPTION 'quote revision uniqueness guards are missing'
      USING ERRCODE = '23505';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_draft_revision_guard'
      AND NOT tgisinternal
  )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_trigger
       WHERE tgname = 'quotation_draft_revision_binding_guard'
         AND NOT tgisinternal
     )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_trigger
       WHERE tgname = 'quotation_draft_version_revision_binding_guard'
         AND NOT tgisinternal
     )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_trigger
       WHERE tgname = 'quotation_draft_version_inherit_revision'
         AND NOT tgisinternal
     ) THEN
    RAISE EXCEPTION 'quote revision immutability or binding trigger is missing'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2','public."quotation_draft_revision"'),
      ('elevator_worker_runtime_v2','public."quotation_draft_revision"'),
      ('elevator_maintenance_runtime_v2','public."quotation_draft_revision"')
    ) AS denied(role_name, table_name)
    WHERE has_table_privilege(denied.role_name, denied.table_name, 'SELECT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'INSERT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'UPDATE')
       OR has_table_privilege(denied.role_name, denied.table_name, 'DELETE')
  ) THEN
    RAISE EXCEPTION 'runtime role has direct quote revision table privilege'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'SELECT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'INSERT'
     ) THEN
    RAISE EXCEPTION 'sales definer lacks quote revision table privilege'
      USING ERRCODE = '42501';
  END IF;
  IF has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'append-only quote revision table gained UPDATE or DELETE privilege'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_operation_check'
      AND pg_get_constraintdef(oid) LIKE '%QUOTE_REVISION_CREATE%'
  )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_constraint
       WHERE conname = 'r2_audit_operation_check'
         AND pg_get_constraintdef(oid) LIKE '%QUOTE_REVISION_CREATE%'
     ) THEN
    RAISE EXCEPTION 'quote revision operation is not registered in claim/audit constraints'
      USING ERRCODE = '23514';
  END IF;

  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute quote revision command'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote revision command'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    to_regprocedure(
      'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)'
    )
  ) INTO STRICT v_definition;
  IF position('QUOTE_REVISION_CREATE' IN v_definition) = 0
     OR position('RESPONSE_TYPE_INVALID' IN v_definition) = 0
     OR position('QUOTE_REVISION_EXISTS' IN v_definition) = 0
     OR position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_definition) = 0
     OR position('ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'quote revision command lost its binding or idempotency guard'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    to_regprocedure(
      'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
    )
  ) INTO STRICT v_definition;
  IF position('ORDER BY pub."publishedAt" DESC, pub."id" DESC' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'customer quote read does not select the latest publication'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    to_regprocedure(
      'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
    )
  ) INTO STRICT v_definition;
  IF position('v_latest_publication_id IS DISTINCT FROM p_publication_id' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'customer quote response can target a superseded publication'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    to_regprocedure(
      'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
    )
  ) INTO STRICT v_definition;
  IF position('SELECT latest_pub."id"' IN v_definition) = 0
     OR position('pub."id"=(' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'sales response list does not classify by current published version'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    to_regprocedure(
      'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",character varying,text,text)'
    )
  ) INTO STRICT v_definition;
  IF position('v_latest_publication_id IS DISTINCT FROM v_publication."id"' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'sales response handling can continue on a superseded publication'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
