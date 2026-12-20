import { describe, expect, it } from "vitest";

import {
  productCreateSchema,
  productReviewSchema,
} from "../src/index";

describe("product catalog review contract", () => {
  it("accepts explicit human review decisions with a required note", () => {
    expect(
      productReviewSchema.parse({
        decision: "VERIFIED",
        note: "已核对公开来源与缺失项。",
        candidateVersion: "spec-1:price-1",
      }),
    ).toEqual({
      decision: "VERIFIED",
      note: "已核对公开来源与缺失项。",
      candidateVersion: "spec-1:price-1",
    });
  });

  it.each(["DEMO_MOCK", "", "UNKNOWN"] as const)(
    "rejects %s as a public catalog review decision",
    (decision) => {
      expect(
        productReviewSchema.safeParse({
          decision,
          note: "合成审核说明",
        }).success,
      ).toBe(false);
    },
  );

  it("requires a non-empty, bounded note without extra fields", () => {
    expect(
      productReviewSchema.safeParse({
        decision: "VERIFIED",
        note: "   ",
      }).success,
    ).toBe(false);
    expect(
      productReviewSchema.safeParse({
        decision: "VERIFIED",
        note: "x".repeat(1_001),
      }).success,
    ).toBe(false);
    expect(
      productReviewSchema.safeParse({
        decision: "VERIFIED",
        note: "合成说明",
        unexpected: true,
      }).success,
    ).toBe(false);
  });

  it("bounds candidateVersion when present and rejects non-string versions", () => {
    expect(
      productReviewSchema.safeParse({
        decision: "VERIFIED",
        note: "合成说明",
        candidateVersion: "x".repeat(201),
      }).success,
    ).toBe(false);
    expect(
      productReviewSchema.safeParse({
        decision: "VERIFIED",
        note: "合成说明",
        candidateVersion: 1,
      }).success,
    ).toBe(false);
  });

  it("accepts structured historical project price scopes alongside current price scopes", () => {
    const base = {
      manufacturerName: "合成厂商",
      brandName: "合成品牌",
      modelCode: "SYNTH-HIST-1",
      name: "合成历史项目价候选",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "UNVERIFIED",
      sourceReference: "公开资料：https://example.invalid/source；2024-05-09",
      specification: {
        capacityKg: 630,
        machineRoomType: "MRL",
      },
    };
    for (const priceScope of [
      "WHOLE_ITEM",
      "HISTORICAL_PROJECT_WHOLE_ITEM",
      "HISTORICAL_PROJECT_EQUIPMENT_ONLY",
      "HISTORICAL_PROJECT_INSTALLATION_ONLY",
      "HISTORICAL_PROJECT_UNKNOWN",
    ] as const) {
      expect(
        productCreateSchema.safeParse({
          ...base,
          price: {
            wholeItemPriceAmount: 570_000,
            priceScope,
            currency: "CNY",
            region: "浙江省衢州市",
            validityStatus: "VALID",
            sourceReference:
              "合成价格来源 2024-05-09 https://example.invalid/price",
          },
        }).success,
        priceScope,
      ).toBe(true);
    }
  });
});
