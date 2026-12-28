BEGIN;

LOCK TABLE public.survey_field_report IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.survey_field_report_snapshot (
  "projectId" text NOT NULL,
  "reportId" text NOT NULL,
  "version" integer NOT NULL CHECK ("version" > 0),
  "surveyorUserId" text NOT NULL REFERENCES public."user"("id") ON DELETE RESTRICT,
  "surveyUnit" varchar(120) NOT NULL,
  "arrivedAt" timestamptz(6) NOT NULL,
  "submittedAt" timestamptz(6) NOT NULL,
  "measurements" jsonb NOT NULL,
  "note" text,
  "pendingMaterials" text NOT NULL,
  "nextStep" text NOT NULL,
  "attachments" jsonb NOT NULL,
  PRIMARY KEY ("projectId", "reportId", "version"),
  FOREIGN KEY ("reportId", "projectId")
    REFERENCES public.survey_field_report("id", "projectId") ON DELETE RESTRICT
);

-- Only the current body can be asserted as genuine at migration time.
INSERT INTO public.survey_field_report_snapshot
SELECT "projectId", "id", "version", "surveyorUserId", "surveyUnit", "arrivedAt",
       "submittedAt", "measurements", "note", "pendingMaterials", "nextStep", "attachments"
FROM public.survey_field_report;

CREATE FUNCTION public.capture_survey_field_report_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.version = OLD.version THEN
      IF (to_jsonb(NEW) - ARRAY['status','updatedAt']) IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['status','updatedAt']) THEN
        RAISE EXCEPTION 'Survey report body changes require a new version' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.version <> OLD.version + 1 OR OLD.status <> 'RETURNED' OR NEW.status <> 'SUBMITTED'
       OR (NEW.id, NEW."projectId", NEW."dispatchId", NEW."handoffId", NEW."appointmentId", NEW."surveyorUserId")
          IS DISTINCT FROM
          (OLD.id, OLD."projectId", OLD."dispatchId", OLD."handoffId", OLD."appointmentId", OLD."surveyorUserId") THEN
      RAISE EXCEPTION 'Invalid survey report revision' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.version <> 1 OR NEW.status <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'New survey reports begin at submitted version 1' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.survey_field_report_snapshot VALUES (
    NEW."projectId", NEW.id, NEW.version, NEW."surveyorUserId", NEW."surveyUnit",
    NEW."arrivedAt", NEW."submittedAt", NEW.measurements, NEW.note,
    NEW."pendingMaterials", NEW."nextStep", NEW.attachments
  );
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER survey_field_report_capture_snapshot
  AFTER INSERT OR UPDATE ON public.survey_field_report
  FOR EACH ROW EXECUTE FUNCTION public.capture_survey_field_report_snapshot();

CREATE FUNCTION public.reject_survey_snapshot_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'Survey report snapshots are immutable' USING ERRCODE = '23514';
END;
$fn$;

CREATE TRIGGER survey_snapshot_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.survey_field_report_snapshot
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_survey_snapshot_change();

REVOKE ALL ON public.survey_field_report_snapshot FROM PUBLIC;
COMMIT;
