"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";

const FIELDS: Array<{ key: string; label: string; unit: string }> = [
  { key: "floorCount", label: "实测楼层数", unit: "层" },
  { key: "stopCount", label: "实测停站数", unit: "站" },
  { key: "floorHeightM", label: "实测层高", unit: "米" },
  { key: "shaftWidthMm", label: "井道净宽", unit: "毫米" },
  { key: "shaftDepthMm", label: "井道净深", unit: "毫米" },
  { key: "pitDepthMm", label: "底坑深度", unit: "毫米" },
  { key: "overheadMm", label: "顶层高度", unit: "毫米" },
];

function valueOf(
  measurements: Record<string, unknown>,
  key: string,
): string {
  const value = measurements[key];
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "";
}

export function SurveyVerificationForm({
  projectId,
  reportId,
  reportVersion,
  measurements,
  verifiedValues,
}: {
  projectId: string;
  reportId: string;
  reportVersion: number;
  measurements: Record<string, unknown>;
  verifiedValues: Record<string, number>;
}) {
  const router = useRouter();
  const [checked, setChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(FIELDS.map((field) => [field.key, field.key in verifiedValues])),
  );
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(formData: FormData) {
    if (pending) {
      return;
    }
    const fields: Array<{ fieldKey: string; valueNumber: number }> = [];
    for (const field of FIELDS) {
      if (!checked[field.key]) {
        continue;
      }
      const raw = String(formData.get(field.key) ?? "").trim();
      const parsed = Number(raw);
      if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
        setKind("error");
        setMessage(`${field.label}需要填写大于 0 的核实数值。`);
        return;
      }
      fields.push({ fieldKey: field.key, valueNumber: parsed });
    }
    if (fields.length === 0) {
      setKind("error");
      setMessage("请至少勾选并核实一项实测字段。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/survey-field-reports/${encodeURIComponent(reportId)}/verification`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, reportId, expectedReportVersion: reportVersion, fields }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "专业复核已记录：已记录核实人与核实字段。"
          : body?.error?.message ?? "专业复核保存失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "专业复核保存失败。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-3 grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4"
      data-survey-verification-form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <p className="text-sm font-medium">
        专业复核（逐项核实实测字段，记录核实人与时间）
      </p>
      {FIELDS.map((field) => (
        <div className="flex flex-wrap items-center gap-2 text-sm" key={field.key}>
          <label className="flex min-w-40 items-center gap-2">
            <input
              checked={checked[field.key] ?? false}
              disabled={pending}
              onChange={(event) =>
                setChecked((current) => ({
                  ...current,
                  [field.key]: event.target.checked,
                }))
              }
              type="checkbox"
            />
            <span>{field.label}</span>
          </label>
          <input
            className="admin-input w-36"
            defaultValue={
              verifiedValues[field.key] !== undefined
                ? String(verifiedValues[field.key])
                : valueOf(measurements, field.key)
            }
            disabled={pending}
            inputMode="decimal"
            name={field.key}
            placeholder={`${field.unit}`}
            step="any"
            type="number"
          />
          <span className="text-xs text-slate-500">{field.unit}</span>
        </div>
      ))}
      <button
        className="admin-button min-h-11 justify-self-start"
        disabled={pending}
        type="submit"
      >
        {pending ? "正在保存…" : "保存专业复核"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}
