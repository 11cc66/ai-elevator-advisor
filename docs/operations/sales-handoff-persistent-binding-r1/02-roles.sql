-- Cluster-scoped role provisioning. Run only with an approved DBA identity.
-- LOGIN principals and default-role bindings are in
-- 03-login-role-bindings.sql. Passwords remain outside the repository.

\set ON_ERROR_STOP on

SELECT 'CREATE ROLE "elevator_owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_owner')
\gexec

SELECT 'CREATE ROLE "elevator_migration" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_migration')
\gexec

SELECT 'CREATE ROLE "elevator_sales_definer" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
\gexec

SELECT 'CREATE ROLE "elevator_web_runtime_v2" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
\gexec

SELECT 'CREATE ROLE "elevator_worker_runtime_v2" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
\gexec

SELECT 'CREATE ROLE "elevator_maintenance_runtime_v2" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2')
\gexec

SELECT 'CREATE ROLE "elevator_pgboss_owner" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_pgboss_owner')
\gexec
