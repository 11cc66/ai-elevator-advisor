DO $verify$
DECLARE
  v_column text;
  v_function_definition text;
  v_customer_definition text;
  v_customer_normalized text;
BEGIN
  FOREACH v_column IN ARRAY ARRAY[
    'selectedProductId',
    'selectedSpecificationVersion',
    'selectedBrand',
    'selectedModelCode',
    'selectedConfigurationCode'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'quotation_draft_version'
        AND column_name = v_column
    ) THEN
      RAISE EXCEPTION
        'quotation draft version selected configuration column is missing: %',
        v_column USING ERRCODE = '42703';
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public."quotation_draft_version"'::regclass
      AND conname = 'quotation_draft_version_selected_configuration_check'
  ) THEN
    RAISE EXCEPTION 'selected configuration check constraint is missing'
      USING ERRCODE = '23514';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION 'legacy quote save signature still exists'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)'
     ) IS NULL
     OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_save_quote_draft_v1(jsonb,bytea,text,text,text,jsonb,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'selected-configuration quote save command is missing or not executable'
      USING ERRCODE = '42883';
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

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)',
       'EXECUTE'
     ) OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)',
       'EXECUTE'
     ) OR NOT has_function_privilege(
       'elevator_web_runtime_v2',
       'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Web cannot execute quote configuration read commands'
      USING ERRCODE = '42501';
  END IF;

  IF position(
       'revisionSourceVersion' IN pg_get_functiondef(
         'sales_command.app_sales_get_quote_draft_v1(jsonb,bytea,text,text,text)'::regprocedure
       )
     ) = 0 THEN
    RAISE EXCEPTION
      'quote draft read does not return revision source snapshot'
      USING ERRCODE = '42883';
  END IF;

  IF position(
       'quotation_draft_revision' IN pg_get_functiondef(
         'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'::regprocedure
       )
     ) = 0
     OR position(
       'revisionSourceVersion' IN pg_get_functiondef(
         'sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)'::regprocedure
       )
     ) = 0 THEN
    RAISE EXCEPTION
      'quote review list does not return revision source snapshot'
      USING ERRCODE = '42883';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_get_customer_quote_publication_v1(jsonb,bytea,text,text)'::regprocedure
  )
  INTO v_customer_definition;
  v_customer_normalized := regexp_replace(
    v_customer_definition, '\s+', ' ', 'g'
  );
  IF position('revisionSourceVersion' IN v_customer_normalized) = 0
     OR position('quotation_draft_revision' IN v_customer_normalized) = 0
     OR position(
          'source."id" = revision."sourceVersionId"'
          IN v_customer_normalized
        ) = 0
     OR position(
          'source."draftId" = qv."draftId"'
          IN v_customer_normalized
        ) = 0
     OR position(
          'source_draft."projectId" = pub."projectId"'
          IN v_customer_normalized
        ) = 0
     OR position(
          'source_pub."versionId" = source."id"'
          IN v_customer_normalized
        ) = 0
     OR position(
          'source_pub."projectId" = pub."projectId"'
          IN v_customer_normalized
        ) = 0 THEN
    RAISE EXCEPTION
      'customer publication read lacks a same-project/draft revision source binding'
      USING ERRCODE = '42883';
  END IF;

  IF position('quotation_draft_review' IN v_customer_normalized) > 0
     OR position('reviewerUserId' IN v_customer_normalized) > 0
     OR position('inputSnapshot' IN v_customer_normalized) > 0
     OR position('outputSnapshot' IN v_customer_normalized) > 0
     OR position('"note"' IN v_customer_normalized) > 0 THEN
    RAISE EXCEPTION
      'customer publication read exposes non-public quote data'
      USING ERRCODE = '23514';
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

  IF has_column_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_version"',
       'selectedProductId',
       'UPDATE'
     ) OR has_column_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_version"',
       'selectedSpecificationVersion',
       'UPDATE'
     ) OR has_column_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_version"',
       'selectedBrand',
       'UPDATE'
     ) OR has_column_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_version"',
       'selectedModelCode',
       'UPDATE'
     ) OR has_column_privilege(
       'elevator_sales_definer',
       'public."quotation_draft_version"',
       'selectedConfigurationCode',
       'UPDATE'
     ) THEN
    RAISE EXCEPTION 'selected configuration columns gained UPDATE privilege'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(
    'public."quotation_draft_version_guard"()'::regprocedure
  )
  INTO v_function_definition;
  IF v_function_definition IS NULL
     OR v_function_definition NOT LIKE '%selectedProductId%'
     OR v_function_definition NOT LIKE '%selectedSpecificationVersion%'
     OR v_function_definition NOT LIKE '%selectedBrand%'
     OR v_function_definition NOT LIKE '%selectedModelCode%'
     OR v_function_definition NOT LIKE '%selectedConfigurationCode%' THEN
    RAISE EXCEPTION 'quotation draft version guard does not protect selected configuration columns'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname =
        'quotation_draft_version_inherit_selected_configuration'
      AND tgrelid = 'public."quotation_draft_version"'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'quotation revision configuration inheritance trigger is missing'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname =
        'quotation_draft_version_inherit_selected_configuration'
      AND (
        p.proacl IS NULL
        OR EXISTS (
          SELECT 1
          FROM aclexplode(p.proacl) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'quotation revision configuration inheritance trigger leaks PUBLIC execute'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;
