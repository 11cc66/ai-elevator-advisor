"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";
import type {
  EligibleSalesUser,
  ReassignableSalesHandoff,
} from "@/modules/mvp/sales-assignment";

const refreshRequiredCodes = new Set([
  "SALES_HANDOFF_REASSIGN_CONFLICT",
  "SALES_HANDOFF_REASSIGN_VERSION_STALE",
  "SALES_HANDOFF_CLOSED",
]);

export function SalesReassignmentForm({
  candidates,
  handoff,
}: {
  candidates: EligibleSalesUser[];
  handoff: ReassignableSalesHandoff;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error">("success");
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const selectableCandidates = candidates.filter(
    (candidate) => candidate.id !== handoff.assignedToId,
  );
  const disabled = pending || refreshRequired;

  async function submit(formData: FormData) {
    if (disabled) {
      return;
    }
    const salesUserId = String(formData.get("salesUserId") ?? "").trim();
    const reason = String(formData.get("reason") ?? "").trim();
    if (!salesUserId) {
      setKind("error");
      setMessage("请选择新的销售负责人。");
      return;
    }
    if (salesUserId === handoff.assignedToId) {
      setKind("error");
      setMessage("所选账号已是当前销售负责人。");
      return;
    }
    if (!reason) {
      setKind("error");
      setMessage("请填写改派原因。");
      return;
    }
    if (Array.from(reason).length > SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH) {
      setKind("error");
      setMessage("改派原因不能超过 500 个字符。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoff.handoffId)}/reassignments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": crypto.randomUUID(),
          },
          body: JSON.stringify({
            projectId: handoff.projectId,
            handoffId: handoff.handoffId,
            expectedAssigneeId: handoff.assignedToId,
            expectedAssignmentVersion: handoff.assignmentVersion,
            salesUserId,
            reason,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            assignedUserId?: string;
            replayed?: boolean;
            error?: { code?: string; message?: string };
          }
        | null;
      if (!response.ok) {
        setKind("error");
        if (
          body?.error?.code &&
          refreshRequiredCodes.has(body.error.code)
        ) {
          setRefreshRequired(true);
        }
        setMessage(
          body?.error?.message ??
            "销售负责人改派失败，请刷新页面后重试。",
        );
        return;
      }
      if (!body?.assignedUserId) {
        setRefreshRequired(true);
        setKind("error");
        setMessage("暂时无法确认改派结果，请刷新页面查看最新负责人。");
        return;
      }
      setKind("success");
      setMessage("销售负责人已改派。");
      router.refresh();
    } catch {
      setKind("error");
      setMessage("销售负责人改派失败，请刷新页面后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-2"
      data-sales-reassignment-form={handoff.handoffId}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <select
        className="admin-input w-full min-w-0"
        defaultValue=""
        disabled={disabled || selectableCandidates.length === 0}
        name="salesUserId"
        required
      >
        <option value="">
          {selectableCandidates.length === 0
            ? "暂无其他具备销售资格的账号"
            : "选择新的销售负责人"}
        </option>
        {selectableCandidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}（{candidate.username}）
          </option>
        ))}
      </select>
      <label className="text-xs font-medium text-slate-700">
        改派原因（必填，仅内部可见）
        <textarea
          className="admin-input mt-1 min-h-20"
          disabled={disabled}
          maxLength={SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH}
          name="reason"
          placeholder="例如：原负责人调整，由新负责人接手后续销售与报价跟进。"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="admin-button"
          data-sales-reassignment-submit={handoff.handoffId}
          disabled={disabled || selectableCandidates.length === 0}
          type="submit"
        >
          {pending ? "正在改派…" : "确认改派"}
        </button>
        {refreshRequired ? (
          <button
            className="admin-button-secondary"
            data-sales-reassignment-refresh={handoff.handoffId}
            disabled={refreshing}
            onClick={() => startRefresh(() => router.refresh())}
            type="button"
          >
            {refreshing ? "正在刷新…" : "刷新页面"}
          </button>
        ) : null}
      </div>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}
