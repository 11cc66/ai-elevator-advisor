import Link from "next/link";

import type {
  DocumentReviewReport,
  DocumentReviewReportField,
} from "@/modules/reports/document-review-report";

import { PrintReportButton } from "./print-report-button";

function valueText(value: unknown): string {
  if (value === null || value === undefined) {
    return "未提供";
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

function reviewActionLabel(action: string): string {
  return (
    {
      CONFIRM: "客户确认",
      CORRECT: "客户修正",
      REJECT: "客户标记不准确",
    }[action] ?? action
  );
}

function fieldSource(field: DocumentReviewReportField) {
  const source = field.source;
  if (!source) {
    return (
      <p className="mt-2 text-xs leading-5 text-amber-800">
        来源不可用：未记录可验证的来源，原文和位置未载入。
      </p>
    );
  }
  if (source.kind === "DOCUMENT_CONFIRMED") {
    if (source.state !== "AVAILABLE") {
      return (
        <p className="mt-2 text-xs leading-5 text-amber-800">
          {source.state === "REDACTED_PERMISSION"
            ? "来源不可用：当前账号缺少项目级 file.read，PDF 摘录和原文位置未载入。"
            : "来源不可用：历史资料来源不属于当前项目或归属链不完整，原文和位置未载入。"}
        </p>
      );
    }
    return (
      <div className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
        <p>PDF 原值：{valueText(source.originalValue)}</p>
        <p>客户确认值：{valueText(source.confirmedValue)}</p>
        <p>
          审核记录：
          {reviewActionLabel(source.review.action)} #
          {source.review.reviewSequence}
          {source.review.correctedValue !== null
            ? ` · 修正为 ${valueText(source.review.correctedValue)}`
            : ""}
          {source.review.note
            ? ` · ${source.review.note}`
            : ""}
        </p>
        <p className="break-all">
          文件版本：{source.fileVersionId} · 页码：
          {source.pageNumber ?? "未知"} · sourceRef：
          {source.sourceRef ?? "未提供"}
        </p>
        <p className="break-all">
          坐标：{valueText(source.positionData)}
        </p>
        <p>原文：{source.sourceText ?? "未提供"}</p>
      </div>
    );
  }
  if (source.kind === "ADVISOR_MESSAGE") {
    return (
      <div className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
        <p>顾问消息值：{valueText(source.value)}</p>
        <p className="break-all">
          来源：{source.provider === "MOCK" ? "Mock AI" : "真实模型"} ·
          消息 {source.messageId}
        </p>
        <p className="break-all">
          会话：{source.conversationId}
        </p>
        <p>
          更新时间：{new Date(source.updatedAt).toLocaleString("zh-CN")}
        </p>
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
      <p>人工录入值：{valueText(source.value)}</p>
      <p>
        更新时间：{new Date(source.updatedAt).toLocaleString("zh-CN")}
      </p>
    </div>
  );
}

export function DocumentReviewReportView({
  report,
  reportHref,
}: {
  report: DocumentReviewReport;
  reportHref: string;
}) {
  return (
    <main className="report-document mx-auto min-h-screen w-full max-w-6xl bg-white px-6 py-10 text-slate-900">
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          body { background: white !important; }
          .report-no-print { display: none !important; }
          .report-document { max-width: none !important; padding: 0 !important; }
          .report-section { break-inside: avoid-page; }
          a { color: inherit !important; text-decoration: none !important; }
        }
      `}</style>
      <div className="report-no-print flex flex-wrap items-center justify-between gap-3">
        <Link className="text-sm text-cyan-800" href={reportHref}>
          ← 返回
        </Link>
        <PrintReportButton />
      </div>

      <header className="mt-5 border-b-2 border-slate-900 pb-5">
        <p className="text-sm font-semibold tracking-[0.18em] text-cyan-800">
          DEMO_MOCK · 资料核对报告 R1
        </p>
        <h1 className="mt-2 text-3xl font-semibold">
          {report.project.name}
        </h1>
        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm text-slate-600">
          <span>项目编号：{report.project.projectCode}</span>
          <span>报告受众：{report.audience === "CUSTOMER" ? "客户" : "销售"}</span>
          <span>
            生成时间：{report.generatedAt.toLocaleString("zh-CN")}
          </span>
        </div>
      </header>

      <section className="report-section mt-6 grid gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-300 p-4">
          <p className="text-xs text-slate-500">需求版本</p>
          <p className="mt-1 text-xl font-semibold">
            v{report.requirement.version}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {report.requirement.status}
          </p>
        </div>
        <div className="rounded-xl border border-slate-300 p-4">
          <p className="text-xs text-slate-500">初步选型</p>
          <p className="mt-1 text-xl font-semibold">
            {report.selection.primaryRecommendation
              ? `${report.selection.primaryRecommendation.modelCode}${report.selection.primaryRecommendation.configurationCode ? ` · 配置 ${report.selection.primaryRecommendation.configurationCode}` : ""}`
              : "暂无匹配"}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {report.selection.status} · {report.selection.rulesVersion}
          </p>
        </div>
        <div className="rounded-xl border border-slate-300 p-4">
          <p className="text-xs text-slate-500">数据性质</p>
          <p className="mt-1 text-xl font-semibold">DEMO_MOCK</p>
          <p className="mt-1 text-xs text-slate-500">
            不作为正式采购、工程或报价依据
          </p>
        </div>
      </section>

      {report.handoff ? (
        <section className="report-section mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
          <h2 className="font-semibold">交接绑定</h2>
          <p className="mt-2">
            交接状态：{report.handoff.status} · 最近更新：
            {report.handoff.updatedAt.toLocaleString("zh-CN")}
          </p>
          {report.handoff.summary ? (
            <p className="mt-2">交接摘要：{report.handoff.summary}</p>
          ) : null}
          {report.handoff.budgetConcern ? (
            <p className="mt-2">
              预算关注事项：{report.handoff.budgetConcern}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="report-section mt-7">
        <h2 className="text-xl font-semibold">需求字段与来源</h2>
        <div className="mt-3 space-y-3">
          {report.fields.map((field) => (
            <article
              className="rounded-xl border border-slate-300 p-4"
              data-report-field={field.fieldKey}
              key={field.fieldKey}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold">{field.label}</h3>
                <p className="text-sm font-medium">
                  当前值：{valueText(field.currentValue)}
                </p>
              </div>
              {fieldSource(field)}
            </article>
          ))}
        </div>
      </section>

      <section className="report-section mt-7 grid gap-5 md:grid-cols-2">
        <div className="rounded-xl border border-amber-300 p-4">
          <h2 className="text-lg font-semibold">缺失资料</h2>
          {report.requirement.missingFields.length > 0 ? (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {report.requirement.missingFields.map((field) => (
                <li key={field}>{field}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-slate-600">当前无缺失需求字段。</p>
          )}
        </div>
        <div className="rounded-xl border border-cyan-300 p-4">
          <h2 className="text-lg font-semibold">待专业核实项</h2>
          {report.professionalReviewNotice ? (
            <p className="mt-2 text-sm leading-6 text-amber-800">
              {report.professionalReviewNotice}
            </p>
          ) : null}
          {report.professionalReviewItems.length > 0 ? (
            <ul className="mt-2 space-y-2 text-sm">
              {report.professionalReviewItems.map((field) => (
                <li key={field.fieldKey}>
                  <p className="font-medium">{field.label}</p>
                  <p className="break-all text-xs text-slate-600">
                    第 {field.pageNumber ?? "未知"} 页 ·{" "}
                    {field.sourceRef ?? "sourceRef 未提供"}
                  </p>
                  <p className="text-xs text-slate-600">
                    原文：{field.sourceText ?? "未提供"}
                  </p>
                </li>
              ))}
            </ul>
          ) : !report.professionalReviewNotice ? (
            <p className="mt-2 text-sm text-slate-600">
              当前没有可识别的专业字段来源。
            </p>
          ) : null}
        </div>
      </section>

      <section className="report-section mt-7 rounded-xl border border-slate-300 p-4">
        <h2 className="text-lg font-semibold">DEMO_MOCK 初步选型</h2>
        {report.selection.primaryRecommendation ? (
          <div className="mt-2 text-sm">
            <p>
              {report.selection.primaryRecommendation.manufacturer} ·{" "}
              {report.selection.primaryRecommendation.brand} ·{" "}
              {report.selection.primaryRecommendation.modelCode}
              {report.selection.primaryRecommendation.configurationCode
                ? ` · 配置 ${report.selection.primaryRecommendation.configurationCode}`
                : ""}
            </p>
            <p className="mt-1">
              {report.selection.primaryRecommendation.name}
            </p>
            {report.selection.primaryRecommendation.price ? (
              <p className="mt-1">
                参考价格：{" "}
                {report.selection.primaryRecommendation.price.minimumAmount?.toLocaleString(
                  "zh-CN",
                ) ?? "待确认"}{" "}
                -{" "}
                {report.selection.primaryRecommendation.price.maximumAmount?.toLocaleString(
                  "zh-CN",
                ) ?? "待确认"}{" "}
                {report.selection.primaryRecommendation.price.currency} ·{" "}
                {report.selection.primaryRecommendation.price.validityStatus}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-slate-500">
              数据分类：
              {report.selection.primaryRecommendation.dataClassification}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-600">
            当前没有可展示的初步选型。
          </p>
        )}
      </section>

      <footer className="mt-8 border-t border-slate-300 pt-4 text-xs leading-5 text-slate-500">
        本报告仅用于资料核对和初步沟通，不替代现场勘察、结构安全评估、
        专业工程审核或正式报价。{report.audience === "CUSTOMER"
          ? "客户报告不包含销售内部备注、报价草稿或审核意见。"
          : "销售报告仍不得作为正式工程或报价依据。"}
      </footer>
    </main>
  );
}

export function ReportUnavailableView({
  title,
  message,
  backHref,
}: {
  title: string;
  message: string;
  backHref: string;
}) {
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-12">
      <Link className="text-sm text-cyan-800" href={backHref}>
        ← 返回
      </Link>
      <section className="mt-5 rounded-2xl border border-amber-300 bg-amber-50 p-6">
        <p className="text-sm font-semibold tracking-wide text-amber-800">
          资料核对报告
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-amber-950">
          {title}
        </h1>
        <p className="mt-3 text-sm leading-6 text-amber-900">{message}</p>
      </section>
    </main>
  );
}
