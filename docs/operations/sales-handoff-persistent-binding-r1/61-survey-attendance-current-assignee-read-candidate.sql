-- Apply after SQL 60. Keeps the existing survey attendance read signature and
-- ACL while authorizing the current handoff owner after reassignment.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL
     OR to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL THEN
    RAISE EXCEPTION
      'survey attendance read function or roles are missing'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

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
  v_authorized boolean;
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
  v_authorized := FALSE;
  IF FOUND THEN
    v_authorized := (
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
    );
  END IF;
  IF v_authorized IS NOT TRUE THEN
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

ALTER FUNCTION sales_command.app_get_survey_attendance_v1(
  jsonb,bytea,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_get_survey_attendance_v1(
    jsonb,bytea,text,text,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_get_survey_attendance_v1(
    jsonb,bytea,text,text,text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
DECLARE
  v_function_oid regprocedure;
  v_definition text;
  v_normalized text;
BEGIN
  v_function_oid := to_regprocedure(
    'sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text)'
  );
  IF v_function_oid IS NULL THEN
    RAISE EXCEPTION
      'survey attendance read function is missing'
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
      'survey attendance read function owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       v_function_oid,
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute survey attendance read function'
      USING ERRCODE = '42501';
  END IF;
  SELECT pg_get_functiondef(v_function_oid)
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('v_authorized boolean;' IN v_normalized) = 0
     OR position('v_authorized IS NOT TRUE' IN v_normalized) = 0
     OR position('v_handoff."assignedToId"=v_actor' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'survey attendance read function does not fail closed on non-TRUE authorization'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
