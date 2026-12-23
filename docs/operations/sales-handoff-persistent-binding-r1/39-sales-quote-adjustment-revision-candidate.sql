-- Apply after migration 20261218110000_quote_adjustment_revision and SQL 38.
-- The revision command is separate from quote save so duplicate clicks cannot
-- create a second revision, while all versioned content remains append-only.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF to_regclass('public."quotation_draft_revision"') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'quotation_draft_version'
         AND column_name = 'revisionId'
     ) THEN
    RAISE EXCEPTION
      'Apply migration 20261218110000_quote_adjustment_revision first'
      USING ERRCODE = '42883';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)',
    'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
    'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)',
    'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",character varying,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION
        'Required quote command is not installed: %', v_signature
        USING ERRCODE = '42883';
    END IF;
  END LOOP;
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
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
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
      'QUOTE_REVISION_CREATE','QUOTE_RESPONSE_CREATE',
      'SURVEY_APPOINTMENT_CREATE','SURVEY_APPOINTMENT_RESPOND',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_CHECKLIST_ADD',
      'SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_create_quote_revision_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_response_id text,
  p_publication_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  revision_id text,
  draft_id text,
  version_id text,
  version integer,
  status text,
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
  v_draft public."quotation_draft"%ROWTYPE;
  v_response public."quotation_draft_publication_response"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_source_version public."quotation_draft_version"%ROWTYPE;
  v_latest public."quotation_draft_version"%ROWTYPE;
  v_latest_revision_version public."quotation_draft_version"%ROWTYPE;
  v_existing_revision public."quotation_draft_revision"%ROWTYPE;
  v_latest_publication_id text;
  v_revision_id text := pg_catalog.gen_random_uuid()::text;
  v_version_id text := pg_catalog.gen_random_uuid()::text;
  v_version integer;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_response_id IS NULL OR p_publication_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_response_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_REVISION_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_response_id),
    sales_security.canonical_field_v2(p_publication_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_REVISION_CREATE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
    FOR SHARE;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::integer,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'revisionId',
      v_claim.response_payload->>'draftId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'status',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p."id" = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',p_handoff_id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',p_handoff_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft" AS d
  WHERE d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id
    AND d."requirementId" = v_resolution.requirement_id
    AND d."selectionRunId" = v_resolution.selection_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_response
  FROM public."quotation_draft_publication_response" AS r
  WHERE r."id" = p_response_id
    AND r."publicationId" = p_publication_id
    AND r."projectId" = p_project_id
    AND r."requirementId" = v_draft."requirementId"
    AND r."selectionRunId" = v_draft."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','RESPONSE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_response."responseType"
       <> 'ADJUSTMENT_REQUESTED'::public."QuotationDraftPublicationResponseType" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_TYPE_INVALID','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_TYPE_INVALID',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = p_publication_id
    AND pub."projectId" = p_project_id
    AND pub."handoffId" = p_handoff_id
    AND pub."requirementId" = v_draft."requirementId"
    AND pub."selectionRunId" = v_draft."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing_revision
  FROM public."quotation_draft_revision" AS revision
  WHERE revision."sourceResponseId" = p_response_id
    AND revision."projectId" = p_project_id
    AND revision."handoffId" = p_handoff_id
    AND revision."draftId" = v_draft."id";
  IF FOUND THEN
    SELECT * INTO v_latest_revision_version
    FROM public."quotation_draft_version" AS qv
    WHERE qv."revisionId" = v_existing_revision."id"
    ORDER BY qv.version DESC
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'quotation revision has no linked version'
        USING ERRCODE = '23514';
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','QUOTE_REVISION_CREATE',
      v_latest_revision_version."id",
      jsonb_build_object(
        'outcome','OK',
        'revisionId',v_existing_revision."id",
        'draftId',v_draft."id",
        'versionId',v_latest_revision_version."id",
        'version',v_latest_revision_version.version,
        'status',v_latest_revision_version.status::text,
        'replayed',true
      )
    );
    RETURN QUERY SELECT 'OK',v_existing_revision."id",v_draft."id",
      v_latest_revision_version."id",v_latest_revision_version.version,
      v_latest_revision_version.status::text,true;
    RETURN;
  END IF;

  SELECT * INTO v_existing_revision
  FROM public."quotation_draft_revision" AS revision
  WHERE revision."sourcePublicationId" = p_publication_id;
  IF FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',
      v_existing_revision."id",
      jsonb_build_object('outcome','QUOTE_REVISION_EXISTS','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_REVISION_EXISTS',v_existing_revision."id",
      v_draft."id",NULL::text,NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_source_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_publication."versionId"
    AND qv."draftId" = v_draft."id";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_source_version.status
       <> 'INTERNAL_REVIEW_APPROVED'::public."QuotationDraftStatus" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',
      v_source_version."id",
      jsonb_build_object('outcome','QUOTE_NOT_APPROVED','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_APPROVED',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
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
  IF v_latest_publication_id IS DISTINCT FROM p_publication_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',
      p_publication_id,
      jsonb_build_object('outcome','QUOTE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."quotation_draft_version" AS qv
  WHERE qv."draftId" = v_draft."id"
  ORDER BY qv.version DESC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND OR v_latest."id" IS DISTINCT FROM v_source_version."id" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',
      v_source_version."id",
      jsonb_build_object('outcome','STALE_VERSION','replayed',false)
    );
    RETURN QUERY SELECT 'STALE_VERSION',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_latest.status
       <> 'INTERNAL_REVIEW_APPROVED'::public."QuotationDraftStatus" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_REVISION_CREATE',
      v_latest."id",
      jsonb_build_object('outcome','QUOTE_NOT_APPROVED','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_APPROVED',NULL::text,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_REVISION_CREATE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'draftId',v_draft."id",
    'sourcePublicationId',p_publication_id,
    'sourceVersionId',v_source_version."id",
    'sourceResponseId',p_response_id
  );

  INSERT INTO public."quotation_draft_revision" (
    "id","projectId","handoffId","draftId","sourcePublicationId",
    "sourceVersionId","sourceResponseId","createdById","requestKey",
    "operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_revision_id,p_project_id,p_handoff_id,v_draft."id",p_publication_id,
    v_source_version."id",p_response_id,v_actor,v_request,
    'QUOTE_REVISION_CREATE',2,v_payload,clock_timestamp()
  );

  v_version := v_latest.version + 1;
  INSERT INTO public."quotation_draft_version" (
    "id","draftId","version","status","scope","currency",
    "subtotalAmountMinor","taxAmountMinor","totalAmountMinor",
    "dataClassification","saveRequestKey","requestPayload",
    "revisionId","createdById","createdAt","submittedAt"
  ) VALUES (
    v_version_id,v_draft."id",v_version,'DRAFT',v_source_version.scope,
    v_source_version.currency,v_source_version."subtotalAmountMinor",
    v_source_version."taxAmountMinor",v_source_version."totalAmountMinor",
    'DEMO_MOCK',v_request,v_payload,v_revision_id,v_actor,
    clock_timestamp(),NULL
  );

  INSERT INTO public."quotation_draft_line" (
    "id","versionId","category","description","amountMinor","sortOrder"
  )
  SELECT
    pg_catalog.gen_random_uuid()::text,
    v_version_id,
    line.category,
    line.description,
    line."amountMinor",
    line."sortOrder"
  FROM public."quotation_draft_line" AS line
  WHERE line."versionId" = v_source_version."id"
  ORDER BY line."sortOrder";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quotation revision source has no lines'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public."quotation_draft"
  SET "updatedAt" = clock_timestamp()
  WHERE "id" = v_draft."id";

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_REVISION_CREATE',
    'QuotationDraftRevision',v_revision_id,v_request,v_digest,
    NULL,
    jsonb_build_object(
      'revisionId',v_revision_id,
      'draftId',v_draft."id",
      'versionId',v_version_id,
      'version',v_version,
      'sourcePublicationId',p_publication_id,
      'sourceVersionId',v_source_version."id",
      'sourceResponseId',p_response_id,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_REVISION_CREATE',v_version_id,
    jsonb_build_object(
      'outcome','OK',
      'revisionId',v_revision_id,
      'draftId',v_draft."id",
      'versionId',v_version_id,
      'version',v_version,
      'status','DRAFT',
      'replayed',false
    )
  );

  RETURN QUERY SELECT 'OK',v_revision_id,v_draft."id",v_version_id,
    v_version,'DRAFT'::text,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_get_quote_draft_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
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
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_draft"%ROWTYPE;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_DRAFT_READ'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_DRAFT_READ',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','CONTEXT_STALE','recordCount',0)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft" AS d
  WHERE d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id
    AND d."requirementId" = v_resolution.requirement_id
    AND d."selectionRunId" = v_resolution.selection_run_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'id',v_draft."id",
    'projectId',v_draft."projectId",
    'projectName',p."name",
    'handoffId',v_handoff."id",
    'requirementId',v_resolution.requirement_id,
    'requirementVersion',br.version,
    'selectionRunId',v_resolution.selection_run_id,
    'selectionStatus',v_resolution.selection_status::text,
    'summary',v_handoff.summary,
    'currentVersion',(
      SELECT jsonb_build_object(
        'id',qv."id",
        'version',qv.version,
        'status',qv.status::text,
        'scope',qv.scope,
        'currency',qv.currency,
        'subtotalAmountMinor',qv."subtotalAmountMinor",
        'taxAmountMinor',qv."taxAmountMinor",
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
        'publication',(
          SELECT jsonb_build_object(
            'id',pub."id",
            'publishedAt',pub."publishedAt",
            'validUntil',pub."validUntil"
          )
          FROM public."quotation_draft_publication" AS pub
          WHERE pub."versionId" = qv."id"
          LIMIT 1
        ),
        'revision',(
          SELECT jsonb_build_object(
            'id',revision."id",
            'sourcePublicationId',revision."sourcePublicationId",
            'sourceVersionId',revision."sourceVersionId",
            'sourceResponseId',revision."sourceResponseId"
          )
          FROM public."quotation_draft_revision" AS revision
          WHERE revision."id" = qv."revisionId"
        ),
        'review',(
          SELECT jsonb_build_object(
            'id',r."id",
            'reviewerUserId',r."reviewerUserId",
            'reviewerName',reviewer."name",
            'decision',r."decision"::text,
            'reason',r."reason",
            'createdAt',r."createdAt"
          )
          FROM public."quotation_draft_review" AS r
          JOIN public."user" AS reviewer
            ON reviewer."id" = r."reviewerUserId"
          WHERE r."versionId" = qv."id"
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
      FROM public."quotation_draft_version" AS qv
      WHERE qv."draftId" = v_draft."id"
      ORDER BY qv.version DESC
      LIMIT 1
    ),
    'versions',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',qv."id",
        'version',qv.version,
        'status',qv.status::text,
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
        'publication',(
          SELECT jsonb_build_object(
            'id',pub."id",
            'publishedAt',pub."publishedAt",
            'validUntil',pub."validUntil"
          )
          FROM public."quotation_draft_publication" AS pub
          WHERE pub."versionId" = qv."id"
          LIMIT 1
        ),
        'revision',(
          SELECT jsonb_build_object(
            'id',revision."id",
            'sourcePublicationId',revision."sourcePublicationId",
            'sourceVersionId',revision."sourceVersionId",
            'sourceResponseId',revision."sourceResponseId"
          )
          FROM public."quotation_draft_revision" AS revision
          WHERE revision."id" = qv."revisionId"
        ),
        'review',(
          SELECT jsonb_build_object(
            'id',r."id",
            'reviewerUserId',r."reviewerUserId",
            'reviewerName',reviewer."name",
            'decision',r."decision"::text,
            'reason',r."reason",
            'createdAt',r."createdAt"
          )
          FROM public."quotation_draft_review" AS r
          JOIN public."user" AS reviewer
            ON reviewer."id" = r."reviewerUserId"
          WHERE r."versionId" = qv."id"
        )
      ) ORDER BY qv.version DESC)
      FROM public."quotation_draft_version" AS qv
      WHERE qv."draftId" = v_draft."id"
    ),'[]'::jsonb)
  )
  INTO v_payload
  FROM public."project" AS p
  JOIN public."building_requirement" AS br
    ON br."id" = v_resolution.requirement_id
   AND br."projectId" = p_project_id
  WHERE p."id" = p_project_id;

  IF v_payload IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_READ',v_draft."id",
    jsonb_build_object('outcome','OK','resultDigest',v_digest,'recordCount',1)
  );
  RETURN QUERY SELECT 'OK',v_payload;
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
          'createdAt',r."createdAt",
          'handlingState',
            CASE WHEN EXISTS (
              SELECT 1
              FROM public."sales_follow_up_note" AS handling
              WHERE handling."quoteResponseId"=r."id"
                AND handling."quotePublicationId"=r."publicationId"
            ) THEN 'HANDLED' ELSE 'PENDING' END,
          'handledAt',(
            SELECT handling."createdAt"
            FROM public."sales_follow_up_note" AS handling
            WHERE handling."quoteResponseId"=r."id"
              AND handling."quotePublicationId"=r."publicationId"
            LIMIT 1
          )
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
    AND qv.status = 'INTERNAL_REVIEW_APPROVED'
  ORDER BY pub."publishedAt" DESC, pub."id" DESC
  LIMIT 1;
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
  v_latest_publication_id text;
  v_response_id text := pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_publication_id IS NULL
     OR p_response_type IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_response_type NOT IN ('INTERESTED','CONTACT_REQUESTED','ADJUSTMENT_REQUESTED') THEN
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

  SELECT latest_pub."id" INTO v_latest_publication_id
  FROM public."quotation_draft_publication" AS latest_pub
  WHERE latest_pub."projectId" = p_project_id
    AND latest_pub."handoffId" = v_publication."handoffId"
    AND latest_pub."requirementId" = v_publication."requirementId"
    AND latest_pub."selectionRunId" = v_publication."selectionRunId"
  ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
  LIMIT 1;
  IF v_latest_publication_id IS DISTINCT FROM p_publication_id THEN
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
             AND h."boundRequirementId"=r."requirementId"
             AND h."boundSelectionRunId"=r."selectionRunId"
             AND pub."id"=(
               SELECT latest_pub."id"
               FROM public."quotation_draft_publication" AS latest_pub
               WHERE latest_pub."projectId"=pub."projectId"
                 AND latest_pub."handoffId"=pub."handoffId"
                 AND latest_pub."requirementId"=pub."requirementId"
                 AND latest_pub."selectionRunId"=pub."selectionRunId"
               ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
               LIMIT 1
             )
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END,
        'handlingState',
          CASE WHEN handling.id IS NULL THEN 'PENDING' ELSE 'HANDLED' END,
        'handlingNoteId',handling.id,
        'handledAt',handling."createdAt"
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
  LEFT JOIN public."sales_follow_up_note" AS handling
    ON handling."quoteResponseId"=r."id"
   AND handling."quotePublicationId"=r."publicationId"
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

CREATE OR REPLACE FUNCTION sales_command.app_append_sales_quote_response_followup_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_response_id text,
  p_publication_id text,
  p_status "public"."SalesHandoffStatus",
  p_contact_status varchar,
  p_note text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  note_id text,
  status_after "public"."SalesHandoffStatus",
  handled_at timestamptz,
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
  v_response public."quotation_draft_publication_response"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_existing public."sales_follow_up_note"%ROWTYPE;
  v_resolution record;
  v_latest_publication_id text;
  v_note_id text := pg_catalog.gen_random_uuid()::text;
  v_handled_at timestamptz;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_response_id IS NULL OR p_publication_id IS NULL
     OR p_status IS NULL OR p_contact_status IS NULL
     OR btrim(p_contact_status)='' OR length(p_contact_status)>80
     OR p_note IS NULL OR btrim(p_note)='' OR length(p_note)>4000
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_response_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_FOLLOW_UP'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_response_id),
    sales_security.canonical_field_v2(p_publication_id),
    sales_security.canonical_field_v2(p_status::text),
    sales_security.canonical_field_v2(p_contact_status),
    sales_security.canonical_field_v2(p_note)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_FOLLOW_UP_NOTE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT n.* INTO v_existing
    FROM public."sales_follow_up_note" AS n
    WHERE n."quoteResponseId"=p_response_id
      AND n."quotePublicationId"=p_publication_id
      AND n."authorUserId"=v_actor;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id"=p_handoff_id
      AND h."projectId"=p_project_id;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
        NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'noteId',
      (v_claim.response_payload->>'statusAfter')::"public"."SalesHandoffStatus",
      (v_claim.response_payload->>'handledAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_response
  FROM public."quotation_draft_publication_response" AS r
  WHERE r."id"=p_response_id
    AND r."publicationId"=p_publication_id
    AND r."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','RESPONSE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_NOT_FOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id"=p_publication_id
    AND pub."projectId"=p_project_id;
  IF NOT FOUND
     OR v_publication."handoffId" IS DISTINCT FROM p_handoff_id
     OR v_publication."requirementId" IS DISTINCT FROM v_response."requirementId"
     OR v_publication."selectionRunId" IS DISTINCT FROM v_response."selectionRunId"
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_response."requirementId"
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_response."selectionRunId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','SALES_QUOTE_RESPONSE_FOLLOW_UP',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'quoteResponseId',p_response_id,
    'quotePublicationId',p_publication_id,
    'responseType',v_response."responseType"::text,
    'status',p_status::text,
    'contactStatus',p_contact_status,
    'note',p_note
  );
  SELECT * INTO v_existing
  FROM public."sales_follow_up_note" AS n
  WHERE n."quoteResponseId"=p_response_id;
  IF FOUND THEN
    IF v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',
        v_existing.id,
        jsonb_build_object(
          'outcome','OK',
          'noteId',v_existing.id,
          'statusAfter',v_existing."statusAfter"::text,
          'handledAt',v_existing."createdAt",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_existing.id,v_existing."statusAfter",
        v_existing."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',
      v_existing.id,
      jsonb_build_object(
        'outcome','RESPONSE_ALREADY_HANDLED',
        'noteId',v_existing.id,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'RESPONSE_ALREADY_HANDLED',v_existing.id,
      v_existing."statusAfter",v_existing."createdAt",false;
    RETURN;
  END IF;

  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,
      'CLOSED'::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_response."requirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_response."selectionRunId" IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT latest_pub."id" INTO v_latest_publication_id
  FROM public."quotation_draft_publication" AS latest_pub
  WHERE latest_pub."projectId"=p_project_id
    AND latest_pub."handoffId"=p_handoff_id
    AND latest_pub."requirementId"=v_response."requirementId"
    AND latest_pub."selectionRunId"=v_response."selectionRunId"
  ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
  LIMIT 1;
  IF v_latest_publication_id IS DISTINCT FROM v_publication."id" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_handled_at := clock_timestamp();
  INSERT INTO public."sales_follow_up_note" (
    id,"handoffId","authorUserId","contactStatus",note,"createdAt",
    "requestKey","operationType","protocolVersion","requestPayload",
    "statusAfter","quoteResponseId","quotePublicationId"
  ) VALUES (
    v_note_id,p_handoff_id,v_actor,p_contact_status,p_note,v_handled_at,
    v_request,'SALES_FOLLOW_UP_NOTE',2,v_payload,p_status,
    p_response_id,p_publication_id
  );

  UPDATE public."sales_handoff"
  SET status=p_status,"updatedAt"=v_handled_at
  WHERE id=p_handoff_id AND "projectId"=p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'locked handoff disappeared' USING ERRCODE='40001';
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_FOLLOW_UP_NOTE',
    'SalesHandoff',p_handoff_id,v_request,v_digest,
    jsonb_build_object('status',v_handoff.status::text),
    jsonb_build_object(
      'noteId',v_note_id,
      'status',p_status::text,
      'quoteResponseId',p_response_id,
      'quotePublicationId',p_publication_id,
      'responseType',v_response."responseType"::text
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',v_note_id,
    jsonb_build_object(
      'outcome','OK',
      'noteId',v_note_id,
      'statusAfter',p_status::text,
      'handledAt',v_handled_at,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_note_id,p_status,v_handled_at,false;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_create_quote_revision_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_get_quote_draft_v1(
  jsonb,bytea,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb,bytea,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_create_customer_quote_response_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_sales_quote_responses_v1(
  jsonb,bytea,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_append_sales_quote_response_followup_v1(
  jsonb,bytea,text,text,text,text,
  "public"."SalesHandoffStatus",varchar,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."quotation_draft_revision"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT, INSERT ON public."quotation_draft_revision"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_create_quote_revision_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb,bytea,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  ),
  sales_command.app_create_customer_quote_response_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb,bytea,text
  ),
  sales_command.app_append_sales_quote_response_followup_v1(
    jsonb,bytea,text,text,text,text,
    "public"."SalesHandoffStatus",varchar,text,text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_create_quote_revision_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb,bytea,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  ),
  sales_command.app_create_customer_quote_response_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb,bytea,text
  ),
  sales_command.app_append_sales_quote_response_followup_v1(
    jsonb,bytea,text,text,text,text,
    "public"."SalesHandoffStatus",varchar,text,text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2','public."quotation_draft_revision"'),
      ('elevator_worker_runtime_v2','public."quotation_draft_revision"'),
      ('elevator_maintenance_runtime_v2','public."quotation_draft_revision"')
    ) AS denied(role_name, table_name)
    WHERE has_table_privilege(denied.role_name, denied.table_name, 'SELECT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'INSERT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'UPDATE')
       OR has_table_privilege(denied.role_name, denied.table_name, 'DELETE')
  ) THEN
    RAISE EXCEPTION 'quote revision table privilege leaked to a runtime role'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'SELECT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'INSERT'
     ) THEN
    RAISE EXCEPTION 'sales definer lacks quote revision table privileges'
      USING ERRCODE = '42501';
  END IF;
  IF has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_revision"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'append-only quote revision table gained UPDATE or DELETE privilege'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote revision command'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_sales_create_quote_revision_v1',
        'app_sales_get_quote_draft_v1',
        'app_get_customer_quote_publication_v1',
        'app_create_customer_quote_response_v1',
        'app_list_sales_quote_responses_v1',
        'app_append_sales_quote_response_followup_v1'
      )
      AND (
        has_function_privilege(
          'elevator_worker_runtime_v2',p.oid,'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2',p.oid,'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION 'quote revision command execute leaked to non-Web runtime'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
