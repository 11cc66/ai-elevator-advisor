-- Post-migration ownership completeness check.
-- Run after migrations 9-20 and before controlled security objects.
-- Required psql variables:
--   expected_database
--   expected_migration_count

\set ON_ERROR_STOP on

SELECT set_config(
  'sales_upgrade.expected_database',
  :'expected_database',
  false
);
SELECT set_config(
  'sales_upgrade.expected_migration_count',
  :'expected_migration_count',
  false
);

DO $post_migration_ownership$
DECLARE
  v_bad text;
  v_finished integer;
BEGIN
  IF current_database() IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database') THEN
    RAISE EXCEPTION 'database identity mismatch' USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT r.rolname
    FROM pg_database AS d
    JOIN pg_roles AS r ON r.oid = d.datdba
    WHERE d.datname = current_database()
  ) IS DISTINCT FROM 'elevator_owner' THEN
    RAISE EXCEPTION 'database owner is not elevator_owner'
      USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT r.rolname
    FROM pg_namespace AS n
    JOIN pg_roles AS r ON r.oid = n.nspowner
    WHERE n.nspname = 'public'
  ) IS DISTINCT FROM 'elevator_owner' THEN
    RAISE EXCEPTION 'public schema owner is not elevator_owner'
      USING ERRCODE = '42501';
  END IF;

  SELECT count(*)
  INTO v_finished
  FROM public._prisma_migrations
  WHERE finished_at IS NOT NULL
    AND rolled_back_at IS NULL;
  IF v_finished <> current_setting(
       'sales_upgrade.expected_migration_count'
     )::integer THEN
    RAISE EXCEPTION
      'finished migration count is %, expected %',
      v_finished,
      current_setting('sales_upgrade.expected_migration_count')
      USING ERRCODE = '55000';
  END IF;

  SELECT c.relname
  INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND r.rolname <> 'elevator_owner'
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
      'public relation % is not owned by elevator_owner', v_bad
      USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  WHERE n.nspname = 'public'
    AND r.rolname <> 'elevator_owner'
    AND NOT EXISTS (
      SELECT 1
      FROM pg_depend AS d
      WHERE d.classid = 'pg_proc'::regclass
        AND d.objid = p.oid
        AND d.deptype = 'e'
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'public function % is not owned by elevator_owner', v_bad
      USING ERRCODE = '42501';
  END IF;

  SELECT t.oid::regtype::text
  INTO v_bad
  FROM pg_type AS t
  JOIN pg_namespace AS n ON n.oid = t.typnamespace
  JOIN pg_roles AS r ON r.oid = t.typowner
  WHERE n.nspname = 'public'
    AND t.typtype IN ('e', 'd', 'c', 'r')
    AND t.typelem = 0
    AND r.rolname <> 'elevator_owner'
    AND NOT EXISTS (
      SELECT 1
      FROM pg_depend AS d
      WHERE d.classid = 'pg_type'::regclass
        AND d.objid = t.oid
        AND d.deptype = 'e'
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION
      'public type % is not owned by elevator_owner', v_bad
      USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public."sales_handoff_project_context_key"') IS NULL THEN
    RAISE EXCEPTION 'exact-context SalesHandoff index is missing'
      USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'selection_run'
      AND column_name = 'requirementProjectId'
      AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'selection_run.requirementProjectId is still nullable'
      USING ERRCODE = '55000';
  END IF;
END;
$post_migration_ownership$;

SELECT current_database() AS database_name,
       pg_get_userbyid(datdba) AS database_owner,
       (
         SELECT count(*)
         FROM public._prisma_migrations
         WHERE finished_at IS NOT NULL
           AND rolled_back_at IS NULL
       ) AS finished_migrations
FROM pg_database
WHERE datname = current_database();
