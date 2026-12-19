-- Incremental candidate for first-time SalesHandoff assignment.
-- Apply after 07-contract.sql and 09-formal-runtime-acl.sql in the isolated
-- acceptance database. This file is not a registered Prisma migration.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $v6_contract_acl_preflight$
DECLARE
  v_bad text;
  v_command_oid regprocedure;
  v_signature text;
  v_index_ok boolean;
  v_web_commands constant text[] := ARRAY[
    'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)',
    'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)',
    'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)',
    'sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)',
    'sales_command.app_create_requirement_version_v3(jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text)',
    'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)',
    'sales_command.app_start_advisor_conversation_v3(jsonb,bytea,text,text,text,jsonb,jsonb,text,text)',
    'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)',
    'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)',
    'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)'
  ];
  v_candidate_commands constant text[] := ARRAY[
    'sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)',
    'sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)'
  ];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_owner')
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2'
     ) THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: required formal roles are missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public."sales_handoff"') IS NULL
     OR to_regclass('public."sales_follow_up_note"') IS NULL
     OR to_regclass(
       'sales_security.actor_claim_consumption'
     ) IS NULL
     OR to_regclass('sales_security.r2_audit_event') IS NULL
     OR to_regnamespace('sales_security') IS NULL
     OR to_regnamespace('sales_command') IS NULL THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: required schemas or tables are missing'
      USING ERRCODE = '55000';
  END IF;

  SELECT (
    i.indisunique
    AND i.indisvalid
    AND i.indisready
    AND i.indislive
    AND NOT i.indisprimary
    AND i.indnkeyatts = 3
    AND i.indnatts = 3
    AND i.indpred IS NULL
    AND i.indexprs IS NULL
    AND ARRAY(
      SELECT a.attname::text
      FROM unnest(i.indkey) WITH ORDINALITY AS key(attnum, ordinality)
      JOIN pg_attribute AS a
        ON a.attrelid = i.indrelid
       AND a.attnum = key.attnum
      WHERE key.ordinality <= i.indnkeyatts
      ORDER BY key.ordinality
    ) = ARRAY[
      'projectId',
      'boundRequirementId',
      'boundSelectionRunId'
    ]::text[]
  )
  INTO v_index_ok
  FROM pg_index AS i
  JOIN pg_class AS index_class ON index_class.oid = i.indexrelid
  JOIN pg_namespace AS index_namespace
    ON index_namespace.oid = index_class.relnamespace
  JOIN pg_class AS table_class ON table_class.oid = i.indrelid
  JOIN pg_namespace AS table_namespace
    ON table_namespace.oid = table_class.relnamespace
  WHERE index_namespace.nspname = 'public'
    AND index_class.relname = 'sales_handoff_project_context_key'
    AND table_namespace.nspname = 'public'
    AND table_class.relname = 'sales_handoff';

  IF v_index_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: SalesHandoff exact-context unique index is missing or incorrectly defined'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_index AS i
    JOIN pg_class AS index_class ON index_class.oid = i.indexrelid
    JOIN pg_namespace AS index_namespace
      ON index_namespace.oid = index_class.relnamespace
    JOIN pg_class AS table_class ON table_class.oid = i.indrelid
    JOIN pg_namespace AS table_namespace
      ON table_namespace.oid = table_class.relnamespace
    WHERE index_namespace.nspname = 'public'
      AND index_class.relname = 'sales_handoff_projectId_key'
      AND table_namespace.nspname = 'public'
      AND table_class.relname = 'sales_handoff'
  ) THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: legacy project-only SalesHandoff unique index still exists'
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: current selection resolver is missing'
      USING ERRCODE = '42883';
  END IF;

  IF NOT has_schema_privilege(
       'elevator_web_runtime_v2', 'public', 'USAGE'
     )
     OR NOT has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_command', 'USAGE'
     )
     OR has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_security', 'USAGE'
     ) THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: Web schema privileges are not at the post-Contract boundary'
      USING ERRCODE = '42501';
  END IF;

  FOREACH v_signature IN ARRAY v_web_commands
  LOOP
    v_command_oid := to_regprocedure(v_signature);
    IF v_command_oid IS NULL THEN
      RAISE EXCEPTION
        'V6 Contract/ACL preflight failed: required V6 command is missing: %',
        v_signature
        USING ERRCODE = '42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',
      v_command_oid,
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION
        'V6 Contract/ACL preflight failed: Web is missing an original V6 command EXECUTE grant: %',
        v_signature
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_handoff"', 'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_handoff"', 'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_handoff"', 'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_handoff"', 'DELETE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_follow_up_note"', 'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_follow_up_note"', 'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_follow_up_note"', 'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2', 'public."sales_follow_up_note"', 'DELETE'
     ) THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: Web retains a direct sales-table privilege'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('sales_security', 'sales_command')
    AND (
      has_function_privilege(
        'elevator_worker_runtime_v2', p.oid, 'EXECUTE'
      )
      OR has_function_privilege(
        'elevator_maintenance_runtime_v2', p.oid, 'EXECUTE'
      )
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: non-Web runtime can execute %',
      v_bad
      USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('sales_security', 'sales_command')
    AND has_function_privilege(
      'elevator_web_runtime_v2', p.oid, 'EXECUTE'
    )
    AND p.oid NOT IN (
      to_regprocedure(
        'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)'
      ),
      to_regprocedure(
        'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)'
      ),
      to_regprocedure(
        'sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_requirement_version_v3(jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)'
      ),
      to_regprocedure(
        'sales_command.app_start_advisor_conversation_v3(jsonb,bytea,text,text,text,jsonb,jsonb,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)'
      )
    )
    AND p.oid IS DISTINCT FROM to_regprocedure(
      'sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)'
    )
    AND p.oid IS DISTINCT FROM to_regprocedure(
      'sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)'
    )
    AND p.oid IS DISTINCT FROM to_regprocedure(
      'sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)'
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'V6 Contract/ACL preflight failed: unexpected Web EXECUTE grant on %',
      v_bad
      USING ERRCODE = '42501';
  END IF;
END;
$v6_contract_acl_preflight$;

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT IF EXISTS actor_claim_consumption_operation_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH',
      'REQUIREMENT_CONFIRM',
      'ADVISOR_START',
      'ADVISOR_TURN',
      'SELECTION_CREATE',
      'SELECTION_STATUS_UPDATE',
      'SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE',
      'SALES_ASSIGN',
      'SALES_QUALIFY',
      'CUSTOMER_HANDOFF_PROGRESS',
      'SALES_LIST',
      'SALES_GET_CONTEXT',
      'PROJECT_CREATE',
      'DOMAIN_AUDIT_APPEND',
      'DOMAIN_AUDIT_APPEND_GLOBAL'
    )
  );

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT IF EXISTS actor_claim_consumption_scope_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_scope_check
  CHECK (
    (
      operation = 'SALES_LIST'
      AND project_id IS NULL
      AND object_id = 'SALES_LIST'
    )
    OR
    (
      operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
      AND project_id IS NULL
      AND object_id = 'GLOBAL'
    )
    OR
    (
      operation = 'PROJECT_CREATE'
      AND project_id IS NULL
      AND object_id = 'PROJECT_CREATE'
    )
    OR
    (
      operation = 'SALES_QUALIFY'
      AND project_id IS NULL
      AND object_id = 'SALES_QUALIFY'
    )
    OR
    (
      operation NOT IN (
        'SALES_LIST',
        'DOMAIN_AUDIT_APPEND_GLOBAL',
        'PROJECT_CREATE',
        'SALES_QUALIFY'
      )
      AND project_id IS NOT NULL
      AND object_id IS NOT NULL
    )
  );

ALTER TABLE sales_security.r2_audit_event
  DROP CONSTRAINT IF EXISTS r2_audit_operation_check;
ALTER TABLE sales_security.r2_audit_event
  ADD CONSTRAINT r2_audit_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH',
      'REQUIREMENT_CONFIRM',
      'ADVISOR_START',
      'ADVISOR_TURN',
      'SELECTION_CREATE',
      'SELECTION_STATUS_UPDATE',
      'SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE',
      'SALES_ASSIGN'
    )
  );

INSERT INTO public."role" (
  id, code, name, description, "isSystem", "createdAt", "updatedAt"
)
VALUES (
  'sales-qualified-system-role',
  'SALES_QUALIFIED',
  '销售资格',
  'Only enters the sales assignment candidate pool; grants no permissions.',
  true,
  clock_timestamp(),
  clock_timestamp()
)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    "isSystem" = true,
    "updatedAt" = clock_timestamp();

DO $qualification_role_check$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."role_permission" AS rp
    JOIN public."role" AS r ON r.id = rp."roleId"
    WHERE r.code = 'SALES_QUALIFIED'
  ) THEN
    RAISE EXCEPTION
      'SALES_QUALIFIED must not have role permissions'
      USING ERRCODE = '23514';
  END IF;
END;
$qualification_role_check$;

CREATE OR REPLACE FUNCTION sales_security.consume_sales_actor_claim_v3(
  p_claim jsonb,
  p_signature bytea,
  p_expected_operation text,
  p_expected_project_id text,
  p_expected_object_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  claim_hash bytea,
  actor_user_id text,
  request_id text,
  receipt_type text,
  receipt_id text,
  response_payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_key_id text := p_claim->>'keyId';
  v_actor text := p_claim->>'actorUserId';
  v_operation text := p_claim->>'operation';
  v_project text := nullif(p_claim->>'projectId', '');
  v_object text := nullif(p_claim->>'objectId', '');
  v_request text := p_claim->>'requestId';
  v_nonce text := p_claim->>'nonce';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_issued bigint;
  v_expires bigint;
  v_basis text;
  v_hash bytea;
  v_inserted bytea;
  v_existing sales_security.actor_claim_consumption%ROWTYPE;
  v_actor_check text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_expected_operation IS NULL OR p_payload_canonical IS NULL
     OR octet_length(p_payload_canonical) > 262144
     OR v_project IS DISTINCT FROM p_expected_project_id
     OR v_object IS DISTINCT FROM p_expected_object_id THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_key_id IS NULL OR v_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     OR v_operation IS DISTINCT FROM p_expected_operation
     OR (p_expected_operation = 'SALES_LIST'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_LIST'))
     OR (p_expected_operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'GLOBAL'))
     OR (p_expected_operation = 'PROJECT_CREATE'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'PROJECT_CREATE'))
     OR (p_expected_operation = 'SALES_QUALIFY'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_QUALIFY'))
     OR (p_expected_operation NOT IN (
         'SALES_LIST',
         'DOMAIN_AUDIT_APPEND_GLOBAL',
         'PROJECT_CREATE',
         'SALES_QUALIFY'
       )
       AND (v_project IS NULL OR v_project !~ '^[A-Za-z0-9_-]{1,128}$'
         OR v_object IS NULL OR v_object !~ '^[A-Za-z0-9_-]{1,128}$')) THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  v_actor_check := sales_security.assert_sales_actor_v2(
    p_claim, p_signature, p_expected_operation, p_payload_canonical
  );
  IF v_actor_check IS DISTINCT FROM 'OK' THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_actor IS NULL OR v_request IS NULL OR v_nonce IS NULL
     OR v_digest !~ '^[0-9a-f]{64}$'
     OR p_claim->>'issuedAtEpoch' IS NULL
     OR p_claim->>'expiresAtEpoch' IS NULL THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  BEGIN
    v_issued := (p_claim->>'issuedAtEpoch')::bigint;
    v_expires := (p_claim->>'expiresAtEpoch')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END;

  v_basis := concat_ws('|',
    sales_security.canonical_field_v2('claim-consume-v2'),
    sales_security.canonical_field_v2(v_key_id),
    sales_security.canonical_field_v2(v_actor),
    sales_security.canonical_field_v2(p_claim->>'authSessionId'),
    sales_security.canonical_field_v2(v_request),
    sales_security.canonical_field_v2(v_operation),
    sales_security.canonical_field_v2(v_project),
    sales_security.canonical_field_v2(v_object),
    sales_security.canonical_field_v2(v_issued::text),
    sales_security.canonical_field_v2(v_expires::text),
    sales_security.canonical_field_v2(v_nonce),
    sales_security.canonical_field_v2(v_digest)
  );
  v_hash := sales_security.digest(convert_to(v_basis,'UTF8'),'sha256');
  INSERT INTO sales_security.actor_claim_consumption AS c (
    claim_hash,key_id,actor_user_id,auth_session_id,operation,project_id,
    object_id,request_id,nonce,payload_digest,issued_at,expires_at
  ) VALUES (
    v_hash,v_key_id,v_actor,p_claim->>'authSessionId',v_operation,v_project,
    v_object,v_request,v_nonce,v_digest,to_timestamp(v_issued),
    to_timestamp(v_expires)
  ) ON CONFLICT DO NOTHING RETURNING c.claim_hash INTO v_inserted;
  IF v_inserted IS NOT NULL THEN
    RETURN QUERY SELECT 'CONSUMED',v_hash,v_actor,v_request,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing
  FROM sales_security.actor_claim_consumption AS c
  WHERE c.claim_hash = v_hash;
  IF FOUND THEN
    IF v_existing.state = 'PENDING'
       AND v_existing.transaction_id = pg_current_xact_id() THEN
      RETURN QUERY SELECT 'CLAIM_ALREADY_IN_TRANSACTION',
        v_hash,v_existing.actor_user_id,v_existing.request_id::text,
        NULL::text,NULL::text,NULL::jsonb;
      RETURN;
    END IF;
    IF v_existing.state IN ('COMPLETED','REJECTED')
       AND v_existing.actor_user_id = v_actor
       AND v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest THEN
      RETURN QUERY SELECT 'REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'CLAIM_CONFLICT',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.request_id = v_request;
  IF FOUND THEN
    IF v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest
       AND v_existing.state IN ('COMPLETED','REJECTED') THEN
      RETURN QUERY SELECT 'REQUEST_REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'REQUEST_ID_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.nonce = v_nonce;
  IF FOUND THEN
    RETURN QUERY SELECT 'NONCE_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.transaction_id = pg_current_xact_id();
  IF FOUND THEN
    RETURN QUERY SELECT 'TRANSACTION_ALREADY_CONSUMED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  RAISE EXCEPTION 'claim consumption unique conflict without matching row'
    USING ERRCODE = '23505';
END;
$fn$;

GRANT SELECT ON public."account"
TO "elevator_sales_definer";
GRANT UPDATE ("assignedToId")
ON public."sales_handoff"
TO "elevator_sales_definer";

CREATE OR REPLACE FUNCTION sales_command.app_grant_sales_qualification_v1(
  p_claim jsonb,
  p_signature bytea,
  p_sales_user_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  sales_user_id text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_role_id text;
  v_assignment_id text;
  v_target_valid boolean;
BEGIN
  IF p_claim IS NULL
     OR p_signature IS NULL
     OR p_sales_user_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_sales_user_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, false;
    RETURN;
  END IF;

  v_canonical := concat_ws(
    '|',
    sales_security.canonical_field_v2('SALES_QUALIFY'),
    sales_security.canonical_field_v2(p_sales_user_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::text, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_QUALIFY',
    NULL,
    'SALES_QUALIFY',
    p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,
      'project.manage',
      NULL
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN', NULL::text, false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'salesUserId',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::text, false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
    v_actor,
    'project.manage',
    NULL
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_QUALIFY',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'salesUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, false;
    RETURN;
  END IF;

  SELECT r.id
  INTO v_role_id
  FROM public."role" AS r
  WHERE r.code = 'SALES_QUALIFIED'
  LIMIT 1;
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'SALES_QUALIFIED_ROLE_NOT_CONFIGURED'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_sales_user_id, 0)
  );
  PERFORM 1
  FROM public."user" AS u
  WHERE u.id = p_sales_user_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_QUALIFY',
      NULL,
      jsonb_build_object(
        'outcome', 'INVALID_SALES_USER',
        'salesUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'INVALID_SALES_USER', NULL::text, false;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."user" AS u
    WHERE u.id = p_sales_user_id
      AND u."emailVerified" = true
      AND EXISTS (
        SELECT 1
        FROM public."account" AS a
        WHERE a."userId" = u.id
          AND a."providerId" = 'credential'
      )
  )
  INTO v_target_valid;
  IF v_target_valid IS NOT TRUE THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_QUALIFY',
      NULL,
      jsonb_build_object(
        'outcome', 'INVALID_SALES_USER',
        'salesUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'INVALID_SALES_USER', NULL::text, false;
    RETURN;
  END IF;

  SELECT ur.id
  INTO v_assignment_id
  FROM public."user_role" AS ur
  WHERE ur."userId" = p_sales_user_id
    AND ur."roleId" = v_role_id
    AND ur.scope = 'GLOBAL'
    AND ur."projectId" IS NULL
  LIMIT 1;
  IF FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'COMPLETED',
      'SALES_QUALIFY',
      p_sales_user_id,
      jsonb_build_object(
        'outcome', 'OK',
        'salesUserId', p_sales_user_id,
        'replayed', true
      )
    );
    RETURN QUERY SELECT 'OK', p_sales_user_id, true;
    RETURN;
  END IF;

  INSERT INTO public."user_role" (
    id, "userId", "roleId", scope, "projectId", "createdAt"
  )
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    p_sales_user_id,
    v_role_id,
    'GLOBAL',
    NULL,
    clock_timestamp()
  );

  INSERT INTO public."audit_log" (
    id, "actorUserId", action, "objectType", "objectId",
    "newValue", "requestId", "createdAt"
  )
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    v_actor,
    'sales.qualification.granted',
    'User',
    p_sales_user_id,
    jsonb_build_object('roleCode', 'SALES_QUALIFIED'),
    p_claim->>'requestId',
    clock_timestamp()
  );

  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_QUALIFY',
    p_sales_user_id,
    jsonb_build_object(
      'outcome', 'OK',
      'salesUserId', p_sales_user_id,
      'replayed', false
    )
  );
  RETURN QUERY SELECT 'OK', p_sales_user_id, false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_assign_sales_handoff_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_sales_user_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  handoff_id text,
  assigned_user_id text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_resolution record;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_sales_role_id text;
  v_target_qualified boolean;
  v_canonical text;
  v_assignment_id text;
  v_updated integer;
BEGIN
  IF p_claim IS NULL
     OR p_signature IS NULL
     OR p_project_id IS NULL
     OR p_handoff_id IS NULL
     OR p_sales_user_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_sales_user_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text, false;
    RETURN;
  END IF;

  v_canonical := concat_ws(
    '|',
    sales_security.canonical_field_v2('SALES_ASSIGN'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_sales_user_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_ASSIGN',
    p_project_id,
    p_handoff_id,
    p_payload_canonical
  );

  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,
      'project.manage',
      NULL
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text, false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'handoffId',
      v_claim.response_payload->>'assignedUserId',
      true;
    RETURN;
  END IF;

  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p.id = p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,
    'project.manage',
    NULL
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'handoffId', NULL,
        'assignedUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'CONTEXT_UNAVAILABLE',
        'handoffId', NULL,
        'assignedUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'CONTEXT_UNAVAILABLE', NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'NOT_FOUND',
        'handoffId', NULL,
        'assignedUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'NOT_FOUND', NULL::text, NULL::text, false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'CLOSED',
        'handoffId', v_handoff.id,
        'assignedUserId', v_handoff."assignedToId",
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'CLOSED', v_handoff.id, v_handoff."assignedToId", false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."requirementProjectId"
       IS DISTINCT FROM p_project_id
     OR v_handoff."selectionRunProjectId"
       IS DISTINCT FROM p_project_id
     OR v_handoff."selectionRunRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'CONTEXT_STALE',
        'handoffId', v_handoff.id,
        'assignedUserId', v_handoff."assignedToId",
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'CONTEXT_STALE', v_handoff.id, v_handoff."assignedToId", false;
    RETURN;
  END IF;

  SELECT r.id
  INTO v_sales_role_id
  FROM public."role" AS r
  WHERE r.code = 'SALES'
  LIMIT 1;
  IF v_sales_role_id IS NULL THEN
    RAISE EXCEPTION 'SALES_ROLE_NOT_CONFIGURED'
      USING ERRCODE = '23514';
  END IF;

  SELECT ur.id
  INTO v_assignment_id
  FROM public."user_role" AS ur
  JOIN public."role" AS r ON r.id = ur."roleId"
  WHERE ur.scope = 'PROJECT'
    AND ur."projectId" = p_project_id
    AND ur."userId" = p_sales_user_id
    AND r.code = 'SALES'
  LIMIT 1;

  IF v_handoff."assignedToId" IS NOT NULL THEN
    IF v_handoff."assignedToId" = p_sales_user_id
       AND v_assignment_id IS NOT NULL THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,
        'COMPLETED',
        'SALES_ASSIGN',
        p_handoff_id,
        jsonb_build_object(
          'outcome', 'OK',
          'handoffId', p_handoff_id,
          'assignedUserId', p_sales_user_id,
          'replayed', true
        )
      );
      RETURN QUERY SELECT
        'OK', p_handoff_id, p_sales_user_id, true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      p_handoff_id,
      jsonb_build_object(
        'outcome', 'ASSIGNMENT_CONFLICT',
        'handoffId', p_handoff_id,
        'assignedUserId', v_handoff."assignedToId",
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'ASSIGNMENT_CONFLICT',
      p_handoff_id,
      v_handoff."assignedToId",
      false;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."user" AS u
    WHERE u.id = p_sales_user_id
      AND u."emailVerified" = true
      AND EXISTS (
        SELECT 1
        FROM public."account" AS a
        WHERE a."userId" = u.id
          AND a."providerId" = 'credential'
      )
      AND EXISTS (
        SELECT 1
        FROM public."user_role" AS qualification
        JOIN public."role" AS qualification_role
          ON qualification_role.id = qualification."roleId"
        WHERE qualification."userId" = u.id
          AND qualification.scope = 'GLOBAL'
          AND qualification."projectId" IS NULL
          AND qualification_role.code = 'SALES_QUALIFIED'
      )
  )
  INTO v_target_qualified;
  IF v_target_qualified IS NOT TRUE THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_ASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'INVALID_SALES_USER',
        'handoffId', p_handoff_id,
        'assignedUserId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'INVALID_SALES_USER', p_handoff_id, NULL::text, false;
    RETURN;
  END IF;

  UPDATE public."sales_handoff"
  SET "assignedToId" = p_sales_user_id,
      "updatedAt" = clock_timestamp()
  WHERE id = p_handoff_id
    AND "projectId" = p_project_id
    AND "assignedToId" IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'sales assignment update lost lock'
      USING ERRCODE = '40001';
  END IF;

  IF v_assignment_id IS NULL THEN
    INSERT INTO public."user_role" (
      id,
      "userId",
      "roleId",
      scope,
      "projectId",
      "createdAt"
    )
    VALUES (
      pg_catalog.gen_random_uuid()::text,
      p_sales_user_id,
      v_sales_role_id,
      'PROJECT',
      p_project_id,
      clock_timestamp()
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_assignment_id;
    IF v_assignment_id IS NULL THEN
      RAISE EXCEPTION 'sales assignment role insert lost lock'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,
    p_project_id,
    v_actor,
    'SALES_ASSIGN',
    'SalesHandoff',
    p_handoff_id,
    p_claim->>'requestId',
    v_digest,
    jsonb_build_object(
      'assignedToId', NULL,
      'status', v_handoff.status::text
    ),
    jsonb_build_object(
      'assignedToId', p_sales_user_id,
      'requirementId', v_resolution.requirement_id,
      'selectionRunId', v_resolution.selection_run_id
    ),
    NULL
  );

  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_ASSIGN',
    p_handoff_id,
    jsonb_build_object(
      'outcome', 'OK',
      'handoffId', p_handoff_id,
      'assignedUserId', p_sales_user_id,
      'replayed', false
    )
  );
  RETURN QUERY SELECT
    'OK', p_handoff_id, p_sales_user_id, false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_append_sales_followup_v2(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_status "public"."SalesHandoffStatus",
  p_contact_status varchar,
  p_note text
)
RETURNS TABLE (
  outcome text,
  note_id text,
  status_after "public"."SalesHandoffStatus",
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_request text:=p_claim->>'requestId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_existing public."sales_follow_up_note"%ROWTYPE;
  v_note_id text:=pg_catalog.gen_random_uuid()::text;
  v_resolution record;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_handoff_id IS NULL OR p_status IS NULL
     OR p_contact_status IS NULL OR btrim(p_contact_status)=''
     OR length(p_contact_status)>80 OR p_note IS NULL
     OR btrim(p_note)='' OR length(p_note)>4000 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_FOLLOW_UP_NOTE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_status::text),
    sales_security.canonical_field_v2(p_contact_status),
    sales_security.canonical_field_v2(p_note));
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_FOLLOW_UP_NOTE',p_project_id,p_handoff_id,
    v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
        NULL::"public"."SalesHandoffStatus",false;
      RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'noteId',
      (v_claim.response_payload->>'statusAfter')
        ::"public"."SalesHandoffStatus",
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p
  WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false));
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CLOSED','replayed',false));
    RETURN QUERY SELECT 'CLOSED',NULL::text,
      'CLOSED'::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS NULL
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false));
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CONTEXT_STALE','replayed',false));
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  v_payload:=jsonb_build_object(
    'operation','SALES_FOLLOW_UP_NOTE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'status',p_status::text,
    'contactStatus',p_contact_status,
    'note',p_note);
  INSERT INTO public."sales_follow_up_note"
    (id,"handoffId","authorUserId","contactStatus",note,"createdAt",
     "requestKey","operationType","protocolVersion","requestPayload",
     "statusAfter")
  VALUES
    (v_note_id,p_handoff_id,v_actor,p_contact_status,p_note,
     clock_timestamp(),v_request,'SALES_FOLLOW_UP_NOTE',2,v_payload,p_status)
  ON CONFLICT ("authorUserId","operationType","requestKey")
    WHERE "operationType" IS NOT NULL AND "requestKey" IS NOT NULL
  DO NOTHING
  RETURNING id INTO v_note_id;
  IF v_note_id IS NULL THEN
    SELECT * INTO v_existing
    FROM public."sales_follow_up_note" AS n
    WHERE n."authorUserId"=v_actor
      AND n."operationType"='SALES_FOLLOW_UP_NOTE'
      AND n."requestKey"=v_request
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'note conflict without row' USING ERRCODE='23505';
    END IF;
    IF v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',
        v_existing.id,
        jsonb_build_object(
          'outcome','OK',
          'noteId',v_existing.id,
          'statusAfter',v_existing."statusAfter"::text,
          'replayed',true));
      RETURN QUERY SELECT 'OK',v_existing.id,
        v_existing."statusAfter",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_existing.id,
      jsonb_build_object(
        'outcome','IDEMPOTENCY_KEY_REUSED',
        'noteId',v_existing.id,
        'statusAfter',NULL,
        'replayed',false));
    RETURN QUERY SELECT 'IDEMPOTENCY_KEY_REUSED',v_existing.id,
      NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  UPDATE public."sales_handoff"
  SET status=p_status,"updatedAt"=clock_timestamp()
  WHERE id=p_handoff_id AND "projectId"=p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'locked handoff disappeared' USING ERRCODE='40001';
  END IF;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_FOLLOW_UP_NOTE',
    'SalesHandoff',p_handoff_id,v_request,v_digest,
    jsonb_build_object('status',v_handoff.status::text),
    jsonb_build_object('noteId',v_note_id,'status',p_status::text),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',p_handoff_id,
    jsonb_build_object(
      'outcome','OK',
      'noteId',v_note_id,
      'statusAfter',p_status::text,
      'replayed',false));
  RETURN QUERY SELECT 'OK',v_note_id,p_status,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_customer_sales_handoff_progress_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_resolution record;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_assigned boolean;
  v_progress text;
  v_summary text;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL
     OR p_signature IS NULL
     OR p_project_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws(
    '|',
    sales_security.canonical_field_v2('CUSTOMER_HANDOFF_PROGRESS'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('CURRENT')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::jsonb;
    RETURN;
  END IF;

  SELECT *
  INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'CUSTOMER_HANDOFF_PROGRESS',
    p_project_id,
    'CURRENT',
    p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM', NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
    v_actor,
    'project.read',
    p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'CUSTOMER_HANDOFF_PROGRESS',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'progressState', 'NONE',
        'recordCount', 0
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::jsonb;
    RETURN;
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT' THEN
    v_payload := jsonb_build_object(
      'projectId', p_project_id,
      'handoffId', NULL,
      'progressState', 'NONE',
      'status', NULL,
      'summary', NULL,
      'updatedAt', NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'COMPLETED',
      'CUSTOMER_HANDOFF_PROGRESS',
      NULL,
      jsonb_build_object(
        'outcome', 'OK',
        'progressState', 'NONE',
        'recordCount', 0
      )
    );
    RETURN QUERY SELECT 'OK', v_payload;
    RETURN;
  END IF;

  SELECT *
  INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."projectId" = p_project_id
    AND h."boundRequirementId" = v_resolution.requirement_id
    AND h."boundSelectionRunId" = v_resolution.selection_run_id;
  IF NOT FOUND THEN
    v_payload := jsonb_build_object(
      'projectId', p_project_id,
      'handoffId', NULL,
      'progressState', 'NONE',
      'status', NULL,
      'summary', NULL,
      'updatedAt', NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'COMPLETED',
      'CUSTOMER_HANDOFF_PROGRESS',
      NULL,
      jsonb_build_object(
        'outcome', 'OK',
        'progressState', 'NONE',
        'recordCount', 0
      )
    );
    RETURN QUERY SELECT 'OK', v_payload;
    RETURN;
  END IF;

  SELECT
    v_handoff."assignedToId" IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public."user_role" AS ur
      JOIN public."role" AS r ON r.id = ur."roleId"
      WHERE ur.scope = 'PROJECT'
        AND ur."projectId" = p_project_id
        AND ur."userId" = v_handoff."assignedToId"
        AND r.code = 'SALES'
    )
  INTO v_assigned;

  v_progress := CASE
    WHEN v_handoff.status = 'CLOSED' THEN 'CLOSED'
    WHEN v_assigned IS NOT TRUE THEN 'WAITING_ASSIGNMENT'
    WHEN v_handoff.status = 'PENDING_FOLLOW_UP' THEN 'WAITING_FOLLOW_UP'
    WHEN v_handoff.status = 'IN_FOLLOW_UP' THEN 'IN_FOLLOW_UP'
    WHEN v_handoff.status = 'CUSTOMER_RESPONDED' THEN 'CUSTOMER_RESPONDED'
    ELSE 'NONE'
  END;

  v_summary := CASE
    WHEN v_handoff."createdById" = v_actor THEN v_handoff.summary
    ELSE NULL
  END;
  v_payload := jsonb_build_object(
    'projectId', p_project_id,
    'handoffId', v_handoff.id,
    'progressState', v_progress,
    'status', v_handoff.status::text,
    'summary', v_summary,
    'updatedAt', v_handoff."updatedAt"
  );
  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'CUSTOMER_HANDOFF_PROGRESS',
    v_handoff.id,
    jsonb_build_object(
      'outcome', 'OK',
      'progressState', v_progress,
      'resultDigest', v_digest,
      'recordCount', 1
    )
  );
  RETURN QUERY SELECT 'OK', v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_create_handoff_v2(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_summary text,
  p_budget_concern text
)
RETURNS TABLE (
  outcome text,
  handoff_id text,
  context_state text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_canonical text;
  v_resolution record;
  v_existing public."sales_handoff"%ROWTYPE;
  v_id text := pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
  v_historical_count bigint;
  v_historical_owner text;
  v_project_member_count bigint;
  v_valid_project_member_count bigint;
  v_project_member text;
  v_assignee text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_summary IS NULL OR btrim(p_summary) = ''
     OR length(p_summary) > 4000
     OR (p_budget_concern IS NOT NULL AND length(p_budget_concern) > 2000) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text, false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('PROJECT'),
    sales_security.canonical_field_v2(p_summary),
    sales_security.canonical_field_v2(p_budget_concern));
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_HANDOFF_CREATE',p_project_id,'PROJECT',
    v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.handoff.create',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'handoffId',
      v_claim.response_payload->>'contextState',true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.handoff.create',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome<>'CURRENT' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',NULL,
      jsonb_build_object('outcome','CONTEXT_UNAVAILABLE','replayed',false));
    RETURN QUERY SELECT 'CONTEXT_UNAVAILABLE',NULL::text,
      v_resolution.outcome,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing
  FROM public."sales_handoff" AS h
  WHERE h."projectId"=p_project_id
    AND h."boundRequirementId"=v_resolution.requirement_id
    AND h."boundSelectionRunId"=v_resolution.selection_run_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.status='CLOSED' THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',
        v_existing.id,
        jsonb_build_object(
          'outcome','CLOSED',
          'handoffId',v_existing.id,
          'contextState','CLOSED',
          'replayed',false));
      RETURN QUERY SELECT 'CLOSED',v_existing.id,'CLOSED',false;
      RETURN;
    END IF;
    IF v_existing."createPayload" IS NOT DISTINCT FROM
       jsonb_build_object(
         'operation','SALES_HANDOFF_CREATE',
         'projectId',p_project_id,
         'requirementId',v_resolution.requirement_id,
         'selectionRunId',v_resolution.selection_run_id,
         'summary',p_summary,
         'budgetConcern',p_budget_concern
       ) THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_HANDOFF_CREATE',
        v_existing.id,
        jsonb_build_object(
          'outcome','OK',
          'handoffId',v_existing.id,
          'contextState','ACTIONABLE',
          'replayed',true));
      RETURN QUERY SELECT 'OK',v_existing.id,'ACTIONABLE',true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',
      v_existing.id,
      jsonb_build_object(
        'outcome','CONTEXT_EXISTS',
        'handoffId',v_existing.id,
        'contextState','ACTIONABLE',
        'replayed',false));
    RETURN QUERY SELECT 'CONTEXT_EXISTS',v_existing.id,'ACTIONABLE',false;
    RETURN;
  END IF;

  SELECT count(DISTINCT h."assignedToId"), min(h."assignedToId")
  INTO v_historical_count, v_historical_owner
  FROM public."sales_handoff" AS h
  WHERE h."projectId"=p_project_id
    AND h."assignedToId" IS NOT NULL;
  IF v_historical_count=1
     AND EXISTS (
       SELECT 1
       FROM public."user_role" AS ur
       JOIN public."role" AS r ON r.id=ur."roleId"
       JOIN public."user" AS u ON u.id=ur."userId"
       WHERE ur.scope='PROJECT'
         AND ur."projectId"=p_project_id
         AND r.code='SALES'
         AND ur."userId"=v_historical_owner
         AND u."emailVerified"=true
         AND EXISTS (
           SELECT 1 FROM public."account" AS a
           WHERE a."userId"=u.id AND a."providerId"='credential'
         )
     ) THEN
    v_assignee:=v_historical_owner;
  ELSIF v_historical_count=0 THEN
    SELECT
      count(*),
      count(*) FILTER (
        WHERE u."emailVerified"=true
          AND EXISTS (
            SELECT 1 FROM public."account" AS a
            WHERE a."userId"=u.id AND a."providerId"='credential'
          )
      ),
      min(ur."userId") FILTER (
        WHERE u."emailVerified"=true
          AND EXISTS (
            SELECT 1 FROM public."account" AS a
            WHERE a."userId"=u.id AND a."providerId"='credential'
          )
      )
    INTO
      v_project_member_count,
      v_valid_project_member_count,
      v_project_member
    FROM public."user_role" AS ur
    JOIN public."role" AS r ON r.id=ur."roleId"
    JOIN public."user" AS u ON u.id=ur."userId"
    WHERE ur.scope='PROJECT'
      AND ur."projectId"=p_project_id
      AND r.code='SALES';
    IF v_project_member_count=1
       AND v_valid_project_member_count=1 THEN
      v_assignee:=v_project_member;
    END IF;
  END IF;

  v_payload:=jsonb_build_object(
    'operation','SALES_HANDOFF_CREATE',
    'projectId',p_project_id,
    'requirementId',v_resolution.requirement_id,
    'selectionRunId',v_resolution.selection_run_id,
    'summary',p_summary,
    'budgetConcern',p_budget_concern);
  INSERT INTO public."sales_handoff"
    (id,"projectId","createdById","assignedToId",status,summary,
     "budgetConcern","boundRequirementId","requirementProjectId",
     "boundSelectionRunId","selectionRunProjectId",
     "selectionRunRequirementId","createPayload","createdAt","updatedAt")
  VALUES
    (v_id,p_project_id,v_actor,v_assignee,'PENDING_FOLLOW_UP',p_summary,
     p_budget_concern,v_resolution.requirement_id,p_project_id,
     v_resolution.selection_run_id,p_project_id,
     v_resolution.requirement_id,v_payload,
     clock_timestamp(),clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_HANDOFF_CREATE',
    'SalesHandoff',v_id,v_request,v_digest,NULL,
    jsonb_build_object(
      'handoffId',v_id,
      'requirementId',v_resolution.requirement_id,
      'selectionRunId',v_resolution.selection_run_id,
      'assignedToId',v_assignee),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_HANDOFF_CREATE',v_id,
    jsonb_build_object(
      'outcome','OK',
      'handoffId',v_id,
      'contextState','ACTIONABLE',
      'replayed',false));
  RETURN QUERY SELECT 'OK',v_id,'ACTIONABLE',false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_sales_handoff_context_v2(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_canonical text;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_handoff_id IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_GET_CONTEXT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id));
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_GET_CONTEXT',p_project_id,p_handoff_id,
    v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_GET_CONTEXT',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT jsonb_build_object(
    'id',h.id,
    'projectId',h."projectId",
    'projectName',p.name,
    'boundRequirementId',h."boundRequirementId",
    'boundSelectionRunId',h."boundSelectionRunId",
    'assignedToId',h."assignedToId",
    'status',h.status::text,
    'summary',h.summary,
    'budgetConcern',h."budgetConcern",
    'createdAt',h."createdAt",
    'updatedAt',h."updatedAt",
    'currentSelectionStatus',r.selection_status::text,
    'notes',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',n.id,
        'contactStatus',n."contactStatus",
        'note',n.note,
        'statusAfter',n."statusAfter"::text,
        'createdAt',n."createdAt")
        ORDER BY n."createdAt" DESC,n.id DESC)
      FROM public."sales_follow_up_note" AS n
      WHERE n."handoffId"=h.id),'[]'::jsonb),
    'contextState',CASE
      WHEN h."boundRequirementId" IS NULL THEN 'LEGACY_UNBOUND'
      WHEN h.status='CLOSED' THEN 'CLOSED'
      WHEN r.outcome='CURRENT'
        AND h."boundRequirementId"=r.requirement_id
        AND h."boundSelectionRunId"=r.selection_run_id
        THEN 'ACTIONABLE'
      WHEN r.outcome='CURRENT' THEN 'HISTORICAL'
      ELSE r.outcome END,
    'currentRequirementId',r.requirement_id,
    'currentSelectionRunId',r.selection_run_id)
  INTO v_payload
  FROM public."sales_handoff" AS h
  JOIN public."project" AS p ON p.id=h."projectId"
  CROSS JOIN LATERAL
    sales_command.app_resolve_current_completed_selection_v2(h."projectId")
    AS r
  WHERE h.id=p_handoff_id
    AND h."projectId"=p_project_id
    AND (
      sales_security.actor_has_permission_v2(
        v_actor,'project.manage',NULL
      )
      OR h."assignedToId"=v_actor
    );
  IF v_payload IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_GET_CONTEXT',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0));
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex');
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_GET_CONTEXT',p_handoff_id,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',1));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_sales_handoffs_v2(
  p_claim jsonb,
  p_signature bytea,
  p_search text,
  p_offset integer,
  p_page_size integer
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_canonical text;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_search IS NULL
     OR length(p_search)>160 OR p_offset IS NULL OR p_offset<0
     OR p_offset>1000000 OR p_page_size IS NULL
     OR p_page_size<1 OR p_page_size>100 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(p_search),
    p_offset::text,p_page_size::text);
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_LIST',NULL,'SALES_LIST',v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  WITH authorized AS (
    SELECT
      h.*,
      p.name AS project_name,
      r.outcome AS resolver_outcome,
      r.requirement_id AS current_requirement_id,
      r.selection_run_id AS current_selection_run_id,
      r.selection_status AS current_selection_status
    FROM public."sales_handoff" AS h
    JOIN public."project" AS p ON p.id=h."projectId"
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(h."projectId")
      AS r
    WHERE sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',h."projectId"
      )
      AND (
        sales_security.actor_has_permission_v2(
          v_actor,'project.manage',NULL
        )
        OR h."assignedToId"=v_actor
      )
      AND (
        p_search=''
        OR coalesce(h.summary,'') ILIKE '%'||p_search||'%'
        OR coalesce(h."budgetConcern",'') ILIKE '%'||p_search||'%'
        OR p.name ILIKE '%'||p_search||'%'
      )
  ),
  counted AS (SELECT count(*) AS total_count FROM authorized),
  paged AS (
    SELECT * FROM authorized
    ORDER BY "updatedAt" DESC,id DESC
    OFFSET p_offset LIMIT p_page_size
  )
  SELECT jsonb_build_object(
    'total',(SELECT total_count FROM counted),
    'handoffs',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,
        'projectId',p."projectId",
        'projectName',p.project_name,
        'boundRequirementId',p."boundRequirementId",
        'boundSelectionRunId',p."boundSelectionRunId",
        'assignedToId',p."assignedToId",
        'status',p.status::text,
        'summary',p.summary,
        'budgetConcern',p."budgetConcern",
        'createdAt',p."createdAt",
        'updatedAt',p."updatedAt",
        'currentSelectionStatus',p.current_selection_status::text,
        'notes',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id',n.id,
            'contactStatus',n."contactStatus",
            'note',n.note,
            'statusAfter',n."statusAfter"::text,
            'createdAt',n."createdAt")
            ORDER BY n."createdAt" DESC,n.id DESC)
          FROM public."sales_follow_up_note" AS n
          WHERE n."handoffId"=p.id),'[]'::jsonb),
        'contextState',CASE
          WHEN p."boundRequirementId" IS NULL THEN 'LEGACY_UNBOUND'
          WHEN p.status='CLOSED' THEN 'CLOSED'
          WHEN p.resolver_outcome='CURRENT'
            AND p."boundRequirementId"=p.current_requirement_id
            AND p."boundSelectionRunId"=p.current_selection_run_id
            THEN 'ACTIONABLE'
          WHEN p.resolver_outcome='CURRENT' THEN 'HISTORICAL'
          ELSE p.resolver_outcome END,
        'currentRequirementId',p.current_requirement_id,
        'currentSelectionRunId',p.current_selection_run_id)
        ORDER BY p."updatedAt" DESC,p.id DESC)
      FROM paged AS p),'[]'::jsonb)
  ) INTO v_payload;
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex');
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',coalesce((v_payload->>'total')::integer,0)));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_sales_handoff_context_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_resolution record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."boundRequirementId" IS NULL
       OR NEW."requirementProjectId" IS NULL
       OR NEW."boundSelectionRunId" IS NULL
       OR NEW."selectionRunProjectId" IS NULL
       OR NEW."selectionRunRequirementId" IS NULL
       OR NEW."createPayload" IS NULL THEN
      RAISE EXCEPTION 'new sales handoffs require an exact bound context'
        USING ERRCODE = '23514';
    END IF;

    SELECT *
    INTO v_resolution
    FROM sales_command.app_resolve_current_completed_selection_v2(
      NEW."projectId"
    );
    IF v_resolution.outcome <> 'CURRENT'
       OR v_resolution.requirement_id IS DISTINCT FROM NEW."boundRequirementId"
       OR v_resolution.selection_run_id IS DISTINCT FROM NEW."boundSelectionRunId" THEN
      RAISE EXCEPTION 'sales handoff context is not current'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'sales handoff deletion is disabled'
      USING ERRCODE = '42501';
  END IF;

  IF OLD."boundRequirementId" IS NULL THEN
    RAISE EXCEPTION 'legacy unbound sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'closed sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."boundRequirementId" IS DISTINCT FROM OLD."boundRequirementId"
     OR NEW."requirementProjectId" IS DISTINCT FROM OLD."requirementProjectId"
     OR NEW."boundSelectionRunId" IS DISTINCT FROM OLD."boundSelectionRunId"
     OR NEW."selectionRunProjectId" IS DISTINCT FROM OLD."selectionRunProjectId"
     OR NEW."selectionRunRequirementId" IS DISTINCT FROM OLD."selectionRunRequirementId"
     OR NEW."createPayload" IS DISTINCT FROM OLD."createPayload" THEN
    RAISE EXCEPTION 'sales handoff identity and binding are immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."assignedToId" IS DISTINCT FROM OLD."assignedToId"
     AND NOT (
       OLD."assignedToId" IS NULL
       AND NEW."assignedToId" IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'sales handoff assignee is immutable after first assignment'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    NEW."projectId"
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_resolution.requirement_id IS DISTINCT FROM NEW."boundRequirementId"
     OR v_resolution.selection_run_id IS DISTINCT FROM NEW."boundSelectionRunId" THEN
    RAISE EXCEPTION 'stale sales handoff context cannot be updated'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

ALTER FUNCTION sales_command.app_assign_sales_handoff_v1(
  jsonb, bytea, text, text, text, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_command.app_grant_sales_qualification_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_command.app_get_customer_sales_handoff_progress_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_security.guard_sales_handoff_context_v3()
  OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_grant_sales_qualification_v1(
    jsonb, bytea, text, text
  ),
  sales_command.app_assign_sales_handoff_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_get_customer_sales_handoff_progress_v1(
    jsonb, bytea, text, text
  )
FROM PUBLIC,
     "elevator_web_runtime_v2",
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_grant_sales_qualification_v1(
    jsonb, bytea, text, text
  ),
  sales_command.app_assign_sales_handoff_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_get_customer_sales_handoff_progress_v1(
    jsonb, bytea, text, text
  )
TO "elevator_web_runtime_v2";

DO $v6_candidate_postcheck$
DECLARE
  v_bad text;
  v_count integer;
  v_command_oid regprocedure;
  v_signature text;
  v_expected_commands constant text[] := ARRAY[
    'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)',
    'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)',
    'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)',
    'sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)',
    'sales_command.app_create_requirement_version_v3(jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text)',
    'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)',
    'sales_command.app_start_advisor_conversation_v3(jsonb,bytea,text,text,text,jsonb,jsonb,text,text)',
    'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)',
    'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)',
    'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)',
    'sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)'
  ];
BEGIN
  FOREACH v_signature IN ARRAY v_expected_commands
  LOOP
    v_command_oid := to_regprocedure(v_signature);
    IF v_command_oid IS NULL THEN
      RAISE EXCEPTION
        'installation postcheck failed: expected command is missing: %',
        v_signature
        USING ERRCODE = '42883';
    END IF;
    IF NOT has_function_privilege(
      'elevator_web_runtime_v2',
      v_command_oid,
      'EXECUTE'
    ) THEN
      RAISE EXCEPTION
        'installation postcheck failed: Web cannot execute expected command: %',
        v_signature
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  SELECT count(*)
  INTO v_count
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('sales_security', 'sales_command')
    AND has_function_privilege(
      'elevator_web_runtime_v2',
      p.oid,
      'EXECUTE'
    );
  IF v_count <> 13 THEN
    RAISE EXCEPTION
      'installation postcheck failed: Web has % sales command EXECUTE grants, expected 13',
      v_count
      USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('sales_security', 'sales_command')
    AND has_function_privilege(
      'elevator_web_runtime_v2',
      p.oid,
      'EXECUTE'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(v_expected_commands) AS expected(signature)
      WHERE to_regprocedure(expected.signature) = p.oid
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'installation postcheck failed: unexpected Web EXECUTE grant on %',
      v_bad
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('sales_security', 'sales_command')
      AND (
        has_function_privilege(
          'elevator_worker_runtime_v2',
          p.oid,
          'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2',
          p.oid,
          'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'installation postcheck failed: Worker or Maintenance has a sales command grant'
      USING ERRCODE = '42501';
  END IF;
END;
$v6_candidate_postcheck$;

COMMIT;
