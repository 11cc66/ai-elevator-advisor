import { describe, expect, it } from "vitest";

import {
  buildDocumentDiffReturnHref,
  documentDiffFieldAnchorId,
  documentDiffFieldSourceHref,
  documentDiffFieldSourceLabel,
  normalizeDocumentDiffQuery,
  parseDocumentDiffReviewFilter,
  parseDocumentDiffView,
} from "@/modules/files/document-diff-source-link";

const source = {
  projectId: "project-1",
  fileId: "file-1",
  fileVersionId: "version-1",
  extractionId: "extraction-1",
  fieldId: "field-1",
};

describe("document diff field source link", () => {
  it("targets the exact file version, extraction version and field", () => {
    expect(documentDiffFieldSourceHref(source)).toBe(
      "/projects/project-1/files/file-1/versions/version-1" +
        "/extractions/extraction-1?field=field-1" +
        "#extraction-field-field-1",
    );
    expect(documentDiffFieldAnchorId("field-1")).toBe(
      "extraction-field-field-1",
    );
    expect(
      documentDiffFieldSourceLabel(
        documentDiffFieldSourceHref(source),
      ),
    ).toBe("查看来源");
  });

  it.each([
    "projectId",
    "fileId",
    "fileVersionId",
    "extractionId",
    "fieldId",
  ] as const)("returns unavailable when %s is missing", (key) => {
    expect(
      documentDiffFieldSourceHref({
        ...source,
        [key]: null,
      }),
    ).toBeNull();
    expect(documentDiffFieldSourceLabel(null)).toBe("来源不可用");
  });

  it("rejects whitespace-only identifiers", () => {
    expect(
      documentDiffFieldSourceHref({
        ...source,
        fieldId: "   ",
      }),
    ).toBeNull();
  });

  it("carries structured return context with the source link", () => {
    const href = documentDiffFieldSourceHref({
      ...source,
      returnBaselineExtractionId: "baseline-1",
      returnComparisonExtractionId: "comparison-1",
      returnView: "CHANGED",
      returnQuery: "  budget  ",
      returnFieldKey: "budgetMax",
    });
    expect(href).toBe(
      "/projects/project-1/files/file-1/versions/version-1" +
        "/extractions/extraction-1?field=field-1" +
        "&returnBaseline=baseline-1" +
        "&returnComparison=comparison-1" +
        "&returnView=CHANGED" +
        "&returnQuery=budget" +
        "&returnReview=ALL" +
        "&returnField=budgetMax" +
        "#extraction-field-field-1",
    );
  });

  it("builds an internal structured return route", () => {
    expect(
      buildDocumentDiffReturnHref({
        projectId: "project-1",
        baselineExtractionId: "baseline-1",
        comparisonExtractionId: "comparison-1",
        view: "NEEDS_REVIEW",
        reviewFilter: "FOLLOW_UP_REQUIRED",
        query: "预算上限",
        fieldKey: "budgetMax",
      }),
    ).toBe(
      "/projects/project-1/files/diff" +
        "?baseline=baseline-1" +
        "&comparison=comparison-1" +
        "&view=NEEDS_REVIEW" +
        "&review=FOLLOW_UP_REQUIRED" +
        "&field=budgetMax" +
        "&q=%E9%A2%84%E7%AE%97%E4%B8%8A%E9%99%90",
    );
    expect(
      buildDocumentDiffReturnHref({
        projectId: "project-1",
        baselineExtractionId: "baseline-1",
        comparisonExtractionId: "comparison-1",
        view: "CHANGED",
        query: "",
        fieldKey: null,
      }),
    ).toBeNull();
  });

  it("normalizes view and query values", () => {
    expect(parseDocumentDiffView("changed")).toBe("CHANGED");
    expect(parseDocumentDiffView("unexpected")).toBe("FOCUS");
    expect(parseDocumentDiffReviewFilter("reviewed")).toBe(
      "REVIEWED",
    );
    expect(parseDocumentDiffReviewFilter("unexpected")).toBe("ALL");
    expect(normalizeDocumentDiffQuery("  budget  ")).toBe("budget");
    expect(normalizeDocumentDiffQuery("x".repeat(140))).toHaveLength(120);
  });
});
