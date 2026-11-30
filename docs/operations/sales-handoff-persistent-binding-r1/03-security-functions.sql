-- Generated candidate assembled from R8 complete bodies and R9 corrections.
-- Source: docs/product/app-workbench-r2-sales-handoff-invalidation-design-r8.md
-- Source: docs/product/app-workbench-r2-sales-handoff-invalidation-design-r9.md
-- Not compiled or executed.

BEGIN;
-- sales_security.canonical_field_v2
CREATE OR REPLACE FUNCTION sales_security.canonical_field_v2(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $fn$
  SELECT CASE
    WHEN p_value IS NULL THEN '-'
    ELSE octet_length(p_value)::text || ':' || p_value
  END
$fn$;

-- sales_security.canonical_json_v3
CREATE OR REPLACE FUNCTION sales_security.canonical_json_v3(p_value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_text text;
  v_invalid_number boolean;
BEGIN
  IF p_value IS NULL THEN
    RETURN '-';
  END IF;

  WITH RECURSIVE nodes(path,value) AS (
    SELECT ARRAY[]::bigint[], p_value
    UNION ALL
    SELECT
      parent.path || child.child_ordinal,
      child.value
    FROM nodes AS parent
    CROSS JOIN LATERAL (
      SELECT
        row_number() OVER (
          ORDER BY
            octet_length(convert_to(item.key, 'UTF8')),
            convert_to(item.key, 'UTF8')
        )::bigint AS child_ordinal,
        item.value
      FROM jsonb_each(
        CASE WHEN jsonb_typeof(parent.value) = 'object'
          THEN parent.value ELSE '{}'::jsonb END
      )
        WITH ORDINALITY AS item(key, value, ordinality)
      UNION ALL
      SELECT item.ordinality::bigint, item.value
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(parent.value) = 'array'
          THEN parent.value ELSE '[]'::jsonb END
      )
        WITH ORDINALITY AS item(value, ordinality)
    ) AS child
  )
  SELECT bool_or(
    CASE
      WHEN jsonb_typeof(value) = 'number' THEN
        (value #>> '{}')::numeric <> 0
        AND (
          abs((value #>> '{}')::numeric) < 0.000001
          OR abs((value #>> '{}')::numeric)
            >= 1000000000000000000000
        )
      ELSE false
    END
  )
  INTO v_invalid_number
  FROM nodes;
  IF coalesce(v_invalid_number,false) THEN
    RAISE EXCEPTION 'JSON number is outside the JavaScript canonical range'
      USING ERRCODE = '22023';
  END IF;

  WITH RECURSIVE nodes(path,value,prefix) AS (
    SELECT ARRAY[]::bigint[], p_value, ''::text
    UNION ALL
    SELECT
      parent.path || child.child_ordinal,
      child.value,
      CASE WHEN child.child_ordinal=1 THEN '' ELSE ',' END
      || CASE
        WHEN child.object_key IS NULL THEN ''
        ELSE to_jsonb(child.object_key)::text || ':'
      END
    FROM nodes AS parent
    CROSS JOIN LATERAL (
      SELECT
        row_number() OVER (
          ORDER BY
            octet_length(convert_to(item.key, 'UTF8')),
            convert_to(item.key, 'UTF8')
        )::bigint AS child_ordinal,
        item.key AS object_key,
        item.value
      FROM jsonb_each(
        CASE WHEN jsonb_typeof(parent.value) = 'object'
          THEN parent.value ELSE '{}'::jsonb END
      )
        WITH ORDINALITY AS item(key, value, ordinality)
      UNION ALL
      SELECT
        item.ordinality::bigint,
        NULL::text,
        item.value
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(parent.value) = 'array'
          THEN parent.value ELSE '[]'::jsonb END
      )
        WITH ORDINALITY AS item(value, ordinality)
    ) AS child
  ),
  tokens(order_key,token) AS (
    SELECT
      path || ARRAY[0::bigint],
      prefix || CASE jsonb_typeof(value)
        WHEN 'null' THEN 'null'
        WHEN 'boolean' THEN value::text
        WHEN 'number' THEN
          trim_scale((value #>> '{}')::numeric)::text
        WHEN 'string' THEN to_jsonb(value #>> '{}')::text
        WHEN 'object' THEN '{'
        WHEN 'array' THEN '['
      END
    FROM nodes
    UNION ALL
    SELECT
      path || ARRAY[9223372036854775807::bigint],
      CASE jsonb_typeof(value)
        WHEN 'object' THEN '}'
        WHEN 'array' THEN ']'
      END
    FROM nodes
    WHERE jsonb_typeof(value) IN ('object','array')
  )
  SELECT coalesce(string_agg(token, '' ORDER BY order_key),'')
  INTO v_text
  FROM tokens;
  RETURN 'j:' || octet_length(v_text)::text || ':' || v_text;
END;
$fn$;

-- sales_security.assert_sales_actor_v2
CREATE OR REPLACE FUNCTION sales_security.assert_sales_actor_v2(
  p_claim jsonb, p_signature bytea, p_expected_operation text,
  p_payload_canonical text
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_actor text := p_claim->>'actorUserId';
  v_session text := p_claim->>'authSessionId';
  v_request text := p_claim->>'requestId';
  v_operation text := p_claim->>'operation';
  v_nonce text := p_claim->>'nonce';
  v_key text := p_claim->>'keyId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_issued bigint; v_expires bigint; v_now bigint;
  v_secret bytea; v_expected bytea; v_actual text;
BEGIN
  IF p_claim IS NULL OR jsonb_typeof(p_claim) <> 'object'
     OR p_signature IS NULL OR octet_length(p_signature) <> 32
     OR p_expected_operation IS NULL OR p_payload_canonical IS NULL
     OR v_actor IS NULL OR v_actor !~ '^[A-Za-z0-9_-]{1,128}$'
     OR v_session IS NULL OR char_length(v_session)>256
        OR v_session !~ '^[A-Za-z0-9_-]+$'
     OR v_request IS NULL OR v_request !~ '^[A-Za-z0-9_-]{16,100}$'
     OR v_operation IS DISTINCT FROM p_expected_operation
     OR v_nonce IS NULL OR v_nonce !~ '^[A-Za-z0-9_-]{16,128}$'
     OR v_key IS NULL OR v_key !~ '^[A-Za-z0-9_-]{1,64}$'
     OR v_digest !~ '^[0-9a-f]{64}$'
     OR p_claim->>'issuedAtEpoch' IS NULL
     OR p_claim->>'expiresAtEpoch' IS NULL THEN
    RETURN 'INVALID_CLAIM';
  END IF;
  BEGIN
    v_issued := (p_claim->>'issuedAtEpoch')::bigint;
    v_expires := (p_claim->>'expiresAtEpoch')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN 'INVALID_CLAIM';
  END;
  v_now := floor(extract(epoch FROM clock_timestamp()))::bigint;
  IF v_issued > v_now + 5 OR v_expires <= v_now
     OR v_expires <= v_issued OR v_expires - v_issued > 120 THEN
    RETURN 'INVALID_CLAIM_WINDOW';
  END IF;
  SELECT k.secret INTO v_secret
  FROM sales_security.actor_hmac_key AS k
  WHERE k.key_id=v_key AND k.not_before<=clock_timestamp()
    AND k.not_after>clock_timestamp() AND k.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN 'UNKNOWN_OR_REVOKED_KEY'; END IF;
  v_expected := sales_security.hmac(
    convert_to(concat_ws('|','v2',v_key,v_actor,v_session,v_request,
      v_operation,v_issued::text,v_expires::text,v_nonce,v_digest),'UTF8'),
    v_secret,'sha256');
  IF p_signature IS DISTINCT FROM v_expected THEN RETURN 'INVALID_SIGNATURE'; END IF;
  v_actual := encode(sales_security.digest(
    convert_to(p_payload_canonical,'UTF8'),'sha256'),'hex');
  IF v_actual IS DISTINCT FROM v_digest THEN RETURN 'PAYLOAD_MISMATCH'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."session" AS s
    WHERE s.id=v_session AND s."userId"=v_actor
      AND s."expiresAt">clock_timestamp()
  ) THEN RETURN 'INVALID_SESSION'; END IF;
  RETURN 'OK';
END;
$fn$;

-- sales_security.actor_has_permission_v2
CREATE OR REPLACE FUNCTION sales_security.actor_has_permission_v2(
  p_actor_user_id text,
  p_permission_code text,
  p_project_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public."user_role" AS ur
    JOIN public."role_permission" AS rp ON rp."roleId" = ur."roleId"
    WHERE ur."userId" = p_actor_user_id
      AND rp."permissionCode" = p_permission_code
      AND (ur.scope = 'GLOBAL'
        OR (ur.scope = 'PROJECT' AND ur."projectId" = p_project_id))
  )
$fn$;

-- sales_security.consume_sales_actor_claim_v3
CREATE OR REPLACE FUNCTION sales_security.consume_sales_actor_claim_v3(
  p_claim jsonb,
  p_signature bytea,
  p_expected_operation text,
  p_expected_project_id text,
  p_expected_object_id text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text, claim_hash bytea, actor_user_id text,
  request_id text, receipt_type text, receipt_id text,
  response_payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_key_id text := p_claim->>'keyId';
  v_actor text := p_claim->>'actorUserId';
  v_operation text := p_claim->>'operation';
  v_project text := nullif(p_claim->>'projectId', '');
  v_object text := nullif(p_claim->>'objectId', '');
  v_request text := p_claim->>'requestId';
  v_nonce text := p_claim->>'nonce';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest', ''));
  v_issued bigint;
  v_expires bigint;
  v_basis text;
  v_hash bytea;
  v_inserted bytea;
  v_existing sales_security.actor_claim_consumption%ROWTYPE;
  v_actor_check text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_expected_operation IS NULL OR p_payload_canonical IS NULL
     OR octet_length(p_payload_canonical) > 262144
     OR v_project IS DISTINCT FROM p_expected_project_id
     OR v_object IS DISTINCT FROM p_expected_object_id THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_key_id IS NULL OR v_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     OR v_operation IS DISTINCT FROM p_expected_operation
     OR (p_expected_operation = 'SALES_LIST'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_LIST'))
     OR (p_expected_operation = 'DOMAIN_AUDIT_APPEND_GLOBAL'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'GLOBAL'))
     OR (p_expected_operation = 'PROJECT_CREATE'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'PROJECT_CREATE'))
     OR (p_expected_operation = 'SALES_QUALIFY'
       AND (v_project IS NOT NULL OR v_object IS DISTINCT FROM 'SALES_QUALIFY'))
     OR (p_expected_operation NOT IN (
         'SALES_LIST',
         'DOMAIN_AUDIT_APPEND_GLOBAL',
        'PROJECT_CREATE',
        'SALES_QUALIFY'
       )
       AND (v_project IS NULL OR v_project !~ '^[A-Za-z0-9_-]{1,128}$'
         OR v_object IS NULL OR v_object !~ '^[A-Za-z0-9_-]{1,128}$')) THEN
    RETURN QUERY SELECT 'INVALID_CLAIM_SCOPE', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;

  v_actor_check := sales_security.assert_sales_actor_v2(
    p_claim, p_signature, p_expected_operation, p_payload_canonical
  );
  IF v_actor_check IS DISTINCT FROM 'OK' THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  IF v_actor IS NULL OR v_request IS NULL OR v_nonce IS NULL
     OR v_digest !~ '^[0-9a-f]{64}$'
     OR p_claim->>'issuedAtEpoch' IS NULL
     OR p_claim->>'expiresAtEpoch' IS NULL THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  BEGIN
    v_issued := (p_claim->>'issuedAtEpoch')::bigint;
    v_expires := (p_claim->>'expiresAtEpoch')::bigint;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN QUERY SELECT 'INVALID_CLAIM', NULL::bytea,
      NULL::text, NULL::text, NULL::text, NULL::text, NULL::jsonb;
    RETURN;
  END;

  v_basis := concat_ws('|',
    sales_security.canonical_field_v2('claim-consume-v2'),
    sales_security.canonical_field_v2(v_key_id),
    sales_security.canonical_field_v2(v_actor),
    sales_security.canonical_field_v2(p_claim->>'authSessionId'),
    sales_security.canonical_field_v2(v_request),
    sales_security.canonical_field_v2(v_operation),
    sales_security.canonical_field_v2(v_project),
    sales_security.canonical_field_v2(v_object),
    sales_security.canonical_field_v2(v_issued::text),
    sales_security.canonical_field_v2(v_expires::text),
    sales_security.canonical_field_v2(v_nonce),
    sales_security.canonical_field_v2(v_digest)
  );
  v_hash := sales_security.digest(convert_to(v_basis,'UTF8'),'sha256');
  INSERT INTO sales_security.actor_claim_consumption AS c (
    claim_hash,key_id,actor_user_id,auth_session_id,operation,project_id,
    object_id,request_id,nonce,payload_digest,issued_at,expires_at
  ) VALUES (
    v_hash,v_key_id,v_actor,p_claim->>'authSessionId',v_operation,v_project,
    v_object,v_request,v_nonce,v_digest,to_timestamp(v_issued),
    to_timestamp(v_expires)
  ) ON CONFLICT DO NOTHING RETURNING c.claim_hash INTO v_inserted;
  IF v_inserted IS NOT NULL THEN
    RETURN QUERY SELECT 'CONSUMED',v_hash,v_actor,v_request,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing
  FROM sales_security.actor_claim_consumption AS c
  WHERE c.claim_hash = v_hash;
  IF FOUND THEN
    IF v_existing.state = 'PENDING'
       AND v_existing.transaction_id = pg_current_xact_id() THEN
      RETURN QUERY SELECT 'CLAIM_ALREADY_IN_TRANSACTION',
        v_hash,v_existing.actor_user_id,v_existing.request_id::text,
        NULL::text,NULL::text,NULL::jsonb;
      RETURN;
    END IF;
    IF v_existing.state IN ('COMPLETED','REJECTED')
       AND v_existing.actor_user_id = v_actor
       AND v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest THEN
      RETURN QUERY SELECT 'REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'CLAIM_CONFLICT',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.request_id = v_request;
  IF FOUND THEN
    IF v_existing.operation = v_operation
       AND v_existing.project_id IS NOT DISTINCT FROM v_project
       AND v_existing.object_id IS NOT DISTINCT FROM v_object
       AND v_existing.payload_digest = v_digest
       AND v_existing.state IN ('COMPLETED','REJECTED') THEN
      RETURN QUERY SELECT 'REQUEST_REPLAY',v_existing.claim_hash,
        v_existing.actor_user_id,v_existing.request_id::text,
        v_existing.receipt_type::text,v_existing.receipt_id,
        v_existing.response_payload;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'REQUEST_ID_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.actor_user_id = v_actor AND c.nonce = v_nonce;
  IF FOUND THEN
    RETURN QUERY SELECT 'NONCE_REUSED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  SELECT * INTO v_existing FROM sales_security.actor_claim_consumption AS c
  WHERE c.transaction_id = pg_current_xact_id();
  IF FOUND THEN
    RETURN QUERY SELECT 'TRANSACTION_ALREADY_CONSUMED',v_existing.claim_hash,
      v_existing.actor_user_id,v_existing.request_id::text,
      NULL::text,NULL::text,NULL::jsonb;
    RETURN;
  END IF;
  RAISE EXCEPTION 'claim consumption unique conflict without matching row'
    USING ERRCODE = '23505';
END;
$fn$;

-- sales_security.finalize_sales_actor_claim_v3
CREATE OR REPLACE FUNCTION sales_security.finalize_sales_actor_claim_v3(
  p_claim_hash bytea,
  p_state text,
  p_receipt_type text,
  p_receipt_id text,
  p_response_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_updated integer;
BEGIN
  IF p_claim_hash IS NULL OR p_state NOT IN ('COMPLETED','REJECTED')
     OR p_receipt_type IS NULL OR p_response_payload IS NULL
     OR jsonb_typeof(p_response_payload) <> 'object' THEN
    RAISE EXCEPTION 'invalid claim finalization' USING ERRCODE = '22023';
  END IF;
  UPDATE sales_security.actor_claim_consumption
  SET state=p_state, receipt_type=p_receipt_type, receipt_id=p_receipt_id,
      response_payload=p_response_payload, completed_at=clock_timestamp()
  WHERE claim_hash=p_claim_hash
    AND transaction_id=pg_current_xact_id()
    AND state='PENDING';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'claim finalization must match current transaction'
      USING ERRCODE = '23514';
  END IF;
END;
$fn$;

-- sales_security.append_r2_audit_event_v3
CREATE OR REPLACE FUNCTION sales_security.append_r2_audit_event_v3(
  p_claim_hash bytea, p_project_id text, p_actor_user_id text,
  p_operation text, p_object_type text, p_object_id text,
  p_request_id text, p_payload_digest text,
  p_old_value jsonb, p_new_value jsonb, p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_id text := pg_catalog.gen_random_uuid()::text;
BEGIN
  IF p_claim_hash IS NULL OR p_project_id IS NULL
     OR p_actor_user_id IS NULL OR p_operation IS NULL
     OR p_object_type IS NULL OR p_object_id IS NULL
     OR p_request_id IS NULL OR p_payload_digest IS NULL
     OR p_payload_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid r2 audit event' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sales_security.actor_claim_consumption AS c
    WHERE c.claim_hash = p_claim_hash
      AND c.project_id = p_project_id
      AND c.actor_user_id = p_actor_user_id
      AND c.operation = p_operation
      AND c.request_id = p_request_id
      AND c.payload_digest = p_payload_digest
      AND c.state = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'r2 audit event not bound to active claim'
      USING ERRCODE = '23514';
  END IF;
  INSERT INTO sales_security.r2_audit_event
    (id, project_id, actor_user_id, operation, object_type, object_id,
     request_id, claim_hash, payload_digest, old_value, new_value, reason)
  VALUES
    (v_id, p_project_id, p_actor_user_id, p_operation, p_object_type,
     p_object_id, p_request_id, p_claim_hash, p_payload_digest,
     p_old_value, p_new_value, p_reason);
  RETURN v_id;
END;
$fn$;
COMMIT;
