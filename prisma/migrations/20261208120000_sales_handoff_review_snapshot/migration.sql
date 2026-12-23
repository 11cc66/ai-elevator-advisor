CREATE TYPE "SalesHandoffReviewShareMode" AS ENUM (
  'NOT_SHARED',
  'BOUND_PAIR'
);

CREATE UNIQUE INDEX
  "document_diff_manual_review_snapshot_binding_key"
ON "document_diff_manual_review" (
  "id",
  "projectId",
  "baselineExtractionId",
  "comparisonExtractionId",
  "fieldKey",
  "revision",
  "reviewStatus"
);

CREATE TABLE "sales_handoff_review_snapshot" (
  "id" TEXT NOT NULL,
  "handoffId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "shareMode" "SalesHandoffReviewShareMode" NOT NULL,
  "baselineExtractionId" TEXT,
  "comparisonExtractionId" TEXT,
  "snapshotDigest" CHAR(64),
  "creationTransactionId" BIGINT NOT NULL DEFAULT txid_current(),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "sales_handoff_review_snapshot_pkey"
    PRIMARY KEY ("id"),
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
    REFERENCES "sales_handoff" ("id", "projectId")
    ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE "sales_handoff_review_snapshot_item" (
  "id" TEXT NOT NULL,
  "snapshotId" TEXT NOT NULL,
  "handoffId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "baselineExtractionId" TEXT NOT NULL,
  "comparisonExtractionId" TEXT NOT NULL,
  "manualReviewId" TEXT NOT NULL,
  "fieldKey" VARCHAR(100) NOT NULL,
  "fieldLabelSnapshot" VARCHAR(160) NOT NULL,
  "reviewRevision" INTEGER NOT NULL,
  "reviewStatus" "DocumentDiffManualReviewStatus" NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "sales_handoff_review_snapshot_item_pkey"
    PRIMARY KEY ("id"),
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
    REFERENCES "sales_handoff_review_snapshot" (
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
    REFERENCES "document_diff_manual_review" (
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

CREATE FUNCTION public.guard_sales_handoff_review_snapshot_v1()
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

  NEW."creationTransactionId" := txid_current();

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

CREATE FUNCTION public.guard_sales_handoff_review_snapshot_item_v1()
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
EXECUTE FUNCTION public.guard_sales_handoff_review_snapshot_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_no_truncate"
BEFORE TRUNCATE
ON public."sales_handoff_review_snapshot"
FOR EACH STATEMENT
EXECUTE FUNCTION public.guard_sales_handoff_review_snapshot_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_item_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON public."sales_handoff_review_snapshot_item"
FOR EACH ROW
EXECUTE FUNCTION public.guard_sales_handoff_review_snapshot_item_v1();

CREATE TRIGGER "sales_handoff_review_snapshot_item_no_truncate"
BEFORE TRUNCATE
ON public."sales_handoff_review_snapshot_item"
FOR EACH STATEMENT
EXECUTE FUNCTION public.guard_sales_handoff_review_snapshot_item_v1();

COMMENT ON TABLE public."sales_handoff_review_snapshot" IS
  'Immutable per-handoff review sharing mode and exact ordered extraction pair';

COMMENT ON TABLE public."sales_handoff_review_snapshot_item" IS
  'Immutable FOLLOW_UP_REQUIRED field snapshot bound to an exact manual review revision';
