"use client";

import { useEffect, useState, type ReactNode } from "react";

import type { DocumentDiffStatus } from "@/modules/files/document-diff";
import {
  normalizeDocumentDiffQuery,
  type DocumentDiffReviewFilter,
  type DocumentDiffView,
} from "@/modules/files/document-diff-source-link";

import { DocumentDiffFilterProvider } from "./document-diff-filter-context";

type Filter = DocumentDiffView;

export function DocumentDiffFilters({
  rows,
  statuses,
  initialView = "FOCUS",
  initialQuery = "",
  initialReviewFilter = "ALL",
  targetFieldKey,
}: {
  rows: {
    fieldKey: string;
    fieldLabel: string;
    status: DocumentDiffStatus;
    reviewStatus: "REVIEWED" | "FOLLOW_UP_REQUIRED" | null;
    content: ReactNode;
  }[];
  statuses: { id: DocumentDiffStatus; label: string; count: number }[];
  initialView?: Filter;
  initialQuery?: string;
  initialReviewFilter?: DocumentDiffReviewFilter;
  targetFieldKey?: string;
}) {
  const [filter, setFilter] = useState<Filter>(initialView);
  const [query, setQuery] = useState(initialQuery);
  const [reviewFilter, setReviewFilter] =
    useState<DocumentDiffReviewFilter>(initialReviewFilter);
  const normalizedQuery = normalizeDocumentDiffQuery(query);
  const search = normalizedQuery.toLowerCase();
  const matches = rows.map(
    ({ status, reviewStatus, fieldLabel, fieldKey }) => {
      const matchesStatus =
        filter === "ALL" ||
        (filter === "FOCUS"
          ? status !== "UNCHANGED"
          : status === filter);
      const matchesReview =
        reviewFilter === "ALL" ||
        (reviewFilter === "UNREVIEWED"
          ? reviewStatus === null
          : reviewStatus === reviewFilter);
      return (
        matchesStatus &&
        matchesReview &&
        (fieldLabel.toLowerCase().includes(search) ||
          fieldKey.toLowerCase().includes(search))
      );
    },
  );
  const visibleCount = matches.filter(Boolean).length;
  const unchangedCount = statuses.find(({ id }) => id === "UNCHANGED")?.count ?? 0;
  const filters: { id: Filter; label: string; count: number }[] = [
    { id: "FOCUS", label: "重点核对", count: rows.length - unchangedCount },
    { id: "ALL", label: "全部", count: rows.length },
    ...statuses,
  ];
  const reviewFilters: {
    id: DocumentDiffReviewFilter;
    label: string;
    count: number;
  }[] = [
    { id: "ALL", label: "全部", count: rows.length },
    {
      id: "UNREVIEWED",
      label: "未核对",
      count: rows.filter((row) => row.reviewStatus === null).length,
    },
    {
      id: "FOLLOW_UP_REQUIRED",
      label: "需继续核对",
      count: rows.filter(
        (row) => row.reviewStatus === "FOLLOW_UP_REQUIRED",
      ).length,
    },
    {
      id: "REVIEWED",
      label: "已核对",
      count: rows.filter(
        (row) => row.reviewStatus === "REVIEWED",
      ).length,
    },
  ];

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("view", filter);
    if (normalizedQuery) {
      params.set("q", normalizedQuery);
    } else {
      params.delete("q");
    }
    if (reviewFilter !== "ALL") {
      params.set("review", reviewFilter);
    } else {
      params.delete("review");
    }
    const nextUrl =
      `${window.location.pathname}?${params.toString()}` +
      window.location.hash;
    const currentUrl =
      `${window.location.pathname}${window.location.search}` +
      window.location.hash;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(
        window.history.state,
        "",
        nextUrl,
      );
    }
  }, [filter, normalizedQuery, reviewFilter]);

  useEffect(() => {
    if (!targetFieldKey) {
      return;
    }
    const row = document.getElementById(
      `document-diff-row-${encodeURIComponent(targetFieldKey)}`,
    );
    row?.scrollIntoView({ block: "center" });
  }, [filter, query, reviewFilter, targetFieldKey]);

  return (
    <DocumentDiffFilterProvider
      query={normalizedQuery}
      view={filter}
      reviewFilter={reviewFilter}
    >
      <section className="report-no-print mt-5 space-y-3" aria-label="差异筛选">
        <div className="flex flex-wrap gap-2" role="group" aria-label="按字段状态筛选">
          {filters.map(({ id, label, count }) => (
            <button
              aria-pressed={filter === id}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700 aria-pressed:border-cyan-800 aria-pressed:bg-cyan-50 aria-pressed:text-cyan-950"
              key={id}
              onClick={() => setFilter(id)}
              type="button"
            >
              {label} <span className="tabular-nums">{count}</span>
            </button>
          ))}
        </div>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="按人工核对状态筛选"
        >
          {reviewFilters.map(({ id, label, count }) => (
            <button
              aria-pressed={reviewFilter === id}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-700 aria-pressed:border-cyan-800 aria-pressed:bg-cyan-50 aria-pressed:text-cyan-950"
              key={id}
              onClick={() => setReviewFilter(id)}
              type="button"
            >
              {label} <span className="tabular-nums">{count}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
            搜索字段
            <input
              className="min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal focus-visible:outline-2 focus-visible:outline-cyan-700"
              onChange={(event) => setQuery(event.target.value)}
              type="search"
              value={query}
            />
          </label>
          <p className="text-sm text-slate-600" role="status">
            显示 {visibleCount} / {rows.length} 个字段
          </p>
        </div>
      </section>

      {visibleCount === 0 && (
        <p className="report-no-print mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-700">
          {rows.length === 0
            ? "两份资料暂无可比较的识别字段。"
            : filter === "FOCUS" && !search
              ? "没有新增、缺失、变更或待核对的字段。可切换到「全部」查看明细。"
              : "没有符合当前筛选的字段。"}
        </p>
      )}

      <section className="mt-5 flex flex-col gap-3" aria-label="识别字段差异">
        {rows.map(({ fieldKey, content }, index) => {
          const isReturnTarget = fieldKey === targetFieldKey;
          return (
            <div
              className={`${
                matches[index] ? "" : "hidden print:block"
              } ${
                isReturnTarget
                  ? "scroll-mt-6 rounded-2xl ring-2 ring-cyan-700 ring-offset-2 print:ring-0 print:ring-offset-0"
                  : ""
              }`}
              data-diff-return-target={
                isReturnTarget ? "true" : undefined
              }
              id={`document-diff-row-${encodeURIComponent(fieldKey)}`}
              key={fieldKey}
            >
              {content}
            </div>
          );
        })}
      </section>
    </DocumentDiffFilterProvider>
  );
}
