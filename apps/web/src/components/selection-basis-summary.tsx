import type { SelectionRunRecord } from "@/modules/mvp/types";
import { buildSelectionBasisPresentation } from "@/modules/selection/basis-presentation";

function formatNumber(value: number | undefined, suffix: string): string {
  return value === undefined ? "待推导" : `${value}${suffix}`;
}

export function SelectionBasisSummary({
  run,
}: {
  run: SelectionRunRecord;
}) {
  const basis = buildSelectionBasisPresentation(run);

  if (basis.availability === "UNAVAILABLE") {
    return (
      <section
        className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
        data-building-height-source="UNAVAILABLE"
        data-selection-basis="UNAVAILABLE"
      >
        <p className="font-medium">选型依据不可用</p>
        <p>{basis.heightBasis.description}</p>
        <p className="mt-1 text-xs">
          规则版本 {basis.rulesVersion}；本结果仍需专业复核。
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label={`需求 v${basis.requirementVersion} 选型依据`}
      className="mt-3 rounded-lg border border-cyan-200 bg-cyan-50/60 p-3 text-sm text-slate-700"
      data-building-height-source={basis.heightBasis.kind}
      data-requirement-version={basis.requirementVersion ?? undefined}
      data-rules-version={basis.rulesVersion}
      data-selection-basis="AVAILABLE"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium text-slate-900">
          需求依据 v{basis.requirementVersion}
        </p>
        <span className="rounded-full bg-white px-2 py-0.5 text-xs text-cyan-900">
          {basis.requirementStatus === "CUSTOMER_CONFIRMED"
            ? "客户已确认"
            : basis.requirementStatus}
        </span>
      </div>

      <div className="mt-3">
        <p className="text-xs font-medium text-slate-500">
          客户已确认信息
        </p>
        {basis.confirmedInputs.length === 0 ? (
          <p className="mt-1">没有可展示的结构化输入。</p>
        ) : (
          <dl className="mt-1 grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {basis.confirmedInputs.map((input) => (
              <div
                className="flex min-w-0 gap-2"
                data-confirmed-input={input.key}
                key={input.key}
              >
                <dt className="shrink-0 text-slate-500">{input.label}</dt>
                <dd className="min-w-0 break-words font-medium text-slate-800">
                  {input.value}
                </dd>
                <span className="ml-auto shrink-0 text-[11px] text-slate-500">
                  {input.usedByRules ? "参与规则" : "仅记录"}
                </span>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div className="mt-3 rounded-md bg-white/80 p-2">
        <p className="text-xs font-medium text-slate-500">建筑总高依据</p>
        <p className="mt-1">
          {basis.heightBasis.label}：
          {basis.heightBasis.valueM === null
            ? "未提供"
            : `${basis.heightBasis.valueM} m`}
        </p>
        <p className="mt-0.5 text-xs text-slate-500">
          {basis.heightBasis.description}
        </p>
      </div>

      <div className="mt-3">
        <p className="text-xs font-medium text-slate-500">
          实际参与本轮确定性规则的输入
        </p>
        <p className="mt-1">
          {basis.confirmedInputs
            .filter((input) => input.usedByRules)
            .map((input) => input.label)
            .join("、") || "没有可展示的规则输入"}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          规则版本 v{basis.rulesVersion}
        </p>
      </div>

      <div className="mt-3">
        <p className="text-xs font-medium text-slate-500">
          规则推导结果
        </p>
        <p className="mt-1">
          最低载重{" "}
          {formatNumber(
            basis.derivedTargets.minimumCapacityKg,
            " kg",
          )}{" "}
          · 最低速度{" "}
          {formatNumber(
            basis.derivedTargets.minimumSpeedMps,
            " m/s",
          )}
        </p>
      </div>

      {basis.verificationNotes.length > 0 ? (
        <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2">
          <p className="text-xs font-medium text-amber-950">
            仍需现场或专业核实
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs leading-5 text-amber-950">
            {basis.verificationNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mt-3 text-xs leading-5 text-amber-900">
        本依据来自 DEMO_MOCK 确定性规则，不替代现场勘察、结构评估或专业复核。
      </p>
    </section>
  );
}
