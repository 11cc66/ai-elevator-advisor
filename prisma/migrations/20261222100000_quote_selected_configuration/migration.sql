BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public."quotation_draft_version"
  ADD COLUMN "selectedProductId" VARCHAR(128),
  ADD COLUMN "selectedSpecificationVersion" INTEGER,
  ADD COLUMN "selectedBrand" VARCHAR(120),
  ADD COLUMN "selectedModelCode" VARCHAR(100),
  ADD COLUMN "selectedConfigurationCode" VARCHAR(120);

ALTER TABLE public."quotation_draft_version"
  ADD CONSTRAINT "quotation_draft_version_selected_configuration_check"
  CHECK (
    (
      "selectedProductId" IS NULL
      AND "selectedSpecificationVersion" IS NULL
      AND "selectedBrand" IS NULL
      AND "selectedModelCode" IS NULL
      AND "selectedConfigurationCode" IS NULL
    )
    OR (
      "selectedProductId" IS NOT NULL
      AND btrim("selectedProductId") <> ''
      AND "selectedSpecificationVersion" IS NOT NULL
      AND "selectedSpecificationVersion" > 0
      AND "selectedBrand" IS NOT NULL
      AND btrim("selectedBrand") <> ''
      AND "selectedModelCode" IS NOT NULL
      AND btrim("selectedModelCode") <> ''
    )
  );

CREATE OR REPLACE FUNCTION public."quotation_draft_version_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'quotation draft version cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."draftId" IS DISTINCT FROM OLD."draftId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."scope" IS DISTINCT FROM OLD."scope"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."subtotalAmountMinor" IS DISTINCT FROM OLD."subtotalAmountMinor"
     OR NEW."taxAmountMinor" IS DISTINCT FROM OLD."taxAmountMinor"
     OR NEW."totalAmountMinor" IS DISTINCT FROM OLD."totalAmountMinor"
     OR NEW."dataClassification" IS DISTINCT FROM OLD."dataClassification"
     OR NEW."selectedProductId" IS DISTINCT FROM OLD."selectedProductId"
     OR NEW."selectedSpecificationVersion" IS DISTINCT FROM OLD."selectedSpecificationVersion"
     OR NEW."selectedBrand" IS DISTINCT FROM OLD."selectedBrand"
     OR NEW."selectedModelCode" IS DISTINCT FROM OLD."selectedModelCode"
     OR NEW."selectedConfigurationCode" IS DISTINCT FROM OLD."selectedConfigurationCode"
     OR NEW."saveRequestKey" IS DISTINCT FROM OLD."saveRequestKey"
     OR NEW."requestPayload" IS DISTINCT FROM OLD."requestPayload"
     OR NEW."revisionId" IS DISTINCT FROM OLD."revisionId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'quotation draft version content is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'DRAFT'
     AND NEW."status" IN ('INTERNAL_REVIEW_PENDING', 'SUPERSEDED')
     AND (
       (NEW."status" = 'INTERNAL_REVIEW_PENDING' AND NEW."submittedAt" IS NOT NULL)
       OR (NEW."status" = 'SUPERSEDED' AND NEW."submittedAt" IS NULL)
     ) THEN
    RETURN NEW;
  END IF;

  IF OLD."status" = 'INTERNAL_REVIEW_PENDING'
     AND NEW."status" IN (
       'INTERNAL_REVIEW_REJECTED',
       'INTERNAL_REVIEW_APPROVED'
     )
     AND NEW."submittedAt" IS NOT DISTINCT FROM OLD."submittedAt" THEN
    RETURN NEW;
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status"
     OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" THEN
    RAISE EXCEPTION 'invalid quotation draft version transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

COMMIT;
