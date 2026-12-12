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
  const [pending, setPending] = useState(false);
  const [action, setAction] =
    useState<SurveyAppointmentAction>("CONFIRM");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (pending) {
      return;
    }
    setPending(true);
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
            ...(note.trim() ? { note: note.trim() } : {}),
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
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "预约回应保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4">
      <div className="flex flex-wrap gap-2">
        <button
          className={
            action === "CONFIRM"
              ? "admin-button"
              : "admin-button-secondary"
          }
          disabled={pending}
          onClick={() => setAction("CONFIRM")}
          type="button"
        >
          确认时间
        </button>
        <button
          className={
            action === "RESCHEDULE_REQUEST"
              ? "admin-button"
              : "admin-button-secondary"
          }
          disabled={pending}
          onClick={() => setAction("RESCHEDULE_REQUEST")}
          type="button"
        >
          请求改期
        </button>
      </div>
      <input
        className="admin-input mt-3 w-full"
        disabled={pending}
        maxLength={1_000}
        onChange={(event) => setNote(event.target.value)}
        placeholder={
          action === "CONFIRM"
            ? "备注（可选）"
            : "希望调整的时间或其他说明（可选）"
        }
        value={note}
      />
      <button
        className="admin-button mt-3"
        disabled={pending}
        onClick={() => void submit()}
        type="button"
      >
        {pending
          ? "正在提交…"
          : action === "CONFIRM"
            ? "提交确认"
            : "提交改期请求"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
