DO $verify$
DECLARE
  v_definition text;
  v_normalized text;
  v_command text :=
    'sales_command.app_sales_reassign_handoff_v1(jsonb,bytea,text,text,text,text,text,text,text)';
BEGIN
  IF to_regprocedure(v_command) IS NULL THEN
    RAISE EXCEPTION
      'sales handoff reassignment command is missing'
      USING ERRCODE = '42883';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_reassign_handoff_v1(jsonb,bytea,text,text,text,text,text,text)'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'legacy sales handoff reassignment signature remains executable'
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
      'sales handoff reassignment function owner or ACL drifted'
      USING ERRCODE = '42501';
  END IF;

  IF NOT has_function_privilege(
       'elevator_web_runtime_v2',
       to_regprocedure(v_command),
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION
      'Web cannot execute sales handoff reassignment command'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid =
      'sales_security.actor_claim_consumption'::regclass
    AND c.conname = 'actor_claim_consumption_operation_check';
  IF v_definition IS NULL
     OR position('SALES_HANDOFF_REASSIGN' IN v_definition) = 0
     OR position('SALES_ASSIGN' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_SUBMIT' IN v_definition) = 0
     OR position('CUSTOMER_QUOTE_PENDING_LIST' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'claim operation constraint lost existing operations or reassignment'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_constraintdef(c.oid)
  INTO v_definition
  FROM pg_constraint AS c
  WHERE c.conrelid = 'sales_security.r2_audit_event'::regclass
    AND c.conname = 'r2_audit_operation_check';
  IF v_definition IS NULL
     OR position('SALES_HANDOFF_REASSIGN' IN v_definition) = 0
     OR position('SALES_ASSIGN' IN v_definition) = 0
     OR position('CONTRACT_PREPARATION_REVIEW_DECIDE' IN v_definition) = 0 THEN
    RAISE EXCEPTION
      'audit operation constraint lost existing operations or reassignment'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_security.guard_sales_handoff_context_v3()'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_claim_consumption' IN v_normalized) = 0
     OR position('state = ''PENDING''' IN v_normalized) = 0
     OR position('transaction_id = pg_current_xact_id()' IN v_normalized) = 0
     OR position('operation = ''SALES_HANDOFF_REASSIGN''' IN v_normalized) = 0
     OR position('c.project_id = NEW."projectId"' IN v_normalized) = 0
     OR position('c.object_id = NEW.id' IN v_normalized) = 0
     OR position(
       'sales handoff assignee is immutable after first assignment'
       IN v_normalized
     ) = 0
     OR position('stale sales handoff context cannot be updated' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'sales handoff guard does not require exact active reassignment claim while preserving existing rules'
      USING ERRCODE = '42501';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_trigger
    WHERE tgrelid = 'public."sales_handoff"'::regclass
      AND tgname IN (
        'sales_handoff_context_guard',
        'sales_handoff_truncate_guard'
      )
      AND NOT tgisinternal
      AND tgenabled <> 'D'
  ) <> 2 THEN
    RAISE EXCEPTION
      'sales handoff guard triggers are missing or disabled'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('elevator_web_runtime_v2'),
      ('elevator_worker_runtime_v2'),
      ('elevator_maintenance_runtime_v2')
    ) AS runtime(role_name)
    WHERE has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."sales_handoff"', 'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name, 'public."user_role"', 'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'SELECT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.actor_claim_consumption',
        'DELETE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'SELECT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'INSERT'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'UPDATE'
      )
      OR has_table_privilege(
        runtime.role_name,
        'sales_security.r2_audit_event',
        'DELETE'
      )
  ) THEN
    RAISE EXCEPTION
      'runtime roles retained forbidden direct write privileges'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_get_functiondef(to_regprocedure(v_command))
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('actor_has_permission_v2( v_actor, ''project.manage'', NULL' IN v_normalized) = 0
     OR position('FOR UPDATE' IN v_normalized) = 0
     OR position('v_handoff."assignedToId" IS DISTINCT FROM p_expected_assignee_id' IN v_normalized) = 0
     OR position('p_expected_assignment_version' IN v_normalized) = 0
     OR position('v_current_assignment_version' IN v_normalized) = 0
     OR position('sales_security.r2_audit_event' IN v_normalized) = 0
     OR position(
       'a.operation IN (''SALES_ASSIGN'',''SALES_HANDOFF_REASSIGN'')'
       IN v_normalized
     ) = 0
     OR position('SALES_HANDOFF_REASSIGN_CONFLICT' IN v_normalized) = 0
     OR position('SALES_HANDOFF_REASSIGN_VERSION_STALE' IN v_normalized) = 0
     OR position('SALES_HANDOFF_NOT_ASSIGNED' IN v_normalized) = 0
     OR position('SALES_HANDOFF_REASSIGN_UNCHANGED' IN v_normalized) = 0
     OR position('INVALID_SALES_USER' IN v_normalized) = 0
     OR position('qualification_role.code = ''SALES_QUALIFIED''' IN v_normalized) = 0
     OR position('UPDATE public."sales_handoff"' IN v_normalized) = 0
     OR position('append_r2_audit_event_v3' IN v_normalized) = 0
     OR position('v_audit_id' IN v_normalized) = 0
     OR position('assignmentVersion' IN v_normalized) = 0
     OR position('SALES_HANDOFF_REASSIGN' IN v_normalized) = 0
     OR position('FROM public."product"' IN v_normalized) > 0 THEN
    RAISE EXCEPTION
      'sales handoff reassignment command lost permission, CAS, qualification, audit, or binding safeguards'
      USING ERRCODE = '23514';
  END IF;
  IF position('''REPLAY''' IN v_normalized) = 0
     OR position('''REQUEST_REPLAY''' IN v_normalized) = 0
     OR greatest(
          position('''REPLAY''' IN v_normalized),
          position('''REQUEST_REPLAY''' IN v_normalized)
        ) > position('v_handoff.status = ''CLOSED''' IN v_normalized) THEN
    RAISE EXCEPTION
      'sales handoff reassignment command lost replay-before-closed ordering'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_get_functiondef(
    'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)'::regprocedure
  )
  INTO v_definition;
  v_normalized := regexp_replace(v_definition, '\s+', ' ', 'g');
  IF position('assignmentVersion' IN v_normalized) = 0
     OR position('sales_security.r2_audit_event' IN v_normalized) = 0
     OR position(
       'a.operation IN (''SALES_ASSIGN'',''SALES_HANDOFF_REASSIGN'')'
       IN v_normalized
     ) = 0
     OR position('h."assignedToId"=v_actor' IN v_normalized) = 0
     OR position('actor_has_permission_v2( v_actor,''sales.manage''' IN v_normalized) = 0 THEN
    RAISE EXCEPTION
      'sales handoff list lost assignment version or existing authorization filters'
      USING ERRCODE = '23514';
  END IF;
END;
$verify$;
