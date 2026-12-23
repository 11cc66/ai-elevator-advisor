-- Formal legacy pg-boss ownership migration.
-- Run as the controlled-window DBA after 09-less role provisioning and before
-- 09-formal-runtime-acl.sql. Required psql variables:
--   expected_database
--   expected_pgboss_schema
--   expected_legacy_owner
--
-- The transfer is ownership-only. Queue, schedule, warning and job history are
-- preserved. This script never deletes or truncates pgboss objects.

\set ON_ERROR_STOP on

SELECT set_config(
  'sales_upgrade.expected_database',
  :'expected_database',
  false
);
SELECT set_config(
  'sales_upgrade.expected_pgboss_schema',
  :'expected_pgboss_schema',
  false
);
SELECT set_config(
  'sales_upgrade.expected_legacy_owner',
  :'expected_legacy_owner',
  false
);

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $legacy_pgboss_ownership$
DECLARE
  v_schema name := current_setting(
    'sales_upgrade.expected_pgboss_schema'
  );
  v_owner text;
  v_object record;
  v_bad text;
BEGIN
  IF current_database() IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database') THEN
    RAISE EXCEPTION 'database identity mismatch' USING ERRCODE = '42501';
  END IF;
  IF v_schema IS DISTINCT FROM 'pgboss' THEN
    RAISE EXCEPTION 'only the pgboss schema is in scope'
      USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'elevator_pgboss_owner'
  ) THEN
    RAISE EXCEPTION 'elevator_pgboss_owner is missing'
      USING ERRCODE = '42704';
  END IF;

  SELECT r.rolname
  INTO v_owner
  FROM pg_namespace AS n
  JOIN pg_roles AS r ON r.oid = n.nspowner
  WHERE n.nspname = v_schema;

  IF v_owner IS NULL THEN
    RETURN;
  END IF;
  IF v_owner NOT IN (
    current_setting('sales_upgrade.expected_legacy_owner'),
    'elevator_pgboss_owner'
  ) THEN
    RAISE EXCEPTION
      'unexpected pgboss schema owner: %', v_owner
      USING ERRCODE = '42501';
  END IF;

  IF v_owner = current_setting('sales_upgrade.expected_legacy_owner') THEN
    EXECUTE format(
      'ALTER SCHEMA %I OWNER TO "elevator_pgboss_owner"',
      v_schema
    );
  END IF;

  FOR v_object IN
    SELECT c.oid, c.relname, c.relkind
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_roles AS r ON r.oid = c.relowner
    WHERE n.nspname = v_schema
      AND r.rolname = current_setting(
        'sales_upgrade.expected_legacy_owner'
      )
      AND c.relkind IN ('r', 'p', 'f', 'S')
  LOOP
    IF v_object.relkind = 'S' THEN
      EXECUTE format(
        'ALTER SEQUENCE %I.%I OWNER TO "elevator_pgboss_owner"',
        v_schema, v_object.relname
      );
    ELSE
      EXECUTE format(
        'ALTER TABLE %I.%I OWNER TO "elevator_pgboss_owner"',
        v_schema, v_object.relname
      );
    END IF;
  END LOOP;

  FOR v_object IN
    SELECT p.oid, p.oid::regprocedure AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE n.nspname = v_schema
      AND r.rolname = current_setting(
        'sales_upgrade.expected_legacy_owner'
      )
  LOOP
    EXECUTE format(
      'ALTER FUNCTION %s OWNER TO "elevator_pgboss_owner"',
      v_object.signature
    );
  END LOOP;

  FOR v_object IN
    SELECT t.oid, t.oid::regtype AS type_name
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    JOIN pg_roles AS r ON r.oid = t.typowner
    WHERE n.nspname = v_schema
      AND r.rolname = current_setting(
        'sales_upgrade.expected_legacy_owner'
      )
      AND t.typtype IN ('e', 'd', 'c', 'r')
      AND t.typelem = 0
  LOOP
    EXECUTE format(
      'ALTER TYPE %s OWNER TO "elevator_pgboss_owner"',
      v_object.type_name
    );
  END LOOP;

  SELECT c.relname
  INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE n.nspname = v_schema
    AND c.relkind IN ('r', 'p', 'f', 'S')
    AND r.rolname <> 'elevator_pgboss_owner'
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'pgboss relation % is not owned by elevator_pgboss_owner', v_bad
      USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  WHERE n.nspname = v_schema
    AND r.rolname <> 'elevator_pgboss_owner'
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'pgboss function % is not owned by elevator_pgboss_owner', v_bad
      USING ERRCODE = '42501';
  END IF;
END;
$legacy_pgboss_ownership$;

SELECT
  CASE
    WHEN to_regclass('pgboss.version') IS NULL THEN 'EMPTY'
    ELSE 'POPULATED'
  END AS pgboss_state,
  (
    SELECT pg_get_userbyid(n.nspowner)
    FROM pg_namespace AS n
    WHERE n.nspname = 'pgboss'
  ) AS schema_owner,
  (
    SELECT count(*)
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f')
  ) AS table_count,
  (
    SELECT count(*)
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pgboss'
  ) AS function_count;

COMMIT;
