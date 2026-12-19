-- Read-only pg-boss ownership, ACL and schedule verification.
-- Shared verifier used through 11a (pre-bootstrap) and 11b (post-bootstrap).
-- Required psql variable: pgboss_verification_phase=pre|post

\set ON_ERROR_STOP on

SELECT set_config(
  'sales_upgrade.pgboss_verification_phase',
  :'pgboss_verification_phase',
  false
);

SELECT
  current_setting('sales_upgrade.pgboss_verification_phase')
    AS verification_phase,
  CASE
    WHEN to_regclass('pgboss.version') IS NULL THEN 'EMPTY'
    ELSE 'POPULATED'
  END AS pgboss_state,
  current_database() AS database_name,
  session_user AS session_role,
  current_user AS runtime_role;

DO $verify$
DECLARE
  v_bad text;
  v_table record;
  v_schedule_exists boolean;
  v_phase text := current_setting(
    'sales_upgrade.pgboss_verification_phase'
  );
BEGIN
  IF v_phase NOT IN ('pre', 'post') THEN
    RAISE EXCEPTION
      'pgboss verification phase must be pre or post'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_namespace AS n
    JOIN pg_roles AS r ON r.oid = n.nspowner
    WHERE n.nspname = 'pgboss'
      AND r.rolname = 'elevator_pgboss_owner'
  ) THEN
    RAISE EXCEPTION 'pgboss schema owner is not elevator_pgboss_owner'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname IN (
      'elevator_pgboss_owner',
      'elevator_pgboss_installer_login_v2'
    )
      AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'pg-boss owner/installer LOGIN is unexpectedly enabled'
      USING ERRCODE = '42501';
  END IF;

  IF pg_has_role(
       'elevator_web_runtime_v2',
       'elevator_pgboss_owner',
       'MEMBER'
     )
     OR pg_has_role(
       'elevator_worker_runtime_v2',
       'elevator_pgboss_owner',
       'MEMBER'
     )
     OR pg_has_role(
       'elevator_maintenance_runtime_v2',
       'elevator_pgboss_owner',
       'MEMBER'
     ) THEN
    RAISE EXCEPTION 'a runtime role is a member of elevator_pgboss_owner'
      USING ERRCODE = '42501';
  END IF;

  IF has_schema_privilege(
       'elevator_web_runtime_v2', 'pgboss', 'CREATE'
     )
     OR has_schema_privilege(
       'elevator_worker_runtime_v2', 'pgboss', 'CREATE'
     )
     OR has_schema_privilege(
       'elevator_maintenance_runtime_v2', 'pgboss', 'USAGE'
     ) THEN
    RAISE EXCEPTION 'runtime pg-boss schema privilege is too broad'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    WITH expected(objtype, grantee_name, privilege_name) AS (
      VALUES
        ('r', 'elevator_web_runtime_v2', 'SELECT'),
        ('r', 'elevator_web_runtime_v2', 'INSERT'),
        ('r', 'elevator_web_runtime_v2', 'UPDATE'),
        ('r', 'elevator_worker_runtime_v2', 'SELECT'),
        ('r', 'elevator_worker_runtime_v2', 'INSERT'),
        ('r', 'elevator_worker_runtime_v2', 'UPDATE'),
        ('r', 'elevator_worker_runtime_v2', 'DELETE'),
        ('S', 'elevator_web_runtime_v2', 'USAGE'),
        ('S', 'elevator_web_runtime_v2', 'SELECT'),
        ('S', 'elevator_worker_runtime_v2', 'USAGE'),
        ('S', 'elevator_worker_runtime_v2', 'SELECT'),
        ('f', 'elevator_web_runtime_v2', 'EXECUTE'),
        ('f', 'elevator_worker_runtime_v2', 'EXECUTE')
    )
    SELECT 1
    FROM expected AS e
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_default_acl AS d
      JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
      JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
      CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
      JOIN pg_roles AS grantee ON grantee.oid = a.grantee
      WHERE n.nspname = 'pgboss'
        AND owner_role.rolname = 'elevator_pgboss_owner'
        AND d.defaclobjtype = e.objtype
        AND grantee.rolname = e.grantee_name
        AND a.privilege_type = e.privilege_name
    )
  ) THEN
    RAISE EXCEPTION 'pgboss default ACL is incomplete'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
    WHERE n.nspname = 'pgboss'
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'pgboss default ACL exposes PUBLIC'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
    WHERE d.defaclnamespace = 0
      AND owner_role.rolname = 'elevator_pgboss_owner'
      AND d.defaclobjtype = 'f'
  ) OR EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
    CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
    WHERE d.defaclnamespace = 0
      AND owner_role.rolname = 'elevator_pgboss_owner'
      AND d.defaclobjtype = 'f'
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'pgboss owner global function default ACL exposes PUBLIC'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
    JOIN pg_namespace AS pgboss_ns ON pgboss_ns.nspname = 'pgboss'
    WHERE owner_role.rolname = 'elevator_maintenance_runtime_v2'
      AND (
        d.defaclnamespace = 0
        OR d.defaclnamespace <> pgboss_ns.oid
      )
  ) THEN
    RAISE EXCEPTION 'Maintenance default ACL remains outside pgboss'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_namespace AS n
    CROSS JOIN LATERAL aclexplode(
      COALESCE(n.nspacl, acldefault('n', n.nspowner))
    ) AS a
    WHERE n.nspname = 'pgboss'
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'pgboss schema ACL exposes PUBLIC'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.relname
  INTO v_bad
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_roles AS r ON r.oid = c.relowner
  WHERE n.nspname = 'pgboss'
    AND c.relkind IN ('r', 'p', 'f', 'S')
    AND r.rolname <> 'elevator_pgboss_owner'
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'pgboss object % is not owned by elevator_pgboss_owner',
      v_bad USING ERRCODE = '42501';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_roles AS r ON r.oid = p.proowner
  WHERE n.nspname = 'pgboss'
    AND r.rolname <> 'elevator_pgboss_owner'
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'pgboss function % is not owned by elevator_pgboss_owner',
      v_bad USING ERRCODE = '42501';
  END IF;

  FOR v_table IN
    SELECT c.oid, c.relname
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f')
  LOOP
    IF NOT has_table_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'SELECT'
       )
       OR NOT has_table_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'INSERT'
       )
       OR NOT has_table_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'UPDATE'
       )
       OR has_table_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'DELETE'
       )
       OR has_table_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'TRUNCATE'
       )
       OR NOT has_table_privilege(
         'elevator_worker_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'DELETE'
       )
       OR has_table_privilege(
         'elevator_worker_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'TRUNCATE'
       )
       OR has_table_privilege(
         'elevator_maintenance_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'SELECT'
       )
       OR EXISTS (
         SELECT 1
         FROM pg_class AS c
         CROSS JOIN LATERAL aclexplode(
           COALESCE(c.relacl, '{}'::aclitem[])
         ) AS a
         WHERE c.oid = v_table.oid
           AND a.grantee = 0
       ) THEN
      RAISE EXCEPTION 'pgboss table % ACL mismatch', v_table.relname
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  FOR v_table IN
    SELECT c.oid, c.relname
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgboss'
      AND c.relkind = 'S'
  LOOP
    IF NOT has_sequence_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'USAGE'
       )
       OR NOT has_sequence_privilege(
         'elevator_web_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'SELECT'
       )
       OR NOT has_sequence_privilege(
         'elevator_worker_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'USAGE'
       )
       OR NOT has_sequence_privilege(
         'elevator_worker_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'SELECT'
       )
       OR has_sequence_privilege(
         'elevator_maintenance_runtime_v2',
         format('pgboss.%I', v_table.relname),
         'USAGE'
       )
       OR EXISTS (
         SELECT 1
         FROM pg_class AS c
         CROSS JOIN LATERAL aclexplode(
           COALESCE(c.relacl, '{}'::aclitem[])
         ) AS a
         WHERE c.oid = v_table.oid
           AND a.grantee = 0
       ) THEN
      RAISE EXCEPTION 'pgboss sequence % ACL mismatch', v_table.relname
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  FOR v_table IN
    SELECT p.oid, p.oid::regprocedure::text AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pgboss'
  LOOP
    IF NOT has_function_privilege(
         'elevator_web_runtime_v2',
         v_table.oid,
         'EXECUTE'
       )
       OR NOT has_function_privilege(
         'elevator_worker_runtime_v2',
         v_table.oid,
         'EXECUTE'
       )
       OR has_function_privilege(
         'elevator_maintenance_runtime_v2',
         v_table.oid,
         'EXECUTE'
       )
       OR EXISTS (
         SELECT 1
         FROM pg_proc AS p
         CROSS JOIN LATERAL aclexplode(
           COALESCE(p.proacl, acldefault('f', p.proowner))
         ) AS a
         WHERE p.oid = v_table.oid
           AND a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'pgboss function % ACL mismatch', v_table.signature
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF v_phase = 'post' AND to_regclass('pgboss.version') IS NOT NULL THEN
    EXECUTE $schedule$
      SELECT EXISTS (
        SELECT 1 FROM pgboss.schedule
        WHERE name = 'file-maintenance'
          AND key = 'regular-file-maintenance'
          AND cron = '*/15 * * * *'
      )
    $schedule$
    INTO v_schedule_exists;
    IF NOT v_schedule_exists THEN
      RAISE EXCEPTION 'file-maintenance schedule is missing'
        USING ERRCODE = '55000';
    END IF;
  END IF;
END;
$verify$;

SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'pgboss' AND c.relkind IN ('r', 'p', 'f')) AS table_count,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'pgboss' AND c.relkind = 'S') AS sequence_count,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'pgboss') AS function_count;
