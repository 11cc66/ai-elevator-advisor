BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TYPE "QuotationContractPreparationReviewOutcome" AS ENUM (
  'APPROVED',
  'RETURNED'
);

CREATE UNIQUE INDEX "quotation_contract_preparation_draft_review_binding_key"
  ON public."quotation_contract_preparation_draft" (
    "id",
    "projectId",
    "handoffId",
    "confirmationId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  );

CREATE UNIQUE INDEX "quotation_contract_preparation_item_followup_binding_key"
  ON public."quotation_contract_preparation_item_followup" (
    "preparationId",
    "itemId",
    "id"
  );

CREATE TABLE public."quotation_contract_preparation_review_submission" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "preparationId" text NOT NULL,
  "confirmationId" text NOT NULL,
  "publicationId" text NOT NULL,
  "versionId" text NOT NULL,
  "requirementId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "submittedById" text NOT NULL,
  "quotationVersion" integer NOT NULL,
  "quoteSnapshot" jsonb NOT NULL,
  "checklistSnapshot" jsonb NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL
    DEFAULT 'CONTRACT_PREPARATION_REVIEW_SUBMIT',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_contract_prep_review_submission_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_prep_review_submission_operation_check"
    CHECK (
      "operationType" = 'CONTRACT_PREPARATION_REVIEW_SUBMIT'
      AND "protocolVersion" = 2
      AND jsonb_typeof("quoteSnapshot") = 'object'
      AND jsonb_typeof("checklistSnapshot") = 'array'
      AND CASE
        WHEN jsonb_typeof("checklistSnapshot") = 'array'
          THEN jsonb_array_length("checklistSnapshot") > 0
        ELSE false
      END
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_contract_prep_review_submission_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'),
  CONSTRAINT "quotation_contract_prep_review_submission_content_check"
    CHECK (
      "quotationVersion" > 0
      AND btrim("projectId") <> ''
      AND btrim("handoffId") <> ''
      AND btrim("preparationId") <> ''
      AND btrim("confirmationId") <> ''
      AND btrim("publicationId") <> ''
      AND btrim("versionId") <> ''
      AND btrim("requirementId") <> ''
      AND btrim("selectionRunId") <> ''
      AND btrim("submittedById") <> ''
    )
);

CREATE UNIQUE INDEX "quotation_contract_prep_review_submission_item_binding_key"
  ON public."quotation_contract_preparation_review_submission" (
    "id",
    "preparationId"
  );
CREATE UNIQUE INDEX "quotation_contract_prep_review_submission_submitter_req_key"
  ON public."quotation_contract_preparation_review_submission" (
    "submittedById",
    "requestKey"
  );
CREATE INDEX "quotation_contract_prep_review_submission_project_created_idx"
  ON public."quotation_contract_preparation_review_submission" (
    "projectId",
    "createdAt"
  );
CREATE INDEX "quotation_contract_prep_review_submission_prep_created_idx"
  ON public."quotation_contract_preparation_review_submission" (
    "preparationId",
    "createdAt"
  );
CREATE INDEX "quotation_contract_prep_review_submission_handoff_created_idx"
  ON public."quotation_contract_preparation_review_submission" (
    "handoffId",
    "createdAt"
  );

ALTER TABLE public."quotation_contract_preparation_review_submission"
  ADD CONSTRAINT "quotation_contract_prep_review_submission_draft_fkey"
  FOREIGN KEY (
    "preparationId",
    "projectId",
    "handoffId",
    "confirmationId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  )
  REFERENCES public."quotation_contract_preparation_draft" (
    "id",
    "projectId",
    "handoffId",
    "confirmationId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."quotation_contract_preparation_review_submission"
  ADD CONSTRAINT "quotation_contract_prep_review_submission_submittedBy_fkey"
  FOREIGN KEY ("submittedById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_contract_preparation_review_submission_item" (
  "submissionId" text NOT NULL,
  "preparationId" text NOT NULL,
  "itemId" text NOT NULL,
  "latestFollowupId" text NOT NULL,
  "label" varchar(300) NOT NULL,
  "sortOrder" integer NOT NULL,
  "status" public."QuotationContractPreparationItemFollowupStatus" NOT NULL,
  "internalNote" varchar(4000),
  "updatedAt" timestamptz(6) NOT NULL,
  "updatedByName" varchar(120) NOT NULL,
  CONSTRAINT "quotation_contract_prep_review_submission_item_pkey"
    PRIMARY KEY ("submissionId", "itemId"),
  CONSTRAINT "quotation_contract_prep_review_submission_item_content_check"
    CHECK (
      btrim("label") <> ''
      AND "sortOrder" > 0
      AND "status" = 'VERIFIED'
      AND (
        "internalNote" IS NULL
        OR (
          char_length("internalNote") BETWEEN 1 AND 4000
          AND "internalNote" ~ '[^[:space:]]'
        )
      )
      AND "latestFollowupId" ~ '^[A-Za-z0-9_-]{1,128}$'
      AND btrim("updatedByName") <> ''
    )
);

CREATE UNIQUE INDEX "quotation_contract_prep_review_submission_item_sort_key"
  ON public."quotation_contract_preparation_review_submission_item" (
    "submissionId",
    "sortOrder"
  );

ALTER TABLE public."quotation_contract_preparation_review_submission_item"
  ADD CONSTRAINT "quotation_contract_prep_review_submission_item_sub_fkey"
  FOREIGN KEY ("submissionId", "preparationId")
  REFERENCES public."quotation_contract_preparation_review_submission" (
    "id",
    "preparationId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."quotation_contract_preparation_review_submission_item"
  ADD CONSTRAINT "quotation_contract_prep_review_submission_item_followup_fkey"
  FOREIGN KEY ("preparationId", "itemId", "latestFollowupId")
  REFERENCES public."quotation_contract_preparation_item_followup" (
    "preparationId",
    "itemId",
    "id"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_contract_preparation_review_decision" (
  "id" text NOT NULL,
  "submissionId" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "preparationId" text NOT NULL,
  "reviewerUserId" text NOT NULL,
  "decision" public."QuotationContractPreparationReviewOutcome" NOT NULL,
  "reason" text,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL
    DEFAULT 'CONTRACT_PREPARATION_REVIEW_DECIDE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_contract_prep_review_decision_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_prep_review_decision_operation_check"
    CHECK (
      "operationType" = 'CONTRACT_PREPARATION_REVIEW_DECIDE'
      AND "protocolVersion" = 2
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_contract_prep_review_decision_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'),
  CONSTRAINT "quotation_contract_prep_review_decision_reason_check"
    CHECK (
      (
        "reason" IS NULL
        OR (
          char_length("reason") BETWEEN 1 AND 4000
          AND "reason" ~ '[^[:space:]]'
        )
      )
      AND (
        "decision" = 'APPROVED'
        OR ("decision" = 'RETURNED' AND "reason" IS NOT NULL)
      )
    )
);

CREATE UNIQUE INDEX "quotation_contract_prep_review_decision_submission_key"
  ON public."quotation_contract_preparation_review_decision" (
    "submissionId"
  );
CREATE UNIQUE INDEX "quotation_contract_prep_review_decision_reviewer_request_key"
  ON public."quotation_contract_preparation_review_decision" (
    "reviewerUserId",
    "requestKey"
  );
CREATE INDEX "quotation_contract_prep_review_decision_project_created_idx"
  ON public."quotation_contract_preparation_review_decision" (
    "projectId",
    "createdAt"
  );
CREATE INDEX "quotation_contract_prep_review_decision_prep_created_idx"
  ON public."quotation_contract_preparation_review_decision" (
    "preparationId",
    "createdAt"
  );

ALTER TABLE public."quotation_contract_preparation_review_decision"
  ADD CONSTRAINT "quotation_contract_prep_review_decision_sub_fkey"
  FOREIGN KEY ("submissionId")
  REFERENCES public."quotation_contract_preparation_review_submission" ("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."quotation_contract_preparation_review_decision"
  ADD CONSTRAINT "quotation_contract_prep_review_decision_reviewer_fkey"
  FOREIGN KEY ("reviewerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "quotation_contract_prep_review_submission_guard"
BEFORE UPDATE OR DELETE ON
  public."quotation_contract_preparation_review_submission"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE TRIGGER "quotation_contract_prep_review_submission_item_guard"
BEFORE UPDATE OR DELETE ON
  public."quotation_contract_preparation_review_submission_item"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE TRIGGER "quotation_contract_prep_review_decision_guard"
BEFORE UPDATE OR DELETE ON
  public."quotation_contract_preparation_review_decision"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

COMMIT;
