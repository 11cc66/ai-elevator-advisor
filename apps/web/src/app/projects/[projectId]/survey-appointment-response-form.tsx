"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { SurveyAppointmentAction } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";

export function SurveyAppointmentResponseForm({
  projectId,
  appointmentId,
}: {
  projectId: string;
  appointmentId: string;
}) {
  const router = useRouter();
  const [pendingAction, setPendingAction] = useState<SurveyAppointmentAction | null>(null);
  const [saved, setSaved] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [confirmNote, setConfirmNote] = useState("");
  const [rescheduleNote, setRescheduleNote] = useState("");
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);
  const locked = pendingAction !== null || saved;

  async function submit(action: SurveyAppointmentAction) {
    if (locked) return;

    const note = (action === "CONFIRM" ? confirmNote : rescheduleNote).trim();
    setPendingAction(action);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/survey-appointments/${encodeURIComponent(appointmentId)}/responses`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            appointmentId,
            action,
            ...(note ? { note } : {}),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? action === "CONFIRM"
            ? "勘察预约已确认。"
            : "改期请求已提交，销售会重新安排时间。"
          : body?.error?.message ?? "预约回应保存失败。",
      );
      if (response.ok) {
        setSaved(true);
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "预约回应保存失败。",
      );
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4">
      {!saved && (rescheduling ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit("RESCHEDULE_REQUEST");
          }}
        >
          <label className="block text-sm font-medium text-slate-700">
            改期说明（可选）
            <input
              className="admin-input mt-1"
              disabled={locked}
              maxLength={1_000}
              onChange={(event) => setRescheduleNote(event.target.value)}
              placeholder="希望调整的时间或其他说明（可选）"
              value={rescheduleNote}
            />
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="admin-button min-h-11" disabled={locked} type="submit">
              {pendingAction === "RESCHEDULE_REQUEST" ? "正在提交…" : "提交改期请求"}
            </button>
            <button
              className="admin-button-secondary min-h-11"
              disabled={locked}
              onClick={() => { setRescheduling(false); setMessage(null); }}
              type="button"
            >
              返回预约
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              className="admin-button min-h-11"
              disabled={locked}
              onClick={() => void submit("CONFIRM")}
              type="button"
            >
              {pendingAction === "CONFIRM" ? "正在确认…" : "确认时间"}
            </button>
            <button
              className="admin-button-secondary min-h-11"
              disabled={locked}
              onClick={() => { setRescheduling(true); setMessage(null); }}
              type="button"
            >
              请求改期
            </button>
          </div>
          <details className="mt-3 text-sm text-slate-700">
            <summary className="cursor-pointer">添加备注（可选）</summary>
            <input
              aria-label="预约备注（可选）"
              className="admin-input mt-2"
              disabled={locked}
              maxLength={1_000}
              onChange={(event) => setConfirmNote(event.target.value)}
              placeholder="备注（可选）"
              value={confirmNote}
            />
          </details>
        </>
      ))}
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
