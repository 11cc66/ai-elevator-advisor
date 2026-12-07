\set ON_ERROR_STOP on

CREATE FUNCTION public.test_has_permission(
  p_project_id text,
  p_actor_user_id text,
  p_permission_code text
)
RETURNS boolean
LANGUAGE sql
STABLE
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public."project_permission"
    WHERE "projectId" = p_project_id
      AND "userId" = p_actor_user_id
      AND "permissionCode" = p_permission_code
  );
$fn$;

CREATE FUNCTION public.test_snapshot_digest(
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text
)
RETURNS char(64)
LANGUAGE sql
STABLE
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
  ),
  shared_items AS (
    SELECT *
    FROM latest_reviews
    WHERE "reviewStatus" = 'FOLLOW_UP_REQUIRED'
  ),
  canonical AS (
    SELECT jsonb_build_object(
      'projectId', p_project_id,
      'baselineExtractionId', p_baseline_extraction_id,
      'comparisonExtractionId', p_comparison_extraction_id,
      'items', coalesce(
        jsonb_agg(
          jsonb_build_array(
            "fieldKey",
            "id",
            "revision",
            "reviewStatus"::text
          )
          ORDER BY "fieldKey"
        ),
        '[]'::jsonb
      )
    ) AS payload
    FROM shared_items
  )
  SELECT encode(
    sha256(convert_to(payload::text, 'UTF8')),
    'hex'
  )::char(64)
  FROM canonical;
$fn$;

CREATE FUNCTION public.test_handoff_snapshot_payload(
  p_actor_user_id text,
  p_project_id text,
  p_requirement_id text,
  p_selection_run_id text,
  p_share_mode public."SalesHandoffReviewShareMode",
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_preview_digest text
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $fn$
  SELECT jsonb_build_object(
    'operationType', 'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE',
    'actorUserId', p_actor_user_id,
    'projectId', p_project_id,
    'requirementId', p_requirement_id,
    'selectionRunId', p_selection_run_id,
    'shareMode', p_share_mode::text,
    'baselineExtractionId', p_baseline_extraction_id,
    'comparisonExtractionId', p_comparison_extraction_id,
    'previewDigest', p_preview_digest
  );
$fn$;

CREATE FUNCTION public.test_handoff_snapshot_payload_digest(
  p_actor_user_id text,
  p_project_id text,
  p_requirement_id text,
  p_selection_run_id text,
  p_share_mode public."SalesHandoffReviewShareMode",
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_preview_digest text
)
RETURNS char(64)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $fn$
  SELECT encode(
    sha256(convert_to(
      public.test_handoff_snapshot_payload(
        p_actor_user_id,
        p_project_id,
        p_requirement_id,
        p_selection_run_id,
        p_share_mode,
        p_baseline_extraction_id,
        p_comparison_extraction_id,
        p_preview_digest
      )::text,
      'UTF8'
    )),
    'hex'
  )::char(64);
$fn$;

CREATE FUNCTION public.test_create_handoff_snapshot(
  p_request_id text,
  p_actor_user_id text,
  p_project_id text,
  p_requirement_id text,
  p_selection_run_id text,
  p_assigned_to_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_expected_digest text
)
RETURNS TABLE (
  outcome text,
  handoff_id text,
  snapshot_id text,
  replayed boolean,
  item_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_receipt jsonb;
  v_receipt_actor_user_id text;
  v_receipt_project_id text;
  v_receipt_operation_type text;
  v_receipt_payload_digest text;
  v_share_mode public."SalesHandoffReviewShareMode";
  v_payload_digest char(64);
  v_digest char(64);
  v_handoff_id text;
  v_snapshot_id text;
  v_existing_handoff_id text;
  v_existing_snapshot_id text;
  v_existing_mode public."SalesHandoffReviewShareMode";
  v_existing_baseline text;
  v_existing_comparison text;
  v_existing_digest char(64);
  v_item_count integer := 0;
  v_response jsonb;
BEGIN
  IF p_request_id IS NULL
     OR p_actor_user_id IS NULL
     OR p_project_id IS NULL
     OR p_requirement_id IS NULL
     OR p_selection_run_id IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  IF p_baseline_extraction_id IS NULL
     AND p_comparison_extraction_id IS NULL THEN
    v_share_mode := 'NOT_SHARED';
  ELSIF p_baseline_extraction_id IS NOT NULL
     AND p_comparison_extraction_id IS NOT NULL
     AND p_baseline_extraction_id <> p_comparison_extraction_id THEN
    v_share_mode := 'BOUND_PAIR';
  ELSE
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  IF NOT public.test_has_permission(
    p_project_id,
    p_actor_user_id,
    'sales.handoff.create'
  ) THEN
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  IF v_share_mode = 'BOUND_PAIR'
     AND NOT public.test_has_permission(
       p_project_id,
       p_actor_user_id,
       'file.read'
     ) THEN
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  v_payload_digest := public.test_handoff_snapshot_payload_digest(
    p_actor_user_id,
    p_project_id,
    p_requirement_id,
    p_selection_run_id,
    v_share_mode,
    p_baseline_extraction_id,
    p_comparison_extraction_id,
    p_expected_digest
  );

  PERFORM sales_security.lock_sales_handoff_review_context_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id,
    NULL
  );

  -- Re-check permissions after waiting for the project/pair locks.
  IF NOT public.test_has_permission(
    p_project_id,
    p_actor_user_id,
    'sales.handoff.create'
  ) OR (
    v_share_mode = 'BOUND_PAIR'
    AND NOT public.test_has_permission(
      p_project_id,
      p_actor_user_id,
      'file.read'
    )
  ) THEN
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  IF v_share_mode = 'BOUND_PAIR' THEN
    v_digest := public.test_snapshot_digest(
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id
    );
  END IF;

  SELECT
    receipt.response,
    receipt."actorUserId",
    receipt."projectId",
    receipt."operationType",
    receipt."payloadDigest"
  INTO
    v_receipt,
    v_receipt_actor_user_id,
    v_receipt_project_id,
    v_receipt_operation_type,
    v_receipt_payload_digest
  FROM public."test_command_receipt" AS receipt
  WHERE receipt."requestId" = p_request_id;
  IF FOUND THEN
    IF v_receipt_actor_user_id IS DISTINCT FROM p_actor_user_id
       OR v_receipt_project_id IS DISTINCT FROM p_project_id
       OR v_receipt_operation_type IS DISTINCT FROM
          'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE'
       OR v_receipt_payload_digest IS DISTINCT FROM v_payload_digest THEN
      RETURN QUERY SELECT
        'REQUEST_REUSE_MISMATCH',
        NULL::text,
        NULL::text,
        false,
        0;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      v_receipt->>'outcome',
      v_receipt->>'handoffId',
      v_receipt->>'snapshotId',
      true,
      coalesce((v_receipt->>'itemCount')::integer, 0);
    RETURN;
  END IF;

  IF v_share_mode = 'BOUND_PAIR'
     AND p_expected_digest IS DISTINCT FROM v_digest::text THEN
    v_response := jsonb_build_object(
      'outcome', 'SNAPSHOT_STALE',
      'handoffId', NULL,
      'snapshotId', NULL,
      'itemCount', 0
    );
    INSERT INTO public."test_command_receipt"
      (
        "requestId",
        "actorUserId",
        "projectId",
        "operationType",
        "payloadDigest",
        "response"
      )
    VALUES
      (
        p_request_id,
        p_actor_user_id,
        p_project_id,
        'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE',
        v_payload_digest,
        v_response
      );
    RETURN QUERY SELECT 'SNAPSHOT_STALE', NULL::text, NULL::text, false, 0;
    RETURN;
  END IF;

  SELECT
    handoff.id,
    snapshot.id,
    snapshot."shareMode",
    snapshot."baselineExtractionId",
    snapshot."comparisonExtractionId",
    snapshot."snapshotDigest"
  INTO
    v_existing_handoff_id,
    v_existing_snapshot_id,
    v_existing_mode,
    v_existing_baseline,
    v_existing_comparison,
    v_existing_digest
  FROM public."sales_handoff" AS handoff
  LEFT JOIN public."sales_handoff_review_snapshot" AS snapshot
    ON snapshot."handoffId" = handoff.id
  WHERE handoff."projectId" = p_project_id
    AND handoff."boundRequirementId" = p_requirement_id
    AND handoff."boundSelectionRunId" = p_selection_run_id
  FOR UPDATE OF handoff;

  IF FOUND THEN
    IF v_existing_mode = v_share_mode
       AND v_existing_baseline IS NOT DISTINCT FROM p_baseline_extraction_id
       AND v_existing_comparison IS NOT DISTINCT FROM p_comparison_extraction_id
       AND v_existing_digest IS NOT DISTINCT FROM v_digest THEN
      SELECT count(*)
      INTO v_item_count
      FROM public."sales_handoff_review_snapshot_item"
      WHERE "snapshotId" = v_existing_snapshot_id;
      v_response := jsonb_build_object(
        'outcome', 'OK',
        'handoffId', v_existing_handoff_id,
        'snapshotId', v_existing_snapshot_id,
        'itemCount', v_item_count
      );
      INSERT INTO public."test_command_receipt"
        (
          "requestId",
          "actorUserId",
          "projectId",
          "operationType",
          "payloadDigest",
          "response"
        )
      VALUES
        (
          p_request_id,
          p_actor_user_id,
          p_project_id,
          'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE',
          v_payload_digest,
          v_response
        );
      RETURN QUERY SELECT
        'OK',
        v_existing_handoff_id,
        v_existing_snapshot_id,
        true,
        v_item_count;
      RETURN;
    END IF;

    v_response := jsonb_build_object(
      'outcome', 'CONTEXT_EXISTS',
      'handoffId', v_existing_handoff_id,
      'snapshotId', v_existing_snapshot_id,
      'itemCount', NULL
    );
    INSERT INTO public."test_command_receipt"
      (
        "requestId",
        "actorUserId",
        "projectId",
        "operationType",
        "payloadDigest",
        "response"
      )
    VALUES
      (
        p_request_id,
        p_actor_user_id,
        p_project_id,
        'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE',
        v_payload_digest,
        v_response
      );
    RETURN QUERY SELECT
      'CONTEXT_EXISTS',
      v_existing_handoff_id,
      v_existing_snapshot_id,
      false,
      NULL::integer;
    RETURN;
  END IF;

  v_handoff_id := 'handoff-' || p_request_id;
  v_snapshot_id := 'snapshot-' || p_request_id;

  INSERT INTO public."sales_handoff"
    (
      "id",
      "projectId",
      "boundRequirementId",
      "boundSelectionRunId",
      "assignedToId"
    )
  VALUES
    (
      v_handoff_id,
      p_project_id,
      p_requirement_id,
      p_selection_run_id,
      p_assigned_to_id
    );

  INSERT INTO public."sales_handoff_review_snapshot"
    (
      "id",
      "handoffId",
      "projectId",
      "shareMode",
      "baselineExtractionId",
      "comparisonExtractionId",
      "snapshotDigest"
    )
  VALUES
    (
      v_snapshot_id,
      v_handoff_id,
      p_project_id,
      v_share_mode,
      p_baseline_extraction_id,
      p_comparison_extraction_id,
      v_digest
    );

  IF v_share_mode = 'BOUND_PAIR' THEN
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
    ),
    shared_items AS (
      SELECT *
      FROM latest_reviews
      WHERE "reviewStatus" = 'FOLLOW_UP_REQUIRED'
    )
    INSERT INTO public."sales_handoff_review_snapshot_item"
      (
        "id",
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
      v_snapshot_id || ':item:' || shared."fieldKey",
      v_snapshot_id,
      v_handoff_id,
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id,
      shared."id",
      shared."fieldKey",
      coalesce(label."fieldLabel", shared."fieldKey"),
      shared."revision",
      shared."reviewStatus"
    FROM shared_items AS shared
    LEFT JOIN public."test_field_label" AS label
      ON label."projectId" = p_project_id
     AND label."baselineExtractionId" = p_baseline_extraction_id
     AND label."comparisonExtractionId" = p_comparison_extraction_id
     AND label."fieldKey" = shared."fieldKey";
    GET DIAGNOSTICS v_item_count = ROW_COUNT;
  END IF;

  v_response := jsonb_build_object(
    'outcome', 'OK',
    'handoffId', v_handoff_id,
    'snapshotId', v_snapshot_id,
    'itemCount', v_item_count
  );
  INSERT INTO public."test_command_receipt"
    (
      "requestId",
      "actorUserId",
      "projectId",
      "operationType",
      "payloadDigest",
      "response"
    )
  VALUES
    (
      p_request_id,
      p_actor_user_id,
      p_project_id,
      'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE',
      v_payload_digest,
      v_response
    );

  RETURN QUERY SELECT
    'OK',
    v_handoff_id,
    v_snapshot_id,
    false,
    v_item_count;
END;
$fn$;

CREATE FUNCTION public.test_add_manual_review(
  p_review_id text,
  p_project_id text,
  p_baseline_extraction_id text,
  p_comparison_extraction_id text,
  p_field_key text,
  p_review_status public."DocumentDiffManualReviewStatus",
  p_note text,
  p_actor_user_id text,
  p_allowed boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_revision integer;
BEGIN
  IF NOT p_allowed THEN
    RAISE EXCEPTION 'review write forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM sales_security.lock_sales_handoff_review_context_v1(
    p_project_id,
    p_baseline_extraction_id,
    p_comparison_extraction_id,
    p_field_key
  );

  SELECT coalesce(max(review."revision"), 0) + 1
  INTO v_revision
  FROM public."document_diff_manual_review" AS review
  WHERE review."projectId" = p_project_id
    AND review."baselineExtractionId" = p_baseline_extraction_id
    AND review."comparisonExtractionId" = p_comparison_extraction_id
    AND review."fieldKey" = p_field_key;

  INSERT INTO public."document_diff_manual_review"
    (
      "id",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId",
      "fieldKey",
      "revision",
      "reviewStatus",
      "note",
      "actorUserId"
    )
  VALUES
    (
      p_review_id,
      p_project_id,
      p_baseline_extraction_id,
      p_comparison_extraction_id,
      p_field_key,
      v_revision,
      p_review_status,
      p_note,
      p_actor_user_id
    );

  RETURN v_revision;
END;
$fn$;

CREATE FUNCTION public.test_sales_read_snapshot(
  p_project_id text,
  p_handoff_id text,
  p_actor_user_id text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_assigned_to_id text;
  v_snapshot_id text;
  v_share_mode public."SalesHandoffReviewShareMode";
BEGIN
  IF NOT public.test_has_permission(
    p_project_id,
    p_actor_user_id,
    'sales.manage'
  ) AND NOT public.test_has_permission(
    p_project_id,
    p_actor_user_id,
    'project.manage'
  ) THEN
    RETURN QUERY SELECT 'FORBIDDEN', NULL::jsonb;
    RETURN;
  END IF;

  SELECT handoff."assignedToId", snapshot.id, snapshot."shareMode"
  INTO v_assigned_to_id, v_snapshot_id, v_share_mode
  FROM public."sales_handoff" AS handoff
  LEFT JOIN public."sales_handoff_review_snapshot" AS snapshot
    ON snapshot."handoffId" = handoff.id
  WHERE handoff.id = p_handoff_id
    AND handoff."projectId" = p_project_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND', NULL::jsonb;
    RETURN;
  END IF;

  IF NOT public.test_has_permission(
    p_project_id,
    p_actor_user_id,
    'project.manage'
  ) AND v_assigned_to_id IS DISTINCT FROM p_actor_user_id THEN
    RETURN QUERY SELECT 'FORBIDDEN', NULL::jsonb;
    RETURN;
  END IF;

  IF v_snapshot_id IS NULL THEN
    RETURN QUERY SELECT 'LEGACY_NO_SNAPSHOT', NULL::jsonb;
    RETURN;
  END IF;

  IF v_share_mode = 'NOT_SHARED' THEN
    RETURN QUERY SELECT 'NOT_SHARED', NULL::jsonb;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    'OK',
    jsonb_build_object(
      'items',
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'fieldLabel', item."fieldLabelSnapshot",
            'reviewStatus', item."reviewStatus"::text
          )
          ORDER BY item."fieldLabelSnapshot", item."fieldKey"
        ),
        '[]'::jsonb
      )
    )
  FROM public."sales_handoff_review_snapshot_item" AS item
  WHERE item."snapshotId" = v_snapshot_id;
END;
$fn$;
