-- Apply after SQL 40 in the isolated test environment only.
-- Adds one controlled, list-only read command for customer project cards.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public."quotation_draft_publication"',
    'public."quotation_draft_version"',
    'public."quotation_draft_publication_response"',
    'public."sales_handoff"',
    'public."project"'
  ] LOOP
    IF to_regclass(v_signature) IS NULL THEN
      RAISE EXCEPTION 'Required table is not installed: %', v_signature
        USING ERRCODE = '42883';
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)',
    'sales_security.finalize_sales_actor_claim_v3(bytea,text,text,text,jsonb)',
    'sales_security.actor_has_permission_v2(text,text,text)',
    'sales_command.app_resolve_current_completed_selection_v2(text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'Required controlled command dependency is missing: %',
        v_signature USING ERRCODE = '42883';
    END IF;
  END LOOP;

  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Pre-existing quote command ACL is not at the expected baseline'
      USING ERRCODE = '42501';
  END IF;
END;
$precheck$;

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT actor_claim_consumption_operation_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH','REQUIREMENT_CONFIRM','ADVISOR_START','ADVISOR_TURN',
      'SELECTION_CREATE','SELECTION_STATUS_UPDATE','SALES_HANDOFF_CREATE',
      'SALES_HANDOFF_REVIEW_LOCK','SALES_HANDOFF_REVIEW_PREVIEW',
      'SALES_HANDOFF_REVIEW_SUMMARY',
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','SALES_QUALIFY',
      'CUSTOMER_HANDOFF_PROGRESS','SALES_LIST','SALES_GET_CONTEXT',
      'PROJECT_CREATE','DOMAIN_AUDIT_APPEND','DOMAIN_AUDIT_APPEND_GLOBAL',
      'QUOTE_DRAFT_SAVE','QUOTE_DRAFT_SUBMIT','QUOTE_DRAFT_READ',
      'QUOTE_REVIEW','QUOTE_REVIEW_LIST','QUOTE_PUBLISH',
      'QUOTE_REVISION_CREATE',
      'CUSTOMER_QUOTE_READ','QUOTE_RESPONSE_CREATE',
      'SALES_QUOTE_RESPONSE_LIST','SURVEY_APPOINTMENT_CREATE',
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_APPOINTMENT_LIST',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_ATTENDANCE_LIST',
      'SURVEY_CHECKLIST_ADD','SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_CHECKLIST_LIST',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'SURVEY_DOCUMENT_REVIEW_READ','SURVEY_DOCUMENT_REVIEW_LIST',
      'CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE',
      'CUSTOMER_QUOTE_PENDING_LIST'
    )
  );

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT actor_claim_consumption_scope_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_scope_check
  CHECK (
    (
      operation IN (
        'SALES_LIST',
        'QUOTE_REVIEW_LIST',
        'SALES_QUOTE_RESPONSE_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST',
        'CUSTOMER_QUOTE_PENDING_LIST'
      )
      AND project_id IS NULL
      AND object_id = operation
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
        'QUOTE_REVIEW_LIST',
        'SALES_QUOTE_RESPONSE_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST',
        'CUSTOMER_QUOTE_PENDING_LIST',
        'DOMAIN_AUDIT_APPEND_GLOBAL',
        'PROJECT_CREATE',
        'SALES_QUALIFY'
      )
      AND project_id IS NOT NULL
      AND object_id IS NOT NULL
    )
  );

-- Keep the existing validation rules intact and add only the independent
-- global Claim scope for the new customer project-list read command.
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
     OR (p_expected_operation IN (
          'SALES_LIST',
          'QUOTE_REVIEW_LIST',
          'SALES_QUOTE_RESPONSE_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST',
          'CUSTOMER_QUOTE_PENDING_LIST'
        )
       AND (
         v_project IS NOT NULL
         OR v_object IS DISTINCT FROM p_expected_operation
       ))
     OR (p_expected_operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'GLOBAL'))
     OR (p_expected_operation = 'PROJECT_CREATE'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'PROJECT_CREATE'))
     OR (p_expected_operation = 'SALES_QUALIFY'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_QUALIFY'))
     OR (p_expected_operation NOT IN (
          'SALES_LIST',
          'QUOTE_REVIEW_LIST',
          'SALES_QUOTE_RESPONSE_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST',
          'CUSTOMER_QUOTE_PENDING_LIST',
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

  IF v_project IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'sales-handoff-project:' || v_project,701337
      )
    );
  END IF;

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

CREATE OR REPLACE FUNCTION sales_command.app_list_customer_quote_pending_v1(
  p_claim jsonb,
  p_signature bytea,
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
  v_project_ids jsonb;
  v_payload jsonb;
  v_digest text;
  v_record_count integer;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_PENDING_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_PENDING_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'CUSTOMER_QUOTE_PENDING_LIST',
    NULL,
    'CUSTOMER_QUOTE_PENDING_LIST',
    p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM', NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::jsonb;
    RETURN;
  END IF;

  WITH eligible AS (
    SELECT p."id" AS project_id
    FROM public."project" AS p
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(p."id") AS r
    JOIN public."sales_handoff" AS h
      ON h."projectId" = p."id"
     AND h."boundRequirementId" = r.requirement_id
     AND h."boundSelectionRunId" = r.selection_run_id
    JOIN LATERAL (
      SELECT
        pub."id" AS publication_id,
        pub."versionId" AS version_id,
        pub."validUntil" AS valid_until
      FROM public."quotation_draft_publication" AS pub
      WHERE pub."projectId" = p."id"
        AND pub."handoffId" = h."id"
        AND pub."requirementId" = r.requirement_id
        AND pub."selectionRunId" = r.selection_run_id
      ORDER BY pub."publishedAt" DESC, pub."id" DESC
      LIMIT 1
    ) AS latest_pub ON true
    JOIN public."quotation_draft_version" AS qv
      ON qv."id" = latest_pub.version_id
    WHERE r.outcome = 'CURRENT'
      AND p."status" <> 'ARCHIVED'
      AND h."status" <> 'CLOSED'
      AND qv."status" = 'INTERNAL_REVIEW_APPROVED'
      AND latest_pub.valid_until > clock_timestamp()
      AND sales_security.actor_has_permission_v2(
            v_actor, 'project.read', p."id"
          )
      AND sales_security.actor_has_permission_v2(
            v_actor, 'quote.respond', p."id"
          )
      AND NOT EXISTS (
        SELECT 1
        FROM public."quotation_draft_publication_response" AS resp
        WHERE resp."publicationId" = latest_pub.publication_id
          AND resp."customerUserId" = v_actor
      )
  )
  SELECT
    coalesce(
      jsonb_agg(to_jsonb(eligible.project_id) ORDER BY eligible.project_id),
      '[]'::jsonb
    ),
    count(*)::integer
  INTO v_project_ids, v_record_count
  FROM eligible;

  v_payload := jsonb_build_object('projectIds', v_project_ids);
  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'CUSTOMER_QUOTE_PENDING_LIST',
    NULL,
    jsonb_build_object(
      'outcome', 'OK',
      'resultDigest', v_digest,
      'recordCount', v_record_count
    )
  );
  RETURN QUERY SELECT 'OK', v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_list_customer_quote_pending_v1(
  jsonb,bytea,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;
  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Non-Web runtime can execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
