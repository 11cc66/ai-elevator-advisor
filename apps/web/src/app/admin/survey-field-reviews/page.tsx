import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { loadPendingSurveyFieldReviews, loadSurveyReportHistory } from "@/modules/mvp/survey-field-service";
import { loadConfirmedReportsForVerification } from "@/modules/mvp/post-survey-selection-service";

import { SurveyFieldReviewForm } from "./survey-field-review-form";
import { SurveyVerificationForm } from "./survey-verification-form";

export const dynamic = "force-dynamic";

const MEASUREMENT_LABELS: Array<{ key: string; label: string; unit: string }> = [
  { key: "floorCount", label: "实测楼层数", unit: "层" },
  { key: "stopCount", label: "实测停站数", unit: "站" },
  { key: "floorHeightM", label: "实测层高", unit: "米" },
  { key: "shaftWidthMm", label: "井道净宽", unit: "毫米" },
  { key: "shaftDepthMm", label: "井道净深", unit: "毫米" },
  { key: "pitDepthMm", label: "底坑深度", unit: "毫米" },
  { key: "overheadMm", label: "顶层高度", unit: "毫米" },
];

export default async function SurveyFieldReviewListPage() {
  const session = await requirePageSession("/admin/survey-field-reviews");
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.SURVEY_REVIEW)) {
    redirect("/admin/forbidden");
  }
  const [pending, confirmed, history] = await Promise.all([
    loadPendingSurveyFieldReviews(actor),
    loadConfirmedReportsForVerification(actor),
    loadSurveyReportHistory(actor),
  ]);

  return (
    <div className="space-y-5" data-survey-field-review-list>
      <header>
        <p className="text-sm font-medium text-violet-800">
          DEMO_MOCK · 现场记录审核
        </p>
        <h1 className="mt-1 text-2xl font-semibold">现场记录待审核</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          仅审核勘察人员提交的现场记录与原始附件是否完整。审核结果不构成工程结论，也不代表正式报价审核通过；
          不能审核自己提交的记录。
        </p>
      </header>
      {pending.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
          当前没有待审核的现场记录。
        </p>
      ) : (
        <ul className="grid gap-5">
          {pending.map((review) => (
            <li
              className="rounded-2xl border border-slate-200 bg-white p-5"
              data-survey-field-review={review.reportId}
              key={review.reportId}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold">
                    {review.projectName}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    勘察人员 {review.surveyorName} · 勘察单位 {review.surveyUnit}{" "}
                    · 提交 v{review.version} ·{" "}
                    {review.submittedAt.toLocaleString("zh-CN")}
                  </p>
                </div>
                <StatusBadge label="待审核" tone="warning" />
              </div>
              <dl className="mt-4 grid gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-500">实际到场</dt>
                  <dd>{review.arrivedAt.toLocaleString("zh-CN")}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">附件数</dt>
                  <dd>
                    {review.attachments.length} 个原始附件
                    <ul className="mt-1 space-y-1">
                      {review.attachments.map((attachment) => (
                        <li key={attachment.fileVersionId}>
                          <a
                            className="break-all text-violet-800 underline underline-offset-4"
                            href={`/api/projects/${encodeURIComponent(review.projectId)}/files/${encodeURIComponent(attachment.fileId)}/versions/${encodeURIComponent(attachment.fileVersionId)}/content?surveyReportId=${encodeURIComponent(review.reportId)}&surveyReportVersion=${review.version}`}
                          >
                            下载原始附件：{attachment.displayName}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-500">现场实测数据</dt>
                  <dd className="mt-1 grid gap-1 sm:grid-cols-2">
                    {MEASUREMENT_LABELS.map((field) => {
                      const value = review.measurements[field.key];
                      return (
                        <span key={field.key}>
                          {field.label}：
                          {typeof value === "number" ? `${value} ${field.unit}` : "未填写"}
                        </span>
                      );
                    })}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">待补资料（客户可见）</dt>
                  <dd>{review.pendingMaterials || "无"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">下一步安排（客户可见）</dt>
                  <dd>{review.nextStep}</dd>
                </div>
              </dl>
              <SurveyFieldReviewForm
                projectId={review.projectId}
                reportId={review.reportId}
                reportVersion={review.version}
              />
            </li>
          ))}
        </ul>
      )}
      <section className="space-y-4">
        <header>
          <h2 className="text-xl font-semibold">已核对现场记录 · 专业复核</h2>
          <p className="mt-1 text-sm text-slate-600">
            「资料已核对」只代表资料完整；这里逐项核实实测字段并记录核实人与时间，只有已核实的实测值才能作为勘察后选型依据。
          </p>
        </header>
        {confirmed.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
            当前没有待专业复核的现场记录。
          </p>
        ) : (
          <ul className="grid gap-4">
              {confirmed.map((report) => (
              <li
                className="rounded-2xl border border-slate-200 bg-white p-5"
                data-survey-verification={report.reportId}
                key={report.reportId}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-lg font-semibold">{report.projectName}</h3>
                    <p className="mt-1 text-sm text-slate-600">
                      现场记录 v{report.reportVersion} · 勘察人员 {report.surveyorName} ·{" "}
                      {report.surveyUnit} · 已核实 {report.verifiedFields.length} / 7 项
                    </p>
                  </div>
                  <StatusBadge
                    label={
                      !report.isLatest
                        ? "历史版本"
                        : report.verifiedFields.length > 0
                          ? "已专业复核"
                          : "待专业复核"
                    }
                    tone={
                      !report.isLatest
                        ? "neutral"
                        : report.verifiedFields.length > 0
                          ? "success"
                          : "warning"
                    }
                  />
                </div>
                {report.verifiedFields.length > 0 ? (
                  <ul className="mt-3 space-y-1 text-sm text-slate-700">
                    {report.verifiedFields.map((field) => (
                      <li key={field.id}>
                        {field.fieldKey} = {field.valueNumber} · 核实人 {field.verifiedByName} ·{" "}
                        {field.createdAt.toLocaleString("zh-CN")}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {report.isLatest ? (
                  <SurveyVerificationForm
                    measurements={report.measurements}
                    projectId={report.projectId}
                    reportId={report.reportId}
                    reportVersion={report.reportVersion}
                    verifiedValues={Object.fromEntries(
                      report.verifiedFields.map((field) => [
                        field.fieldKey,
                        field.valueNumber,
                      ]),
                    )}
                  />
                ) : (
                  <p className="mt-3 text-xs text-slate-500">
                    历史版本现场记录仅供追溯，不再接受专业复核；请以最新版本为准。
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-3" aria-labelledby="survey-report-history-heading">
        <h2 className="text-xl font-semibold" id="survey-report-history-heading">勘察报告版本历史</h2>
        {history.map((report) => (
          <article className="space-y-2 rounded-xl border border-slate-200 bg-white p-4" data-survey-report-history={report.id} key={report.id}>
            <h3 className="font-semibold">{report.projectName}</h3>
            {report.history.map(({ version, snapshot, decisions }) => (
              <details className="rounded-lg border border-slate-200 p-3" data-survey-history-version={version} key={version}>
                <summary className="cursor-pointer font-medium">
                  报告 v{version} · {version === report.version ? "当前版本" : "历史版本"}
                </summary>
                {snapshot ? (
                  <div className="mt-3 space-y-2 break-words text-sm">
                    <p>勘察人员 {snapshot.surveyorName} · {snapshot.surveyUnit}</p>
                    <p>到场 {snapshot.arrivedAt.toLocaleString("zh-CN")} · 提交 {snapshot.submittedAt.toLocaleString("zh-CN")}</p>
                    <ul className="grid gap-1 sm:grid-cols-2">
                      {MEASUREMENT_LABELS.map(({ key, label, unit }) => {
                        const value = snapshot.measurements[key];
                        return <li key={key}>{label}：{typeof value === "number" ? `${value} ${unit}` : "未填写"}</li>;
                      })}
                    </ul>
                    <p>备注：{snapshot.note || "无"}</p>
                    <p>待补资料：{snapshot.pendingMaterials || "无"}</p>
                    <p>下一步安排：{snapshot.nextStep}</p>
                    <ul className="space-y-1">
                      {snapshot.attachments.map((attachment) => (
                        <li key={attachment.fileVersionId}>
                          <a className="break-all text-violet-800 underline"
                            href={`/api/projects/${encodeURIComponent(report.projectId)}/files/${encodeURIComponent(attachment.fileId)}/versions/${encodeURIComponent(attachment.fileVersionId)}/content?surveyReportId=${encodeURIComponent(report.id)}&surveyReportVersion=${version}`}
                          >下载原始附件：{attachment.displayName}</a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-amber-900">此版本正文在启用历史快照前已被覆盖，无法恢复正文及其附件版本关联。</p>
                )}
                <ul className="mt-3 space-y-1 text-sm">
                  {decisions.map((decision) => (
                    <li key={decision.id}>
                      {decision.decision === "CONFIRMED" ? "审核通过" : "退回补充"} · {decision.reviewerName} · {decision.createdAt.toLocaleString("zh-CN")}
                      {decision.comment ? ` · ${decision.comment}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </article>
        ))}
      </section>
    </div>
  );
}
