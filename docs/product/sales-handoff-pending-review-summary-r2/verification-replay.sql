\set ON_ERROR_STOP on

SELECT public.test_create_handoff_snapshot(
  'r-not-shared-no-file',
  'customer-no-file',
  'project-a',
  'req-not-shared-no-file',
  'sel-not-shared-no-file',
  'sales-assigned-a',
  NULL,
  NULL,
  NULL
) AS not_shared_without_file_read;

SELECT public.test_create_handoff_snapshot(
  'r-shared-no-file',
  'customer-no-file',
  'project-a',
  'req-shared-no-file',
  'sel-shared-no-file',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text
) AS shared_without_file_read;

SELECT public.test_create_handoff_snapshot(
  'r-not-shared',
  'customer-a',
  'project-a',
  'req-not-shared',
  'sel-not-shared',
  'sales-assigned-a',
  NULL,
  NULL,
  NULL
) AS not_shared_create;

SELECT public.test_create_handoff_snapshot(
  'r-empty',
  'customer-a',
  'project-a',
  'req-empty',
  'sel-empty',
  'sales-assigned-a',
  'extract-a-other-base',
  'extract-a-other-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-other-base',
    'extract-a-other-compare'
  )::text
) AS empty_create;

SELECT public.test_create_handoff_snapshot(
  'r-shared',
  'customer-a',
  'project-a',
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text
) AS shared_create;

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-not-shared',
  'sales-assigned-a'
);

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-empty',
  'sales-assigned-a'
);

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-assigned-a'
);

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-other-a'
);

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'admin-a'
);

SELECT * FROM public.test_create_handoff_snapshot(
  'r-shared',
  'customer-a',
  'project-a',
  'req-shared-different',
  'sel-shared-different',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text
) AS request_reuse_mismatch;

DELETE FROM public."project_permission"
WHERE "projectId" = 'project-a'
  AND "userId" = 'customer-a'
  AND "permissionCode" = 'sales.handoff.create';

SELECT * FROM public.test_create_handoff_snapshot(
  'r-shared',
  'customer-a',
  'project-a',
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text
) AS revoked_replay;

INSERT INTO public."project_permission"
  ("projectId", "userId", "permissionCode")
VALUES
  ('project-a', 'customer-a', 'sales.handoff.create');

SELECT public.test_add_manual_review(
  'review-a-budget-2',
  'project-a',
  'extract-a-base',
  'extract-a-compare',
  'budgetMax',
  'REVIEWED',
  'LATER_REVISION_MUST_NOT_CHANGE_RECEIPT',
  'customer-a',
  true
) AS later_revision;

SELECT * FROM public.test_create_handoff_snapshot(
  'r-shared',
  'customer-a',
  'project-a',
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  (
    SELECT "snapshotDigest"::text
    FROM public."sales_handoff_review_snapshot"
    WHERE "id" = 'snapshot-r-shared'
  )
) AS reauthorized_replay_after_new_revision;

SELECT * FROM public.test_create_handoff_snapshot(
  'r-different-choice',
  'customer-a',
  'project-a',
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-other-base',
  'extract-a-other-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-other-base',
    'extract-a-other-compare'
  )::text
) AS different_choice;

SELECT * FROM public.test_create_handoff_snapshot(
  'r-different-digest',
  'customer-a',
  'project-a',
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  repeat('0', 64)
) AS different_digest;

UPDATE public."sales_handoff"
SET "assignedToId" = 'sales-other-a'
WHERE "id" = 'handoff-r-shared';

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-assigned-a'
) AS old_assignee_after_reassignment;

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-other-a'
) AS new_assignee_after_reassignment;

DELETE FROM public."project_permission"
WHERE "projectId" = 'project-a'
  AND "userId" = 'sales-other-a'
  AND "permissionCode" = 'sales.manage';

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-other-a'
) AS assignee_after_permission_revoke;

INSERT INTO public."project_permission"
  ("projectId", "userId", "permissionCode")
VALUES
  ('project-a', 'sales-other-a', 'sales.manage');

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-r-shared',
  'sales-other-a'
) AS assignee_after_permission_restore;

INSERT INTO public."sales_handoff"
  ("id", "projectId", "boundRequirementId", "boundSelectionRunId", "assignedToId")
VALUES
  ('handoff-legacy', 'project-a', 'req-legacy', 'sel-legacy', 'sales-other-a');

SELECT * FROM public.test_sales_read_snapshot(
  'project-a',
  'handoff-legacy',
  'sales-other-a'
) AS legacy_without_snapshot;

DO $assert$
DECLARE
  v_sales_payload jsonb;
  v_snapshot_count integer;
  v_item_count integer;
  v_later_item_count integer;
  v_shared_mode public."SalesHandoffReviewShareMode";
  v_shared_digest char(64);
  v_current_digest char(64);
  v_receipt_actor text;
  v_receipt_project text;
  v_receipt_operation text;
  v_receipt_digest char(64);
  v_expected_receipt_digest char(64);
BEGIN
  SELECT count(*)
  INTO v_snapshot_count
  FROM public."sales_handoff_review_snapshot"
  WHERE "handoffId" = 'handoff-r-shared';
  IF v_snapshot_count <> 1 THEN
    RAISE EXCEPTION 'shared handoff snapshot count %, expected 1',
      v_snapshot_count;
  END IF;

  SELECT count(*)
  INTO v_item_count
  FROM public."sales_handoff_review_snapshot_item"
  WHERE "snapshotId" = 'snapshot-r-shared';
  IF v_item_count <> 2 THEN
    RAISE EXCEPTION 'shared handoff item count %, expected 2',
      v_item_count;
  END IF;

  SELECT count(*)
  INTO v_later_item_count
  FROM public."sales_handoff_review_snapshot_item"
  WHERE "snapshotId" = 'snapshot-r-shared'
    AND "fieldKey" = 'budgetMax'
    AND "reviewRevision" = 2;
  IF v_later_item_count <> 0 THEN
    RAISE EXCEPTION 'later revision entered existing snapshot';
  END IF;

  SELECT "shareMode", "snapshotDigest"
  INTO v_shared_mode, v_shared_digest
  FROM public."sales_handoff_review_snapshot"
  WHERE "handoffId" = 'handoff-r-shared';

  IF v_shared_mode <> 'BOUND_PAIR' THEN
    RAISE EXCEPTION 'shared handoff changed to mode %',
      v_shared_mode;
  END IF;

  v_current_digest := public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  );
  IF v_shared_digest = v_current_digest THEN
    RAISE EXCEPTION 'later review did not change current digest';
  END IF;

  SELECT payload
  INTO v_sales_payload
  FROM public.test_sales_read_snapshot(
    'project-a',
    'handoff-r-shared',
    'admin-a'
  )
  WHERE outcome = 'OK';

  IF v_sales_payload->'items'
       @> '[{"fieldLabel":"预算上限","reviewStatus":"FOLLOW_UP_REQUIRED"}]'::jsonb
     IS NOT TRUE
     OR v_sales_payload->'items'
       @> '[{"fieldLabel":"现场条件","reviewStatus":"FOLLOW_UP_REQUIRED"}]'::jsonb
       IS NOT TRUE
     OR jsonb_array_length(v_sales_payload->'items') <> 2 THEN
    RAISE EXCEPTION 'sales payload items changed: %',
      v_sales_payload;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_sales_payload->'items') AS item
    CROSS JOIN LATERAL jsonb_object_keys(item) AS key
    WHERE key NOT IN ('fieldLabel', 'reviewStatus')
  ) OR v_sales_payload::text LIKE '%INTERNAL_%'
     OR v_sales_payload ? 'note'
     OR v_sales_payload ? 'sourceText'
     OR v_sales_payload ? 'fileVersionId'
     OR v_sales_payload ? 'downloadUrl' THEN
    RAISE EXCEPTION 'sales payload leaked non-public data: %',
      v_sales_payload;
  END IF;

  SELECT
    "actorUserId",
    "projectId",
    "operationType",
    "payloadDigest"
  INTO
    v_receipt_actor,
    v_receipt_project,
    v_receipt_operation,
    v_receipt_digest
  FROM public."test_command_receipt"
  WHERE "requestId" = 'r-shared';

  IF v_receipt_actor <> 'customer-a'
     OR v_receipt_project <> 'project-a'
     OR v_receipt_operation <> 'SALES_HANDOFF_REVIEW_SNAPSHOT_CREATE' THEN
    RAISE EXCEPTION 'receipt identity mismatch';
  END IF;

  v_expected_receipt_digest :=
    public.test_handoff_snapshot_payload_digest(
      'customer-a',
      'project-a',
      'req-shared',
      'sel-shared',
      'BOUND_PAIR',
      'extract-a-base',
      'extract-a-compare',
      v_shared_digest::text
    );
  IF v_receipt_digest <> v_expected_receipt_digest THEN
    RAISE EXCEPTION 'receipt payload digest mismatch';
  END IF;
END;
$assert$;

SELECT
  'REPLAY_AND_READ_PASS' AS result,
  (
    SELECT count(*)
    FROM public."sales_handoff_review_snapshot"
    WHERE "handoffId" = 'handoff-r-shared'
  ) AS shared_snapshot_count,
  (
    SELECT count(*)
    FROM public."sales_handoff_review_snapshot_item"
    WHERE "snapshotId" = 'snapshot-r-shared'
  ) AS shared_item_count,
  (
    SELECT count(*)
    FROM public."test_command_receipt"
    WHERE "requestId" = 'r-shared'
  ) AS receipt_count;
