import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { describeQuoteBoundBudget, parseQuoteBoundBudget, QUOTE_BUDGET_NOT_COMPARABLE, resolveSalesQuoteBoundBudget } from "../src/modules/mvp/quote-bound-budget";

const bound = {
  id: "req-36", projectId: "p1", version: 3,
  fields: { budgetMin: 350_000, budgetMax: 360_000 },
};
const context = { projectId: "p1", requirementId: "req-36", requirementVersion: 3 };

describe("quote bound budget display", () => {
  it("uses the exact bound requirement, not the customer's latest budget", () => {
    const result = resolveSalesQuoteBoundBudget({ ...context, requirement: bound });
    expect(result).toEqual({ requirementId: "req-36", requirementVersion: 3, budgetMinYuan: 350_000, budgetMaxYuan: 360_000 });
    expect(describeQuoteBoundBudget(result)).toContain("360,000");
    expect(resolveSalesQuoteBoundBudget({
      ...context, requirement: { ...bound, id: "req-60", version: 4, fields: { budgetMax: 600_000 } },
    })).toBeNull();
    expect(resolveSalesQuoteBoundBudget({ ...context, requirement: { ...bound, version: 4 } })).toBeNull();
  });
  it("fails closed for absent, foreign-project, or malformed data", () => {
    expect(resolveSalesQuoteBoundBudget({ ...context, requirement: null })).toBeNull();
    expect(resolveSalesQuoteBoundBudget({ ...context, requirement: { ...bound, projectId: "p2" } })).toBeNull();
    expect(parseQuoteBoundBudget(undefined)).toBeNull();
    expect(parseQuoteBoundBudget({ requirementId: "req-36", requirementVersion: "3", budgetMaxYuan: 360_000 })).toBeNull();
    expect(parseQuoteBoundBudget({ requirementId: "req-36", requirementVersion: 3, budgetMinYuan: 400_000, budgetMaxYuan: 360_000 })).toMatchObject({ budgetMinYuan: null, budgetMaxYuan: null });
    expect(parseQuoteBoundBudget({ requirementId: "req-36", requirementVersion: 3, budgetMaxYuan: "360000" })).toMatchObject({ budgetMaxYuan: null });
  });
  it("preserves valid zero and explicitly disclaims range comparison", () => {
    const zero = parseQuoteBoundBudget({ requirementId: "req0", requirementVersion: 1, budgetMaxYuan: 0 });
    expect(describeQuoteBoundBudget(zero)).toContain("0");
    expect(QUOTE_BUDGET_NOT_COMPARABLE).toContain("暂不可比较");
  });
  it("preserves SQL 50's entire read body except the bound-budget property", () => {
    const directory = resolve(__dirname, "../../../docs/operations/sales-handoff-persistent-binding-r1");
    const oldSql = readFileSync(resolve(directory, "50-customer-quote-confirmation-candidate.sql"), "utf8");
    const candidate = readFileSync(resolve(directory, "69-customer-quote-bound-budget-candidate.sql"), "utf8");
    const extract = (sql: string) => {
      const start = sql.indexOf("CREATE OR REPLACE FUNCTION sales_command.app_get_customer_quote_publication_v1(");
      return sql.slice(start, sql.indexOf("$fn$;", start) + 5);
    };
    const body = extract(candidate);
    const start = body.indexOf("      'boundRequirement',(");
    const end = body.indexOf("      'subtotalAmountMinor'", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(body.slice(0, start) + body.slice(end)).toBe(extract(oldSql));
    expect(body.slice(start, end)).toContain('br."projectId"=draft."projectId"');
    expect(body.slice(start, end)).toContain('draft."requirementId"=pub."requirementId"');
    expect(body.slice(start, end)).toContain('draft."selectionRunId"=pub."selectionRunId"');
  });
});
