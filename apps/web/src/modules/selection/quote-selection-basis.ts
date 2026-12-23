import type { PriceScope } from "../../../../../packages/selection-engine/src/index";
import {
  catalogPriceScopeLabel,
  isHistoricalProjectPriceScope,
} from "@/modules/mvp/catalog-presentation";
import {
  getRecommendationTypePresentation,
  type BadgeTone,
} from "@/modules/workbench/presentation";

export const QUOTE_LEGACY_CONFIGURATION_CODE_LABEL =
  "历史记录未登记配置";

export const QUOTE_HISTORICAL_SOURCE_LINK_LABEL = "查看来源链接";

export const QUOTE_HISTORICAL_SOURCE_MISSING_LABEL =
  "来源链接未登记";

export const QUOTE_SELECTION_BASIS_DISCLAIMER =
  "以上为报价绑定选型快照中的候选配置，不默认采用其中任一配置，也不构成正式报价或工程适配结论；不会从实时产品目录回填。报价金额仍以销售填写并经审核发布的费用明细为准。";

export interface QuoteSelectionBasisRun {
  id: string;
  projectId?: string;
  requirementId: string;
  status: string;
  rulesVersion: string;
  result: unknown;
  inputSnapshot?: unknown;
  requirement?: {
    version?: number | null;
  } | null;
}

export interface QuoteSelectionBasisCandidate {
  key: string;
  group: string;
  groupLabel: string;
  groupTone: BadgeTone;
  productId: string | null;
  productName: string | null;
  manufacturer: string | null;
  brand: string;
  modelCode: string;
  configurationCode: string | null;
  configurationCodeLabel: string;
  specificationVersion: number | null;
  specificationVersionLabel: string;
  priceScope: PriceScope | null;
  priceScopeLabel: string;
  historicalProjectPrice: boolean;
  historicalSourceUrl: string | null;
  selectable: boolean;
  unselectableReason: string | null;
}

export interface QuoteSelectionBasis {
  availability: "AVAILABLE" | "UNAVAILABLE";
  unavailableReason: string | null;
  selectionRunId: string;
  requirementId: string | null;
  requirementVersion: number | null;
  selectionStatus: string | null;
  rulesVersion: string | null;
  candidates: QuoteSelectionBasisCandidate[];
  disclaimer: string;
}

const CANDIDATE_GROUPS = [
  {
    resultKey: "recommendations",
    fallbackLabel: "首选方案",
    fallbackTone: "success",
    excluded: false,
  },
  {
    resultKey: "alternatives",
    fallbackLabel: "备选方案",
    fallbackTone: "info",
    excluded: false,
  },
  {
    resultKey: "improvementCandidates",
    fallbackLabel: "值得比较候选",
    fallbackTone: "warning",
    excluded: false,
  },
  {
    resultKey: "overBudgetCandidates",
    fallbackLabel: "预算外对照",
    fallbackTone: "warning",
    excluded: false,
  },
  {
    resultKey: "unmetCandidates",
    fallbackLabel: "不满足需求",
    fallbackTone: "danger",
    excluded: false,
  },
  {
    resultKey: "unknownCandidates",
    fallbackLabel: "关键规格未知",
    fallbackTone: "warning",
    excluded: false,
  },
  {
    resultKey: "budgetUnknownCandidates",
    fallbackLabel: "总预算暂不可判断",
    fallbackTone: "neutral",
    excluded: false,
  },
  {
    resultKey: "excludedCandidates",
    fallbackLabel: "尺寸冲突，已排除",
    fallbackTone: "danger",
    excluded: true,
  },
] as const satisfies ReadonlyArray<{
  resultKey: string;
  fallbackLabel: string;
  fallbackTone: BadgeTone;
  excluded: boolean;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

function parsePriceScope(value: string | null): PriceScope | null {
  switch (value) {
    case "EQUIPMENT_ONLY":
      return "EQUIPMENT_ONLY";
    case "INSTALLATION_ONLY":
      return "INSTALLATION_ONLY";
    case "WHOLE_ITEM":
      return "WHOLE_ITEM";
    case "UNKNOWN":
      return "UNKNOWN";
    case "HISTORICAL_PROJECT_EQUIPMENT_ONLY":
      return "HISTORICAL_PROJECT_EQUIPMENT_ONLY";
    case "HISTORICAL_PROJECT_INSTALLATION_ONLY":
      return "HISTORICAL_PROJECT_INSTALLATION_ONLY";
    case "HISTORICAL_PROJECT_WHOLE_ITEM":
      return "HISTORICAL_PROJECT_WHOLE_ITEM";
    case "HISTORICAL_PROJECT_UNKNOWN":
      return "HISTORICAL_PROJECT_UNKNOWN";
    default:
      return null;
  }
}

const HTTP_URL_PATTERN =
  /https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/gi;

function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : null;
}

function collectPriceSourceTexts(input: {
  product: Record<string, unknown>;
  snapshotProduct: Record<string, unknown> | undefined;
  productPrice: Record<string, unknown> | null;
  snapshotPrice: Record<string, unknown> | null;
}): string[] {
  const texts: string[] = [];
  const add = (value: unknown) => {
    const text = readText(value);
    if (text) {
      texts.push(text);
    }
  };
  add(input.productPrice?.sourceReference);
  add(input.snapshotPrice?.sourceReference);
  add(input.product.priceSourceReference);
  add(input.snapshotProduct?.priceSourceReference);
  return texts;
}

function extractSafeHttpSourceUrl(texts: readonly string[]): string | null {
  for (const text of texts) {
    const matches = text.match(HTTP_URL_PATTERN);
    if (!matches) {
      continue;
    }
    for (const rawMatch of matches) {
      const candidateUrl = rawMatch.replace(/[.,;!?]+$/g, "");
      try {
        const parsed = new URL(candidateUrl);
        if (
          (parsed.protocol !== "http:" &&
            parsed.protocol !== "https:") ||
          parsed.username ||
          parsed.password
        ) {
          continue;
        }
        return parsed.href;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function buildInputProductIndex(
  inputSnapshot: unknown,
): Map<string, Record<string, unknown>> {
  const index = new Map<string, Record<string, unknown>>();
  const snapshot = asRecord(inputSnapshot);
  const products = Array.isArray(snapshot?.products)
    ? snapshot.products
    : [];
  for (const raw of products) {
    const product = asRecord(raw);
    const productId = readString(product?.productId);
    if (product && productId) {
      index.set(productId, product);
    }
  }
  return index;
}

function buildCandidate(input: {
  raw: unknown;
  group: (typeof CANDIDATE_GROUPS)[number];
  index: number;
  inputProducts: Map<string, Record<string, unknown>>;
}): QuoteSelectionBasisCandidate | null {
  const candidate = asRecord(input.raw);
  const product = asRecord(candidate?.product);
  if (!candidate || !product) {
    return null;
  }
  const productId = readString(product.productId);
  const snapshotProduct = productId
    ? input.inputProducts.get(productId)
    : undefined;
  const recommendationType = readString(candidate.recommendationType);
  const recommendationPresentation = recommendationType
    ? getRecommendationTypePresentation(recommendationType)
    : null;
  const groupLabel = input.group.excluded
    ? candidate.exclusionReason === "SITE_DIMENSION_CONFLICT"
      ? "尺寸冲突，已排除"
      : input.group.fallbackLabel
    : (recommendationPresentation?.label ?? input.group.fallbackLabel);
  const groupTone = input.group.excluded
    ? "danger"
    : (recommendationPresentation?.tone ?? input.group.fallbackTone);

  const brand =
    readString(product.brand) ??
    readString(snapshotProduct?.brand) ??
    "品牌未登记";
  const modelCode =
    readString(product.modelCode) ??
    readString(snapshotProduct?.modelCode) ??
    "型号未登记";
  const configurationCode =
    readString(product.configurationCode) ??
    readString(snapshotProduct?.configurationCode);
  const specificationVersion =
    readFiniteNumber(product.specificationVersion) ??
    readFiniteNumber(snapshotProduct?.specificationVersion);

  const productPrice = asRecord(product.price);
  const snapshotPrice = asRecord(snapshotProduct?.price);
  const budgetComparison = asRecord(candidate.budgetComparison);
  const rawPriceScope =
    readString(productPrice?.priceScope) ??
    readString(budgetComparison?.priceScope) ??
    readString(snapshotPrice?.priceScope);
  const priceScope = parsePriceScope(rawPriceScope);
  const historicalProjectPrice =
    isHistoricalProjectPriceScope(priceScope);
  const historicalSourceUrl = historicalProjectPrice
    ? extractSafeHttpSourceUrl(
        collectPriceSourceTexts({
          product,
          snapshotProduct,
          productPrice,
          snapshotPrice,
        }),
      )
    : null;
  const identityReady =
    productId !== null &&
    brand !== "品牌未登记" &&
    modelCode !== "型号未登记" &&
    specificationVersion !== null &&
    Number.isInteger(specificationVersion) &&
    specificationVersion > 0;
  let unselectableReason: string | null = null;
  if (input.group.resultKey === "excludedCandidates") {
    unselectableReason =
      "尺寸冲突或已排除，不能作为报价采用配置。";
  } else if (input.group.resultKey === "unmetCandidates") {
    unselectableReason =
      "明确不满足已记录需求，不能作为报价采用配置。";
  } else if (!identityReady) {
    unselectableReason =
      "快照缺少可核验的候选 ID、品牌、型号或规格版本，不能选择。";
  }

  return {
    key: `${input.group.resultKey}-${productId ?? "unknown"}-${input.index}`,
    group: input.group.resultKey,
    groupLabel,
    groupTone,
    productId,
    productName: readString(product.name),
    manufacturer: readString(product.manufacturer),
    brand,
    modelCode,
    configurationCode,
    configurationCodeLabel:
      configurationCode ?? QUOTE_LEGACY_CONFIGURATION_CODE_LABEL,
    specificationVersion,
    specificationVersionLabel:
      specificationVersion === null
        ? "规格版本未登记"
        : `规格版本 v${specificationVersion}`,
    priceScope,
    priceScopeLabel:
      priceScope === null
        ? "价格口径未登记"
        : catalogPriceScopeLabel(priceScope),
    historicalProjectPrice,
    historicalSourceUrl,
    selectable: unselectableReason === null,
    unselectableReason,
  };
}

function buildUnavailable(input: {
  selectionRunId: string;
  reason: string;
  requirementId: string | null;
  requirementVersion: number | null;
  selectionStatus: string | null;
  rulesVersion: string | null;
}): QuoteSelectionBasis {
  return {
    availability: "UNAVAILABLE",
    unavailableReason: input.reason,
    selectionRunId: input.selectionRunId,
    requirementId: input.requirementId,
    requirementVersion: input.requirementVersion,
    selectionStatus: input.selectionStatus,
    rulesVersion: input.rulesVersion,
    candidates: [],
    disclaimer: QUOTE_SELECTION_BASIS_DISCLAIMER,
  };
}

export function buildQuoteSelectionBasis(input: {
  run: QuoteSelectionBasisRun | null;
  selectionRunId: string;
  requirementId?: string | null;
  requirementVersion?: number | null;
}): QuoteSelectionBasis {
  const unavailableBase = {
    selectionRunId: input.selectionRunId,
    requirementId:
      input.requirementId ?? input.run?.requirementId ?? null,
    requirementVersion:
      input.requirementVersion ??
      input.run?.requirement?.version ??
      null,
    selectionStatus: input.run?.status ?? null,
    rulesVersion: input.run?.rulesVersion ?? null,
  };
  if (!input.run) {
    return buildUnavailable({
      ...unavailableBase,
      reason:
        "未找到报价绑定的选型快照；不会从实时产品目录回填。",
    });
  }
  if (input.run.id !== input.selectionRunId) {
    return buildUnavailable({
      ...unavailableBase,
      reason:
        "报价绑定的选型运行标识不一致，选型依据暂不可用。",
    });
  }
  if (
    input.requirementId &&
    input.run.requirementId !== input.requirementId
  ) {
    return buildUnavailable({
      ...unavailableBase,
      reason:
        "报价绑定的选型运行与需求不一致，选型依据暂不可用。",
    });
  }
  const result = asRecord(input.run.result);
  if (!result) {
    return buildUnavailable({
      ...unavailableBase,
      reason:
        "报价绑定的选型快照缺少选型结果，选型依据暂不可用。",
    });
  }

  const inputProducts = buildInputProductIndex(
    input.run.inputSnapshot,
  );
  const candidates: QuoteSelectionBasisCandidate[] = [];
  for (const group of CANDIDATE_GROUPS) {
    const resultValue = result[group.resultKey];
    const list: readonly unknown[] = Array.isArray(resultValue)
      ? resultValue
      : [];
    list.forEach((raw, index) => {
      const candidate = buildCandidate({
        raw,
        group,
        index,
        inputProducts,
      });
      if (candidate) {
        candidates.push(candidate);
      }
    });
  }

  return {
    availability: "AVAILABLE",
    unavailableReason: null,
    selectionRunId: input.selectionRunId,
    requirementId: input.run.requirementId,
    requirementVersion:
      input.requirementVersion ??
      input.run.requirement?.version ??
      null,
    selectionStatus: input.run.status,
    rulesVersion: input.run.rulesVersion,
    candidates,
    disclaimer: QUOTE_SELECTION_BASIS_DISCLAIMER,
  };
}
