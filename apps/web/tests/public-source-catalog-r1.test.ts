import { productCreateSchema } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  evaluateSelection,
  type SelectionProduct,
} from "../../../packages/selection-engine/src/index";
import {
  catalogMachineRoomLabel,
  catalogPriceScopeLabel,
  catalogPriceSummary,
  catalogWheelchairLabel,
} from "../src/modules/mvp/catalog-presentation";
import { PUBLIC_SOURCE_CATALOG_R1 } from "./fixtures/public-source-catalog-r1";

function toSelectionProduct(
  index: number,
): SelectionProduct {
  const fixture = PUBLIC_SOURCE_CATALOG_R1[index]!;
  return selectionProductFromCreate(
    fixture.key,
    fixture.create,
  );
}

function selectionProductFromCreate(
  productId: string,
  create: (typeof PUBLIC_SOURCE_CATALOG_R1)[number]["create"],
): SelectionProduct {
  return {
    productId,
    manufacturer: create.manufacturerName,
    brand: create.brandName,
    modelCode: create.modelCode,
    configurationCode: create.configurationCode,
    name: create.name,
    applicableScenarios: create.applicableScenarios,
    verificationStatus: "VERIFIED",
    specification: create.specification,
    price: create.price,
    specificationSourceReference: create.sourceReference,
    priceSourceReference: create.price?.sourceReference,
    sourceReferences: [
      create.sourceReference,
      create.specification.wheelchairAccessSourceReference,
      create.price?.sourceReference,
    ].filter((value): value is string => Boolean(value)),
  };
}

describe("public source catalog R1 fixtures", () => {
  it("contains three to five contract-valid public records with traceable sources", () => {
    expect(PUBLIC_SOURCE_CATALOG_R1.length).toBeGreaterThanOrEqual(3);
    expect(PUBLIC_SOURCE_CATALOG_R1.length).toBeLessThanOrEqual(5);
    for (const fixture of PUBLIC_SOURCE_CATALOG_R1) {
      expect(
        productCreateSchema.safeParse(fixture.create).success,
        fixture.key,
      ).toBe(true);
      expect(fixture.create.verificationStatus).toBe("UNVERIFIED");
      expect(fixture.create.configurationCode.trim().length).toBeGreaterThan(
        0,
      );
      expect(fixture.create.sourceReference).toMatch(
        /https?:\/\/[^\s]+/,
      );
      expect(fixture.create.sourceReference).toMatch(
        /\d{4}-\d{2}-\d{2}|未标注发布日期/,
      );
      expect(fixture.sourceUrl).toMatch(/^https?:\/\//);
      expect(fixture.sourceDate.length).toBeGreaterThan(0);
    }
    expect(
      new Set(
        PUBLIC_SOURCE_CATALOG_R1.map(
          (fixture) =>
            `${fixture.create.brandName}|${fixture.create.modelCode}|${fixture.create.configurationCode}`,
        ),
      ).size,
    ).toBe(PUBLIC_SOURCE_CATALOG_R1.length);
  });

  it("retains the public winning-bid project, region and fee scope without calling it a generic quote", () => {
    const xio = PUBLIC_SOURCE_CATALOG_R1[0]!.create;
    expect(xio.specification).toMatchObject({
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 6,
      maxStops: 5,
      machineRoomType: "MRL",
      supportsWheelchairAccess: true,
    });
    expect(xio.specification.maxTravelM).toBeUndefined();
    expect(xio.specification.shaftWidthMm).toBeUndefined();
    expect(xio.specification.pitDepthMm).toBeUndefined();
    expect(xio.specification.overheadMm).toBeUndefined();
    expect(xio.price).toMatchObject({
      equipmentPriceAmount: 510_000,
      installationFeeAmount: 60_000,
      wholeItemPriceAmount: 570_000,
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
      currency: "CNY",
      region: "浙江省衢州市",
    });
    expect(xio.price?.equipmentPriceAmount).toBe(510_000);
    expect(xio.price?.installationFeeAmount).toBe(60_000);
    expect(
      (xio.price?.equipmentPriceAmount ?? 0) +
        (xio.price?.installationFeeAmount ?? 0),
    ).toBe(xio.price?.wholeItemPriceAmount);
    expect(xio.price?.sourceReference).toContain(
      "2024年度衢州市本级保障性住房加装电梯采购项目",
    );
    expect(xio.price?.sourceReference).toContain(
      "报价文件第3页",
    );
    expect(xio.price?.sourceReference).toContain(
      "设备费第1项510,000元/台",
    );
    expect(xio.price?.sourceReference).toContain(
      "安装费第1项60,000元/台",
    );
    expect(xio.price?.sourceReference).toContain(
      "招标文件第三章",
    );
    expect(xio.description).toContain("交钥匙工程");
  });

  it("keeps KONE series limits distinct from a single configuration", () => {
    const kone = PUBLIC_SOURCE_CATALOG_R1[1]!.create;
    expect(kone.applicableScenarios).toEqual(
      expect.arrayContaining([
        "OLD_BUILDING_ADDITION",
        "NEW_BUILDING_INSTALLATION",
      ]),
    );
    expect(kone.specification.capacityKg).toBeUndefined();
    expect(kone.specification.speedMps).toBeUndefined();
    expect(kone.specification.maxFloors).toBeUndefined();
    expect(kone.specification.maxStops).toBeUndefined();
    expect(kone.specification.maxTravelM).toBeUndefined();
    expect(kone.description).toContain("系列/型号上限");
    expect(kone.description).toContain("不是某一单一配置");
    expect(kone.sourceReference).toContain("非单一配置规格");
  });

  it("keeps unpublished parameters and prices explicitly missing for incomplete public records", () => {
    const hitachi = PUBLIC_SOURCE_CATALOG_R1[2]!.create;
    expect(hitachi.specification.capacityKg).toBeUndefined();
    expect(hitachi.specification.speedMps).toBeUndefined();
    expect(hitachi.specification.maxStops).toBeUndefined();
    expect(hitachi.specification.maxTravelM).toBeUndefined();
    expect(hitachi.price).toBeUndefined();
    expect(
      catalogPriceSummary(undefined),
    ).toBe("待核实");
    expect(
      catalogMachineRoomLabel("UNKNOWN"),
    ).toBe("待核实");
    expect(
      catalogWheelchairLabel({
        ...hitachi.specification,
      }),
    ).toBe("待核实");
  });

  it("shows formatter labels for public price scope and region", () => {
    expect(catalogPriceScopeLabel("WHOLE_ITEM")).toContain(
      "整项价格",
    );
    expect(
      catalogPriceScopeLabel("HISTORICAL_PROJECT_WHOLE_ITEM"),
    ).toContain("不参与当前预算对照");
    expect(catalogPriceSummary(PUBLIC_SOURCE_CATALOG_R1[0]!.create.price))
      .toBe("历史项目整项 ¥570,000（浙江省衢州市）");
  });

  it("distinguishes sourced wheelchair support from unsupported or unknown data", () => {
    expect(
      catalogWheelchairLabel({
        machineRoomType: "MRL",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: "公开报价文件（2024-05-09）",
      }),
    ).toBe("有来源支持");
    expect(
      catalogWheelchairLabel({
        machineRoomType: "MRL",
        supportsWheelchairAccess: true,
      }),
    ).toBe("声明支持（来源待核实）");
    expect(
      catalogWheelchairLabel({
        machineRoomType: "MRL",
        supportsWheelchairAccess: false,
      }),
    ).toBe("不支持");
    expect(
      catalogWheelchairLabel({
        machineRoomType: "UNKNOWN",
      }),
    ).toBe("待核实");
  });

  it("never promotes reviewed public records with unknown key specifications to a clear match", () => {
    const result = evaluateSelection(
      {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 6,
        stopCount: 5,
        floorHeight: 2.8,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        wheelchairAccessRequired: true,
      },
      PUBLIC_SOURCE_CATALOG_R1.map((_, index) =>
        toSelectionProduct(index),
      ),
    );
    expect(result.recommendations).toHaveLength(0);
    expect(result.alternatives).toHaveLength(0);
    expect(result.improvementCandidates).toHaveLength(0);
    const unknownIds = new Set(
      (result.unknownCandidates ?? []).map(
        (candidate) => candidate.product.productId,
      ),
    );
    expect(
      unknownIds.has("xio-xmodel3-mrl-630kg-65"),
    ).toBe(true);
    expect(
      unknownIds.has("kone-monospace-dx"),
    ).toBe(true);
    expect(
      unknownIds.has("hitachi-lge-e"),
    ).toBe(true);
    expect(
      unknownIds.has("canny-klw"),
    ).toBe(false);
    const xio = result.unknownCandidates?.find(
      (candidate) =>
        candidate.product.productId ===
        "xio-xmodel3-mrl-630kg-65",
    );
    expect(xio?.requirementResolution).toMatchObject({
      requirementCoverageStatus: "UNKNOWN",
      resolvesRecordedRequirements: false,
    });
    expect(xio?.budgetAssessment).toBe("UNKNOWN");
    expect(xio?.budgetComparison).toMatchObject({
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
      currency: "CNY",
      priceRegion: "浙江省衢州市",
      wholeItemPriceAmount: 570_000,
      totalPriceStatus: "UNKNOWN",
      referenceBudgetMax: 600_000,
    });
    expect(xio?.budgetComparison?.totalAmount).toBeUndefined();
    expect(xio?.unmatchedConstraints.join(" ")).toContain(
      "最大行程",
    );
    const hitachi = result.unknownCandidates?.find(
      (candidate) =>
        candidate.product.productId === "hitachi-lge-e",
    );
    expect(hitachi?.requirementResolution).toMatchObject({
      requirementCoverageStatus: "UNKNOWN",
      resolvesRecordedRequirements: false,
    });
  });

  it("does not use a complete-spec historical project price for current budget matching while preserving current and demo comparisons", () => {
    const xio = PUBLIC_SOURCE_CATALOG_R1[0]!;
    const completeHistorical = selectionProductFromCreate(
      "complete-historical-project-price",
      {
        ...xio.create,
        modelCode: "SYNTHETIC-HISTORICAL-COMPLETE",
        specification: {
          capacityKg: 630,
          speedMps: 1,
          maxFloors: 10,
          maxStops: 8,
          maxTravelM: 30,
          shaftWidthMm: 1500,
          shaftDepthMm: 1400,
          pitDepthMm: 1200,
          overheadMm: 3800,
          machineRoomType: "MRL",
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference:
            "SYNTHETIC 历史价验证用轮椅配置来源",
        },
      },
    );
    const currentComparable: SelectionProduct = {
      ...completeHistorical,
      productId: "complete-current-comparable",
      price: {
        ...completeHistorical.price!,
        priceScope: "WHOLE_ITEM",
        region: "广东省广州市",
        sourceReference:
          "当前广州项目可比整项报价（2026-12-20）",
      },
    };
    const demoComparable: SelectionProduct = {
      ...completeHistorical,
      productId: "complete-demo-mock",
      verificationStatus: "DEMO_MOCK",
      price: {
        ...completeHistorical.price!,
        priceScope: "WHOLE_ITEM",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK synthetic whole-item quote",
      },
    };
    const requirement = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 6,
      stopCount: 5,
      floorHeight: 2.75,
      budgetMax: 600_000,
      externalInstallationAllowed: false,
      wheelchairAccessRequired: true,
    };

    const result = evaluateSelection(requirement, [
      completeHistorical,
      currentComparable,
      demoComparable,
    ]);

    expect(
      [...result.recommendations, ...result.alternatives].map(
        (candidate) => candidate.product.productId,
      ),
    ).toEqual(
      expect.arrayContaining([
        "complete-current-comparable",
        "complete-demo-mock",
      ]),
    );
    for (const candidate of [
      ...result.recommendations,
      ...result.alternatives,
    ]) {
      expect(candidate.budgetAssessment).toBe("WITHIN_BUDGET");
      expect(candidate.budgetComparison?.totalPriceStatus).toBe(
        "DETERMINED",
      );
    }

    const historical =
      result.budgetUnknownCandidates?.find(
        (candidate) =>
          candidate.product.productId ===
          "complete-historical-project-price",
      );
    expect(historical).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNKNOWN_BUDGET",
      requirementResolution: {
        requirementCoverageStatus: "SATISFIED",
      },
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        priceRegion: "浙江省衢州市",
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        worthComparing: false,
      },
    });
    expect(historical?.budgetComparison?.totalAmount).toBeUndefined();
    expect(
      historical?.budgetComparison?.totalPriceReason,
    ).toContain("历史项目公开价");
  });
});
