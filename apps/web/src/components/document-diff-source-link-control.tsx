"use client";

import Link from "next/link";

import {
  documentDiffFieldSourceHref,
  documentDiffFieldSourceLabel,
} from "@/modules/files/document-diff-source-link";

import { useDocumentDiffFilterState } from "./document-diff-filter-context";

export function DocumentDiffSourceLink({
  projectId,
  fileId,
  fileVersionId,
  extractionId,
  fieldId,
  side,
  baselineExtractionId,
  comparisonExtractionId,
  returnFieldKey,
}: {
  projectId: string;
  fileId: string;
  fileVersionId: string;
  extractionId: string;
  fieldId: string;
  side: "baseline" | "comparison";
  baselineExtractionId: string;
  comparisonExtractionId: string;
  returnFieldKey: string;
}) {
  const { view, query, reviewFilter } =
    useDocumentDiffFilterState();
  const sourceHref = documentDiffFieldSourceHref({
    projectId,
    fileId,
    fileVersionId,
    extractionId,
    fieldId,
    returnBaselineExtractionId: baselineExtractionId,
    returnComparisonExtractionId: comparisonExtractionId,
    returnView: view,
    returnQuery: query,
    returnReviewFilter: reviewFilter,
    returnFieldKey,
  });
  return sourceHref ? (
    <Link
      className="inline-flex rounded-md border border-cyan-700 px-2 py-1 font-medium text-cyan-800 hover:bg-cyan-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700"
      data-diff-source-field={fieldId}
      data-diff-source-side={side}
      href={sourceHref}
    >
      {documentDiffFieldSourceLabel(sourceHref)}
    </Link>
  ) : (
    <span
      className="text-slate-500"
      data-diff-source-side={side}
      data-diff-source-unavailable="true"
    >
      {documentDiffFieldSourceLabel(sourceHref)}
    </span>
  );
}
