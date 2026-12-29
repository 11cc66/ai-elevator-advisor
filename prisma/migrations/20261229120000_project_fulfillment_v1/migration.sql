BEGIN;
CREATE TABLE public.project_fulfillment (
  "projectId" text PRIMARY KEY REFERENCES public.project(id) ON DELETE RESTRICT,
  "archiveId" text NOT NULL UNIQUE REFERENCES public.signed_contract_archive(id) ON DELETE RESTRICT,
  "ownerId" text NOT NULL REFERENCES public."user"(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE public.fulfillment_event (
  "projectId" text NOT NULL REFERENCES public.project_fulfillment("projectId") ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence > 0),
  "requestId" text NOT NULL,
  "actorId" text NOT NULL REFERENCES public."user"(id) ON DELETE RESTRICT,
  action text NOT NULL,
  detail jsonb NOT NULL,
  "publicText" text,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("projectId",sequence),
  UNIQUE ("projectId","requestId")
);
CREATE FUNCTION public.reject_fulfillment_event_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Fulfillment history is append-only' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER fulfillment_event_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
ON public.fulfillment_event FOR EACH STATEMENT EXECUTE FUNCTION public.reject_fulfillment_event_change();
REVOKE ALL ON public.project_fulfillment, public.fulfillment_event FROM PUBLIC;
COMMIT;
