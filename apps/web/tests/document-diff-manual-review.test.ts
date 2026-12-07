import { describe, expect, it } from "vitest";

import { documentDiffManualReviewInputSchema } from "@elevator/contracts";

describe("document diff manual review input", () => {
  it("normalizes a valid exact extraction-pair review", () => {
    const parsed = documentDiffManualReviewInputSchema.parse({
      baselineExtractionId: "extraction-baseline",
      comparisonExtractionId: "extraction-comparison",
      fieldKey: "budgetMax",
      reviewStatus: "FOLLOW_UP_REQUIRED",
      note: "  DEMO_MOCK 预算仍需复核  ",
      expectedRevision: 2,
    });

    expect(parsed).toEqual({
      baselineExtractionId: "extraction-baseline",
      comparisonExtractionId: "extraction-comparison",
      fieldKey: "budgetMax",
      reviewStatus: "FOLLOW_UP_REQUIRED",
      note: "DEMO_MOCK 预算仍需复核",
      expectedRevision: 2,
    });
  });

  it("rejects the same extraction on both sides", () => {
    const result = documentDiffManualReviewInputSchema.safeParse({
      baselineExtractionId: "same",
      comparisonExtractionId: "same",
      fieldKey: "budgetMax",
      reviewStatus: "REVIEWED",
      expectedRevision: 0,
    });

    expect(result.success).toBe(false);
  });

  it("rejects unknown status and negative revisions", () => {
    expect(
      documentDiffManualReviewInputSchema.safeParse({
        baselineExtractionId: "baseline",
        comparisonExtractionId: "comparison",
        fieldKey: "budgetMax",
        reviewStatus: "PROFESSIONALLY_CONFIRMED",
        expectedRevision: 0,
      }).success,
    ).toBe(false);
    expect(
      documentDiffManualReviewInputSchema.safeParse({
        baselineExtractionId: "baseline",
        comparisonExtractionId: "comparison",
        fieldKey: "budgetMax",
        reviewStatus: "REVIEWED",
        expectedRevision: -1,
      }).success,
    ).toBe(false);
  });
});
