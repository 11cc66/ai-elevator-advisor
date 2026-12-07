\set ON_ERROR_STOP on
\timing on

SELECT * FROM public.test_create_handoff_snapshot(
  'r-concurrency',
  'customer-a',
  'project-a',
  'req-concurrency',
  'sel-concurrency',
  'sales-assigned-a',
  'extract-a-base',
  'extract-a-compare',
  (
    SELECT "snapshotDigest"::text
    FROM public."test_preview_cache"
    WHERE "requestId" = 'r-concurrency'
  ),
  true,
  true
) AS stale_submit;
