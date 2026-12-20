import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  evaluateSelection,
  type SelectionProduct,
  type SelectionRequirement,
} from "../../../packages/selection-engine/src/index";
import { QuoteSelectionBasisPanel } from "../src/components/quote-selection-basis-panel";
import {
  buildQuoteSelectionBasis,
  QUOTE_LEGACY_CONFIGURATION_CODE_LABEL,
  QUOTE_SELECTION_BASIS_DISCLAIMER,
} from "../src/modules/selection/quote-selection-basis";

const requirement: SelectionRequirement = {
  installationScenario: "OLD_BUILDING_ADDITION",
  buildingUse: "住宅",
  floorCount: 8,
  stopCount: 8,
  floorHeight: 3,
  budgetMax: 600_000,
  externalInstallationAllowed: false,
};

const defaultPrice: NonNullable<SelectionProduct["price"]> = {
  equipmentPriceAmount: 530_000,
  installationFeeAmount: 60_000,
  wholeItemPriceAmount: 590_000,
  priceScope: "WHOLE_ITEM",
  priceEvidenceConflict: false,
  currency: "CNY",
  region: "DEMO",
  validityStatus: "DEMO_MOCK",
  sourceReference: "DEMO_MOCK 整项报价来源",
};

function product(
  overrides: Partial<SelectionProduct> = {},
): SelectionProduct {
  return {
    productId: "product-config-a",
    manufacturer: "虚构厂家",
    brand: "虚构双配置品牌",
    modelCode: "R630-DUAL",
    configurationCode: "CONFIG-A",
    name: "DEMO_MOCK 同型号配置 A",
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 10,
      maxStops: 8,
      maxTravelM: 30,
      machineRoomType: "MRL",
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference: "DEMO_MOCK 轮椅来源",
    },
    price: { ...defaultPrice },
    specificationSourceReference: "DEMO_MOCK 规格来源",
    priceSourceReference: "DEMO_MOCK 整项报价来源",
    sourceReferences: [
      "DEMO_MOCK 规格来源",
      "DEMO_MOCK 整项报价来源",
    ],
    specificationVersion: 1,
    ...overrides,
  };
}

function inputSnapshot(products: SelectionProduct[]) {
  return {
    products: products.map((item) => ({
      productId: item.productId,
      modelCode: item.modelCode,
      configurationCode: item.configurationCode,
      specificationVersion: item.specificationVersion,
      priceVersion: 1,
      specification: item.specification,
      price: item.price,
    })),
  };
}

function runFor(products: SelectionProduct[], id = "selection-run-quote") {
  const result = evaluateSelection(requirement, products);
  return {
    id,
    projectId: "project-quote",
    requirementId: "requirement-quote",
    status: result.status,
    rulesVersion: result.rulesVersion,
    result,
    inputSnapshot: inputSnapshot(products),
    requirement: { version: 4 },
  };
}

describe("quote selection basis", () => {
  it("keeps two same-model configuration candidates distinct without marking an adopted configuration", () => {
    const configA = product();
    const configB = product({
      productId: "product-config-b",
      configurationCode: "CONFIG-B",
      name: "DEMO_MOCK 同型号配置 B",
      price: {
        ...defaultPrice,
        equipmentPriceAmount: 570_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 630_000,
        priceScope: "WHOLE_ITEM",
      },
    });
    const run = runFor([configA, configB]);
    const basis = buildQuoteSelectionBasis({
      run,
      selectionRunId: run.id,
      requirementId: run.requirementId,
      requirementVersion: 4,
    });

    expect(basis.availability).toBe("AVAILABLE");
    const candidateA = basis.candidates.find(
      (candidate) => candidate.productId === configA.productId,
    );
    const candidateB = basis.candidates.find(
      (candidate) => candidate.productId === configB.productId,
    );
    expect(candidateA).toMatchObject({
      brand: "虚构双配置品牌",
      modelCode: "R630-DUAL",
      configurationCode: "CONFIG-A",
      configurationCodeLabel: "CONFIG-A",
      specificationVersion: 1,
      specificationVersionLabel: "规格版本 v1",
      priceScope: "WHOLE_ITEM",
      priceScopeLabel: "整项价格（设备、安装及已声明范围）",
      historicalProjectPrice: false,
    });
    expect(candidateB).toMatchObject({
      brand: "虚构双配置品牌",
      modelCode: "R630-DUAL",
      configurationCode: "CONFIG-B",
      configurationCodeLabel: "CONFIG-B",
      specificationVersion: 1,
      priceScope: "WHOLE_ITEM",
    });
    expect(candidateA?.key).not.toBe(candidateB?.key);
    expect(basis.disclaimer).toBe(
      QUOTE_SELECTION_BASIS_DISCLAIMER,
    );
    expect(JSON.stringify(basis)).not.toContain("adopted");

    const html = renderToStaticMarkup(
      createElement(QuoteSelectionBasisPanel, { basis }),
    );
    expect(html).toContain('data-quote-selection-basis="AVAILABLE"');
    expect(html).toContain('data-quote-selection-candidate="product-config-a"');
    expect(html).toContain('data-quote-selection-candidate="product-config-b"');
    expect(html).toContain("CONFIG-A");
    expect(html).toContain("CONFIG-B");
    expect(html).toContain("虚构双配置品牌");
    expect(html).toContain("R630-DUAL");
    expect(html).toContain("规格版本 v1");
    expect(html).toContain(
      "整项价格（设备、安装及已声明范围）",
    );
    expect(html).toContain("报价未默认采用其中任一配置");
  });

  it("shows the legacy configuration label for old snapshots missing configurationCode", () => {
    const legacyProduct = product({
      configurationCode: undefined,
      name: "DEMO_MOCK 旧快照配置",
    });
    const run = runFor([legacyProduct]);
    const basis = buildQuoteSelectionBasis({
      run,
      selectionRunId: run.id,
      requirementId: run.requirementId,
    });

    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.candidates).toHaveLength(1);
    expect(basis.candidates[0]).toMatchObject({
      configurationCode: null,
      configurationCodeLabel:
        QUOTE_LEGACY_CONFIGURATION_CODE_LABEL,
    });
    const html = renderToStaticMarkup(
      createElement(QuoteSelectionBasisPanel, { basis }),
    );
    expect(html).toContain("历史记录未登记配置");
  });

  it("keeps minimal identity-only legacy snapshots readable", () => {
    const run = {
      id: "legacy-run",
      projectId: "legacy-project",
      requirementId: "legacy-requirement",
      status: "COMPLETED",
      rulesVersion: "1.0.0",
      result: {
        recommendations: [
          {
            product: {
              productId: "legacy-product",
              brand: "旧品牌",
              modelCode: "OLD-MODEL",
            },
            recommendationType: "PRIMARY",
          },
        ],
      },
    };
    const basis = buildQuoteSelectionBasis({
      run,
      selectionRunId: run.id,
      requirementId: run.requirementId,
      requirementVersion: 2,
    });
    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.candidates[0]).toMatchObject({
      productId: "legacy-product",
      brand: "旧品牌",
      modelCode: "OLD-MODEL",
      configurationCode: null,
      configurationCodeLabel: "历史记录未登记配置",
      specificationVersion: null,
      specificationVersionLabel: "规格版本未登记",
      priceScope: null,
      priceScopeLabel: "价格口径未登记",
    });
  });

  it("shows historical project price source and scope without copying its amount into the quote basis", () => {
    const historicalProduct = product({
      productId: "product-historical",
      configurationCode: "HIST-630",
      name: "DEMO_MOCK 历史项目价配置",
      price: {
        ...defaultPrice,
        wholeItemPriceAmount: 570_000,
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        sourceReference:
          "历史公开中标来源：华南某项目 2024-05-10 第3页开标一览表",
      },
    });
    const run = runFor([historicalProduct]);
    const basis = buildQuoteSelectionBasis({
      run,
      selectionRunId: run.id,
      requirementId: run.requirementId,
    });
    const candidate = basis.candidates.find(
      (item) => item.productId === historicalProduct.productId,
    );
    expect(candidate).toMatchObject({
      historicalProjectPrice: true,
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
      priceSourceReference:
        "历史公开中标来源：华南某项目 2024-05-10 第3页开标一览表",
    });
    expect(candidate?.priceScopeLabel).toContain("历史项目整项价");
    expect(JSON.stringify(basis)).not.toContain("570000");
    expect(JSON.stringify(basis)).not.toContain("570,000");

    const html = renderToStaticMarkup(
      createElement(QuoteSelectionBasisPanel, { basis }),
    );
    expect(html).toContain("历史项目整项价");
    expect(html).toContain(
      "历史公开中标来源：华南某项目 2024-05-10 第3页开标一览表",
    );
    expect(html).toContain("不自动带入报价金额");
    expect(html).not.toContain("570,000");
    expect(html).not.toContain("570000");
  });

  it("reports an unavailable state when the bound selection run is missing or mismatched", () => {
    const missing = buildQuoteSelectionBasis({
      run: null,
      selectionRunId: "missing-run",
      requirementId: "requirement-quote",
    });
    expect(missing.availability).toBe("UNAVAILABLE");
    expect(missing.candidates).toHaveLength(0);
    expect(missing.unavailableReason).toContain(
      "不会从实时产品目录回填",
    );

    const run = runFor([product()]);
    const mismatch = buildQuoteSelectionBasis({
      run,
      selectionRunId: run.id,
      requirementId: "different-requirement",
    });
    expect(mismatch.availability).toBe("UNAVAILABLE");
    expect(mismatch.unavailableReason).toContain("需求不一致");
  });
});
