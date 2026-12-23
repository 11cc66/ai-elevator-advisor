"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import { StatusBadge } from "@/components/status-badge";
import type {
  SurveyChecklistItemRecord,
  SurveyDocumentSubmissionRecord,
} from "@/modules/mvp/sales-command-claim";
import { getSurveyDocumentReviewStatusPresentation } from "@/modules/mvp/survey-document-review-presentation";

export function SurveyDocumentReviewManager({
  projectId,
  handoffId,
  attendanceId,
  items,
  submissions,
}: {
  projectId: string;
  handoffId: string;
  attendanceId: string;
  items: SurveyChecklistItemRecord[];
  submissions: SurveyDocumentSubmissionRecord[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);
  const latest = submissions[0] ?? null;
  const pendingItemCount = items.filter(
    (item) => item.status === "PENDING",
  ).length;
  const blockedReason =
    pendingItemCount > 0
      ? `仍有 ${pendingItemCount} 项待补资料未登记收到。`
      : latest?.status === "PENDING_REVIEW"
        ? "当前送审版本正在等待审核。"
        : latest?.status === "COMPLETE"
          ? "当前到场记录的资料已经确认齐全。"
          : null;

  async function submit() {
    if (pending || blockedReason) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-attendance/${encodeURIComponent(attendanceId)}/document-review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, handoffId, attendanceId }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        setKind("error");
        setMessage(body?.error?.message ?? "资料送审失败。");
        return;
      }
      setKind("success");
      setMessage("资料已提交完整性审核。");
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "资料送审请求失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-cyan-950">资料完整性审核</p>
          <p className="mt-1 text-xs leading-5 text-cyan-900">
            仅确认到场资料是否齐全，不形成工程结论或报价审核。
          </p>
        </div>
        {latest ? (
          <StatusBadge
            label={
              getSurveyDocumentReviewStatusPresentation(latest.status).label
            }
            tone={
              getSurveyDocumentReviewStatusPresentation(latest.status).tone
            }
          />
        ) : (
          <StatusBadge label="尚未送审" tone="neutral" />
        )}
      </div>
      {latest ? (
        <div className="mt-3 rounded-lg bg-white p-3 text-sm">
          <p>
            送审版本 v{latest.version} ·{" "}
            {latest.submittedAt.toLocaleString("zh-CN")}
          </p>
          {latest.review?.decision === "RETURNED" && latest.review.publicRequirement ? (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-amber-950">
              补充要求：{latest.review.publicRequirement}
            </p>
          ) : null}
          {latest.review?.decision === "CONFIRMED" ? (
            <p className="mt-2 text-emerald-800">
              审核确认：{latest.review.reviewedAt.toLocaleString("zh-CN")}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          className="admin-button"
          disabled={pending || Boolean(blockedReason)}
          onClick={() => void submit()}
          type="button"
        >
          {pending ? "正在送审…" : "提交资料完整性审核"}
        </button>
        {blockedReason ? (
          <span className="text-xs text-slate-600">{blockedReason}</span>
        ) : null}
      </div>
      <FormFeedback kind={kind} message={message} />
      {submissions.length > 1 ? (
        <details className="mt-3 text-xs text-slate-600">
          <summary className="cursor-pointer font-medium">
            历史送审（{submissions.length}）
          </summary>
          <ul className="mt-2 space-y-2">
            {submissions.map((submission) => (
              <li
                className="rounded-md bg-white px-3 py-2"
                key={submission.submissionId}
              >
                v{submission.version} ·{" "}
                {
                  getSurveyDocumentReviewStatusPresentation(
                    submission.status,
                  ).label
                }{" "}
                · {submission.submittedAt.toLocaleString("zh-CN")}
                {submission.review?.publicRequirement ? (
                  <span className="mt-1 block text-amber-900">
                    补充要求：{submission.review.publicRequirement}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
