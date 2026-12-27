BEGIN;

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
    IF v_claim.response_payload->>'outcome' = 'OK' THEN
      RETURN QUERY SELECT 'OK',v_claim.response_payload->>'reportId',
        (v_claim.response_payload->>'version')::integer,
        v_claim.response_payload->>'status',
        (v_claim.response_payload->>'submittedAt')::timestamptz,true;
    ELSE
      RETURN QUERY SELECT coalesce(v_claim.response_payload->>'outcome','FORBIDDEN'),
        NULL::text,NULL::integer,NULL::text,NULL::timestamptz,true;
    END IF;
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
      v_report.status::text,v_report."submittedAt",false;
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
      v_report.status::text,v_report."submittedAt",false;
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


COMMIT;
