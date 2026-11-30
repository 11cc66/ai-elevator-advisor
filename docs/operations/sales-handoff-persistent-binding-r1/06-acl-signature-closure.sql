BEGIN;

SET LOCAL lock_timeout = '10s';

DO $roles_exist$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_sales_definer')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_web_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_worker_runtime_v2')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elevator_maintenance_runtime_v2') THEN
    RAISE EXCEPTION 'required candidate roles are missing' USING ERRCODE = '42704';
  END IF;
END;
$roles_exist$;

ALTER SCHEMA sales_security OWNER TO "elevator_sales_definer";
ALTER SCHEMA sales_command OWNER TO "elevator_sales_definer";

ALTER TABLE sales_security.actor_hmac_key OWNER TO "elevator_sales_definer";
ALTER TABLE sales_security.actor_claim_consumption OWNER TO "elevator_sales_definer";
ALTER TABLE sales_security.r2_audit_event OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_security.canonical_field_v2(text)
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.canonical_json_v3(jsonb)
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.assert_sales_actor_v2(jsonb, bytea, text, text)
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.actor_has_permission_v2(text, text, text)
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.consume_sales_actor_claim_v3(
  jsonb, bytea, text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.finalize_sales_actor_claim_v3(
  bytea, text, text, text, jsonb
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.append_r2_audit_event_v3(
  bytea, text, text, text, text, text, text, text, jsonb, jsonb, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_command.app_resolve_current_completed_selection_v2(text)
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_sales_create_handoff_v2(
  jsonb, bytea, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_append_sales_followup_v2(
  jsonb, bytea, text, text, "public"."SalesHandoffStatus", varchar, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_list_sales_handoffs_v2(
  jsonb, bytea, text, integer, integer
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_get_sales_handoff_context_v2(
  jsonb, bytea, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_create_requirement_version_v3(
  jsonb, bytea, text, text, integer, text, text, jsonb, jsonb, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_confirm_requirement_v3(
  jsonb, bytea, text, text, text, integer, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_start_advisor_conversation_v3(
  jsonb, bytea, text, text, text, jsonb, jsonb, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_finish_advisor_turn_v3(
  jsonb, bytea, text, text, text, integer, integer,
  text, text, jsonb, jsonb, jsonb, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_create_selection_run_v3(
  jsonb, bytea, text, text, text, integer, jsonb, jsonb, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_create_customer_project_v1(
  jsonb, bytea, text, text, text, text
) OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_command.app_update_selection_run_status_v3(
  jsonb, bytea, text, text, text, text, text, text
) OWNER TO "elevator_sales_definer";

ALTER FUNCTION sales_security.assert_claim_terminal_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_claim_consumption_insert_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.protect_claim_consumption_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.protect_r2_audit_event_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_project_identity_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_building_requirement_identity_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_selection_run_identity_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_sales_handoff_context_v3()
  OWNER TO "elevator_sales_definer";
ALTER FUNCTION sales_security.guard_sales_follow_up_note_context_v3()
  OWNER TO "elevator_sales_definer";

REVOKE ALL ON SCHEMA sales_security
  FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
       "elevator_maintenance_runtime_v2", "elevator_migration";
REVOKE ALL ON SCHEMA sales_command
  FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
       "elevator_maintenance_runtime_v2", "elevator_migration";

REVOKE ALL ON ALL TABLES IN SCHEMA sales_security
  FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
       "elevator_maintenance_runtime_v2", "elevator_migration";

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sales_security
  FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
       "elevator_maintenance_runtime_v2", "elevator_migration";

GRANT EXECUTE ON FUNCTION
  sales_security.digest(bytea, text),
  sales_security.hmac(bytea, bytea, text)
TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_security.canonical_field_v2(text),
  sales_security.canonical_json_v3(jsonb),
  sales_security.assert_sales_actor_v2(jsonb, bytea, text, text),
  sales_security.actor_has_permission_v2(text, text, text),
  sales_security.consume_sales_actor_claim_v3(jsonb, bytea, text, text, text, text),
  sales_security.finalize_sales_actor_claim_v3(bytea, text, text, text, jsonb),
  sales_security.append_r2_audit_event_v3(
    bytea, text, text, text, text, text, text, text, jsonb, jsonb, text
  ),
  sales_security.assert_claim_terminal_v3(),
  sales_security.guard_claim_consumption_insert_v3(),
  sales_security.protect_claim_consumption_v3(),
  sales_security.protect_r2_audit_event_v3(),
  sales_security.guard_project_identity_v3(),
  sales_security.guard_building_requirement_identity_v3(),
  sales_security.guard_selection_run_identity_v3(),
  sales_security.guard_sales_handoff_context_v3(),
  sales_security.guard_sales_follow_up_note_context_v3()
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

REVOKE ALL ON FUNCTION
  sales_command.app_resolve_current_completed_selection_v2(text),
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
  ),
  sales_command.app_update_selection_run_status_v3(
    jsonb, bytea, text, text, text, text, text, text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";

REVOKE ALL ON TABLE
  public."sales_handoff",
  public."sales_follow_up_note"
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2";
-- Maintenance is also denied direct sales access.
REVOKE ALL ON TABLE
  public."sales_handoff",
  public."sales_follow_up_note"
FROM "elevator_maintenance_runtime_v2";

REVOKE UPDATE ON TABLE public."customer"
FROM "elevator_sales_definer", "elevator_web_runtime_v2";
REVOKE UPDATE ("userId", "updatedAt") ON TABLE public."customer"
FROM "elevator_sales_definer", "elevator_web_runtime_v2";

GRANT SELECT, INSERT ON
  public."building_requirement",
  public."requirement_revision",
  public."advisor_conversation",
  public."advisor_message",
  public."selection_run",
  public."selection_recommendation"
TO "elevator_sales_definer";

GRANT SELECT, INSERT ON
  public."customer",
  public."project",
  public."user_role",
  public."audit_log"
TO "elevator_sales_definer";

GRANT SELECT ON public."project", public."user", public."session",
                public."user_role", public."role", public."role_permission"
TO "elevator_sales_definer";
GRANT UPDATE ("id"), SELECT ON public."project"
TO "elevator_sales_definer";
GRANT SELECT, INSERT ON public."sales_handoff", public."sales_follow_up_note"
TO "elevator_sales_definer";
GRANT UPDATE (status, summary, "budgetConcern", "updatedAt")
ON public."sales_handoff"
TO "elevator_sales_definer";
GRANT UPDATE ("updatedAt") ON public."advisor_conversation"
TO "elevator_sales_definer";

COMMIT;
