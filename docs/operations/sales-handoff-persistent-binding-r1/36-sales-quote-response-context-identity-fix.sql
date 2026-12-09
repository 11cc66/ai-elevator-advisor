-- Scope only the response list read function. Existing function ownership,
-- SECURITY DEFINER behavior and runtime ACL remain unchanged.
BEGIN;

DO $guard$
BEGIN
  IF to_regprocedure(
       'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'required function sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text) is not installed'
      USING ERRCODE='42883';
  END IF;
END;
$guard$;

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

COMMIT;
