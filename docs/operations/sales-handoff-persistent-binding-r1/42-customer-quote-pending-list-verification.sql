\set ON_ERROR_STOP on

DO $verify$
DECLARE
  v_function_oid oid;
  v_definition text;
  v_public_execute boolean;
BEGIN
  v_function_oid := to_regprocedure(
    'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)'
  );
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION 'customer quote pending list command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2', v_function_oid, 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;
  IF has_function_privilege(
       'elevator_worker_runtime_v2', v_function_oid, 'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2', v_function_oid, 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    CROSS JOIN LATERAL aclexplode(
      coalesce(p.proacl, acldefault('f', p.proowner))
    ) AS a
    WHERE p.oid = v_function_oid
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) INTO v_public_execute;
  IF v_public_execute THEN
    RAISE EXCEPTION 'PUBLIC can execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS p
    WHERE p.oid = v_function_oid
      AND p.prosecdef = true
      AND p.proowner = 'elevator_sales_definer'::regrole
      AND p.provolatile = 'v'
  ) THEN
    RAISE EXCEPTION 'customer quote pending list command security/owner mismatch'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(v_function_oid) INTO v_definition;
  IF position('CUSTOMER_QUOTE_PENDING_LIST' IN v_definition) = 0
     OR position('actor_has_permission_v2' IN v_definition) = 0
     OR position('project.read' IN v_definition) = 0
     OR position('quote.respond' IN v_definition) = 0
     OR position('ORDER BY pub."publishedAt" DESC, pub."id" DESC' IN v_definition) = 0
     OR position('INTERNAL_REVIEW_APPROVED' IN v_definition) = 0
     OR position('latest_pub.valid_until > clock_timestamp()' IN v_definition) = 0
     OR position('p."status" <> ''ARCHIVED''' IN v_definition) = 0
     OR position('h."status" <> ''CLOSED''' IN v_definition) = 0
     OR position('quotation_draft_publication_response' IN v_definition) = 0
     OR position('quotation_draft_line' IN v_definition) > 0
     OR position('totalAmountMinor' IN v_definition) > 0
     OR position('sales_follow_up_note' IN v_definition) > 0 THEN
    RAISE EXCEPTION 'customer quote pending list command scope/selection checks are incomplete'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_operation_check'
      AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_QUOTE_PENDING_LIST%'
  )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_constraint
       WHERE conname = 'actor_claim_consumption_scope_check'
         AND pg_get_constraintdef(oid) LIKE '%CUSTOMER_QUOTE_PENDING_LIST%'
     )
     OR NOT EXISTS (
       SELECT 1
       FROM pg_proc
       WHERE oid = to_regprocedure(
         'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
       )
         AND pg_get_functiondef(oid) LIKE '%CUSTOMER_QUOTE_PENDING_LIST%'
     ) THEN
    RAISE EXCEPTION 'customer quote pending list Claim scope is not registered'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'actor_claim_consumption_operation_check'
      AND (
        pg_get_constraintdef(oid) NOT LIKE '%QUOTE_REVISION_CREATE%'
        OR pg_get_constraintdef(oid) NOT LIKE '%QUOTE_REVIEW_LIST%'
        OR pg_get_constraintdef(oid) NOT LIKE '%SALES_LIST%'
      )
  ) THEN
    RAISE EXCEPTION 'existing Claim operations were removed'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2', 'public."quotation_draft"'),
      ('elevator_web_runtime_v2', 'public."quotation_draft_version"'),
      ('elevator_web_runtime_v2', 'public."quotation_draft_publication"'),
      ('elevator_web_runtime_v2', 'public."quotation_draft_publication_response"'),
      ('elevator_web_runtime_v2', 'public."sales_handoff"'),
      ('elevator_worker_runtime_v2', 'public."quotation_draft_publication"'),
      ('elevator_worker_runtime_v2', 'public."quotation_draft_publication_response"'),
      ('elevator_maintenance_runtime_v2', 'public."quotation_draft_publication"'),
      ('elevator_maintenance_runtime_v2', 'public."quotation_draft_publication_response"')
    ) AS denied(role_name, table_name)
    WHERE has_table_privilege(denied.role_name, denied.table_name, 'SELECT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'INSERT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'UPDATE')
       OR has_table_privilege(denied.role_name, denied.table_name, 'DELETE')
  ) THEN
    RAISE EXCEPTION 'quote table privileges leaked to a runtime role'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;

SELECT 'CUSTOMER_QUOTE_PENDING_LIST_VERIFICATION_PASS' AS result;
