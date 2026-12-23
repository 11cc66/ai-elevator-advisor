DO $verify$
DECLARE
  v_definition text;
  v_normalized text;
BEGIN
  IF to_regclass(
       'public."quotation_contract_preparation_review_submission"'
     ) IS NULL
     OR to_regclass(
       'public."quotation_contract_preparation_review_submission_item"'
     ) IS NULL
     OR to_regclass(
       'public."quotation_contract_preparation_review_decision"'
     ) IS NULL
     OR to_regtype(
       'public."QuotationContractPreparationReviewOutcome"'
     ) IS NULL THEN
    RAISE EXCEPTION
      'contract preparation review tables or enum are missing'
      USING ERRCODE = '42P01';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'quotation_contract_preparation_draft_review_binding_key',
        'quotation_contract_preparation_item_followup_binding_key',
        'quotation_contract_prep_review_submission_item_binding_key',
        'quotation_contract_prep_review_submission_submitter_req_key',
        'quotation_contract_prep_review_submission_item_sort_key',
        'quotation_contract_prep_review_decision_submission_key',
        'quotation_contract_prep_review_decision_reviewer_request_key'
      )
    GROUP BY schemaname
    HAVING count(*) = 7
  ) THEN
    RAISE EXCEPTION
      'contract preparation review binding or idempotency indexes are missing'
      USING ERRCODE = '23505';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_review_submission_item"'::regclass
      AND conname =
        'quotation_contract_prep_review_submission_item_followup_fkey'
      AND contype = 'f'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_review_submission"'::regclass
      AND conname =
        'quotation_contract_prep_review_submission_draft_fkey'
      AND contype = 'f'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_review_decision"'::regclass
      AND conname =
        'quotation_contract_prep_review_decision_sub_fkey'
      AND contype = 'f'
  ) THEN
    RAISE EXCEPTION
      'contract preparation review exact draft or follow-up binding is missing'
      USING ERRCODE = '23503';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_review_submission_item"'::regclass
      AND conname =
        'quotation_contract_prep_review_submission_item_content_check'
      AND convalidated
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid =
        'public."quotation_contract_preparation_review_decision"'::regclass
      AND conname =
        'quotation_contract_prep_review_decision_reason_check'
      AND convalidated
  ) THEN
    RAISE EXCEPTION
      'contract preparation review snapshot or decision checks are missing'
      USING ERRCODE = '23514';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_trigger
    WHERE tgname IN (
        'quotation_contract_prep_review_submission_guard',
        'quotation_contract_prep_review_submission_item_guard',
        'quotation_contract_prep_review_decision_guard'
      )
      AND NOT tgisinternal
      AND tgenabled <> 'D'
  ) <> 3 THEN
    RAISE EXCEPTION
      'contract preparation review append-only triggers are missing'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_operation_check';
  IF v_definition IS NULL
     OR position('CONTRACT_PREPARATION_REVIEW_SUBMIT' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_DECIDE' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_LIST' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim operation constraint does not allow contract preparation review operations'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_scope_check';
  IF v_definition IS NULL
     OR position('CONTRACT_PREPARATION_REVIEW_LIST' IN v_definition) = 0
     OR position('SALES_QUOTE_CONFIRMATION_LIST' IN v_definition) = 0
     OR position('QUOTE_REVIEW_LIST' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim scope constraint lost existing global read scopes or contract preparation review list'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid = 'sales_security.r2_audit_event'::regclass
    AND c.conname = 'r2_audit_operation_check';
  IF v_definition IS NULL
     OR position('CONTRACT_PREPARATION_REVIEW_SUBMIT' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_DECIDE' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'audit operation constraint does not allow contract preparation review writes'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('CONTRACT_PREPARATION_REVIEW_LIST' IN v_normalized) = 0
     OR position('SALES_LIST' IN v_normalized) = 0
     OR position('QUOTE_REVIEW_LIST' IN v_normalized) = 0
     OR position('SALES_QUOTE_CONFIRMATION_LIST' IN v_normalized) = 0
     OR position('CUSTOMER_QUOTE_PENDING_LIST' IN v_normalized) = 0
     OR position('INVALID_CLAIM_SCOPE' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'claim consumer allowlist lost existing read scopes or contract preparation review list'
      USING ERRCODE = '23514';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_submit_contract_preparation_review_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_decide_contract_preparation_review_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'contract preparation review commands are missing'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_sales_submit_contract_preparation_review_v1',
        'app_sales_decide_contract_preparation_review_v1',
        'app_list_contract_preparation_reviews_v1',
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
      'contract preparation review function owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_submit_contract_preparation_review_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_decide_contract_preparation_review_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute contract preparation review commands'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS denied(role_name)
    CROSS JOIN (VALUES
      ('public."quotation_contract_preparation_review_submission"'),
      ('public."quotation_contract_preparation_review_submission_item"'),
      ('public."quotation_contract_preparation_review_decision"')
    ) AS target(table_name)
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
      'contract preparation review table privilege leaked to runtime role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('public."quotation_contract_preparation_review_submission"'),
      ('public."quotation_contract_preparation_review_submission_item"'),
      ('public."quotation_contract_preparation_review_decision"')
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
      'contract preparation review table definer privilege drifted'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_submit_contract_preparation_review_v1(jsonb,bytea,text,text,text,text)'::regprocedure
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
     OR position('CONTRACT_PREPARATION_REVIEW_NOT_READY' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE' IN v_normalized) = 0
     OR position('quotation_contract_preparation_review_submission_item' IN v_normalized) = 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0
     OR position('UPDATE public."quotation_contract_preparation' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'contract preparation review submission lost exact binding, readiness, or append-only behavior'
      USING ERRCODE = '23514';
  END IF;
  IF position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized) = 0
     OR position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized)
        > position('v_handoff.status = ''CLOSED''' IN v_normalized) THEN
    RAISE EXCEPTION
      'contract preparation review submission lost replay-before-closed ordering'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_decide_contract_preparation_review_v1(jsonb,bytea,text,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_has_permission_v2( v_actor,''quote.review''' IN v_normalized) = 0
     OR position('v_submission."submittedById" = v_actor' IN v_normalized) = 0
     OR position('v_draft."createdById" = v_actor' IN v_normalized) = 0
     OR position('v_handoff.status = ''CLOSED''' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN' IN v_normalized) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE' IN v_normalized) = 0
     OR position('INSERT INTO public."quotation_contract_preparation_review_decision"' IN v_normalized) = 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0
     OR position('UPDATE public."quotation_contract_preparation' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'contract preparation review decision lost reviewer permission, self-review, stale guard, or append-only behavior'
      USING ERRCODE = '23514';
  END IF;
  IF position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized) = 0
     OR position('''REPLAY'',''REQUEST_REPLAY''' IN v_normalized)
        > position('v_handoff.status = ''CLOSED''' IN v_normalized) THEN
    RAISE EXCEPTION
      'contract preparation review decision lost replay-before-closed ordering'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_has_permission_v2( v_actor,''quote.review''' IN v_normalized) = 0
     OR position('quoteSnapshot' IN v_normalized) = 0
     OR position('checklistSnapshot' IN v_normalized) = 0
     OR position('contextState' IN v_normalized) = 0
     OR position('checklistState' IN v_normalized) = 0
     OR position('selfReview' IN v_normalized) = 0
     OR position('s."submittedById" = v_actor' IN v_normalized) = 0
     OR position('draft."createdById" = v_actor' IN v_normalized) = 0
     OR position('quotation_contract_preparation_review_decision' IN v_normalized) = 0
     OR position('quotation_contract_preparation_item_followup' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'contract preparation reviewer worklist lost permission filter or immutable snapshots'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('h."assignedToId" = v_actor' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('reviewSubmissions' IN v_normalized) = 0
     OR position('quoteSnapshot' IN v_normalized) = 0
     OR position('checklistSnapshot' IN v_normalized) = 0
     OR position('latestFollowupId' IN v_normalized) = 0
     OR position('checklistState' IN v_normalized) = 0
     OR position('selfReview' IN v_normalized) = 0
     OR position('s."submittedById"=v_actor' IN v_normalized) = 0
     OR position('draft."createdById"=v_actor' IN v_normalized) = 0
     OR position('quotation_contract_preparation_review_submission' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'sales confirmation read lost responsible-sales isolation or review history'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('quotation_contract_preparation_review' IN v_normalized) > 0
     OR position('quotation_contract_preparation_item_followup' IN v_normalized) > 0
     OR position('internalNote' IN v_normalized) > 0
     OR position('checklistSnapshot' IN v_normalized) > 0
     OR position('quoteSnapshot' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'customer quote read exposes internal contract preparation review data'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
