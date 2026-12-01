BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX "survey_attendance_record_id_projectId_key"
  ON public."survey_attendance_record" ("id", "projectId");

CREATE TYPE "SurveyAttendanceChecklistStatus" AS ENUM (
  'PENDING',
  'RECEIVED'
);

CREATE TABLE public."survey_attendance_checklist_item" (
  "id" text NOT NULL,
  "attendanceId" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "createdByUserId" text NOT NULL,
  "receivedByUserId" text,
  "requirementId" text NOT NULL,
  "requirementProjectId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "selectionRunProjectId" text NOT NULL,
  "selectionRunRequirementId" text NOT NULL,
  "label" varchar(500) NOT NULL,
  "status" "SurveyAttendanceChecklistStatus" NOT NULL DEFAULT 'PENDING',
  "createRequestKey" varchar(100) NOT NULL,
  "createOperationType" varchar(64) NOT NULL DEFAULT 'SURVEY_CHECKLIST_ADD',
  "createProtocolVersion" integer NOT NULL DEFAULT 2,
  "createPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "receiveRequestKey" varchar(100),
  "receiveOperationType" varchar(64),
  "receiveProtocolVersion" integer,
  "receivePayload" jsonb,
  "receivedAt" timestamptz(6),
  CONSTRAINT "survey_attendance_checklist_item_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_attendance_checklist_item_label_check"
    CHECK (btrim("label") <> '' AND char_length("label") <= 500),
  CONSTRAINT "survey_attendance_checklist_item_create_check" CHECK (
    "createOperationType" = 'SURVEY_CHECKLIST_ADD'
    AND "createProtocolVersion" = 2
    AND jsonb_typeof("createPayload") = 'object'
    AND "createRequestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
  ),
  CONSTRAINT "survey_attendance_checklist_item_receive_check" CHECK (
    (
      "status" = 'PENDING'
      AND "receivedByUserId" IS NULL
      AND "receiveRequestKey" IS NULL
      AND "receiveOperationType" IS NULL
      AND "receiveProtocolVersion" IS NULL
      AND "receivePayload" IS NULL
      AND "receivedAt" IS NULL
    )
    OR
    (
      "status" = 'RECEIVED'
      AND "receivedByUserId" IS NOT NULL
      AND "receiveRequestKey" IS NOT NULL
      AND "receiveRequestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
      AND "receiveOperationType" = 'SURVEY_CHECKLIST_RECEIVE'
      AND "receiveProtocolVersion" = 2
      AND jsonb_typeof("receivePayload") = 'object'
      AND "receivedAt" IS NOT NULL
      AND "receivedAt" >= "createdAt"
    )
  )
);

CREATE UNIQUE INDEX "survey_attendance_checklist_item_createdBy_request_key"
  ON public."survey_attendance_checklist_item"
  ("createdByUserId", "createRequestKey");
CREATE UNIQUE INDEX "survey_attendance_checklist_item_receivedBy_request_key"
  ON public."survey_attendance_checklist_item"
  ("receivedByUserId", "receiveRequestKey");
CREATE UNIQUE INDEX "survey_attendance_checklist_item_context_key"
  ON public."survey_attendance_checklist_item"
  ("id", "attendanceId", "projectId");
CREATE UNIQUE INDEX "survey_attendance_checklist_item_label_key"
  ON public."survey_attendance_checklist_item"
  ("attendanceId", lower("label"));
CREATE INDEX "survey_attendance_checklist_item_attendance_created_idx"
  ON public."survey_attendance_checklist_item" ("attendanceId", "createdAt");
CREATE INDEX "survey_attendance_checklist_item_project_status_idx"
  ON public."survey_attendance_checklist_item" ("projectId", "status");

ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_attendance_context_fkey"
  FOREIGN KEY ("attendanceId", "projectId")
  REFERENCES public."survey_attendance_record"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_createdByUserId_fkey"
  FOREIGN KEY ("createdByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_receivedByUserId_fkey"
  FOREIGN KEY ("receivedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_requirement_context_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_checklist_item"
  ADD CONSTRAINT "survey_attendance_checklist_item_selection_context_fkey"
  FOREIGN KEY (
    "selectionRunId",
    "selectionRunProjectId",
    "selectionRunRequirementId"
  ) REFERENCES public."selection_run"("id", "projectId", "requirementId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."survey_attendance_checklist_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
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
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "survey_attendance_checklist_item_guard"
BEFORE UPDATE OR DELETE ON public."survey_attendance_checklist_item"
FOR EACH ROW
EXECUTE FUNCTION public."survey_attendance_checklist_guard"();
CREATE TRIGGER "survey_attendance_checklist_item_truncate_guard"
BEFORE TRUNCATE ON public."survey_attendance_checklist_item"
FOR EACH STATEMENT
EXECUTE FUNCTION public."survey_attendance_checklist_guard"();

COMMIT;
