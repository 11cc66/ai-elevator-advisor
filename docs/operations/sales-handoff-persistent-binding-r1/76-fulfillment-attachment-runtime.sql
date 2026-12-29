BEGIN;
REVOKE ALL ON public.fulfillment_attachment FROM PUBLIC, elevator_web_runtime_v2,
  elevator_worker_runtime_v2, elevator_maintenance_runtime_v2;
GRANT SELECT, INSERT ON public.fulfillment_attachment TO elevator_web_runtime_v2;
COMMIT;
