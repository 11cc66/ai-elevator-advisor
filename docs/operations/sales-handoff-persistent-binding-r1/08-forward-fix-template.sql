-- Candidate-only template for a defect discovered after Contract committed.
-- Never recreate sales_handoff_projectId_key and never restore a writer that
-- targets it. Execute only with a separately approved incident change.

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $precheck$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'sales_handoff_projectId_key'
  ) THEN
    RAISE EXCEPTION 'unexpected pre-contract database state';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'sales_handoff_project_context_key'
  ) THEN
    RAISE EXCEPTION 'exact-context unique is missing';
  END IF;
END;
$precheck$;

-- Review and insert the incident-specific forward repair here. It must preserve
-- every bound handoff, legacy handoff, note and private audit/claim receipt.

COMMIT;
