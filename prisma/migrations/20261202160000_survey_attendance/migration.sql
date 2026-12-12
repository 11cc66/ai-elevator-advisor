BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE public."survey_attendance_record" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "appointmentId" text NOT NULL,
  "salesUserId" text NOT NULL,
  "requirementId" text NOT NULL,
  "requirementProjectId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "selectionRunProjectId" text NOT NULL,
  "selectionRunRequirementId" text NOT NULL,
  "arrivedAt" timestamptz(6) NOT NULL,
  "pendingMaterials" text NOT NULL,
  "nextStep" text NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'SURVEY_ATTENDANCE_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_attendance_record_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_attendance_record_context_check" CHECK (
    "operationType" = 'SURVEY_ATTENDANCE_CREATE'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
    AND char_length("pendingMaterials") <= 2000
    AND char_length("nextStep") BETWEEN 1 AND 2000
    AND "arrivedAt" <= "createdAt"
  ),
  CONSTRAINT "survey_attendance_record_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$')
);

CREATE UNIQUE INDEX "survey_attendance_record_appointmentId_key"
  ON public."survey_attendance_record" ("appointmentId");
CREATE UNIQUE INDEX "survey_attendance_record_appointmentId_projectId_key"
  ON public."survey_attendance_record" ("appointmentId", "projectId");
CREATE UNIQUE INDEX "survey_attendance_record_salesUserId_requestKey_key"
  ON public."survey_attendance_record" ("salesUserId", "requestKey");
CREATE INDEX "survey_attendance_record_projectId_createdAt_idx"
  ON public."survey_attendance_record" ("projectId", "createdAt");

ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_appointment_context_fkey"
  FOREIGN KEY ("appointmentId", "projectId")
  REFERENCES public."survey_appointment"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_salesUserId_fkey"
  FOREIGN KEY ("salesUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_requirement_context_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_attendance_record"
  ADD CONSTRAINT "survey_attendance_record_selection_context_fkey"
  FOREIGN KEY (
    "selectionRunId",
    "selectionRunProjectId",
    "selectionRunRequirementId"
  ) REFERENCES public."selection_run"("id", "projectId", "requirementId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."survey_attendance_append_only_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'survey attendance history is append-only'
    USING ERRCODE = '42501';
END;
$fn$;

CREATE TRIGGER "survey_attendance_record_append_only"
BEFORE UPDATE OR DELETE ON public."survey_attendance_record"
FOR EACH ROW
EXECUTE FUNCTION public."survey_attendance_append_only_guard"();

COMMIT;
