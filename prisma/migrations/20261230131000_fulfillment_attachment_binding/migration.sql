BEGIN;
CREATE TABLE public.fulfillment_attachment (
  "versionId" text PRIMARY KEY REFERENCES public.file_version(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "projectId" text NOT NULL,
  "eventSequence" integer NOT NULL,
  FOREIGN KEY ("projectId", "eventSequence") REFERENCES public.fulfillment_event("projectId", sequence)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "fulfillment_attachment_projectId_eventSequence_idx"
  ON public.fulfillment_attachment ("projectId", "eventSequence");
CREATE FUNCTION public.fulfillment_attachment_binding_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.file_version AS v
    JOIN public.file AS f ON f.id = v."fileId" AND f."projectId" = NEW."projectId"
    JOIN public.file_upload_intent AS i ON i.id = v."uploadIntentId" AND i."projectId" = f."projectId"
    JOIN public.fulfillment_event AS e ON e."projectId" = f."projectId" AND e.sequence = NEW."eventSequence"
    WHERE v.id = NEW."versionId" AND v."fulfillmentInternal"
      AND i."completedFileVersionId" = v.id AND i."uploadedById" = e."actorId"
      AND i."fulfillmentExpectedVersion" = e.sequence - 1
      AND e.detail->'command'->'files' ? v.id
      AND e.action = CASE i."fulfillmentPurpose"
        WHEN 'CONSTRUCTION_TASK' THEN 'work'
        WHEN 'ACCEPTANCE_SUBMISSION' THEN 'submit'
        WHEN 'ACCEPTANCE_REVIEW' THEN 'review'
        WHEN 'DELIVERY' THEN 'deliver'
        WHEN 'MAINTENANCE_TICKET' THEN 'resolve'
      END
      AND i."fulfillmentTarget" = CASE i."fulfillmentPurpose"
        WHEN 'CONSTRUCTION_TASK' THEN e.detail->>'taskStage'
        WHEN 'ACCEPTANCE_SUBMISSION' THEN e.detail->>'reportVersion'
        WHEN 'ACCEPTANCE_REVIEW' THEN e.detail->>'reportVersion'
        WHEN 'DELIVERY' THEN 'DELIVERY'
        WHEN 'MAINTENANCE_TICKET' THEN e.detail->'command'->>'ticketId'
      END
  ) THEN
    RAISE EXCEPTION 'Attachment conflicts with fulfillment event' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fulfillment_attachment_binding_guard BEFORE INSERT ON public.fulfillment_attachment
  FOR EACH ROW EXECUTE FUNCTION public.fulfillment_attachment_binding_guard();
CREATE TRIGGER fulfillment_attachment_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
  ON public.fulfillment_attachment FOR EACH STATEMENT EXECUTE FUNCTION public.reject_fulfillment_event_change();
REVOKE ALL ON public.fulfillment_attachment FROM PUBLIC;
COMMIT;
