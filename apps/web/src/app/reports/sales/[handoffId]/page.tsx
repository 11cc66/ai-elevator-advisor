import { notFound } from "next/navigation";

import {
  DocumentReviewReportView,
  ReportUnavailableView,
} from "@/components/document-review-report";
import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { loadControlledSalesHandoffs } from "@/modules/mvp/sales-command-read";
import { listSalesHandoffs } from "@/modules/mvp/store";
import { loadSalesHandoffDocumentReviewReport } from "@/modules/reports/document-review-report";
import { AppError } from "@/server/http/errors";

export const dynamic = "force-dynamic";

export default async function SalesDocumentReviewReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ handoffId: string }>;
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { handoffId } = await params;
  const { projectId } = await searchParams;
  if (!projectId) {
    notFound();
  }
  const { session } = await requireProjectPageAccess(
    projectId,
    PERMISSIONS.SALES_MANAGE,
  );
  const commandConfig = readSalesCommandSigningConfig();
  const handoffs = commandConfig
    ? await loadControlledSalesHandoffs({
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
        config: commandConfig,
      })
    : await listSalesHandoffs();
  const handoff = handoffs.find(
    (entry) =>
      entry.id === handoffId &&
      entry.projectId === projectId,
  );
  if (!handoff) {
    notFound();
  }

  let result: Awaited<
    ReturnType<typeof loadSalesHandoffDocumentReviewReport>
  >;
  try {
    result = await loadSalesHandoffDocumentReviewReport({
      projectId,
      handoffId,
      handoff,
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "REPORT_NOT_FOUND") {
      notFound();
    }
    throw error;
  }
  const backHref = `/admin/sales?projectId=${encodeURIComponent(projectId)}`;

  if (!result.available) {
    return (
      <ReportUnavailableView
        backHref={backHref}
        message={result.message}
        title={result.title}
      />
    );
  }
  return (
    <DocumentReviewReportView
      report={result.report}
      reportHref={backHref}
    />
  );
}
