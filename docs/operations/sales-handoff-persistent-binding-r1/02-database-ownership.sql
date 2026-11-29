-- Run outside a transaction with an approved maintenance owner.
-- The LOGIN/membership evidence is environment-specific and must be approved
-- before this file is used.

SELECT format(
  'ALTER DATABASE %I OWNER TO "elevator_owner"',
  current_database()
) \gexec

ALTER SCHEMA public OWNER TO "elevator_owner";

ALTER TABLE public."_prisma_migrations" OWNER TO "elevator_owner";
ALTER TABLE public."system_metadata" OWNER TO "elevator_owner";
ALTER TABLE public."user" OWNER TO "elevator_owner";
ALTER TABLE public."session" OWNER TO "elevator_owner";
ALTER TABLE public."account" OWNER TO "elevator_owner";
ALTER TABLE public."verification" OWNER TO "elevator_owner";
ALTER TABLE public."role" OWNER TO "elevator_owner";
ALTER TABLE public."permission" OWNER TO "elevator_owner";
ALTER TABLE public."role_permission" OWNER TO "elevator_owner";
ALTER TABLE public."user_role" OWNER TO "elevator_owner";
ALTER TABLE public."customer" OWNER TO "elevator_owner";
ALTER TABLE public."project" OWNER TO "elevator_owner";
ALTER TABLE public."building" OWNER TO "elevator_owner";
ALTER TABLE public."installation_unit" OWNER TO "elevator_owner";
ALTER TABLE public."file" OWNER TO "elevator_owner";
ALTER TABLE public."file_version" OWNER TO "elevator_owner";
ALTER TABLE public."file_upload_intent" OWNER TO "elevator_owner";
ALTER TABLE public."file_upload_attempt" OWNER TO "elevator_owner";
ALTER TABLE public."storage_object_lifecycle" OWNER TO "elevator_owner";
ALTER TABLE public."storage_object_operation" OWNER TO "elevator_owner";
ALTER TABLE public."storage_object_binding" OWNER TO "elevator_owner";
ALTER TABLE public."file_extraction" OWNER TO "elevator_owner";
ALTER TABLE public."extraction_text_block" OWNER TO "elevator_owner";
ALTER TABLE public."extraction_field" OWNER TO "elevator_owner";
ALTER TABLE public."extraction_field_review" OWNER TO "elevator_owner";
ALTER TABLE public."file_security_event" OWNER TO "elevator_owner";
ALTER TABLE public."audit_log" OWNER TO "elevator_owner";
ALTER TABLE public."advisor_conversation" OWNER TO "elevator_owner";
ALTER TABLE public."advisor_message" OWNER TO "elevator_owner";
ALTER TABLE public."building_requirement" OWNER TO "elevator_owner";
ALTER TABLE public."requirement_revision" OWNER TO "elevator_owner";
ALTER TABLE public."product_manufacturer" OWNER TO "elevator_owner";
ALTER TABLE public."product_brand" OWNER TO "elevator_owner";
ALTER TABLE public."product_model" OWNER TO "elevator_owner";
ALTER TABLE public."product_specification" OWNER TO "elevator_owner";
ALTER TABLE public."product_price" OWNER TO "elevator_owner";
ALTER TABLE public."selection_run" OWNER TO "elevator_owner";
ALTER TABLE public."selection_recommendation" OWNER TO "elevator_owner";
ALTER TABLE public."sales_handoff" OWNER TO "elevator_owner";
ALTER TABLE public."sales_follow_up_note" OWNER TO "elevator_owner";
