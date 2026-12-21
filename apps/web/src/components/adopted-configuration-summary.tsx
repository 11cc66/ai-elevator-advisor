import type { QuoteSelectedConfiguration } from "@/modules/mvp/sales-command-claim";
import { QUOTE_LEGACY_CONFIGURATION_CODE_LABEL } from "@/modules/selection/quote-selection-basis";

export function AdoptedConfigurationSummary({
  configuration,
  className = "rounded-2xl border border-slate-200 bg-white p-5",
  emptyText = "本版未指定配置（可按旧流程继续）。",
  dataScope = "DEFAULT",
}: {
  configuration: QuoteSelectedConfiguration | null;
  className?: string;
  emptyText?: string | null;
  dataScope?: "SALES" | "REVIEW" | "CUSTOMER" | "PRINT" | "DEFAULT";
}) {
  if (!configuration && emptyText === null) {
    return null;
  }

  return (
    <section
      className={className}
      data-quote-adopted-configuration={
        configuration ? "SELECTED" : "UNSPECIFIED"
      }
      data-adopted-configuration-scope={dataScope}
      {...(configuration
        ? {
            "data-adopted-configuration-product-id":
              configuration.productId,
            "data-adopted-configuration-specification-version":
              configuration.specificationVersion,
            "data-adopted-configuration-configuration-code":
              configuration.configurationCode ?? "",
          }
        : {})}
    >
      <h2 className="text-sm font-semibold text-slate-900">
        本版采用配置
      </h2>
      {configuration ? (
        <>
          <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-slate-500">品牌</dt>
              <dd className="mt-0.5 break-words font-medium text-slate-800">
                {configuration.brand}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">型号</dt>
              <dd className="mt-0.5 break-words font-medium text-slate-800">
                {configuration.modelCode}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">配置标识</dt>
              <dd
                className="mt-0.5 break-words font-medium text-slate-800"
                data-adopted-configuration-label
              >
                {configuration.configurationCode ??
                  QUOTE_LEGACY_CONFIGURATION_CODE_LABEL}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">规格版本</dt>
              <dd className="mt-0.5 break-words font-medium text-slate-800">
                规格版本 v{configuration.specificationVersion}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            该配置由报价绑定的选型快照派生，不自动进入报价金额；历史项目价继续仅作来源参考。
          </p>
        </>
      ) : (
        <p className="mt-2 text-xs leading-5 text-slate-500">
          {emptyText}
        </p>
      )}
    </section>
  );
}
