import type {
  SalesInitialScreeningSummary,
  SalesScreeningBudgetSummary,
  SalesScreeningCandidateSummary,
  SalesScreeningExcludedCandidateSummary,
  SalesScreeningGroup,
  SalesScreeningSiteCheckSummary,
  SalesScreeningSiteStatus,
} from "@/modules/selection/sales-screening-summary";
import type { SalesScreeningSuggestion } from "@/modules/selection/sales-screening-suggestions";
import { getSelectionStatusPresentation } from "@/modules/workbench/presentation";

import { ScreeningSuggestionAction } from "./screening-suggestion-action";
import { StatusBadge } from "./status-badge";

type BadgeTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger";

export type SalesScreeningSuggestionActionState =
  | {
      mode: "EDITABLE";
      attendanceId: string;
      note: string;
    }
  | {
      mode: "READ_ONLY";
      note: string;
    };

const CANDIDATE_GROUP_TONES: Record<
  SalesScreeningGroup,
  BadgeTone
> = {
  PRIMARY: "success",
  ALTERNATIVE: "info",
  IMPROVEMENT: "warning",
  OVER_BUDGET: "warning",
  UNMET: "danger",
  UNKNOWN_SPEC: "warning",
  BUDGET_UNKNOWN: "neutral",
};

const SITE_STATUS_TONES: Record<
  SalesScreeningSiteStatus,
  BadgeTone
> = {
  MISSING_MEASUREMENT: "warning",
  CANDIDATE_DATA_MISSING: "warning",
  NO_CLEAR_CONFLICT: "info",
  CONFLICT: "danger",
  UNKNOWN: "warning",
};

const DEMO_LABEL = "演示数据";

function formatMoney(
  value: number | undefined,
  currency = "CNY",
): string {
  if (value === undefined) {
    return "待确认";
  }
  const normalized = currency.trim().toUpperCase();
  return normalized === "" || normalized === "CNY"
    ? `¥${value.toLocaleString("zh-CN")}`
    : `${currency.trim()} ${value.toLocaleString("zh-CN")}`;
}

function dataClassificationLabel(value: string | null): string | null {
  if (!value) {
    return null;
  }
  return value === "DEMO_MOCK" ? DEMO_LABEL : "正式数据";
}

function BudgetLine({
  budget,
}: {
  budget: SalesScreeningBudgetSummary;
}) {
  const rawPrice =
    budget.totalAmount !== undefined &&
    (budget.status === "UNKNOWN" ||
      budget.status === "NOT_APPLICABLE")
      ? `原始整项报价（仅留档）：${formatMoney(
          budget.totalAmount,
          budget.currency,
        )}`
      : null;
  return (
    <div
      className="mt-2 rounded-md bg-white/80 px-3 py-2 text-xs leading-5 text-slate-700"
      data-screening-budget-status={budget.status}
    >
      <p className="font-medium">预算对照：{budget.label}</p>
      {rawPrice ? (
        <p className="mt-1 text-slate-500">{rawPrice}</p>
      ) : null}
    </div>
  );
}

function CandidateCard({
  candidate,
}: {
  candidate: SalesScreeningCandidateSummary;
}) {
  const classification = dataClassificationLabel(
    candidate.dataClassification,
  );
  return (
    <article
      className="rounded-lg border border-slate-200 bg-white p-3"
      data-screening-candidate={candidate.productId}
      data-screening-candidate-group={candidate.group}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-slate-900">
            {candidate.productLabel}
          </p>
          {candidate.productName ? (
            <p className="mt-1 break-words text-xs text-slate-500">
              {candidate.productName}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusBadge
            label={candidate.groupLabel}
            tone={CANDIDATE_GROUP_TONES[candidate.group]}
          />
          {classification ? (
            <StatusBadge label={classification} tone="neutral" />
          ) : null}
        </div>
      </div>
      <BudgetLine budget={candidate.budget} />
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-5 text-slate-600">
        {candidate.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </article>
  );
}

function ExcludedCandidateCard({
  candidate,
}: {
  candidate: SalesScreeningExcludedCandidateSummary;
}) {
  const classification = dataClassificationLabel(
    candidate.dataClassification,
  );
  return (
    <article
      className="rounded-lg border border-rose-200 bg-white p-3"
      data-screening-excluded-candidate={candidate.productId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-rose-950">
            {candidate.productLabel}
          </p>
          {candidate.productName ? (
            <p className="mt-1 break-words text-xs text-rose-900/70">
              {candidate.productName}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusBadge label="尺寸冲突，已排除" tone="danger" />
          {classification ? (
            <StatusBadge label={classification} tone="neutral" />
          ) : null}
        </div>
      </div>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-5 text-rose-900">
        {candidate.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </article>
  );
}

function SiteCheckCard({
  check,
}: {
  check: SalesScreeningSiteCheckSummary;
}) {
  const measuredOrRecorded =
    check.measuredMm !== undefined
      ? `现场记录 ${check.measuredMm} mm`
      : check.recordedValueMm !== undefined
        ? `需求记录 ${check.recordedValueMm} mm${
            check.recordedSource
              ? `（${check.recordedSource}）`
              : ""
          }`
        : null;
  const candidateRequirement =
    check.candidateRequirementValues.length > 0
      ? `候选要求 ${check.candidateRequirementValues.join(" / ")} mm`
      : null;
  return (
    <li
      className="rounded-lg border border-slate-200 bg-white p-3"
      data-screening-site-check={check.key}
      data-screening-site-status={check.status}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-800">
          {check.label}
        </p>
        <StatusBadge
          label={check.statusLabel}
          tone={SITE_STATUS_TONES[check.status]}
        />
      </div>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        {check.message}
      </p>
      {measuredOrRecorded || candidateRequirement ? (
        <p className="mt-1 text-xs leading-5 text-slate-500">
          {[measuredOrRecorded, candidateRequirement]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </li>
  );
}

export function SalesInitialScreeningSummaryPanel({
  projectId,
  handoffId,
  summary,
  suggestions,
  suggestionAction,
}: {
  projectId: string;
  handoffId: string;
  summary: SalesInitialScreeningSummary;
  suggestions: SalesScreeningSuggestion[];
  suggestionAction: SalesScreeningSuggestionActionState;
}) {
  const selectionStatus =
    summary.selectionStatus !== null
      ? getSelectionStatusPresentation(summary.selectionStatus)
      : null;
  const comparableCandidates = summary.candidates.filter(
    (candidate) => candidate.comparable,
  );
  const notComparableCandidates = summary.candidates.filter(
    (candidate) => !candidate.comparable,
  );

  return (
    <section
      className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
      data-screening-requirement-id={summary.requirementId ?? undefined}
      data-screening-selection-run-id={
        summary.selectionRunId ?? undefined
      }
      data-sales-screening-summary={summary.availability}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-cyan-950">初筛快照摘要</p>
          <p className="mt-1 text-xs leading-5 text-cyan-900">
            {summary.notes[0]}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {summary.requirementVersion !== null ? (
            <StatusBadge
              label={`交接需求 v${summary.requirementVersion}`}
              tone="info"
            />
          ) : null}
          {summary.rulesVersion ? (
            <StatusBadge
              label={`规则 v${summary.rulesVersion}`}
              tone="neutral"
            />
          ) : null}
          {selectionStatus ? (
            <StatusBadge
              label={selectionStatus.label}
              tone={selectionStatus.tone}
            />
          ) : null}
        </div>
      </div>

      {summary.availability === "UNAVAILABLE" ? (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
          {summary.unavailableReason ??
            "交接绑定的初筛快照不可用。"}{" "}
          不会回退到最新需求或最新产品库重算历史结果。
        </p>
      ) : (
        <>
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
            <div className="rounded-lg bg-white p-3">
              <dt className="text-xs text-slate-500">实际停靠站数</dt>
              <dd
                className="mt-1 font-semibold text-slate-900"
                data-screening-stop-count={summary.stopCount ?? ""}
              >
                {summary.stopCount !== null
                  ? `${summary.stopCount} 站`
                  : "待确认"}
              </dd>
            </div>
            <div className="rounded-lg bg-white p-3">
              <dt className="text-xs text-slate-500">
                客户参考预算上限
              </dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {formatMoney(
                  summary.referenceBudgetMax ?? undefined,
                )}
              </dd>
            </div>
            <div className="rounded-lg bg-white p-3">
              <dt className="text-xs text-slate-500">
                轮椅通行需求
              </dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {summary.wheelchairAccessRequired === true
                  ? "需要"
                  : summary.wheelchairAccessRequired === false
                    ? "未要求"
                    : "待确认"}
              </dd>
            </div>
          </dl>

          <div className="mt-4">
            <p className="text-sm font-semibold text-slate-900">
              现场待核实尺寸
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              以下是初筛快照中的待核实状态，不是现场测量结果或工程适配结论。
            </p>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {summary.siteChecks.map((check) => (
                <SiteCheckCard check={check} key={check.key} />
              ))}
            </ul>
          </div>

          <details className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-white p-3">
            <summary className="cursor-pointer text-sm font-semibold text-slate-900">
              候选初筛依据（{summary.candidates.length + summary.excludedCandidates.length} 项）
            </summary>
            <p className="text-xs leading-5 text-slate-600">
              理由、预算差额和排除项均来自交接绑定的选型快照；不按当前产品库重算。
            </p>
            {comparableCandidates.length > 0 ? (
              <div
                className="space-y-2"
                data-screening-candidate-group="COMPARABLE"
              >
                <p className="text-xs font-semibold text-slate-700">
                  可比较候选
                </p>
                {comparableCandidates.map((candidate) => (
                  <CandidateCard
                    candidate={candidate}
                    key={`comparable-${candidate.group}-${candidate.productId}`}
                  />
                ))}
              </div>
            ) : null}
            {notComparableCandidates.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700">
                  未进入比较的候选
                </p>
                {notComparableCandidates.map((candidate) => (
                  <CandidateCard
                    candidate={candidate}
                    key={`not-comparable-${candidate.group}-${candidate.productId}`}
                  />
                ))}
              </div>
            ) : null}
            {summary.excludedCandidates.length > 0 ? (
              <div
                className="space-y-2"
                data-screening-candidate-group="EXCLUDED"
              >
                <p className="text-xs font-semibold text-rose-900">
                  因现场尺寸冲突排除
                </p>
                {summary.excludedCandidates.map((candidate) => (
                  <ExcludedCandidateCard
                    candidate={candidate}
                    key={`excluded-${candidate.productId}`}
                  />
                ))}
              </div>
            ) : null}
            {summary.candidates.length === 0 &&
            summary.excludedCandidates.length === 0 ? (
              <p className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-600">
                该绑定选型快照未记录候选结果。
              </p>
            ) : null}
          </details>
        </>
      )}

      {summary.availability === "AVAILABLE" ? (
        <div
          className="mt-4 rounded-lg border border-cyan-200 bg-white p-3"
          data-screening-suggestion-mode={suggestionAction.mode}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-cyan-950">
                首次勘察核对建议（可选）
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                建议不会自动算作已收件、已测量或已通过审核；加入清单后初始状态为“待补”。
              </p>
            </div>
            <StatusBadge
              label={
                suggestionAction.mode === "EDITABLE"
                  ? "可加入待补清单"
                  : "仅供查看"
              }
              tone={
                suggestionAction.mode === "EDITABLE"
                  ? "info"
                  : "neutral"
              }
            />
          </div>
          <p className="mt-2 text-xs leading-5 text-slate-600">
            {suggestionAction.note}
          </p>
          {suggestions.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {suggestions.map((suggestion) => (
                <li
                  className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
                  data-screening-suggestion={suggestion.id}
                  key={suggestion.id}
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-slate-900">
                      {suggestion.label}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">
                      {suggestion.rationale}
                    </p>
                  </div>
                  {suggestionAction.mode === "EDITABLE" ? (
                    <ScreeningSuggestionAction
                      attendanceId={suggestionAction.attendanceId}
                      handoffId={handoffId}
                      label={suggestion.label}
                      projectId={projectId}
                      suggestionId={suggestion.id}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
              当前没有需要新增的勘察建议。
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
