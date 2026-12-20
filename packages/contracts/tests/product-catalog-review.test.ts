import { describe, expect, it } from "vitest";

import { productReviewSchema } from "../src/index";

describe("product catalog review contract", () => {
  it("accepts explicit human review decisions with a required note", () => {
    expect(
      productReviewSchema.parse({
        decision: "VERIFIED",
        note: "已核对公开来源与缺失项。",
      }),
    ).toEqual({
      decision: "VERIFIED",
      note: "已核对公开来源与缺失项。",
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
});
