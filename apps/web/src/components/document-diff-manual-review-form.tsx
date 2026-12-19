"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import type { DocumentDiffManualReviewStatus } from "@elevator/contracts";

import type { DocumentDiffManualReviewView } from "@/modules/files/document-diff-manual-review-service";

import { useDocumentDiffFilterState } from "./document-diff-filter-context";

const statusLabels: Record<
  DocumentDiffManualReviewStatus,
  string
> = {
  REVIEWED: "已核对",
  FOLLOW_UP_REQUIRED: "需继续核对",
};

export function DocumentDiffManualReviewForm({
  projectId,
  baselineExtractionId,
  comparisonExtractionId,
  fieldKey,
  historyHref,
  canReview,
  review,
}: {
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  fieldKey: string;
  historyHref: string;
  canReview: boolean;
  review?: DocumentDiffManualReviewView;
}) {
  const router = useRouter();
  const { view, query, reviewFilter } =
    useDocumentDiffFilterState();
  const historyUrl = new URL(historyHref, "http://local");
  historyUrl.searchParams.set("returnView", view);
  historyUrl.searchParams.set("returnReview", reviewFilter);
  if (query) {
    historyUrl.searchParams.set("returnQuery", query);
  }
  const [reviewStatus, setReviewStatus] =
    useState<DocumentDiffManualReviewStatus>(
      review?.reviewStatus ?? "REVIEWED",
    );
  const [note, setNote] = useState(review?.note ?? "");
  const [displayedReview, setDisplayedReview] =
    useState<DocumentDiffManualReviewView | undefined>(review);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [refreshing, startTransition] = useTransition();

  async function saveReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/files/diff/reviews`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            baselineExtractionId,
            comparisonExtractionId,
            fieldKey,
            reviewStatus,
            note,
            expectedRevision: review?.revision ?? 0,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            error?: {
              message?: string;
            };
            review?: DocumentDiffManualReviewView;
          }
        | null;
      if (!response.ok) {
        setMessage(
          body?.error?.message ??
            "人工核对记录保存失败，请稍后重试。",
        );
        return;
      }
      if (body?.review) {
        setDisplayedReview(body.review);
        setReviewStatus(body.review.reviewStatus);
        setNote(body.review.note ?? "");
      }
      setMessage("人工核对记录已保存。");
      startTransition(() => {
        router.refresh();
      });
    } catch {
      setMessage("人工核对记录保存失败，请检查网络后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="mt-3 rounded-lg border border-cyan-200 bg-cyan-50 p-3"
      data-diff-manual-review={fieldKey}
      data-diff-manual-review-revision={displayedReview?.revision ?? 0}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-cyan-950">
            人工核对记录
          </h3>
          {displayedReview ? (
            <div
              className="mt-1 text-xs leading-5 text-cyan-900"
              data-diff-manual-review-status={
                displayedReview.reviewStatus
              }
            >
              <p>
                <strong>{statusLabels[displayedReview.reviewStatus]}</strong>
                {" · "}
                {displayedReview.actorName}
                {" · "}
                {new Date(displayedReview.createdAt).toLocaleString("zh-CN")}
                {" · 修订 "}
                {displayedReview.revision}
              </p>
              {displayedReview.note ? (
                <p
                  className="mt-1 whitespace-pre-wrap"
                  data-diff-manual-review-note="true"
                >
                  {displayedReview.note}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="mt-1 text-xs text-cyan-900">
              尚未人工核对。
            </p>
          )}
        </div>
        <div className="report-no-print flex flex-wrap items-center gap-2">
          <Link
            className="rounded-full border border-cyan-700 bg-white px-2 py-1 text-[11px] font-medium text-cyan-900"
            data-diff-review-history-link="true"
            href={`${historyUrl.pathname}?${historyUrl.searchParams.toString()}`}
          >
            查看核对历史
          </Link>
          <span className="rounded-full bg-white px-2 py-1 text-[11px] font-medium text-cyan-900">
            仅用于差异报告
          </span>
        </div>
      </div>

      {canReview ? (
        <form
          className="report-no-print mt-3 grid gap-2"
          data-diff-manual-review-form="true"
          onSubmit={saveReview}
        >
          <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
            <label className="text-xs font-medium text-slate-700">
              核对状态
              <select
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
                disabled={saving || refreshing}
                onChange={(event) =>
                  setReviewStatus(
                    event.target
                      .value as DocumentDiffManualReviewStatus,
                  )
                }
                value={reviewStatus}
              >
                <option value="REVIEWED">已核对</option>
                <option value="FOLLOW_UP_REQUIRED">
                  需继续核对
                </option>
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              备注
              <textarea
                className="mt-1 min-h-20 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
                disabled={saving || refreshing}
                maxLength={4_000}
                onChange={(event) => setNote(event.target.value)}
                placeholder="可记录仍需核对的字段、原文差异或后续动作。"
                value={note}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              className="rounded-lg bg-cyan-800 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-400"
              disabled={saving || refreshing}
              type="submit"
            >
              {saving || refreshing ? "保存中…" : "保存人工核对"}
            </button>
            {message ? (
              <p className="text-xs text-slate-700" role="status">
                {message}
              </p>
            ) : null}
          </div>
        </form>
      ) : (
        <p className="report-no-print mt-2 text-xs text-slate-600">
          当前账号没有项目级资料确认权限，只能查看已有核对记录。
        </p>
      )}
    </section>
  );
}
