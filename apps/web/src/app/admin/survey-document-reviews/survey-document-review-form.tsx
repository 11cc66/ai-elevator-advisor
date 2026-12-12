"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import type { PendingSurveyDocumentReview } from "@/modules/mvp/sales-command-claim";

export function SurveyDocumentReviewForm({
  review,
}: {
  review: PendingSurveyDocumentReview;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"CONFIRMED" | "RETURNED" | null>(
    null,
  );
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(
    decision: "CONFIRMED" | "RETURNED",
    publicRequirement: string,
  ) {
    if (pending) {
      return;
    }
    const normalized = publicRequirement.trim();
    if (decision === "RETURNED" && !normalized) {
      setKind("error");
      setMessage("退回时必须填写客户可见的补充要求。");
      return;
    }
    setPending(decision);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/survey-document-reviews/${encodeURIComponent(review.submissionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: review.projectId,
            submissionId: review.submissionId,
            decision,
            publicRequirement:
              decision === "RETURNED" ? normalized : undefined,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "资料审核未生效，请刷新待审核列表。",
        );
        return;
      }
      setKind("success");
      setMessage(
        decision === "CONFIRMED"
          ? "已确认资料齐全。"
          : "已退回销售补充资料。",
      );
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "资料审核请求失败。",
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <form
      className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
      onSubmit={(event) => event.preventDefault()}
    >
      <label>
        <span className="text-sm font-medium text-slate-800">
          客户可见的补充要求（退回时必填）
        </span>
        <textarea
          className="admin-input mt-2 min-h-24"
          disabled={Boolean(pending)}
          maxLength={4_000}
          name="publicRequirement"
          placeholder="例如：请补充有效的井道尺寸图和电源容量资料。"
        />
      </label>
      <div className="mt-3 flex flex-wrap gap-3">
        <button
          className="admin-button"
          disabled={Boolean(pending)}
          onClick={(event) => {
            const form = event.currentTarget.form;
            void submit(
              "CONFIRMED",
              String(
                new FormData(form ?? undefined).get("publicRequirement") ??
                  "",
              ),
            );
          }}
          type="button"
        >
          {pending === "CONFIRMED" ? "正在确认…" : "确认资料齐全"}
        </button>
        <button
          className="admin-button-secondary"
          disabled={Boolean(pending)}
          onClick={(event) => {
            const form = event.currentTarget.form;
            void submit(
              "RETURNED",
              String(
                new FormData(form ?? undefined).get("publicRequirement") ??
                  "",
              ),
            );
          }}
          type="button"
        >
          {pending === "RETURNED" ? "正在退回…" : "填写要求并退回"}
        </button>
      </div>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}
