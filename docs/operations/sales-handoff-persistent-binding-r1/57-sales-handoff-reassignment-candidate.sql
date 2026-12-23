-- Apply after SQL 55/56. Adds a controlled administrator command for
-- reassigning an already-assigned, open sales handoff. No schema migration is
-- required: the handoff id, requirement/selection binding, quotation records
-- and contract preparation history remain unchanged.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public."sales_handoff"') IS NULL
     OR to_regclass('public."user_role"') IS NULL
     OR to_regclass('sales_security.actor_claim_consumption') IS NULL
     OR to_regclass('sales_security.r2_audit_event') IS NULL THEN
    RAISE EXCEPTION
      'sales handoff reassignment prerequisites are missing'
      USING ERRCODE = '42P01';
  END IF;

  IF to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.guard_sales_handoff_context_v3()'
     ) IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL
     OR to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL THEN
    RAISE EXCEPTION
      'sales handoff reassignment functions or roles are missing'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT actor_claim_consumption_operation_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH','REQUIREMENT_CONFIRM','ADVISOR_START','ADVISOR_TURN',
      'SELECTION_CREATE','SELECTION_STATUS_UPDATE','SALES_HANDOFF_CREATE',
      'SALES_HANDOFF_REVIEW_LOCK','SALES_HANDOFF_REVIEW_PREVIEW',
      'SALES_HANDOFF_REVIEW_SUMMARY',
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','SALES_HANDOFF_REASSIGN',
      'SALES_QUALIFY','CUSTOMER_HANDOFF_PROGRESS','SALES_LIST',
      'SALES_GET_CONTEXT','PROJECT_CREATE','DOMAIN_AUDIT_APPEND',
      'DOMAIN_AUDIT_APPEND_GLOBAL','QUOTE_DRAFT_SAVE','QUOTE_DRAFT_SUBMIT',
      'QUOTE_DRAFT_READ','QUOTE_REVIEW','QUOTE_REVIEW_LIST','QUOTE_PUBLISH',
      'QUOTE_REVISION_CREATE','QUOTE_CONFIRMATION_CREATE',
      'SALES_QUOTE_CONFIRMATION_LIST','CONTRACT_PREPARATION_CREATE',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
      'CONTRACT_PREPARATION_REVIEW_SUBMIT',
      'CONTRACT_PREPARATION_REVIEW_DECIDE',
      'CONTRACT_PREPARATION_REVIEW_LIST',
      'CUSTOMER_QUOTE_READ','QUOTE_RESPONSE_CREATE',
      'SALES_QUOTE_RESPONSE_LIST','SURVEY_APPOINTMENT_CREATE',
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_APPOINTMENT_LIST',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_ATTENDANCE_LIST',
      'SURVEY_CHECKLIST_ADD','SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_CHECKLIST_LIST',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'SURVEY_DOCUMENT_REVIEW_READ','SURVEY_DOCUMENT_REVIEW_LIST',
      'CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE',
      'CUSTOMER_QUOTE_PENDING_LIST'
    )
  );

ALTER TABLE sales_security.r2_audit_event
  DROP CONSTRAINT r2_audit_operation_check;
ALTER TABLE sales_security.r2_audit_event
  ADD CONSTRAINT r2_audit_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH','REQUIREMENT_CONFIRM','ADVISOR_START','ADVISOR_TURN',
      'SELECTION_CREATE','SELECTION_STATUS_UPDATE','SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','SALES_HANDOFF_REASSIGN',
      'QUOTE_DRAFT_SAVE','QUOTE_DRAFT_SUBMIT','QUOTE_REVIEW','QUOTE_PUBLISH',
      'QUOTE_REVISION_CREATE','QUOTE_CONFIRMATION_CREATE',
      'CONTRACT_PREPARATION_CREATE',
      'CONTRACT_PREPARATION_ITEM_FOLLOWUP',
      'CONTRACT_PREPARATION_REVIEW_SUBMIT',
      'CONTRACT_PREPARATION_REVIEW_DECIDE',
      'QUOTE_RESPONSE_CREATE',
      'SURVEY_APPOINTMENT_CREATE','SURVEY_APPOINTMENT_RESPOND',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_CHECKLIST_ADD',
      'SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
    )
  );

-- Keep every existing handoff binding and immutability rule. Only a pending
-- SALES_HANDOFF_REASSIGN claim in this exact transaction and project/object
-- may replace a non-null assignee with another non-null assignee.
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
     )
     AND NOT (
       OLD."assignedToId" IS NOT NULL
       AND NEW."assignedToId" IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM sales_security.actor_claim_consumption AS c
         WHERE c.state = 'PENDING'
           AND c.transaction_id = pg_current_xact_id()
           AND c.operation = 'SALES_HANDOFF_REASSIGN'
           AND c.project_id = NEW."projectId"
           AND c.object_id = NEW.id
       )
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

DROP FUNCTION IF EXISTS sales_command.app_sales_reassign_handoff_v1(
  jsonb, bytea, text, text, text, text, text, text
);

CREATE OR REPLACE FUNCTION sales_command.app_list_sales_handoffs_v2(
  p_claim jsonb,
  p_signature bytea,
  p_search text,
  p_offset integer,
  p_page_size integer
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_search IS NULL
     OR length(p_search)>160 OR p_offset IS NULL OR p_offset<0
     OR p_offset>1000000 OR p_page_size IS NULL
     OR p_page_size<1 OR p_page_size>100 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(p_search),
    p_offset::text,p_page_size::text);
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_LIST',NULL,'SALES_LIST',v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  WITH authorized AS (
    SELECT
      h.*,
      p.name AS project_name,
      r.outcome AS resolver_outcome,
      r.requirement_id AS current_requirement_id,
      r.selection_run_id AS current_selection_run_id,
      r.selection_status AS current_selection_status
    FROM public."sales_handoff" AS h
    JOIN public."project" AS p ON p.id=h."projectId"
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(h."projectId")
      AS r
    WHERE sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',h."projectId"
      )
      AND (
        sales_security.actor_has_permission_v2(
          v_actor,'project.manage',NULL
        )
        OR h."assignedToId"=v_actor
      )
      AND (
        p_search=''
        OR coalesce(h.summary,'') ILIKE '%'||p_search||'%'
        OR coalesce(h."budgetConcern",'') ILIKE '%'||p_search||'%'
        OR p.name ILIKE '%'||p_search||'%'
      )
  ),
  counted AS (SELECT count(*) AS total_count FROM authorized),
  paged AS (
    SELECT * FROM authorized
    ORDER BY "updatedAt" DESC,id DESC
    OFFSET p_offset LIMIT p_page_size
  )
  SELECT jsonb_build_object(
    'total',(SELECT total_count FROM counted),
    'handoffs',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,
        'projectId',p."projectId",
        'projectName',p.project_name,
        'boundRequirementId',p."boundRequirementId",
        'boundSelectionRunId',p."boundSelectionRunId",
        'assignedToId',p."assignedToId",
        'assignmentVersion',(
          SELECT a.id
          FROM sales_security.r2_audit_event AS a
          WHERE a.project_id=p."projectId"
            AND a.object_id=p.id
            AND a.operation IN ('SALES_ASSIGN','SALES_HANDOFF_REASSIGN')
          ORDER BY a.created_at DESC,a.id DESC
          LIMIT 1
        ),
        'status',p.status::text,
        'summary',p.summary,
        'budgetConcern',p."budgetConcern",
        'createdAt',p."createdAt",
        'updatedAt',p."updatedAt",
        'currentSelectionStatus',p.current_selection_status::text,
        'notes',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id',n.id,
            'contactStatus',n."contactStatus",
            'note',n.note,
            'statusAfter',n."statusAfter"::text,
            'createdAt',n."createdAt")
            ORDER BY n."createdAt" DESC,n.id DESC)
          FROM public."sales_follow_up_note" AS n
          WHERE n."handoffId"=p.id),'[]'::jsonb),
        'contextState',CASE
          WHEN p."boundRequirementId" IS NULL THEN 'LEGACY_UNBOUND'
          WHEN p.status='CLOSED' THEN 'CLOSED'
          WHEN p.resolver_outcome='CURRENT'
            AND p."boundRequirementId"=p.current_requirement_id
            AND p."boundSelectionRunId"=p.current_selection_run_id
            THEN 'ACTIONABLE'
          WHEN p.resolver_outcome='CURRENT' THEN 'HISTORICAL'
          ELSE p.resolver_outcome END,
        'currentRequirementId',p.current_requirement_id,
        'currentSelectionRunId',p.current_selection_run_id)
        ORDER BY p."updatedAt" DESC,p.id DESC)
      FROM paged AS p),'[]'::jsonb)
  ) INTO v_payload;
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex');
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',coalesce((v_payload->>'total')::integer,0)));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_reassign_handoff_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_expected_assignee_id text,
  p_expected_assignment_version text,
  p_sales_user_id text,
  p_reason text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  project_id text,
  handoff_id text,
  previous_assignee_id text,
  assigned_user_id text,
  assignment_version text,
  reason text,
  created_at timestamptz,
  replayed boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_canonical text;
  v_resolution record;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_sales_role_id text;
  v_assignment_id text;
  v_current_assignment_version text;
  v_audit_id text;
  v_target_qualified boolean;
  v_updated integer;
  v_created_at timestamptz;
BEGIN
  IF p_claim IS NULL
     OR p_signature IS NULL
     OR p_project_id IS NULL
     OR p_handoff_id IS NULL
     OR p_expected_assignee_id IS NULL
     OR p_sales_user_id IS NULL
     OR p_reason IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_expected_assignee_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR (
       p_expected_assignment_version IS NOT NULL
       AND p_expected_assignment_version !~ '^[A-Za-z0-9_-]{1,128}$'
     )
     OR p_sales_user_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(v_reason) = 0
     OR char_length(v_reason) > 500 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT', NULL::text, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  v_canonical := concat_ws(
    '|',
    sales_security.canonical_field_v2('SALES_HANDOFF_REASSIGN'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2('expectedAssigneeId'),
    sales_security.canonical_field_v2(p_expected_assignee_id),
    sales_security.canonical_field_v2('expectedAssignmentVersion'),
    sales_security.canonical_field_v2(p_expected_assignment_version),
    sales_security.canonical_field_v2('newAssigneeId'),
    sales_security.canonical_field_v2(p_sales_user_id),
    sales_security.canonical_field_v2('reason'),
    sales_security.canonical_field_v2(v_reason)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST', NULL::text, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'SALES_HANDOFF_REASSIGN',
    p_project_id,
    p_handoff_id,
    p_payload_canonical
  );

  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,
      'project.manage',
      NULL
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text,
        NULL::text, NULL::text, NULL::text, NULL::text,
        NULL::timestamptz, false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'projectId',
      v_claim.response_payload->>'handoffId',
      v_claim.response_payload->>'previousAssigneeId',
      v_claim.response_payload->>'assignedUserId',
      v_claim.response_payload->>'assignmentVersion',
      v_claim.response_payload->>'reason',
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;

  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome, NULL::text, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p.id = p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,
    'project.manage',
    NULL
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'projectId', NULL,
        'handoffId', NULL,
        'previousAssigneeId', NULL,
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN', NULL::text, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      NULL,
      jsonb_build_object(
        'outcome', 'NOT_FOUND',
        'projectId', p_project_id,
        'handoffId', NULL,
        'previousAssigneeId', NULL,
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'NOT_FOUND', NULL::text, NULL::text,
      NULL::text, NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'CLOSED',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'CLOSED', p_project_id, v_handoff.id,
      v_handoff."assignedToId", NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'LEGACY_UNBOUND',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND', p_project_id, v_handoff.id,
      v_handoff."assignedToId", NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."requirementProjectId"
       IS DISTINCT FROM p_project_id
     OR v_handoff."selectionRunProjectId"
       IS DISTINCT FROM p_project_id
     OR v_handoff."selectionRunRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'CONTEXT_STALE',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_STALE', p_project_id, v_handoff.id,
      v_handoff."assignedToId", NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  IF v_handoff."assignedToId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'SALES_HANDOFF_NOT_ASSIGNED',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', NULL,
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'SALES_HANDOFF_NOT_ASSIGNED',
      p_project_id, v_handoff.id, NULL::text, NULL::text, NULL::text,
      NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  IF v_handoff."assignedToId"
       IS DISTINCT FROM p_expected_assignee_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'SALES_HANDOFF_REASSIGN_CONFLICT',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'SALES_HANDOFF_REASSIGN_CONFLICT',
      p_project_id, v_handoff.id, v_handoff."assignedToId",
      NULL::text, NULL::text, NULL::text, NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT a.id
  INTO v_current_assignment_version
  FROM sales_security.r2_audit_event AS a
  WHERE a.project_id = p_project_id
    AND a.object_id = p_handoff_id
    AND a.operation IN ('SALES_ASSIGN','SALES_HANDOFF_REASSIGN')
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT 1;
  IF v_current_assignment_version IS DISTINCT FROM
       p_expected_assignment_version THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'SALES_HANDOFF_REASSIGN_VERSION_STALE',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'assignmentVersion', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'SALES_HANDOFF_REASSIGN_VERSION_STALE',
      p_project_id, v_handoff.id, v_handoff."assignedToId",
      NULL::text, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  IF v_handoff."assignedToId" = p_sales_user_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'SALES_HANDOFF_REASSIGN_UNCHANGED',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', p_sales_user_id,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'SALES_HANDOFF_REASSIGN_UNCHANGED',
      p_project_id, v_handoff.id, v_handoff."assignedToId",
      p_sales_user_id, NULL::text, NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."user" AS u
    WHERE u.id = p_sales_user_id
      AND u."emailVerified" = true
      AND EXISTS (
        SELECT 1
        FROM public."account" AS a
        WHERE a."userId" = u.id
          AND a."providerId" = 'credential'
      )
      AND EXISTS (
        SELECT 1
        FROM public."user_role" AS qualification
        JOIN public."role" AS qualification_role
          ON qualification_role.id = qualification."roleId"
        WHERE qualification."userId" = u.id
          AND qualification.scope = 'GLOBAL'
          AND qualification."projectId" IS NULL
          AND qualification_role.code = 'SALES_QUALIFIED'
      )
  )
  INTO v_target_qualified;
  IF v_target_qualified IS NOT TRUE THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'SALES_HANDOFF_REASSIGN',
      v_handoff.id,
      jsonb_build_object(
        'outcome', 'INVALID_SALES_USER',
        'projectId', p_project_id,
        'handoffId', v_handoff.id,
        'previousAssigneeId', v_handoff."assignedToId",
        'assignedUserId', NULL,
        'reason', NULL,
        'createdAt', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT 'INVALID_SALES_USER', p_project_id,
      v_handoff.id, v_handoff."assignedToId", NULL::text, NULL::text,
      NULL::text,
      NULL::timestamptz, false;
    RETURN;
  END IF;

  SELECT r.id
  INTO v_sales_role_id
  FROM public."role" AS r
  WHERE r.code = 'SALES'
  LIMIT 1;
  IF v_sales_role_id IS NULL THEN
    RAISE EXCEPTION 'SALES_ROLE_NOT_CONFIGURED'
      USING ERRCODE = '23514';
  END IF;

  SELECT ur.id
  INTO v_assignment_id
  FROM public."user_role" AS ur
  WHERE ur.scope = 'PROJECT'
    AND ur."projectId" = p_project_id
    AND ur."userId" = p_sales_user_id
    AND ur."roleId" = v_sales_role_id
  LIMIT 1;

  v_created_at := clock_timestamp();
  UPDATE public."sales_handoff"
  SET "assignedToId" = p_sales_user_id,
      "updatedAt" = v_created_at
  WHERE id = p_handoff_id
    AND "projectId" = p_project_id
    AND "assignedToId" = p_expected_assignee_id;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'sales handoff reassignment update lost lock'
      USING ERRCODE = '40001';
  END IF;

  IF v_assignment_id IS NULL THEN
    INSERT INTO public."user_role" (
      id,
      "userId",
      "roleId",
      scope,
      "projectId",
      "createdAt"
    )
    VALUES (
      pg_catalog.gen_random_uuid()::text,
      p_sales_user_id,
      v_sales_role_id,
      'PROJECT',
      p_project_id,
      v_created_at
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_assignment_id;
    IF v_assignment_id IS NULL THEN
      SELECT ur.id
      INTO v_assignment_id
      FROM public."user_role" AS ur
      WHERE ur.scope = 'PROJECT'
        AND ur."projectId" = p_project_id
        AND ur."userId" = p_sales_user_id
        AND ur."roleId" = v_sales_role_id
      LIMIT 1;
      IF v_assignment_id IS NULL THEN
        RAISE EXCEPTION 'sales reassignment role insert lost lock'
          USING ERRCODE = '40001';
      END IF;
    END IF;
  END IF;

  v_audit_id := sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,
    p_project_id,
    v_actor,
    'SALES_HANDOFF_REASSIGN',
    'SalesHandoff',
    p_handoff_id,
    v_request,
    v_digest,
    jsonb_build_object(
      'projectId', p_project_id,
      'handoffId', v_handoff.id,
      'assignedToId', v_handoff."assignedToId",
      'status', v_handoff.status::text,
      'requirementId', v_handoff."boundRequirementId",
      'selectionRunId', v_handoff."boundSelectionRunId"
    ),
    jsonb_build_object(
      'projectId', p_project_id,
      'handoffId', v_handoff.id,
      'assignedToId', p_sales_user_id,
      'previousAssigneeId', v_handoff."assignedToId",
      'reason', v_reason,
      'status', v_handoff.status::text,
      'requirementId', v_handoff."boundRequirementId",
      'selectionRunId', v_handoff."boundSelectionRunId",
      'dataClassification', 'DEMO_MOCK'
    ),
    v_reason
  );

  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'SALES_HANDOFF_REASSIGN',
    p_handoff_id,
    jsonb_build_object(
      'outcome', 'OK',
      'projectId', p_project_id,
      'handoffId', p_handoff_id,
      'previousAssigneeId', v_handoff."assignedToId",
      'assignedUserId', p_sales_user_id,
      'assignmentVersion', v_audit_id,
      'reason', v_reason,
      'createdAt', v_created_at,
      'replayed', false
    )
  );
  RETURN QUERY SELECT
    'OK',
    p_project_id,
    p_handoff_id,
    v_handoff."assignedToId",
    p_sales_user_id,
    v_audit_id,
    v_reason,
    v_created_at,
    false;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_reassign_handoff_v1(
  jsonb, bytea, text, text, text, text, text, text, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_security.guard_sales_handoff_context_v3()
  OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_reassign_handoff_v1(
    jsonb, bytea, text, text, text, text, text, text, text
  )
FROM PUBLIC,
     "elevator_web_runtime_v2",
     "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_reassign_handoff_v1(
    jsonb, bytea, text, text, text, text, text, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
DECLARE
  v_function_oid regprocedure;
  v_definition text;
  v_normalized text;
BEGIN
  v_function_oid := to_regprocedure(
    'sales_command.app_sales_reassign_handoff_v1(jsonb,bytea,text,text,text,text,text,text,text)'
  );
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION
      'sales handoff reassignment command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_reassign_handoff_v1(jsonb,bytea,text,text,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy sales handoff reassignment command signature remains'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    WHERE p.oid = v_function_oid
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
        OR NOT p.prosecdef
        OR p.proconfig IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM unnest(p.proconfig) AS cfg
          WHERE cfg = 'search_path=pg_catalog'
        )
        OR has_function_privilege(
          'elevator_worker_runtime_v2', p.oid, 'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2', p.oid, 'EXECUTE'
        )
        OR p.proacl IS NULL
        OR EXISTS (
          SELECT 1
          FROM aclexplode(p.proacl) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'sales handoff reassignment command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       v_function_oid,
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute sales handoff reassignment command'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS runtime(role_name)
    WHERE has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'SELECT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'SELECT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'DELETE'
      )
  ) THEN
    RAISE EXCEPTION
      'sales handoff reassignment expanded runtime table privileges'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_security.guard_sales_handoff_context_v3()'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_claim_consumption' IN v_normalized) = 0
     OR position('state = ''PENDING''' IN v_normalized) = 0
     OR position('transaction_id = pg_current_xact_id()' IN v_normalized) = 0
     OR position('operation = ''SALES_HANDOFF_REASSIGN''' IN v_normalized) = 0
     OR position('c.project_id = NEW."projectId"' IN v_normalized) = 0
     OR position('c.object_id = NEW.id' IN v_normalized) = 0
     OR position(
       'sales handoff assignee is immutable after first assignment'
       IN v_normalized
     ) = 0
     OR position('sales handoff identity and binding are immutable' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'sales handoff guard lost active reassignment claim or existing immutability checks'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff"'::regclass
      AND tgname = 'sales_handoff_context_guard'
      AND NOT tgisinternal
      AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION
      'sales handoff context guard trigger is missing or disabled'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(v_function_oid)
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('p_expected_assignment_version' IN v_normalized) = 0
     OR position('sales_security.r2_audit_event' IN v_normalized) = 0
     OR position('SALES_HANDOFF_REASSIGN_VERSION_STALE' IN v_normalized) = 0
     OR position('v_audit_id' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'sales handoff reassignment command lost assignment version validation'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('assignmentVersion' IN v_normalized) = 0
     OR position('sales_security.r2_audit_event' IN v_normalized) = 0
     OR position(
       'a.operation IN (''SALES_ASSIGN'',''SALES_HANDOFF_REASSIGN'')'
       IN v_normalized
     ) = 0 THEN
    RAISE EXCEPTION
      'sales handoff list does not expose latest assignment version'
      USING ERRCODE = '23514';
  END IF;
END;
$postcheck$;

COMMIT;
