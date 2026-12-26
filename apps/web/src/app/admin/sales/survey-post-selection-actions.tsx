"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";

export function SurveyPostSelectionActions({
  projectId,
  handoffId,
  reportId,
  canSelect,
  canRecheck,
  alreadySelected = false,
}: {
  projectId: string;
  handoffId: string;
  reportId: string;
  canSelect: boolean;
  canRecheck: boolean;
  alreadySelected?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"select" | "recheck" | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);
  const [reason, setReason] = useState("关键尺寸缺失或需复核，请补测后重新提交。");

  async function runSelect() {
    if (pending) return;
    setPending("select");
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-selection`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, handoffId, reportId }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; rulesVersion?: string }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? `已基于勘察结果生成新的初步方案（规则 ${body?.rulesVersion ?? ""}），新工单已生成，可继续报价。`
          : body?.error?.message ?? "勘察后选型失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "勘察后选型失败。");
    } finally {
      setPending(null);
    }
  }

  async function runRecheck() {
    if (pending) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setKind("error");
      setMessage("请填写需要补测的原因。");
      return;
    }
    setPending("recheck");
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-recheck`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, reportId, reason: trimmed }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "已退回勘察人员补测，现场记录回到「需补资料」状态。"
          : body?.error?.message ?? "退回补测失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "退回补测失败。");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mt-3 grid gap-2">
      {canSelect && !alreadySelected ? (
        <button
          className="admin-button min-h-11 justify-self-start"
          disabled={pending !== null}
          onClick={() => void runSelect()}
          type="button"
        >
          {pending === "select" ? "正在重新选型…" : "基于勘察结果重新选型"}
        </button>
      ) : canSelect && alreadySelected ? (
        <p className="text-xs text-slate-500" data-post-survey-already-selected>
          已基于本报告生成勘察后选型工单，无需重复重新选型；如需调整请先退回补测。
        </p>
      ) : (
        <p className="text-xs text-slate-500">
          需先由审核员完成「资料核对」并核实实测字段后，才能基于勘察结果重新选型。
        </p>
      )}
      {canRecheck ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 text-sm">
            <span className="text-xs font-medium text-slate-700">退回补测原因</span>
            <input
              className="admin-input mt-1"
              disabled={pending !== null}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
              value={reason}
            />
          </label>
          <button
            className="admin-button-secondary min-h-11"
            disabled={pending !== null}
            onClick={() => void runRecheck()}
            type="button"
          >
            {pending === "recheck" ? "正在退回…" : "退回补测"}
          </button>
        </div>
      ) : null}
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}