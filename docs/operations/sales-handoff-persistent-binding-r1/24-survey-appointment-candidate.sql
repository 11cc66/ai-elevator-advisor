-- Survey appointment scheduling candidate.
-- Scheduling only; this does not create survey findings or conclusions.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regclass('public.survey_appointment') IS NULL
     OR to_regclass('public.survey_appointment_response') IS NULL THEN
    RAISE EXCEPTION 'survey appointment migration is missing'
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
      'SURVEY_APPOINTMENT_RESPOND','SURVEY_APPOINTMENT_LIST'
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
      'SURVEY_APPOINTMENT_RESPOND'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_propose_survey_appointment_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_proposed_at text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  appointment_id text,
  proposed_at timestamptz,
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
  v_proposed timestamptz;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_latest record;
  v_appointment public."survey_appointment"%ROWTYPE;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_handoff_id IS NULL OR p_proposed_at IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_proposed_at !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  BEGIN
    v_proposed:=p_proposed_at::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END;
  IF to_char(v_proposed AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') IS DISTINCT FROM p_proposed_at THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_APPOINTMENT_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_proposed_at)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_APPOINTMENT_CREATE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT * INTO v_appointment
    FROM public."survey_appointment" AS a
    WHERE a."salesUserId"=v_actor AND a."requestKey"=v_request;
    IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::timestamptz,
        NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'OK',v_appointment.id,v_appointment."proposedAt",
      v_appointment."createdAt",true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff FROM public."sales_handoff" h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      p_handoff_id,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      v_handoff.id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      v_handoff.id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      v_handoff.id,
      jsonb_build_object('outcome','CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_proposed <= clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      p_handoff_id,
      jsonb_build_object('outcome','INVALID_ARGUMENT','replayed',false)
    );
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::timestamptz,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT a.id,a."proposedAt",r.action,
    (r.id IS NULL AND a."proposedAt"<=clock_timestamp()) AS expired
  INTO v_latest
  FROM public."survey_appointment" a
  LEFT JOIN public."survey_appointment_response" r ON r."appointmentId"=a.id
  WHERE a."projectId"=p_project_id AND a."handoffId"=p_handoff_id
  ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1;
  IF FOUND
     AND v_latest.action IS DISTINCT FROM 'RESCHEDULE_REQUEST'
     AND NOT v_latest.expired THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_CREATE',
      v_latest.id,
      jsonb_build_object(
        'outcome','APPOINTMENT_ACTIVE',
        'appointmentId',v_latest.id,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'APPOINTMENT_ACTIVE',v_latest.id,v_latest."proposedAt",
      NULL::timestamptz,false;
    RETURN;
  END IF;

  v_payload:=jsonb_build_object(
    'operation','SURVEY_APPOINTMENT_CREATE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'proposedAt',p_proposed_at);
  INSERT INTO public."survey_appointment" (
    id,"projectId","handoffId","salesUserId","proposedAt",
    "requestKey","operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_id,p_project_id,p_handoff_id,v_actor,v_proposed,
    v_request,'SURVEY_APPOINTMENT_CREATE',2,v_payload,clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SURVEY_APPOINTMENT_CREATE',
    'SurveyAppointment',v_id,v_request,v_digest,NULL,
    jsonb_build_object('handoffId',p_handoff_id,'proposedAt',v_proposed),
    NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_APPOINTMENT_CREATE',v_id,
    jsonb_build_object('outcome','OK','appointmentId',v_id,
      'proposedAt',v_proposed,'replayed',false));
  RETURN QUERY SELECT 'OK',v_id,v_proposed,
    (SELECT a."createdAt" FROM public."survey_appointment" a WHERE a.id=v_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_customer_respond_survey_appointment_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_appointment_id text,
  p_action text,
  p_note text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  response_id text,
  appointment_id text,
  action text,
  responded_at timestamptz,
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
  v_appointment public."survey_appointment"%ROWTYPE;
  v_response public."survey_appointment_response"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_latest_id text;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
  v_replayed_outcome text;
  v_replayed_response_id text;
  v_replayed_action text;
  v_replayed_at timestamptz;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_appointment_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('CONFIRM','RESCHEDULE_REQUEST')
     OR (p_note IS NOT NULL AND length(p_note)>1000)
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_APPOINTMENT_RESPOND'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_appointment_id),
    sales_security.canonical_field_v2(p_action),
    sales_security.canonical_field_v2(p_note)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_APPOINTMENT_RESPOND',
    p_project_id,p_appointment_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'project.read',p_project_id
    ) OR NOT sales_security.actor_has_permission_v2(
      v_actor,'survey.appointment.respond',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::timestamptz,false;
      RETURN;
    END IF;
    IF v_claim.receipt_type IS DISTINCT FROM
         'SURVEY_APPOINTMENT_RESPOND'
       OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      SELECT * INTO v_response
      FROM public."survey_appointment_response" r
      WHERE r.id=v_claim.receipt_id
        AND r."projectId"=p_project_id
        AND r."appointmentId"=p_appointment_id
        AND r."customerUserId"=v_actor
        AND r.action::text=p_action
        AND r.note IS NOT DISTINCT FROM p_note;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
          NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_response.id,v_response."appointmentId",
        v_response.action::text,v_response."createdAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'APPOINTMENT_EXPIRED',
      'APPOINTMENT_ALREADY_RESPONDED',
      'APPOINTMENT_STALE',
      'APPOINTMENT_CONTEXT_STALE',
      'NOT_FOUND'
    ) AND v_claim.response_payload->>'projectId'=p_project_id
      AND v_claim.response_payload->>'appointmentId'=p_appointment_id THEN
      v_replayed_response_id:=v_claim.response_payload->>'responseId';
      v_replayed_action:=v_claim.response_payload->>'action';
      IF v_replayed_action NOT IN ('CONFIRM','RESCHEDULE_REQUEST') THEN
        v_replayed_action:=NULL;
      END IF;
      BEGIN
        v_replayed_at:=
          nullif(v_claim.response_payload->>'respondedAt','')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
        v_replayed_at:=NULL;
      END;
      RETURN QUERY SELECT v_replayed_outcome,v_replayed_response_id,
        p_appointment_id,v_replayed_action,v_replayed_at,true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'project.read',p_project_id
  ) OR NOT sales_security.actor_has_permission_v2(
    v_actor,'survey.appointment.respond',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_appointment FROM public."survey_appointment" a
  WHERE a.id=p_appointment_id AND a."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" h
  WHERE h.id=v_appointment."handoffId"
    AND h."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_CONTEXT_STALE','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF NOT FOUND
     OR v_handoff.status='CLOSED'
     OR v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_CONTEXT_STALE','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_CONTEXT_STALE',NULL::text,NULL::text,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT a.id INTO v_latest_id
  FROM public."survey_appointment" a
  WHERE a."projectId"=v_appointment."projectId"
    AND a."handoffId"=v_appointment."handoffId"
  ORDER BY a."createdAt" DESC,a.id DESC LIMIT 1;
  IF v_latest_id IS DISTINCT FROM p_appointment_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_STALE','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_response FROM public."survey_appointment_response" r
  WHERE r."appointmentId"=p_appointment_id;
  IF FOUND THEN
    IF v_response.action::text=p_action
       AND v_response.note IS NOT DISTINCT FROM p_note THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SURVEY_APPOINTMENT_RESPOND',v_response.id,
        jsonb_build_object('outcome','OK','responseId',v_response.id,
          'projectId',p_project_id,'appointmentId',p_appointment_id,
          'action',p_action,
          'respondedAt',v_response."createdAt",'replayed',true));
      RETURN QUERY SELECT 'OK',v_response.id,p_appointment_id,
        v_response.action::text,v_response."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      v_response.id,
      jsonb_build_object(
        'outcome','APPOINTMENT_ALREADY_RESPONDED',
        'responseId',v_response.id,
        'projectId',p_project_id,
        'appointmentId',p_appointment_id,
        'action',v_response.action::text,
        'respondedAt',v_response."createdAt",
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'APPOINTMENT_ALREADY_RESPONDED',v_response.id,
      p_appointment_id,v_response.action::text,v_response."createdAt",false;
    RETURN;
  END IF;
  IF v_appointment."proposedAt"<=clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_RESPOND',
      p_appointment_id,
      jsonb_build_object(
        'outcome','APPOINTMENT_EXPIRED','projectId',p_project_id,
        'appointmentId',p_appointment_id,'replayed',false)
    );
    RETURN QUERY SELECT 'APPOINTMENT_EXPIRED',NULL::text,NULL::text,NULL::text,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  v_payload:=jsonb_build_object(
    'operation','SURVEY_APPOINTMENT_RESPOND',
    'projectId',p_project_id,
    'appointmentId',p_appointment_id,
    'action',p_action,
    'note',p_note);
  INSERT INTO public."survey_appointment_response" (
    id,"appointmentId","projectId","customerUserId",action,note,
    "requestKey","operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_id,p_appointment_id,p_project_id,v_actor,p_action::public."SurveyAppointmentAction",
    p_note,v_request,'SURVEY_APPOINTMENT_RESPOND',2,v_payload,clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_APPOINTMENT_RESPOND',
    'SurveyAppointment',p_appointment_id,v_request,v_digest,NULL,
    jsonb_build_object('responseId',v_id,'action',p_action,
      'note',p_note,'dataClassification','DEMO_MOCK'),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_APPOINTMENT_RESPOND',v_id,
    jsonb_build_object('outcome','OK','responseId',v_id,
      'projectId',p_project_id,'appointmentId',p_appointment_id,
      'action',p_action,
      'respondedAt',(SELECT r."createdAt" FROM public."survey_appointment_response" r WHERE r.id=v_id),
      'replayed',false));
  RETURN QUERY SELECT 'OK',v_id,p_appointment_id,p_action,
    (SELECT r."createdAt" FROM public."survey_appointment_response" r WHERE r.id=v_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_survey_appointments_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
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
  v_payload jsonb;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_cutoff timestamptz;
BEGIN
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_APPOINTMENT_LIST'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id));
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_payload_canonical IS NULL
     OR v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_APPOINTMENT_LIST',
    p_project_id,p_handoff_id,p_payload_canonical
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
  FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_LIST',
      p_handoff_id,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;
  v_cutoff:=clock_timestamp();
  IF NOT (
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
      v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_LIST',
      p_handoff_id,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT jsonb_build_object(
    'appointments',
    coalesce((
      SELECT jsonb_agg(item ORDER BY created_at DESC,id DESC)
      FROM (
        SELECT a.id,a."createdAt" AS created_at,
          jsonb_build_object(
            'id',a.id,
            'proposedAt',a."proposedAt",
            'createdAt',a."createdAt",
            'status',CASE
              WHEN r.action='CONFIRM' THEN 'CONFIRMED'
              WHEN r.action='RESCHEDULE_REQUEST' THEN 'RESCHEDULE_REQUESTED'
              WHEN a."proposedAt"<=v_cutoff THEN 'EXPIRED'
              ELSE 'PROPOSED' END,
            'responseAction',r.action::text,
            'note',r.note,
            'respondedAt',r."createdAt"
          ) AS item
        FROM public."survey_appointment" a
        LEFT JOIN public."survey_appointment_response" r
          ON r."appointmentId"=a.id
        WHERE a."projectId"=p_project_id
          AND a."handoffId"=p_handoff_id
      ) AS appointment_rows
    ),'[]'::jsonb)
  ) INTO v_payload
  ;
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_APPOINTMENT_LIST',NULL,
    jsonb_build_object('outcome','OK','recordCount',
      jsonb_array_length(v_payload->'appointments')));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_propose_survey_appointment_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_customer_respond_survey_appointment_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_survey_appointments_v1(
  jsonb,bytea,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."survey_appointment",
  public."survey_appointment_response"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT,INSERT ON public."survey_appointment",
  public."survey_appointment_response"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_propose_survey_appointment_v1(jsonb,bytea,text,text,text,text),
  sales_command.app_customer_respond_survey_appointment_v1(jsonb,bytea,text,text,text,text,text),
  sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text)
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_propose_survey_appointment_v1(jsonb,bytea,text,text,text,text),
  sales_command.app_customer_respond_survey_appointment_v1(jsonb,bytea,text,text,text,text,text),
  sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text)
TO "elevator_web_runtime_v2";

COMMIT;
