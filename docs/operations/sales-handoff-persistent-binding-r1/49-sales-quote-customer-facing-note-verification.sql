DO $verify$
DECLARE
  v_column record;
  v_definition text;
  v_normalized text;
BEGIN
  SELECT
    data_type,
    character_maximum_length,
    is_nullable
  INTO v_column
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'quotation_draft_version'
    AND column_name = 'customerFacingNote';
  IF NOT FOUND
     OR v_column.data_type <> 'character varying'
     OR v_column.character_maximum_length <> 300
     OR v_column.is_nullable <> 'YES' THEN
    RAISE EXCEPTION
      'quotation version customer-facing note column is missing or invalid'
      USING ERRCODE = '42703';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public."quotation_draft_version"'::regclass
      AND conname =
        'quotation_draft_version_customer_facing_note_check'
      AND convalidated
  ) THEN
    RAISE EXCEPTION 'quotation version customer-facing note check is missing'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'public."quotation_draft_version_guard"()'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position(
       'NEW."customerFacingNote" IS DISTINCT FROM OLD."customerFacingNote"'
       IN v_normalized
     ) = 0
     OR position('quotation draft version content is immutable'
       IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'quotation draft version guard does not protect the customer-facing note'
      USING ERRCODE = '42501';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote save signature still exists'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'quote customer-facing note command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote customer-facing note commands'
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
    RAISE EXCEPTION 'quote customer-facing note command ACL leaked outside Web'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS denied(role_name)
    WHERE has_table_privilege(
        denied.role_name,'public."quotation_draft_version"','SELECT'
      )
      OR has_table_privilege(
        denied.role_name,'public."quotation_draft_version"','INSERT'
      )
      OR has_table_privilege(
        denied.role_name,'public."quotation_draft_version"','UPDATE'
      )
      OR has_table_privilege(
        denied.role_name,'public."quotation_draft_version"','DELETE'
      )
  ) THEN
    RAISE EXCEPTION 'runtime role has direct quotation version table privilege'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('p_customer_facing_note' IN v_normalized) = 0
     OR position('v_customer_facing_note' IN v_normalized) = 0
     OR position(
       'canonical_field_v2(v_customer_facing_note)'
       IN v_normalized
     ) = 0
     OR position(
       '''customerFacingNote'',v_customer_facing_note'
       IN v_normalized
     ) = 0
     OR position('"customerFacingNote"' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'quote save lost customer-facing note canonical or persistence binding'
      USING ERRCODE = '23514';
  END IF;
  IF position('v_customer_facing_note IS NULL' IN v_normalized) = 0
     OR position(
       'canonical_field_v2(v_selected_product_id)'
       IN v_normalized
     ) = 0
     OR position(
       'canonical_field_v2(''selectedProductId'')'
       IN v_normalized
     ) = 0
     OR position(
       'canonical_field_v2(''customerFacingNote'')'
       IN v_normalized
     ) = 0 THEN
    RAISE EXCEPTION
      'quote save canonical encoding does not preserve legacy config-only requests or tag public-note fields'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position(
       '''customerFacingNote'',qv."customerFacingNote"'
       IN v_normalized
     ) = 0 THEN
    RAISE EXCEPTION
      'sales quote draft read does not return customerFacingNote'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position(
       '''customerFacingNote'',a.customer_facing_note'
       IN v_normalized
     ) = 0
     OR position(
       'qv."customerFacingNote" AS customer_facing_note'
       IN v_normalized
     ) = 0 THEN
    RAISE EXCEPTION
      'quote review list does not return the pending version customer-facing note'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position(
       '''customerFacingNote'',qv."customerFacingNote"'
       IN v_normalized
     ) = 0
     OR position(
       'ORDER BY pub."publishedAt" DESC, pub."id" DESC'
       IN v_normalized
     ) = 0
     OR position('qv.status = ''INTERNAL_REVIEW_APPROVED'''
       IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'customer quote read lost latest approved publication or customer-facing note'
      USING ERRCODE = '23514';
  END IF;
  IF position('quotation_draft_review' IN v_normalized) > 0
     OR position('reviewerUserId' IN v_normalized) > 0
     OR position('handling."note"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'customer quote read exposes internal review or follow-up content'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_sales_create_quote_revision_v1(jsonb,bytea,text,text,text,text,text)'::regprocedure
  )
  INTO v_definition;
  IF position('customerFacingNote' IN v_definition) > 0 THEN
    RAISE EXCEPTION
      'quote revision creation must not copy a customer-facing note automatically'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'public."quotation_draft_version_inherit_selected_configuration"()'::regprocedure
  )
  INTO v_definition;
  IF position('customerFacingNote' IN v_definition) > 0 THEN
    RAISE EXCEPTION
      'selected configuration inheritance must not copy customerFacingNote'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
