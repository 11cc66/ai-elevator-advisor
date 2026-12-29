BEGIN;

CREATE TYPE public."FulfillmentAttachmentPurpose" AS ENUM (
  'CONSTRUCTION_TASK', 'ACCEPTANCE_SUBMISSION', 'ACCEPTANCE_REVIEW',
  'DELIVERY', 'MAINTENANCE_TICKET'
);

ALTER TABLE public.file_upload_intent
  ADD COLUMN "fulfillmentPurpose" public."FulfillmentAttachmentPurpose",
  ADD COLUMN "fulfillmentTarget" varchar(40),
  ADD COLUMN "fulfillmentExpectedVersion" integer,
  ADD CONSTRAINT fulfillment_intent_scope_check CHECK (
    ("fulfillmentPurpose" IS NULL AND "fulfillmentTarget" IS NULL AND "fulfillmentExpectedVersion" IS NULL)
    OR (
      "fulfillmentPurpose" IS NOT NULL
      AND "fulfillmentTarget" IS NOT NULL
      AND "fulfillmentExpectedVersion" IS NOT NULL
      AND "fulfillmentExpectedVersion" > 0
      AND "existingFileId" IS NULL
      AND "expectedCurrentFileVersionId" IS NULL
      AND "buildingId" IS NULL
      AND "installationUnitId" IS NULL
      AND CASE "fulfillmentPurpose"
        WHEN 'CONSTRUCTION_TASK' THEN "fulfillmentTarget" ~ '^[1-6]$'
        WHEN 'DELIVERY' THEN "fulfillmentTarget" = 'DELIVERY'
        ELSE "fulfillmentTarget" ~ '^[1-9][0-9]{0,9}$'
      END
    )
  );

ALTER TABLE public.file ADD COLUMN "fulfillmentInternal" boolean NOT NULL DEFAULT false;
ALTER TABLE public.file_version
  ADD COLUMN "fulfillmentInternal" boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT fulfillment_internal_version_identity_check CHECK (
    NOT "fulfillmentInternal" OR ("versionNumber" = 1 AND "recognitionStatus" = 'NOT_REQUESTED')
  );

-- Identity is derived from immutable intent provenance in the same transaction
-- that creates the file and version. The caller cannot choose either flag.
CREATE FUNCTION public.fulfillment_attachment_intent_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(OLD."fulfillmentPurpose", OLD."fulfillmentTarget", OLD."fulfillmentExpectedVersion")
      IS DISTINCT FROM ROW(NEW."fulfillmentPurpose", NEW."fulfillmentTarget", NEW."fulfillmentExpectedVersion")
      OR (OLD."fulfillmentPurpose" IS NOT NULL AND
        ROW(OLD."projectId", OLD."uploadedById", OLD."requestFingerprint") IS DISTINCT FROM
        ROW(NEW."projectId", NEW."uploadedById", NEW."requestFingerprint"))
    THEN
      RAISE EXCEPTION 'Fulfillment intent identity is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."fulfillmentPurpose" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT FROM public.project_fulfillment AS ff JOIN public.project AS p ON p.id = ff."projectId"
      WHERE ff."projectId" = NEW."projectId" AND p."dataClassification" = 'DEMO_MOCK'
        AND ff.version = NEW."fulfillmentExpectedVersion"
    ) THEN
      RAISE EXCEPTION 'Invalid fulfillment intent project' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW."existingFileId" IS NOT NULL AND EXISTS (
    SELECT FROM public.file AS f WHERE f.id = NEW."existingFileId" AND f."fulfillmentInternal"
  ) THEN
    RAISE EXCEPTION 'Internal files do not accept appended versions' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.fulfillment_attachment_file_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE source public.file_upload_intent%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."fulfillmentInternal" IS DISTINCT FROM NEW."fulfillmentInternal" THEN
      RAISE EXCEPTION 'File visibility is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO source FROM public.file_upload_intent WHERE id = NEW."createdByUploadIntentId";
  IF source."fulfillmentPurpose" IS NOT NULL AND (
    NEW."projectId" IS DISTINCT FROM source."projectId"
    OR NEW."createdById" IS DISTINCT FROM source."uploadedById"
  ) THEN
    RAISE EXCEPTION 'File conflicts with fulfillment intent' USING ERRCODE = '23514';
  END IF;
  NEW."fulfillmentInternal" := source."fulfillmentPurpose" IS NOT NULL;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.fulfillment_attachment_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  source public.file_upload_intent%ROWTYPE;
  parent public.file%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."fulfillmentInternal" IS DISTINCT FROM NEW."fulfillmentInternal" THEN
      RAISE EXCEPTION 'Version visibility is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO source FROM public.file_upload_intent WHERE id = NEW."uploadIntentId";
  SELECT * INTO parent FROM public.file WHERE id = NEW."fileId";
  IF (source."fulfillmentPurpose" IS NOT NULL) IS DISTINCT FROM parent."fulfillmentInternal"
    OR (parent."fulfillmentInternal" AND (
      parent."createdByUploadIntentId" IS DISTINCT FROM source.id
      OR parent."projectId" IS DISTINCT FROM source."projectId"
      OR NEW."uploadedById" IS DISTINCT FROM source."uploadedById"
    ))
  THEN
    RAISE EXCEPTION 'Version conflicts with fulfillment intent' USING ERRCODE = '23514';
  END IF;
  IF parent."fulfillmentInternal" THEN
    PERFORM 1 FROM public.project_fulfillment AS ff
      WHERE ff."projectId" = source."projectId" AND ff.version = source."fulfillmentExpectedVersion"
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fulfillment context changed before upload finalization' USING ERRCODE = '23514';
    END IF;
    IF NEW."malwareScanStatus" <> 'CLEAN'
      OR NEW."uploadStatus" <> 'UPLOADED'
      OR NEW."validationStatus" <> 'PASSED'
      OR NEW."integrityStatus" <> 'VERIFIED' THEN
      RAISE EXCEPTION 'Internal file requires verified clean bytes' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW."fulfillmentInternal" := parent."fulfillmentInternal";
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.fulfillment_attachment_extraction_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT FROM public.file_version WHERE id = NEW."fileVersionId" AND "fulfillmentInternal"
  ) THEN
    RAISE EXCEPTION 'Internal file versions cannot enter recognition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fulfillment_attachment_intent_guard BEFORE INSERT OR UPDATE ON public.file_upload_intent
  FOR EACH ROW EXECUTE FUNCTION public.fulfillment_attachment_intent_guard();
CREATE TRIGGER fulfillment_attachment_file_guard BEFORE INSERT OR UPDATE OF "fulfillmentInternal" ON public.file
  FOR EACH ROW EXECUTE FUNCTION public.fulfillment_attachment_file_guard();
CREATE TRIGGER fulfillment_attachment_version_guard BEFORE INSERT OR UPDATE OF "fulfillmentInternal" ON public.file_version
  FOR EACH ROW EXECUTE FUNCTION public.fulfillment_attachment_version_guard();
CREATE TRIGGER fulfillment_attachment_extraction_guard BEFORE INSERT OR UPDATE OF "fileVersionId" ON public.file_extraction
  FOR EACH ROW EXECUTE FUNCTION public.fulfillment_attachment_extraction_guard();

COMMIT;
