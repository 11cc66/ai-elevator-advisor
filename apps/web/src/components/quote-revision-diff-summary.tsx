import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import type {
  QuoteRevisionConfigurationChangeKind,
  QuoteRevisionDiffResult,
  QuoteRevisionLineChange,
} from "@/modules/mvp/quote-revision-diff";
import type { QuoteSelectedConfiguration } from "@/modules/mvp/sales-command-claim";
import { QUOTE_LEGACY_CONFIGURATION_CODE_LABEL } from "@/modules/selection/quote-selection-basis";

const LINE_LABELS = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
} as const;

const CONFIGURATION_CHANGE_LABELS: Record<
  QuoteRevisionConfigurationChangeKind,
  string
> = {
  UNCHANGED: "配置保持原样",
  ADDED: "新增配置",
  CLEARED: "清除配置",
  REPLACED: "替换配置",
};

function formatMinorDelta(deltaMinor: number): string {
  if (deltaMinor === 0) {
    return formatMinorAsYuan(0);
  }
  const amount = formatMinorAsYuan(Math.abs(deltaMinor));
  return deltaMinor > 0 ? `+${amount}` : `-${amount}`;
}

function configurationText(
  configuration: QuoteSelectedConfiguration | null,
): string {
  if (configuration === null) {
    return "未指定配置";
  }
  const configurationCode =
    configuration.configurationCode ??
    QUOTE_LEGACY_CONFIGURATION_CODE_LABEL;
  return (
    `${configuration.brand} · ${configuration.modelCode} · ` +
    `配置 ${configurationCode} · ` +
    `规格版本 v${configuration.specificationVersion}`
  );
}

function lineChangeCopy(change: QuoteRevisionLineChange): {
  amount: string;
  description: string | null;
} {
  if (change.kind === "ADDED" && change.current) {
    return {
      amount: `新增：${formatMinorAsYuan(change.current.amountMinor)}`,
      description: change.current.description,
    };
  }
  if (change.kind === "REMOVED" && change.source) {
    return {
      amount: `已移除：${formatMinorAsYuan(change.source.amountMinor)}`,
      description: change.source.description,
    };
  }
  if (change.kind === "CHANGED" && change.source && change.current) {
    const amount =
      change.amountDeltaMinor === 0
        ? `金额未变化（${formatMinorAsYuan(change.current.amountMinor)}）`
        : `${formatMinorAsYuan(change.source.amountMinor)} → ` +
          `${formatMinorAsYuan(change.current.amountMinor)}（` +
          `${formatMinorDelta(change.amountDeltaMinor ?? 0)}）`;
    return {
      amount,
      description: change.descriptionChanged
        ? `${change.source.description} → ${change.current.description}`
        : null,
    };
  }
  return { amount: "明细发生变化。", description: null };
}

export function QuoteRevisionDiffSummary({
  diff,
  dataScope,
}: {
  diff: QuoteRevisionDiffResult;
  dataScope: "SALES" | "REVIEW";
}) {
  if (diff.state === "NO_REVISION") {
    return null;
  }

  if (diff.state === "SOURCE_MISSING") {
    return (
      <section
        className="rounded-2xl border border-amber-200 bg-amber-50 p-5"
        data-quote-revision-diff-summary="SOURCE_MISSING"
        data-revision-diff-scope={dataScope}
      >
        <h2 className="text-sm font-semibold text-amber-950">
          修订差异无法比较
        </h2>
        <p className="mt-2 text-xs leading-5 text-amber-900">
          本版报价 v{diff.currentVersion.version} 的修订来源发布版本缺失或绑定不一致，无法生成差异摘要。系统不会改用其他草稿版本替代比较。
        </p>
      </section>
    );
  }

  const configuration = diff.configuration;
  const configurationSummary =
    configuration.kind === "UNCHANGED"
      ? configuration.source === null
        ? "来源与本版均未指定配置，配置保持原样。"
        : `配置保持原样：${configurationText(configuration.source)}`
      : configuration.kind === "ADDED"
        ? `来源未指定配置 → 本版新增：${configurationText(configuration.current)}`
        : configuration.kind === "CLEARED"
          ? `来源：${configurationText(configuration.source)} → 本版已清除配置（未指定）。`
          : `来源：${configurationText(configuration.source)} → 本版替换为：${configurationText(configuration.current)}`;

  return (
    <section
      className="rounded-2xl border border-cyan-200 bg-cyan-50 p-5"
      data-quote-revision-diff-summary="READY"
      data-revision-diff-scope={dataScope}
      data-revision-diff-source-version={diff.sourceVersion.version}
      data-revision-diff-current-version={diff.currentVersion.version}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-cyan-800">
            只读比较 · 已保存版本字段
          </p>
          <h2 className="mt-1 text-lg font-semibold text-slate-950">
            修订差异摘要
          </h2>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            来源发布版本 v{diff.sourceVersion.version} → 本版 v{diff.currentVersion.version}
          </p>
        </div>
        <span className="rounded-full border border-cyan-200 bg-white px-3 py-1 text-xs font-medium text-cyan-800">
          不改变审核与发布状态
        </span>
      </div>

      <dl className="mt-4 grid gap-3 rounded-xl border border-cyan-200/70 bg-white p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-slate-500">来源发布版本</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            v{diff.sourceVersion.version}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">本版版本</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            v{diff.currentVersion.version}
          </dd>
        </div>
      </dl>

      <div className="mt-4 space-y-3">
        <div
          className="rounded-xl border border-cyan-200/70 bg-white p-4 text-sm"
          data-quote-revision-configuration-change={configuration.kind}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-slate-900">采用配置</h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
              {CONFIGURATION_CHANGE_LABELS[configuration.kind]}
            </span>
          </div>
          <p className="mt-2 break-words text-xs leading-5 text-slate-700">
            {configurationSummary}
          </p>
        </div>

        <div
          className="rounded-xl border border-cyan-200/70 bg-white p-4 text-sm"
          data-quote-revision-scope-change={
            diff.scope.changed ? "CHANGED" : "UNCHANGED"
          }
        >
          <h3 className="font-semibold text-slate-900">报价范围</h3>
          {diff.scope.changed ? (
            <div className="mt-2 space-y-2 text-xs leading-5 text-slate-700">
              <div>
                <p className="font-medium text-slate-500">来源版本</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words">
                  {diff.scope.source}
                </p>
              </div>
              <div>
                <p className="font-medium text-slate-500">本版版本</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words">
                  {diff.scope.current}
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-xs leading-5 text-slate-600">
              报价范围未变化。
            </p>
          )}
        </div>

        <div
          className="rounded-xl border border-cyan-200/70 bg-white p-4 text-sm"
          data-quote-revision-lines-change={
            diff.lineChanges.length > 0 ? "CHANGED" : "UNCHANGED"
          }
        >
          <h3 className="font-semibold text-slate-900">费用项</h3>
          {diff.lineChanges.length === 0 ? (
            <p className="mt-2 text-xs leading-5 text-slate-600">
              费用项未变化。
            </p>
          ) : (
            <ul className="mt-2 space-y-3">
              {diff.lineChanges.map((change) => {
                const copy = lineChangeCopy(change);
                return (
                  <li
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"
                    data-quote-revision-line-change={change.category}
                    data-revision-line-change-kind={change.kind}
                    key={change.category}
                  >
                    <p className="font-semibold text-slate-900">
                      {LINE_LABELS[change.category]}
                    </p>
                    <p className="mt-1 break-words leading-5 text-slate-700">
                      {copy.amount}
                    </p>
                    {copy.description ? (
                      <p className="mt-1 break-words leading-5 text-slate-600">
                        说明：{copy.description}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div
          className="rounded-xl border border-cyan-200/70 bg-white p-4 text-sm"
          data-quote-revision-total-change={
            diff.total.changed ? "CHANGED" : "UNCHANGED"
          }
        >
          <h3 className="font-semibold text-slate-900">报价总额</h3>
          {diff.total.changed ? (
            <p className="mt-2 break-words text-xs font-medium leading-5 text-slate-800">
              {formatMinorAsYuan(diff.total.sourceAmountMinor)} →{" "}
              {formatMinorAsYuan(diff.total.currentAmountMinor)}（
              {formatMinorDelta(diff.total.deltaMinor)}）
            </p>
          ) : (
            <p className="mt-2 text-xs leading-5 text-slate-600">
              总额未变化（{formatMinorAsYuan(diff.total.currentAmountMinor)}）。
            </p>
          )}
        </div>
      </div>

      <p className="mt-3 text-xs leading-5 text-slate-500">
        摘要仅根据来源发布版本与本版已保存字段计算，不改变报价金额、审核状态、客户可见版本或手动发布流程。
      </p>
    </section>
  );
}
