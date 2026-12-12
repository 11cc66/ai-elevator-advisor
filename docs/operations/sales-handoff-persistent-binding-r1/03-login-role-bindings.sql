-- DBA-only LOGIN-to-runtime binding.
-- Passwords are provisioned separately from an approved secret manager.
-- Production pg_hba.conf must require scram-sha-256 for these LOGIN roles.
-- Do not place passwords in this file, Git, shell history or logs.

\set ON_ERROR_STOP on

SELECT 'CREATE ROLE "elevator_web_login_v2" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_login_v2')
\gexec

SELECT 'CREATE ROLE "elevator_worker_login_v2" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_login_v2')
\gexec

SELECT 'CREATE ROLE "elevator_migration_login_v2" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_migration_login_v2')
\gexec

SELECT 'CREATE ROLE "elevator_maintenance_login_v2" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_login_v2')
\gexec

SELECT 'CREATE ROLE "elevator_pgboss_installer_login_v2" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_pgboss_installer_login_v2')
\gexec

ALTER ROLE "elevator_migration_login_v2" NOLOGIN;
ALTER ROLE "elevator_pgboss_installer_login_v2" NOLOGIN;

REVOKE "elevator_pgboss_owner"
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

GRANT "elevator_web_runtime_v2" TO "elevator_web_login_v2"
  WITH INHERIT FALSE, SET TRUE;
GRANT "elevator_worker_runtime_v2" TO "elevator_worker_login_v2"
  WITH INHERIT FALSE, SET TRUE;
GRANT "elevator_owner" TO "elevator_migration_login_v2"
  WITH INHERIT FALSE, SET TRUE;
GRANT "elevator_maintenance_runtime_v2" TO "elevator_maintenance_login_v2"
  WITH INHERIT FALSE, SET TRUE;
GRANT "elevator_pgboss_owner" TO "elevator_pgboss_installer_login_v2"
  WITH INHERIT FALSE, SET TRUE;

ALTER ROLE "elevator_web_login_v2"
  SET role = 'elevator_web_runtime_v2';
ALTER ROLE "elevator_worker_login_v2"
  SET role = 'elevator_worker_runtime_v2';
ALTER ROLE "elevator_migration_login_v2"
  SET role = 'elevator_owner';
ALTER ROLE "elevator_maintenance_login_v2"
  SET role = 'elevator_maintenance_runtime_v2';
ALTER ROLE "elevator_pgboss_installer_login_v2"
  SET role = 'elevator_pgboss_owner';

DO $connect$
DECLARE
  v_database text := current_database();
BEGIN
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', v_database);
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO %s',
    v_database,
    '"elevator_web_login_v2", "elevator_worker_login_v2", ' ||
    '"elevator_migration_login_v2", "elevator_maintenance_login_v2", ' ||
    '"elevator_pgboss_installer_login_v2"'
  );
END;
$connect$;

DO $verify$
BEGIN
  IF NOT pg_has_role(
    'elevator_web_login_v2',
    'elevator_web_runtime_v2',
    'SET'
  ) OR pg_has_role(
    'elevator_web_login_v2',
    'elevator_owner',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'invalid Web LOGIN role binding'
      USING ERRCODE = '42501';
  END IF;
  IF NOT pg_has_role(
    'elevator_worker_login_v2',
    'elevator_worker_runtime_v2',
    'SET'
  ) OR pg_has_role(
    'elevator_worker_login_v2',
    'elevator_owner',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'invalid Worker LOGIN role binding'
      USING ERRCODE = '42501';
  END IF;
  IF NOT pg_has_role(
    'elevator_maintenance_login_v2',
    'elevator_maintenance_runtime_v2',
    'SET'
  ) OR pg_has_role(
    'elevator_maintenance_login_v2',
    'elevator_owner',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'invalid Maintenance LOGIN role binding'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'elevator_migration_login_v2'
      AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'migration LOGIN must remain NOLOGIN outside its window'
      USING ERRCODE = '42501';
  END IF;
  IF NOT pg_has_role(
    'elevator_pgboss_installer_login_v2',
    'elevator_pgboss_owner',
    'SET'
  ) OR pg_has_role(
    'elevator_pgboss_installer_login_v2',
    'elevator_owner',
    'MEMBER'
  ) THEN
    RAISE EXCEPTION 'invalid pg-boss installer LOGIN role binding'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname = 'elevator_pgboss_installer_login_v2'
      AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'pg-boss installer LOGIN must remain NOLOGIN outside its window'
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
    RAISE EXCEPTION 'runtime role must not inherit pg-boss owner'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;
