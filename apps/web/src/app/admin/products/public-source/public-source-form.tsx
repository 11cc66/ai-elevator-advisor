"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import {
  toHistoricalProjectPriceScope,
  type FeePriceScope,
} from "@/modules/mvp/catalog-presentation";
import {
  BUSINESS_SCENARIO_CODES,
  getScenarioPresentation,
} from "@/modules/workbench/presentation";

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

export function PublicSourceCandidateForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    const form = new FormData(event.currentTarget);
    const sourceUrl = String(form.get("sourceUrl") ?? "").trim();
    const sourceDate = String(form.get("sourceDate") ?? "").trim();
    const sourceCitation = optionalText(form, "sourceCitation");
    if (!/^https?:\/\//i.test(sourceUrl)) {
      setMessage("来源链接必须以 http:// 或 https:// 开头。");
      setPending(false);
      return;
    }
    if (!sourceDate) {
      setMessage("请填写来源日期；页面未标注时请写明“未标注发布日期”及核对日期。");
      setPending(false);
      return;
    }

    const priceComparabilityRaw = String(
      form.get("priceComparability") ??
        "HISTORICAL_PROJECT_REFERENCE",
    );
    const priceScopeRaw = String(form.get("priceScope") ?? "UNSPECIFIED");
    const priceRegion = optionalText(form, "priceRegion");
    const priceProjectAndScope = optionalText(
      form,
      "priceProjectAndScope",
    );
    const priceSourceUrl = optionalText(form, "priceSourceUrl");
    const priceSourceDate = optionalText(form, "priceSourceDate");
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
      priceProjectAndScope !== undefined ||
      priceSourceUrl !== undefined ||
      priceSourceDate !== undefined ||
      equipmentPriceAmount !== undefined ||
      installationFeeAmount !== undefined ||
      wholeItemPriceAmount !== undefined;
    if (
      hasPriceInput &&
      (priceScopeRaw === "UNSPECIFIED" ||
        !priceRegion ||
        !priceProjectAndScope ||
        !priceSourceUrl ||
        !priceSourceDate ||
        !/^https?:\/\//i.test(priceSourceUrl))
    ) {
      setMessage(
        "填写价格时必须同时保留费用口径、地区、项目/费用说明、来源链接和来源日期；未公开价格请全部留空。",
      );
      setPending(false);
      return;
    }
    const effectivePriceScope =
      hasPriceInput && priceScopeRaw !== "UNSPECIFIED"
        ? priceComparabilityRaw === "CURRENT_COMPARABLE"
          ? (priceScopeRaw as FeePriceScope)
          : toHistoricalProjectPriceScope(
              priceScopeRaw as FeePriceScope,
            )
        : undefined;

    const wheelchairRaw = String(
      form.get("supportsWheelchairAccess") ?? "UNSPECIFIED",
    );
    const wheelchairAccessSourceReference = optionalText(
      form,
      "wheelchairAccessSourceReference",
    );
    const machineRoomType = String(
      form.get("machineRoomType") ?? "UNKNOWN",
    );
    const applicableScenarios = [...form.getAll("applicableScenarios")].map(
      String,
    );
    if (applicableScenarios.length === 0) {
      setMessage("至少选择一个适用场景。");
      setPending(false);
      return;
    }

    const sourceReference =
      `公开资料：${sourceUrl}；来源日期：${sourceDate}` +
      (sourceCitation
        ? `；页码/表项：${sourceCitation}`
        : "");
    const payload = {
      manufacturerName: String(
        form.get("manufacturerName") ?? "",
      ).trim(),
      brandName: String(form.get("brandName") ?? "").trim(),
      modelCode: String(form.get("modelCode") ?? "").trim(),
      configurationCode: String(
        form.get("configurationCode") ?? "",
      ).trim(),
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
        machineRoomType,
        supportsWheelchairAccess:
          wheelchairRaw === "true"
            ? true
            : wheelchairRaw === "false"
              ? false
              : undefined,
        wheelchairAccessSourceReference,
      },
      ...(hasPriceInput
        ? {
            price: {
              currency: String(
                form.get("currency") ?? "CNY",
              ).trim() || "CNY",
              region: priceRegion ?? "",
              priceScope: effectivePriceScope,
              equipmentPriceAmount,
              installationFeeAmount,
              wholeItemPriceAmount,
              validityStatus: "VALID",
              sourceReference:
                `公开价格：${priceProjectAndScope}；地区：${priceRegion}；` +
                `日期：${priceSourceDate}；来源：${priceSourceUrl}；` +
                "仅按记录的项目、地区和费用口径参考，不视为通用报价。",
            },
          }
        : {}),
    };

    try {
      const response = await fetch("/api/admin/catalog/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as
        | { productId?: string; error?: { message?: string } }
        | null;
      if (!response.ok || !body?.productId) {
        throw new Error(body?.error?.message ?? "公开资料候选保存失败。");
      }
      router.push(`/admin/products/${body.productId}`);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "公开资料候选保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 md:grid-cols-3"
      data-public-source-form
      onSubmit={submit}
    >
      <label className="text-sm font-medium">
        厂商名称
        <input
          className="admin-input mt-1"
          name="manufacturerName"
          placeholder="公开资料中的制造商"
          required
        />
      </label>
      <label className="text-sm font-medium">
        品牌
        <input
          className="admin-input mt-1"
          name="brandName"
          placeholder="公开资料中的品牌"
          required
        />
      </label>
      <label className="text-sm font-medium">
        型号
        <input
          className="admin-input mt-1"
          name="modelCode"
          placeholder="型号/系列名称"
          required
        />
      </label>
      <label className="text-sm font-medium md:col-span-2">
        产品名称
        <input
          className="admin-input mt-1"
          name="name"
          placeholder="公开资料中的产品名称"
          required
        />
      </label>
      <label className="text-sm font-medium">
        配置标识
        <input
          className="admin-input mt-1"
          name="configurationCode"
          placeholder="同品牌同型号内唯一，如 MRL-630KG-1.0MPS-6/5/5"
          required
        />
      </label>
      <label className="text-sm font-medium">
        来源链接
        <input
          className="admin-input mt-1"
          name="sourceUrl"
          placeholder="https://..."
          required
          type="url"
        />
      </label>
      <label className="text-sm font-medium">
        来源日期
        <input
          className="admin-input mt-1"
          name="sourceDate"
          placeholder="YYYY-MM-DD；未标注请写明核对日期"
          required
        />
      </label>
      <label className="text-sm font-medium">
        页码 / 表项 / 原文摘录
        <input
          className="admin-input mt-1"
          name="sourceCitation"
          placeholder="如：报价文件第3页《开标一览表》设备费第1项"
        />
      </label>
      <label className="text-sm font-medium md:col-span-2">
        适用条件 / 说明
        <textarea
          className="admin-input mt-1 min-h-20"
          name="description"
          placeholder="保留公开资料中的适用条件；未公开信息不要猜测"
        />
      </label>

      <fieldset className="rounded-xl border border-slate-200 p-3 md:col-span-3">
        <legend className="px-1 text-sm font-semibold">适用场景</legend>
        <div className="flex flex-wrap gap-3">
          {BUSINESS_SCENARIO_CODES.map((scenario) => (
            <label className="text-sm" key={scenario}>
              <input
                defaultChecked={scenario === "OLD_BUILDING_ADDITION"}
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
        {[
          ["capacityKg", "额定载重 kg"],
          ["speedMps", "额定速度 m/s"],
          ["maxFloors", "最大楼层"],
          ["maxStops", "最大停靠站"],
          ["maxTravelM", "最大行程 m"],
          ["shaftWidthMm", "井道净宽 mm"],
          ["shaftDepthMm", "井道净深 mm"],
          ["pitDepthMm", "底坑深度 mm"],
          ["overheadMm", "顶层高度 mm"],
        ].map(([name, label]) => (
          <label className="text-sm" key={name}>
            {label}
            <input
              className="admin-input mt-1"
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
            defaultValue="UNKNOWN"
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
            defaultValue="UNSPECIFIED"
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
          如填写公开中标价，必须保留项目、地区、费用口径、日期和来源；历史项目公开价不参与当前预算判断，当前可比报价需有明确的当前项目依据。
        </p>
        <label className="text-sm md:col-span-3">
          价格性质
          <select
            className="admin-input mt-1"
            defaultValue="HISTORICAL_PROJECT_REFERENCE"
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
            defaultValue="UNSPECIFIED"
            name="priceScope"
          >
            <option value="UNSPECIFIED">未提供（待核实）</option>
            <option value="WHOLE_ITEM">整项价格（设备+安装及已声明范围）</option>
            <option value="EQUIPMENT_ONLY">设备价</option>
            <option value="INSTALLATION_ONLY">安装费</option>
            <option value="UNKNOWN">价格口径不明</option>
          </select>
        </label>
        <label className="text-sm">
          币种
          <input
            className="admin-input mt-1"
            defaultValue="CNY"
            name="currency"
          />
        </label>
        <label className="text-sm">
          地区
          <input
            className="admin-input mt-1"
            name="priceRegion"
            placeholder="如：浙江省衢州市"
          />
        </label>
        {[
          ["equipmentPriceAmount", "设备价（元）"],
          ["installationFeeAmount", "安装费（元）"],
          ["wholeItemPriceAmount", "整项价格（元）"],
        ].map(([name, label]) => (
          <label className="text-sm" key={name}>
            {label}
            <input
              className="admin-input mt-1"
              min="0"
              name={name}
              step="1"
              type="number"
            />
          </label>
        ))}
        <label className="text-sm md:col-span-3">
          项目 / 费用口径说明
          <input
            className="admin-input mt-1"
            name="priceProjectAndScope"
            placeholder="如：2024年度衢州市...项目公开中标价；设备费+安装费；其他费用已包含；非通用报价"
          />
        </label>
        <label className="text-sm">
          价格来源链接
          <input
            className="admin-input mt-1"
            name="priceSourceUrl"
            placeholder="https://..."
          />
        </label>
        <label className="text-sm">
          价格来源日期
          <input
            className="admin-input mt-1"
            name="priceSourceDate"
            placeholder="YYYY-MM-DD"
          />
        </label>
      </fieldset>

      {message ? (
        <p className="text-sm text-rose-800 md:col-span-3">{message}</p>
      ) : null}
      <button
        className="admin-button md:col-span-3"
        disabled={pending}
        type="submit"
      >
        {pending ? "正在保存…" : "保存为待审核公开资料候选"}
      </button>
    </form>
  );
}
