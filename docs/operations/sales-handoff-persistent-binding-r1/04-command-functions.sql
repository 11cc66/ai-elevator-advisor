-- Generated candidate assembled from R8 complete bodies and R9 corrections.
-- Source: docs/product/app-workbench-r2-sales-handoff-invalidation-design-r8.md
-- Source: docs/product/app-workbench-r2-sales-handoff-invalidation-design-r9.md
-- Not compiled or executed.

BEGIN;
-- sales_command.app_resolve_current_completed_selection_v2
CREATE OR REPLACE FUNCTION sales_command.app_resolve_current_completed_selection_v2(
  p_project_id text
)
RETURNS TABLE (outcome text, requirement_id text, selection_run_id text,
  selection_status "public"."SelectionRunStatus")
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
WITH latest_requirement AS (
  SELECT br.id,br.status
  FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id
  ORDER BY br.version DESC,br.id DESC
  LIMIT 1
),
matching_runs AS (
  SELECT sr.*
  FROM public."selection_run" AS sr
  JOIN latest_requirement AS br
    ON br.id=sr."requirementId"
   AND br.status='CUSTOMER_CONFIRMED'
  WHERE sr."projectId"=p_project_id
),
run_at_ms AS (
  SELECT sr.*,date_trunc('milliseconds',sr."createdAt") AS run_ms
  FROM matching_runs AS sr
),
latest_time AS (
  SELECT max(run_ms) AS latest_ms FROM run_at_ms
),
latest_runs AS (
  SELECT *
  FROM run_at_ms
  WHERE run_ms=(SELECT latest_ms FROM latest_time)
),
latest_stats AS (
  SELECT count(*) AS candidate_count FROM latest_runs
),
resolved AS (
  SELECT
    br.id AS requirement_id,
    br.status AS requirement_status,
    run.id AS selection_run_id,
    run.status AS selection_status,
    st.candidate_count
  FROM (SELECT 1) AS anchor
  LEFT JOIN latest_requirement AS br ON true
  LEFT JOIN latest_stats AS st ON true
  LEFT JOIN latest_runs AS run ON st.candidate_count=1
)
SELECT
  CASE
    WHEN p_project_id IS NULL
      OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN 'INVALID_ARGUMENT'
    WHEN requirement_id IS NULL THEN 'NO_REQUIREMENT'
    WHEN requirement_status<>'CUSTOMER_CONFIRMED' THEN 'REQUIREMENT_NOT_CONFIRMED'
    WHEN coalesce(candidate_count,0)=0 THEN 'NO_MATCH'
    WHEN candidate_count>1 THEN 'AMBIGUOUS'
    WHEN selection_status<>'COMPLETED' THEN 'SELECTION_NOT_COMPLETED'
    ELSE 'CURRENT'
  END,
  requirement_id,
  CASE WHEN candidate_count=1 THEN selection_run_id END,
  CASE WHEN candidate_count=1 THEN selection_status END
FROM resolved;
$fn$;

-- sales_command.app_sales_create_handoff_v2
CREATE OR REPLACE FUNCTION sales_command.app_sales_create_handoff_v2(
  p_claim jsonb,p_signature bytea,p_project_id text,p_summary text,p_budget_concern text
)
RETURNS TABLE (outcome text,handoff_id text,context_state text,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_request text:=p_claim->>'requestId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text; v_resolution record;
  v_existing public."sales_handoff"%ROWTYPE;
  v_id text:=pg_catalog.gen_random_uuid()::text; v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_summary IS NULL OR btrim(p_summary)=''
     OR length(p_summary)>4000
     OR (p_budget_concern IS NOT NULL AND length(p_budget_concern)>2000) THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,false;
    RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_HANDOFF_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2('PROJECT'),
    sales_security.canonical_field_v2(p_summary),
    sales_security.canonical_field_v2(p_budget_concern));
  SELECT * INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_HANDOFF_CREATE',p_project_id,'PROJECT',v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'sales.handoff.create',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'handoffId',
      v_claim.response_payload->>'contextState',true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.handoff.create',p_project_id) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','handoffId',NULL,'contextState',NULL,'replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,false; RETURN;
  END IF;
  SELECT * INTO v_resolution
  FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',NULL,
      jsonb_build_object('outcome','CONTEXT_UNAVAILABLE','handoffId',NULL,'contextState',v_resolution.outcome,'replayed',false));
    RETURN QUERY SELECT 'CONTEXT_UNAVAILABLE',NULL::text,
      v_resolution.outcome,false; RETURN;
  END IF;
  v_payload:=jsonb_build_object('operation','SALES_HANDOFF_CREATE',
    'projectId',p_project_id,'requirementId',v_resolution.requirement_id,
    'selectionRunId',v_resolution.selection_run_id,'summary',p_summary,
    'budgetConcern',p_budget_concern);
  SELECT * INTO v_existing FROM public."sales_handoff" AS h
  WHERE h."projectId"=p_project_id
    AND h."boundRequirementId"=v_resolution.requirement_id
    AND h."boundSelectionRunId"=v_resolution.selection_run_id FOR UPDATE;
  IF FOUND THEN
    IF v_existing.status='CLOSED' THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',v_existing.id,
        jsonb_build_object('outcome','CLOSED','handoffId',v_existing.id,'contextState','CLOSED','replayed',false));
      RETURN QUERY SELECT 'CLOSED',v_existing.id,'CLOSED',false; RETURN;
    END IF;
    IF v_existing."createPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_HANDOFF_CREATE',v_existing.id,
        jsonb_build_object('outcome','OK','handoffId',v_existing.id,
          'contextState','ACTIONABLE','replayed',true));
      RETURN QUERY SELECT 'OK',v_existing.id,'ACTIONABLE',true; RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_HANDOFF_CREATE',v_existing.id,
      jsonb_build_object('outcome','CONTEXT_EXISTS','handoffId',v_existing.id,'contextState','ACTIONABLE','replayed',false));
    RETURN QUERY SELECT 'CONTEXT_EXISTS',v_existing.id,'ACTIONABLE',false; RETURN;
  END IF;
  INSERT INTO public."sales_handoff"
    (id,"projectId","createdById",status,summary,"budgetConcern",
     "boundRequirementId","requirementProjectId","boundSelectionRunId",
     "selectionRunProjectId","selectionRunRequirementId","createPayload",
     "createdAt","updatedAt")
  VALUES (v_id,p_project_id,v_actor,'PENDING_FOLLOW_UP',p_summary,
    p_budget_concern,v_resolution.requirement_id,p_project_id,
    v_resolution.selection_run_id,p_project_id,v_resolution.requirement_id,
    v_payload,clock_timestamp(),clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_HANDOFF_CREATE',
    'SalesHandoff',v_id,v_request,v_digest,NULL,
    jsonb_build_object('handoffId',v_id,'requirementId',v_resolution.requirement_id,
      'selectionRunId',v_resolution.selection_run_id),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_HANDOFF_CREATE',v_id,
    jsonb_build_object('outcome','OK','handoffId',v_id,
      'contextState','ACTIONABLE','replayed',false));
  RETURN QUERY SELECT 'OK',v_id,'ACTIONABLE',false;
END;
$fn$;

-- sales_command.app_append_sales_followup_v2
CREATE OR REPLACE FUNCTION sales_command.app_append_sales_followup_v2(
  p_claim jsonb,p_signature bytea,p_project_id text,p_handoff_id text,
  p_status "public"."SalesHandoffStatus",p_contact_status varchar,p_note text
)
RETURNS TABLE (outcome text,note_id text,status_after "public"."SalesHandoffStatus",replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_request text:=p_claim->>'requestId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text; v_handoff public."sales_handoff"%ROWTYPE;
  v_existing public."sales_follow_up_note"%ROWTYPE;
  v_note_id text:=pg_catalog.gen_random_uuid()::text;
  v_resolution record; v_payload jsonb;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_handoff_id IS NULL OR p_status IS NULL OR p_contact_status IS NULL
     OR btrim(p_contact_status)='' OR length(p_contact_status)>80
     OR p_note IS NULL OR btrim(p_note)='' OR length(p_note)>4000 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,
      NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_FOLLOW_UP_NOTE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id),
    sales_security.canonical_field_v2(p_status::text),
    sales_security.canonical_field_v2(p_contact_status),
    sales_security.canonical_field_v2(p_note));
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_FOLLOW_UP_NOTE',p_project_id,p_handoff_id,v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'sales.manage',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::"public"."SalesHandoffStatus",false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'noteId',
      (v_claim.response_payload->>'statusAfter')::"public"."SalesHandoffStatus",true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::"public"."SalesHandoffStatus",false;
    RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'sales.manage',p_project_id) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','FORBIDDEN','noteId',NULL,'statusAfter',NULL,'replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  SELECT * INTO v_handoff FROM public."sales_handoff" AS h
  WHERE h.id=p_handoff_id AND h."projectId"=p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',NULL,
      jsonb_build_object('outcome','NOT_FOUND','noteId',NULL,'statusAfter',NULL,'replayed',false));
    RETURN QUERY SELECT 'NOT_FOUND',NULL::text,NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  IF v_handoff.status='CLOSED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CLOSED','noteId',NULL,'statusAfter','CLOSED','replayed',false));
    RETURN QUERY SELECT 'CLOSED',NULL::text,'CLOSED'::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  IF v_handoff."boundRequirementId" IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','LEGACY_UNBOUND','noteId',NULL,'statusAfter',NULL,'replayed',false));
    RETURN QUERY SELECT 'LEGACY_UNBOUND',NULL::text,NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  SELECT * INTO v_resolution FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id);
  IF v_resolution.outcome<>'CURRENT'
     OR v_handoff."boundRequirementId" IS DISTINCT FROM v_resolution.requirement_id
     OR v_handoff."boundSelectionRunId" IS DISTINCT FROM v_resolution.selection_run_id THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_handoff.id,
      jsonb_build_object('outcome','CONTEXT_STALE','noteId',NULL,'statusAfter',NULL,'replayed',false));
    RETURN QUERY SELECT 'CONTEXT_STALE',NULL::text,NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  v_payload:=jsonb_build_object('operation','SALES_FOLLOW_UP_NOTE',
    'projectId',p_project_id,'handoffId',p_handoff_id,'status',p_status::text,
    'contactStatus',p_contact_status,'note',p_note);
  INSERT INTO public."sales_follow_up_note"
    (id,"handoffId","authorUserId","contactStatus",note,"createdAt","requestKey",
     "operationType","protocolVersion","requestPayload","statusAfter")
  VALUES (v_note_id,p_handoff_id,v_actor,p_contact_status,p_note,
    clock_timestamp(),v_request,'SALES_FOLLOW_UP_NOTE',2,v_payload,p_status)
  ON CONFLICT ("authorUserId","operationType","requestKey")
  WHERE "operationType" IS NOT NULL AND "requestKey" IS NOT NULL DO NOTHING
  RETURNING id INTO v_note_id;
  IF v_note_id IS NULL THEN
    SELECT * INTO v_existing FROM public."sales_follow_up_note" AS n
    WHERE n."authorUserId"=v_actor AND n."operationType"='SALES_FOLLOW_UP_NOTE'
      AND n."requestKey"=v_request FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'note conflict without row' USING ERRCODE='23505';
    END IF;
    IF v_existing."requestPayload" IS NOT DISTINCT FROM v_payload THEN
      PERFORM sales_security.finalize_sales_actor_claim_v3(
        v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',v_existing.id,
        jsonb_build_object('outcome','OK','noteId',v_existing.id,
          'statusAfter',v_existing."statusAfter"::text,'replayed',true));
      RETURN QUERY SELECT 'OK',v_existing.id,v_existing."statusAfter",true; RETURN;
    END IF;
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_FOLLOW_UP_NOTE',v_existing.id,
      jsonb_build_object('outcome','IDEMPOTENCY_KEY_REUSED','noteId',v_existing.id,'statusAfter',NULL,'replayed',false));
    RETURN QUERY SELECT 'IDEMPOTENCY_KEY_REUSED',v_existing.id,
      NULL::"public"."SalesHandoffStatus",false; RETURN;
  END IF;
  UPDATE public."sales_handoff" SET status=p_status,"updatedAt"=clock_timestamp()
  WHERE id=p_handoff_id AND "projectId"=p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'locked handoff disappeared' USING ERRCODE='40001';
  END IF;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SALES_FOLLOW_UP_NOTE',
    'SalesHandoff',p_handoff_id,v_request,v_digest,
    jsonb_build_object('status',v_handoff.status::text),
    jsonb_build_object('noteId',v_note_id,'status',p_status::text),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_FOLLOW_UP_NOTE',p_handoff_id,
    jsonb_build_object('outcome','OK','noteId',v_note_id,
      'statusAfter',p_status::text,'replayed',false));
  RETURN QUERY SELECT 'OK',v_note_id,p_status,false;
END;
$fn$;

-- sales_command.app_list_sales_handoffs_v2
CREATE OR REPLACE FUNCTION sales_command.app_list_sales_handoffs_v2(
  p_claim jsonb,p_signature bytea,p_search text,p_offset integer,p_page_size integer
)
RETURNS TABLE (outcome text,payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_canonical text; v_payload jsonb; v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_search IS NULL
     OR length(p_search)>160 OR p_offset IS NULL OR p_offset<0
     OR p_offset>1000000 OR p_page_size IS NULL
     OR p_page_size<1 OR p_page_size>100 THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb; RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(NULL),
    sales_security.canonical_field_v2('SALES_LIST'),
    sales_security.canonical_field_v2(p_search),p_offset::text,p_page_size::text);
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_LIST',NULL,'SALES_LIST',v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb; RETURN;
  END IF;
  WITH authorized AS (
    SELECT h.*,p.name AS project_name,r.outcome AS resolver_outcome,
      r.requirement_id AS current_requirement_id,
      r.selection_run_id AS current_selection_run_id,
      r.selection_status AS current_selection_status
    FROM public."sales_handoff" AS h
    JOIN public."project" AS p ON p.id=h."projectId"
    CROSS JOIN LATERAL sales_command.app_resolve_current_completed_selection_v2(h."projectId") AS r
    WHERE sales_security.actor_has_permission_v2(v_actor,'sales.manage',h."projectId")
      AND (p_search='' OR coalesce(h.summary,'') ILIKE '%'||p_search||'%'
        OR coalesce(h."budgetConcern",'') ILIKE '%'||p_search||'%'
        OR p.name ILIKE '%'||p_search||'%')
  ),counted AS (SELECT count(*) AS total_count FROM authorized),
  paged AS (SELECT * FROM authorized ORDER BY "updatedAt" DESC,id DESC
    OFFSET p_offset LIMIT p_page_size)
  SELECT jsonb_build_object(
    'total',(SELECT total_count FROM counted),
    'handoffs',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,'projectId',p."projectId",'projectName',p.project_name,
        'boundRequirementId',p."boundRequirementId",
        'boundSelectionRunId',p."boundSelectionRunId",
        'status',p.status::text,'summary',p.summary,
        'budgetConcern',p."budgetConcern",'createdAt',p."createdAt",
        'updatedAt',p."updatedAt",
        'currentSelectionStatus',p.current_selection_status::text,
        'notes',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id',n.id,'contactStatus',n."contactStatus",'note',n.note,
            'statusAfter',n."statusAfter"::text,'createdAt',n."createdAt")
            ORDER BY n."createdAt" DESC,n.id DESC)
          FROM public."sales_follow_up_note" AS n WHERE n."handoffId"=p.id),'[]'::jsonb),
        'contextState',CASE
          WHEN p."boundRequirementId" IS NULL THEN 'LEGACY_UNBOUND'
          WHEN p.status='CLOSED' THEN 'CLOSED'
          WHEN p.resolver_outcome='CURRENT'
            AND p."boundRequirementId"=p.current_requirement_id
            AND p."boundSelectionRunId"=p.current_selection_run_id THEN 'ACTIONABLE'
          WHEN p.resolver_outcome='CURRENT' THEN 'HISTORICAL'
          ELSE p.resolver_outcome END,
        'currentRequirementId',p.current_requirement_id,
        'currentSelectionRunId',p.current_selection_run_id)
        ORDER BY p."updatedAt" DESC,p.id DESC)
      FROM paged AS p),'[]'::jsonb)
  ) INTO v_payload;
  v_digest:=encode(sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),'hex');
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_LIST',NULL,
    jsonb_build_object('outcome','OK','resultDigest',v_digest,
      'recordCount',coalesce((v_payload->>'total')::integer,0)));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

-- sales_command.app_get_sales_handoff_context_v2
CREATE OR REPLACE FUNCTION sales_command.app_get_sales_handoff_context_v2(
  p_claim jsonb,p_signature bytea,p_project_id text,p_handoff_id text
)
RETURNS TABLE (outcome text,payload jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_canonical text; v_payload jsonb; v_digest text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_handoff_id IS NULL OR p_project_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR (p_handoff_id <> 'CURRENT'
       AND p_handoff_id !~ '^[A-Za-z0-9_-]{1,128}$') THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::jsonb; RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SALES_GET_CONTEXT'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_handoff_id));
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SALES_GET_CONTEXT',p_project_id,p_handoff_id,v_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT 'READ_REPLAY_REQUIRES_NEW_CLAIM',NULL::jsonb; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::jsonb; RETURN;
  END IF;
  IF NOT (
    sales_security.actor_has_permission_v2(v_actor,'sales.manage',p_project_id)
    OR (
      p_handoff_id='CURRENT'
      AND sales_security.actor_has_permission_v2(
        v_actor,'sales.handoff.create',p_project_id
      )
    )
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_GET_CONTEXT',NULL,
      jsonb_build_object('outcome','FORBIDDEN','recordCount',0));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::jsonb; RETURN;
  END IF;
  SELECT jsonb_build_object(
    'id',h.id,'projectId',h."projectId",'projectName',p.name,
    'boundRequirementId',h."boundRequirementId",
    'boundSelectionRunId',h."boundSelectionRunId",
    'status',h.status::text,'summary',h.summary,
    'budgetConcern',h."budgetConcern",'createdAt',h."createdAt",
    'updatedAt',h."updatedAt",
    'currentSelectionStatus',r.selection_status::text,
    'notes',CASE
      WHEN sales_security.actor_has_permission_v2(
        v_actor,'sales.manage',p_project_id
      ) THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',n.id,'contactStatus',n."contactStatus",'note',n.note,
          'statusAfter',n."statusAfter"::text,'createdAt',n."createdAt")
          ORDER BY n."createdAt" DESC,n.id DESC)
        FROM public."sales_follow_up_note" AS n WHERE n."handoffId"=h.id),'[]'::jsonb)
      ELSE '[]'::jsonb
    END,
    'contextState',CASE
      WHEN h."boundRequirementId" IS NULL THEN 'LEGACY_UNBOUND'
      WHEN h.status='CLOSED' THEN 'CLOSED'
      WHEN r.outcome='CURRENT' AND h."boundRequirementId"=r.requirement_id
        AND h."boundSelectionRunId"=r.selection_run_id THEN 'ACTIONABLE'
      WHEN r.outcome='CURRENT' THEN 'HISTORICAL'
      ELSE r.outcome END,
    'currentRequirementId',r.requirement_id,
    'currentSelectionRunId',r.selection_run_id)
  INTO v_payload
  FROM public."sales_handoff" AS h
  JOIN public."project" AS p ON p.id=h."projectId"
  CROSS JOIN LATERAL
    sales_command.app_resolve_current_completed_selection_v2(p_project_id) AS r
  WHERE h."projectId"=p_project_id
    AND (
      (p_handoff_id='CURRENT'
        AND r.outcome='CURRENT'
        AND h."boundRequirementId"=r.requirement_id
        AND h."boundSelectionRunId"=r.selection_run_id)
      OR
      (p_handoff_id<>'CURRENT' AND h.id=p_handoff_id)
    )
  ORDER BY h."updatedAt" DESC,h.id DESC
  LIMIT 1;
  IF v_payload IS NULL THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SALES_GET_CONTEXT',NULL,
      jsonb_build_object('outcome','NOT_FOUND','recordCount',0));
    RETURN QUERY SELECT 'NOT_FOUND',NULL::jsonb; RETURN;
  END IF;
  v_digest:=encode(sales_security.digest(convert_to(v_payload::text,'UTF8'),'sha256'),'hex');
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SALES_GET_CONTEXT',p_handoff_id,
    jsonb_build_object('outcome','OK','resultDigest',v_digest,'recordCount',1));
  RETURN QUERY SELECT 'OK',v_payload;
END;
$fn$;

-- sales_command.app_create_requirement_version_v3
CREATE OR REPLACE FUNCTION sales_command.app_create_requirement_version_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_expected_version integer,p_conversation_id text,p_installation_scenario text,
  p_fields jsonb,p_missing_fields jsonb,p_source text,p_payload_canonical text
)
RETURNS TABLE (outcome text,requirement_id text,version integer,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_digest text:=lower(coalesce(p_claim->>'payloadDigest',''));
  v_canonical text; v_current record;
  v_id text:=pg_catalog.gen_random_uuid()::text;
  v_revision text:=pg_catalog.gen_random_uuid()::text;
  v_scenario "public"."InstallationScenario";
  v_source "public"."RequirementRevisionSource";
  v_next integer;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS NULL OR p_expected_version IS NULL
     OR p_expected_version<0 OR p_installation_scenario IS NULL
     OR p_fields IS NULL OR p_missing_fields IS NULL OR p_source IS NULL
     OR p_payload_canonical IS NULL OR jsonb_typeof(p_fields)<>'object'
     OR jsonb_typeof(p_missing_fields)<>'array' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::integer,false; RETURN;
  END IF;
  IF p_installation_scenario NOT IN ('OLD_BUILDING_ADDITION',
    'EXISTING_ELEVATOR_RENOVATION','NEW_BUILDING_INSTALLATION')
     OR p_source NOT IN ('CHAT_USER','MOCK_AI','USER_EDIT') THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::integer,false; RETURN;
  END IF;
  v_scenario:=p_installation_scenario::"public"."InstallationScenario";
  v_source:=p_source::"public"."RequirementRevisionSource";
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('REQUIREMENT_PATCH'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_object_id),
    sales_security.canonical_field_v2(p_expected_version::text),
    sales_security.canonical_field_v2(p_conversation_id),
    sales_security.canonical_field_v2(p_installation_scenario),
    sales_security.canonical_json_v3(p_fields),
    sales_security.canonical_json_v3(p_missing_fields),
    sales_security.canonical_field_v2(p_source));
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'REQUIREMENT_PATCH',p_project_id,p_object_id,p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'advisor.use',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'requirementId',
      (v_claim.response_payload->>'version')::integer,true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::integer,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'advisor.use',p_project_id) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','REQUIREMENT_PATCH',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,false; RETURN;
  END IF;
  IF p_conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public."advisor_conversation" AS c
    WHERE c.id=p_conversation_id AND c."projectId"=p_project_id
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','REQUIREMENT_PATCH',NULL,
      jsonb_build_object('outcome','CONTEXT_CONFLICT','replayed',false));
    RETURN QUERY SELECT 'CONTEXT_CONFLICT',NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT br.id,br.version INTO v_current
  FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id
  ORDER BY br.version DESC,br.id DESC LIMIT 1;
  IF (p_expected_version=0 AND FOUND) OR (p_expected_version<>0 AND NOT FOUND)
     OR (p_expected_version<>0 AND v_current.version<>p_expected_version) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','REQUIREMENT_PATCH',NULL,
      jsonb_build_object('outcome','VERSION_CONFLICT','replayed',false));
    RETURN QUERY SELECT 'VERSION_CONFLICT',NULL::text,NULL::integer,false; RETURN;
  END IF;
  v_next:=CASE WHEN p_expected_version=0 THEN 1 ELSE p_expected_version+1 END;
  INSERT INTO public."building_requirement"
    (id,"projectId","conversationId","installationScenario",status,version,
     fields,"missingFields","professionalReviewRequired","createdById",
     "updatedById","createdAt","updatedAt")
  VALUES (v_id,p_project_id,p_conversation_id,v_scenario,'DRAFT',v_next,
    p_fields,p_missing_fields,true,v_actor,v_actor,clock_timestamp(),clock_timestamp());
  INSERT INTO public."requirement_revision"
    (id,"requirementId",version,source,snapshot,"missingFields",status,
     "createdById","createdAt")
  VALUES (v_revision,v_id,v_next,v_source,p_fields,p_missing_fields,'DRAFT',
    v_actor,clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'REQUIREMENT_PATCH',
    'BuildingRequirement',v_id,p_claim->>'requestId',v_digest,NULL,
    jsonb_build_object('requirementId',v_id,'version',v_next),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','REQUIREMENT_PATCH',v_id,
    jsonb_build_object('outcome','OK','requirementId',v_id,
      'version',v_next,'replayed',false));
  RETURN QUERY SELECT 'OK',v_id,v_next,false;
END;
$fn$;

-- sales_command.app_confirm_requirement_v3
CREATE OR REPLACE FUNCTION sales_command.app_confirm_requirement_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_requirement_id text,p_expected_version integer,p_payload_canonical text
)
RETURNS TABLE (outcome text,requirement_id text,version integer,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_current public."building_requirement"%ROWTYPE;
  v_new text:=pg_catalog.gen_random_uuid()::text;
  v_revision text:=pg_catalog.gen_random_uuid()::text;
  v_canonical text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS DISTINCT FROM p_requirement_id
     OR p_requirement_id IS NULL OR p_expected_version IS NULL
     OR p_expected_version<1 OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::integer,false; RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('REQUIREMENT_CONFIRM'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_requirement_id),
    sales_security.canonical_field_v2(p_expected_version::text));
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'REQUIREMENT_CONFIRM',p_project_id,p_requirement_id,p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'advisor.use',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'requirementId',
      (v_claim.response_payload->>'version')::integer,true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::integer,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'advisor.use',p_project_id) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','REQUIREMENT_CONFIRM',NULL,
      jsonb_build_object('outcome','FORBIDDEN','replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT * INTO v_current FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id
  ORDER BY br.version DESC,br.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_current.id IS DISTINCT FROM p_requirement_id
     OR v_current.version IS DISTINCT FROM p_expected_version
     OR v_current.status='CUSTOMER_CONFIRMED'
     OR v_current."missingFields"<>'[]'::jsonb THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','REQUIREMENT_CONFIRM',NULL,
      jsonb_build_object('outcome','VERSION_CONFLICT','requirementId',p_requirement_id,
        'version',p_expected_version,'replayed',false));
    RETURN QUERY SELECT 'VERSION_CONFLICT',p_requirement_id,p_expected_version,false; RETURN;
  END IF;
  INSERT INTO public."building_requirement"
    (id,"projectId","conversationId","installationScenario",status,version,
     fields,"missingFields","professionalReviewRequired","createdById",
     "updatedById","createdAt","updatedAt")
  VALUES (v_new,p_project_id,v_current."conversationId",
    v_current."installationScenario",'CUSTOMER_CONFIRMED',v_current.version+1,
    v_current.fields,v_current."missingFields",true,v_actor,v_actor,
    clock_timestamp(),clock_timestamp());
  INSERT INTO public."requirement_revision"
    (id,"requirementId",version,source,snapshot,"missingFields",status,
     "createdById","createdAt")
  VALUES (v_revision,v_new,v_current.version+1,'USER_EDIT',
    v_current.fields,v_current."missingFields",'CUSTOMER_CONFIRMED',v_actor,
    clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'REQUIREMENT_CONFIRM',
    'BuildingRequirement',v_new,p_claim->>'requestId',
    lower(p_claim->>'payloadDigest'),NULL,
    jsonb_build_object('requirementId',v_new,'version',v_current.version+1),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','REQUIREMENT_CONFIRM',v_new,
    jsonb_build_object('outcome','OK','requirementId',v_new,
      'version',v_current.version+1,'replayed',false));
  RETURN QUERY SELECT 'OK',v_new,v_current.version+1,false;
END;
$fn$;

-- sales_command.app_start_advisor_conversation_v3
CREATE OR REPLACE FUNCTION sales_command.app_start_advisor_conversation_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_installation_scenario text,p_initial_fields jsonb,
  p_initial_missing_fields jsonb,p_initial_assistant_message text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text,conversation_id text,requirement_id text,
  version integer,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_conversation text:=pg_catalog.gen_random_uuid()::text;
  v_requirement text:=pg_catalog.gen_random_uuid()::text;
  v_revision text:=pg_catalog.gen_random_uuid()::text;
  v_next integer; v_scenario "public"."InstallationScenario"; v_canonical text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS DISTINCT FROM 'PROJECT' OR p_installation_scenario IS NULL
     OR p_initial_fields IS NULL OR p_initial_missing_fields IS NULL
     OR jsonb_typeof(p_initial_fields)<>'object'
     OR jsonb_typeof(p_initial_missing_fields)<>'array'
     OR p_initial_assistant_message IS NULL
     OR btrim(p_initial_assistant_message)='' OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::text,NULL::integer,false; RETURN;
  END IF;
  v_scenario:=p_installation_scenario::"public"."InstallationScenario";
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('ADVISOR_START'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_object_id),
    sales_security.canonical_field_v2(p_installation_scenario),
    sales_security.canonical_json_v3(p_initial_fields),
    sales_security.canonical_json_v3(p_initial_missing_fields),
    sales_security.canonical_field_v2(p_initial_assistant_message));
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'ADVISOR_START',p_project_id,p_object_id,p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'advisor.use',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::integer,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'conversationId',
      v_claim.response_payload->>'requirementId',
      (v_claim.response_payload->>'version')::integer,true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::text,NULL::integer,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'advisor.use',p_project_id) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','ADVISOR_START',NULL,
      jsonb_build_object('outcome','FORBIDDEN','version',0,'replayed',false));
    RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::text,NULL::integer,false; RETURN;
  END IF;
  SELECT coalesce(max(br.version),0)+1 INTO v_next
  FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id;
  IF v_next IS NULL OR v_next<1 THEN
    RAISE EXCEPTION 'invalid next requirement version' USING ERRCODE='23514';
  END IF;
  INSERT INTO public."advisor_conversation"
    (id,"projectId","createdById",provider,status,"createdAt","updatedAt")
  VALUES (v_conversation,p_project_id,v_actor,'MOCK','ACTIVE',
    clock_timestamp(),clock_timestamp());
  INSERT INTO public."building_requirement"
    (id,"projectId","conversationId","installationScenario",status,version,
     fields,"missingFields","professionalReviewRequired","createdById",
     "updatedById","createdAt","updatedAt")
  VALUES (v_requirement,p_project_id,v_conversation,v_scenario,'DRAFT',v_next,
    p_initial_fields,p_initial_missing_fields,true,v_actor,v_actor,
    clock_timestamp(),clock_timestamp());
  INSERT INTO public."requirement_revision"
    (id,"requirementId",version,source,snapshot,"missingFields",status,
     "createdById","createdAt")
  VALUES (v_revision,v_requirement,v_next,'MOCK_AI',p_initial_fields,
    p_initial_missing_fields,'DRAFT',v_actor,clock_timestamp());
  INSERT INTO public."advisor_message"
    (id,"conversationId",sequence,role,content,provider,"structuredPayload","createdAt")
  VALUES (pg_catalog.gen_random_uuid()::text,v_conversation,1,'ASSISTANT',
    p_initial_assistant_message,'MOCK',NULL,clock_timestamp());
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'ADVISOR_START',
    'AdvisorConversation',v_conversation,p_claim->>'requestId',
    lower(p_claim->>'payloadDigest'),NULL,
    jsonb_build_object('conversationId',v_conversation,
      'requirementId',v_requirement,'version',v_next),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','ADVISOR_START',v_conversation,
    jsonb_build_object('outcome','OK','conversationId',v_conversation,
      'requirementId',v_requirement,'version',v_next,'replayed',false));
  RETURN QUERY SELECT 'OK',v_conversation,v_requirement,v_next,false;
END;
$fn$;

-- sales_command.app_finish_advisor_turn_v3
CREATE OR REPLACE FUNCTION sales_command.app_finish_advisor_turn_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_conversation_id text,p_expected_requirement_version integer,
  p_expected_last_message_sequence integer,p_user_message text,
  p_assistant_message text,p_final_fields jsonb,p_final_missing_fields jsonb,
  p_provider_snapshot jsonb,p_payload_canonical text
)
RETURNS TABLE (outcome text,requirement_id text,version integer,
  assistant_message_id text,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_conversation public."advisor_conversation"%ROWTYPE;
  v_current public."building_requirement"%ROWTYPE;
  v_new text:=pg_catalog.gen_random_uuid()::text;
  v_revision text:=pg_catalog.gen_random_uuid()::text;
  v_user text:=pg_catalog.gen_random_uuid()::text;
  v_assistant text:=pg_catalog.gen_random_uuid()::text;
  v_last integer; v_canonical text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS DISTINCT FROM p_conversation_id
     OR p_conversation_id IS NULL OR p_expected_requirement_version IS NULL
     OR p_expected_requirement_version<1 OR p_expected_last_message_sequence IS NULL
     OR p_expected_last_message_sequence<0 OR p_user_message IS NULL
     OR btrim(p_user_message)='' OR p_assistant_message IS NULL
     OR btrim(p_assistant_message)='' OR p_final_fields IS NULL
     OR p_final_missing_fields IS NULL OR jsonb_typeof(p_final_fields)<>'object'
     OR jsonb_typeof(p_final_missing_fields)<>'array'
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,NULL::integer,NULL::text,false; RETURN;
  END IF;
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('ADVISOR_TURN'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_object_id),
    sales_security.canonical_field_v2(p_conversation_id),
    sales_security.canonical_field_v2(p_expected_requirement_version::text),
    sales_security.canonical_field_v2(p_expected_last_message_sequence::text),
    sales_security.canonical_field_v2(p_user_message),
    sales_security.canonical_field_v2(p_assistant_message),
    sales_security.canonical_json_v3(p_final_fields),
    sales_security.canonical_json_v3(p_final_missing_fields),
    sales_security.canonical_json_v3(p_provider_snapshot));
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,NULL::integer,NULL::text,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'ADVISOR_TURN',p_project_id,p_object_id,p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'advisor.use',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,NULL::integer,NULL::text,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'requirementId',
      (v_claim.response_payload->>'version')::integer,
      v_claim.response_payload->>'assistantMessageId',true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,NULL::integer,NULL::text,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  SELECT * INTO v_conversation FROM public."advisor_conversation" AS c
  WHERE c.id=p_conversation_id FOR UPDATE;
  IF NOT FOUND OR NOT sales_security.actor_has_permission_v2(
    v_actor,'advisor.use',p_project_id)
     OR v_conversation."projectId"<>p_project_id
     OR v_conversation.status<>'ACTIVE' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','ADVISOR_TURN',NULL,
      jsonb_build_object('outcome','CONTEXT_CONFLICT','replayed',false));
    RETURN QUERY SELECT 'CONTEXT_CONFLICT',NULL::text,NULL::integer,NULL::text,false; RETURN;
  END IF;
  SELECT coalesce(max(m.sequence),0) INTO v_last FROM public."advisor_message" AS m
  WHERE m."conversationId"=p_conversation_id;
  SELECT * INTO v_current FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id
  ORDER BY br.version DESC,br.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_current.version<>p_expected_requirement_version
     OR v_last<>p_expected_last_message_sequence THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','ADVISOR_TURN',NULL,
      jsonb_build_object('outcome','VERSION_CONFLICT','replayed',false));
    RETURN QUERY SELECT 'VERSION_CONFLICT',NULL::text,NULL::integer,NULL::text,false; RETURN;
  END IF;
  INSERT INTO public."advisor_message"
    (id,"conversationId",sequence,role,content,provider,"structuredPayload","createdAt")
  VALUES (v_user,p_conversation_id,v_last+1,'USER',p_user_message,'MOCK',NULL,clock_timestamp());
  INSERT INTO public."building_requirement"
    (id,"projectId","conversationId","installationScenario",status,version,
     fields,"missingFields","professionalReviewRequired","createdById",
     "updatedById","createdAt","updatedAt")
  VALUES (v_new,p_project_id,p_conversation_id,v_current."installationScenario",
    'DRAFT',v_current.version+1,p_final_fields,p_final_missing_fields,true,
    v_actor,v_actor,clock_timestamp(),clock_timestamp());
  INSERT INTO public."requirement_revision"
    (id,"requirementId",version,source,snapshot,"missingFields",status,
     "createdById","createdAt")
  VALUES (v_revision,v_new,v_current.version+1,'MOCK_AI',p_final_fields,
    p_final_missing_fields,'DRAFT',v_actor,clock_timestamp());
  INSERT INTO public."advisor_message"
    (id,"conversationId",sequence,role,content,provider,"structuredPayload","createdAt")
  VALUES (v_assistant,p_conversation_id,v_last+2,'ASSISTANT',p_assistant_message,
    'MOCK',p_provider_snapshot,clock_timestamp());
  UPDATE public."advisor_conversation" SET "updatedAt"=clock_timestamp()
  WHERE id=p_conversation_id;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'ADVISOR_TURN',
    'AdvisorConversation',p_conversation_id,p_claim->>'requestId',
    lower(p_claim->>'payloadDigest'),NULL,
    jsonb_build_object('requirementId',v_new,'version',v_current.version+1,
      'assistantMessageId',v_assistant),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','ADVISOR_TURN',p_conversation_id,
    jsonb_build_object('outcome','OK','requirementId',v_new,
      'version',v_current.version+1,'assistantMessageId',v_assistant,'replayed',false));
  RETURN QUERY SELECT 'OK',v_new,v_current.version+1,v_assistant,false;
END;
$fn$;

-- sales_command.app_create_selection_run_v3
CREATE OR REPLACE FUNCTION sales_command.app_create_selection_run_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_requirement_id text,p_expected_version integer,p_input_snapshot jsonb,
  p_result jsonb,p_payload_canonical text
)
RETURNS TABLE (outcome text,selection_run_id text,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record; v_actor text:=p_claim->>'actorUserId';
  v_current public."building_requirement"%ROWTYPE;
  v_run text:=pg_catalog.gen_random_uuid()::text;
  v_status "public"."SelectionRunStatus";
  v_item jsonb; v_canonical text;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS DISTINCT FROM p_requirement_id
     OR p_requirement_id IS NULL OR p_expected_version IS NULL
     OR p_expected_version<1 OR p_input_snapshot IS NULL OR p_result IS NULL
     OR p_payload_canonical IS NULL
     OR jsonb_typeof(p_input_snapshot)<>'object'
     OR jsonb_typeof(p_result)<>'object'
     OR p_result->>'status' NOT IN ('COMPLETED','NO_VALID_MATCH')
     OR jsonb_typeof(p_result->'recommendations')<>'array'
     OR jsonb_typeof(p_result->'alternatives')<>'array'
     OR jsonb_typeof(p_result->'improvementCandidates')<>'array' THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,false; RETURN;
  END IF;
  v_status:=(p_result->>'status')::"public"."SelectionRunStatus";
  v_canonical:=concat_ws('|',
    sales_security.canonical_field_v2('SELECTION_CREATE'),
    sales_security.canonical_field_v2(p_project_id),
    sales_security.canonical_field_v2(p_object_id),
    sales_security.canonical_field_v2(p_requirement_id),
    sales_security.canonical_field_v2(p_expected_version::text),
    sales_security.canonical_json_v3(p_input_snapshot),
    sales_security.canonical_json_v3(p_result));
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT 'INVALID_REQUEST',NULL::text,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SELECTION_CREATE',p_project_id,p_object_id,p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(v_actor,'selection.run',p_project_id) THEN
      RETURN QUERY SELECT 'FORBIDDEN',NULL::text,false; RETURN;
    END IF;
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'selectionRunId',true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,false; RETURN;
  END IF;
  PERFORM 1 FROM public."project" AS p WHERE p.id=p_project_id FOR UPDATE;
  SELECT * INTO v_current FROM public."building_requirement" AS br
  WHERE br."projectId"=p_project_id
  ORDER BY br.version DESC,br.id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_current.id IS DISTINCT FROM p_requirement_id
     OR v_current.version IS DISTINCT FROM p_expected_version
     OR v_current.status<>'CUSTOMER_CONFIRMED' THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,'REJECTED','SELECTION_CREATE',NULL,
      jsonb_build_object('outcome','VERSION_CONFLICT','requirementId',p_requirement_id,
        'version',p_expected_version,'replayed',false));
    RETURN QUERY SELECT 'VERSION_CONFLICT',p_requirement_id,p_expected_version,false; RETURN;
  END IF;
  INSERT INTO public."selection_run"
    (id,"projectId","requirementId","requirementProjectId","createdById",
     "rulesVersion",status,"inputSnapshot","outputSnapshot","createdAt")
  VALUES (v_run,p_project_id,p_requirement_id,p_project_id,v_actor,
    p_result->>'rulesVersion',v_status,p_input_snapshot,p_result,clock_timestamp());
  FOR v_item IN SELECT value FROM jsonb_array_elements(
    coalesce(p_result->'recommendations','[]'::jsonb) ||
    coalesce(p_result->'alternatives','[]'::jsonb) ||
    coalesce(p_result->'improvementCandidates','[]'::jsonb))
  LOOP
    IF v_item->'product'->>'productId' IS NULL
       OR v_item->'product'->>'specificationVersion' IS NULL
       OR v_item->>'budgetAssessment' IS NULL
       OR v_item->>'recommendationType' IS NULL
       OR jsonb_typeof(v_item->'matchingReasons')<>'array'
       OR jsonb_typeof(v_item->'unmatchedConstraints')<>'array'
       OR jsonb_typeof(v_item->'warnings')<>'array'
       OR jsonb_typeof(v_item->'sourceReferences')<>'array' THEN
      RAISE EXCEPTION 'invalid selection recommendation' USING ERRCODE='22023';
    END IF;
    INSERT INTO public."selection_recommendation"
      (id,"selectionRunId","productId","specVersion","budgetAssessment",
       "recommendationType",reasons,limitations,"sourceReferences","createdAt")
    VALUES (pg_catalog.gen_random_uuid()::text,v_run,
      v_item->'product'->>'productId',
      (v_item->'product'->>'specificationVersion')::integer,
      (v_item->>'budgetAssessment')::"public"."BudgetAssessment",
      v_item->>'recommendationType',v_item->'matchingReasons',
      coalesce(v_item->'unmatchedConstraints','[]'::jsonb) ||
        coalesce(v_item->'warnings','[]'::jsonb),
      v_item->'sourceReferences',clock_timestamp());
  END LOOP;
  PERFORM sales_security.append_r2_audit_event_v3(
    v_claim.claim_hash,p_project_id,v_actor,'SELECTION_CREATE',
    'SelectionRun',v_run,p_claim->>'requestId',lower(p_claim->>'payloadDigest'),
    NULL,jsonb_build_object('selectionRunId',v_run,'status',v_status::text),NULL);
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'COMPLETED','SELECTION_CREATE',v_run,
    jsonb_build_object('outcome','OK','selectionRunId',v_run,'replayed',false));
  RETURN QUERY SELECT 'OK',v_run,false;
END;
$fn$;

-- sales_command.app_create_customer_project_v1
CREATE OR REPLACE FUNCTION sales_command.app_create_customer_project_v1(
  p_claim jsonb,
  p_signature bytea,
  p_name text,
  p_address text,
  p_installation_scenario text,
  p_payload_canonical text
)
RETURNS TABLE (
  outcome text,
  project_id text,
  project_code text,
  customer_id text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_claim record;
  v_actor text := p_claim->>'actorUserId';
  v_user_name text;
  v_customer text;
  v_customer_inserted text;
  v_project text := pg_catalog.gen_random_uuid()::text;
  v_project_code text;
  v_customer_role text;
  v_canonical text;
BEGIN
  IF p_claim IS NULL
     OR p_signature IS NULL
     OR p_name IS NULL
     OR btrim(p_name) = ''
     OR length(p_name) > 160
     OR p_address IS NULL
     OR btrim(p_address) = ''
     OR length(p_address) > 300
     OR p_installation_scenario IS NULL
     OR p_installation_scenario NOT IN (
       'OLD_BUILDING_ADDITION',
       'EXISTING_ELEVATOR_RENOVATION',
       'NEW_BUILDING_INSTALLATION'
     )
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT
      'INVALID_ARGUMENT', NULL::text, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  v_canonical := concat_ws(
    '|',
    sales_security.canonical_field_v2('PROJECT_CREATE'),
    sales_security.canonical_field_v2('PROJECT_CREATE'),
    sales_security.canonical_field_v2(btrim(p_name)),
    sales_security.canonical_field_v2(btrim(p_address)),
    sales_security.canonical_field_v2(p_installation_scenario)
  );
  IF v_canonical IS DISTINCT FROM p_payload_canonical THEN
    RETURN QUERY SELECT
      'INVALID_REQUEST', NULL::text, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT *
  INTO v_claim
  FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,
    p_signature,
    'PROJECT_CREATE',
    NULL,
    'PROJECT_CREATE',
    p_payload_canonical
  );
  IF v_claim.outcome IN ('REPLAY', 'REQUEST_REPLAY') THEN
    IF NOT sales_security.actor_has_permission_v2(
      v_actor,
      'project.create',
      NULL
    ) THEN
      RETURN QUERY SELECT
        'FORBIDDEN', NULL::text, NULL::text, NULL::text, false;
      RETURN;
    END IF;
    RETURN QUERY SELECT
      v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'projectId',
      v_claim.response_payload->>'projectCode',
      v_claim.response_payload->>'customerId',
      true;
    RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT
      v_claim.outcome, NULL::text, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  IF NOT sales_security.actor_has_permission_v2(
    v_actor,
    'project.create',
    NULL
  ) THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'PROJECT_CREATE',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'projectId', NULL,
        'projectCode', NULL,
        'customerId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'FORBIDDEN', NULL::text, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT u.name
  INTO v_user_name
  FROM public."user" AS u
  WHERE u.id = v_actor;
  IF NOT FOUND THEN
    PERFORM sales_security.finalize_sales_actor_claim_v3(
      v_claim.claim_hash,
      'REJECTED',
      'PROJECT_CREATE',
      NULL,
      jsonb_build_object(
        'outcome', 'FORBIDDEN',
        'projectId', NULL,
        'projectCode', NULL,
        'customerId', NULL,
        'replayed', false
      )
    );
    RETURN QUERY SELECT
      'FORBIDDEN', NULL::text, NULL::text, NULL::text, false;
    RETURN;
  END IF;

  SELECT c.id
  INTO v_customer
  FROM public."customer" AS c
  WHERE c."userId" = v_actor;
  IF v_customer IS NULL THEN
    v_customer := pg_catalog.gen_random_uuid()::text;
    INSERT INTO public."customer" (
      id,
      "userId",
      "organizationName",
      "contactName",
      "dataClassification",
      "createdById",
      "createdAt",
      "updatedAt"
    )
    VALUES (
      v_customer,
      v_actor,
      v_user_name || '（DEMO 账户）',
      v_user_name,
      'DEMO_MOCK',
      v_actor,
      clock_timestamp(),
      clock_timestamp()
    )
    ON CONFLICT ("userId") DO NOTHING
    RETURNING id INTO v_customer_inserted;
    IF v_customer_inserted IS NULL THEN
      SELECT c.id
      INTO v_customer
      FROM public."customer" AS c
      WHERE c."userId" = v_actor;
    ELSE
      v_customer := v_customer_inserted;
    END IF;
  END IF;
  IF v_customer IS NULL THEN
    RAISE EXCEPTION 'customer resolution failed'
      USING ERRCODE = '23514';
  END IF;

  SELECT r.id
  INTO v_customer_role
  FROM public."role" AS r
  WHERE r.code = 'CUSTOMER';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_ROLE_NOT_CONFIGURED'
      USING ERRCODE = '23514';
  END IF;

  v_project_code :=
    'DEMO-MVP-' ||
    upper(substr(replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8));
  INSERT INTO public."project" (
    id,
    "projectCode",
    "customerId",
    name,
    address,
    "projectType",
    status,
    "dataClassification",
    "createdById",
    "createdAt",
    "updatedAt"
  )
  VALUES (
    v_project,
    v_project_code,
    v_customer,
    btrim(p_name),
    btrim(p_address),
    p_installation_scenario::public."ProjectType",
    'DRAFT',
    'DEMO_MOCK',
    v_actor,
    clock_timestamp(),
    clock_timestamp()
  );

  INSERT INTO public."user_role" (
    id,
    "userId",
    "roleId",
    scope,
    "projectId",
    "createdAt"
  )
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    v_actor,
    v_customer_role,
    'PROJECT',
    v_project,
    clock_timestamp()
  );

  INSERT INTO public."audit_log" (
    id,
    "actorUserId",
    action,
    "objectType",
    "objectId",
    "newValue",
    "requestId",
    "createdAt"
  )
  VALUES (
    pg_catalog.gen_random_uuid()::text,
    v_actor,
    'project.created',
    'Project',
    v_project,
    jsonb_build_object(
      'projectCode', v_project_code,
      'name', btrim(p_name),
      'customerId', v_customer,
      'projectType', p_installation_scenario
    ),
    p_claim->>'requestId',
    clock_timestamp()
  );

  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,
    'COMPLETED',
    'PROJECT_CREATE',
    v_project,
    jsonb_build_object(
      'outcome', 'OK',
      'projectId', v_project,
      'projectCode', v_project_code,
      'customerId', v_customer,
      'replayed', false
    )
  );
  RETURN QUERY SELECT
    'OK', v_project, v_project_code, v_customer, false;
END;
$fn$;

-- sales_command.app_update_selection_run_status_v3
CREATE OR REPLACE FUNCTION sales_command.app_update_selection_run_status_v3(
  p_claim jsonb,p_signature bytea,p_project_id text,p_object_id text,
  p_selection_run_id text,p_expected_status text,p_next_status text,
  p_payload_canonical text
)
RETURNS TABLE (outcome text,selection_run_id text,replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE v_claim record;
BEGIN
  IF p_claim IS NULL OR p_signature IS NULL OR p_project_id IS NULL
     OR p_object_id IS NULL OR p_selection_run_id IS NULL
     OR p_expected_status IS NULL OR p_next_status IS NULL
     OR p_payload_canonical IS NULL THEN
    RETURN QUERY SELECT 'INVALID_ARGUMENT',NULL::text,false; RETURN;
  END IF;
  SELECT * INTO v_claim FROM sales_security.consume_sales_actor_claim_v3(
    p_claim,p_signature,'SELECTION_STATUS_UPDATE',p_project_id,p_object_id,
    p_payload_canonical);
  IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY') THEN
    RETURN QUERY SELECT v_claim.response_payload->>'outcome',
      v_claim.response_payload->>'selectionRunId',true; RETURN;
  END IF;
  IF v_claim.outcome IS DISTINCT FROM 'CONSUMED' THEN
    RETURN QUERY SELECT v_claim.outcome,NULL::text,false; RETURN;
  END IF;
  PERFORM sales_security.finalize_sales_actor_claim_v3(
    v_claim.claim_hash,'REJECTED','SELECTION_STATUS_UPDATE',NULL,
    jsonb_build_object('outcome','OPERATION_DISABLED','replayed',false));
  RETURN QUERY SELECT 'OPERATION_DISABLED',p_selection_run_id,false;
END;
$fn$;
COMMIT;
