import { describe, expect, it } from "vitest";
import { resolveCustomerJourney, selectionMatchesSurvey } from "@/modules/workbench/customer-journey";
import { describeFulfillment, presentFulfillmentEvent } from "@/modules/fulfillment/presentation";
import { stateSchema } from "@/modules/fulfillment/model";

const base: Parameters<typeof resolveCustomerJourney>[0] = {
  projectId: "demo", archived: false, hasCurrentHandoff: true, postSurveySelection: true,
  survey: { reportStatus: "CONFIRMED", verifiedMeasurements: [{ fieldKey: "shaftWidthMm" }] },
  fallback: { id: "wait", target: "project", label: "等待销售联系", description: "", actionLabel: null, href: null },
  canConfirmQuote: true, quote: null, currentContract: false, fulfillment: null,
  now: new Date("2026-12-30T00:00:00Z"),
};
const quote = { validUntil: new Date("2027-01-01T00:00:00Z"), confirmed: false, responsePending: false };

describe("customer journey follows current business records", () => {
  it("prioritizes the current published quote and moves back to confirmation after revision", () => {
    expect(resolveCustomerJourney({ ...base, quote })).toMatchObject({ stage: "报价待确认", owner: "客户" });
    expect(resolveCustomerJourney({ ...base, quote: { ...quote, confirmed: true } })).toMatchObject({ stage: "等待合同归档", owner: "销售" });
    expect(resolveCustomerJourney({ ...base, quote, currentContract: false }).action.href).toBe("#published-quote");
    expect(resolveCustomerJourney({ ...base, quote: { ...quote, validUntil: base.now! } }).action.id).toBe("customer-quote-expired");
  });

  it("distinguishes report review, rework, professional verification and reselection", () => {
    expect(resolveCustomerJourney({ ...base, survey: { reportStatus: "RETURNED", verifiedMeasurements: [] } }).stage).toBe("勘察补录");
    expect(resolveCustomerJourney({ ...base, survey: { reportStatus: "CONFIRMED", verifiedMeasurements: [] } }).stage).toBe("专业复核");
    expect(resolveCustomerJourney({ ...base, postSurveySelection: false }).stage).toBe("等待勘察后选型");
    expect(resolveCustomerJourney(base).stage).toBe("等待发布报价");
  });

  it("binds a new selection to the exact confirmed requirement and report versions", () => {
    const requirement = { id: "req", version: 3 };
    const report = { reportId: "report", reportStatus: "CONFIRMED", reportVersion: 2 };
    const run = { requirementId: "req", status: "COMPLETED", inputSnapshot: {
      selectionBasis: "POST_SURVEY", requirementVersion: 3, surveyReportId: "report", surveyReportVersion: 2,
    } };
    expect(selectionMatchesSurvey(run, requirement, report)).toBe(true);
    expect(selectionMatchesSurvey(run, requirement, { ...report, reportVersion: 3 })).toBe(false);
    expect(selectionMatchesSurvey(run, { ...requirement, version: 4 }, report)).toBe(false);
  });

  it("keeps current contracts in the engineering and after-sales journey", () => {
    expect(resolveCustomerJourney({ ...base, currentContract: true }).stage).toBe("合同已归档 · 待启动履约");
    const state = stateSchema.parse({ stage: 4, status: "施工中", plan: null, qualifications: [],
      tasks: { 4: { engineerId: "demo", completedOn: "2026-12-30" } }, reportVersion: 1,
      submittedBy: null, reviewerId: null, equipment: null, tickets: [], basis: {
        confirmationId: "1", publicationId: "2", quoteVersionId: "3", selectionRunId: "4",
        contractFileVersionId: "5", configuration: "DEMO_MOCK",
      } });
    expect(describeFulfillment(state)).toMatchObject({ owner: "履约负责人", next: "确认已完成记录，推进到调试" });
    const afterSales = describeFulfillment({ ...state, status: "已交付" });
    expect(resolveCustomerJourney({ ...base, currentContract: true, fulfillment: afterSales }).stage).toContain("售后");
    expect(presentFulfillmentEvent("review", { reportVersion: 2, command: { approve: false, files: ["secret"] } }).title)
      .toBe("验收决定 · 报告 v2 · 退回整改");
  });
});
