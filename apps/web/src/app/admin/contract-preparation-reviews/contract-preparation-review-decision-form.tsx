"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function ContractPreparationReviewDecisionForm({
  projectId,
  submissionId,
  canApprove,
  canReturn,
}: {
  projectId: string;
  submissionId: string;
  canApprove: boolean;
  canReturn: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<
    "APPROVED" | "RETURNED" | null
  >(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(decision: "APPROVED" | "RETURNED") {
    if (pending) {
      return;
    }
    const normalizedReason = reason.trim();
    if (decision === "RETURNED" && !normalizedReason) {
      setMessage("退回合同准备复核时必须填写原因。");
      return;
    }
    setPending(decision);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/contract-preparation-reviews/${encodeURIComponent(submissionId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": crypto.randomUUID(),
          },
          body: JSON.stringify({
            projectId,
            submissionId,
            decision,
            reason: normalizedReason || undefined,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; replayed?: boolean }
        | null;
      if (!response.ok) {
        setMessage(
          body?.error?.message ??
            "合同准备内部复核未生效。请刷新页面后重新核对。",
        );
        return;
      }
      router.push(
        `/admin/contract-preparation-reviews?result=${
          decision === "APPROVED" ? "approved" : "returned"
        }`,
      );
    } catch {
      setMessage("合同准备内部复核请求失败，请刷新后重试。");
    } finally {
      setPending(null);
    }
  }

  return (
    <form
      className="rounded-2xl border border-slate-200 bg-white p-6"
      data-contract-preparation-review-decision-form
      onSubmit={(event) => event.preventDefault()}
    >
      <h2 className="text-lg font-semibold">复核决定</h2>
      <p className="mt-1 text-sm leading-6 text-slate-600">
        负责销售不能复核自己的提交。通过前将再次确认清单状态与内部说明仍与本提交一致；
        退回时必须填写原因，销售可补充后重新提交。
      </p>
      {!canApprove ? (
        <p
          className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
          data-contract-preparation-review-approve-blocked
        >
          清单状态或内部说明在提交后已发生变化，本次提交不可通过。
          可填写原因退回，等待销售补充后重新提交。
        </p>
      ) : null}
      <label className="mt-4 block">
        <span className="text-sm font-medium text-slate-800">
          复核说明（退回时必填）
        </span>
        <textarea
          className="admin-input mt-2 min-h-28"
          disabled={Boolean(pending)}
          maxLength={4_000}
          name="reason"
          onChange={(event) => setReason(event.target.value)}
          placeholder="请说明需要补充或修正的清单项、说明或报价依据。"
          value={reason}
        />
      </label>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          className="admin-button"
          data-contract-preparation-review-approve
          disabled={Boolean(pending) || !canApprove || !canReturn}
          onClick={() => void submit("APPROVED")}
          type="button"
        >
          {pending === "APPROVED" ? "正在通过…" : "复核通过"}
        </button>
        <button
          className="admin-button-secondary"
          data-contract-preparation-review-return
          disabled={Boolean(pending) || !canReturn}
          onClick={() => void submit("RETURNED")}
          type="button"
        >
          {pending === "RETURNED" ? "正在退回…" : "填写原因并退回"}
        </button>
      </div>
      <FormFeedback kind="error" message={message} />
    </form>
  );
}
