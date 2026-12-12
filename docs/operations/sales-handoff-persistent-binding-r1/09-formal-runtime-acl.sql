-- Formal non-sales runtime ACL and pg-boss ownership boundary.
-- Run as the approved DBA with membership in both elevator_owner and
-- elevator_pgboss_owner (or a superuser during a controlled change window)
-- after 02/03 and before application cutover. elevator_owner alone cannot
-- transfer or manage objects owned by elevator_pgboss_owner.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_pgboss_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_login_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_login_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_migration_login_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_login_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_pgboss_installer_login_v2')
  THEN
    RAISE EXCEPTION 'required runtime or LOGIN role is missing'
      USING ERRCODE = '42704';
  END IF;
END;
$roles$;

DO $ownership$
DECLARE
  v_bad text;
BEGIN
  IF (
    SELECT n.nspname = 'public' AND r.rolname = 'elevator_owner'
    FROM pg_namespace n
    JOIN pg_roles r ON r.oid = n.nspowner
    WHERE n.nspname = 'public'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'public schema is not owned by elevator_owner';
  END IF;

  SELECT c.relname
  INTO v_bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_roles r ON r.oid = c.relowner
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND c.relname IN (
      '_prisma_migrations', 'system_metadata', 'user', 'session', 'account',
      'verification', 'role', 'permission', 'role_permission', 'user_role',
      'customer', 'project', 'building', 'installation_unit', 'file',
      'file_version', 'file_upload_intent', 'file_upload_attempt',
      'storage_object_lifecycle', 'storage_object_operation',
      'storage_object_binding', 'file_extraction',
      'extraction_text_block', 'extraction_field',
      'extraction_field_review', 'file_security_event', 'audit_log',
      'advisor_conversation', 'advisor_message', 'building_requirement',
      'requirement_revision', 'product_manufacturer', 'product_brand',
      'product_model', 'product_specification', 'product_price',
      'selection_run', 'selection_recommendation', 'sales_handoff',
      'sales_follow_up_note'
    )
    AND r.rolname <> 'elevator_owner'
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'application table % is not owned by elevator_owner',
      v_bad USING ERRCODE = '55000';
  END IF;
END;
$ownership$;

CREATE SCHEMA IF NOT EXISTS pgboss
  AUTHORIZATION "elevator_pgboss_owner";

-- Handles both an empty schema and a v2 installation owned by Maintenance.
DO $pgboss_object_ownership$
DECLARE
  v_object record;
  v_owner text;
BEGIN
  SELECT r.rolname
  INTO v_owner
  FROM pg_namespace AS n
  JOIN pg_roles AS r ON r.oid = n.nspowner
  WHERE n.nspname = 'pgboss';
  IF v_owner NOT IN (
    'elevator_pgboss_owner',
    'elevator_maintenance_runtime_v2'
  ) THEN
    RAISE EXCEPTION
      'unexpected pre-existing pgboss schema owner: %', v_owner
      USING ERRCODE = '42501';
  END IF;
  IF v_owner <> 'elevator_pgboss_owner' THEN
    EXECUTE
      'ALTER SCHEMA pgboss OWNER TO "elevator_pgboss_owner"';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_roles AS r ON r.oid = c.relowner
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f', 'S')
      AND r.rolname NOT IN (
        'elevator_pgboss_owner',
        'elevator_maintenance_runtime_v2'
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE n.nspname = 'pgboss'
      AND r.rolname NOT IN (
        'elevator_pgboss_owner',
        'elevator_maintenance_runtime_v2'
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    JOIN pg_roles AS r ON r.oid = t.typowner
    WHERE n.nspname = 'pgboss'
      AND t.typtype = 'e'
      AND r.rolname NOT IN (
        'elevator_pgboss_owner',
        'elevator_maintenance_runtime_v2'
      )
  ) THEN
    RAISE EXCEPTION
      'pgboss contains an object with an unexpected owner'
      USING ERRCODE = '42501';
  END IF;

  FOR v_object IN
    SELECT c.relname, c.relkind
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f', 'S')
  LOOP
    IF v_object.relkind IN ('r', 'p', 'f') THEN
      EXECUTE format(
        'ALTER TABLE pgboss.%I OWNER TO "elevator_pgboss_owner"',
        v_object.relname
      );
    ELSIF v_object.relkind = 'S' THEN
      EXECUTE format(
        'ALTER SEQUENCE pgboss.%I OWNER TO "elevator_pgboss_owner"',
        v_object.relname
      );
    END IF;
  END LOOP;

  FOR v_object IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pgboss'
  LOOP
    EXECUTE format(
      'ALTER FUNCTION %s OWNER TO "elevator_pgboss_owner"',
      v_object.signature
    );
  END LOOP;

  FOR v_object IN
    SELECT t.oid::regtype AS type_name
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    WHERE n.nspname = 'pgboss'
      AND t.typtype = 'e'
  LOOP
    EXECUTE format(
      'ALTER TYPE %s OWNER TO "elevator_pgboss_owner"',
      v_object.type_name
    );
  END LOOP;
END;
$pgboss_object_ownership$;

REVOKE CREATE ON SCHEMA public
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT USAGE ON SCHEMA public
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
   "elevator_maintenance_runtime_v2";

REVOKE ALL ON SCHEMA pgboss
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2",
     "elevator_pgboss_installer_login_v2";
GRANT USAGE ON SCHEMA pgboss
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
REVOKE ALL ON ALL TABLES IN SCHEMA pgboss
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2",
     "elevator_pgboss_installer_login_v2";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA pgboss
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2",
     "elevator_pgboss_installer_login_v2";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pgboss
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2",
     "elevator_pgboss_installer_login_v2";

REVOKE ALL ON ALL TABLES IN SCHEMA public
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

-- Better Auth and request identity.
GRANT SELECT ON
  public."user",
  public."account"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT, UPDATE, DELETE ON public."session"
TO "elevator_web_runtime_v2";

-- RBAC reads. Worker needs the same effective permission evaluation.
GRANT SELECT ON
  public."role",
  public."role_permission",
  public."user_role"
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";

-- Customer project, advisor and catalog paths.
GRANT SELECT, INSERT ON public."customer"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON public."project", public."building",
  public."installation_unit"
TO "elevator_web_runtime_v2";
GRANT UPDATE ("id") ON public."project"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON
  public."advisor_conversation",
  public."advisor_message",
  public."building_requirement",
  public."requirement_revision",
  public."selection_run",
  public."selection_recommendation"
TO "elevator_web_runtime_v2";
GRANT UPDATE ("updatedAt") ON public."advisor_conversation"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON
  public."product_manufacturer",
  public."product_brand",
  public."product_model",
  public."product_specification",
  public."product_price"
TO "elevator_web_runtime_v2";
GRANT UPDATE (
  "name", "description", "applicableScenarios", "verificationStatus",
  "sourceReference", "updatedAt"
) ON public."product_model"
TO "elevator_web_runtime_v2";

-- Shared audit and health metadata.
GRANT SELECT, INSERT ON public."audit_log"
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
   "elevator_maintenance_runtime_v2";
GRANT SELECT ON public."system_metadata"
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
GRANT SELECT, INSERT, UPDATE ON public."system_metadata"
TO "elevator_maintenance_runtime_v2";

-- File lifecycle paths actually exercised by Web.
GRANT SELECT, INSERT ON public."file"
TO "elevator_web_runtime_v2";
GRANT UPDATE ("currentVersionId", "updatedAt") ON public."file"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON public."file_version"
TO "elevator_web_runtime_v2";
GRANT UPDATE (
  "integrityStatus", "lastIntegrityVerifiedAt", "recognitionStatus",
  "updatedAt"
) ON public."file_version"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT, UPDATE ON
  public."file_upload_intent",
  public."file_upload_attempt",
  public."storage_object_lifecycle",
  public."storage_object_operation",
  public."storage_object_binding"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON public."file_extraction"
TO "elevator_web_runtime_v2";
GRANT SELECT ON
  public."extraction_text_block",
  public."extraction_field"
TO "elevator_web_runtime_v2";
-- The append-only field-review trigger takes a row lock on the parent field.
-- Grant only the key column needed for that lock; the immutable-row trigger
-- still rejects every UPDATE.
GRANT UPDATE ("id") ON public."extraction_field"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON public."extraction_field_review"
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT ON public."file_security_event"
TO "elevator_web_runtime_v2";

-- Worker processing and file audit path.
GRANT SELECT ON
  public."user",
  public."file",
  public."file_upload_intent",
  public."file_upload_attempt",
  public."storage_object_binding",
  public."storage_object_lifecycle",
  public."storage_object_operation"
TO "elevator_worker_runtime_v2";
GRANT SELECT, UPDATE ON
  public."file_version",
  public."file_extraction"
TO "elevator_worker_runtime_v2";
GRANT INSERT ON
  public."extraction_text_block",
  public."extraction_field",
  public."file_security_event"
TO "elevator_worker_runtime_v2";

-- Isolated maintenance path currently implemented by the Worker process.
GRANT SELECT, UPDATE ON
  public."file_version",
  public."file_extraction"
TO "elevator_maintenance_runtime_v2";
GRANT SELECT ON
  public."file_upload_intent",
  public."file_upload_attempt",
  public."storage_object_binding",
  public."storage_object_lifecycle",
  public."storage_object_operation"
TO "elevator_maintenance_runtime_v2";
GRANT INSERT ON public."audit_log"
TO "elevator_maintenance_runtime_v2";

-- Synthetic sales tables remain command-only.
REVOKE ALL ON public."sales_handoff", public."sales_follow_up_note",
  public."sales_handoff_review_snapshot",
  public."sales_handoff_review_snapshot_item"
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

-- pg-boss runtime uses its own schema. DDL remains installer/owner-only.
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA pgboss
TO "elevator_web_runtime_v2";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss
TO "elevator_worker_runtime_v2";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";

ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES
TO "elevator_worker_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
GRANT SELECT, INSERT, UPDATE ON TABLES
TO "elevator_web_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
GRANT USAGE, SELECT ON SEQUENCES
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
GRANT EXECUTE ON FUNCTIONS
TO "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
-- The dedicated pg-boss owner may create objects outside the pgboss schema
-- during package upgrades. PostgreSQL otherwise grants PUBLIC EXECUTE by
-- default for every newly created function in any schema.
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner"
REVOKE EXECUTE ON FUNCTIONS
FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
REVOKE ALL ON TABLES
FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
REVOKE ALL ON SEQUENCES
FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_pgboss_owner" IN SCHEMA pgboss
REVOKE EXECUTE ON FUNCTIONS
FROM PUBLIC;

-- Remove v2 defaults created while Maintenance was the schema owner only
-- after proving that every surviving default-ACL entry is scoped to pgboss.
-- A global default ACL cannot be safely attributed to pg-boss and must be
-- reviewed separately.
DO $maintenance_default_acl_scope$
DECLARE
  v_pgboss_schema oid;
BEGIN
  SELECT n.oid
  INTO v_pgboss_schema
  FROM pg_namespace AS n
  WHERE n.nspname = 'pgboss';

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
    WHERE owner_role.rolname = 'elevator_maintenance_runtime_v2'
      AND (
        d.defaclnamespace = 0
        OR d.defaclnamespace <> v_pgboss_schema
      )
  ) THEN
    RAISE EXCEPTION
      'Maintenance default ACL extends beyond pgboss; manual scope review required'
      USING ERRCODE = '42501';
  END IF;
END;
$maintenance_default_acl_scope$;

ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE ALL ON TABLES
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE ALL ON TABLES
FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE ALL ON SEQUENCES
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE ALL ON SEQUENCES
FROM PUBLIC;
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE ALL ON FUNCTIONS
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
ALTER DEFAULT PRIVILEGES
FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss
REVOKE EXECUTE ON FUNCTIONS
FROM PUBLIC;

DO $postcheck$
BEGIN
  IF (
    SELECT r.rolname
    FROM pg_namespace n
    JOIN pg_roles r ON r.oid = n.nspowner
    WHERE n.nspname = 'pgboss'
  ) IS DISTINCT FROM 'elevator_pgboss_owner' THEN
    RAISE EXCEPTION 'pgboss schema owner is not the pg-boss owner';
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
    RAISE EXCEPTION 'pgboss schema ACL exposes PUBLIC';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl AS d
    JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
    JOIN pg_roles AS owner_role ON owner_role.oid = d.defaclrole
    CROSS JOIN LATERAL aclexplode(d.defaclacl) AS a
    WHERE n.nspname = 'pgboss'
      AND owner_role.rolname = 'elevator_pgboss_owner'
      AND a.grantee = 0
  ) THEN
    RAISE EXCEPTION 'pgboss default ACL exposes PUBLIC';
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
    RAISE EXCEPTION 'pgboss owner global function default ACL exposes PUBLIC';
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
    RAISE EXCEPTION
      'Maintenance default ACL remains outside pgboss';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_roles AS r ON r.oid = c.relowner
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f', 'S')
      AND r.rolname <> 'elevator_pgboss_owner'
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_roles AS r ON r.oid = p.proowner
    WHERE n.nspname = 'pgboss'
      AND r.rolname <> 'elevator_pgboss_owner'
  ) OR EXISTS (
    SELECT 1
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    JOIN pg_roles AS r ON r.oid = t.typowner
    WHERE n.nspname = 'pgboss'
      AND t.typtype = 'e'
      AND r.rolname <> 'elevator_pgboss_owner'
  ) THEN
    RAISE EXCEPTION 'pgboss contains objects not owned by elevator_pgboss_owner';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(
      COALESCE(c.relacl, '{}'::aclitem[])
    ) AS a
    WHERE n.nspname = 'pgboss'
      AND c.relkind IN ('r', 'p', 'f', 'S')
      AND a.grantee = 0
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(
      COALESCE(p.proacl, acldefault('f', p.proowner))
    ) AS a
    WHERE n.nspname = 'pgboss'
      AND a.grantee = 0
      AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'pgboss object ACL exposes PUBLIC';
  END IF;

  IF has_schema_privilege(
    'elevator_web_runtime_v2',
    'public',
    'CREATE'
  ) OR has_schema_privilege(
    'elevator_worker_runtime_v2',
    'public',
    'CREATE'
  ) OR has_schema_privilege(
    'elevator_maintenance_runtime_v2',
    'public',
    'CREATE'
  ) OR has_schema_privilege(
    'elevator_web_runtime_v2',
    'pgboss',
    'CREATE'
  ) OR has_schema_privilege(
    'elevator_worker_runtime_v2',
    'pgboss',
    'CREATE'
  ) OR has_schema_privilege(
    'elevator_maintenance_runtime_v2',
    'pgboss',
    'USAGE'
  ) THEN
    RAISE EXCEPTION 'runtime DDL capability remains';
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
    RAISE EXCEPTION 'runtime role is a pg-boss owner member';
  END IF;

  IF pg_has_role(
       'elevator_pgboss_owner',
       'elevator_owner',
       'MEMBER'
     )
     OR pg_has_role(
       'elevator_pgboss_owner',
       'elevator_web_runtime_v2',
       'MEMBER'
     )
     OR pg_has_role(
       'elevator_pgboss_owner',
       'elevator_worker_runtime_v2',
       'MEMBER'
     )
     OR pg_has_role(
       'elevator_pgboss_owner',
       'elevator_maintenance_runtime_v2',
       'MEMBER'
     ) THEN
    RAISE EXCEPTION 'pg-boss owner has an unrelated role membership';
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
    RAISE EXCEPTION
      'pg-boss owner/installer must be NOLOGIN outside its window';
  END IF;

  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."sales_handoff"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."sales_handoff"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."sales_handoff"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_web_runtime_v2',
       'public."sales_handoff"',
       'DELETE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public."sales_handoff"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public."sales_handoff"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public."sales_handoff"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public."sales_handoff"',
       'DELETE'
     )
     OR has_table_privilege(
       'elevator_maintenance_runtime_v2',
       'public."sales_handoff"',
       'SELECT'
     )
     OR has_table_privilege(
       'elevator_maintenance_runtime_v2',
       'public."sales_handoff"',
       'INSERT'
     )
     OR has_table_privilege(
       'elevator_maintenance_runtime_v2',
       'public."sales_handoff"',
       'UPDATE'
     )
     OR has_table_privilege(
       'elevator_maintenance_runtime_v2',
       'public."sales_handoff"',
       'DELETE'
     ) THEN
    RAISE EXCEPTION 'direct SalesHandoff privilege remains';
  END IF;

  IF has_schema_privilege(
       'elevator_web_runtime_v2',
       'sales_security',
       'USAGE'
     )
     OR has_schema_privilege(
       'elevator_worker_runtime_v2',
       'sales_security',
       'USAGE'
     )
     OR has_schema_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_security',
       'USAGE'
     ) THEN
    RAISE EXCEPTION 'private sales schema is reachable';
  END IF;

  IF has_table_privilege(
       'elevator_web_runtime_v2',
       'public."audit_log"',
       'TRUNCATE'
     )
     OR has_table_privilege(
       'elevator_worker_runtime_v2',
       'public."audit_log"',
       'TRUNCATE'
     )
     OR has_table_privilege(
       'elevator_maintenance_runtime_v2',
       'public."audit_log"',
       'TRUNCATE'
     ) THEN
    RAISE EXCEPTION 'runtime role retains AuditLog TRUNCATE';
  END IF;
END;
$postcheck$;

COMMIT;
