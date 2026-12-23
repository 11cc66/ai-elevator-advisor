BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."selection_run" AS sr
    JOIN public."building_requirement" AS br
      ON br."id" = sr."requirementId"
    WHERE br."projectId" IS DISTINCT FROM sr."projectId"
  ) THEN
    RAISE EXCEPTION
      'selection_run contains a cross-project requirement relation; manual review is required'
      USING ERRCODE = '23514';
  END IF;
END;
$precheck$;

ALTER TABLE public."building_requirement"
  ADD CONSTRAINT "building_requirement_id_projectId_key"
  UNIQUE ("id", "projectId");

ALTER TABLE public."selection_run"
  ADD COLUMN "requirementProjectId" text;

UPDATE public."selection_run" AS sr
SET "requirementProjectId" = br."projectId"
FROM public."building_requirement" AS br
WHERE br."id" = sr."requirementId"
  AND br."projectId" = sr."projectId"
  AND sr."requirementProjectId" IS NULL;

DO $derive$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."selection_run"
    WHERE "requirementProjectId" IS NULL
  ) THEN
    RAISE EXCEPTION
      'selection_run.requirementProjectId cannot be derived exactly; no value was guessed'
      USING ERRCODE = '23514';
  END IF;
END;
$derive$;

ALTER TABLE public."selection_run"
  ALTER COLUMN "requirementProjectId" SET NOT NULL;

ALTER TABLE public."selection_run"
  ADD CONSTRAINT "selection_run_id_projectId_requirementId_key"
  UNIQUE ("id", "projectId", "requirementId");

ALTER TABLE public."selection_run"
  ADD CONSTRAINT "selection_run_requirement_project_fkey"
  FOREIGN KEY ("requirementId", "requirementProjectId")
  REFERENCES public."building_requirement" ("id", "projectId")
  ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE public."selection_run"
  VALIDATE CONSTRAINT "selection_run_requirement_project_fkey";

ALTER TABLE public."selection_run"
  ADD CONSTRAINT "selection_run_requirement_project_same_check"
  CHECK ("requirementProjectId" = "projectId")
  NOT VALID;

ALTER TABLE public."selection_run"
  VALIDATE CONSTRAINT "selection_run_requirement_project_same_check";

ALTER TABLE public."sales_handoff"
  ADD COLUMN "boundRequirementId" text,
  ADD COLUMN "requirementProjectId" text,
  ADD COLUMN "boundSelectionRunId" text,
  ADD COLUMN "selectionRunProjectId" text,
  ADD COLUMN "selectionRunRequirementId" text,
  ADD COLUMN "createPayload" jsonb;

ALTER TABLE public."sales_handoff"
  ADD CONSTRAINT "sales_handoff_context_complete_check"
  CHECK (
    (
      "boundRequirementId" IS NULL
      AND "requirementProjectId" IS NULL
      AND "boundSelectionRunId" IS NULL
      AND "selectionRunProjectId" IS NULL
      AND "selectionRunRequirementId" IS NULL
      AND "createPayload" IS NULL
    )
    OR
    (
      "boundRequirementId" IS NOT NULL
      AND "requirementProjectId" IS NOT NULL
      AND "boundSelectionRunId" IS NOT NULL
      AND "selectionRunProjectId" IS NOT NULL
      AND "selectionRunRequirementId" IS NOT NULL
      AND "createPayload" IS NOT NULL
      AND jsonb_typeof("createPayload") = 'object'
    )
  )
  NOT VALID;

ALTER TABLE public."sales_handoff"
  VALIDATE CONSTRAINT "sales_handoff_context_complete_check";

ALTER TABLE public."sales_handoff"
  ADD CONSTRAINT "sales_handoff_bound_requirement_fkey"
  FOREIGN KEY ("boundRequirementId", "requirementProjectId")
  REFERENCES public."building_requirement" ("id", "projectId")
  ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE public."sales_handoff"
  VALIDATE CONSTRAINT "sales_handoff_bound_requirement_fkey";

ALTER TABLE public."sales_handoff"
  ADD CONSTRAINT "sales_handoff_bound_selection_run_fkey"
  FOREIGN KEY (
    "boundSelectionRunId",
    "selectionRunProjectId",
    "selectionRunRequirementId"
  )
  REFERENCES public."selection_run" ("id", "projectId", "requirementId")
  ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE public."sales_handoff"
  VALIDATE CONSTRAINT "sales_handoff_bound_selection_run_fkey";

ALTER TABLE public."sales_handoff"
  ADD CONSTRAINT "sales_handoff_context_same_project_check"
  CHECK (
    "boundRequirementId" IS NULL
    OR (
      "requirementProjectId" = "projectId"
      AND "selectionRunProjectId" = "projectId"
      AND "selectionRunRequirementId" = "boundRequirementId"
    )
  )
  NOT VALID;

ALTER TABLE public."sales_handoff"
  VALIDATE CONSTRAINT "sales_handoff_context_same_project_check";

CREATE UNIQUE INDEX "sales_handoff_project_context_key"
  ON public."sales_handoff" (
    "projectId",
    "boundRequirementId",
    "boundSelectionRunId"
  );

ALTER TABLE public."sales_follow_up_note"
  ADD COLUMN "requestKey" varchar(100),
  ADD COLUMN "operationType" varchar(64),
  ADD COLUMN "protocolVersion" integer,
  ADD COLUMN "requestPayload" jsonb,
  ADD COLUMN "statusAfter" public."SalesHandoffStatus";

ALTER TABLE public."sales_follow_up_note"
  ADD CONSTRAINT "sales_follow_up_note_receipt_complete_check"
  CHECK (
    (
      "requestKey" IS NULL
      AND "operationType" IS NULL
      AND "protocolVersion" IS NULL
      AND "requestPayload" IS NULL
      AND "statusAfter" IS NULL
    )
    OR
    (
      "requestKey" IS NOT NULL
      AND "operationType" = 'SALES_FOLLOW_UP_NOTE'
      AND "protocolVersion" = 2
      AND "requestPayload" IS NOT NULL
      AND jsonb_typeof("requestPayload") = 'object'
      AND "statusAfter" IS NOT NULL
    )
  )
  NOT VALID;

ALTER TABLE public."sales_follow_up_note"
  VALIDATE CONSTRAINT "sales_follow_up_note_receipt_complete_check";

CREATE UNIQUE INDEX "sales_follow_up_note_operation_request_key"
  ON public."sales_follow_up_note" (
    "authorUserId",
    "operationType",
    "requestKey"
  )
  WHERE "operationType" IS NOT NULL
    AND "requestKey" IS NOT NULL;

COMMIT;
