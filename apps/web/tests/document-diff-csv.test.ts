import { describe, expect, it } from "vitest";

import type {
  DocumentDiffFieldValue,
  DocumentDiffReport,
} from "@/modules/files/document-diff";
import {
  createDocumentDiffCsv,
  documentDiffCsvCell,
} from "@/modules/files/document-diff-csv";

function field(
  input: Partial<DocumentDiffFieldValue> = {},
): DocumentDiffFieldValue {
  return {
    id: "field-1",
    value: "中文字段值",
    valueType: "STRING",
    unit: null,
    pageNumber: 1,
    sourceText: "source",
    sourceRef: "pdf:page:1:item:1",
    fieldClassification: "ORDINARY",
    professionalReviewRequired: false,
    effectiveStatus: "EXTRACTED",
    customerValue: null,
    ...input,
  };
}

describe("document diff CSV export", () => {
  it("creates an Excel-compatible CSV with all review columns", () => {
    const report: DocumentDiffReport = {
      summary: {
        added: 0,
        missing: 0,
        changed: 1,
        unchanged: 0,
        needsReview: 0,
      },
      rows: [
        {
          fieldKey: "budgetMax",
          fieldLabel: "预算上限",
          status: "CHANGED",
          baseline: [
            field({
              value: 500000,
              unit: "CNY",
              customerValue: {
                label: "客户修正值",
                value: 520000,
                note: "DEMO_MOCK 客户修正预算",
              },
            }),
          ],
          comparison: [field({ value: 600000, unit: "CNY" })],
          pendingReasons: [],
        },
      ],
    };
    const csv = createDocumentDiffCsv(report);

    expect(csv.startsWith("\uFEFF\"字段名称\"")).toBe(true);
    expect(csv).toContain('"预算上限"');
    expect(csv).toContain('"变更"');
    expect(csv).toContain('"500000 CNY"');
    expect(csv).toContain('"600000 CNY"');
    expect(csv).toContain('"客户修正值：520000 CNY（DEMO_MOCK 客户修正预算）"');
    expect(csv).toContain('"1"');
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("quotes commas, quotes and line breaks", () => {
    expect(documentDiffCsvCell('a,b"c\nnext')).toBe(
      '"a,b""c\nnext"',
    );
  });

  it.each([
    "=SUM(1,2)",
    "+SUM(1,2)",
    "-1+2",
    "@SUM(1,2)",
    "＝SUM(1,2)",
    "＋SUM(1,2)",
    "－1+2",
    "＠SUM(1,2)",
    "  =SUM(1,2)",
    "\t=SUM(1,2)",
    "\r=SUM(1,2)",
    "\n=SUM(1,2)",
    "\u00A0＝SUM(1,2)",
    "\u3000＋SUM(1,2)",
    "\uFEFF－1+2",
    "\u0000＠SUM(1,2)",
    "\u0001=SUM(1,2)",
    "\u000B+SUM(1,2)",
    "\u0085-1+2",
    "\u200B@SUM(1,2)",
    "\u202E＝SUM(1,2)",
  ])("prevents formula interpretation for %j", (value) => {
    expect(documentDiffCsvCell(value)).toBe(`"'${value}"`);
  });
});
