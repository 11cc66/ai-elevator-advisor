-- Apply after migration 20261218100000_quote_adjustment_response.
-- Replace only the existing write command and preserve its owner and grants.
BEGIN;

DO $guard$
BEGIN
  IF pg_catalog.to_regprocedure(
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
  ) IS NULL THEN
    RAISE EXCEPTION 'Install the existing quote response commands before enabling adjustment requests';
  END IF;
END;
$guard$;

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

COMMIT;
