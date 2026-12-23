CREATE TYPE "SurveyDocumentReviewStatus" AS ENUM (
  'PENDING_REVIEW',
  'RETURNED',
  'COMPLETE'
);

CREATE TYPE "SurveyDocumentReviewDecision" AS ENUM (
  'CONFIRMED',
  'RETURNED'
);

ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_id_handoff_project_key"
  UNIQUE ("id", "handoffId", "projectId");

CREATE TABLE public."survey_document_submission" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "attendanceId" text NOT NULL,
  "submittedByUserId" text NOT NULL,
  "requirementId" text NOT NULL,
  "requirementProjectId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "selectionRunProjectId" text NOT NULL,
  "selectionRunRequirementId" text NOT NULL,
  "version" integer NOT NULL,
  "status" public."SurveyDocumentReviewStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
  "checklistSnapshot" jsonb NOT NULL,
  "snapshotDigest" character(64) NOT NULL,
  "requestKey" character varying(100) NOT NULL,
  "operationType" character varying(64) NOT NULL DEFAULT 'SURVEY_DOCUMENT_REVIEW_SUBMIT',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "submittedAt" timestamp(6) with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "survey_document_submission_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_document_submission_version_check" CHECK ("version" > 0),
  CONSTRAINT "survey_document_submission_snapshot_check" CHECK (
    jsonb_typeof("checklistSnapshot") = 'array'
  ),
  CONSTRAINT "survey_document_submission_digest_check" CHECK (
    "snapshotDigest" ~ '^[0-9a-f]{64}$'
  )
);

CREATE TABLE public."survey_document_review" (
  "id" text NOT NULL,
  "submissionId" text NOT NULL,
  "projectId" text NOT NULL,
  "attendanceId" text NOT NULL,
  "reviewerUserId" text NOT NULL,
  "decision" public."SurveyDocumentReviewDecision" NOT NULL,
  "publicRequirement" text,
  "requestKey" character varying(100) NOT NULL,
  "operationType" character varying(64) NOT NULL DEFAULT 'SURVEY_DOCUMENT_REVIEW_DECIDE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "reviewedAt" timestamp(6) with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "survey_document_review_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_document_review_public_requirement_check" CHECK (
    ("decision" = 'RETURNED' AND btrim(coalesce("publicRequirement", '')) <> '')
    OR
    ("decision" = 'CONFIRMED' AND "publicRequirement" IS NULL)
  )
);

CREATE UNIQUE INDEX "survey_document_submission_attendance_version_key"
  ON public."survey_document_submission" ("attendanceId", "version");
CREATE UNIQUE INDEX "survey_document_submission_submitter_request_key"
  ON public."survey_document_submission" ("submittedByUserId", "requestKey");
CREATE UNIQUE INDEX "survey_document_submission_id_project_attendance_key"
  ON public."survey_document_submission" ("id", "projectId", "attendanceId");
CREATE INDEX "survey_document_submission_project_status_time_idx"
  ON public."survey_document_submission" ("projectId", "status", "submittedAt");
CREATE INDEX "survey_document_submission_attendance_time_idx"
  ON public."survey_document_submission" ("attendanceId", "submittedAt");

CREATE UNIQUE INDEX "survey_document_review_submissionId_key"
  ON public."survey_document_review" ("submissionId");
CREATE UNIQUE INDEX "survey_document_review_submission_context_key"
  ON public."survey_document_review" ("submissionId", "projectId", "attendanceId");
CREATE UNIQUE INDEX "survey_document_review_reviewer_request_key"
  ON public."survey_document_review" ("reviewerUserId", "requestKey");
CREATE INDEX "survey_document_review_project_time_idx"
  ON public."survey_document_review" ("projectId", "reviewedAt");

ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_attendance_context_fkey"
  FOREIGN KEY ("attendanceId", "handoffId", "projectId")
  REFERENCES public."survey_attendance_record"("id", "handoffId", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_submittedByUserId_fkey"
  FOREIGN KEY ("submittedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_requirement_context_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_submission"
  ADD CONSTRAINT "survey_document_submission_selection_context_fkey"
  FOREIGN KEY ("selectionRunId", "selectionRunProjectId", "selectionRunRequirementId")
  REFERENCES public."selection_run"("id", "projectId", "requirementId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."survey_document_review"
  ADD CONSTRAINT "survey_document_review_submission_context_fkey"
  FOREIGN KEY ("submissionId", "projectId", "attendanceId")
  REFERENCES public."survey_document_submission"("id", "projectId", "attendanceId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_document_review"
  ADD CONSTRAINT "survey_document_review_reviewerUserId_fkey"
  FOREIGN KEY ("reviewerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."survey_document_submission_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'survey document submissions are append-only'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING_REVIEW'
       OR jsonb_typeof(NEW."checklistSnapshot") <> 'array'
       OR NEW."snapshotDigest" !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid survey document submission'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(OLD) - 'status') IS DISTINCT FROM
     (to_jsonb(NEW) - 'status')
     OR OLD."status" <> 'PENDING_REVIEW'
     OR NEW."status" NOT IN ('RETURNED', 'COMPLETE') THEN
    RAISE EXCEPTION 'invalid survey document review transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public."survey_document_review_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'survey document reviews are append-only'
      USING ERRCODE = '42501';
  END IF;
  IF (NEW."decision" = 'RETURNED'
      AND btrim(coalesce(NEW."publicRequirement", '')) = '')
     OR (NEW."decision" = 'CONFIRMED'
      AND NEW."publicRequirement" IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid survey document review decision'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public."survey_attendance_checklist_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_latest_status public."SurveyDocumentReviewStatus";
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'survey attendance checklist items are append-only'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" <> 'PENDING'
       OR NEW."status" <> 'RECEIVED'
       OR NEW."attendanceId" IS DISTINCT FROM OLD."attendanceId"
       OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
       OR NEW."handoffId" IS DISTINCT FROM OLD."handoffId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."requirementId" IS DISTINCT FROM OLD."requirementId"
       OR NEW."requirementProjectId" IS DISTINCT FROM OLD."requirementProjectId"
       OR NEW."selectionRunId" IS DISTINCT FROM OLD."selectionRunId"
       OR NEW."selectionRunProjectId" IS DISTINCT FROM OLD."selectionRunProjectId"
       OR NEW."selectionRunRequirementId" IS DISTINCT FROM OLD."selectionRunRequirementId"
       OR NEW."label" IS DISTINCT FROM OLD."label"
       OR NEW."createRequestKey" IS DISTINCT FROM OLD."createRequestKey"
       OR NEW."createOperationType" IS DISTINCT FROM OLD."createOperationType"
       OR NEW."createProtocolVersion" IS DISTINCT FROM OLD."createProtocolVersion"
       OR NEW."createPayload" IS DISTINCT FROM OLD."createPayload"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'invalid survey attendance checklist transition'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p."id" = NEW."projectId"
  FOR UPDATE;

  SELECT s."status"
  INTO v_latest_status
  FROM public."survey_document_submission" AS s
  WHERE s."attendanceId" = NEW."attendanceId"
    AND s."projectId" = NEW."projectId"
  ORDER BY s."version" DESC
  LIMIT 1;
  IF v_latest_status IN ('PENDING_REVIEW', 'COMPLETE') THEN
    RAISE EXCEPTION 'survey checklist is frozen by the current document review'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "survey_document_submission_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."survey_document_submission"
FOR EACH ROW
EXECUTE FUNCTION public."survey_document_submission_guard"();
CREATE TRIGGER "survey_document_submission_truncate_guard"
BEFORE TRUNCATE ON public."survey_document_submission"
FOR EACH STATEMENT
EXECUTE FUNCTION public."survey_document_submission_guard"();
CREATE TRIGGER "survey_document_review_guard"
BEFORE INSERT OR UPDATE OR DELETE ON public."survey_document_review"
FOR EACH ROW
EXECUTE FUNCTION public."survey_document_review_guard"();
CREATE TRIGGER "survey_document_review_truncate_guard"
BEFORE TRUNCATE ON public."survey_document_review"
FOR EACH STATEMENT
EXECUTE FUNCTION public."survey_document_review_guard"();
