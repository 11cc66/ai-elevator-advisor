import Link from "next/link";
import { redirect } from "next/navigation";

import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { QuoteRevisionDiffSummary } from "@/components/quote-revision-diff-summary";
import { QuoteSelectionBasisPanel } from "@/components/quote-selection-basis-panel";
import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { loadPendingQuoteReviews } from "@/modules/mvp/quote-draft-service";
import { buildQuoteRevisionDiff } from "@/modules/mvp/quote-revision-diff";
import { listSelectionRuns } from "@/modules/mvp/store";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { buildQuoteSelectionBasis } from "@/modules/selection/quote-selection-basis";

import { QuoteReviewForm } from "../quote-review-form";

export const dynamic = "force-dynamic";

const CATEGORY_LABELS = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
} as const;

export default async function QuoteReviewDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ versionId: string }>;
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { versionId } = await params;
  const { projectId } = await searchParams;
  const returnPath = `/admin/quote-reviews/${encodeURIComponent(
    versionId,
  )}${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`;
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
        <h1 className="text-xl font-semibold">报价审核暂不可用</h1>
        <p className="mt-2 text-sm">
          报价审核命令尚未配置。系统不会回退到直接数据库读写。
        </p>
      </section>
    );
  }
  const pending = await loadPendingQuoteReviews({
    identity: {
      actorUserId: session.user.id,
      authSessionId: session.session.id,
      requestId: newSalesCommandRequestId(),
    },
    config,
  });
  const review = pending.find(
    (candidate) =>
      candidate.versionId === versionId &&
      candidate.projectId === projectId,
  );

  if (!review) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-8">
        <h1 className="text-xl font-semibold">该版本当前不可审核</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          版本可能已完成审核、上下文已失效，或由当前审核人创建。
          请返回待审核列表重新选择。
        </p>
        <Link
          className="admin-button-secondary mt-5 inline-flex"
          href="/admin/quote-reviews"
        >
          返回报价审核
        </Link>
      </section>
    );
  }

  const projectSelectionRuns = await listSelectionRuns(
    review.projectId,
  );
  const boundSelectionRun =
    projectSelectionRuns.find(
      (run) => run.id === review.selectionRunId,
    ) ?? null;
  const selectionBasis = buildQuoteSelectionBasis({
    run: boundSelectionRun,
    selectionRunId: review.selectionRunId,
    requirementId: review.requirementId,
    requirementVersion: review.requirementVersion,
  });
  const revisionDiff = buildQuoteRevisionDiff({
    revision: review.revision,
    sourceVersion: review.revisionSourceVersion,
    currentVersion: {
      id: review.versionId,
      version: review.version,
      scope: review.scope,
      totalAmountMinor: review.totalAmountMinor,
      selectedConfiguration: review.selectedConfiguration,
      lines: review.lines,
    },
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            className="text-sm text-cyan-800 underline underline-offset-4"
            href="/admin/quote-reviews"
          >
            ← 返回待审核列表
          </Link>
          <p className="mt-5 text-sm font-medium text-cyan-800">
            DEMO_MOCK · 内部审核 · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">
            {review.projectName} · 报价 v{review.version}
          </h1>
        </div>
        <StatusBadge label="待内部审核" tone="warning" />
      </header>

      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-6 text-sm md:grid-cols-2">
        <p>
          <span className="block text-xs text-slate-500">销售</span>
          <strong>{review.salesName}</strong>
        </p>
        <p>
          <span className="block text-xs text-slate-500">提交时间</span>
          <strong>{review.submittedAt.toLocaleString("zh-CN")}</strong>
        </p>
        <p>
          <span className="block text-xs text-slate-500">需求版本</span>
          <strong>v{review.requirementVersion}</strong>
        </p>
        <p>
          <span className="block text-xs text-slate-500">
            SelectionRun
          </span>
          <strong className="break-all">{review.selectionRunId}</strong>
        </p>
      </section>

      <QuoteSelectionBasisPanel basis={selectionBasis} />

      <AdoptedConfigurationSummary
        configuration={review.selectedConfiguration}
        dataScope="REVIEW"
      />

      <QuoteRevisionDiffSummary dataScope="REVIEW" diff={revisionDiff} />

      <section
        className="rounded-2xl border border-slate-200 bg-white p-6"
        data-quote-review-customer-facing-note
      >
        <h2 className="text-lg font-semibold">
          随报价发布给客户的说明
        </h2>
        {review.customerFacingNote ? (
          <p
            className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700"
            data-quote-review-customer-facing-note-value
          >
            {review.customerFacingNote}
          </p>
        ) : (
          <p className="mt-2 text-sm text-slate-500">
            本版未填写公开说明。
          </p>
        )}
        <p className="mt-2 text-xs leading-5 text-slate-500">
          按纯文本展示，仅在销售手动发布本版后向客户显示；不会自动引用客户调整说明、内部跟进备注或审核意见。
        </p>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold">报价范围</h2>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">
          {review.scope}
        </p>
        <div className="mt-5 overflow-hidden rounded-xl border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-medium">费用分类</th>
                <th className="px-4 py-3 font-medium">说明</th>
                <th className="px-4 py-3 text-right font-medium">金额</th>
              </tr>
            </thead>
            <tbody>
              {review.lines.map((line) => (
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
        <dl className="mt-5 grid gap-3 rounded-xl bg-cyan-50 p-4 text-sm md:grid-cols-3">
          <div>
            <dt className="text-xs text-cyan-800">小计</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(review.subtotalAmountMinor)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-cyan-800">税费</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(review.taxAmountMinor)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-cyan-800">服务端核算总额</dt>
            <dd className="mt-1 font-semibold">
              {formatMinorAsYuan(review.totalAmountMinor)}
            </dd>
          </div>
        </dl>
      </section>

      <QuoteReviewForm review={review} />
    </div>
  );
}
