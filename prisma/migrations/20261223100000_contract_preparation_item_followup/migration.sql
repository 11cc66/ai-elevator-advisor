BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE TYPE "QuotationContractPreparationItemFollowupStatus" AS ENUM (
  'PENDING',
  'VERIFIED'
);

CREATE UNIQUE INDEX "quotation_contract_preparation_item_preparation_item_key"
  ON public."quotation_contract_preparation_item" (
    "preparationId",
    "id"
  );

CREATE TABLE public."quotation_contract_preparation_item_followup" (
  "id" text NOT NULL,
  "preparationId" text NOT NULL,
  "itemId" text NOT NULL,
  "status"
    public."QuotationContractPreparationItemFollowupStatus" NOT NULL,
  "internalNote" varchar(4000),
  "createdById" text NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL
    DEFAULT 'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_contract_preparation_item_followup_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_preparation_item_followup_operation_check"
    CHECK (
      "operationType" = 'CONTRACT_PREPARATION_ITEM_FOLLOWUP'
      AND "protocolVersion" = 2
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_contract_preparation_item_followup_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'),
  CONSTRAINT "quotation_contract_preparation_item_followup_note_check"
    CHECK (
      "internalNote" IS NULL
      OR (
        char_length("internalNote") BETWEEN 1 AND 4000
        AND "internalNote" ~ '[^[:space:]]'
      )
    )
);

CREATE UNIQUE INDEX "quotation_contract_prep_item_followup_creator_request_key"
  ON public."quotation_contract_preparation_item_followup" (
    "createdById",
    "requestKey"
  );
CREATE INDEX "quotation_contract_prep_item_followup_item_created_idx"
  ON public."quotation_contract_preparation_item_followup" (
    "preparationId",
    "itemId",
    "createdAt",
    "id"
  );

ALTER TABLE public."quotation_contract_preparation_item_followup"
  ADD CONSTRAINT "quotation_contract_prep_item_followup_item_fkey"
  FOREIGN KEY ("preparationId", "itemId")
  REFERENCES public."quotation_contract_preparation_item" (
    "preparationId",
    "id"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_contract_preparation_item_followup"
  ADD CONSTRAINT "quotation_contract_prep_item_followup_createdBy_fkey"
  FOREIGN KEY ("createdById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "quotation_contract_prep_item_followup_guard"
BEFORE UPDATE OR DELETE ON
  public."quotation_contract_preparation_item_followup"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

COMMIT;
