BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE public."quotation_draft_publication" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "requirementId" text NOT NULL,
  "requirementProjectId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "selectionRunProjectId" text NOT NULL,
  "selectionRunRequirementId" text NOT NULL,
  "versionId" text NOT NULL,
  "publishedById" text NOT NULL,
  "validUntil" timestamptz(6) NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'QUOTE_PUBLISH',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "publishedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_publication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_publication_context_check" CHECK (
    "requirementProjectId" = "projectId"
    AND "selectionRunProjectId" = "projectId"
    AND "selectionRunRequirementId" = "requirementId"
  ),
  CONSTRAINT "quotation_draft_publication_operation_check" CHECK (
    "operationType" = 'QUOTE_PUBLISH'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "quotation_draft_publication_request_key_check" CHECK (
    "requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
  ),
  CONSTRAINT "quotation_draft_publication_validity_check" CHECK (
    "validUntil" > "publishedAt"
  )
);

CREATE UNIQUE INDEX "quotation_draft_publication_version_key"
  ON public."quotation_draft_publication" ("versionId");
CREATE UNIQUE INDEX "quotation_draft_publication_request_key"
  ON public."quotation_draft_publication" ("publishedById", "requestKey");
CREATE INDEX "quotation_draft_publication_project_published_idx"
  ON public."quotation_draft_publication" ("projectId", "publishedAt");

ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_requirement_context_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_selection_context_fkey"
  FOREIGN KEY (
    "selectionRunId",
    "selectionRunProjectId",
    "selectionRunRequirementId"
  )
  REFERENCES public."selection_run"("id", "projectId", "requirementId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_versionId_fkey"
  FOREIGN KEY ("versionId") REFERENCES public."quotation_draft_version"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication"
  ADD CONSTRAINT "quotation_draft_publication_publishedById_fkey"
  FOREIGN KEY ("publishedById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."quotation_draft_publication_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'quotation draft publications are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_publication_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_publication"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_publication_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_publication_assert_binding"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_version public."quotation_draft_version"%ROWTYPE;
  v_draft public."quotation_draft"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
BEGIN
  SELECT * INTO v_version
  FROM public."quotation_draft_version"
  WHERE "id" = NEW."versionId";
  IF NOT FOUND OR v_version.status <> 'INTERNAL_REVIEW_APPROVED' THEN
    RAISE EXCEPTION 'publication requires an approved quote version'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft"
  WHERE "id" = v_version."draftId";
  IF NOT FOUND
     OR v_draft."projectId" IS DISTINCT FROM NEW."projectId"
     OR v_draft."handoffId" IS DISTINCT FROM NEW."handoffId"
     OR v_draft."requirementId" IS DISTINCT FROM NEW."requirementId"
     OR v_draft."selectionRunId" IS DISTINCT FROM NEW."selectionRunId" THEN
    RAISE EXCEPTION 'publication version does not match its exact quote context'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff"
  WHERE "id" = NEW."handoffId"
    AND "projectId" = NEW."projectId";
  IF NOT FOUND
     OR v_handoff.status = 'CLOSED'
     OR v_handoff."assignedToId" IS DISTINCT FROM NEW."publishedById"
     OR v_handoff."boundRequirementId" IS DISTINCT FROM NEW."requirementId"
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM NEW."selectionRunId" THEN
    RAISE EXCEPTION 'publication SalesHandoff binding is not publishable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_draft_publication_binding_guard"
AFTER INSERT ON public."quotation_draft_publication"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_publication_assert_binding"();

COMMIT;
