DO $verify$
DECLARE
  v_definition text;
  v_normalized text;
BEGIN
  IF to_regclass(
       'public."quotation_contract_preparation_item_followup"'
     ) IS NULL
     OR to_regtype(
       'public."QuotationContractPreparationItemFollowupStatus"'
     ) IS NULL THEN
    RAISE EXCEPTION
      'contract preparation item follow-up table or enum is missing'
      USING ERRCODE = '42P01';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'quotation_contract_preparation_item_preparation_item_key',
        'quotation_contract_prep_item_followup_creator_request_key',
        'quotation_contract_prep_item_followup_item_created_idx'
      )
    GROUP BY schemaname
    HAVING count(*) = 3
  ) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up binding index is missing'
      USING ERRCODE = '23505';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_item_followup"'::regclass
      AND conname =
        'quotation_contract_preparation_item_followup_operation_check'
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_item_followup"'::regclass
      AND conname =
        'quotation_contract_preparation_item_followup_note_check'
      AND convalidated
  ) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up checks are missing'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'quotation_contract_prep_item_followup_guard'
      AND NOT tgisinternal
      AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up append-only trigger is missing'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_operation_check';
  IF v_definition IS NULL
     OR position('CONTRACT_PREPARATION_ITEM_FOLLOWUP' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim operation constraint does not allow contract preparation item follow-up'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid = 'sales_security.r2_audit_event'::regclass
    AND c.conname = 'r2_audit_operation_check';
  IF v_definition IS NULL
     OR position('CONTRACT_PREPARATION_ITEM_FOLLOWUP' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'audit operation constraint does not allow contract preparation item follow-up'
      USING ERRCODE = '23514';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'contract preparation item follow-up or confirmation list command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy contract preparation item follow-up command overload is still installed'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_sales_record_contract_preparation_item_followup_v1',
        'app_list_sales_quote_confirmations_v1'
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
      'contract preparation item follow-up command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute contract preparation item follow-up commands'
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
        'public."quotation_contract_preparation_item_followup"',
        'SELECT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_contract_preparation_item_followup"',
        'INSERT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_contract_preparation_item_followup"',
        'UPDATE'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_contract_preparation_item_followup"',
        'DELETE'
      )
  ) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up table privilege leaked to runtime role'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_contract_preparation_item_followup"',
       'SELECT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_contract_preparation_item_followup"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_contract_preparation_item_followup"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_contract_preparation_item_followup"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up table definer privilege drifted'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('v_handoff."assignedToId" IS DISTINCT FROM v_actor' IN v_normalized) = 0
     OR position('v_handoff.status = ''CLOSED''' IN v_normalized) = 0
     OR position('app_resolve_current_completed_selection_v2' IN v_normalized) = 0
     OR position('quotation_draft_publication_confirmation' IN v_normalized) = 0
     OR position('quotation_draft_publication' IN v_normalized) = 0
     OR position('ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_PROGRESS_STALE' IN v_normalized) = 0
     OR position('quotation_contract_preparation_item_followup' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_ITEM_NOT_FOUND' IN v_normalized) = 0
     OR position('p_expected_latest_followup_id' IN v_normalized) = 0
     OR position('v_current."id" IS DISTINCT FROM p_expected_latest_followup_id' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_ITEM_CONFLICT' IN v_normalized) = 0
     OR position('v_current."status"::text = p_status' IN v_normalized) = 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0
     OR position('UPDATE public."quotation_contract_preparation' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'contract preparation item follow-up lost exact binding, permission, replay, or append-only behavior'
      USING ERRCODE = '23514';
  END IF;

  IF position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized) = 0
     OR position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized)
        > position('v_handoff.status = ''CLOSED''' IN v_normalized) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up lost replay-before-closed ordering'
      USING ERRCODE = '23514';
  END IF;

  IF position('v_current."id" IS DISTINCT FROM p_expected_latest_followup_id' IN v_normalized) = 0
     OR position('v_current."id" IS DISTINCT FROM p_expected_latest_followup_id' IN v_normalized)
        > position('v_current."status"::text = p_status' IN v_normalized) THEN
    RAISE EXCEPTION
      'contract preparation item follow-up lost expected-id conflict ordering'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('h."assignedToId" = v_actor' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('quotation_contract_preparation_item_followup' IN v_normalized) = 0
     OR position('internalNote' IN v_normalized) = 0
     OR position('latestFollowupId' IN v_normalized) = 0
     OR position('latest."id"' IN v_normalized) = 0
     OR position('f."id"' IN v_normalized) = 0
     OR position('updatedByName' IN v_normalized) = 0
     OR position('verified_count' IN v_normalized) = 0
     OR position('pending_count' IN v_normalized) = 0
     OR position('canUpdateProgress' IN v_normalized) = 0
     OR position('coalesce(latest.status::text,''PENDING'')' IN v_normalized) = 0
     OR position('ORDER BY f."createdAt" DESC, f."id" DESC' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'sales confirmation read lost item progress, current-actionability, or approved-sales isolation'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('quotation_contract_preparation_item_followup' IN v_normalized) > 0
     OR position('internalNote' IN v_normalized) > 0
     OR position('quotation_contract_preparation_draft' IN v_normalized) > 0
     OR position('quotation_contract_preparation_item' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'customer quote read exposes internal contract preparation follow-up data'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
