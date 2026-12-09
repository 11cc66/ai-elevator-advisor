-- Customer quote response candidate.
-- Apply after migration 20261201160000_customer_quote_response and SQL 18.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required quote response roles are missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.quotation_draft_publication_response') IS NULL
     OR to_regclass('public.quotation_draft_publication') IS NULL THEN
    RAISE EXCEPTION 'quote response schema migration is missing'
      USING ERRCODE = '42P01';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege(
         'elevator_web_runtime_v2',
         to_regprocedure(v_signature),
         'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'publication command is missing or not executable: %',
        v_signature USING ERRCODE = '42501';
    END IF;
  END LOOP;
END;
$precheck$;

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
          'SALES_QUOTE_RESPONSE_LIST'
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

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT actor_claim_consumption_operation_check;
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
      'DOMAIN_AUDIT_APPEND_GLOBAL',
      'QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT',
      'QUOTE_DRAFT_READ',
      'QUOTE_REVIEW',
      'QUOTE_REVIEW_LIST',
      'QUOTE_PUBLISH',
      'CUSTOMER_QUOTE_READ',
      'QUOTE_RESPONSE_CREATE',
      'SALES_QUOTE_RESPONSE_LIST'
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
        'SALES_QUOTE_RESPONSE_LIST'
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
      'REQUIREMENT_PATCH',
      'REQUIREMENT_CONFIRM',
      'ADVISOR_START',
      'ADVISOR_TURN',
      'SELECTION_CREATE',
      'SELECTION_STATUS_UPDATE',
      'SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE',
      'SALES_ASSIGN',
      'QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT',
      'QUOTE_REVIEW',
      'QUOTE_PUBLISH',
      'QUOTE_RESPONSE_CREATE'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_create_customer_quote_response_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_publication_id text,
  p_response_type text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  response_id text,
  publication_id text,
  version integer,
  response_type text,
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
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_existing public."quotation_draft_publication_response"%ROWTYPE;
  v_resolution record;
  v_response_id text := pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_publication_id IS NULL
     OR p_response_type IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_response_type NOT IN ('INTERESTED','CONTACT_REQUESTED') THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_RESPONSE_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_publication_id),
    sales_security.canonical_field_v2(p_response_type)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_RESPONSE_CREATE',
    p_project_id,p_publication_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT r.*
    INTO v_existing
    FROM public."quotation_draft_publication_response" AS r
    WHERE r."customerUserId" = v_actor
      AND r."publicationId" = p_publication_id
      AND r."projectId" = p_project_id
      AND r."responseType" = p_response_type::public."QuotationDraftPublicationResponseType";
    IF NOT FOUND
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'project.read',p_project_id
       )
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'quote.respond',p_project_id
       ) THEN
      RETURN QUERY SELECT 'QUOTE_RESPONSE_FORBIDDEN',NULL::text,NULL::text,
        NULL::integer,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'responseId',
      v_claim.response_payload->>'publicationId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'responseType',
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p."id" = p_project_id
  FOR UPDATE;
  IF NOT FOUND
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'project.read',p_project_id
     )
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'quote.respond',p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_RESPONSE_FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_RESPONSE_FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = p_publication_id
    AND pub."projectId" = p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_PUBLICATION_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_PUBLICATION_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = v_publication."handoffId"
    AND h."projectId" = p_project_id;
  IF NOT FOUND OR v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_publication."requirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_publication."selectionRunId" IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object(
        'outcome','QUOTE_CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_publication."validUntil" <= clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_EXPIRED','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_EXPIRED',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_publication."versionId"
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing
  FROM public."quotation_draft_publication_response" AS r
  WHERE r."publicationId" = p_publication_id
    AND r."customerUserId" = v_actor;
  IF FOUND THEN
    IF v_existing."responseType" = p_response_type::public."QuotationDraftPublicationResponseType" THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','QUOTE_RESPONSE_CREATE',
        v_existing."id",
        jsonb_build_object(
          'outcome','OK',
          'responseId',v_existing."id",
          'publicationId',p_publication_id,
          'version',v_version.version,
          'responseType',v_existing."responseType",
          'createdAt',v_existing."createdAt",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_existing."id",p_publication_id,
        v_version.version,v_existing."responseType"::text,
        v_existing."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',
      v_existing."id",
      jsonb_build_object('outcome','RESPONSE_ALREADY_RECORDED','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_ALREADY_RECORDED',v_existing."id",
      p_publication_id,v_version.version,v_existing."responseType"::text,
      v_existing."createdAt",false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_RESPONSE_CREATE',
    'projectId',p_project_id,
    'publicationId',p_publication_id,
    'responseType',p_response_type
  );
  INSERT INTO public."quotation_draft_publication_response" (
    "id","publicationId","projectId","requirementId",
    "selectionRunId","customerUserId","responseType","requestKey",
    "operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_response_id,p_publication_id,p_project_id,v_publication."requirementId",
    v_publication."selectionRunId",v_actor,p_response_type::public."QuotationDraftPublicationResponseType",
    v_request,'QUOTE_RESPONSE_CREATE',2,v_payload,clock_timestamp()
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_RESPONSE_CREATE',
    'QuotationDraftPublicationResponse',v_response_id,v_request,v_digest,
    NULL,
    jsonb_build_object(
      'publicationId',p_publication_id,
      'versionId',v_publication."versionId",
      'version',v_version.version,
      'responseType',p_response_type,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_RESPONSE_CREATE',v_response_id,
    jsonb_build_object(
      'outcome','OK',
      'responseId',v_response_id,
      'publicationId',p_publication_id,
      'version',v_version.version,
      'responseType',p_response_type,
      'createdAt',
        (SELECT r."createdAt"
         FROM public."quotation_draft_publication_response" AS r
         WHERE r."id" = v_response_id),
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_response_id,p_publication_id,
    v_version.version,p_response_type,
    (SELECT r."createdAt"
     FROM public."quotation_draft_publication_response" AS r
     WHERE r."id" = v_response_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_customer_quote_publication_v1(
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
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_READ'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('CURRENT')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CUSTOMER_QUOTE_READ',
    p_project_id,'CURRENT',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'project.read',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT' THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'projectId',p_project_id,
    'publication',jsonb_build_object(
      'publicationId',pub."id",
      'version',qv.version,
      'scope',qv.scope,
      'currency',qv.currency,
      'subtotalAmountMinor',qv."subtotalAmountMinor",
      'taxAmountMinor',qv."taxAmountMinor",
      'totalAmountMinor',qv."totalAmountMinor",
      'dataClassification',qv."dataClassification"::text,
      'validUntil',pub."validUntil",
      'publishedAt',pub."publishedAt",
      'response',(
        SELECT jsonb_build_object(
          'id',r."id",
          'publicationId',r."publicationId",
          'responseType',r."responseType"::text,
          'createdAt',r."createdAt"
        )
        FROM public."quotation_draft_publication_response" AS r
        WHERE r."publicationId" = pub."id"
          AND r."customerUserId" = v_actor
        LIMIT 1
      ),
      'lines',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'category',l.category::text,
          'description',l.description,
          'amountMinor',l."amountMinor",
          'sortOrder',l."sortOrder"
        ) ORDER BY l."sortOrder")
        FROM public."quotation_draft_line" AS l
        WHERE l."versionId" = qv."id"
      ),'[]'::jsonb)
    )
  )
  INTO v_payload
  FROM public."quotation_draft_publication" AS pub
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  WHERE pub."projectId" = p_project_id
    AND pub."requirementId" = v_resolution.requirement_id
    AND pub."selectionRunId" = v_resolution.selection_run_id
    AND h."boundRequirementId" = v_resolution.requirement_id
    AND h."boundSelectionRunId" = v_resolution.selection_run_id
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF v_payload IS NULL THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',
    v_payload->'publication'->>'publicationId',
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',1
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_sales_quote_responses_v1(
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
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_QUOTE_RESPONSE_LIST',
    NULL,'SALES_QUOTE_RESPONSE_LIST',p_payload_canonical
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
    'responses',
    coalesce(jsonb_agg(
      jsonb_build_object(
        'responseId',r."id",
        'projectId',p."id",
        'projectName',p."name",
        'handoffId',h."id",
        'publicationId',pub."id",
        'versionId',qv."id",
        'version',qv.version,
        'responseType',r."responseType"::text,
        'createdAt',r."createdAt",
        'contextState',
          CASE
            WHEN resolution.outcome='CURRENT'
             AND resolution.requirement_id=r."requirementId"
             AND resolution.selection_run_id=r."selectionRunId"
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END
      )
      ORDER BY r."createdAt" DESC,r."id" DESC
    ),'[]'::jsonb)
  )
  INTO v_payload
  FROM public."quotation_draft_publication_response" AS r
  JOIN public."quotation_draft_publication" AS pub
    ON pub."id" = r."publicationId"
   AND pub."projectId" = r."projectId"
   AND pub."requirementId" = r."requirementId"
   AND pub."selectionRunId" = r."selectionRunId"
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  JOIN public."project" AS p
    ON p."id" = r."projectId"
  CROSS JOIN LATERAL
    sales_command.app_resolve_current_completed_selection_v2(p."id") AS resolution
  WHERE h."assignedToId" = v_actor
    AND sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p."id"
    );

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_QUOTE_RESPONSE_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'responses')
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_create_customer_quote_response_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb,bytea,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_sales_quote_responses_v1(
  jsonb,bytea,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."quotation_draft_publication_response"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT, INSERT ON public."quotation_draft_publication_response"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_create_customer_quote_response_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb,bytea,text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_create_customer_quote_response_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb,bytea,text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"','SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"','INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"','UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication_response"','DELETE'
     ) THEN
    RAISE EXCEPTION 'Web has direct quote response table privilege'
      USING ERRCODE = '42501';
  END IF;
  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute quote response commands'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
