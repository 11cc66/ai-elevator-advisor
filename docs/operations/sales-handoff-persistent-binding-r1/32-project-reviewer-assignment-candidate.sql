-- Project-scoped quote and survey reviewer assignment.
-- This does not grant a global reviewer role or any direct user_role DML to Web.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_definition text;
BEGIN
  IF to_regclass('public."user_role"') IS NULL
     OR to_regclass('public."role"') IS NULL
     OR to_regclass('public."role_permission"') IS NULL THEN
    RAISE EXCEPTION 'project reviewer role prerequisites are missing'
      USING ERRCODE='42P01';
  END IF;
  IF to_regprocedure(
       'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.finalize_sales_actor_claim_v3(bytea,text,text,text,jsonb)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.append_r2_audit_event_v3(bytea,text,text,text,text,text,text,text,jsonb,jsonb,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'V6 claim or audit contract is missing'
      USING ERRCODE='42883';
  END IF;
  IF to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL THEN
    RAISE EXCEPTION 'required runtime or sales definer role is missing'
      USING ERRCODE='42704';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='QUOTE_REVIEWER' AND rp."permissionCode"='project.read'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='QUOTE_REVIEWER' AND rp."permissionCode"='quote.review'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SURVEY_REVIEWER' AND rp."permissionCode"='project.read'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SURVEY_REVIEWER' AND rp."permissionCode"='survey.review'
  ) THEN
    RAISE EXCEPTION 'reviewer role permissions are incomplete'
      USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public."role" AS r
    JOIN public."role_permission" AS rp ON rp."roleId"=r.id
    WHERE r.code='SYSTEM_ADMIN'
      AND rp."permissionCode" IN ('quote.review','survey.review')
  ) THEN
    RAISE EXCEPTION 'SYSTEM_ADMIN must not receive reviewer-only permissions'
      USING ERRCODE='23514';
  END IF;
  IF has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','INSERT'
     ) OR has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','UPDATE'
     ) OR has_table_privilege(
       'elevator_web_runtime_v2','public."user_role"','DELETE'
     ) THEN
    RAISE EXCEPTION 'Web must not have direct user_role write privilege'
      USING ERRCODE='42501';
  END IF;
  IF position(
       'SURVEY_DOCUMENT_REVIEW_DECIDE'
       IN pg_get_constraintdef((
         SELECT oid FROM pg_constraint
         WHERE conname='actor_claim_consumption_operation_check'
       ))
     )=0 THEN
    RAISE EXCEPTION 'survey document review command contract is not installed'
      USING ERRCODE='23514';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
  )) INTO v_definition;
  IF position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('INSERT INTO sales_security.actor_claim_consumption'
       IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)
        > position(
          'INSERT INTO sales_security.actor_claim_consumption'
          IN v_definition
        ) THEN
    RAISE EXCEPTION 'shared claim consumer lock order is not installed'
      USING ERRCODE='23514';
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
      'CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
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
      'SURVEY_DOCUMENT_REVIEW_SUBMIT','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'PROJECT_REVIEWER_ASSIGN','PROJECT_REVIEWER_REVOKE'
    )
  );

GRANT SELECT, INSERT, DELETE ON public."user_role"
TO "elevator_sales_definer";
REVOKE UPDATE ON public."user_role"
FROM "elevator_sales_definer";

CREATE OR REPLACE FUNCTION sales_command.app_assign_project_reviewer_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_reviewer_role text,
  p_user_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  assignment_id text,
  project_id text,
  reviewer_role text,
  user_id text,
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
  v_canonical text;
  v_role_id text;
  v_assignment_id text;
  v_existing_id text;
  v_inserted text;
  v_replayed_outcome text;
  v_replayed_assignment_id text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_reviewer_role IS NULL
     OR p_user_id IS NULL OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('PROJECT_REVIEWER_ASSIGN'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_reviewer_role),
    sales_security.canonical_field_v2(p_user_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'PROJECT_REVIEWER_ASSIGN',
    p_project_id,p_user_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'project.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,false;
      RETURN;
    END IF;
    IF v_claim.receipt_type IS DISTINCT FROM 'PROJECT_REVIEWER_ASSIGN'
       OR v_claim.response_payload IS NULL
       OR v_claim.response_payload->>'projectId' IS DISTINCT FROM p_project_id
       OR v_claim.response_payload->>'reviewerRole' IS DISTINCT FROM p_reviewer_role
       OR v_claim.response_payload->>'userId' IS DISTINCT FROM p_user_id THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      v_replayed_assignment_id:=
        nullif(v_claim.response_payload->>'assignmentId','');
      IF v_replayed_assignment_id IS NULL
         OR v_claim.receipt_id IS DISTINCT FROM v_replayed_assignment_id THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::text,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_replayed_assignment_id,
        p_project_id,p_reviewer_role,p_user_id,true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'FORBIDDEN','NOT_FOUND','INVALID_REVIEWER_ROLE','INVALID_REVIEWER_USER'
    ) THEN
      IF nullif(v_claim.response_payload->>'assignmentId','') IS NOT NULL
         OR v_claim.receipt_id IS NOT NULL THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::text,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT v_replayed_outcome,NULL::text,NULL::text,
        NULL::text,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'project.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_ASSIGN',NULL,
      jsonb_build_object(
        'outcome','FORBIDDEN','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'replayed',false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  PERFORM 1 FROM public."project"
  WHERE id=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_ASSIGN',NULL,
      jsonb_build_object(
        'outcome','NOT_FOUND','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'replayed',false
      )
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT r.id INTO v_role_id
  FROM public."role" AS r
  WHERE r.code=p_reviewer_role
    AND EXISTS (
      SELECT 1 FROM public."role_permission" AS rp
      WHERE rp."roleId"=r.id AND rp."permissionCode"='project.read'
    )
    AND EXISTS (
      SELECT 1 FROM public."role_permission" AS rp
      WHERE rp."roleId"=r.id
        AND rp."permissionCode"=CASE p_reviewer_role
          WHEN 'QUOTE_REVIEWER' THEN 'quote.review'
          WHEN 'SURVEY_REVIEWER' THEN 'survey.review'
          ELSE NULL
        END
    );
  IF v_role_id IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_ASSIGN',NULL,
      jsonb_build_object(
        'outcome','INVALID_REVIEWER_ROLE','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'replayed',false
      )
    );
    RETURN QUERY SELECT 'INVALID_REVIEWER_ROLE',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."user" AS u
    WHERE u.id=p_user_id AND u."emailVerified"=true
      AND EXISTS (
        SELECT 1 FROM public."account" AS a
        WHERE a."userId"=u.id AND a."providerId"='credential'
      )
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_ASSIGN',NULL,
      jsonb_build_object(
        'outcome','INVALID_REVIEWER_USER','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'replayed',false
      )
    );
    RETURN QUERY SELECT 'INVALID_REVIEWER_USER',NULL::text,NULL::text,
      NULL::text,NULL::text,false;
    RETURN;
  END IF;
  SELECT ur.id INTO v_existing_id
  FROM public."user_role" AS ur
  WHERE ur.scope='PROJECT' AND ur."projectId"=p_project_id
    AND ur."roleId"=v_role_id AND ur."userId"=p_user_id;
  IF v_existing_id IS NOT NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','PROJECT_REVIEWER_ASSIGN',
      v_existing_id,
      jsonb_build_object(
        'outcome','OK','assignmentId',v_existing_id,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'replayed',true
      )
    );
    RETURN QUERY SELECT 'OK',v_existing_id,p_project_id,
      p_reviewer_role,p_user_id,true;
    RETURN;
  END IF;
  INSERT INTO public."user_role" AS ur (
    id,"userId","roleId",scope,"projectId","createdAt"
  ) VALUES (
    pg_catalog.gen_random_uuid()::text,p_user_id,v_role_id,
    'PROJECT',p_project_id,clock_timestamp()
  )
  ON CONFLICT DO NOTHING
  RETURNING ur.id INTO v_inserted;
  IF v_inserted IS NULL THEN
    SELECT ur.id INTO v_inserted
    FROM public."user_role" AS ur
    WHERE ur.scope='PROJECT' AND ur."projectId"=p_project_id
      AND ur."roleId"=v_role_id AND ur."userId"=p_user_id
    LIMIT 1;
  END IF;
  IF v_inserted IS NULL THEN
    RAISE EXCEPTION 'project reviewer assignment insert lost conflict'
      USING ERRCODE='40001';
  END IF;
  v_assignment_id:=v_inserted;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'PROJECT_REVIEWER_ASSIGN',
    'UserRole',v_assignment_id,p_claim->>'requestId',
    lower(coalesce(p_claim->>'payloadDigest','')),
    NULL,
    jsonb_build_object(
      'assignmentId',v_assignment_id,'projectId',p_project_id,
      'reviewerRole',p_reviewer_role,'userId',p_user_id,
      'scope','PROJECT'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','PROJECT_REVIEWER_ASSIGN',
    v_assignment_id,
    jsonb_build_object(
      'outcome','OK','assignmentId',v_assignment_id,
      'projectId',p_project_id,'reviewerRole',p_reviewer_role,
      'userId',p_user_id,'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_assignment_id,p_project_id,
    p_reviewer_role,p_user_id,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_revoke_project_reviewer_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_reviewer_role text,
  p_user_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  assignment_id text,
  project_id text,
  reviewer_role text,
  user_id text,
  revoked boolean,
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
  v_canonical text;
  v_role_id text;
  v_assignment_id text;
  v_deleted integer;
  v_replayed_outcome text;
  v_replayed_assignment_id text;
  v_replayed_revoked boolean;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_reviewer_role IS NULL
     OR p_user_id IS NULL OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('PROJECT_REVIEWER_REVOKE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_reviewer_role),
    sales_security.canonical_field_v2(p_user_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'PROJECT_REVIEWER_REVOKE',
    p_project_id,p_user_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'project.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,false,false;
      RETURN;
    END IF;
    IF v_claim.receipt_type IS DISTINCT FROM 'PROJECT_REVIEWER_REVOKE'
       OR v_claim.response_payload IS NULL
       OR v_claim.response_payload->>'projectId' IS DISTINCT FROM p_project_id
       OR v_claim.response_payload->>'reviewerRole' IS DISTINCT FROM p_reviewer_role
       OR v_claim.response_payload->>'userId' IS DISTINCT FROM p_user_id
       OR jsonb_typeof(v_claim.response_payload->'revoked')
          IS DISTINCT FROM 'boolean' THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,false,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      v_replayed_assignment_id:=
        nullif(v_claim.response_payload->>'assignmentId','');
      v_replayed_revoked:=
        (v_claim.response_payload->>'revoked')::boolean;
      IF (
        v_replayed_revoked
        AND (
          v_replayed_assignment_id IS NULL
          OR v_claim.receipt_id IS DISTINCT FROM v_replayed_assignment_id
        )
      ) OR (
        NOT v_replayed_revoked
        AND (
          v_replayed_assignment_id IS NOT NULL
          OR v_claim.receipt_id IS NOT NULL
        )
      ) THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::text,false,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_replayed_assignment_id,
        p_project_id,p_reviewer_role,p_user_id,v_replayed_revoked,true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'FORBIDDEN','NOT_FOUND','INVALID_REVIEWER_ROLE'
    ) THEN
      IF v_replayed_revoked
         OR nullif(v_claim.response_payload->>'assignmentId','') IS NOT NULL
         OR v_claim.receipt_id IS NOT NULL THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::text,false,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT v_replayed_outcome,NULL::text,NULL::text,
        NULL::text,NULL::text,false,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'project.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_REVOKE',NULL,
      jsonb_build_object(
        'outcome','FORBIDDEN','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'revoked',false,'replayed',false
      )
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  PERFORM 1 FROM public."project"
  WHERE id=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_REVOKE',NULL,
      jsonb_build_object(
        'outcome','NOT_FOUND','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'revoked',false,'replayed',false
      )
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  SELECT r.id INTO v_role_id
  FROM public."role" AS r
  WHERE r.code IN ('QUOTE_REVIEWER','SURVEY_REVIEWER')
    AND r.code=p_reviewer_role;
  IF v_role_id IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','PROJECT_REVIEWER_REVOKE',NULL,
      jsonb_build_object(
        'outcome','INVALID_REVIEWER_ROLE','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'revoked',false,'replayed',false
      )
    );
    RETURN QUERY SELECT 'INVALID_REVIEWER_ROLE',NULL::text,NULL::text,
      NULL::text,NULL::text,false,false;
    RETURN;
  END IF;
  SELECT ur.id INTO v_assignment_id
  FROM public."user_role" AS ur
  WHERE ur.scope='PROJECT' AND ur."projectId"=p_project_id
    AND ur."roleId"=v_role_id AND ur."userId"=p_user_id;
  IF v_assignment_id IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','PROJECT_REVIEWER_REVOKE',NULL,
      jsonb_build_object(
        'outcome','OK','assignmentId',NULL,
        'projectId',p_project_id,'reviewerRole',p_reviewer_role,
        'userId',p_user_id,'revoked',false,'replayed',true
      )
    );
    RETURN QUERY SELECT 'OK',NULL::text,p_project_id,
      p_reviewer_role,p_user_id,false,true;
    RETURN;
  END IF;
  DELETE FROM public."user_role"
  WHERE id=v_assignment_id
    AND scope='PROJECT'
    AND "projectId"=p_project_id
    AND "roleId"=v_role_id
    AND "userId"=p_user_id;
  GET DIAGNOSTICS v_deleted=ROW_COUNT;
  IF v_deleted<>1 THEN
    RAISE EXCEPTION 'project reviewer revocation lost lock'
      USING ERRCODE='40001';
  END IF;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'PROJECT_REVIEWER_REVOKE',
    'UserRole',v_assignment_id,p_claim->>'requestId',
    lower(coalesce(p_claim->>'payloadDigest','')),
    jsonb_build_object(
      'assignmentId',v_assignment_id,'projectId',p_project_id,
      'reviewerRole',p_reviewer_role,'userId',p_user_id,
      'scope','PROJECT'
    ),
    NULL,
    'project reviewer role revoked'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','PROJECT_REVIEWER_REVOKE',
    v_assignment_id,
    jsonb_build_object(
      'outcome','OK','assignmentId',v_assignment_id,
      'projectId',p_project_id,'reviewerRole',p_reviewer_role,
      'userId',p_user_id,'revoked',true,'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_assignment_id,p_project_id,
    p_reviewer_role,p_user_id,true,false;
END;
$fn$;

ALTER FUNCTION sales_command.app_assign_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_revoke_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION sales_command.app_assign_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) FROM PUBLIC, "elevator_worker_runtime_v2", "elevator_maintenance_runtime_v2",
  "elevator_migration";
REVOKE ALL ON FUNCTION sales_command.app_revoke_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) FROM PUBLIC, "elevator_worker_runtime_v2", "elevator_maintenance_runtime_v2",
  "elevator_migration";

GRANT EXECUTE ON FUNCTION sales_command.app_assign_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) TO "elevator_web_runtime_v2";
GRANT EXECUTE ON FUNCTION sales_command.app_revoke_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
) TO "elevator_web_runtime_v2";

COMMIT;
