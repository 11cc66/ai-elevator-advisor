-- SalesHandoff V6 quote-draft candidate.
-- Apply only after the verified V6 contract, assignment candidate, and quote
-- schema migration are present in an isolated database.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required quote-command roles are missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.quotation_draft') IS NULL
     OR to_regclass('public.quotation_draft_version') IS NULL
     OR to_regclass('public.quotation_draft_line') IS NULL THEN
    RAISE EXCEPTION 'quote schema migration is missing'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'verified V6 sales command base is missing'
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
      'QUOTE_DRAFT_READ'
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
      'QUOTE_DRAFT_SUBMIT'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_save_quote_draft_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_scope text,
  p_lines jsonb,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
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
  v_latest public."quotation_draft_version"%ROWTYPE;
  v_existing public."quotation_draft_version"%ROWTYPE;
  v_draft_id text := pg_catalog.gen_random_uuid()::text;
  v_version_id text := pg_catalog.gen_random_uuid()::text;
  v_version integer;
  v_subtotal bigint;
  v_tax bigint;
  v_total bigint;
  v_subtotal_int integer;
  v_tax_int integer;
  v_total_int integer;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_scope IS NULL OR btrim(p_scope) = ''
     OR char_length(p_scope) > 4000
     OR p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) <> 4
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_lines) AS line(
      category text,
      description text,
      "amountMinor" integer,
      "sortOrder" integer
    )
    WHERE line.category NOT IN ('EQUIPMENT','INSTALLATION','CIVIL_SHAFT','TAX')
       OR line.description IS NULL OR btrim(line.description) = ''
       OR char_length(line.description) > 500
       OR line."amountMinor" IS NULL
       OR line."amountMinor" < 0 OR line."amountMinor" > 1000000000
       OR line."sortOrder" IS NULL
       OR line."sortOrder" NOT BETWEEN 1 AND 4
  ) IS FALSE THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF (
    SELECT count(DISTINCT line.category)
    FROM jsonb_to_recordset(p_lines) AS line(
      category text,
      description text,
      "amountMinor" integer,
      "sortOrder" integer
    )
  ) <> 4 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT
    coalesce(sum(line."amountMinor")
      FILTER (WHERE line.category <> 'TAX'),0)::bigint,
    coalesce(sum(line."amountMinor")
      FILTER (WHERE line.category = 'TAX'),0)::bigint
  INTO v_subtotal, v_tax
  FROM jsonb_to_recordset(p_lines) AS line(
    category text,
    description text,
    "amountMinor" integer,
    "sortOrder" integer
  );
  v_total := v_subtotal + v_tax;
  IF v_subtotal > 2000000000 OR v_tax > 1000000000
     OR v_total > 2000000000 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  v_subtotal_int := v_subtotal::integer;
  v_tax_int := v_tax::integer;
  v_total_int := v_total::integer;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_DRAFT_SAVE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_scope),
    sales_security.canonical_json_v3(p_lines)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_DRAFT_SAVE',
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
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::integer,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'draftId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'status',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p."id" = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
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
    INSERT INTO public."quotation_draft" (
      "id","projectId","handoffId","requirementId",
      "requirementProjectId","selectionRunId","selectionRunProjectId",
      "selectionRunRequirementId","createdById","createdAt","updatedAt"
    ) VALUES (
      v_draft_id,p_project_id,p_handoff_id,v_resolution.requirement_id,
      p_project_id,v_resolution.selection_run_id,p_project_id,
      v_resolution.requirement_id,v_actor,clock_timestamp(),clock_timestamp()
    )
    RETURNING * INTO v_draft;
  END IF;

  SELECT * INTO v_existing
  FROM public."quotation_draft_version" AS qv
  WHERE qv."createdById" = v_actor
    AND qv."saveRequestKey" = v_request
  FOR UPDATE;
  IF FOUND THEN
    v_payload := jsonb_build_object(
      'operation','QUOTE_DRAFT_SAVE',
      'projectId',p_project_id,
      'handoffId',p_handoff_id,
      'scope',p_scope,
      'lines',p_lines
    );
    IF v_existing."draftId" = v_draft."id"
       AND v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SAVE',v_existing."id",
        jsonb_build_object('outcome','OK','draftId',v_draft."id",
          'versionId',v_existing."id",'version',v_existing.version,
          'status',v_existing.status::text,'replayed',true)
      );
      RETURN QUERY SELECT 'OK',v_draft."id",v_existing."id",
        v_existing.version,v_existing.status::text,true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',v_existing."id",
      jsonb_build_object('outcome','IDEMPOTENCY_KEY_REUSED','replayed',false)
    );
    RETURN QUERY SELECT 'IDEMPOTENCY_KEY_REUSED',v_draft."id",NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."quotation_draft_version" AS qv
  WHERE qv."draftId" = v_draft."id"
  ORDER BY qv.version DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND AND v_latest.status = 'INTERNAL_REVIEW_PENDING' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',v_latest."id",
      jsonb_build_object('outcome','ALREADY_SUBMITTED','replayed',false)
    );
    RETURN QUERY SELECT 'ALREADY_SUBMITTED',v_draft."id",v_latest."id",
      v_latest.version,v_latest.status::text,false;
    RETURN;
  END IF;
  IF FOUND THEN
    UPDATE public."quotation_draft_version" AS superseded
    SET "status" = 'SUPERSEDED'
    WHERE superseded."id" = v_latest."id"
      AND superseded."status" = 'DRAFT';
    v_version := v_latest.version + 1;
  ELSE
    v_version := 1;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_DRAFT_SAVE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'scope',p_scope,
    'lines',p_lines
  );
  INSERT INTO public."quotation_draft_version" (
    "id","draftId","version","status","scope","currency",
    "subtotalAmountMinor","taxAmountMinor","totalAmountMinor",
    "dataClassification","saveRequestKey","requestPayload",
    "createdById","createdAt","submittedAt"
  ) VALUES (
    v_version_id,v_draft."id",v_version,'DRAFT',p_scope,'CNY',
    v_subtotal_int,v_tax_int,v_total_int,'DEMO_MOCK',v_request,v_payload,
    v_actor,clock_timestamp(),NULL
  );

  INSERT INTO public."quotation_draft_line" (
    "id","versionId","category","description","amountMinor","sortOrder"
  )
  SELECT
    pg_catalog.gen_random_uuid()::text,
    v_version_id,
    line.category::public."QuotationDraftLineCategory",
    btrim(line.description),
    line."amountMinor",
    line."sortOrder"
  FROM jsonb_to_recordset(p_lines) AS line(
    category text,
    description text,
    "amountMinor" integer,
    "sortOrder" integer
  );

  UPDATE public."quotation_draft"
  SET "updatedAt" = clock_timestamp()
  WHERE "id" = v_draft."id";

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_DRAFT_SAVE',
    'QuotationDraftVersion',v_version_id,v_request,v_digest,NULL,
    jsonb_build_object(
      'draftId',v_draft."id",
      'version',v_version,
      'status','DRAFT',
      'subtotalAmountMinor',v_subtotal_int,
      'taxAmountMinor',v_tax_int,
      'totalAmountMinor',v_total_int,
      'dataClassification','DEMO_MOCK'
    ),NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SAVE',v_version_id,
    jsonb_build_object('outcome','OK','draftId',v_draft."id",
      'versionId',v_version_id,'version',v_version,
      'status','DRAFT','replayed',false)
  );

  RETURN QUERY SELECT 'OK',v_draft."id",v_version_id,
    v_version,'DRAFT'::text,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_submit_quote_draft_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_version_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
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
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_draft"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_latest public."quotation_draft_version"%ROWTYPE;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_version_id IS NULL OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_DRAFT_SUBMIT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_version_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_DRAFT_SUBMIT',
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
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::integer,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'draftId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'status',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p."id" = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',p_handoff_id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',p_handoff_id,
      jsonb_build_object('outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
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
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = p_version_id AND qv."draftId" = v_draft."id"
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_version.status = 'INTERNAL_REVIEW_PENDING' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SUBMIT',v_version."id",
      jsonb_build_object('outcome','OK','draftId',v_draft."id",
        'versionId',v_version."id",'version',v_version.version,
        'status','INTERNAL_REVIEW_PENDING','replayed',true)
    );
    RETURN QUERY SELECT 'OK',v_draft."id",v_version."id",
      v_version.version,'INTERNAL_REVIEW_PENDING'::text,true;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."quotation_draft_version" AS qv
  WHERE qv."draftId" = v_draft."id"
  ORDER BY qv.version DESC
  LIMIT 1
  FOR UPDATE;
  IF v_version.status <> 'DRAFT' OR v_latest."id" IS DISTINCT FROM v_version."id" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SUBMIT',v_version."id",
      jsonb_build_object('outcome','STALE_VERSION','replayed',false)
    );
    RETURN QUERY SELECT 'STALE_VERSION',v_draft."id",v_version."id",
      v_version.version,v_version.status::text,false;
    RETURN;
  END IF;

  UPDATE public."quotation_draft_version" AS submitted
  SET "status" = 'INTERNAL_REVIEW_PENDING',
      "submittedAt" = clock_timestamp()
  WHERE submitted."id" = v_version."id";

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_DRAFT_SUBMIT',
    'QuotationDraftVersion',v_version."id",p_claim->>'requestId',v_digest,
    jsonb_build_object('status','DRAFT'),
    jsonb_build_object('status','INTERNAL_REVIEW_PENDING',
      'version',v_version.version,'dataClassification','DEMO_MOCK'),NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SUBMIT',v_version."id",
    jsonb_build_object('outcome','OK','draftId',v_draft."id",
      'versionId',v_version."id",'version',v_version.version,
      'status','INTERNAL_REVIEW_PENDING','replayed',false)
  );

  RETURN QUERY SELECT 'OK',v_draft."id",v_version."id",
    v_version.version,'INTERNAL_REVIEW_PENDING'::text,false;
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
        'submittedAt',qv."submittedAt"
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

ALTER FUNCTION sales_command.app_sales_save_quote_draft_v1(
  jsonb, bytea, text, text, text, jsonb, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_submit_quote_draft_v1(
  jsonb, bytea, text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_get_quote_draft_v1(
  jsonb, bytea, text, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."quotation_draft",
  public."quotation_draft_version",
  public."quotation_draft_line"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT SELECT, INSERT ON
  public."quotation_draft",
  public."quotation_draft_version",
  public."quotation_draft_line"
TO "elevator_sales_definer";
GRANT UPDATE ("updatedAt") ON public."quotation_draft"
TO "elevator_sales_definer";
GRANT UPDATE (status, "submittedAt") ON public."quotation_draft_version"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text
  ),
  sales_command.app_sales_submit_quote_draft_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text
  ),
  sales_command.app_sales_submit_quote_draft_v1(
    jsonb, bytea, text, text, text, text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (
      VALUES
        ('elevator_web_runtime_v2','public."quotation_draft"'),
        ('elevator_web_runtime_v2','public."quotation_draft_version"'),
        ('elevator_web_runtime_v2','public."quotation_draft_line"'),
        ('elevator_worker_runtime_v2','public."quotation_draft"'),
        ('elevator_worker_runtime_v2','public."quotation_draft_version"'),
        ('elevator_worker_runtime_v2','public."quotation_draft_line"'),
        ('elevator_maintenance_runtime_v2','public."quotation_draft"'),
        ('elevator_maintenance_runtime_v2','public."quotation_draft_version"'),
        ('elevator_maintenance_runtime_v2','public."quotation_draft_line"')
    ) AS denied(role_name, table_name)
    WHERE has_table_privilege(denied.role_name, denied.table_name, 'SELECT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'INSERT')
       OR has_table_privilege(denied.role_name, denied.table_name, 'UPDATE')
       OR has_table_privilege(denied.role_name, denied.table_name, 'DELETE')
  ) THEN
    RAISE EXCEPTION 'quote table privilege leaked to a runtime role'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_sales_save_quote_draft_v1',
        'app_sales_submit_quote_draft_v1',
        'app_sales_get_quote_draft_v1'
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
    RAISE EXCEPTION 'quote command execute leaked to non-Web runtime'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
