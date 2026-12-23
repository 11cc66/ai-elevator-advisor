BEGIN;

CREATE OR REPLACE FUNCTION sales_security.guard_project_identity_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'project deletion is disabled' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'project identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_building_requirement_identity_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  RAISE EXCEPTION 'building requirements are append-only'
    USING ERRCODE = '42501';
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_selection_run_identity_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  RAISE EXCEPTION 'selection runs are append-only'
    USING ERRCODE = '42501';
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_sales_handoff_context_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_resolution record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."boundRequirementId" IS NULL
       OR NEW."requirementProjectId" IS NULL
       OR NEW."boundSelectionRunId" IS NULL
       OR NEW."selectionRunProjectId" IS NULL
       OR NEW."selectionRunRequirementId" IS NULL
       OR NEW."createPayload" IS NULL THEN
      RAISE EXCEPTION 'new sales handoffs require an exact bound context'
        USING ERRCODE = '23514';
    END IF;

    SELECT *
    INTO v_resolution
    FROM sales_command.app_resolve_current_completed_selection_v2(
      NEW."projectId"
    );
    IF v_resolution.outcome <> 'CURRENT'
       OR v_resolution.requirement_id IS DISTINCT FROM NEW."boundRequirementId"
       OR v_resolution.selection_run_id IS DISTINCT FROM NEW."boundSelectionRunId" THEN
      RAISE EXCEPTION 'sales handoff context is not current'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'sales handoff deletion is disabled'
      USING ERRCODE = '42501';
  END IF;

  IF OLD."boundRequirementId" IS NULL THEN
    RAISE EXCEPTION 'legacy unbound sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'closed sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."boundRequirementId" IS DISTINCT FROM OLD."boundRequirementId"
     OR NEW."requirementProjectId" IS DISTINCT FROM OLD."requirementProjectId"
     OR NEW."boundSelectionRunId" IS DISTINCT FROM OLD."boundSelectionRunId"
     OR NEW."selectionRunProjectId" IS DISTINCT FROM OLD."selectionRunProjectId"
     OR NEW."selectionRunRequirementId" IS DISTINCT FROM OLD."selectionRunRequirementId"
     OR NEW."createPayload" IS DISTINCT FROM OLD."createPayload" THEN
    RAISE EXCEPTION 'sales handoff identity and binding are immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."assignedToId" IS DISTINCT FROM OLD."assignedToId"
     AND NOT (
       OLD."assignedToId" IS NULL
       AND NEW."assignedToId" IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'sales handoff assignee is immutable after first assignment'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    NEW."projectId"
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_resolution.requirement_id IS DISTINCT FROM NEW."boundRequirementId"
     OR v_resolution.selection_run_id IS DISTINCT FROM NEW."boundSelectionRunId" THEN
    RAISE EXCEPTION 'stale sales handoff context cannot be updated'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_sales_follow_up_note_context_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'sales follow-up notes are append-only'
      USING ERRCODE = '42501';
  END IF;

  IF NEW."requestKey" IS NULL
     OR NEW."operationType" IS DISTINCT FROM 'SALES_FOLLOW_UP_NOTE'
     OR NEW."protocolVersion" IS DISTINCT FROM 2
     OR NEW."requestPayload" IS NULL
     OR NEW."statusAfter" IS NULL THEN
    RAISE EXCEPTION 'new sales follow-up note requires complete receipt fields'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id = NEW."handoffId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sales handoff does not exist' USING ERRCODE = '23503';
  END IF;
  IF v_handoff."boundRequirementId" IS NULL THEN
    RAISE EXCEPTION 'legacy unbound sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    RAISE EXCEPTION 'closed sales handoff is read-only'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    v_handoff."projectId"
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_resolution.requirement_id IS DISTINCT FROM v_handoff."boundRequirementId"
     OR v_resolution.selection_run_id IS DISTINCT FROM v_handoff."boundSelectionRunId" THEN
    RAISE EXCEPTION 'stale sales handoff context cannot receive notes'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER project_identity_guard
BEFORE UPDATE OF id OR DELETE ON public."project"
FOR EACH ROW EXECUTE FUNCTION sales_security.guard_project_identity_v3();

CREATE TRIGGER project_truncate_guard
BEFORE TRUNCATE ON public."project"
FOR EACH STATEMENT EXECUTE FUNCTION sales_security.guard_project_identity_v3();

CREATE TRIGGER building_requirement_identity_guard
BEFORE UPDATE OR DELETE ON public."building_requirement"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_building_requirement_identity_v3();

CREATE TRIGGER building_requirement_truncate_guard
BEFORE TRUNCATE ON public."building_requirement"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_building_requirement_identity_v3();

CREATE TRIGGER selection_run_identity_guard
BEFORE UPDATE OR DELETE ON public."selection_run"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_selection_run_identity_v3();

CREATE TRIGGER selection_run_truncate_guard
BEFORE TRUNCATE ON public."selection_run"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_selection_run_identity_v3();

CREATE TRIGGER sales_handoff_context_guard
BEFORE INSERT OR UPDATE OR DELETE ON public."sales_handoff"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_sales_handoff_context_v3();

CREATE TRIGGER sales_handoff_truncate_guard
BEFORE TRUNCATE ON public."sales_handoff"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_sales_handoff_context_v3();

CREATE TRIGGER sales_follow_up_note_context_guard
BEFORE INSERT OR UPDATE OR DELETE ON public."sales_follow_up_note"
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_sales_follow_up_note_context_v3();

CREATE TRIGGER sales_follow_up_note_truncate_guard
BEFORE TRUNCATE ON public."sales_follow_up_note"
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.guard_sales_follow_up_note_context_v3();

COMMIT;
