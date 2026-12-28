-- Read-only verification of function identity, privilege boundary and deployment.
DO $verification$
DECLARE
  fn oid := to_regprocedure('sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)');
  source text;
BEGIN
  IF fn IS NULL THEN RAISE EXCEPTION 'Customer publication read missing'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner
    WHERE p.oid=fn AND p.prosecdef AND r.rolname='elevator_sales_definer'
      AND p.proconfig @> ARRAY['search_path=pg_catalog']
  ) THEN RAISE EXCEPTION 'Customer publication read owner or security settings changed'; END IF;
  IF NOT has_function_privilege('elevator_web_runtime_v2',fn,'EXECUTE')
    OR has_function_privilege('elevator_worker_runtime_v2',fn,'EXECUTE')
    OR has_function_privilege('elevator_maintenance_runtime_v2',fn,'EXECUTE')
    OR EXISTS (
      SELECT 1 FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      WHERE p.oid=fn AND a.grantee=0 AND a.privilege_type='EXECUTE'
    ) THEN RAISE EXCEPTION 'Customer publication read EXECUTE ACL unexpected'; END IF;
  IF NOT has_table_privilege('elevator_sales_definer','public.building_requirement','SELECT')
    OR NOT has_table_privilege('elevator_sales_definer','public.quotation_draft','SELECT')
  THEN RAISE EXCEPTION 'Required existing definer reads absent'; END IF;
  source := pg_get_functiondef(fn);
  IF position('''boundRequirement''' IN source)=0
    OR position('draft."requirementId"=pub."requirementId"' IN source)=0
    OR position('draft."projectId"=pub."projectId"' IN source)=0
    OR position('draft."selectionRunId"=pub."selectionRunId"' IN source)=0
  THEN RAISE EXCEPTION 'Bound budget query missing'; END IF;
END;
$verification$;
