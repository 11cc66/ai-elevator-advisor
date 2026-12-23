BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX "quotation_draft_publication_confirmation_context_key"
  ON public."quotation_draft_publication" (
    "id",
    "versionId",
    "projectId",
    "handoffId",
    "requirementId",
    "selectionRunId"
  );

CREATE TABLE public."quotation_draft_publication_confirmation" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "requirementId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "publicationId" text NOT NULL,
  "versionId" text NOT NULL,
  "customerUserId" text NOT NULL,
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'QUOTE_CONFIRMATION_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_publication_confirmation_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_publication_confirmation_operation_check"
    CHECK (
      "operationType" = 'QUOTE_CONFIRMATION_CREATE'
      AND "protocolVersion" = 2
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_draft_publication_confirmation_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$')
);

CREATE UNIQUE INDEX "quotation_publication_confirmation_customer_key"
  ON public."quotation_draft_publication_confirmation" (
    "publicationId",
    "customerUserId"
  );
CREATE UNIQUE INDEX "quotation_draft_publication_confirmation_customer_request_key"
  ON public."quotation_draft_publication_confirmation" (
    "customerUserId",
    "requestKey"
  );
CREATE UNIQUE INDEX "quotation_draft_publication_confirmation_binding_key"
  ON public."quotation_draft_publication_confirmation" (
    "id",
    "projectId",
    "handoffId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  );
CREATE INDEX "quotation_draft_publication_confirmation_project_created_idx"
  ON public."quotation_draft_publication_confirmation" (
    "projectId",
    "createdAt"
  );

ALTER TABLE public."quotation_draft_publication_confirmation"
  ADD CONSTRAINT "quotation_confirmation_publication_context_fkey"
  FOREIGN KEY (
    "publicationId",
    "versionId",
    "projectId",
    "handoffId",
    "requirementId",
    "selectionRunId"
  )
  REFERENCES public."quotation_draft_publication" (
    "id",
    "versionId",
    "projectId",
    "handoffId",
    "requirementId",
    "selectionRunId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_publication_confirmation"
  ADD CONSTRAINT "quotation_draft_publication_confirmation_customerUserId_fkey"
  FOREIGN KEY ("customerUserId") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_contract_preparation_draft" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "confirmationId" text NOT NULL,
  "publicationId" text NOT NULL,
  "versionId" text NOT NULL,
  "requirementId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "quotationVersion" integer NOT NULL,
  "createdById" text NOT NULL,
  "scope" text NOT NULL,
  "currency" varchar(8) NOT NULL DEFAULT 'CNY',
  "subtotalAmountMinor" integer NOT NULL,
  "taxAmountMinor" integer NOT NULL,
  "totalAmountMinor" integer NOT NULL,
  "dataClassification" public."DataClassification" NOT NULL DEFAULT 'DEMO_MOCK',
  "selectedProductId" varchar(128),
  "selectedSpecificationVersion" integer,
  "selectedBrand" varchar(120),
  "selectedModelCode" varchar(100),
  "selectedConfigurationCode" varchar(120),
  "requestKey" varchar(100) NOT NULL,
  "operationType" varchar(64) NOT NULL DEFAULT 'CONTRACT_PREPARATION_CREATE',
  "protocolVersion" integer NOT NULL DEFAULT 2,
  "requestPayload" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_contract_preparation_draft_pkey"
    PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_preparation_draft_operation_check"
    CHECK (
      "operationType" = 'CONTRACT_PREPARATION_CREATE'
      AND "protocolVersion" = 2
      AND jsonb_typeof("requestPayload") = 'object'
    ),
  CONSTRAINT "quotation_contract_preparation_draft_request_key_check"
    CHECK ("requestKey" ~ '^[A-Za-z0-9_-]{16,100}$'),
  CONSTRAINT "quotation_contract_preparation_draft_content_check"
    CHECK (
      "quotationVersion" > 0
      AND btrim("scope") <> ''
      AND btrim("currency") <> ''
      AND "subtotalAmountMinor" >= 0
      AND "taxAmountMinor" >= 0
      AND "totalAmountMinor" >= 0
      AND "totalAmountMinor" = "subtotalAmountMinor" + "taxAmountMinor"
      AND "dataClassification" = 'DEMO_MOCK'
    ),
  CONSTRAINT "quotation_contract_preparation_configuration_check"
    CHECK (
      (
        "selectedProductId" IS NULL
        AND "selectedSpecificationVersion" IS NULL
        AND "selectedBrand" IS NULL
        AND "selectedModelCode" IS NULL
        AND "selectedConfigurationCode" IS NULL
      )
      OR (
        "selectedProductId" IS NOT NULL
        AND btrim("selectedProductId") <> ''
        AND "selectedSpecificationVersion" IS NOT NULL
        AND "selectedSpecificationVersion" > 0
        AND "selectedBrand" IS NOT NULL
        AND btrim("selectedBrand") <> ''
        AND "selectedModelCode" IS NOT NULL
        AND btrim("selectedModelCode") <> ''
      )
    )
);

CREATE UNIQUE INDEX "quotation_contract_preparation_draft_confirmation_key"
  ON public."quotation_contract_preparation_draft" ("confirmationId");
CREATE UNIQUE INDEX "quotation_contract_preparation_draft_creator_request_key"
  ON public."quotation_contract_preparation_draft" (
    "createdById",
    "requestKey"
  );
CREATE INDEX "quotation_contract_preparation_draft_project_created_idx"
  ON public."quotation_contract_preparation_draft" (
    "projectId",
    "createdAt"
  );
CREATE INDEX "quotation_contract_preparation_draft_handoff_created_idx"
  ON public."quotation_contract_preparation_draft" (
    "handoffId",
    "createdAt"
  );

ALTER TABLE public."quotation_contract_preparation_draft"
  ADD CONSTRAINT "quotation_contract_preparation_draft_confirmation_context_fkey"
  FOREIGN KEY (
    "confirmationId",
    "projectId",
    "handoffId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  )
  REFERENCES public."quotation_draft_publication_confirmation" (
    "id",
    "projectId",
    "handoffId",
    "publicationId",
    "versionId",
    "requirementId",
    "selectionRunId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_contract_preparation_draft"
  ADD CONSTRAINT "quotation_contract_preparation_draft_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_contract_preparation_line" (
  "id" text NOT NULL,
  "preparationId" text NOT NULL,
  "category" public."QuotationDraftLineCategory" NOT NULL,
  "description" varchar(500) NOT NULL,
  "amountMinor" integer NOT NULL,
  "sortOrder" integer NOT NULL,
  CONSTRAINT "quotation_contract_preparation_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_preparation_line_content_check"
    CHECK (
      btrim("description") <> ''
      AND "amountMinor" >= 0
      AND "sortOrder" > 0
    )
);

CREATE UNIQUE INDEX "quotation_contract_preparation_line_category_key"
  ON public."quotation_contract_preparation_line" (
    "preparationId",
    "category"
  );

ALTER TABLE public."quotation_contract_preparation_line"
  ADD CONSTRAINT "quotation_contract_preparation_line_preparationId_fkey"
  FOREIGN KEY ("preparationId")
  REFERENCES public."quotation_contract_preparation_draft"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_contract_preparation_item" (
  "id" text NOT NULL,
  "preparationId" text NOT NULL,
  "label" varchar(300) NOT NULL,
  "sortOrder" integer NOT NULL,
  CONSTRAINT "quotation_contract_preparation_item_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_contract_preparation_item_content_check"
    CHECK (
      char_length(btrim("label")) BETWEEN 1 AND 300
      AND "sortOrder" > 0
    )
);

CREATE UNIQUE INDEX "quotation_contract_preparation_item_sort_key"
  ON public."quotation_contract_preparation_item" (
    "preparationId",
    "sortOrder"
  );
CREATE UNIQUE INDEX "quotation_contract_preparation_item_label_key"
  ON public."quotation_contract_preparation_item" (
    "preparationId",
    "label"
  );

ALTER TABLE public."quotation_contract_preparation_item"
  ADD CONSTRAINT "quotation_contract_preparation_item_preparationId_fkey"
  FOREIGN KEY ("preparationId")
  REFERENCES public."quotation_contract_preparation_draft"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION
      'quotation confirmation and contract preparation records are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_publication_confirmation_guard"
BEFORE UPDATE OR DELETE ON
  public."quotation_draft_publication_confirmation"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE TRIGGER "quotation_contract_preparation_draft_guard"
BEFORE UPDATE OR DELETE ON public."quotation_contract_preparation_draft"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE TRIGGER "quotation_contract_preparation_line_guard"
BEFORE UPDATE OR DELETE ON public."quotation_contract_preparation_line"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE TRIGGER "quotation_contract_preparation_item_guard"
BEFORE UPDATE OR DELETE ON public."quotation_contract_preparation_item"
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_confirmation_preparation_append_only_guard"();

CREATE OR REPLACE FUNCTION
  public."quotation_contract_preparation_assert_children"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_line_count integer;
  v_subtotal integer;
  v_tax integer;
  v_item_count integer;
BEGIN
  SELECT
    count(*)::integer,
    coalesce(
      sum(CASE WHEN category = 'TAX' THEN 0 ELSE "amountMinor" END),
      0
    )::integer,
    coalesce(
      sum(CASE WHEN category = 'TAX' THEN "amountMinor" ELSE 0 END),
      0
    )::integer
  INTO v_line_count, v_subtotal, v_tax
  FROM public."quotation_contract_preparation_line"
  WHERE "preparationId" = NEW."id";
  IF v_line_count = 0
     OR v_subtotal IS DISTINCT FROM NEW."subtotalAmountMinor"
     OR v_tax IS DISTINCT FROM NEW."taxAmountMinor" THEN
    RAISE EXCEPTION
      'contract preparation fee snapshot does not match its draft totals'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer
  INTO v_item_count
  FROM public."quotation_contract_preparation_item"
  WHERE "preparationId" = NEW."id";
  IF v_item_count = 0 THEN
    RAISE EXCEPTION
      'contract preparation draft must list pending materials'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_contract_preparation_children_guard"
AFTER INSERT ON public."quotation_contract_preparation_draft"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION
  public."quotation_contract_preparation_assert_children"();

COMMIT;
