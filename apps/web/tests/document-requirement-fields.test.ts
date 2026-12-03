import { describe, expect, it } from "vitest";

import { buildRequirementDraftFromConfirmedDocumentFields } from "../src/modules/files/document-requirement-fields";

describe("document-backed requirement draft", () => {
  it("uses confirmed ordinary fields and leaves professional fields pending", () => {
    const result = buildRequirementDraftFromConfirmedDocumentFields({
      projectType: "OLD_BUILDING_ADDITION",
      fileId: "file-1",
      versionId: "version-1",
      extractionId: "extraction-1",
      fields: [
        {
          id: "field-use",
          fieldKey: "buildingUse",
          originalRawValue: "住宅",
          originalNormalizedValue: "住宅",
          pageNumber: 1,
          sourceText: "Building use: Residential",
          sourceRefs: [
            {
              sourceRef: "pdf:page:1:item:0",
              positionData: { x: 72, y: 720 },
            },
          ],
          fieldClassification: "ORDINARY",
          initialStatus: "EXTRACTED",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          reviews: [
            {
              reviewSequence: 1,
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
            },
          ],
        },
        {
          id: "field-floors",
          fieldKey: "floorCount",
          originalRawValue: 8,
          originalNormalizedValue: 8,
          pageNumber: 1,
          sourceText: "Floors: 8",
          sourceRefs: [
            {
              sourceRef: "pdf:page:1:item:1",
              positionData: { x: 72, y: 696 },
            },
          ],
          fieldClassification: "ORDINARY",
          initialStatus: "EXTRACTED",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          reviews: [
            {
              reviewSequence: 1,
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
            },
          ],
        },
        {
          id: "field-floor-height",
          fieldKey: "floorHeight",
          originalRawValue: 3,
          originalNormalizedValue: 3,
          pageNumber: 1,
          sourceText: "Floor height: 3.0 m",
          sourceRefs: [],
          fieldClassification: "ORDINARY",
          initialStatus: "EXTRACTED",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          reviews: [
            {
              reviewSequence: 1,
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
            },
          ],
        },
        {
          id: "field-budget",
          fieldKey: "budgetMax",
          originalRawValue: 500000,
          originalNormalizedValue: 500000,
          pageNumber: 1,
          sourceText: "Budget: 400000-500000 CNY",
          sourceRefs: [],
          fieldClassification: "ORDINARY",
          initialStatus: "EXTRACTED",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          reviews: [
            {
              reviewSequence: 1,
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
            },
          ],
        },
        {
          id: "field-external",
          fieldKey: "externalInstallationAllowed",
          originalRawValue: true,
          originalNormalizedValue: true,
          pageNumber: 1,
          sourceText: "External installation: Allowed",
          sourceRefs: [],
          fieldClassification: "ORDINARY",
          initialStatus: "EXTRACTED",
          customerConfirmable: true,
          requiresProfessionalReview: false,
          reviews: [
            {
              reviewSequence: 1,
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
            },
          ],
        },
        {
          id: "field-shaft",
          fieldKey: "shaftWidthMm",
          originalRawValue: 2200,
          originalNormalizedValue: 2200,
          pageNumber: 2,
          sourceText: "Shaft width: 2200 mm",
          sourceRefs: [],
          fieldClassification: "PROFESSIONAL",
          initialStatus: "PENDING_VERIFICATION",
          customerConfirmable: false,
          requiresProfessionalReview: true,
          reviews: [],
        },
      ],
    });

    expect(result.missingFields).toEqual([]);
    expect(result.confirmedOrdinaryCount).toBe(5);
    expect(result.professionalPendingCount).toBe(1);
    expect(result.fields).toMatchObject({
      installationScenario: "OLD_BUILDING_ADDITION",
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 500000,
      externalInstallationAllowed: true,
      professionalReviewRequired: true,
    });
    expect(result.fields.siteConditions).toBeUndefined();
    expect(result.fields.fieldSources?.buildingUse).toContain(
      "fileVersion:version-1",
    );
    expect(result.fields.fieldSources?.buildingUse).toContain(
      "pdf:page:1:item:0",
    );
    expect(
      result.fields.fieldSources?._documentExtractionId,
    ).toBe("extraction-1");
  });
});
