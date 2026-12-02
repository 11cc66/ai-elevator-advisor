-- Customer-visible survey attendance checklist candidate.
-- Status tracking only; attachments remain in the private file lifecycle.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public.survey_attendance_checklist_item') IS NULL THEN
    RAISE EXCEPTION 'survey attendance checklist migration is missing'
      USING ERRCODE='42P01';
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
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','SALES_QUALIFY',
      'CUSTOMER_HANDOFF_PROGRESS','SALES_LIST','SALES_GET_CONTEXT',
      'PROJECT_CREATE','DOMAIN_AUDIT_APPEND','DOMAIN_AUDIT_APPEND_GLOBAL',
      'QUOTE_DRAFT_SAVE','QUOTE_DRAFT_SUBMIT','QUOTE_DRAFT_READ',
      'QUOTE_REVIEW','QUOTE_REVIEW_LIST','QUOTE_PUBLISH',
      'CUSTOMER_QUOTE_READ','QUOTE_RESPONSE_CREATE',
      'SALES_QUOTE_RESPONSE_LIST','SURVEY_APPOINTMENT_CREATE',
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_APPOINTMENT_LIST',
      'SURVEY_ATTENDANCE_CREATE','SURVEY_ATTENDANCE_LIST',
      'SURVEY_CHECKLIST_ADD','SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_CHECKLIST_LIST',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'SURVEY_DOCUMENT_REVIEW_READ','SURVEY_DOCUMENT_REVIEW_LIST',
      'CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ'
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
      'SALES_FOLLOW_UP_NOTE','SALES_ASSIGN','QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT','QUOTE_REVIEW','QUOTE_PUBLISH',
      'QUOTE_RESPONSE_CREATE','SURVEY_APPOINTMENT_CREATE',
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_ATTENDANCE_CREATE',
      'SURVEY_CHECKLIST_ADD','SURVEY_CHECKLIST_RECEIVE',
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_add_survey_checklist_item_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_attendance_id text,
  p_label text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  item_id text,
  attendance_id text,
  status text,
  created_at timestamptz,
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
  v_project public."project"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_attendance public."survey_attendance_record"%ROWTYPE;
  v_appointment public."survey_appointment"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_item public."survey_attendance_checklist_item"%ROWTYPE;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
  v_replayed_outcome text;
  v_replayed_item_id text;
  v_latest_status public."SurveyDocumentReviewStatus";
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_attendance_id IS NULL OR p_label IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_attendance_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR length(p_label) NOT BETWEEN 1 AND 500
     OR btrim(p_label)='' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_CHECKLIST_ADD'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_attendance_id),
    sales_security.canonical_field_v2(p_label)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sales-handoff-project:' || p_project_id,701337)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_CHECKLIST_ADD',
    p_project_id,p_attendance_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" h
    WHERE h.id=p_handoff_id AND h."projectId"=p_project_id;
    SELECT * INTO v_attendance
    FROM public."survey_attendance_record" a
    WHERE a.id=p_attendance_id
      AND a."projectId"=p_project_id
      AND a."handoffId"=p_handoff_id;
    IF v_handoff.id IS NULL OR v_attendance.id IS NULL
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR v_claim.receipt_type IS DISTINCT FROM 'SURVEY_CHECKLIST_ADD'
       OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      SELECT * INTO v_item
      FROM public."survey_attendance_checklist_item" i
      WHERE i.id=v_claim.receipt_id
        AND i."projectId"=p_project_id
        AND i."handoffId"=p_handoff_id
        AND i."attendanceId"=p_attendance_id
        AND i."createdByUserId"=v_actor
        AND i."label"=p_label;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_item.id,v_item."attendanceId",
        v_item.status::text,v_item."createdAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome='CHECKLIST_ITEM_EXISTS'
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'handoffId'=p_handoff_id
       AND v_claim.response_payload->>'attendanceId'=p_attendance_id
       AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      v_replayed_item_id:=v_claim.response_payload->>'itemId';
      SELECT * INTO v_item
      FROM public."survey_attendance_checklist_item" i
      WHERE i.id=v_replayed_item_id
        AND i."projectId"=p_project_id
        AND i."handoffId"=p_handoff_id
        AND i."attendanceId"=p_attendance_id;
      IF FOUND THEN
        RETURN QUERY SELECT 'CHECKLIST_ITEM_EXISTS',v_item.id,
          v_item."attendanceId",v_item.status::text,v_item."createdAt",true;
        RETURN;
      END IF;
    END IF;
    IF v_replayed_outcome IN ('CONTEXT_STALE','NOT_FOUND','CHECKLIST_FROZEN')
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'handoffId'=p_handoff_id
       AND v_claim.response_payload->>'attendanceId'=p_attendance_id
       AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      RETURN QUERY SELECT v_replayed_outcome,NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_project
  FROM public."project" p
  WHERE p.id=p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_ADD',NULL,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" a
  WHERE a.id=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF v_handoff.id IS NULL OR v_attendance.id IS NULL
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
     OR v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_ADD',p_attendance_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT s.status INTO v_latest_status
  FROM public."survey_document_submission" AS s
  WHERE s."attendanceId"=p_attendance_id
    AND s."handoffId"=p_handoff_id
    AND s."projectId"=p_project_id
  ORDER BY s.version DESC
  LIMIT 1;
  IF v_latest_status IN ('PENDING_REVIEW','COMPLETE') THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_ADD',NULL,
      jsonb_build_object(
        'outcome','CHECKLIST_FROZEN',
        'projectId',p_project_id,
        'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,
        'salesUserId',v_actor,
        'submissionStatus',v_latest_status::text,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CHECKLIST_FROZEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_appointment
  FROM public."survey_appointment" a
  WHERE a.id=v_attendance."appointmentId"
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=v_attendance."appointmentId"
    AND r."projectId"=p_project_id;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id AND a."handoffId"=p_handoff_id
  ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_appointment.id IS NULL OR v_response.id IS NULL
     OR v_response.action<>'CONFIRM'
     OR v_latest_id IS DISTINCT FROM v_attendance."appointmentId"
     OR v_resolution.outcome<>'CURRENT'
     OR v_attendance."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_attendance."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_ADD',p_attendance_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_item
  FROM public."survey_attendance_checklist_item" i
  WHERE i."attendanceId"=p_attendance_id
    AND lower(i."label")=lower(p_label);
  IF FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_ADD',v_item.id,
      jsonb_build_object(
        'outcome','CHECKLIST_ITEM_EXISTS','itemId',v_item.id,
        'projectId',p_project_id,'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,'salesUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CHECKLIST_ITEM_EXISTS',v_item.id,
      v_item."attendanceId",v_item.status::text,v_item."createdAt",false;
    RETURN;
  END IF;

  v_payload:=jsonb_build_object(
    'operation','SURVEY_CHECKLIST_ADD',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'attendanceId',p_attendance_id,
    'label',p_label);
  INSERT INTO public."survey_attendance_checklist_item" (
    id,"attendanceId","projectId","handoffId","createdByUserId",
    "requirementId","requirementProjectId",
    "selectionRunId","selectionRunProjectId","selectionRunRequirementId",
    label,status,"createRequestKey","createOperationType",
    "createProtocolVersion","createPayload","createdAt"
  ) VALUES (
    v_id,p_attendance_id,p_project_id,p_handoff_id,v_actor,
    v_attendance."requirementId",p_project_id,
    v_attendance."selectionRunId",p_project_id,v_attendance."requirementId",
    p_label,'PENDING',v_request,'SURVEY_CHECKLIST_ADD',2,v_payload,
    clock_timestamp()
  );
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SURVEY_CHECKLIST_ADD',
    'SurveyAttendanceChecklistItem',v_id,v_request,v_digest,NULL,
    jsonb_build_object(
      'attendanceId',p_attendance_id,'label',p_label,
      'requirementId',v_attendance."requirementId",
      'selectionRunId',v_attendance."selectionRunId",
      'dataClassification','DEMO_MOCK'
    ),NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_CHECKLIST_ADD',v_id,
    jsonb_build_object(
      'outcome','OK','itemId',v_id,'projectId',p_project_id,
      'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
      'salesUserId',v_actor,'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,p_attendance_id,'PENDING',
    (SELECT i."createdAt" FROM public."survey_attendance_checklist_item" i
      WHERE i.id=v_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_mark_survey_checklist_received_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_attendance_id text,
  p_item_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  item_id text,
  attendance_id text,
  status text,
  received_at timestamptz,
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
  v_project public."project"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_attendance public."survey_attendance_record"%ROWTYPE;
  v_item public."survey_attendance_checklist_item"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_received_at timestamptz;
  v_payload jsonb;
  v_replayed_outcome text;
  v_replayed_item_id text;
  v_replayed_received_at timestamptz;
  v_latest_status public."SurveyDocumentReviewStatus";
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_attendance_id IS NULL OR p_item_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_attendance_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_item_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_CHECKLIST_RECEIVE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_attendance_id),
    sales_security.canonical_field_v2(p_item_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sales-handoff-project:' || p_project_id,701337)
  );
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_CHECKLIST_RECEIVE',
    p_project_id,p_item_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" h
    WHERE h.id=p_handoff_id AND h."projectId"=p_project_id;
    SELECT * INTO v_attendance
    FROM public."survey_attendance_record" a
    WHERE a.id=p_attendance_id
      AND a."projectId"=p_project_id
      AND a."handoffId"=p_handoff_id;
    SELECT * INTO v_item
    FROM public."survey_attendance_checklist_item" i
    WHERE i.id=p_item_id
      AND i."projectId"=p_project_id
      AND i."handoffId"=p_handoff_id
      AND i."attendanceId"=p_attendance_id;
    IF v_handoff.id IS NULL OR v_attendance.id IS NULL
       OR v_item.id IS NULL
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR v_claim.receipt_type IS DISTINCT FROM
         'SURVEY_CHECKLIST_RECEIVE'
       OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      IF v_item.status<>'RECEIVED' THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_item.id,v_item."attendanceId",
        v_item.status::text,v_item."receivedAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome='CHECKLIST_ITEM_ALREADY_RECEIVED'
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'handoffId'=p_handoff_id
       AND v_claim.response_payload->>'attendanceId'=p_attendance_id
       AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      v_replayed_item_id:=v_claim.response_payload->>'itemId';
      BEGIN
        v_replayed_received_at:=
          nullif(v_claim.response_payload->>'receivedAt','')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
        v_replayed_received_at:=NULL;
      END;
      IF v_item.id=v_replayed_item_id THEN
        RETURN QUERY SELECT 'CHECKLIST_ITEM_ALREADY_RECEIVED',v_item.id,
          v_item."attendanceId",v_item.status::text,v_replayed_received_at,true;
        RETURN;
      END IF;
    END IF;
    IF v_replayed_outcome IN ('CONTEXT_STALE','CHECKLIST_FROZEN')
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'handoffId'=p_handoff_id
       AND v_claim.response_payload->>'attendanceId'=p_attendance_id
       AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      RETURN QUERY SELECT v_replayed_outcome,NULL::text,NULL::text,
        NULL::text,NULL::timestamptz,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_project
  FROM public."project" p
  WHERE p.id=p_project_id
  FOR UPDATE;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" a
  WHERE a.id=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  SELECT * INTO v_item
  FROM public."survey_attendance_checklist_item" i
  WHERE i.id=p_item_id
    AND i."projectId"=p_project_id
    AND i."handoffId"=p_handoff_id
    AND i."attendanceId"=p_attendance_id
  FOR UPDATE;
  IF v_project.id IS NULL OR v_handoff.id IS NULL
     OR v_attendance.id IS NULL OR v_item.id IS NULL
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
     OR v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_RECEIVE',p_item_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','itemId',p_item_id,
        'projectId',p_project_id,'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,'salesUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT s.status INTO v_latest_status
  FROM public."survey_document_submission" AS s
  WHERE s."attendanceId"=p_attendance_id
    AND s."handoffId"=p_handoff_id
    AND s."projectId"=p_project_id
  ORDER BY s.version DESC
  LIMIT 1;
  IF v_latest_status IN ('PENDING_REVIEW','COMPLETE') THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_RECEIVE',p_item_id,
      jsonb_build_object(
        'outcome','CHECKLIST_FROZEN',
        'itemId',p_item_id,
        'projectId',p_project_id,
        'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,
        'salesUserId',v_actor,
        'submissionStatus',v_latest_status::text,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CHECKLIST_FROZEN',p_item_id,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=v_attendance."appointmentId"
    AND r."projectId"=p_project_id;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id AND a."handoffId"=p_handoff_id
  ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_response.id IS NULL OR v_response.action<>'CONFIRM'
     OR v_latest_id IS DISTINCT FROM v_attendance."appointmentId"
     OR v_resolution.outcome<>'CURRENT'
     OR v_attendance."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_attendance."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_RECEIVE',p_item_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','itemId',p_item_id,
        'projectId',p_project_id,'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,'salesUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_item.status='RECEIVED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_RECEIVE',v_item.id,
      jsonb_build_object(
        'outcome','CHECKLIST_ITEM_ALREADY_RECEIVED','itemId',v_item.id,
        'projectId',p_project_id,'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,'salesUserId',v_actor,
        'receivedAt',v_item."receivedAt",'replayed',false)
    );
    RETURN QUERY SELECT 'CHECKLIST_ITEM_ALREADY_RECEIVED',v_item.id,
      v_item."attendanceId",v_item.status::text,v_item."receivedAt",false;
    RETURN;
  END IF;

  v_received_at:=clock_timestamp();
  v_payload:=jsonb_build_object(
    'operation','SURVEY_CHECKLIST_RECEIVE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'attendanceId',p_attendance_id,
    'itemId',p_item_id);
  UPDATE public."survey_attendance_checklist_item"
  SET status='RECEIVED',
      "receivedByUserId"=v_actor,
      "receiveRequestKey"=v_request,
      "receiveOperationType"='SURVEY_CHECKLIST_RECEIVE',
      "receiveProtocolVersion"=2,
      "receivePayload"=v_payload,
      "receivedAt"=v_received_at
  WHERE id=p_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'locked checklist item disappeared'
      USING ERRCODE='40001';
  END IF;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SURVEY_CHECKLIST_RECEIVE',
    'SurveyAttendanceChecklistItem',p_item_id,v_request,v_digest,
    jsonb_build_object('status','PENDING'),
    jsonb_build_object(
      'status','RECEIVED','attendanceId',p_attendance_id,
      'receivedAt',v_received_at,'dataClassification','DEMO_MOCK'
    ),NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_CHECKLIST_RECEIVE',p_item_id,
    jsonb_build_object(
      'outcome','OK','itemId',p_item_id,'projectId',p_project_id,
      'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
      'salesUserId',v_actor,'receivedAt',v_received_at,'replayed',false)
  );
  RETURN QUERY SELECT 'OK',p_item_id,p_attendance_id,'RECEIVED',
    v_received_at,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_survey_attendance_checklist_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_attendance_id text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path=pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text:=p_claim->>'actorUserId';
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_attendance public."survey_attendance_record"%ROWTYPE;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_attendance_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_attendance_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_CHECKLIST_LIST'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_attendance_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_CHECKLIST_LIST',
    p_project_id,p_attendance_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" a
  WHERE a.id=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF v_handoff.id IS NULL OR v_attendance.id IS NULL OR NOT (
    (
      sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',p_project_id
      )
      AND v_handoff."assignedToId"=v_actor
    )
    OR (
      sales_security.actor_has_permission_v2(
        v_actor,'project.read',p_project_id
      )
      AND sales_security.actor_has_permission_v2(
        v_actor,'survey.appointment.respond',p_project_id
      )
    )
    OR sales_security.actor_has_permission_v2(
      v_actor,'project.manage',p_project_id
    )
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_CHECKLIST_LIST',p_attendance_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT jsonb_build_object(
    'attendanceId',p_attendance_id,
    'items',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',i.id,
        'label',i.label,
        'status',i.status::text,
        'createdAt',i."createdAt",
        'receivedAt',i."receivedAt",
        'requirementId',i."requirementId",
        'selectionRunId',i."selectionRunId"
      ) ORDER BY i."createdAt",i.id)
      FROM public."survey_attendance_checklist_item" i
      WHERE i."attendanceId"=p_attendance_id
        AND i."projectId"=p_project_id
        AND i."handoffId"=p_handoff_id
    ),'[]'::jsonb)
  ) INTO v_payload;
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_CHECKLIST_LIST',p_attendance_id,
    jsonb_build_object(
      'outcome','OK','projectId',p_project_id,
      'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
      'recordCount',jsonb_array_length(v_payload->'items'))
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_add_survey_checklist_item_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_mark_survey_checklist_received_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_survey_attendance_checklist_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."survey_attendance_checklist_item"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT,INSERT,UPDATE ON public."survey_attendance_checklist_item"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_add_survey_checklist_item_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_sales_mark_survey_checklist_received_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_survey_attendance_checklist_v1(
    jsonb,bytea,text,text,text,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_add_survey_checklist_item_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_sales_mark_survey_checklist_received_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_survey_attendance_checklist_v1(
    jsonb,bytea,text,text,text,text
  )
TO "elevator_web_runtime_v2";

COMMIT;
