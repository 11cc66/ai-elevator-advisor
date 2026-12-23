import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { deriveContractPreparationReviewSheetStatus } from "../src/modules/mvp/contract-preparation-review-sheet";

const repositoryRoot = path.resolve(import.meta.dirname, "../../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");

describe("contract preparation review sheet status", () => {
  it("shows usable only when approved, checklist-matched, and current", () => {
    const usable = deriveContractPreparationReviewSheetStatus({
      decision: "APPROVED",
      checklistState: "MATCHED",
      contextState: "CURRENT",
    });
    expect(usable).toMatchObject({
      key: "USABLE",
      usable: true,
      label: "可用于合同准备",
    });

    const nonUsableCases = [
      {
        input: {
          decision: null,
          checklistState: "MATCHED",
          contextState: "CURRENT",
        } as const,
        key: "PENDING_REVIEW",
      },
      {
        input: {
          decision: "RETURNED",
          checklistState: "MATCHED",
          contextState: "CURRENT",
        } as const,
        key: "NEEDS_REREVIEW",
      },
      {
        input: {
          decision: "APPROVED",
          checklistState: "CHANGED",
          contextState: "CURRENT",
        } as const,
        key: "NEEDS_REREVIEW",
      },
      {
        input: {
          decision: "APPROVED",
          checklistState: "MATCHED",
          contextState: "HISTORICAL",
        } as const,
        key: "HISTORICAL",
      },
      {
        input: {
          decision: "APPROVED",
          checklistState: "MATCHED",
          contextState: "CLOSED",
        } as const,
        key: "HISTORICAL_CLOSED",
      },
    ];

    for (const testCase of nonUsableCases) {
      const status = deriveContractPreparationReviewSheetStatus(
        testCase.input,
      );
      expect(status.key).toBe(testCase.key);
      expect(status.usable).toBe(false);
      expect(status.label).not.toBe("可用于合同准备");
    }
  });
});

describe("contract preparation review sheet access and rendering", () => {
  const sheetPage = read(
    "apps/web/src/app/admin/contract-preparation-reviews/[submissionId]/sheet/page.tsx",
  );
  const sheetComponent = read(
    "apps/web/src/components/contract-preparation-review-sheet.tsx",
  );
  const printButton = read(
    "apps/web/src/components/contract-preparation-sheet-print-button.tsx",
  );
  const panel = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-panel.tsx",
  );
  const reviewDetail = read(
    "apps/web/src/app/admin/contract-preparation-reviews/[submissionId]/page.tsx",
  );
  const adminLayout = read("apps/web/src/app/admin/layout.tsx");
  const readSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/59-contract-preparation-review-sheet-read-candidate.sql",
  );
  const readVerification = read(
    "docs/operations/sales-handoff-persistent-binding-r1/60-contract-preparation-review-sheet-read-verification.sql",
  );
  const previewScript = read(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );

  it("uses only existing controlled reads and current project permissions", () => {
    expect(sheetPage).toContain("requirePageSession");
    expect(sheetPage).toContain("loadContractPreparationReviews");
    expect(sheetPage).toContain("loadSalesQuoteConfirmationState");
    expect(sheetPage).toContain("PERMISSIONS.QUOTE_REVIEW");
    expect(sheetPage).toContain("PERMISSIONS.SALES_MANAGE");
    expect(sheetPage).toContain("canAccessProject(");
    expect(sheetPage).toContain('redirect("/admin/forbidden")');
    expect(sheetPage).toContain('print === "1"');
    expect(sheetPage).toContain("data-contract-preparation-print-stopped");
    expect(sheetPage).toContain("应用内打印已停止");
    expect(sheetPage).toContain(
      "合同准备核对单读取失败，应用内打印未执行",
    );
    expect(sheetPage).toContain("ContractPreparationSheetAutoPrint");
    expect(
      sheetPage.indexOf("<ContractPreparationSheetAutoPrint"),
    ).toBeGreaterThan(sheetPage.indexOf("if (!submission)"));
    expect(sheetPage).not.toContain("@/server/prisma");
    expect(sheetPage).not.toContain("from \"@prisma/client\"");
    expect(sheetPage).toContain(
      "candidate.submissionId === submissionId",
    );
    expect(sheetPage).toContain("candidate.projectId === projectId");
    expect(sheetPage).toContain(
      "confirmation.projectId !== projectId",
    );
  });

  it("renders the internal sheet fields, print action, and explicit boundary text", () => {
    expect(sheetComponent).toContain("内部合同准备核对单");
    expect(sheetComponent).toContain("客户确认时间");
    expect(sheetComponent).toContain("报价范围");
    expect(sheetComponent).toContain("费用明细");
    expect(sheetComponent).toContain("复核结论");
    expect(sheetComponent).toContain("提交时清单快照");
    expect(sheetComponent).toContain("AdoptedConfigurationSummary");
    expect(sheetComponent).toContain("formatMinorAsYuan");
    expect(sheetComponent).toContain("quoteSnapshot.selectedConfiguration");
    expect(sheetComponent).toContain("quoteSnapshot.lines");
    expect(sheetComponent).toContain("checklistSnapshot");
    expect(sheetComponent).toContain("不得作为正式合同");
    expect(sheetComponent).toContain("不发给客户");
    expect(sheetComponent).toContain("data-sheet-status");
    expect(sheetComponent).toContain("data-sheet-confirmed-at");
    expect(sheetComponent).toContain("data-sheet-status-checked-at");
    expect(sheetComponent).toContain("状态核对时间");
    expect(sheetComponent).toContain("浏览器打印旧标签页");
    expect(sheetComponent).toContain("printHref");
    expect(sheetComponent).toContain("ContractPreparationSheetPrintButton");
    expect(printButton).toContain("window.location.assign(href)");
    expect(printButton).toContain("ContractPreparationSheetAutoPrint");
    expect(printButton).toContain("window.print()");
    expect(printButton).toContain("data-contract-preparation-auto-print");
    expect(printButton).toContain("print:hidden");
    expect(adminLayout).toContain("print:hidden");
    expect(adminLayout).toContain("print:max-w-none print:p-0");
  });

  it("links the sheet from the sales internal review area and reviewer detail", () => {
    expect(panel).toContain("data-contract-preparation-review-sheet-link");
    expect(panel).toContain("查看合同准备核对单");
    expect(panel).toContain("/sheet?projectId=");
    expect(reviewDetail).toContain(
      "data-contract-preparation-review-sheet-link",
    );
    expect(reviewDetail).toContain("查看合同准备核对单");
    expect(reviewDetail).toContain("/sheet?projectId=");
  });

  it("extends only the existing controlled read and preserves ACL and migration boundaries", () => {
    expect(readSql).toContain("confirmedAt");
    expect(readSql).toContain(
      "quotation_draft_publication_confirmation",
    );
    expect(readSql).toContain('confirmation."createdAt"');
    expect(readSql).toContain("quote.review");
    expect(readSql).not.toMatch(/\b(?:GRANT|REVOKE)\b/i);
    expect(readSql).not.toContain("ALTER TABLE");
    expect(readVerification).toContain("elevator_web_runtime_v2");
    expect(readVerification).toContain("elevator_worker_runtime_v2");
    expect(readVerification).toContain("elevator_maintenance_runtime_v2");
    expect(readVerification).toContain("confirmedAt");
    expect(readVerification).toContain("quote.review");
    expect(
      previewScript.indexOf(
        "59-contract-preparation-review-sheet-read-candidate.sql",
      ),
    ).toBeGreaterThan(
      previewScript.indexOf(
        "58-sales-handoff-reassignment-verification.sql",
      ),
    );
    expect(
      previewScript.indexOf(
        "60-contract-preparation-review-sheet-read-verification.sql",
      ),
    ).toBeGreaterThan(
      previewScript.indexOf(
        "59-contract-preparation-review-sheet-read-candidate.sql",
      ),
    );
  });
});
