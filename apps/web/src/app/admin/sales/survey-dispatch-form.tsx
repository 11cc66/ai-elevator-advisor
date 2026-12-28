"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";

export interface SurveyDispatchCandidateOption {
  userId: string;
  name: string;
  username: string;
}

export function SurveyDispatchForm({
  projectId,
  handoffId,
  appointmentId,
  candidates,
}: {
  projectId: string;
  handoffId: string;
  appointmentId: string;
  candidates: SurveyDispatchCandidateOption[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(formData: FormData) {
    if (pending) {
      return;
    }
    const surveyorUserId = String(formData.get("surveyorUserId") ?? "").trim();
    const note = String(formData.get("note") ?? "").trim();
    if (!surveyorUserId) {
      setKind("error");
      setMessage("请选择一名勘察人员。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-dispatch`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            appointmentId,
            surveyorUserId,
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
          ? "已派工给勘察人员，等待现场勘察提交。"
          : body?.error?.message ?? "派工失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "派工失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-3 rounded-xl border border-violet-200 bg-white p-4"
      data-survey-dispatch-form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <div>
        <p className="font-semibold text-violet-950">派工给勘察人员</p>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          只把客户已确认的这次预约派给一名勘察人员；派工后由该账号在自己的待办里完成现场记录。
        </p>
      </div>
      {candidates.length === 0 ? (
        <p
          className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-800"
          data-survey-dispatch-empty
        >
          当前没有具备勘察资格的有效账号，无法派工。请先由管理员为勘察人员授予勘察资格。
        </p>
      ) : (
        <label className="block text-sm">
          <span className="text-xs font-medium text-slate-700">勘察人员</span>
          <select
            className="admin-input mt-1"
            disabled={pending}
            name="surveyorUserId"
            required
            defaultValue=""
          >
            <option disabled value="">
              请选择勘察人员
            </option>
            {candidates.map((candidate) => (
              <option key={candidate.userId} value={candidate.userId}>
                {candidate.name}（{candidate.username}）
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">派工说明（可选）</span>
        <input
          className="admin-input mt-1"
          disabled={pending}
          maxLength={1000}
          name="note"
          placeholder="如：周三上午到场，带卷尺和测距仪。"
        />
      </label>
      <button
        className="admin-button min-h-11 justify-self-start"
        disabled={pending || candidates.length === 0}
        type="submit"
      >
        {pending ? "正在派工…" : "派工给勘察人员"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}