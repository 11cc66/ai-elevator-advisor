"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import {
  toFeePriceScope,
  toHistoricalProjectPriceScope,
  type FeePriceScope,
} from "@/modules/mvp/catalog-presentation";
import type { CatalogProductRecord } from "@/modules/mvp/types";
import {
  BUSINESS_SCENARIO_CODES,
  getScenarioPresentation,
} from "@/modules/workbench/presentation";

const SOURCE_DATE_PATTERN =
  /(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|未标注发布日期)/;

function optionalNumber(
  form: FormData,
  name: string,
): number | undefined {
  const raw = form.get(name);
  if (typeof raw !== "string" || raw.trim() === "") {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalText(
  form: FormData,
  name: string,
): string | undefined {
  const raw = form.get(name);
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

export interface PublicSourceCandidateEditInitial {
  productId: string;
  manufacturer: string;
  brand: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  description?: string;
  applicableScenarios: string[];
  sourceReference?: string;
  specification: CatalogProductRecord["specification"];
  price?: CatalogProductRecord["price"];
}

export function PublicSourceEditForm({
  initial,
}: {
  initial: PublicSourceCandidateEditInitial;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const initialPriceScope = initial.price?.priceScope;
  const initialPriceComparability =
    initialPriceScope === "WHOLE_ITEM" ||
    initialPriceScope === "EQUIPMENT_ONLY" ||
    initialPriceScope === "INSTALLATION_ONLY"
      ? "CURRENT_COMPARABLE"
      : "HISTORICAL_PROJECT_REFERENCE";
  const initialFeeScope = initial.price
    ? toFeePriceScope(initialPriceScope)
    : "UNSPECIFIED";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    const form = new FormData(event.currentTarget);
    const sourceReference =
      String(form.get("sourceReference") ?? "").trim();
    if (!/https?:\/\/[^\s]+/i.test(sourceReference)) {
      setMessage("公开来源必须保留可核对的来源链接。");
      setPending(false);
      return;
    }
    if (!SOURCE_DATE_PATTERN.test(sourceReference)) {
      setMessage(
        "公开来源必须保留来源日期；页面未标注时请写明“未标注发布日期”及核对日期。",
      );
      setPending(false);
      return;
    }
    const applicableScenarios = [...form.getAll("applicableScenarios")].map(
      String,
    );
    if (applicableScenarios.length === 0) {
      setMessage("至少选择一个适用场景。");
      setPending(false);
      return;
    }

    const priceComparability = String(
      form.get("priceComparability") ??
        "HISTORICAL_PROJECT_REFERENCE",
    );
    const priceScopeRaw = String(
      form.get("priceScope") ?? "UNSPECIFIED",
    );
    const priceRegion = optionalText(form, "priceRegion");
    const priceSourceReference = optionalText(
      form,
      "priceSourceReference",
    );
    const equipmentPriceAmount = optionalNumber(
      form,
      "equipmentPriceAmount",
    );
    const installationFeeAmount = optionalNumber(
      form,
      "installationFeeAmount",
    );
    const wholeItemPriceAmount = optionalNumber(
      form,
      "wholeItemPriceAmount",
    );
    const hasPriceInput =
      priceScopeRaw !== "UNSPECIFIED" ||
      priceRegion !== undefined ||
      priceSourceReference !== undefined ||
      equipmentPriceAmount !== undefined ||
      installationFeeAmount !== undefined ||
      wholeItemPriceAmount !== undefined;
    if (Boolean(initial.price) && !hasPriceInput) {
      setMessage(
        "当前候选已有价格记录；编辑时请保留或修订价格，本轮不支持删除历史价格。",
      );
      setPending(false);
      return;
    }
    if (
      hasPriceInput &&
      (priceScopeRaw === "UNSPECIFIED" ||
        !priceRegion ||
        !priceSourceReference ||
        !/https?:\/\/[^\s]+/i.test(priceSourceReference) ||
        !SOURCE_DATE_PATTERN.test(priceSourceReference))
    ) {
      setMessage(
        "填写价格时必须同时保留费用口径、地区、日期、来源链接和项目/费用范围说明；历史项目价或当前可比报价需明确区分。",
      );
      setPending(false);
      return;
    }
    const effectivePriceScope =
      hasPriceInput && priceScopeRaw !== "UNSPECIFIED"
        ? priceComparability === "CURRENT_COMPARABLE"
          ? (priceScopeRaw as FeePriceScope)
          : toHistoricalProjectPriceScope(
              priceScopeRaw as FeePriceScope,
            )
        : undefined;
    const wheelchairRaw = String(
      form.get("supportsWheelchairAccess") ?? "UNSPECIFIED",
    );
    const payload = {
      name: String(form.get("name") ?? "").trim(),
      description: optionalText(form, "description"),
      applicableScenarios,
      verificationStatus: "UNVERIFIED",
      sourceReference,
      specification: {
        capacityKg: optionalNumber(form, "capacityKg"),
        speedMps: optionalNumber(form, "speedMps"),
        maxFloors: optionalNumber(form, "maxFloors"),
        maxStops: optionalNumber(form, "maxStops"),
        maxTravelM: optionalNumber(form, "maxTravelM"),
        shaftWidthMm: optionalNumber(form, "shaftWidthMm"),
        shaftDepthMm: optionalNumber(form, "shaftDepthMm"),
        pitDepthMm: optionalNumber(form, "pitDepthMm"),
        overheadMm: optionalNumber(form, "overheadMm"),
        machineRoomType: String(
          form.get("machineRoomType") ?? "UNKNOWN",
        ),
        supportsWheelchairAccess:
          wheelchairRaw === "true"
            ? true
            : wheelchairRaw === "false"
              ? false
              : undefined,
        wheelchairAccessSourceReference: optionalText(
          form,
          "wheelchairAccessSourceReference",
        ),
      },
      ...(hasPriceInput
        ? {
            price: {
              currency:
                String(form.get("currency") ?? "CNY").trim() ||
                "CNY",
              region: priceRegion ?? "",
              priceScope: effectivePriceScope,
              equipmentPriceAmount,
              installationFeeAmount,
              wholeItemPriceAmount,
              validityStatus:
                initial.price?.validityStatus === "EXPIRED"
                  ? "EXPIRED"
                  : "VALID",
              priceEvidenceConflict: false,
              sourceReference: priceSourceReference ?? "",
            },
          }
        : {}),
    };

    try {
      const response = await fetch(
        `/api/admin/catalog/products/${initial.productId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            saved?: boolean;
            verificationStatus?: string;
            error?: { message?: string };
          }
        | null;
      if (!response.ok || !body?.saved) {
        throw new Error(
          body?.error?.message ?? "公开资料候选修改保存失败。",
        );
      }
      setMessage(
        "已保存修改，候选已退回待审核；请重新人工审核后才能进入客户目录和新的选型。",
      );
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "公开资料候选修改保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 md:grid-cols-3"
      data-public-source-edit-form
      onSubmit={submit}
    >
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950 md:col-span-3">
        正在修改：{initial.manufacturer} / {initial.brand} /{" "}
        {initial.modelCode} / 配置 {initial.configurationCode}（创建后固定）。修改来源、场景、规格或价格并保存后，原审核会失效，候选将退回待审核并退出客户目录和新的选型。
      </div>
      <label className="text-sm font-medium md:col-span-2">
        产品名称
        <input
          className="admin-input mt-1"
          defaultValue={initial.name}
          name="name"
          required
        />
      </label>
      <label className="text-sm font-medium md:col-span-3">
        公开来源（链接、日期、页码/表项）
        <textarea
          className="admin-input mt-1 min-h-24"
          defaultValue={initial.sourceReference ?? ""}
          name="sourceReference"
          placeholder="必须保留来源链接与日期；补齐采购原件页码或表项"
          required
        />
      </label>
      <label className="text-sm font-medium md:col-span-3">
        适用条件 / 说明
        <textarea
          className="admin-input mt-1 min-h-24"
          defaultValue={initial.description ?? ""}
          name="description"
          placeholder="保留公开资料中的适用条件；系列上限与单一配置规格分开记录"
        />
      </label>

      <fieldset className="rounded-xl border border-slate-200 p-3 md:col-span-3">
        <legend className="px-1 text-sm font-semibold">适用场景</legend>
        <div className="flex flex-wrap gap-3">
          {BUSINESS_SCENARIO_CODES.map((scenario) => (
            <label className="text-sm" key={scenario}>
              <input
                defaultChecked={initial.applicableScenarios.includes(
                  scenario,
                )}
                name="applicableScenarios"
                type="checkbox"
                value={scenario}
              />{" "}
              {getScenarioPresentation(scenario).label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid gap-3 rounded-xl border border-slate-200 p-3 md:col-span-3 md:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">
          可核实参数（未公开留空 → 待核实）
        </legend>
        {(
          [
            ["capacityKg", "额定载重 kg"],
            ["speedMps", "额定速度 m/s"],
            ["maxFloors", "最大楼层"],
            ["maxStops", "最大停靠站"],
            ["maxTravelM", "最大行程 m"],
            ["shaftWidthMm", "井道净宽 mm"],
            ["shaftDepthMm", "井道净深 mm"],
            ["pitDepthMm", "底坑深度 mm"],
            ["overheadMm", "顶层高度 mm"],
          ] as const
        ).map(([name, label]) => (
          <label className="text-sm" key={name}>
            {label}
            <input
              className="admin-input mt-1"
              defaultValue={initial.specification[name] ?? ""}
              min="1"
              name={name}
              step="any"
              type="number"
            />
          </label>
        ))}
        <label className="text-sm">
          机房类型
          <select
            className="admin-input mt-1"
            defaultValue={
              initial.specification.machineRoomType ?? "UNKNOWN"
            }
            name="machineRoomType"
          >
            <option value="UNKNOWN">待核实</option>
            <option value="MRL">无机房（MRL）</option>
            <option value="MR">有机房/小机房（MR）</option>
          </select>
        </label>
        <label className="text-sm">
          是否支持轮椅通行
          <select
            className="admin-input mt-1"
            defaultValue={
              initial.specification.supportsWheelchairAccess === true
                ? "true"
                : initial.specification.supportsWheelchairAccess ===
                    false
                  ? "false"
                  : "UNSPECIFIED"
            }
            name="supportsWheelchairAccess"
          >
            <option value="UNSPECIFIED">待核实</option>
            <option value="true">支持</option>
            <option value="false">不支持</option>
          </select>
        </label>
        <label className="text-sm md:col-span-2">
          轮椅通行来源依据（仅在有公开依据时填写）
          <input
            className="admin-input mt-1"
            defaultValue={
              initial.specification
                .wheelchairAccessSourceReference ?? ""
            }
            name="wheelchairAccessSourceReference"
            placeholder="来源链接/文档日期/原文依据"
          />
        </label>
      </fieldset>

      <fieldset className="grid gap-3 rounded-xl border border-slate-200 p-3 md:col-span-3 md:grid-cols-3">
        <legend className="px-1 text-sm font-semibold">
          公开价格参考（未公开留空 → 待核实）
        </legend>
        <p className="text-xs leading-5 text-slate-500 md:col-span-3">
          历史项目公开价只作原项目参考，不参与当前预算判断；当前可比报价需有明确的当前项目依据。
        </p>
        <label className="text-sm md:col-span-3">
          价格性质
          <select
            className="admin-input mt-1"
            defaultValue={initialPriceComparability}
            name="priceComparability"
          >
            <option value="HISTORICAL_PROJECT_REFERENCE">
              历史项目公开价（仅作参考，不参与当前预算对照）
            </option>
            <option value="CURRENT_COMPARABLE">
              当前可比报价（需可核对的当前项目依据）
            </option>
          </select>
        </label>
        <label className="text-sm">
          价格口径
          <select
            className="admin-input mt-1"
            defaultValue={initialFeeScope}
            name="priceScope"
          >
            <option value="UNSPECIFIED">未提供（待核实）</option>
            <option value="WHOLE_ITEM">
              整项价格（设备+安装及已声明范围）
            </option>
            <option value="EQUIPMENT_ONLY">设备价</option>
            <option value="INSTALLATION_ONLY">安装费</option>
            <option value="UNKNOWN">价格口径不明</option>
          </select>
        </label>
        <label className="text-sm">
          币种
          <input
            className="admin-input mt-1"
            defaultValue={initial.price?.currency ?? "CNY"}
            name="currency"
          />
        </label>
        <label className="text-sm">
          地区
          <input
            className="admin-input mt-1"
            defaultValue={initial.price?.region ?? ""}
            name="priceRegion"
            placeholder="如：浙江省衢州市"
          />
        </label>
        {(
          [
            ["equipmentPriceAmount", "设备价（元）"],
            ["installationFeeAmount", "安装费（元）"],
            ["wholeItemPriceAmount", "整项价格（元）"],
          ] as const
        ).map(([name, label]) => (
          <label className="text-sm" key={name}>
            {label}
            <input
              className="admin-input mt-1"
              defaultValue={initial.price?.[name] ?? ""}
              min="0"
              name={name}
              step="1"
              type="number"
            />
          </label>
        ))}
        <label className="text-sm md:col-span-3">
          价格来源说明（项目、日期、页码/表项、链接、费用范围）
          <textarea
            className="admin-input mt-1 min-h-24"
            defaultValue={initial.price?.sourceReference ?? ""}
            name="priceSourceReference"
            placeholder="必须保留日期与来源链接；写明设备费、安装费和费用范围页码或表项"
          />
        </label>
      </fieldset>

      {message ? (
        <p className="text-sm text-cyan-900 md:col-span-3">
          {message}
        </p>
      ) : null}
      <button
        className="admin-button md:col-span-3"
        disabled={pending}
        type="submit"
      >
        {pending ? "正在保存…" : "保存修改并退回待审核"}
      </button>
    </form>
  );
}
