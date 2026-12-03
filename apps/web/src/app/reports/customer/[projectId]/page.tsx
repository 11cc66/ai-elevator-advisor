import {
  DocumentReviewReportView,
  ReportUnavailableView,
} from "@/components/document-review-report";
import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import { loadCustomerDocumentReviewReport } from "@/modules/reports/document-review-report";

export const dynamic = "force-dynamic";

export default async function CustomerDocumentReviewReportPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  await requireProjectPageAccess(projectId, PERMISSIONS.PROJECT_READ);
  const result = await loadCustomerDocumentReviewReport(projectId);
  const backHref = `/projects/${projectId}`;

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
