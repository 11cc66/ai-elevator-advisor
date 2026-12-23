DO $verify$
DECLARE
  v_column record;
  v_definition text;
  v_normalized text;
BEGIN
  SELECT
    data_type,
    character_maximum_length,
    is_nullable
  INTO v_column
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'quotation_draft_publication_response'
    AND column_name = 'adjustmentNote';
  IF NOT FOUND
     OR v_column.data_type <> 'character varying'
     OR v_column.character_maximum_length <> 300
     OR v_column.is_nullable <> 'YES' THEN
    RAISE EXCEPTION 'quote response adjustment note column is missing or invalid'
      USING ERRCODE = '42703';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_draft_publication_response"'::regclass
      AND conname =
        'quotation_draft_publication_response_adjustment_note_check'
      AND convalidated
  ) THEN
    RAISE EXCEPTION 'quote response adjustment note check is missing'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_draft_publication_response_guard'
      AND tgrelid =
        'public."quotation_draft_publication_response"'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'quote response append-only trigger is missing'
      USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure(
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote response write signature still exists'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'quote response adjustment note command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote response note commands'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_create_customer_quote_response_v1',
        'app_list_sales_quote_responses_v1',
        'app_get_customer_quote_publication_v1'
      )
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
        OR has_function_privilege(
          'elevator_worker_runtime_v2',p.oid,'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2',p.oid,'EXECUTE'
        )
        OR p.proacl IS NULL
        OR EXISTS (
          SELECT 1
          FROM aclexplode(p.proacl) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION 'quote response note command ACL leaked outside Web'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS denied(role_name)
    WHERE has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'SELECT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'INSERT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'UPDATE'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'DELETE'
      )
  ) THEN
    RAISE EXCEPTION 'runtime role has direct quote response table privilege'
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_publication_response"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_publication_response"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'append-only quote response table gained UPDATE or DELETE privilege'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('p_adjustment_note' IN v_normalized) = 0
     OR position('v_latest_publication_id IS DISTINCT FROM p_publication_id'
       IN v_normalized) = 0
     OR position('"adjustmentNote","requestKey"'
       IN v_normalized) = 0
     OR position('jsonb_build_object(''adjustmentNote'',p_adjustment_note)'
       IN v_normalized) = 0
     OR position('v_existing."adjustmentNote"' IN v_normalized) = 0
     OR position(
       'v_existing."adjustmentNote" IS NOT DISTINCT FROM p_adjustment_note'
       IN v_normalized
     ) = 0 THEN
    RAISE EXCEPTION 'quote response write lost adjustment note binding or replay compatibility'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('adjustmentNote' IN v_normalized) = 0
     OR position('r."adjustmentNote"' IN v_normalized) = 0
     OR position('h."assignedToId" = v_actor' IN v_normalized) = 0
     OR position('''sales.manage''' IN v_normalized) = 0 THEN
    RAISE EXCEPTION 'sales quote response list lost note field or assigned-sales authorization'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('adjustmentNote' IN v_normalized) = 0
     OR position('r."adjustmentNote"' IN v_normalized) = 0
     OR position('r."customerUserId" = v_actor'
       IN v_normalized) = 0 THEN
    RAISE EXCEPTION 'customer quote read does not scope the adjustment note to the current customer'
      USING ERRCODE = '23514';
  END IF;
  IF position('handling."note"' IN v_normalized) > 0
     OR position('"note"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION 'customer quote read leaks sales internal note fields'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
