import { describe, expect, it } from "vitest";

import {
  SELECTION_ENGINE_VERSION,
  describeSelectionEngine,
  evaluateSelection,
  isHistoricalProjectPriceScope,
  toFeePriceScope,
  type SelectionProduct,
  type SelectionRequirement,
} from "../src/index.js";

const requirement: SelectionRequirement = {
  installationScenario: "OLD_BUILDING_ADDITION",
  buildingUse: "住宅",
  floorCount: 8,
  stopCount: 8,
  floorHeight: 3,
  budgetMin: 400_000,
  budgetMax: 600_000,
  hardBudget: false,
  externalInstallationAllowed: false,
};

const wheelchairRequirement: SelectionRequirement = {
  ...requirement,
  wheelchairAccessRequired: true,
};

const closeoutRequirement: SelectionRequirement = {
  ...wheelchairRequirement,
  budgetMax: 600_000,
  stopCount: 8,
};

const defaultPrice: NonNullable<SelectionProduct["price"]> = {
  minimumAmount: 630_000,
  maximumAmount: 630_000,
  equipmentPriceAmount: 570_000,
  installationFeeAmount: 60_000,
  wholeItemPriceAmount: 630_000,
  priceScope: "WHOLE_ITEM",
  priceEvidenceConflict: false,
  currency: "CNY",
  validityStatus: "DEMO_MOCK",
  sourceReference: "DEMO fixture whole-item quote",
};

function product(
  overrides: Partial<SelectionProduct> = {},
): SelectionProduct {
  return {
    productId: "demo-product-1",
    manufacturer: "虚构厂家甲",
    brand: "甲品牌",
    modelCode: "R630",
    name: "DEMO 630kg 对比基准",
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 18,
      maxStops: 8,
      maxTravelM: 51,
      shaftWidthMm: 1500,
      shaftDepthMm: 1400,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
    },
    price: { ...defaultPrice },
    specificationSourceReference: "DEMO fixture specification",
    priceSourceReference: "DEMO fixture whole-item quote",
    sourceReferences: [
      "DEMO fixture specification",
      "DEMO fixture whole-item quote",
    ],
    ...overrides,
  };
}

describe("deterministic selection engine", () => {
  it("prefers a 590,000 8-stop candidate and keeps a 630 kg / 1.0 m/s 8-stop candidate only over budget when no extra need is recorded", () => {
    const withinBudget = product({
      productId: "demo-product-590",
      modelCode: "R630-590",
      name: "DEMO 590,000 8站候选",
      specification: {
        ...product().specification,
        maxStops: 8,
      },
      price: {
        ...defaultPrice,
        minimumAmount: 590_000,
        maximumAmount: 590_000,
        equipmentPriceAmount: 530_000,
        wholeItemPriceAmount: 590_000,
      },
    });
    const overBudget = product({
      productId: "demo-product-630",
      specification: {
        ...product().specification,
        maxStops: 8,
      },
    });
    const result = evaluateSelection(requirement, [
      overBudget,
      withinBudget,
    ]);
    expect(result.status).toBe("COMPLETED");
    expect(result.derivedTargets).toMatchObject({
      stopCount: 8,
      estimatedBuildingHeightM: 24,
    });
    expect(result.derivedTargets.minimumCapacityKg).toBeUndefined();
    expect(result.derivedTargets.minimumSpeedMps).toBeUndefined();
    expect(result.recommendations).toHaveLength(1);
    expect(result.recommendations[0]).toMatchObject({
      product: {
        productId: "demo-product-590",
        specification: {
          capacityKg: 630,
          speedMps: 1,
          maxStops: 8,
        },
      },
      budgetAssessment: "WITHIN_BUDGET",
      recommendationType: "PRIMARY",
      budgetComparison: {
        totalAmount: 590_000,
        worthComparing: false,
      },
    });
    expect(result.alternatives).toHaveLength(0);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.overBudgetCandidates).toHaveLength(1);
    expect(result.overBudgetCandidates?.[0]).toMatchObject({
      product: {
        productId: "demo-product-630",
        specification: {
          capacityKg: 630,
          speedMps: 1,
          maxStops: 8,
        },
      },
      budgetAssessment: "OVER_BUDGET",
      recommendationType: "OVER_BUDGET_COMPARISON",
      dataClassification: "DEMO_MOCK",
      budgetComparison: {
        totalAmount: 630_000,
        overBudgetAmount: 30_000,
        overBudgetPercent: 5,
        worthComparing: false,
      },
    });
    expect(
      result.overBudgetCandidates?.[0]?.matchingReasons.join(" "),
    ).toContain("630 kg");
    expect(
      result.overBudgetCandidates?.[0]?.matchingReasons.join(" "),
    ).toContain("不代表工程适配");
    expect(result.professionalReviewRequired).toBe(true);
  });

  it("shows comparable measurements as pending on-site verification when dimensions are absent", () => {
    const result = evaluateSelection(requirement, [product()]);
    const verification =
      result.overBudgetCandidates?.[0]?.siteVerification;
    expect(verification?.requiresOnSiteVerification).toBe(true);
    expect(verification?.items).toHaveLength(4);
    expect(
      verification?.items.every(
        (item) =>
          item.status === "MISSING_MEASUREMENT" &&
          item.message === "可比较，待现场测量",
      ),
    ).toBe(true);
    expect(verification?.note).toContain("不构成工程适配结论");
  });

  it("excludes a candidate when sourced site measurements clearly conflict", () => {
    const result = evaluateSelection(
      {
        ...requirement,
        siteMeasurements: {
          shaftWidthMm: {
            valueMm: 1400,
            source: "DOCUMENT_CONFIRMED",
          },
          pitDepthMm: {
            valueMm: 1100,
            source: "MANUAL_ENTRY",
          },
        },
      },
      [product()],
    );

    expect(result.status).toBe("NO_VALID_MATCH");
    expect(result.recommendations).toHaveLength(0);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.overBudgetCandidates).toHaveLength(0);
    expect(result.excludedCandidates).toHaveLength(1);
    expect(result.excludedCandidates?.[0]).toMatchObject({
      exclusionReason: "SITE_DIMENSION_CONFLICT",
      product: { productId: "demo-product-1" },
    });
    expect(
      result.excludedCandidates?.[0]?.conflictItems.map(
        (item) => item.key,
      ),
    ).toEqual(
      expect.arrayContaining(["shaftWidthMm", "pitDepthMm"]),
    );
    expect(
      result.excludedCandidates?.[0]?.warnings.join(" "),
    ).toContain("不构成工程适配结论");
  });

  it("keeps a sourced measurement without conflict as pending professional verification", () => {
    const result = evaluateSelection(
      {
        ...requirement,
        siteMeasurements: {
          shaftWidthMm: {
            valueMm: 1600,
            source: "MANUAL_ENTRY",
          },
        },
      },
      [product()],
    );
    const width = result.overBudgetCandidates?.[0]?.siteVerification
      ?.items.find((item) => item.key === "shaftWidthMm");
    expect(width).toMatchObject({
      status: "NO_CLEAR_CONFLICT",
      measuredMm: 1600,
      candidateRequirementMm: 1500,
      measuredSource: "MANUAL_ENTRY",
    });
    expect(width?.message).toContain("仍需现场复核");
  });

  it("marks equipment-only and unknown-scope pricing as UNKNOWN", () => {
    const cases = [
      product({
        productId: "equipment-only",
        price: {
          ...defaultPrice,
          equipmentPriceAmount: 570_000,
          installationFeeAmount: undefined,
          wholeItemPriceAmount: undefined,
          priceScope: "EQUIPMENT_ONLY",
        },
      }),
      product({
        productId: "scope-unknown",
        price: {
          ...defaultPrice,
          priceScope: "UNKNOWN",
        },
      }),
    ];
    const result = evaluateSelection(requirement, cases);
    const candidates = result.budgetUnknownCandidates ?? [];
    expect(result.recommendations).toHaveLength(0);
    expect(result.alternatives).toHaveLength(0);
    expect(candidates).toHaveLength(2);
    for (const candidate of candidates) {
      expect(candidate.budgetAssessment).toBe("UNKNOWN");
      expect(candidate.budgetComparison).toMatchObject({
        totalPriceStatus: "UNKNOWN",
      });
      expect(candidate.budgetComparison?.totalPriceReason).toBeTruthy();
    }
    expect(
      candidates.every((candidate) =>
        candidate.warnings.some((warning) =>
          warning.includes("总预算暂不可判断"),
        ),
      ),
    ).toBe(true);
  });

  it("does not choose the lower amount when same-scope whole-item evidence conflicts", () => {
    const result = evaluateSelection(requirement, [
      product({
        productId: "conflicting-whole-item",
        price: {
          ...defaultPrice,
          wholeItemPriceAmount: 630_000,
          conflictingWholeItemPriceAmount: 660_000,
          priceScope: "WHOLE_ITEM",
          priceEvidenceConflict: true,
        },
      }),
    ]);
    const candidate = result.budgetUnknownCandidates?.[0];
    expect(candidate).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceEvidenceConflict: true,
        wholeItemPriceAmount: undefined,
        wholeItemPriceEvidenceAmounts: [630_000, 660_000],
      },
    });
    expect(candidate?.budgetComparison?.totalAmount).toBeUndefined();
    expect(candidate?.budgetComparison?.totalPriceReason).toContain(
      "同口径整项报价证据相互冲突",
    );
    expect(candidate?.budgetComparison?.totalPriceReason).toContain(
      "不自行取低价",
    );
    expect(candidate?.budgetComparison?.totalPriceReason).toContain(
      "¥630,000",
    );
    expect(candidate?.budgetComparison?.totalPriceReason).toContain(
      "¥660,000",
    );
  });

  it("routes an 8-stop wheelchair-unsupported quote out of primary/alternatives while the sourced wheelchair-capable 630,000 quote is worth comparing", () => {
    const eligible = product({
      productId: "eligible-630",
      modelCode: "R630",
      specification: {
        ...product().specification,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference:
          "DEMO fixture wheelchair access source",
      },
    });
    const unsupported = product({
      productId: "unsupported-wheelchair-630",
      modelCode: "R630-NW",
      specification: {
        ...product().specification,
        maxStops: 8,
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO fixture explicit no-wheelchair source",
      },
    });

    const result = evaluateSelection(wheelchairRequirement, [
      eligible,
      unsupported,
    ]);

    expect(result.improvementCandidates).toHaveLength(1);
    expect(result.unmetCandidates).toHaveLength(1);
    expect(result.recommendations).toHaveLength(0);
    expect(result.alternatives).toHaveLength(0);

    expect(result.improvementCandidates[0]).toMatchObject({
      product: { productId: "eligible-630" },
      budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      recommendationType: "IMPROVEMENT",
      budgetComparison: {
        referenceBudgetMax: 600_000,
        totalPriceStatus: "DETERMINED",
        totalAmount: 630_000,
        overBudgetAmount: 30_000,
        overBudgetPercent: 5,
        worthComparing: true,
      },
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        travelCovered: true,
        wheelchairAccessRequired: true,
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: true,
        evidenceComplete: true,
        resolvesRecordedRequirements: true,
      },
    });
    expect(
      result.improvementCandidates[0]?.matchingReasons.join(" "),
    ).toContain("超出参考预算 ¥30,000");
    expect(
      result.improvementCandidates[0]?.matchingReasons.join(" "),
    ).toContain("轮椅通行");

    expect(result.unmetCandidates?.[0]).toMatchObject({
      product: { productId: "unsupported-wheelchair-630" },
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 630_000,
        overBudgetAmount: 30_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: true,
        wheelchairAccessRequired: true,
        wheelchairAccessCovered: false,
        wheelchairAccessEvidenceComplete: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      result.unmetCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).toContain("候选明确不支持已记录的轮椅通行需求");

    for (const candidate of [
      ...result.improvementCandidates,
      ...(result.unmetCandidates ?? []),
    ]) {
      expect(candidate.budgetAssessment).not.toBe("WITHIN_BUDGET");
      expect(candidate.budgetComparison?.wholeItemPriceAmount).toBe(
        630_000,
      );
      expect(candidate.budgetComparison?.equipmentPriceAmount).toBe(
        570_000,
      );
      expect(candidate.budgetComparison?.installationFeeAmount).toBe(
        60_000,
      );
      expect(candidate.budgetComparison?.priceScope).toBe(
        "WHOLE_ITEM",
      );
      expect(candidate.budgetAssessment).not.toBe("WITHIN_BUDGET");
    }
  });

  it("requires the wheelchair-access claim to have its own recorded source", () => {
    const result = evaluateSelection(wheelchairRequirement, [
      product({
        productId: "wheelchair-without-source",
        specification: {
          ...product().specification,
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference: undefined,
        },
      }),
    ]);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.unknownCandidates?.[0]).toMatchObject({
      requirementResolution: {
        requirementCoverageStatus: "UNKNOWN",
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: false,
        evidenceComplete: false,
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      result.unknownCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).toContain("缺少候选轮椅通行来源依据");
  });

  it("explicitly fails a 7-stop candidate against the 8-stop requirement", () => {
    const result = evaluateSelection(wheelchairRequirement, [
      product({
        productId: "stop-limited-7",
        modelCode: "R630-L7",
        specification: {
          ...product().specification,
          maxStops: 7,
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference:
            "DEMO fixture wheelchair access source",
        },
      }),
    ]);
    expect(result.unmetCandidates?.[0]).toMatchObject({
      requirementResolution: {
        requirementCoverageStatus: "NOT_MET",
        stopCovered: false,
        wheelchairAccessCovered: true,
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      result.unmetCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).toContain(
      "候选最大停靠站 7 站，低于已记录实际停靠 8 站需求",
    );
  });

  it("uses the recorded stop count rather than floor count when they differ", () => {
    const differingRequirement: SelectionRequirement = {
      ...requirement,
      floorCount: 10,
      stopCount: 8,
      wheelchairAccessRequired: true,
    };
    const result = evaluateSelection(differingRequirement, [
      product({
        productId: "eight-stop-capable",
        specification: {
          ...product().specification,
          maxFloors: 18,
          maxStops: 8,
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference:
            "DEMO fixture wheelchair access source",
        },
      }),
      product({
        productId: "seven-stop-limited",
        specification: {
          ...product().specification,
          maxFloors: 18,
          maxStops: 7,
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference:
            "DEMO fixture wheelchair access source",
        },
      }),
    ]);
    expect(result.derivedTargets.stopCount).toBe(8);
    expect(result.improvementCandidates[0]).toMatchObject({
      product: { productId: "eight-stop-capable" },
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        resolvesRecordedRequirements: true,
      },
    });
    expect(result.unmetCandidates?.[0]).toMatchObject({
      product: { productId: "seven-stop-limited" },
      requirementResolution: {
        requirementCoverageStatus: "NOT_MET",
        stopCovered: false,
      },
    });
    expect(
      result.unmetCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).toContain("实际停靠 8 站需求");
    expect(
      result.unmetCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).not.toContain("实际停靠 10 站需求");
  });

  it("does not mark an uncovered or unsourced 630,000 quote as worth comparing", () => {
    const result = evaluateSelection(requirement, [
      product({
        productId: "missing-evidence",
        specificationSourceReference: undefined,
        priceSourceReference: undefined,
        sourceReferences: [],
        price: {
          ...defaultPrice,
          sourceReference: undefined,
        },
      }),
    ]);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.budgetUnknownCandidates?.[0]).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
      },
      requirementResolution: {
        evidenceComplete: false,
        resolvesRecordedRequirements: true,
      },
    });
    expect(
      result.budgetUnknownCandidates?.[0]?.unmatchedConstraints.join(" "),
    ).toContain("缺少候选规格来源依据");
    expect(
      result.budgetUnknownCandidates?.[0]?.budgetComparison
        ?.totalPriceReason,
    ).toContain("缺少整项价格来源");
  });

  it("returns a traceable demo recommendation within budget using whole-item pricing", () => {
    const result = evaluateSelection(
      { ...requirement, budgetMax: 700_000 },
      [product()],
    );
    expect(result.status).toBe("COMPLETED");
    expect(result.recommendations[0]?.dataClassification).toBe(
      "DEMO_MOCK",
    );
    expect(result.recommendations[0]?.budgetAssessment).toBe(
      "WITHIN_BUDGET",
    );
    expect(
      result.recommendations[0]?.budgetComparison?.worthComparing,
    ).toBe(false);
  });

  it("excludes over-budget products when the budget is hard", () => {
    const result = evaluateSelection(
      { ...requirement, hardBudget: true },
      [
        product({
          price: {
            ...defaultPrice,
            minimumAmount: 700_000,
            maximumAmount: 700_000,
            wholeItemPriceAmount: 700_000,
            equipmentPriceAmount: 640_000,
            installationFeeAmount: 60_000,
          },
        }),
      ],
    );
    expect(result.status).toBe("NO_VALID_MATCH");
  });

  it("never uses unknown or expired catalog data for preliminary matching", () => {
    const result = evaluateSelection(requirement, [
      product({
        productId: "unverified",
        verificationStatus: "UNVERIFIED",
      }),
      product({
        productId: "expired",
        verificationStatus: "EXPIRED",
      }),
    ]);
    expect(result.status).toBe("NO_VALID_MATCH");
  });

  it("rejects scenario, floor and travel mismatches without using speed as a floor-derived hard cutoff", () => {
    const result = evaluateSelection(requirement, [
      product({
        productId: "wrong-scenario",
        applicableScenarios: ["NEW_BUILDING_INSTALLATION"],
      }),
      product({
        productId: "too-few-floors",
        specification: { ...product().specification, maxFloors: 6 },
      }),
      product({
        productId: "short-travel",
        specification: {
          ...product().specification,
          maxTravelM: 20,
        },
      }),
    ]);
    expect(result.status).toBe("NO_VALID_MATCH");

    const slowButComparable = evaluateSelection(requirement, [
      product({
        productId: "slow-benchmark",
        specification: { ...product().specification, speedMps: 0.5 },
      }),
    ]);
    expect(slowButComparable.status).toBe("COMPLETED");
    expect(
      slowButComparable.overBudgetCandidates?.[0]?.product.productId,
    ).toBe("slow-benchmark");
  });

  it("reports missing information without inventing values", () => {
    const result = evaluateSelection(
      { installationScenario: "OLD_BUILDING_ADDITION" },
      [],
    );
    expect(result.missingInformation).toEqual(
      expect.arrayContaining([
        "floorCount",
        "stopCount",
        "buildingHeightOrFloorHeight",
        "budgetMax",
      ]),
    );
  });

  it("is deterministic for the same input", () => {
    const left = evaluateSelection(requirement, [product()]);
    const right = evaluateSelection(requirement, [product()]);
    expect(right).toEqual(left);
  });

  it("separates explicit unmet candidates from unknown key specs and keeps a sourced 630,000 candidate as an over-budget comparison", () => {
    const validSpecification = {
      ...product().specification,
      maxStops: 8,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference:
        "DEMO fixture wheelchair access source",
    };
    const sevenStop = product({
      productId: "seven-stop-590",
      modelCode: "R630-L7",
      specification: {
        ...validSpecification,
        maxStops: 7,
      },
      price: {
        ...defaultPrice,
        minimumAmount: 590_000,
        maximumAmount: 590_000,
        equipmentPriceAmount: 530_000,
        wholeItemPriceAmount: 590_000,
      },
    });
    const unsupportedWheelchair = product({
      productId: "no-wheelchair-580",
      modelCode: "R630-NW",
      specification: {
        ...validSpecification,
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO fixture no-wheelchair source",
      },
      price: {
        ...defaultPrice,
        minimumAmount: 580_000,
        maximumAmount: 580_000,
        equipmentPriceAmount: 520_000,
        wholeItemPriceAmount: 580_000,
      },
    });
    const supportedWorthComparing = product({
      productId: "supported-630",
      specification: validSpecification,
    });
    const unknownStopCount = product({
      productId: "unknown-stops-580",
      specification: {
        ...validSpecification,
        maxStops: undefined,
      },
      price: {
        ...defaultPrice,
        minimumAmount: 580_000,
        maximumAmount: 580_000,
        equipmentPriceAmount: 520_000,
        wholeItemPriceAmount: 580_000,
      },
    });
    const unknownWheelchair = product({
      productId: "unknown-wheelchair-580",
      specification: {
        ...validSpecification,
        supportsWheelchairAccess: undefined,
        wheelchairAccessSourceReference: undefined,
      },
      price: {
        ...defaultPrice,
        minimumAmount: 580_000,
        maximumAmount: 580_000,
        equipmentPriceAmount: 520_000,
        wholeItemPriceAmount: 580_000,
      },
    });

    const result = evaluateSelection(closeoutRequirement, [
      sevenStop,
      unsupportedWheelchair,
      supportedWorthComparing,
      unknownStopCount,
      unknownWheelchair,
    ]);
    const primaryAndAlternatives = [
      ...result.recommendations,
      ...result.alternatives,
    ];
    expect(primaryAndAlternatives).toHaveLength(0);
    expect(result.rulesVersion).toBe("1.1.0");
    expect(result.improvementCandidates).toHaveLength(1);
    expect(result.improvementCandidates[0]).toMatchObject({
      product: { productId: "supported-630" },
      budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      budgetComparison: {
        worthComparing: true,
        overBudgetAmount: 30_000,
      },
      requirementResolution: {
        requirementCoverageStatus: "SATISFIED",
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: true,
      },
    });

    expect(
      (result.unmetCandidates ?? []).map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(
      expect.arrayContaining([
        "seven-stop-590",
        "no-wheelchair-580",
      ]),
    );
    for (const candidate of result.unmetCandidates ?? []) {
      expect(
        candidate.requirementResolution?.requirementCoverageStatus,
      ).toBe("NOT_MET");
      expect(candidate.budgetAssessment).toBe("UNKNOWN");
      expect(candidate.budgetComparison?.totalAmount).toEqual(
        expect.any(Number),
      );
      expect(candidate.budgetComparison?.worthComparing).not.toBe(
        true,
      );
    }
    expect(
      (result.unknownCandidates ?? []).map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(
      expect.arrayContaining([
        "unknown-stops-580",
        "unknown-wheelchair-580",
      ]),
    );
    for (const candidate of result.unknownCandidates ?? []) {
      expect(
        candidate.requirementResolution?.requirementCoverageStatus,
      ).toBe("UNKNOWN");
      expect(candidate.budgetAssessment).toBe("UNKNOWN");
      expect(candidate.budgetComparison?.totalAmount).toEqual(
        expect.any(Number),
      );
      expect(candidate.budgetComparison?.worthComparing).not.toBe(
        true,
      );
    }
  });

  it("refuses non-CNY, missing explicit price source, same-scope conflict, and equipment-only prices without choosing a low amount", () => {
    const validSpecification = {
      ...product().specification,
      maxStops: 8,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference:
        "DEMO fixture wheelchair access source",
    };
    const usdPrice = product({
      productId: "usd-580",
      specification: validSpecification,
      price: {
        ...defaultPrice,
        currency: "USD",
        minimumAmount: 580_000,
        maximumAmount: 580_000,
        equipmentPriceAmount: 520_000,
        wholeItemPriceAmount: 580_000,
      },
    });
    const genericSourceOnly = product({
      productId: "generic-source-580",
      specification: validSpecification,
      price: {
        ...defaultPrice,
        minimumAmount: 580_000,
        maximumAmount: 580_000,
        equipmentPriceAmount: 520_000,
        wholeItemPriceAmount: 580_000,
        sourceReference: undefined,
      },
      priceSourceReference: undefined,
      sourceReferences: [
        "DEMO fixture specification",
        "DEMO 产品通用资料",
      ],
    });
    const conflictingWholeItem = product({
      productId: "conflicting-630",
      specification: validSpecification,
      price: {
        ...defaultPrice,
        wholeItemPriceAmount: 630_000,
        conflictingWholeItemPriceAmount: 660_000,
        priceEvidenceConflict: true,
      },
    });
    const equipmentOnly = product({
      productId: "equipment-only",
      specification: validSpecification,
      price: {
        ...defaultPrice,
        equipmentPriceAmount: 570_000,
        installationFeeAmount: undefined,
        wholeItemPriceAmount: undefined,
        priceScope: "EQUIPMENT_ONLY",
      },
    });

    const result = evaluateSelection(closeoutRequirement, [
      usdPrice,
      genericSourceOnly,
      conflictingWholeItem,
      equipmentOnly,
    ]);
    expect(result.recommendations).toHaveLength(0);
    expect(result.alternatives).toHaveLength(0);
    expect(result.improvementCandidates).toHaveLength(0);
    const unknownBudget = result.budgetUnknownCandidates ?? [];
    expect(
      unknownBudget.map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(
      expect.arrayContaining([
        "usd-580",
        "generic-source-580",
        "conflicting-630",
        "equipment-only",
      ]),
    );
    for (const candidate of unknownBudget) {
      expect(candidate.budgetAssessment).toBe("UNKNOWN");
      expect(candidate.budgetComparison?.worthComparing).not.toBe(
        true,
      );
    }
    const byId = new Map(
      unknownBudget.map((candidate) => [
        candidate.product.productId,
        candidate,
      ]),
    );
    expect(
      byId.get("usd-580")?.budgetComparison?.totalPriceReason,
    ).toContain("非人民币");
    expect(
      byId.get("usd-580")?.budgetComparison?.totalPriceReason,
    ).toContain("不自行换汇");
    expect(
      byId.get("generic-source-580")?.budgetComparison
        ?.totalPriceReason,
    ).toContain("缺少整项价格来源");
    expect(
      byId.get("conflicting-630")?.budgetComparison,
    ).toMatchObject({
      wholeItemPriceAmount: undefined,
      wholeItemPriceEvidenceAmounts: [630_000, 660_000],
    });
    expect(
      byId.get("conflicting-630")?.budgetComparison
        ?.totalPriceReason,
    ).toContain("不自行取低价");
    expect(
      byId.get("equipment-only")?.budgetComparison
        ?.totalPriceReason,
    ).toContain("仅有设备价");
  });

  it("does not award worth-comparing without source proof for the recorded wheelchair requirement", () => {
    const result = evaluateSelection(closeoutRequirement, [
      product({
        productId: "wheelchair-claim-without-source",
        specification: {
          ...product().specification,
          maxStops: 8,
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference: undefined,
        },
      }),
    ]);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.recommendations).toHaveLength(0);
    expect(result.alternatives).toHaveLength(0);
    expect(result.unknownCandidates?.[0]).toMatchObject({
      product: { productId: "wheelchair-claim-without-source" },
      requirementResolution: {
        requirementCoverageStatus: "UNKNOWN",
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: false,
      },
    });
    expect(
      result.unknownCandidates?.[0]?.budgetComparison
        ?.worthComparing,
    ).not.toBe(true);
  });

  it("keeps historical project prices out of current budget verdicts while preserving current comparable and DEMO_MOCK pricing", () => {
    const historicalProjectPrice = product({
      productId: "historical-complete",
      modelCode: "HISTORICAL-COMPLETE",
      price: {
        ...defaultPrice,
        minimumAmount: 570_000,
        maximumAmount: 570_000,
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        currency: "CNY",
        region: "浙江省衢州市",
        validityStatus: "VALID",
        sourceReference:
          "2024年度衢州市历史项目公开中标价（非当前项目可比价）",
      },
    });
    const currentComparablePrice = product({
      productId: "current-comparable",
      modelCode: "CURRENT-COMPARABLE",
      price: {
        ...defaultPrice,
        minimumAmount: 590_000,
        maximumAmount: 590_000,
        equipmentPriceAmount: 530_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 590_000,
        priceScope: "WHOLE_ITEM",
        currency: "CNY",
        region: "广东省广州市",
        validityStatus: "VALID",
        sourceReference: "当前项目可比整项报价来源",
      },
    });
    const demoPrice = product({
      productId: "demo-comparable",
      modelCode: "DEMO-COMPARABLE",
      price: {
        ...defaultPrice,
        minimumAmount: 590_000,
        maximumAmount: 590_000,
        equipmentPriceAmount: 530_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 590_000,
        priceScope: "WHOLE_ITEM",
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK synthetic whole-item quote",
      },
    });

    const result = evaluateSelection(requirement, [
      historicalProjectPrice,
      currentComparablePrice,
      demoPrice,
    ]);

    expect(result.recommendations).toHaveLength(1);
    expect(result.alternatives).toHaveLength(1);
    expect(result.improvementCandidates).toHaveLength(0);
    expect(result.overBudgetCandidates).toHaveLength(0);
    expect(
      [...result.recommendations, ...result.alternatives].map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(
      expect.arrayContaining([
        "current-comparable",
        "demo-comparable",
      ]),
    );
    for (const candidate of [
      ...result.recommendations,
      ...result.alternatives,
    ]) {
      expect(candidate.budgetAssessment).toBe("WITHIN_BUDGET");
      expect(candidate.budgetComparison).toMatchObject({
        totalPriceStatus: "DETERMINED",
        priceScope: "WHOLE_ITEM",
        totalAmount: 590_000,
      });
    }

    const historicalCandidate =
      result.budgetUnknownCandidates?.[0];
    expect(historicalCandidate).toMatchObject({
      product: { productId: "historical-complete" },
      recommendationType: "UNKNOWN_BUDGET",
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        currency: "CNY",
        priceRegion: "浙江省衢州市",
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        priceEvidenceConflict: false,
        worthComparing: false,
      },
      requirementResolution: {
        requirementCoverageStatus: "SATISFIED",
      },
    });
    expect(
      historicalCandidate?.budgetComparison?.totalAmount,
    ).toBeUndefined();
    expect(
      historicalCandidate?.budgetComparison?.totalPriceReason,
    ).toContain("历史项目公开价");
    expect(
      historicalCandidate?.budgetComparison?.totalPriceReason,
    ).toContain("不参与当前预算判断");
    expect(
      result.budgetUnknownCandidates?.map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(["historical-complete"]);
    expect(
      isHistoricalProjectPriceScope("HISTORICAL_PROJECT_WHOLE_ITEM"),
    ).toBe(true);
    expect(isHistoricalProjectPriceScope("WHOLE_ITEM")).toBe(false);
    expect(
      toFeePriceScope("HISTORICAL_PROJECT_WHOLE_ITEM"),
    ).toBe("WHOLE_ITEM");
  });

  it("uses a new rule version for new evaluations", () => {
    expect(SELECTION_ENGINE_VERSION).toBe("1.1.0");
    expect(describeSelectionEngine().version).toBe("1.1.0");
    const result = evaluateSelection(requirement, [product()]);
    expect(result.rulesVersion).toBe("1.1.0");
  });
});
