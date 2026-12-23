import { describe, expect, it } from "vitest";

import {
  contractPreparationDraftCreateSchema,
  contractPreparationReviewDecisionInputSchema,
  contractPreparationReviewSubmitSchema,
  quoteConfirmationCreateSchema,
  quoteDraftSaveSchema,
  quoteDraftSubmitSchema,
  quoteContractPreparationItemUpdateSchema,
  quoteResponseSchema,
} from "../src/index";

const validInput = {
  projectId: "project-1",
  handoffId: "handoff-1",
  scope: "DEMO_MOCK 含设备、安装与井道土建配合。",
  lines: [
    {
      category: "EQUIPMENT",
      description: "演示设备",
      amountYuan: "300000.00",
    },
    {
      category: "INSTALLATION",
      description: "安装调试",
      amountYuan: "40000",
    },
    {
      category: "CIVIL_SHAFT",
      description: "井道配合",
      amountYuan: "20000.50",
    },
    {
      category: "TAX",
      description: "税费",
      amountYuan: "1000",
    },
  ],
} as const;

describe("quote draft contracts", () => {
  it("accepts exactly one line for each required category", () => {
    const parsed = quoteDraftSaveSchema.parse(validInput);
    expect(parsed.lines).toHaveLength(4);
  });

  it("rejects duplicate categories", () => {
    const input = {
      ...validInput,
      lines: [
        validInput.lines[0],
        validInput.lines[0],
        validInput.lines[2],
        validInput.lines[3],
      ],
    };
    expect(quoteDraftSaveSchema.safeParse(input).success).toBe(false);
  });

  it("rejects malformed amounts and extra quote fields", () => {
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        lines: [
          { ...validInput.lines[0], amountYuan: "1.234" },
          ...validInput.lines.slice(1),
        ],
      }).success,
    ).toBe(false);
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        currency: "USD",
      }).success,
    ).toBe(false);
  });

  it("accepts only an optional selected product identifier for adopted configuration", () => {
    expect(quoteDraftSaveSchema.parse(validInput)).not.toHaveProperty(
      "selectedProductId",
    );
    expect(
      quoteDraftSaveSchema.parse({
        ...validInput,
        selectedProductId: "product-config-a",
      }).selectedProductId,
    ).toBe("product-config-a");
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        selectedProductId: null,
      }).success,
    ).toBe(true);
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        selectedProductId: "   ",
      }).success,
    ).toBe(false);
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        selectedProductId: "product-config-a",
        selectedConfiguration: {
          productId: "product-config-a",
          brand: "客户端伪造品牌",
          modelCode: "FAKE",
          configurationCode: "FAKE",
          specificationVersion: 1,
        },
      }).success,
    ).toBe(false);
  });

  it("accepts an optional trimmed customer-facing note up to 300 characters", () => {
    expect(quoteDraftSaveSchema.parse(validInput).customerFacingNote).toBeUndefined();
    expect(
      quoteDraftSaveSchema.parse({
        ...validInput,
        customerFacingNote: "  本版报价说明，仅发布后展示。  ",
      }).customerFacingNote,
    ).toBe("本版报价说明，仅发布后展示。");
    expect(
      quoteDraftSaveSchema.parse({
        ...validInput,
        customerFacingNote: "   ",
      }).customerFacingNote,
    ).toBeUndefined();
    expect(
      quoteDraftSaveSchema.parse({
        ...validInput,
        customerFacingNote: null,
      }).customerFacingNote,
    ).toBeUndefined();
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        customerFacingNote: "说".repeat(300),
      }).success,
    ).toBe(true);
    expect(
      quoteDraftSaveSchema.safeParse({
        ...validInput,
        customerFacingNote: "说".repeat(301),
      }).success,
    ).toBe(false);
  });

  it("requires a concrete draft version for internal review submission", () => {
    expect(
      quoteDraftSubmitSchema.parse({
        projectId: "project-1",
        handoffId: "handoff-1",
        draftVersionId: "quote-version-1",
      }),
    ).toMatchObject({ draftVersionId: "quote-version-1" });
    expect(
      quoteDraftSubmitSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
      }).success,
    ).toBe(false);
  });
});

describe("quote response contracts", () => {
  it("accepts the reviewed customer response choices", () => {
    expect(
      quoteResponseSchema.parse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "CONTACT_REQUESTED",
      }),
    ).toEqual({
      projectId: "project-1",
      publicationId: "publication-1",
      responseType: "CONTACT_REQUESTED",
    });
  });

  it("rejects unspecified response choices", () => {
    expect(
      quoteResponseSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "ACCEPTED",
      }).success,
    ).toBe(false);
  });

  it("accepts an optional trimmed adjustment note only for adjustment requests", () => {
    const parsed = quoteResponseSchema.parse({
      projectId: "project-1",
      publicationId: "publication-1",
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: "  请调整安装范围和夜间施工费用。  ",
    });
    expect(parsed.adjustmentNote).toBe(
      "请调整安装范围和夜间施工费用。",
    );
    expect(
      quoteResponseSchema.parse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: "   ",
      }).adjustmentNote,
    ).toBeUndefined();
    expect(
      quoteResponseSchema.parse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: null,
      }).adjustmentNote,
    ).toBeUndefined();
  });

  it("enforces the 300-character adjustment note limit and response type", () => {
    expect(
      quoteResponseSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: "调".repeat(300),
      }).success,
    ).toBe(true);
    expect(
      quoteResponseSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: "调".repeat(301),
      }).success,
    ).toBe(false);
    expect(
      quoteResponseSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "CONTACT_REQUESTED",
        adjustmentNote: "不应附带说明",
      }).success,
    ).toBe(false);
  });
});

describe("quote confirmation and contract preparation contracts", () => {
  it("keeps quote confirmation separate from the three legacy response choices", () => {
    expect(
      quoteResponseSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        responseType: "QUOTE_CONFIRMED",
      }).success,
    ).toBe(false);
    expect(
      quoteConfirmationCreateSchema.parse({
        projectId: "project-1",
        publicationId: "publication-1",
      }),
    ).toEqual({
      projectId: "project-1",
      publicationId: "publication-1",
    });
  });

  it("rejects client-supplied version, amounts, or extra confirmation fields", () => {
    expect(
      quoteConfirmationCreateSchema.safeParse({
        projectId: "project-1",
        publicationId: "publication-1",
        versionId: "client-supplied-version",
      }).success,
    ).toBe(false);
    expect(
      quoteConfirmationCreateSchema.safeParse({
        projectId: "project-1",
        publicationId: "   ",
      }).success,
    ).toBe(false);
  });

  it("accepts only identifiers when creating an internal contract preparation draft", () => {
    expect(
      contractPreparationDraftCreateSchema.parse({
        projectId: "project-1",
        handoffId: "handoff-1",
        quoteConfirmationId: "confirmation-1",
        quotePublicationId: "publication-1",
      }),
    ).toEqual({
      projectId: "project-1",
      handoffId: "handoff-1",
      quoteConfirmationId: "confirmation-1",
      quotePublicationId: "publication-1",
    });
    expect(
      contractPreparationDraftCreateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        quoteConfirmationId: "confirmation-1",
        quotePublicationId: "publication-1",
        totalAmountMinor: 1,
      }).success,
    ).toBe(false);
  });

  it("validates contract preparation item status and optional internal note", () => {
    const parsed = quoteContractPreparationItemUpdateSchema.parse({
      projectId: "project-1",
      handoffId: "handoff-1",
      preparationId: "preparation-1",
      itemId: "item-1",
      status: "VERIFIED",
      expectedLatestFollowupId: "  DEMO-previous-followup  ",
      internalNote: "  已核对授权联系人。  ",
    });
    expect(parsed.expectedLatestFollowupId).toBe(
      "DEMO-previous-followup",
    );
    expect(parsed.internalNote).toBe("已核对授权联系人。");
    expect(
      quoteContractPreparationItemUpdateSchema.parse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "PENDING",
        expectedLatestFollowupId: null,
        internalNote: null,
      }),
    ).toEqual({
      projectId: "project-1",
      handoffId: "handoff-1",
      preparationId: "preparation-1",
      itemId: "item-1",
      status: "PENDING",
      expectedLatestFollowupId: null,
    });
    expect(
      quoteContractPreparationItemUpdateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "COMPLETE",
        expectedLatestFollowupId: null,
      }).success,
    ).toBe(false);
    expect(
      quoteContractPreparationItemUpdateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "VERIFIED",
        expectedLatestFollowupId: null,
        internalNote: "说".repeat(4_001),
      }).success,
    ).toBe(false);
    expect(
      quoteContractPreparationItemUpdateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "VERIFIED",
        expectedLatestFollowupId: null,
        internalNote: "备注",
        quoteVersionId: "forged",
      }).success,
    ).toBe(false);
    expect(
      quoteContractPreparationItemUpdateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "VERIFIED",
      }).success,
    ).toBe(false);
    expect(
      quoteContractPreparationItemUpdateSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        itemId: "item-1",
        status: "VERIFIED",
        expectedLatestFollowupId: "   ",
      }).success,
    ).toBe(false);
  });

  it("validates contract preparation internal review submit and decision payloads", () => {
    expect(
      contractPreparationReviewSubmitSchema.parse({
        projectId: " project-1 ",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
      }),
    ).toEqual({
      projectId: "project-1",
      handoffId: "handoff-1",
      preparationId: "preparation-1",
    });
    expect(
      contractPreparationReviewSubmitSchema.safeParse({
        projectId: "project-1",
        handoffId: "handoff-1",
        preparationId: "preparation-1",
        status: "APPROVED",
      }).success,
    ).toBe(false);
    expect(
      contractPreparationReviewDecisionInputSchema.parse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "APPROVED",
        reason: "  内部材料一致。  ",
      }),
    ).toEqual({
      projectId: "project-1",
      submissionId: "submission-1",
      decision: "APPROVED",
      reason: "内部材料一致。",
    });
    expect(
      contractPreparationReviewDecisionInputSchema.parse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "APPROVED",
        reason: "   ",
      }),
    ).toEqual({
      projectId: "project-1",
      submissionId: "submission-1",
      decision: "APPROVED",
    });
    expect(
      contractPreparationReviewDecisionInputSchema.parse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "RETURNED",
        reason: "  请补充授权联系人。  ",
      }),
    ).toEqual({
      projectId: "project-1",
      submissionId: "submission-1",
      decision: "RETURNED",
      reason: "请补充授权联系人。",
    });
    expect(
      contractPreparationReviewDecisionInputSchema.safeParse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "RETURNED",
      }).success,
    ).toBe(false);
    expect(
      contractPreparationReviewDecisionInputSchema.safeParse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "RETURNED",
        reason: "   ",
      }).success,
    ).toBe(false);
    expect(
      contractPreparationReviewDecisionInputSchema.safeParse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "APPROVED",
        reason: "说".repeat(4_001),
      }).success,
    ).toBe(false);
    expect(
      contractPreparationReviewDecisionInputSchema.safeParse({
        projectId: "project-1",
        submissionId: "submission-1",
        decision: "REJECTED",
      }).success,
    ).toBe(false);
  });
});

