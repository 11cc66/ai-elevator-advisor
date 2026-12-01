-- Survey attendance progress candidate.
-- This records visit progress only; it does not create engineering conclusions
-- or formal quotations.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public.survey_attendance_record') IS NULL THEN
    RAISE EXCEPTION 'survey attendance migration is missing'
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
      'SURVEY_ATTENDANCE_CREATE','SURVEY_ATTENDANCE_LIST'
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
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_ATTENDANCE_CREATE'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_record_survey_attendance_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_appointment_id text,
  p_arrived_at text,
  p_pending_materials text,
  p_next_step text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  attendance_id text,
  appointment_id text,
  arrived_at timestamptz,
  recorded_at timestamptz,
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
  v_arrived timestamptz;
  v_project public."project"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_appointment public."survey_appointment"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_record public."survey_attendance_record"%ROWTYPE;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
  v_replayed_outcome text;
  v_replayed_attendance_id text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_appointment_id IS NULL OR p_arrived_at IS NULL
     OR p_pending_materials IS NULL OR p_next_step IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_appointment_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_arrived_at !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
     OR length(p_pending_materials)>2000
     OR length(p_next_step) NOT BETWEEN 1 AND 2000
     OR btrim(p_next_step)='' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  BEGIN
    v_arrived:=p_arrived_at::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END;
  IF to_char(v_arrived AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') IS DISTINCT FROM p_arrived_at THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_ATTENDANCE_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_appointment_id),
    sales_security.canonical_field_v2(p_arrived_at),
    sales_security.canonical_field_v2(p_pending_materials),
    sales_security.canonical_field_v2(p_next_step)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_ATTENDANCE_CREATE',
    p_project_id,p_appointment_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::timestamptz,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_project
    FROM public."project" p
    WHERE p.id=p_project_id;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" h
    WHERE h.id=p_handoff_id AND h."projectId"=p_project_id;
    SELECT * INTO v_appointment
    FROM public."survey_appointment" a
    WHERE a.id=p_appointment_id
      AND a."projectId"=p_project_id
      AND a."handoffId"=p_handoff_id;
    IF v_project.id IS NULL OR v_handoff.id IS NULL
       OR v_appointment.id IS NULL
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR v_claim.receipt_type IS DISTINCT FROM 'SURVEY_ATTENDANCE_CREATE'
       OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::timestamptz,NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      SELECT * INTO v_record
      FROM public."survey_attendance_record" r
      WHERE r.id=v_claim.receipt_id
        AND r."projectId"=p_project_id
        AND r."handoffId"=p_handoff_id
        AND r."appointmentId"=p_appointment_id
        AND r."salesUserId"=v_actor
        AND r."arrivedAt"=v_arrived
        AND r."pendingMaterials"=p_pending_materials
        AND r."nextStep"=p_next_step;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::timestamptz,NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_record.id,v_record."appointmentId",
        v_record."arrivedAt",v_record."createdAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'ATTENDANCE_ALREADY_RECORDED',
      'APPOINTMENT_STALE',
      'APPOINTMENT_NOT_CONFIRMED',
      'CONTEXT_STALE',
      'NOT_FOUND'
    ) AND v_claim.response_payload->>'projectId'=p_project_id
      AND v_claim.response_payload->>'handoffId'=p_handoff_id
      AND v_claim.response_payload->>'appointmentId'=p_appointment_id
      AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      v_replayed_attendance_id:=
        v_claim.response_payload->>'attendanceId';
      RETURN QUERY SELECT v_replayed_outcome,v_replayed_attendance_id,
        p_appointment_id,NULL::timestamptz,NULL::timestamptz,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor
     OR v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_appointment
  FROM public."survey_appointment" a
  WHERE a.id=p_appointment_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id AND a."handoffId"=p_handoff_id
  ORDER BY a."createdAt" DESC,a.id DESC
  LIMIT 1;
  IF v_latest_id IS DISTINCT FROM p_appointment_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=p_appointment_id
    AND r."projectId"=p_project_id;
  IF v_response.id IS NULL OR v_response.action<>'CONFIRM' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_NOT_CONFIRMED','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_NOT_CONFIRMED',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_arrived>clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      p_appointment_id,
      jsonb_build_object(
        'outcome','INVALID_ARGUMENT','projectId',p_project_id,
        'handoffId',p_handoff_id,'salesUserId',v_actor,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::timestamptz,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_record
  FROM public."survey_attendance_record" r
  WHERE r."appointmentId"=p_appointment_id;
  IF FOUND THEN
    IF v_record."arrivedAt"=v_arrived
       AND v_record."pendingMaterials"=p_pending_materials
       AND v_record."nextStep"=p_next_step THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SURVEY_ATTENDANCE_CREATE',
        v_record.id,
        jsonb_build_object(
          'outcome','OK','attendanceId',v_record.id,
          'projectId',p_project_id,'appointmentId',p_appointment_id,
          'replayed',true)
      );
      RETURN QUERY SELECT 'OK',v_record.id,v_record."appointmentId",
        v_record."arrivedAt",v_record."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_CREATE',
      v_record.id,
      jsonb_build_object(
        'outcome','ATTENDANCE_ALREADY_RECORDED',
        'attendanceId',v_record.id,
        'projectId',p_project_id,
        'handoffId',p_handoff_id,
        'salesUserId',v_actor,
        'appointmentId',p_appointment_id,
        'replayed',false)
    );
    RETURN QUERY SELECT 'ATTENDANCE_ALREADY_RECORDED',v_record.id,
      v_record."appointmentId",v_record."arrivedAt",
      v_record."createdAt",false;
    RETURN;
  END IF;

  v_payload:=jsonb_build_object(
    'operation','SURVEY_ATTENDANCE_CREATE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'appointmentId',p_appointment_id,
    'arrivedAt',p_arrived_at,
    'pendingMaterials',p_pending_materials,
    'nextStep',p_next_step);
  INSERT INTO public."survey_attendance_record" (
    id,"projectId","handoffId","appointmentId","salesUserId",
    "requirementId","requirementProjectId",
    "selectionRunId","selectionRunProjectId","selectionRunRequirementId",
    "arrivedAt","pendingMaterials","nextStep","requestKey",
    "operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_id,p_project_id,p_handoff_id,p_appointment_id,v_actor,
    v_resolution.requirement_id,p_project_id,
    v_resolution.selection_run_id,p_project_id,v_resolution.requirement_id,
    v_arrived,p_pending_materials,p_next_step,v_request,
    'SURVEY_ATTENDANCE_CREATE',2,v_payload,clock_timestamp()
  );
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SURVEY_ATTENDANCE_CREATE',
    'SurveyAttendanceRecord',v_id,v_request,v_digest,NULL,
    jsonb_build_object(
      'appointmentId',p_appointment_id,
      'arrivedAt',v_arrived,
      'requirementId',v_resolution.requirement_id,
      'selectionRunId',v_resolution.selection_run_id,
      'dataClassification','DEMO_MOCK'
    ),NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_ATTENDANCE_CREATE',v_id,
    jsonb_build_object(
      'outcome','OK','attendanceId',v_id,
      'projectId',p_project_id,'appointmentId',p_appointment_id,
      'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,p_appointment_id,v_arrived,
    (SELECT r."createdAt" FROM public."survey_attendance_record" r
      WHERE r.id=v_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_survey_attendance_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_appointment_id text,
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
  v_appointment public."survey_appointment"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_record public."survey_attendance_record"%ROWTYPE;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_appointment_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_appointment_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_ATTENDANCE_LIST'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_appointment_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_ATTENDANCE_LIST',
    p_project_id,p_appointment_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_appointment
  FROM public."survey_appointment" a
  WHERE a.id=p_appointment_id AND a."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_LIST',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'appointmentId',p_appointment_id,'recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=v_appointment."handoffId"
    AND h."projectId"=p_project_id;
  IF NOT FOUND OR NOT (
    (
      sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',p_project_id
      )
      AND v_handoff."assignedToId"=v_actor
      AND v_appointment."salesUserId"=v_actor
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
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_LIST',
      p_appointment_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'appointmentId',p_appointment_id,'recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=p_project_id
    AND a."handoffId"=v_appointment."handoffId"
  ORDER BY a."createdAt" DESC,a.id DESC
  LIMIT 1;
  SELECT * INTO v_response
  FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=p_appointment_id
    AND r."projectId"=p_project_id;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_latest_id IS DISTINCT FROM p_appointment_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_LIST',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_STALE','projectId',p_project_id,
        'appointmentId',p_appointment_id,'recordCount',0)
    );
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::jsonb;
    RETURN;
  END IF;
  IF v_response.id IS NULL OR v_response.action<>'CONFIRM' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_LIST',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_NOT_CONFIRMED','projectId',p_project_id,
        'appointmentId',p_appointment_id,'recordCount',0)
    );
    RETURN QUERY SELECT 'APPOINTMENT_NOT_CONFIRMED',NULL::jsonb;
    RETURN;
  END IF;
  IF v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_ATTENDANCE_LIST',
      p_appointment_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'appointmentId',p_appointment_id,'recordCount',0)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_record
  FROM public."survey_attendance_record" r
  WHERE r."appointmentId"=p_appointment_id
    AND r."projectId"=p_project_id
    AND r."handoffId"=v_appointment."handoffId";
  v_payload:=jsonb_build_object(
    'appointmentId',p_appointment_id,
    'attendance',CASE WHEN v_record.id IS NULL THEN NULL ELSE
      jsonb_build_object(
        'id',v_record.id,
        'appointmentId',v_record."appointmentId",
        'arrivedAt',v_record."arrivedAt",
        'pendingMaterials',v_record."pendingMaterials",
        'nextStep',v_record."nextStep",
        'requirementId',v_record."requirementId",
        'selectionRunId',v_record."selectionRunId",
        'recordedAt',v_record."createdAt"
      ) END
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_ATTENDANCE_LIST',
    p_appointment_id,
    jsonb_build_object(
      'outcome','OK','projectId',p_project_id,
      'appointmentId',p_appointment_id,
      'recordCount',CASE WHEN v_record.id IS NULL THEN 0 ELSE 1 END)
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_record_survey_attendance_v1(
  jsonb,bytea,text,text,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_survey_attendance_v1(
  jsonb,bytea,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."survey_attendance_record"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT,INSERT ON public."survey_attendance_record"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_record_survey_attendance_v1(
    jsonb,bytea,text,text,text,text,text,text,text
  ),
  sales_command.app_get_survey_attendance_v1(
    jsonb,bytea,text,text,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_record_survey_attendance_v1(
    jsonb,bytea,text,text,text,text,text,text,text
  ),
  sales_command.app_get_survey_attendance_v1(
    jsonb,bytea,text,text,text
  )
TO "elevator_web_runtime_v2";

COMMIT;
