"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type {
  EligibleSalesUser,
  PendingSalesAssignment,
} from "@/modules/mvp/sales-assignment";
import { FormFeedback } from "@/components/form-feedback";

export function SalesAssignmentForm({
  candidates,
  pending,
}: {
  candidates: EligibleSalesUser[];
  pending: PendingSalesAssignment;
}) {
  if (!pending.assignmentActionable) {
    return null;
  }
  const router = useRouter();
  const [pendingRequest, setPendingRequest] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error">("success");

  async function submit(formData: FormData) {
    if (pendingRequest) {
      return;
    }
    const salesUserId = String(formData.get("salesUserId") ?? "").trim();
    if (!salesUserId) {
      setKind("error");
      setMessage("请选择具有销售资格的账号。");
      return;
    }

    setPendingRequest(true);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/sales/assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: pending.projectId,
          handoffId: pending.handoffId,
          salesUserId,
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "销售分配已完成。"
          : body?.error?.message ?? "销售分配失败，请刷新上下文后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "销售分配失败。",
      );
    } finally {
      setPendingRequest(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-2 md:grid-cols-[1fr_auto]"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <select
        className="admin-input"
        defaultValue=""
        disabled={pendingRequest || candidates.length === 0}
        name="salesUserId"
        required
      >
        <option value="">
          {candidates.length === 0
            ? "暂无具备销售资格的有效账号"
            : "选择销售账号"}
        </option>
        {candidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}（{candidate.username}）
          </option>
        ))}
      </select>
      <button
        className="admin-button-secondary"
        disabled={pendingRequest || candidates.length === 0}
        type="submit"
      >
        {pendingRequest ? "正在分配…" : "确认分配"}
      </button>
      <div className="md:col-span-2">
        <FormFeedback kind={kind} message={message} />
      </div>
    </form>
  );
}
