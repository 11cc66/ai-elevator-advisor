\set ON_ERROR_STOP on
\timing on

DO $assert$
DECLARE
  v_handoff_count integer;
  v_snapshot_count integer;
  v_item_count integer;
  v_latest_revision integer;
  v_latest_status public."DocumentDiffManualReviewStatus";
  v_receipt jsonb;
BEGIN
  SELECT count(*)
  INTO v_handoff_count
  FROM public."sales_handoff"
  WHERE "projectId" = 'project-a'
    AND "boundRequirementId" = 'req-concurrency'
    AND "boundSelectionRunId" = 'sel-concurrency';
  IF v_handoff_count <> 0 THEN
    RAISE EXCEPTION 'stale submit created % handoffs', v_handoff_count;
  END IF;

  SELECT count(*)
  INTO v_snapshot_count
  FROM public."sales_handoff_review_snapshot"
  WHERE "handoffId" = 'handoff-r-concurrency';
  IF v_snapshot_count <> 0 THEN
    RAISE EXCEPTION 'stale submit created % snapshots', v_snapshot_count;
  END IF;

  SELECT count(*)
  INTO v_item_count
  FROM public."sales_handoff_review_snapshot_item"
  WHERE "handoffId" = 'handoff-r-concurrency';
  IF v_item_count <> 0 THEN
    RAISE EXCEPTION 'stale submit created % snapshot items', v_item_count;
  END IF;

  SELECT "revision", "reviewStatus"
  INTO v_latest_revision, v_latest_status
  FROM public."document_diff_manual_review"
  WHERE "projectId" = 'project-a'
    AND "baselineExtractionId" = 'extract-a-base'
    AND "comparisonExtractionId" = 'extract-a-compare'
    AND "fieldKey" = 'siteConditions'
  ORDER BY "revision" DESC
  LIMIT 1;
  IF v_latest_revision <> 2 OR v_latest_status <> 'REVIEWED' THEN
    RAISE EXCEPTION 'unexpected latest review %, %',
      v_latest_revision,
      v_latest_status;
  END IF;

  SELECT "response"
  INTO v_receipt
  FROM public."test_command_receipt"
  WHERE "requestId" = 'r-concurrency';
  IF v_receipt->>'outcome' <> 'SNAPSHOT_STALE' THEN
    RAISE EXCEPTION 'unexpected stale receipt %', v_receipt;
  END IF;
END;
$assert$;

SELECT * FROM public.test_create_handoff_snapshot(
  'r-concurrency-retry',
  'customer-a',
  'project-a',
  'req-concurrency',
  'sel-concurrency',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text
) AS refreshed_submit;

DO $assert_refreshed$
DECLARE
  v_item_count integer;
BEGIN
  SELECT count(*)
  INTO v_item_count
  FROM public."sales_handoff_review_snapshot_item"
  WHERE "snapshotId" = 'snapshot-r-concurrency-retry';
  IF v_item_count <> 0 THEN
    RAISE EXCEPTION 'refreshed snapshot item count %, expected 0',
      v_item_count;
  END IF;
END;
$assert_refreshed$;

SELECT
  'CONCURRENCY_STALE_PASS' AS result,
  (
    SELECT count(*)
    FROM public."sales_handoff_review_snapshot_item"
    WHERE "snapshotId" = 'snapshot-r-concurrency-retry'
  ) AS refreshed_item_count;
