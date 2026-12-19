import Link from "next/link";

import {
  DocumentDiffReportView,
  DocumentDiffSelector,
  DocumentDiffUnavailable,
} from "@/components/document-diff-view";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { buildLoginReturnPath } from "@/modules/auth/login-return";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import { loadDocumentDiffManualReviews } from "@/modules/files/document-diff-manual-review-service";
import { loadDocumentDiff } from "@/modules/files/document-diff-service";
import {
  normalizeDocumentDiffQuery,
  parseDocumentDiffReviewFilter,
  parseDocumentDiffView,
} from "@/modules/files/document-diff-source-link";

export const dynamic = "force-dynamic";

function firstValue(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ProjectDocumentDiffPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{
    baseline?: string | string[];
    comparison?: string | string[];
    view?: string | string[];
    q?: string | string[];
    review?: string | string[];
    field?: string | string[];
  }>;
}) {
  const { projectId } = await params;
  const query = await searchParams;
  const authNextPath = buildLoginReturnPath(
    `/projects/${encodeURIComponent(projectId)}/files/diff`,
    query,
    ["baseline", "comparison", "view", "q", "review", "field"],
  );
  const { actor } = await requireProjectPageAccess(
    projectId,
    PERMISSIONS.FILE_READ,
    authNextPath,
  );
  const canReview = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.FILE_CONFIRM,
  );
  const baselineExtractionId = firstValue(query.baseline);
  const comparisonExtractionId = firstValue(query.comparison);
  const initialView = parseDocumentDiffView(firstValue(query.view));
  const initialQuery = normalizeDocumentDiffQuery(firstValue(query.q));
  const initialReviewFilter = parseDocumentDiffReviewFilter(
    firstValue(query.review),
  );
  const targetFieldKey =
    firstValue(query.field)?.trim().slice(0, 120) || undefined;
  const result = await loadDocumentDiff({
    projectId,
    baselineExtractionId,
    comparisonExtractionId,
  });
  const manualReviews =
    result.state === "READY"
      ? Object.fromEntries(
          await loadDocumentDiffManualReviews({
            projectId,
            baselineExtractionId: result.baseline.extractionId,
            comparisonExtractionId:
              result.comparison.extractionId,
          }),
        )
      : {};

  return (
    <main className="mx-auto min-h-screen w-full max-w-7xl px-6 py-10">
      <Link
        className="report-no-print text-sm text-cyan-800"
        href={`/projects/${projectId}/files`}
      >
        ← 返回项目资料
      </Link>
      <header className="report-no-print mt-4">
        <p className="text-sm font-medium text-cyan-800">
          项目资料 · 只读比较
        </p>
        <h1 className="mt-2 text-3xl font-semibold">
          两版 PDF 资料差异核对
        </h1>
        <p className="mt-2 max-w-4xl text-sm leading-6 text-slate-600">
          使用两份已完成识别的 PDF，对比原始字段。页面与打印视图共用项目级
          file.read 授权。
        </p>
      </header>

      <DocumentDiffSelector
        baselineExtractionId={baselineExtractionId}
        candidates={result.candidates}
        comparisonExtractionId={comparisonExtractionId}
        projectId={projectId}
      />

      {result.state === "SELECT" ? (
        <section className="mt-5 rounded-2xl border border-cyan-200 bg-cyan-50 p-5 text-sm leading-6 text-cyan-950">
          选择基准和对照 PDF 后生成差异清单。
        </section>
      ) : null}

      {result.state === "UNAVAILABLE" ? (
        <DocumentDiffUnavailable
          message={result.message}
          projectId={projectId}
        />
      ) : null}

      {result.state === "READY" ? (
        <>
          <div className="report-no-print mt-4 flex justify-end">
            <Link
              className="admin-button-secondary inline-flex"
              href={`/projects/${projectId}?baseline=${encodeURIComponent(result.baseline.extractionId)}&comparison=${encodeURIComponent(result.comparison.extractionId)}#sales-handoff`}
            >
              用当前版本对提交销售交接
            </Link>
          </div>
          <DocumentDiffReportView
            baseline={result.baseline}
            comparison={result.comparison}
            canReview={canReview}
            initialQuery={initialQuery}
            initialReviewFilter={initialReviewFilter}
            initialView={initialView}
            manualReviews={manualReviews}
            projectId={projectId}
            report={result.report}
            targetFieldKey={targetFieldKey}
          />
        </>
      ) : null}
    </main>
  );
}
