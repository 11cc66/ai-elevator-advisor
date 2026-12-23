import Link from "next/link";
import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { loadPendingQuoteReviews } from "@/modules/mvp/quote-draft-service";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";

export const dynamic = "force-dynamic";

export default async function QuoteReviewListPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const { result } = await searchParams;
  const session = await requirePageSession("/admin/quote-reviews");
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.QUOTE_REVIEW)) {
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

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-cyan-800">
            DEMO_MOCK · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">报价内部审核</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            仅展示当前已确认需求、有效 SelectionRun 和当前销售交接下提交的报价版本。
            审核通过不会自动向客户发布正式报价。
          </p>
        </div>
        <StatusBadge
          label={`${pending.length} 个待审核版本`}
          tone={pending.length ? "warning" : "success"}
        />
      </header>

      {result === "approved" || result === "rejected" ? (
        <p
          className={`rounded-xl border p-4 text-sm ${
            result === "approved"
              ? "border-emerald-200 bg-emerald-50 text-emerald-950"
              : "border-amber-200 bg-amber-50 text-amber-950"
          }`}
        >
          {result === "approved"
            ? "报价版本已通过内部审核并锁定。"
            : "报价版本已退回销售，退回原因已保留在审核历史中。"}
        </p>
      ) : null}

      {pending.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-slate-500">
          当前没有可审核的报价版本。审核人不能审核自己创建的报价。
        </p>
      ) : (
        <div className="space-y-4">
          {pending.map((review) => (
            <article
              className="rounded-2xl border border-slate-200 bg-white p-6"
              key={review.versionId}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">
                    {review.projectName}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    报价 v{review.version} · 销售 {review.salesName} ·
                    提交于 {review.submittedAt.toLocaleString("zh-CN")}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm text-slate-500">服务端核算总额</p>
                  <p className="mt-1 text-xl font-semibold">
                    {formatMinorAsYuan(review.totalAmountMinor)}
                  </p>
                </div>
              </div>
              <p className="mt-4 line-clamp-3 text-sm leading-6 text-slate-700">
                {review.scope}
              </p>
              <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-500">
                <span className="rounded-full bg-slate-100 px-2.5 py-1">
                  需求 v{review.requirementVersion}
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1">
                  SelectionRun {review.selectionRunId}
                </span>
                <span className="rounded-full bg-cyan-50 px-2.5 py-1 text-cyan-900">
                  未向客户发布
                </span>
              </div>
              <Link
                className="admin-button mt-5 inline-flex"
                href={`/admin/quote-reviews/${encodeURIComponent(
                  review.versionId,
                )}?projectId=${encodeURIComponent(review.projectId)}`}
              >
                查看并发起审核
              </Link>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
