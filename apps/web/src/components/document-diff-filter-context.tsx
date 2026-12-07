"use client";

import { createContext, useContext, type ReactNode } from "react";

import type { DocumentDiffView } from "@/modules/files/document-diff-source-link";

interface DocumentDiffFilterState {
  view: DocumentDiffView;
  query: string;
}

const DocumentDiffFilterContext =
  createContext<DocumentDiffFilterState>({
    view: "FOCUS",
    query: "",
  });

export function DocumentDiffFilterProvider({
  view,
  query,
  children,
}: DocumentDiffFilterState & {
  children: ReactNode;
}) {
  return (
    <DocumentDiffFilterContext.Provider value={{ view, query }}>
      {children}
    </DocumentDiffFilterContext.Provider>
  );
}

export function useDocumentDiffFilterState(): DocumentDiffFilterState {
  return useContext(DocumentDiffFilterContext);
}
