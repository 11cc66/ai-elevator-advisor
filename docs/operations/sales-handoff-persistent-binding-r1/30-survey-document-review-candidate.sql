-- Survey document completeness review candidate.
-- This stage records document completeness only, not engineering conclusions
-- or quotation approval.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
  v_definition text;
BEGIN
  IF to_regclass('public.survey_attendance_record') IS NULL
     OR to_regclass('public.survey_attendance_checklist_item') IS NULL
     OR to_regclass('public.survey_document_submission') IS NULL
     OR to_regclass('public.survey_document_review') IS NULL THEN
    RAISE EXCEPTION 'survey document review migration or prerequisite table is missing'
      USING ERRCODE='42P01';
  END IF;
  IF to_regtype('public."SurveyDocumentReviewStatus"') IS NULL
     OR to_regtype('public."SurveyDocumentReviewDecision"') IS NULL THEN
    RAISE EXCEPTION 'survey document review enum is missing'
      USING ERRCODE='42704';
  END IF;
  IF to_regrole('elevator_web_runtime_v2') IS NULL
     OR to_regrole('elevator_worker_runtime_v2') IS NULL
     OR to_regrole('elevator_maintenance_runtime_v2') IS NULL
     OR to_regrole('elevator_sales_definer') IS NULL THEN
    RAISE EXCEPTION 'required v2 runtime or sales definer role is missing'
      USING ERRCODE='42704';
  END IF;
  IF to_regprocedure(
       'sales_command.app_resolve_current_completed_selection_v2(text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.consume_sales_actor_claim_v3(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_security.finalize_sales_actor_claim_v3(bytea,text,text,text,jsonb)'
     ) IS NULL THEN
    RAISE EXCEPTION 'reviewed V6 command or claim contract is missing'
      USING ERRCODE='42883';
  END IF;
  IF to_regprocedure(
       'sales_command.app_get_survey_attendance_checklist_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_survey_attendance_checklist_v1(jsonb,bytea,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'survey checklist prerequisite command is missing or not executable'
      USING ERRCODE='42501';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_add_survey_checklist_item_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('CHECKLIST_FROZEN' IN v_definition)=0
     OR position('survey_document_submission' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('FOR UPDATE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist add freeze guard must be installed before SQL 30'
      USING ERRCODE='23514';
  END IF;
  SELECT pg_get_functiondef(to_regprocedure(
    'sales_command.app_sales_mark_survey_checklist_received_v1(jsonb,bytea,text,text,text,text,text)'
  )) INTO v_definition;
  IF position('CHECKLIST_FROZEN' IN v_definition)=0
     OR position('survey_document_submission' IN v_definition)=0
     OR position('pg_advisory_xact_lock' IN v_definition)=0
     OR position('FOR UPDATE' IN v_definition)=0 THEN
    RAISE EXCEPTION 'survey checklist receive freeze guard must be installed before SQL 30'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.permission
    WHERE code='survey.review'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.role
    WHERE code='SURVEY_REVIEWER'
  ) THEN
    RAISE EXCEPTION 'survey.review permission seed must run before this SQL'
      USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.role_permission rp
    JOIN public.role r ON r.id=rp."roleId"
    WHERE r.code='SYSTEM_ADMIN' AND rp."permissionCode"='survey.review'
  ) THEN
    RAISE EXCEPTION 'SYSTEM_ADMIN must not receive customer or reviewer-only survey.review'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_document_submission_guard'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='survey_document_review_guard'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'survey document review append-only trigger is missing'
      USING ERRCODE='23514';
  END IF;
  FOREACH v_signature IN ARRAY ARRAY[
    'public.survey_document_submission',
    'public.survey_document_review'
  ] LOOP
    IF has_table_privilege('elevator_web_runtime_v2',v_signature,'SELECT')
       OR has_table_privilege('elevator_web_runtime_v2',v_signature,'INSERT')
       OR has_table_privilege('elevator_web_runtime_v2',v_signature,'UPDATE')
       OR has_table_privilege('elevator_web_runtime_v2',v_signature,'DELETE')
       OR has_table_privilege('elevator_worker_runtime_v2',v_signature,'SELECT')
       OR has_table_privilege('elevator_maintenance_runtime_v2',v_signature,'SELECT') THEN
      RAISE EXCEPTION 'runtime role has direct survey document review table privilege: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;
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

ALTER TABLE sales_security.actor_claim_consumption
  DROP CONSTRAINT actor_claim_consumption_scope_check;
ALTER TABLE sales_security.actor_claim_consumption
  ADD CONSTRAINT actor_claim_consumption_scope_check
  CHECK (
    (
      operation IN (
        'SALES_LIST',
        'QUOTE_REVIEW_LIST',
        'SALES_QUOTE_RESPONSE_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST'
      )
      AND project_id IS NULL
      AND object_id = operation
    )
    OR
    (
      operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
      AND project_id IS NULL
      AND object_id = 'GLOBAL'
    )
    OR
    (
      operation = 'PROJECT_CREATE'
      AND project_id IS NULL
      AND object_id = 'PROJECT_CREATE'
    )
    OR
    (
      operation = 'SALES_QUALIFY'
      AND project_id IS NULL
      AND object_id = 'SALES_QUALIFY'
    )
    OR
    (
      operation NOT IN (
        'SALES_LIST',
        'QUOTE_REVIEW_LIST',
        'SALES_QUOTE_RESPONSE_LIST',
        'SURVEY_DOCUMENT_REVIEW_LIST',
        'DOMAIN_AUDIT_APPEND_GLOBAL',
        'PROJECT_CREATE',
        'SALES_QUALIFY'
      )
      AND project_id IS NOT NULL
      AND object_id IS NOT NULL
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

CREATE OR REPLACE FUNCTION sales_security.consume_sales_actor_claim_v3(
  p_claim jsonb,
  p_signature bytea,
  p_expected_operation text,
  p_expected_project_id text,
  p_expected_object_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  claim_hash bytea,
  actor_user_id text,
  request_id text,
  receipt_type text,
  receipt_id text,
  response_payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_key_id text := p_claim->>'keyId';
  v_actor text := p_claim->>'actorUserId';
  v_operation text := p_claim->>'operation';
  v_project text := nullif(p_claim->>'projectId', '');
  v_object text := nullif(p_claim->>'objectId', '');
  v_request text := p_claim->>'requestId';
  v_nonce text := p_claim->>'nonce';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_issued bigint;
  v_expires bigint;
  v_basis text;
  v_hash bytea;
  v_inserted bytea;
  v_existing sales_security.actor_claim_consumption%ROWTYPE;
  v_actor_check text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_expected_operation IS NULL OR p_payload_canonical IS NULL
     OR octet_length(p_payload_canonical) > 262144
     OR v_project IS DISTINCT FROM p_expected_project_id
     OR v_object IS DISTINCT FROM p_expected_object_id THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_key_id IS NULL OR v_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     OR v_operation IS DISTINCT FROM p_expected_operation
     OR (p_expected_operation IN (
          'SALES_LIST',
          'QUOTE_REVIEW_LIST',
          'SALES_QUOTE_RESPONSE_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST'
        )
       AND (
         v_project IS NOT NULL
         OR v_object IS DISTINCT FROM p_expected_operation
       ))
     OR (p_expected_operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'GLOBAL'))
     OR (p_expected_operation = 'PROJECT_CREATE'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'PROJECT_CREATE'))
     OR (p_expected_operation = 'SALES_QUALIFY'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_QUALIFY'))
     OR (p_expected_operation NOT IN (
          'SALES_LIST',
          'QUOTE_REVIEW_LIST',
          'SALES_QUOTE_RESPONSE_LIST',
          'SURVEY_DOCUMENT_REVIEW_LIST',
          'DOMAIN_AUDIT_APPEND_GLOBAL',
          'PROJECT_CREATE',
          'SALES_QUALIFY'
        )
       AND (v_project IS NULL OR v_project !~ '^[A-Za-z0-9_-]{1,128}$'
         OR v_object IS NULL OR v_object !~ '^[A-Za-z0-9_-]{1,128}$')) THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  v_actor_check := sales_security.assert_sales_actor_v2(
    p_claim, p_signature, p_expected_operation, p_payload_canonical
  );
  IF v_actor_check IS DISTINCT FROM 'OK' THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_actor IS NULL OR v_request IS NULL OR v_nonce IS NULL
     OR v_digest !~ '^[0-9a-f]{64}$'
     OR p_claim->>'issuedAtEpoch' IS NULL
     OR p_claim->>'expiresAtEpoch' IS NULL THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  BEGIN
    v_issued := (p_claim->>'issuedAtEpoch')::bigint;
    v_expires := (p_claim->>'expiresAtEpoch')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END;

  IF v_project IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'sales-handoff-project:' || v_project,701337
      )
    );
  END IF;

  v_basis := concat_ws('|',
    sales_security.canonical_field_v2('claim-consume-v2'),
    sales_security.canonical_field_v2(v_key_id),
    sales_security.canonical_field_v2(v_actor),
    sales_security.canonical_field_v2(p_claim->>'authSessionId'),
    sales_security.canonical_field_v2(v_request),
    sales_security.canonical_field_v2(v_operation),
    sales_security.canonical_field_v2(v_project),
    sales_security.canonical_field_v2(v_object),
    sales_security.canonical_field_v2(v_issued::text),
    sales_security.canonical_field_v2(v_expires::text),
    sales_security.canonical_field_v2(v_nonce),
    sales_security.canonical_field_v2(v_digest)
  );
  v_hash := sales_security.digest(convert_to(v_basis,'UTF8'),'sha256');
  INSERT INTO sales_security.actor_claim_consumption AS c (
    claim_hash,key_id,actor_user_id,auth_session_id,operation,project_id,
    object_id,request_id,nonce,payload_digest,issued_at,expires_at
  ) VALUES (
    v_hash,v_key_id,v_actor,p_claim->>'authSessionId',v_operation,v_project,
    v_object,v_request,v_nonce,v_digest,to_timestamp(v_issued),
    to_timestamp(v_expires)
  ) ON CONFLICT DO NOTHING RETURNING c.claim_hash INTO v_inserted;
  IF v_inserted IS NOT NULL THEN
    RETURN QUERY SELECT 'CONSUMED',v_hash,v_actor,v_request,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing
  FROM sales_security.actor_claim_consumption AS c
  WHERE c.claim_hash = v_hash;
  IF FOUND THEN
    IF v_existing.state = 'PENDING'
       AND v_existing.transaction_id = pg_current_xact_id() THEN
      RETURN QUERY SELECT 'CLAIM_ALREADY_IN_TRANSACTION',
        v_hash,v_existing.actor_user_id,v_existing.request_id::text,
        NULL::text,NULL::text,NULL::jsonb;
      RETURN;
    END IF;
    IF v_existing.state IN ('COMPLETED','REJECTED')
       AND v_existing.actor_user_id = v_actor
       AND v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest THEN
      RETURN QUERY SELECT 'REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'CLAIM_CONFLICT',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.request_id = v_request;
  IF FOUND THEN
    IF v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest
       AND v_existing.state IN ('COMPLETED','REJECTED') THEN
      RETURN QUERY SELECT 'REQUEST_REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'REQUEST_ID_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.nonce = v_nonce;
  IF FOUND THEN
    RETURN QUERY SELECT 'NONCE_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.transaction_id = pg_current_xact_id();
  IF FOUND THEN
    RETURN QUERY SELECT 'TRANSACTION_ALREADY_CONSUMED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  RAISE EXCEPTION 'claim consumption unique conflict without matching row'
    USING ERRCODE = '23505';
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_submit_survey_document_review_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_attendance_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  submission_id text,
  version integer,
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
  v_project public."project"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_attendance public."survey_attendance_record"%ROWTYPE;
  v_resolution record;
  v_latest public."survey_document_submission"%ROWTYPE;
  v_submission public."survey_document_submission"%ROWTYPE;
  v_snapshot jsonb;
  v_snapshot_digest text;
  v_item_count integer;
  v_pending_count integer;
  v_version integer;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_replayed_outcome text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_attendance_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_attendance_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_DOCUMENT_REVIEW_SUBMIT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_attendance_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sales-handoff-project:' || p_project_id,701337)
  );

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_DOCUMENT_REVIEW_SUBMIT',
    p_project_id,p_attendance_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id"=p_handoff_id AND h."projectId"=p_project_id;
    SELECT * INTO v_attendance
    FROM public."survey_attendance_record" AS a
    WHERE a."id"=p_attendance_id
      AND a."projectId"=p_project_id
      AND a."handoffId"=p_handoff_id;
    IF v_handoff."id" IS NULL OR v_attendance."id" IS NULL
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
        NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      SELECT * INTO v_submission
      FROM public."survey_document_submission" AS s
      WHERE s."id"=v_claim.receipt_id
        AND s."projectId"=p_project_id
        AND s."handoffId"=p_handoff_id
        AND s."attendanceId"=p_attendance_id
        AND s."submittedByUserId"=v_actor;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
          NULL::text,NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_submission."id",v_submission.version,
        v_submission.status::text,v_submission."submittedAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'CHECKLIST_INCOMPLETE','ALREADY_SUBMITTED','ALREADY_COMPLETE',
      'CONTEXT_STALE','CLOSED','NOT_FOUND'
    )
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'handoffId'=p_handoff_id
       AND v_claim.response_payload->>'attendanceId'=p_attendance_id
       AND v_claim.response_payload->>'salesUserId'=v_actor THEN
      RETURN QUERY SELECT v_replayed_outcome,NULL::text,
        NULLIF(v_claim.response_payload->>'version','')::integer,
        v_claim.response_payload->>'status',
        NULLIF(v_claim.response_payload->>'submittedAt','')::timestamptz,
        true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_project
  FROM public."project" AS p
  WHERE p."id"=p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id"=p_handoff_id AND h."projectId"=p_project_id;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" AS a
  WHERE a."id"=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF v_handoff."id" IS NULL OR v_attendance."id" IS NULL
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','CLOSED','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_attendance."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_attendance."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','contextState',v_resolution.outcome,
        'projectId',p_project_id,'handoffId',p_handoff_id,
        'attendanceId',p_attendance_id,'salesUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."survey_document_submission" AS s
  WHERE s."attendanceId"=p_attendance_id
    AND s."projectId"=p_project_id
  ORDER BY s.version DESC
  LIMIT 1
  FOR UPDATE;
  IF FOUND AND v_latest.status='PENDING_REVIEW' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',
      v_latest."id",
      jsonb_build_object(
        'outcome','ALREADY_SUBMITTED','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'version',v_latest.version,
        'status',v_latest.status::text,
        'submittedAt',v_latest."submittedAt",'replayed',false)
    );
    RETURN QUERY SELECT 'ALREADY_SUBMITTED',NULL::text,v_latest.version,
      v_latest.status::text,v_latest."submittedAt",false;
    RETURN;
  END IF;
  IF FOUND AND v_latest.status='COMPLETE' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',
      v_latest."id",
      jsonb_build_object(
        'outcome','ALREADY_COMPLETE','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'version',v_latest.version,
        'status',v_latest.status::text,
        'submittedAt',v_latest."submittedAt",'replayed',false)
    );
    RETURN QUERY SELECT 'ALREADY_COMPLETE',NULL::text,v_latest.version,
      v_latest.status::text,v_latest."submittedAt",false;
    RETURN;
  END IF;

  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'itemId',i."id",
      'label',i.label,
      'status',i.status::text,
      'createdAt',i."createdAt",
      'receivedAt',i."receivedAt"
    ) ORDER BY i."createdAt",i."id"),'[]'::jsonb),
    count(*),
    count(*) FILTER (WHERE i.status='PENDING')
  INTO v_snapshot,v_item_count,v_pending_count
  FROM public."survey_attendance_checklist_item" AS i
  WHERE i."attendanceId"=p_attendance_id
    AND i."projectId"=p_project_id
    AND i."handoffId"=p_handoff_id
    AND i."requirementId"=v_attendance."requirementId"
    AND i."selectionRunId"=v_attendance."selectionRunId";
  IF v_pending_count > 0 THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_SUBMIT',NULL,
      jsonb_build_object(
        'outcome','CHECKLIST_INCOMPLETE','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'salesUserId',v_actor,'pendingCount',v_pending_count,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CHECKLIST_INCOMPLETE',NULL::text,NULL::integer,
      NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_snapshot_digest:=encode(
    sales_security.digest(convert_to(v_snapshot::text,'UTF8'),'sha256'),
    'hex'
  );
  v_version:=coalesce((
    SELECT max(s.version)
    FROM public."survey_document_submission" AS s
    WHERE s."attendanceId"=p_attendance_id
      AND s."projectId"=p_project_id
  ),0)+1;
  INSERT INTO public."survey_document_submission" (
    "id","projectId","handoffId","attendanceId","submittedByUserId",
    "requirementId","requirementProjectId","selectionRunId",
    "selectionRunProjectId","selectionRunRequirementId","version","status",
    "checklistSnapshot","snapshotDigest","requestKey","operationType",
    "protocolVersion","requestPayload","submittedAt"
  ) VALUES (
    v_id,p_project_id,p_handoff_id,p_attendance_id,v_actor,
    v_attendance."requirementId",v_attendance."requirementProjectId",
    v_attendance."selectionRunId",v_attendance."selectionRunProjectId",
    v_attendance."selectionRunRequirementId",v_version,'PENDING_REVIEW',
    v_snapshot,v_snapshot_digest,v_request,'SURVEY_DOCUMENT_REVIEW_SUBMIT',
    2,
    jsonb_build_object(
      'operation','SURVEY_DOCUMENT_REVIEW_SUBMIT',
      'projectId',p_project_id,'handoffId',p_handoff_id,
      'attendanceId',p_attendance_id,'version',v_version,
      'snapshotDigest',v_snapshot_digest),
    clock_timestamp()
  );
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_DOCUMENT_REVIEW_SUBMIT','SurveyDocumentSubmission',v_id,
    v_request,v_digest,NULL,
    jsonb_build_object(
      'status','PENDING_REVIEW','version',v_version,
      'attendanceId',p_attendance_id,'itemCount',v_item_count,
      'snapshotDigest',v_snapshot_digest,'dataClassification','DEMO_MOCK'),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_DOCUMENT_REVIEW_SUBMIT',v_id,
    jsonb_build_object(
      'outcome','OK','submissionId',v_id,'version',v_version,
      'status','PENDING_REVIEW','submittedAt',
      (SELECT s."submittedAt" FROM public."survey_document_submission" s
       WHERE s."id"=v_id),
      'projectId',p_project_id,'handoffId',p_handoff_id,
      'attendanceId',p_attendance_id,'salesUserId',v_actor,
      'replayed',false)
  );
  RETURN QUERY SELECT 'OK',v_id,v_version,'PENDING_REVIEW',
    (SELECT s."submittedAt" FROM public."survey_document_submission" s
     WHERE s."id"=v_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_sales_review_survey_document_review_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_submission_id text,
  p_decision text,
  p_public_requirement text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  submission_id text,
  status text,
  decision text,
  public_requirement text,
  reviewed_at timestamptz,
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
  v_public_requirement text:=nullif(btrim(p_public_requirement),'');
  v_canonical text;
  v_project public."project"%ROWTYPE;
  v_submission public."survey_document_submission"%ROWTYPE;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_review public."survey_document_review"%ROWTYPE;
  v_new_status public."SurveyDocumentReviewStatus";
  v_decision public."SurveyDocumentReviewDecision";
  v_review_id text:=pg_catalog.gen_random_uuid()::text;
  v_replayed_outcome text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_submission_id IS NULL
     OR p_decision IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_submission_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_decision NOT IN ('CONFIRMED','RETURNED')
     OR char_length(coalesce(p_public_requirement,'')) > 4000
     OR (p_decision='RETURNED' AND v_public_requirement IS NULL)
     OR (p_decision='CONFIRMED' AND v_public_requirement IS NOT NULL) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_DOCUMENT_REVIEW_DECIDE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_submission_id),
    sales_security.canonical_field_v2(p_decision),
    sales_security.canonical_field_v2(v_public_requirement)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('sales-handoff-project:' || p_project_id,701337)
  );

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_DOCUMENT_REVIEW_DECIDE',
    p_project_id,p_submission_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,'survey.review',p_project_id
    ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    SELECT * INTO v_submission
    FROM public."survey_document_submission" AS s
    WHERE s."id"=p_submission_id AND s."projectId"=p_project_id;
    IF v_submission."id" IS NULL OR v_claim.response_payload IS NULL THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::text,NULL::text,NULL::timestamptz,false;
      RETURN;
    END IF;
    v_replayed_outcome:=v_claim.response_payload->>'outcome';
    IF v_replayed_outcome='OK' THEN
      SELECT * INTO v_review
      FROM public."survey_document_review" AS r
      WHERE r."submissionId"=p_submission_id
        AND r."projectId"=p_project_id
        AND r."attendanceId"=v_submission."attendanceId"
        AND r."reviewerUserId"=v_actor;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
          NULL::text,NULL::text,NULL::timestamptz,false;
        RETURN;
      END IF;
      RETURN QUERY SELECT 'OK',v_submission."id",
        v_submission.status::text,v_review.decision::text,
        v_review."publicRequirement",v_review."reviewedAt",true;
      RETURN;
    END IF;
    IF v_replayed_outcome IN (
      'SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN',
      'SURVEY_DOCUMENT_ALREADY_REVIEWED','CONTEXT_STALE',
      'CLOSED','NOT_FOUND'
    )
       AND v_claim.response_payload->>'projectId'=p_project_id
       AND v_claim.response_payload->>'submissionId'=p_submission_id
       AND v_claim.response_payload->>'reviewerUserId'=v_actor THEN
      RETURN QUERY SELECT v_replayed_outcome,p_submission_id,
        v_claim.response_payload->>'status',
        v_claim.response_payload->>'decision',
        v_claim.response_payload->>'publicRequirement',
        NULLIF(v_claim.response_payload->>'reviewedAt','')::timestamptz,
        true;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_project
  FROM public."project" AS p
  WHERE p."id"=p_project_id
  FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'survey.review',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',NULL,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_submission
  FROM public."survey_document_submission" AS s
  WHERE s."id"=p_submission_id AND s."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',NULL,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_submission."submittedByUserId"=v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'status',v_submission.status::text,'replayed',false)
    );
    RETURN QUERY SELECT 'SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN',p_submission_id,
      v_submission.status::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_submission.status <> 'PENDING_REVIEW' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','SURVEY_DOCUMENT_ALREADY_REVIEWED','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'status',v_submission.status::text,'replayed',false)
    );
    RETURN QUERY SELECT 'SURVEY_DOCUMENT_ALREADY_REVIEWED',p_submission_id,
      v_submission.status::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id"=v_submission."handoffId"
    AND h."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','NOT_FOUND','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'status',v_submission.status::text,'replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',p_submission_id,
      v_submission.status::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','CLOSED','projectId',p_project_id,
        'submissionId',p_submission_id,'reviewerUserId',v_actor,
        'status',v_submission.status::text,'replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',p_submission_id,
      v_submission.status::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_submission."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_submission."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_DECIDE',
      p_submission_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE','contextState',v_resolution.outcome,
        'projectId',p_project_id,'submissionId',p_submission_id,
        'reviewerUserId',v_actor,'status',v_submission.status::text,
        'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',p_submission_id,
      v_submission.status::text,NULL::text,NULL::text,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_decision:=p_decision::public."SurveyDocumentReviewDecision";
  v_new_status:=CASE
    WHEN v_decision='CONFIRMED'
      THEN 'COMPLETE'::public."SurveyDocumentReviewStatus"
    ELSE 'RETURNED'::public."SurveyDocumentReviewStatus"
  END;
  INSERT INTO public."survey_document_review" (
    "id","submissionId","projectId","attendanceId","reviewerUserId",
    "decision","publicRequirement","requestKey","operationType",
    "protocolVersion","requestPayload","reviewedAt"
  ) VALUES (
    v_review_id,p_submission_id,p_project_id,v_submission."attendanceId",
    v_actor,v_decision,v_public_requirement,v_request,
    'SURVEY_DOCUMENT_REVIEW_DECIDE',2,
    jsonb_build_object(
      'operation','SURVEY_DOCUMENT_REVIEW_DECIDE',
      'projectId',p_project_id,'submissionId',p_submission_id,
      'decision',p_decision,'publicRequirement',v_public_requirement),
    clock_timestamp()
  );
  UPDATE public."survey_document_submission" AS s
  SET status=v_new_status
  WHERE s."id"=p_submission_id;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,
    'SURVEY_DOCUMENT_REVIEW_DECIDE','SurveyDocumentSubmission',
    p_submission_id,v_request,v_digest,
    jsonb_build_object('status','PENDING_REVIEW'),
    jsonb_build_object(
      'status',v_new_status::text,'decision',p_decision,
      'publicRequirement',v_public_requirement,
      'attendanceId',v_submission."attendanceId",
      'submissionVersion',v_submission.version,
      'dataClassification','DEMO_MOCK'),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_DOCUMENT_REVIEW_DECIDE',
    p_submission_id,
    jsonb_build_object(
      'outcome','OK','submissionId',p_submission_id,
      'status',v_new_status::text,'decision',p_decision,
      'publicRequirement',v_public_requirement,
      'reviewedAt',(SELECT r."reviewedAt"
        FROM public."survey_document_review" r WHERE r."id"=v_review_id),
      'projectId',p_project_id,'reviewerUserId',v_actor,
      'replayed',false)
  );
  RETURN QUERY SELECT 'OK',p_submission_id,v_new_status::text,
    p_decision,v_public_requirement,
    (SELECT r."reviewedAt" FROM public."survey_document_review" r
     WHERE r."id"=v_review_id),false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_survey_document_review_v1(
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
  v_resolution record;
  v_payload jsonb;
  v_digest text;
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
    sales_security.canonical_field_v2('SURVEY_DOCUMENT_REVIEW_READ'),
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
    p_claim,p_signature,'SURVEY_DOCUMENT_REVIEW_READ',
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
  FROM public."sales_handoff" AS h
  WHERE h."id"=p_handoff_id AND h."projectId"=p_project_id;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" AS a
  WHERE a."id"=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF v_handoff."id" IS NULL OR v_attendance."id" IS NULL OR NOT (
    (
      sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',p_project_id
      )
      AND v_handoff."assignedToId"=v_actor
    )
    OR sales_security.actor_has_permission_v2(
      v_actor,'survey.review',p_project_id
    )
    OR sales_security.actor_has_permission_v2(
      v_actor,'project.manage',p_project_id
    )
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_READ',
      p_attendance_id,
      jsonb_build_object(
        'outcome','FORBIDDEN','projectId',p_project_id,
        'handoffId',p_handoff_id,'attendanceId',p_attendance_id,
        'recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_attendance."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_attendance."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SURVEY_DOCUMENT_REVIEW_READ',
      p_attendance_id,
      jsonb_build_object('outcome','CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::jsonb;
    RETURN;
  END IF;
  SELECT jsonb_build_object(
    'attendanceId',p_attendance_id,
    'submissions',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'submissionId',s."id",
        'version',s.version,
        'status',s.status::text,
        'checklistSnapshot',s."checklistSnapshot",
        'snapshotDigest',s."snapshotDigest",
        'submittedAt',s."submittedAt",
        'review',CASE WHEN r."id" IS NULL THEN NULL ELSE
          jsonb_build_object(
            'decision',r.decision::text,
            'publicRequirement',r."publicRequirement",
            'reviewedAt',r."reviewedAt"
          )
        END
      ) ORDER BY s.version DESC)
      FROM public."survey_document_submission" AS s
      LEFT JOIN public."survey_document_review" AS r
        ON r."submissionId"=s."id"
       AND r."projectId"=s."projectId"
       AND r."attendanceId"=s."attendanceId"
      WHERE s."projectId"=p_project_id
        AND s."handoffId"=p_handoff_id
        AND s."attendanceId"=p_attendance_id
    ),'[]'::jsonb)
  ) INTO v_payload;
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_DOCUMENT_REVIEW_READ',
    p_attendance_id,
    jsonb_build_object(
      'outcome','OK','resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'submissions'))
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_customer_survey_document_review_v1(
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
  v_resolution record;
  v_submission public."survey_document_submission"%ROWTYPE;
  v_review public."survey_document_review"%ROWTYPE;
  v_payload jsonb;
  v_digest text;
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
    sales_security.canonical_field_v2('CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ'),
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
    p_claim,p_signature,'CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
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
  FROM public."sales_handoff" AS h
  WHERE h."id"=p_handoff_id AND h."projectId"=p_project_id;
  SELECT * INTO v_attendance
  FROM public."survey_attendance_record" AS a
  WHERE a."id"=p_attendance_id
    AND a."projectId"=p_project_id
    AND a."handoffId"=p_handoff_id;
  IF v_handoff."id" IS NULL OR v_attendance."id" IS NULL
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'project.read',p_project_id
     )
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'survey.appointment.respond',p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
      p_attendance_id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id
     OR v_attendance."requirementId" IS DISTINCT FROM
       v_resolution.requirement_id
     OR v_attendance."selectionRunId" IS DISTINCT FROM
       v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
      p_attendance_id,
      jsonb_build_object('outcome','CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_submission
  FROM public."survey_document_submission" AS s
  WHERE s."projectId"=p_project_id
    AND s."handoffId"=p_handoff_id
    AND s."attendanceId"=p_attendance_id
  ORDER BY s.version DESC
  LIMIT 1;
  IF FOUND THEN
    SELECT * INTO v_review
    FROM public."survey_document_review" AS r
    WHERE r."submissionId"=v_submission."id"
      AND r."projectId"=v_submission."projectId"
      AND r."attendanceId"=v_submission."attendanceId";
  END IF;
  v_payload:=jsonb_build_object(
    'status',CASE
      WHEN v_submission."id" IS NULL THEN 'NOT_SUBMITTED'
      WHEN v_submission.status='PENDING_REVIEW' THEN 'PENDING_REVIEW'
      WHEN v_submission.status='RETURNED' THEN 'SUPPLEMENT_REQUIRED'
      ELSE 'COMPLETE'
    END,
    'version',v_submission.version,
    'submittedAt',v_submission."submittedAt",
    'reviewedAt',v_review."reviewedAt",
    'publicRequirement',
      CASE WHEN v_submission.status='RETURNED'
        THEN v_review."publicRequirement" ELSE NULL END,
    'checklistItemCount',
      CASE WHEN v_submission."id" IS NULL THEN 0
        ELSE jsonb_array_length(v_submission."checklistSnapshot") END
  );
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ',
    p_attendance_id,
    jsonb_build_object('outcome','OK','resultDigest',v_digest)
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_survey_document_reviews_v1(
  p_claim jsonb,
  p_signature bytea,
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
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SURVEY_DOCUMENT_REVIEW_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SURVEY_DOCUMENT_REVIEW_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SURVEY_DOCUMENT_REVIEW_LIST',NULL,
    'SURVEY_DOCUMENT_REVIEW_LIST',p_payload_canonical
  );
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
      s."id" AS submission_id,
      s."projectId" AS project_id,
      s."handoffId" AS handoff_id,
      s."attendanceId" AS attendance_id,
      s.version,
      s.status,
      s."checklistSnapshot" AS checklist_snapshot,
      s."snapshotDigest" AS snapshot_digest,
      s."submittedAt" AS submitted_at,
      p.name AS project_name,
      br.version AS requirement_version,
      s."selectionRunId" AS selection_run_id,
      sales_user.name AS sales_name,
      a."arrivedAt" AS arrived_at,
      a."pendingMaterials" AS pending_materials,
      a."nextStep" AS next_step
    FROM public."survey_document_submission" AS s
    JOIN public."project" AS p ON p."id"=s."projectId"
    JOIN public."sales_handoff" AS h
      ON h."id"=s."handoffId" AND h."projectId"=s."projectId"
    JOIN public."survey_attendance_record" AS a
      ON a."id"=s."attendanceId"
     AND a."handoffId"=s."handoffId"
     AND a."projectId"=s."projectId"
    JOIN public."building_requirement" AS br
      ON br."id"=s."requirementId"
     AND br."projectId"=s."projectId"
    JOIN public."user" AS sales_user
      ON sales_user."id"=s."submittedByUserId"
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(
        s."projectId"
      ) AS r
    WHERE s.status='PENDING_REVIEW'
      AND s."submittedByUserId"<>v_actor
      AND h.status<>'CLOSED'
      AND r.outcome='CURRENT'
      AND h."boundRequirementId"=r.requirement_id
      AND h."boundSelectionRunId"=r.selection_run_id
      AND s."requirementId"=r.requirement_id
      AND s."selectionRunId"=r.selection_run_id
      AND sales_security.actor_has_permission_v2(
        v_actor,'survey.review',s."projectId"
      )
  )
  SELECT jsonb_build_object(
    'pending',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'submissionId',a.submission_id,
        'projectId',a.project_id,
        'projectName',a.project_name,
        'handoffId',a.handoff_id,
        'attendanceId',a.attendance_id,
        'version',a.version,
        'status',a.status::text,
        'requirementVersion',a.requirement_version,
        'selectionRunId',a.selection_run_id,
        'salesName',a.sales_name,
        'arrivedAt',a.arrived_at,
        'pendingMaterials',a.pending_materials,
        'nextStep',a.next_step,
        'checklistSnapshot',a.checklist_snapshot,
        'snapshotDigest',a.snapshot_digest,
        'submittedAt',a.submitted_at
      ) ORDER BY a.submitted_at DESC,a.submission_id DESC)
      FROM authorized AS a
    ),'[]'::jsonb)
  ) INTO v_payload;
  v_digest:=encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SURVEY_DOCUMENT_REVIEW_LIST',NULL,
    jsonb_build_object(
      'outcome','OK','resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'pending'))
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_submit_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_review_survey_document_review_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_survey_document_reviews_v1(
  jsonb,bytea,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  public."survey_document_submission",
  public."survey_document_review"
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT,INSERT,UPDATE ON public."survey_document_submission"
TO "elevator_sales_definer";
GRANT SELECT,INSERT ON public."survey_document_review"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_submit_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_sales_review_survey_document_review_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_get_customer_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_list_survey_document_reviews_v1(
    jsonb,bytea,text
  )
FROM PUBLIC,"elevator_web_runtime_v2","elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_submit_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_sales_review_survey_document_review_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_get_customer_survey_document_review_v1(
    jsonb,bytea,text,text,text,text
  ),
  sales_command.app_list_survey_document_reviews_v1(
    jsonb,bytea,text
  )
TO "elevator_web_runtime_v2";

COMMIT;
