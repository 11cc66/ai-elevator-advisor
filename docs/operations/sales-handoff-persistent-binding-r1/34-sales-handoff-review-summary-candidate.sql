BEGIN;

DO $precheck$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required sales or runtime roles are missing'
      USING ERRCODE = '42704';
  END IF;
  IF to_regnamespace('sales_security') IS NULL
     OR to_regnamespace('sales_command') IS NULL THEN
    RAISE EXCEPTION 'sales security or command schema is missing'
      USING ERRCODE = '3F000';
  END IF;
  IF to_regclass('public."sales_handoff_review_snapshot"') IS NULL
     OR to_regclass('public."sales_handoff_review_snapshot_item"') IS NULL THEN
    RAISE EXCEPTION 'sales handoff review snapshot migration is missing'
      USING ERRCODE = '42P01';
  END IF;
  IF to_regclass('public."sales_handoff"') IS NULL
     OR to_regclass('public."file_extraction"') IS NULL
     OR to_regclass('public."file_version"') IS NULL
     OR to_regclass('public."file"') IS NULL
     OR to_regclass('public."extraction_field"') IS NULL
     OR to_regclass('public."document_diff_manual_review"') IS NULL THEN
    RAISE EXCEPTION 'required business tables are missing'
      USING ERRCODE = '42P01';
  END IF;
  IF to_regprocedure(
       'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.finalize_sales_actor_claim_v3(bytea,text,text,text,jsonb)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.actor_has_permission_v2(text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.append_r2_audit_event_v3(bytea,text,text,text,text,text,text,text,jsonb,jsonb,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'sales Claim support is missing'
      USING ERRCODE = '55000';
  END IF;
  IF NOT has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_command', 'USAGE'
     )
     OR has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_security', 'USAGE'
     )
     OR NOT (
       has_function_privilege(
         'elevator_web_runtime_v2',
         'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)',
         'EXECUTE'
       )
       OR (
         to_regprocedure(
           'sales_command.app_lock_sales_handoff_review_context_v1(text,text,text,text)'
         ) IS NOT NULL
         AND has_function_privilege(
           'elevator_web_runtime_v2',
           'sales_command.app_lock_sales_handoff_review_context_v1(text,text,text,text)',
           'EXECUTE'
         )
       )
       OR (
         to_regprocedure(
           'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)'
         ) IS NOT NULL
         AND has_function_privilege(
           'elevator_web_runtime_v2',
           'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)',
           'EXECUTE'
         )
       )
     ) THEN
    RAISE EXCEPTION 'V6 Web command schema boundary is not the expected state'
      USING ERRCODE = '42501';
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

CREATE OR REPLACE FUNCTION sales_security.sales_handoff_review_pair_lock_key_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $fn$
  SELECT pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(
      'sales-handoff-review-pair',
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    )::text,
    731117
  );
$fn$;

CREATE OR REPLACE FUNCTION sales_security.sales_handoff_review_field_lock_key_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_field_key text
)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $fn$
  SELECT pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(
      'sales-handoff-review-field',
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id,
      p_field_key
    )::text,
    731119
  );
$fn$;

CREATE OR REPLACE FUNCTION sales_security.lock_sales_handoff_review_context_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_field_key text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF p_project_id IS NULL OR btrim(p_project_id) = '' THEN
    RAISE EXCEPTION 'project id is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
  FROM public."project"
  WHERE id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'project does not exist' USING ERRCODE = '23503';
  END IF;

  IF p_baseline_extraction_id IS NOT NULL
     OR p_comparison_extraction_id IS NOT NULL THEN
    IF p_baseline_extraction_id IS NULL
       OR p_comparison_extraction_id IS NULL
       OR p_baseline_extraction_id = p_comparison_extraction_id THEN
      RAISE EXCEPTION 'ordered extraction pair is invalid'
        USING ERRCODE = '22023';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(
      sales_security.sales_handoff_review_pair_lock_key_v1(
        p_project_id,
        p_baseline_extraction_id,
        p_comparison_extraction_id
      )
    );
  END IF;

  IF p_field_key IS NOT NULL THEN
    IF p_baseline_extraction_id IS NULL
       OR p_comparison_extraction_id IS NULL THEN
      RAISE EXCEPTION 'field lock requires an ordered extraction pair'
        USING ERRCODE = '22023';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(
      sales_security.sales_handoff_review_field_lock_key_v1(
        p_project_id,
        p_baseline_extraction_id,
        p_comparison_extraction_id,
        p_field_key
      )
    );
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_lock_sales_handoff_review_context_v2(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_field_key text
)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_baseline_extraction_id IS NULL
     OR p_comparison_extraction_id IS NULL
     OR p_baseline_extraction_id = p_comparison_extraction_id
     OR p_field_key IS NULL
     OR p_field_key = ''
     OR length(p_field_key) > 100 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT';
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_REVIEW_LOCK'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('REVIEW_LOCK'),
    sales_security.canonical_field_v2(p_baseline_extraction_id),
    sales_security.canonical_field_v2(p_comparison_extraction_id),
    sales_security.canonical_field_v2(p_field_key)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_HANDOFF_REVIEW_LOCK',
    p_project_id,
    'REVIEW_LOCK',
    v_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM';
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor, 'file.read', p_project_id
     )
     OR NOT sales_security.actor_has_permission_v2(
       v_actor, 'file.confirm', p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_LOCK',
      NULL,
      jsonb_build_object('outcome', 'FORBIDDEN')
    );
    RETURN QUERY SELECT 'FORBIDDEN';
    RETURN;
  END IF;

  IF NOT sales_security.sales_handoff_review_pair_valid_v1(
       p_project_id,
       p_baseline_extraction_id,
       p_comparison_extraction_id
     )
     OR NOT EXISTS (
       SELECT 1
       FROM public."extraction_field" AS field_record
       WHERE field_record."extractionId" IN (
         p_baseline_extraction_id,
         p_comparison_extraction_id
       )
         AND field_record."fieldKey" = p_field_key
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_LOCK',
      NULL,
      jsonb_build_object('outcome', 'CONTEXT_UNAVAILABLE')
    );
    RETURN QUERY SELECT 'CONTEXT_UNAVAILABLE';
    RETURN;
  END IF;

  PERFORM sales_security.lock_sales_handoff_review_context_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id,
    p_field_key
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_HANDOFF_REVIEW_LOCK',
    NULL,
    jsonb_build_object(
      'outcome', 'OK',
      'projectId', p_project_id,
      'baselineExtractionId', p_baseline_extraction_id,
      'comparisonExtractionId', p_comparison_extraction_id,
      'fieldKey', p_field_key
    )
  );
  RETURN QUERY SELECT 'OK';
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.sales_handoff_review_pair_valid_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT
    p_baseline_extraction_id IS NOT NULL
    AND p_comparison_extraction_id IS NOT NULL
    AND p_baseline_extraction_id <> p_comparison_extraction_id
    AND EXISTS (
      SELECT 1
      FROM public."file_extraction" AS baseline
      JOIN public."file_version" AS baseline_version
        ON baseline_version.id = baseline."fileVersionId"
      JOIN public."file" AS baseline_file
        ON baseline_file.id = baseline_version."fileId"
      WHERE baseline.id = p_baseline_extraction_id
        AND baseline.status = 'COMPLETED'
        AND baseline_version."detectedMimeType" = 'application/pdf'
        AND baseline_file."projectId" = p_project_id
    )
    AND EXISTS (
      SELECT 1
      FROM public."file_extraction" AS comparison
      JOIN public."file_version" AS comparison_version
        ON comparison_version.id = comparison."fileVersionId"
      JOIN public."file" AS comparison_file
        ON comparison_file.id = comparison_version."fileId"
      WHERE comparison.id = p_comparison_extraction_id
        AND comparison.status = 'COMPLETED'
        AND comparison_version."detectedMimeType" = 'application/pdf'
        AND comparison_file."projectId" = p_project_id
    );
$fn$;

CREATE OR REPLACE FUNCTION sales_security.sales_handoff_review_latest_items_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
)
RETURNS TABLE (
  manual_review_id text,
  field_key varchar(100),
  field_label text,
  review_revision integer,
  review_status public."DocumentDiffManualReviewStatus"
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  WITH latest_reviews AS (
    SELECT DISTINCT ON (review."fieldKey")
      review."id",
      review."fieldKey",
      review."revision",
      review."reviewStatus"
    FROM public."document_diff_manual_review" AS review
    WHERE review."projectId" = p_project_id
      AND review."baselineExtractionId" = p_baseline_extraction_id
      AND review."comparisonExtractionId" = p_comparison_extraction_id
    ORDER BY review."fieldKey", review."revision" DESC
  )
  SELECT
    review."id",
    review."fieldKey",
    coalesce(label."fieldLabel", review."fieldKey"),
    review."revision",
    review."reviewStatus"
  FROM latest_reviews AS review
  LEFT JOIN LATERAL (
    SELECT field_record."fieldLabel"
    FROM public."extraction_field" AS field_record
    WHERE field_record."extractionId" IN (
      p_baseline_extraction_id,
      p_comparison_extraction_id
    )
      AND field_record."fieldKey" = review."fieldKey"
    ORDER BY
      CASE
        WHEN field_record."extractionId" = p_baseline_extraction_id THEN 0
        ELSE 1
      END,
      field_record.id
    LIMIT 1
  ) AS label ON true
  WHERE review."reviewStatus" = 'FOLLOW_UP_REQUIRED'
  ORDER BY review."fieldKey";
$fn$;

CREATE OR REPLACE FUNCTION sales_security.sales_handoff_review_digest_v1(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
)
RETURNS char(64)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  WITH items AS (
    SELECT *
    FROM sales_security.sales_handoff_review_latest_items_v1(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    )
  ),
  canonical AS (
    SELECT pg_catalog.jsonb_build_object(
      'projectId', p_project_id,
      'baselineExtractionId', p_baseline_extraction_id,
      'comparisonExtractionId', p_comparison_extraction_id,
      'items', coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_array(
            item.field_key,
            item.manual_review_id,
            item.review_revision,
            item.review_status::text
          )
          ORDER BY item.field_key
        ),
        '[]'::jsonb
      )
    ) AS payload
    FROM items AS item
  )
  SELECT pg_catalog.encode(
    sales_security.digest(
      pg_catalog.convert_to(payload::text, 'UTF8'),
      'sha256'
    ),
    'hex'
  )::char(64)
  FROM canonical;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_preview_sales_handoff_review_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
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
  v_digest char(64);
  v_items jsonb;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_baseline_extraction_id IS NULL
     OR p_comparison_extraction_id IS NULL
     OR p_baseline_extraction_id = p_comparison_extraction_id THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_REVIEW_PREVIEW'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('REVIEW_PREVIEW'),
    sales_security.canonical_field_v2(p_baseline_extraction_id),
    sales_security.canonical_field_v2(p_comparison_extraction_id)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_HANDOFF_REVIEW_PREVIEW',
    p_project_id,
    'REVIEW_PREVIEW',
    v_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM', NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor, 'sales.handoff.create', p_project_id
     )
     OR NOT sales_security.actor_has_permission_v2(
       v_actor, 'file.read', p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_PREVIEW',
      NULL,
      jsonb_build_object('outcome', 'FORBIDDEN', 'recordCount', 0)
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.sales_handoff_review_pair_valid_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_PREVIEW',
      NULL,
      jsonb_build_object('outcome', 'PAIR_UNAVAILABLE', 'recordCount', 0)
    );
    RETURN QUERY SELECT 'PAIR_UNAVAILABLE', NULL::jsonb;
    RETURN;
  END IF;

  v_digest := sales_security.sales_handoff_review_digest_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id
  );
  SELECT coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'fieldKey', item.field_key,
        'fieldLabel', item.field_label,
        'reviewStatus', item.review_status::text
      )
      ORDER BY item.field_key
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM sales_security.sales_handoff_review_latest_items_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id
  ) AS item;

  v_payload := jsonb_build_object(
    'baselineExtractionId', p_baseline_extraction_id,
    'comparisonExtractionId', p_comparison_extraction_id,
    'snapshotDigest', v_digest,
    'snapshotState', CASE
      WHEN v_items = '[]'::jsonb THEN 'SNAPSHOT_EMPTY'
      ELSE 'SNAPSHOT_ITEMS'
    END,
    'items', v_items
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_HANDOFF_REVIEW_PREVIEW',
    NULL,
    jsonb_build_object(
      'outcome', 'OK',
      'resultDigest', v_digest,
      'recordCount', jsonb_array_length(v_items)
    )
  );
  RETURN QUERY SELECT 'OK', v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_create_handoff_v3(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_summary text,
  p_budget_concern text,
  p_share_mode public."SalesHandoffReviewShareMode",
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_preview_digest text
)
RETURNS TABLE (
  outcome text,
  handoff_id text,
  context_state text,
  snapshot_state text,
  item_count integer,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_canonical text;
  v_resolution record;
  v_existing public."sales_handoff"%ROWTYPE;
  v_existing_snapshot public."sales_handoff_review_snapshot"%ROWTYPE;
  v_id text := pg_catalog.gen_random_uuid()::text;
  v_snapshot_id text := pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
  v_create_payload jsonb;
  v_historical_count bigint;
  v_historical_owner text;
  v_project_member_count bigint;
  v_valid_project_member_count bigint;
  v_project_member text;
  v_assignee text;
  v_current_digest char(64);
  v_item_count integer := 0;
  v_snapshot_state text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_summary IS NULL OR btrim(p_summary) = ''
     OR length(p_summary) > 4000
     OR (p_budget_concern IS NOT NULL AND length(p_budget_concern) > 2000)
     OR p_share_mode IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text,
      NULL::text, 0, false;
    RETURN;
  END IF;

  IF p_share_mode = 'NOT_SHARED' THEN
    IF p_baseline_extraction_id IS NOT NULL
       OR p_comparison_extraction_id IS NOT NULL
       OR p_preview_digest IS NOT NULL THEN
      RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text,
        NULL::text, 0, false;
      RETURN;
    END IF;
  ELSIF p_share_mode = 'BOUND_PAIR' THEN
    IF p_baseline_extraction_id IS NULL
       OR p_comparison_extraction_id IS NULL
       OR p_baseline_extraction_id = p_comparison_extraction_id
       OR p_preview_digest IS NULL
       OR p_preview_digest !~ '^[0-9a-f]{64}$' THEN
      RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text,
        NULL::text, 0, false;
      RETURN;
    END IF;
  ELSE
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text,
      NULL::text, 0, false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('PROJECT'),
    sales_security.canonical_field_v2(p_summary),
    sales_security.canonical_field_v2(p_budget_concern),
    sales_security.canonical_field_v2(p_share_mode::text),
    sales_security.canonical_field_v2(p_baseline_extraction_id),
    sales_security.canonical_field_v2(p_comparison_extraction_id),
    sales_security.canonical_field_v2(p_preview_digest)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_HANDOFF_CREATE',
    p_project_id,
    'PROJECT',
    v_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
         v_actor, 'sales.handoff.create', p_project_id
       )
       OR (
         p_share_mode = 'BOUND_PAIR'
         AND NOT sales_security.actor_has_permission_v2(
           v_actor, 'file.read', p_project_id
         )
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text,
        NULL::text, 0, false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'handoffId',
      v_claim.response_payload->>'contextState',
      v_claim.response_payload->>'snapshotState',
      coalesce((v_claim.response_payload->>'itemCount')::integer, 0),
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::text, NULL::text,
      NULL::text, 0, false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS project
  WHERE project.id = p_project_id
  FOR UPDATE;
  IF NOT FOUND
     OR NOT sales_security.actor_has_permission_v2(
       v_actor, 'sales.handoff.create', p_project_id
     )
     OR (
       p_share_mode = 'BOUND_PAIR'
       AND NOT sales_security.actor_has_permission_v2(
         v_actor, 'file.read', p_project_id
       )
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_CREATE',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'handoffId', NULL,
        'contextState', NULL,
        'snapshotState', NULL,
        'itemCount', 0,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text,
      NULL::text, 0, false;
    RETURN;
  END IF;

  IF p_share_mode = 'BOUND_PAIR' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      sales_security.sales_handoff_review_pair_lock_key_v1(
        p_project_id,
        p_baseline_extraction_id,
        p_comparison_extraction_id
      )
    );
    IF NOT sales_security.sales_handoff_review_pair_valid_v1(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    ) THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,
        'REJECTED',
        'SALES_HANDOFF_CREATE',
        NULL,
        jsonb_build_object(
          'outcome', 'PAIR_UNAVAILABLE',
          'handoffId', NULL,
          'contextState', 'PAIR_UNAVAILABLE',
          'snapshotState', NULL,
          'itemCount', 0,
          'replayed', false
        )
      );
      RETURN QUERY SELECT 'PAIR_UNAVAILABLE', NULL::text,
        'PAIR_UNAVAILABLE', NULL::text, 0, false;
      RETURN;
    END IF;
    v_current_digest := sales_security.sales_handoff_review_digest_v1(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    );
    IF v_current_digest::text <> p_preview_digest THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,
        'REJECTED',
        'SALES_HANDOFF_CREATE',
        NULL,
        jsonb_build_object(
          'outcome', 'SNAPSHOT_STALE',
          'handoffId', NULL,
          'contextState', 'SNAPSHOT_STALE',
          'snapshotState', NULL,
          'itemCount', 0,
          'replayed', false
        )
      );
      RETURN QUERY SELECT 'SNAPSHOT_STALE', NULL::text,
        'SNAPSHOT_STALE', NULL::text, 0, false;
      RETURN;
    END IF;
    SELECT count(*)
    INTO v_item_count
    FROM sales_security.sales_handoff_review_latest_items_v1(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    );
    v_snapshot_state := CASE
      WHEN v_item_count = 0 THEN 'SNAPSHOT_EMPTY'
      ELSE 'SNAPSHOT_ITEMS'
    END;
  ELSE
    v_snapshot_state := 'NOT_SHARED';
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_CREATE',
      NULL,
      jsonb_build_object(
        'outcome', 'CONTEXT_UNAVAILABLE',
        'handoffId', NULL,
        'contextState', v_resolution.outcome,
        'snapshotState', NULL,
        'itemCount', 0,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_UNAVAILABLE', NULL::text,
      v_resolution.outcome, NULL::text, 0, false;
    RETURN;
  END IF;

  v_create_payload := jsonb_build_object(
    'operation', 'SALES_HANDOFF_CREATE',
    'projectId', p_project_id,
    'requirementId', v_resolution.requirement_id,
    'selectionRunId', v_resolution.selection_run_id,
    'summary', p_summary,
    'budgetConcern', p_budget_concern,
    'reviewShareMode', p_share_mode::text,
    'baselineExtractionId', p_baseline_extraction_id,
    'comparisonExtractionId', p_comparison_extraction_id,
    'previewDigest', p_preview_digest
  );

  SELECT * INTO v_existing
  FROM public."sales_handoff" AS handoff
  WHERE handoff."projectId" = p_project_id
    AND handoff."boundRequirementId" = v_resolution.requirement_id
    AND handoff."boundSelectionRunId" = v_resolution.selection_run_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.status = 'CLOSED' THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,
        'REJECTED',
        'SALES_HANDOFF_CREATE',
        v_existing.id,
        jsonb_build_object(
          'outcome', 'CLOSED',
          'handoffId', v_existing.id,
          'contextState', 'CLOSED',
          'snapshotState', 'LEGACY_NO_SNAPSHOT',
          'itemCount', 0,
          'replayed', false
        )
      );
      RETURN QUERY SELECT 'CLOSED', v_existing.id, 'CLOSED',
        'LEGACY_NO_SNAPSHOT', 0, false;
      RETURN;
    END IF;
    SELECT * INTO v_existing_snapshot
    FROM public."sales_handoff_review_snapshot" AS snapshot
    WHERE snapshot."handoffId" = v_existing.id;
    IF v_existing."createPayload" IS NOT DISTINCT FROM v_create_payload THEN
      IF FOUND THEN
        SELECT count(*)
        INTO v_item_count
        FROM public."sales_handoff_review_snapshot_item" AS item
        WHERE item."snapshotId" = v_existing_snapshot.id;
        v_snapshot_state := CASE v_existing_snapshot."shareMode"
          WHEN 'NOT_SHARED' THEN 'NOT_SHARED'
          WHEN 'BOUND_PAIR' THEN
            CASE WHEN v_item_count = 0
              THEN 'SNAPSHOT_EMPTY'
              ELSE 'SNAPSHOT_ITEMS'
            END
        END;
      ELSE
        v_snapshot_state := 'LEGACY_NO_SNAPSHOT';
      END IF;
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,
        'COMPLETED',
        'SALES_HANDOFF_CREATE',
        v_existing.id,
        jsonb_build_object(
          'outcome', 'OK',
          'handoffId', v_existing.id,
          'contextState', 'ACTIONABLE',
          'snapshotState', v_snapshot_state,
          'itemCount', v_item_count,
          'replayed', true
        )
      );
      RETURN QUERY SELECT 'OK', v_existing.id, 'ACTIONABLE',
        v_snapshot_state, v_item_count, true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_CREATE',
      v_existing.id,
      jsonb_build_object(
        'outcome', 'CONTEXT_EXISTS',
        'handoffId', v_existing.id,
        'contextState', 'ACTIONABLE',
        'snapshotState', CASE v_existing_snapshot."shareMode"
          WHEN 'NOT_SHARED' THEN 'NOT_SHARED'
          WHEN 'BOUND_PAIR' THEN 'SNAPSHOT_ITEMS'
          ELSE 'LEGACY_NO_SNAPSHOT'
        END,
        'itemCount', 0,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_EXISTS', v_existing.id,
      'ACTIONABLE',
      CASE v_existing_snapshot."shareMode"
        WHEN 'NOT_SHARED' THEN 'NOT_SHARED'
        WHEN 'BOUND_PAIR' THEN 'SNAPSHOT_ITEMS'
        ELSE 'LEGACY_NO_SNAPSHOT'
      END,
      0,
      false;
    RETURN;
  END IF;

  SELECT count(DISTINCT handoff."assignedToId"), min(handoff."assignedToId")
  INTO v_historical_count, v_historical_owner
  FROM public."sales_handoff" AS handoff
  WHERE handoff."projectId" = p_project_id
    AND handoff."assignedToId" IS NOT NULL;
  IF v_historical_count = 1
     AND EXISTS (
       SELECT 1
       FROM public."user_role" AS user_role
       JOIN public."role" AS role ON role.id = user_role."roleId"
       JOIN public."user" AS app_user ON app_user.id = user_role."userId"
       WHERE user_role.scope = 'PROJECT'
         AND user_role."projectId" = p_project_id
         AND role.code = 'SALES'
         AND user_role."userId" = v_historical_owner
         AND app_user."emailVerified" = true
         AND EXISTS (
           SELECT 1
           FROM public."account" AS account
           WHERE account."userId" = app_user.id
             AND account."providerId" = 'credential'
         )
     ) THEN
    v_assignee := v_historical_owner;
  ELSIF v_historical_count = 0 THEN
    SELECT
      count(*),
      count(*) FILTER (
        WHERE app_user."emailVerified" = true
          AND EXISTS (
            SELECT 1
            FROM public."account" AS account
            WHERE account."userId" = app_user.id
              AND account."providerId" = 'credential'
          )
      ),
      min(user_role."userId") FILTER (
        WHERE app_user."emailVerified" = true
          AND EXISTS (
            SELECT 1
            FROM public."account" AS account
            WHERE account."userId" = app_user.id
              AND account."providerId" = 'credential'
          )
      )
    INTO
      v_project_member_count,
      v_valid_project_member_count,
      v_project_member
    FROM public."user_role" AS user_role
    JOIN public."role" AS role ON role.id = user_role."roleId"
    JOIN public."user" AS app_user ON app_user.id = user_role."userId"
    WHERE user_role.scope = 'PROJECT'
      AND user_role."projectId" = p_project_id
      AND role.code = 'SALES';
    IF v_project_member_count = 1
       AND v_valid_project_member_count = 1 THEN
      v_assignee := v_project_member;
    END IF;
  END IF;

  INSERT INTO public."sales_handoff"
    (
      id,
      "projectId",
      "createdById",
      "assignedToId",
      status,
      summary,
      "budgetConcern",
      "boundRequirementId",
      "requirementProjectId",
      "boundSelectionRunId",
      "selectionRunProjectId",
      "selectionRunRequirementId",
      "createPayload",
      "createdAt",
      "updatedAt"
    )
  VALUES (
    v_id,
    p_project_id,
    v_actor,
    v_assignee,
    'PENDING_FOLLOW_UP',
    p_summary,
    p_budget_concern,
    v_resolution.requirement_id,
    p_project_id,
    v_resolution.selection_run_id,
    p_project_id,
    v_resolution.requirement_id,
    v_create_payload,
    clock_timestamp(),
    clock_timestamp()
  );

  INSERT INTO public."sales_handoff_review_snapshot"
    (
      id,
      "handoffId",
      "projectId",
      "shareMode",
      "baselineExtractionId",
      "comparisonExtractionId",
      "snapshotDigest"
    )
  VALUES (
    v_snapshot_id,
    v_id,
    p_project_id,
    p_share_mode,
    p_baseline_extraction_id,
    p_comparison_extraction_id,
    CASE
      WHEN p_share_mode = 'BOUND_PAIR' THEN v_current_digest
      ELSE NULL
    END
  );

  IF p_share_mode = 'BOUND_PAIR' THEN
    INSERT INTO public."sales_handoff_review_snapshot_item"
      (
        id,
        "snapshotId",
        "handoffId",
        "projectId",
        "baselineExtractionId",
        "comparisonExtractionId",
        "manualReviewId",
        "fieldKey",
        "fieldLabelSnapshot",
        "reviewRevision",
        "reviewStatus"
      )
    SELECT
      gen_random_uuid()::text,
      v_snapshot_id,
      v_id,
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id,
      item.manual_review_id,
      item.field_key,
      item.field_label,
      item.review_revision,
      item.review_status
    FROM sales_security.sales_handoff_review_latest_items_v1(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    ) AS item;
    GET DIAGNOSTICS v_item_count = ROW_COUNT;
    v_snapshot_state := CASE
      WHEN v_item_count = 0 THEN 'SNAPSHOT_EMPTY'
      ELSE 'SNAPSHOT_ITEMS'
    END;
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,
    p_project_id,
    v_actor,
    'SALES_HANDOFF_CREATE',
    'SalesHandoff',
    v_id,
    v_request,
    v_digest,
    NULL,
    jsonb_build_object(
      'handoffId', v_id,
      'requirementId', v_resolution.requirement_id,
      'selectionRunId', v_resolution.selection_run_id,
      'assignedToId', v_assignee,
      'snapshotId', v_snapshot_id,
      'shareMode', p_share_mode::text,
      'baselineExtractionId', p_baseline_extraction_id,
      'comparisonExtractionId', p_comparison_extraction_id,
      'snapshotState', v_snapshot_state,
      'itemCount', v_item_count
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_HANDOFF_CREATE',
    v_id,
    jsonb_build_object(
      'outcome', 'OK',
      'handoffId', v_id,
      'contextState', 'ACTIONABLE',
      'snapshotState', v_snapshot_state,
      'itemCount', v_item_count,
      'replayed', false
    )
  );
  RETURN QUERY SELECT 'OK', v_id, 'ACTIONABLE',
    v_snapshot_state, v_item_count, false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_sales_handoff_review_summary_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text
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
  v_assigned_to_id text;
  v_snapshot public."sales_handoff_review_snapshot"%ROWTYPE;
  v_items jsonb;
  v_count integer;
  v_state text;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_REVIEW_SUMMARY'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_HANDOFF_REVIEW_SUMMARY',
    p_project_id,
    p_handoff_id,
    v_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM', NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
    v_actor, 'sales.manage', p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_SUMMARY',
      NULL,
      jsonb_build_object('outcome', 'FORBIDDEN', 'recordCount', 0)
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::jsonb;
    RETURN;
  END IF;

  SELECT handoff."assignedToId"
  INTO v_assigned_to_id
  FROM public."sales_handoff" AS handoff
  WHERE handoff.id = p_handoff_id
    AND handoff."projectId" = p_project_id
    AND handoff."assignedToId" = v_actor;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REVIEW_SUMMARY',
      NULL,
      jsonb_build_object('outcome', 'NOT_FOUND', 'recordCount', 0)
    );
    RETURN QUERY SELECT 'NOT_FOUND', NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_snapshot
  FROM public."sales_handoff_review_snapshot" AS snapshot
  WHERE snapshot."handoffId" = p_handoff_id;
  IF NOT FOUND THEN
    v_state := 'LEGACY_NO_SNAPSHOT';
    v_payload := NULL;
  ELSIF v_snapshot."shareMode" = 'NOT_SHARED' THEN
    v_state := 'NOT_SHARED';
    v_payload := NULL;
  ELSE
    SELECT
      count(*),
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'fieldLabel', item."fieldLabelSnapshot",
            'reviewStatus', item."reviewStatus"::text
          )
          ORDER BY item."fieldKey"
        ),
        '[]'::jsonb
      )
    INTO v_count, v_items
    FROM public."sales_handoff_review_snapshot_item" AS item
    WHERE item."snapshotId" = v_snapshot.id;
    v_state := CASE
      WHEN v_count = 0 THEN 'SNAPSHOT_EMPTY'
      ELSE 'SNAPSHOT_ITEMS'
    END;
    v_payload := jsonb_build_object('items', v_items);
  END IF;

  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_HANDOFF_REVIEW_SUMMARY',
    p_handoff_id,
    jsonb_build_object(
      'outcome', 'OK',
      'snapshotState', v_state,
      'recordCount', coalesce(v_count, 0)
    )
  );
  RETURN QUERY SELECT 'OK', jsonb_build_object(
    'snapshotState', v_state,
    'items', coalesce(v_payload->'items', '[]'::jsonb)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.guard_sales_handoff_review_snapshot_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'sales handoff review snapshots are append-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'unsupported snapshot operation'
      USING ERRCODE = '42501';
  END IF;

  NEW."creationTransactionId" := txid_current();

  IF NEW."shareMode" = 'NOT_SHARED' THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."file_extraction" AS baseline
    JOIN public."file_version" AS baseline_version
      ON baseline_version.id = baseline."fileVersionId"
    JOIN public."file" AS baseline_file
      ON baseline_file.id = baseline_version."fileId"
    WHERE baseline.id = NEW."baselineExtractionId"
      AND baseline.status = 'COMPLETED'
      AND baseline_version."detectedMimeType" = 'application/pdf'
      AND baseline_file."projectId" = NEW."projectId"
  ) THEN
    RAISE EXCEPTION 'baseline extraction is not a completed PDF in the snapshot project'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."file_extraction" AS comparison
    JOIN public."file_version" AS comparison_version
      ON comparison_version.id = comparison."fileVersionId"
    JOIN public."file" AS comparison_file
      ON comparison_file.id = comparison_version."fileId"
    WHERE comparison.id = NEW."comparisonExtractionId"
      AND comparison.status = 'COMPLETED'
      AND comparison_version."detectedMimeType" = 'application/pdf'
      AND comparison_file."projectId" = NEW."projectId"
  ) THEN
    RAISE EXCEPTION 'comparison extraction is not a completed PDF in the snapshot project'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

ALTER FUNCTION sales_security.lock_sales_handoff_review_context_v1(
  text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_lock_sales_handoff_review_context_v2(
  jsonb, bytea, text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.sales_handoff_review_pair_valid_v1(
  text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.sales_handoff_review_latest_items_v1(
  text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.sales_handoff_review_digest_v1(
  text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_preview_sales_handoff_review_v1(
  jsonb, bytea, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_create_handoff_v3(
  jsonb, bytea, text, text, text,
  public."SalesHandoffReviewShareMode", text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_sales_handoff_review_summary_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_security.lock_sales_handoff_review_context_v1(text, text, text, text),
  sales_security.sales_handoff_review_pair_valid_v1(text, text, text),
  sales_security.sales_handoff_review_latest_items_v1(text, text, text),
  sales_security.sales_handoff_review_digest_v1(text, text, text)
FROM PUBLIC,
     "elevator_web_runtime_v2",
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

REVOKE ALL ON FUNCTION
  sales_command.app_lock_sales_handoff_review_context_v2(jsonb, bytea, text, text, text, text),
  sales_command.app_preview_sales_handoff_review_v1(jsonb, bytea, text, text, text),
  sales_command.app_sales_create_handoff_v3(
    jsonb, bytea, text, text, text,
    public."SalesHandoffReviewShareMode", text, text, text
  ),
  sales_command.app_get_sales_handoff_review_summary_v1(jsonb, bytea, text, text)
FROM PUBLIC,
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

REVOKE ALL ON FUNCTION sales_command.app_sales_create_handoff_v2(
  jsonb, bytea, text, text, text
) FROM "elevator_web_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_lock_sales_handoff_review_context_v2(jsonb, bytea, text, text, text, text),
  sales_command.app_preview_sales_handoff_review_v1(jsonb, bytea, text, text, text),
  sales_command.app_sales_create_handoff_v3(
    jsonb, bytea, text, text, text,
    public."SalesHandoffReviewShareMode", text, text, text
  ),
  sales_command.app_get_sales_handoff_review_summary_v1(jsonb, bytea, text, text)
TO "elevator_web_runtime_v2";

DROP FUNCTION IF EXISTS sales_command.app_lock_sales_handoff_review_context_v1(
  text, text, text, text
);

GRANT SELECT (
  id, "projectId"
) ON public."file"
TO "elevator_sales_definer";
GRANT SELECT (
  id, "fileId", "detectedMimeType"
) ON public."file_version"
TO "elevator_sales_definer";
GRANT SELECT (
  id, "fileVersionId", status
) ON public."file_extraction"
TO "elevator_sales_definer";
GRANT SELECT (
  id, "extractionId", "fieldKey", "fieldLabel"
) ON public."extraction_field"
TO "elevator_sales_definer";
GRANT SELECT (
  id, "projectId", "baselineExtractionId", "comparisonExtractionId",
  "fieldKey", revision, "reviewStatus"
) ON public."document_diff_manual_review"
TO "elevator_sales_definer";
GRANT SELECT, INSERT ON
  public."sales_handoff_review_snapshot",
  public."sales_handoff_review_snapshot_item"
TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."sales_handoff_review_snapshot",
  public."sales_handoff_review_snapshot_item"
FROM PUBLIC,
     "elevator_web_runtime_v2",
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

REVOKE ALL ON FUNCTION
  public.guard_sales_handoff_review_snapshot_v1(),
  public.guard_sales_handoff_review_snapshot_item_v1()
FROM PUBLIC,
     "elevator_web_runtime_v2",
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

ALTER FUNCTION public.guard_sales_handoff_review_snapshot_v1()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION public.guard_sales_handoff_review_snapshot_item_v1()
  OWNER TO "elevator_sales_definer";

DO $postcheck$
DECLARE
  v_relation text;
  v_runtime text;
BEGIN
  FOREACH v_relation IN ARRAY ARRAY[
    'sales_handoff_review_snapshot',
    'sales_handoff_review_snapshot_item'
  ] LOOP
    FOREACH v_runtime IN ARRAY ARRAY[
      'elevator_web_runtime_v2',
      'elevator_worker_runtime_v2',
      'elevator_maintenance_runtime_v2'
    ] LOOP
      IF has_table_privilege(
           v_runtime,
           format('public.%I', v_relation),
           'SELECT'
         )
         OR has_table_privilege(
           v_runtime,
           format('public.%I', v_relation),
           'INSERT'
         )
         OR has_table_privilege(
           v_runtime,
           format('public.%I', v_relation),
           'UPDATE'
         )
         OR has_table_privilege(
           v_runtime,
           format('public.%I', v_relation),
           'DELETE'
         )
         OR has_table_privilege(
           v_runtime,
           format('public.%I', v_relation),
           'TRUNCATE'
         ) THEN
        RAISE EXCEPTION '% retains % privilege', v_runtime, v_relation
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END LOOP;

  IF NOT has_column_privilege(
       'elevator_sales_definer',
       'public.file',
       'projectId',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.file_version',
       'detectedMimeType',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.file_extraction',
       'status',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.extraction_field',
       'fieldLabel',
       'SELECT'
     )
     OR NOT has_column_privilege(
       'elevator_sales_definer',
       'public.document_diff_manual_review',
       'reviewStatus',
       'SELECT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public.sales_handoff_review_snapshot',
       'SELECT,INSERT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer',
       'public.sales_handoff_review_snapshot_item',
       'SELECT,INSERT'
     ) THEN
    RAISE EXCEPTION 'sales definer review-summary privileges are incomplete'
      USING ERRCODE = '42501';
  END IF;

  IF has_schema_privilege(
       'elevator_web_runtime_v2', 'sales_security', 'USAGE'
     )
     OR has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_security.lock_sales_handoff_review_context_v1(text,text,text,text)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_preview_sales_handoff_review_v1(jsonb,bytea,text,text,text)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_sales_create_handoff_v3(jsonb,bytea,text,text,text,public."SalesHandoffReviewShareMode",text,text,text)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_get_sales_handoff_review_summary_v1(jsonb,bytea,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Web review command EXECUTE grants are incomplete'
      USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure(
       'sales_command.app_lock_sales_handoff_review_context_v1(text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'raw Web lock wrapper remains installed'
      USING ERRCODE = '42501';
  END IF;

  IF has_function_privilege(
    'elevator_web_runtime_v2',
    'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'legacy handoff create command remains executable by Web'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
