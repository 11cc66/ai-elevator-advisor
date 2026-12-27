-- Apply after SQL 70 in the isolated test environment only.
-- Customer quote pending list: a publication already confirmed by the same
-- customer is no longer "pending response". Signature, Claim scope and ACL
-- stay identical to SQL 41; only the eligibility predicate is extended.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF to_regclass('public."quotation_draft_publication_confirmation"') IS NULL THEN
    RAISE EXCEPTION 'Required table is not installed: quotation_draft_publication_confirmation'
      USING ERRCODE = '42883';
  END IF;
  IF to_regprocedure(
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'customer quote pending list command is missing'
      USING ERRCODE = '42883';
  END IF;
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)',
    'sales_security.finalize_sales_actor_claim_v3(bytea,text,text,text,jsonb)',
    'sales_security.actor_has_permission_v2(text,text,text)',
    'sales_command.app_resolve_current_completed_selection_v2(text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION 'Required controlled command dependency is missing: %',
        v_signature USING ERRCODE = '42883';
    END IF;
  END LOOP;
END;
$precheck$;

CREATE OR REPLACE FUNCTION sales_command.app_list_customer_quote_pending_v1(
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
  v_project_ids jsonb;
  v_payload jsonb;
  v_digest text;
  v_record_count integer;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_PENDING_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_PENDING_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'CUSTOMER_QUOTE_PENDING_LIST',
    NULL,
    'CUSTOMER_QUOTE_PENDING_LIST',
    p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM', NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::jsonb;
    RETURN;
  END IF;

  WITH eligible AS (
    SELECT p."id" AS project_id
    FROM public."project" AS p
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(p."id") AS r
    JOIN public."sales_handoff" AS h
      ON h."projectId" = p."id"
     AND h."boundRequirementId" = r.requirement_id
     AND h."boundSelectionRunId" = r.selection_run_id
    JOIN LATERAL (
      SELECT
        pub."id" AS publication_id,
        pub."versionId" AS version_id,
        pub."validUntil" AS valid_until
      FROM public."quotation_draft_publication" AS pub
      WHERE pub."projectId" = p."id"
        AND pub."handoffId" = h."id"
        AND pub."requirementId" = r.requirement_id
        AND pub."selectionRunId" = r.selection_run_id
      ORDER BY pub."publishedAt" DESC, pub."id" DESC
      LIMIT 1
    ) AS latest_pub ON true
    JOIN public."quotation_draft_version" AS qv
      ON qv."id" = latest_pub.version_id
    WHERE r.outcome = 'CURRENT'
      AND p."status" <> 'ARCHIVED'
      AND h."status" <> 'CLOSED'
      AND qv."status" = 'INTERNAL_REVIEW_APPROVED'
      AND latest_pub.valid_until > clock_timestamp()
      AND sales_security.actor_has_permission_v2(
            v_actor, 'project.read', p."id"
          )
      AND sales_security.actor_has_permission_v2(
            v_actor, 'quote.respond', p."id"
          )
      AND NOT EXISTS (
        SELECT 1
        FROM public."quotation_draft_publication_response" AS resp
        WHERE resp."publicationId" = latest_pub.publication_id
          AND resp."customerUserId" = v_actor
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public."quotation_draft_publication_confirmation" AS conf
        WHERE conf."publicationId" = latest_pub.publication_id
          AND conf."customerUserId" = v_actor
      )
  )
  SELECT
    coalesce(
      jsonb_agg(to_jsonb(eligible.project_id) ORDER BY eligible.project_id),
      '[]'::jsonb
    ),
    count(*)::integer
  INTO v_project_ids, v_record_count
  FROM eligible;

  v_payload := jsonb_build_object('projectIds', v_project_ids);
  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'CUSTOMER_QUOTE_PENDING_LIST',
    NULL,
    jsonb_build_object(
      'outcome', 'OK',
      'resultDigest', v_digest,
      'recordCount', v_record_count
    )
  );
  RETURN QUERY SELECT 'OK', v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_list_customer_quote_pending_v1(
  jsonb,bytea,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;
  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_list_customer_quote_pending_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Non-Web runtime can execute customer quote pending list command'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
