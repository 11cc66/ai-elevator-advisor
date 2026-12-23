import { deriveEffectiveFieldStatus } from "./field-review-policy";

export type DocumentDiffStatus =
  | "ADDED"
  | "MISSING"
  | "CHANGED"
  | "UNCHANGED"
  | "NEEDS_REVIEW";

export interface DocumentDiffReviewInput {
  reviewSequence: number;
  action: "CONFIRM" | "CORRECT" | "REJECT";
  correctedRawValue: unknown;
  correctedNormalizedValue: unknown;
  note: string | null;
  statusAfterReview:
    | "EXTRACTED"
    | "CUSTOMER_CONFIRMED"
    | "CUSTOMER_REJECTED"
    | "PENDING_VERIFICATION"
    | "INVALIDATED";
}

export interface DocumentDiffFieldInput {
  id: string;
  fieldKey: string;
  fieldLabel: string;
  valueType: string;
  originalRawValue: unknown;
  originalNormalizedValue: unknown;
  unit: string | null;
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
  reviews: DocumentDiffReviewInput[];
}

export interface DocumentDiffFieldValue {
  id: string;
  value: unknown;
  unit: string | null;
  valueType: string;
  pageNumber: number | null;
  sourceText: string | null;
  sourceRef: string | null;
  fieldClassification: "ORDINARY" | "PROFESSIONAL";
  professionalReviewRequired: boolean;
  effectiveStatus:
    | "EXTRACTED"
    | "CUSTOMER_CONFIRMED"
    | "CUSTOMER_REJECTED"
    | "PENDING_VERIFICATION"
    | "INVALIDATED";
  customerValue: {
    label: string;
    value: unknown;
    note: string | null;
  } | null;
}

export interface DocumentDiffRow {
  fieldKey: string;
  fieldLabel: string;
  status: DocumentDiffStatus;
  baseline: DocumentDiffFieldValue[];
  comparison: DocumentDiffFieldValue[];
  pendingReasons: string[];
}

export interface DocumentDiffSummary {
  added: number;
  missing: number;
  changed: number;
  unchanged: number;
  needsReview: number;
}

export interface DocumentDiffReport {
  rows: DocumentDiffRow[];
  summary: DocumentDiffSummary;
}

function canonicalValue(value: unknown): unknown {
  if (value === null) {
    return ["null"];
  }
  if (value === undefined) {
    return ["undefined"];
  }
  if (typeof value === "string") {
    return ["string", value];
  }
  if (typeof value === "boolean") {
    return ["boolean", value];
  }
  if (typeof value === "number") {
    return [
      "number",
      Object.is(value, -0) ? "-0" : String(value),
    ];
  }
  if (typeof value === "bigint") {
    return ["bigint", value.toString()];
  }
  if (Array.isArray(value)) {
    return ["array", value.map(canonicalValue)];
  }
  if (typeof value === "object") {
    return [
      "object",
      Object.entries(value)
        .sort(([left], [right]) => {
          if (left < right) {
            return -1;
          }
          if (left > right) {
            return 1;
          }
          return 0;
        })
        .map(([key, entryValue]) => [
          key,
          canonicalValue(entryValue),
        ]),
    ];
  }
  return ["unsupported", typeof value];
}

function normalizedValueKey(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function firstSourceRef(sourceRefs: unknown): string | null {
  if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
    return null;
  }
  const first = sourceRefs[0];
  if (
    !first ||
    typeof first !== "object" ||
    !("sourceRef" in first) ||
    typeof first.sourceRef !== "string"
  ) {
    return null;
  }
  return first.sourceRef;
}

function fieldValue(field: DocumentDiffFieldInput): DocumentDiffFieldValue {
  const latestReview =
    field.reviews[field.reviews.length - 1] ?? null;
  const effectiveStatus = deriveEffectiveFieldStatus({
    fieldClassification: field.fieldClassification,
    initialStatus: field.initialStatus,
    latestReviewStatus: latestReview?.statusAfterReview,
  });
  const customerValue =
    latestReview?.action === "CORRECT"
      ? {
          label: "客户修正值",
          value:
            latestReview.correctedNormalizedValue ??
            latestReview.correctedRawValue,
          note: latestReview.note,
        }
      : latestReview?.action === "CONFIRM"
        ? {
            label: "客户确认值",
            value:
              latestReview.correctedNormalizedValue ??
              latestReview.correctedRawValue ??
              field.originalNormalizedValue ??
              field.originalRawValue,
            note: latestReview.note,
          }
        : latestReview?.action === "REJECT"
          ? {
              label: "客户标记不准确",
              value: null,
              note: latestReview.note,
            }
          : null;

  return {
    id: field.id,
    value:
      field.originalNormalizedValue ?? field.originalRawValue,
    valueType: field.valueType,
    unit: field.unit,
    pageNumber: field.pageNumber,
    sourceText: field.sourceText,
    sourceRef: firstSourceRef(field.sourceRefs),
    fieldClassification: field.fieldClassification,
    professionalReviewRequired:
      field.fieldClassification === "PROFESSIONAL" ||
      field.requiresProfessionalReview,
    effectiveStatus,
    customerValue,
  };
}

function compareStatus(input: {
  baseline: DocumentDiffFieldValue[];
  comparison: DocumentDiffFieldValue[];
  extractionIncomplete: boolean;
}): {
  status: DocumentDiffStatus;
  pendingReasons: string[];
} {
  const pendingReasons: string[] = [];
  if (input.extractionIncomplete) {
    pendingReasons.push("至少一侧识别结果不完整");
  }
  if (input.baseline.length > 1 || input.comparison.length > 1) {
    pendingReasons.push("同一侧存在重复字段");
  }
  if (
    input.baseline.length === 1 &&
    input.comparison.length === 1
  ) {
    const baseline = input.baseline[0]!;
    const comparison = input.comparison[0]!;
    if (baseline.valueType !== comparison.valueType) {
      pendingReasons.push("两侧字段类型不一致");
    }
    const baselineUnit = baseline.unit?.trim() ?? "";
    const comparisonUnit = comparison.unit?.trim() ?? "";
    if (Boolean(baselineUnit) !== Boolean(comparisonUnit)) {
      pendingReasons.push("至少一侧缺少单位");
    } else if (
      baselineUnit &&
      comparisonUnit &&
      baselineUnit.toLocaleLowerCase() !==
        comparisonUnit.toLocaleLowerCase()
    ) {
      pendingReasons.push("两侧单位不同，未自动换算");
    }
  }
  for (const field of [...input.baseline, ...input.comparison]) {
    if (!field.sourceText || !field.sourceRef) {
      pendingReasons.push("字段缺少可核对的原文摘录或 sourceRef");
      break;
    }
  }
  if (pendingReasons.length > 0) {
    return { status: "NEEDS_REVIEW", pendingReasons };
  }
  if (input.baseline.length === 0) {
    return { status: "ADDED", pendingReasons };
  }
  if (input.comparison.length === 0) {
    return { status: "MISSING", pendingReasons };
  }
  const baselineValue = normalizedValueKey(input.baseline[0]!.value);
  const comparisonValue = normalizedValueKey(
    input.comparison[0]!.value,
  );
  return {
    status:
      baselineValue === comparisonValue ? "UNCHANGED" : "CHANGED",
    pendingReasons,
  };
}

export function compareDocumentExtractions(input: {
  baselineFields: DocumentDiffFieldInput[];
  comparisonFields: DocumentDiffFieldInput[];
  baselineIncomplete: boolean;
  comparisonIncomplete: boolean;
}): DocumentDiffReport {
  const groups = new Map<
    string,
    {
      baseline: DocumentDiffFieldInput[];
      comparison: DocumentDiffFieldInput[];
    }
  >();
  const groupFor = (fieldKey: string) => {
    const existing = groups.get(fieldKey);
    if (existing) {
      return existing;
    }
    const created: {
      baseline: DocumentDiffFieldInput[];
      comparison: DocumentDiffFieldInput[];
    } = { baseline: [], comparison: [] };
    groups.set(fieldKey, created);
    return created;
  };
  for (const field of input.baselineFields) {
    groupFor(field.fieldKey).baseline.push(field);
  }
  for (const field of input.comparisonFields) {
    groupFor(field.fieldKey).comparison.push(field);
  }

  const rows = [...groups.entries()]
    .map(([fieldKey, group]): DocumentDiffRow => {
      const baseline = group.baseline.map(fieldValue);
      const comparison = group.comparison.map(fieldValue);
      const label =
        group.baseline[0]?.fieldLabel ??
        group.comparison[0]?.fieldLabel ??
        fieldKey;
      const result = compareStatus({
        baseline,
        comparison,
        extractionIncomplete:
          input.baselineIncomplete || input.comparisonIncomplete,
      });
      return {
        fieldKey,
        fieldLabel: label,
        status: result.status,
        baseline,
        comparison,
        pendingReasons: result.pendingReasons,
      };
    })
    .sort((left, right) =>
      left.fieldLabel.localeCompare(right.fieldLabel, "zh-CN"),
    );

  return {
    rows,
    summary: {
      added: rows.filter((row) => row.status === "ADDED").length,
      missing: rows.filter((row) => row.status === "MISSING").length,
      changed: rows.filter((row) => row.status === "CHANGED").length,
      unchanged: rows.filter(
        (row) => row.status === "UNCHANGED",
      ).length,
      needsReview: rows.filter(
        (row) => row.status === "NEEDS_REVIEW",
      ).length,
    },
  };
}
