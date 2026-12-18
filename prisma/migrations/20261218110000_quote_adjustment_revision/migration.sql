BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE public."quotation_draft_revision" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "draftId" text NOT NULL,
  "sourcePublicationId" text NOT NULL,
  "sourceVersionId" text NOT NULL,
  "sourceResponseId" text NOT NULL,
  "createdById" text NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'QUOTE_REVISION_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_revision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_revision_operation_check" CHECK (
    "operationType" = 'QUOTE_REVISION_CREATE'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "quotation_draft_revision_request_key_check" CHECK (
    "requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
  )
);

CREATE UNIQUE INDEX "quotation_draft_revision_source_publication_key"
  ON public."quotation_draft_revision" ("sourcePublicationId");
CREATE UNIQUE INDEX "quotation_draft_revision_source_response_key"
  ON public."quotation_draft_revision" ("sourceResponseId");
CREATE UNIQUE INDEX "quotation_draft_revision_creator_request_key"
  ON public."quotation_draft_revision" ("createdById", "requestKey");
CREATE INDEX "quotation_draft_revision_project_created_idx"
  ON public."quotation_draft_revision" ("projectId", "createdAt");
CREATE INDEX "quotation_draft_revision_handoff_created_idx"
  ON public."quotation_draft_revision" ("handoffId", "createdAt");
CREATE INDEX "quotation_draft_revision_draft_created_idx"
  ON public."quotation_draft_revision" ("draftId", "createdAt");

ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_handoffId_fkey"
  FOREIGN KEY ("handoffId") REFERENCES public."sales_handoff"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_draftId_fkey"
  FOREIGN KEY ("draftId") REFERENCES public."quotation_draft"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_sourcePublicationId_fkey"
  FOREIGN KEY ("sourcePublicationId") REFERENCES public."quotation_draft_publication"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_sourceVersionId_fkey"
  FOREIGN KEY ("sourceVersionId") REFERENCES public."quotation_draft_version"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_sourceResponseId_fkey"
  FOREIGN KEY ("sourceResponseId") REFERENCES public."quotation_draft_publication_response"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_revision"
  ADD CONSTRAINT "quotation_draft_revision_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."quotation_draft_version"
  ADD COLUMN "revisionId" text;
ALTER TABLE public."quotation_draft_version"
  ADD CONSTRAINT "quotation_draft_version_revisionId_fkey"
  FOREIGN KEY ("revisionId") REFERENCES public."quotation_draft_revision"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "quotation_draft_version_revision_idx"
  ON public."quotation_draft_version" ("revisionId");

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

CREATE OR REPLACE FUNCTION public."quotation_draft_revision_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'quotation draft revisions are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_revision_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_revision"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_revision_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_revision_assert_binding"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_draft public."quotation_draft"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_response public."quotation_draft_publication_response"%ROWTYPE;
BEGIN
  SELECT * INTO v_draft
  FROM public."quotation_draft"
  WHERE "id" = NEW."draftId";
  IF NOT FOUND
     OR v_draft."projectId" IS DISTINCT FROM NEW."projectId"
     OR v_draft."handoffId" IS DISTINCT FROM NEW."handoffId" THEN
    RAISE EXCEPTION 'quotation revision draft does not match its project and handoff'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication"
  WHERE "id" = NEW."sourcePublicationId";
  IF NOT FOUND
     OR v_publication."projectId" IS DISTINCT FROM NEW."projectId"
     OR v_publication."handoffId" IS DISTINCT FROM NEW."handoffId"
     OR v_publication."requirementId" IS DISTINCT FROM v_draft."requirementId"
     OR v_publication."selectionRunId" IS DISTINCT FROM v_draft."selectionRunId"
     OR v_publication."versionId" IS DISTINCT FROM NEW."sourceVersionId" THEN
    RAISE EXCEPTION 'quotation revision source publication does not match its draft context'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version"
  WHERE "id" = NEW."sourceVersionId";
  IF NOT FOUND
     OR v_version."draftId" IS DISTINCT FROM NEW."draftId"
     OR v_version.status <> 'INTERNAL_REVIEW_APPROVED'::public."QuotationDraftStatus" THEN
    RAISE EXCEPTION 'quotation revision source version must be an approved version of the same draft'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_response
  FROM public."quotation_draft_publication_response"
  WHERE "id" = NEW."sourceResponseId";
  IF NOT FOUND
     OR v_response."publicationId" IS DISTINCT FROM NEW."sourcePublicationId"
     OR v_response."projectId" IS DISTINCT FROM NEW."projectId"
     OR v_response."requirementId" IS DISTINCT FROM v_draft."requirementId"
     OR v_response."selectionRunId" IS DISTINCT FROM v_draft."selectionRunId"
     OR v_response."responseType" <> 'ADJUSTMENT_REQUESTED'::public."QuotationDraftPublicationResponseType" THEN
    RAISE EXCEPTION 'quotation revision must bind an adjustment response on the source publication'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_draft_revision_binding_guard"
AFTER INSERT ON public."quotation_draft_revision"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public."quotation_draft_revision_assert_binding"();

CREATE OR REPLACE FUNCTION public."quotation_draft_version_revision_binding_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW."revisionId" IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM 1
  FROM public."quotation_draft_revision" AS revision
  WHERE revision."id" = NEW."revisionId"
    AND revision."draftId" = NEW."draftId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quotation draft version revision binding does not match its draft'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_draft_version_revision_binding_guard"
AFTER INSERT OR UPDATE OF "revisionId" ON public."quotation_draft_version"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public."quotation_draft_version_revision_binding_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_version_inherit_revision"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF NEW."revisionId" IS NULL THEN
    SELECT latest."revisionId"
    INTO NEW."revisionId"
    FROM public."quotation_draft_version" AS latest
    WHERE latest."draftId" = NEW."draftId"
    ORDER BY latest."version" DESC
    LIMIT 1;
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_version_inherit_revision"
BEFORE INSERT ON public."quotation_draft_version"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_version_inherit_revision"();

COMMIT;
