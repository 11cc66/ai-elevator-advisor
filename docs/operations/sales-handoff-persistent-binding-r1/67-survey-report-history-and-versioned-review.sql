BEGIN;

CREATE OR REPLACE FUNCTION sales_command.app_survey_field_report_review_v2(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_report_id text,
  p_expected_report_version integer,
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
     OR p_expected_report_version IS NULL OR p_expected_report_version < 1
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
    sales_security.canonical_field_v2(p_expected_report_version::text),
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
    IF v_claim.response_payload->>'outcome' = 'OK' THEN
      RETURN QUERY SELECT 'OK', p_report_id,
        v_claim.response_payload->>'decision',
        v_claim.response_payload->>'status',
        (v_claim.response_payload->>'reportVersion')::integer, true;
    ELSE
      RETURN QUERY SELECT coalesce(v_claim.response_payload->>'outcome','FORBIDDEN'),
        NULL::text,NULL::text,NULL::text,NULL::integer,true;
    END IF;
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
  IF v_report.version <> p_expected_report_version THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_FIELD_REPORT_REVIEW',p_report_id,
      jsonb_build_object('outcome','REPORT_VERSION_STALE','projectId',p_project_id,
                         'reportId',p_report_id,'reportVersion',v_report.version)
    );
    RETURN QUERY SELECT 'REPORT_VERSION_STALE',v_report.id,NULL::text,
      v_report.status::text,v_report.version,false;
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
    RETURN QUERY SELECT 'NOT_SUBMITTED',v_report.id,v_report.status::text,
      v_report.status::text,v_report.version,false;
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

ALTER FUNCTION sales_command.app_survey_field_report_review_v2(jsonb,bytea,text,text,integer,text,text,text)
  OWNER TO "elevator_sales_definer";
REVOKE ALL ON FUNCTION sales_command.app_survey_field_report_review_v2(jsonb,bytea,text,text,integer,text,text,text)
  FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2","elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION sales_command.app_survey_field_report_review_v2(jsonb,bytea,text,text,integer,text,text,text)
  TO "elevator_web_runtime_v2";
REVOKE ALL ON FUNCTION sales_command.app_survey_field_report_review_v1(jsonb,bytea,text,text,text,text,text)
  FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2","elevator_maintenance_runtime_v2";

REVOKE ALL ON public.survey_field_report_snapshot FROM PUBLIC,"elevator_web_runtime_v2",
  "elevator_worker_runtime_v2","elevator_maintenance_runtime_v2","elevator_sales_definer";
GRANT SELECT ON public.survey_field_report_snapshot TO "elevator_web_runtime_v2";
GRANT INSERT ON public.survey_field_report_snapshot TO "elevator_sales_definer";

COMMIT;
