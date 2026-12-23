import Link from "next/link";

import { StatusBadge } from "@/components/status-badge";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import {
  summarizeContractPreparationReview,
  type ContractPreparationDraftSnapshot,
  type ContractPreparationReviewState,
  type QuoteSelectedConfiguration,
  type SalesQuoteConfirmationRecord,
} from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

import { ContractPreparationItemFollowupForm } from "./contract-preparation-item-followup-form";
import { ContractPreparationDraftCreateForm } from "./contract-preparation-draft-create-form";
import { ContractPreparationReviewSubmitForm } from "./contract-preparation-review-submit-form";

const categoryLabels = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
} as const;

function configurationLabel(
  configuration: QuoteSelectedConfiguration | null,
): string {
  if (!configuration) {
    return "本版未指定设备配置";
  }
  const code = configuration.configurationCode
    ? `配置 ${configuration.configurationCode}`
    : "配置未登记";
  return `${configuration.brand} · ${configuration.modelCode} · ${code} · 规格版本 v${configuration.specificationVersion}`;
}

export function ContractPreparationPanel({
  projectId,
  handoffId,
  confirmations,
}: {
  projectId: string;
  handoffId: string;
  confirmations: readonly SalesQuoteConfirmationRecord[];
}) {
  const orderedConfirmations = [...confirmations].sort((left, right) => {
    if (left.contextState !== right.contextState) {
      return left.contextState === "CURRENT" ? -1 : 1;
    }
    return (
      right.createdAt.getTime() - left.createdAt.getTime() ||
      (left.confirmationId < right.confirmationId ? -1 : 1)
    );
  });

  return (
    <section
      className="scroll-mt-6 rounded-2xl border border-emerald-200 bg-white p-6"
      id="contract-preparation"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-emerald-800">
            DEMO_MOCK · 内部合同准备
          </p>
          <h2 className="mt-1 text-xl font-semibold">
            客户报价确认与合同准备草稿
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            仅负责销售可查看并创建内部合同准备草稿。草稿固定引用客户确认的
            已发布报价版本、配置、范围、费用明细与总额；不是正式合同、
            签约记录、工程适配结论或付款依据。
          </p>
        </div>
        <StatusBadge
          label={`${confirmations.length} 条确认`}
          tone={confirmations.length ? "success" : "neutral"}
        />
      </div>

      {orderedConfirmations.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600">
          客户尚未确认当前已发布报价。旧版报价回应不会自动视为确认。
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          {orderedConfirmations.map((confirmation) => (
            <article
              className="rounded-xl border border-slate-200 p-4"
              data-confirmation-id={confirmation.confirmationId}
              data-confirmation-actionability={
                confirmation.canCreateContractPreparation &&
                confirmation.handoffStatus !== "CLOSED"
                  ? "CREATE_AVAILABLE"
                  : "READ_ONLY"
              }
              data-confirmation-context={confirmation.contextState}
              data-handoff-status={
                confirmation.handoffStatus ?? "UNKNOWN"
              }
              data-quote-confirmation-version={confirmation.version}
              data-sales-quote-confirmation
              key={confirmation.confirmationId}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">
                    客户已确认报价版本 v{confirmation.version}
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    总额 {formatMinorAsYuan(confirmation.totalAmountMinor)} ·
                    确认时间{" "}
                    {formatBusinessDateTimeLabel(confirmation.createdAt)}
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
                        ? "草稿已创建"
                        : confirmation.handoffStatus === "CLOSED"
                          ? "只读确认"
                          : confirmation.canCreateContractPreparation
                            ? "待创建草稿"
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

              <p
                className="mt-3 break-words rounded-lg bg-slate-50 p-3 text-sm text-slate-700"
                data-confirmation-configuration
              >
                {configurationLabel(confirmation.selectedConfiguration)}
              </p>

              {confirmation.contextState === "HISTORICAL" ? (
                <p
                  className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
                  data-contract-preparation-historical
                >
                  该确认属于旧报价版本，仅保留历史绑定及原草稿快照。
                  当前合同准备须由客户确认最新已发布版本后重新创建。
                </p>
              ) : null}

              {confirmation.contractPreparation ? (
                <div
                  className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4"
                  data-contract-preparation-draft
                  data-contract-preparation-total={
                    confirmation.contractPreparation.totalAmountMinor
                  }
                  data-contract-preparation-version={
                    confirmation.contractPreparation.quotationVersion
                  }
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium text-emerald-800">
                        只读依据
                      </p>
                      <h3 className="mt-1 font-semibold text-emerald-950">
                        内部合同准备草稿
                      </h3>
                    </div>
                    <StatusBadge label="草稿快照" tone="success" />
                  </div>
                  <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs text-slate-500">绑定报价版本</dt>
                      <dd className="font-medium">
                        v{confirmation.contractPreparation.quotationVersion}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">本稿总额</dt>
                      <dd className="font-semibold">
                        {formatMinorAsYuan(
                          confirmation.contractPreparation.totalAmountMinor,
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">创建时间</dt>
                      <dd className="font-medium">
                        {formatBusinessDateTimeLabel(
                          confirmation.contractPreparation.createdAt,
                        )}
                      </dd>
                    </div>
                  </dl>
                  <p
                    className="mt-3 break-words rounded-lg bg-white p-3 text-sm text-slate-700"
                    data-contract-preparation-configuration
                  >
                    {configurationLabel(
                      confirmation.contractPreparation.selectedConfiguration,
                    )}
                  </p>
                  <div className="mt-3 rounded-lg bg-white p-3">
                    <p className="text-xs font-medium text-slate-500">
                      已发布范围
                    </p>
                    <p
                      className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800"
                      data-contract-preparation-scope
                    >
                      {confirmation.contractPreparation.scope}
                    </p>
                  </div>
                  <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-white">
                    <table className="w-full min-w-[30rem] text-left text-sm">
                      <thead className="bg-slate-50 text-slate-600">
                        <tr>
                          <th className="px-3 py-2 font-medium">费用分类</th>
                          <th className="px-3 py-2 font-medium">说明</th>
                          <th className="px-3 py-2 text-right font-medium">
                            金额
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {confirmation.contractPreparation.lines.map(
                          (line) => (
                            <tr
                              className="border-t border-slate-200"
                              data-contract-preparation-line={
                                line.category
                              }
                              key={line.category}
                            >
                              <td className="px-3 py-2">
                                {categoryLabels[line.category]}
                              </td>
                              <td className="px-3 py-2">
                                {line.description}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {formatMinorAsYuan(line.amountMinor)}
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium text-amber-950">
                        待补资料
                      </p>
                      <p
                        className="text-xs font-medium text-amber-900"
                        data-contract-preparation-progress
                      >
                        已核对 {confirmation.contractPreparation.verifiedCount} 项 · 剩余{" "}
                        {confirmation.contractPreparation.pendingCount} 项
                      </p>
                    </div>
                    {confirmation.contractPreparation.pendingMaterials.length >
                      0 &&
                    confirmation.contractPreparation.pendingCount === 0 ? (
                      <div
                        className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3"
                        data-contract-preparation-complete
                      >
                        <p className="text-sm font-semibold text-emerald-950">
                          资料核对完成
                        </p>
                        <p className="mt-1 text-xs leading-5 text-emerald-900">
                          仅表示内部资料清单已核对，不自动签约或触发下一阶段。
                        </p>
                      </div>
                    ) : null}
                    <p className="mt-1 text-xs leading-5 text-amber-900">
                      以下为系统尚未登记的合同准备资料提示，不构成正式合同条款或审批清单。
                    </p>
                    <ol className="mt-2 space-y-3 text-sm leading-6 text-amber-950">
                      {confirmation.contractPreparation.pendingMaterials.map(
                        (item) => {
                          const preparation =
                            confirmation.contractPreparation;
                          const canUpdateProgress =
                            preparation?.canUpdateProgress === true &&
                            confirmation.handoffStatus !== "CLOSED" &&
                            confirmation.contextState === "CURRENT";
                          const preparationId = preparation?.id ?? null;
                          return (
                            <li
                            className="rounded-lg border border-amber-200 bg-white p-3"
                            data-contract-preparation-item
                            data-contract-preparation-pending-item
                            data-item-id={item.id}
                            data-item-status={item.status}
                            key={item.id}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-sm leading-6 text-slate-900">
                                <span className="font-medium">
                                  {item.sortOrder}.
                                </span>{" "}
                                {item.label}
                              </p>
                              <div className="shrink-0">
                                <StatusBadge
                                  label={
                                    item.status === "VERIFIED"
                                      ? "已核对"
                                      : "待补"
                                  }
                                  tone={
                                    item.status === "VERIFIED"
                                      ? "success"
                                      : "warning"
                                  }
                                />
                              </div>
                            </div>
                            {item.updatedAt ? (
                              <p
                                className="mt-2 text-xs text-slate-500"
                                data-contract-preparation-item-updated
                              >
                                最近操作：
                                {item.updatedByName ?? "销售"} ·{" "}
                                {formatBusinessDateTimeLabel(item.updatedAt)}
                              </p>
                            ) : null}
                            {item.internalNote ? (
                              <p
                                className="mt-2 whitespace-pre-wrap break-words rounded-md bg-slate-50 p-2 text-sm leading-6 text-slate-700"
                                data-contract-preparation-item-note
                              >
                                内部说明：{item.internalNote}
                              </p>
                            ) : null}
                            {canUpdateProgress && preparationId ? (
                              <ContractPreparationItemFollowupForm
                                currentInternalNote={item.internalNote}
                                currentStatus={item.status}
                                handoffId={handoffId}
                                itemId={item.id}
                                key={`${item.id}:${item.latestFollowupId ?? "none"}:${item.status}:${
                                  item.updatedAt?.toISOString() ?? "none"
                                }:${item.internalNote ?? ""}`}
                                latestFollowupId={item.latestFollowupId}
                                preparationId={preparationId}
                                projectId={projectId}
                              />
                            ) : null}
                            </li>
                          );
                        },
                      )}
                    </ol>
                  </div>
                  <ContractPreparationReviewSection
                    contextState={confirmation.contextState}
                    handoffId={handoffId}
                    handoffStatus={confirmation.handoffStatus}
                    preparation={confirmation.contractPreparation}
                    projectId={projectId}
                  />
                  <p className="mt-3 text-xs leading-5 text-slate-600">
                    本草稿为只读快照；后续产品目录或新版报价变化不会改写本草稿。
                    本流程不生成正式合同、不签约、不触发支付。
                  </p>
                </div>
              ) : confirmation.canCreateContractPreparation &&
                confirmation.handoffStatus !== "CLOSED" ? (
                <ContractPreparationDraftCreateForm
                  confirmationId={confirmation.confirmationId}
                  handoffId={handoffId}
                  projectId={projectId}
                  publicationId={confirmation.publicationId}
                  sourceVersion={confirmation.version}
                />
              ) : confirmation.handoffStatus === "CLOSED" ? (
                <p
                  className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700"
                  data-contract-preparation-closed-readonly
                >
                  交接已关闭。该确认仅保留只读展示，不能新建合同准备草稿。
                </p>
              ) : confirmation.contextState === "CURRENT" ? (
                <p
                  className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700"
                  data-contract-preparation-readonly
                >
                  当前确认暂不可新建合同准备草稿。
                </p>
              ) : (
                <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700">
                  旧确认没有合同准备草稿，且已不能用于当前报价版本。
                  请等待客户确认最新已发布版本。
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function reviewStateBadge(state: ContractPreparationReviewState): {
  label: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
} {
  switch (state) {
    case "NONE":
      return { label: "未提交复核", tone: "neutral" };
    case "PENDING":
      return { label: "待内部复核", tone: "warning" };
    case "RETURNED":
      return { label: "已退回", tone: "danger" };
    case "APPROVED":
      return { label: "复核通过", tone: "success" };
    case "STALE":
      return { label: "需重新提交复核", tone: "warning" };
    case "CLOSED":
      return { label: "交接已关闭", tone: "neutral" };
    case "HISTORICAL":
      return { label: "历史只读", tone: "neutral" };
  }
}

function ContractPreparationReviewSection({
  projectId,
  handoffId,
  preparation,
  contextState,
  handoffStatus,
}: {
  projectId: string;
  handoffId: string;
  preparation: ContractPreparationDraftSnapshot;
  contextState: SalesQuoteConfirmationRecord["contextState"];
  handoffStatus: SalesQuoteConfirmationRecord["handoffStatus"];
}) {
  const summary = summarizeContractPreparationReview({
    preparation,
    contextState,
    handoffStatus,
  });
  const badge = reviewStateBadge(summary.state);
  const submissions = [...preparation.reviewSubmissions].sort(
    (left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() ||
      right.submissionId.localeCompare(left.submissionId),
  );
  const latest = summary.latestSubmission;

  return (
    <div
      className="mt-3 rounded-lg border border-sky-200 bg-sky-50/70 p-3"
      data-contract-preparation-review
      data-review-state={summary.state}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-sky-950">内部复核</p>
        <StatusBadge label={badge.label} tone={badge.tone} />
      </div>
      <p className="mt-1 text-xs leading-5 text-sky-900">
        仅内部工作台可见；复核通过不代表正式合同、签约或付款。
      </p>
      {latest ? (
        <div
          className="mt-2 rounded-md bg-white p-2 text-xs leading-5 text-slate-700"
          data-contract-preparation-review-latest
          data-review-decision={latest.decision ?? "PENDING"}
          data-review-self={latest.selfReview ? "true" : "false"}
        >
          <p>
            最近提交：报价 v{latest.quotationVersion} ·{" "}
            {formatBusinessDateTimeLabel(latest.createdAt)}
          </p>
          {latest.decision ? (
            <p className="mt-1 font-medium text-slate-900">
              复核决定：
              {latest.decision === "APPROVED" ? "通过" : "退回"}
              {" · "}
              {latest.reviewerName ?? "复核员"}
              {latest.decidedAt
                ? ` · ${formatBusinessDateTimeLabel(latest.decidedAt)}`
                : ""}
            </p>
          ) : (
            <p className="mt-1 text-slate-600">等待复核员处理。</p>
          )}
          {latest.decisionReason ? (
            <p
              className="mt-1 whitespace-pre-wrap break-words text-slate-700"
              data-contract-preparation-review-reason
            >
              复核说明：{latest.decisionReason}
            </p>
          ) : null}
          {latest.checklistState === "CHANGED" &&
          latest.decision !== "RETURNED" ? (
            <p
              className="mt-1 text-amber-800"
              data-contract-preparation-review-stale
            >
              清单在提交后已变化，原提交不可通过；请完成核对后重新提交。
            </p>
          ) : null}
          {latest.contextState !== "CURRENT" ? (
            <p className="mt-1 text-slate-600">
              {latest.contextState === "CLOSED"
                ? "交接已关闭，该次复核记录仅保留只读。"
                : "报价已换版，该次复核记录仅保留只读。"}
            </p>
          ) : null}
        </div>
      ) : null}
      {summary.canSubmitReview ? (
        <ContractPreparationReviewSubmitForm
          handoffId={handoffId}
          label={latest ? "重新提交内部复核" : "提交内部复核"}
          preparationId={preparation.id}
          projectId={projectId}
        />
      ) : summary.blockedReason ? (
        <p
          className="mt-2 text-xs leading-5 text-slate-600"
          data-contract-preparation-review-blocked
        >
          {summary.blockedReason}
        </p>
      ) : null}
      {submissions.length > 0 ? (
        <div className="mt-3 border-t border-sky-200 pt-2">
          <p className="text-xs font-medium text-sky-950">复核记录</p>
          <ol className="mt-1 space-y-2">
            {submissions.map((submission) => (
              <li
                className="rounded-md bg-white p-2 text-xs leading-5 text-slate-700"
                data-contract-preparation-review-submission={
                  submission.submissionId
                }
                data-review-checklist-state={submission.checklistState}
                data-review-context-state={submission.contextState}
                data-review-decision={
                  submission.decision ?? "PENDING"
                }
                data-review-self={
                  submission.selfReview ? "true" : "false"
                }
                key={submission.submissionId}
              >
                <p>
                  提交 v{submission.quotationVersion} ·{" "}
                  {formatBusinessDateTimeLabel(submission.createdAt)} ·{" "}
                  {submission.decision === "APPROVED"
                    ? "复核通过"
                    : submission.decision === "RETURNED"
                      ? "已退回"
                      : "待复核"}
                </p>
                {submission.decision ? (
                  <p className="text-slate-500">
                    {submission.reviewerName ?? "复核员"}
                    {submission.decidedAt
                      ? ` · ${formatBusinessDateTimeLabel(submission.decidedAt)}`
                      : ""}
                  </p>
                ) : null}
                {submission.decisionReason ? (
                  <p className="mt-1 whitespace-pre-wrap break-words">
                    原因：{submission.decisionReason}
                  </p>
                ) : null}
                {submission.checklistState === "CHANGED" ? (
                  <p className="text-amber-800">清单已与本提交不一致</p>
                ) : null}
                {submission.contextState !== "CURRENT" ? (
                  <p className="text-slate-500">
                    {submission.contextState === "CLOSED"
                      ? "交接已关闭，只读"
                      : "历史只读"}
                  </p>
                ) : null}
                <Link
                  className="mt-1 inline-flex font-medium text-cyan-800 underline underline-offset-4"
                  data-contract-preparation-review-sheet-link={
                    submission.submissionId
                  }
                  href={`/admin/contract-preparation-reviews/${encodeURIComponent(
                    submission.submissionId,
                  )}/sheet?projectId=${encodeURIComponent(projectId)}`}
                >
                  查看合同准备核对单
                </Link>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
