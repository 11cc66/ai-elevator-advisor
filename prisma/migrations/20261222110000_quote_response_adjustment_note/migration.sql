BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public."quotation_draft_publication_response"
  ADD COLUMN "adjustmentNote" varchar(300);

ALTER TABLE public."quotation_draft_publication_response"
  ADD CONSTRAINT "quotation_draft_publication_response_adjustment_note_check"
  CHECK (
    "adjustmentNote" IS NULL
    OR (
      "responseType" =
        'ADJUSTMENT_REQUESTED'::public."QuotationDraftPublicationResponseType"
      AND char_length("adjustmentNote") BETWEEN 1 AND 300
      AND "adjustmentNote" ~ '[^[:space:]]'
    )
  ) NOT VALID;

ALTER TABLE public."quotation_draft_publication_response"
  VALIDATE CONSTRAINT
    "quotation_draft_publication_response_adjustment_note_check";

COMMIT;
