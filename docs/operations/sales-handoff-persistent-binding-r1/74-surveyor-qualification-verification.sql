-- Verification for SQL 73 (administrator surveyor qualification grant).
BEGIN;

DO $verify$
DECLARE
  v_fn regprocedure;
  v_def text;
  v_norm text;
BEGIN
  v_fn := to_regprocedure(
    'sales_command.app_grant_surveyor_qualification_v1(jsonb,bytea,text,text)'
  );
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'surveyor qualification command is missing'
      USING ERRCODE = '42883';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = v_fn
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM 'elevator_sales_definer'
        OR NOT p.prosecdef
        OR p.proconfig IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM unnest(p.proconfig) cfg
          WHERE cfg = 'search_path=pg_catalog'
        )
        OR has_function_privilege('elevator_worker_runtime_v2', p.oid, 'EXECUTE')
        OR has_function_privilege('elevator_maintenance_runtime_v2', p.oid, 'EXECUTE')
        OR EXISTS (
          SELECT 1 FROM aclexplode(p.proacl) acl
          WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION 'surveyor qualification command owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;
  IF NOT has_function_privilege('elevator_web_runtime_v2', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Web cannot execute surveyor qualification command'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(v_fn) INTO v_def;
  v_norm := regexp_replace(v_def, '\s+', ' ', 'g');
  IF position('SURVEYOR_QUALIFIED' IN v_norm) = 0
     OR position('project.manage' IN v_norm) = 0
     OR position('INVALID_SURVEYOR_USER' IN v_norm) = 0
     OR position('surveyor.qualification.granted' IN v_norm) = 0 THEN
    RAISE EXCEPTION 'surveyor qualification command lost authorization or audit guard'
      USING ERRCODE = '42501';
  END IF;

  -- The qualification role must remain zero-permission (no project access).
  IF EXISTS (
    SELECT 1
    FROM public."role" r
    JOIN public."role_permission" rp ON rp."roleId" = r.id
    WHERE r.code = 'SURVEYOR_QUALIFIED'
  ) THEN
    RAISE EXCEPTION 'SURVEYOR_QUALIFIED must not carry permission rows'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;

COMMIT;
