BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TYPE "QuotationDraftPublicationResponseType" AS ENUM (
  'INTERESTED',
  'CONTACT_REQUESTED'
);

CREATE UNIQUE INDEX "quotation_draft_publication_id_context_key"
  ON public."quotation_draft_publication" (
    "id",
    "projectId",
    "requirementId",
    "selectionRunId"
  );

CREATE TABLE public."quotation_draft_publication_response" (
  "id" text NOT NULL,
  "publicationId" text NOT NULL,
  "projectId" text NOT NULL,
  "requirementId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "customerUserId" text NOT NULL,
  "responseType" "QuotationDraftPublicationResponseType" NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'QUOTE_RESPONSE_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_publication_response_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_publication_response_operation_check"
    CHECK (
      "operationType" = 'QUOTE_RESPONSE_CREATE'
      AND "protocolVersion" = 2
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_draft_publication_response_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$')
);

CREATE UNIQUE INDEX "quotation_draft_publication_response_publication_customer_key"
  ON public."quotation_draft_publication_response" (
    "publicationId",
    "customerUserId"
  );
CREATE UNIQUE INDEX "quotation_draft_publication_response_customer_request_key"
  ON public."quotation_draft_publication_response" (
    "customerUserId",
    "requestKey"
  );
CREATE INDEX "quotation_draft_publication_response_project_created_idx"
  ON public."quotation_draft_publication_response" (
    "projectId",
    "createdAt"
  );

ALTER TABLE public."quotation_draft_publication_response"
  ADD CONSTRAINT "quotation_draft_publication_response_publication_context_fkey"
  FOREIGN KEY (
    "publicationId",
    "projectId",
    "requirementId",
    "selectionRunId"
  )
  REFERENCES public."quotation_draft_publication" (
    "id",
    "projectId",
    "requirementId",
    "selectionRunId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication_response"
  ADD CONSTRAINT "quotation_draft_publication_response_customerUserId_fkey"
  FOREIGN KEY ("customerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."quotation_draft_publication_response_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'quotation draft publication responses are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_publication_response_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_publication_response"
FOR EACH ROW
EXECUTE FUNCTION public."quotation_draft_publication_response_guard"();

COMMIT;
