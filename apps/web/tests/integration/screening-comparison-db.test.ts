import { randomUUID } from "node:crypto";

import type { ProductCreateInput } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import { TEST_FIXTURE_IDS } from "../../scripts/test-db/seed";
import { createCatalogProduct } from "../../src/modules/mvp/store";
import { runPreliminarySelection } from "../../src/modules/selection/service";
import { prisma } from "../../src/server/prisma";

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function readRecord(
  value: unknown,
  label = "record",
): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Expected ${label} to be an object.`);
  }
  return value;
}

function readArray(value: unknown, label = "array"): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected ${label} to be an array.`);
  }
  return value;
}

function findCandidateByProductId(
  value: unknown,
  productId: string,
): Record<string, unknown> | undefined {
  for (const item of readArray(value, "candidate list")) {
    const candidate = readRecord(item, "candidate");
    const product = readRecord(candidate.product, "candidate product");
    if (product.productId === productId) {
      return candidate;
    }
  }
  return undefined;
}

function productInput(input: {
  modelCode: string;
  name: string;
  maxStops?: number;
  unknownMaxStops?: boolean;
  supportsWheelchairAccess?: boolean;
  wheelchairAccessSourceReference?: string;
  price: ProductCreateInput["price"];
}): ProductCreateInput {
  return {
    manufacturerName: "虚构厂家初筛",
    brandName: "初筛合成品牌",
    modelCode: input.modelCode,
    configurationCode: "DEFAULT",
    name: input.name,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    sourceReference: "DEMO_MOCK 初筛与方案对比集成测试规格来源",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 18,
      maxStops: input.unknownMaxStops
        ? undefined
        : input.maxStops ?? 8,
      maxTravelM: 51,
      shaftWidthMm: 1500,
      shaftDepthMm: 1400,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
      supportsWheelchairAccess: input.supportsWheelchairAccess,
      wheelchairAccessSourceReference:
        input.wheelchairAccessSourceReference,
    },
    price: input.price,
  };
}

async function createCustomerFixture() {
  const customerUser = await prisma.user.findUniqueOrThrow({
    where: {
      username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
    },
    select: { id: true },
  });
  return customerUser;
}

describe.sequential("old-building screening DB regression", () => {
  it("persists sourced wheelchair coverage, separate 8/7-stop outcomes, unknown totals, conflicting totals, and exact requirement binding", async () => {
    const customerUser = await createCustomerFixture();
    const suffix = randomUUID().slice(0, 10).toUpperCase();
    const audit = {
      actorUserId: customerUser.id,
      requestId: `screening-comparison-${suffix}`,
    };
    const wholeItemPrice = {
      minimumAmount: 630_000,
      maximumAmount: 630_000,
      equipmentPriceAmount: 570_000,
      installationFeeAmount: 60_000,
      wholeItemPriceAmount: 630_000,
      conflictingWholeItemPriceAmount: undefined,
      priceScope: "WHOLE_ITEM" as const,
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "DEMO_MOCK" as const,
      sourceReference: "DEMO_MOCK 整项合成报价",
    };
    const price580 = {
      ...wholeItemPrice,
      minimumAmount: 580_000,
      maximumAmount: 580_000,
      equipmentPriceAmount: 520_000,
      wholeItemPriceAmount: 580_000,
    };
    const price590 = {
      ...wholeItemPrice,
      minimumAmount: 590_000,
      maximumAmount: 590_000,
      equipmentPriceAmount: 530_000,
      wholeItemPriceAmount: 590_000,
    };
    const wheelchairSource =
      "DEMO_MOCK 轮椅通行合成配置来源（非工程适配）";
    const eligibleProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-${suffix}`,
        name: "DEMO 基准型 630kg（有来源支持轮椅）",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: wholeItemPrice,
      }),
      audit,
    );
    const unsupportedProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-NW-${suffix}`,
        name: "DEMO 8站同价候选（不支持轮椅）",
        maxStops: 8,
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成配置：不支持轮椅通行",
        price: price580,
      }),
      audit,
    );
    const limitedProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-L7-${suffix}`,
        name: "DEMO 对照型 630kg（7站上限）",
        maxStops: 7,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: price590,
      }),
      audit,
    );
    const equipmentOnlyProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-EQ-${suffix}`,
        name: "DEMO 仅设备价 630kg",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: {
          ...wholeItemPrice,
          installationFeeAmount: undefined,
          wholeItemPriceAmount: undefined,
          priceScope: "EQUIPMENT_ONLY",
          sourceReference: "DEMO_MOCK 仅设备价合成报价",
        },
      }),
      audit,
    );
    const conflictingPriceProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-CONFLICT-${suffix}`,
        name: "DEMO 同口径总价冲突 630kg",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: {
          ...wholeItemPrice,
          wholeItemPriceAmount: 630_000,
          conflictingWholeItemPriceAmount: 660_000,
          priceEvidenceConflict: true,
          sourceReference: "DEMO_MOCK 同口径冲突整项报价证据",
        },
      }),
      audit,
    );
    const usdProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-USD-${suffix}`,
        name: "DEMO 非人民币报价 580 USD",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: {
          ...price580,
          currency: "USD",
          sourceReference: "DEMO_MOCK USD 整项报价来源",
        },
      }),
      audit,
    );
    const missingPriceSourceProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-NO-PRICE-SOURCE-${suffix}`,
        name: "DEMO 缺整项价格来源 580k",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: {
          ...price580,
          sourceReference: undefined,
        },
      }),
      audit,
    );
    const unknownStopsProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-UNKNOWN-STOPS-${suffix}`,
        name: "DEMO 停靠站未知 580k",
        unknownMaxStops: true,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: price580,
      }),
      audit,
    );

    const project = await prisma.project.create({
      data: {
        projectCode: `DEMO-SCREEN-${suffix}`,
        customerId: TEST_FIXTURE_IDS.customer,
        name: `DEMO_MOCK 广州旧楼初筛对比 ${suffix}`,
        address: "中国广东省广州市 DEMO_MOCK 初筛对比合成地址",
        projectType: "OLD_BUILDING_ADDITION",
        createdById: customerUser.id,
      },
    });
    const confirmedFields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      stopCount: 8,
      floorHeight: 3,
      budgetMin: 400_000,
      budgetMax: 600_000,
      externalInstallationAllowed: false,
      wheelchairAccessRequired: true,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const requirementV1 = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 1,
        fields: confirmedFields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUser.id,
        updatedById: customerUser.id,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: requirementV1.id,
        version: 1,
        source: "USER_EDIT",
        snapshot: confirmedFields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customerUser.id,
      },
    });

    const firstRun = await runPreliminarySelection({
      projectId: project.id,
      userId: customerUser.id,
      requirementVersion: 1,
    });
    expect(firstRun.requirementId).toBe(requirementV1.id);
    expect(firstRun.rulesVersion).toBe("1.1.0");

    const storedFirst = await prisma.selectionRun.findUniqueOrThrow({
      where: { id: firstRun.id },
      select: {
        requirementId: true,
        requirementProjectId: true,
        rulesVersion: true,
        inputSnapshot: true,
        outputSnapshot: true,
      },
    });
    expect(storedFirst).toMatchObject({
      requirementId: requirementV1.id,
      requirementProjectId: project.id,
      rulesVersion: "1.1.0",
      inputSnapshot: {
        projectId: project.id,
        requirementId: requirementV1.id,
        requirementVersion: 1,
        requirementStatus: "CUSTOMER_CONFIRMED",
        siteMeasurements: null,
        confirmedFields: {
          floorCount: 8,
          stopCount: 8,
          budgetMax: 600_000,
          wheelchairAccessRequired: true,
        },
      },
    });
    const inputSnapshot = readRecord(
      storedFirst.inputSnapshot,
      "input snapshot",
    );
    const productSnapshots = readArray(
      inputSnapshot.products,
      "snapshot products",
    ).map((item) => readRecord(item, "snapshot product"));
    const eligibleSnapshot = productSnapshots.find(
      (item) => item.productId === eligibleProductId,
    );
    expect(eligibleSnapshot).toMatchObject({
      productId: eligibleProductId,
      specificationVersion: 1,
      priceVersion: 1,
      verificationStatus: "DEMO_MOCK",
      specificationSourceReference:
        "DEMO_MOCK 初筛与方案对比集成测试规格来源",
      priceSourceReference: "DEMO_MOCK 整项合成报价",
      specification: {
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
      },
      price: {
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 630_000,
      },
    });

    const output = readRecord(storedFirst.outputSnapshot, "output");
    const improvement = findCandidateByProductId(
      output.improvementCandidates,
      eligibleProductId,
    );
    expect(improvement).toMatchObject({
      budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      budgetComparison: {
        referenceBudgetMax: 600_000,
        totalAmount: 630_000,
        overBudgetAmount: 30_000,
        overBudgetPercent: 5,
        worthComparing: true,
      },
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        wheelchairAccessRequired: true,
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: true,
        requirementCoverageStatus: "SATISFIED",
        resolvesRecordedRequirements: true,
      },
    });
    expect(
      readArray(improvement?.matchingReasons, "matching reasons").join(
        " ",
      ),
    ).toContain("超出参考预算 ¥30,000");
    expect(
      readArray(improvement?.matchingReasons, "matching reasons").join(
        " ",
      ),
    ).toContain("轮椅通行");

    expect(
      readArray(output.recommendations, "recommendations"),
    ).toHaveLength(0);
    expect(
      readArray(output.alternatives, "alternatives"),
    ).toHaveLength(0);

    const unmet = findCandidateByProductId(
      output.unmetCandidates,
      unsupportedProductId,
    );
    expect(unmet).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 580_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: true,
        wheelchairAccessCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    const limitedUnmet = findCandidateByProductId(
      output.unmetCandidates,
      limitedProductId,
    );
    expect(limitedUnmet).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 590_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      readArray(
        limitedUnmet?.unmatchedConstraints,
        "limited constraints",
      ).join(" "),
    ).toContain(
      "候选最大停靠站 7 站，低于已记录实际停靠 8 站需求",
    );
    expect(
      findCandidateByProductId(
        output.overBudgetCandidates,
        eligibleProductId,
      ),
    ).toBeUndefined();
    expect(
      findCandidateByProductId(
        output.improvementCandidates,
        eligibleProductId,
      ),
    ).toBeDefined();

    expect(
      findCandidateByProductId(
        output.unknownCandidates,
        unknownStopsProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNKNOWN_REQUIREMENT",
      budgetComparison: {
        totalAmount: 580_000,
        worthComparing: false,
      },
      requirementResolution: {
        requirementCoverageStatus: "UNKNOWN",
        stopCovered: false,
        resolvesRecordedRequirements: false,
      },
    });

    const budgetUnknownCandidates = readArray(
      output.budgetUnknownCandidates,
      "budget unknown candidates",
    ).map((item) => readRecord(item, "budget unknown candidate"));
    const budgetUnknownIds = new Set([
      equipmentOnlyProductId,
      conflictingPriceProductId,
      usdProductId,
      missingPriceSourceProductId,
    ]);
    const targetBudgetUnknownCandidates =
      budgetUnknownCandidates.filter((candidate) =>
        budgetUnknownIds.has(
          String(
            readRecord(candidate.product, "candidate product")
              .productId,
          ),
        ),
      );
    expect(targetBudgetUnknownCandidates).toHaveLength(4);
    const equipmentOnlyCandidate = targetBudgetUnknownCandidates.find(
      (candidate) =>
        readRecord(candidate.product, "candidate product").productId ===
        equipmentOnlyProductId,
    );
    expect(equipmentOnlyCandidate).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
      },
    });
    const conflictingCandidate = targetBudgetUnknownCandidates.find(
      (candidate) =>
        readRecord(candidate.product, "candidate product").productId ===
        conflictingPriceProductId,
    );
    expect(conflictingCandidate).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceEvidenceConflict: true,
        wholeItemPriceEvidenceAmounts: [630_000, 660_000],
      },
    });
    const conflictingComparison = readRecord(
      conflictingCandidate?.budgetComparison,
      "comparison",
    );
    expect(conflictingComparison.totalAmount).toBeUndefined();
    expect(conflictingComparison.wholeItemPriceAmount).toBeUndefined();
    expect(
      String(conflictingComparison.totalPriceReason),
    ).toContain("不自行取低价");
    const usdCandidate = targetBudgetUnknownCandidates.find(
      (candidate) =>
        readRecord(candidate.product, "candidate product").productId ===
        usdProductId,
    );
    expect(usdCandidate).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        currency: "USD",
        worthComparing: false,
      },
    });
    expect(
      String(
        readRecord(usdCandidate?.budgetComparison, "USD comparison")
          .totalPriceReason,
      ),
    ).toContain("不自行换汇");
    const missingPriceSourceCandidate =
      targetBudgetUnknownCandidates.find(
      (candidate) =>
        readRecord(candidate.product, "candidate product").productId ===
        missingPriceSourceProductId,
    );
    expect(
      String(
        readRecord(
          missingPriceSourceCandidate?.budgetComparison,
          "missing price source comparison",
        ).totalPriceReason,
      ),
    ).toContain("缺少整项价格来源");

    const persistedRecommendations =
      await prisma.selectionRecommendation.findMany({
        where: {
          selectionRunId: firstRun.id,
          productId: {
            in: [
              eligibleProductId,
              unsupportedProductId,
              limitedProductId,
              equipmentOnlyProductId,
              conflictingPriceProductId,
              usdProductId,
              missingPriceSourceProductId,
              unknownStopsProductId,
            ],
          },
        },
        select: { productId: true, budgetAssessment: true },
      });
    expect(persistedRecommendations).toEqual([
      {
        productId: eligibleProductId,
        budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      },
    ]);

    const conflictedFields = {
      ...confirmedFields,
      shaftWidthMm: 1400,
      fieldProvenance: {
        shaftWidthMm: {
          kind: "MANUAL_ENTRY" as const,
          value: 1400,
          requestId: `manual-${suffix}`,
          updatedById: customerUser.id,
          updatedAt: "2026-12-17T00:00:00.000Z",
        },
      },
    };
    const requirementV2 = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: conflictedFields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUser.id,
        updatedById: customerUser.id,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: requirementV2.id,
        version: 2,
        source: "USER_EDIT",
        snapshot: conflictedFields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customerUser.id,
      },
    });

    const secondRun = await runPreliminarySelection({
      projectId: project.id,
      userId: customerUser.id,
      requirementVersion: 2,
    });
    expect(secondRun.requirementId).toBe(requirementV2.id);
    const storedSecond = await prisma.selectionRun.findUniqueOrThrow({
      where: { id: secondRun.id },
      select: {
        requirementId: true,
        inputSnapshot: true,
        outputSnapshot: true,
      },
    });
    expect(storedSecond.requirementId).toBe(requirementV2.id);
    const secondInput = readRecord(
      storedSecond.inputSnapshot,
      "second input snapshot",
    );
    expect(secondInput).toMatchObject({
      requirementVersion: 2,
      siteMeasurements: {
        shaftWidthMm: {
          valueMm: 1400,
          source: "MANUAL_ENTRY",
        },
      },
    });
    const excluded = readArray(
      readRecord(storedSecond.outputSnapshot, "second output")
        .excludedCandidates,
      "excluded candidates",
    ).map((item) => readRecord(item, "excluded candidate"));
    for (const productId of [
      eligibleProductId,
      unsupportedProductId,
      limitedProductId,
    ]) {
      const excludedCandidate = excluded.find(
        (candidate) =>
          readRecord(candidate.product, "excluded product").productId ===
          productId,
      );
      expect(excludedCandidate).toMatchObject({
        exclusionReason: "SITE_DIMENSION_CONFLICT",
        conflictItems: [
          expect.objectContaining({
            key: "shaftWidthMm",
            status: "CONFLICT",
            measuredMm: 1400,
            candidateRequirementMm: 1500,
          }),
        ],
      });
    }
    expect(
      await prisma.selectionRecommendation.count({
        where: { selectionRunId: secondRun.id },
      }),
    ).toBe(0);
  });

  it("uses actual stops when floor count and stop count differ", async () => {
    const customerUser = await createCustomerFixture();
    const suffix = randomUUID().slice(0, 10).toUpperCase();
    const audit = {
      actorUserId: customerUser.id,
      requestId: `screening-floor-stop-${suffix}`,
    };
    const price = {
      minimumAmount: 630_000,
      maximumAmount: 630_000,
      equipmentPriceAmount: 570_000,
      installationFeeAmount: 60_000,
      wholeItemPriceAmount: 630_000,
      priceScope: "WHOLE_ITEM" as const,
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "DEMO_MOCK" as const,
      sourceReference: "DEMO_MOCK 10层8站整项合成报价",
    };
    const price590 = {
      ...price,
      minimumAmount: 590_000,
      maximumAmount: 590_000,
      equipmentPriceAmount: 530_000,
      wholeItemPriceAmount: 590_000,
      sourceReference: "DEMO_MOCK 10层8站59万整项合成报价",
    };
    const wheelchairSource =
      "DEMO_MOCK 10层8站轮椅通行合成配置来源（非工程适配）";
    const eightStopProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-10F8S-${suffix}`,
        name: "DEMO 10层建筑8站项目候选",
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price,
      }),
      audit,
    );
    const sevenStopProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-10F7S-${suffix}`,
        name: "DEMO 10层建筑7站上限对照",
        maxStops: 7,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        price: price590,
      }),
      audit,
    );
    const project = await prisma.project.create({
      data: {
        projectCode: `DEMO-FLOOR-STOP-${suffix}`,
        customerId: TEST_FIXTURE_IDS.customer,
        name: `DEMO_MOCK 10层8站项目 ${suffix}`,
        address: "中国广东省广州市 DEMO_MOCK 10层8站合成地址",
        projectType: "OLD_BUILDING_ADDITION",
        createdById: customerUser.id,
      },
    });
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 10,
      stopCount: 8,
      floorHeight: 3,
      budgetMax: 600_000,
      externalInstallationAllowed: false,
      wheelchairAccessRequired: true,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const requirement = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 1,
        fields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUser.id,
        updatedById: customerUser.id,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: requirement.id,
        version: 1,
        source: "USER_EDIT",
        snapshot: fields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customerUser.id,
      },
    });
    const run = await runPreliminarySelection({
      projectId: project.id,
      userId: customerUser.id,
      requirementVersion: 1,
    });
    expect(run.rulesVersion).toBe("1.1.0");
    const stored = await prisma.selectionRun.findUniqueOrThrow({
      where: { id: run.id },
      select: {
        requirementId: true,
        inputSnapshot: true,
        outputSnapshot: true,
      },
    });
    expect(stored.requirementId).toBe(requirement.id);
    expect(stored.inputSnapshot).toMatchObject({
      requirementId: requirement.id,
      requirementVersion: 1,
      confirmedFields: {
        floorCount: 10,
        stopCount: 8,
        wheelchairAccessRequired: true,
      },
    });
    const output = readRecord(stored.outputSnapshot, "output");
    expect(
      findCandidateByProductId(
        output.improvementCandidates,
        eightStopProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        wheelchairAccessRequired: true,
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: true,
        requirementCoverageStatus: "SATISFIED",
        resolvesRecordedRequirements: true,
      },
    });
    const sevenStop = findCandidateByProductId(
      output.unmetCandidates,
      sevenStopProductId,
    );
    expect(sevenStop).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 590_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      [
        ...readArray(output.recommendations, "recommendations"),
        ...readArray(output.alternatives, "alternatives"),
      ]
        .map((item) => readRecord(item, "candidate"))
        .some(
          (candidate) =>
            readRecord(candidate.product, "candidate product")
              .productId === sevenStopProductId,
        ),
    ).toBe(false);
    const sevenStopConstraints = readArray(
      sevenStop?.unmatchedConstraints,
      "seven-stop constraints",
    ).join(" ");
    expect(sevenStopConstraints).toContain(
      "实际停靠 8 站需求",
    );
    expect(sevenStopConstraints).not.toContain(
      "实际停靠 10 站需求",
    );
  });
});
