import { quoteResponseLabels } from "@/modules/mvp/quote-response-labels";
import Link from "next/link";
import { redirect } from "next/navigation";

import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasGlobalPermission } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { loadControlledSalesHandoffs } from "@/modules/mvp/sales-command-read";
import {
  loadSalesQuoteConfirmationState,
  loadSalesQuoteResponseState,
} from "@/modules/mvp/quote-draft-service";
import {
  loadSurveyAppointmentState,
} from "@/modules/mvp/survey-appointment-service";
import { loadSurveyAttendance } from "@/modules/mvp/survey-attendance-service";
import { loadSurveyChecklist } from "@/modules/mvp/survey-checklist-service";
import {
  loadSurveyDocumentReview,
} from "@/modules/mvp/survey-document-review-service";
import {
  getSurveyFieldStatusPresentation,
  listSurveyorCandidates,
  loadSurveyFieldStatesByHandoff,
  loadSurveyorQualificationInbox,
} from "@/modules/mvp/survey-field-service";
import {
  KEY_SURVEY_DIMENSION_FIELDS,
  SURVEY_VERIFICATION_FIELDS,
  loadPostSurveyPanelByHandoff,
} from "@/modules/mvp/post-survey-selection-service";
import {
  getLatestSurveyAppointment,
  getSurveyAppointmentStatusPresentation,
} from "@/modules/mvp/survey-appointment-presentation";
import {
  loadSalesAssignmentInbox,
  loadSalesQualificationInbox,
  loadSalesReassignmentInbox,
} from "@/modules/mvp/sales-assignment";
import { demoSurveyTeam } from "@/modules/mvp/demo-survey-team";
import { listProjects } from "@/modules/projects/service";
import { listSalesHandoffs } from "@/modules/mvp/store";
import {
  buildSalesInitialScreeningSummary,
  isOldBuildingAdditionRequirement,
} from "@/modules/selection/sales-screening-summary";
import { buildSalesScreeningSuggestions } from "@/modules/selection/sales-screening-suggestions";
import {
  getDataClassificationPresentation,
  getMissingFieldLabels,
  getRequirementFieldLabel,
  getSalesHandoffSelectionPresentation,
  getSalesStatusPresentation,
  getScenarioPresentation,
  getSelectionStatusPresentation,
} from "@/modules/workbench/presentation";
import { resolveBoundSalesHandoffSelectionRun } from "@/modules/workbench/selection-consistency";
import { buildSalesWorkbenchTodos } from "@/modules/workbench/sales-workbench-todos";

import { FollowUpForm } from "./follow-up-form";
import { SalesAssignmentForm } from "./sales-assignment-form";
import { SalesQualificationForm } from "./sales-qualification-form";
import { SurveyorQualificationForm } from "./surveyor-qualification-form";
import { SalesReassignmentForm } from "./sales-reassignment-form";
import { SalesWorkbenchTodosPanel } from "./sales-workbench-todos-panel";
import {
  SalesInitialScreeningSummaryPanel,
  type SalesScreeningSuggestionActionState,
} from "@/components/sales-initial-screening-summary";
import { StatusBadge } from "@/components/status-badge";
import { SurveyAppointmentProposalForm } from "./survey-appointment-proposal-form";
import { SurveyAttendanceForm } from "./survey-attendance-form";
import { SurveyChecklistManager } from "./survey-checklist-manager";
import { SurveyDispatchForm } from "./survey-dispatch-form";
import { SurveyPostSelectionActions } from "./survey-post-selection-actions";
import { SurveyDocumentReviewManager } from "./survey-document-review-manager";

export const dynamic = "force-dynamic";

function formatProvenanceValue(value: unknown): string {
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

function advisorProviderLabel(provider: string): string {
  return provider === "MOCK" ? "Mock AI" : "真实模型";
}

function confirmationConfigurationLabel(
  configuration: {
    brand: string;
    modelCode: string;
    configurationCode: string | null;
    specificationVersion: number;
  } | null,
): string {
  if (!configuration) {
    return "本版未指定配置";
  }
  return `${configuration.brand} · ${configuration.modelCode} · ${
    configuration.configurationCode
      ? `配置 ${configuration.configurationCode}`
      : "配置未登记"
  } · 规格版本 v${configuration.specificationVersion}`;
}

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
  const canAssignSales = hasGlobalPermission(
    actor,
    PERMISSIONS.PROJECT_MANAGE,
  );
  const qualificationInbox = canAssignSales
    ? await loadSalesQualificationInbox()
    : null;
  const surveyorQualificationInbox = canAssignSales
    ? await loadSurveyorQualificationInbox()
    : null;
  const assignmentInbox =
    canAssignSales && commandConfig
      ? await loadSalesAssignmentInbox({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          config: commandConfig,
        })
      : null;
  const all = commandConfig
    ? await loadControlledSalesHandoffs({
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
        config: commandConfig,
      })
    : await listSalesHandoffs();
  const reassignmentInbox =
    canAssignSales && commandConfig
      ? await loadSalesReassignmentInbox({ handoffs: all })
      : null;
  const quoteResponseState = commandConfig
    ? await loadSalesQuoteResponseState({
        identity: {
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId: newSalesCommandRequestId(),
        },
        config: commandConfig,
      })
    : { state: "UNAVAILABLE" as const, responses: [] as [] };
  const quoteResponses = quoteResponseState.responses;
  const quoteConfirmationState = commandConfig
    ? await loadSalesQuoteConfirmationState({
        identity: {
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId: newSalesCommandRequestId(),
        },
        config: commandConfig,
      })
    : {
        state: "UNAVAILABLE" as const,
        confirmations: [] as [],
      };
  const quoteConfirmations = quoteConfirmationState.confirmations;
  const handoffs = hasGlobalPermission(actor, PERMISSIONS.SALES_MANAGE)
    ? all
    : all.filter((handoff) =>
        actor.projectPermissions
          .get(handoff.projectId)
          ?.has(PERMISSIONS.SALES_MANAGE),
      );
  const demoOldBuildingProjectIds = new Set(
    (handoffs.length ? await listProjects(actor) : [])
      .filter((project) => project.dataClassification === "DEMO_MOCK" && project.projectType === "OLD_BUILDING_ADDITION")
      .map((project) => project.id),
  );
  const statusCounts = handoffs.reduce<Record<string, number>>(
    (counts, handoff) => {
      counts[handoff.status] = (counts[handoff.status] ?? 0) + 1;
      return counts;
    },
    {},
  );
  const appointmentStateEntries = commandConfig
    ? await Promise.all(
        handoffs.map(async (handoff) => [
          handoff.id,
          await loadSurveyAppointmentState({
            identity: {
              actorUserId: session.user.id,
              authSessionId: session.session.id,
              requestId: newSalesCommandRequestId(),
            },
            projectId: handoff.projectId,
            handoffId: handoff.id,
            config: commandConfig,
          }),
        ] as const),
      )
    : [];
  const appointmentStateByHandoff = new Map(appointmentStateEntries);
  const appointmentsByHandoff = new Map(
    appointmentStateEntries.map(([handoffId, state]) => [
      handoffId,
      state.state === "AVAILABLE" ? state.appointments : [],
    ] as const),
  );
  const attendanceEntries = commandConfig
    ? await Promise.all(
        handoffs.map(async (handoff) => {
          const latestAppointment = getLatestSurveyAppointment(
            appointmentsByHandoff.get(handoff.id) ?? [],
          );
          const canView =
            handoff.assignedToId === session.user.id || canAssignSales;
          if (!canView || latestAppointment?.status !== "CONFIRMED") {
            return [handoff.id, null] as const;
          }
          return [
            handoff.id,
            await loadSurveyAttendance({
              identity: {
                actorUserId: session.user.id,
                authSessionId: session.session.id,
                requestId: newSalesCommandRequestId(),
              },
              projectId: handoff.projectId,
              appointmentId: latestAppointment.id,
              config: commandConfig,
            }),
          ] as const;
        }),
      )
    : [];
  const attendanceByHandoff = new Map(attendanceEntries);
  const surveyFieldByHandoff = await loadSurveyFieldStatesByHandoff(
    handoffs.map((handoff) => handoff.id),
  );
  const surveyorCandidates = handoffs.length > 0 ? await listSurveyorCandidates() : [];
  const postSurveyPanelsByHandoff = await loadPostSurveyPanelByHandoff(
    handoffs.map((handoff) => ({
      id: handoff.id,
      projectId: handoff.projectId,
      boundSelectionRunId: handoff.boundSelectionRunId,
    })),
  );
  const checklistEntries = commandConfig
    ? await Promise.all(
        handoffs.map(async (handoff) => {
          const attendanceState =
            attendanceByHandoff.get(handoff.id) ?? null;
          if (
            attendanceState?.state !== "AVAILABLE" ||
            !attendanceState.record
          ) {
            return [handoff.id, null] as const;
          }
          return [
            handoff.id,
            await loadSurveyChecklist({
              identity: {
                actorUserId: session.user.id,
                authSessionId: session.session.id,
                requestId: newSalesCommandRequestId(),
              },
              projectId: handoff.projectId,
              handoffId: handoff.id,
              attendanceId: attendanceState.record.id,
              config: commandConfig,
            }),
          ] as const;
        }),
      )
    : [];
  const checklistByHandoff = new Map(checklistEntries);
  const documentReviewEntries = commandConfig
    ? await Promise.all(
        handoffs.map(async (handoff) => {
          const attendanceState =
            attendanceByHandoff.get(handoff.id) ?? null;
          if (
            attendanceState?.state !== "AVAILABLE" ||
            !attendanceState.record
          ) {
            return [handoff.id, null] as const;
          }
          return [
            handoff.id,
            await loadSurveyDocumentReview({
              identity: {
                actorUserId: session.user.id,
                authSessionId: session.session.id,
                requestId: newSalesCommandRequestId(),
              },
              projectId: handoff.projectId,
              handoffId: handoff.id,
              attendanceId: attendanceState.record.id,
              config: commandConfig,
            }),
          ] as const;
        }),
      )
    : [];
  const documentReviewByHandoff = new Map(documentReviewEntries);
  const todoResult = buildSalesWorkbenchTodos({
    currentUserId: session.user.id,
    handoffs,
    quoteResponseState,
    appointmentStateByHandoff,
  });

  return (
    <div className="space-y-6" data-sales-workbench>
      <header>
        <h1 className="mt-1 text-3xl font-semibold">销售跟进工作台</h1>
        <p className="mt-2 text-slate-600">仅记录内部跟进，不形成正式报价。</p>
      </header>
      <SalesWorkbenchTodosPanel result={todoResult} />
      {canAssignSales ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-violet-800">管理员操作</p>
              <h2 className="mt-1 text-xl font-semibold">销售资格管理</h2>
              <p className="mt-1 text-sm text-slate-500">
                销售资格仅用于候选池筛选，不会授予项目访问、销售列表或跟进权限。
              </p>
            </div>
            <StatusBadge
              label={`${qualificationInbox?.qualified.length ?? 0} 个合格账号`}
              tone="info"
            />
          </div>
          <SalesQualificationForm
            available={qualificationInbox?.available ?? []}
          />
          {qualificationInbox?.qualified.length ? (
            <p className="mt-3 text-xs leading-5 text-slate-500">
              已具备销售资格：
              {qualificationInbox.qualified
                .map((user) => `${user.name}（${user.username}）`)
                .join("、")}
            </p>
          ) : null}
        </section>
      ) : null}
      {canAssignSales ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6" data-surveyor-qualification-section>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-violet-800">管理员操作</p>
              <h2 className="mt-1 text-xl font-semibold">勘察资格管理</h2>
              <p className="mt-1 text-sm text-slate-500">
                勘察资格仅用于派工候选筛选，不会授予项目访问权限；派工时才授予项目勘察权限。
              </p>
            </div>
            <StatusBadge
              label={`${surveyorQualificationInbox?.qualified.length ?? 0} 个合格账号`}
              tone="info"
            />
          </div>
          <SurveyorQualificationForm
            available={surveyorQualificationInbox?.available ?? []}
          />
          {surveyorQualificationInbox?.qualified.length ? (
            <p className="mt-3 text-xs leading-5 text-slate-500">
              已具备勘察资格：
              {surveyorQualificationInbox.qualified
                .map((user) => `${user.name}（${user.username}）`)
                .join("、")}
            </p>
          ) : null}
        </section>
      ) : null}
      {canAssignSales ? (
        <section className="rounded-2xl border border-violet-200 bg-violet-50 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-violet-900">管理员操作</p>
              <h2 className="mt-1 text-xl font-semibold">销售归属待处理</h2>
            </div>
            <StatusBadge
              label={`${assignmentInbox?.pending.length ?? 0} 条待处理`}
              tone={
                assignmentInbox?.pending.length ? "warning" : "success"
              }
            />
          </div>
          {!commandConfig ? (
            <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              销售分配命令未配置，当前不会开放分配操作。
            </p>
          ) : assignmentInbox?.pending.length ? (
            <div className="mt-4 space-y-4">
              {assignmentInbox.pending.map((pending) => (
                <article
                  className="rounded-xl border border-cyan-200 bg-white p-4"
                  key={pending.handoffId}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">{pending.projectName}</h3>
                      <p className="mt-1 text-sm text-slate-600">
                        {pending.summary ?? "暂无交接摘要"}
                      </p>
                    </div>
                    <StatusBadge
                      label={getSalesStatusPresentation(pending.status).label}
                      tone={getSalesStatusPresentation(pending.status).tone}
                    />
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    需求版本已确认，关联当前完成的初步选型；
                    {
                      {
                        NO_SALES_OWNER: "当前项目没有销售负责人，请管理员分配。",
                        OWNER_NOT_APPLIED: "项目有唯一销售成员，但新交接尚未应用负责人。",
                        MULTIPLE_SALES_MEMBERS: "项目存在多个销售成员，负责人归属不明确，请管理员显式选择。",
                        MULTIPLE_HISTORICAL_OWNERS: "项目存在多个历史销售负责人，当前归属不明确，请管理员显式选择。",
                        INVALID_SALES_OWNER: "当前交接尚未分配，但历史销售负责人或唯一销售成员已无效；管理员可为当前交接执行首次分配。",
                        INVALID_ASSIGNED_OWNER: "当前交接已有负责人，但该负责人后来失效；首次分配不允许覆盖已有负责人。请保留历史记录并进行受控修复。",
                      }[pending.assignmentState]
                    }
                  </p>
                  {pending.assignmentActionable ? (
                    <SalesAssignmentForm
                      candidates={assignmentInbox.candidates}
                      pending={pending}
                    />
                  ) : (
                    <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                      已停止首次分配操作。当前负责人、交接绑定和备注保持不变。
                    </p>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <p className="mt-4 rounded-lg border border-dashed border-cyan-300 bg-white p-4 text-sm text-slate-600">
              当前没有满足精确上下文且尚未分配销售的交接。
            </p>
          )}
        </section>
      ) : null}
      {canAssignSales ? (
        <section
          className="rounded-2xl border border-indigo-200 bg-indigo-50 p-6"
          data-sales-reassignment-section
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-indigo-900">
                管理员操作
              </p>
              <h2 className="mt-1 text-xl font-semibold">
                销售负责人改派
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                仅对当前未关闭且需求、选型上下文有效的交接改派给具备销售资格的账号。
                保留交接、需求、选型及既有报价、草稿和复核记录；改派原因仅内部可见。
              </p>
            </div>
            <StatusBadge
              label={`${reassignmentInbox?.handoffs.length ?? 0} 条可改派交接`}
              tone={reassignmentInbox?.handoffs.length ? "info" : "neutral"}
            />
          </div>
          {!commandConfig ? (
            <p className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              销售负责人改派命令未配置，当前不会开放改派操作。
            </p>
          ) : reassignmentInbox?.handoffs.length ? (
            <div className="mt-4 space-y-4">
              {reassignmentInbox.handoffs.map((reassignable) => (
                <article
                  className="rounded-xl border border-indigo-200 bg-white p-4"
                  data-sales-reassignment-card={reassignable.handoffId}
                  data-sales-reassignment-assignment-version={
                    reassignable.assignmentVersion ?? "LEGACY"
                  }
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words font-semibold">
                        {reassignable.projectName}
                      </h3>
                      <p
                        className="mt-1 break-words text-sm text-slate-700"
                        data-sales-reassignment-current-owner={
                          reassignable.assignedToId
                        }
                      >
                        当前负责人：{reassignable.assignedToName}（
                        {reassignable.assignedToUsername}）
                      </p>
                      <p className="mt-1 break-all text-xs text-slate-500">
                        交接 {reassignable.handoffId} · 需求{" "}
                        {reassignable.requirementId} · 选型{" "}
                        {reassignable.selectionRunId}
                      </p>
                    </div>
                    <StatusBadge
                      label={getSalesStatusPresentation(reassignable.status).label}
                      tone={getSalesStatusPresentation(reassignable.status).tone}
                    />
                  </div>
                  {reassignable.summary ? (
                    <p className="mt-2 break-words text-sm text-slate-600">
                      {reassignable.summary}
                    </p>
                  ) : null}
                  <SalesReassignmentForm
                    candidates={reassignmentInbox.candidates}
                    handoff={reassignable}
                    key={`${reassignable.handoffId}:${reassignable.assignedToId}:${reassignable.assignmentVersion ?? "LEGACY"}`}
                  />
                </article>
              ))}
            </div>
          ) : (
            <p className="mt-4 rounded-lg border border-dashed border-indigo-300 bg-white p-4 text-sm text-slate-600">
              当前没有可改派的已分配交接（仅列出未关闭且选型上下文有效的交接）。
            </p>
          )}
        </section>
      ) : null}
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
      {quoteResponseState.state === "UNAVAILABLE" ? (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-700">
                客户报价回应
              </p>
              <h2 className="mt-1 text-xl font-semibold text-slate-700">
                回应暂不可用
              </h2>
            </div>
            <StatusBadge label="暂不可用" tone="warning" />
          </div>
          <p className="mt-3 text-sm leading-6 text-slate-700">
            原有销售交接、跟进记录和报价工作台仍可使用。客户报价回应功能尚未就绪，请稍后刷新页面重试。
          </p>
        </section>
      ) : null}
      {quoteResponses.length > 0 ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-violet-800">
                客户报价回应
              </p>
              <h2 className="mt-1 text-xl font-semibold">
                已回应的当前及历史报价
              </h2>
            </div>
            <StatusBadge
              label={`${quoteResponses.length} 条`}
              tone="success"
            />
          </div>
          <ul className="mt-4 space-y-3">
            {quoteResponses.map((response) => (
              <li
                className="rounded-xl border border-emerald-200 bg-white p-4"
                key={response.responseId}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{response.projectName}</p>
                    <p className="mt-1 text-sm text-slate-600">
                      {quoteResponseLabels[response.responseType].summary}{" "}
                      · 报价版本 v{response.version}
                    </p>
                    {response.responseType === "ADJUSTMENT_REQUESTED" &&
                    response.adjustmentNote ? (
                      <p
                        className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-50 px-3 py-2 text-sm leading-6 text-slate-700"
                        data-sales-quote-response-adjustment-note
                      >
                        客户调整说明：{response.adjustmentNote}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <StatusBadge
                      label={
                        response.handlingState === "HANDLED"
                          ? "已处理"
                          : quoteResponseLabels[response.responseType].pending
                      }
                      tone={
                        response.handlingState === "HANDLED"
                          ? "success"
                          : "warning"
                      }
                    />
                    <StatusBadge
                      label={
                        response.contextState === "CURRENT"
                          ? "当前上下文"
                          : "历史回应"
                      }
                      tone={
                        response.contextState === "CURRENT"
                          ? "success"
                          : "neutral"
                      }
                    />
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {response.handledAt
                      ? `处理于 ${response.handledAt.toLocaleString("zh-CN")}`
                      : response.createdAt.toLocaleString("zh-CN")}
                  </span>
                  <Link
                    className="text-violet-800 underline underline-offset-4"
                    href={`/admin/sales/${encodeURIComponent(response.handoffId)}/quote?projectId=${encodeURIComponent(response.projectId)}&quoteResponseId=${encodeURIComponent(response.responseId)}#customer-quote-response`}
                  >
                    打开对应报价
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {quoteConfirmationState.state === "UNAVAILABLE" ? (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-6">
          <p className="text-sm font-medium text-slate-700">
            客户报价确认
          </p>
          <h2 className="mt-1 text-xl font-semibold text-slate-700">
            确认与合同准备暂不可用
          </h2>
          <p className="mt-3 text-sm leading-6 text-slate-700">
            原有客户报价回应、销售交接和报价工作台仍可使用。请稍后刷新页面重试。
          </p>
        </section>
      ) : null}
      {quoteConfirmations.length > 0 ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-violet-800">
                客户报价确认
              </p>
              <h2 className="mt-1 text-xl font-semibold">
                合同准备待办与历史确认
              </h2>
            </div>
            <StatusBadge
              label={`${quoteConfirmations.length} 条确认`}
              tone="success"
            />
          </div>
          <ul className="mt-4 space-y-3">
            {quoteConfirmations.map((confirmation) => (
              <li
                className="rounded-xl border border-emerald-200 bg-white p-4"
                data-confirmation-id={confirmation.confirmationId}
                data-confirmation-context={confirmation.contextState}
                data-confirmation-actionability={
                  confirmation.canCreateContractPreparation &&
                  confirmation.handoffStatus !== "CLOSED"
                    ? "CREATE_AVAILABLE"
                    : "READ_ONLY"
                }
                data-handoff-status={
                  confirmation.handoffStatus ?? "UNKNOWN"
                }
                data-sales-workbench-quote-confirmation
                key={confirmation.confirmationId}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {confirmation.projectName}
                    </p>
                    <p className="mt-1 text-sm text-slate-600">
                      客户已确认报价版本 v{confirmation.version} ·{" "}
                      {formatMinorAsYuan(
                        confirmation.totalAmountMinor,
                      )}
                    </p>                    {confirmation.contextState === "CURRENT" ? (
                      <p className="mt-1 text-sm" data-signed-contract-link>
                        <Link
                          className="text-violet-800 underline underline-offset-4"
                          href={`/admin/sales/${encodeURIComponent(confirmation.handoffId)}/signed-contract?projectId=${encodeURIComponent(confirmation.projectId)}&quoteConfirmationId=${encodeURIComponent(confirmation.confirmationId)}`}
                        >
                          归档已签合同
                        </Link>
                      </p>
                    ) : null}
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      {confirmationConfigurationLabel(
                        confirmation.selectedConfiguration,
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <StatusBadge
                      label={
                        confirmation.contextState === "CURRENT"
                          ? "当前确认"
                          : "历史确认"
                      }
                      tone={
                        confirmation.contextState === "CURRENT"
                          ? "success"
                          : "neutral"
                      }
                    />
                    {confirmation.handoffStatus === "CLOSED" ? (
                      <StatusBadge label="交接已关闭" tone="neutral" />
                    ) : null}
                    <StatusBadge
                      label={
                        confirmation.contractPreparation
                          ? "合同准备草稿已创建"
                          : confirmation.handoffStatus === "CLOSED"
                            ? "交接已关闭 · 只读"
                            : confirmation.canCreateContractPreparation
                              ? "待创建合同准备草稿"
                              : "仅保留历史"
                      }
                      tone={
                        confirmation.contractPreparation
                          ? "info"
                          : confirmation.handoffStatus === "CLOSED"
                            ? "neutral"
                            : confirmation.canCreateContractPreparation
                              ? "warning"
                              : "neutral"
                      }
                    />
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    确认于 {confirmation.createdAt.toLocaleString("zh-CN")}
                  </span>
                  <Link
                    className="text-violet-800 underline underline-offset-4"
                    href={`/admin/sales/${encodeURIComponent(confirmation.handoffId)}/quote?projectId=${encodeURIComponent(confirmation.projectId)}&quoteConfirmationId=${encodeURIComponent(confirmation.confirmationId)}#contract-preparation`}
                  >
                    {confirmation.contractPreparation
                      ? "查看合同准备草稿"
                      : confirmation.handoffStatus === "CLOSED"
                        ? "查看确认（只读）"
                        : confirmation.canCreateContractPreparation
                          ? "创建合同准备草稿"
                          : "查看历史确认"}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {handoffs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-6 text-slate-500">暂无销售交接。</p>
      ) : (
        handoffs.map((handoff) => {
          const selectionPresentation =
            getSalesHandoffSelectionPresentation(
              handoff.selectionState,
            );
          const reviewSummary = handoff.reviewSummary ?? null;
          const handoffClosed = handoff.status === "CLOSED";
          const selectionBlockerReason =
            handoffClosed
              ? "销售交接已关闭，历史记录只读，不能继续更新状态或追加备注。"
              : handoff.handoffRequiresReview
              ? "当前需求的初步选型已更新，请重新提交销售交接后再继续跟进。"
              : selectionPresentation.description;
          const appointments =
            appointmentsByHandoff.get(handoff.id) ?? [];
          const appointmentReadState =
            appointmentStateByHandoff.get(handoff.id);
          const appointmentsUnavailable =
            appointmentReadState?.state === "UNAVAILABLE";
          const latestAppointment =
            getLatestSurveyAppointment(appointments);
          const appointmentPresentation = latestAppointment
            ? getSurveyAppointmentStatusPresentation(
                latestAppointment.status,
              )
            : null;
          const attendanceState = attendanceByHandoff.get(handoff.id) ?? null;
          const checklistState = checklistByHandoff.get(handoff.id) ?? null;
          const documentReviewState =
            documentReviewByHandoff.get(handoff.id) ?? null;
          const surveyFieldState =
            surveyFieldByHandoff.get(handoff.id) ?? null;
          const postSurveyPanel =
            postSurveyPanelsByHandoff.get(handoff.id) ?? null;
          const surveyFieldPresentation = surveyFieldState
            ? getSurveyFieldStatusPresentation(
                surveyFieldState.report?.status ?? null,
              )
            : null;
          const canViewAppointments =
            handoff.assignedToId === session.user.id || canAssignSales;
          const fieldProvenanceEntries = Object.entries(
            handoff.requirement?.fields.fieldProvenance ?? {},
          );
          const boundSelectionRun =
            resolveBoundSalesHandoffSelectionRun(handoff);
          const reportAvailable = Boolean(
            handoff.boundRequirementId &&
              handoff.boundSelectionRunId &&
              handoff.requirement?.id ===
                handoff.boundRequirementId &&
              boundSelectionRun,
          );
          const reportUnavailableReason =
            !handoff.boundRequirementId ||
            !handoff.boundSelectionRunId
              ? "绑定需求或绑定选型缺失，资料核对报告不可用。"
              : handoff.requirement?.id !==
                  handoff.boundRequirementId
                ? "绑定需求记录缺失，资料核对报告不可用。"
                : !boundSelectionRun
                  ? "绑定选型缺失或与绑定需求不一致，资料核对报告不可用。"
                  : null;
          const showOldBuildingScreening =
            isOldBuildingAdditionRequirement(handoff.requirement);
          const screeningSummary =
            showOldBuildingScreening
              ? buildSalesInitialScreeningSummary({
                  projectId: handoff.projectId,
                  boundRequirementId:
                    handoff.boundRequirementId,
                  boundSelectionRunId:
                    handoff.boundSelectionRunId,
                  requirement: handoff.requirement,
                  run: boundSelectionRun,
                })
              : null;
          const checklistFrozenStatus =
            documentReviewState?.state === "AVAILABLE"
              ? documentReviewState.submissions[0]?.status ?? null
              : null;
          const existingChecklistLabels =
            checklistState?.state === "AVAILABLE"
              ? checklistState.items.map((item) => item.label)
              : [];
          const screeningSuggestions =
            screeningSummary
              ? buildSalesScreeningSuggestions({
                  summary: screeningSummary,
                  requirementFields:
                    handoff.requirement?.fields ?? null,
                  existingChecklistLabels,
                })
              : [];
          const checklistEditable =
            handoff.assignedToId === session.user.id &&
            handoff.selectionActionable &&
            !handoffClosed &&
            attendanceState?.state === "AVAILABLE" &&
            Boolean(attendanceState.record) &&
            checklistState?.state === "AVAILABLE" &&
            checklistFrozenStatus !== "PENDING_REVIEW" &&
            checklistFrozenStatus !== "COMPLETE";
          const suggestionAction: SalesScreeningSuggestionActionState | null =
            screeningSummary === null
              ? null
              : checklistEditable &&
                  attendanceState?.state === "AVAILABLE" &&
                  attendanceState.record
                ? {
                    mode: "EDITABLE",
                    attendanceId: attendanceState.record.id,
                    note: "复用现有首次勘察待补清单；请按现场需要逐项选用，不会自动登记为已收件、已测量或已通过审核。",
                  }
                : {
                    mode: "READ_ONLY",
                    note:
                      handoffClosed || !handoff.selectionActionable
                        ? "当前交接仅可查看绑定历史快照，不能继续写入勘察清单。"
                        : checklistFrozenStatus === "PENDING_REVIEW" ||
                            checklistFrozenStatus === "COMPLETE"
                          ? "当前清单处于送审或已确认齐全状态，建议仅供查看。"
                          : handoff.assignedToId !== session.user.id
                            ? "仅当前负责销售可在首次勘察清单中加入建议；当前仅供查看。"
                            : "尚未登记到场并建立首次勘察清单；完成到场记录后可将建议加入待补项。",
                  };
          return (
          <section
            className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-6"
            id={`sales-handoff-${handoff.id}`}
            key={handoff.id}
          >
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{handoff.projectName}</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {getSalesStatusPresentation(handoff.status).description}
                </p>
                {surveyFieldState ? (
                  <p className="mt-1 text-xs text-slate-600" data-survey-handler={surveyFieldState.surveyorUserId}>
                    当前处理：勘察人员 {surveyFieldState.surveyorName}（{surveyFieldPresentation?.label}）
                  </p>
                ) : null}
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
              <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700">
                {selectionBlockerReason}
                暂停本交接的销售状态推进，旧选型和交接记录仅用于历史展示。
              </p>
            ) : null}
            <p className="mt-3 text-sm text-slate-700">{handoff.summary}</p>
            {postSurveyPanel?.report || postSurveyPanel?.postSurvey ? (
              <section
                className="mt-4 rounded-xl border border-violet-200 bg-white p-4 text-sm"
                data-post-survey-panel
              >
                {postSurveyPanel.postSurvey ? (
                  <div data-post-survey-binding>
                    <p className="font-semibold text-violet-950">
                      勘察后选型
                    </p>
                    <p className="mt-1 text-slate-700">
                      本工单基于现场记录 v
                      {postSurveyPanel.postSurvey.reportVersion} 的已核实现场实测值重新生成初步方案。
                    </p>
                    {postSurveyPanel.postSurvey.needsReview ? (
                      <p
                        className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900"
                        data-post-survey-needs-review
                      >
                        需复核：{postSurveyPanel.postSurvey.needsReviewReason}
                      </p>
                    ) : (
                      <p className="mt-2 text-emerald-800">
                        方案与当前已核对的现场记录版本一致。
                      </p>
                    )}
                  </div>
                ) : null}
                {postSurveyPanel.report ? (
                  <div className={postSurveyPanel.postSurvey ? "mt-3 border-t border-slate-200 pt-3" : ""}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-slate-800">
                        现场记录 v{postSurveyPanel.report.version}
                      </p>
                      <StatusBadge
                        label={
                          postSurveyPanel.report.status === "CONFIRMED"
                            ? "资料已核对"
                            : postSurveyPanel.report.status === "RETURNED"
                              ? "需补资料"
                              : "待资料审核"
                        }
                        tone={
                          postSurveyPanel.report.status === "CONFIRMED"
                            ? "success"
                            : postSurveyPanel.report.status === "RETURNED"
                              ? "danger"
                              : "warning"
                        }
                      />
                    </div>
                    <p className="mt-1 text-slate-600">
                      已专业复核 {postSurveyPanel.report.verifiedFields.length} /{" "}
                      {SURVEY_VERIFICATION_FIELDS.length} 项
                      {postSurveyPanel.report.latestVerificationByName
                        ? ` · 最近核实人 ${postSurveyPanel.report.latestVerificationByName}`
                        : ""}
                    </p>
                    {postSurveyPanel.report.verifiedFields.length > 0 ? (
                      <ul className="mt-2 space-y-1 text-slate-700">
                        {postSurveyPanel.report.verifiedFields.map((field) => {
                          const meta = SURVEY_VERIFICATION_FIELDS.find(
                            (item) => item.key === field.fieldKey,
                          );
                          return (
                            <li key={field.id}>
                              {meta?.label ?? field.fieldKey}：{field.valueNumber}
                              {meta?.unit ?? ""}（核实人 {field.verifiedByName}）
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {postSurveyPanel.report.status === "CONFIRMED" &&
                    postSurveyPanel.report.missingVerificationFields.length > 0 ? (
                      <p className="mt-2 text-xs text-slate-500" data-post-survey-pending-fields>
                        待核实/待补项：
                        {postSurveyPanel.report.missingVerificationFields
                          .filter((field) =>
                            (KEY_SURVEY_DIMENSION_FIELDS as readonly string[]).includes(
                              field.key,
                            ),
                          )
                          .map((field) => field.label)
                          .join("、") || "无关键尺寸缺项"}
                        （其余未核实项不会用于选型）
                      </p>
                    ) : null}
                    {postSurveyPanel.report.pendingRecheck ? (
                      <p className="mt-2 text-amber-900">
                        已退回补测：{postSurveyPanel.report.pendingRecheck.reason}
                      </p>
                    ) : null}
                    {handoff.assignedToId === session.user.id &&
                    handoff.selectionActionable &&
                    !handoffClosed ? (
                      <SurveyPostSelectionActions
                        alreadySelected={postSurveyPanel.alreadySelectedForReportVersion}
                        canRecheck={postSurveyPanel.report.status === "CONFIRMED"}
                        canSelect={
                          postSurveyPanel.report.status === "CONFIRMED" &&
                          postSurveyPanel.report.verifiedFields.length > 0
                        }
                        handoffId={handoff.id}
                        projectId={handoff.projectId}
                        reportId={postSurveyPanel.report.reportId}
                      />
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}
            {handoff.budgetConcern ? <p className="mt-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">预算事项：{handoff.budgetConcern}</p> : null}
            <div className="mt-3 rounded-xl border border-slate-200 p-3 text-sm">
              {reportAvailable ? (
                <Link
                  className="font-medium text-violet-800 underline underline-offset-4"
                  href={`/reports/sales/${encodeURIComponent(handoff.id)}?projectId=${encodeURIComponent(handoff.projectId)}`}
                >
                  打开资料核对报告
                </Link>
              ) : (
                <p className="text-slate-700">{reportUnavailableReason}</p>
              )}
            </div>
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
                  <p className="mt-2 text-slate-700">
                    待确认：
                    {getMissingFieldLabels(
                      handoff.requirement.missingFields,
                    ).join("、")}
                  </p>
                ) : null}
                {fieldProvenanceEntries.length > 0 ||
                Object.entries(
                  handoff.requirement.fields.fieldSources ?? {},
                ).filter(([key]) => !key.startsWith("_")).length > 0 ? (
                  <details className="mt-3 rounded-lg border border-slate-200 bg-white p-3">
                    <summary className="cursor-pointer font-medium">
                      资料来源追溯
                    </summary>
                    {fieldProvenanceEntries.length > 0 ? (
                      <ul className="mt-2 space-y-3 text-xs leading-5 text-slate-600">
                        {fieldProvenanceEntries.map(
                          ([key, provenance]) => (
                            <li
                              className="rounded-md border border-slate-100 bg-slate-50 p-2"
                              key={key}
                            >
                              <p className="font-medium text-slate-800">
                                {getRequirementFieldLabel(key)}
                              </p>
                              {provenance.kind ===
                              "DOCUMENT_CONFIRMED" ? (
                                <div className="mt-1 space-y-1">
                                  <p>
                                    PDF 原值：
                                    {formatProvenanceValue(
                                      provenance.originalValue,
                                    )}
                                  </p>
                                  <p>
                                    客户确认值：
                                    {formatProvenanceValue(
                                      provenance.confirmedValue,
                                    )}
                                  </p>
                                  <p>
                                    审核记录：
                                    {reviewActionLabel(
                                      provenance.review.action,
                                    )}{" "}
                                    #{provenance.review.reviewSequence}
                                    {provenance.review.correctedValue !==
                                    null
                                      ? ` · 修正为 ${formatProvenanceValue(
                                          provenance.review
                                            .correctedValue,
                                        )}`
                                      : ""}
                                    {provenance.review.note
                                      ? ` · ${provenance.review.note}`
                                      : ""}
                                  </p>
                                  <p className="break-all">
                                    原文位置：第{" "}
                                    {provenance.pageNumber ?? "未知"} 页 ·{" "}
                                    {provenance.sourceRef ??
                                      "sourceRef 未提供"}{" "}
                                    ·{" "}
                                    {formatProvenanceValue(
                                      provenance.positionData,
                                    )}
                                  </p>
                                  <p>
                                    原文：
                                    {provenance.sourceText ?? "未提供"}
                                  </p>
                                  <p className="break-all">
                                    文件版本：
                                    {provenance.fileVersionId} · 识别：
                                    {provenance.extractionId}
                                  </p>
                                </div>
                              ) : provenance.kind ===
                                "ADVISOR_MESSAGE" ? (
                                <div className="mt-1 space-y-1">
                                  <p>
                                    当前顾问消息值：
                                    {formatProvenanceValue(
                                      provenance.value,
                                    )}
                                  </p>
                                  <p className="break-all">
                                    来源：
                                    {advisorProviderLabel(
                                      provenance.provider,
                                    )}{" "}
                                    · 消息 {provenance.messageId}
                                  </p>
                                  <p className="break-all">
                                    会话：{provenance.conversationId} ·
                                    更新账号：
                                    {provenance.updatedById}
                                  </p>
                                  <p>
                                    更新时间：
                                    {new Date(
                                      provenance.updatedAt,
                                    ).toLocaleString("zh-CN")}
                                  </p>
                                  <p className="text-slate-700">
                                    该字段已由本次顾问消息更新，旧 PDF
                                    确认来源不再是当前值来源。
                                  </p>
                                </div>
                              ) : (
                                <div className="mt-1 space-y-1">
                                  <p>
                                    人工录入值：
                                    {formatProvenanceValue(
                                      provenance.value,
                                    )}
                                  </p>
                                  <p>
                                    更新账号：
                                    {provenance.updatedById} ·{" "}
                                    {new Date(
                                      provenance.updatedAt,
                                    ).toLocaleString("zh-CN")}
                                  </p>
                                  <p className="text-slate-700">
                                    该字段已由人工修改，旧文档来源不再作为当前值来源。
                                  </p>
                                </div>
                              )}
                            </li>
                          ),
                        )}
                      </ul>
                    ) : (
                      <ul className="mt-2 space-y-2 text-xs leading-5 text-slate-600">
                        {Object.entries(
                          handoff.requirement.fields.fieldSources ?? {},
                        )
                          .filter(([key]) => !key.startsWith("_"))
                          .map(([key, source]) => (
                            <li key={key}>
                              <span className="font-medium text-slate-800">
                                {getRequirementFieldLabel(key)}：
                              </span>
                              <span className="break-all">{source}</span>
                            </li>
                          ))}
                      </ul>
                    )}
                  </details>
                ) : null}
              </div>
            ) : (
              <p className="mt-4 text-sm text-slate-500">尚无结构化需求。</p>
            )}
            {showOldBuildingScreening &&
              screeningSummary &&
              suggestionAction ? (
              <SalesInitialScreeningSummaryPanel
                handoffId={handoff.id}
                projectId={handoff.projectId}
                suggestionAction={suggestionAction}
                suggestions={screeningSuggestions}
                summary={screeningSummary}
              />
            ) : handoff.selectionRun ? (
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
                    首选{" "}
                    {
                      handoff.selectionRun.result
                        .recommendations[0].product
                        .manufacturer
                    }{" "}
                    ·{" "}
                    {
                      handoff.selectionRun.result
                        .recommendations[0].product
                        .modelCode
                    }{" "}
                    {handoff.selectionRun.result
                      .recommendations[0].product
                      .configurationCode
                      ? `· 配置 ${handoff.selectionRun.result.recommendations[0].product.configurationCode} `
                      : ""}
                    ·{" "}
                    {
                      getDataClassificationPresentation(
                        handoff.selectionRun.result
                          .recommendations[0].dataClassification,
                      ).label
                    }
                  </p>
                ) : (
                  <p className="mt-2 text-slate-500">
                    当前没有有效推荐，需人工核对约束。
                  </p>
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
                      {run.id === handoff.boundSelectionRunId
                        ? " · 交接绑定"
                        : " · 其他历史"}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {canViewAppointments ? (
            <section
              className="mt-4 scroll-mt-6 rounded-xl border border-violet-200 bg-violet-50 p-4"
              id={`sales-appointment-${handoff.id}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">勘察预约</p>
                  {demoOldBuildingProjectIds.has(handoff.projectId) ? (
                    <a href={`#sales-follow-up-${handoff.id}`} className="text-sm font-medium text-violet-900 underline underline-offset-4">
                      先记录客户意向与联系结果
                    </a>
                  ) : null}
                  <p className="mt-1 text-xs leading-5 text-slate-600">
                    预约仅记录安排，不代表已经完成勘察或形成工程结论。
                  </p>
                </div>
                <StatusBadge
                  label={
                    appointmentsUnavailable
                      ? "预约暂不可用"
                      : appointmentPresentation?.label ?? "尚未预约"
                  }
                  tone={
                    appointmentsUnavailable
                      ? "warning"
                      : appointmentPresentation?.tone ?? "neutral"
                  }
                />
              </div>
              {appointmentsUnavailable ? (
                <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                  预约暂不可用；销售交接和跟进历史仍可查看。
                </p>
              ) : latestAppointment ? (
                <div className="mt-3 rounded-lg bg-white p-3 text-sm">
                  <p className="font-medium">
                    {latestAppointment.proposedAt.toLocaleString("zh-CN")}
                  </p>
                  {demoOldBuildingProjectIds.has(handoff.projectId) ? (
                    <p className="mt-1 text-sm text-slate-700">拟安排：{demoSurveyTeam.surveyorLabel}</p>
                  ) : null}
                  <p className="mt-1 text-xs text-slate-500">
                    {appointmentPresentation?.description}
                  </p>
                  {latestAppointment.note ? (
                    <p className="mt-2 text-xs text-slate-700">
                      客户说明：{latestAppointment.note}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  当前交接还没有勘察预约提案。
                </p>
              )}
              {appointments.length > 1 ? (
                <details className="mt-3 text-xs text-slate-600">
                  <summary className="cursor-pointer font-medium">
                    预约历史（{appointments.length}）
                  </summary>
                  <ul className="mt-2 space-y-1">
                    {appointments.map((appointment) => (
                      <li className="rounded-md bg-white px-2 py-1" key={appointment.id}>
                        <span>
                          {appointment.proposedAt.toLocaleString("zh-CN")} ·{" "}
                          {
                            getSurveyAppointmentStatusPresentation(
                              appointment.status,
                            ).label
                          }
                        </span>
                        {appointment.note ? (
                          <span className="mt-1 block text-slate-500">
                            客户说明：{appointment.note}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {handoff.assignedToId === session.user.id &&
              handoff.selectionActionable &&
              !handoffClosed &&
              !appointmentsUnavailable &&
              (!latestAppointment ||
                latestAppointment.status ===
                  "RESCHEDULE_REQUESTED" ||
                latestAppointment.status === "EXPIRED") ? (
                <SurveyAppointmentProposalForm
                  demoSurveyorLabel={demoOldBuildingProjectIds.has(handoff.projectId) ? demoSurveyTeam.surveyorLabel : undefined}
                  handoffId={handoff.id}
                  projectId={handoff.projectId}
                />
              ) : latestAppointment &&
                latestAppointment.status !== "RESCHEDULE_REQUESTED" &&
                latestAppointment.status !== "EXPIRED" ? (
                <p className="mt-3 text-xs text-slate-500">
                  当前预约正在等待客户确认或已经确认，不能重复提出新时间。
                </p>
              ) : null}
              {latestAppointment?.status === "CONFIRMED" ? (
                attendanceState?.state === "UNAVAILABLE" ? (
                  <p className="mt-3 text-xs text-slate-500">
                    到场记录暂不可用，预约与销售跟进仍可继续使用。
                  </p>
                ) : attendanceState?.state === "AVAILABLE" &&
                  attendanceState.record ? (
                  <div className="mt-4 rounded-xl border border-orange-200 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-orange-950">现场进展</p>
                      <StatusBadge label="已到场" tone="success" />
                    </div>
                    <p className="mt-2 text-sm">
                      实际到场：
                      {attendanceState.record.arrivedAt.toLocaleString("zh-CN")}
                    </p>
                    <p className="mt-2 text-sm text-slate-700">
                      待补资料：{attendanceState.record.pendingMaterials || "无"}
                    </p>
                    <p className="mt-2 text-sm text-slate-700">
                      下一步：{attendanceState.record.nextStep}
                    </p>
                    <p className="mt-2 text-xs text-slate-500">
                      现场进展不替代工程结论、专业审核或正式报价。
                    </p>
                    {checklistState?.state === "UNAVAILABLE" ? (
                      <p className="mt-3 text-xs text-slate-500">
                        待补资料清单暂不可用，到场记录仍可查看。
                      </p>
                    ) : checklistState?.state === "AVAILABLE" &&
                      handoff.assignedToId === session.user.id ? (
                      <SurveyChecklistManager
                        attendanceId={attendanceState.record.id}
                        frozenStatus={
                          documentReviewState?.state === "AVAILABLE"
                            ? documentReviewState.submissions[0]?.status ??
                              null
                            : null
                        }
                        handoffId={handoff.id}
                        items={checklistState.items}
                        projectId={handoff.projectId}
                      />
                    ) : checklistState?.state === "AVAILABLE" &&
                      checklistState.items.length > 0 ? (
                      <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
                        <p className="font-medium">待补资料</p>
                        <ul className="mt-2 space-y-1">
                          {checklistState.items.map((item) => (
                            <li key={item.id}>
                              {item.label} ·{" "}
                              {item.status === "RECEIVED"
                                ? "已收到"
                                : "待补"}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {checklistState?.state === "AVAILABLE" &&
                    handoff.assignedToId === session.user.id ? (
                      documentReviewState?.state === "UNAVAILABLE" ? (
                        <p className="mt-3 text-xs text-slate-500">
                          资料完整性审核暂不可用，到场记录和清单仍可查看。
                        </p>
                      ) : documentReviewState?.state === "AVAILABLE" ? (
                        <SurveyDocumentReviewManager
                          attendanceId={attendanceState.record.id}
                          handoffId={handoff.id}
                          items={checklistState.items}
                          projectId={handoff.projectId}
                          submissions={documentReviewState.submissions}
                        />
                      ) : null
                    ) : documentReviewState?.state === "AVAILABLE" &&
                      documentReviewState.submissions.length > 0 ? (
                      <div className="mt-3 rounded-lg bg-violet-50 p-3 text-sm">
                        <p className="font-medium">
                          资料审核：
                          {
                            documentReviewState.submissions[0]?.status
                          }
                        </p>
                        <p className="mt-1 text-xs text-slate-600">
                          当前状态仅确认资料完整性，不代表工程或报价审核。
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : handoff.assignedToId === session.user.id &&
                  handoff.selectionActionable &&
                  !handoffClosed ? (
                  <SurveyAttendanceForm
                    appointmentId={latestAppointment.id}
                    handoffId={handoff.id}
                    projectId={handoff.projectId}
                  />
                ) : null
              ) : null}
              {latestAppointment?.status === "CONFIRMED" ? (
                <div className="mt-4" data-survey-dispatch-panel>
                  {surveyFieldState ? (
                    <div className="rounded-xl border border-violet-200 bg-white p-4 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-violet-950">现场勘察派工</p>
                        <StatusBadge
                          label={surveyFieldPresentation?.label ?? "已安排勘察"}
                          tone={surveyFieldPresentation?.tone ?? "info"}
                        />
                      </div>
                      <p className="mt-2">勘察人员：{surveyFieldState.surveyorName}</p>
                      {surveyFieldState.note ? (
                        <p className="mt-1 text-slate-600">派工说明：{surveyFieldState.note}</p>
                      ) : null}
                      <p className="mt-1 text-slate-600">
                        {surveyFieldPresentation?.description}
                      </p>
                      {surveyFieldState.latestReview?.comment ? (
                        <p className="mt-1 text-slate-700">审核意见：{surveyFieldState.latestReview.comment}</p>
                      ) : null}
                    </div>
                  ) : handoff.assignedToId === session.user.id &&
                    handoff.selectionActionable &&
                    !handoffClosed ? (
                    <SurveyDispatchForm
                      appointmentId={latestAppointment.id}
                      candidates={surveyorCandidates}
                      handoffId={handoff.id}
                      projectId={handoff.projectId}
                    />
                  ) : null}
                </div>
              ) : null}
            </section>
            ) : null}
            <section
              className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
              data-sales-handoff-review-summary={
                reviewSummary?.snapshotState ?? "UNAVAILABLE"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-slate-700">
                  待核对事项
                </p>
                <StatusBadge
                  label={
                    reviewSummary
                      ? {
                          NOT_SHARED: "未共享",
                          SNAPSHOT_EMPTY: "无待核对事项",
                          SNAPSHOT_ITEMS: `${reviewSummary.items.length} 项`,
                          LEGACY_NO_SNAPSHOT: "历史未记录",
                        }[reviewSummary.snapshotState]
                      : "暂不可用"
                  }
                  tone={
                    reviewSummary?.snapshotState ===
                    "SNAPSHOT_ITEMS"
                      ? "warning"
                      : "neutral"
                  }
                />
              </div>
              {reviewSummary?.snapshotState === "SNAPSHOT_ITEMS" ? (
                <ul className="mt-3 space-y-1 text-sm text-slate-700">
                  {reviewSummary.items.map((item) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-white px-3 py-2"
                      key={item.fieldLabel}
                    >
                      <span>{item.fieldLabel}</span>
                      <span className="text-xs font-medium">
                        需继续核对
                      </span>
                    </li>
                  ))}
                </ul>
              ) : reviewSummary ? (
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  {
                    {
                      NOT_SHARED: "客户提交时选择不共享差异核对事项。",
                      SNAPSHOT_EMPTY:
                        "客户明确共享了版本对，但没有“需继续核对”字段。",
                      SNAPSHOT_ITEMS: "",
                      LEGACY_NO_SNAPSHOT:
                        "此历史交接未记录核对事项，不能按当前资料回推。",
                    }[reviewSummary.snapshotState]
                  }
                </p>
              ) : (
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  核对摘要命令暂不可用；原有交接与跟进仍可查看。
                </p>
              )}
              {reviewSummary?.snapshotState === "SNAPSHOT_ITEMS" ? (
                <p className="mt-2 text-xs leading-5 text-slate-500">仅显示已共享的字段和核对状态。</p>
              ) : null}
            </section>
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
            {handoff.assignedToId === session.user.id &&
            handoff.selectionActionable &&
            !handoffClosed ? (
              <div className="mt-4">
                <Link
                  className="admin-button inline-flex"
                  href={`/admin/sales/${encodeURIComponent(handoff.id)}/quote?projectId=${encodeURIComponent(handoff.projectId)}`}
                >
                  打开报价草稿
                </Link>
                <p className="mt-2 text-xs text-slate-500">
                  DEMO_MOCK 内部草稿；提交后进入内部审核，客户不可见。
                </p>
              </div>
            ) : null}
            <div id={`sales-follow-up-${handoff.id}`}>
              <FollowUpForm
                disabledReason={
                  handoff.selectionActionable && !handoffClosed
                    ? null
                    : selectionBlockerReason
                }
                handoffId={handoff.id}
                projectId={handoff.projectId}
              />
            </div>
          </section>
          );
        })
      )}
    </div>
  );
}
