DO $verify$
DECLARE
  v_definition text;
  v_normalized text;
BEGIN
  IF to_regclass('public."quotation_draft_publication_confirmation"') IS NULL
     OR to_regclass('public."quotation_contract_preparation_draft"') IS NULL
     OR to_regclass('public."quotation_contract_preparation_line"') IS NULL
     OR to_regclass('public."quotation_contract_preparation_item"') IS NULL THEN
    RAISE EXCEPTION
      'quote confirmation or contract preparation table is missing'
      USING ERRCODE = '42P01';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'quotation_publication_confirmation_customer_key',
        'quotation_draft_publication_confirmation_customer_request_key',
        'quotation_draft_publication_confirmation_binding_key',
        'quotation_contract_preparation_draft_confirmation_key',
        'quotation_contract_preparation_draft_creator_request_key',
        'quotation_contract_preparation_line_category_key',
        'quotation_contract_preparation_item_sort_key',
        'quotation_contract_preparation_item_label_key'
      )
    GROUP BY schemaname
    HAVING count(*) = 8
  ) THEN
    RAISE EXCEPTION
      'quote confirmation or contract preparation unique binding is missing'
      USING ERRCODE = '23505';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_draft"'::regclass
      AND conname =
        'quotation_contract_preparation_configuration_check'
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_draft"'::regclass
      AND conname =
        'quotation_contract_preparation_draft_content_check'
      AND convalidated
  ) THEN
    RAISE EXCEPTION
      'contract preparation snapshot checks are missing'
      USING ERRCODE = '23514';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_trigger
    WHERE tgname IN (
      'quotation_draft_publication_confirmation_guard',
      'quotation_contract_preparation_draft_guard',
      'quotation_contract_preparation_line_guard',
      'quotation_contract_preparation_item_guard',
      'quotation_contract_preparation_children_guard'
    )
      AND NOT tgisinternal
      AND tgenabled <> 'D'
  ) <> 5 THEN
    RAISE EXCEPTION
      'quote confirmation append-only or child snapshot trigger is missing'
      USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT array_agg(enumlabel::text ORDER BY enumsortorder)
    FROM pg_enum AS e
    JOIN pg_type AS t ON t.oid = e.enumtypid
    WHERE t.typname = 'QuotationDraftPublicationResponseType'
  ) IS DISTINCT FROM ARRAY[
    'INTERESTED',
    'CONTACT_REQUESTED',
    'ADJUSTMENT_REQUESTED'
  ] THEN
    RAISE EXCEPTION
      'legacy quote response choices changed during confirmation rollout'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_operation_check';
  IF v_definition IS NULL
     OR position('QUOTE_CONFIRMATION_CREATE' IN v_definition) = 0
     OR position('SALES_QUOTE_CONFIRMATION_LIST' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_CREATE' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim operation constraint does not allow quote confirmation operations'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_scope_check';
  IF v_definition IS NULL
     OR position('SALES_QUOTE_CONFIRMATION_LIST' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim scope constraint does not allow the confirmation list read'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid = 'sales_security.r2_audit_event'::regclass
    AND c.conname = 'r2_audit_operation_check';
  IF v_definition IS NULL
     OR position('QUOTE_CONFIRMATION_CREATE' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_CREATE' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'audit operation constraint does not allow confirmation or preparation events'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  IF position('SALES_QUOTE_CONFIRMATION_LIST' IN v_definition) = 0
     OR position('CUSTOMER_QUOTE_PENDING_LIST' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'global Claim scope lost existing or new read operations'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_security'
      AND p.proname = 'consume_sales_actor_claim_v3'
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
        OR NOT p.prosecdef
        OR has_function_privilege(
          'elevator_web_runtime_v2',p.oid,'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_worker_runtime_v2',p.oid,'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2',p.oid,'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Claim consumption security or ACL drifted after confirmation rollout'
      USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure(
       'sales_command.app_create_customer_quote_confirmation_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_create_contract_preparation_draft_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'quote confirmation or contract preparation command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_create_customer_quote_confirmation_v1',
        'app_list_sales_quote_confirmations_v1',
        'app_sales_create_contract_preparation_draft_v1',
        'app_get_customer_quote_publication_v1'
      )
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
        OR NOT p.prosecdef
        OR p.proconfig IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM unnest(p.proconfig) AS cfg
          WHERE cfg = 'search_path=pg_catalog'
        )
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
    RAISE EXCEPTION
      'quote confirmation command owner, security, or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_create_customer_quote_confirmation_v1(jsonb,bytea,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_create_contract_preparation_draft_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute quote confirmation or contract preparation commands'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public."quotation_draft_publication_confirmation"'),
      ('public."quotation_contract_preparation_draft"'),
      ('public."quotation_contract_preparation_line"'),
      ('public."quotation_contract_preparation_item"')
    ) AS target(table_name)
    CROSS JOIN (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS denied(role_name)
    WHERE has_table_privilege(
        denied.role_name,target.table_name,'SELECT'
      )
      OR has_table_privilege(
        denied.role_name,target.table_name,'INSERT'
      )
      OR has_table_privilege(
        denied.role_name,target.table_name,'UPDATE'
      )
      OR has_table_privilege(
        denied.role_name,target.table_name,'DELETE'
      )
  ) THEN
    RAISE EXCEPTION
      'quote confirmation table privilege leaked to runtime role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public."quotation_draft_publication_confirmation"'),
      ('public."quotation_contract_preparation_draft"'),
      ('public."quotation_contract_preparation_line"'),
      ('public."quotation_contract_preparation_item"')
    ) AS target(table_name)
    WHERE NOT has_table_privilege(
        'elevator_sales_definer',target.table_name,'SELECT'
      )
      OR NOT has_table_privilege(
        'elevator_sales_definer',target.table_name,'INSERT'
      )
      OR has_table_privilege(
        'elevator_sales_definer',target.table_name,'UPDATE'
      )
      OR has_table_privilege(
        'elevator_sales_definer',target.table_name,'DELETE'
      )
  ) THEN
    RAISE EXCEPTION
      'quote confirmation table definer privilege drifted'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_create_customer_quote_confirmation_v1(jsonb,bytea,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_has_permission_v2( v_actor,''project.read''' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''quote.respond''' IN v_normalized) = 0
     OR position('app_resolve_current_completed_selection_v2' IN v_normalized) = 0
     OR position('v_publication."validUntil" <= clock_timestamp()' IN v_normalized) = 0
     OR position('ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC' IN v_normalized) = 0
     OR position('QUOTE_CONFIRMATION_EXPIRED' IN v_normalized) = 0
     OR position('QUOTE_CONFIRMATION_CONTEXT_STALE' IN v_normalized) = 0
     OR position('QUOTE_CONFIRMATION_PUBLICATION_NOT_FOUND' IN v_normalized) = 0
     OR position('INSERT INTO public."quotation_draft_publication_confirmation"' IN v_normalized) = 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0
     OR position('quotation_draft_publication_response' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'quote confirmation command lost exact current, validity, permission, or append-only binding'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('h."assignedToId" = v_actor' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('quotation_contract_preparation_draft' IN v_normalized) = 0
     OR position('quotation_contract_preparation_line' IN v_normalized) = 0
     OR position('quotation_contract_preparation_item' IN v_normalized) = 0
     OR position('pendingMaterials' IN v_normalized) = 0
     OR position('handoffStatus' IN v_normalized) = 0
     OR position('canCreateContractPreparation' IN v_normalized) = 0
     OR position('h.status <> ''CLOSED''' IN v_normalized) = 0
     OR position('INTERNAL_REVIEW_APPROVED' IN v_normalized) = 0
     OR position('ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC' IN v_normalized) = 0
     OR position('THEN ''CURRENT''' IN v_normalized) = 0
     OR position('ELSE ''HISTORICAL''' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'sales confirmation read lost ownership, historical binding, or snapshot isolation'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_create_contract_preparation_draft_v1(jsonb,bytea,text,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('app_resolve_current_completed_selection_v2' IN v_normalized) = 0
     OR position('QUOTE_CONFIRMATION_NOT_FOUND' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_CONTEXT_STALE' IN v_normalized) = 0
     OR position('ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC' IN v_normalized) = 0
     OR position('INSERT INTO public."quotation_contract_preparation_draft"' IN v_normalized) = 0
     OR position('INSERT INTO public."quotation_contract_preparation_line"' IN v_normalized) = 0
     OR position('INSERT INTO public."quotation_contract_preparation_item"' IN v_normalized) = 0
     OR position('FROM public."quotation_draft_line"' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0
     OR position('UPDATE public."quotation_draft_version"' IN v_normalized) > 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'contract preparation command lost ownership, snapshot, or non-catalog binding'
      USING ERRCODE = '23514';
  END IF;

  IF position('v_handoff.status = ''CLOSED''' IN v_normalized) = 0
     OR position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized) = 0
     OR position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized)
        > position('v_handoff.status = ''CLOSED''' IN v_normalized) THEN
    RAISE EXCEPTION
      'contract preparation command lost closed guard or replay receipt ordering'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('''confirmation''' IN v_normalized) = 0
     OR position('quotation_draft_publication_confirmation' IN v_normalized) = 0
     OR position('confirm."customerUserId" = v_actor' IN v_normalized) = 0
     OR position('quotation_contract_preparation_draft' IN v_normalized) > 0
     OR position('quotation_contract_preparation_item' IN v_normalized) > 0
     OR position('pendingMaterials' IN v_normalized) > 0
     OR position('reviewerUserId' IN v_normalized) > 0
     OR position('handling."note"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'customer quote read lost exact confirmation ownership or leaked internal preparation data'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'public."quotation_contract_preparation_assert_children"()'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('contract preparation fee snapshot does not match its draft totals' IN v_normalized) = 0
     OR position('contract preparation draft must list pending materials' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'contract preparation child snapshot guard is incomplete'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
