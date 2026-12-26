import type { SelectionResult } from "../../../../packages/selection-engine/src/index";

import {
  getBudgetAssessmentPresentation,
  getRecommendationTypePresentation,
} from "@/modules/workbench/presentation";

export function CustomerSelectionHighlights({ result }: { result: SelectionResult }) {
  const primary = result.recommendations.find((candidate) => candidate.recommendationType === "PRIMARY");
  const others = [...result.recommendations, ...result.alternatives, ...result.improvementCandidates]
    .filter((candidate) => candidate !== primary);
  const overBudget = result.overBudgetCandidates ?? [];

  return (
    <div className="mt-4 space-y-4" data-customer-selection-highlights>
      <div className="rounded-xl border border-cyan-300 bg-white p-4">
        {primary ? (
          <>
            <p className="text-sm font-medium text-cyan-800">首推型号</p>
            <h3 className="mt-1 break-words text-lg font-semibold text-slate-950">
              {primary.product.brand || primary.product.manufacturer} · {primary.product.modelCode}
            </h3>
            {primary.product.configurationCode ? (
              <p className="mt-1 text-sm text-slate-600">配置 {primary.product.configurationCode}</p>
            ) : null}
            <p className="mt-2 text-sm font-medium text-slate-700">
              {getBudgetAssessmentPresentation(primary.budgetAssessment).label}
            </p>
          </>
        ) : (
          <h3 className="font-semibold text-slate-950">目前没有可作为首推的型号</h3>
        )}
        <p className="mt-2 text-sm leading-6 text-slate-600">
          这是按现有资料给出的初步结果。安装条件仍需现场勘察，费用以正式报价为准。
        </p>
      </div>
      {others.length > 0 || overBudget.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold text-slate-900">其他可比较型号</h3>
          <ul className="mt-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-3">
            {[...others, ...overBudget].slice(0, 3).map((candidate) => (
              <li
                key={`${candidate.product.productId}-${candidate.recommendationType}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5 text-sm"
              >
                <span className="min-w-0 break-words font-medium text-slate-900">
                  {candidate.product.brand || candidate.product.manufacturer} · {candidate.product.modelCode}
                  {candidate.product.configurationCode ? ` · ${candidate.product.configurationCode}` : ""}
                </span>
                <span className="text-xs text-slate-600">
                  {getRecommendationTypePresentation(candidate.recommendationType).label}
                  {" · "}
                  {getBudgetAssessmentPresentation(candidate.budgetAssessment).label}
                </span>
              </li>
            ))}
          </ul>
          {others.length + overBudget.length > 3 ? (
            <p className="mt-2 text-xs text-slate-600">
              还有 {others.length + overBudget.length - 3} 款可在明细中查看。
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
