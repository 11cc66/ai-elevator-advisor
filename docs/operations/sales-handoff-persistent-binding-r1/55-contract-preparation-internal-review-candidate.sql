-- Apply after migration 20261223110000_contract_preparation_internal_review
-- and SQL 53/54. Adds responsible-sales internal review submission,
-- independent project reviewer decisions, a reviewer worklist read, and
-- extends the sales confirmation read with immutable review history.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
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
      'Apply migration 20261223110000_contract_preparation_internal_review first'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install SQL 53/54 contract preparation follow-up commands first'
      USING ERRCODE = '42883';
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
      'QUOTE_REVISION_CREATE','QUOTE_CONFIRMATION_CREATE',
      'SALES_QUOTE_CONFIRMATION_LIST','CONTRACT_PREPARATION_CREATE',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
      'CONTRACT_PREPARATION_REVIEW_SUBMIT',
      'CONTRACT_PREPARATION_REVIEW_DECIDE',
      'CONTRACT_PREPARATION_REVIEW_LIST',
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
        'SALES_QUOTE_CONFIRMATION_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST',
        'CUSTOMER_QUOTE_PENDING_LIST',
        'CONTRACT_PREPARATION_REVIEW_LIST'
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
        'SALES_QUOTE_CONFIRMATION_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST',
        'CUSTOMER_QUOTE_PENDING_LIST',
        'CONTRACT_PREPARATION_REVIEW_LIST',
        'DOMAIN_AUDIT_APPEND_GLOBAL',
        'PROJECT_CREATE',
        'SALES_QUALIFY'
      )
      AND project_id IS NOT NULL
      AND object_id IS NOT NULL
    )
  );

ALTER TABLE sales_security.r2_audit_event
  DROP CONSTRAINT r2_audit_operation_check;
ALTER TABLE sales_security.r2_audit_event
  ADD CONSTRAINT r2_audit_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH','REQUIREMENT_CONFIRM','ADVISOR_START','ADVISOR_TURN',
      'SELECTION_CREATE','SELECTION_STATUS_UPDATE','SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT','QUOTE_REVIEW','QUOTE_PUBLISH',
      'QUOTE_REVISION_CREATE','QUOTE_CONFIRMATION_CREATE',
      'CONTRACT_PREPARATION_CREATE',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
      'CONTRACT_PREPARATION_REVIEW_SUBMIT',
      'CONTRACT_PREPARATION_REVIEW_DECIDE',
      'QUOTE_RESPONSE_CREATE',
      'SURVEY_APPOINTMENT_CREATE','SURVEY_APPOINTMENT_RESPOND',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_CHECKLIST_ADD',
      'SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
    )
  );

-- Keep the existing validation rules intact and add only the independent
-- global Claim scope for the contract preparation internal review list.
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
          'SALES_QUOTE_CONFIRMATION_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST',
          'CUSTOMER_QUOTE_PENDING_LIST',
          'CONTRACT_PREPARATION_REVIEW_LIST'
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
          'SALES_QUOTE_CONFIRMATION_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST',
          'CUSTOMER_QUOTE_PENDING_LIST',
          'CONTRACT_PREPARATION_REVIEW_LIST',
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

CREATE OR REPLACE FUNCTION
  sales_command.app_sales_submit_contract_preparation_review_v1(
    p_claim jsonb,
    p_signature bytea,
    p_project_id text,
    p_handoff_id text,
    p_preparation_id text,
    p_payload_canonical text
  )
RETURNS TABLE (
  outcome text,
  submission_id text,
  preparation_id text,
  publication_id text,
  version_id text,
  quotation_version integer,
  created_at timestamptz,
  replayed boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_contract_preparation_draft"%ROWTYPE;
  v_confirmation public."quotation_draft_publication_confirmation"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_latest_publication_id text;
  v_item_count integer := 0;
  v_verified_count integer := 0;
  v_latest_submission public."quotation_contract_preparation_review_submission"%ROWTYPE;
  v_latest_decision public."quotation_contract_preparation_review_decision"%ROWTYPE;
  v_latest_matches boolean := false;
  v_quote_snapshot jsonb;
  v_checklist_snapshot jsonb;
  v_inserted_items integer := 0;
  v_submission_id text := pg_catalog.gen_random_uuid()::text;
  v_created_at timestamptz;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_preparation_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_preparation_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CONTRACT_PREPARATION_REVIEW_SUBMIT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_preparation_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CONTRACT_PREPARATION_REVIEW_SUBMIT',
    p_project_id,p_preparation_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id" = p_handoff_id
      AND h."projectId" = p_project_id
    FOR SHARE;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::text,NULL::integer,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'submissionId',
      v_claim.response_payload->>'preparationId',
      v_claim.response_payload->>'publicationId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'quotationVersion')::integer,
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p."id" = p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      p_handoff_id,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,NULL::text,NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_contract_preparation_draft" AS d
  WHERE d."id" = p_preparation_id
    AND d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      NULL,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_NOT_FOUND','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_NOT_FOUND',NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_draft."requirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_draft."selectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_draft."id",NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_confirmation
  FROM public."quotation_draft_publication_confirmation" AS c
  WHERE c."id" = v_draft."confirmationId"
    AND c."projectId" = v_draft."projectId"
    AND c."handoffId" = v_draft."handoffId"
    AND c."publicationId" = v_draft."publicationId"
    AND c."versionId" = v_draft."versionId"
    AND c."requirementId" = v_draft."requirementId"
    AND c."selectionRunId" = v_draft."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."confirmationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_draft."id",NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = v_draft."publicationId"
    AND pub."versionId" = v_draft."versionId"
    AND pub."projectId" = v_draft."projectId"
    AND pub."handoffId" = v_draft."handoffId"
    AND pub."requirementId" = v_draft."requirementId"
    AND pub."selectionRunId" = v_draft."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."publicationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_draft."id",NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_draft."versionId"
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."versionId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_draft."id",NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT latest_pub."id" INTO v_latest_publication_id
  FROM public."quotation_draft_publication" AS latest_pub
  WHERE latest_pub."projectId" = p_project_id
    AND latest_pub."handoffId" = p_handoff_id
    AND latest_pub."requirementId" = v_draft."requirementId"
    AND latest_pub."selectionRunId" = v_draft."selectionRunId"
  ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
  LIMIT 1;
  IF v_latest_publication_id IS DISTINCT FROM v_draft."publicationId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."publicationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_draft."id",NULL::text,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT
    count(*),
    count(*) FILTER (
      WHERE latest."id" IS NOT NULL
        AND latest.status = 'VERIFIED'
        AND latest."reviewerName" IS NOT NULL
    )
  INTO v_item_count, v_verified_count
  FROM public."quotation_contract_preparation_item" AS item
  LEFT JOIN LATERAL (
    SELECT
      f."id",
      f.status,
      reviewer.name AS "reviewerName"
    FROM public."quotation_contract_preparation_item_followup" AS f
    JOIN public."user" AS reviewer
      ON reviewer."id" = f."createdById"
    WHERE f."preparationId" = item."preparationId"
      AND f."itemId" = item."id"
    ORDER BY f."createdAt" DESC, f."id" DESC
    LIMIT 1
  ) AS latest ON true
  WHERE item."preparationId" = v_draft."id";
  IF v_item_count = 0 OR v_verified_count <> v_item_count THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      v_draft."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_NOT_READY',
        'itemCount',v_item_count,
        'verifiedCount',v_verified_count,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_NOT_READY',
      NULL::text,v_draft."id",v_draft."publicationId",
      v_draft."versionId",v_draft."quotationVersion",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'confirmationId',v_draft."confirmationId",
    'publicationId',v_draft."publicationId",
    'versionId',v_draft."versionId",
    'quotationVersion',v_draft."quotationVersion",
    'scope',v_draft.scope,
    'currency',v_draft.currency,
    'subtotalAmountMinor',v_draft."subtotalAmountMinor",
    'taxAmountMinor',v_draft."taxAmountMinor",
    'totalAmountMinor',v_draft."totalAmountMinor",
    'customerFacingNote',v_version."customerFacingNote",
    'selectedConfiguration',CASE
      WHEN v_draft."selectedProductId" IS NULL THEN NULL
      ELSE jsonb_build_object(
        'productId',v_draft."selectedProductId",
        'specificationVersion',v_draft."selectedSpecificationVersion",
        'brand',v_draft."selectedBrand",
        'modelCode',v_draft."selectedModelCode",
        'configurationCode',v_draft."selectedConfigurationCode"
      )
    END,
    'lines',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'category',line.category::text,
        'description',line.description,
        'amountMinor',line."amountMinor",
        'sortOrder',line."sortOrder"
      ) ORDER BY line."sortOrder")
      FROM public."quotation_contract_preparation_line" AS line
      WHERE line."preparationId" = v_draft."id"
    ),'[]'::jsonb)
  ) INTO v_quote_snapshot;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'itemId',item."id",
        'label',item.label,
        'sortOrder',item."sortOrder",
        'latestFollowupId',latest."id",
        'status',latest.status::text,
        'internalNote',latest."internalNote",
        'updatedAt',latest."createdAt",
        'updatedByName',latest."reviewerName"
      ) ORDER BY item."sortOrder"
    ),
    '[]'::jsonb
  ) INTO v_checklist_snapshot
  FROM public."quotation_contract_preparation_item" AS item
  JOIN LATERAL (
    SELECT
      f."id",
      f.status,
      f."internalNote",
      f."createdAt",
      reviewer.name AS "reviewerName"
    FROM public."quotation_contract_preparation_item_followup" AS f
    JOIN public."user" AS reviewer
      ON reviewer."id" = f."createdById"
    WHERE f."preparationId" = item."preparationId"
      AND f."itemId" = item."id"
    ORDER BY f."createdAt" DESC, f."id" DESC
    LIMIT 1
  ) AS latest ON true
  WHERE item."preparationId" = v_draft."id";

  SELECT * INTO v_latest_submission
  FROM public."quotation_contract_preparation_review_submission" AS s
  WHERE s."preparationId" = v_draft."id"
  ORDER BY s."createdAt" DESC, s."id" DESC
  LIMIT 1;
  IF v_latest_submission."id" IS NOT NULL THEN
    SELECT * INTO v_latest_decision
    FROM public."quotation_contract_preparation_review_decision" AS d
    WHERE d."submissionId" = v_latest_submission."id";
    SELECT (
      NOT EXISTS (
        SELECT 1
        FROM public."quotation_contract_preparation_item" AS item
        LEFT JOIN LATERAL (
          SELECT f."id"
          FROM public."quotation_contract_preparation_item_followup" AS f
          WHERE f."preparationId" = item."preparationId"
            AND f."itemId" = item."id"
          ORDER BY f."createdAt" DESC, f."id" DESC
          LIMIT 1
        ) AS latest ON true
        LEFT JOIN public."quotation_contract_preparation_review_submission_item" AS si
          ON si."submissionId" = v_latest_submission."id"
         AND si."itemId" = item."id"
         AND si."latestFollowupId" = latest."id"
        WHERE item."preparationId" = v_draft."id"
          AND (latest."id" IS NULL OR si."itemId" IS NULL)
      )
      AND (
        SELECT count(*)
        FROM public."quotation_contract_preparation_review_submission_item" AS si
        WHERE si."submissionId" = v_latest_submission."id"
      ) = v_item_count
    ) INTO v_latest_matches;
    IF v_latest_matches
       AND (
         v_latest_decision."id" IS NULL
         OR v_latest_decision.decision = 'APPROVED'
       ) THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
        v_latest_submission."id",
        jsonb_build_object(
          'outcome','OK',
          'submissionId',v_latest_submission."id",
          'preparationId',v_draft."id",
          'publicationId',v_latest_submission."publicationId",
          'versionId',v_latest_submission."versionId",
          'quotationVersion',v_latest_submission."quotationVersion",
          'createdAt',v_latest_submission."createdAt",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_latest_submission."id",v_draft."id",
        v_latest_submission."publicationId",
        v_latest_submission."versionId",
        v_latest_submission."quotationVersion",
        v_latest_submission."createdAt",true;
      RETURN;
    END IF;
  END IF;

  v_created_at := clock_timestamp();
  INSERT INTO public."quotation_contract_preparation_review_submission" (
    "id","projectId","handoffId","preparationId","confirmationId",
    "publicationId","versionId","requirementId","selectionRunId",
    "submittedById","quotationVersion","quoteSnapshot","checklistSnapshot",
    "requestKey","operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_submission_id,p_project_id,p_handoff_id,v_draft."id",
    v_draft."confirmationId",v_draft."publicationId",v_draft."versionId",
    v_draft."requirementId",v_draft."selectionRunId",
    v_actor,v_draft."quotationVersion",v_quote_snapshot,
    v_checklist_snapshot,v_request,
    'CONTRACT_PREPARATION_REVIEW_SUBMIT',2,
    jsonb_build_object(
      'operation','CONTRACT_PREPARATION_REVIEW_SUBMIT',
      'projectId',p_project_id,
      'handoffId',p_handoff_id,
      'preparationId',v_draft."id",
      'confirmationId',v_draft."confirmationId",
      'publicationId',v_draft."publicationId",
      'versionId',v_draft."versionId",
      'quotationVersion',v_draft."quotationVersion",
      'itemCount',v_item_count
    ),
    v_created_at
  );

  INSERT INTO public."quotation_contract_preparation_review_submission_item" (
    "submissionId","preparationId","itemId","latestFollowupId",
    "label","sortOrder","status","internalNote","updatedAt","updatedByName"
  )
  SELECT
    v_submission_id,
    v_draft."id",
    item."id",
    latest."id",
    item.label,
    item."sortOrder",
    latest.status,
    latest."internalNote",
    latest."createdAt",
    latest."reviewerName"
  FROM public."quotation_contract_preparation_item" AS item
  JOIN LATERAL (
    SELECT
      f."id",
      f.status,
      f."internalNote",
      f."createdAt",
      reviewer.name AS "reviewerName"
    FROM public."quotation_contract_preparation_item_followup" AS f
    JOIN public."user" AS reviewer
      ON reviewer."id" = f."createdById"
    WHERE f."preparationId" = item."preparationId"
      AND f."itemId" = item."id"
    ORDER BY f."createdAt" DESC, f."id" DESC
    LIMIT 1
  ) AS latest ON true
  WHERE item."preparationId" = v_draft."id";
  GET DIAGNOSTICS v_inserted_items = ROW_COUNT;
  IF v_inserted_items <> v_item_count THEN
    RAISE EXCEPTION 'review submission item snapshot is incomplete'
      USING ERRCODE = '40001';
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'CONTRACT_PREPARATION_REVIEW_SUBMIT',
    'QuotationContractPreparationReviewSubmission',v_submission_id,
    v_request,v_digest,
    NULL,
    jsonb_build_object(
      'submissionId',v_submission_id,
      'preparationId',v_draft."id",
      'confirmationId',v_draft."confirmationId",
      'publicationId',v_draft."publicationId",
      'versionId',v_draft."versionId",
      'quotationVersion',v_draft."quotationVersion",
      'itemCount',v_item_count,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_REVIEW_SUBMIT',
    v_submission_id,
    jsonb_build_object(
      'outcome','OK',
      'submissionId',v_submission_id,
      'preparationId',v_draft."id",
      'publicationId',v_draft."publicationId",
      'versionId',v_draft."versionId",
      'quotationVersion',v_draft."quotationVersion",
      'createdAt',v_created_at,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_submission_id,v_draft."id",
    v_draft."publicationId",v_draft."versionId",
    v_draft."quotationVersion",v_created_at,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION
  sales_command.app_sales_decide_contract_preparation_review_v1(
    p_claim jsonb,
    p_signature bytea,
    p_project_id text,
    p_submission_id text,
    p_decision text,
    p_reason text,
    p_payload_canonical text
  )
RETURNS TABLE (
  outcome text,
  decision_id text,
  submission_id text,
  preparation_id text,
  decision text,
  reason text,
  created_at timestamptz,
  replayed boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_reason text := nullif(btrim(p_reason),'');
  v_canonical text;
  v_decision public."QuotationContractPreparationReviewOutcome";
  v_submission public."quotation_contract_preparation_review_submission"%ROWTYPE;
  v_existing_decision public."quotation_contract_preparation_review_decision"%ROWTYPE;
  v_draft public."quotation_contract_preparation_draft"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_confirmation public."quotation_draft_publication_confirmation"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_latest_publication_id text;
  v_submission_item_count integer := 0;
  v_current_item_count integer := 0;
  v_matching_item_count integer := 0;
  v_decision_id text := pg_catalog.gen_random_uuid()::text;
  v_created_at timestamptz;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_submission_id IS NULL
     OR p_decision IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_submission_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_decision NOT IN ('APPROVED','RETURNED')
     OR char_length(coalesce(p_reason,'')) > 4000
     OR (p_decision = 'RETURNED' AND v_reason IS NULL) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CONTRACT_PREPARATION_REVIEW_DECIDE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_submission_id),
    sales_security.canonical_field_v2(p_decision),
    sales_security.canonical_field_v2(v_reason)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CONTRACT_PREPARATION_REVIEW_DECIDE',
    p_project_id,p_submission_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'quote.review',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::text,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'decisionId',
      v_claim.response_payload->>'submissionId',
      v_claim.response_payload->>'preparationId',
      v_claim.response_payload->>'decision',
      v_claim.response_payload->>'reason',
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p."id" = p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'quote.review',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_submission
  FROM public."quotation_contract_preparation_review_submission" AS s
  WHERE s."id" = p_submission_id
    AND s."projectId" = p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      NULL,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_NOT_FOUND',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_NOT_FOUND',NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_contract_preparation_draft" AS d
  WHERE d."id" = v_submission."preparationId"
    AND d."projectId" = p_project_id
    AND d."handoffId" = v_submission."handoffId"
    AND d."confirmationId" = v_submission."confirmationId"
    AND d."publicationId" = v_submission."publicationId"
    AND d."versionId" = v_submission."versionId"
    AND d."requirementId" = v_submission."requirementId"
    AND d."selectionRunId" = v_submission."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,p_submission_id,NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  IF v_submission."submittedById" = v_actor
     OR v_draft."createdById" = v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing_decision
  FROM public."quotation_contract_preparation_review_decision" AS d
  WHERE d."submissionId" = v_submission."id";
  IF v_existing_decision."id" IS NOT NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = v_submission."handoffId"
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      NULL,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_NOT_FOUND',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_NOT_FOUND',NULL::text,
      v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,v_submission."id",
      v_draft."id",NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,v_submission."id",
      v_draft."id",NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_resolution.requirement_id IS DISTINCT FROM v_submission."requirementId"
     OR v_resolution.selection_run_id IS DISTINCT FROM v_submission."selectionRunId"
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_submission."requirementId"
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_submission."selectionRunId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_confirmation
  FROM public."quotation_draft_publication_confirmation" AS c
  WHERE c."id" = v_submission."confirmationId"
    AND c."projectId" = p_project_id
    AND c."handoffId" = v_submission."handoffId"
    AND c."publicationId" = v_submission."publicationId"
    AND c."versionId" = v_submission."versionId"
    AND c."requirementId" = v_submission."requirementId"
    AND c."selectionRunId" = v_submission."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = v_submission."publicationId"
    AND pub."versionId" = v_submission."versionId"
    AND pub."projectId" = p_project_id
    AND pub."handoffId" = v_submission."handoffId"
    AND pub."requirementId" = v_submission."requirementId"
    AND pub."selectionRunId" = v_submission."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_submission."versionId"
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT latest_pub."id" INTO v_latest_publication_id
  FROM public."quotation_draft_publication" AS latest_pub
  WHERE latest_pub."projectId" = p_project_id
    AND latest_pub."handoffId" = v_submission."handoffId"
    AND latest_pub."requirementId" = v_submission."requirementId"
    AND latest_pub."selectionRunId" = v_submission."selectionRunId"
  ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
  LIMIT 1;
  IF v_latest_publication_id IS DISTINCT FROM v_submission."publicationId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
      v_submission."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE',
      NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  v_decision := p_decision::public."QuotationContractPreparationReviewOutcome";
  IF v_decision = 'APPROVED' THEN
    SELECT count(*) INTO v_submission_item_count
    FROM public."quotation_contract_preparation_review_submission_item" AS si
    WHERE si."submissionId" = v_submission."id";
    SELECT count(*) INTO v_current_item_count
    FROM public."quotation_contract_preparation_item" AS item
    WHERE item."preparationId" = v_submission."preparationId";
    SELECT count(*) INTO v_matching_item_count
    FROM public."quotation_contract_preparation_review_submission_item" AS si
    JOIN public."quotation_contract_preparation_item" AS item
      ON item."id" = si."itemId"
     AND item."preparationId" = si."preparationId"
    JOIN LATERAL (
      SELECT f."id", f.status, f."internalNote"
      FROM public."quotation_contract_preparation_item_followup" AS f
      WHERE f."preparationId" = item."preparationId"
        AND f."itemId" = item."id"
      ORDER BY f."createdAt" DESC, f."id" DESC
      LIMIT 1
    ) AS latest ON true
    WHERE si."submissionId" = v_submission."id"
      AND si."latestFollowupId" = latest."id"
      AND si.status = latest.status
      AND si."internalNote" IS NOT DISTINCT FROM latest."internalNote";
    IF v_current_item_count = 0
       OR v_current_item_count <> v_submission_item_count
       OR v_matching_item_count <> v_submission_item_count THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_REVIEW_DECIDE',
        v_submission."id",
        jsonb_build_object(
          'outcome','CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED',
          'submissionItemCount',v_submission_item_count,
          'currentItemCount',v_current_item_count,
          'matchingItemCount',v_matching_item_count,
          'replayed',false
        )
      );
      RETURN QUERY SELECT 'CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED',
        NULL::text,v_submission."id",v_draft."id",NULL::text,NULL::text,
        NULL::timestamptz,false;
      RETURN;
    END IF;
  END IF;

  v_created_at := clock_timestamp();
  INSERT INTO public."quotation_contract_preparation_review_decision" (
    "id","submissionId","projectId","handoffId","preparationId",
    "reviewerUserId","decision","reason","requestKey","operationType",
    "protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_decision_id,v_submission."id",p_project_id,
    v_submission."handoffId",v_submission."preparationId",
    v_actor,v_decision,v_reason,v_request,'CONTRACT_PREPARATION_REVIEW_DECIDE',
    2,
    jsonb_build_object(
      'operation','CONTRACT_PREPARATION_REVIEW_DECIDE',
      'projectId',p_project_id,
      'submissionId',v_submission."id",
      'decision',p_decision,
      'reason',v_reason
    ),
    v_created_at
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'CONTRACT_PREPARATION_REVIEW_DECIDE',
    'QuotationContractPreparationReviewDecision',v_decision_id,
    v_request,v_digest,
    NULL,
    jsonb_build_object(
      'decisionId',v_decision_id,
      'submissionId',v_submission."id",
      'preparationId',v_submission."preparationId",
      'decision',p_decision,
      'reason',v_reason,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_REVIEW_DECIDE',
    v_decision_id,
    jsonb_build_object(
      'outcome','OK',
      'decisionId',v_decision_id,
      'submissionId',v_submission."id",
      'preparationId',v_submission."preparationId",
      'decision',p_decision,
      'reason',v_reason,
      'createdAt',v_created_at,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_decision_id,v_submission."id",
    v_submission."preparationId",p_decision,v_reason,v_created_at,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION
  sales_command.app_list_contract_preparation_reviews_v1(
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
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CONTRACT_PREPARATION_REVIEW_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('CONTRACT_PREPARATION_REVIEW_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CONTRACT_PREPARATION_REVIEW_LIST',
    NULL,'CONTRACT_PREPARATION_REVIEW_LIST',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'submissions',coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'submissionId',s."id",
          'projectId',s."projectId",
          'projectName',p."name",
          'handoffId',s."handoffId",
          'preparationId',s."preparationId",
          'confirmationId',s."confirmationId",
          'publicationId',s."publicationId",
          'versionId',s."versionId",
          'requirementId',s."requirementId",
          'selectionRunId',s."selectionRunId",
          'submittedById',s."submittedById",
          'submittedByName',su.name,
          'quotationVersion',s."quotationVersion",
          'quoteSnapshot',s."quoteSnapshot",
          'checklistSnapshot',s."checklistSnapshot",
          'createdAt',s."createdAt",
          'decision',d.decision::text,
          'decisionReason',d.reason,
          'decidedAt',d."createdAt",
          'reviewerUserId',d."reviewerUserId",
          'reviewerName',ru.name,
          'contextState',CASE
            WHEN h.status = 'CLOSED' THEN 'CLOSED'
            WHEN resolution.outcome = 'CURRENT'
             AND resolution.requirement_id = s."requirementId"
             AND resolution.selection_run_id = s."selectionRunId"
             AND h."boundRequirementId" = s."requirementId"
             AND h."boundSelectionRunId" = s."selectionRunId"
             AND s."publicationId" = (
               SELECT latest_pub."id"
               FROM public."quotation_draft_publication" AS latest_pub
               WHERE latest_pub."projectId" = s."projectId"
                 AND latest_pub."handoffId" = s."handoffId"
                 AND latest_pub."requirementId" = s."requirementId"
                 AND latest_pub."selectionRunId" = s."selectionRunId"
               ORDER BY latest_pub."publishedAt" DESC,
                        latest_pub."id" DESC
               LIMIT 1
             )
             AND EXISTS (
               SELECT 1
               FROM public."quotation_draft_version" AS qv
               WHERE qv."id" = s."versionId"
                 AND qv.status = 'INTERNAL_REVIEW_APPROVED'
             )
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END,
          'checklistState',CASE
            WHEN (
              SELECT count(*)
              FROM public."quotation_contract_preparation_review_submission_item" AS si
              WHERE si."submissionId" = s."id"
            ) = (
              SELECT count(*)
              FROM public."quotation_contract_preparation_item" AS item
              WHERE item."preparationId" = s."preparationId"
            )
            AND NOT EXISTS (
              SELECT 1
              FROM public."quotation_contract_preparation_item" AS item
              LEFT JOIN LATERAL (
                SELECT f."id"
                FROM public."quotation_contract_preparation_item_followup" AS f
                WHERE f."preparationId" = item."preparationId"
                  AND f."itemId" = item."id"
                ORDER BY f."createdAt" DESC, f."id" DESC
                LIMIT 1
              ) AS latest ON true
              LEFT JOIN public."quotation_contract_preparation_review_submission_item" AS si
                ON si."submissionId" = s."id"
               AND si."itemId" = item."id"
               AND si."latestFollowupId" = latest."id"
              WHERE item."preparationId" = s."preparationId"
                AND (latest."id" IS NULL OR si."itemId" IS NULL)
            )
            THEN 'MATCHED'
            ELSE 'CHANGED'
          END,
          'selfReview',(
            s."submittedById" = v_actor
            OR draft."createdById" = v_actor
          )
        )
        ORDER BY (d."id" IS NULL) DESC,
                 s."createdAt" DESC, s."id" DESC
      )
      FROM public."quotation_contract_preparation_review_submission" AS s
      JOIN public."project" AS p
        ON p."id" = s."projectId"
      JOIN public."sales_handoff" AS h
        ON h."id" = s."handoffId"
       AND h."projectId" = s."projectId"
      JOIN public."user" AS su
        ON su."id" = s."submittedById"
      JOIN public."quotation_contract_preparation_draft" AS draft
        ON draft."id" = s."preparationId"
       AND draft."projectId" = s."projectId"
       AND draft."handoffId" = s."handoffId"
      LEFT JOIN public."quotation_contract_preparation_review_decision" AS d
        ON d."submissionId" = s."id"
      LEFT JOIN public."user" AS ru
        ON ru."id" = d."reviewerUserId"
      CROSS JOIN LATERAL
        sales_command.app_resolve_current_completed_selection_v2(
          s."projectId"
        ) AS resolution
      WHERE sales_security.actor_has_permission_v2(
        v_actor,'quote.review',s."projectId"
      )
    ),'[]'::jsonb)
  ) INTO v_payload;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_REVIEW_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'submissions')
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION
  sales_command.app_list_sales_quote_confirmations_v1(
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
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_QUOTE_CONFIRMATION_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_QUOTE_CONFIRMATION_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_QUOTE_CONFIRMATION_LIST',
    NULL,'SALES_QUOTE_CONFIRMATION_LIST',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'confirmations',
    coalesce(jsonb_agg(
      jsonb_build_object(
        'confirmationId',c."id",
        'projectId',p."id",
        'projectName',p."name",
        'handoffId',h."id",
        'publicationId',pub."id",
        'versionId',qv."id",
        'version',qv.version,
        'scope',qv.scope,
        'currency',qv.currency,
        'subtotalAmountMinor',qv."subtotalAmountMinor",
        'taxAmountMinor',qv."taxAmountMinor",
        'totalAmountMinor',qv."totalAmountMinor",
        'selectedConfiguration',CASE
          WHEN qv."selectedProductId" IS NULL THEN NULL
          ELSE jsonb_build_object(
            'productId',qv."selectedProductId",
            'specificationVersion',qv."selectedSpecificationVersion",
            'brand',qv."selectedBrand",
            'modelCode',qv."selectedModelCode",
            'configurationCode',qv."selectedConfigurationCode"
          )
        END,
        'createdAt',c."createdAt",
        'contextState',
          CASE
            WHEN resolution.outcome='CURRENT'
             AND resolution.requirement_id=c."requirementId"
             AND resolution.selection_run_id=c."selectionRunId"
             AND h."boundRequirementId"=c."requirementId"
             AND h."boundSelectionRunId"=c."selectionRunId"
             AND pub."id"=(
               SELECT latest_pub."id"
               FROM public."quotation_draft_publication" AS latest_pub
               WHERE latest_pub."projectId"=pub."projectId"
                 AND latest_pub."handoffId"=pub."handoffId"
                 AND latest_pub."requirementId"=pub."requirementId"
                 AND latest_pub."selectionRunId"=pub."selectionRunId"
               ORDER BY latest_pub."publishedAt" DESC,
                        latest_pub."id" DESC
               LIMIT 1
             )
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END,
        'handoffStatus',h.status::text,
        'canCreateContractPreparation',
          CASE
            WHEN h.status <> 'CLOSED'
             AND draft."id" IS NULL
             AND resolution.outcome='CURRENT'
             AND resolution.requirement_id=c."requirementId"
             AND resolution.selection_run_id=c."selectionRunId"
             AND h."boundRequirementId"=c."requirementId"
             AND h."boundSelectionRunId"=c."selectionRunId"
             AND qv.status='INTERNAL_REVIEW_APPROVED'
             AND pub."id"=(
               SELECT latest_pub."id"
               FROM public."quotation_draft_publication" AS latest_pub
               WHERE latest_pub."projectId"=pub."projectId"
                 AND latest_pub."handoffId"=pub."handoffId"
                 AND latest_pub."requirementId"=pub."requirementId"
                 AND latest_pub."selectionRunId"=pub."selectionRunId"
               ORDER BY latest_pub."publishedAt" DESC,
                        latest_pub."id" DESC
               LIMIT 1
             )
            THEN true
            ELSE false
          END,
        'contractPreparation',CASE
          WHEN draft."id" IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id',draft."id",
            'createdAt',draft."createdAt",
            'quotationVersion',draft."quotationVersion",
            'scope',draft.scope,
            'currency',draft.currency,
            'subtotalAmountMinor',draft."subtotalAmountMinor",
            'taxAmountMinor',draft."taxAmountMinor",
            'totalAmountMinor',draft."totalAmountMinor",
            'selectedConfiguration',CASE
              WHEN draft."selectedProductId" IS NULL THEN NULL
              ELSE jsonb_build_object(
                'productId',draft."selectedProductId",
                'specificationVersion',
                  draft."selectedSpecificationVersion",
                'brand',draft."selectedBrand",
                'modelCode',draft."selectedModelCode",
                'configurationCode',
                  draft."selectedConfigurationCode"
              )
            END,
            'lines',coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                'category',line.category::text,
                'description',line.description,
                'amountMinor',line."amountMinor",
                'sortOrder',line."sortOrder"
              ) ORDER BY line."sortOrder")
              FROM public."quotation_contract_preparation_line" AS line
              WHERE line."preparationId"=draft."id"
            ),'[]'::jsonb),
            'canUpdateProgress',
              CASE
                WHEN h.status <> 'CLOSED'
                 AND resolution.outcome='CURRENT'
                 AND resolution.requirement_id=draft."requirementId"
                 AND resolution.selection_run_id=draft."selectionRunId"
                 AND h."boundRequirementId"=draft."requirementId"
                 AND h."boundSelectionRunId"=draft."selectionRunId"
                 AND qv.status='INTERNAL_REVIEW_APPROVED'
                 AND qv."id"=draft."versionId"
                 AND pub."id"=draft."publicationId"
                 AND pub."id"=(
                   SELECT latest_pub."id"
                   FROM public."quotation_draft_publication" AS latest_pub
                   WHERE latest_pub."projectId"=pub."projectId"
                     AND latest_pub."handoffId"=pub."handoffId"
                     AND latest_pub."requirementId"=pub."requirementId"
                     AND latest_pub."selectionRunId"=pub."selectionRunId"
                   ORDER BY latest_pub."publishedAt" DESC,
                            latest_pub."id" DESC
                   LIMIT 1
                 )
                THEN true
                ELSE false
              END,
            'verifiedCount',progress.verified_count,
            'pendingCount',progress.pending_count,
            'pendingMaterials',progress.items,
            'reviewSubmissions',reviews.submissions
          )
        END
      )
      ORDER BY c."createdAt" DESC,c."id" DESC
    ),'[]'::jsonb)
  )
  INTO v_payload
  FROM public."quotation_draft_publication_confirmation" AS c
  JOIN public."quotation_draft_publication" AS pub
    ON pub."id" = c."publicationId"
   AND pub."versionId" = c."versionId"
   AND pub."projectId" = c."projectId"
   AND pub."handoffId" = c."handoffId"
   AND pub."requirementId" = c."requirementId"
   AND pub."selectionRunId" = c."selectionRunId"
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  JOIN public."project" AS p
    ON p."id" = c."projectId"
  LEFT JOIN public."quotation_contract_preparation_draft" AS draft
    ON draft."confirmationId" = c."id"
   AND draft."projectId" = c."projectId"
   AND draft."handoffId" = c."handoffId"
   AND draft."publicationId" = c."publicationId"
   AND draft."versionId" = c."versionId"
   AND draft."requirementId" = c."requirementId"
   AND draft."selectionRunId" = c."selectionRunId"
  CROSS JOIN LATERAL (
    SELECT
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id',item."id",
            'label',item.label,
            'sortOrder',item."sortOrder",
            'status',coalesce(latest.status::text,'PENDING'),
            'latestFollowupId',latest."id",
            'internalNote',latest."internalNote",
            'updatedAt',latest."createdAt",
            'updatedByName',latest."reviewerName"
          )
          ORDER BY item."sortOrder"
        ),
        '[]'::jsonb
      ) AS items,
      count(*)::integer AS item_count,
      count(*) FILTER (
        WHERE coalesce(latest.status::text,'PENDING')='VERIFIED'
      )::integer AS verified_count,
      count(*) FILTER (
        WHERE coalesce(latest.status::text,'PENDING')='PENDING'
      )::integer AS pending_count
    FROM public."quotation_contract_preparation_item" AS item
    LEFT JOIN LATERAL (
      SELECT
        f."id",
        f."status",
        f."internalNote",
        f."createdAt",
        reviewer.name AS "reviewerName"
      FROM public."quotation_contract_preparation_item_followup" AS f
      JOIN public."user" AS reviewer
        ON reviewer."id" = f."createdById"
      WHERE f."preparationId" = item."preparationId"
        AND f."itemId" = item."id"
      ORDER BY f."createdAt" DESC, f."id" DESC
      LIMIT 1
    ) AS latest ON true
    WHERE item."preparationId" = draft."id"
  ) AS progress
  CROSS JOIN LATERAL
    sales_command.app_resolve_current_completed_selection_v2(p."id")
      AS resolution
  LEFT JOIN LATERAL (
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'submissionId',s."id",
          'projectId',s."projectId",
          'projectName',p."name",
          'handoffId',s."handoffId",
          'preparationId',s."preparationId",
          'confirmationId',s."confirmationId",
          'publicationId',s."publicationId",
          'versionId',s."versionId",
          'requirementId',s."requirementId",
          'selectionRunId',s."selectionRunId",
          'submittedById',s."submittedById",
          'submittedByName',su.name,
          'quotationVersion',s."quotationVersion",
          'quoteSnapshot',s."quoteSnapshot",
          'checklistSnapshot',s."checklistSnapshot",
          'createdAt',s."createdAt",
          'decision',d.decision::text,
          'decisionReason',d.reason,
          'decidedAt',d."createdAt",
          'reviewerUserId',d."reviewerUserId",
          'reviewerName',ru.name,
          'contextState',CASE
            WHEN h.status='CLOSED' THEN 'CLOSED'
            WHEN resolution.outcome='CURRENT'
             AND resolution.requirement_id=s."requirementId"
             AND resolution.selection_run_id=s."selectionRunId"
             AND h."boundRequirementId"=s."requirementId"
             AND h."boundSelectionRunId"=s."selectionRunId"
             AND s."publicationId"=pub."id"
             AND pub."id"=(
               SELECT latest_pub."id"
               FROM public."quotation_draft_publication" AS latest_pub
               WHERE latest_pub."projectId"=pub."projectId"
                 AND latest_pub."handoffId"=pub."handoffId"
                 AND latest_pub."requirementId"=pub."requirementId"
                 AND latest_pub."selectionRunId"=pub."selectionRunId"
               ORDER BY latest_pub."publishedAt" DESC,
                        latest_pub."id" DESC
               LIMIT 1
             )
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END,
          'checklistState',CASE
            WHEN (
              SELECT count(*)
              FROM public."quotation_contract_preparation_review_submission_item" AS si
              WHERE si."submissionId"=s."id"
            ) = progress.item_count
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_array_elements(progress.items) AS elem
              WHERE NOT EXISTS (
                SELECT 1
                FROM public."quotation_contract_preparation_review_submission_item" AS si
                WHERE si."submissionId"=s."id"
                  AND si."itemId"=elem->>'id'
                  AND si."latestFollowupId"=elem->>'latestFollowupId'
              )
            )
            THEN 'MATCHED'
            ELSE 'CHANGED'
          END,
          'selfReview',(
            s."submittedById"=v_actor
            OR draft."createdById"=v_actor
          )
        )
        ORDER BY s."createdAt" DESC, s."id" DESC
      ),
      '[]'::jsonb
    ) AS submissions
    FROM public."quotation_contract_preparation_review_submission" AS s
    JOIN public."user" AS su
      ON su."id" = s."submittedById"
    LEFT JOIN public."quotation_contract_preparation_review_decision" AS d
      ON d."submissionId" = s."id"
    LEFT JOIN public."user" AS ru
      ON ru."id" = d."reviewerUserId"
    WHERE s."preparationId" = draft."id"
  ) AS reviews ON true
  WHERE h."assignedToId" = v_actor
    AND sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p."id"
    );

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_QUOTE_CONFIRMATION_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'confirmations')
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION
  sales_command.app_sales_submit_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text
  ) OWNER TO "elevator_sales_definer";
ALTER FUNCTION
  sales_command.app_sales_decide_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text, text
  ) OWNER TO "elevator_sales_definer";
ALTER FUNCTION
  sales_command.app_list_contract_preparation_reviews_v1(
    jsonb, bytea, text
  ) OWNER TO "elevator_sales_definer";
ALTER FUNCTION
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  ) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."quotation_contract_preparation_review_submission",
  public."quotation_contract_preparation_review_submission_item",
  public."quotation_contract_preparation_review_decision"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT SELECT, INSERT ON TABLE
  public."quotation_contract_preparation_review_submission",
  public."quotation_contract_preparation_review_submission_item",
  public."quotation_contract_preparation_review_decision"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_submit_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_sales_decide_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text, text
  ),
  sales_command.app_list_contract_preparation_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_submit_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_sales_decide_contract_preparation_review_v1(
    jsonb, bytea, text, text, text, text, text
  ),
  sales_command.app_list_contract_preparation_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_sales_submit_contract_preparation_review_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_decide_contract_preparation_review_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'contract preparation review functions are missing'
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
    RAISE EXCEPTION 'Web cannot execute contract preparation review commands'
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
END;
$postcheck$;

COMMIT;
