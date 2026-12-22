-- Apply after migration 20261222120000_quote_customer_facing_note and SQL 46.
-- Adds an optional customer-facing note to saved quote draft versions while
-- preserving the legacy canonical payload and stored request payload when empty.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'customerFacingNote'
      AND data_type = 'character varying'
      AND character_maximum_length = 300
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION
      'Apply migration 20261222120000_quote_customer_facing_note first'
      USING ERRCODE = '42703';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)'
     ) IS NULL
     AND to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install the existing quote draft save command before customer-facing notes'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION
      'Install the existing quote draft read commands before customer-facing notes'
      USING ERRCODE = '42883';
  END IF;
END;
$precheck$;

DROP FUNCTION IF EXISTS
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text
  );
DROP FUNCTION IF EXISTS
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text, text
  );

CREATE OR REPLACE FUNCTION sales_command.app_sales_save_quote_draft_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_scope text,
  p_lines jsonb,
  p_selected_product_id text,
  p_payload_canonical text,
  p_customer_facing_note text
)
RETURNS TABLE (
  outcome text,
  draft_id text,
  version_id text,
  version integer,
  status text,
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
  v_latest public."quotation_draft_version"%ROWTYPE;
  v_existing public."quotation_draft_version"%ROWTYPE;
  v_draft_id text := pg_catalog.gen_random_uuid()::text;
  v_version_id text := pg_catalog.gen_random_uuid()::text;
  v_version integer;
  v_subtotal bigint;
  v_tax bigint;
  v_total bigint;
  v_subtotal_int integer;
  v_tax_int integer;
  v_total_int integer;
  v_payload jsonb;
  v_selected_product_id text;
  v_customer_facing_note text;
  v_selection_input jsonb;
  v_selection_output jsonb;
  v_candidate_product jsonb;
  v_snapshot_product jsonb;
  v_selected_brand text;
  v_selected_model_code text;
  v_selected_configuration_code text;
  v_candidate_spec_text text;
  v_snapshot_spec_text text;
  v_selected_spec_text text;
  v_selected_spec_version integer;
  v_group_key text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_scope IS NULL OR btrim(p_scope) = ''
     OR char_length(p_scope) > 4000
     OR p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) <> 4
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  v_selected_product_id :=
    NULLIF(btrim(coalesce(p_selected_product_id,'')),'');
  IF v_selected_product_id IS NOT NULL
     AND (char_length(v_selected_product_id) > 128
       OR v_selected_product_id !~ '^[A-Za-z0-9_-]+$') THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  v_customer_facing_note :=
    NULLIF(btrim(coalesce(p_customer_facing_note,'')),'');
  IF v_customer_facing_note IS NOT NULL
     AND (
       char_length(v_customer_facing_note) > 300
       OR v_customer_facing_note !~ '[^[:space:]]'
     ) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_lines) AS line(
      category text,
      description text,
      "amountMinor" integer,
      "sortOrder" integer
    )
    WHERE line.category NOT IN ('EQUIPMENT','INSTALLATION','CIVIL_SHAFT','TAX')
       OR line.description IS NULL OR btrim(line.description) = ''
       OR char_length(line.description) > 500
       OR line."amountMinor" IS NULL
       OR line."amountMinor" < 0 OR line."amountMinor" > 1000000000
       OR line."sortOrder" IS NULL
       OR line."sortOrder" NOT BETWEEN 1 AND 4
  ) IS FALSE THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF (
    SELECT count(DISTINCT line.category)
    FROM jsonb_to_recordset(p_lines) AS line(
      category text,
      description text,
      "amountMinor" integer,
      "sortOrder" integer
    )
  ) <> 4 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT
    coalesce(sum(line."amountMinor")
      FILTER (WHERE line.category <> 'TAX'),0)::bigint,
    coalesce(sum(line."amountMinor")
      FILTER (WHERE line.category = 'TAX'),0)::bigint
  INTO v_subtotal, v_tax
  FROM jsonb_to_recordset(p_lines) AS line(
    category text,
    description text,
    "amountMinor" integer,
    "sortOrder" integer
  );
  v_total := v_subtotal + v_tax;
  IF v_subtotal > 2000000000 OR v_tax > 1000000000
     OR v_total > 2000000000 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  v_subtotal_int := v_subtotal::integer;
  v_tax_int := v_tax::integer;
  v_total_int := v_total::integer;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_DRAFT_SAVE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_scope),
    sales_security.canonical_json_v3(p_lines)
  );
  IF v_customer_facing_note IS NULL THEN
    IF v_selected_product_id IS NOT NULL THEN
      v_canonical := concat_ws('|',
        v_canonical,
        sales_security.canonical_field_v2(v_selected_product_id)
      );
    END IF;
  ELSE
    IF v_selected_product_id IS NOT NULL THEN
      v_canonical := concat_ws('|',
        v_canonical,
        sales_security.canonical_field_v2('selectedProductId'),
        sales_security.canonical_field_v2(v_selected_product_id)
      );
    END IF;
    v_canonical := concat_ws('|',
      v_canonical,
      sales_security.canonical_field_v2('customerFacingNote'),
      sales_security.canonical_field_v2(v_customer_facing_note)
    );
  END IF;
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_DRAFT_SAVE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
    FOR SHARE;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
        NULL::integer,NULL::text,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'draftId',
      v_claim.response_payload->>'versionId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'status',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p."id" = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL
     OR v_handoff."boundSelectionRunId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','replayed',false)
    );
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
      jsonb_build_object('outcome','CONTEXT_STALE',
        'contextState',v_resolution.outcome,'replayed',false)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  IF v_selected_product_id IS NOT NULL THEN
    SELECT sr."inputSnapshot", sr."outputSnapshot"
    INTO v_selection_input, v_selection_output
    FROM public."selection_run" AS sr
    WHERE sr."id" = v_resolution.selection_run_id
      AND sr."projectId" = p_project_id
      AND sr."requirementId" = v_resolution.requirement_id;
    IF NOT FOUND THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_NOT_FOUND','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_NOT_FOUND',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;

    IF (
      jsonb_typeof(v_selection_output->'excludedCandidates') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          v_selection_output->'excludedCandidates'
        ) AS item
        WHERE item->'product'->>'productId' = v_selected_product_id
      )
    ) OR (
      jsonb_typeof(v_selection_output->'unmetCandidates') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(
          v_selection_output->'unmetCandidates'
        ) AS item
        WHERE item->'product'->>'productId' = v_selected_product_id
      )
    ) THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_INVALID','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_INVALID',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;

    FOREACH v_group_key IN ARRAY ARRAY[
      'recommendations',
      'alternatives',
      'improvementCandidates',
      'overBudgetCandidates',
      'unknownCandidates',
      'budgetUnknownCandidates'
    ] LOOP
      IF jsonb_typeof(v_selection_output->v_group_key) = 'array' THEN
        SELECT item->'product'
        INTO v_candidate_product
        FROM jsonb_array_elements(
          v_selection_output->v_group_key
        ) AS item
        WHERE item->'product'->>'productId' = v_selected_product_id
        LIMIT 1;
        EXIT WHEN v_candidate_product IS NOT NULL;
      END IF;
    END LOOP;
    IF v_candidate_product IS NULL THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_NOT_FOUND','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_NOT_FOUND',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;

    IF jsonb_typeof(v_selection_input->'products') = 'array' THEN
      SELECT product
      INTO v_snapshot_product
      FROM jsonb_array_elements(
        v_selection_input->'products'
      ) AS product
      WHERE product->>'productId' = v_selected_product_id
      LIMIT 1;
    END IF;

    v_selected_brand := NULLIF(btrim(v_candidate_product->>'brand'),'');
    v_selected_model_code :=
      NULLIF(btrim(v_candidate_product->>'modelCode'),'');
    v_selected_configuration_code :=
      NULLIF(btrim(v_candidate_product->>'configurationCode'),'');
    IF v_selected_configuration_code IS NULL THEN
      v_selected_configuration_code :=
        NULLIF(btrim(v_snapshot_product->>'configurationCode'),'');
    END IF;
    v_candidate_spec_text :=
      NULLIF(btrim(v_candidate_product->>'specificationVersion'),'');
    v_snapshot_spec_text :=
      NULLIF(btrim(v_snapshot_product->>'specificationVersion'),'');

    IF v_selected_brand IS NULL
       OR char_length(v_selected_brand) > 120
       OR v_selected_model_code IS NULL
       OR char_length(v_selected_model_code) > 100
       OR (
         v_selected_configuration_code IS NOT NULL
         AND char_length(v_selected_configuration_code) > 120
       )
       OR (
         v_candidate_spec_text IS NOT NULL
         AND v_snapshot_spec_text IS NOT NULL
         AND v_candidate_spec_text IS DISTINCT FROM v_snapshot_spec_text
       ) THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_INVALID','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_INVALID',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;

    v_selected_spec_text :=
      COALESCE(v_candidate_spec_text,v_snapshot_spec_text);
    IF v_selected_spec_text IS NULL
       OR v_selected_spec_text !~ '^[0-9]{1,9}$' THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_INVALID','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_INVALID',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;
    v_selected_spec_version := v_selected_spec_text::integer;
    IF v_selected_spec_version < 1 THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',p_handoff_id,
        jsonb_build_object(
          'outcome','SELECTION_OPTION_INVALID','replayed',false
        )
      );
      RETURN QUERY SELECT 'SELECTION_OPTION_INVALID',NULL::text,
        NULL::text,NULL::integer,NULL::text,false;
      RETURN;
    END IF;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft" AS d
  WHERE d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id
    AND d."requirementId" = v_resolution.requirement_id
    AND d."selectionRunId" = v_resolution.selection_run_id
  FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public."quotation_draft" (
      "id","projectId","handoffId","requirementId",
      "requirementProjectId","selectionRunId","selectionRunProjectId",
      "selectionRunRequirementId","createdById","createdAt","updatedAt"
    ) VALUES (
      v_draft_id,p_project_id,p_handoff_id,v_resolution.requirement_id,
      p_project_id,v_resolution.selection_run_id,p_project_id,
      v_resolution.requirement_id,v_actor,clock_timestamp(),clock_timestamp()
    )
    RETURNING * INTO v_draft;
  END IF;

  SELECT * INTO v_existing
  FROM public."quotation_draft_version" AS qv
  WHERE qv."createdById" = v_actor
    AND qv."saveRequestKey" = v_request
  FOR UPDATE;
  IF FOUND THEN
    v_payload := jsonb_build_object(
      'operation','QUOTE_DRAFT_SAVE',
      'projectId',p_project_id,
      'handoffId',p_handoff_id,
      'scope',p_scope,
      'lines',p_lines
    );
    IF v_selected_product_id IS NOT NULL THEN
      v_payload := v_payload || jsonb_build_object(
        'selectedProductId',v_selected_product_id
      );
    END IF;
    IF v_customer_facing_note IS NOT NULL THEN
      v_payload := v_payload || jsonb_build_object(
        'customerFacingNote',v_customer_facing_note
      );
    END IF;
    IF v_existing."draftId" = v_draft."id"
       AND v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SAVE',v_existing."id",
        jsonb_build_object('outcome','OK','draftId',v_draft."id",
          'versionId',v_existing."id",'version',v_existing.version,
          'status',v_existing.status::text,'replayed',true)
      );
      RETURN QUERY SELECT 'OK',v_draft."id",v_existing."id",
        v_existing.version,v_existing.status::text,true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',v_existing."id",
      jsonb_build_object('outcome','IDEMPOTENCY_KEY_REUSED','replayed',false)
    );
    RETURN QUERY SELECT 'IDEMPOTENCY_KEY_REUSED',v_draft."id",NULL::text,
      NULL::integer,NULL::text,false;
    RETURN;
  END IF;

  SELECT * INTO v_latest
  FROM public."quotation_draft_version" AS qv
  WHERE qv."draftId" = v_draft."id"
  ORDER BY qv.version DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND AND v_latest.status = 'INTERNAL_REVIEW_PENDING' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',v_latest."id",
      jsonb_build_object('outcome','ALREADY_SUBMITTED','replayed',false)
    );
    RETURN QUERY SELECT 'ALREADY_SUBMITTED',v_draft."id",v_latest."id",
      v_latest.version,v_latest.status::text,false;
    RETURN;
  END IF;
  IF FOUND AND v_latest.status = 'INTERNAL_REVIEW_APPROVED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_SAVE',v_latest."id",
      jsonb_build_object('outcome','APPROVED_LOCKED','replayed',false)
    );
    RETURN QUERY SELECT 'APPROVED_LOCKED',v_draft."id",v_latest."id",
      v_latest.version,v_latest.status::text,false;
    RETURN;
  END IF;
  IF FOUND THEN
    UPDATE public."quotation_draft_version" AS superseded
    SET "status" = 'SUPERSEDED'
    WHERE superseded."id" = v_latest."id"
      AND superseded."status" = 'DRAFT';
    v_version := v_latest.version + 1;
  ELSE
    v_version := 1;
  END IF;

  v_payload := jsonb_build_object(
    'operation','QUOTE_DRAFT_SAVE',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'scope',p_scope,
    'lines',p_lines
  );
  IF v_selected_product_id IS NOT NULL THEN
    v_payload := v_payload || jsonb_build_object(
      'selectedProductId',v_selected_product_id
    );
  END IF;
  IF v_customer_facing_note IS NOT NULL THEN
    v_payload := v_payload || jsonb_build_object(
      'customerFacingNote',v_customer_facing_note
    );
  END IF;
  INSERT INTO public."quotation_draft_version" (
    "id","draftId","version","status","scope","currency",
    "subtotalAmountMinor","taxAmountMinor","totalAmountMinor",
    "dataClassification","customerFacingNote","selectedProductId",
    "selectedSpecificationVersion","selectedBrand",
    "selectedModelCode","selectedConfigurationCode",
    "saveRequestKey","requestPayload",
    "createdById","createdAt","submittedAt"
  ) VALUES (
    v_version_id,v_draft."id",v_version,'DRAFT',p_scope,'CNY',
    v_subtotal_int,v_tax_int,v_total_int,'DEMO_MOCK',
    v_customer_facing_note,v_selected_product_id,v_selected_spec_version,
    v_selected_brand,v_selected_model_code,v_selected_configuration_code,
    v_request,v_payload,
    v_actor,clock_timestamp(),NULL
  );

  INSERT INTO public."quotation_draft_line" (
    "id","versionId","category","description","amountMinor","sortOrder"
  )
  SELECT
    pg_catalog.gen_random_uuid()::text,
    v_version_id,
    line.category::public."QuotationDraftLineCategory",
    btrim(line.description),
    line."amountMinor",
    line."sortOrder"
  FROM jsonb_to_recordset(p_lines) AS line(
    category text,
    description text,
    "amountMinor" integer,
    "sortOrder" integer
  );

  UPDATE public."quotation_draft"
  SET "updatedAt" = clock_timestamp()
  WHERE "id" = v_draft."id";

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'QUOTE_DRAFT_SAVE',
    'QuotationDraftVersion',v_version_id,v_request,v_digest,NULL,
    jsonb_build_object(
      'draftId',v_draft."id",
      'version',v_version,
      'status','DRAFT',
      'subtotalAmountMinor',v_subtotal_int,
      'taxAmountMinor',v_tax_int,
      'totalAmountMinor',v_total_int,
      'dataClassification','DEMO_MOCK'
    ) || CASE
      WHEN v_selected_product_id IS NOT NULL THEN
        jsonb_build_object(
          'selectedProductId',v_selected_product_id,
          'selectedSpecificationVersion',v_selected_spec_version,
          'selectedConfigurationCode',v_selected_configuration_code
        )
      ELSE '{}'::jsonb
    END,
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_SAVE',v_version_id,
    jsonb_build_object('outcome','OK','draftId',v_draft."id",
      'versionId',v_version_id,'version',v_version,
      'status','DRAFT','replayed',false)
  );

  RETURN QUERY SELECT 'OK',v_draft."id",v_version_id,
    v_version,'DRAFT'::text,false;
END;
$fn$;

ALTER FUNCTION sales_command.app_sales_save_quote_draft_v1(
  jsonb, bytea, text, text, text, jsonb, text, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote save signature is still installed'
      USING ERRCODE = '42883';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote save command'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND p.proname = 'app_sales_save_quote_draft_v1'
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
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
    RAISE EXCEPTION 'quote save command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
