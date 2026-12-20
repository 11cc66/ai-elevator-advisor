import type { PriceScope } from "../../../../../packages/selection-engine/src/index";

import type { CatalogProductRecord } from "./types";

const PRICE_SCOPE_LABELS: Record<PriceScope, string> = {
  EQUIPMENT_ONLY: "设备价（未含安装及整项费用）",
  INSTALLATION_ONLY: "安装费（未含设备及整项费用）",
  WHOLE_ITEM: "整项价格（设备、安装及已声明范围）",
  UNKNOWN: "价格口径或范围待核实",
};

export function catalogStatusLabel(
  status: CatalogProductRecord["verificationStatus"],
): string {
  if (status === "UNVERIFIED") {
    return "待审核";
  }
  if (status === "VERIFIED") {
    return "已审核";
  }
  if (status === "EXPIRED") {
    return "已过期";
  }
  return "DEMO_MOCK";
}

export function catalogPriceScopeLabel(
  scope?: PriceScope | null,
): string {
  return PRICE_SCOPE_LABELS[scope ?? "UNKNOWN"];
}

export function formatCatalogMoney(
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

export function catalogMachineRoomLabel(
  value?: string | null,
): string {
  if (value === "MRL") {
    return "无机房（MRL）";
  }
  if (value === "MR") {
    return "有机房/小机房（MR）";
  }
  return "待核实";
}

export function catalogWheelchairLabel(
  specification: CatalogProductRecord["specification"],
): string {
  if (specification.supportsWheelchairAccess === true) {
    return specification.wheelchairAccessSourceReference?.trim()
      ? "有来源支持"
      : "声明支持（来源待核实）";
  }
  if (specification.supportsWheelchairAccess === false) {
    return "不支持";
  }
  return "待核实";
}

export function catalogPriceSummary(
  price: CatalogProductRecord["price"],
): string {
  if (!price) {
    return "待核实";
  }
  const region = price.region?.trim() || "地区待核实";
  if (price.wholeItemPriceAmount !== undefined) {
    return `整项 ${formatCatalogMoney(
      price.wholeItemPriceAmount,
      price.currency,
    )}（${region}）`;
  }
  if (price.equipmentPriceAmount !== undefined) {
    return `设备 ${formatCatalogMoney(
      price.equipmentPriceAmount,
      price.currency,
    )}（${region}）`;
  }
  if (price.installationFeeAmount !== undefined) {
    return `安装 ${formatCatalogMoney(
      price.installationFeeAmount,
      price.currency,
    )}（${region}）`;
  }
  if (price.minimumAmount !== undefined) {
    return `参考 ${formatCatalogMoney(
      price.minimumAmount,
      price.currency,
    )} 起（${region}）`;
  }
  return "待核实";
}

export function catalogSourceLines(
  product: CatalogProductRecord,
): string[] {
  return [...new Set(product.sourceReferences.filter(Boolean))];
}
