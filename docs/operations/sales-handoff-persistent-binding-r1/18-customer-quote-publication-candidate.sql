-- Customer-visible quotation publication candidate.
-- Apply after the merged internal-review SQL and the publication migration.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required publication roles are missing'
      USING ERRCODE = '42704';
  END IF;

  IF to_regclass('public.quotation_draft_publication') IS NULL
     OR to_regclass('public.quotation_draft_review') IS NULL
     OR to_regclass('public.quotation_draft_version') IS NULL THEN
    RAISE EXCEPTION 'publication schema migration is missing'
      USING ERRCODE = '42P01';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)',
    'sales_command.app_sales_submit_quote_draft_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
    'sales_command.app_sales_review_quote_draft_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege(
         'elevator_web_runtime_v2',
         to_regprocedure(v_signature),
         'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'reviewed quote command is missing or not executable: %',
        v_signature USING ERRCODE = '42501';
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
      'REQUIREMENT_PATCH',
      'REQUIREMENT_CONFIRM',
      'ADVISOR_START',
      'ADVISOR_TURN',
      'SELECTION_CREATE',
      'SELECTION_STATUS_UPDATE',
      'SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE',
      'SALES_ASSIGN',
      'SALES_QUALIFY',
      'CUSTOMER_HANDOFF_PROGRESS',
      'SALES_LIST',
      'SALES_GET_CONTEXT',
      'PROJECT_CREATE',
      'DOMAIN_AUDIT_APPEND',
      'DOMAIN_AUDIT_APPEND_GLOBAL',
      'QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT',
      'QUOTE_DRAFT_READ',
      'QUOTE_REVIEW',
      'QUOTE_REVIEW_LIST',
      'QUOTE_PUBLISH',
      'CUSTOMER_QUOTE_READ'
    )
  );

ALTER TABLE sales_security.r2_audit_event
  DROP CONSTRAINT r2_audit_operation_check;
ALTER TABLE sales_security.r2_audit_event
  ADD CONSTRAINT r2_audit_operation_check
  CHECK (
    operation IN (
      'REQUIREMENT_PATCH',
      'REQUIREMENT_CONFIRM',
      'ADVISOR_START',
      'ADVISOR_TURN',
      'SELECTION_CREATE',
      'SELECTION_STATUS_UPDATE',
      'SALES_HANDOFF_CREATE',
      'SALES_FOLLOW_UP_NOTE',
      'SALES_ASSIGN',
      'QUOTE_DRAFT_SAVE',
      'QUOTE_DRAFT_SUBMIT',
      'QUOTE_REVIEW',
      'QUOTE_PUBLISH'
    )
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_publish_quote_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_version_id text,
  p_valid_until text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  publication_id text,
  version_id text,
  version integer,
  valid_until timestamptz,
  replayed boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_valid_until timestamptz;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_draft"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_latest public."quotation_draft_version"%ROWTYPE;
  v_existing public."quotation_draft_publication"%ROWTYPE;
  v_publication_id text := pg_catalog.gen_random_uuid()::text;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_version_id IS NULL OR p_valid_until IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_version_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_valid_until !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  BEGIN
    v_valid_until := p_valid_until::timestamptz;
  EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END;
  IF to_char(
       v_valid_until AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) IS DISTINCT FROM p_valid_until THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_PUBLISH'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_version_id),
    sales_security.canonical_field_v2(p_valid_until)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_PUBLISH',
    p_project_id,p_version_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT pub.*
    INTO v_existing
    FROM public."quotation_draft_publication" AS pub
    WHERE pub."versionId" = p_version_id
      AND pub."projectId" = p_project_id
      AND pub."publishedById" = v_actor;
    IF NOT FOUND
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::integer,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'publicationId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      (v_claim.response_payload->>'validUntil')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1
  FROM public."project" AS p
  WHERE p."id" = p_project_id
  FOR UPDATE;
  IF NOT FOUND
     OR NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_handoff_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft" AS d
  WHERE d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id
    AND d."requirementId" = v_resolution.requirement_id
    AND d."selectionRunId" = v_resolution.selection_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = p_version_id
    AND qv."draftId" = v_draft."id"
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_version.status <> 'INTERNAL_REVIEW_APPROVED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_version_id,
      jsonb_build_object('outcome','QUOTE_NOT_APPROVED','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_APPROVED',p_version_id,p_version_id,
      v_version.version,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."quotation_draft_version" AS qv
  WHERE qv."draftId" = v_draft."id"
  ORDER BY qv.version DESC
  LIMIT 1
  FOR UPDATE;
  IF v_latest."id" IS DISTINCT FROM v_version."id" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_version_id,
      jsonb_build_object('outcome','STALE_VERSION','replayed',false)
    );
    RETURN QUERY SELECT 'STALE_VERSION',NULL::text,p_version_id,
      v_version.version,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_valid_until <= clock_timestamp() THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',p_version_id,
      jsonb_build_object('outcome','INVALID_ARGUMENT','replayed',false)
    );
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,p_version_id,
      v_version.version,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_PUBLISH',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'versionId',p_version_id,
    'validUntil',p_valid_until
  );
  SELECT * INTO v_existing
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."versionId" = p_version_id;
  IF FOUND THEN
    IF v_existing."publishedById" = v_actor
       AND v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','QUOTE_PUBLISH',
        v_existing."id",
        jsonb_build_object(
          'outcome','OK',
          'publicationId',v_existing."id",
          'versionId',v_existing."versionId",
          'version',v_version.version,
          'validUntil',v_existing."validUntil",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_existing."id",v_existing."versionId",
        v_version.version,v_existing."validUntil",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_PUBLISH',
      v_existing."id",
      jsonb_build_object('outcome','ALREADY_PUBLISHED','replayed',false)
    );
    RETURN QUERY SELECT 'ALREADY_PUBLISHED',v_existing."id",
      v_existing."versionId",v_version.version,
      v_existing."validUntil",false;
    RETURN;
  END IF;

  INSERT INTO public."quotation_draft_publication" (
    "id","projectId","handoffId","requirementId",
    "requirementProjectId","selectionRunId",
    "selectionRunProjectId","selectionRunRequirementId",
    "versionId","publishedById","validUntil","requestKey",
    "operationType","protocolVersion","requestPayload","publishedAt"
  ) VALUES (
    v_publication_id,p_project_id,p_handoff_id,v_resolution.requirement_id,
    p_project_id,v_resolution.selection_run_id,p_project_id,
    v_resolution.requirement_id,p_version_id,v_actor,v_valid_until,
    v_request,'QUOTE_PUBLISH',2,v_payload,clock_timestamp()
  );

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_PUBLISH',
    'QuotationDraftPublication',v_publication_id,v_request,v_digest,
    NULL,
    jsonb_build_object(
      'versionId',p_version_id,
      'version',v_version.version,
      'handoffId',p_handoff_id,
      'validUntil',v_valid_until,
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_PUBLISH',v_publication_id,
    jsonb_build_object(
      'outcome','OK',
      'publicationId',v_publication_id,
      'versionId',p_version_id,
      'version',v_version.version,
      'validUntil',v_valid_until,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_publication_id,p_version_id,
    v_version.version,v_valid_until,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_customer_quote_publication_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_resolution record;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_READ'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('CURRENT')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CUSTOMER_QUOTE_READ',
    p_project_id,'CURRENT',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'project.read',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT' THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'projectId',p_project_id,
    'publication',jsonb_build_object(
      'publicationId',pub."id",
      'version',qv.version,
      'scope',qv.scope,
      'currency',qv.currency,
      'subtotalAmountMinor',qv."subtotalAmountMinor",
      'taxAmountMinor',qv."taxAmountMinor",
      'totalAmountMinor',qv."totalAmountMinor",
      'dataClassification',qv."dataClassification"::text,
      'validUntil',pub."validUntil",
      'publishedAt',pub."publishedAt",
      'lines',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'category',l.category::text,
          'description',l.description,
          'amountMinor',l."amountMinor",
          'sortOrder',l."sortOrder"
        ) ORDER BY l."sortOrder")
        FROM public."quotation_draft_line" AS l
        WHERE l."versionId" = qv."id"
      ),'[]'::jsonb)
    )
  )
  INTO v_payload
  FROM public."quotation_draft_publication" AS pub
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  WHERE pub."projectId" = p_project_id
    AND pub."requirementId" = v_resolution.requirement_id
    AND pub."selectionRunId" = v_resolution.selection_run_id
    AND h."boundRequirementId" = v_resolution.requirement_id
    AND h."boundSelectionRunId" = v_resolution.selection_run_id
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF v_payload IS NULL THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',
    v_payload->'publication'->>'publicationId',
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',1
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_publish_quote_v1(
  jsonb,bytea,text,text,text,text,text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb,bytea,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE public."quotation_draft_publication",
  public."quotation_draft_review"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT SELECT, INSERT ON public."quotation_draft_publication"
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_publish_quote_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_publish_quote_v1(
    jsonb,bytea,text,text,text,text,text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb,bytea,text,text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."quotation_draft_publication"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'Web has direct quotation publication privilege'
      USING ERRCODE = '42501';
  END IF;

  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can execute publication commands'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
