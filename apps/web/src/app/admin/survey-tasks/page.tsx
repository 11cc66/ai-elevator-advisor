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

export const dynamic = "force-dynamic";

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(value);
}

export default async function SurveyorTasksPage() {
  const session = await requirePageSession("/admin/survey-tasks");
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.SURVEY_EXECUTE)) {
    redirect("/admin/forbidden");
  }
  const tasks = await loadSurveyorFieldTasks(session.user.id);

  return (
    <div className="space-y-5" data-surveyor-task-list>
      <header>
        <h1 className="text-2xl font-semibold">我的勘察任务</h1>
        <p className="mt-1 text-sm text-slate-600">
          这里是销售派给你的现场勘察任务。打开任务后上传现场照片、填写实测数据并提交，
          由独立审核员审核。
        </p>
      </header>
      {tasks.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
          当前没有派给你的勘察任务。
        </p>
      ) : (
        <ul className="grid gap-4">
          {tasks.map((task) => {
            const presentation = getSurveyFieldStatusPresentation(
              task.report?.status ?? null,
            );
            return (
              <li
                className="rounded-2xl border border-slate-200 bg-white p-5"
                data-survey-task={task.dispatchId}
                key={task.dispatchId}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-semibold">{task.projectName}</p>
                    <p className="mt-1 text-sm text-slate-500">
                      {task.projectAddress}
                    </p>
                  </div>
                  <StatusBadge
                    label={presentation.label}
                    tone={presentation.tone}
                  />
                </div>
                <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-slate-500">预约时间</dt>
                    <dd>{formatDateTime(task.proposedAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">客户</dt>
                    <dd>{task.customerName || "未登记"}</dd>
                  </div>
                </dl>
                {task.note ? (
                  <p className="mt-2 text-sm text-slate-600">
                    派工说明：{task.note}
                  </p>
                ) : null}
                <Link
                  className="admin-button mt-4 inline-flex min-h-11 items-center"
                  href={`/admin/survey-tasks/${encodeURIComponent(task.dispatchId)}`}
                >
                  打开任务
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}