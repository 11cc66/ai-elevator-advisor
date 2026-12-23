BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TYPE "SurveyAppointmentAction" AS ENUM (
  'CONFIRM',
  'RESCHEDULE_REQUEST'
);

CREATE TABLE public."survey_appointment" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "salesUserId" text NOT NULL,
  "proposedAt" timestamptz(6) NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'SURVEY_APPOINTMENT_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_appointment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_appointment_operation_check" CHECK (
    "operationType" = 'SURVEY_APPOINTMENT_CREATE'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "survey_appointment_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$')
);
CREATE UNIQUE INDEX "survey_appointment_id_project_key"
  ON public."survey_appointment" ("id", "projectId");
CREATE UNIQUE INDEX "survey_appointment_sales_request_key"
  ON public."survey_appointment" ("salesUserId", "requestKey");
CREATE INDEX "survey_appointment_project_created_idx"
  ON public."survey_appointment" ("projectId", "createdAt");

ALTER TABLE public."survey_appointment"
  ADD CONSTRAINT "survey_appointment_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_appointment"
  ADD CONSTRAINT "survey_appointment_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_appointment"
  ADD CONSTRAINT "survey_appointment_salesUserId_fkey"
  FOREIGN KEY ("salesUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."survey_appointment_response" (
  "id" text NOT NULL,
  "appointmentId" text NOT NULL,
  "projectId" text NOT NULL,
  "customerUserId" text NOT NULL,
  "action" "SurveyAppointmentAction" NOT NULL,
  "note" text,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'SURVEY_APPOINTMENT_RESPOND',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_appointment_response_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_appointment_response_operation_check" CHECK (
    "operationType" = 'SURVEY_APPOINTMENT_RESPOND'
    AND "protocolVersion" = 2
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "survey_appointment_response_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$')
);
CREATE UNIQUE INDEX "survey_appointment_response_appointment_key"
  ON public."survey_appointment_response" ("appointmentId");
CREATE UNIQUE INDEX "survey_appointment_response_appointment_project_key"
  ON public."survey_appointment_response" ("appointmentId", "projectId");
CREATE UNIQUE INDEX "survey_appointment_response_customer_request_key"
  ON public."survey_appointment_response" ("customerUserId", "requestKey");
CREATE INDEX "survey_appointment_response_project_created_idx"
  ON public."survey_appointment_response" ("projectId", "createdAt");

ALTER TABLE public."survey_appointment_response"
  ADD CONSTRAINT "survey_appointment_response_appointment_context_fkey"
  FOREIGN KEY ("appointmentId", "projectId")
  REFERENCES public."survey_appointment"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_appointment_response"
  ADD CONSTRAINT "survey_appointment_response_customerUserId_fkey"
  FOREIGN KEY ("customerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."survey_appointment_append_only_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'survey appointment history is append-only'
    USING ERRCODE = '42501';
END;
$fn$;

CREATE TRIGGER "survey_appointment_append_only"
BEFORE UPDATE OR DELETE ON public."survey_appointment"
FOR EACH ROW
EXECUTE FUNCTION public."survey_appointment_append_only_guard"();
CREATE TRIGGER "survey_appointment_response_append_only"
BEFORE UPDATE OR DELETE ON public."survey_appointment_response"
FOR EACH ROW
EXECUTE FUNCTION public."survey_appointment_append_only_guard"();

COMMIT;
