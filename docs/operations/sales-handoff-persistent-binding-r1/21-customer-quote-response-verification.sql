\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'quote response command missing: %',v_signature
        USING ERRCODE = '42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',
      to_regprocedure(v_signature),
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Web cannot execute quote response command: %',
        v_signature USING ERRCODE = '42501';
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
      RAISE EXCEPTION 'non-Web runtime can execute quote response command: %',
        v_signature USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'Web has direct quote response table privilege'
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass(
       'public.quotation_draft_publication_response_publication_customer_key'
     ) IS NULL
     OR to_regclass(
       'public.quotation_draft_publication_response_customer_request_key'
     ) IS NULL
     OR to_regclass(
       'public.quotation_draft_publication_id_context_key'
     ) IS NULL THEN
    RAISE EXCEPTION 'quote response uniqueness or immutable context index is missing'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_draft_publication_response_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'quote response append-only trigger is missing'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_scope_check'
      AND conrelid = 'sales_security.actor_claim_consumption'::regclass
      AND pg_get_constraintdef(oid) LIKE '%SALES_QUOTE_RESPONSE_LIST%'
  ) THEN
    RAISE EXCEPTION 'quote response list global claim scope is missing'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('quote.respond' IN v_definition) = 0
     OR position('project.read' IN v_definition) = 0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition) = 0
     OR position('"validUntil" <= clock_timestamp()' IN v_definition) = 0
     OR position('FOR UPDATE' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'quote response create command lacks required authorization or context guards'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
  )) INTO v_definition;
  IF position('quotation_draft_publication_response' IN v_definition) = 0
     OR position('r."customerUserId" = v_actor' IN v_definition) = 0
     OR position('quotation_draft_review' IN v_definition) > 0
     OR position('sales_follow_up_note' IN v_definition) > 0
     OR position('reviewerUserId' IN v_definition) > 0 THEN
    RAISE EXCEPTION 'customer quote read response projection is invalid'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  )) INTO v_definition;
  IF position('h."assignedToId" = v_actor' IN v_definition) = 0
     OR position('sales.manage' IN v_definition) = 0
     OR position('app_resolve_current_completed_selection_v2' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'sales quote response list lacks assigned-sales scope'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;

SELECT 'CUSTOMER_QUOTE_RESPONSE_VERIFICATION_PASS' AS result;
