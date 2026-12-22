-- Apply after SQL 47. Extends the existing controlled quote draft, quote
-- review list, and customer published quote reads with customerFacingNote.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'customerFacingNote'
  ) THEN
    RAISE EXCEPTION
      'Apply migration 20261222120000_quote_customer_facing_note first'
      USING ERRCODE = '42703';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install the existing quote read commands before customer-facing notes'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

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
        'customerFacingNote',qv."customerFacingNote",
        'currency',qv.currency,
        'subtotalAmountMinor',qv."subtotalAmountMinor",
        'taxAmountMinor',qv."taxAmountMinor",
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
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
        'revisionSourceVersion',(
          SELECT jsonb_build_object(
            'id',source."id",
            'version',source.version,
            'scope',source.scope,
            'totalAmountMinor',source."totalAmountMinor",
            'selectedConfiguration',CASE
              WHEN source."selectedProductId" IS NULL THEN NULL
              ELSE jsonb_build_object(
                'productId',source."selectedProductId",
                'specificationVersion',source."selectedSpecificationVersion",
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
        'customerFacingNote',qv."customerFacingNote",
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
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

CREATE OR REPLACE FUNCTION sales_command.app_list_quote_reviews_v1(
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
    sales_security.canonical_field_v2('QUOTE_REVIEW_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('QUOTE_REVIEW_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_REVIEW_LIST',NULL,'QUOTE_REVIEW_LIST',
    p_payload_canonical
  );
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
      qd."id" AS draft_id,
      qv."id" AS version_id,
      qv.version,
      qd."projectId" AS project_id,
      p."name" AS project_name,
      qd."handoffId" AS handoff_id,
      qd."requirementId" AS requirement_id,
      br.version AS requirement_version,
      qd."selectionRunId" AS selection_run_id,
      qd."createdById" AS sales_user_id,
      sales_user."name" AS sales_name,
      qv.scope,
      qv."customerFacingNote" AS customer_facing_note,
      qv."subtotalAmountMinor" AS subtotal_amount_minor,
      qv."taxAmountMinor" AS tax_amount_minor,
      qv."totalAmountMinor" AS total_amount_minor,
      qv."selectedProductId" AS selected_product_id,
      qv."selectedSpecificationVersion" AS selected_specification_version,
      qv."selectedBrand" AS selected_brand,
      qv."selectedModelCode" AS selected_model_code,
      qv."selectedConfigurationCode" AS selected_configuration_code,
      qv."submittedAt" AS submitted_at,
      revision."id" AS revision_id,
      revision."sourcePublicationId" AS revision_source_publication_id,
      revision."sourceVersionId" AS revision_source_version_id,
      revision."sourceResponseId" AS revision_source_response_id
    FROM public."quotation_draft_version" AS qv
    JOIN public."quotation_draft" AS qd ON qd."id" = qv."draftId"
    JOIN public."sales_handoff" AS h
      ON h."id" = qd."handoffId"
     AND h."projectId" = qd."projectId"
    JOIN public."project" AS p ON p."id" = qd."projectId"
    JOIN public."building_requirement" AS br
      ON br."id" = qd."requirementId"
     AND br."projectId" = qd."projectId"
    JOIN public."user" AS sales_user ON sales_user."id" = qd."createdById"
    LEFT JOIN public."quotation_draft_revision" AS revision
      ON revision."id" = qv."revisionId"
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(
        qd."projectId"
      ) AS r
    WHERE qv.status = 'INTERNAL_REVIEW_PENDING'
      AND qv."createdById" <> v_actor
      AND h.status <> 'CLOSED'
      AND r.outcome = 'CURRENT'
      AND h."boundRequirementId" = r.requirement_id
      AND h."boundSelectionRunId" = r.selection_run_id
      AND qd."requirementId" = r.requirement_id
      AND qd."selectionRunId" = r.selection_run_id
      AND sales_security.actor_has_permission_v2(
        v_actor,'quote.review',qd."projectId"
      )
  )
  SELECT jsonb_build_object(
    'pending',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'draftId',a.draft_id,
        'versionId',a.version_id,
        'version',a.version,
        'projectId',a.project_id,
        'projectName',a.project_name,
        'handoffId',a.handoff_id,
        'requirementId',a.requirement_id,
        'requirementVersion',a.requirement_version,
        'selectionRunId',a.selection_run_id,
        'salesUserId',a.sales_user_id,
        'salesName',a.sales_name,
        'scope',a.scope,
        'customerFacingNote',a.customer_facing_note,
        'subtotalAmountMinor',a.subtotal_amount_minor,
        'taxAmountMinor',a.tax_amount_minor,
        'totalAmountMinor',a.total_amount_minor,
        'selectedConfiguration',CASE
          WHEN a.selected_product_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'productId',a.selected_product_id,
            'specificationVersion',a.selected_specification_version,
            'brand',a.selected_brand,
            'modelCode',a.selected_model_code,
            'configurationCode',a.selected_configuration_code
          )
        END,
        'submittedAt',a.submitted_at,
        'revision',CASE
          WHEN a.revision_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id',a.revision_id,
            'sourcePublicationId',a.revision_source_publication_id,
            'sourceVersionId',a.revision_source_version_id,
            'sourceResponseId',a.revision_source_response_id
          )
        END,
        'revisionSourceVersion',CASE
          WHEN a.revision_id IS NULL THEN NULL
          ELSE (
            SELECT jsonb_build_object(
              'id',source."id",
              'version',source.version,
              'scope',source.scope,
              'totalAmountMinor',source."totalAmountMinor",
              'selectedConfiguration',CASE
                WHEN source."selectedProductId" IS NULL THEN NULL
                ELSE jsonb_build_object(
                  'productId',source."selectedProductId",
                  'specificationVersion',source."selectedSpecificationVersion",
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
            FROM public."quotation_draft_version" AS source
            WHERE source."id" = a.revision_source_version_id
              AND source."draftId" = a.draft_id
          )
        END,
        'lines',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'category',l.category::text,
            'description',l.description,
            'amountMinor',l."amountMinor",
            'sortOrder',l."sortOrder"
          ) ORDER BY l."sortOrder")
          FROM public."quotation_draft_line" AS l
          WHERE l."versionId" = a.version_id
        ),'[]'::jsonb)
      ) ORDER BY a.submitted_at DESC,a.version_id DESC)
      FROM authorized AS a
    ),'[]'::jsonb)
  ) INTO v_payload;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_REVIEW_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'pending')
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
      'customerFacingNote',qv."customerFacingNote",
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

ALTER FUNCTION sales_command.app_sales_get_quote_draft_v1(
  jsonb, bytea, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_quote_reviews_v1(
  jsonb, bytea, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  ),
  sales_command.app_list_quote_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  ),
  sales_command.app_list_quote_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname IN (
        'app_sales_get_quote_draft_v1',
        'app_list_quote_reviews_v1',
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
    RAISE EXCEPTION 'quote read command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote customer-facing note reads'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
