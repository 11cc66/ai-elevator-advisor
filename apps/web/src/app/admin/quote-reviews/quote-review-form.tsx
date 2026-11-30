"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import type { PendingQuoteReview } from "@/modules/mvp/sales-command-claim";

export function QuoteReviewForm({
  review,
}: {
  review: PendingQuoteReview;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"APPROVED" | "REJECTED" | null>(
    null,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");

  async function submit(decision: "APPROVED" | "REJECTED", reason: string) {
    if (pending) {
      return;
    }
    const normalizedReason = reason.trim();
    if (decision === "REJECTED" && !normalizedReason) {
      setKind("error");
      setMessage("退回报价时必须填写原因。");
      return;
    }
    setPending(decision);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/quote-reviews/${encodeURIComponent(review.versionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: review.projectId,
            versionId: review.versionId,
            decision,
            reason: normalizedReason || undefined,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; replayed?: boolean }
        | null;
      if (!response.ok) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "报价审核未生效。当前页面内容已保留，请刷新待审核列表。",
        );
        return;
      }
      setKind("success");
      setMessage(
        decision === "APPROVED"
          ? "报价版本已通过内部审核。"
          : "报价版本已退回销售，原因已写入审核历史。",
      );
      router.push(
        `/admin/quote-reviews?result=${
          decision === "APPROVED" ? "approved" : "rejected"
        }`,
      );
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "报价审核请求失败。",
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <form
      className="rounded-2xl border border-slate-200 bg-white p-6"
      onSubmit={(event) => event.preventDefault()}
    >
      <h2 className="text-lg font-semibold">审核决定</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">
        审核人不能审核自己创建的版本。通过后版本锁定；退回时必须说明原因，
        销售可基于退回版本创建新草稿。
      </p>
      <label className="mt-4 block">
        <span className="text-sm font-medium text-slate-800">
          审核意见（退回时必填）
        </span>
        <textarea
          className="admin-input mt-2 min-h-28"
          disabled={Boolean(pending)}
          maxLength={4_000}
          name="reason"
          placeholder="请说明费用范围、计算依据或上下文需要修正的内容。"
        />
      </label>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          className="admin-button"
          disabled={Boolean(pending)}
          onClick={(event) => {
            const form = event.currentTarget.form;
            void submit(
              "APPROVED",
              String(new FormData(form ?? undefined).get("reason") ?? ""),
            );
          }}
          type="button"
        >
          {pending === "APPROVED" ? "正在通过…" : "审核通过"}
        </button>
        <button
          className="admin-button-secondary"
          disabled={Boolean(pending)}
          onClick={(event) => {
            const form = event.currentTarget.form;
            void submit(
              "REJECTED",
              String(new FormData(form ?? undefined).get("reason") ?? ""),
            );
          }}
          type="button"
        >
          {pending === "REJECTED" ? "正在退回…" : "填写原因并退回"}
        </button>
      </div>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}
