-- Read-only cluster-wide preflight for changing the legacy application role.
-- ALTER ROLE ... NOLOGIN affects every database in the PostgreSQL cluster.
--
-- Required psql variables:
--   expected_database
--   expected_database_oid
--   expected_cluster_id
--   expected_port
--   expected_legacy_role
--   expected_marker_key
--   expected_marker_value

\set ON_ERROR_STOP on

BEGIN TRANSACTION READ ONLY;

SELECT set_config(
  'sales_upgrade.expected_database',
  :'expected_database',
  false
);
SELECT set_config(
  'sales_upgrade.expected_database_oid',
  :'expected_database_oid',
  false
);
SELECT set_config(
  'sales_upgrade.expected_cluster_id',
  :'expected_cluster_id',
  false
);
SELECT set_config(
  'sales_upgrade.expected_port',
  :'expected_port',
  false
);
SELECT set_config(
  'sales_upgrade.expected_legacy_role',
  :'expected_legacy_role',
  false
);
SELECT set_config(
  'sales_upgrade.expected_marker_key',
  :'expected_marker_key',
  false
);
SELECT set_config(
  'sales_upgrade.expected_marker_value',
  :'expected_marker_value',
  false
);

SELECT current_database() AS database_name,
       (SELECT oid FROM pg_database WHERE datname = current_database())
         AS database_oid,
       inet_server_port() AS port,
       (SELECT system_identifier::text FROM pg_control_system())
         AS cluster_system_identifier,
       current_setting('server_version') AS server_version;

SELECT r.rolname,
       r.rolcanlogin,
       r.rolsuper,
       r.rolcreaterole,
       r.rolcreatedb,
       r.rolreplication,
       r.rolbypassrls
FROM pg_roles AS r
WHERE r.rolname = current_setting('sales_upgrade.expected_legacy_role');

SELECT d.datname,
       d.oid,
       pg_get_userbyid(d.datdba) AS database_owner,
       coalesce(d.datacl, acldefault('d', d.datdba))::text
         AS database_acl
FROM pg_database AS d
WHERE d.datname = current_database()
   OR d.datdba = (
     SELECT oid
     FROM pg_roles
     WHERE rolname = current_setting('sales_upgrade.expected_legacy_role')
   )
ORDER BY d.datname;

SELECT s.dbid,
       d.datname,
       s.classid::regclass AS catalog_class,
       s.objid,
       s.deptype
FROM pg_shdepend AS s
LEFT JOIN pg_database AS d ON d.oid = s.dbid
WHERE s.refclassid = 'pg_authid'::regclass
  AND s.refobjid = (
    SELECT oid
    FROM pg_roles
    WHERE rolname = current_setting('sales_upgrade.expected_legacy_role')
  )
  AND s.dbid <> 0
  AND s.dbid <> (
    SELECT oid
    FROM pg_database
    WHERE datname = current_database()
  )
ORDER BY s.dbid, s.classid::regclass::text, s.objid;

SELECT roleid::regrole AS role_name,
       member::regrole AS member_name,
       admin_option,
       inherit_option,
       set_option
FROM pg_auth_members
WHERE roleid = (
        SELECT oid
        FROM pg_roles
        WHERE rolname = current_setting('sales_upgrade.expected_legacy_role')
      )
   OR member = (
        SELECT oid
        FROM pg_roles
        WHERE rolname = current_setting('sales_upgrade.expected_legacy_role')
      )
ORDER BY roleid::regrole::text, member::regrole::text;

SELECT d.datname,
       s.setconfig
FROM pg_db_role_setting AS s
LEFT JOIN pg_database AS d ON d.oid = s.setdatabase
WHERE s.setrole = (
  SELECT oid
  FROM pg_roles
  WHERE rolname = current_setting('sales_upgrade.expected_legacy_role')
)
ORDER BY d.datname NULLS FIRST;

SELECT pid,
       datname,
       usename,
       state,
       backend_start
FROM pg_stat_activity
WHERE usename = current_setting('sales_upgrade.expected_legacy_role')
ORDER BY pid;

SELECT gid,
       database,
       owner,
       prepared
FROM pg_prepared_xacts
ORDER BY database, gid;

DO $cluster_role_preflight$
DECLARE
  v_role_oid oid;
  v_target_oid oid;
  v_bad_database text;
  v_bad_member text;
  v_marker_count bigint;
  v_marker_value jsonb;
BEGIN
  IF current_database() IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database') THEN
    RAISE EXCEPTION
      'database identity mismatch: current=%, expected=%',
      current_database(),
      current_setting('sales_upgrade.expected_database')
      USING ERRCODE = '42501';
  END IF;

  SELECT oid
  INTO v_target_oid
  FROM pg_database
  WHERE datname = current_database();

  IF v_target_oid::text IS DISTINCT FROM
       current_setting('sales_upgrade.expected_database_oid') THEN
    RAISE EXCEPTION
      'database OID mismatch: current=%, expected=%',
      v_target_oid,
      current_setting('sales_upgrade.expected_database_oid')
      USING ERRCODE = '42501';
  END IF;

  IF inet_server_port()::text IS DISTINCT FROM
       current_setting('sales_upgrade.expected_port') THEN
    RAISE EXCEPTION
      'server port mismatch: current=%, expected=%',
      inet_server_port(),
      current_setting('sales_upgrade.expected_port')
      USING ERRCODE = '42501';
  END IF;

  IF (SELECT system_identifier::text FROM pg_control_system())
       IS DISTINCT FROM
       current_setting('sales_upgrade.expected_cluster_id') THEN
    RAISE EXCEPTION
      'cluster identity mismatch'
      USING ERRCODE = '42501';
  END IF;

  SELECT oid
  INTO v_role_oid
  FROM pg_roles
  WHERE rolname =
    current_setting('sales_upgrade.expected_legacy_role');

  IF v_role_oid IS NULL THEN
    RAISE EXCEPTION
      'legacy role % does not exist',
      current_setting('sales_upgrade.expected_legacy_role')
      USING ERRCODE = '42704';
  END IF;

  SELECT count(*)
  INTO v_marker_count
  FROM public."system_metadata"
  WHERE "key" = current_setting('sales_upgrade.expected_marker_key');

  IF v_marker_count <> 1 THEN
    RAISE EXCEPTION
      'pre-existing marker count must be 1 for key %, found %',
      current_setting('sales_upgrade.expected_marker_key'),
      v_marker_count
      USING ERRCODE = '23514';
  END IF;

  SELECT "value"
  INTO v_marker_value
  FROM public."system_metadata"
  WHERE "key" = current_setting('sales_upgrade.expected_marker_key');

  IF v_marker_value IS DISTINCT FROM
       to_jsonb(current_setting('sales_upgrade.expected_marker_value')) THEN
    RAISE EXCEPTION
      'pre-existing marker value mismatch for key %',
      current_setting('sales_upgrade.expected_marker_key')
      USING ERRCODE = '23514';
  END IF;

  SELECT d.datname
  INTO v_bad_database
  FROM pg_database AS d
  WHERE d.datname <> current_database()
    AND d.datdba = v_role_oid
  ORDER BY d.datname
  LIMIT 1;

  IF v_bad_database IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy role owns another database: %', v_bad_database
      USING ERRCODE = '23514';
  END IF;

  SELECT d.datname
  INTO v_bad_database
  FROM pg_database AS d
  CROSS JOIN LATERAL aclexplode(
    coalesce(d.datacl, acldefault('d', d.datdba))
  ) AS acl
  WHERE d.datname <> current_database()
    AND acl.grantee = v_role_oid
    AND acl.privilege_type = 'CONNECT'
  ORDER BY d.datname
  LIMIT 1;

  IF v_bad_database IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy role has CONNECT on another database: %',
      v_bad_database
      USING ERRCODE = '23514';
  END IF;

  SELECT d.datname
  INTO v_bad_database
  FROM pg_shdepend AS s
  JOIN pg_database AS d ON d.oid = s.dbid
  WHERE s.refclassid = 'pg_authid'::regclass
    AND s.refobjid = v_role_oid
    AND s.dbid <> 0
    AND s.dbid <> v_target_oid
  ORDER BY d.datname
  LIMIT 1;

  IF v_bad_database IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy role has object or ACL dependencies in another database: %',
      v_bad_database
      USING ERRCODE = '23514';
  END IF;

  SELECT m.roleid::regrole::text || ' -> ' ||
         m.member::regrole::text
  INTO v_bad_member
  FROM pg_auth_members AS m
  WHERE m.roleid = v_role_oid
     OR m.member = v_role_oid
  ORDER BY m.roleid::regrole::text, m.member::regrole::text
  LIMIT 1;

  IF v_bad_member IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy role has a membership dependency: %', v_bad_member
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_db_role_setting
    WHERE setrole = v_role_oid
  ) THEN
    RAISE EXCEPTION
      'legacy role has database or cluster role settings that require an explicit recovery plan'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_stat_activity
    WHERE usename = current_setting('sales_upgrade.expected_legacy_role')
  ) THEN
    RAISE EXCEPTION
      'legacy role has active sessions'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_prepared_xacts) THEN
    RAISE EXCEPTION
      'prepared transactions exist anywhere in the cluster'
      USING ERRCODE = '55000';
  END IF;
END;
$cluster_role_preflight$;

ROLLBACK;
