-- Transactional default-ACL proof for the dedicated pg-boss owner.
-- Run as the approved DBA after 09. All schema/function changes roll back.

\set ON_ERROR_STOP on

BEGIN;

DO $identity$
BEGIN
  IF current_user NOT IN ('postgres', 'elevator_owner') THEN
    RAISE EXCEPTION
      'DBA/owner identity required for global default ACL probe, current_user=%',
      current_user
      USING ERRCODE = '42501';
  END IF;
END;
$identity$;

CREATE SCHEMA pgboss_global_acl_probe
  AUTHORIZATION "elevator_pgboss_owner";

SET LOCAL ROLE "elevator_pgboss_owner";

CREATE FUNCTION pgboss_global_acl_probe.no_public_execute_probe()
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS 'SELECT 1';

CREATE FUNCTION pgboss.no_public_execute_probe()
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS 'SELECT 1';

RESET ROLE;

DO $verify$
DECLARE
  v_global_probe oid :=
    'pgboss_global_acl_probe.no_public_execute_probe()'::regprocedure;
  v_pgboss_probe oid :=
    'pgboss.no_public_execute_probe()'::regprocedure;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) AS a
    WHERE p.oid = v_global_probe
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'global default probe function still grants PUBLIC EXECUTE'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) AS a
    WHERE p.oid = v_pgboss_probe
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'pgboss schema default probe function still grants PUBLIC EXECUTE'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       v_pgboss_probe,
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'elevator_worker_runtime_v2',
       v_pgboss_probe,
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       v_pgboss_probe,
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'pgboss schema default runtime grants are incorrect'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;

SELECT
  current_database() AS database_name,
  'GLOBAL_AND_SCHEMA_DEFAULT_ACL_PROBE_PASS' AS result,
  (
    SELECT count(*)
    FROM pg_default_acl AS d
    JOIN pg_roles AS r ON r.oid = d.defaclrole
    WHERE d.defaclnamespace = 0
      AND r.rolname = 'elevator_pgboss_owner'
      AND d.defaclobjtype = 'f'
  ) AS global_function_default_rows;

ROLLBACK;
