import { describe, expect, it } from "vitest";

import { salesHandoffCreateSchema } from "@elevator/contracts";

describe("sales handoff review summary contract", () => {
  it("defaults to not shared without accepting pair data", () => {
    expect(
      salesHandoffCreateSchema.parse({
        summary: "DEMO_MOCK handoff",
      }),
    ).toEqual({
      summary: "DEMO_MOCK handoff",
      reviewShareMode: "NOT_SHARED",
    });

    expect(() =>
      salesHandoffCreateSchema.parse({
        summary: "DEMO_MOCK handoff",
        reviewShareMode: "NOT_SHARED",
        baselineExtractionId: "baseline",
      }),
    ).toThrow(/不共享核对事项/);
  });

  it("requires an ordered pair and preview digest when shared", () => {
    expect(() =>
      salesHandoffCreateSchema.parse({
        summary: "DEMO_MOCK handoff",
        reviewShareMode: "BOUND_PAIR",
        baselineExtractionId: "same",
        comparisonExtractionId: "same",
      }),
    ).toThrow(/不同/);

    expect(
      salesHandoffCreateSchema.parse({
        summary: "DEMO_MOCK handoff",
        reviewShareMode: "BOUND_PAIR",
        baselineExtractionId: "baseline",
        comparisonExtractionId: "comparison",
        reviewSnapshotDigest: "a".repeat(64),
      }),
    ).toMatchObject({
      reviewShareMode: "BOUND_PAIR",
      baselineExtractionId: "baseline",
      comparisonExtractionId: "comparison",
    });
  });
});
