import { redirect } from "next/navigation";

import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasGlobalPermission } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { loadControlledSalesHandoffs } from "@/modules/mvp/sales-command-read";
import { listSalesHandoffs } from "@/modules/mvp/store";
import {
  getDataClassificationPresentation,
  getMissingFieldLabels,
  getSalesHandoffSelectionPresentation,
  getSalesStatusPresentation,
  getScenarioPresentation,
  getSelectionStatusPresentation,
} from "@/modules/workbench/presentation";

import { FollowUpForm } from "./follow-up-form";
import { StatusBadge } from "@/components/status-badge";

export const dynamic = "force-dynamic";

export default async function SalesPage() {
  const session = await requirePageSession("/admin/sales");
  const actor = await loadActor(session.user.id);
  const hasScopedSalesAccess = [...actor.projectPermissions.values()].some(
    (permissions) => permissions.has(PERMISSIONS.SALES_MANAGE),
  );
  if (
    !hasGlobalPermission(actor, PERMISSIONS.SALES_MANAGE) &&
    !hasScopedSalesAccess
  ) {
    redirect("/admin/forbidden");
  }
  const commandConfig = readSalesCommandSigningConfig();
  const all = commandConfig
    ? await loadControlledSalesHandoffs({
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
        config: commandConfig,
      })
    : await listSalesHandoffs();
  const handoffs = hasGlobalPermission(actor, PERMISSIONS.SALES_MANAGE)
    ? all
    : all.filter((handoff) =>
        actor.projectPermissions
          .get(handoff.projectId)
          ?.has(PERMISSIONS.SALES_MANAGE),
      );
  const statusCounts = handoffs.reduce<Record<string, number>>(
    (counts, handoff) => {
      counts[handoff.status] = (counts[handoff.status] ?? 0) + 1;
      return counts;
    },
    {},
  );

  return (
    <div className="space-y-6">
      <header>
        <p className="text-sm font-medium text-cyan-800">销售交接</p>
        <h1 className="mt-1 text-3xl font-semibold">销售跟进工作台</h1>
        <p className="mt-2 text-slate-600">仅记录内部跟进，不形成正式报价。</p>
      </header>
      {handoffs.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {Object.entries(statusCounts).map(([status, count]) => {
            const presentation = getSalesStatusPresentation(status);
            return (
              <StatusBadge
                key={status}
                label={`${presentation.label} ${count}`}
                tone={presentation.tone}
              />
            );
          })}
        </div>
      ) : null}
      {handoffs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-6 text-slate-500">暂无销售交接。</p>
      ) : (
        handoffs.map((handoff) => {
          const selectionPresentation =
            getSalesHandoffSelectionPresentation(
              handoff.selectionState,
            );
          const handoffClosed = handoff.status === "CLOSED";
          const selectionBlockerReason =
            handoffClosed
              ? "销售交接已关闭，历史记录只读，不能继续更新状态或追加备注。"
              : handoff.handoffRequiresReview
              ? "当前需求的初步选型已更新，请重新提交销售交接后再继续跟进。"
              : selectionPresentation.description;
          return (
          <section className="rounded-2xl border border-slate-200 bg-white p-6" key={handoff.id}>
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{handoff.projectName}</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {getSalesStatusPresentation(handoff.status).description}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  label={selectionPresentation.label}
                  tone={selectionPresentation.tone}
                />
                <StatusBadge
                  label={getSalesStatusPresentation(handoff.status).label}
                  tone={getSalesStatusPresentation(handoff.status).tone}
                />
                <span className="text-xs text-slate-500">
                  {handoff.createdAt.toLocaleString("zh-CN")}
                </span>
              </div>
            </div>
            {!handoff.selectionActionable || handoffClosed ? (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                {selectionBlockerReason}
                暂停本交接的销售状态推进，旧选型和交接记录仅用于历史展示。
              </p>
            ) : null}
            <p className="mt-3 text-sm text-slate-700">{handoff.summary}</p>
            {handoff.budgetConcern ? <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">预算事项：{handoff.budgetConcern}</p> : null}
            {handoff.requirement ? (
              <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">
                <p className="font-medium">
                  客户需求 v{handoff.requirement.version}
                </p>
                <p className="mt-2">
                  {
                    getScenarioPresentation(
                      handoff.requirement.installationScenario,
                    ).label
                  }{" "}
                  · {handoff.requirement.fields.buildingUse ?? "用途待确认"} ·
                  楼层 {handoff.requirement.fields.floorCount ?? "待确认"} ·
                  预算上限 {handoff.requirement.fields.budgetMax ? `¥${handoff.requirement.fields.budgetMax.toLocaleString("zh-CN")}` : "待确认"}
                </p>
                {handoff.requirement.missingFields.length > 0 ? (
                  <p className="mt-2 text-amber-800">
                    待确认：
                    {getMissingFieldLabels(
                      handoff.requirement.missingFields,
                    ).join("、")}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-500">尚无结构化需求。</p>
            )}
            {handoff.selectionRun ? (
              <div className="mt-3 rounded-xl border border-slate-200 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">初步选型</p>
                  <span className="text-xs text-slate-500">
                    当前状态：
                    {handoff.currentSelectionStatus
                      ? getSelectionStatusPresentation(
                          handoff.currentSelectionStatus,
                        ).label
                      : "无当前选型"}
                  </span>
                  <StatusBadge
                    label={
                      getSelectionStatusPresentation(
                        handoff.selectionRun.status,
                      ).label
                    }
                    tone={
                      getSelectionStatusPresentation(
                        handoff.selectionRun.status,
                      ).tone
                    }
                  />
                </div>
                {handoff.selectionRun.result.recommendations[0] ? (
                  <p className="mt-2 text-slate-700">
                    首选 {handoff.selectionRun.result.recommendations[0].product.manufacturer} ·
                    {handoff.selectionRun.result.recommendations[0].product.modelCode} ·
                    {
                      getDataClassificationPresentation(
                        handoff.selectionRun.result.recommendations[0]
                          .dataClassification,
                      ).label
                    }
                  </p>
                ) : (
                  <p className="mt-2 text-slate-500">当前没有有效推荐，需人工核对约束。</p>
                )}
              </div>
            ) : (
              <p className="mt-3 text-sm text-slate-500">
                当前需求尚无有效初步选型记录。
              </p>
            )}
            {handoff.selectionRuns.length > 0 ? (
              <details className="mt-3 rounded-xl bg-slate-50 p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  选型历史（{handoff.selectionRuns.length}）
                </summary>
                <ul className="mt-2 space-y-1 text-slate-600">
                  {handoff.selectionRuns.map((run) => (
                    <li key={run.id}>
                      {run.createdAt.toLocaleString("zh-CN")} ·{" "}
                      {getSelectionStatusPresentation(run.status).label}
                      {run.id === handoff.selectionRun?.id
                        ? " · 当前"
                        : " · 历史"}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {handoff.notes.length > 0 ? (
              <ul className="mt-4 space-y-2 text-sm text-slate-600">
                {handoff.notes.map((note) => (
                  <li
                    className="rounded-lg bg-slate-50 px-3 py-2"
                    key={note.id}
                  >
                    <span className="font-medium">{note.contactStatus}</span>
                    <span className="ml-2">{note.note}</span>
                    <span className="ml-2 text-xs text-slate-500">
                      {note.createdAt.toLocaleString("zh-CN")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <FollowUpForm
              disabledReason={
                handoff.selectionActionable && !handoffClosed
                  ? null
                  : selectionBlockerReason
              }
              handoffId={handoff.id}
              projectId={handoff.projectId}
            />
          </section>
          );
        })
      )}
    </div>
  );
}
