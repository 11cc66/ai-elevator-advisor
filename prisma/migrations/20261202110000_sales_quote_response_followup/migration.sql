BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX "quotation_draft_publication_response_id_publication_key"
  ON public."quotation_draft_publication_response" ("id", "publicationId");

ALTER TABLE public."sales_follow_up_note"
  ADD COLUMN "quoteResponseId" text,
  ADD COLUMN "quotePublicationId" text;

ALTER TABLE public."sales_follow_up_note"
  ADD CONSTRAINT "sales_follow_up_note_quote_response_pair_check"
  CHECK (
    ("quoteResponseId" IS NULL AND "quotePublicationId" IS NULL)
    OR
    ("quoteResponseId" IS NOT NULL AND "quotePublicationId" IS NOT NULL)
  );

ALTER TABLE public."sales_follow_up_note"
  ADD CONSTRAINT "sales_follow_up_note_quote_response_context_fkey"
  FOREIGN KEY ("quoteResponseId", "quotePublicationId")
  REFERENCES public."quotation_draft_publication_response" (
    "id",
    "publicationId"
  )
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "sales_follow_up_note_quote_response_key"
  ON public."sales_follow_up_note" ("quoteResponseId");
CREATE UNIQUE INDEX "sales_follow_up_note_quote_response_publication_key"
  ON public."sales_follow_up_note" (
    "quoteResponseId",
    "quotePublicationId"
  );
CREATE INDEX "sales_follow_up_note_quote_publication_idx"
  ON public."sales_follow_up_note" ("quotePublicationId");

COMMIT;
