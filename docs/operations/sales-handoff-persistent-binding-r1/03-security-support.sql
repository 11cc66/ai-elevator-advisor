BEGIN;

CREATE SCHEMA IF NOT EXISTS sales_security
  AUTHORIZATION "elevator_sales_definer";
CREATE SCHEMA IF NOT EXISTS sales_command
  AUTHORIZATION "elevator_sales_definer";

REVOKE ALL ON SCHEMA sales_security FROM PUBLIC;
REVOKE ALL ON SCHEMA sales_command FROM PUBLIC;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA sales_security;

DO $pgcrypto_check$
BEGIN
  IF to_regprocedure('sales_security.digest(bytea,text)') IS NULL
     OR to_regprocedure('sales_security.hmac(bytea,bytea,text)') IS NULL THEN
    RAISE EXCEPTION
      'pgcrypto is not available in sales_security; refusing to install Claim helpers'
      USING ERRCODE = '42883';
  END IF;
END;
$pgcrypto_check$;

CREATE TABLE sales_security.actor_hmac_key (
  key_id       varchar(64) PRIMARY KEY,
  secret       bytea NOT NULL,
  not_before   timestamptz NOT NULL,
  not_after    timestamptz NOT NULL,
  revoked_at   timestamptz,
  CONSTRAINT actor_hmac_key_secret_check
    CHECK (octet_length(secret) >= 32),
  CONSTRAINT actor_hmac_key_window_check
    CHECK (not_after > not_before)
);

REVOKE ALL ON TABLE sales_security.actor_hmac_key FROM PUBLIC;
REVOKE ALL ON TABLE sales_security.actor_hmac_key
  FROM "elevator_web_runtime_v2", "elevator_worker_runtime_v2", "elevator_migration";

CREATE TABLE sales_security.actor_claim_consumption (
  claim_hash          bytea PRIMARY KEY,
  key_id              varchar(64) NOT NULL,
  actor_user_id       text NOT NULL,
  auth_session_id     text NOT NULL,
  operation           varchar(64) NOT NULL,
  project_id          text,
  object_id           text,
  request_id          varchar(100) NOT NULL,
  nonce               varchar(128) NOT NULL,
  payload_digest      char(64) NOT NULL,
  issued_at           timestamptz NOT NULL,
  expires_at          timestamptz NOT NULL,
  consumed_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  transaction_id      xid8 NOT NULL DEFAULT pg_current_xact_id(),
  state               varchar(16) NOT NULL DEFAULT 'PENDING',
  receipt_type        varchar(64),
  receipt_id          text,
  response_payload    jsonb,
  completed_at        timestamptz,

  CONSTRAINT actor_claim_consumption_time_check
    CHECK (
      expires_at > issued_at
      AND consumed_at < expires_at
      AND (completed_at IS NULL OR completed_at >= consumed_at)
    ),
  CONSTRAINT actor_claim_consumption_state_check
    CHECK (
      (
        state = 'PENDING'
        AND completed_at IS NULL
        AND receipt_type IS NULL
        AND receipt_id IS NULL
        AND response_payload IS NULL
      )
      OR
      (
        state IN ('COMPLETED', 'REJECTED')
        AND completed_at IS NOT NULL
        AND receipt_type IS NOT NULL
        AND response_payload IS NOT NULL
        AND jsonb_typeof(response_payload) = 'object'
      )
    ),
  CONSTRAINT actor_claim_consumption_digest_check
    CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT actor_claim_consumption_operation_check
    CHECK (
      operation IN (
        'REQUIREMENT_PATCH',
        'REQUIREMENT_CONFIRM',
        'ADVISOR_START',
        'ADVISOR_TURN',
        'SELECTION_CREATE',
        'SELECTION_STATUS_UPDATE',
        'SALES_HANDOFF_CREATE',
        'SALES_FOLLOW_UP_NOTE',
        'SALES_ASSIGN',
        'SALES_QUALIFY',
        'CUSTOMER_HANDOFF_PROGRESS',
        'SALES_LIST',
        'SALES_GET_CONTEXT',
        'PROJECT_CREATE',
        'DOMAIN_AUDIT_APPEND',
        'DOMAIN_AUDIT_APPEND_GLOBAL'
      )
    ),
  CONSTRAINT actor_claim_consumption_scope_check
    CHECK (
      (
        operation = 'SALES_LIST'
        AND project_id IS NULL
        AND object_id = 'SALES_LIST'
      )
      OR
      (
        operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
        AND project_id IS NULL
        AND object_id = 'GLOBAL'
      )
      OR
      (
        operation = 'PROJECT_CREATE'
        AND project_id IS NULL
        AND object_id = 'PROJECT_CREATE'
      )
      OR
      (
        operation = 'SALES_QUALIFY'
        AND project_id IS NULL
        AND object_id = 'SALES_QUALIFY'
      )
      OR
      (
        operation NOT IN (
          'SALES_LIST',
          'DOMAIN_AUDIT_APPEND_GLOBAL',
          'PROJECT_CREATE',
          'SALES_QUALIFY'
        )
        AND project_id IS NOT NULL
        AND object_id IS NOT NULL
      )
    ),
  CONSTRAINT actor_claim_consumption_identity_format_check
    CHECK (
      key_id ~ '^[A-Za-z0-9_-]{1,64}$'
      AND actor_user_id ~ '^[A-Za-z0-9_-]{1,128}$'
      AND char_length(auth_session_id)<=256
      AND auth_session_id ~ '^[A-Za-z0-9_-]+$'
      AND request_id ~ '^[A-Za-z0-9_-]{16,100}$'
      AND nonce ~ '^[A-Za-z0-9_-]{16,128}$'
      AND (project_id IS NULL OR project_id ~ '^[A-Za-z0-9_-]{1,128}$')
      AND (object_id IS NULL OR object_id ~ '^[A-Za-z0-9_-]{1,128}$')
    ),
  CONSTRAINT actor_claim_consumption_response_size_check
    CHECK (
      response_payload IS NULL
      OR (
        octet_length(response_payload::text) <= 32768
        AND NOT (
          response_payload ?|
          ARRAY['summary', 'budgetConcern', 'note', 'notes', 'internalBudget']::text[]
        )
      )
    ),
  CONSTRAINT actor_claim_consumption_key_fkey
    FOREIGN KEY (key_id)
    REFERENCES sales_security.actor_hmac_key (key_id)
    ON DELETE RESTRICT,
  CONSTRAINT actor_claim_consumption_actor_fkey
    FOREIGN KEY (actor_user_id)
    REFERENCES public."user" (id)
    ON DELETE RESTRICT,
  CONSTRAINT actor_claim_consumption_project_fkey
    FOREIGN KEY (project_id)
    REFERENCES public."project" (id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX actor_claim_consumption_request_key
  ON sales_security.actor_claim_consumption (actor_user_id, request_id);
CREATE UNIQUE INDEX actor_claim_consumption_nonce_key
  ON sales_security.actor_claim_consumption (actor_user_id, nonce);
CREATE UNIQUE INDEX actor_claim_consumption_transaction_key
  ON sales_security.actor_claim_consumption (transaction_id);
CREATE INDEX actor_claim_consumption_expiry_idx
  ON sales_security.actor_claim_consumption (state, expires_at);
CREATE INDEX actor_claim_consumption_project_state_idx
  ON sales_security.actor_claim_consumption (project_id, state, expires_at);

CREATE TABLE sales_security.r2_audit_event (
  id              text PRIMARY KEY,
  project_id      text NOT NULL,
  actor_user_id   text NOT NULL,
  operation       varchar(64) NOT NULL,
  object_type     varchar(64) NOT NULL,
  object_id       text NOT NULL,
  request_id      varchar(100) NOT NULL,
  claim_hash      bytea NOT NULL,
  payload_digest  char(64) NOT NULL,
  old_value       jsonb,
  new_value       jsonb,
  reason          varchar(500),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT r2_audit_operation_check CHECK (operation IN (
    'REQUIREMENT_PATCH','REQUIREMENT_CONFIRM','ADVISOR_START',
    'ADVISOR_TURN','SELECTION_CREATE','SELECTION_STATUS_UPDATE',
    'SALES_HANDOFF_CREATE','SALES_FOLLOW_UP_NOTE','SALES_ASSIGN'
  )),
  CONSTRAINT r2_audit_digest_check
    CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT r2_audit_project_fkey FOREIGN KEY (project_id)
    REFERENCES public."project" (id) ON DELETE RESTRICT,
  CONSTRAINT r2_audit_actor_fkey FOREIGN KEY (actor_user_id)
    REFERENCES public."user" (id) ON DELETE RESTRICT,
  CONSTRAINT r2_audit_claim_fkey FOREIGN KEY (claim_hash)
    REFERENCES sales_security.actor_claim_consumption (claim_hash)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX r2_audit_claim_key
  ON sales_security.r2_audit_event (claim_hash);
CREATE INDEX r2_audit_project_time_idx
  ON sales_security.r2_audit_event (project_id, created_at DESC, id DESC);

ALTER TABLE sales_security.actor_hmac_key OWNER TO "elevator_sales_definer";
ALTER TABLE sales_security.actor_claim_consumption OWNER TO "elevator_sales_definer";
ALTER TABLE sales_security.r2_audit_event OWNER TO "elevator_sales_definer";

REVOKE ALL ON TABLE
  sales_security.actor_hmac_key,
  sales_security.actor_claim_consumption,
  sales_security.r2_audit_event
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2";

CREATE OR REPLACE FUNCTION sales_security.assert_claim_terminal_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_state text;
BEGIN
  SELECT c.state
  INTO v_state
  FROM sales_security.actor_claim_consumption AS c
  WHERE c.claim_hash = NEW.claim_hash;

  IF v_state = 'PENDING' THEN
    RAISE EXCEPTION 'claim consumption must be finalized before commit'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.guard_claim_consumption_insert_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF NEW.state IS DISTINCT FROM 'PENDING'
     OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()
     OR NEW.completed_at IS NOT NULL
     OR NEW.receipt_type IS NOT NULL
     OR NEW.receipt_id IS NOT NULL
     OR NEW.response_payload IS NOT NULL THEN
    RAISE EXCEPTION
      'claim consumption must start as PENDING in the current transaction'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.protect_claim_consumption_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'claim consumption deletion is disabled'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.state <> 'PENDING'
     OR NEW.state NOT IN ('COMPLETED', 'REJECTED')
     OR OLD.transaction_id IS DISTINCT FROM pg_current_xact_id()
     OR NEW.claim_hash IS DISTINCT FROM OLD.claim_hash
     OR NEW.key_id IS DISTINCT FROM OLD.key_id
     OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
     OR NEW.auth_session_id IS DISTINCT FROM OLD.auth_session_id
     OR NEW.operation IS DISTINCT FROM OLD.operation
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.object_id IS DISTINCT FROM OLD.object_id
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.nonce IS DISTINCT FROM OLD.nonce
     OR NEW.payload_digest IS DISTINCT FROM OLD.payload_digest
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.consumed_at IS DISTINCT FROM OLD.consumed_at
     OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id THEN
    RAISE EXCEPTION 'invalid claim consumption transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_security.protect_r2_audit_event_v3()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'r2 audit events are append-only'
      USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
$fn$;

CREATE CONSTRAINT TRIGGER actor_claim_consumption_terminal_guard
AFTER INSERT OR UPDATE ON sales_security.actor_claim_consumption
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION sales_security.assert_claim_terminal_v3();

CREATE TRIGGER actor_claim_consumption_insert_guard
BEFORE INSERT ON sales_security.actor_claim_consumption
FOR EACH ROW
EXECUTE FUNCTION sales_security.guard_claim_consumption_insert_v3();

CREATE TRIGGER actor_claim_consumption_transition_guard
BEFORE UPDATE OR DELETE ON sales_security.actor_claim_consumption
FOR EACH ROW
EXECUTE FUNCTION sales_security.protect_claim_consumption_v3();

CREATE TRIGGER actor_claim_consumption_truncate_guard
BEFORE TRUNCATE ON sales_security.actor_claim_consumption
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.protect_claim_consumption_v3();

CREATE TRIGGER r2_audit_event_append_only
BEFORE UPDATE OR DELETE ON sales_security.r2_audit_event
FOR EACH ROW
EXECUTE FUNCTION sales_security.protect_r2_audit_event_v3();

CREATE TRIGGER r2_audit_event_truncate_guard
BEFORE TRUNCATE ON sales_security.r2_audit_event
FOR EACH STATEMENT
EXECUTE FUNCTION sales_security.protect_r2_audit_event_v3();

COMMIT;
