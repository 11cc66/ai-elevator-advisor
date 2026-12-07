\set ON_ERROR_STOP on
\timing on

BEGIN;

SELECT public.test_add_manual_review(
  'review-a-site-2',
  'project-a',
  'extract-a-base',
  'extract-a-compare',
  'siteConditions',
  'REVIEWED',
  'CONCURRENT_REVISION_MUST_NOT_ESCAPE',
  'customer-a',
  true
) AS committed_revision;

SELECT pg_sleep(6);

COMMIT;
