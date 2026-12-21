-- Apply after migration 20261222110000_quote_response_adjustment_note and SQL 44.
-- Adds an optional customer adjustment note while preserving legacy request
-- canonicalization, receipts, table privileges, and append-only behavior.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_publication_response'
      AND column_name = 'adjustmentNote'
      AND data_type = 'character varying'
      AND character_maximum_length = 300
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION
      'Apply migration 20261222110000_quote_response_adjustment_note first'
      USING ERRCODE = '42703';
  END IF;

  IF to_regprocedure(
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     AND to_regprocedure(
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install quote response commands 38 through 44 before quote adjustment notes'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

DROP FUNCTION IF EXISTS
  sales_command.app_create_customer_quote_response_v1(
    jsonb, bytea, text, text, text, text
  );
DROP FUNCTION IF EXISTS
  sales_command.app_create_customer_quote_response_v1(
    jsonb, bytea, text, text, text, text, text
  );

CREATE OR REPLACE FUNCTION sales_command.app_create_customer_quote_response_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_publication_id text,
  p_response_type text,
  p_payload_canonical text,
  p_adjustment_note text
)
RETURNS TABLE (
  outcome text,
  response_id text,
  publication_id text,
  version integer,
  response_type text,
  adjustment_note text,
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
     OR p_response_type NOT IN (
       'INTERESTED','CONTACT_REQUESTED','ADJUSTMENT_REQUESTED'
     ) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF p_adjustment_note IS NOT NULL
     AND (
       p_response_type <> 'ADJUSTMENT_REQUESTED'
       OR char_length(p_adjustment_note) = 0
       OR char_length(p_adjustment_note) > 300
       OR p_adjustment_note !~ '[^[:space:]]'
     ) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  IF p_adjustment_note IS NULL THEN
    v_canonical := concat_ws('|',
      sales_security.canonical_field_v2('QUOTE_RESPONSE_CREATE'),
      sales_security.canonical_field_v2(p_project_id),
      sales_security.canonical_field_v2(p_publication_id),
      sales_security.canonical_field_v2(p_response_type)
    );
  ELSE
    v_canonical := concat_ws('|',
      sales_security.canonical_field_v2('QUOTE_RESPONSE_CREATE'),
      sales_security.canonical_field_v2(p_project_id),
      sales_security.canonical_field_v2(p_publication_id),
      sales_security.canonical_field_v2(p_response_type),
      sales_security.canonical_field_v2(p_adjustment_note)
    );
  END IF;
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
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
        NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'responseId',
      v_claim.response_payload->>'publicationId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'responseType',
      v_existing."adjustmentNote"::text,
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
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
      jsonb_build_object(
        'outcome','QUOTE_RESPONSE_FORBIDDEN','replayed',false
      )
    );
    RETURN QUERY SELECT 'QUOTE_RESPONSE_FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = p_publication_id
    AND pub."projectId" = p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object(
        'outcome','QUOTE_PUBLICATION_NOT_FOUND','replayed',false
      )
    );
    RETURN QUERY SELECT 'QUOTE_PUBLICATION_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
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
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_publication."requirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_publication."selectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object(
        'outcome','QUOTE_CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'QUOTE_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_publication."validUntil" <= clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_EXPIRED','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_EXPIRED',NULL::text,NULL::text,
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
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
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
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
      NULL::integer,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing
  FROM public."quotation_draft_publication_response" AS r
  WHERE r."publicationId" = p_publication_id
    AND r."customerUserId" = v_actor;
  IF FOUND THEN
    IF v_existing."responseType" =
       p_response_type::public."QuotationDraftPublicationResponseType"
       AND v_existing."adjustmentNote" IS NOT DISTINCT FROM p_adjustment_note
    THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','QUOTE_RESPONSE_CREATE',
        v_existing."id",
        jsonb_build_object(
          'outcome','OK',
          'responseId',v_existing."id",
          'publicationId',p_publication_id,
          'version',v_version.version,
          'responseType',v_existing."responseType",
          'adjustmentNote',v_existing."adjustmentNote",
          'createdAt',v_existing."createdAt",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_existing."id",p_publication_id,
        v_version.version,v_existing."responseType"::text,
        v_existing."adjustmentNote"::text,v_existing."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_RESPONSE_CREATE',
      v_existing."id",
      jsonb_build_object(
        'outcome','RESPONSE_ALREADY_RECORDED','replayed',false
      )
    );
    RETURN QUERY SELECT 'RESPONSE_ALREADY_RECORDED',v_existing."id",
      p_publication_id,v_version.version,v_existing."responseType"::text,
      NULL::text,v_existing."createdAt",false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_RESPONSE_CREATE',
    'projectId',p_project_id,
    'publicationId',p_publication_id,
    'responseType',p_response_type
  );
  IF p_adjustment_note IS NOT NULL THEN
    v_payload := v_payload
      || jsonb_build_object('adjustmentNote',p_adjustment_note);
  END IF;
  INSERT INTO public."quotation_draft_publication_response" (
    "id","publicationId","projectId","requirementId",
    "selectionRunId","customerUserId","responseType",
    "adjustmentNote","requestKey","operationType","protocolVersion",
    "requestPayload","createdAt"
  ) VALUES (
    v_response_id,p_publication_id,p_project_id,
    v_publication."requirementId",v_publication."selectionRunId",
    v_actor,
    p_response_type::public."QuotationDraftPublicationResponseType",
    p_adjustment_note,v_request,'QUOTE_RESPONSE_CREATE',2,
    v_payload,clock_timestamp()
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
      'adjustmentNote',p_adjustment_note,
      'createdAt',
        (SELECT r."createdAt"
         FROM public."quotation_draft_publication_response" AS r
         WHERE r."id" = v_response_id),
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_response_id,p_publication_id,
    v_version.version,p_response_type,p_adjustment_note,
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
        'adjustmentNote',r."adjustmentNote",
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
               ORDER BY latest_pub."publishedAt" DESC,
                        latest_pub."id" DESC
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
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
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
      'revisionSourceVersion',(
        SELECT jsonb_build_object(
          'version',source.version,
          'scope',source.scope,
          'totalAmountMinor',source."totalAmountMinor",
          'selectedConfiguration',CASE
            WHEN source."selectedProductId" IS NULL THEN NULL
            ELSE jsonb_build_object(
              'productId',source."selectedProductId",
              'specificationVersion',
                source."selectedSpecificationVersion",
              'brand',source."selectedBrand",
              'modelCode',source."selectedModelCode",
              'configurationCode',source."selectedConfigurationCode"
            )
          END,
          'lines',coalesce((
            SELECT jsonb_agg(jsonb_build_object(
              'category',sl.category::text,
              'description',sl.description,
              'amountMinor',sl."amountMinor",
              'sortOrder',sl."sortOrder"
            ) ORDER BY sl."sortOrder")
            FROM public."quotation_draft_line" AS sl
            WHERE sl."versionId" = source."id"
          ),'[]'::jsonb)
        )
        FROM public."quotation_draft_revision" AS revision
        JOIN public."quotation_draft_version" AS source
          ON source."id" = revision."sourceVersionId"
         AND source."draftId" = qv."draftId"
        JOIN public."quotation_draft" AS source_draft
          ON source_draft."id" = source."draftId"
         AND source_draft."projectId" = pub."projectId"
        JOIN public."quotation_draft_publication" AS source_pub
          ON source_pub."id" = revision."sourcePublicationId"
         AND source_pub."versionId" = source."id"
         AND source_pub."projectId" = pub."projectId"
         AND source_pub."handoffId" = source_draft."handoffId"
        WHERE revision."id" = qv."revisionId"
          AND source_pub."id" <> pub."id"
      ),
      'response',(
        SELECT jsonb_build_object(
          'id',r."id",
          'publicationId',r."publicationId",
          'responseType',r."responseType"::text,
          'adjustmentNote',r."adjustmentNote",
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

ALTER FUNCTION sales_command.app_create_customer_quote_response_v1(
  jsonb, bytea, text, text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_sales_quote_responses_v1(
  jsonb, bytea, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_create_customer_quote_response_v1(
    jsonb, bytea, text, text, text, text, text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_create_customer_quote_response_v1(
    jsonb, bytea, text, text, text, text, text
  ),
  sales_command.app_list_sales_quote_responses_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote response write signature is still installed'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_create_customer_quote_response_v1',
        'app_list_sales_quote_responses_v1',
        'app_get_customer_quote_publication_v1'
      )
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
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
    RAISE EXCEPTION 'quote response command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote response note commands'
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
        'public."quotation_draft_publication_response"',
        'SELECT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'INSERT'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'UPDATE'
      )
      OR has_table_privilege(
        denied.role_name,
        'public."quotation_draft_publication_response"',
        'DELETE'
      )
  ) THEN
    RAISE EXCEPTION 'quote response note leaked direct table privilege'
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_publication_response"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_publication_response"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'append-only quote response table gained UPDATE or DELETE privilege'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
