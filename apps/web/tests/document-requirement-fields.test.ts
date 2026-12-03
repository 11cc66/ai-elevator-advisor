import { describe, expect, it } from "vitest";

import { requirementUpdateSchema } from "@elevator/contracts";

import {
  applyManualRequirementFieldSources,
  buildRequirementDraftFromConfirmedDocumentFields,
} from "../src/modules/files/document-requirement-fields";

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
              id: "review-use",
              reviewSequence: 1,
              action: "CONFIRM",
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
              note: null,
              actorUserId: "customer-1",
              createdAt: new Date("2026-12-04T00:00:00.000Z"),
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
              id: "review-floors",
              reviewSequence: 1,
              action: "CONFIRM",
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
              note: null,
              actorUserId: "customer-1",
              createdAt: new Date("2026-12-04T00:00:00.000Z"),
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
              id: "review-floor-height",
              reviewSequence: 1,
              action: "CONFIRM",
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
              note: null,
              actorUserId: "customer-1",
              createdAt: new Date("2026-12-04T00:00:00.000Z"),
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
              id: "review-budget",
              reviewSequence: 1,
              action: "CORRECT",
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: 520000,
              correctedNormalizedValue: 520000,
              note: "客户确认预算调整",
              actorUserId: "customer-1",
              createdAt: new Date("2026-12-04T00:00:00.000Z"),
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
              id: "review-external",
              reviewSequence: 1,
              action: "CONFIRM",
              statusAfterReview: "CUSTOMER_CONFIRMED",
              correctedRawValue: null,
              correctedNormalizedValue: null,
              note: null,
              actorUserId: "customer-1",
              createdAt: new Date("2026-12-04T00:00:00.000Z"),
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
      budgetMax: 520000,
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
      result.fields.fieldProvenance?.budgetMax,
    ).toMatchObject({
      kind: "DOCUMENT_CONFIRMED",
      originalValue: 500000,
      confirmedValue: 520000,
      review: {
        action: "CORRECT",
        correctedValue: 520000,
      },
    });
    expect(
      result.fields.fieldSources?._documentExtractionId,
    ).toBe("extraction-1");
  });

  it("rejects client source writes and replaces a changed field source with manual entry", () => {
    expect(
      requirementUpdateSchema.safeParse({
        buildingUse: "办公",
        fieldSources: {
          buildingUse: "forged-client-source",
        },
      }).success,
    ).toBe(false);
    expect(
      requirementUpdateSchema.safeParse({
        buildingUse: "办公",
        fieldProvenance: {
          buildingUse: {
            kind: "MANUAL_ENTRY",
            value: "办公",
            requestId: "forged-request",
            updatedById: "forged-actor",
            updatedAt: "2026-12-04T01:02:03.000Z",
          },
        },
      }).success,
    ).toBe(false);

    const current = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      budgetMax: 500000,
      fieldSources: {
        buildingUse: "fileVersion:version-1 · page:1",
        budgetMax: "fileVersion:version-1 · page:1",
        _documentExtractionId: "extraction-1",
      },
      missingFields: [],
      professionalReviewRequired: true,
    };
    const result = applyManualRequirementFieldSources({
      current,
      fieldUpdates: { buildingUse: "办公" },
      requestId: "request-1",
      actorUserId: "customer-1",
      updatedAt: new Date("2026-12-04T01:02:03.000Z"),
    });

    expect(result.fieldSources.buildingUse).toContain("manual-entry:");
    expect(result.fieldSources.buildingUse).not.toContain(
      "fileVersion:version-1",
    );
    expect(result.fieldSources.budgetMax).toContain(
      "fileVersion:version-1",
    );
    expect(result.fieldProvenance.buildingUse).toEqual({
      kind: "MANUAL_ENTRY",
      value: "办公",
      requestId: "request-1",
      updatedById: "customer-1",
      updatedAt: "2026-12-04T01:02:03.000Z",
    });
    expect(result.manualFields).toEqual(["buildingUse"]);
  });
});
