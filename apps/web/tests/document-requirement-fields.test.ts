import { describe, expect, it } from "vitest";

import {
  requirementUpdateSchema,
  type RequirementDraft,
  type RequirementFieldProvenance,
} from "@elevator/contracts";

import {
  applyAdvisorRequirementFieldSources,
  applyManualRequirementFieldSources,
  buildRequirementDraftFromConfirmedDocumentFields,
  clearRequirementFields,
  mergeConfirmedDocumentFieldsIntoRequirement,
  type ConfirmedDocumentField,
} from "../src/modules/files/document-requirement-fields";

function documentProvenance(
  value: number,
): RequirementFieldProvenance {
  return {
    kind: "DOCUMENT_CONFIRMED",
    fileId: "file-1",
    fileVersionId: "version-1",
    extractionId: "extraction-1",
    extractionFieldId: `field-${value}`,
    pageNumber: 1,
    sourceText: `source-${value}`,
    sourceRef: "pdf:page:1:item:1",
    positionData: { x: 10, y: 20 },
    originalValue: value,
    confirmedValue: value,
    review: {
      id: `review-${value}`,
      reviewSequence: 1,
      action: "CONFIRM",
      correctedValue: null,
      note: null,
      actorUserId: "customer-1",
      reviewedAt: "2026-12-04T00:00:00.000Z",
    },
  };
}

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

  it("records only advisor-updated fields and keeps unchanged document sources", () => {
    const budgetMaxProvenance = documentProvenance(520_000);
    const floorCountProvenance = documentProvenance(8);
    const current = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      budgetMax: 520_000,
      floorCount: 8,
      fieldSources: {
        budgetMax: "fileVersion:version-1 · page:1",
        floorCount: "fileVersion:version-1 · page:1",
      },
      fieldProvenance: {
        budgetMax: budgetMaxProvenance,
        floorCount: floorCountProvenance,
      },
      missingFields: [],
      professionalReviewRequired: true,
    };

    const result = applyAdvisorRequirementFieldSources({
      current,
      fieldUpdates: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 530_000,
        floorCount: 8,
      },
      messageId: "message-1",
      conversationId: "conversation-1",
      provider: "MOCK",
      actorUserId: "customer-1",
      updatedAt: new Date("2026-12-04T03:04:05.000Z"),
    });

    expect(result.fieldSources.budgetMax).toBe(
      "advisor-message:message-1",
    );
    expect(result.fieldProvenance.budgetMax).toEqual({
      kind: "ADVISOR_MESSAGE",
      value: 530_000,
      messageId: "message-1",
      conversationId: "conversation-1",
      provider: "MOCK",
      updatedById: "customer-1",
      updatedAt: "2026-12-04T03:04:05.000Z",
    });
    expect(result.fieldSources.floorCount).toBe(
      current.fieldSources.floorCount,
    );
    expect(result.fieldProvenance.floorCount).toBe(
      current.fieldProvenance.floorCount,
    );
    expect(result.advisorFields).toEqual(["budgetMax"]);
  });

  it("clears an optional value together with its source and provenance", () => {
    const cleared = clearRequirementFields({
      current: {
        installationScenario: "OLD_BUILDING_ADDITION",
        floorCount: 8,
        floorHeight: 3,
        buildingHeight: 24,
        externalInstallationAllowed: false,
        fieldSources: {
          buildingHeight: "manual-entry:request-1:user-1",
          floorCount: "fileVersion:version-1",
          _documentExtractionId: "extraction-1",
        },
        fieldProvenance: {
          buildingHeight: {
            kind: "MANUAL_ENTRY",
            value: 24,
            requestId: "request-1",
            updatedById: "user-1",
            updatedAt: "2026-12-14T00:00:00.000Z",
          },
        },
        missingFields: [],
        professionalReviewRequired: true,
      },
      fieldsToClear: ["buildingHeight"],
    });

    expect(cleared.buildingHeight).toBeUndefined();
    expect(cleared.fieldSources?.buildingHeight).toBeUndefined();
    expect(cleared.fieldProvenance?.buildingHeight).toBeUndefined();
    expect(cleared.fieldSources?.floorCount).toBe(
      "fileVersion:version-1",
    );
    expect(cleared.fieldSources?._documentExtractionId).toBe(
      "extraction-1",
    );
  });
});

describe("merging confirmed document fields into the current requirement", () => {
  function documentField(input: {
    id: string;
    fieldKey: string;
    raw: unknown;
    corrected?: unknown;
    action?: "CONFIRM" | "CORRECT";
  }): ConfirmedDocumentField {
    const action = input.action ?? "CONFIRM";
    const corrected =
      action === "CORRECT" ? (input.corrected ?? null) : null;
    return {
      id: input.id,
      fieldKey: input.fieldKey,
      originalRawValue: input.raw,
      originalNormalizedValue: input.raw,
      pageNumber: 1,
      sourceText: `source-${input.id}`,
      sourceRefs: [
        {
          sourceRef: "pdf:page:1:item:1",
          positionData: { x: 1, y: 2 },
        },
      ],
      fieldClassification: "ORDINARY",
      initialStatus: "EXTRACTED",
      customerConfirmable: true,
      requiresProfessionalReview: false,
      reviews: [
        {
          id: `review-${input.id}`,
          reviewSequence: 1,
          action,
          statusAfterReview: "CUSTOMER_CONFIRMED",
          correctedRawValue: corrected,
          correctedNormalizedValue: corrected,
          note: null,
          actorUserId: "customer-1",
          createdAt: new Date("2026-12-25T00:00:00.000Z"),
        },
      ],
    };
  }

  it("keeps advisor and manual answers with their sources while applying confirmed document fields", () => {
    const built = buildRequirementDraftFromConfirmedDocumentFields({
      projectType: "OLD_BUILDING_ADDITION",
      fileId: "file-2",
      versionId: "version-2",
      extractionId: "extraction-2",
      fields: [
        documentField({ id: "f-use", fieldKey: "buildingUse", raw: "住宅" }),
        documentField({ id: "f-floors", fieldKey: "floorCount", raw: 8 }),
        documentField({
          id: "f-height",
          fieldKey: "floorHeight",
          raw: 3,
          corrected: 3.2,
          action: "CORRECT",
        }),
      ],
    });

    const current = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      stopCount: 7,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
      fieldSources: {
        stopCount: "manual-entry:request-1:user-1",
        budgetMax: "manual-entry:request-2:user-1",
        externalInstallationAllowed: "advisor-message:message-1",
      },
      fieldProvenance: {
        stopCount: {
          kind: "MANUAL_ENTRY" as const,
          value: 7,
          requestId: "request-1",
          updatedById: "user-1",
          updatedAt: "2026-12-25T01:00:00.000Z",
        },
        budgetMax: {
          kind: "MANUAL_ENTRY" as const,
          value: 360_000,
          requestId: "request-2",
          updatedById: "user-1",
          updatedAt: "2026-12-25T01:01:00.000Z",
        },
        externalInstallationAllowed: {
          kind: "ADVISOR_MESSAGE" as const,
          value: false,
          messageId: "message-1",
          conversationId: "conversation-1",
          provider: "MOCK" as const,
          updatedById: "user-1",
          updatedAt: "2026-12-25T01:02:00.000Z",
        },
      },
      missingFields: [],
      professionalReviewRequired: true,
    };

    const merged = mergeConfirmedDocumentFieldsIntoRequirement({
      current,
      document: built.fields,
    });

    expect(merged).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
      stopCount: 7,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
      professionalReviewRequired: true,
    });
    expect(merged.missingFields).toEqual([]);
    expect(merged.fieldSources?.stopCount).toBe(
      "manual-entry:request-1:user-1",
    );
    expect(merged.fieldSources?.budgetMax).toBe(
      "manual-entry:request-2:user-1",
    );
    expect(merged.fieldSources?.externalInstallationAllowed).toBe(
      "advisor-message:message-1",
    );
    expect(merged.fieldProvenance?.budgetMax).toEqual(
      current.fieldProvenance.budgetMax,
    );
    expect(merged.fieldProvenance?.stopCount).toEqual(
      current.fieldProvenance.stopCount,
    );
    expect(merged.fieldProvenance?.floorHeight).toMatchObject({
      kind: "DOCUMENT_CONFIRMED",
      originalValue: 3,
      confirmedValue: 3.2,
      review: { action: "CORRECT", correctedValue: 3.2 },
    });
    expect(merged.fieldSources?.floorHeight).toContain(
      "extraction:extraction-2",
    );
    expect(merged.fieldSources?._documentExtractionId).toBe(
      "extraction-2",
    );
  });

  it("does not overwrite a conflicting document value the customer has not confirmed", () => {
    const built = buildRequirementDraftFromConfirmedDocumentFields({
      projectType: "OLD_BUILDING_ADDITION",
      fileId: "file-2",
      versionId: "version-2",
      extractionId: "extraction-2",
      fields: [
        documentField({ id: "f-use", fieldKey: "buildingUse", raw: "住宅" }),
        {
          ...documentField({
            id: "f-height",
            fieldKey: "floorHeight",
            raw: 3,
          }),
          reviews: [],
        },
      ],
    });
    expect(built.fields.floorHeight).toBeUndefined();

    const current = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
      fieldSources: {
        floorHeight: "file:file-1 · extraction:extraction-1",
      },
      fieldProvenance: {
        floorHeight: documentProvenance(3.2),
      },
      missingFields: [],
      professionalReviewRequired: true,
    };

    const merged = mergeConfirmedDocumentFieldsIntoRequirement({
      current,
      document: built.fields,
    });

    expect(merged.floorHeight).toBe(3.2);
    expect(merged.fieldProvenance?.floorHeight).toEqual(
      current.fieldProvenance.floorHeight,
    );
    expect(merged.fieldSources?.floorHeight).toBe(
      current.fieldSources.floorHeight,
    );
    expect(merged.fieldSources?._documentExtractionId).toBe(
      "extraction-2",
    );
  });

  it("leaves professional fields pending and recomputes missing requirement fields", () => {
    const built = buildRequirementDraftFromConfirmedDocumentFields({
      projectType: "OLD_BUILDING_ADDITION",
      fileId: "file-2",
      versionId: "version-2",
      extractionId: "extraction-2",
      fields: [
        documentField({ id: "f-use", fieldKey: "buildingUse", raw: "住宅" }),
        {
          ...documentField({
            id: "f-shaft",
            fieldKey: "shaftWidthMm",
            raw: 2200,
          }),
          fieldClassification: "PROFESSIONAL",
          initialStatus: "PENDING_VERIFICATION",
          customerConfirmable: false,
          requiresProfessionalReview: true,
          reviews: [],
        },
      ],
    });

    const current: RequirementDraft = {
      installationScenario: "OLD_BUILDING_ADDITION",
      buildingUse: "办公",
      fieldSources: { buildingUse: "advisor-message:message-1" },
      missingFields: [
        "floorCount",
        "buildingHeightOrFloorHeight",
        "budgetMax",
        "externalInstallationAllowed",
      ],
      professionalReviewRequired: true,
    };

    const merged = mergeConfirmedDocumentFieldsIntoRequirement({
      current,
      document: built.fields,
    });

    expect(merged.buildingUse).toBe("住宅");
    expect(merged.shaftWidthMm).toBeUndefined();
    expect(merged.fieldSources?._professionalFieldsPending).toBe("1");
    expect(merged.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "budgetMax",
      "externalInstallationAllowed",
    ]);
  });

  it("builds the merged requirement from the document alone when no requirement exists yet", () => {
    const built = buildRequirementDraftFromConfirmedDocumentFields({
      projectType: "OLD_BUILDING_ADDITION",
      fileId: "file-2",
      versionId: "version-2",
      extractionId: "extraction-2",
      fields: [
        documentField({ id: "f-use", fieldKey: "buildingUse", raw: "住宅" }),
      ],
    });

    const merged = mergeConfirmedDocumentFieldsIntoRequirement({
      current: null,
      document: built.fields,
    });

    expect(merged.buildingUse).toBe("住宅");
    expect(merged.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "budgetMax",
      "externalInstallationAllowed",
    ]);
  });
});