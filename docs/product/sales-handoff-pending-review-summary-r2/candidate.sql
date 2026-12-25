-- Sales handoff review snapshot R2 candidate.
-- Apply only after the existing sales handoff, project, file and manual-review
-- schema is present. This file does not grant runtime privileges.

BEGIN;

DO $precheck$
BEGIN
  IF to_regclass('public."sales_handoff"') IS NULL
     OR to_regclass('public."project"') IS NULL
     OR to_regclass('public."document_diff_manual_review"') IS NULL
     OR to_regclass('public."file_extraction"') IS NULL
     OR to_regclass('public."file_version"') IS NULL
     OR to_regclass('public."file"') IS NULL THEN
    RAISE EXCEPTION 'required sales/file/manual-review relations are missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$precheck$;

CREATE TYPE public."SalesHandoffReviewShareMode" AS ENUM (
  'NOT_SHARED',
  'BOUND_PAIR'
);

CREATE TABLE public."sales_handoff_review_snapshot" (
  "id" text PRIMARY KEY,
  "handoffId" text NOT NULL,
  "projectId" text NOT NULL,
  "shareMode" public."SalesHandoffReviewShareMode" NOT NULL,
  "baselineExtractionId" text,
  "comparisonExtractionId" text,
  "snapshotDigest" char(64),
  "creationTransactionId" bigint NOT NULL DEFAULT txid_current(),
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT "sales_handoff_review_snapshot_handoff_key"
    UNIQUE ("handoffId"),
  CONSTRAINT "sales_handoff_review_snapshot_identity_key"
    UNIQUE (
      "id",
      "handoffId",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId"
    ),
  CONSTRAINT "sales_handoff_review_snapshot_mode_check"
    CHECK (
      (
        "shareMode" = 'NOT_SHARED'
        AND "baselineExtractionId" IS NULL
        AND "comparisonExtractionId" IS NULL
        AND "snapshotDigest" IS NULL
      )
      OR
      (
        "shareMode" = 'BOUND_PAIR'
        AND "baselineExtractionId" IS NOT NULL
        AND "comparisonExtractionId" IS NOT NULL
        AND "baselineExtractionId" <> "comparisonExtractionId"
        AND "snapshotDigest" ~ '^[0-9a-f]{64}$'
      )
    ),
  CONSTRAINT "sales_handoff_review_snapshot_handoff_project_fkey"
    FOREIGN KEY ("handoffId", "projectId")
    REFERENCES public."sales_handoff" ("id", "projectId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX
  "document_diff_manual_review_snapshot_binding_key"
ON public."document_diff_manual_review" (
  "id",
  "projectId",
  "baselineExtractionId",
  "comparisonExtractionId",
  "fieldKey",
  "revision",
  "reviewStatus"
);

CREATE TABLE public."sales_handoff_review_snapshot_item" (
  "id" text PRIMARY KEY,
  "snapshotId" text NOT NULL,
  "handoffId" text NOT NULL,
  "projectId" text NOT NULL,
  "baselineExtractionId" text NOT NULL,
  "comparisonExtractionId" text NOT NULL,
  "manualReviewId" text NOT NULL,
  "fieldKey" varchar(100) NOT NULL,
  "fieldLabelSnapshot" varchar(160) NOT NULL,
  "reviewRevision" integer NOT NULL,
  "reviewStatus" public."DocumentDiffManualReviewStatus" NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT "sales_handoff_review_snapshot_item_snapshot_field_key"
    UNIQUE ("snapshotId", "fieldKey"),
  CONSTRAINT "sales_handoff_review_snapshot_item_field_key_check"
    CHECK (length(btrim("fieldKey")) > 0),
  CONSTRAINT "sales_handoff_review_snapshot_item_field_label_check"
    CHECK (length(btrim("fieldLabelSnapshot")) > 0),
  CONSTRAINT "sales_handoff_review_snapshot_item_revision_check"
    CHECK ("reviewRevision" > 0),
  CONSTRAINT "sales_handoff_review_snapshot_item_status_check"
    CHECK ("reviewStatus" = 'FOLLOW_UP_REQUIRED'),
  CONSTRAINT "sales_handoff_review_snapshot_item_snapshot_fkey"
    FOREIGN KEY (
      "snapshotId",
      "handoffId",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId"
    )
    REFERENCES public."sales_handoff_review_snapshot" (
      "id",
      "handoffId",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId"
    )
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sales_handoff_review_snapshot_item_review_fkey"
    FOREIGN KEY (
      "manualReviewId",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId",
      "fieldKey",
      "reviewRevision",
      "reviewStatus"
    )
    REFERENCES public."document_diff_manual_review" (
      "id",
      "projectId",
      "baselineExtractionId",
      "comparisonExtractionId",
      "fieldKey",
      "revision",
      "reviewStatus"
    )
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION sales_security.guard_sales_handoff_review_snapshot_v1()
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

CREATE FUNCTION sales_security.guard_sales_handoff_review_snapshot_item_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_creation_transaction_id bigint;
  v_share_mode public."SalesHandoffReviewShareMode";
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'sales handoff review snapshot items are append-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'unsupported snapshot item operation'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."reviewStatus" <> 'FOLLOW_UP_REQUIRED' THEN
    RAISE EXCEPTION 'only FOLLOW_UP_REQUIRED items can be shared'
      USING ERRCODE = '23514';
  END IF;

  SELECT
    snapshot."creationTransactionId",
    snapshot."shareMode"
  INTO
    v_creation_transaction_id,
    v_share_mode
  FROM public."sales_handoff_review_snapshot" AS snapshot
  WHERE snapshot.id = NEW."snapshotId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'snapshot item requires an existing snapshot'
      USING ERRCODE = '23503';
  END IF;

  IF v_share_mode <> 'BOUND_PAIR' THEN
    RAISE EXCEPTION 'snapshot item requires a BOUND_PAIR snapshot'
      USING ERRCODE = '23514';
  END IF;

  IF v_creation_transaction_id IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION 'snapshot is sealed after its creation transaction commits'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "sales_handoff_review_snapshot_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON public."sales_handoff_review_snapshot"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_sales_handoff_review_snapshot_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_no_truncate"
BEFORE TRUNCATE
ON public."sales_handoff_review_snapshot"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_sales_handoff_review_snapshot_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_item_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON public."sales_handoff_review_snapshot_item"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_sales_handoff_review_snapshot_item_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_item_no_truncate"
BEFORE TRUNCATE
ON public."sales_handoff_review_snapshot_item"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_sales_handoff_review_snapshot_item_v1();

CREATE FUNCTION sales_security.sales_handoff_review_pair_lock_key_v1(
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

CREATE FUNCTION sales_security.sales_handoff_review_field_lock_key_v1(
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

CREATE FUNCTION sales_security.lock_sales_handoff_review_context_v1(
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

  -- Canonical order: Project row lock -> pair advisory lock -> field advisory.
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

COMMENT ON TABLE public."sales_handoff_review_snapshot" IS
  'Immutable per-handoff review sharing mode and exact ordered extraction pair';

COMMENT ON TABLE public."sales_handoff_review_snapshot_item" IS
  'Immutable FOLLOW_UP_REQUIRED field snapshot bound to an exact manual review revision';

COMMIT;
