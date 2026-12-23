-- Apply after migration 20261223100000_contract_preparation_item_followup
-- and SQL 52. Adds an append-only per-item follow-up command and exposes
-- per-item progress to the responsible salesperson's confirmation read.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass(
       'public."quotation_contract_preparation_item_followup"'
     ) IS NULL
     OR to_regtype(
       'public."QuotationContractPreparationItemFollowupStatus"'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Apply migration 20261223100000_contract_preparation_item_followup first'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_create_contract_preparation_draft_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install contract preparation commands through SQL 52 first'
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
      'QUOTE_RESPONSE_CREATE',
      'SURVEY_APPOINTMENT_CREATE','SURVEY_APPOINTMENT_RESPOND',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_CHECKLIST_ADD',
      'SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
    )
  );

DROP FUNCTION IF EXISTS
  sales_command.app_sales_record_contract_preparation_item_followup_v1(
    jsonb, bytea, text, text, text, text, text, text, text
  );

CREATE OR REPLACE FUNCTION
  sales_command.app_sales_record_contract_preparation_item_followup_v1(
    p_claim jsonb,
    p_signature bytea,
    p_project_id text,
    p_handoff_id text,
    p_preparation_id text,
    p_item_id text,
    p_expected_latest_followup_id text,
    p_status text,
    p_internal_note text,
    p_payload_canonical text
  )
RETURNS TABLE (
  outcome text,
  followup_id text,
  preparation_id text,
  item_id text,
  status text,
  internal_note text,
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
  v_internal_note text := nullif(btrim(p_internal_note), '');
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_contract_preparation_draft"%ROWTYPE;
  v_confirmation public."quotation_draft_publication_confirmation"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_item public."quotation_contract_preparation_item"%ROWTYPE;
  v_current public."quotation_contract_preparation_item_followup"%ROWTYPE;
  v_latest_publication_id text;
  v_followup_id text := pg_catalog.gen_random_uuid()::text;
  v_created_at timestamptz;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_preparation_id IS NULL OR p_item_id IS NULL
     OR p_status IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_preparation_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_item_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR (
       p_expected_latest_followup_id IS NOT NULL
       AND p_expected_latest_followup_id !~ '^[A-Za-z0-9_-]{1,128}$'
     )
     OR p_status NOT IN ('PENDING','VERIFIED') THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF p_internal_note IS NOT NULL
     AND (
       char_length(p_internal_note) > 4000
       OR v_internal_note IS NULL
     ) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2(
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP'
    ),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_preparation_id),
    sales_security.canonical_field_v2(p_item_id),
    sales_security.canonical_field_v2(p_status),
    sales_security.canonical_field_v2('expectedLatestFollowupId'),
    sales_security.canonical_field_v2(p_expected_latest_followup_id)
  );
  IF v_internal_note IS NOT NULL THEN
    v_canonical := concat_ws('|',
      v_canonical,
      sales_security.canonical_field_v2('internalNote'),
      sales_security.canonical_field_v2(v_internal_note)
    );
  END IF;
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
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
        NULL::text,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'followupId',
      v_claim.response_payload->>'preparationId',
      v_claim.response_payload->>'itemId',
      v_claim.response_payload->>'status',
      v_claim.response_payload->>'internalNote',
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
  IF NOT FOUND
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',p_handoff_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_contract_preparation_draft" AS d
  WHERE d."id" = p_preparation_id
    AND d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',NULL,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_NOT_FOUND','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_NOT_FOUND',NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_draft."requirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_draft."selectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_draft."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_PROGRESS_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_PROGRESS_STALE',NULL::text,
      v_draft."id",NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_draft."confirmationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_PROGRESS_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_PROGRESS_STALE',NULL::text,
      v_draft."id",NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_draft."publicationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_PROGRESS_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_PROGRESS_STALE',NULL::text,
      v_draft."id",NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_draft."versionId"
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_draft."versionId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_PROGRESS_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_PROGRESS_STALE',NULL::text,
      v_draft."id",NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_draft."publicationId",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_PROGRESS_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_PROGRESS_STALE',NULL::text,
      v_draft."id",NULL::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_item
  FROM public."quotation_contract_preparation_item" AS item
  WHERE item."id" = p_item_id
    AND item."preparationId" = v_draft."id";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',NULL,
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_ITEM_NOT_FOUND','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_ITEM_NOT_FOUND',NULL::text,
      v_draft."id",p_item_id,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_current
  FROM public."quotation_contract_preparation_item_followup" AS f
  WHERE f."preparationId" = v_draft."id"
    AND f."itemId" = v_item."id"
  ORDER BY f."createdAt" DESC, f."id" DESC
  LIMIT 1;
  IF v_current."id" IS DISTINCT FROM p_expected_latest_followup_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_item."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_ITEM_CONFLICT',
        'expectedLatestFollowupId',p_expected_latest_followup_id,
        'actualLatestFollowupId',v_current."id",
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_ITEM_CONFLICT',NULL::text,
      v_draft."id",v_item."id",NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_current."id" IS NOT NULL
     AND v_current."status"::text = p_status
     AND v_current."internalNote" IS NOT DISTINCT FROM v_internal_note THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_current."id",
      jsonb_build_object(
        'outcome','OK',
        'followupId',v_current."id",
        'preparationId',v_draft."id",
        'itemId',v_item."id",
        'status',v_current."status"::text,
        'internalNote',v_current."internalNote",
        'createdAt',v_current."createdAt",
        'replayed',true
      )
    );
    RETURN QUERY SELECT 'OK',v_current."id",v_draft."id",
      v_item."id",v_current."status"::text,v_current."internalNote"::text,
      v_current."createdAt",true;
    RETURN;
  END IF;

  v_created_at := clock_timestamp();
  v_payload := jsonb_build_object(
    'operation','CONTRACT_PREPARATION_ITEM_FOLLOWUP',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'preparationId',v_draft."id",
    'itemId',v_item."id",
    'status',p_status
  );
  IF v_internal_note IS NOT NULL THEN
    v_payload := v_payload
      || jsonb_build_object('internalNote',v_internal_note);
  END IF;
  INSERT INTO public."quotation_contract_preparation_item_followup" (
    "id","preparationId","itemId","status","internalNote",
    "createdById","requestKey","operationType","protocolVersion",
    "requestPayload","createdAt"
  ) VALUES (
    v_followup_id,v_draft."id",v_item."id",
    p_status::public."QuotationContractPreparationItemFollowupStatus",
    v_internal_note,v_actor,v_request,
    'CONTRACT_PREPARATION_ITEM_FOLLOWUP',2,v_payload,v_created_at
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
    'QuotationContractPreparationItemFollowup',v_followup_id,
    v_request,v_digest,
    NULL,
    jsonb_build_object(
      'followupId',v_followup_id,
      'preparationId',v_draft."id",
      'itemId',v_item."id",
      'status',p_status,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED',
    'CONTRACT_PREPARATION_ITEM_FOLLOWUP',v_followup_id,
    jsonb_build_object(
      'outcome','OK',
      'followupId',v_followup_id,
      'preparationId',v_draft."id",
      'itemId',v_item."id",
      'status',p_status,
      'internalNote',v_internal_note,
      'createdAt',v_created_at,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_followup_id,v_draft."id",
    v_item."id",p_status,v_internal_note,v_created_at,false;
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
            'pendingMaterials',progress.items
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
  sales_command.app_sales_record_contract_preparation_item_followup_v1(
    jsonb, bytea, text, text, text, text, text, text, text, text
  ) OWNER TO "elevator_sales_definer";
ALTER FUNCTION
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  ) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."quotation_contract_preparation_item_followup"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT SELECT, INSERT ON TABLE
  public."quotation_contract_preparation_item_followup"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_record_contract_preparation_item_followup_v1(
    jsonb, bytea, text, text, text, text, text, text, text, text
  ),
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_record_contract_preparation_item_followup_v1(
    jsonb, bytea, text, text, text, text, text, text, text, text
  ),
  sales_command.app_list_sales_quote_confirmations_v1(
    jsonb, bytea, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_sales_record_contract_preparation_item_followup_v1(jsonb,bytea,text,text,text,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy contract preparation follow-up command overload still exists'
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
      'contract preparation follow-up command owner or ACL drifted'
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
      'Web cannot execute contract preparation follow-up commands'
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
      'contract preparation follow-up table privilege leaked to runtime role'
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
      'contract preparation follow-up table definer privilege drifted'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
