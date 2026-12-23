DO $verify$
DECLARE
  v_definition text;
  v_normalized text;
  v_command text :=
    'sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text)';
BEGIN
  IF to_regprocedure(v_command) IS NULL THEN
    RAISE EXCEPTION
      'survey attendance read function is missing'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    WHERE p.oid = to_regprocedure(v_command)
      AND (
        pg_get_userbyid(p.proowner) IS DISTINCT FROM
          'elevator_sales_definer'
        OR NOT p.prosecdef
        OR p.proconfig IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM unnest(p.proconfig) AS cfg
          WHERE cfg = 'search_path=pg_catalog'
        )
        OR has_function_privilege(
          'elevator_worker_runtime_v2', p.oid, 'EXECUTE'
        )
        OR has_function_privilege(
          'elevator_maintenance_runtime_v2', p.oid, 'EXECUTE'
        )
        OR p.proacl IS NULL
        OR EXISTS (
          SELECT 1
          FROM aclexplode(p.proacl) AS acl
          WHERE acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'survey attendance read function owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       to_regprocedure(v_command),
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute survey attendance read function'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(v_command))
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('v_authorized boolean;' IN v_normalized) = 0
     OR position('v_authorized IS NOT TRUE' IN v_normalized) = 0
     OR position('v_handoff."assignedToId"=v_actor' IN v_normalized) = 0
     OR position('v_appointment."salesUserId"' IN v_normalized) > 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''project.read''' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''survey.appointment.respond''' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''project.manage''' IN v_normalized) = 0
     OR position('APPOINTMENT_STALE' IN v_normalized) = 0
     OR position('CONTEXT_STALE' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'survey attendance read authorization drifted'
      USING ERRCODE = '42501';
  END IF;
END;
$verify$;
