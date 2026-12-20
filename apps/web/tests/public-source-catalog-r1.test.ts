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
  const create = fixture.create;
  return {
    productId: fixture.key,
    manufacturer: create.manufacturerName,
    brand: create.brandName,
    modelCode: create.modelCode,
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
      expect(fixture.create.sourceReference).toMatch(
        /https?:\/\/[^\s]+/,
      );
      expect(fixture.create.sourceReference).toMatch(
        /\d{4}-\d{2}-\d{2}|未标注发布日期/,
      );
      expect(fixture.sourceUrl).toMatch(/^https?:\/\//);
      expect(fixture.sourceDate.length).toBeGreaterThan(0);
    }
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
      priceScope: "WHOLE_ITEM",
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
      "不直接作为通用报价",
    );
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
    expect(catalogPriceSummary(PUBLIC_SOURCE_CATALOG_R1[0]!.create.price))
      .toBe("整项 ¥570,000（浙江省衢州市）");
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
      priceScope: "WHOLE_ITEM",
      currency: "CNY",
      priceRegion: "浙江省衢州市",
      totalAmount: 570_000,
      referenceBudgetMax: 600_000,
    });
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
});
