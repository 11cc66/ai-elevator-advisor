"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";

export function SurveyFieldReviewForm({
  projectId,
  reportId,
  reportVersion,
}: {
  projectId: string;
  reportId: string;
  reportVersion: number;
}) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<"CONFIRMED" | "RETURNED" | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function decide(decision: "CONFIRMED" | "RETURNED") {
    if (pending) {
      return;
    }
    const trimmed = comment.trim();
    if (decision === "RETURNED" && !trimmed) {
      setKind("error");
      setMessage("退回时请填写审核意见。");
      return;
    }
    setPending(decision);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/survey-field-reviews/${encodeURIComponent(reportId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            reportId,
            expectedReportVersion: reportVersion,
            decision,
            ...(trimmed ? { comment: trimmed } : {}),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? decision === "CONFIRMED"
            ? "现场记录已通过审核。"
            : "已退回，等待勘察人员补充后重新提交。"
          : body?.error?.message ?? "审核失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "审核失败，请稍后重试。");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4" data-survey-field-review-form>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">审核意见</span>
        <textarea
          className="admin-input mt-1 min-h-16"
          disabled={pending !== null}
          maxLength={2000}
          onChange={(event) => setComment(event.target.value)}
          placeholder="通过时可选填；退回时必填。"
          value={comment}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          className="admin-button min-h-11"
          disabled={pending !== null}
          onClick={() => void decide("CONFIRMED")}
          type="button"
        >
          {pending === "CONFIRMED" ? "正在通过…" : "通过"}
        </button>
        <button
          className="admin-button-secondary min-h-11"
          disabled={pending !== null}
          onClick={() => void decide("RETURNED")}
          type="button"
        >
          {pending === "RETURNED" ? "正在退回…" : "退回补充"}
        </button>
      </div>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
