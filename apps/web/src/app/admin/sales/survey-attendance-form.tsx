"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function SurveyAttendanceForm({
  projectId,
  handoffId,
  appointmentId,
}: {
  projectId: string;
  handoffId: string;
  appointmentId: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(formData: FormData) {
    if (pending) {
      return;
    }
    const localTime = String(formData.get("arrivedAt") ?? "").trim();
    const nextStep = String(formData.get("nextStep") ?? "").trim();
    const pendingMaterials = String(
      formData.get("pendingMaterials") ?? "",
    ).trim();
    if (!localTime) {
      setKind("error");
      setMessage("请选择实际到场时间。");
      return;
    }
    if (!nextStep) {
      setKind("error");
      setMessage("请填写下一步安排。");
      return;
    }
    const arrivedAt = new Date(localTime);
    if (Number.isNaN(arrivedAt.getTime())) {
      setKind("error");
      setMessage("到场时间格式无效。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-attendance`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            appointmentId,
            arrivedAt: arrivedAt.toISOString(),
            pendingMaterials,
            nextStep,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "到场进展已记录。"
          : body?.error?.message ?? "到场记录保存失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind(
        "error",
      );
      setMessage(
        error instanceof Error ? error.message : "到场记录保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-3 rounded-xl border border-orange-200 bg-orange-50 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <div>
        <p className="font-semibold text-orange-950">登记现场到场</p>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          这里只记录现场进展，不形成工程结论或正式报价。
        </p>
      </div>
      <label>
        <span className="text-xs font-medium text-slate-700">
          实际到场时间
        </span>
        <input
          className="admin-input mt-1"
          disabled={pending}
          name="arrivedAt"
          required
          type="datetime-local"
        />
      </label>
      <label>
        <span className="text-xs font-medium text-slate-700">
          待补资料（客户可见）
        </span>
        <textarea
          className="admin-input mt-1 min-h-20"
          disabled={pending}
          maxLength={2_000}
          name="pendingMaterials"
          placeholder="如无待补资料，可填写“无”。"
        />
      </label>
      <label>
        <span className="text-xs font-medium text-slate-700">
          下一步安排（客户可见）
        </span>
        <textarea
          className="admin-input mt-1 min-h-20"
          disabled={pending}
          maxLength={2_000}
          name="nextStep"
          required
        />
      </label>
      <button className="admin-button justify-self-start" disabled={pending} type="submit">
        {pending ? "正在保存…" : "保存到场进展"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}
