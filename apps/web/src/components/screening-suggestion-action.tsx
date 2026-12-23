"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type FeedbackKind = "info" | "success" | "error";

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

export function ScreeningSuggestionAction({
  projectId,
  handoffId,
  attendanceId,
  suggestionId,
  label,
}: {
  projectId: string;
  handoffId: string;
  attendanceId: string;
  suggestionId: string;
  label: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [added, setAdded] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("info");
  const [message, setMessage] = useState<string | null>(null);

  async function addSuggestion() {
    if (pending || added) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-attendance/${encodeURIComponent(attendanceId)}/checklist-items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            attendanceId,
            label,
          }),
        },
      );
      const body = (await response
        .json()
        .catch(() => null)) as ErrorBody | null;
      if (response.ok) {
        setAdded(true);
        setKind("success");
        setMessage(
          "已加入待补清单（初始状态：待补），不会自动算作已收件、已测量或已通过审核。",
        );
        router.refresh();
        return;
      }
      if (
        response.status === 409 &&
        body?.error?.code === "SURVEY_CHECKLIST_ITEM_EXISTS"
      ) {
        setAdded(true);
        setKind("info");
        setMessage("该建议已在待补清单中，未重复创建。");
        router.refresh();
        return;
      }
      setKind("error");
      setMessage(
        body?.error?.message ?? "加入首次勘察清单失败，请稍后重试。",
      );
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "加入首次勘察清单失败，请稍后重试。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="min-w-0">
      <button
        className="admin-button-secondary whitespace-nowrap"
        data-screening-suggestion-add={suggestionId}
        disabled={pending || added}
        onClick={() => void addSuggestion()}
        type="button"
      >
        {added
          ? "已在清单中"
          : pending
            ? "正在加入…"
            : "加入待补清单"}
      </button>
      {message ? (
        <p
          aria-live="polite"
          className={
            kind === "error"
              ? "mt-1 text-xs leading-5 text-rose-800"
              : kind === "success"
                ? "mt-1 text-xs leading-5 text-emerald-800"
                : "mt-1 text-xs leading-5 text-slate-600"
          }
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
