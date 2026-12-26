import Link from "next/link";
import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  getSurveyFieldStatusPresentation,
  loadSurveyorFieldTasks,
} from "@/modules/mvp/survey-field-service";

import { SurveyFieldReportForm } from "./survey-field-report-form";

export const dynamic = "force-dynamic";

export default async function SurveyorTaskDetailPage({
  params,
}: {
  params: Promise<{ dispatchId: string }>;
}) {
  const { dispatchId } = await params;
  const session = await requirePageSession(
    `/admin/survey-tasks/${dispatchId}`,
  );
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.SURVEY_EXECUTE)) {
    redirect("/admin/forbidden");
  }
  const tasks = await loadSurveyorFieldTasks(session.user.id);
  const task = tasks.find((item) => item.dispatchId === dispatchId);
  if (!task) {
    redirect("/admin/forbidden");
  }
  const presentation = getSurveyFieldStatusPresentation(
    task.report?.status ?? null,
  );
  const readOnly = task.report?.status === "CONFIRMED";

  return (
    <div className="space-y-5" data-survey-task-detail={task.dispatchId}>
      <p>
        <Link className="text-sm text-violet-800 underline" href="/admin/survey-tasks">
          ← 返回我的勘察任务
        </Link>
      </p>
      <header className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold">{task.projectName}</h1>
            <p className="mt-1 text-sm text-slate-500">{task.projectAddress}</p>
          </div>
          <StatusBadge label={presentation.label} tone={presentation.tone} />
        </div>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">预约时间</dt>
            <dd>
              {new Intl.DateTimeFormat("zh-CN", {
                timeZone: "Asia/Shanghai",
                dateStyle: "medium",
                timeStyle: "short",
              }).format(task.proposedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">客户</dt>
            <dd>{task.customerName || "未登记"}</dd>
          </div>
        </dl>

        {task.note ? (
          <p className="mt-2 text-sm text-slate-600">派工说明：{task.note}</p>
        ) : null}
        {task.latestReview ? (
          <p className="mt-2 text-sm text-slate-700">
            最近审核：
            {task.latestReview.decision === "RETURNED" ? "退回" : "通过"}
            {task.latestReview.comment
              ? `（${task.latestReview.comment}）`
              : ""}
          </p>
        ) : null}
      </header>
      {task.report ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 text-sm">
          <h2 className="text-lg font-semibold">已提交的现场记录</h2>
          <p className="mt-1 text-slate-600">
            现场记录不会直接生成工程结论，仍需独立审核员核对。
          </p>
        </section>
      ) : null}
      <SurveyFieldReportForm
        dispatchId={task.dispatchId}
        initialReport={
          task.report
            ? {
                arrivedAt: task.report.arrivedAt.toISOString(),
                surveyUnit: task.report.surveyUnit,
                measurements: task.report.measurements as Record<string, unknown>,
                pendingMaterials: task.report.pendingMaterials,
                nextStep: task.report.nextStep,
                note: task.report.note ?? "",
                attachments: task.report.attachments,
                status: task.report.status,
              }
            : null
        }
        projectId={task.projectId}
        readOnly={readOnly}
      />
    </div>
  );
}