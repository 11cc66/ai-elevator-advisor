\set ON_ERROR_STOP on

CREATE SCHEMA sales_security;

CREATE TYPE public."DocumentDiffManualReviewStatus" AS ENUM (
  'REVIEWED',
  'FOLLOW_UP_REQUIRED'
);

CREATE TABLE public."project" (
  "id" text PRIMARY KEY
);

CREATE TABLE public."project_permission" (
  "projectId" text NOT NULL,
  "userId" text NOT NULL,
  "permissionCode" text NOT NULL,
  PRIMARY KEY ("projectId", "userId", "permissionCode"),
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
);

CREATE TABLE public."sales_handoff" (
  "id" text PRIMARY KEY,
  "projectId" text NOT NULL,
  "boundRequirementId" text NOT NULL,
  "boundSelectionRunId" text NOT NULL,
  "assignedToId" text,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("id", "projectId"),
  UNIQUE ("projectId", "boundRequirementId", "boundSelectionRunId"),
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
);

CREATE TABLE public."file" (
  "id" text PRIMARY KEY,
  "projectId" text NOT NULL,
  UNIQUE ("id", "projectId"),
  FOREIGN KEY ("projectId") REFERENCES public."project"("id")
);

CREATE TABLE public."file_version" (
  "id" text PRIMARY KEY,
  "fileId" text NOT NULL,
  "detectedMimeType" text,
  FOREIGN KEY ("fileId") REFERENCES public."file"("id")
);

CREATE TABLE public."file_extraction" (
  "id" text PRIMARY KEY,
  "fileVersionId" text NOT NULL,
  "status" text NOT NULL,
  FOREIGN KEY ("fileVersionId") REFERENCES public."file_version"("id")
);

CREATE TABLE public."document_diff_manual_review" (
  "id" text PRIMARY KEY,
  "projectId" text NOT NULL,
  "baselineExtractionId" text NOT NULL,
  "comparisonExtractionId" text NOT NULL,
  "fieldKey" varchar(100) NOT NULL,
  "revision" integer NOT NULL,
  "reviewStatus" public."DocumentDiffManualReviewStatus" NOT NULL,
  "note" text,
  "actorUserId" text NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (
    "projectId",
    "baselineExtractionId",
    "comparisonExtractionId",
    "fieldKey",
    "revision"
  ),
  CHECK ("baselineExtractionId" <> "comparisonExtractionId"),
  CHECK ("revision" > 0)
);

CREATE TABLE public."test_field_label" (
  "projectId" text NOT NULL,
  "baselineExtractionId" text NOT NULL,
  "comparisonExtractionId" text NOT NULL,
  "fieldKey" varchar(100) NOT NULL,
  "fieldLabel" varchar(160) NOT NULL,
  PRIMARY KEY (
    "projectId",
    "baselineExtractionId",
    "comparisonExtractionId",
    "fieldKey"
  )
);

CREATE TABLE public."test_command_receipt" (
  "requestId" text PRIMARY KEY,
  "actorUserId" text NOT NULL,
  "projectId" text NOT NULL,
  "operationType" text NOT NULL,
  "payloadDigest" char(64) NOT NULL,
  "response" jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO public."project" ("id") VALUES
  ('project-a'),
  ('project-b');

INSERT INTO public."file" ("id", "projectId") VALUES
  ('file-a-base', 'project-a'),
  ('file-a-compare', 'project-a'),
  ('file-a-other-base', 'project-a'),
  ('file-a-other-compare', 'project-a'),
  ('file-a-seal-base', 'project-a'),
  ('file-a-seal-compare', 'project-a'),
  ('file-a-empty-seal-base', 'project-a'),
  ('file-a-empty-seal-compare', 'project-a'),
  ('file-b-base', 'project-b'),
  ('file-b-compare', 'project-b');

INSERT INTO public."file_version"
  ("id", "fileId", "detectedMimeType")
VALUES
  ('version-a-base', 'file-a-base', 'application/pdf'),
  ('version-a-compare', 'file-a-compare', 'application/pdf'),
  ('version-a-other-base', 'file-a-other-base', 'application/pdf'),
  ('version-a-other-compare', 'file-a-other-compare', 'application/pdf'),
  ('version-a-seal-base', 'file-a-seal-base', 'application/pdf'),
  ('version-a-seal-compare', 'file-a-seal-compare', 'application/pdf'),
  ('version-a-empty-seal-base', 'file-a-empty-seal-base', 'application/pdf'),
  ('version-a-empty-seal-compare', 'file-a-empty-seal-compare', 'application/pdf'),
  ('version-b-base', 'file-b-base', 'application/pdf'),
  ('version-b-compare', 'file-b-compare', 'application/pdf');

INSERT INTO public."file_extraction"
  ("id", "fileVersionId", "status")
VALUES
  ('extract-a-base', 'version-a-base', 'COMPLETED'),
  ('extract-a-compare', 'version-a-compare', 'COMPLETED'),
  ('extract-a-other-base', 'version-a-other-base', 'COMPLETED'),
  ('extract-a-other-compare', 'version-a-other-compare', 'COMPLETED'),
  ('extract-a-seal-base', 'version-a-seal-base', 'COMPLETED'),
  ('extract-a-seal-compare', 'version-a-seal-compare', 'COMPLETED'),
  ('extract-a-empty-seal-base', 'version-a-empty-seal-base', 'COMPLETED'),
  ('extract-a-empty-seal-compare', 'version-a-empty-seal-compare', 'COMPLETED'),
  ('extract-b-base', 'version-b-base', 'COMPLETED'),
  ('extract-b-compare', 'version-b-compare', 'COMPLETED');

INSERT INTO public."document_diff_manual_review"
  (
    "id",
    "projectId",
    "baselineExtractionId",
    "comparisonExtractionId",
    "fieldKey",
    "revision",
    "reviewStatus",
    "note",
    "actorUserId"
  )
VALUES
  (
    'review-a-budget-1',
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'budgetMax',
    1,
    'FOLLOW_UP_REQUIRED',
    'INTERNAL_NOTE_MUST_NOT_ESCAPE',
    'customer-a'
  ),
  (
    'review-a-floor-1',
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'floorCount',
    1,
    'REVIEWED',
    'INTERNAL_FLOOR_NOTE',
    'customer-a'
  ),
  (
    'review-a-site-1',
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'siteConditions',
    1,
    'FOLLOW_UP_REQUIRED',
    'INTERNAL_SITE_NOTE',
    'customer-a'
  ),
  (
    'review-a-seal-existing-1',
    'project-a',
    'extract-a-seal-base',
    'extract-a-seal-compare',
    'budgetMax',
    1,
    'FOLLOW_UP_REQUIRED',
    'SEAL_EXISTING_NOTE',
    'customer-a'
  ),
  (
    'review-b-budget-1',
    'project-b',
    'extract-b-base',
    'extract-b-compare',
    'budgetMax',
    1,
    'FOLLOW_UP_REQUIRED',
    'CROSS_PROJECT_NOTE',
    'customer-b'
  );

INSERT INTO public."test_field_label"
  (
    "projectId",
    "baselineExtractionId",
    "comparisonExtractionId",
    "fieldKey",
    "fieldLabel"
  )
VALUES
  (
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'budgetMax',
    '预算上限'
  ),
  (
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'floorCount',
    '楼层数量'
  ),
  (
    'project-a',
    'extract-a-base',
    'extract-a-compare',
    'siteConditions',
    '现场条件'
  ),
  (
    'project-a',
    'extract-a-seal-base',
    'extract-a-seal-compare',
    'budgetMax',
    '预算上限'
  ),
  (
    'project-b',
    'extract-b-base',
    'extract-b-compare',
    'budgetMax',
    '预算上限'
  );

INSERT INTO public."project_permission"
  ("projectId", "userId", "permissionCode")
VALUES
  ('project-a', 'customer-a', 'file.read'),
  ('project-a', 'customer-a', 'sales.handoff.create'),
  ('project-a', 'customer-no-file', 'sales.handoff.create'),
  ('project-a', 'sales-assigned-a', 'sales.manage'),
  ('project-a', 'sales-other-a', 'sales.manage'),
  ('project-a', 'admin-a', 'project.manage'),
  ('project-b', 'sales-assigned-b', 'sales.manage');
