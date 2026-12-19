-- Read-only effective ACL snapshot for Web, Worker and Maintenance roles.
-- Run before and after 09b, then compare the normalized output.

\set ON_ERROR_STOP on

WITH target_roles(role_name) AS (
  VALUES
    ('elevator_web_runtime_v2'),
    ('elevator_worker_runtime_v2'),
    ('elevator_maintenance_runtime_v2')
),
schema_privileges(privilege_name) AS (
  VALUES ('USAGE'), ('CREATE')
),
table_privileges(privilege_name) AS (
  VALUES
    ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
    ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')
)
SELECT
  r.role_name,
  'SCHEMA' AS object_kind,
  n.nspname AS object_name,
  NULL::text AS column_name,
  p.privilege_name,
  has_schema_privilege(r.role_name, n.oid, p.privilege_name) AS allowed
FROM target_roles AS r
CROSS JOIN pg_namespace AS n
CROSS JOIN schema_privileges AS p
WHERE n.nspname IN (
  'public',
  'pgboss',
  'sales_security',
  'sales_command'
)
  AND has_schema_privilege(r.role_name, n.oid, p.privilege_name)

UNION ALL

SELECT
  r.role_name,
  'TABLE' AS object_kind,
  format('%I.%I', n.nspname, c.relname) AS object_name,
  NULL::text AS column_name,
  p.privilege_name,
  has_table_privilege(r.role_name, c.oid, p.privilege_name) AS allowed
FROM target_roles AS r
CROSS JOIN pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN table_privileges AS p
WHERE n.nspname IN ('public', 'pgboss')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND has_table_privilege(r.role_name, c.oid, p.privilege_name)

UNION ALL

SELECT
  r.role_name,
  'SEQUENCE' AS object_kind,
  format('%I.%I', n.nspname, c.relname) AS object_name,
  NULL::text AS column_name,
  p.privilege_name,
  has_sequence_privilege(r.role_name, c.oid, p.privilege_name) AS allowed
FROM target_roles AS r
CROSS JOIN pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN (
  VALUES ('USAGE'), ('SELECT'), ('UPDATE')
) AS p(privilege_name)
WHERE n.nspname IN ('public', 'pgboss')
  AND c.relkind = 'S'
  AND has_sequence_privilege(r.role_name, c.oid, p.privilege_name)

UNION ALL

SELECT
  r.role_name,
  'COLUMN' AS object_kind,
  format('%I.%I', n.nspname, c.relname) AS object_name,
  a.attname::text AS column_name,
  p.privilege_name,
  has_column_privilege(
    r.role_name, c.oid, a.attname, p.privilege_name
  ) AS allowed
FROM target_roles AS r
CROSS JOIN pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_attribute AS a
  ON a.attrelid = c.oid
 AND a.attnum > 0
 AND NOT a.attisdropped
CROSS JOIN (
  VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')
) AS p(privilege_name)
WHERE n.nspname IN ('public', 'pgboss')
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND has_column_privilege(
    r.role_name, c.oid, a.attname, p.privilege_name
  )

UNION ALL

SELECT
  r.role_name,
  'FUNCTION' AS object_kind,
  p.oid::regprocedure::text AS object_name,
  NULL::text AS column_name,
  'EXECUTE' AS privilege_name,
  has_function_privilege(r.role_name, p.oid, 'EXECUTE') AS allowed
FROM target_roles AS r
CROSS JOIN pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'pgboss', 'sales_security', 'sales_command')
  AND has_function_privilege(r.role_name, p.oid, 'EXECUTE')

ORDER BY
  role_name,
  object_kind,
  object_name,
  column_name NULLS FIRST,
  privilege_name;
