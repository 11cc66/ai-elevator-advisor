import { quoteResponseLabels } from "@/modules/mvp/quote-response-labels";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { QuoteRevisionDiffSummary } from "@/components/quote-revision-diff-summary";
import { QuoteSelectionBasisPanel } from "@/components/quote-selection-basis-panel";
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
  buildQuoteRevisionDiff,
  buildQuoteVersionChanges,
} from "@/modules/mvp/quote-revision-diff";

const QUOTE_LINE_LABEL: Record<string, string> = {
  EQUIPMENT: "设备费",
  INSTALLATION: "安装费",
  CIVIL_SHAFT: "井道配合费",
  TAX: "税费",
};
import {
  loadCustomerPublishedQuoteState,
  loadSalesQuoteDraft,
  loadSalesQuoteConfirmationState,
  loadSalesQuoteResponseState,
} from "@/modules/mvp/quote-draft-service";
import { getRequirementById, listSelectionRuns } from "@/modules/mvp/store";
import { resolveSalesQuoteBoundBudget } from "@/modules/mvp/quote-bound-budget";
import { QuoteBoundBudgetSummary } from "@/components/quote-bound-budget-summary";
import {
  executeSalesCurrentHandoffReadCommand,
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { buildQuoteSelectionBasis } from "@/modules/selection/quote-selection-basis";

import {
  QuoteDraftForm,
  type QuoteConfigurationOption,
} from "./quote-draft-form";
import { ContractPreparationPanel } from "./contract-preparation-panel";
import { QuotePublishForm } from "./quote-publish-form";
import { QuoteRevisionCreateForm } from "./quote-revision-create-form";
import { FollowUpForm } from "../../follow-up-form";

export const dynamic = "force-dynamic";

export default async function QuoteDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ handoffId: string }>;
  searchParams: Promise<{
    projectId?: string;
    quoteConfirmationId?: string;
    quoteResponseId?: string;
  }>;
}) {
  const { handoffId } = await params;
  const { projectId, quoteConfirmationId, quoteResponseId } =
    await searchParams;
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
  const quoteConfirmationState =
    await loadSalesQuoteConfirmationState({
      identity: {
        ...identity,
        requestId: newSalesCommandRequestId(),
      },
      config,
    });
  const handoffConfirmations =
    quoteConfirmationState.state === "AVAILABLE"
      ? quoteConfirmationState.confirmations.filter(
          (confirmation) =>
            confirmation.handoffId === handoffId &&
            confirmation.projectId === projectId &&
            (!quoteConfirmationId ||
              confirmation.confirmationId === quoteConfirmationId),
        )
      : [];
  const closedHandoffReadOnly = handoffConfirmations.some(
    (confirmation) => confirmation.handoffStatus === "CLOSED",
  );
  if (closedHandoffReadOnly) {
    return (
      <div className="space-y-6">
        <header>
          <Link
            className="text-sm text-cyan-800 underline underline-offset-4"
            href="/admin/sales"
          >
            ← 返回销售工作台
          </Link>
          <p className="mt-5 text-sm font-medium text-cyan-800">
            DEMO_MOCK · 客户不可见
          </p>
          <h1 className="mt-1 text-3xl font-semibold">
            报价确认与合同准备（只读）
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            销售交接已关闭，报价编辑、修订、审核提交和发布入口已关闭。
            客户确认与已创建的合同准备草稿仅保留只读展示。
          </p>
        </header>
        <section
          className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950"
          data-closed-handoff-readonly
        >
          <h2 className="text-xl font-semibold">销售交接已关闭</h2>
          <p className="mt-2 text-sm leading-6">
            当前页面不再提供报价或合同准备草稿的创建入口；历史确认与已创建草稿保持不变，
            仍可只读查看。
          </p>
        </section>
        <ContractPreparationPanel
          confirmations={handoffConfirmations}
          handoffId={handoffId}
          projectId={projectId}
        />
      </div>
    );
  }
  const draft = await loadSalesQuoteDraft({
    identity,
    projectId,
    handoffId,
    config,
  });
  const current = draft?.currentVersion ?? null;
  const quoteBoundBudget = draft && draft.projectId === projectId && draft.handoffId === handoffId
    ? resolveSalesQuoteBoundBudget({
        projectId,
        requirementId: draft.requirementId,
        requirementVersion: draft.requirementVersion,
        requirement: await getRequirementById({ projectId, requirementId: draft.requirementId }),
      })
    : null;
  let selectionBasis: ReturnType<
    typeof buildQuoteSelectionBasis
  > | null = null;
  let boundSelectionRunId = draft?.selectionRunId ?? null;
  let boundRequirementId = draft?.requirementId ?? null;
  let boundRequirementVersion = draft?.requirementVersion ?? null;
  if (!draft) {
    const handoffContext =
      await executeSalesCurrentHandoffReadCommand({
        identity: {
          ...identity,
          requestId: newSalesCommandRequestId(),
        },
        projectId,
        handoffId,
        config,
      });
    if (
      handoffContext?.boundSelectionRunId &&
      handoffContext.boundRequirementId
    ) {
      boundSelectionRunId =
        handoffContext.boundSelectionRunId;
      boundRequirementId = handoffContext.boundRequirementId;
    }
  }
  if (boundSelectionRunId) {
    const projectSelectionRuns = await listSelectionRuns(projectId);
    const boundSelectionRun =
      projectSelectionRuns.find(
        (run) => run.id === boundSelectionRunId,
      ) ?? null;
    selectionBasis = buildQuoteSelectionBasis({
      run: boundSelectionRun,
      selectionRunId: boundSelectionRunId,
      requirementId: boundRequirementId,
      requirementVersion: boundRequirementVersion,
    });
  }
  const configurationOptions: QuoteConfigurationOption[] =
    (selectionBasis?.candidates ?? []).map((candidate) => ({
      key: candidate.key,
      productId: candidate.productId,
      brand: candidate.brand,
      modelCode: candidate.modelCode,
      configurationCodeLabel:
        candidate.configurationCodeLabel,
      specificationVersion: candidate.specificationVersion,
      specificationVersionLabel:
        candidate.specificationVersionLabel,
      priceScopeLabel: candidate.priceScopeLabel,
      groupLabel: candidate.groupLabel,
      selectable: candidate.selectable,
      unselectableReason: candidate.unselectableReason,
    }));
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
  const versionNumberById = new Map(
    (draft?.versions ?? []).map(
      (version) => [version.id, version.version] as const,
    ),
  );
  const selectedRevision =
    selectedQuoteResponse?.responseType === "ADJUSTMENT_REQUESTED"
      ? draft?.versions.find(
          (version) =>
            version.revision?.sourceResponseId ===
            selectedQuoteResponse.responseId,
        ) ?? null
      : null;
  const selectedResponseMatchesCurrentPublication = Boolean(
    selectedQuoteResponse &&
      publishedQuote &&
      selectedQuoteResponse.contextState === "CURRENT" &&
      selectedQuoteResponse.publicationId === publishedQuote.publicationId &&
      selectedQuoteResponse.version === publishedQuote.version,
  );
  const currentRevisionSourceVersion = current?.revision
    ? versionNumberById.get(current.revision.sourceVersionId) ?? null
    : null;
  const revisionDiff = current
    ? buildQuoteRevisionDiff({
        revision: current.revision,
        sourceVersion: current.revisionSourceVersion,
        currentVersion: {
          id: current.id,
          version: current.version,
          scope: current.scope,
          totalAmountMinor: current.totalAmountMinor,
          selectedConfiguration: current.selectedConfiguration,
          lines: current.lines,
        },
      })
    : { state: "NO_REVISION" as const };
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
  const allHandoffConfirmations =
    quoteConfirmationState.state === "AVAILABLE"
      ? quoteConfirmationState.confirmations.filter(
          (confirmation) =>
            confirmation.handoffId === handoffId &&
            confirmation.projectId === projectId,
        )
      : [];
  const currentConfirmedVersion =
    allHandoffConfirmations.find(
      (confirmation) => confirmation.contextState === "CURRENT",
    ) ??
    allHandoffConfirmations
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ??
    null;
  const publishedVersionMatchesCurrent =
    publishedQuote && current ? publishedQuote.version === current.version : false;
  const publishedVsCurrent =
    publishedQuote && current && !publishedVersionMatchesCurrent
      ? buildQuoteVersionChanges({
          sourceVersion: {
            version: publishedQuote.version,
            scope: publishedQuote.scope,
            totalAmountMinor: publishedQuote.totalAmountMinor,
            selectedConfiguration: publishedQuote.selectedConfiguration,
            lines: publishedQuote.lines,
          },
          currentVersion: {
            version: current.version,
            scope: current.scope,
            totalAmountMinor: current.totalAmountMinor,
            selectedConfiguration: current.selectedConfiguration,
            lines: current.lines,
          },
        })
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
          <div className="mt-3 flex flex-wrap gap-2">
            <Link className="admin-button-secondary inline-flex items-center" href="#quote-draft-form">
              前往报价草稿
            </Link>
            <Link className="admin-button-secondary inline-flex items-center" href="#quote-version-compare">
              查看版本对照
            </Link>
          </div>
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

      {current ? (
        <AdoptedConfigurationSummary
          configuration={current.selectedConfiguration}
          dataScope="SALES"
          emptyText="本版尚未指定配置（可选）；未指定时该报价仅作参考报价，不代表已选定方案或工程适配结论；在下方显式选择后保存新版本。"
        />
      ) : null}

      {current ? (
        <QuoteBoundBudgetSummary
          budget={quoteBoundBudget}
          totalAmountMinor={current.totalAmountMinor}
          currency={current.currency}
        />
      ) : null}

      <QuoteRevisionDiffSummary dataScope="SALES" diff={revisionDiff} />

      {selectionBasis ? (
        <QuoteSelectionBasisPanel basis={selectionBasis} />
      ) : null}

      <section
        className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-6"
        id="quote-draft-form"
      >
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
            {current?.revision ? (
              <p className="md:col-span-3">
                <span className="block text-xs text-slate-500">
                  修订依据
                </span>
                <strong>
                  已发布报价
                  {currentRevisionSourceVersion
                    ? ` v${currentRevisionSourceVersion}`
                    : ""}
                  {" · "}
                  客户调整回应{" "}
                </strong>
                <span className="break-all text-xs text-slate-600">
                  {current.revision.sourceResponseId}
                </span>
              </p>
            ) : null}
          </div>
        ) : null}
        <QuoteDraftForm
          configurationOptions={configurationOptions}
          draft={draft}
          handoffId={handoffId}
          key={draft?.currentVersion?.id ?? "new-quote"}
          projectId={projectId}
          publishedVersionId={current && currentPublication ? current.id : null}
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

      {handoffConfirmations.length > 0 ? (
        <ContractPreparationPanel
          confirmations={handoffConfirmations}
          handoffId={handoffId}
          projectId={projectId}
        />
      ) : quoteConfirmationId ? (
        <section
          className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950"
          id="contract-preparation"
        >
          <h2 className="text-xl font-semibold">
            未找到对应客户报价确认
          </h2>
          <p className="mt-2 text-sm leading-6">
            该确认不存在、不属于当前项目/交接，或确认读取命令暂不可用。
            请返回销售工作台刷新后重试。
          </p>
        </section>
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
                    : quoteResponseLabels[selectedQuoteResponse.responseType].pending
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
                  {quoteResponseLabels[selectedQuoteResponse.responseType].label}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  报价版本 v{selectedQuoteResponse.version} · 回应时间{" "}
                  {selectedQuoteResponse.createdAt.toLocaleString("zh-CN")}
                </p>
                {selectedQuoteResponse.responseType ===
                  "ADJUSTMENT_REQUESTED" &&
                selectedQuoteResponse.adjustmentNote ? (
                  <div
                    className="mt-3 rounded-lg border border-amber-200 bg-white p-3"
                    data-sales-response-adjustment-note
                  >
                    <p className="text-xs font-medium text-amber-900">
                      客户调整说明
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-900">
                      {selectedQuoteResponse.adjustmentNote}
                    </p>
                  </div>
                ) : null}
                {selectedQuoteResponse.contextState !== "CURRENT" ? (
                  <p className="mt-2 text-xs font-medium text-amber-900">
                    该回应属于旧报价版本，仅保留历史绑定，不能继续登记处理。
                  </p>
                ) : null}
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
                    : !selectedResponseMatchesCurrentPublication
                      ? "当前需求、选型或报价版本已经变化，旧回应不能继续登记处理结果。"
                      : null
                }
                handoffId={handoffId}
                projectId={projectId}
                quotePublicationId={
                  selectedQuoteResponse.publicationId
                }
                quoteResponseId={selectedQuoteResponse.responseId}
              />
              {selectedQuoteResponse.responseType ===
                "ADJUSTMENT_REQUESTED" &&
              selectedResponseMatchesCurrentPublication ? (
                selectedRevision ? (
                  <div
                    className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm"
                    data-quote-revision-existing
                  >
                    <p className="font-medium text-emerald-950">
                      已创建修订草稿 v{selectedRevision.version}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-emerald-900">
                      该草稿已绑定原报价 v
                      {selectedQuoteResponse.version} 与本次客户调整请求。
                      重复点击不会生成第二份草稿。
                    </p>
                    <Link
                      className="mt-2 inline-block text-cyan-800 underline underline-offset-4"
                      href="#quote-draft-form"
                    >
                      前往修订草稿
                    </Link>
                  </div>
                ) : (
                  <QuoteRevisionCreateForm
                    handoffId={handoffId}
                    projectId={projectId}
                    quotePublicationId={
                      selectedQuoteResponse.publicationId
                    }
                    quoteResponseId={
                      selectedQuoteResponse.responseId
                    }
                    sourceVersion={selectedQuoteResponse.version}
                  />
                )
              ) : null}
            </>
          ) : (
            <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              未找到当前负责人可处理的客户回应。请返回销售工作台刷新后重试。
            </p>
          )}
        </section>
      ) : null}

      <section
        className="scroll-mt-6 rounded-2xl border border-violet-200 bg-white p-4 sm:p-6"
        data-quote-version-compare
        id="quote-version-compare"
      >
        <h2 className="text-lg font-semibold">报价版本对照</h2>
        <p className="mt-1 text-sm text-slate-500">
          区分当前编辑版、当前已发布版（客户可见）与客户已确认版；历史版本可在下方「草稿版本历史」查看。
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 p-3 text-sm" data-quote-state="editing">
            <p className="text-xs font-medium text-slate-500">当前编辑版</p>
            {current ? (
              <>
                <p className="mt-1 font-medium">
                  v{current.version} ·{" "}
                  {getQuoteDraftStatusPresentation(current.status).label}
                </p>
                <p className="mt-1 text-slate-600">
                  {formatMinorAsYuan(current.totalAmountMinor)}
                </p>
                {publishedVersionMatchesCurrent ? (
                  <p className="mt-1 text-xs text-slate-500">
                    该版本即当前已发布给客户的版本。
                  </p>
                ) : null}
              </>
            ) : (
              <p className="mt-1 text-slate-500">尚无草稿版本。</p>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 text-sm" data-quote-state="published">
            <p className="text-xs font-medium text-slate-500">
              当前已发布版（客户可见）
            </p>
            {publishedQuote ? (
              <>
                <p className="mt-1 font-medium">v{publishedQuote.version}</p>
                <p className="mt-1 text-slate-600">
                  {formatMinorAsYuan(publishedQuote.totalAmountMinor)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  发布于 {publishedQuote.publishedAt.toLocaleString("zh-CN")}
                </p>
              </>
            ) : (
              <p className="mt-1 text-slate-500">尚未发布报价。</p>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 text-sm" data-quote-state="confirmed">
            <p className="text-xs font-medium text-slate-500">客户已确认版</p>
            {currentConfirmedVersion ? (
              <>
                <p className="mt-1 font-medium">
                  v{currentConfirmedVersion.version}
                  {currentConfirmedVersion.contextState === "CURRENT"
                    ? ""
                    : "（历史确认）"}
                </p>
                <p className="mt-1 text-slate-600">
                  {formatMinorAsYuan(currentConfirmedVersion.totalAmountMinor)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  确认于{" "}
                  {currentConfirmedVersion.createdAt.toLocaleString("zh-CN")}
                </p>
              </>
            ) : (
              <p className="mt-1 text-slate-500">客户尚未确认任何报价版本。</p>
            )}
          </div>
        </div>
        {publishedVsCurrent ? (
          <div
            className="mt-4 rounded-xl border border-violet-200 bg-violet-50 p-4 text-sm"
            data-quote-version-diff
          >
            <p className="font-medium text-violet-950">
              已发布版 v{publishedQuote?.version} → 当前编辑版 v
              {current?.version} 的差异
            </p>
            <p className="mt-1">
              报价范围：{publishedVsCurrent.scope.changed ? "已变化" : "未变化"}
            </p>
            {publishedVsCurrent.scope.changed ? (
              <p className="mt-1 text-xs leading-5 text-slate-600">
                已发布：{publishedVsCurrent.scope.source || "（空）"}
                <br />
                当前编辑：{publishedVsCurrent.scope.current || "（空）"}
              </p>
            ) : null}
            <ul className="mt-2 space-y-1">
              {publishedVsCurrent.lineChanges.map((change) => (
                <li key={change.category}>
                  {QUOTE_LINE_LABEL[change.category] ?? change.category}：
                  {change.source
                    ? formatMinorAsYuan(change.source.amountMinor)
                    : "无"}{" "}
                  →{" "}
                  {change.current
                    ? formatMinorAsYuan(change.current.amountMinor)
                    : "无"}
                  {change.amountDeltaMinor !== null &&
                  change.amountDeltaMinor !== 0
                    ? `（差额 ${change.amountDeltaMinor > 0 ? "+" : "-"}${formatMinorAsYuan(Math.abs(change.amountDeltaMinor))}）`
                    : "（无变化）"}
                </li>
              ))}
            </ul>
            <p className="mt-2 font-medium">
              总额：{formatMinorAsYuan(publishedVsCurrent.total.sourceAmountMinor)}{" "}
              → {formatMinorAsYuan(publishedVsCurrent.total.currentAmountMinor)}
              {publishedVsCurrent.total.changed
                ? `（差额 ${publishedVsCurrent.total.deltaMinor > 0 ? "+" : "-"}${formatMinorAsYuan(Math.abs(publishedVsCurrent.total.deltaMinor))}）`
                : "（无变化）"}
            </p>
          </div>
        ) : null}
      </section>      {draft?.versions.length ? (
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
                    {version.publication ? " · 已发布" : ""}
                    {publishedQuote && version.version === publishedQuote.version
                      ? " · 客户可见"
                      : ""}
                    {allHandoffConfirmations.some(
                      (confirmation) => confirmation.versionId === version.id,
                    )
                      ? " · 客户已确认"
                      : ""}
                    {version.id === current?.id ? " · 当前编辑" : " · 历史"}
                  </span>
                  {version.revision ? (
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      修订自报价
                      {versionNumberById.has(
                        version.revision.sourceVersionId,
                      )
                        ? ` v${versionNumberById.get(
                            version.revision.sourceVersionId,
                          )}`
                        : ""}
                      {" · "}客户调整回应{" "}
                      <span className="break-all">
                        {version.revision.sourceResponseId}
                      </span>
                    </p>
                  ) : null}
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

