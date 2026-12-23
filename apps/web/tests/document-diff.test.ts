import { describe, expect, it } from "vitest";

import {
  compareDocumentExtractions,
  type DocumentDiffFieldInput,
} from "../src/modules/files/document-diff";

function field(
  input: Partial<DocumentDiffFieldInput> & {
    id: string;
    fieldKey: string;
    fieldLabel: string;
    originalNormalizedValue: unknown;
  },
): DocumentDiffFieldInput {
  return {
    valueType: "NUMBER",
    originalRawValue: input.originalNormalizedValue,
    unit: null,
    pageNumber: 1,
    sourceText: `${input.fieldLabel}: ${String(input.originalNormalizedValue)}`,
    sourceRefs: [
      {
        sourceRef: `pdf:page:1:item:${input.id}`,
        pageNumber: 1,
      },
    ],
    fieldClassification: "ORDINARY",
    initialStatus: "EXTRACTED",
    customerConfirmable: true,
    requiresProfessionalReview: false,
    reviews: [],
    ...input,
  };
}

describe("document diff", () => {
  it("classifies added, missing, changed and unchanged fields", () => {
    const report = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "base-budget",
          fieldKey: "budgetMax",
          fieldLabel: "预算上限",
          originalNormalizedValue: 500_000,
          unit: "CNY",
        }),
        field({
          id: "base-floors",
          fieldKey: "floorCount",
          fieldLabel: "楼层数量",
          originalNormalizedValue: 8,
          unit: "层",
        }),
        field({
          id: "base-height",
          fieldKey: "floorHeight",
          fieldLabel: "层高",
          originalNormalizedValue: 3,
          unit: "m",
        }),
      ],
      comparisonFields: [
        field({
          id: "compare-budget",
          fieldKey: "budgetMax",
          fieldLabel: "预算上限",
          originalNormalizedValue: 600_000,
          unit: "CNY",
        }),
        field({
          id: "compare-floors",
          fieldKey: "floorCount",
          fieldLabel: "楼层数量",
          originalNormalizedValue: 8,
          unit: "层",
        }),
        field({
          id: "compare-external",
          fieldKey: "externalInstallationAllowed",
          fieldLabel: "是否允许外装",
          originalNormalizedValue: true,
          valueType: "BOOLEAN",
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });

    expect(
      Object.fromEntries(
        report.rows.map((row) => [row.fieldKey, row.status]),
      ),
    ).toEqual({
      budgetMax: "CHANGED",
      externalInstallationAllowed: "ADDED",
      floorCount: "UNCHANGED",
      floorHeight: "MISSING",
    });
    expect(report.summary).toEqual({
      added: 1,
      missing: 1,
      changed: 1,
      unchanged: 1,
      needsReview: 0,
    });
  });

  it("marks duplicates, unit mismatches and incomplete sources for review", () => {
    const report = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "base-height-a",
          fieldKey: "floorHeight",
          fieldLabel: "层高",
          originalNormalizedValue: 3,
          unit: "m",
        }),
        field({
          id: "base-height-b",
          fieldKey: "floorHeight",
          fieldLabel: "层高",
          originalNormalizedValue: 3.1,
          unit: "m",
        }),
        field({
          id: "base-shaft",
          fieldKey: "shaftWidthMm",
          fieldLabel: "井道宽度",
          originalNormalizedValue: 2.2,
          unit: "m",
          fieldClassification: "PROFESSIONAL",
          requiresProfessionalReview: true,
        }),
        field({
          id: "base-no-source",
          fieldKey: "buildingDescription",
          fieldLabel: "建筑情况说明",
          originalNormalizedValue: "旧楼",
          valueType: "TEXT",
          sourceText: null,
          sourceRefs: [],
        }),
        field({
          id: "base-pit",
          fieldKey: "pitDepthMm",
          fieldLabel: "底坑深度",
          originalNormalizedValue: 1.5,
          unit: "m",
          fieldClassification: "PROFESSIONAL",
          requiresProfessionalReview: true,
        }),
      ],
      comparisonFields: [
        field({
          id: "compare-height",
          fieldKey: "floorHeight",
          fieldLabel: "层高",
          originalNormalizedValue: 3000,
          unit: "mm",
        }),
        field({
          id: "compare-shaft",
          fieldKey: "shaftWidthMm",
          fieldLabel: "井道宽度",
          originalNormalizedValue: 2200,
          unit: "mm",
          fieldClassification: "PROFESSIONAL",
          requiresProfessionalReview: true,
        }),
        field({
          id: "compare-no-source",
          fieldKey: "buildingDescription",
          fieldLabel: "建筑情况说明",
          originalNormalizedValue: "旧楼",
          valueType: "TEXT",
          sourceText: null,
          sourceRefs: [],
        }),
        field({
          id: "compare-pit",
          fieldKey: "pitDepthMm",
          fieldLabel: "底坑深度",
          originalNormalizedValue: 1500,
          unit: "mm",
          fieldClassification: "PROFESSIONAL",
          requiresProfessionalReview: true,
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });

    expect(
      report.rows.every((row) => row.status === "NEEDS_REVIEW"),
    ).toBe(true);
    expect(
      report.rows
        .find((row) => row.fieldKey === "floorHeight")
        ?.pendingReasons,
    ).toEqual(
      expect.arrayContaining([
        "同一侧存在重复字段",
      ]),
    );
    expect(
      report.rows
        .find((row) => row.fieldKey === "pitDepthMm")
        ?.pendingReasons,
    ).toContain("两侧单位不同，未自动换算");
    expect(
      report.rows
        .find((row) => row.fieldKey === "buildingDescription")
        ?.pendingReasons,
    ).toContain("字段缺少可核对的原文摘录或 sourceRef");
  });

  it("keeps customer corrections separate from raw values", () => {
    const report = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "base-budget",
          fieldKey: "budgetMax",
          fieldLabel: "预算上限",
          originalNormalizedValue: 500_000,
          unit: "CNY",
          initialStatus: "CUSTOMER_CONFIRMED",
          reviews: [
            {
              reviewSequence: 1,
              action: "CORRECT",
              correctedRawValue: 520_000,
              correctedNormalizedValue: 520_000,
              note: "客户补充预算",
              statusAfterReview: "CUSTOMER_CONFIRMED",
            },
          ],
        }),
        field({
          id: "base-shaft",
          fieldKey: "shaftWidthMm",
          fieldLabel: "井道宽度",
          originalNormalizedValue: 2200,
          unit: "mm",
          fieldClassification: "PROFESSIONAL",
          customerConfirmable: false,
          requiresProfessionalReview: true,
          initialStatus: "PENDING_VERIFICATION",
        }),
      ],
      comparisonFields: [
        field({
          id: "compare-budget",
          fieldKey: "budgetMax",
          fieldLabel: "预算上限",
          originalNormalizedValue: 500_000,
          unit: "CNY",
        }),
        field({
          id: "compare-shaft",
          fieldKey: "shaftWidthMm",
          fieldLabel: "井道宽度",
          originalNormalizedValue: 2200,
          unit: "mm",
          fieldClassification: "PROFESSIONAL",
          customerConfirmable: false,
          requiresProfessionalReview: true,
          initialStatus: "PENDING_VERIFICATION",
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });

    const budget = report.rows.find(
      (row) => row.fieldKey === "budgetMax",
    );
    expect(budget?.status).toBe("UNCHANGED");
    expect(budget?.baseline[0]?.value).toBe(500_000);
    expect(budget?.baseline[0]?.customerValue).toEqual({
      label: "客户修正值",
      value: 520_000,
      note: "客户补充预算",
    });
    const shaft = report.rows.find(
      (row) => row.fieldKey === "shaftWidthMm",
    );
    expect(shaft?.baseline[0]?.professionalReviewRequired).toBe(true);
  });

  it.each([
    { baseline: 3, comparison: 3 },
    { baseline: 3, comparison: 3000 },
  ])(
    "marks a missing unit for review: $baseline m vs $comparison",
    ({ baseline, comparison }) => {
      const report = compareDocumentExtractions({
        baselineFields: [
          field({
            id: "unit-baseline",
            fieldKey: "floorHeight",
            fieldLabel: "层高",
            originalNormalizedValue: baseline,
            unit: "m",
          }),
        ],
        comparisonFields: [
          field({
            id: "unit-comparison",
            fieldKey: "floorHeight",
            fieldLabel: "层高",
            originalNormalizedValue: comparison,
            unit: null,
          }),
        ],
        baselineIncomplete: false,
        comparisonIncomplete: false,
      });

      expect(report.rows).toHaveLength(1);
      expect(report.rows[0]?.status).toBe("NEEDS_REVIEW");
      expect(report.rows[0]?.pendingReasons).toContain(
        "至少一侧缺少单位",
      );
    },
  );

  it("uses an unambiguous structured value representation", () => {
    const report = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "structured-baseline",
          fieldKey: "buildingDescription",
          fieldLabel: "结构化值",
          valueType: "TEXT",
          originalNormalizedValue: ["a,string:b"],
        }),
      ],
      comparisonFields: [
        field({
          id: "structured-comparison",
          fieldKey: "buildingDescription",
          fieldLabel: "结构化值",
          valueType: "TEXT",
          originalNormalizedValue: ["a", "b"],
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });

    expect(report.rows[0]?.status).toBe("CHANGED");
  });

  it("preserves array order and ignores object key order", () => {
    const arrayReport = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "array-baseline",
          fieldKey: "buildingDescription",
          fieldLabel: "数组值",
          valueType: "TEXT",
          originalNormalizedValue: ["a", "b"],
        }),
      ],
      comparisonFields: [
        field({
          id: "array-comparison",
          fieldKey: "buildingDescription",
          fieldLabel: "数组值",
          valueType: "TEXT",
          originalNormalizedValue: ["b", "a"],
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });
    expect(arrayReport.rows[0]?.status).toBe("CHANGED");

    const objectReport = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "object-baseline",
          fieldKey: "buildingDescription",
          fieldLabel: "对象值",
          valueType: "TEXT",
          originalNormalizedValue: { first: "a", second: "b" },
        }),
      ],
      comparisonFields: [
        field({
          id: "object-comparison",
          fieldKey: "buildingDescription",
          fieldLabel: "对象值",
          valueType: "TEXT",
          originalNormalizedValue: { second: "b", first: "a" },
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });
    expect(objectReport.rows[0]?.status).toBe("UNCHANGED");
  });

  it("uses deterministic key ordering for canonically equivalent accents", () => {
    const report = compareDocumentExtractions({
      baselineFields: [
        field({
          id: "unicode-object-baseline",
          fieldKey: "buildingDescription",
          fieldLabel: "Unicode 对象值",
          valueType: "TEXT",
          originalNormalizedValue: {
            "\u00e9": "precomposed",
            "e\u0301": "decomposed",
          },
        }),
      ],
      comparisonFields: [
        field({
          id: "unicode-object-comparison",
          fieldKey: "buildingDescription",
          fieldLabel: "Unicode 对象值",
          valueType: "TEXT",
          originalNormalizedValue: {
            "e\u0301": "decomposed",
            "\u00e9": "precomposed",
          },
        }),
      ],
      baselineIncomplete: false,
      comparisonIncomplete: false,
    });

    expect(report.rows[0]?.status).toBe("UNCHANGED");
  });
});
