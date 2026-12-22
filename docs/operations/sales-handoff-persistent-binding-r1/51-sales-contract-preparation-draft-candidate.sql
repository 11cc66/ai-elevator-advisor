-- Apply after SQL 50. Creates an idempotent internal contract-preparation
-- draft from one exact customer confirmation. The published quote version,
-- configuration, scope, fee lines, totals, and pending-material checklist are
-- snapshotted and remain immutable.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_create_customer_quote_confirmation_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_sales_quote_confirmations_v1(jsonb,bytea,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install SQL 50 customer quote confirmation commands first'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

CREATE OR REPLACE FUNCTION
  sales_command.app_sales_create_contract_preparation_draft_v1(
    p_claim jsonb,
    p_signature bytea,
    p_project_id text,
    p_handoff_id text,
    p_confirmation_id text,
    p_publication_id text,
    p_payload_canonical text
  )
RETURNS TABLE (
  outcome text,
  preparation_id text,
  confirmation_id text,
  publication_id text,
  version_id text,
  version integer,
  created_at timestamptz,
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
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_draft"%ROWTYPE;
  v_confirmation public."quotation_draft_publication_confirmation"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_version public."quotation_draft_version"%ROWTYPE;
  v_existing public."quotation_contract_preparation_draft"%ROWTYPE;
  v_latest_publication_id text;
  v_preparation_id text := pg_catalog.gen_random_uuid()::text;
  v_created_at timestamptz;
  v_payload jsonb;
  v_line_count integer;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_confirmation_id IS NULL OR p_publication_id IS NULL
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_confirmation_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CONTRACT_PREPARATION_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_confirmation_id),
    sales_security.canonical_field_v2(p_publication_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CONTRACT_PREPARATION_CREATE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id" = p_handoff_id
      AND h."projectId" = p_project_id
    FOR SHARE;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
        NULL::text,NULL::integer,NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'preparationId',
      v_claim.response_payload->>'confirmationId',
      v_claim.response_payload->>'publicationId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      (v_claim.response_payload->>'createdAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id
    AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(
    p_project_id
  );
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId"
       IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId"
       IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      p_handoff_id,
      jsonb_build_object(
        'outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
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
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',NULL,
      jsonb_build_object('outcome','QUOTE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'QUOTE_NOT_FOUND',NULL::text,NULL::text,NULL::text,
      NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_confirmation
  FROM public."quotation_draft_publication_confirmation" AS c
  WHERE c."id" = p_confirmation_id
    AND c."projectId" = p_project_id
    AND c."handoffId" = p_handoff_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',NULL,
      jsonb_build_object(
        'outcome','QUOTE_CONFIRMATION_NOT_FOUND','replayed',false
      )
    );
    RETURN QUERY SELECT 'QUOTE_CONFIRMATION_NOT_FOUND',NULL::text,
      NULL::text,NULL::text,NULL::text,NULL::integer,NULL::timestamptz,false;
    RETURN;
  END IF;

  IF v_confirmation."publicationId" IS DISTINCT FROM p_publication_id
     OR v_confirmation."requirementId"
       IS DISTINCT FROM v_draft."requirementId"
     OR v_confirmation."selectionRunId"
       IS DISTINCT FROM v_draft."selectionRunId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      v_confirmation."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_CONTEXT_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_CONTEXT_STALE',NULL::text,
      v_confirmation."id",p_publication_id,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_existing
  FROM public."quotation_contract_preparation_draft" AS prepared
  WHERE prepared."confirmationId" = v_confirmation."id";
  IF FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_CREATE',
      v_existing."id",
      jsonb_build_object(
        'outcome','OK',
        'preparationId',v_existing."id",
        'confirmationId',v_existing."confirmationId",
        'publicationId',v_existing."publicationId",
        'versionId',v_existing."versionId",
        'version',v_existing."quotationVersion",
        'createdAt',v_existing."createdAt",
        'replayed',true
      )
    );
    RETURN QUERY SELECT 'OK',v_existing."id",
      v_existing."confirmationId",v_existing."publicationId",
      v_existing."versionId",v_existing."quotationVersion",
      v_existing."createdAt",true;
    RETURN;
  END IF;

  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id" = p_publication_id
    AND pub."projectId" = p_project_id
    AND pub."handoffId" = p_handoff_id
    AND pub."versionId" = v_confirmation."versionId"
    AND pub."requirementId" = v_draft."requirementId"
    AND pub."selectionRunId" = v_draft."selectionRunId";
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      v_confirmation."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_CONTEXT_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_CONTEXT_STALE',NULL::text,
      v_confirmation."id",p_publication_id,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT latest_pub."id" INTO v_latest_publication_id
  FROM public."quotation_draft_publication" AS latest_pub
  WHERE latest_pub."projectId" = p_project_id
    AND latest_pub."handoffId" = p_handoff_id
    AND latest_pub."requirementId" = v_draft."requirementId"
    AND latest_pub."selectionRunId" = v_draft."selectionRunId"
  ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC
  LIMIT 1;
  IF v_latest_publication_id IS DISTINCT FROM p_publication_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      v_confirmation."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_CONTEXT_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_CONTEXT_STALE',NULL::text,
      v_confirmation."id",p_publication_id,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_version
  FROM public."quotation_draft_version" AS qv
  WHERE qv."id" = v_publication."versionId"
    AND qv."draftId" = v_draft."id"
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CONTRACT_PREPARATION_CREATE',
      v_confirmation."id",
      jsonb_build_object(
        'outcome','CONTRACT_PREPARATION_CONTEXT_STALE','replayed',false
      )
    );
    RETURN QUERY SELECT 'CONTRACT_PREPARATION_CONTEXT_STALE',NULL::text,
      v_confirmation."id",p_publication_id,NULL::text,NULL::integer,
      NULL::timestamptz,false;
    RETURN;
  END IF;

  v_created_at := clock_timestamp();
  v_payload := jsonb_build_object(
    'operation','CONTRACT_PREPARATION_CREATE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'confirmationId',v_confirmation."id",
    'publicationId',p_publication_id,
    'versionId',v_version."id"
  );

  INSERT INTO public."quotation_contract_preparation_draft" (
    "id","projectId","handoffId","confirmationId","publicationId",
    "versionId","requirementId","selectionRunId","quotationVersion",
    "createdById","scope","currency","subtotalAmountMinor",
    "taxAmountMinor","totalAmountMinor","dataClassification",
    "selectedProductId","selectedSpecificationVersion","selectedBrand",
    "selectedModelCode","selectedConfigurationCode","requestKey",
    "operationType","protocolVersion","requestPayload","createdAt"
  ) VALUES (
    v_preparation_id,p_project_id,p_handoff_id,v_confirmation."id",
    p_publication_id,v_version."id",v_draft."requirementId",
    v_draft."selectionRunId",v_version.version,v_actor,v_version.scope,
    v_version.currency,v_version."subtotalAmountMinor",
    v_version."taxAmountMinor",v_version."totalAmountMinor",
    v_version."dataClassification",v_version."selectedProductId",
    v_version."selectedSpecificationVersion",v_version."selectedBrand",
    v_version."selectedModelCode",v_version."selectedConfigurationCode",
    v_request,'CONTRACT_PREPARATION_CREATE',2,v_payload,v_created_at
  );

  INSERT INTO public."quotation_contract_preparation_line" (
    "id","preparationId","category","description","amountMinor","sortOrder"
  )
  SELECT
    pg_catalog.gen_random_uuid()::text,
    v_preparation_id,
    line.category,
    line.description,
    line."amountMinor",
    line."sortOrder"
  FROM public."quotation_draft_line" AS line
  WHERE line."versionId" = v_version."id"
  ORDER BY line."sortOrder";
  GET DIAGNOSTICS v_line_count = ROW_COUNT;
  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'contract preparation source version has no lines'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public."quotation_contract_preparation_item" (
    "id","preparationId","label","sortOrder"
  ) VALUES
    (
      pg_catalog.gen_random_uuid()::text,
      v_preparation_id,
      '合同主体、授权联系人与签署信息（系统尚未登记）',
      1
    ),
    (
      pg_catalog.gen_random_uuid()::text,
      v_preparation_id,
      '付款节点、开票信息与工期约定（系统尚未登记）',
      2
    ),
    (
      pg_catalog.gen_random_uuid()::text,
      v_preparation_id,
      '技术附件、现场最终条件与交付范围核对（系统尚未登记）',
      3
    );
  IF v_version."selectedProductId" IS NULL THEN
    INSERT INTO public."quotation_contract_preparation_item" (
      "id","preparationId","label","sortOrder"
    ) VALUES (
      pg_catalog.gen_random_uuid()::text,
      v_preparation_id,
      '本版采用设备配置及规格依据（已发布报价未指定配置）',
      4
    );
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'CONTRACT_PREPARATION_CREATE',
    'QuotationContractPreparationDraft',v_preparation_id,v_request,
    v_digest,
    NULL,
    jsonb_build_object(
      'preparationId',v_preparation_id,
      'confirmationId',v_confirmation."id",
      'publicationId',p_publication_id,
      'versionId',v_version."id",
      'version',v_version.version,
      'totalAmountMinor',v_version."totalAmountMinor",
      'selectedProductId',v_version."selectedProductId",
      'dataClassification','DEMO_MOCK'
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CONTRACT_PREPARATION_CREATE',
    v_preparation_id,
    jsonb_build_object(
      'outcome','OK',
      'preparationId',v_preparation_id,
      'confirmationId',v_confirmation."id",
      'publicationId',p_publication_id,
      'versionId',v_version."id",
      'version',v_version.version,
      'createdAt',v_created_at,
      'replayed',false
    )
  );

  RETURN QUERY SELECT 'OK',v_preparation_id,v_confirmation."id",
    p_publication_id,v_version."id",v_version.version,v_created_at,false;
END;
$fn$;

ALTER FUNCTION
  sales_command.app_sales_create_contract_preparation_draft_v1(
    jsonb, bytea, text, text, text, text, text
  ) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_create_contract_preparation_draft_v1(
    jsonb, bytea, text, text, text, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_create_contract_preparation_draft_v1(
    jsonb, bytea, text, text, text, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname = 'app_sales_create_contract_preparation_draft_v1'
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
          'elevator_worker_runtime_v2',p.oid,'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2',p.oid,'EXECUTE'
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
      'contract preparation command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_create_contract_preparation_draft_v1(jsonb,bytea,text,text,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute contract preparation command'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
