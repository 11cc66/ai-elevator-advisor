import Link from "next/link";
import { redirect } from "next/navigation";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import {
  hasGlobalPermission,
  canAccessProject,
} from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  formatMinorAsYuan,
  getQuoteDraftStatusPresentation,
} from "@/modules/mvp/quote-draft-presentation";
import {
  loadCustomerPublishedQuoteState,
  loadSalesQuoteDraft,
  loadSalesQuoteResponseState,
} from "@/modules/mvp/quote-draft-service";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";

import { QuoteDraftForm } from "./quote-draft-form";
import { QuotePublishForm } from "./quote-publish-form";
import { FollowUpForm } from "../../follow-up-form";

export const dynamic = "force-dynamic";

export default async function QuoteDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ handoffId: string }>;
  searchParams: Promise<{
    projectId?: string;
    quoteResponseId?: string;
  }>;
}) {
  const { handoffId } = await params;
  const { projectId, quoteResponseId } = await searchParams;
  const session = await requirePageSession(
    `/admin/sales/${encodeURIComponent(handoffId)}/quote`,
  );
  const actor = await loadActor(session.user.id);
  if (
    !projectId ||
    (!hasGlobalPermission(actor, PERMISSIONS.SALES_MANAGE) &&
      !canAccessProject(actor, projectId, PERMISSIONS.SALES_MANAGE))
  ) {
    redirect("/admin/forbidden");
  }

  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <section className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-950">
        <h1 className="text-xl font-semibold">报价草稿暂不可用</h1>
        <p className="mt-2 text-sm">
          销售命令签名配置缺失。系统不会回退到直接数据库写入。
        </p>
      </section>
    );
  }

  const identity = {
    actorUserId: session.user.id,
    authSessionId: session.session.id,
    requestId: newSalesCommandRequestId(),
  };
  const draft = await loadSalesQuoteDraft({
    identity,
    projectId,
    handoffId,
    config,
  });
  const current = draft?.currentVersion ?? null;
  const publicationState = await loadCustomerPublishedQuoteState({
    identity: {
      ...identity,
      requestId: newSalesCommandRequestId(),
    },
    projectId,
    config,
  });
  const quoteResponseState = await loadSalesQuoteResponseState({
    identity: {
      ...identity,
      requestId: newSalesCommandRequestId(),
    },
    config,
  });
  const selectedQuoteResponse = quoteResponseId
    ? quoteResponseState.responses.find(
        (response) =>
          response.responseId === quoteResponseId &&
          response.handoffId === handoffId &&
          response.projectId === projectId,
      ) ?? null
    : null;
  const publishedQuote =
    publicationState.state === "PUBLISHED"
      ? publicationState.quote
      : null;
  const currentPublication =
    current &&
    publishedQuote &&
    publishedQuote.version === current.version
      ? {
          id: publishedQuote.publicationId,
          publishedAt: publishedQuote.publishedAt,
          validUntil: publishedQuote.validUntil,
        }
      : null;
  const statusPresentation = current
    ? getQuoteDraftStatusPresentation(current.status)
    : null;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            className="text-sm text-cyan-800 underline underline-offset-4"
            href="/admin/sales"
          >
            ← 返回销售工作台
          </Link>
          <p className="mt-5 text-sm font-medium text-cyan-800">
            DEMO_MOCK · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">报价草稿</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            本页面仅用于演示销售内部报价草稿。金额由服务端按分类重新核算，
            不构成正式报价、审核结论或采购依据。
          </p>
        </div>
        {statusPresentation ? (
          <StatusBadge
            label={statusPresentation.label}
            tone={statusPresentation.tone}
          />
        ) : (
          <StatusBadge label="尚未创建" tone="neutral" />
        )}
      </header>

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        {draft?.currentVersion ? (
          <div className="mb-5 grid gap-4 rounded-xl bg-slate-50 p-4 text-sm md:grid-cols-3">
            <p>
              <span className="block text-xs text-slate-500">项目</span>
              <strong>{draft.projectName}</strong>
            </p>
            <p>
              <span className="block text-xs text-slate-500">
                绑定需求版本
              </span>
              <strong>v{draft.requirementVersion}</strong>
            </p>
            <p>
              <span className="block text-xs text-slate-500">
                绑定选型运行
              </span>
              <strong className="break-all">{draft.selectionRunId}</strong>
            </p>
          </div>
        ) : null}
        <QuoteDraftForm
          draft={draft}
          handoffId={handoffId}
          projectId={projectId}
        />
      </section>

      {current?.status === "INTERNAL_REVIEW_APPROVED" ? (
        <QuotePublishForm
          commandAvailable={publicationState.state !== "UNAVAILABLE"}
          handoffId={handoffId}
          projectId={projectId}
          publication={currentPublication}
          versionId={current.id}
        />
      ) : null}

      {quoteResponseId ? (
        <section
          className="rounded-2xl border border-cyan-200 bg-white p-6"
          id="customer-quote-response"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-cyan-800">
                客户报价回应
              </p>
              <h2 className="mt-1 text-xl font-semibold">
                处理客户选择
              </h2>
            </div>
            {selectedQuoteResponse ? (
              <StatusBadge
                label={
                  selectedQuoteResponse.handlingState === "HANDLED"
                    ? "已处理"
                    : selectedQuoteResponse.responseType ===
                        "CONTACT_REQUESTED"
                      ? "待联系"
                      : "待处理"
                }
                tone={
                  selectedQuoteResponse.handlingState === "HANDLED"
                    ? "success"
                    : "warning"
                }
              />
            ) : null}
          </div>
          {selectedQuoteResponse ? (
            <>
              <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm">
                <p className="font-medium">
                  客户原回应：
                  {selectedQuoteResponse.responseType === "INTERESTED"
                    ? "有意向"
                    : "请销售联系"}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  报价版本 v{selectedQuoteResponse.version} · 回应时间{" "}
                  {selectedQuoteResponse.createdAt.toLocaleString("zh-CN")}
                </p>
                {selectedQuoteResponse.handledAt ? (
                  <p className="mt-2 text-xs text-emerald-800">
                    已于{" "}
                    {selectedQuoteResponse.handledAt.toLocaleString("zh-CN")}{" "}
                    登记处理结果。客户仅看到公开处理状态，内部备注不会公开。
                  </p>
                ) : null}
              </div>
              <FollowUpForm
                disabledReason={
                  selectedQuoteResponse.handlingState === "HANDLED"
                    ? "该客户回应已经处理，原跟进记录和回应内容保持只读。"
                    : selectedQuoteResponse.contextState !== "CURRENT"
                      ? "当前需求或选型已经变化，旧回应不能继续登记联系结果。"
                      : null
                }
                handoffId={handoffId}
                projectId={projectId}
                quotePublicationId={
                  selectedQuoteResponse.publicationId
                }
                quoteResponseId={selectedQuoteResponse.responseId}
              />
            </>
          ) : (
            <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              未找到当前负责人可处理的客户回应。请返回销售工作台刷新后重试。
            </p>
          )}
        </section>
      ) : null}

      {draft?.versions.length ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold">草稿版本历史</h2>
          <p className="mt-1 text-sm text-slate-500">
            时间仅用于展示和排序；同一需求与选型上下文通过稳定 ID 绑定。
          </p>
          <ol className="mt-4 space-y-2">
            {draft.versions.map((version) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-4 py-3 text-sm"
                key={version.id}
              >
                <div>
                  <span>
                    v{version.version} ·{" "}
                    {getQuoteDraftStatusPresentation(version.status).label}
                    {version.id === current?.id ? " · 当前" : " · 历史"}
                  </span>
                  {version.review ? (
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      审核人：{version.review.reviewerName} ·{" "}
                      {version.review.createdAt.toLocaleString("zh-CN")}
                      {version.review.reason
                        ? ` · 原因：${version.review.reason}`
                        : ""}
                    </p>
                  ) : null}
                </div>
                <span className="text-slate-600">
                  {formatMinorAsYuan(version.totalAmountMinor)} · 创建于{" "}
                  {version.createdAt.toLocaleString("zh-CN")}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

