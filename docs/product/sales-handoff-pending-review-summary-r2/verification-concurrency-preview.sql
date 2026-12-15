\set ON_ERROR_STOP on
\timing on

CREATE TABLE public."test_preview_cache" (
  "requestId" text PRIMARY KEY,
  "projectId" text NOT NULL,
  "baselineExtractionId" text NOT NULL,
  "comparisonExtractionId" text NOT NULL,
  "snapshotDigest" char(64) NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO public."test_preview_cache"
  (
    "requestId",
    "projectId",
    "baselineExtractionId",
    "comparisonExtractionId",
    "snapshotDigest"
  )
VALUES
  (
    'r-concurrency',
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    public.test_snapshot_digest(
      'project-a',
      'extract-a-base',
      'extract-a-compare'
    )
  );

SELECT
  'PREVIEW_CAPTURED' AS result,
  "snapshotDigest"
FROM public."test_preview_cache"
WHERE "requestId" = 'r-concurrency';
