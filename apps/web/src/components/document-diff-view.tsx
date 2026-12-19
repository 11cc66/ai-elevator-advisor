import Link from "next/link";

import type {
  DocumentDiffFieldValue,
  DocumentDiffReport,
  DocumentDiffStatus,
} from "@/modules/files/document-diff";
import type {
  DocumentDiffCandidate,
  DocumentDiffDocument,
} from "@/modules/files/document-diff-service";
import type { DocumentDiffManualReviewView } from "@/modules/files/document-diff-manual-review-service";
import type {
  DocumentDiffReviewFilter,
  DocumentDiffView,
} from "@/modules/files/document-diff-source-link";

import { DocumentDiffFilters } from "./document-diff-filters";
import { DocumentDiffManualReviewForm } from "./document-diff-manual-review-form";
import { DocumentDiffSourceLink } from "./document-diff-source-link-control";
import { PrintReportButton } from "./print-report-button";

const statusPresentation: Record<
  DocumentDiffStatus,
  { label: string; className: string }
> = {
  ADDED: {
    label: "新增",
    className: "bg-emerald-100 text-emerald-900",
  },
  MISSING: {
    label: "缺失",
    className: "bg-red-100 text-red-900",
  },
  CHANGED: {
    label: "变更",
    className: "bg-amber-100 text-amber-900",
  },
  UNCHANGED: {
    label: "未变",
    className: "bg-slate-100 text-slate-700",
  },
  NEEDS_REVIEW: {
    label: "待核对",
    className: "bg-orange-100 text-orange-950",
  },
};

function valueText(value: unknown): string {
  if (value === null || value === undefined) {
    return "未提供";
  }
  if (typeof value === "boolean") {
    return value ? "是" : "否";
  }
  if (
    typeof value === "string" ||
    typeof value === "number"
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

function candidateLabel(candidate: DocumentDiffCandidate): string {
  return (
    `${candidate.displayName} · 文件 v${candidate.versionNumber}` +
    ` · 识别 v${candidate.extractionVersion}`
  );
}

function documentLabel(document: DocumentDiffDocument): string {
  return (
    `${document.displayName} · 文件 v${document.versionNumber}` +
    ` · 识别 v${document.extractionVersion}`
  );
}

function SourceView({
  field,
  side,
  projectId,
  document,
  baselineExtractionId,
  comparisonExtractionId,
  returnFieldKey,
}: {
  field: DocumentDiffFieldValue;
  side: "baseline" | "comparison";
  projectId: string;
  document: DocumentDiffDocument;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  returnFieldKey: string;
}) {
  return (
    <div className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
      <p>
        原始识别值：<strong>{valueText(field.value)}</strong>
        {field.unit ? ` ${field.unit}` : ""}
      </p>
      {field.customerValue ? (
        <p className="rounded-md bg-cyan-50 px-2 py-1 text-cyan-950">
          {field.customerValue.label}：
          {valueText(field.customerValue.value)}
          {field.customerValue.note
            ? ` · ${field.customerValue.note}`
            : ""}
        </p>
      ) : null}
      {field.professionalReviewRequired ? (
        <p className="rounded-md bg-amber-50 px-2 py-1 font-medium text-amber-900">
          工程字段，待专业核实
        </p>
      ) : null}
      <p>
        页码：{field.pageNumber ?? "未知"} · sourceRef：
        {field.sourceRef ?? "未提供"}
      </p>
      <p className="whitespace-pre-wrap rounded-md bg-slate-50 px-2 py-1">
        原文：{field.sourceText ?? "未提供"}
      </p>
      <div className="report-no-print pt-1">
        <DocumentDiffSourceLink
          baselineExtractionId={baselineExtractionId}
          comparisonExtractionId={comparisonExtractionId}
          extractionId={document.extractionId}
          fieldId={field.id}
          fileId={document.fileId}
          fileVersionId={document.fileVersionId}
          projectId={projectId}
          returnFieldKey={returnFieldKey}
          side={side}
        />
      </div>
    </div>
  );
}

function SideFields({
  projectId,
  document,
  fields,
  side,
  baselineExtractionId,
  comparisonExtractionId,
  returnFieldKey,
}: {
  projectId: string;
  document: DocumentDiffDocument;
  fields: DocumentDiffFieldValue[];
  side: "baseline" | "comparison";
  baselineExtractionId: string;
  comparisonExtractionId: string;
  returnFieldKey: string;
}) {
  if (fields.length === 0) {
    return (
      <p
        className="text-sm text-slate-500"
        data-diff-missing={side}
      >
        该侧未识别到字段
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {fields.map((field, index) => (
        <div key={field.id}>
          {fields.length > 1 ? (
            <p className="text-xs font-semibold text-orange-800">
              重复字段 {index + 1}
            </p>
          ) : null}
          <SourceView
            baselineExtractionId={baselineExtractionId}
            comparisonExtractionId={comparisonExtractionId}
            document={document}
            field={field}
            projectId={projectId}
            returnFieldKey={returnFieldKey}
            side={side}
          />
        </div>
      ))}
    </div>
  );
}

export function DocumentDiffSelector({
  projectId,
  candidates,
  baselineExtractionId,
  comparisonExtractionId,
}: {
  projectId: string;
  candidates: DocumentDiffCandidate[];
  baselineExtractionId?: string;
  comparisonExtractionId?: string;
}) {
  const disabled = candidates.length < 2;
  return (
    <section className="report-no-print mt-6 rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-semibold">选择两份 PDF</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">
        基准表示较早版本，对照表示较新版本。只显示已完成识别且属于当前项目的 PDF。
      </p>
      <form
        action={`/projects/${projectId}/files/diff`}
        className="mt-4 grid gap-4 md:grid-cols-[1fr_1fr_auto]"
        method="get"
      >
        <label className="text-sm font-medium text-slate-700">
          基准 PDF
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            defaultValue={baselineExtractionId ?? ""}
            disabled={disabled}
            name="baseline"
          >
            <option value="">请选择基准</option>
            {candidates.map((candidate) => (
              <option
                key={candidate.extractionId}
                value={candidate.extractionId}
              >
                {candidateLabel(candidate)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          对照 PDF
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            defaultValue={comparisonExtractionId ?? ""}
            disabled={disabled}
            name="comparison"
          >
            <option value="">请选择对照</option>
            {candidates.map((candidate) => (
              <option
                key={candidate.extractionId}
                value={candidate.extractionId}
              >
                {candidateLabel(candidate)}
              </option>
            ))}
          </select>
        </label>
        <button
          className="self-end rounded-lg bg-cyan-800 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-400"
          disabled={disabled}
          type="submit"
        >
          生成差异清单
        </button>
      </form>
      {disabled ? (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          当前项目至少需要两份已完成识别的 PDF 才能比较。
        </p>
      ) : null}
    </section>
  );
}

export function DocumentDiffUnavailable({
  projectId,
  message,
}: {
  projectId: string;
  message: string;
}) {
  return (
    <>
      <Link
        className="mt-6 inline-block text-sm text-cyan-800"
        href={`/projects/${projectId}/files`}
      >
        ← 返回项目资料
      </Link>
      <section className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-5">
        <h2 className="text-lg font-semibold text-amber-950">
          差异核对暂不可用
        </h2>
        <p className="mt-2 text-sm leading-6 text-amber-900">
          {message}
        </p>
      </section>
    </>
  );
}

export function DocumentDiffReportView({
  projectId,
  baseline,
  comparison,
  report,
  manualReviews,
  canReview,
  initialView,
  initialQuery,
  initialReviewFilter,
  targetFieldKey,
}: {
  projectId: string;
  baseline: DocumentDiffDocument;
  comparison: DocumentDiffDocument;
  report: DocumentDiffReport;
  manualReviews: Record<string, DocumentDiffManualReviewView>;
  canReview: boolean;
  initialView: DocumentDiffView;
  initialQuery: string;
  initialReviewFilter: DocumentDiffReviewFilter;
  targetFieldKey?: string;
}) {
  const statuses = ([
    ["ADDED", report.summary.added],
    ["MISSING", report.summary.missing],
    ["CHANGED", report.summary.changed],
    ["UNCHANGED", report.summary.unchanged],
    ["NEEDS_REVIEW", report.summary.needsReview],
  ] satisfies [DocumentDiffStatus, number][]).map(([id, count]) => ({
    id,
    count,
    label: statusPresentation[id].label,
  }));
  const exportHref =
    `/api/projects/${encodeURIComponent(projectId)}/files/diff/export` +
    `?baseline=${encodeURIComponent(baseline.extractionId)}` +
    `&comparison=${encodeURIComponent(comparison.extractionId)}`;
  return (
    <article className="report-document mt-6 rounded-2xl border border-slate-200 bg-white p-6">
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 10mm; }
          body { background: white !important; }
          .report-no-print { display: none !important; }
          .report-document {
            border: none !important;
            max-width: none !important;
            padding: 0 !important;
          }
          .diff-row { break-inside: avoid-page; }
        }
      `}</style>
      <div className="report-no-print flex flex-wrap items-center justify-between gap-3">
        <Link
          className="text-sm text-cyan-800"
          href={`/projects/${projectId}/files`}
        >
          ← 返回项目资料
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <a
            className="inline-flex rounded-lg border border-cyan-800 px-3 py-2 text-sm font-semibold text-cyan-900 hover:bg-cyan-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700"
            data-diff-export="true"
            download
            href={exportHref}
          >
            导出完整差异 CSV
          </a>
          <PrintReportButton />
        </div>
      </div>

      <header className="mt-4 border-b-2 border-slate-900 pb-4">
        <p className="text-sm font-semibold tracking-[0.18em] text-cyan-800">
          DEMO_MOCK · 两版 PDF 资料差异核对 R1
        </p>
        <h1 className="mt-2 text-2xl font-semibold">
          识别字段差异清单
        </h1>
        <p className="mt-2 text-xs leading-5 text-slate-600">
          只比较原始识别的规范值；客户确认或修正值单独标注，不参与本次字段键差异判定。
        </p>
      </header>

      <section className="mt-5 grid gap-4 md:grid-cols-2">
        {[
          { label: "基准 PDF", document: baseline, side: "baseline" },
          {
            label: "对照 PDF",
            document: comparison,
            side: "comparison",
          },
        ].map(({ label, document, side }) => (
          <div
            className="rounded-xl border border-slate-300 p-4 text-sm"
            data-diff-document={side}
            key={side}
          >
            <p className="text-xs font-semibold text-cyan-800">
              {label}
            </p>
            <p className="mt-1 font-semibold">
              {documentLabel(document)}
            </p>
            <p className="mt-1 break-all text-xs text-slate-600">
              原始文件：{document.originalFilename}
            </p>
            <p className="mt-1 break-all text-xs text-slate-600">
              FileVersion：{document.fileVersionId} · Extraction：
              {document.extractionId}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {document.provider}
              {document.parserVersion
                ? ` · ${document.parserVersion}`
                : ""}
              {document.completedAt
                ? ` · ${document.completedAt.toLocaleString("zh-CN")}`
                : ""}
            </p>
          </div>
        ))}
      </section>

      <section className="mt-5 hidden grid-cols-5 gap-2 text-center text-sm print:grid">
        {statuses.map(({ id, label, count }) => (
          <div className="rounded-lg bg-slate-50 p-3" key={id}>
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-1 text-xl font-semibold">{count}</p>
          </div>
        ))}
      </section>

      <DocumentDiffFilters
        initialQuery={initialQuery}
        initialReviewFilter={initialReviewFilter}
        initialView={initialView}
        key={JSON.stringify([baseline.extractionId, comparison.extractionId])}
        statuses={statuses}
        targetFieldKey={targetFieldKey}
        rows={report.rows.map((row) => {
          const presentation = statusPresentation[row.status];
          const historyParams = new URLSearchParams({
            baseline: baseline.extractionId,
            comparison: comparison.extractionId,
            field: row.fieldKey,
          });
          return {
            fieldKey: row.fieldKey,
            fieldLabel: row.fieldLabel,
            reviewStatus:
              manualReviews[row.fieldKey]?.reviewStatus ?? null,
            status: row.status,
            content: (
              <div
                className="diff-row rounded-xl border border-slate-300 p-4"
                data-diff-field={row.fieldKey}
                data-diff-status={row.status}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-semibold">{row.fieldLabel}</h2>
                    <p className="text-xs text-slate-500">
                      {row.fieldKey}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${presentation.className}`}
                  >
                    {presentation.label}
                  </span>
                </div>
                {row.pendingReasons.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-1 rounded-lg bg-orange-50 px-5 py-2 text-xs text-orange-950">
                    {row.pendingReasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                ) : null}
                <DocumentDiffManualReviewForm
                  baselineExtractionId={baseline.extractionId}
                  canReview={canReview}
                  comparisonExtractionId={comparison.extractionId}
                  fieldKey={row.fieldKey}
                  historyHref={
                    `/projects/${encodeURIComponent(projectId)}` +
                    `/files/diff/history?${historyParams.toString()}`
                  }
                  key={`${row.fieldKey}:${manualReviews[row.fieldKey]?.revision ?? 0}`}
                  projectId={projectId}
                  review={manualReviews[row.fieldKey]}
                />
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-xs font-semibold text-slate-500">
                      基准
                    </p>
                    <SideFields
                      baselineExtractionId={baseline.extractionId}
                      comparisonExtractionId={comparison.extractionId}
                      document={baseline}
                      fields={row.baseline}
                      projectId={projectId}
                      returnFieldKey={row.fieldKey}
                      side="baseline"
                    />
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3">
                    <p className="text-xs font-semibold text-slate-500">
                      对照
                    </p>
                    <SideFields
                      baselineExtractionId={baseline.extractionId}
                      comparisonExtractionId={comparison.extractionId}
                      document={comparison}
                      fields={row.comparison}
                      projectId={projectId}
                      returnFieldKey={row.fieldKey}
                      side="comparison"
                    />
                  </div>
                </div>
              </div>
            ),
          };
        })}
      />

      <footer className="mt-6 border-t border-slate-300 pt-4 text-xs leading-5 text-slate-500">
        本清单仅用于人工核对识别差异，不自动写回需求、选型或销售交接，不替代客户确认、现场勘察、专业工程审核或正式报价。
      </footer>
    </article>
  );
}
