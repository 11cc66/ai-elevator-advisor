-- Apply after SQL 64. Industry pilot: bind a post-survey selection run to a new
-- sales handoff and allow the responsible sales to request a re-measure.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public."survey_field_verification"') IS NULL
     OR to_regclass('public."survey_recheck_request"') IS NULL
     OR to_regclass('public."signed_contract_archive"') IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL
     OR to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL THEN
    RAISE EXCEPTION 'survey selection tables or roles are missing'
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
      'CUSTOMER_QUOTE_PENDING_LIST',
      'SURVEY_DISPATCH_ASSIGN','SURVEY_FIELD_REPORT_SUBMIT',
      'SURVEY_FIELD_REPORT_REVIEW',
      'SURVEY_POST_SURVEY_SELECTION_BIND','SURVEY_FIELD_RECHECK_REQUEST'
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
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE',
      'SURVEY_DISPATCH_ASSIGN','SURVEY_FIELD_REPORT_SUBMIT',
      'SURVEY_FIELD_REPORT_REVIEW',
      'SURVEY_POST_SURVEY_SELECTION_BIND','SURVEY_FIELD_RECHECK_REQUEST'
    )
  );

-- 1. Bind a post-survey selection run to a new sales handoff (same assignee).
CREATE OR REPLACE FUNCTION sales_command.app_sales_post_survey_selection_bind_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_selection_run_id text,
  p_report_id text,
  p_report_version integer,
  p_summary text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, handoff_id text, selection_run_id text, replayed boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path=pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_request text:=p_claim->>'requestId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_run public."selection_run"%ROWTYPE;
  v_report public."survey_field_report"%ROWTYPE;
  v_resolution record;
  v_existing public."sales_handoff"%ROWTYPE;
  v_id text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_selection_run_id IS NULL OR p_report_id IS NULL
     OR p_report_version IS NULL OR p_summary IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_selection_run_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_report_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(p_summary) NOT BETWEEN 1 AND 2000 THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_POST_SURVEY_SELECTION_BIND'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_selection_run_id),
    sales_security.canonical_field_v2(p_report_id),
    sales_security.canonical_field_v2(p_report_version::text),
    sales_security.canonical_field_v2(p_summary)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_POST_SURVEY_SELECTION_BIND',
    p_project_id,p_selection_run_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF v_claim.response_payload->>'outcome'='OK' THEN
      RETURN QUERY SELECT 'OK',
        v_claim.response_payload->>'handoffId',
        v_claim.response_payload->>'selectionRunId',true;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      coalesce(v_claim.response_payload->>'outcome','FORBIDDEN'),
      NULL::text,NULL::text,true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','CLOSED','projectId',p_project_id,
        'handoffId',p_handoff_id)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL THEN
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_run
  FROM public."selection_run" AS sr
  WHERE sr.id=p_selection_run_id AND sr."projectId"=p_project_id;
  IF NOT FOUND
     OR v_run."requirementId" IS DISTINCT FROM v_handoff."boundRequirementId"
     OR v_run.status IS DISTINCT FROM 'COMPLETED'
     OR v_run."createdById" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','SELECTION_NOT_READY',
        'projectId',p_project_id,'handoffId',p_handoff_id)
    );
    RETURN QUERY SELECT 'SELECTION_NOT_READY',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_report
  FROM public."survey_field_report" AS r
  WHERE r.id=p_report_id AND r."projectId"=p_project_id;
  IF NOT FOUND
     OR v_report.version IS DISTINCT FROM p_report_version
     OR v_report.status IS DISTINCT FROM 'CONFIRMED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','REPORT_NOT_CONFIRMED',
        'projectId',p_project_id,'reportId',p_report_id)
    );
    RETURN QUERY SELECT 'REPORT_NOT_CONFIRMED',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT'
     OR v_resolution.requirement_id IS DISTINCT FROM v_run."requirementId"
     OR v_resolution.selection_run_id IS DISTINCT FROM p_selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_POST_SURVEY_SELECTION_BIND',
      p_selection_run_id,
      jsonb_build_object('outcome','CONTEXT_STALE','contextState',
        v_resolution.outcome,'projectId',p_project_id)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing
  FROM public."sales_handoff" AS h
  WHERE h."projectId"=p_project_id
    AND h."boundRequirementId"=v_handoff."boundRequirementId"
    AND h."boundSelectionRunId"=p_selection_run_id;
  IF FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','SURVEY_POST_SURVEY_SELECTION_BIND',
      v_existing.id,
      jsonb_build_object('outcome','OK','handoffId',v_existing.id,
        'selectionRunId',p_selection_run_id,'replayed',false)
    );
    RETURN QUERY SELECT 'OK',v_existing.id,p_selection_run_id,false;
    RETURN;
  END IF;

  v_id:=pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."sales_handoff" (
    "id","projectId","createdById","assignedToId",
    "boundRequirementId","requirementProjectId","boundSelectionRunId",
    "selectionRunProjectId","selectionRunRequirementId","createPayload",
    "status","budgetConcern","summary","createdAt","updatedAt"
  ) VALUES (
    v_id,p_project_id,v_handoff."createdById",v_handoff."assignedToId",
    v_handoff."boundRequirementId",p_project_id,p_selection_run_id,
    p_project_id,v_handoff."boundRequirementId",
    jsonb_build_object(
      'operation','SURVEY_POST_SURVEY_SELECTION_BIND',
      'sourceHandoffId',p_handoff_id,
      'selectionRunId',p_selection_run_id,
      'reportId',p_report_id,'reportVersion',p_report_version),
    'PENDING_FOLLOW_UP',v_handoff."budgetConcern",p_summary,
    clock_timestamp(),clock_timestamp()
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_POST_SURVEY_SELECTION_BIND','SalesHandoff',v_id,
    v_request,v_digest,NULL,
    jsonb_build_object(
      'handoffId',v_id,'sourceHandoffId',p_handoff_id,
      'selectionRunId',p_selection_run_id,'reportId',p_report_id,
      'reportVersion',p_report_version,'dataClassification','DEMO_MOCK'),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_POST_SURVEY_SELECTION_BIND',v_id,
    jsonb_build_object('outcome','OK','handoffId',v_id,
      'selectionRunId',p_selection_run_id,'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,p_selection_run_id,false;
END;
$fn$;

-- 2. Responsible sales requests a re-measure on a confirmed field report.
CREATE OR REPLACE FUNCTION sales_command.app_sales_request_survey_recheck_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_report_id text,
  p_reason text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, report_id text, report_status text,
  report_version integer, replayed boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path=pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_request text:=p_claim->>'requestId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_report public."survey_field_report"%ROWTYPE;
  v_dispatch public."survey_dispatch"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_review_id text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_report_id IS NULL
     OR p_reason IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_report_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(p_reason) NOT BETWEEN 1 AND 500 THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_FIELD_RECHECK_REQUEST'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_report_id),
    sales_security.canonical_field_v2(p_reason)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_FIELD_RECHECK_REQUEST',
    p_project_id,p_report_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF v_claim.response_payload->>'outcome'='OK' THEN
      RETURN QUERY SELECT 'OK',p_report_id,'RETURNED',
        (v_claim.response_payload->>'reportVersion')::integer,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      coalesce(v_claim.response_payload->>'outcome','FORBIDDEN'),
      NULL::text,NULL::text,NULL::integer,true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;

  SELECT * INTO v_report
  FROM public."survey_field_report" AS r
  WHERE r.id=p_report_id AND r."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_RECHECK_REQUEST',
      p_report_id,
      jsonb_build_object('outcome','NOT_FOUND','projectId',p_project_id,
        'reportId',p_report_id)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;

  SELECT * INTO v_dispatch
  FROM public."survey_dispatch" AS d
  WHERE d."appointmentId"=v_report."appointmentId"
    AND d."projectId"=p_project_id;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id=coalesce(v_dispatch."handoffId",v_report."handoffId")
    AND h."projectId"=p_project_id;
  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_RECHECK_REQUEST',
      p_report_id,
      jsonb_build_object('outcome','FORBIDDEN','projectId',p_project_id,
        'reportId',p_report_id)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  IF v_report.status IS DISTINCT FROM 'CONFIRMED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_RECHECK_REQUEST',
      p_report_id,
      jsonb_build_object('outcome','NOT_CONFIRMED','projectId',p_project_id,
        'reportId',p_report_id,'status',v_report.status)
    );
    RETURN QUERY SELECT 'NOT_CONFIRMED',NULL::text,NULL::text,NULL::integer,false;
    RETURN;
  END IF;

  UPDATE public."survey_field_report" AS r
  SET "status"='RETURNED',"updatedAt"=clock_timestamp()
  WHERE r.id=p_report_id AND r."projectId"=p_project_id;

  v_review_id:=pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."survey_field_report_review" (
    "id","reportId","projectId","reviewerUserId","decision","comment",
    "reportVersion","createdAt"
  ) VALUES (
    v_review_id,p_report_id,p_project_id,v_actor,'RETURNED',p_reason,
    v_report.version,clock_timestamp()
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_FIELD_RECHECK_REQUEST','SurveyFieldReport',p_report_id,
    v_request,v_digest,
    jsonb_build_object('status','CONFIRMED','version',v_report.version),
    jsonb_build_object('status','RETURNED','version',v_report.version,
      'requestedByUserId',v_actor,'dataClassification','DEMO_MOCK'),
    p_reason
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_FIELD_RECHECK_REQUEST',
    p_report_id,
    jsonb_build_object('outcome','OK','reportId',p_report_id,
      'reportVersion',v_report.version,'status','RETURNED')
  );
  RETURN QUERY SELECT 'OK',p_report_id,'RETURNED',v_report.version,false;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_post_survey_selection_bind_v1(
  jsonb,bytea,text,text,text,text,integer,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_request_survey_recheck_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."survey_field_verification",
  public."survey_recheck_request",
  public."signed_contract_archive"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT, INSERT, UPDATE ON TABLE
  public."survey_field_verification",
  public."survey_recheck_request",
  public."signed_contract_archive"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT, UPDATE ON TABLE
  public."survey_field_verification",
  public."survey_recheck_request",
  public."signed_contract_archive"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_post_survey_selection_bind_v1(
    jsonb,bytea,text,text,text,text,integer,text,text
  ),
  sales_command.app_sales_request_survey_recheck_v1(
    jsonb,bytea,text,text,text,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_post_survey_selection_bind_v1(
    jsonb,bytea,text,text,text,text,integer,text,text
  ),
  sales_command.app_sales_request_survey_recheck_v1(
    jsonb,bytea,text,text,text,text
  )
TO "elevator_web_runtime_v2";

COMMIT;