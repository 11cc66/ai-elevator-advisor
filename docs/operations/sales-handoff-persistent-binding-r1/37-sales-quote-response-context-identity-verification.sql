DO $verify$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  )) INTO v_definition;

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
