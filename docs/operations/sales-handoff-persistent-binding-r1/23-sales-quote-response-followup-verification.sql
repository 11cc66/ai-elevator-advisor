\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_definition text;
BEGIN
  IF to_regprocedure(
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)'
  ) IS NULL THEN
    RAISE EXCEPTION 'quote response follow-up command is missing'
      USING ERRCODE='42883';
  END IF;
  IF NOT has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Web cannot execute quote response follow-up'
      USING ERRCODE='42501';
  END IF;
  IF has_function_privilege(
    'elevator_worker_runtime_v2',
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)',
    'EXECUTE'
  ) OR has_function_privilege(
    'elevator_maintenance_runtime_v2',
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute quote response follow-up'
      USING ERRCODE='42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name='sales_follow_up_note'
      AND column_name='quoteResponseId'
      AND is_nullable='YES'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name='sales_follow_up_note'
      AND column_name='quotePublicationId'
      AND is_nullable='YES'
  ) THEN
    RAISE EXCEPTION 'legacy-compatible follow-up binding columns are missing'
      USING ERRCODE='42703';
  END IF;
  IF to_regclass('sales_follow_up_note_quote_response_key') IS NULL
     OR to_regclass('sales_follow_up_note_quote_response_publication_key') IS NULL
     OR to_regclass('sales_follow_up_note_quote_publication_idx') IS NULL
     OR to_regclass('quotation_draft_publication_response_id_publication_key') IS NULL THEN
    RAISE EXCEPTION 'quote response follow-up indexes are missing'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='sales_follow_up_note_quote_response_pair_check'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='sales_follow_up_note_quote_response_context_fkey'
  ) THEN
    RAISE EXCEPTION 'quote response follow-up constraints are missing'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)'
  )) INTO v_definition;
  IF position('sales.manage' IN v_definition)=0
     OR position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_definition)=0
     OR position('v_response."requirementId"' IN v_definition)=0
     OR position('v_response."selectionRunId"' IN v_definition)=0
     OR position('RESPONSE_CONTEXT_STALE' IN v_definition)=0
     OR position('"quoteResponseId"=p_response_id' IN v_definition)=0
     OR position('"quotePublicationId"=p_publication_id' IN v_definition)=0 THEN
    RAISE EXCEPTION 'quote response follow-up lacks binding or authorization guards'
      USING ERRCODE='23514';
  END IF;
  v_definition := substr(
    v_definition,
    position(
      'IF v_claim.outcome IS DISTINCT FROM ''CONSUMED''' IN v_definition
    )
  );
  IF position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_definition)=0
     OR position('"quoteResponseId"=p_response_id' IN v_definition)
       < position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_definition)
     OR position('v_existing."requestPayload" IS NOT DISTINCT FROM v_payload' IN v_definition)
       < position('"quoteResponseId"=p_response_id' IN v_definition)
     OR position('IF v_handoff.status=''CLOSED''' IN v_definition)
       < position('v_existing."requestPayload" IS NOT DISTINCT FROM v_payload' IN v_definition)
     OR position(
       'FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id)'
       IN v_definition
     ) < position('IF v_handoff.status=''CLOSED''' IN v_definition) THEN
    RAISE EXCEPTION 'quote response replay is checked after closed or context rejection'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
  )) INTO v_definition;
  IF position('handlingState' IN v_definition)=0
     OR position('handledAt' IN v_definition)=0
     OR position('contactStatus' IN v_definition)>0
     OR position('handling."note"' IN v_definition)>0 THEN
    RAISE EXCEPTION 'customer handling state leaks internal follow-up fields'
      USING ERRCODE='23514';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  )) INTO v_definition;
  IF position('handlingState' IN v_definition)=0
     OR position('handlingNoteId' IN v_definition)=0
     OR position('handledAt' IN v_definition)=0 THEN
    RAISE EXCEPTION 'sales quote response list lacks handling state'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;

SELECT 'SALES_QUOTE_RESPONSE_FOLLOWUP_VERIFICATION_PASS' AS result;
