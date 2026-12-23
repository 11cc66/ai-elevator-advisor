CREATE TYPE "DocumentDiffManualReviewStatus" AS ENUM (
  'REVIEWED',
  'FOLLOW_UP_REQUIRED'
);

CREATE TABLE "document_diff_manual_review" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "baselineExtractionId" TEXT NOT NULL,
  "comparisonExtractionId" TEXT NOT NULL,
  "fieldKey" VARCHAR(100) NOT NULL,
  "revision" INTEGER NOT NULL,
  "reviewStatus" "DocumentDiffManualReviewStatus" NOT NULL,
  "note" TEXT,
  "actorUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "document_diff_manual_review_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "document_diff_manual_review_versions_distinct_check"
    CHECK ("baselineExtractionId" <> "comparisonExtractionId"),
  CONSTRAINT "document_diff_manual_review_revision_positive_check"
    CHECK ("revision" > 0),
  CONSTRAINT "document_diff_manual_review_field_key_nonempty_check"
    CHECK (length(btrim("fieldKey")) > 0),
  CONSTRAINT "document_diff_manual_review_note_length_check"
    CHECK ("note" IS NULL OR length("note") <= 4000)
);

CREATE UNIQUE INDEX
  "document_diff_manual_review_project_pair_field_revision_key"
ON "document_diff_manual_review"(
  "projectId",
  "baselineExtractionId",
  "comparisonExtractionId",
  "fieldKey",
  "revision"
);

CREATE INDEX
  "document_diff_manual_review_project_pair_createdAt_idx"
ON "document_diff_manual_review"(
  "projectId",
  "baselineExtractionId",
  "comparisonExtractionId",
  "createdAt"
);

CREATE INDEX "document_diff_manual_review_actorUserId_createdAt_idx"
ON "document_diff_manual_review"("actorUserId", "createdAt");

ALTER TABLE "document_diff_manual_review"
  ADD CONSTRAINT "document_diff_manual_review_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "document_diff_manual_review"
  ADD CONSTRAINT "document_diff_manual_review_baselineExtractionId_fkey"
  FOREIGN KEY ("baselineExtractionId") REFERENCES "file_extraction"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "document_diff_manual_review"
  ADD CONSTRAINT "document_diff_manual_review_comparisonExtractionId_fkey"
  FOREIGN KEY ("comparisonExtractionId") REFERENCES "file_extraction"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "document_diff_manual_review"
  ADD CONSTRAINT "document_diff_manual_review_actorUserId_fkey"
  FOREIGN KEY ("actorUserId") REFERENCES "user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION "protect_document_diff_manual_review"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'document_diff_manual_review is append-only'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'unsupported document_diff_manual_review operation'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."baselineExtractionId" = NEW."comparisonExtractionId" THEN
    RAISE EXCEPTION 'baseline and comparison extraction must differ'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "file_extraction" AS extraction_record
    INNER JOIN "file_version" AS version_record
      ON version_record."id" = extraction_record."fileVersionId"
    INNER JOIN "file" AS file_record
      ON file_record."id" = version_record."fileId"
    WHERE extraction_record."id" = NEW."baselineExtractionId"
      AND extraction_record."status" = 'COMPLETED'
      AND version_record."detectedMimeType" = 'application/pdf'
      AND file_record."projectId" = NEW."projectId"
  ) THEN
    RAISE EXCEPTION 'baseline extraction does not belong to project'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "file_extraction" AS extraction_record
    INNER JOIN "file_version" AS version_record
      ON version_record."id" = extraction_record."fileVersionId"
    INNER JOIN "file" AS file_record
      ON file_record."id" = version_record."fileId"
    WHERE extraction_record."id" = NEW."comparisonExtractionId"
      AND extraction_record."status" = 'COMPLETED'
      AND version_record."detectedMimeType" = 'application/pdf'
      AND file_record."projectId" = NEW."projectId"
  ) THEN
    RAISE EXCEPTION 'comparison extraction does not belong to project'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM "extraction_field"
    WHERE "extractionId" IN (
      NEW."baselineExtractionId",
      NEW."comparisonExtractionId"
    )
      AND "fieldKey" = NEW."fieldKey"
  ) THEN
    RAISE EXCEPTION 'field key is not present in either extraction'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "document_diff_manual_review_append_only"
BEFORE INSERT OR UPDATE OR DELETE
ON "document_diff_manual_review"
FOR EACH ROW
EXECUTE FUNCTION "protect_document_diff_manual_review"();

CREATE TRIGGER "document_diff_manual_review_no_truncate"
BEFORE TRUNCATE
ON "document_diff_manual_review"
FOR EACH STATEMENT
EXECUTE FUNCTION "protect_document_diff_manual_review"();

COMMENT ON TABLE "document_diff_manual_review" IS
  'Append-only manual review ledger scoped to one project and exact PDF extraction pair';
