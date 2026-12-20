import { randomUUID } from "node:crypto";

import type { ProductCreateInput } from "@elevator/contracts";
import type { SelectionResult } from "../../../../packages/selection-engine/src/index";
import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { TEST_FIXTURE_IDS } from "../../scripts/test-db/seed";
import {
  addSalesFollowUp,
  createCatalogProduct,
  createSalesHandoff,
  createSelectionRun,
  listSalesHandoffs,
} from "../../src/modules/mvp/store";
import { buildSalesInitialScreeningSummary } from "../../src/modules/selection/sales-screening-summary";
import { runPreliminarySelection } from "../../src/modules/selection/service";
import { resolveBoundSalesHandoffSelectionRun } from "../../src/modules/workbench/selection-consistency";
import { prisma } from "../../src/server/prisma";

async function createCustomerFixture() {
  return prisma.user.findUniqueOrThrow({
    where: {
      username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
    },
    select: { id: true },
  });
}

type RequirementFixtureFields = {
  installationScenario: "OLD_BUILDING_ADDITION";
  buildingUse: string;
  floorCount: number;
  stopCount?: number;
  floorHeight: number;
  budgetMin?: number;
  budgetMax: number;
  externalInstallationAllowed: boolean;
  wheelchairAccessRequired?: boolean;
  drawingStatus?:
    | "NONE"
    | "AVAILABLE_NOT_ANALYZED"
    | "ANALYSIS_UNAVAILABLE";
  missingFields: string[];
  professionalReviewRequired: boolean;
} & Prisma.InputJsonObject;

function confirmedFields(
  overrides: Partial<{
    budgetMax: number;
    floorCount: number;
    stopCount: number;
    wheelchairAccessRequired: boolean;
  }> = {},
): RequirementFixtureFields {
  return {
    installationScenario: "OLD_BUILDING_ADDITION" as const,
    buildingUse: "住宅",
    floorCount: overrides.floorCount ?? 8,
    stopCount: overrides.stopCount ?? 8,
    floorHeight: 3,
    budgetMin: 400_000,
    budgetMax: overrides.budgetMax ?? 600_000,
    externalInstallationAllowed: false,
    wheelchairAccessRequired:
      overrides.wheelchairAccessRequired ?? true,
    drawingStatus: "AVAILABLE_NOT_ANALYZED",
    missingFields: [],
    professionalReviewRequired: true,
  };
}

async function createProjectWithRequirement(input: {
  customerUserId: string;
  suffix: string;
  version?: number;
  fields?: RequirementFixtureFields;
}) {
  const project = await prisma.project.create({
    data: {
      projectCode: `DEMO-SURVEY-${input.suffix}`,
      customerId: TEST_FIXTURE_IDS.customer,
      name: `DEMO_MOCK 初筛到勘察 ${input.suffix}`,
      address: "中国广东省广州市 DEMO_MOCK 初筛到勘察合成地址",
      projectType: "OLD_BUILDING_ADDITION",
      createdById: input.customerUserId,
    },
  });
  const fields = input.fields ?? confirmedFields();
  const requirement = await prisma.buildingRequirement.create({
    data: {
      projectId: project.id,
      installationScenario: "OLD_BUILDING_ADDITION",
      status: "CUSTOMER_CONFIRMED",
      version: input.version ?? 1,
      fields,
      missingFields: [],
      professionalReviewRequired: true,
      createdById: input.customerUserId,
      updatedById: input.customerUserId,
    },
  });
  await prisma.requirementRevision.create({
    data: {
      requirementId: requirement.id,
      version: input.version ?? 1,
      source: "USER_EDIT",
      snapshot: fields,
      missingFields: [],
      status: "CUSTOMER_CONFIRMED",
      createdById: input.customerUserId,
    },
  });
  return { project, requirement };
}

function catalogProduct(
  modelCode: string,
): ProductCreateInput {
  return {
    manufacturerName: "虚构厂家初筛勘察",
    brandName: "初筛到勘察合成品牌",
    modelCode,
    configurationCode: "DEFAULT",
    name: `DEMO 初筛到勘察候选 ${modelCode}`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    sourceReference: "DEMO_MOCK 初筛到勘察规格来源",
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
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference:
        "DEMO_MOCK 初筛到勘察轮椅配置来源",
    },
    price: {
      minimumAmount: 590_000,
      maximumAmount: 590_000,
      equipmentPriceAmount: 530_000,
      installationFeeAmount: 60_000,
      wholeItemPriceAmount: 590_000,
      priceScope: "WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "DEMO_MOCK",
      sourceReference: "DEMO_MOCK 初筛到勘察整项报价来源",
    },
  };
}

async function findHandoff(handoffId: string) {
  const handoffs = await listSalesHandoffs();
  const handoff = handoffs.find((item) => item.id === handoffId);
  if (!handoff) {
    throw new Error("EXPECTED_SALES_HANDOFF_MISSING");
  }
  return handoff;
}

describe.sequential("sales initial screening to survey DB regression", () => {
  it("reads the bound snapshot, ignores later catalog changes, and keeps stale handoffs read-only", async () => {
    const customer = await createCustomerFixture();
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const modelCode = `R630-${suffix}`;
    const productId = await createCatalogProduct(
      catalogProduct(modelCode),
      {
        actorUserId: customer.id,
        requestId: `survey-product-${suffix}`,
      },
    );
    const { project, requirement } =
      await createProjectWithRequirement({
        customerUserId: customer.id,
        suffix,
      });
    const runV1 = await runPreliminarySelection({
      projectId: project.id,
      userId: customer.id,
      requirementVersion: 1,
    });
    const handoffId = await createSalesHandoff({
      projectId: project.id,
      createdById: customer.id,
      summary: "DEMO_MOCK 初筛到勘察交接",
      budgetConcern: "DEMO_MOCK 待核实整项报价范围",
    });
    expect(runV1.requirementId).toBe(requirement.id);
    expect(runV1.rulesVersion).toBe("1.1.0");

    await prisma.productPrice.updateMany({
      where: { productId },
      data: {
        minimumAmount: 690_000,
        maximumAmount: 690_000,
        equipmentPriceAmount: 630_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 690_000,
      },
    });
    await prisma.productModel.update({
      where: { id: productId },
      data: { modelCode: `MUT-${suffix}` },
    });

    const firstHandoff = await findHandoff(handoffId);
    const firstBoundRun =
      resolveBoundSalesHandoffSelectionRun(firstHandoff);
    expect(firstBoundRun).toMatchObject({
      id: runV1.id,
      requirementId: requirement.id,
    });
    const firstSummary = buildSalesInitialScreeningSummary({
      projectId: project.id,
      boundRequirementId: firstHandoff.boundRequirementId,
      boundSelectionRunId: firstHandoff.boundSelectionRunId,
      requirement: firstHandoff.requirement,
      run: firstBoundRun,
    });
    expect(firstSummary).toMatchObject({
      availability: "AVAILABLE",
      requirementVersion: 1,
      stopCount: 8,
      referenceBudgetMax: 600_000,
      wheelchairAccessRequired: true,
    });
    const firstCandidate = firstSummary.candidates.find(
      (candidate) => candidate.productId === productId,
    );
    expect(firstCandidate?.productLabel).toContain(modelCode);
    expect(firstCandidate?.productLabel).not.toContain(`MUT-${suffix}`);
    expect(firstCandidate?.budget).toMatchObject({
      status: "WITHIN_BUDGET",
      totalAmount: 590_000,
      referenceBudgetMax: 600_000,
      deltaAmount: -10_000,
    });
    expect(firstCandidate?.budget.label).toBe(
      "参考预算内，较参考预算上限低 ¥10,000",
    );
    expect(firstSummary.siteChecks).toHaveLength(4);

    const requirementV2 = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: confirmedFields({ budgetMax: 450_000 }),
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customer.id,
        updatedById: customer.id,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: requirementV2.id,
        version: 2,
        source: "USER_EDIT",
        snapshot: confirmedFields({ budgetMax: 450_000 }),
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customer.id,
      },
    });
    const runV2 = await runPreliminarySelection({
      projectId: project.id,
      userId: customer.id,
      requirementVersion: 2,
    });
    expect(runV2.requirementId).toBe(requirementV2.id);

    const staleHandoff = await findHandoff(handoffId);
    expect(staleHandoff).toMatchObject({
      selectionState: "STALE",
      selectionActionable: false,
      handoffRequiresReview: true,
      requirement: { id: requirement.id, version: 1 },
    });
    const staleBoundRun =
      resolveBoundSalesHandoffSelectionRun(staleHandoff);
    expect(staleBoundRun?.id).toBe(runV1.id);
    const staleSummary = buildSalesInitialScreeningSummary({
      projectId: project.id,
      boundRequirementId: staleHandoff.boundRequirementId,
      boundSelectionRunId: staleHandoff.boundSelectionRunId,
      requirement: staleHandoff.requirement,
      run: staleBoundRun,
    });
    expect(staleSummary).toMatchObject({
      availability: "AVAILABLE",
      requirementVersion: 1,
      referenceBudgetMax: 600_000,
      stopCount: 8,
    });
    expect(
      staleSummary.candidates.find(
        (candidate) => candidate.productId === productId,
      )?.budget,
    ).toMatchObject({
      status: "WITHIN_BUDGET",
      totalAmount: 590_000,
    });

    await expect(
      addSalesFollowUp({
        handoffId,
        authorUserId: customer.id,
        data: {
          projectId: project.id,
          status: "IN_FOLLOW_UP",
          contactStatus: "DEMO_MOCK 旧交接写入尝试",
          note: "DEMO_MOCK 客户更新需求后禁止继续使用旧交接写入",
        },
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CONTEXT_STALE",
      status: 409,
    });
    expect(
      await prisma.salesFollowUpNote.count({ where: { handoffId } }),
    ).toBe(0);
  });

  it("keeps the existing no-selection handoff gate", async () => {
    const customer = await createCustomerFixture();
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const { project } = await createProjectWithRequirement({
      customerUserId: customer.id,
      suffix,
    });

    await expect(
      createSalesHandoff({
        projectId: project.id,
        createdById: customer.id,
        summary: "DEMO_MOCK 无选型交接不得创建",
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_SELECTION_REQUIRED",
      status: 409,
    });
    expect(
      await prisma.salesHandoff.count({
        where: { projectId: project.id },
      }),
    ).toBe(0);
  });

  it("keeps a legacy selection snapshot missing newer fields readable", async () => {
    const customer = await createCustomerFixture();
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const legacyProductId = await createCatalogProduct(
      catalogProduct(`LEGACY-${suffix}`),
      {
        actorUserId: customer.id,
        requestId: `legacy-product-${suffix}`,
      },
    );
    const legacyFields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const { project, requirement } =
      await createProjectWithRequirement({
        customerUserId: customer.id,
        suffix,
        fields: legacyFields,
      });
    const legacyResult: SelectionResult = {
      status: "COMPLETED",
      rulesVersion: "1.0.0",
      recommendations: [
        {
          product: {
            productId: legacyProductId,
            manufacturer: "DEMO_MOCK 旧版厂家",
            brand: "旧版品牌",
            modelCode: `LEGACY-${suffix}`,
            name: "DEMO_MOCK 旧版 1000kg",
            applicableScenarios: ["OLD_BUILDING_ADDITION"],
            verificationStatus: "DEMO_MOCK",
            specification: {
              capacityKg: 1000,
              speedMps: 1.5,
              maxFloors: 18,
              maxTravelM: 51,
            },
            price: {
              minimumAmount: 450_000,
              maximumAmount: 480_000,
              currency: "CNY",
              validityStatus: "DEMO_MOCK",
              sourceReference: "DEMO_MOCK 旧版价格来源",
            },
            sourceReferences: ["DEMO_MOCK 旧版规格来源"],
            specificationVersion: 1,
          },
          budgetAssessment: "WITHIN_BUDGET",
          recommendationType: "PRIMARY",
          score: 100,
          matchingReasons: ["旧版演示规则生成"],
          unmatchedConstraints: [],
          warnings: ["该产品为 DEMO_MOCK"],
          sourceReferences: ["DEMO_MOCK 旧版规格来源"],
          dataClassification: "DEMO_MOCK",
        },
      ],
      alternatives: [],
      improvementCandidates: [],
      missingInformation: [],
      riskWarnings: ["本结果仅为基于已记录需求的初步建议。"],
      professionalReviewRequired: true,
      derivedTargets: {
        minimumCapacityKg: 1000,
        minimumSpeedMps: 1.5,
        estimatedBuildingHeightM: 24,
      },
    };
    const run = await createSelectionRun({
      projectId: project.id,
      requirementId: requirement.id,
      expectedRequirementVersion: 1,
      createdById: customer.id,
      inputSnapshot: {
        projectId: project.id,
        requirementId: requirement.id,
        requirementVersion: 1,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: legacyFields,
      },
      result: legacyResult,
    });
    const handoffId = await createSalesHandoff({
      projectId: project.id,
      createdById: customer.id,
      summary: "DEMO_MOCK 历史交接",
    });
    const handoff = await findHandoff(handoffId);
    const boundRun = resolveBoundSalesHandoffSelectionRun(handoff);
    expect(boundRun?.id).toBe(run.id);
    const summary = buildSalesInitialScreeningSummary({
      projectId: project.id,
      boundRequirementId: handoff.boundRequirementId,
      boundSelectionRunId: handoff.boundSelectionRunId,
      requirement: handoff.requirement,
      run: boundRun,
    });
    expect(summary).toMatchObject({
      availability: "AVAILABLE",
      rulesVersion: "1.0.0",
      requirementVersion: 1,
      stopCount: null,
      wheelchairAccessRequired: null,
    });
    expect(summary.candidates[0]).toMatchObject({
      productId: legacyProductId,
      group: "PRIMARY",
      budget: {
        status: "WITHIN_BUDGET",
        label: "参考预算内（初筛快照未记录预算差额）",
      },
    });
    expect(
      summary.siteChecks.every(
        (check) =>
          check.status === "UNKNOWN" &&
          check.message.includes("初筛快照未记录"),
      ),
    ).toBe(true);
  });
});
