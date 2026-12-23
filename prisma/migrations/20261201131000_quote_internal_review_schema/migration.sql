BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $types$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'QuotationReviewDecision'
  ) THEN
    CREATE TYPE public."QuotationReviewDecision" AS ENUM (
      'APPROVED',
      'REJECTED'
    );
  END IF;
END;
$types$;

CREATE TABLE public."quotation_draft_review" (
  "id" text NOT NULL,
  "versionId" text NOT NULL,
  "reviewerUserId" text NOT NULL,
  "decision" public."QuotationReviewDecision" NOT NULL,
  "reason" text,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'QUOTE_REVIEW',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_review_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_review_operation_check" CHECK (
    "operationType" = 'QUOTE_REVIEW'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "quotation_draft_review_request_key_check" CHECK (
    "requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
  ),
  CONSTRAINT "quotation_draft_review_reason_check" CHECK (
    (
      "decision" = 'REJECTED'
      AND "reason" IS NOT NULL
      AND char_length(btrim("reason")) BETWEEN 1 AND 4000
    )
    OR
    (
      "decision" = 'APPROVED'
      AND (
        "reason" IS NULL
        OR char_length("reason") <= 4000
      )
    )
  )
);

CREATE UNIQUE INDEX "quotation_draft_review_version_key"
  ON public."quotation_draft_review" ("versionId");
CREATE UNIQUE INDEX "quotation_draft_review_request_key"
  ON public."quotation_draft_review" ("reviewerUserId", "requestKey");
CREATE INDEX "quotation_draft_review_reviewer_created_idx"
  ON public."quotation_draft_review" ("reviewerUserId", "createdAt");

ALTER TABLE public."quotation_draft_review"
  ADD CONSTRAINT "quotation_draft_review_versionId_fkey"
  FOREIGN KEY ("versionId") REFERENCES public."quotation_draft_version"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_review"
  ADD CONSTRAINT "quotation_draft_review_reviewerUserId_fkey"
  FOREIGN KEY ("reviewerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."quotation_draft_version"
  DROP CONSTRAINT "quotation_draft_version_submission_check";
ALTER TABLE public."quotation_draft_version"
  ADD CONSTRAINT "quotation_draft_version_submission_check" CHECK (
    ("status" = 'DRAFT' AND "submittedAt" IS NULL)
    OR (
      "status" IN (
        'INTERNAL_REVIEW_PENDING',
        'INTERNAL_REVIEW_REJECTED',
        'INTERNAL_REVIEW_APPROVED'
      )
      AND "submittedAt" IS NOT NULL
    )
    OR ("status" = 'SUPERSEDED' AND "submittedAt" IS NULL)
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
     OR NEW."saveRequestKey" IS DISTINCT FROM OLD."saveRequestKey"
     OR NEW."requestPayload" IS DISTINCT FROM OLD."requestPayload"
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

CREATE OR REPLACE FUNCTION public."quotation_draft_review_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'quotation draft reviews are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_review_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_review"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_review_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_assert_review_binding"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_version_id text;
  v_status public."QuotationDraftStatus";
  v_decision public."QuotationReviewDecision";
BEGIN
  IF TG_TABLE_NAME = 'quotation_draft_review' THEN
    v_version_id := NEW."versionId";
  ELSE
    v_version_id := NEW."id";
  END IF;

  SELECT v."status" INTO v_status
  FROM public."quotation_draft_version" AS v
  WHERE v."id" = v_version_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT r."decision" INTO v_decision
  FROM public."quotation_draft_review" AS r
  WHERE r."versionId" = v_version_id;

  IF v_status = 'INTERNAL_REVIEW_APPROVED'
     AND v_decision IS DISTINCT FROM 'APPROVED' THEN
    RAISE EXCEPTION 'approved quote version requires an APPROVED review'
      USING ERRCODE = '23514';
  END IF;

  IF v_status = 'INTERNAL_REVIEW_REJECTED'
     AND v_decision IS DISTINCT FROM 'REJECTED' THEN
    RAISE EXCEPTION 'rejected quote version requires a REJECTED review'
      USING ERRCODE = '23514';
  END IF;

  IF v_status IN ('DRAFT', 'INTERNAL_REVIEW_PENDING', 'SUPERSEDED')
     AND v_decision IS NOT NULL THEN
    RAISE EXCEPTION 'unreviewed quote status cannot have a review record'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_draft_review_binding_guard"
AFTER INSERT ON public."quotation_draft_review"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_assert_review_binding"();

CREATE CONSTRAINT TRIGGER "quotation_draft_version_review_binding_guard"
AFTER INSERT OR UPDATE OF "status" ON public."quotation_draft_version"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_assert_review_binding"();

COMMIT;
