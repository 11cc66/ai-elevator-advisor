BEGIN;
REVOKE ALL ON public.project_fulfillment, public.fulfillment_event
FROM PUBLIC, elevator_web_runtime_v2, elevator_worker_runtime_v2, elevator_maintenance_runtime_v2;
GRANT SELECT, INSERT ON public.project_fulfillment, public.fulfillment_event TO elevator_web_runtime_v2;
GRANT UPDATE (version, state) ON public.project_fulfillment TO elevator_web_runtime_v2;

CREATE OR REPLACE FUNCTION sales_command.fulfillment_contract_basis(
  p_actor text, p_project text, p_archive text, p_require_current boolean
) RETURNS TABLE (
  "ownerId" text, "confirmationId" text, "publicationId" text, "quoteVersionId" text,
  "selectionRunId" text, "contractFileVersionId" text, configuration text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT h."assignedToId", c.id, c."publicationId", c."versionId", c."selectionRunId",
         a."fileVersionId", concat_ws(' / ', q."selectedBrand", q."selectedModelCode", q."selectedConfigurationCode")
  FROM public.signed_contract_archive a
  JOIN public.sales_handoff h ON h.id=a."handoffId" AND h."projectId"=a."projectId"
  JOIN public.quotation_draft_publication_confirmation c ON c.id=a."quoteConfirmationId"
    AND c."publicationId"=a."quotePublicationId" AND c."versionId"=a."quoteVersionId"
    AND c."projectId"=a."projectId" AND c."handoffId"=h.id
  JOIN public.quotation_draft_version q ON q.id=c."versionId"
  WHERE a.id=p_archive AND a."projectId"=p_project AND a.status='PUBLISHED'
    AND a."publishedAt" IS NOT NULL AND h.status <> 'CLOSED' AND h."assignedToId" IS NOT NULL
    AND (sales_security.actor_has_permission_v2(p_actor,'project.manage',p_project)
      OR (h."assignedToId"=p_actor AND sales_security.actor_has_permission_v2(p_actor,'sales.manage',p_project)))
    AND (NOT p_require_current OR (
      h."boundSelectionRunId"=c."selectionRunId" AND h."boundRequirementId"=c."requirementId"
      AND c."publicationId"=(SELECT pub.id FROM public.quotation_draft_publication pub
        WHERE pub."projectId"=p_project ORDER BY pub."publishedAt" DESC,pub.id DESC LIMIT 1)
    ))
$$;
ALTER FUNCTION sales_command.fulfillment_contract_basis(text,text,text,boolean) OWNER TO elevator_sales_definer;
REVOKE ALL ON FUNCTION sales_command.fulfillment_contract_basis(text,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sales_command.fulfillment_contract_basis(text,text,text,boolean) TO elevator_web_runtime_v2;
COMMIT;
