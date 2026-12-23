"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function ContractPreparationReviewSubmitForm({
  projectId,
  handoffId,
  preparationId,
  label,
}: {
  projectId: string;
  handoffId: string;
  preparationId: string;
  label: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (pending) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/contract-preparations/${encodeURIComponent(preparationId)}/review-submissions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": crypto.randomUUID(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            preparationId,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            submissionId?: string;
            replayed?: boolean;
            error?: { message?: string };
          }
        | null;
      if (!response.ok) {
        setMessage(
          body?.error?.message ??
            "提交合同准备内部复核失败，请刷新后重试。",
        );
        return;
      }
      if (!body?.submissionId) {
        setMessage("暂时无法确认复核提交是否成功，请刷新页面查看。");
        return;
      }
      router.refresh();
    } catch {
      setMessage("提交合同准备内部复核失败，请刷新后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-3"
      data-contract-preparation-review-submit-form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <button
        className="admin-button"
        data-contract-preparation-review-submit-button
        disabled={pending}
        type="submit"
      >
        {pending ? "正在提交…" : label}
      </button>
      <FormFeedback kind="error" message={message} />
    </form>
  );
}
