"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { SurveyorQualificationUser } from "@/modules/mvp/survey-field-service";
import { FormFeedback } from "@/components/form-feedback";

export function SurveyorQualificationForm({
  available,
}: {
  available: SurveyorQualificationUser[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error">("success");

  async function submit(formData: FormData) {
    if (pending) {
      return;
    }
    const surveyorUserId = String(formData.get("surveyorUserId") ?? "").trim();
    if (!surveyorUserId) {
      setKind("error");
      setMessage("请选择有效账号。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/surveyor-qualifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ surveyorUserId }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "勘察资格已授予；该资格本身不会授予任何项目访问权限，派工时才授予项目勘察权限。"
          : body?.error?.message ?? "勘察资格授予失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "勘察资格授予失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 grid gap-2 md:grid-cols-[1fr_auto]"
      data-surveyor-qualification-form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <select
        className="admin-input"
        defaultValue=""
        disabled={pending || available.length === 0}
        name="surveyorUserId"
        required
      >
        <option value="">
          {available.length === 0
            ? "没有可授予资格的有效账号"
            : "选择有效账号"}
        </option>
        {available.map((user) => (
          <option key={user.id} value={user.id}>
            {user.name}（{user.username}）
          </option>
        ))}
      </select>
      <button
        className="admin-button-secondary"
        disabled={pending || available.length === 0}
        type="submit"
      >
        {pending ? "正在授予…" : "授予勘察资格"}
      </button>
      <div className="md:col-span-2">
        <FormFeedback kind={kind} message={message} />
      </div>
    </form>
  );
}
