import type {
  PriceScope,
  SelectionCandidate,
  SelectionExcludedCandidate,
  SiteVerificationItem,
} from "../../../../packages/selection-engine/src/index";
import {
  getBudgetAssessmentPresentation,
  getDataClassificationPresentation,
  getRecommendationTypePresentation,
} from "@/modules/workbench/presentation";

import { StatusBadge } from "./status-badge";

function formatMoney(
  value: number | undefined,
  currency = "CNY",
): string {
  if (value === undefined) {
    return "待核实";
  }
  const normalized = currency.trim().toUpperCase();
  return normalized === "CNY"
    ? `¥${value.toLocaleString("zh-CN")}`
    : `${currency} ${value.toLocaleString("zh-CN")}`;
}

const PRICE_SCOPE_LABELS: Record<PriceScope, string> = {
  EQUIPMENT_ONLY: "仅设备价（未包含安装费和整项费用）",
  INSTALLATION_ONLY: "仅安装费（不含设备与整项费用）",
  WHOLE_ITEM: "整项价格（设备、安装及已声明范围）",
  UNKNOWN: "价格口径或范围不明",
  HISTORICAL_PROJECT_EQUIPMENT_ONLY:
    "历史项目设备价（不参与当前预算对照）",
  HISTORICAL_PROJECT_INSTALLATION_ONLY:
    "历史项目安装费（不参与当前预算对照）",
  HISTORICAL_PROJECT_WHOLE_ITEM:
    "历史项目整项价（不参与当前预算对照）",
  HISTORICAL_PROJECT_UNKNOWN:
    "历史项目价格口径待核实（不参与当前预算对照）",
};

function getPriceScopeLabel(scope: PriceScope | undefined): string {
  return PRICE_SCOPE_LABELS[scope ?? "UNKNOWN"];
}

function getSiteStatusPresentation(
  item: SiteVerificationItem,
): { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" } {
  if (item.status === "MISSING_MEASUREMENT") {
    return {
      label: "可比较，待现场测量",
      tone: "neutral",
    };
  }
  if (item.status === "CANDIDATE_DATA_MISSING") {
    return {
      label: "候选尺寸待核实",
      tone: "warning",
    };
  }
  if (item.status === "CONFLICT") {
    return {
      label: "尺寸冲突",
      tone: "danger",
    };
  }
  return {
    label: "初筛未见明显冲突",
    tone: "info",
  };
}

function BudgetSummary({
  candidate,
}: {
  candidate: SelectionCandidate;
}) {
  const comparison = candidate.budgetComparison;
  const assessment = getBudgetAssessmentPresentation(
    candidate.budgetAssessment,
  );
  const totalPriceStatus =
    comparison?.totalPriceStatus ?? "UNKNOWN";
  const priceEvidenceConflict =
    comparison?.priceEvidenceConflict === true;
  const suppressBudgetVerdict =
    candidate.recommendationType === "UNMET_REQUIREMENT" ||
    candidate.recommendationType === "UNKNOWN_REQUIREMENT";
  const suppressedVerdictLabel =
    candidate.recommendationType === "UNMET_REQUIREMENT"
      ? "不满足需求"
      : "关键规格未知";
  const suppressionNote =
    candidate.recommendationType === "UNMET_REQUIREMENT"
      ? "该候选明确不满足已记录需求，不进入首推或备选；价格信息仅留档。"
      : "该候选关键规格或来源未确认，不冒充满足，不进入首推或备选；价格信息仅留档。";
  const currency = comparison?.currency ?? "CNY";

  return (
    <div
      className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold text-slate-900">
          预算与价格口径
        </p>
        <StatusBadge
          label={
            suppressBudgetVerdict
              ? suppressedVerdictLabel
              : assessment.label
          }
          tone={
            suppressBudgetVerdict
              ? candidate.recommendationType === "UNMET_REQUIREMENT"
                ? "danger"
                : "warning"
              : assessment.tone
          }
        />
      </div>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-slate-500">设备价</dt>
          <dd className="font-medium text-slate-800">
            {formatMoney(comparison?.equipmentPriceAmount, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">安装费</dt>
          <dd className="font-medium text-slate-800">
            {formatMoney(comparison?.installationFeeAmount, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">整项价格</dt>
          <dd className="font-medium text-slate-800">
            {priceEvidenceConflict
              ? comparison?.wholeItemPriceEvidenceAmounts?.length
                ? `证据冲突：${comparison.wholeItemPriceEvidenceAmounts
                    .map((amount) => formatMoney(amount, currency))
                    .join(" / ")}`
                : "证据冲突（未采用单一金额）"
              : formatMoney(comparison?.wholeItemPriceAmount, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">价格口径</dt>
          <dd className="font-medium text-slate-800">
            {getPriceScopeLabel(comparison?.priceScope)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">价格地区</dt>
          <dd className="font-medium text-slate-800">
            {comparison?.priceRegion?.trim() || "待核实"}
          </dd>
        </div>
      </dl>
      {comparison?.referenceBudgetMax !== undefined ? (
        <p className="mt-2 text-xs leading-5 text-slate-600">
          客户参考预算上限：
          {formatMoney(comparison.referenceBudgetMax)}
        </p>
      ) : null}
      {suppressBudgetVerdict ? (
        <p className="mt-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-600">
          {suppressionNote}
        </p>
      ) : totalPriceStatus === "UNKNOWN" ? (
        <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950">
          总预算暂不可判断
          {comparison?.totalPriceReason
            ? `：${comparison.totalPriceReason}`
            : "。"}
        </p>
      ) : null}
      {!suppressBudgetVerdict &&
      comparison?.worthComparing &&
      comparison.overBudgetAmount !== undefined ? (
        <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-950">
          {`值得比较：整项价格超出参考预算 ${formatMoney(
            comparison.overBudgetAmount,
            currency,
          )}（${comparison.overBudgetPercent ?? 0}%），已明确覆盖已记录需求并具备规格和价格依据；此结论不代表预算内或工程适配。`}
        </p>
      ) : null}
      {!suppressBudgetVerdict &&
      candidate.budgetAssessment === "OVER_BUDGET" &&
      comparison?.overBudgetAmount !== undefined ? (
        <p className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm leading-6 text-rose-950">
          {`超出参考预算 ${formatMoney(
            comparison.overBudgetAmount,
            currency,
          )}（${comparison.overBudgetPercent ?? 0}%），不标为“值得比较”或预算内。`}
        </p>
      ) : null}
      <p className="mt-2 text-xs leading-5 text-slate-500">
        公开中标价或历史项目价格仅按记录的项目、地区、费用口径留档，不视为当前通用报价；历史项目价不参与当前预算判断。
      </p>
    </div>
  );
}

export function SelectionComparisonCard({
  candidate,
}: {
  candidate: SelectionCandidate;
}) {
  const recommendation = getRecommendationTypePresentation(
    candidate.recommendationType,
  );
  const siteVerification = candidate.siteVerification;
  const uniqueSourceReferences = [
    ...new Set(candidate.sourceReferences),
  ];
  const remainingWarnings = candidate.warnings.filter(
    (warning) => warning !== siteVerification?.note,
  );
  const requirementResolution = candidate.requirementResolution;
  const supportsWheelchairAccess =
    candidate.product.specification.supportsWheelchairAccess;
  const wheelchairCoverage =
    !requirementResolution
      ? "UNAVAILABLE"
      : !requirementResolution.wheelchairAccessRequired
        ? "NOT_REQUIRED"
        : supportsWheelchairAccess === false
          ? "NOT_MET"
          : supportsWheelchairAccess === undefined
            ? "UNKNOWN"
            : !requirementResolution.wheelchairAccessCovered
              ? "UNKNOWN"
              : !requirementResolution.wheelchairAccessEvidenceComplete
                ? "UNSOURCED"
                : "COVERED";
  const wheelchairCoverageText =
    wheelchairCoverage === "COVERED"
      ? "轮椅通行：电梯设备有来源支持轮椅通行；楼栋入口到家门是否有台阶，待现场确认"
      : wheelchairCoverage === "UNSOURCED"
        ? "轮椅通行：缺少来源证明"
        : wheelchairCoverage === "NOT_MET"
          ? "轮椅通行：明确不满足"
          : wheelchairCoverage === "UNKNOWN"
            ? "轮椅通行：关键规格未知"
            : wheelchairCoverage === "NOT_REQUIRED"
              ? "本需求未要求轮椅通行"
              : "历史结果未记录需求覆盖明细";

  return (
    <div
      className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-4"
      data-budget-assessment={candidate.budgetAssessment}
      data-total-price-status={
        candidate.budgetComparison?.totalPriceStatus ?? "UNKNOWN"
      }
      data-price-scope={
        candidate.budgetComparison?.priceScope ?? "UNKNOWN"
      }
      data-worth-comparing={
        candidate.budgetComparison?.worthComparing ? "true" : "false"
      }
      data-requirement-status={
        requirementResolution?.requirementCoverageStatus ?? "UNAVAILABLE"
      }
      data-wheelchair-coverage={wheelchairCoverage}
      data-selection-configuration-code={
        candidate.product.configurationCode ?? ""
      }
      data-selection-candidate={candidate.product.productId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-semibold">
            {candidate.product.manufacturer} ·{" "}
            {candidate.product.brand}{" "}
            {candidate.product.modelCode}
            {candidate.product.configurationCode
              ? ` · 配置 ${candidate.product.configurationCode}`
              : ""}
          </p>
          <p className="text-sm text-slate-500">
            {candidate.product.name}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusBadge
            label={recommendation.label}
            tone={recommendation.tone}
          />
          <StatusBadge
            label={
              getDataClassificationPresentation(
                candidate.dataClassification,
              ).label
            }
            tone={
              getDataClassificationPresentation(
                candidate.dataClassification,
              ).tone
            }
          />
        </div>
      </div>

      <dl className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">载重 / 速度（对比基准）</dt>
          <dd className="font-medium text-slate-800">
            {candidate.product.specification.capacityKg ?? "待核实"} kg /{" "}
            {candidate.product.specification.speedMps ?? "待核实"} m/s
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">最大楼层 / 停靠站</dt>
          <dd className="font-medium text-slate-800">
            {candidate.product.specification.maxFloors ?? "待核实"} 层 /{" "}
            {candidate.product.specification.maxStops ?? "待核实"} 站
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">最大行程</dt>
          <dd className="font-medium text-slate-800">
            {candidate.product.specification.maxTravelM ?? "待核实"} m
          </dd>
        </div>
        {requirementResolution ? (
          <div className="sm:col-span-3">
            <dt className="text-xs text-slate-500">
              已记录需求覆盖（初筛）
            </dt>
            <dd className="font-medium text-slate-800">
              {wheelchairCoverageText}
            </dd>
          </div>
        ) : null}
      </dl>

      <BudgetSummary candidate={candidate} />

      <div className="mt-3">
        <p className="text-xs font-semibold text-slate-600">候选理由</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
          {candidate.matchingReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
          {candidate.unmatchedConstraints.map((constraint) => (
            <li className="text-rose-800" key={constraint}>
              未证明满足：{constraint}
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-3 rounded-lg border border-cyan-200 bg-cyan-50/60 p-3">
        <p className="text-sm font-semibold text-cyan-950">
          现场条件初筛（非工程适配结论）
        </p>
        <ul className="mt-2 space-y-2">
          {(siteVerification?.items ?? []).map((item) => {
            const presentation = getSiteStatusPresentation(item);
            return (
              <li
                className="rounded-md bg-white/80 p-2"
                data-site-measurement={item.key}
                data-site-status={item.status}
                key={item.key}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-800">
                    {item.label}
                  </span>
                  <StatusBadge
                    label={presentation.label}
                    tone={presentation.tone}
                  />
                </div>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  {item.status === "MISSING_MEASUREMENT"
                    ? "当前仅作参数对比，需完成现场测量与专业复核。"
                    : item.message}
                </p>
                {item.measuredMm !== undefined ||
                item.candidateRequirementMm !== undefined ? (
                  <p className="mt-1 text-xs text-slate-500">
                    {item.measuredMm !== undefined
                      ? `现场记录 ${item.measuredMm} mm`
                      : "现场记录待补"}
                    {" · "}
                    {item.candidateRequirementMm !== undefined
                      ? `候选要求 ${item.candidateRequirementMm} mm`
                      : "候选尺寸待核实"}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs leading-5 text-cyan-900">
          {siteVerification?.note ??
            "井道尺寸、底坑和顶层条件仍需现场测量与专业复核，本结果不构成工程适配结论。"}
        </p>
      </div>

      {remainingWarnings.length > 0 ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs font-semibold text-amber-950">提示与边界</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-xs leading-5 text-amber-950">
            {remainingWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mt-3 break-all text-xs leading-5 text-slate-500">
        数据来源：
        {uniqueSourceReferences.join("；") || "待补充"}
      </p>
    </div>
  );
}

export function ExcludedSelectionCandidateCard({
  candidate,
}: {
  candidate: SelectionExcludedCandidate;
}) {
  const uniqueSourceReferences = [
    ...new Set(candidate.sourceReferences),
  ];

  return (
    <div
      className="min-w-0 overflow-hidden rounded-lg border border-rose-200 bg-rose-50 p-4"
      data-excluded-configuration-code={
        candidate.product.configurationCode ?? ""
      }
      data-excluded-candidate={candidate.product.productId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-semibold text-rose-950">
            {candidate.product.manufacturer} ·{" "}
            {candidate.product.brand}{" "}
            {candidate.product.modelCode}
            {candidate.product.configurationCode
              ? ` · 配置 ${candidate.product.configurationCode}`
              : ""}
          </p>
          <p className="text-sm text-rose-900">
            {candidate.product.name}
          </p>
        </div>
        <StatusBadge label="尺寸冲突，已排除" tone="danger" />
      </div>
      <p className="mt-2 text-sm leading-6 text-rose-950">
        已记录且有来源的现场测量与候选尺寸存在明确冲突，因此不进入候选对比；以下仅为冲突核对，不构成工程适配结论。
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-rose-950">
        {candidate.conflictItems.map((item) => (
          <li
            data-excluded-conflict={item.key}
            key={item.key}
          >
            {item.label}：{item.message}
          </li>
        ))}
      </ul>
      <p className="mt-2 break-all text-xs leading-5 text-slate-600">
        数据来源：
        {uniqueSourceReferences.join("；") || "待补充"}
      </p>
    </div>
  );
}
