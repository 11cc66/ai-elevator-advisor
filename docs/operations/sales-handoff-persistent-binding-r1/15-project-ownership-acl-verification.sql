-- Read-only ACL verification for the project-ownership correction.
-- Run after the Controlled ACL closure and simulated Contract.

\set ON_ERROR_STOP on

DO $ownership_acl$
BEGIN
  IF has_table_privilege(
       'elevator_sales_definer', 'public."customer"', 'UPDATE'
     )
     OR has_any_column_privilege(
       'elevator_sales_definer', 'public."customer"', 'UPDATE'
     ) THEN
    RAISE EXCEPTION
      'sales definer must not have customer UPDATE privilege'
      USING ERRCODE = '42501';
  END IF;

  IF has_table_privilege(
       'elevator_web_runtime_v2', 'public."customer"', 'UPDATE'
     )
     OR has_any_column_privilege(
       'elevator_web_runtime_v2', 'public."customer"', 'UPDATE'
     ) THEN
    RAISE EXCEPTION
      'web runtime must not have customer UPDATE privilege'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_table_privilege(
       'elevator_sales_definer', 'public."customer"', 'SELECT'
     )
     OR NOT has_table_privilege(
       'elevator_sales_definer', 'public."customer"', 'INSERT'
     ) THEN
    RAISE EXCEPTION
      'sales definer is missing required customer SELECT/INSERT privilege'
      USING ERRCODE = '42501';
  END IF;
END;
$ownership_acl$;

SELECT
  has_table_privilege(
    'elevator_sales_definer', 'public."customer"', 'SELECT'
  ) AS definer_customer_select,
  has_table_privilege(
    'elevator_sales_definer', 'public."customer"', 'INSERT'
  ) AS definer_customer_insert,
  has_table_privilege(
    'elevator_sales_definer', 'public."customer"', 'UPDATE'
  ) AS definer_customer_table_update,
  has_any_column_privilege(
    'elevator_sales_definer', 'public."customer"', 'UPDATE'
  ) AS definer_customer_column_update,
  has_table_privilege(
    'elevator_web_runtime_v2', 'public."customer"', 'UPDATE'
  ) AS web_customer_table_update,
  has_any_column_privilege(
    'elevator_web_runtime_v2', 'public."customer"', 'UPDATE'
  ) AS web_customer_column_update;
