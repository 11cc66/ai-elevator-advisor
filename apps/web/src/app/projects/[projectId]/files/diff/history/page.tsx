import Link from "next/link";
import { notFound } from "next/navigation";

import type { DocumentDiffManualReviewStatus } from "@elevator/contracts";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import { loadDocumentDiffManualReviewHistory } from "@/modules/files/document-diff-manual-review-service";
import { loadDocumentDiff } from "@/modules/files/document-diff-service";
import {
  buildDocumentDiffReturnHref,
  normalizeDocumentDiffQuery,
  parseDocumentDiffReviewFilter,
  parseDocumentDiffView,
} from "@/modules/files/document-diff-source-link";

export const dynamic = "force-dynamic";

const statusLabels: Record<
  DocumentDiffManualReviewStatus,
  string
> = {
  REVIEWED: "已核对",
  FOLLOW_UP_REQUIRED: "需继续核对",
};

function firstValue(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function positiveInteger(
  value: string | string[] | undefined,
  fallback: number,
  maximum: number,
): number {
  const raw = firstValue(value);
  const parsed = raw ? Number.parseInt(raw, 10) : fallback;
  return Number.isFinite(parsed)
    ? Math.min(maximum, Math.max(1, parsed))
    : fallback;
}

export default async function DocumentDiffReviewHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{
    baseline?: string | string[];
    comparison?: string | string[];
    field?: string | string[];
    page?: string | string[];
    pageSize?: string | string[];
    returnView?: string | string[];
    returnReview?: string | string[];
    returnQuery?: string | string[];
  }>;
}) {
  const { projectId } = await params;
  const query = await searchParams;
  await requireProjectPageAccess(projectId, PERMISSIONS.FILE_READ);

  const baselineExtractionId = firstValue(query.baseline)?.trim();
  const comparisonExtractionId =
    firstValue(query.comparison)?.trim();
  const fieldKey = firstValue(query.field)?.trim();
  if (
    !baselineExtractionId ||
    !comparisonExtractionId ||
    !fieldKey
  ) {
    notFound();
  }

  const diff = await loadDocumentDiff({
    projectId,
    baselineExtractionId,
    comparisonExtractionId,
  });
  if (diff.state !== "READY") {
    notFound();
  }
  const fieldRow = diff.report.rows.find(
    (row) => row.fieldKey === fieldKey,
  );
  if (!fieldRow) {
    notFound();
  }

  const history = await loadDocumentDiffManualReviewHistory({
    projectId,
    baselineExtractionId,
    comparisonExtractionId,
    fieldKey,
    page: positiveInteger(query.page, 1, 10_000),
    pageSize: positiveInteger(query.pageSize, 10, 50),
  });
  const returnView = parseDocumentDiffView(
    firstValue(query.returnView),
  );
  const returnReview = parseDocumentDiffReviewFilter(
    firstValue(query.returnReview),
  );
  const returnQuery = normalizeDocumentDiffQuery(
    firstValue(query.returnQuery),
  );
  const returnHref = buildDocumentDiffReturnHref({
    projectId,
    baselineExtractionId,
    comparisonExtractionId,
    view: returnView,
    reviewFilter: returnReview,
    query: returnQuery,
    fieldKey,
  });
  const historyHref = (page: number) => {
    const params = new URLSearchParams({
      baseline: baselineExtractionId,
      comparison: comparisonExtractionId,
      field: fieldKey,
      page: String(page),
      pageSize: String(history.pageSize),
      returnView,
      returnReview,
    });
    if (returnQuery) {
      params.set("returnQuery", returnQuery);
    }
    return (
      `/projects/${encodeURIComponent(projectId)}` +
      `/files/diff/history?${params.toString()}`
    );
  };

  return (
    <main className="mx-auto min-h-screen w-full max-w-5xl px-6 py-10">
      <Link
        className="text-sm text-cyan-800"
        href={returnHref ?? `/projects/${encodeURIComponent(projectId)}/files/diff`}
      >
        ← 返回差异报告
      </Link>
      <header className="mt-4 border-b border-slate-300 pb-5">
        <p className="text-sm font-medium text-cyan-800">
          双 PDF 差异报告 · 只读
        </p>
        <h1 className="mt-2 text-3xl font-semibold">字段核对历史</h1>
        <p className="mt-2 text-sm text-slate-600">
          {fieldRow.fieldLabel}（{fieldKey}）
        </p>
        <p className="mt-1 break-all text-xs text-slate-500">
          基准：{baselineExtractionId} · 对照：
          {comparisonExtractionId}
        </p>
      </header>

      <section className="mt-6 space-y-3">
        {history.rows.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-600">
            该版本组合暂无核对历史。
          </p>
        ) : (
          history.rows.map((row) => (
            <article
              className="rounded-xl border border-slate-300 bg-white p-5"
              data-review-history-row="true"
              data-review-history-revision={row.revision}
              key={row.id}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">
                  修订 {row.revision}
                </h2>
                <span
                  className="rounded-full bg-cyan-100 px-3 py-1 text-xs font-semibold text-cyan-950"
                  data-review-history-status={row.reviewStatus}
                >
                  {statusLabels[row.reviewStatus]}
                </span>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                操作人：
                <span data-review-history-actor="true">
                  {row.actorName}
                </span>
                {" · "}
                <time
                  dateTime={row.createdAt}
                  data-review-history-time="true"
                >
                  {new Date(row.createdAt).toLocaleString("zh-CN")}
                </time>
              </p>
              <p
                className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700"
                data-review-history-note="true"
              >
                {row.note ?? "未填写备注"}
              </p>
            </article>
          ))
        )}
      </section>

      <nav
        aria-label="核对历史分页"
        className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-300 pt-4 text-sm"
      >
        <p className="text-slate-600">
          第 {history.page} / {history.totalPages} 页 · 共{" "}
          {history.total} 条
        </p>
        <div className="flex items-center gap-2">
          {history.page > 1 ? (
            <Link
              className="rounded-lg border border-slate-300 px-3 py-2 text-slate-700"
              href={historyHref(history.page - 1)}
            >
              上一页
            </Link>
          ) : null}
          {history.page < history.totalPages ? (
            <Link
              className="rounded-lg border border-cyan-700 px-3 py-2 font-medium text-cyan-900"
              href={historyHref(history.page + 1)}
            >
              下一页
            </Link>
          ) : null}
        </div>
      </nav>
    </main>
  );
}
