import type {
  QuoteDraftLineCategory,
  QuoteDraftLineInput,
} from "@elevator/contracts";

export const QUOTE_DRAFT_CATEGORY_ORDER = [
  "EQUIPMENT",
  "INSTALLATION",
  "CIVIL_SHAFT",
  "TAX",
] as const satisfies readonly QuoteDraftLineCategory[];

export interface NormalizedQuoteDraftLine {
  category: QuoteDraftLineCategory;
  description: string;
  amountMinor: number;
  sortOrder: number;
}

export interface QuoteDraftTotals {
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
}

export class QuoteDraftValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteDraftValidationError";
  }
}

export function parseYuanToMinor(value: string): number {
  const match = /^(?:0|[1-9]\d{0,6})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) {
    throw new QuoteDraftValidationError(
      "金额必须是最多两位小数的非负人民币金额。",
    );
  }
  const [yuanPart, decimalPart = ""] = value.trim().split(".");
  const yuan = Number(yuanPart);
  const cents = Number(decimalPart.padEnd(2, "0"));
  const amountMinor = yuan * 100 + cents;
  if (!Number.isSafeInteger(amountMinor) || amountMinor > 1_000_000_000) {
    throw new QuoteDraftValidationError("单项金额超过演示报价上限。");
  }
  return amountMinor;
}

export function normalizeQuoteDraftLines(
  lines: QuoteDraftLineInput[],
): NormalizedQuoteDraftLine[] {
  const byCategory = new Map<QuoteDraftLineCategory, QuoteDraftLineInput>();
  for (const line of lines) {
    if (byCategory.has(line.category)) {
      throw new QuoteDraftValidationError(
        "同一费用分类只能提供一项。",
      );
    }
    byCategory.set(line.category, line);
  }
  if (byCategory.size !== QUOTE_DRAFT_CATEGORY_ORDER.length) {
    throw new QuoteDraftValidationError(
      "设备、安装、土建或井道、税费必须各提供一项。",
    );
  }

  return QUOTE_DRAFT_CATEGORY_ORDER.map((category, index) => {
    const line = byCategory.get(category);
    if (!line) {
      throw new QuoteDraftValidationError("报价费用分类不完整。");
    }
    const description = line.description.trim();
    if (!description) {
      throw new QuoteDraftValidationError("请填写费用说明。");
    }
    return {
      category,
      description,
      amountMinor: parseYuanToMinor(line.amountYuan),
      sortOrder: index + 1,
    };
  });
}

export function calculateQuoteDraftTotals(
  lines: NormalizedQuoteDraftLine[],
): QuoteDraftTotals {
  let subtotalAmountMinor = 0n;
  let taxAmountMinor = 0n;
  for (const line of lines) {
    if (line.category === "TAX") {
      taxAmountMinor += BigInt(line.amountMinor);
    } else {
      subtotalAmountMinor += BigInt(line.amountMinor);
    }
  }
  const totalAmountMinor = subtotalAmountMinor + taxAmountMinor;
  if (
    subtotalAmountMinor > 2_000_000_000n ||
    taxAmountMinor > 1_000_000_000n ||
    totalAmountMinor > 2_000_000_000n
  ) {
    throw new QuoteDraftValidationError(
      "报价总额超过演示草稿上限，请拆分或核对费用。",
    );
  }
  return {
    subtotalAmountMinor: Number(subtotalAmountMinor),
    taxAmountMinor: Number(taxAmountMinor),
    totalAmountMinor: Number(totalAmountMinor),
  };
}

