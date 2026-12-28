-- Preserve SQL 50's current-publication and actor visibility gates.
-- Only add the budget of the immutable requirement bound to the quote.
BEGIN;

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
      'boundRequirement',(
        SELECT jsonb_build_object(
          'requirementId',br."id",
          'requirementVersion',br.version,
          'budgetMinYuan',CASE WHEN jsonb_typeof(br.fields->'budgetMin')='number' THEN br.fields->'budgetMin' ELSE NULL END,
          'budgetMaxYuan',CASE WHEN jsonb_typeof(br.fields->'budgetMax')='number' THEN br.fields->'budgetMax' ELSE NULL END
        )
        FROM public."quotation_draft" AS draft
        JOIN public."building_requirement" AS br
          ON br."id"=draft."requirementId"
         AND br."projectId"=draft."projectId"
        WHERE draft."id"=qv."draftId"
          AND draft."projectId"=pub."projectId"
          AND draft."handoffId"=pub."handoffId"
          AND draft."requirementId"=pub."requirementId"
          AND draft."selectionRunId"=pub."selectionRunId"
          AND br."id"=v_resolution.requirement_id
      ),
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
      'confirmation',(
        SELECT jsonb_build_object(
          'id',confirm."id",
          'publicationId',confirm."publicationId",
          'versionId',confirm."versionId",
          'createdAt',confirm."createdAt"
        )
        FROM public."quotation_draft_publication_confirmation" AS confirm
        WHERE confirm."publicationId" = pub."id"
          AND confirm."customerUserId" = v_actor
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

ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)
  OWNER TO "elevator_sales_definer";
REVOKE ALL ON FUNCTION sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)
  FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2","elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)
  TO "elevator_web_runtime_v2";

COMMIT;
