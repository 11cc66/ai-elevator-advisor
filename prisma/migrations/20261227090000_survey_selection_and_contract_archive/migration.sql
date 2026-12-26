BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE public."survey_field_verification" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "reportId" text NOT NULL,
  "reportVersion" integer NOT NULL,
  "fieldKey" varchar(64) NOT NULL,
  "valueNumber" double precision NOT NULL,
  "verifiedByUserId" text NOT NULL,
  "note" text,
  "batchId" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_field_verification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_field_verification_field_check" CHECK (
    "fieldKey" IN (
      'floorCount','stopCount','floorHeightM','shaftWidthMm',
      'shaftDepthMm','pitDepthMm','overheadMm'
    )
  ),
  CONSTRAINT "survey_field_verification_value_check" CHECK (
    "valueNumber" > 0
    AND ("note" IS NULL OR char_length("note") <= 1000)
  )
);

CREATE UNIQUE INDEX "survey_field_verification_report_version_field_key"
  ON public."survey_field_verification"("reportId", "reportVersion", "fieldKey");
CREATE INDEX "survey_field_verification_project_report_idx"
  ON public."survey_field_verification"("projectId", "reportId");

ALTER TABLE public."survey_field_verification"
  ADD CONSTRAINT "survey_field_verification_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_field_verification"
  ADD CONSTRAINT "survey_field_verification_report_context_fkey"
  FOREIGN KEY ("reportId", "projectId")
  REFERENCES public."survey_field_report"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_field_verification"
  ADD CONSTRAINT "survey_field_verification_verifiedByUserId_fkey"
  FOREIGN KEY ("verifiedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."survey_recheck_request" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "reportId" text NOT NULL,
  "reportVersion" integer NOT NULL,
  "requestedByUserId" text NOT NULL,
  "reason" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "survey_recheck_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_recheck_request_reason_check" CHECK (
    char_length("reason") BETWEEN 1 AND 500
  )
);

CREATE INDEX "survey_recheck_request_report_created_idx"
  ON public."survey_recheck_request"("reportId", "createdAt");

ALTER TABLE public."survey_recheck_request"
  ADD CONSTRAINT "survey_recheck_request_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_recheck_request"
  ADD CONSTRAINT "survey_recheck_request_report_context_fkey"
  FOREIGN KEY ("reportId", "projectId")
  REFERENCES public."survey_field_report"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."survey_recheck_request"
  ADD CONSTRAINT "survey_recheck_request_requestedByUserId_fkey"
  FOREIGN KEY ("requestedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."signed_contract_archive" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "quoteConfirmationId" text NOT NULL,
  "quotePublicationId" text NOT NULL,
  "quoteVersionId" text NOT NULL,
  "fileId" text NOT NULL,
  "fileVersionId" text NOT NULL,
  "displayName" varchar(255) NOT NULL,
  "note" text,
  "status" varchar(20) NOT NULL DEFAULT 'DRAFT',
  "archiveVersion" integer NOT NULL DEFAULT 1,
  "uploadedByUserId" text NOT NULL,
  "uploadedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedByUserId" text,
  "publishedAt" timestamptz(6),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "signed_contract_archive_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "signed_contract_archive_status_check" CHECK (
    "status" IN ('DRAFT', 'PUBLISHED', 'SUPERSEDED')
  ),
  CONSTRAINT "signed_contract_archive_content_check" CHECK (
    char_length("displayName") BETWEEN 1 AND 255
    AND ("note" IS NULL OR char_length("note") <= 2000)
    AND "archiveVersion" >= 1
    AND (("status" = 'DRAFT' AND "publishedAt" IS NULL)
      OR ("status" IN ('PUBLISHED', 'SUPERSEDED') AND "publishedAt" IS NOT NULL))
  )
);

CREATE UNIQUE INDEX "signed_contract_archive_confirmation_version_key"
  ON public."signed_contract_archive"("projectId", "quoteConfirmationId", "archiveVersion");
CREATE UNIQUE INDEX "signed_contract_archive_project_file_version_key"
  ON public."signed_contract_archive"("projectId", "fileVersionId");
CREATE INDEX "signed_contract_archive_handoff_created_idx"
  ON public."signed_contract_archive"("handoffId", "createdAt");

ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_confirmation_fkey"
  FOREIGN KEY ("quoteConfirmationId")
  REFERENCES public."quotation_draft_publication_confirmation"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_file_context_fkey"
  FOREIGN KEY ("fileId", "projectId")
  REFERENCES public."file"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_file_version_fkey"
  FOREIGN KEY ("fileVersionId")
  REFERENCES public."file_version"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."signed_contract_archive"
  ADD CONSTRAINT "signed_contract_archive_uploadedByUserId_fkey"
  FOREIGN KEY ("uploadedByUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;