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
  price: ProductCreateInput["price"];
}): ProductCreateInput {
  return {
    manufacturerName: "虚构厂家初筛",
    brandName: "初筛合成品牌",
    modelCode: input.modelCode,
    name: input.name,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    sourceReference: "DEMO_MOCK 初筛与方案对比集成测试规格来源",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 18,
      maxStops: input.maxStops ?? 18,
      maxTravelM: 51,
      shaftWidthMm: 1500,
      shaftDepthMm: 1400,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
    },
    price: input.price,
  };
}

describe.sequential("old-building screening DB regression", () => {
  it("persists exact requirement binding, price scope, comparison results, and sourced conflict exclusions", async () => {
    const customerUser = await prisma.user.findUniqueOrThrow({
      where: { username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase() },
      select: { id: true },
    });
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
      priceScope: "WHOLE_ITEM" as const,
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "DEMO_MOCK" as const,
      sourceReference: "DEMO_MOCK 整项合成报价",
    };
    const eligibleProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-${suffix}`,
        name: "DEMO 基准型 630kg",
        price: wholeItemPrice,
      }),
      audit,
    );
    const limitedProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-L7-${suffix}`,
        name: "DEMO 对照型 630kg（7站上限）",
        maxStops: 7,
        price: wholeItemPrice,
      }),
      audit,
    );
    const equipmentOnlyProductId = await createCatalogProduct(
      productInput({
        modelCode: `R630-EQ-${suffix}`,
        name: "DEMO 仅设备价 630kg",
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
    expect(firstRun.rulesVersion).toBe("1.0.0");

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
      rulesVersion: "1.0.0",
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
    });
    expect(
      findCandidateByProductId(
        output.overBudgetCandidates,
        limitedProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "OVER_BUDGET",
      budgetComparison: {
        totalAmount: 630_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: false,
        resolvesRecordedRequirements: false,
      },
    });
    const equipmentOnlyCandidate = [
      ...readArray(output.recommendations, "recommendations"),
      ...readArray(output.alternatives, "alternatives"),
    ]
      .map((item) => readRecord(item, "candidate"))
      .find(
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
    for (const productId of [eligibleProductId, limitedProductId]) {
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
});
