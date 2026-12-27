import {
  describeQuoteBoundBudget, QUOTE_BUDGET_NOT_COMPARABLE, type QuoteBoundBudget,
} from "@/modules/mvp/quote-bound-budget";

export function QuoteBoundBudgetSummary({ budget, totalAmountMinor, currency }: {
  budget: QuoteBoundBudget | null | undefined;
  totalAmountMinor: number;
  currency: string;
}) {
  const quoteAmount = currency === "CNY"
    ? new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" }).format(totalAmountMinor / 100)
    : `${currency} ${(totalAmountMinor / 100).toFixed(2)}`;
  return (
    <section
      className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700"
      data-quote-budget-comparison
      data-quote-budget-comparison-state="NOT_COMPARABLE"
    >
      <p className="font-medium">本版报价对应预算：{describeQuoteBoundBudget(budget)}</p>
      {budget ? <p className="text-xs text-slate-600">需求版本 v{budget.requirementVersion}</p> : null}
      <p className="mt-1">本版报价总额：{quoteAmount}</p>
      <p className="mt-1">{QUOTE_BUDGET_NOT_COMPARABLE}</p>
    </section>
  );
}
