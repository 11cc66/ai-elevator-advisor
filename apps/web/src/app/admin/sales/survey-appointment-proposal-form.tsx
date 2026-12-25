"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function SurveyAppointmentProposalForm({
  projectId,
  handoffId,
  demoSurveyorLabel,
}: {
  projectId: string;
  handoffId: string;
  demoSurveyorLabel?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(formData: FormData) {
    if (pending) {
      return;
    }
    const localTime = String(formData.get("proposedAt") ?? "").trim();
    if (!localTime) {
      setKind("error");
      setMessage("请选择预约时间。");
      return;
    }
    const proposedAt = new Date(localTime);
    if (Number.isNaN(proposedAt.getTime())) {
      setKind("error");
      setMessage("预约时间格式无效。");
      return;
    }
    if (proposedAt.getTime() <= Date.now()) {
      setKind("error");
      setMessage("请选择晚于当前时间的预约时段。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-appointments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            proposedAt: proposedAt.toISOString(),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "勘察预约提案已发出，等待客户确认。"
          : body?.error?.message ?? "预约提案保存失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "预约提案保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      {demoSurveyorLabel ? (
        <div className="basis-full text-sm text-slate-700">
          <p><span className="font-medium">勘察人员：</span>{demoSurveyorLabel}</p>
          <p className="mt-1">请先确认客户愿意上门勘察。提出预约后，由客户确认上门时间。</p>
        </div>
      ) : null}
      <label className="block">
        <span className="text-xs font-medium text-slate-700">
          新预约时间
        </span>
        <input
          className="admin-input mt-1"
          disabled={pending}
          name="proposedAt"
          required
          type="datetime-local"
        />
      </label>
      <button className="admin-button-secondary" disabled={pending} type="submit">
        {pending
          ? "正在提交…"
          : demoSurveyorLabel ? "提出勘察预约 · 安排演示人员" : "提出勘察预约"}
      </button>
      <div className="basis-full">
        <FormFeedback kind={kind} message={message} />
      </div>
    </form>
  );
}
