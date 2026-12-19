DO $verify$
DECLARE
  v_function regprocedure;
  v_definition text;
BEGIN
  v_function := to_regprocedure(
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  );
  IF v_function IS NULL THEN
    RAISE EXCEPTION
      'required function sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text) is not installed'
      USING ERRCODE='42883';
  END IF;

  BEGIN
    SELECT pg_get_functiondef(v_function) INTO STRICT v_definition;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION
      'required function sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text) definition is unavailable: %',
      SQLERRM
      USING ERRCODE='23514';
  END;

  IF v_definition IS NULL OR btrim(v_definition)='' THEN
    RAISE EXCEPTION
      'required function sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text) definition is empty'
      USING ERRCODE='23514';
  END IF;

  IF position(
       'resolution.requirement_id=r."requirementId"' IN v_definition
     )=0
     OR position(
       'resolution.selection_run_id=r."selectionRunId"' IN v_definition
     )=0
     OR position('THEN ''CURRENT''' IN v_definition)=0
     OR position('ELSE ''HISTORICAL''' IN v_definition)=0 THEN
    RAISE EXCEPTION
      'quote response list does not compare the exact ordered context'
      USING ERRCODE='23514';
  END IF;
END;
$verify$;
