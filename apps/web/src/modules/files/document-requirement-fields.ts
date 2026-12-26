import {
  requirementDraftSchema,
  type InstallationScenario,
  type RequirementDraft,
  type RequirementFieldProvenance,
  type RequirementJsonValue,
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
    id: string;
    reviewSequence: number;
    action: "CONFIRM" | "CORRECT" | "REJECT";
    statusAfterReview:
      | "EXTRACTED"
      | "CUSTOMER_CONFIRMED"
      | "CUSTOMER_REJECTED"
      | "PENDING_VERIFICATION"
      | "INVALIDATED";
    correctedRawValue: unknown;
    correctedNormalizedValue: unknown;
    note: string | null;
    actorUserId: string;
    createdAt: Date;
  }>;
}

const REQUIREMENT_FIELD_KEYS = new Set([
  "buildingUse",
  "buildingType",
  "floorCount",
  "stopCount",
  "floorHeight",
  "buildingHeight",
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "wheelchairAccessRequired",
  "buildingDescription",
  "siteConditions",
  "drawingStatus",
  "existingElevatorDescription",
  "renovationGoal",
]);

function equivalentRequirementValue(
  left: unknown,
  right: unknown,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

interface RequirementFieldChangeSource {
  fieldSource: string;
  fieldProvenance: RequirementFieldProvenance;
}

function applyRequirementFieldChangeSources(input: {
  current: RequirementDraft;
  fieldUpdates: Readonly<Record<string, unknown>>;
  sourceFor: (
    fieldKey: string,
    value: RequirementJsonValue,
  ) => RequirementFieldChangeSource;
}) {
  const fields: Record<string, unknown> = {
    ...input.current,
    ...input.fieldUpdates,
  };
  const fieldSources = {
    ...(input.current.fieldSources ?? {}),
  };
  const fieldProvenance = {
    ...(input.current.fieldProvenance ?? {}),
  };
  const changedFields: string[] = [];

  for (const [fieldKey, value] of Object.entries(
    input.fieldUpdates,
  )) {
    if (
      value === undefined ||
      fieldKey === "installationScenario" ||
      !REQUIREMENT_FIELD_KEYS.has(fieldKey)
    ) {
      continue;
    }
    const previousValue = (
      input.current as unknown as Record<string, unknown>
    )[fieldKey];
    if (equivalentRequirementValue(previousValue, value)) {
      continue;
    }

    const source = input.sourceFor(
      fieldKey,
      value as RequirementJsonValue,
    );
    fieldSources[fieldKey] = source.fieldSource;
    fieldProvenance[fieldKey] = source.fieldProvenance;
    changedFields.push(fieldKey);
  }

  fields.fieldSources = fieldSources;
  fields.fieldProvenance = fieldProvenance;
  return {
    fields: requirementDraftSchema.parse(fields),
    fieldSources,
    fieldProvenance,
    changedFields,
  };
}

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
  const fieldProvenance: Record<
    string,
    RequirementFieldProvenance
  > = {};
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

    const originalValue =
      field.originalNormalizedValue ?? field.originalRawValue;
    const value =
      latestReview?.correctedNormalizedValue ??
      latestReview?.correctedRawValue ??
      originalValue;
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      continue;
    }
    if (!latestReview) {
      continue;
    }

    (values as Record<string, unknown>)[field.fieldKey] = value;
    const source = firstSourceReference(field.sourceRefs);
    fieldProvenance[field.fieldKey] = {
      kind: "DOCUMENT_CONFIRMED",
      fileId: input.fileId,
      fileVersionId: input.versionId,
      extractionId: input.extractionId,
      extractionFieldId: field.id,
      pageNumber: field.pageNumber,
      sourceText: field.sourceText,
      sourceRef: source.sourceRef,
      positionData:
        source.positionData as RequirementJsonValue | null,
      originalValue: originalValue as RequirementJsonValue,
      confirmedValue: value,
      review: {
        id: latestReview.id,
        reviewSequence: latestReview.reviewSequence,
        action: latestReview.action,
        correctedValue:
          (latestReview.correctedNormalizedValue ??
            latestReview.correctedRawValue) as
            | RequirementJsonValue
            | null,
        note: latestReview.note,
        actorUserId: latestReview.actorUserId,
        reviewedAt: latestReview.createdAt.toISOString(),
      },
      sourceRefs: Array.isArray(field.sourceRefs)
        ? (field.sourceRefs as Array<{
            pageNumber?: number | null;
            blockIndex?: number;
            sourceRef?: string | null;
            positionData?: RequirementJsonValue;
          }>)
        : undefined,
    };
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
  values.fieldProvenance = fieldProvenance;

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

export function mergeConfirmedDocumentFieldsIntoRequirement(input: {
  current: RequirementDraft | null;
  document: RequirementDraft;
}): RequirementDraft {
  // 以当前需求为基础合并本次确认的普通资料字段：
  // - 资料未涉及的字段（预算、外装、停站数等）连同来源记录原样保留；
  // - 客户在核对页明确确认或修正的资料字段覆盖同名旧值；
  // - 未确认/未修正的资料字段不会出现在 document 里，原值保持不变，
  //   仍由现有逐项核对流程（待确认字段阻止生成草稿）把关；
  // - 专业工程字段仍不进入需求值，继续待专业人员核实。
  const base: Partial<RequirementDraft> = input.current ?? {
    installationScenario: input.document.installationScenario,
  };
  const fieldSources = {
    ...(base.fieldSources ?? {}),
    ...(input.document.fieldSources ?? {}),
  };
  const fieldProvenance = {
    ...(base.fieldProvenance ?? {}),
    ...(input.document.fieldProvenance ?? {}),
  };
  const merged: Partial<RequirementDraft> = {
    ...base,
    ...input.document,
    fieldSources,
    fieldProvenance,
  };
  const missingFields = deriveMissingRequirementFields(
    input.document.installationScenario,
    merged,
  );
  return requirementDraftSchema.parse({
    ...merged,
    missingFields,
    professionalReviewRequired: true,
  });
}
export function applyManualRequirementFieldSources(input: {
  current: RequirementDraft;
  fieldUpdates: Readonly<Record<string, unknown>>;
  requestId: string;
  actorUserId: string;
  updatedAt: Date;
}) {
  const result = applyRequirementFieldChangeSources({
    current: input.current,
    fieldUpdates: input.fieldUpdates,
    sourceFor: (fieldKey, value) => ({
      fieldSource:
        `manual-entry:${input.requestId}:${input.actorUserId}:` +
        input.updatedAt.toISOString(),
      fieldProvenance: {
        kind: "MANUAL_ENTRY",
        value,
        requestId: input.requestId,
        updatedById: input.actorUserId,
        updatedAt: input.updatedAt.toISOString(),
      },
    }),
  });
  return {
    ...result,
    manualFields: result.changedFields,
  };
}

export function clearRequirementFields(input: {
  current: RequirementDraft;
  fieldsToClear: readonly string[];
}): RequirementDraft {
  const fields: Record<string, unknown> = {
    ...input.current,
  };
  const fieldSources = {
    ...(input.current.fieldSources ?? {}),
  };
  const fieldProvenance = {
    ...(input.current.fieldProvenance ?? {}),
  };

  for (const fieldKey of input.fieldsToClear) {
    if (!REQUIREMENT_FIELD_KEYS.has(fieldKey)) {
      continue;
    }
    delete fields[fieldKey];
    delete fieldSources[fieldKey];
    delete fieldProvenance[fieldKey];
  }
  fields.fieldSources = fieldSources;
  fields.fieldProvenance = fieldProvenance;
  return requirementDraftSchema.parse(fields);
}

export function applyAdvisorRequirementFieldSources(input: {
  current: RequirementDraft;
  fieldUpdates: Readonly<Record<string, unknown>>;
  messageId: string;
  conversationId: string;
  provider: "MOCK" | "REAL_PROVIDER";
  actorUserId: string;
  updatedAt: Date;
}) {
  const result = applyRequirementFieldChangeSources({
    current: input.current,
    fieldUpdates: input.fieldUpdates,
    sourceFor: (_fieldKey, value) => ({
      fieldSource: `advisor-message:${input.messageId}`,
      fieldProvenance: {
        kind: "ADVISOR_MESSAGE",
        value,
        messageId: input.messageId,
        conversationId: input.conversationId,
        provider: input.provider,
        updatedById: input.actorUserId,
        updatedAt: input.updatedAt.toISOString(),
      },
    }),
  });
  return {
    ...result,
    advisorFields: result.changedFields,
  };
}
