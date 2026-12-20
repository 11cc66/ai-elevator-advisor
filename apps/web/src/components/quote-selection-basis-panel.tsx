import {
  QUOTE_HISTORICAL_SOURCE_LINK_LABEL,
  QUOTE_HISTORICAL_SOURCE_MISSING_LABEL,
  type QuoteSelectionBasis,
} from "@/modules/selection/quote-selection-basis";

import { StatusBadge } from "./status-badge";

export function QuoteSelectionBasisPanel({
  basis,
}: {
  basis: QuoteSelectionBasis;
}) {
  return (
    <section
      aria-label="报价绑定选型依据"
      className="rounded-2xl border border-slate-200 bg-white p-6"
      data-quote-selection-basis={basis.availability}
      data-quote-selection-run-id={basis.selectionRunId}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-cyan-800">选型依据</p>
          <h2 className="mt-1 text-lg font-semibold">
            报价绑定选型快照
          </h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            以下内容只读取报价绑定的选型运行快照；同一报价草稿的历史版本沿用该绑定，不从实时产品目录回填。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {basis.requirementVersion !== null ? (
            <StatusBadge
              label={`需求 v${basis.requirementVersion}`}
              tone="info"
            />
          ) : null}
          {basis.rulesVersion ? (
            <StatusBadge
              label={`规则 v${basis.rulesVersion}`}
              tone="neutral"
            />
          ) : null}
          {basis.selectionStatus ? (
            <StatusBadge
              label={basis.selectionStatus}
              tone={
                basis.selectionStatus === "COMPLETED"
                  ? "success"
                  : "warning"
              }
            />
          ) : null}
        </div>
      </div>

      <p className="mt-3 break-all text-xs text-slate-500">
        绑定选型运行：
        <span className="font-mono text-slate-700">
          {basis.selectionRunId}
        </span>
      </p>

      {basis.availability === "UNAVAILABLE" ? (
        <div
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950"
          data-quote-selection-basis-unavailable
        >
          <p className="font-medium">选型依据暂不可用</p>
          <p className="mt-1">
            {basis.unavailableReason ??
              "未找到报价绑定的选型快照。"}
          </p>
          <p className="mt-1 text-xs">
            不会读取最新需求或实时产品目录重算历史报价依据。
          </p>
        </div>
      ) : (
        <>
          <p
            className="mt-4 rounded-lg border border-cyan-200 bg-cyan-50/70 px-3 py-2 text-xs leading-5 text-cyan-950"
            data-quote-selection-basis-note
          >
            同一品牌和型号存在多条候选配置时逐条展示；报价未默认采用其中任一配置。报价金额仍以销售填写的费用明细和审核发布结果为准。
          </p>

          {basis.candidates.length === 0 ? (
            <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
              该绑定选型快照未记录候选配置。
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {basis.candidates.map((candidate, index) => (
                <li key={candidate.key}>
                  <article
                    className="rounded-xl border border-slate-200 bg-slate-50 p-4"
                    data-quote-selection-candidate={
                      candidate.productId ?? candidate.key
                    }
                    data-quote-selection-configuration-code={
                      candidate.configurationCode ?? ""
                    }
                    data-quote-selection-specification-version={
                      candidate.specificationVersion ?? ""
                    }
                    data-quote-selection-price-scope={
                      candidate.priceScope ?? ""
                    }
                    data-quote-selection-historical-price={
                      candidate.historicalProjectPrice
                        ? "true"
                        : "false"
                    }
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-500">
                          候选配置 {index + 1}
                        </p>
                        <p className="mt-1 break-words text-sm font-semibold text-slate-900">
                          {candidate.brand} · {candidate.modelCode}
                        </p>
                        {candidate.productName ? (
                          <p className="mt-1 break-words text-xs text-slate-500">
                            {candidate.productName}
                          </p>
                        ) : null}
                      </div>
                      <StatusBadge
                        label={candidate.groupLabel}
                        tone={candidate.groupTone}
                      />
                    </div>

                    <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-slate-500">品牌</dt>
                        <dd className="mt-0.5 break-words font-medium text-slate-800">
                          {candidate.brand}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">型号</dt>
                        <dd className="mt-0.5 break-words font-medium text-slate-800">
                          {candidate.modelCode}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">配置标识</dt>
                        <dd
                          className="mt-0.5 break-words font-medium text-slate-800"
                          data-quote-selection-configuration-label
                        >
                          {candidate.configurationCodeLabel}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">规格版本</dt>
                        <dd className="mt-0.5 break-words font-medium text-slate-800">
                          {candidate.specificationVersionLabel}
                        </dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-slate-500">价格口径</dt>
                        <dd className="mt-0.5 break-words font-medium text-slate-800">
                          {candidate.priceScopeLabel}
                        </dd>
                      </div>
                      {candidate.historicalProjectPrice ? (
                        <div className="sm:col-span-2">
                          <dt className="text-slate-500">
                            历史项目价来源
                          </dt>
                          <dd className="mt-0.5 break-words font-medium text-slate-800">
                            {candidate.historicalSourceUrl ? (
                              <a
                                className="text-cyan-800 underline underline-offset-4"
                                data-quote-selection-source-link
                                href={candidate.historicalSourceUrl}
                                rel="noopener noreferrer"
                                target="_blank"
                              >
                                {QUOTE_HISTORICAL_SOURCE_LINK_LABEL}
                              </a>
                            ) : (
                              <span data-quote-selection-source-missing>
                                {QUOTE_HISTORICAL_SOURCE_MISSING_LABEL}
                              </span>
                            )}
                          </dd>
                        </div>
                      ) : null}
                    </dl>

                    {candidate.historicalProjectPrice ? (
                      <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
                        历史项目价仅展示来源和口径，不自动带入报价金额，也不参与当前预算结论。
                      </p>
                    ) : null}
                  </article>
                </li>
              ))}
            </ul>
          )}

          <p
            className="mt-4 text-xs leading-5 text-slate-500"
            data-quote-selection-basis-disclaimer
          >
            {basis.disclaimer}
          </p>
        </>
      )}
    </section>
  );
}
