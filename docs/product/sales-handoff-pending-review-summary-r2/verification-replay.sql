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
  NULL,
  true,
  false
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
  )::text,
  true,
  true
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
  NULL,
  true,
  false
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
  )::text,
  true,
  true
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
  )::text,
  true,
  true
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
  'req-shared',
  'sel-shared',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  )::text,
  false,
  true
) AS revoked_replay;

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
  )::text,
  true,
  true
) AS reauthorized_replay;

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
  )::text,
  true,
  true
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
  repeat('0', 64),
  true,
  true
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
  v_shared_mode public."SalesHandoffReviewShareMode";
  v_shared_digest char(64);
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
  IF v_item_count <> 1 THEN
    RAISE EXCEPTION 'shared handoff item count %, expected 1',
      v_item_count;
  END IF;

  SELECT "shareMode", "snapshotDigest"
  INTO v_shared_mode, v_shared_digest
  FROM public."sales_handoff_review_snapshot"
  WHERE "handoffId" = 'handoff-r-shared';

  IF v_shared_mode <> 'BOUND_PAIR' THEN
    RAISE EXCEPTION 'shared handoff changed to mode %',
      v_shared_mode;
  END IF;

  IF v_shared_digest <> public.test_snapshot_digest(
    'project-a',
    'extract-a-base',
    'extract-a-compare'
  ) THEN
    RAISE EXCEPTION 'shared handoff digest changed';
  END IF;

  SELECT payload
  INTO v_sales_payload
  FROM public.test_sales_read_snapshot(
    'project-a',
    'handoff-r-shared',
    'admin-a'
  )
  WHERE outcome = 'OK';

  IF v_sales_payload ? 'note'
     OR v_sales_payload ? 'sourceText'
     OR v_sales_payload ? 'fileVersionId'
     OR v_sales_payload ? 'downloadUrl'
     OR v_sales_payload::text LIKE '%INTERNAL_NOTE_MUST_NOT_ESCAPE%' THEN
    RAISE EXCEPTION 'sales payload leaked non-public data: %',
      v_sales_payload;
  END IF;

  IF v_sales_payload
     IS DISTINCT FROM
     '{"items":[{"fieldLabel":"预算上限","reviewStatus":"FOLLOW_UP_REQUIRED"}]}'::jsonb THEN
    RAISE EXCEPTION 'sales payload keys or values changed: %',
      v_sales_payload;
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
  ) AS shared_item_count;
