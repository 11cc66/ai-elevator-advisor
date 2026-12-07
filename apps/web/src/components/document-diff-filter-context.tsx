"use client";

import { createContext, useContext, type ReactNode } from "react";

import type {
  DocumentDiffReviewFilter,
  DocumentDiffView,
} from "@/modules/files/document-diff-source-link";

interface DocumentDiffFilterState {
  view: DocumentDiffView;
  query: string;
  reviewFilter: DocumentDiffReviewFilter;
}

const DocumentDiffFilterContext =
  createContext<DocumentDiffFilterState>({
    view: "FOCUS",
    query: "",
    reviewFilter: "ALL",
  });

export function DocumentDiffFilterProvider({
  view,
  query,
  reviewFilter,
  children,
}: DocumentDiffFilterState & {
  children: ReactNode;
}) {
  return (
    <DocumentDiffFilterContext.Provider
      value={{ view, query, reviewFilter }}
    >
      {children}
    </DocumentDiffFilterContext.Provider>
  );
}

export function useDocumentDiffFilterState(): DocumentDiffFilterState {
  return useContext(DocumentDiffFilterContext);
}
