-- Apply after migration 20261222100000_quote_selected_configuration and SQL 42.
-- Extends the existing quote save/read commands with one optional configuration
-- selected explicitly from the quote-bound selection snapshot.
BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'selectedProductId'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'selectedSpecificationVersion'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'selectedBrand'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'selectedModelCode'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'quotation_draft_version'
      AND column_name = 'selectedConfigurationCode'
  ) THEN
    RAISE EXCEPTION
      'Apply migration 20261222100000_quote_selected_configuration first'
      USING ERRCODE = '42883';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
    'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)',
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
    'sales_command.app_sales_publish_quote_v1(jsonb,bytea,text,text,text,text,text)',
    'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL THEN
      RAISE EXCEPTION
        'Required quote command is not installed: %', v_signature
        USING ERRCODE = '42883';
    END IF;
  END LOOP;
END;
$precheck$;

DROP FUNCTION IF EXISTS sales_command.app_sales_save_quote_draft_v1(
  jsonb, bytea, text, text, text, jsonb, text
);

CREATE OR REPLACE FUNCTION public."quotation_draft_version_inherit_selected_configuration"()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_selected_product_id text;
  v_selected_specification_version integer;
  v_selected_brand text;
  v_selected_model_code text;
  v_selected_configuration_code text;
BEGIN
  IF TG_OP <> 'INSERT'
     OR NEW."revisionId" IS NULL
     OR coalesce(NEW."requestPayload"->>'operation','')
        <> 'QUOTE_REVISION_CREATE'
     OR NEW."selectedProductId" IS NOT NULL
     OR NEW."selectedSpecificationVersion" IS NOT NULL
     OR NEW."selectedBrand" IS NOT NULL
     OR NEW."selectedModelCode" IS NOT NULL
     OR NEW."selectedConfigurationCode" IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT
    source."selectedProductId",
    source."selectedSpecificationVersion",
    source."selectedBrand",
    source."selectedModelCode",
    source."selectedConfigurationCode"
  INTO
    v_selected_product_id,
    v_selected_specification_version,
    v_selected_brand,
    v_selected_model_code,
    v_selected_configuration_code
  FROM public."quotation_draft_revision" AS revision
  JOIN public."quotation_draft_version" AS source
    ON source."id" = revision."sourceVersionId"
  WHERE revision."id" = NEW."revisionId";

  IF FOUND THEN
    NEW."selectedProductId" := v_selected_product_id;
    NEW."selectedSpecificationVersion" :=
      v_selected_specification_version;
    NEW."selectedBrand" := v_selected_brand;
    NEW."selectedModelCode" := v_selected_model_code;
    NEW."selectedConfigurationCode" :=
      v_selected_configuration_code;
  END IF;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS
  "quotation_draft_version_inherit_selected_configuration"
  ON public."quotation_draft_version";

CREATE TRIGGER "quotation_draft_version_inherit_selected_configuration"
BEFORE INSERT ON public."quotation_draft_version"
FOR EACH ROW
EXECUTE FUNCTION public."quotation_draft_version_inherit_selected_configuration"();

REVOKE ALL ON FUNCTION
  public."quotation_draft_version_inherit_selected_configuration"()
FROM PUBLIC;

CREATE OR REPLACE FUNCTION sales_command.app_sales_save_quote_draft_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_scope text,
  p_lines jsonb,
  p_selected_product_id text,
  p_payload_canonical text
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
  IF v_selected_product_id IS NOT NULL THEN
    v_canonical := concat_ws('|',
      v_canonical,
      sales_security.canonical_field_v2(v_selected_product_id)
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
  INSERT INTO public."quotation_draft_version" (
    "id","draftId","version","status","scope","currency",
    "subtotalAmountMinor","taxAmountMinor","totalAmountMinor",
    "dataClassification","selectedProductId",
    "selectedSpecificationVersion","selectedBrand",
    "selectedModelCode","selectedConfigurationCode",
    "saveRequestKey","requestPayload",
    "createdById","createdAt","submittedAt"
  ) VALUES (
    v_version_id,v_draft."id",v_version,'DRAFT',p_scope,'CNY',
    v_subtotal_int,v_tax_int,v_total_int,'DEMO_MOCK',
    v_selected_product_id,v_selected_spec_version,v_selected_brand,
    v_selected_model_code,v_selected_configuration_code,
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

CREATE OR REPLACE FUNCTION sales_command.app_sales_get_quote_draft_v1(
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
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_resolution record;
  v_draft public."quotation_draft"%ROWTYPE;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_DRAFT_READ'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_DRAFT_READ',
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
  WHERE h."id" = p_handoff_id AND h."projectId" = p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
       v_actor,'sales.manage',p_project_id
     )
     OR v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff.status = 'CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','CONTEXT_STALE','recordCount',0)
    );
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_draft
  FROM public."quotation_draft" AS d
  WHERE d."projectId" = p_project_id
    AND d."handoffId" = p_handoff_id
    AND d."requirementId" = v_resolution.requirement_id
    AND d."selectionRunId" = v_resolution.selection_run_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'id',v_draft."id",
    'projectId',v_draft."projectId",
    'projectName',p."name",
    'handoffId',v_handoff."id",
    'requirementId',v_resolution.requirement_id,
    'requirementVersion',br.version,
    'selectionRunId',v_resolution.selection_run_id,
    'selectionStatus',v_resolution.selection_status::text,
    'summary',v_handoff.summary,
    'currentVersion',(
      SELECT jsonb_build_object(
        'id',qv."id",
        'version',qv.version,
        'status',qv.status::text,
        'scope',qv.scope,
        'currency',qv.currency,
        'subtotalAmountMinor',qv."subtotalAmountMinor",
        'taxAmountMinor',qv."taxAmountMinor",
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
        'selectedConfiguration',CASE
          WHEN qv."selectedProductId" IS NULL THEN NULL
          ELSE jsonb_build_object(
            'productId',qv."selectedProductId",
            'specificationVersion',qv."selectedSpecificationVersion",
            'brand',qv."selectedBrand",
            'modelCode',qv."selectedModelCode",
            'configurationCode',qv."selectedConfigurationCode"
          )
        END,
        'publication',(
          SELECT jsonb_build_object(
            'id',pub."id",
            'publishedAt',pub."publishedAt",
            'validUntil',pub."validUntil"
          )
          FROM public."quotation_draft_publication" AS pub
          WHERE pub."versionId" = qv."id"
          LIMIT 1
        ),
        'revision',(
          SELECT jsonb_build_object(
            'id',revision."id",
            'sourcePublicationId',revision."sourcePublicationId",
            'sourceVersionId',revision."sourceVersionId",
            'sourceResponseId',revision."sourceResponseId"
          )
          FROM public."quotation_draft_revision" AS revision
          WHERE revision."id" = qv."revisionId"
        ),
        'revisionSourceVersion',(
          SELECT jsonb_build_object(
            'id',source."id",
            'version',source.version,
            'scope',source.scope,
            'totalAmountMinor',source."totalAmountMinor",
            'selectedConfiguration',CASE
              WHEN source."selectedProductId" IS NULL THEN NULL
              ELSE jsonb_build_object(
                'productId',source."selectedProductId",
                'specificationVersion',source."selectedSpecificationVersion",
                'brand',source."selectedBrand",
                'modelCode',source."selectedModelCode",
                'configurationCode',source."selectedConfigurationCode"
              )
            END,
            'lines',coalesce((
              SELECT jsonb_agg(jsonb_build_object(
                'category',sl.category::text,
                'description',sl.description,
                'amountMinor',sl."amountMinor",
                'sortOrder',sl."sortOrder"
              ) ORDER BY sl."sortOrder")
              FROM public."quotation_draft_line" AS sl
              WHERE sl."versionId" = source."id"
            ),'[]'::jsonb)
          )
          FROM public."quotation_draft_revision" AS revision
          JOIN public."quotation_draft_version" AS source
            ON source."id" = revision."sourceVersionId"
           AND source."draftId" = qv."draftId"
          WHERE revision."id" = qv."revisionId"
        ),
        'review',(
          SELECT jsonb_build_object(
            'id',r."id",
            'reviewerUserId',r."reviewerUserId",
            'reviewerName',reviewer."name",
            'decision',r."decision"::text,
            'reason',r."reason",
            'createdAt',r."createdAt"
          )
          FROM public."quotation_draft_review" AS r
          JOIN public."user" AS reviewer
            ON reviewer."id" = r."reviewerUserId"
          WHERE r."versionId" = qv."id"
        ),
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
      FROM public."quotation_draft_version" AS qv
      WHERE qv."draftId" = v_draft."id"
      ORDER BY qv.version DESC
      LIMIT 1
    ),
    'versions',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',qv."id",
        'version',qv.version,
        'status',qv.status::text,
        'totalAmountMinor',qv."totalAmountMinor",
        'createdAt',qv."createdAt",
        'submittedAt',qv."submittedAt",
        'selectedConfiguration',CASE
          WHEN qv."selectedProductId" IS NULL THEN NULL
          ELSE jsonb_build_object(
            'productId',qv."selectedProductId",
            'specificationVersion',qv."selectedSpecificationVersion",
            'brand',qv."selectedBrand",
            'modelCode',qv."selectedModelCode",
            'configurationCode',qv."selectedConfigurationCode"
          )
        END,
        'publication',(
          SELECT jsonb_build_object(
            'id',pub."id",
            'publishedAt',pub."publishedAt",
            'validUntil',pub."validUntil"
          )
          FROM public."quotation_draft_publication" AS pub
          WHERE pub."versionId" = qv."id"
          LIMIT 1
        ),
        'revision',(
          SELECT jsonb_build_object(
            'id',revision."id",
            'sourcePublicationId',revision."sourcePublicationId",
            'sourceVersionId',revision."sourceVersionId",
            'sourceResponseId',revision."sourceResponseId"
          )
          FROM public."quotation_draft_revision" AS revision
          WHERE revision."id" = qv."revisionId"
        ),
        'review',(
          SELECT jsonb_build_object(
            'id',r."id",
            'reviewerUserId',r."reviewerUserId",
            'reviewerName',reviewer."name",
            'decision',r."decision"::text,
            'reason',r."reason",
            'createdAt',r."createdAt"
          )
          FROM public."quotation_draft_review" AS r
          JOIN public."user" AS reviewer
            ON reviewer."id" = r."reviewerUserId"
          WHERE r."versionId" = qv."id"
        )
      ) ORDER BY qv.version DESC)
      FROM public."quotation_draft_version" AS qv
      WHERE qv."draftId" = v_draft."id"
    ),'[]'::jsonb)
  )
  INTO v_payload
  FROM public."project" AS p
  JOIN public."building_requirement" AS br
    ON br."id" = v_resolution.requirement_id
   AND br."projectId" = p_project_id
  WHERE p."id" = p_project_id;

  IF v_payload IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','QUOTE_DRAFT_READ',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb;
    RETURN;
  END IF;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_DRAFT_READ',v_draft."id",
    jsonb_build_object('outcome','OK','resultDigest',v_digest,'recordCount',1)
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_quote_reviews_v1(
  p_claim jsonb,
  p_signature bytea,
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
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('QUOTE_REVIEW_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('QUOTE_REVIEW_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'QUOTE_REVIEW_LIST',NULL,'QUOTE_REVIEW_LIST',
    p_payload_canonical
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
      qd."id" AS draft_id,
      qv."id" AS version_id,
      qv.version,
      qd."projectId" AS project_id,
      p."name" AS project_name,
      qd."handoffId" AS handoff_id,
      qd."requirementId" AS requirement_id,
      br.version AS requirement_version,
      qd."selectionRunId" AS selection_run_id,
      qd."createdById" AS sales_user_id,
      sales_user."name" AS sales_name,
      qv.scope,
      qv."subtotalAmountMinor" AS subtotal_amount_minor,
      qv."taxAmountMinor" AS tax_amount_minor,
      qv."totalAmountMinor" AS total_amount_minor,
      qv."selectedProductId" AS selected_product_id,
      qv."selectedSpecificationVersion" AS selected_specification_version,
      qv."selectedBrand" AS selected_brand,
      qv."selectedModelCode" AS selected_model_code,
      qv."selectedConfigurationCode" AS selected_configuration_code,
      qv."submittedAt" AS submitted_at,
      revision."id" AS revision_id,
      revision."sourcePublicationId" AS revision_source_publication_id,
      revision."sourceVersionId" AS revision_source_version_id,
      revision."sourceResponseId" AS revision_source_response_id
    FROM public."quotation_draft_version" AS qv
    JOIN public."quotation_draft" AS qd ON qd."id" = qv."draftId"
    JOIN public."sales_handoff" AS h
      ON h."id" = qd."handoffId"
     AND h."projectId" = qd."projectId"
    JOIN public."project" AS p ON p."id" = qd."projectId"
    JOIN public."building_requirement" AS br
      ON br."id" = qd."requirementId"
     AND br."projectId" = qd."projectId"
    JOIN public."user" AS sales_user ON sales_user."id" = qd."createdById"
    LEFT JOIN public."quotation_draft_revision" AS revision
      ON revision."id" = qv."revisionId"
    CROSS JOIN LATERAL
      sales_command.app_resolve_current_completed_selection_v2(
        qd."projectId"
      ) AS r
    WHERE qv.status = 'INTERNAL_REVIEW_PENDING'
      AND qv."createdById" <> v_actor
      AND h.status <> 'CLOSED'
      AND r.outcome = 'CURRENT'
      AND h."boundRequirementId" = r.requirement_id
      AND h."boundSelectionRunId" = r.selection_run_id
      AND qd."requirementId" = r.requirement_id
      AND qd."selectionRunId" = r.selection_run_id
      AND sales_security.actor_has_permission_v2(
        v_actor,'quote.review',qd."projectId"
      )
  )
  SELECT jsonb_build_object(
    'pending',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'draftId',a.draft_id,
        'versionId',a.version_id,
        'version',a.version,
        'projectId',a.project_id,
        'projectName',a.project_name,
        'handoffId',a.handoff_id,
        'requirementId',a.requirement_id,
        'requirementVersion',a.requirement_version,
        'selectionRunId',a.selection_run_id,
        'salesUserId',a.sales_user_id,
        'salesName',a.sales_name,
        'scope',a.scope,
        'subtotalAmountMinor',a.subtotal_amount_minor,
        'taxAmountMinor',a.tax_amount_minor,
        'totalAmountMinor',a.total_amount_minor,
        'selectedConfiguration',CASE
          WHEN a.selected_product_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'productId',a.selected_product_id,
            'specificationVersion',a.selected_specification_version,
            'brand',a.selected_brand,
            'modelCode',a.selected_model_code,
            'configurationCode',a.selected_configuration_code
          )
        END,
        'submittedAt',a.submitted_at,
        'revision',CASE
          WHEN a.revision_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id',a.revision_id,
            'sourcePublicationId',a.revision_source_publication_id,
            'sourceVersionId',a.revision_source_version_id,
            'sourceResponseId',a.revision_source_response_id
          )
        END,
        'revisionSourceVersion',CASE
          WHEN a.revision_id IS NULL THEN NULL
          ELSE (
            SELECT jsonb_build_object(
              'id',source."id",
              'version',source.version,
              'scope',source.scope,
              'totalAmountMinor',source."totalAmountMinor",
              'selectedConfiguration',CASE
                WHEN source."selectedProductId" IS NULL THEN NULL
                ELSE jsonb_build_object(
                  'productId',source."selectedProductId",
                  'specificationVersion',source."selectedSpecificationVersion",
                  'brand',source."selectedBrand",
                  'modelCode',source."selectedModelCode",
                  'configurationCode',source."selectedConfigurationCode"
                )
              END,
              'lines',coalesce((
                SELECT jsonb_agg(jsonb_build_object(
                  'category',sl.category::text,
                  'description',sl.description,
                  'amountMinor',sl."amountMinor",
                  'sortOrder',sl."sortOrder"
                ) ORDER BY sl."sortOrder")
                FROM public."quotation_draft_line" AS sl
                WHERE sl."versionId" = source."id"
              ),'[]'::jsonb)
            )
            FROM public."quotation_draft_version" AS source
            WHERE source."id" = a.revision_source_version_id
              AND source."draftId" = a.draft_id
          )
        END,
        'lines',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'category',l.category::text,
            'description',l.description,
            'amountMinor',l."amountMinor",
            'sortOrder',l."sortOrder"
          ) ORDER BY l."sortOrder")
          FROM public."quotation_draft_line" AS l
          WHERE l."versionId" = a.version_id
        ),'[]'::jsonb)
      ) ORDER BY a.submitted_at DESC,a.version_id DESC)
      FROM authorized AS a
    ),'[]'::jsonb)
  ) INTO v_payload;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','QUOTE_REVIEW_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'pending')
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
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
      'selectedConfiguration',CASE
        WHEN qv."selectedProductId" IS NULL THEN NULL
        ELSE jsonb_build_object(
          'productId',qv."selectedProductId",
          'specificationVersion',qv."selectedSpecificationVersion",
          'brand',qv."selectedBrand",
          'modelCode',qv."selectedModelCode",
          'configurationCode',qv."selectedConfigurationCode"
        )
      END,
      'revisionSourceVersion',(
        SELECT jsonb_build_object(
          'version',source.version,
          'scope',source.scope,
          'totalAmountMinor',source."totalAmountMinor",
          'selectedConfiguration',CASE
            WHEN source."selectedProductId" IS NULL THEN NULL
            ELSE jsonb_build_object(
              'productId',source."selectedProductId",
              'specificationVersion',source."selectedSpecificationVersion",
              'brand',source."selectedBrand",
              'modelCode',source."selectedModelCode",
              'configurationCode',source."selectedConfigurationCode"
            )
          END,
          'lines',coalesce((
            SELECT jsonb_agg(jsonb_build_object(
              'category',sl.category::text,
              'description',sl.description,
              'amountMinor',sl."amountMinor",
              'sortOrder',sl."sortOrder"
            ) ORDER BY sl."sortOrder")
            FROM public."quotation_draft_line" AS sl
            WHERE sl."versionId" = source."id"
          ),'[]'::jsonb)
        )
        FROM public."quotation_draft_revision" AS revision
        JOIN public."quotation_draft_version" AS source
          ON source."id" = revision."sourceVersionId"
         AND source."draftId" = qv."draftId"
        JOIN public."quotation_draft" AS source_draft
          ON source_draft."id" = source."draftId"
         AND source_draft."projectId" = pub."projectId"
        JOIN public."quotation_draft_publication" AS source_pub
          ON source_pub."id" = revision."sourcePublicationId"
         AND source_pub."versionId" = source."id"
         AND source_pub."projectId" = pub."projectId"
         AND source_pub."handoffId" = source_draft."handoffId"
        WHERE revision."id" = qv."revisionId"
          AND source_pub."id" <> pub."id"
      ),
      'response',(
        SELECT jsonb_build_object(
          'id',r."id",
          'publicationId',r."publicationId",
          'responseType',r."responseType"::text,
          'createdAt',r."createdAt",
          'handlingState',
            CASE WHEN EXISTS (
              SELECT 1
              FROM public."sales_follow_up_note" AS handling
              WHERE handling."quoteResponseId"=r."id"
                AND handling."quotePublicationId"=r."publicationId"
            ) THEN 'HANDLED' ELSE 'PENDING' END,
          'handledAt',(
            SELECT handling."createdAt"
            FROM public."sales_follow_up_note" AS handling
            WHERE handling."quoteResponseId"=r."id"
              AND handling."quotePublicationId"=r."publicationId"
            LIMIT 1
          )
        )
        FROM public."quotation_draft_publication_response" AS r
        WHERE r."publicationId" = pub."id"
          AND r."customerUserId" = v_actor
        LIMIT 1
      ),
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
    AND qv.status = 'INTERNAL_REVIEW_APPROVED'
  ORDER BY pub."publishedAt" DESC, pub."id" DESC
  LIMIT 1;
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

ALTER FUNCTION sales_command.app_sales_save_quote_draft_v1(
  jsonb, bytea, text, text, text, jsonb, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_get_quote_draft_v1(
  jsonb, bytea, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_quote_reviews_v1(
  jsonb, bytea, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_customer_quote_publication_v1(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  ),
  sales_command.app_list_quote_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_save_quote_draft_v1(
    jsonb, bytea, text, text, text, jsonb, text, text
  ),
  sales_command.app_sales_get_quote_draft_v1(
    jsonb, bytea, text, text, text
  ),
  sales_command.app_list_quote_reviews_v1(
    jsonb, bytea, text
  ),
  sales_command.app_get_customer_quote_publication_v1(
    jsonb, bytea, text, text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote save signature is still installed'
      USING ERRCODE = '42883';
  END IF;
  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)',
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
      AND p.proname IN (
        'app_sales_save_quote_draft_v1',
        'app_sales_get_quote_draft_v1',
        'app_list_quote_reviews_v1',
        'app_get_customer_quote_publication_v1'
      )
      AND (
        has_function_privilege(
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
    RAISE EXCEPTION 'quote command execute leaked outside Web runtime'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

COMMIT;
