BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $types$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'QuotationDraftStatus'
  ) THEN
    CREATE TYPE public."QuotationDraftStatus" AS ENUM (
      'DRAFT',
      'INTERNAL_REVIEW_PENDING',
      'SUPERSEDED'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'QuotationDraftLineCategory'
  ) THEN
    CREATE TYPE public."QuotationDraftLineCategory" AS ENUM (
      'EQUIPMENT',
      'INSTALLATION',
      'CIVIL_SHAFT',
      'TAX'
    );
  END IF;
END;
$types$;

CREATE UNIQUE INDEX "sales_handoff_id_projectId_key"
  ON public."sales_handoff" ("id", "projectId");

CREATE TABLE public."quotation_draft" (
  "id" text NOT NULL,
  "projectId" text NOT NULL,
  "handoffId" text NOT NULL,
  "requirementId" text NOT NULL,
  "requirementProjectId" text NOT NULL,
  "selectionRunId" text NOT NULL,
  "selectionRunProjectId" text NOT NULL,
  "selectionRunRequirementId" text NOT NULL,
  "createdById" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quotation_draft_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_context_check" CHECK (
    "requirementProjectId" = "projectId"
    AND "selectionRunProjectId" = "projectId"
    AND "selectionRunRequirementId" = "requirementId"
  )
);

CREATE UNIQUE INDEX "quotation_draft_context_key"
  ON public."quotation_draft" (
    "projectId",
    "handoffId",
    "requirementId",
    "selectionRunId"
  );
CREATE UNIQUE INDEX "quotation_draft_id_projectId_key"
  ON public."quotation_draft" ("id", "projectId");
CREATE INDEX "quotation_draft_handoff_created_idx"
  ON public."quotation_draft" ("handoffId", "createdAt");

ALTER TABLE public."quotation_draft"
  ADD CONSTRAINT "quotation_draft_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft"
  ADD CONSTRAINT "quotation_draft_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft"
  ADD CONSTRAINT "quotation_draft_handoff_context_fkey"
  FOREIGN KEY ("handoffId", "projectId")
  REFERENCES public."sales_handoff"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft"
  ADD CONSTRAINT "quotation_draft_requirement_context_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement"("id", "projectId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft"
  ADD CONSTRAINT "quotation_draft_selection_context_fkey"
  FOREIGN KEY (
    "selectionRunId",
    "selectionRunProjectId",
    "selectionRunRequirementId"
  )
  REFERENCES public."selection_run"("id", "projectId", "requirementId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_draft_version" (
  "id" text NOT NULL,
  "draftId" text NOT NULL,
  "version" integer NOT NULL,
  "status" public."QuotationDraftStatus" NOT NULL DEFAULT 'DRAFT',
  "scope" text NOT NULL,
  "currency" varchar(8) NOT NULL DEFAULT 'CNY',
  "subtotalAmountMinor" integer NOT NULL,
  "taxAmountMinor" integer NOT NULL,
  "totalAmountMinor" integer NOT NULL,
  "dataClassification" public."DataClassification" NOT NULL DEFAULT 'DEMO_MOCK',
  "saveRequestKey" varchar(100) NOT NULL,
  "requestPayload" jsonb NOT NULL,
  "createdById" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedAt" timestamptz(6),
  CONSTRAINT "quotation_draft_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_version_number_check" CHECK ("version" >= 1),
  CONSTRAINT "quotation_draft_version_scope_check" CHECK (
    char_length("scope") BETWEEN 1 AND 4000
  ),
  CONSTRAINT "quotation_draft_version_amount_check" CHECK (
    "subtotalAmountMinor" BETWEEN 0 AND 2000000000
    AND "taxAmountMinor" BETWEEN 0 AND 1000000000
    AND "totalAmountMinor" BETWEEN 0 AND 2000000000
    AND "totalAmountMinor" = "subtotalAmountMinor" + "taxAmountMinor"
  ),
  CONSTRAINT "quotation_draft_version_demo_check" CHECK (
    "dataClassification" = 'DEMO_MOCK'
  ),
  CONSTRAINT "quotation_draft_version_request_key_check" CHECK (
    "saveRequestKey" ~ '^[A-Za-z0-9_-]{16,100}$'
    AND jsonb_typeof("requestPayload") = 'object'
  ),
  CONSTRAINT "quotation_draft_version_submission_check" CHECK (
    ("status" = 'DRAFT' AND "submittedAt" IS NULL)
    OR ("status" = 'INTERNAL_REVIEW_PENDING' AND "submittedAt" IS NOT NULL)
    OR ("status" = 'SUPERSEDED' AND "submittedAt" IS NULL)
  )
);

CREATE UNIQUE INDEX "quotation_draft_version_number_key"
  ON public."quotation_draft_version" ("draftId", "version");
CREATE UNIQUE INDEX "quotation_draft_version_save_request_key"
  ON public."quotation_draft_version" ("createdById", "saveRequestKey");
CREATE INDEX "quotation_draft_version_created_idx"
  ON public."quotation_draft_version" ("draftId", "createdAt");

ALTER TABLE public."quotation_draft_version"
  ADD CONSTRAINT "quotation_draft_version_draftId_fkey"
  FOREIGN KEY ("draftId") REFERENCES public."quotation_draft"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."quotation_draft_version"
  ADD CONSTRAINT "quotation_draft_version_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES public."user"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public."quotation_draft_line" (
  "id" text NOT NULL,
  "versionId" text NOT NULL,
  "category" public."QuotationDraftLineCategory" NOT NULL,
  "description" varchar(500) NOT NULL,
  "amountMinor" integer NOT NULL,
  "sortOrder" integer NOT NULL,
  CONSTRAINT "quotation_draft_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quotation_draft_line_description_check" CHECK (
    char_length("description") BETWEEN 1 AND 500
  ),
  CONSTRAINT "quotation_draft_line_amount_check" CHECK (
    "amountMinor" BETWEEN 0 AND 1000000000
  ),
  CONSTRAINT "quotation_draft_line_sort_order_check" CHECK (
    "sortOrder" BETWEEN 1 AND 4
  )
);

CREATE UNIQUE INDEX "quotation_draft_line_category_key"
  ON public."quotation_draft_line" ("versionId", "category");

ALTER TABLE public."quotation_draft_line"
  ADD CONSTRAINT "quotation_draft_line_versionId_fkey"
  FOREIGN KEY ("versionId") REFERENCES public."quotation_draft_version"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public."quotation_draft_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'quotation draft identity cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."handoffId" IS DISTINCT FROM OLD."handoffId"
     OR NEW."requirementId" IS DISTINCT FROM OLD."requirementId"
     OR NEW."requirementProjectId" IS DISTINCT FROM OLD."requirementProjectId"
     OR NEW."selectionRunId" IS DISTINCT FROM OLD."selectionRunId"
     OR NEW."selectionRunProjectId" IS DISTINCT FROM OLD."selectionRunProjectId"
     OR NEW."selectionRunRequirementId" IS DISTINCT FROM OLD."selectionRunRequirementId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'quotation draft identity is immutable'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_version_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'quotation draft version cannot be deleted'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."draftId" IS DISTINCT FROM OLD."draftId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."scope" IS DISTINCT FROM OLD."scope"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."subtotalAmountMinor" IS DISTINCT FROM OLD."subtotalAmountMinor"
     OR NEW."taxAmountMinor" IS DISTINCT FROM OLD."taxAmountMinor"
     OR NEW."totalAmountMinor" IS DISTINCT FROM OLD."totalAmountMinor"
     OR NEW."dataClassification" IS DISTINCT FROM OLD."dataClassification"
     OR NEW."saveRequestKey" IS DISTINCT FROM OLD."saveRequestKey"
     OR NEW."requestPayload" IS DISTINCT FROM OLD."requestPayload"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'quotation draft version content is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF OLD."status" = 'DRAFT'
     AND NEW."status" IN ('INTERNAL_REVIEW_PENDING', 'SUPERSEDED')
     AND (
       (NEW."status" = 'INTERNAL_REVIEW_PENDING' AND NEW."submittedAt" IS NOT NULL)
       OR (NEW."status" = 'SUPERSEDED' AND NEW."submittedAt" IS NULL)
     ) THEN
    RETURN NEW;
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status"
     OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" THEN
    RAISE EXCEPTION 'invalid quotation draft version transition'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_version_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_version"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_version_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_line_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'quotation draft lines are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER "quotation_draft_line_guard"
BEFORE UPDATE OR DELETE ON public."quotation_draft_line"
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_line_guard"();

CREATE OR REPLACE FUNCTION public."quotation_draft_assert_totals"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_version_id text;
  v_line_sum integer;
  v_tax_sum integer;
  v_subtotal integer;
  v_tax integer;
  v_total integer;
BEGIN
  IF TG_TABLE_NAME = 'quotation_draft_line' THEN
    v_version_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."versionId" ELSE NEW."versionId" END;
  ELSE
    v_version_id := NEW."id";
  END IF;

  SELECT
    "subtotalAmountMinor",
    "taxAmountMinor",
    "totalAmountMinor",
    COALESCE(SUM("amountMinor") FILTER (WHERE "category" <> 'TAX'), 0)::integer,
    COALESCE(SUM("amountMinor") FILTER (WHERE "category" = 'TAX'), 0)::integer
  INTO v_subtotal, v_tax, v_total, v_line_sum, v_tax_sum
  FROM public."quotation_draft_version" AS v
  LEFT JOIN public."quotation_draft_line" AS l ON l."versionId" = v."id"
  WHERE v."id" = v_version_id
  GROUP BY v."id", v."subtotalAmountMinor", v."taxAmountMinor", v."totalAmountMinor";

  IF NOT FOUND
     OR v_line_sum <> v_subtotal
     OR v_tax_sum <> v_tax
     OR v_total <> v_subtotal + v_tax THEN
    RAISE EXCEPTION 'quotation draft totals do not match categorized lines'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER "quotation_draft_version_totals_guard"
AFTER INSERT ON public."quotation_draft_version"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_assert_totals"();

CREATE CONSTRAINT TRIGGER "quotation_draft_line_totals_guard"
AFTER INSERT OR DELETE ON public."quotation_draft_line"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public."quotation_draft_assert_totals"();

COMMIT;
