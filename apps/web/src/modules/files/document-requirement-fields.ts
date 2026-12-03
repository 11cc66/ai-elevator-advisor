import {
  requirementDraftSchema,
  type InstallationScenario,
  type RequirementDraft,
} from "@elevator/contracts";

import { deriveMissingRequirementFields } from "@/modules/advisor/missing-fields";

import { deriveEffectiveFieldStatus } from "./field-review-policy";

export interface ConfirmedDocumentField {
  id: string;
  fieldKey: string;
  originalRawValue: unknown;
  originalNormalizedValue: unknown;
  pageNumber: number | null;
  sourceText: string | null;
  sourceRefs: unknown;
  fieldClassification: "ORDINARY" | "PROFESSIONAL";
  initialStatus:
    | "EXTRACTED"
    | "CUSTOMER_CONFIRMED"
    | "CUSTOMER_REJECTED"
    | "PENDING_VERIFICATION"
    | "INVALIDATED";
  customerConfirmable: boolean;
  requiresProfessionalReview: boolean;
  reviews: Array<{
    reviewSequence: number;
    statusAfterReview:
      | "EXTRACTED"
      | "CUSTOMER_CONFIRMED"
      | "CUSTOMER_REJECTED"
      | "PENDING_VERIFICATION"
      | "INVALIDATED";
    correctedRawValue: unknown;
    correctedNormalizedValue: unknown;
  }>;
}

const REQUIREMENT_FIELD_KEYS = new Set([
  "buildingUse",
  "buildingType",
  "floorCount",
  "floorHeight",
  "buildingHeight",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "buildingDescription",
  "siteConditions",
  "drawingStatus",
  "existingElevatorDescription",
  "renovationGoal",
]);

function firstSourceReference(sourceRefs: unknown): {
  sourceRef: string | null;
  positionData: unknown;
} {
  if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
    return { sourceRef: null, positionData: null };
  }
  const first = sourceRefs[0];
  if (!first || typeof first !== "object") {
    return { sourceRef: null, positionData: null };
  }
  return {
    sourceRef:
      "sourceRef" in first && typeof first.sourceRef === "string"
        ? first.sourceRef
        : null,
    positionData:
      "positionData" in first ? first.positionData : null,
  };
}

function sourceString(input: {
  fileId: string;
  versionId: string;
  extractionId: string;
  field: ConfirmedDocumentField;
}): string {
  const source = firstSourceReference(input.field.sourceRefs);
  const location = source.positionData
    ? JSON.stringify(source.positionData)
    : "position-unavailable";
  const excerpt = input.field.sourceText
    ? ` · 原文“${input.field.sourceText.slice(0, 240)}”`
    : "";
  return (
    `file:${input.fileId} · fileVersion:${input.versionId}` +
    ` · extraction:${input.extractionId}` +
    ` · field:${input.field.id}` +
    ` · page:${input.field.pageNumber ?? "unknown"}` +
    ` · sourceRef:${source.sourceRef ?? "unknown"}` +
    ` · position:${location}` +
    excerpt
  );
}

export function buildRequirementDraftFromConfirmedDocumentFields(input: {
  projectType: InstallationScenario;
  fileId: string;
  versionId: string;
  extractionId: string;
  fields: ConfirmedDocumentField[];
}) {
  const values: Partial<RequirementDraft> = {
    installationScenario: input.projectType,
  };
  const fieldSources: Record<string, string> = {
    _documentFileId: input.fileId,
    _documentFileVersionId: input.versionId,
    _documentExtractionId: input.extractionId,
  };
  const fingerprintParts: string[] = [];
  let confirmedOrdinaryCount = 0;
  let professionalPendingCount = 0;

  for (const field of input.fields) {
    const latestReview =
      field.reviews[field.reviews.length - 1] ?? null;
    const effectiveStatus = deriveEffectiveFieldStatus({
      fieldClassification: field.fieldClassification,
      initialStatus: field.initialStatus,
      latestReviewStatus: latestReview?.statusAfterReview,
    });

    if (
      field.fieldClassification === "PROFESSIONAL" ||
      field.requiresProfessionalReview
    ) {
      professionalPendingCount += 1;
      continue;
    }

    if (
      field.fieldClassification !== "ORDINARY" ||
      !field.customerConfirmable ||
      effectiveStatus !== "CUSTOMER_CONFIRMED" ||
      !REQUIREMENT_FIELD_KEYS.has(field.fieldKey)
    ) {
      continue;
    }

    const value =
      latestReview?.correctedNormalizedValue ??
      latestReview?.correctedRawValue ??
      field.originalNormalizedValue ??
      field.originalRawValue;
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      continue;
    }

    (values as Record<string, unknown>)[field.fieldKey] = value;
    fieldSources[field.fieldKey] = sourceString({
      fileId: input.fileId,
      versionId: input.versionId,
      extractionId: input.extractionId,
      field,
    });
    fingerprintParts.push(
      `${field.id}:${latestReview?.reviewSequence ?? 0}`,
    );
    confirmedOrdinaryCount += 1;
  }

  fieldSources._professionalFieldsPending = String(
    professionalPendingCount,
  );
  fieldSources._documentReviewFingerprint =
    fingerprintParts.sort().join(",");
  values.fieldSources = fieldSources;

  const missingFields = deriveMissingRequirementFields(
    input.projectType,
    values,
  );
  const parsed = requirementDraftSchema.parse({
    ...values,
    missingFields,
    professionalReviewRequired: true,
  });

  return {
    fields: parsed,
    missingFields,
    confirmedOrdinaryCount,
    professionalPendingCount,
    fingerprint: fieldSources._documentReviewFingerprint,
  };
}
