"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";

const refreshRequiredCodes = new Set([
  "SALES_HANDOFF_CLOSED",
  "CONTRACT_PREPARATION_PROGRESS_STALE",
  "CONTRACT_PREPARATION_ITEM_CONFLICT",
  "CONTRACT_PREPARATION_NOT_FOUND",
  "CONTRACT_PREPARATION_ITEM_NOT_FOUND",
]);

function requestId(): string {
  return crypto.randomUUID();
}

export function ContractPreparationItemFollowupForm({
  projectId,
  handoffId,
  preparationId,
  itemId,
  currentStatus,
  currentInternalNote,
  latestFollowupId,
}: {
  projectId: string;
  handoffId: string;
  preparationId: string;
  itemId: string;
  currentStatus: "PENDING" | "VERIFIED";
  currentInternalNote: string | null;
  latestFollowupId: string | null;
}) {
  const router = useRouter();
  const nextStatus = currentStatus === "VERIFIED" ? "PENDING" : "VERIFIED";
  const [internalNote, setInternalNote] = useState(
    currentInternalNote ?? "",
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const disabled = pending || refreshRequired;

  async function submit() {
    if (disabled) {
      return;
    }
    const trimmedNote = internalNote.trim();
    if (
      Array.from(trimmedNote).length >
      QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH
    ) {
      setMessage("内部说明不能超过 4000 个字符。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/contract-preparations/${encodeURIComponent(preparationId)}/items/${encodeURIComponent(itemId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": requestId(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            preparationId,
            itemId,
            status: nextStatus,
            expectedLatestFollowupId: latestFollowupId,
            ...(trimmedNote ? { internalNote: trimmedNote } : {}),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            followupId?: string;
            status?: string;
            replayed?: boolean;
            error?: { code?: string; message?: string };
          }
        | null;
      if (!response.ok) {
        if (
          body?.error?.code &&
          refreshRequiredCodes.has(body.error.code)
        ) {
          setRefreshRequired(true);
          setMessage(
            body.error.code === "CONTRACT_PREPARATION_ITEM_CONFLICT"
              ? "该清单项已被其他操作更新，请刷新后重新核对。"
              : "当前交接或报价状态已变化，请刷新后查看只读进度。",
          );
        } else {
          setMessage(body?.error?.message ?? "清单项进度保存失败，请重试。");
        }
        return;
      }
      if (
        !body?.followupId ||
        body.status !== nextStatus ||
        typeof body.replayed !== "boolean"
      ) {
        setRefreshRequired(true);
        setMessage("暂时无法确认进度是否已保存。请刷新页面查看最新状态。");
        return;
      }
      router.refresh();
    } catch {
      setMessage("清单项进度保存失败，请重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3"
      data-contract-preparation-item-form={itemId}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label
        className="text-xs font-medium text-slate-700"
        htmlFor={`contract-preparation-note-${itemId}`}
      >
        内部说明（可选，仅销售可见）
      </label>
      <textarea
        className="admin-input mt-1 min-h-16"
        disabled={disabled}
        id={`contract-preparation-note-${itemId}`}
        maxLength={QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH}
        name="internalNote"
        onChange={(event) => setInternalNote(event.target.value)}
        placeholder="例如：已核对授权联系人或待补原因。最多 4000 字。"
        value={internalNote}
      />
      <p className="mt-1 text-right text-xs text-slate-500">
        {Array.from(internalNote).length}/
        {QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH}
      </p>
      <button
        className={
          nextStatus === "VERIFIED"
            ? "admin-button mt-2"
            : "admin-button-secondary mt-2"
        }
        data-contract-preparation-item-action={
          nextStatus === "VERIFIED" ? "VERIFY" : "RESTORE_PENDING"
        }
        disabled={disabled}
        type="submit"
      >
        {pending
          ? "正在保存…"
          : nextStatus === "VERIFIED"
            ? "标记已核对"
            : "恢复待补"}
      </button>
      <FormFeedback kind="error" message={message} />
      {refreshRequired ? (
        <button
          className="admin-button-secondary mt-2"
          disabled={refreshing}
          onClick={() => startRefresh(() => router.refresh())}
          type="button"
        >
          {refreshing ? "正在刷新…" : "刷新页面"}
        </button>
      ) : null}
    </form>
  );
}
