import {
  formatMinorAsSignedYuan,
  formatMinorAsYuan,
} from "@/modules/mvp/quote-draft-presentation";
import type {
  QuoteRevisionConfigurationChangeKind,
  QuoteRevisionLineChange,
  QuoteVersionChanges,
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
          `${formatMinorAsSignedYuan(change.amountDeltaMinor ?? 0)}）`;
    return {
      amount,
      description: change.descriptionChanged
        ? `${change.source.description} → ${change.current.description}`
        : null,
    };
  }
  return { amount: "明细发生变化。", description: null };
}

export function CustomerPublishedQuoteChangeSummary({
  change,
  sourceVersion,
  currentVersion,
}: {
  change: QuoteVersionChanges;
  sourceVersion: number;
  currentVersion: number;
}) {
  const configuration = change.configuration;
  const configurationSummary =
    configuration.kind === "UNCHANGED"
      ? configuration.source === null
        ? "来源与当前发布版本均未指定配置，配置保持原样。"
        : `配置保持原样：${configurationText(configuration.source)}`
      : configuration.kind === "ADDED"
        ? `来源未指定配置 → 当前发布版本新增：${configurationText(configuration.current)}`
        : configuration.kind === "CLEARED"
          ? `来源：${configurationText(configuration.source)} → 当前发布版本已清除配置（未指定）。`
          : `来源：${configurationText(configuration.source)} → 当前发布版本替换为：${configurationText(configuration.current)}`;

  return (
    <section
      className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4"
      data-customer-quote-change="READY"
      data-customer-quote-source-version={sourceVersion}
      data-customer-quote-current-version={currentVersion}
    >
      <p className="text-xs font-medium text-emerald-800">
        已发布版本对比
      </p>
      <h3 className="mt-1 text-base font-semibold text-slate-950">
        本次报价变更
      </h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        来源发布版本 v{sourceVersion} → 当前已发布版本 v{currentVersion}
      </p>

      <div className="mt-3 space-y-3">
        <div
          className="rounded-lg border border-emerald-200 bg-white p-3 text-xs"
          data-customer-quote-configuration-change={configuration.kind}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold text-slate-900">采用配置</h4>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
              {CONFIGURATION_CHANGE_LABELS[configuration.kind]}
            </span>
          </div>
          <p className="mt-1.5 break-words leading-5 text-slate-700">
            {configurationSummary}
          </p>
        </div>

        <div
          className="rounded-lg border border-emerald-200 bg-white p-3 text-xs"
          data-customer-quote-scope-change={
            change.scope.changed ? "CHANGED" : "UNCHANGED"
          }
        >
          <h4 className="font-semibold text-slate-900">报价范围</h4>
          {change.scope.changed ? (
            <div className="mt-1.5 space-y-2 leading-5 text-slate-700">
              <div>
                <p className="font-medium text-slate-500">来源版本</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words">
                  {change.scope.source}
                </p>
              </div>
              <div>
                <p className="font-medium text-slate-500">当前已发布版本</p>
                <p className="mt-0.5 whitespace-pre-wrap break-words">
                  {change.scope.current}
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-1.5 leading-5 text-slate-600">
              报价范围未变化。
            </p>
          )}
        </div>

        <div
          className="rounded-lg border border-emerald-200 bg-white p-3 text-xs"
          data-customer-quote-lines-change={
            change.lineChanges.length > 0 ? "CHANGED" : "UNCHANGED"
          }
        >
          <h4 className="font-semibold text-slate-900">费用项</h4>
          {change.lineChanges.length === 0 ? (
            <p className="mt-1.5 leading-5 text-slate-600">
              费用项未变化。
            </p>
          ) : (
            <ul className="mt-1.5 space-y-2">
              {change.lineChanges.map((lineChange) => {
                const copy = lineChangeCopy(lineChange);
                return (
                  <li
                    className="rounded-md border border-slate-200 bg-slate-50 p-2.5"
                    data-customer-quote-line-change={lineChange.category}
                    data-customer-quote-line-change-kind={lineChange.kind}
                    key={lineChange.category}
                  >
                    <p className="font-semibold text-slate-900">
                      {LINE_LABELS[lineChange.category]}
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
          className="rounded-lg border border-emerald-200 bg-white p-3 text-xs"
          data-customer-quote-total-change={
            change.total.changed ? "CHANGED" : "UNCHANGED"
          }
        >
          <h4 className="font-semibold text-slate-900">报价总额</h4>
          {change.total.changed ? (
            <p className="mt-1.5 break-words font-medium leading-5 text-slate-800">
              {formatMinorAsYuan(change.total.sourceAmountMinor)} →{" "}
              {formatMinorAsYuan(change.total.currentAmountMinor)}（
              {formatMinorAsSignedYuan(change.total.deltaMinor)}）
            </p>
          ) : (
            <p className="mt-1.5 leading-5 text-slate-600">
              总额未变化（
              {formatMinorAsYuan(change.total.currentAmountMinor)}）。
            </p>
          )}
        </div>
      </div>

      <p className="mt-3 text-xs leading-5 text-slate-500">
        仅比较当前已发布报价与绑定的来源发布版本，不包含未发布内容或内部记录。
      </p>
    </section>
  );
}
