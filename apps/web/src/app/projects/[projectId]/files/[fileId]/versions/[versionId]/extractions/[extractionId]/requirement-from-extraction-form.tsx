"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function RequirementFromExtractionForm({
  disabledReason,
  projectId,
  fileId,
  versionId,
  extractionId,
  guided = false,
}: {
  disabledReason: string | null;
  projectId: string;
  fileId: string;
  versionId: string;
  extractionId: string;
  guided?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (pending || disabledReason) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/requirements/from-extraction`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileId,
            versionId,
            extractionId,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            advisorPath?: string;
            error?: { message?: string };
          }
        | null;
      if (!response.ok || !body?.advisorPath) {
        throw new Error(
          body?.error?.message ?? "需求草稿生成失败。",
        );
      }
      router.push(
        guided
          ? `${body.advisorPath}?guided=1`
          : body.advisorPath,
      );
      router.refresh();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "需求草稿生成失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-cyan-200 bg-cyan-50 p-6">
      <h2 className="text-xl font-semibold">生成需求草稿</h2>
      <p className="mt-2 text-sm leading-6 text-slate-700">
        仅使用客户已确认的普通资料字段生成需求草稿；专业工程字段继续保持待核实，
        不进入客户确认结论。
      </p>
      {disabledReason ? (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
          {disabledReason}
        </p>
      ) : null}
      <FormFeedback kind="error" message={error} />
      <button
        className="admin-button mt-4"
        disabled={pending || Boolean(disabledReason)}
        onClick={() => void submit()}
        type="button"
      >
        {pending ? "正在生成…" : "用已确认资料生成需求草稿"}
      </button>
    </section>
  );
}
