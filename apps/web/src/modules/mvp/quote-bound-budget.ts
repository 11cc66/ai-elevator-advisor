export interface QuoteBoundBudget {
  requirementId: string;
  requirementVersion: number;
  budgetMinYuan: number | null;
  budgetMaxYuan: number | null;
}

function budgetYuan(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 1_000_000_000
    ? value
    : null;
}

/** Old SQL receipts and invalid metadata mean unknown, never a latest-budget fallback. */
export function parseQuoteBoundBudget(value: unknown): QuoteBoundBudget | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (
    typeof data.requirementId !== "string" || !data.requirementId ||
    typeof data.requirementVersion !== "number" ||
    !Number.isSafeInteger(data.requirementVersion) || data.requirementVersion < 1
  ) return null;
  const min = budgetYuan(data.budgetMinYuan);
  const max = budgetYuan(data.budgetMaxYuan);
  if (min !== null && max !== null && min > max) {
    return { requirementId: data.requirementId, requirementVersion: data.requirementVersion, budgetMinYuan: null, budgetMaxYuan: null };
  }
  return { requirementId: data.requirementId, requirementVersion: data.requirementVersion, budgetMinYuan: min, budgetMaxYuan: max };
}

export function resolveSalesQuoteBoundBudget(input: {
  projectId: string;
  requirementId: string;
  requirementVersion: number;
  requirement: { id: string; projectId: string; version: number; fields: { budgetMin?: unknown; budgetMax?: unknown } } | null;
}): QuoteBoundBudget | null {
  const row = input.requirement;
  if (!row || row.id !== input.requirementId || row.projectId !== input.projectId || row.version !== input.requirementVersion) return null;
  return parseQuoteBoundBudget({
    requirementId: row.id, requirementVersion: row.version,
    budgetMinYuan: row.fields.budgetMin, budgetMaxYuan: row.fields.budgetMax,
  });
}

export function describeQuoteBoundBudget(budget: QuoteBoundBudget | null | undefined): string {
  const yuan = (amount: number) => new Intl.NumberFormat("zh-CN", {
    style: "currency", currency: "CNY", maximumFractionDigits: 0,
  }).format(amount);
  if (!budget) return "未能核实本版报价对应的预算";
  const { budgetMinYuan: min, budgetMaxYuan: max } = budget;
  if (min !== null && max !== null) return min === max ? yuan(max) : `${yuan(min)}–${yuan(max)}`;
  if (max !== null) return `上限 ${yuan(max)}`;
  if (min !== null) return `下限 ${yuan(min)}`;
  return "本版报价对应的需求尚未填写预算";
}

export const QUOTE_BUDGET_NOT_COMPARABLE = "当前报价与预算的费用范围尚未核实，暂不可比较。";
