import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  evaluateSelection,
  type SelectionProduct,
  type SelectionRequirement,
} from "../../../packages/selection-engine/src/index";
import {
  ExcludedSelectionCandidateCard,
  SelectionComparisonCard,
} from "../src/components/selection-comparison-card";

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
  equipmentPriceAmount: 570_000,
  installationFeeAmount: 60_000,
  wholeItemPriceAmount: 630_000,
  priceScope: "WHOLE_ITEM",
  priceEvidenceConflict: false,
  currency: "CNY",
  validityStatus: "DEMO_MOCK",
  sourceReference: "DEMO_MOCK synthetic whole-item quote",
};

function product(
  overrides: Partial<SelectionProduct> = {},
): SelectionProduct {
  return {
    productId: "R630",
    manufacturer: "虚构厂家丙",
    brand: "丙品牌",
    modelCode: "R630",
    name: "DEMO 基准型 630kg",
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "DEMO_MOCK",
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 18,
      maxStops: 18,
      maxTravelM: 51,
      shaftWidthMm: 1500,
      shaftDepthMm: 1400,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
    },
    price: { ...defaultPrice },
    specificationSourceReference: "DEMO_MOCK synthetic specification",
    priceSourceReference: "DEMO_MOCK synthetic whole-item quote",
    sourceReferences: [
      "DEMO_MOCK synthetic specification",
      "DEMO_MOCK synthetic whole-item quote",
    ],
    ...overrides,
  };
}

describe("selection comparison card", () => {
  it("shows a 590,000 8-stop quote as primary and only marks a 630,000 8-stop quote over budget when no extra need is recorded", () => {
    const result = evaluateSelection(requirement, [
      product({
        productId: "R630-590",
        modelCode: "R630-590",
        name: "DEMO 590,000 8站候选",
        specification: {
          ...product().specification,
          maxStops: 8,
        },
        price: {
          ...defaultPrice,
          equipmentPriceAmount: 530_000,
          installationFeeAmount: 60_000,
          wholeItemPriceAmount: 590_000,
        },
      }),
      product({
        productId: "R630-630",
        modelCode: "R630-630",
        name: "DEMO 630,000 8站候选",
        specification: {
          ...product().specification,
          maxStops: 8,
        },
      }),
    ]);
    const primary = result.recommendations[0];
    const overBudget = result.overBudgetCandidates?.[0];
    if (!primary || !overBudget) {
      throw new Error(
        "Expected a primary candidate and an over-budget comparison.",
      );
    }
    expect(result.improvementCandidates).toHaveLength(0);

    const primaryHtml = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate: primary }),
    );
    expect(primaryHtml).toContain('data-budget-assessment="WITHIN_BUDGET"');
    expect(primaryHtml).toContain("首选方案");
    expect(primaryHtml).toContain("参考预算内");
    expect(primaryHtml).toContain("¥590,000");

    const overBudgetHtml = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate: overBudget }),
    );
    expect(overBudgetHtml).toContain('data-budget-assessment="OVER_BUDGET"');
    expect(overBudgetHtml).toContain('data-worth-comparing="false"');
    expect(overBudgetHtml).toContain("630 kg / 1 m/s");
    expect(overBudgetHtml).toContain("设备价");
    expect(overBudgetHtml).toContain("¥570,000");
    expect(overBudgetHtml).toContain("安装费");
    expect(overBudgetHtml).toContain("¥60,000");
    expect(overBudgetHtml).toContain("整项价格");
    expect(overBudgetHtml).toContain("¥630,000");
    expect(overBudgetHtml).toContain("整项价格（设备、安装及已声明范围）");
    expect(overBudgetHtml).toContain("超出参考预算 ¥30,000");
    expect(overBudgetHtml).toContain(
      "不标为“值得比较”或预算内",
    );
    expect(overBudgetHtml).not.toContain(
      "值得比较：整项价格超出参考预算",
    );
    expect(overBudgetHtml).toContain("可比较，待现场测量");
    expect(overBudgetHtml).toContain("不构成工程适配结论");
    expect(overBudgetHtml).toContain("DEMO_MOCK synthetic whole-item quote");
    expect(overBudgetHtml).toContain(
      'data-wheelchair-coverage="NOT_REQUIRED"',
    );
  });

  it("distinguishes same-model configurations in selection comparison cards", () => {
    const configA = product({
      productId: "R630-CONFIG-A",
      modelCode: "R630",
      configurationCode: "630KG-1.0MPS-MRL-8STOP-WHEELCHAIR",
      name: "同型号配置 A",
    });
    const configB = product({
      productId: "R630-CONFIG-B",
      modelCode: "R630",
      configurationCode: "630KG-1.0MPS-MRL-8STOP-STANDARD",
      name: "同型号配置 B",
    });
    const result = evaluateSelection(
      { ...requirement, budgetMax: 700_000 },
      [configA, configB],
    );
    const cards = [
      ...result.recommendations,
      ...result.alternatives,
    ];
    expect(cards).toHaveLength(2);
    const rendered = cards.map((candidate) => ({
      productId: candidate.product.productId,
      html: renderToStaticMarkup(
        createElement(SelectionComparisonCard, { candidate }),
      ),
    }));
    expect(rendered).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          productId: "R630-CONFIG-A",
          html: expect.stringContaining(
            "配置 630KG-1.0MPS-MRL-8STOP-WHEELCHAIR",
          ),
        }),
        expect.objectContaining({
          productId: "R630-CONFIG-B",
          html: expect.stringContaining(
            "配置 630KG-1.0MPS-MRL-8STOP-STANDARD",
          ),
        }),
      ]),
    );
    for (const item of rendered) {
      expect(item.html).toContain(
        `data-selection-configuration-code="${
          item.productId === "R630-CONFIG-A"
            ? "630KG-1.0MPS-MRL-8STOP-WHEELCHAIR"
            : "630KG-1.0MPS-MRL-8STOP-STANDARD"
        }"`,
      );
    }
  });

  it("distinguishes two 8-stop 630,000 quotes by sourced wheelchair-access coverage", () => {
    const result = evaluateSelection(
      { ...requirement, wheelchairAccessRequired: true },
      [
        product({
          productId: "R630-ACCESSIBLE",
          specification: {
            ...product().specification,
            maxStops: 8,
            supportsWheelchairAccess: true,
            wheelchairAccessSourceReference:
              "DEMO_MOCK 轮椅通行配置来源",
          },
        }),
        product({
          productId: "R630-NO-WHEELCHAIR",
          specification: {
            ...product().specification,
            maxStops: 8,
            supportsWheelchairAccess: false,
            wheelchairAccessSourceReference:
              "DEMO_MOCK 无轮椅配置来源",
          },
        }),
      ],
    );
    const eligible = result.improvementCandidates[0];
    const unsupported = result.unmetCandidates?.[0];
    if (!eligible || !unsupported) {
      throw new Error("Expected two wheelchair comparison candidates.");
    }
    const eligibleHtml = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate: eligible }),
    );
    const unsupportedHtml = renderToStaticMarkup(
      createElement(SelectionComparisonCard, {
        candidate: unsupported,
      }),
    );

    expect(eligibleHtml).toContain(
      'data-wheelchair-coverage="COVERED"',
    );
    expect(eligibleHtml).toContain(
      'data-budget-assessment="SLIGHTLY_OVER_BUDGET_IMPROVEMENT"',
    );
    expect(eligibleHtml).toContain(
      "电梯设备有来源支持轮椅通行；楼栋入口到家门是否有台阶，待现场确认",
    );
    expect(eligibleHtml).toContain("超出参考预算 ¥30,000");

    expect(unsupportedHtml).toContain(
      'data-wheelchair-coverage="NOT_MET"',
    );
    expect(unsupportedHtml).toContain(
      'data-budget-assessment="UNKNOWN"',
    );
    expect(unsupportedHtml).toContain("¥630,000");
    expect(unsupportedHtml).toContain("轮椅通行：明确不满足");
    expect(unsupportedHtml).toContain(
      "候选明确不支持已记录的轮椅通行需求",
    );
    expect(unsupportedHtml).not.toContain(
      "值得比较：整项价格超出参考预算",
    );
  });

  it("shows a 590,000 seven-stop quote and a 580,000 no-wheelchair quote as not meeting requirements rather than budget-in or worth comparing", () => {
    const result = evaluateSelection(
      { ...requirement, wheelchairAccessRequired: true },
      [
        product({
          productId: "seven-stop-590",
          specification: {
            ...product().specification,
            maxStops: 7,
            supportsWheelchairAccess: true,
            wheelchairAccessSourceReference:
              "DEMO_MOCK 轮椅通行配置来源",
          },
          price: {
            ...defaultPrice,
            minimumAmount: 590_000,
            maximumAmount: 590_000,
            equipmentPriceAmount: 530_000,
            wholeItemPriceAmount: 590_000,
          },
        }),
        product({
          productId: "no-wheelchair-580",
          specification: {
            ...product().specification,
            maxStops: 8,
            supportsWheelchairAccess: false,
            wheelchairAccessSourceReference:
              "DEMO_MOCK 无轮椅配置来源",
          },
          price: {
            ...defaultPrice,
            minimumAmount: 580_000,
            maximumAmount: 580_000,
            equipmentPriceAmount: 520_000,
            wholeItemPriceAmount: 580_000,
          },
        }),
      ],
    );
    expect(result.unmetCandidates).toHaveLength(2);
    for (const candidate of result.unmetCandidates ?? []) {
      const html = renderToStaticMarkup(
        createElement(SelectionComparisonCard, { candidate }),
      );
      expect(html).toContain('data-requirement-status="NOT_MET"');
      expect(html).toContain('data-budget-assessment="UNKNOWN"');
      expect(html).toContain("不满足需求");
      expect(html).toContain(
        candidate.product.productId === "seven-stop-590"
          ? "¥590,000"
          : "¥580,000",
      );
      expect(html).not.toContain("参考预算内");
      expect(html).not.toContain(
        "值得比较：整项价格超出参考预算",
      );
    }
  });

  it("does not mark a 630,000 quote with insufficient stop coverage as worth comparing or within budget", () => {
    const result = evaluateSelection(requirement, [
      product(),
      product({
        productId: "R630-L7",
        modelCode: "R630-L7",
        name: "DEMO 对照型 630kg（7站上限）",
        specification: {
          ...product().specification,
          maxStops: 7,
        },
      }),
    ]);
    const candidate = result.unmetCandidates?.[0];
    if (!candidate) {
      throw new Error("Expected an unmet requirement candidate.");
    }

    const html = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate }),
    );

    expect(html).toContain('data-requirement-status="NOT_MET"');
    expect(html).toContain('data-budget-assessment="UNKNOWN"');
    expect(html).toContain('data-worth-comparing="false"');
    expect(html).toContain("未证明满足：");
    expect(html).toContain("候选最大停靠站 7 站");
    expect(html).toContain("不满足需求");
    expect(html).not.toContain("参考预算内");
    expect(html).not.toContain("超出参考预算");
    expect(html).not.toContain("值得比较：整项价格超出参考预算");
    expect(html).not.toContain("不标为“值得比较”或预算内");
  });

  it("shows total budget as undetermined when only equipment price is available", () => {
    const result = evaluateSelection(requirement, [
      product({
        price: {
          ...defaultPrice,
          equipmentPriceAmount: 570_000,
          installationFeeAmount: undefined,
          wholeItemPriceAmount: undefined,
          priceScope: "EQUIPMENT_ONLY",
        },
      }),
    ]);
    const candidate = result.budgetUnknownCandidates?.[0];
    if (!candidate) {
      throw new Error("Expected a candidate with unknown total price.");
    }

    const html = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate }),
    );

    expect(html).toContain('data-budget-assessment="UNKNOWN"');
    expect(html).toContain('data-total-price-status="UNKNOWN"');
    expect(html).toContain("总预算暂不可判断");
    expect(html).toContain("仅有设备价");
    expect(html).toContain("仅设备价（未包含安装费和整项费用）");
  });

  it("keeps a historical project price visible while leaving the current budget undetermined", () => {
    const result = evaluateSelection(requirement, [
      product({
        price: {
          ...defaultPrice,
          minimumAmount: 570_000,
          maximumAmount: 570_000,
          equipmentPriceAmount: 510_000,
          installationFeeAmount: 60_000,
          wholeItemPriceAmount: 570_000,
          priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
          region: "浙江省衢州市",
          validityStatus: "VALID",
          sourceReference:
            "2024年度衢州市历史项目公开价（非当前项目可比报价）",
        },
      }),
    ]);
    const candidate = result.budgetUnknownCandidates?.[0];
    if (!candidate) {
      throw new Error(
        "Expected a candidate with an unknown current budget.",
      );
    }

    const html = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate }),
    );

    expect(html).toContain('data-budget-assessment="UNKNOWN"');
    expect(html).toContain('data-total-price-status="UNKNOWN"');
    expect(html).toContain(
      'data-price-scope="HISTORICAL_PROJECT_WHOLE_ITEM"',
    );
    expect(html).toContain("总预算暂不可判断");
    expect(html).toContain("历史项目公开价");
    expect(html).toContain("¥570,000");
    expect(html).toContain("¥510,000");
    expect(html).toContain("¥60,000");
    expect(html).toContain("浙江省衢州市");
    expect(html).toContain("历史项目整项价");
    expect(html).not.toContain("参考预算内");
    expect(html).not.toContain("超出参考预算");
    expect(html).not.toContain("值得比较：整项价格超出参考预算");
  });

  it.each([
    {
      label: "scope is unknown",
      price: {
        ...defaultPrice,
        priceScope: "UNKNOWN" as const,
      },
      expectedReason: "价格口径或范围不明，无法判断整项总预算",
    },
    {
      label: "price evidence conflicts",
      price: {
        ...defaultPrice,
        priceEvidenceConflict: true,
      },
      expectedReason: "总价证据存在冲突",
    },
  ])(
    "shows total budget as undetermined when $label",
    ({ price, expectedReason }) => {
      const result = evaluateSelection(requirement, [
        product({ price }),
      ]);
      const candidate = result.budgetUnknownCandidates?.[0];
      if (!candidate) {
        throw new Error(
          "Expected a candidate with an unknown total price.",
        );
      }
      const html = renderToStaticMarkup(
        createElement(SelectionComparisonCard, { candidate }),
      );
      expect(html).toContain('data-budget-assessment="UNKNOWN"');
      expect(html).toContain('data-total-price-status="UNKNOWN"');
      expect(html).toContain("总预算暂不可判断");
      expect(html).toContain(expectedReason);
    },
  );

  it("shows both conflicting same-scope whole-item amounts without choosing the lower one", () => {
    const result = evaluateSelection(requirement, [
      product({
        price: {
          ...defaultPrice,
          wholeItemPriceAmount: 630_000,
          conflictingWholeItemPriceAmount: 660_000,
          priceEvidenceConflict: true,
        },
      }),
    ]);
    const candidate = result.budgetUnknownCandidates?.[0];
    if (!candidate) {
      throw new Error(
        "Expected a candidate with conflicting price evidence.",
      );
    }
    const html = renderToStaticMarkup(
      createElement(SelectionComparisonCard, { candidate }),
    );
    expect(html).toContain('data-budget-assessment="UNKNOWN"');
    expect(html).toContain('data-worth-comparing="false"');
    expect(html).toContain("证据冲突：¥630,000 / ¥660,000");
    expect(html).toContain("总预算暂不可判断");
    expect(html).toContain("同口径整项报价证据相互冲突");
    expect(html).toContain("不自行取低价");
  });

  it("renders an excluded dimension conflict without claiming engineering suitability", () => {
    const result = evaluateSelection(
      {
        ...requirement,
        siteMeasurements: {
          shaftWidthMm: {
            valueMm: 1400,
            source: "DOCUMENT_CONFIRMED",
          },
        },
      },
      [product()],
    );
    const excluded = result.excludedCandidates?.[0];
    if (!excluded) {
      throw new Error("Expected an excluded dimension-conflict candidate.");
    }

    const html = renderToStaticMarkup(
      createElement(ExcludedSelectionCandidateCard, {
        candidate: excluded,
      }),
    );

    expect(html).toContain('data-excluded-candidate="R630"');
    expect(html).toContain("尺寸冲突，已排除");
    expect(html).toContain("井道净尺寸（宽）");
    expect(html).toContain("1400 mm 小于候选要求 1500 mm");
    expect(html).toContain("不构成工程适配结论");
  });
});
