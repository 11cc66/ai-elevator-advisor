import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SalesInitialScreeningSummaryPanel } from "../src/components/sales-initial-screening-summary";
import {
  buildSalesInitialScreeningSummary,
  isOldBuildingAdditionRequirement,
} from "../src/modules/selection/sales-screening-summary";
import {
  buildSalesScreeningSuggestions,
  WHEELCHAIR_STEPS_SUGGESTION_LABEL,
} from "../src/modules/selection/sales-screening-suggestions";
import { resolveBoundSalesHandoffSelectionRun } from "../src/modules/workbench/selection-consistency";

const PROJECT_ID = "project-old-building-r1";
const REQUIREMENT_ID = "requirement-v2";
const SELECTION_RUN_ID = "selection-run-v2";

function siteVerification(input: {
  measured?: boolean;
  conflictWidth?: boolean;
} = {}) {
  return {
    items: [
      {
        key: "shaftWidthMm",
        label: "井道净尺寸（宽）",
        status: input.conflictWidth
          ? "CONFLICT"
          : input.measured
            ? "NO_CLEAR_CONFLICT"
            : "MISSING_MEASUREMENT",
        measuredMm: input.measured || input.conflictWidth ? 1400 : undefined,
        measuredSource:
          input.measured || input.conflictWidth
            ? "DOCUMENT_CONFIRMED"
            : undefined,
        candidateRequirementMm: 1500,
        message: input.conflictWidth
          ? "冲突：现场记录 1400 mm 小于候选要求 1500 mm"
          : input.measured
            ? "初筛未见明显冲突，仍需现场复核"
            : "可比较，待现场测量",
      },
      {
        key: "shaftDepthMm",
        label: "井道净尺寸（深）",
        status: "MISSING_MEASUREMENT",
        candidateRequirementMm: 1400,
        message: "可比较，待现场测量",
      },
      {
        key: "pitDepthMm",
        label: "底坑深度",
        status: "MISSING_MEASUREMENT",
        candidateRequirementMm: 1200,
        message: "可比较，待现场测量",
      },
      {
        key: "overheadMm",
        label: "顶层高度",
        status: "MISSING_MEASUREMENT",
        candidateRequirementMm: 3800,
        message: "可比较，待现场测量",
      },
    ],
    hasConflict: input.conflictWidth === true,
    requiresOnSiteVerification: true,
    note: "不构成工程适配结论",
  };
}

function product(input: {
  productId: string;
  modelCode: string;
  name: string;
}) {
  return {
    productId: input.productId,
    manufacturer: "虚构厂家",
    brand: "虚构品牌",
    modelCode: input.modelCode,
    name: input.name,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 18,
      maxStops: 8,
      maxTravelM: 51,
    },
    sourceReferences: ["DEMO_MOCK 初审来源"],
  };
}

const primaryCandidate = {
  product: product({
    productId: "product-590",
    modelCode: "R630-590",
    name: "DEMO 590,000 8站候选",
  }),
  budgetAssessment: "WITHIN_BUDGET",
  recommendationType: "PRIMARY",
  dataClassification: "DEMO_MOCK",
  matchingReasons: [
    "实际停靠 8 站，候选最大停靠 8 站（初筛覆盖核对）。",
    "候选明确支持已记录的轮椅通行需求，并具备可核对的轮椅通行配置来源。",
  ],
  unmatchedConstraints: [],
  warnings: ["井道净尺寸、底坑深度、顶层高度仍需现场测量与专业复核。"],
  budgetComparison: {
    referenceBudgetMax: 600_000,
    totalPriceStatus: "DETERMINED",
    currency: "CNY",
    totalAmount: 590_000,
    worthComparing: false,
  },
  siteVerification: siteVerification(),
};

const improvementCandidate = {
  product: product({
    productId: "product-630",
    modelCode: "R630-630",
    name: "DEMO 630,000 8站候选",
  }),
  budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
  recommendationType: "IMPROVEMENT",
  dataClassification: "DEMO_MOCK",
  matchingReasons: ["超出参考预算 ¥30,000（5.0%），标为「值得比较」。"],
  unmatchedConstraints: [],
  warnings: [],
  budgetComparison: {
    referenceBudgetMax: 600_000,
    totalPriceStatus: "DETERMINED",
    currency: "CNY",
    totalAmount: 630_000,
    overBudgetAmount: 30_000,
    overBudgetPercent: 5,
    worthComparing: true,
  },
  siteVerification: siteVerification(),
};

const unmetCandidate = {
  product: product({
    productId: "product-580-nw",
    modelCode: "R630-NW",
    name: "DEMO 580,000 无轮椅候选",
  }),
  budgetAssessment: "UNKNOWN",
  recommendationType: "UNMET_REQUIREMENT",
  dataClassification: "DEMO_MOCK",
  matchingReasons: [],
  unmatchedConstraints: [
    "候选明确不支持已记录的轮椅通行需求。",
  ],
  warnings: ["候选明确不支持已记录的轮椅通行需求。"],
  budgetComparison: {
    referenceBudgetMax: 600_000,
    totalPriceStatus: "DETERMINED",
    currency: "CNY",
    totalAmount: 580_000,
    worthComparing: false,
  },
  siteVerification: siteVerification(),
};

const budgetUnknownCandidate = {
  product: product({
    productId: "product-equipment-only",
    modelCode: "R630-EQ",
    name: "DEMO 仅设备价候选",
  }),
  budgetAssessment: "UNKNOWN",
  recommendationType: "UNKNOWN_BUDGET",
  dataClassification: "DEMO_MOCK",
  matchingReasons: [],
  unmatchedConstraints: ["仅有设备价，无法判断整项总预算。"],
  warnings: [],
  budgetComparison: {
    referenceBudgetMax: 600_000,
    totalPriceStatus: "UNKNOWN",
    totalPriceReason: "仅有设备价，无法判断整项总预算",
    currency: "CNY",
    priceScope: "EQUIPMENT_ONLY",
    worthComparing: false,
  },
  siteVerification: siteVerification(),
};

const unknownSpecCandidate = {
  product: product({
    productId: "product-unknown-stops",
    modelCode: "R630-UNKNOWN",
    name: "DEMO 停靠站未知候选",
  }),
  budgetAssessment: "UNKNOWN",
  recommendationType: "UNKNOWN_REQUIREMENT",
  dataClassification: "DEMO_MOCK",
  matchingReasons: [],
  unmatchedConstraints: [
    "候选未提供最大停靠站数，无法证明覆盖已记录实际停靠 8 站需求。",
  ],
  warnings: [],
  budgetComparison: {
    referenceBudgetMax: 600_000,
    totalPriceStatus: "DETERMINED",
    currency: "CNY",
    totalAmount: 580_000,
    worthComparing: false,
  },
  siteVerification: siteVerification(),
};

function buildFixtureSummary(
  overrides: {
    conflictWidth?: boolean;
    drawn?: boolean;
  } = {},
) {
  return buildSalesInitialScreeningSummary({
    projectId: PROJECT_ID,
    boundRequirementId: REQUIREMENT_ID,
    boundSelectionRunId: SELECTION_RUN_ID,
    requirement: {
      id: REQUIREMENT_ID,
      version: 2,
      status: "CUSTOMER_CONFIRMED",
      fields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        stopCount: 8,
        floorHeight: 3,
        budgetMin: 400_000,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        wheelchairAccessRequired: true,
        drawingStatus: overrides.drawn
          ? "AVAILABLE_NOT_ANALYZED"
          : "NONE",
        missingFields: [],
        professionalReviewRequired: true,
      },
    },
    run: {
      id: SELECTION_RUN_ID,
      projectId: PROJECT_ID,
      requirementId: REQUIREMENT_ID,
      status: "COMPLETED",
      rulesVersion: "1.1.0",
      inputSnapshot: {
        projectId: PROJECT_ID,
        requirementId: REQUIREMENT_ID,
        requirementVersion: 2,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          floorCount: 8,
          stopCount: 8,
          budgetMax: 600_000,
          wheelchairAccessRequired: true,
        },
      },
      result: {
        status: "COMPLETED",
        rulesVersion: "1.1.0",
        recommendations: [primaryCandidate],
        alternatives: [],
        improvementCandidates: [improvementCandidate],
        overBudgetCandidates: [],
        unmetCandidates: [unmetCandidate],
        unknownCandidates: [unknownSpecCandidate],
        budgetUnknownCandidates: [budgetUnknownCandidate],
        excludedCandidates: overrides.conflictWidth
          ? [
              {
                product: product({
                  productId: "product-excluded",
                  modelCode: "R630-EX",
                  name: "DEMO 尺寸冲突候选",
                }),
                exclusionReason: "SITE_DIMENSION_CONFLICT",
                conflictItems: [
                  {
                    key: "shaftWidthMm",
                    label: "井道净尺寸（宽）",
                    status: "CONFLICT",
                    measuredMm: 1400,
                    candidateRequirementMm: 1500,
                    message:
                      "冲突：现场记录 1400 mm 小于候选要求 1500 mm",
                  },
                ],
                warnings: ["有来源的现场测量与候选尺寸存在明确冲突，已排除该候选。"],
                dataClassification: "DEMO_MOCK",
              },
            ]
          : [],
        derivedTargets: {
          stopCount: 8,
          estimatedBuildingHeightM: 24,
        },
      },
    },
  });
}

describe("sales initial screening summary", () => {
  it("reads the bound requirement and selection snapshot without losing budget or site status", () => {
    const summary = buildFixtureSummary();

    expect(summary).toMatchObject({
      availability: "AVAILABLE",
      requirementId: REQUIREMENT_ID,
      requirementVersion: 2,
      requirementStatus: "CUSTOMER_CONFIRMED",
      selectionRunId: SELECTION_RUN_ID,
      selectionStatus: "COMPLETED",
      rulesVersion: "1.1.0",
      stopCount: 8,
      referenceBudgetMax: 600_000,
      wheelchairAccessRequired: true,
    });

    const primary = summary.candidates.find(
      (candidate) => candidate.productId === "product-590",
    );
    expect(primary).toMatchObject({
      group: "PRIMARY",
      groupLabel: "首选方案",
      comparable: true,
      budget: {
        status: "WITHIN_BUDGET",
        deltaAmount: -10_000,
      },
    });
    expect(primary?.budget.label).toBe(
      "参考预算内，较参考预算上限低 ¥10,000",
    );

    const improvement = summary.candidates.find(
      (candidate) => candidate.productId === "product-630",
    );
    expect(improvement).toMatchObject({
      group: "IMPROVEMENT",
      groupLabel: "值得比较",
      budget: {
        status: "OVER_BUDGET",
        deltaAmount: 30_000,
      },
    });
    expect(improvement?.budget.label).toBe(
      "超出参考预算 ¥30,000（5%）",
    );

    const unmet = summary.candidates.find(
      (candidate) => candidate.productId === "product-580-nw",
    );
    expect(unmet).toMatchObject({
      group: "UNMET",
      comparable: false,
      budget: {
        status: "NOT_APPLICABLE",
        totalAmount: 580_000,
      },
    });
    expect(unmet?.budget.label).toContain("不进入预算判断");
    expect(unmet?.reasons.join(" ")).toContain(
      "候选明确不支持已记录的轮椅通行需求",
    );

    const unknown = summary.candidates.find(
      (candidate) => candidate.productId === "product-unknown-stops",
    );
    expect(unknown).toMatchObject({
      group: "UNKNOWN_SPEC",
      comparable: false,
    });
    expect(unknown?.reasons.join(" ")).toContain(
      "无法证明覆盖已记录实际停靠 8 站需求",
    );

    const budgetUnknown = summary.candidates.find(
      (candidate) => candidate.productId === "product-equipment-only",
    );
    expect(budgetUnknown).toMatchObject({
      group: "BUDGET_UNKNOWN",
      budget: {
        status: "UNKNOWN",
      },
    });
    expect(budgetUnknown?.budget.label).toContain(
      "总预算暂不可判断：仅有设备价",
    );

    expect(
      summary.siteChecks.map((check) => ({
        key: check.key,
        status: check.status,
        values: check.candidateRequirementValues,
      })),
    ).toEqual([
      {
        key: "shaftWidthMm",
        status: "MISSING_MEASUREMENT",
        values: [1500],
      },
      {
        key: "shaftDepthMm",
        status: "MISSING_MEASUREMENT",
        values: [1400],
      },
      {
        key: "pitDepthMm",
        status: "MISSING_MEASUREMENT",
        values: [1200],
      },
      {
        key: "overheadMm",
        status: "MISSING_MEASUREMENT",
        values: [3800],
      },
    ]);
    expect(summary.notes.join(" ")).toContain("不是正式报价");
    expect(summary.notes.join(" ")).toContain("不按最新产品库重算");
  });

  it("keeps excluded dimension conflicts visible in the bound snapshot", () => {
    const summary = buildFixtureSummary({ conflictWidth: true });
    const width = summary.siteChecks.find(
      (check) => check.key === "shaftWidthMm",
    );
    expect(width).toMatchObject({
      status: "CONFLICT",
      statusLabel: "存在尺寸冲突",
      measuredMm: 1400,
      candidateRequirementValues: [1500],
    });
    expect(width?.message).toContain("1400 mm");
    expect(width?.message).toContain("1500 mm");
    expect(summary.excludedCandidates[0]).toMatchObject({
      productId: "product-excluded",
      conflicts: [
        expect.objectContaining({
          key: "shaftWidthMm",
          measuredMm: 1400,
          candidateRequirementMm: 1500,
        }),
      ],
    });
  });

  it("keeps a legacy 1.0.0 snapshot viewable when newer snapshot fields are absent", () => {
    const summary = buildSalesInitialScreeningSummary({
      projectId: PROJECT_ID,
      boundRequirementId: "requirement-legacy",
      boundSelectionRunId: "selection-legacy",
      requirement: {
        id: "requirement-legacy",
        version: 1,
        status: "CUSTOMER_CONFIRMED",
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
      run: {
        id: "selection-legacy",
        projectId: PROJECT_ID,
        requirementId: "requirement-legacy",
        status: "COMPLETED",
        rulesVersion: "1.0.0",
        inputSnapshot: {
          projectId: PROJECT_ID,
          requirementId: "requirement-legacy",
          requirementVersion: 1,
        },
        result: {
          status: "COMPLETED",
          rulesVersion: "1.0.0",
          recommendations: [
            {
              product: product({
                productId: "legacy-product",
                modelCode: "OLD-1000",
                name: "DEMO_MOCK 旧版 1000kg",
              }),
              budgetAssessment: "WITHIN_BUDGET",
              recommendationType: "PRIMARY",
              dataClassification: "DEMO_MOCK",
              matchingReasons: ["旧版演示规则生成"],
              unmatchedConstraints: [],
              warnings: ["该产品为 DEMO_MOCK"],
            },
          ],
          alternatives: [],
          improvementCandidates: [],
          missingInformation: [],
          riskWarnings: [],
          professionalReviewRequired: true,
          derivedTargets: {
            minimumCapacityKg: 1000,
            minimumSpeedMps: 1.5,
            estimatedBuildingHeightM: 24,
          },
        },
      },
    });

    expect(summary.availability).toBe("AVAILABLE");
    expect(summary.rulesVersion).toBe("1.0.0");
    expect(summary.stopCount).toBeNull();
    expect(summary.wheelchairAccessRequired).toBeNull();
    expect(summary.candidates[0]).toMatchObject({
      productId: "legacy-product",
      group: "PRIMARY",
      budget: {
        status: "WITHIN_BUDGET",
        label: "参考预算内（初筛快照未记录预算差额）",
      },
    });
    expect(summary.siteChecks).toHaveLength(4);
    expect(
      summary.siteChecks.every(
        (check) =>
          check.status === "UNKNOWN" &&
          check.message.includes("初筛快照未记录"),
      ),
    ).toBe(true);
  });

  it("fails closed when the bound snapshot identity does not match the bound requirement", () => {
    const summary = buildSalesInitialScreeningSummary({
      projectId: PROJECT_ID,
      boundRequirementId: REQUIREMENT_ID,
      boundSelectionRunId: SELECTION_RUN_ID,
      requirement: {
        id: REQUIREMENT_ID,
        version: 2,
        status: "CUSTOMER_CONFIRMED",
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
      run: {
        id: SELECTION_RUN_ID,
        projectId: PROJECT_ID,
        requirementId: REQUIREMENT_ID,
        status: "COMPLETED",
        rulesVersion: "1.1.0",
        inputSnapshot: {
          projectId: PROJECT_ID,
          requirementId: REQUIREMENT_ID,
          requirementVersion: 1,
        },
        result: {
          status: "COMPLETED",
          recommendations: [primaryCandidate],
        },
      },
    });
    expect(summary).toMatchObject({
      availability: "UNAVAILABLE",
      candidates: [],
      excludedCandidates: [],
      siteChecks: [],
    });
    expect(summary.unavailableReason).toContain("输入快照");
  });

  it("resolves the exact bound selection snapshot instead of a newer current run", () => {
    const oldRun = {
      id: "selection-v1",
      projectId: PROJECT_ID,
      requirementId: "requirement-v1",
      status: "COMPLETED",
      createdAt: new Date("2026-12-01T00:00:00Z"),
      requirementResolution: undefined,
    };
    const newerRun = {
      id: "selection-v2",
      projectId: PROJECT_ID,
      requirementId: "requirement-v2",
      status: "COMPLETED",
      createdAt: new Date("2026-12-02T00:00:00Z"),
    };
    expect(
      resolveBoundSalesHandoffSelectionRun({
        boundRequirementId: "requirement-v1",
        boundSelectionRunId: "selection-v1",
        selectionRuns: [newerRun, oldRun],
      }),
    ).toBe(oldRun);
    expect(
      resolveBoundSalesHandoffSelectionRun({
        boundRequirementId: "requirement-v1",
        boundSelectionRunId: "selection-v1",
        selectionRuns: [newerRun],
      }),
    ).toBeNull();
  });
});

describe("sales screening survey suggestions", () => {
  it("derives optional checklist suggestions and keeps the wheelchair step check separate", () => {
    const summary = buildFixtureSummary({ drawn: false });
    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "NONE",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: [],
    });

    expect(suggestions.map((item) => item.label)).toEqual([
      "现场测量井道净宽",
      "现场测量井道净深",
      "现场测量底坑深度",
      "现场测量顶层高度",
      "补充井道尺寸图或建筑剖面图",
      WHEELCHAIR_STEPS_SUGGESTION_LABEL,
    ]);
    expect(
      suggestions.find(
        (item) => item.id === "wheelchair-steps",
      )?.rationale,
    ).toContain("设备支持轮椅通行不等于全程无台阶");
  });

  it("does not repeat suggestions for existing drawings or checklist items", () => {
    const summary = buildFixtureSummary({ drawn: true });
    const width = summary.siteChecks.find(
      (check) => check.key === "shaftWidthMm",
    );
    if (!width) {
      throw new Error("Expected width check.");
    }
    width.status = "NO_CLEAR_CONFLICT";
    width.statusLabel = "仍需现场复核";
    width.measuredMm = 1600;

    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: ["  现场测量井道净深  "],
    });

    expect(suggestions.map((item) => item.label)).toEqual([
      "现场测量底坑深度",
      "现场测量顶层高度",
      WHEELCHAIR_STEPS_SUGGESTION_LABEL,
    ]);
    expect(suggestions.map((item) => item.id)).not.toContain(
      "drawing-shaft-section",
    );
  });

  it("keeps site measurements when drawings exist but dimensions are unconfirmed", () => {
    const summary = buildFixtureSummary({ drawn: true });
    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: [],
    });

    expect(suggestions.map((item) => item.id)).toEqual([
      "site-measure-shaftWidthMm",
      "site-measure-shaftDepthMm",
      "site-measure-pitDepthMm",
      "site-measure-overheadMm",
      "wheelchair-steps",
    ]);
    expect(suggestions.map((item) => item.id)).not.toContain(
      "drawing-shaft-section",
    );
  });

  it("does not treat an unrelated receipt checklist item as drawing evidence", () => {
    const summary = buildFixtureSummary({ drawn: false });
    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "NONE",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: ["上传资料收据"],
    });

    expect(suggestions.map((item) => item.id)).toContain(
      "drawing-shaft-section",
    );
    expect(
      suggestions.filter((item) =>
        item.id.startsWith("site-measure-"),
      ),
    ).toHaveLength(4);
  });

  it("accepts an explicit corresponding drawing checklist item as drawing evidence", () => {
    const summary = buildFixtureSummary({ drawn: false });
    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "NONE",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: ["井道尺寸图"],
    });

    expect(suggestions.map((item) => item.id)).not.toContain(
      "drawing-shaft-section",
    );
    expect(
      suggestions.filter((item) =>
        item.id.startsWith("site-measure-"),
      ),
    ).toHaveLength(4);
  });

  it("uses a review suggestion instead of asking for a recorded dimension again", () => {
    const summary = buildFixtureSummary();
    const width = summary.siteChecks.find(
      (check) => check.key === "shaftWidthMm",
    );
    if (!width) {
      throw new Error("Expected width check.");
    }
    width.recordedValueMm = 1600;
    width.recordedSource = "客户表单";

    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        shaftWidthMm: 1600,
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: [],
    });

    expect(
      suggestions.find((item) => item.id === "site-review-shaftWidthMm"),
    ).toMatchObject({
      label: "现场复核井道净宽（需求记录 1600 mm）",
    });
    expect(suggestions.map((item) => item.id)).not.toContain(
      "site-measure-shaftWidthMm",
    );
  });

  it("returns no suggestions when the bound snapshot is unavailable", () => {
    const summary = buildSalesInitialScreeningSummary({
      projectId: PROJECT_ID,
      boundRequirementId: REQUIREMENT_ID,
      boundSelectionRunId: SELECTION_RUN_ID,
      requirement: null,
      run: null,
    });
    expect(
      buildSalesScreeningSuggestions({
        summary,
        requirementFields: null,
        existingChecklistLabels: [],
      }),
    ).toEqual([]);
  });

  it("limits the screening survey area to old-building additions", () => {
    expect(
      isOldBuildingAdditionRequirement({
        installationScenario: "OLD_BUILDING_ADDITION",
      }),
    ).toBe(true);
    expect(
      isOldBuildingAdditionRequirement({
        installationScenario: "NEW_BUILDING_INSTALLATION",
      }),
    ).toBe(false);
    expect(
      isOldBuildingAdditionRequirement({
        installationScenario: "EXISTING_ELEVATOR_RENOVATION",
      }),
    ).toBe(false);
    expect(isOldBuildingAdditionRequirement(null)).toBe(false);
  });
});

describe("sales initial screening summary panel", () => {
  it("renders screening facts and suggestions without presenting them as formal engineering evidence", () => {
    const summary = buildFixtureSummary({ drawn: true });
    const suggestions = buildSalesScreeningSuggestions({
      summary,
      requirementFields: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
      existingChecklistLabels: [],
    });
    const html = renderToStaticMarkup(
      createElement(SalesInitialScreeningSummaryPanel, {
        projectId: PROJECT_ID,
        handoffId: "handoff-1",
        summary,
        suggestions,
        suggestionAction: {
          mode: "READ_ONLY",
          note: "当前仅供查看。",
        },
      }),
    );

    expect(html).toContain(
      'data-sales-screening-summary="AVAILABLE"',
    );
    expect(html).toContain("初筛快照摘要");
    expect(html).toContain("交接需求 v2");
    expect(html).toContain("规则 v1.1.0");
    expect(html).toContain("实际停靠站数");
    expect(html).toContain("8 站");
    expect(html).toContain("首选方案");
    expect(html).toContain("R630-590");
    expect(html).toContain(
      "超出参考预算 ¥30,000（5%）",
    );
    expect(html).toContain("不进入预算判断");
    expect(html).toContain("总预算暂不可判断：仅有设备价");
    expect(html).toContain("井道净宽");
    expect(html).toContain("井道净深");
    expect(html).toContain("底坑深度");
    expect(html).toContain("顶层高度");
    expect(html).toContain("待现场测量");
    expect(html).toContain(WHEELCHAIR_STEPS_SUGGESTION_LABEL);
    expect(html).toContain(
      "设备支持轮椅通行不等于全程无台阶",
    );
    expect(html).toContain("不是正式报价");
    expect(html).toContain("不构成工程适配结论");
    expect(html).not.toContain("加入待补清单");
  });

  it("renders a controlled unavailable state instead of falling back to a newer run", () => {
    const summary = buildSalesInitialScreeningSummary({
      projectId: PROJECT_ID,
      boundRequirementId: REQUIREMENT_ID,
      boundSelectionRunId: SELECTION_RUN_ID,
      requirement: null,
      run: null,
    });
    const html = renderToStaticMarkup(
      createElement(SalesInitialScreeningSummaryPanel, {
        projectId: PROJECT_ID,
        handoffId: "handoff-1",
        summary,
        suggestions: [],
        suggestionAction: {
          mode: "READ_ONLY",
          note: "当前仅供查看。",
        },
      }),
    );
    expect(html).toContain(
      'data-sales-screening-summary="UNAVAILABLE"',
    );
    expect(html).toContain("交接绑定的客户需求版本缺失");
    expect(html).toContain("不会回退到最新需求或最新产品库");
    expect(html).not.toContain("data-screening-suggestion-mode");
  });
});
