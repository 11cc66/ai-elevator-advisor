import { describe, expect, it } from "vitest";

import { deriveDocumentExtractionFields } from "../src";

describe("document extraction field derivation", () => {
  it("keeps ordinary customer facts separate from professional engineering facts", () => {
    const fields = deriveDocumentExtractionFields([
      {
        pageNumber: 1,
        blockIndex: 0,
        text: "Building use: Residential",
        sourceRef: "pdf:page:1:item:0",
        positionData: { x: 72, y: 720, width: 140, height: 12 },
      },
      {
        pageNumber: 1,
        blockIndex: 1,
        text: "Floors: 8",
        sourceRef: "pdf:page:1:item:1",
        positionData: { x: 72, y: 696, width: 62, height: 12 },
      },
      {
        pageNumber: 1,
        blockIndex: 2,
        text: "Floor height: 3.0 m",
        sourceRef: "pdf:page:1:item:2",
        positionData: { x: 72, y: 672, width: 124, height: 12 },
      },
      {
        pageNumber: 1,
        blockIndex: 3,
        text: "Budget: 400000-500000 CNY",
        sourceRef: "pdf:page:1:item:3",
        positionData: { x: 72, y: 648, width: 190, height: 12 },
      },
      {
        pageNumber: 1,
        blockIndex: 4,
        text: "External installation: Allowed",
        sourceRef: "pdf:page:1:item:4",
        positionData: { x: 72, y: 624, width: 188, height: 12 },
      },
      {
        pageNumber: 2,
        blockIndex: 0,
        text: "Building type: Masonry-concrete",
        sourceRef: "pdf:page:2:item:0",
        positionData: { x: 72, y: 720, width: 182, height: 12 },
      },
      {
        pageNumber: 2,
        blockIndex: 1,
        text: "Shaft width: 2200 mm",
        sourceRef: "pdf:page:2:item:1",
        positionData: { x: 72, y: 696, width: 132, height: 12 },
      },
    ]);

    expect(fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fieldKey: "buildingUse",
          originalNormalizedValue: "住宅",
          fieldClassification: "ORDINARY",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          pageNumber: 1,
          sourceText: "Building use: Residential",
        }),
        expect.objectContaining({
          fieldKey: "floorCount",
          originalNormalizedValue: 8,
        }),
        expect.objectContaining({
          fieldKey: "floorHeight",
          originalNormalizedValue: 3,
          unit: "m",
        }),
        expect.objectContaining({
          fieldKey: "budgetMin",
          originalNormalizedValue: 400000,
        }),
        expect.objectContaining({
          fieldKey: "budgetMax",
          originalNormalizedValue: 500000,
        }),
        expect.objectContaining({
          fieldKey: "externalInstallationAllowed",
          originalNormalizedValue: true,
        }),
        expect.objectContaining({
          fieldKey: "buildingType",
          fieldClassification: "PROFESSIONAL",
          initialStatus: "PENDING_VERIFICATION",
          customerConfirmable: false,
          requiresProfessionalReview: true,
          pageNumber: 2,
        }),
        expect.objectContaining({
          fieldKey: "shaftWidthMm",
          originalNormalizedValue: 2200,
          unit: "mm",
        }),
      ]),
    );
  });

  it("does not invent fields from unrelated text", () => {
    expect(
      deriveDocumentExtractionFields([
        {
          pageNumber: 1,
          blockIndex: 0,
          text: "Guangzhou old building addition scan cover",
          sourceRef: "pdf:page:1:item:0",
          positionData: null,
        },
      ]),
    ).toEqual([]);
  });
});
