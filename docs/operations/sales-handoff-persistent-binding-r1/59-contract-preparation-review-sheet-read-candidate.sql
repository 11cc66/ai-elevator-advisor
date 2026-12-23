-- Apply after SQL 57/58. Extends the existing controlled internal-review read
-- with the immutable customer confirmation timestamp so the internal review
-- sheet can show the exact confirmation basis. No schema migration or ACL
-- expansion is required.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass(
       'public."quotation_contract_preparation_review_submission"'
     ) IS NULL
     OR to_regclass(
       'public."quotation_draft_publication_confirmation"'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'contract preparation review sheet read prerequisites are missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$precheck$;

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
          'confirmedAt',confirmation."createdAt",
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
      JOIN public."quotation_draft_publication_confirmation" AS confirmation
        ON confirmation."id" = s."confirmationId"
       AND confirmation."projectId" = s."projectId"
       AND confirmation."handoffId" = s."handoffId"
       AND confirmation."publicationId" = s."publicationId"
       AND confirmation."versionId" = s."versionId"
       AND confirmation."requirementId" = s."requirementId"
       AND confirmation."selectionRunId" = s."selectionRunId"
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

DO $postcheck$
DECLARE
  v_function_oid regprocedure;
  v_definition text;
  v_normalized text;
BEGIN
  v_function_oid := to_regprocedure(
    'sales_command.app_list_contract_preparation_reviews_v1(jsonb,bytea,text)'
  );
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION
      'contract preparation review list command is missing'
      USING ERRCODE = '42883';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    WHERE p.oid = v_function_oid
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
          'elevator_worker_runtime_v2', p.oid, 'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2', p.oid, 'EXECUTE'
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
      'contract preparation review list owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       v_function_oid,
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute contract preparation review list'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(v_function_oid)
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('confirmedAt' IN v_normalized) = 0
     OR position(
       'quotation_draft_publication_confirmation' IN v_normalized
     ) = 0
     OR position('quote.review' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'contract preparation review list lost confirmation timestamp or permission filter'
      USING ERRCODE = '23514';
  END IF;
END;
$postcheck$;

COMMIT;
