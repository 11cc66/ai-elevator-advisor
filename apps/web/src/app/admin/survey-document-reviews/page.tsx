import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import {
  loadPendingSurveyDocumentReviews,
} from "@/modules/mvp/survey-document-review-service";

import { SurveyDocumentReviewForm } from "./survey-document-review-form";

export const dynamic = "force-dynamic";

export default async function SurveyDocumentReviewListPage() {
  const session = await requirePageSession("/admin/survey-document-reviews");
  const actor = await loadActor(session.user.id);
  if (!hasPermissionInAnyScope(actor, PERMISSIONS.SURVEY_REVIEW)) {
    redirect("/admin/forbidden");
  }
  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <section className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-950">
        <h1 className="text-xl font-semibold">勘察资料审核暂不可用</h1>
        <p className="mt-2 text-sm">
          勘察资料审核命令尚未配置，系统不会回退到直接数据库读写。
        </p>
      </section>
    );
  }
  const state = await loadPendingSurveyDocumentReviews({
    identity: {
      actorUserId: session.user.id,
      authSessionId: session.session.id,
      requestId: newSalesCommandRequestId(),
    },
    config,
  });
  if (state.state === "UNAVAILABLE") {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950">
        <h1 className="text-xl font-semibold">勘察资料审核暂不可用</h1>
        <p className="mt-2 text-sm">
          审核命令尚未安装或不适用于当前账号。其他后台功能仍可继续使用。
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-cyan-800">
            DEMO_MOCK · 资料完整性审核
          </p>
          <h1 className="mt-1 text-3xl font-semibold">勘察资料待审核</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            仅审核到场记录和送审时的待补清单快照是否齐全。审核结果不构成工程结论，
            也不代表正式报价审核通过。
          </p>
        </div>
        <StatusBadge
          label={`${state.pending.length} 个待审核版本`}
          tone={state.pending.length ? "warning" : "success"}
        />
      </header>
      {state.pending.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-slate-500">
          当前没有可审核的勘察资料送审版本。
        </p>
      ) : (
        <div className="space-y-5">
          {state.pending.map((review) => (
            <article
              className="rounded-2xl border border-slate-200 bg-white p-6"
              key={review.submissionId}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-semibold">
                    {review.projectName}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    送审 v{review.version} · 销售 {review.salesName} ·{" "}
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
                  <dt className="text-xs text-slate-500">需求版本</dt>
                  <dd>v{review.requirementVersion}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">SelectionRun</dt>
                  <dd className="break-all">{review.selectionRunId}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">快照摘要</dt>
                  <dd className="break-all font-mono text-xs">
                    {review.snapshotDigest}
                  </dd>
                </div>
              </dl>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-orange-200 p-4">
                  <p className="text-xs font-medium text-orange-900">
                    到场记录中的待补说明
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm">
                    {review.pendingMaterials || "无"}
                  </p>
                </div>
                <div className="rounded-xl border border-cyan-200 p-4">
                  <p className="text-xs font-medium text-cyan-900">下一步安排</p>
                  <p className="mt-2 whitespace-pre-wrap text-sm">
                    {review.nextStep}
                  </p>
                </div>
              </div>
              <div className="mt-4">
                <p className="text-sm font-semibold">送审清单快照</p>
                {review.checklistSnapshot.length === 0 ? (
                  <p className="mt-2 text-sm text-slate-500">
                    本次送审没有清单条目。
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {review.checklistSnapshot.map((item) => (
                      <li
                        className="flex flex-wrap justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm"
                        key={item.itemId}
                      >
                        <span>{item.label}</span>
                        <span className="text-xs text-emerald-800">
                          已收到 {item.receivedAt.toLocaleString("zh-CN")}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <SurveyDocumentReviewForm review={review} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
