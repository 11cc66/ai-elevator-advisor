\set ON_ERROR_STOP on

CREATE FUNCTION public.test_assert_fails(
  p_sql text,
  p_expected_sqlstate text
)
RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_sqlstate text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
    IF v_sqlstate <> p_expected_sqlstate THEN
      RAISE EXCEPTION
        'expected SQLSTATE %, received % for %',
        p_expected_sqlstate,
        v_sqlstate,
        p_sql;
    END IF;
    RAISE NOTICE 'PASS expected SQLSTATE % for %',
      p_expected_sqlstate,
      p_sql;
    RETURN;
  END;

  RAISE EXCEPTION
    'expected SQLSTATE % but statement succeeded: %',
    p_expected_sqlstate,
    p_sql;
END;
$fn$;

INSERT INTO public."sales_handoff"
  ("id", "projectId", "boundRequirementId", "boundSelectionRunId", "assignedToId")
VALUES
  ('constraint-handoff-a', 'project-a', 'constraint-req-a', 'constraint-sel-a', 'sales-assigned-a'),
  ('constraint-handoff-b', 'project-b', 'constraint-req-b', 'constraint-sel-b', 'sales-assigned-b'),
  ('constraint-handoff-free-1', 'project-a', 'constraint-req-free-1', 'constraint-sel-free-1', 'sales-assigned-a'),
  ('constraint-handoff-free-2', 'project-a', 'constraint-req-free-2', 'constraint-sel-free-2', 'sales-assigned-a'),
  ('constraint-handoff-free-3', 'project-a', 'constraint-req-free-3', 'constraint-sel-free-3', 'sales-assigned-a'),
  ('constraint-handoff-free-4', 'project-a', 'constraint-req-free-4', 'constraint-sel-free-4', 'sales-assigned-a'),
  ('constraint-handoff-free-5', 'project-a', 'constraint-req-free-5', 'constraint-sel-free-5', 'sales-assigned-a');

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
SELECT
  'constraint-snapshot-a',
  'constraint-handoff-a',
  'project-a',
  'BOUND_PAIR',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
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
SELECT
  'constraint-snapshot-free-items',
  'constraint-handoff-free-4',
  'project-a',
  'BOUND_PAIR',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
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
SELECT
  'constraint-snapshot-reversed',
  'constraint-handoff-free-5',
  'project-a',
  'BOUND_PAIR',
  'extract-a-compare',
  'extract-a-base',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-compare',
    'extract-a-base'
  );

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
VALUES
  (
    'constraint-item-a',
    'constraint-snapshot-a',
    'constraint-handoff-a',
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'review-a-budget-1',
    'budgetMax',
    '预算上限',
    1,
    'FOLLOW_UP_REQUIRED'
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
    'constraint-not-shared',
    'constraint-handoff-b',
    'project-b',
    'NOT_SHARED',
    NULL,
    NULL,
    NULL
  );

SELECT public.test_assert_fails(
  $$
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
        'bad-cross-project-handoff',
        'constraint-handoff-free-1',
        'project-b',
        'NOT_SHARED',
        NULL,
        NULL,
        NULL
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
        'bad-cross-project-extraction',
        'constraint-handoff-free-2',
        'project-a',
        'BOUND_PAIR',
        'extract-b-base',
        'extract-a-compare',
        repeat('a', 64)
      )
  $$,
  '23514'
);

SELECT public.test_assert_fails(
  $$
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
        'bad-not-shared-pair',
        'constraint-handoff-free-3',
        'project-a',
        'NOT_SHARED',
        'extract-a-base',
        'extract-a-compare',
        NULL
      )
  $$,
  '23514'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-cross-project-review',
        'constraint-snapshot-free-items',
        'constraint-handoff-free-4',
        'project-a',
        'extract-a-base',
        'extract-a-compare',
        'review-b-budget-1',
        'budgetMax',
        '预算上限',
        1,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-reversed-pair',
        'constraint-snapshot-reversed',
        'constraint-handoff-free-5',
        'project-a',
        'extract-a-compare',
        'extract-a-base',
        'review-a-budget-1',
        'budgetMax',
        '预算上限',
        1,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-field-key',
        'constraint-snapshot-free-items',
        'constraint-handoff-free-4',
        'project-a',
        'extract-a-base',
        'extract-a-compare',
        'review-a-budget-1',
        'floorCount',
        '楼层数量',
        1,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-revision',
        'constraint-snapshot-free-items',
        'constraint-handoff-free-4',
        'project-a',
        'extract-a-base',
        'extract-a-compare',
        'review-a-budget-1',
        'reviewRevisionProbe',
        '复核修订探针',
        2,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-reviewed-status',
        'constraint-snapshot-free-items',
        'constraint-handoff-free-4',
        'project-a',
        'extract-a-base',
        'extract-a-compare',
        'review-a-floor-1',
        'externalInstallationAllowed',
        '是否允许外装',
        1,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23503'
);

SELECT public.test_assert_fails(
  $$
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
    VALUES
      (
        'bad-not-shared-item',
        'constraint-not-shared',
        'constraint-handoff-b',
        'project-b',
        'extract-b-base',
        'extract-b-compare',
        'review-b-budget-1',
        'budgetMax',
        '预算上限',
        1,
        'FOLLOW_UP_REQUIRED'
      )
  $$,
  '23514'
);

SELECT public.test_assert_fails(
  $$
    UPDATE public."sales_handoff_review_snapshot"
    SET "snapshotDigest" = repeat('b', 64)
    WHERE "id" = 'constraint-snapshot-a'
  $$,
  '42501'
);

SELECT public.test_assert_fails(
  $$
    DELETE FROM public."sales_handoff_review_snapshot_item"
    WHERE "id" = 'constraint-item-a'
  $$,
  '42501'
);

SELECT public.test_assert_fails(
  'TRUNCATE public."sales_handoff_review_snapshot_item"',
  '42501'
);

SELECT public.test_assert_fails(
  'TRUNCATE public."sales_handoff_review_snapshot"',
  '0A000'
);

SELECT public.test_assert_fails(
  $$
    INSERT INTO public."sales_handoff"
      ("id", "projectId", "boundRequirementId", "boundSelectionRunId", "assignedToId")
    VALUES
      (
        'duplicate-context-handoff',
        'project-a',
        'constraint-req-a',
        'constraint-sel-a',
        NULL
      )
  $$,
  '23505'
);

SELECT
  'CONSTRAINT_MATRIX_PASS' AS result,
  (
    SELECT count(*)
    FROM public."sales_handoff_review_snapshot"
    WHERE "id" LIKE 'bad-%'
  ) AS unexpected_bad_headers,
  (
    SELECT count(*)
    FROM public."sales_handoff_review_snapshot_item"
    WHERE "id" LIKE 'bad-%'
  ) AS unexpected_bad_items;
