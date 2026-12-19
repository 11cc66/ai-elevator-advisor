-- This file is not authorized for execution.
-- The operator must run it only against the approved target database, with
-- every old writer stopped, after the isolated acceptance matrix passes.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $gate$
DECLARE
  v_evidence text :=
    current_setting('sales_handoff.contract_evidence_sha256', true);
BEGIN
  IF v_evidence IS NULL OR v_evidence !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION
      'contract evidence digest is missing; set sales_handoff.contract_evidence_sha256'
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure(
       'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)'
     ) IS NULL
     OR to_regprocedure(
       'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)'
     ) IS NULL THEN
    RAISE EXCEPTION 'one or more final function signatures are missing'
      USING ERRCODE = '42883';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_prepared_xacts
    WHERE database = current_database()
  ) THEN
    RAISE EXCEPTION 'prepared transactions exist in the target database'
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'sales_handoff_projectId_key'
  ) THEN
    RAISE EXCEPTION 'old project-only unique is absent before contract'
      USING ERRCODE = '55000';
  END IF;
END;
$gate$;

DROP FUNCTION IF EXISTS sales_command.app_append_sales_followup_v2(
  jsonb, bytea, text, "public"."SalesHandoffStatus", varchar, text
);
DROP FUNCTION IF EXISTS sales_command.app_get_sales_handoff_context_v2(
  jsonb, bytea, text
);
DROP FUNCTION IF EXISTS sales_command.app_confirm_requirement_v3(
  jsonb, bytea, text, text, integer, text
);
DROP FUNCTION IF EXISTS sales_command.app_finish_advisor_turn_v3(
  jsonb, bytea, text, text, integer, text, text, jsonb, jsonb, jsonb, text
);
DROP FUNCTION IF EXISTS sales_command.app_create_selection_run_v3(
  jsonb, bytea, text, text, integer, jsonb, jsonb, text
);

DROP INDEX public."sales_handoff_projectId_key";

GRANT USAGE ON SCHEMA public, sales_command
TO "elevator_web_runtime_v2";

REVOKE UPDATE ON TABLE public."customer"
FROM "elevator_web_runtime_v2";
REVOKE UPDATE ("userId", "updatedAt") ON TABLE public."customer"
FROM "elevator_web_runtime_v2";

GRANT SELECT ON
  public."customer",
  public."project",
  public."user",
  public."user_role",
  public."role",
  public."role_permission",
  public."building_requirement",
  public."requirement_revision",
  public."advisor_conversation",
  public."advisor_message",
  public."selection_run",
  public."selection_recommendation"
TO "elevator_web_runtime_v2";

GRANT INSERT ON
  public."building_requirement",
  public."requirement_revision",
  public."advisor_conversation",
  public."advisor_message",
  public."selection_run",
  public."selection_recommendation"
TO "elevator_web_runtime_v2";

GRANT UPDATE ("updatedAt") ON public."advisor_conversation"
TO "elevator_web_runtime_v2";

GRANT UPDATE ("id") ON public."project"
TO "elevator_web_runtime_v2";

REVOKE ALL ON TABLE
  public."sales_handoff",
  public."sales_follow_up_note"
FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
REVOKE ALL ON TABLE
  public."sales_handoff",
  public."sales_follow_up_note"
FROM "elevator_maintenance_runtime_v2";

GRANT EXECUTE ON FUNCTION
  sales_command.app_sales_create_handoff_v2(jsonb, bytea, text, text, text),
  sales_command.app_append_sales_followup_v2(
    jsonb, bytea, text, text, "public"."SalesHandoffStatus", varchar, text
  ),
  sales_command.app_list_sales_handoffs_v2(jsonb, bytea, text, integer, integer),
  sales_command.app_get_sales_handoff_context_v2(jsonb, bytea, text, text),
  sales_command.app_create_requirement_version_v3(
    jsonb, bytea, text, text, integer, text, text, jsonb, jsonb, text, text
  ),
  sales_command.app_confirm_requirement_v3(
    jsonb, bytea, text, text, text, integer, text
  ),
  sales_command.app_start_advisor_conversation_v3(
    jsonb, bytea, text, text, text, jsonb, jsonb, text, text
  ),
  sales_command.app_finish_advisor_turn_v3(
    jsonb, bytea, text, text, text, integer, integer,
    text, text, jsonb, jsonb, jsonb, text
  ),
  sales_command.app_create_selection_run_v3(
    jsonb, bytea, text, text, text, integer, jsonb, jsonb, text
  ),
  sales_command.app_create_customer_project_v1(
    jsonb, bytea, text, text, text, text
  )
TO "elevator_web_runtime_v2";

DO $old_role$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_app') THEN
    EXECUTE
      'REVOKE ALL ON ALL TABLES IN SCHEMA public, sales_security ' ||
      'FROM "elevator_app"';
    EXECUTE
      'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ' ||
      'public, sales_security, sales_command FROM "elevator_app"';
    EXECUTE
      'REVOKE ALL ON SCHEMA public, sales_security, sales_command ' ||
      'FROM "elevator_app"';
    EXECUTE format(
      'REVOKE CONNECT ON DATABASE %I FROM "elevator_app"',
      current_database()
    );
    EXECUTE 'ALTER ROLE "elevator_app" NOLOGIN';
  END IF;
END;
$old_role$;

DO $postcheck$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'sales_handoff_projectId_key'
  ) THEN
    RAISE EXCEPTION 'old project-only unique still exists';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'sales_handoff_project_context_key'
  ) THEN
    RAISE EXCEPTION 'exact-context unique is missing';
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  WHERE p.pronamespace = 'sales_command'::regnamespace
    AND p.proname IN (
      'app_append_sales_followup_v2',
      'app_get_sales_handoff_context_v2',
      'app_confirm_requirement_v3',
      'app_finish_advisor_turn_v3',
      'app_create_selection_run_v3'
    )
    AND p.oid NOT IN (
      to_regprocedure(
        'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)'
      ),
      to_regprocedure(
        'sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)'
      ),
      to_regprocedure(
        'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)'
      )
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected old overload remains: %', v_bad;
  END IF;

  SELECT p.oid::regprocedure::text
  INTO v_bad
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('sales_security', 'sales_command')
    AND has_function_privilege(
      'elevator_web_runtime_v2',
      p.oid,
      'EXECUTE'
    )
    AND p.oid NOT IN (
      to_regprocedure(
        'sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)'
      ),
      to_regprocedure(
        'sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)'
      ),
      to_regprocedure(
        'sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_requirement_version_v3(jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)'
      ),
      to_regprocedure(
        'sales_command.app_start_advisor_conversation_v3(jsonb,bytea,text,text,text,jsonb,jsonb,text,text)'
      ),
      to_regprocedure(
        'sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)'
      ),
      to_regprocedure(
        'sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)'
      )
    )
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected Web EXECUTE grant remains: %', v_bad;
  END IF;

  IF (
    SELECT count(*)
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'sales_command'
      AND has_function_privilege(
        'elevator_web_runtime_v2',
        p.oid,
        'EXECUTE'
      )
  ) <> 10 THEN
    RAISE EXCEPTION 'Web does not have exactly ten command EXECUTE grants';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('sales_security', 'sales_command')
      AND has_function_privilege(
        'elevator_worker_runtime_v2',
        p.oid,
        'EXECUTE'
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('sales_security', 'sales_command')
      AND has_function_privilege(
        'elevator_maintenance_runtime_v2',
        p.oid,
        'EXECUTE'
      )
  ) THEN
    RAISE EXCEPTION 'Worker or Maintenance has a sales function grant';
  END IF;
END;
$postcheck$;

COMMIT;
