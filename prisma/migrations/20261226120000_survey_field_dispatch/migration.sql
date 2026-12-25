BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE public."survey_dispatch" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "appointmentId" text NOT NULL,
  "proposedAt" timestamptz(6) NOT NULL,
  "surveyorUserId" text NOT NULL,
  "assignedByUserId" text NOT NULL,
  "note" text,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_dispatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_dispatch_note_check" CHECK (
    "note" IS NULL OR char_length("note") <= 1000
  )
);

CREATE UNIQUE INDEX "survey_dispatch_appointmentId_key"
  ON public."survey_dispatch"("appointmentId");
CREATE UNIQUE INDEX "survey_dispatch_id_projectId_key"
  ON public."survey_dispatch"("id", "projectId");
CREATE INDEX "survey_dispatch_surveyorUserId_createdAt_idx"
  ON public."survey_dispatch"("surveyorUserId", "createdAt");
CREATE INDEX "survey_dispatch_projectId_createdAt_idx"
  ON public."survey_dispatch"("projectId", "createdAt");

ALTER TABLE public."survey_dispatch"
  ADD CONSTRAINT "survey_dispatch_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_dispatch"
  ADD CONSTRAINT "survey_dispatch_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_dispatch"
  ADD CONSTRAINT "survey_dispatch_appointment_context_fkey"
  FOREIGN KEY ("appointmentId", "projectId")
  REFERENCES public."survey_appointment"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_dispatch"
  ADD CONSTRAINT "survey_dispatch_surveyorUserId_fkey"
  FOREIGN KEY ("surveyorUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_dispatch"
  ADD CONSTRAINT "survey_dispatch_assignedByUserId_fkey"
  FOREIGN KEY ("assignedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."survey_field_report" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "appointmentId" text NOT NULL,
  "dispatchId" text NOT NULL,
  "surveyorUserId" text NOT NULL,
  "surveyUnit" varchar(120) NOT NULL,
  "arrivedAt" timestamptz(6) NOT NULL,
  "measurements" jsonb NOT NULL,
  "note" text,
  "pendingMaterials" text NOT NULL DEFAULT '',
  "nextStep" text NOT NULL,
  "attachments" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "status" varchar(20) NOT NULL DEFAULT 'SUBMITTED',
  "version" integer NOT NULL DEFAULT 1,
  "submittedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_field_report_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_field_report_status_check" CHECK (
    "status" IN ('SUBMITTED', 'RETURNED', 'CONFIRMED')
  ),
  CONSTRAINT "survey_field_report_content_check" CHECK (
    char_length("surveyUnit") BETWEEN 1 AND 120
    AND jsonb_typeof("measurements") = 'object'
    AND jsonb_typeof("attachments") = 'array'
    AND char_length("pendingMaterials") <= 2000
    AND char_length("nextStep") BETWEEN 1 AND 500
    AND ("note" IS NULL OR char_length("note") <= 2000)
    AND "version" >= 1
  )
);

CREATE UNIQUE INDEX "survey_field_report_dispatchId_key"
  ON public."survey_field_report"("dispatchId");
CREATE UNIQUE INDEX "survey_field_report_id_projectId_key"
  ON public."survey_field_report"("id", "projectId");
CREATE INDEX "survey_field_report_projectId_status_idx"
  ON public."survey_field_report"("projectId", "status");
CREATE INDEX "survey_field_report_surveyorUserId_createdAt_idx"
  ON public."survey_field_report"("surveyorUserId", "createdAt");

ALTER TABLE public."survey_field_report"
  ADD CONSTRAINT "survey_field_report_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_field_report"
  ADD CONSTRAINT "survey_field_report_dispatch_context_fkey"
  FOREIGN KEY ("dispatchId", "projectId")
  REFERENCES public."survey_dispatch"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_field_report"
  ADD CONSTRAINT "survey_field_report_surveyorUserId_fkey"
  FOREIGN KEY ("surveyorUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."survey_field_report_review" (
  "id" text NOT NULL,
  "reportId" text NOT NULL,
  "projectId" text NOT NULL,
  "reviewerUserId" text NOT NULL,
  "decision" varchar(20) NOT NULL,
  "comment" text,
  "reportVersion" integer NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_field_report_review_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_field_report_review_decision_check" CHECK (
    "decision" IN ('CONFIRMED', 'RETURNED')
  ),
  CONSTRAINT "survey_field_report_review_comment_check" CHECK (
    ("decision" = 'CONFIRMED')
    OR ("comment" IS NOT NULL AND char_length("comment") BETWEEN 1 AND 2000)
  )
);

CREATE INDEX "survey_field_report_review_reportId_createdAt_idx"
  ON public."survey_field_report_review"("reportId", "createdAt");
CREATE INDEX "survey_field_report_review_projectId_createdAt_idx"
  ON public."survey_field_report_review"("projectId", "createdAt");

ALTER TABLE public."survey_field_report_review"
  ADD CONSTRAINT "survey_field_report_review_report_context_fkey"
  FOREIGN KEY ("reportId", "projectId")
  REFERENCES public."survey_field_report"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_field_report_review"
  ADD CONSTRAINT "survey_field_report_review_reviewerUserId_fkey"
  FOREIGN KEY ("reviewerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;