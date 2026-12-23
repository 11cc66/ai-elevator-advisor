import Link from "next/link";
import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { loadContractPreparationReviews } from "@/modules/mvp/quote-draft-service";
import type { ContractPreparationReviewSubmission } from "@/modules/mvp/sales-command-claim";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

export const dynamic = "force-dynamic";

function contextBadge(
  submission: ContractPreparationReviewSubmission,
): { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" } {
  if (submission.contextState === "CLOSED") {
    return { label: "交接已关闭", tone: "neutral" };
  }
  if (submission.contextState === "HISTORICAL") {
    return { label: "历史只读", tone: "neutral" };
  }
  if (submission.decision === "APPROVED") {
    return { label: "复核通过", tone: "success" };
  }
  if (submission.decision === "RETURNED") {
    return { label: "已退回", tone: "danger" };
  }
  if (submission.selfReview) {
    return {
      label: "本人创建或提交，不可复核",
      tone: "warning",
    };
  }
  if (submission.checklistState === "CHANGED") {
    return { label: "清单已变化，不可通过", tone: "warning" };
  }
  return { label: "待内部复核", tone: "warning" };
}

function SubmissionCard({
  submission,
}: {
  submission: ContractPreparationReviewSubmission;
}) {
  const badge = contextBadge(submission);
  const actionable =
    submission.decision === null &&
    submission.contextState === "CURRENT" &&
    !submission.selfReview;
  return (
    <article
      className="rounded-2xl border border-slate-200 bg-white p-6"
      data-contract-preparation-review-card={submission.submissionId}
      data-review-card-decision={submission.decision ?? "PENDING"}
      data-review-card-checklist-state={submission.checklistState}
      data-review-card-context-state={submission.contextState}
      data-review-card-self={submission.selfReview ? "true" : "false"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">
            {submission.projectName}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            报价 v{submission.quotationVersion} · 提交销售{" "}
            {submission.submittedByName} ·{" "}
            {formatBusinessDateTimeLabel(submission.createdAt)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-sm text-slate-500">提交的报价快照总额</p>
          <p className="mt-1 text-xl font-semibold">
            {formatMinorAsYuan(
              submission.quoteSnapshot.totalAmountMinor,
            )}
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <StatusBadge label={badge.label} tone={badge.tone} />
        <span className="rounded-full bg-slate-100 px-2.5 py-1">
          清单 {submission.checklistSnapshot.length} 项
        </span>
        {submission.decision === "APPROVED" &&
        submission.checklistState === "CHANGED" ? (
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-900">
            通过后清单已变化
          </span>
        ) : null}
      </div>
      {submission.decisionReason ? (
        <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-700">
          复核说明：{submission.decisionReason}
        </p>
      ) : null}
      <p className="mt-3 line-clamp-2 text-sm leading-6 text-slate-700">
        {submission.quoteSnapshot.scope}
      </p>
      <Link
        className="admin-button mt-5 inline-flex"
        href={`/admin/contract-preparation-reviews/${encodeURIComponent(
          submission.submissionId,
        )}?projectId=${encodeURIComponent(submission.projectId)}`}
      >
        {actionable ? "查看快照并复核" : "查看快照（只读）"}
      </Link>
    </article>
  );
}

export default async function ContractPreparationReviewListPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const { result } = await searchParams;
  const session = await requirePageSession(
    "/admin/contract-preparation-reviews",
  );
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.QUOTE_REVIEW)) {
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
  const pending = submissions.filter(
    (submission) =>
      submission.decision === null &&
      submission.contextState === "CURRENT" &&
      !submission.selfReview,
  );
  const history = submissions.filter(
    (submission) =>
      submission.decision !== null ||
      submission.contextState !== "CURRENT" ||
      submission.selfReview,
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-cyan-800">
            DEMO_MOCK · 内部工作台 · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">
            合同准备内部复核
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            复核员查看负责销售提交的报价与清单快照。复核通过不生成正式合同、
            不签约、不触发支付；原提交与决定永久保留。
          </p>
        </div>
        <StatusBadge
          label={`${pending.length} 个待复核提交`}
          tone={pending.length ? "warning" : "success"}
        />
      </header>

      {result === "approved" || result === "returned" ? (
        <p
          className={`rounded-xl border p-4 text-sm ${
            result === "approved"
              ? "border-emerald-200 bg-emerald-50 text-emerald-950"
              : "border-amber-200 bg-amber-50 text-amber-950"
          }`}
          data-contract-preparation-review-result={result}
        >
          {result === "approved"
            ? "合同准备内部复核已通过，决定已保留在内部记录中。"
            : "合同准备内部复核已退回销售，原因已保留在内部记录中。"}
        </p>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">待处理提交</h2>
        {pending.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-slate-500">
            当前没有可处理的合同准备复核提交。负责销售不能复核自己的提交。
          </p>
        ) : (
          pending.map((submission) => (
            <SubmissionCard
              key={submission.submissionId}
              submission={submission}
            />
          ))
        )}
      </section>

      {history.length > 0 ? (
        <section
          className="space-y-4"
          data-contract-preparation-review-history
        >
          <h2 className="text-lg font-semibold">历史与只读记录</h2>
          {history.map((submission) => (
            <SubmissionCard
              key={submission.submissionId}
              submission={submission}
            />
          ))}
        </section>
      ) : null}
    </div>
  );
}
