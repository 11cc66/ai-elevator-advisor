-- Sales handling of customer quote responses.
-- Apply after migration 20261202110000 and response SQL 20/21.

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
DECLARE
  v_signature text;
BEGIN
  IF to_regclass('public.quotation_draft_publication_response') IS NULL
     OR to_regclass('public.sales_follow_up_note') IS NULL THEN
    RAISE EXCEPTION 'quote response handling schema is missing'
      USING ERRCODE = '42P01';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public'
      AND table_name='sales_follow_up_note'
      AND column_name='quoteResponseId'
  ) THEN
    RAISE EXCEPTION 'quote response follow-up migration is missing'
      USING ERRCODE = '42703';
  END IF;
  FOREACH v_signature IN ARRAY ARRAY[
    'sales_command.app_create_customer_quote_response_v1(jsonb,bytea,text,text,text,text)',
    'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'
  ]
  LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege(
         'elevator_web_runtime_v2',
         to_regprocedure(v_signature),
         'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'quote response command is missing or not executable: %',
        v_signature USING ERRCODE='42501';
    END IF;
  END LOOP;
END;
$precheck$;

CREATE OR REPLACE FUNCTION sales_command.app_append_sales_quote_response_followup_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_handoff_id text,
  p_response_id text,
  p_publication_id text,
  p_status "public"."SalesHandoffStatus",
  p_contact_status varchar,
  p_note text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  note_id text,
  status_after "public"."SalesHandoffStatus",
  handled_at timestamptz,
  replayed boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_request text := p_claim->>'requestId';
  v_digest text := lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text;
  v_handoff public."sales_handoff"%ROWTYPE;
  v_response public."quotation_draft_publication_response"%ROWTYPE;
  v_publication public."quotation_draft_publication"%ROWTYPE;
  v_existing public."sales_follow_up_note"%ROWTYPE;
  v_resolution record;
  v_note_id text := pg_catalog.gen_random_uuid()::text;
  v_handled_at timestamptz;
  v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_handoff_id IS NULL
     OR p_response_id IS NULL OR p_publication_id IS NULL
     OR p_status IS NULL OR p_contact_status IS NULL
     OR btrim(p_contact_status)='' OR length(p_contact_status)>80
     OR p_note IS NULL OR btrim(p_note)='' OR length(p_note)>4000
     OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_response_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_publication_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_FOLLOW_UP'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_response_id),
    sales_security.canonical_field_v2(p_publication_id),
    sales_security.canonical_field_v2(p_status::text),
    sales_security.canonical_field_v2(p_contact_status),
    sales_security.canonical_field_v2(p_note)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_FOLLOW_UP_NOTE',
    p_project_id,p_handoff_id,p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    SELECT n.* INTO v_existing
    FROM public."sales_follow_up_note" AS n
    WHERE n."quoteResponseId"=p_response_id
      AND n."quotePublicationId"=p_publication_id
      AND n."authorUserId"=v_actor;
    SELECT * INTO v_handoff
    FROM public."sales_handoff" AS h
    WHERE h."id"=p_handoff_id
      AND h."projectId"=p_project_id;
    IF NOT FOUND
       OR v_handoff."assignedToId" IS DISTINCT FROM v_actor
       OR NOT sales_security.actor_has_permission_v2(
         v_actor,'sales.manage',p_project_id
       ) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
        NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'noteId',
      (v_claim.response_payload->>'statusAfter')::"public"."SalesHandoffStatus",
      (v_claim.response_payload->>'handledAt')::timestamptz,
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  PERFORM 1 FROM public."project" AS p
  WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_handoff
  FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;
  IF v_handoff."assignedToId" IS DISTINCT FROM v_actor THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_response
  FROM public."quotation_draft_publication_response" AS r
  WHERE r."id"=p_response_id
    AND r."publicationId"=p_publication_id
    AND r."projectId"=p_project_id;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','RESPONSE_NOT_FOUND','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_NOT_FOUND',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;
  SELECT * INTO v_publication
  FROM public."quotation_draft_publication" AS pub
  WHERE pub."id"=p_publication_id
    AND pub."projectId"=p_project_id;
  IF NOT FOUND
     OR v_publication."handoffId" IS DISTINCT FROM p_handoff_id
     OR v_publication."requirementId" IS DISTINCT FROM v_response."requirementId"
     OR v_publication."selectionRunId" IS DISTINCT FROM v_response."selectionRunId"
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_response."requirementId"
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_response."selectionRunId" THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_payload := jsonb_build_object(
    'operation','SALES_QUOTE_RESPONSE_FOLLOW_UP',
    'projectId',p_project_id,
    'handoffId',p_handoff_id,
    'quoteResponseId',p_response_id,
    'quotePublicationId',p_publication_id,
    'responseType',v_response."responseType"::text,
    'status',p_status::text,
    'contactStatus',p_contact_status,
    'note',p_note
  );
  SELECT * INTO v_existing
  FROM public."sales_follow_up_note" AS n
  WHERE n."quoteResponseId"=p_response_id;
  IF FOUND THEN
    IF v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',
        v_existing.id,
        jsonb_build_object(
          'outcome','OK',
          'noteId',v_existing.id,
          'statusAfter',v_existing."statusAfter"::text,
          'handledAt',v_existing."createdAt",
          'replayed',true
        )
      );
      RETURN QUERY SELECT 'OK',v_existing.id,v_existing."statusAfter",
        v_existing."createdAt",true;
      RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',
      v_existing.id,
      jsonb_build_object(
        'outcome','RESPONSE_ALREADY_HANDLED',
        'noteId',v_existing.id,
        'replayed',false
      )
    );
    RETURN QUERY SELECT 'RESPONSE_ALREADY_HANDLED',v_existing.id,
      v_existing."statusAfter",v_existing."createdAt",false;
    RETURN;
  END IF;

  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CLOSED','replayed',false)
    );
    RETURN QUERY SELECT 'CLOSED',NULL::text,
      'CLOSED'::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT'
     OR v_response."requirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_response."selectionRunId" IS DISTINCT FROM v_resolution.selection_run_id
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',p_response_id,
      jsonb_build_object('outcome','RESPONSE_CONTEXT_STALE','replayed',false)
    );
    RETURN QUERY SELECT 'RESPONSE_CONTEXT_STALE',NULL::text,
      NULL::"public"."SalesHandoffStatus",NULL::timestamptz,false;
    RETURN;
  END IF;

  v_handled_at := clock_timestamp();
  INSERT INTO public."sales_follow_up_note" (
    id,"handoffId","authorUserId","contactStatus",note,"createdAt",
    "requestKey","operationType","protocolVersion","requestPayload",
    "statusAfter","quoteResponseId","quotePublicationId"
  ) VALUES (
    v_note_id,p_handoff_id,v_actor,p_contact_status,p_note,v_handled_at,
    v_request,'SALES_FOLLOW_UP_NOTE',2,v_payload,p_status,
    p_response_id,p_publication_id
  );

  UPDATE public."sales_handoff"
  SET status=p_status,"updatedAt"=v_handled_at
  WHERE id=p_handoff_id AND "projectId"=p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'locked handoff disappeared' USING ERRCODE='40001';
  END IF;

  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_FOLLOW_UP_NOTE',
    'SalesHandoff',p_handoff_id,v_request,v_digest,
    jsonb_build_object('status',v_handoff.status::text),
    jsonb_build_object(
      'noteId',v_note_id,
      'status',p_status::text,
      'quoteResponseId',p_response_id,
      'quotePublicationId',p_publication_id,
      'responseType',v_response."responseType"::text
    ),
    NULL
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',v_note_id,
    jsonb_build_object(
      'outcome','OK',
      'noteId',v_note_id,
      'statusAfter',p_status::text,
      'handledAt',v_handled_at,
      'replayed',false
    )
  );
  RETURN QUERY SELECT 'OK',v_note_id,p_status,v_handled_at,false;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_get_customer_quote_publication_v1(
  p_claim jsonb,
  p_signature bytea,
  p_project_id text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_resolution record;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_project_id IS NULL OR p_payload_canonical IS NULL
     OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('CUSTOMER_QUOTE_READ'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('CURRENT')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'CUSTOMER_QUOTE_READ',
    p_project_id,'CURRENT',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;
  IF NOT sales_security.actor_has_permission_v2(
    v_actor,'project.read',p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0)
    );
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome <> 'CURRENT' THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'projectId',p_project_id,
    'publication',jsonb_build_object(
      'publicationId',pub."id",
      'version',qv.version,
      'scope',qv.scope,
      'currency',qv.currency,
      'subtotalAmountMinor',qv."subtotalAmountMinor",
      'taxAmountMinor',qv."taxAmountMinor",
      'totalAmountMinor',qv."totalAmountMinor",
      'dataClassification',qv."dataClassification"::text,
      'validUntil',pub."validUntil",
      'publishedAt',pub."publishedAt",
      'response',(
        SELECT jsonb_build_object(
          'id',r."id",
          'publicationId',r."publicationId",
          'responseType',r."responseType"::text,
          'createdAt',r."createdAt",
          'handlingState',
            CASE WHEN EXISTS (
              SELECT 1
              FROM public."sales_follow_up_note" AS handling
              WHERE handling."quoteResponseId"=r."id"
                AND handling."quotePublicationId"=r."publicationId"
            ) THEN 'HANDLED' ELSE 'PENDING' END,
          'handledAt',(
            SELECT handling."createdAt"
            FROM public."sales_follow_up_note" AS handling
            WHERE handling."quoteResponseId"=r."id"
              AND handling."quotePublicationId"=r."publicationId"
            LIMIT 1
          )
        )
        FROM public."quotation_draft_publication_response" AS r
        WHERE r."publicationId" = pub."id"
          AND r."customerUserId" = v_actor
        LIMIT 1
      ),
      'lines',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'category',l.category::text,
          'description',l.description,
          'amountMinor',l."amountMinor",
          'sortOrder',l."sortOrder"
        ) ORDER BY l."sortOrder")
        FROM public."quotation_draft_line" AS l
        WHERE l."versionId" = qv."id"
      ),'[]'::jsonb)
    )
  )
  INTO v_payload
  FROM public."quotation_draft_publication" AS pub
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  WHERE pub."projectId" = p_project_id
    AND pub."requirementId" = v_resolution.requirement_id
    AND pub."selectionRunId" = v_resolution.selection_run_id
    AND h."boundRequirementId" = v_resolution.requirement_id
    AND h."boundSelectionRunId" = v_resolution.selection_run_id
    AND qv.status = 'INTERNAL_REVIEW_APPROVED';
  IF v_payload IS NULL THEN
    v_payload := jsonb_build_object(
      'projectId',p_project_id,
      'publication',NULL
    );
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',NULL,
      jsonb_build_object('outcome','OK','recordCount',0)
    );
    RETURN QUERY SELECT 'OK',v_payload;
    RETURN;
  END IF;

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','CUSTOMER_QUOTE_READ',
    v_payload->'publication'->>'publicationId',
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',1
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

CREATE OR REPLACE FUNCTION sales_command.app_list_sales_quote_responses_v1(
  p_claim jsonb,
  p_signature bytea,
  p_payload_canonical text
)
RETURNS TABLE (outcome text, payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_canonical text;
  v_payload jsonb;
  v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb;
    RETURN;
  END IF;
  v_canonical := concat_ws('|',
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_QUOTE_RESPONSE_LIST')
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_QUOTE_RESPONSE_LIST',
    NULL,'SALES_QUOTE_RESPONSE_LIST',p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb;
    RETURN;
  END IF;

  SELECT jsonb_build_object(
    'responses',
    coalesce(jsonb_agg(
      jsonb_build_object(
        'responseId',r."id",
        'projectId',p."id",
        'projectName',p."name",
        'handoffId',h."id",
        'publicationId',pub."id",
        'versionId',qv."id",
        'version',qv.version,
        'responseType',r."responseType"::text,
        'createdAt',r."createdAt",
        'contextState',
          CASE
            WHEN resolution.outcome='CURRENT'
             AND resolution.requirement_id=r."requirementId"
             AND resolution.selection_run_id=r."selectionRunId"
            THEN 'CURRENT'
            ELSE 'HISTORICAL'
          END,
        'handlingState',
          CASE WHEN handling.id IS NULL THEN 'PENDING' ELSE 'HANDLED' END,
        'handlingNoteId',handling.id,
        'handledAt',handling."createdAt"
      )
      ORDER BY r."createdAt" DESC,r."id" DESC
    ),'[]'::jsonb)
  )
  INTO v_payload
  FROM public."quotation_draft_publication_response" AS r
  JOIN public."quotation_draft_publication" AS pub
    ON pub."id" = r."publicationId"
   AND pub."projectId" = r."projectId"
   AND pub."requirementId" = r."requirementId"
   AND pub."selectionRunId" = r."selectionRunId"
  JOIN public."quotation_draft_version" AS qv
    ON qv."id" = pub."versionId"
  JOIN public."sales_handoff" AS h
    ON h."id" = pub."handoffId"
   AND h."projectId" = pub."projectId"
  JOIN public."project" AS p
    ON p."id" = r."projectId"
  LEFT JOIN public."sales_follow_up_note" AS handling
    ON handling."quoteResponseId"=r."id"
   AND handling."quotePublicationId"=r."publicationId"
  CROSS JOIN LATERAL
    sales_command.app_resolve_current_completed_selection_v2(p."id") AS resolution
  WHERE h."assignedToId" = v_actor
    AND sales_security.actor_has_permission_v2(
      v_actor,'sales.manage',p."id"
    );

  v_digest := encode(
    sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),
    'hex'
  );
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_QUOTE_RESPONSE_LIST',NULL,
    jsonb_build_object(
      'outcome','OK',
      'resultDigest',v_digest,
      'recordCount',jsonb_array_length(v_payload->'responses')
    )
  );
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

ALTER FUNCTION sales_command.app_append_sales_quote_response_followup_v1(
  jsonb,bytea,text,text,text,text,
  "public"."SalesHandoffStatus",varchar,text,text
) OWNER TO "elevator_sales_definer";

REVOKE ALL ON FUNCTION
  sales_command.app_append_sales_quote_response_followup_v1(
    jsonb,bytea,text,text,text,text,
    "public"."SalesHandoffStatus",varchar,text,text
  )
FROM PUBLIC, "elevator_web_runtime_v2", "elevator_worker_runtime_v2",
     "elevator_maintenance_runtime_v2";
GRANT EXECUTE ON FUNCTION
  sales_command.app_append_sales_quote_response_followup_v1(
    jsonb,bytea,text,text,text,text,
    "public"."SalesHandoffStatus",varchar,text,text
  )
TO "elevator_web_runtime_v2";

DO $postcheck$
BEGIN
  IF has_function_privilege(
       'elevator_worker_runtime_v2',
       'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)',
       'EXECUTE'
     )
     OR has_function_privilege(
       'elevator_maintenance_runtime_v2',
       'sales_command.app_append_sales_quote_response_followup_v1(jsonb,bytea,text,text,text,text,public."SalesHandoffStatus",varchar,text,text)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'non-Web runtime can handle quote responses'
      USING ERRCODE='42501';
  END IF;
END;
$postcheck$;

COMMIT;
