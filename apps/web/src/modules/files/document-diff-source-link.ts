function nonEmpty(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

export const documentDiffViewValues = [
  "FOCUS",
  "ALL",
  "ADDED",
  "MISSING",
  "CHANGED",
  "UNCHANGED",
  "NEEDS_REVIEW",
] as const;

export type DocumentDiffView = (typeof documentDiffViewValues)[number];

export const documentDiffReviewFilterValues = [
  "ALL",
  "UNREVIEWED",
  "FOLLOW_UP_REQUIRED",
  "REVIEWED",
] as const;

export type DocumentDiffReviewFilter =
  (typeof documentDiffReviewFilterValues)[number];

export function parseDocumentDiffView(
  value: string | null | undefined,
): DocumentDiffView {
  const normalized = value?.trim().toUpperCase();
  return documentDiffViewValues.includes(
    normalized as DocumentDiffView,
  )
    ? (normalized as DocumentDiffView)
    : "FOCUS";
}

export function parseDocumentDiffReviewFilter(
  value: string | null | undefined,
): DocumentDiffReviewFilter {
  const normalized = value?.trim().toUpperCase();
  return documentDiffReviewFilterValues.includes(
    normalized as DocumentDiffReviewFilter,
  )
    ? (normalized as DocumentDiffReviewFilter)
    : "ALL";
}

export function normalizeDocumentDiffQuery(
  value: string | null | undefined,
): string {
  return (value ?? "").trim().slice(0, 120);
}

export function documentDiffFieldAnchorId(fieldId: string): string {
  return `extraction-field-${encodeURIComponent(fieldId)}`;
}

export function documentDiffFieldSourceLabel(
  href: string | null,
): "查看来源" | "来源不可用" {
  return href ? "查看来源" : "来源不可用";
}

export function documentDiffFieldSourceHref(input: {
  projectId: string | null | undefined;
  fileId: string | null | undefined;
  fileVersionId: string | null | undefined;
  extractionId: string | null | undefined;
  fieldId: string | null | undefined;
  returnBaselineExtractionId?: string | null;
  returnComparisonExtractionId?: string | null;
  returnView?: string | null;
  returnQuery?: string | null;
  returnReviewFilter?: string | null;
  returnFieldKey?: string | null;
}): string | null {
  const projectId = nonEmpty(input.projectId);
  const fileId = nonEmpty(input.fileId);
  const fileVersionId = nonEmpty(input.fileVersionId);
  const extractionId = nonEmpty(input.extractionId);
  const fieldId = nonEmpty(input.fieldId);
  if (!projectId || !fileId || !fileVersionId || !extractionId || !fieldId) {
    return null;
  }
  const returnBaselineExtractionId = nonEmpty(
    input.returnBaselineExtractionId,
  );
  const returnComparisonExtractionId = nonEmpty(
    input.returnComparisonExtractionId,
  );
  const returnFieldKey = nonEmpty(input.returnFieldKey);
  const returnQuery = normalizeDocumentDiffQuery(input.returnQuery);
  const searchParams = new URLSearchParams({ field: fieldId });
  if (
    returnBaselineExtractionId &&
    returnComparisonExtractionId &&
    returnFieldKey
  ) {
    searchParams.set("returnBaseline", returnBaselineExtractionId);
    searchParams.set("returnComparison", returnComparisonExtractionId);
    searchParams.set(
      "returnView",
      parseDocumentDiffView(input.returnView),
    );
    if (returnQuery) {
      searchParams.set("returnQuery", returnQuery);
    }
    searchParams.set(
      "returnReview",
      parseDocumentDiffReviewFilter(
        input.returnReviewFilter,
      ),
    );
    searchParams.set("returnField", returnFieldKey);
  }
  return (
    `/projects/${encodeURIComponent(projectId)}` +
    `/files/${encodeURIComponent(fileId)}` +
    `/versions/${encodeURIComponent(fileVersionId)}` +
    `/extractions/${encodeURIComponent(extractionId)}` +
    `?${searchParams.toString()}` +
    `#${documentDiffFieldAnchorId(fieldId)}`
  );
}

export function buildDocumentDiffReturnHref(input: {
  projectId: string | null | undefined;
  baselineExtractionId: string | null | undefined;
  comparisonExtractionId: string | null | undefined;
  view: string | null | undefined;
  query: string | null | undefined;
  reviewFilter?: string | null;
  fieldKey: string | null | undefined;
}): string | null {
  const projectId = nonEmpty(input.projectId);
  const baselineExtractionId = nonEmpty(input.baselineExtractionId);
  const comparisonExtractionId = nonEmpty(input.comparisonExtractionId);
  const fieldKey = nonEmpty(input.fieldKey);
  if (
    !projectId ||
    !baselineExtractionId ||
    !comparisonExtractionId ||
    !fieldKey
  ) {
    return null;
  }
  const query = normalizeDocumentDiffQuery(input.query);
  const searchParams = new URLSearchParams({
    baseline: baselineExtractionId,
    comparison: comparisonExtractionId,
    view: parseDocumentDiffView(input.view),
    review: parseDocumentDiffReviewFilter(
      input.reviewFilter,
    ),
    field: fieldKey,
  });
  if (query) {
    searchParams.set("q", query);
  }
  return (
    `/projects/${encodeURIComponent(projectId)}/files/diff` +
    `?${searchParams.toString()}`
  );
}
