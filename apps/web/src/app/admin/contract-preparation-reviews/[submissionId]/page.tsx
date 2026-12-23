import Link from "next/link";
import { redirect } from "next/navigation";

import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { loadContractPreparationReviews } from "@/modules/mvp/quote-draft-service";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

import { ContractPreparationReviewDecisionForm } from "../contract-preparation-review-decision-form";

export const dynamic = "force-dynamic";

const CATEGORY_LABELS = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
} as const;

export default async function ContractPreparationReviewDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ submissionId: string }>;
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { submissionId } = await params;
  const { projectId } = await searchParams;
  const returnPath =
    `/admin/contract-preparation-reviews/${encodeURIComponent(
      submissionId,
    )}` +
    (projectId
      ? `?projectId=${encodeURIComponent(projectId)}`
      : "");
  const session = await requirePageSession(returnPath);
  if (!projectId) {
    redirect("/admin/forbidden");
  }
  const actor = await loadActor(session.user.id);
  if (!canAccessProject(actor, projectId, PERMISSIONS.QUOTE_REVIEW)) {
    redirect("/admin/forbidden");
  }
  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <section className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-950">
        <h1 className="text-xl font-semibold">
          合同准备内部复核暂不可用
        </h1>
        <p className="mt-2 text-sm">
          复核命令尚未配置。系统不会回退到直接数据库读写。
        </p>
      </section>
    );
  }
  const submissions = await loadContractPreparationReviews({
    identity: {
      actorUserId: session.user.id,
      authSessionId: session.session.id,
      requestId: newSalesCommandRequestId(),
    },
    config,
  });
  const submission = submissions.find(
    (candidate) =>
      candidate.submissionId === submissionId &&
      candidate.projectId === projectId,
  );
  if (!submission) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-8">
        <h1 className="text-xl font-semibold">该合同准备复核提交不可查看</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          该提交可能不存在，或当前账号没有被授权查看该项目。
        </p>
        <Link
          className="admin-button-secondary mt-5 inline-flex"
          href="/admin/contract-preparation-reviews"
        >
          返回合同准备复核
        </Link>
      </section>
    );
  }

  const canDecide =
    submission.decision === null &&
    submission.contextState === "CURRENT" &&
    !submission.selfReview;
  const canApprove =
    canDecide && submission.checklistState === "MATCHED";
  const canReturn = canDecide;
  const decisionLabel =
    submission.decision === "APPROVED"
      ? "复核通过"
      : submission.decision === "RETURNED"
        ? "已退回"
        : "待内部复核";

  return (
    <div
      className="space-y-6"
      data-contract-preparation-review-detail
      data-review-self={submission.selfReview ? "true" : "false"}
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            className="text-sm text-cyan-800 underline underline-offset-4"
            href="/admin/contract-preparation-reviews"
          >
            ← 返回合同准备复核列表
          </Link>
          <p className="mt-5 text-sm font-medium text-cyan-800">
            DEMO_MOCK · 内部复核 · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">
            {submission.projectName} · 报价 v
            {submission.quotationVersion}
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            提交销售 {submission.submittedByName} ·{" "}
            {formatBusinessDateTimeLabel(submission.createdAt)}
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <StatusBadge
            label={decisionLabel}
            tone={
              submission.decision === "APPROVED"
                ? "success"
                : submission.decision === "RETURNED"
                  ? "danger"
                  : "warning"
            }
          />
          <Link
            className="admin-button-secondary inline-flex"
            data-contract-preparation-review-sheet-link={submissionId}
            href={`/admin/contract-preparation-reviews/${encodeURIComponent(
              submissionId,
            )}/sheet?projectId=${encodeURIComponent(submission.projectId)}`}
          >
            查看合同准备核对单
          </Link>
        </div>
      </header>

      {submission.contextState !== "CURRENT" ? (
        <p
          className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-700"
          data-contract-preparation-review-readonly
        >
          {submission.contextState === "CLOSED"
            ? "交接已关闭。原提交与决定保持只读，不再提供复核操作。"
            : "报价已换版或上下文已变化。原提交与决定保持只读，不再提供复核操作。"}
        </p>
      ) : null}

      {submission.selfReview ? (
        <p
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950"
          data-contract-preparation-review-self
        >
          当前账号是本次合同准备草稿的创建人或复核提交人，不能复核本次提交。
        </p>
      ) : null}

      {submission.checklistState === "CHANGED" ? (
        <p
          className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950"
          data-contract-preparation-review-checklist-changed
        >
          清单状态或内部说明在提交后已发生变化，本次提交不可通过。
          可填写原因退回，等待销售补充后重新提交。
        </p>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 text-sm">
        <h2 className="text-lg font-semibold">本次提交绑定</h2>
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">需求版本 ID</dt>
            <dd className="mt-1 break-all font-medium">
              {submission.requirementId}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">SelectionRun</dt>
            <dd className="mt-1 break-all font-medium">
              {submission.selectionRunId}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">报价发布 ID</dt>
            <dd className="mt-1 break-all font-medium">
              {submission.publicationId}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">报价版本 ID</dt>
            <dd className="mt-1 break-all font-medium">
              {submission.versionId}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">确认 ID</dt>
            <dd className="mt-1 break-all font-medium">
              {submission.confirmationId}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">
              提交时清单最新跟进记录
            </dt>
            <dd className="mt-1 space-y-1">
              {submission.checklistSnapshot.map((item) => (
                <p
                  className="break-all text-xs text-slate-600"
                  data-review-followup-id={item.latestFollowupId}
                  key={item.itemId}
                >
                  {item.sortOrder}. {item.latestFollowupId}
                </p>
              ))}
            </dd>
          </div>
        </dl>
      </section>

      <AdoptedConfigurationSummary
        configuration={submission.quoteSnapshot.selectedConfiguration}
        dataScope="REVIEW"
      />

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold">报价快照</h2>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
          {submission.quoteSnapshot.scope}
        </p>
        {submission.quoteSnapshot.customerFacingNote ? (
          <div className="mt-3 rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">
              随报价发布给客户的说明
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
              {submission.quoteSnapshot.customerFacingNote}
            </p>
          </div>
        ) : null}
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[30rem] text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-medium">费用分类</th>
                <th className="px-4 py-3 font-medium">说明</th>
                <th className="px-4 py-3 text-right font-medium">金额</th>
              </tr>
            </thead>
            <tbody>
              {submission.quoteSnapshot.lines.map((line) => (
                <tr
                  className="border-t border-slate-200"
                  key={line.category}
                >
                  <td className="px-4 py-3">
                    {CATEGORY_LABELS[line.category]}
                  </td>
                  <td className="px-4 py-3">{line.description}</td>
                  <td className="px-4 py-3 text-right">
                    {formatMinorAsYuan(line.amountMinor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="mt-4 grid gap-3 rounded-xl bg-cyan-50 p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-cyan-800">小计</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(
                submission.quoteSnapshot.subtotalAmountMinor,
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-cyan-800">税费</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(
                submission.quoteSnapshot.taxAmountMinor,
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-cyan-800">提交快照总额</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(
                submission.quoteSnapshot.totalAmountMinor,
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold">清单快照</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          以下为提交时的清单状态、内部说明与最新跟进记录绑定；仅内部可见。
        </p>
        <ol className="mt-4 space-y-3">
          {submission.checklistSnapshot.map((item) => (
            <li
              className="rounded-xl border border-slate-200 p-3"
              data-review-checklist-item={item.itemId}
              key={item.itemId}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm leading-6 text-slate-900">
                  <span className="font-medium">{item.sortOrder}.</span>{" "}
                  {item.label}
                </p>
                <div className="shrink-0">
                  <StatusBadge
                    label={
                      item.status === "VERIFIED" ? "已核对" : "待补"
                    }
                    tone={
                      item.status === "VERIFIED"
                        ? "success"
                        : "warning"
                    }
                  />
                </div>
              </div>
              {item.internalNote ? (
                <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-slate-50 p-2 text-sm leading-6 text-slate-700">
                  内部说明：{item.internalNote}
                </p>
              ) : (
                <p className="mt-2 text-xs text-slate-500">
                  未填写内部说明。
                </p>
              )}
              <p className="mt-2 break-all text-xs text-slate-500">
                跟进记录 {item.latestFollowupId} ·{" "}
                {item.updatedByName} ·{" "}
                {formatBusinessDateTimeLabel(item.updatedAt)}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {submission.decision ? (
        <section
          className="rounded-2xl border border-slate-200 bg-white p-6"
          data-contract-preparation-review-decision
        >
          <h2 className="text-lg font-semibold">复核决定（只读）</h2>
          <p className="mt-2 text-sm text-slate-700">
            决定：{decisionLabel} · 复核员{" "}
            {submission.reviewerName ?? "复核员"} ·{" "}
            {submission.decidedAt
              ? formatBusinessDateTimeLabel(submission.decidedAt)
              : ""}
          </p>
          {submission.decisionReason ? (
            <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-700">
              复核说明：{submission.decisionReason}
            </p>
          ) : (
            <p className="mt-2 text-sm text-slate-500">未填写复核说明。</p>
          )}
          <p className="mt-2 text-xs text-slate-500">
            原提交与决定保持不可变；退回后销售可补充并重新提交新的复核记录。
          </p>
        </section>
      ) : canDecide ? (
        <ContractPreparationReviewDecisionForm
          canApprove={canApprove}
          canReturn={canReturn}
          projectId={submission.projectId}
          submissionId={submission.submissionId}
        />
      ) : (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-sm leading-6 text-slate-700">
          当前提交不可复核：本次草稿由本人创建或提交，或报价/交接上下文已变为只读。
        </section>
      )}
    </div>
  );
}
