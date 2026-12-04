-- Pre-migration ownership transfer.
-- Run as the controlled-window DBA before enabling the migration LOGIN.
-- Required psql variables:
--   expected_database
--   expected_legacy_owner
--
-- This file must work on the Phase 3.5 eight-migration shape and therefore
-- transfers existing public objects dynamically instead of listing tables
-- that do not exist until later migrations.

\set ON_ERROR_STOP on

SELECT set_config(
  'sales_upgrade.expected_database',
  :'expected_database',
  false
);
SELECT set_config(
  'sales_upgrade.expected_legacy_owner',
  :'expected_legacy_owner',
  false
);

DO $precheck$
DECLARE
  v_database_owner text;
  v_public_owner text;
BEGIN
  IF current_database() IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database') THEN
    RAISE EXCEPTION
      'database identity mismatch: current=%, expected=%',
      current_database(),
      current_setting('sales_upgrade.expected_database')
      USING ERRCODE = '42501';
  END IF;

  SELECT r.rolname
  INTO v_database_owner
  FROM pg_database AS d
  JOIN pg_roles AS r ON r.oid = d.datdba
  WHERE d.datname = current_database();

  IF v_database_owner NOT IN (
    current_setting('sales_upgrade.expected_legacy_owner'),
    'elevator_owner'
  ) THEN
    RAISE EXCEPTION
      'unexpected database owner: %', v_database_owner
      USING ERRCODE = '42501';
  END IF;

  SELECT r.rolname
  INTO v_public_owner
  FROM pg_namespace AS n
  JOIN pg_roles AS r ON r.oid = n.nspowner
  WHERE n.nspname = 'public';

  IF v_public_owner IS NULL OR v_public_owner NOT IN (
    current_setting('sales_upgrade.expected_legacy_owner'),
    'elevator_owner',
    'pg_database_owner'
  ) THEN
    RAISE EXCEPTION
      'unexpected public schema owner: %', v_public_owner
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public._prisma_migrations') IS NULL THEN
    RAISE EXCEPTION
      'public._prisma_migrations is missing'
      USING ERRCODE = '42P01';
  END IF;
END;
$precheck$;

SELECT format(
  'ALTER DATABASE %I OWNER TO "elevator_owner"',
  current_database()
)
WHERE (
  SELECT r.rolname
  FROM pg_database AS d
  JOIN pg_roles AS r ON r.oid = d.datdba
  WHERE d.datname = current_database()
) = current_setting('sales_upgrade.expected_legacy_owner')
\gexec

ALTER SCHEMA public OWNER TO "elevator_owner";

DO $transfer_existing_objects$
DECLARE
  v_object record;
BEGIN
  FOR v_object IN
    SELECT c.oid, c.relname, c.relkind
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_roles AS r ON r.oid = c.relowner
    WHERE n.nspname = 'public'
      AND r.rolname = current_setting('sales_upgrade.expected_legacy_owner')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.classid = 'pg_class'::regclass
          AND d.objid = c.oid
          AND d.deptype = 'e'
      )
  LOOP
    IF v_object.relkind = 'S' THEN
      EXECUTE format(
        'ALTER SEQUENCE public.%I OWNER TO "elevator_owner"',
        v_object.relname
      );
    ELSIF v_object.relkind = 'v' THEN
      EXECUTE format(
        'ALTER VIEW public.%I OWNER TO "elevator_owner"',
        v_object.relname
      );
    ELSIF v_object.relkind = 'm' THEN
      EXECUTE format(
        'ALTER MATERIALIZED VIEW public.%I OWNER TO "elevator_owner"',
        v_object.relname
      );
    ELSE
      EXECUTE format(
        'ALTER TABLE public.%I OWNER TO "elevator_owner"',
        v_object.relname
      );
    END IF;
  END LOOP;

  FOR v_object IN
    SELECT p.oid, p.oid::regprocedure AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE n.nspname = 'public'
      AND r.rolname = current_setting('sales_upgrade.expected_legacy_owner')
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format(
      'ALTER FUNCTION %s OWNER TO "elevator_owner"',
      v_object.signature
    );
  END LOOP;

  FOR v_object IN
    SELECT t.oid, t.oid::regtype AS type_name
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    JOIN pg_roles AS r ON r.oid = t.typowner
    WHERE n.nspname = 'public'
      AND r.rolname = current_setting('sales_upgrade.expected_legacy_owner')
      AND t.typtype IN ('e', 'd', 'c', 'r')
      AND t.typelem = 0
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend AS d
        WHERE d.classid = 'pg_type'::regclass
          AND d.objid = t.oid
          AND d.deptype = 'e'
      )
  LOOP
    EXECUTE format(
      'ALTER TYPE %s OWNER TO "elevator_owner"',
      v_object.type_name
    );
  END LOOP;
END;
$transfer_existing_objects$;

DO $postcheck$
DECLARE
  v_bad text;
BEGIN
  IF (
    SELECT r.rolname
    FROM pg_database AS d
    JOIN pg_roles AS r ON r.oid = d.datdba
    WHERE d.datname = current_database()
  ) IS DISTINCT FROM 'elevator_owner' THEN
    RAISE EXCEPTION
      'database owner was not transferred to elevator_owner'
      USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT r.rolname
    FROM pg_namespace AS n
    JOIN pg_roles AS r ON r.oid = n.nspowner
    WHERE n.nspname = 'public'
  ) IS DISTINCT FROM 'elevator_owner' THEN
    RAISE EXCEPTION
      'public schema owner was not transferred to elevator_owner'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.relname
  INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE n.nspname = 'public'
    AND r.rolname = current_setting('sales_upgrade.expected_legacy_owner')
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_depend AS d
      WHERE d.classid = 'pg_class'::regclass
        AND d.objid = c.oid
        AND d.deptype = 'e'
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'public relation % remains owned by legacy owner', v_bad
      USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT r.rolname
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_roles AS r ON r.oid = c.relowner
    WHERE n.nspname = 'public'
      AND c.oid = 'public._prisma_migrations'::regclass
  ) IS DISTINCT FROM 'elevator_owner' THEN
    RAISE EXCEPTION
      '_prisma_migrations must be owned by elevator_owner'
      USING ERRCODE = '42501';
  END IF;
END;
$postcheck$;

SELECT current_database() AS database_name,
       pg_get_userbyid(datdba) AS database_owner,
       (
         SELECT pg_get_userbyid(n.nspowner)
         FROM pg_namespace AS n
         WHERE n.nspname = 'public'
       ) AS public_owner,
       (
         SELECT pg_get_userbyid(c.relowner)
         FROM pg_class AS c
         WHERE c.oid = 'public._prisma_migrations'::regclass
       ) AS migration_ledger_owner
FROM pg_database
WHERE datname = current_database();
