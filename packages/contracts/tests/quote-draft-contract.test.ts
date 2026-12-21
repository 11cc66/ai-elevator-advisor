import { describe, expect, it } from "vitest";

import {
  quoteDraftSaveSchema,
  quoteDraftSubmitSchema,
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
});

