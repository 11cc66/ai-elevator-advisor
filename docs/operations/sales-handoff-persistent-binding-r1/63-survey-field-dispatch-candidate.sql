-- Apply after SQL 62. Adds the industry pilot field survey dispatch, field
-- report submission and independent field report review commands.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public."survey_dispatch"') IS NULL
     OR to_regclass('public."survey_field_report"') IS NULL
     OR to_regclass('public."survey_field_report_review"') IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL
     OR to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL THEN
    RAISE EXCEPTION 'survey field tables or roles are missing'
      USING ERRCODE = '42883';
  END IF;
  IF to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'required sales command helpers are missing'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

-- Extend the operation allowlists for the three industry pilot operations.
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
      'SURVEY_FIELD_REPORT_REVIEW'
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
      'SURVEY_FIELD_REPORT_REVIEW'
    )
  );
-- ------- 1. sales dispatches a confirmed appointment to a field surveyor ----
CREATE OR REPLACE FUNCTION sales_command.app_sales_dispatch_survey_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_appointment_id text,
  p_surveyor_user_id text,
  p_note text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  dispatch_id text,
  surveyor_user_id text,
  replayed boolean
)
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
  v_appointment public."survey_appointment"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_dispatch public."survey_dispatch"%ROWTYPE;
  v_surveyor_id text;
  v_surveyor_qualified boolean;
  v_role_id text;
  v_id text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_appointment_id IS NULL OR p_surveyor_user_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_appointment_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_surveyor_user_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR (p_note IS NOT NULL AND char_length(p_note) > 1000) THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_DISPATCH_ASSIGN'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_appointment_id),
    sales_security.canonical_field_v2(p_surveyor_user_id),
    sales_security.canonical_field_v2(p_note)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_DISPATCH_ASSIGN',
    p_project_id,p_appointment_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false;
      RETURN;
    END IF;
    SELECT * INTO v_dispatch
    FROM public."survey_dispatch" d
    WHERE d."appointmentId"=p_appointment_id
      AND d."projectId"=p_project_id
      AND d."handoffId"=p_handoff_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,true;
      RETURN;
    END IF;
    IF v_dispatch."surveyorUserId" IS DISTINCT FROM p_surveyor_user_id THEN
      RETURN QUERY SELECT 'FORBIDDEN',v_dispatch.id,
        v_dispatch."surveyorUserId",true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'OK',v_dispatch.id,v_dispatch."surveyorUserId",true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
     OR v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_appointment
  FROM public."survey_appointment" a
  WHERE a.id=p_appointment_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id
    AND a."handoffId"=v_appointment."handoffId"
  ORDER BY a."createdAt" DESC,a.id DESC
  LIMIT 1;
  IF v_latest_id IS DISTINCT FROM p_appointment_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=p_appointment_id
    AND r."projectId"=p_project_id;
  IF v_response.id IS NULL OR v_response.action<>'CONFIRM' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_NOT_CONFIRMED','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'APPOINTMENT_NOT_CONFIRMED',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT u.id INTO v_surveyor_id
  FROM public."user" u
  WHERE u.id=p_surveyor_user_id;
  IF v_surveyor_id IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','SURVEYOR_NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id,
        'surveyorUserId',p_surveyor_user_id)
    );
    RETURN QUERY SELECT 'SURVEYOR_NOT_FOUND',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public."user" AS u
    WHERE u.id=p_surveyor_user_id
      AND u."emailVerified"=true
      AND EXISTS (
        SELECT 1
        FROM public."account" AS a
        WHERE a."userId"=u.id
          AND a."providerId"='credential'
      )
      AND EXISTS (
        SELECT 1
        FROM public."user_role" AS qualification
        JOIN public."role" AS qualification_role
          ON qualification_role.id=qualification."roleId"
        WHERE qualification."userId"=u.id
          AND qualification.scope='GLOBAL'
          AND qualification."projectId" IS NULL
          AND qualification_role.code='SURVEYOR_QUALIFIED'
      )
  )
  INTO v_surveyor_qualified;
  IF v_surveyor_qualified IS NOT TRUE THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','INVALID_SURVEYOR_USER','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id,
        'surveyorUserId',p_surveyor_user_id)
    );
    RETURN QUERY SELECT 'INVALID_SURVEYOR_USER',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_dispatch
  FROM public."survey_dispatch" d
  WHERE d."appointmentId"=p_appointment_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_dispatch."surveyorUserId"=p_surveyor_user_id THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SURVEY_DISPATCH_ASSIGN',
        v_dispatch.id,
        jsonb_build_object(
          'outcome','OK','dispatchId',v_dispatch.id,
          'surveyorUserId',v_dispatch."surveyorUserId",
          'projectId',p_project_id,'handoffId',p_handoff_id,
          'appointmentId',p_appointment_id,'replayed',false)
      );
      RETURN QUERY SELECT 'OK',v_dispatch.id,
        v_dispatch."surveyorUserId",false;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DISPATCH_ASSIGN',
      p_appointment_id,
      jsonb_build_object(
        'outcome','ALREADY_DISPATCHED','projectId',p_project_id,
        'handoffId',p_handoff_id,'appointmentId',p_appointment_id,
        'surveyorUserId',v_dispatch."surveyorUserId")
    );
    RETURN QUERY SELECT 'ALREADY_DISPATCHED',NULL::text,NULL::text,false;
    RETURN;
  END IF;

  v_id:=pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."survey_dispatch" (
    "id","projectId","handoffId","appointmentId","proposedAt",
    "surveyorUserId","assignedByUserId","note","createdAt","updatedAt"
  ) VALUES (
    v_id,p_project_id,p_handoff_id,p_appointment_id,
    v_appointment."proposedAt",p_surveyor_user_id,v_actor,p_note,
    clock_timestamp(),clock_timestamp()
  );

  SELECT r.id INTO v_role_id
  FROM public."role" r
  WHERE r.code='SURVEYOR'
  LIMIT 1;
  IF v_role_id IS NOT NULL THEN
    INSERT INTO public."user_role" AS ur (
      id,"userId","roleId",scope,"projectId","createdAt"
    ) VALUES (
      pg_catalog.gen_random_uuid()::text,p_surveyor_user_id,
      v_role_id,'PROJECT',p_project_id,clock_timestamp()
    )
    ON CONFLICT DO NOTHING;
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_DISPATCH_ASSIGN','SurveyDispatch',v_id,
    v_request,v_digest,NULL,
    jsonb_build_object(
      'status','ASSIGNED','dispatchId',v_id,
      'appointmentId',p_appointment_id,'surveyorUserId',p_surveyor_user_id,
      'handoffId',p_handoff_id,'dataClassification','DEMO_MOCK'),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_DISPATCH_ASSIGN',v_id,
    jsonb_build_object(
      'outcome','OK','dispatchId',v_id,
      'surveyorUserId',p_surveyor_user_id,
      'projectId',p_project_id,'handoffId',p_handoff_id,
      'appointmentId',p_appointment_id,'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,p_surveyor_user_id,false;
END;
$fn$;

-- ------- 2. field surveyor submits the field report ------------------------
CREATE OR REPLACE FUNCTION sales_command.app_surveyor_submit_field_report_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_dispatch_id text,
  p_arrived_at timestamptz,
  p_survey_unit text,
  p_measurements jsonb,
  p_note text,
  p_pending_materials text,
  p_next_step text,
  p_attachments jsonb,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  report_id text,
  report_version integer,
  status text,
  submitted_at timestamptz,
  replayed boolean
)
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
  v_dispatch public."survey_dispatch"%ROWTYPE;
  v_appointment public."survey_appointment"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_report public."survey_field_report"%ROWTYPE;
  v_id text;
  v_version integer;
  v_submitted_at timestamptz;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_dispatch_id IS NULL
     OR p_arrived_at IS NULL OR p_survey_unit IS NULL
     OR p_measurements IS NULL OR p_next_step IS NULL
     OR p_attachments IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_dispatch_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR char_length(p_survey_unit) NOT BETWEEN 1 AND 120
     OR char_length(p_next_step) NOT BETWEEN 1 AND 500
     OR char_length(coalesce(p_pending_materials,'')) > 2000
     OR (p_note IS NOT NULL AND char_length(p_note) > 2000)
     OR jsonb_typeof(p_measurements)<>'object'
     OR jsonb_typeof(p_attachments)<>'array'
     OR jsonb_array_length(p_attachments) > 20
     OR p_arrived_at > clock_timestamp() THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_FIELD_REPORT_SUBMIT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_dispatch_id),
    sales_security.canonical_field_v2(
      to_char(p_arrived_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    sales_security.canonical_field_v2(p_survey_unit),
    sales_security.canonical_json_v3(p_measurements),
    sales_security.canonical_field_v2(p_note),
    sales_security.canonical_field_v2(coalesce(p_pending_materials,'')),
    sales_security.canonical_field_v2(p_next_step),
    sales_security.canonical_json_v3(p_attachments)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_FIELD_REPORT_SUBMIT',
    p_project_id,p_dispatch_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'survey.execute',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_dispatch
    FROM public."survey_dispatch" d
    WHERE d.id=p_dispatch_id AND d."projectId"=p_project_id;
    IF NOT FOUND OR v_dispatch."surveyorUserId" IS DISTINCT FROM v_actor THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_report
    FROM public."survey_field_report" r
    WHERE r."dispatchId"=p_dispatch_id AND r."projectId"=p_project_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::integer,
        NULL::text,NULL::timestamptz,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'OK',v_report.id,v_report.version,
      v_report.status,v_report."submittedAt",true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_dispatch
  FROM public."survey_dispatch" d
  WHERE d.id=p_dispatch_id AND d."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      p_dispatch_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'dispatchId',p_dispatch_id,'actorUserId',v_actor)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_dispatch."surveyorUserId" IS DISTINCT FROM v_actor
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'survey.execute',p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      p_dispatch_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'dispatchId',p_dispatch_id,'actorUserId',v_actor)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_appointment
  FROM public."survey_appointment" a
  WHERE a.id=v_dispatch."appointmentId"
    AND a."projectId"=p_project_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id
    AND a."handoffId"=v_appointment."handoffId"
  ORDER BY a."createdAt" DESC,a.id DESC
  LIMIT 1;
  IF v_latest_id IS DISTINCT FROM v_appointment.id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      p_dispatch_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_STALE','projectId',p_project_id,
        'dispatchId',p_dispatch_id)
    );
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=v_appointment.id
    AND r."projectId"=p_project_id;
  IF v_response.id IS NULL OR v_response.action<>'CONFIRM' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      p_dispatch_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_NOT_CONFIRMED','projectId',p_project_id,
        'dispatchId',p_dispatch_id)
    );
    RETURN QUERY SELECT 'APPOINTMENT_NOT_CONFIRMED',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      p_dispatch_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'dispatchId',p_dispatch_id)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_report
  FROM public."survey_field_report" r
  WHERE r."dispatchId"=p_dispatch_id
    AND r."projectId"=p_project_id
  FOR UPDATE;
  IF FOUND AND v_report.status='SUBMITTED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      v_report.id,
      jsonb_build_object(
        'outcome','ALREADY_SUBMITTED','projectId',p_project_id,
        'dispatchId',p_dispatch_id,'reportId',v_report.id,
        'version',v_report.version)
    );
    RETURN QUERY SELECT 'ALREADY_SUBMITTED',v_report.id,v_report.version,
      v_report.status,v_report."submittedAt",false;
    RETURN;
  END IF;
  IF FOUND AND v_report.status='CONFIRMED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_SUBMIT',
      v_report.id,
      jsonb_build_object(
        'outcome','ALREADY_CONFIRMED','projectId',p_project_id,
        'dispatchId',p_dispatch_id,'reportId',v_report.id,
        'version',v_report.version)
    );
    RETURN QUERY SELECT 'ALREADY_CONFIRMED',v_report.id,v_report.version,
      v_report.status,v_report."submittedAt",false;
    RETURN;
  END IF;

  v_submitted_at:=clock_timestamp();
  IF FOUND THEN
    v_id:=v_report.id;
    v_version:=v_report.version+1;
    UPDATE public."survey_field_report" r
    SET "surveyUnit"=p_survey_unit,
        "arrivedAt"=p_arrived_at,
        "measurements"=p_measurements,
        "note"=p_note,
        "pendingMaterials"=coalesce(p_pending_materials,''),
        "nextStep"=p_next_step,
        "attachments"=p_attachments,
        "status"='SUBMITTED',
        "version"=v_version,
        "submittedAt"=v_submitted_at,
        "updatedAt"=v_submitted_at
    WHERE r.id=v_id AND r."projectId"=p_project_id
      AND r.status='RETURNED';
  ELSE
    v_id:=pg_catalog.gen_random_uuid()::text;
    v_version:=1;
    INSERT INTO public."survey_field_report" (
      "id","projectId","handoffId","appointmentId","dispatchId",
      "surveyorUserId","surveyUnit","arrivedAt","measurements","note",
      "pendingMaterials","nextStep","attachments","status","version",
      "submittedAt","createdAt","updatedAt"
    ) VALUES (
      v_id,p_project_id,v_dispatch."handoffId",v_dispatch."appointmentId",
      p_dispatch_id,v_actor,p_survey_unit,p_arrived_at,p_measurements,
      p_note,coalesce(p_pending_materials,''),p_next_step,p_attachments,
      'SUBMITTED',1,v_submitted_at,v_submitted_at,v_submitted_at
    );
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_FIELD_REPORT_SUBMIT','SurveyFieldReport',v_id,
    v_request,v_digest,NULL,
    jsonb_build_object(
      'status','SUBMITTED','reportId',v_id,'version',v_version,
      'dispatchId',p_dispatch_id,'appointmentId',v_appointment.id,
      'surveyUnit',p_survey_unit,
      'attachmentCount',jsonb_array_length(p_attachments),
      'dataClassification','DEMO_MOCK'),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_FIELD_REPORT_SUBMIT',v_id,
    jsonb_build_object(
      'outcome','OK','reportId',v_id,'version',v_version,
      'status','SUBMITTED','submittedAt',v_submitted_at,
      'projectId',p_project_id,'dispatchId',p_dispatch_id,
      'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,v_version,'SUBMITTED',v_submitted_at,false;
END;
$fn$;

-- ------- 3. independent reviewer decides the field report ----------------
CREATE OR REPLACE FUNCTION sales_command.app_survey_field_report_review_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_report_id text,
  p_decision text,
  p_comment text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  report_id text,
  decision text,
  status text,
  report_version integer,
  replayed boolean
)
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
  v_review_id text;
  v_status text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_report_id IS NULL
     OR p_decision IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_report_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_decision NOT IN ('CONFIRMED','RETURNED')
     OR (p_comment IS NOT NULL AND char_length(p_comment) > 2000)
     OR (p_decision='RETURNED' AND coalesce(p_comment,'')='') THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_FIELD_REPORT_REVIEW'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_report_id),
    sales_security.canonical_field_v2(p_decision),
    sales_security.canonical_field_v2(p_comment)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_FIELD_REPORT_REVIEW',
    p_project_id,p_report_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'survey.review',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::integer,false;
      RETURN;
    END IF;
    SELECT * INTO v_report
    FROM public."survey_field_report" r
    WHERE r.id=p_report_id AND r."projectId"=p_project_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
        NULL::text,NULL::integer,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'OK',v_report.id,v_report.status,
      v_report.status,v_report.version,true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;

  SELECT * INTO v_report
  FROM public."survey_field_report" r
  WHERE r.id=p_report_id AND r."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_REVIEW',
      p_report_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'reportId',p_report_id,'actorUserId',v_actor)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'survey.review',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_REVIEW',
      p_report_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'reportId',p_report_id,'actorUserId',v_actor)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  IF v_report."surveyorUserId"=v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_REVIEW',
      p_report_id,
      jsonb_build_object(
        'outcome','SELF_REVIEW_FORBIDDEN','projectId',p_project_id,
        'reportId',p_report_id,'actorUserId',v_actor)
    );
    RETURN QUERY SELECT 'SELF_REVIEW_FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::integer,false;
    RETURN;
  END IF;
  IF v_report.status<>'SUBMITTED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_REVIEW',
      p_report_id,
      jsonb_build_object(
        'outcome','NOT_SUBMITTED','projectId',p_project_id,
        'reportId',p_report_id,'status',v_report.status)
    );
    RETURN QUERY SELECT 'NOT_SUBMITTED',v_report.id,v_report.status,
      v_report.status,v_report.version,false;
    RETURN;
  END IF;

  v_review_id:=pg_catalog.gen_random_uuid()::text;
  INSERT INTO public."survey_field_report_review" (
    "id","reportId","projectId","reviewerUserId","decision","comment",
    "reportVersion","createdAt"
  ) VALUES (
    v_review_id,p_report_id,p_project_id,v_actor,p_decision,p_comment,
    v_report.version,clock_timestamp()
  );
  v_status:=CASE WHEN p_decision='CONFIRMED' THEN 'CONFIRMED' ELSE 'RETURNED' END;
  UPDATE public."survey_field_report" r
  SET "status"=v_status,
      "updatedAt"=clock_timestamp()
  WHERE r.id=p_report_id AND r."projectId"=p_project_id
    AND r.status='SUBMITTED';

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_FIELD_REPORT_REVIEW','SurveyFieldReport',p_report_id,
    v_request,v_digest,
    jsonb_build_object('status','SUBMITTED','version',v_report.version),
    jsonb_build_object(
      'status',v_status,'decision',p_decision,
      'reviewerUserId',v_actor,'reportVersion',v_report.version,
      'dataClassification','DEMO_MOCK'),
    p_comment
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_FIELD_REPORT_REVIEW',
    p_report_id,
    jsonb_build_object(
      'outcome','OK','reportId',p_report_id,'decision',p_decision,
      'status',v_status,'reportVersion',v_report.version,
      'projectId',p_project_id,'replayed',false)
  );
  RETURN QUERY SELECT 'OK',p_report_id,p_decision,v_status,
    v_report.version,false;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_dispatch_survey_v1(
  jsonb,bytea,text,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_surveyor_submit_field_report_v1(
  jsonb,bytea,text,text,timestamptz,text,jsonb,text,text,text,jsonb,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_survey_field_report_review_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."survey_dispatch",
  public."survey_field_report",
  public."survey_field_report_review"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT ON TABLE
  public."survey_dispatch",
  public."survey_field_report",
  public."survey_field_report_review"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT, UPDATE ON TABLE
  public."survey_dispatch",
  public."survey_field_report",
  public."survey_field_report_review"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_dispatch_survey_v1(
    jsonb,bytea,text,text,text,text,text,text
  ),
  sales_command.app_surveyor_submit_field_report_v1(
    jsonb,bytea,text,text,timestamptz,text,jsonb,text,text,text,jsonb,text
  ),
  sales_command.app_survey_field_report_review_v1(
    jsonb,bytea,text,text,text,text,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_dispatch_survey_v1(
    jsonb,bytea,text,text,text,text,text,text
  ),
  sales_command.app_surveyor_submit_field_report_v1(
    jsonb,bytea,text,text,timestamptz,text,jsonb,text,text,text,jsonb,text
  ),
  sales_command.app_survey_field_report_review_v1(
    jsonb,bytea,text,text,text,text,text
  )
TO "elevator_web_runtime_v2";

COMMIT;