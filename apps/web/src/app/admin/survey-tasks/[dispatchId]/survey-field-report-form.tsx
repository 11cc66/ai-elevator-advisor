"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";
import {
  UploadApiError,
  createUploadIntent,
  declaredMimeType,
  putUpload,
} from "@/modules/files/web-upload-client";

export interface SurveyFieldReportAttachmentInput {
  fileId: string;
  fileVersionId: string;
  displayName: string;
}

export interface SurveyFieldReportFormInitial {
  arrivedAt: string;
  surveyUnit: string;
  measurements: Record<string, unknown>;
  pendingMaterials: string;
  nextStep: string;
  note: string;
  attachments: SurveyFieldReportAttachmentInput[];
  status: string;
}

const MEASUREMENT_FIELDS: Array<{
  key: string;
  label: string;
  unit: string;
  inputMode: "numeric" | "decimal";
  step: string;
  placeholder: string;
}> = [
  { key: "floorCount", label: "实测楼层数", unit: "层", inputMode: "numeric", step: "1", placeholder: "如 8" },
  { key: "stopCount", label: "实测停站数", unit: "站", inputMode: "numeric", step: "1", placeholder: "如 7" },
  { key: "floorHeightM", label: "实测层高", unit: "米", inputMode: "decimal", step: "0.01", placeholder: "如 3.2" },
  { key: "shaftWidthMm", label: "井道净宽", unit: "毫米", inputMode: "numeric", step: "1", placeholder: "如 2200，待专业核实" },
  { key: "shaftDepthMm", label: "井道净深", unit: "毫米", inputMode: "numeric", step: "1", placeholder: "如 1800，待专业核实" },
  { key: "pitDepthMm", label: "底坑深度", unit: "毫米", inputMode: "numeric", step: "1", placeholder: "如 1500，待专业核实" },
  { key: "overheadMm", label: "顶层高度", unit: "毫米", inputMode: "numeric", step: "1", placeholder: "如 4500，待专业核实" },
];

function toLocalInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nowLocalInputValue(): string {
  return toLocalInputValue(new Date().toISOString());
}

function measurementDefault(
  measurements: Record<string, unknown> | undefined,
  key: string,
): string {
  const value = measurements?.[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function parseOptionalNumber(value: string): number | null {
  const text = value.trim();
  if (!text) {
    return null;
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function SurveyFieldReportForm({
  projectId,
  dispatchId,
  initialReport,
  readOnly,
}: {
  projectId: string;
  dispatchId: string;
  initialReport: SurveyFieldReportFormInitial | null;
  readOnly: boolean;
}) {
  const router = useRouter();
  const [attachments, setAttachments] = useState<
    SurveyFieldReportAttachmentInput[]
  >(initialReport?.attachments ?? []);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);
  const measurements = initialReport?.measurements;

  async function uploadFile(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const mimeType = declaredMimeType(file);
      const intent = await createUploadIntent({
        projectId,
        idempotencyKey: `survey-upload-${crypto.randomUUID()}`,
        file,
        mimeType,
      });
      const uploaded = await putUpload({
        uploadPath: intent.uploadPath,
        file,
        mimeType,
      });
      setAttachments((current) => [
        ...current,
        {
          fileId: uploaded.fileVersion.fileId,
          fileVersionId: uploaded.fileVersion.id,
          displayName: file.name,
        },
      ]);
    } catch (error) {
      setUploadError(
        error instanceof UploadApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : "上传失败，请稍后重试。",
      );
    } finally {
      setUploading(false);
    }
  }

  async function submit(formData: FormData) {
    if (pending || readOnly) {
      return;
    }
    const localArrivedAt = String(formData.get("arrivedAt") ?? "").trim();
    if (!localArrivedAt) {
      setKind("error");
      setMessage("请选择实际到场时间。");
      return;
    }
    const arrivedAt = new Date(localArrivedAt);
    if (Number.isNaN(arrivedAt.getTime())) {
      setKind("error");
      setMessage("到场时间格式无效。");
      return;
    }
    if (arrivedAt.getTime() > Date.now()) {
      setKind("error");
      setMessage("实际到场时间不能晚于当前时间。");
      return;
    }
    const surveyUnit = String(formData.get("surveyUnit") ?? "").trim();
    if (!surveyUnit) {
      setKind("error");
      setMessage("请填写勘察单位。");
      return;
    }
    const nextStep = String(formData.get("nextStep") ?? "").trim();
    if (!nextStep) {
      setKind("error");
      setMessage("请填写下一步安排。");
      return;
    }
    const measured: Record<string, number | null> = {};
    for (const field of MEASUREMENT_FIELDS) {
      const parsed = parseOptionalNumber(String(formData.get(field.key) ?? ""));
      if (Number.isNaN(parsed)) {
        setKind("error");
        setMessage(`${field.label}需要填写数字。`);
        return;
      }
      measured[field.key] = parsed;
    }
    const measurementsNote = String(formData.get("measurementsNote") ?? "").trim();
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/survey-tasks/${encodeURIComponent(dispatchId)}/report`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            dispatchId,
            arrivedAt: arrivedAt.toISOString(),
            surveyUnit,
            measurements: {
              ...measured,
              ...(measurementsNote ? { note: measurementsNote } : {}),
            },
            pendingMaterials: String(formData.get("pendingMaterials") ?? "").trim(),
            nextStep,
            ...(String(formData.get("note") ?? "").trim()
              ? { note: String(formData.get("note") ?? "").trim() }
              : {}),
            attachments,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "现场记录已提交，等待独立审核员审核。"
          : body?.error?.message ?? "现场记录保存失败，请稍后重试。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "现场记录保存失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5"
      data-survey-field-report-form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <div>
        <h2 className="text-lg font-semibold">现场记录</h2>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          现场记录保存录入人（当前账号）、录入时间、勘察单位和原始附件。尺寸类数据仍需专业人员现场核实，
          不会自动成为工程结论或报价依据。
        </p>
      </div>
      {readOnly ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          现场记录已通过审核，以下内容仅供查看。
        </p>
      ) : null}
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">实际到场时间</span>
        <input
          className="admin-input mt-1"
          defaultValue={
            initialReport ? toLocalInputValue(initialReport.arrivedAt) : nowLocalInputValue()
          }
          disabled={pending || readOnly}
          name="arrivedAt"
          required
          type="datetime-local"
        />
      </label>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">勘察单位</span>
        <input
          className="admin-input mt-1"
          defaultValue={initialReport?.surveyUnit ?? ""}
          disabled={pending || readOnly}
          maxLength={120}
          name="surveyUnit"
          placeholder="如：广州某某电梯工程有限公司"
          required
        />
      </label>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={pending || readOnly}>
        <legend className="text-xs font-medium text-slate-700">现场实测数据（可部分填写）</legend>
        {MEASUREMENT_FIELDS.map((field) => (
          <label className="block text-sm" key={field.key}>
            <span className="text-xs text-slate-600">
              {field.label}（{field.unit}）
            </span>
            <input
              className="admin-input mt-1"
              defaultValue={measurementDefault(measurements, field.key)}
              inputMode={field.inputMode}
              name={field.key}
              placeholder={field.placeholder}
              step={field.step}
              type="number"
            />
          </label>
        ))}
        <label className="block text-sm sm:col-span-2">
          <span className="text-xs text-slate-600">实测补充说明</span>
          <input
            className="admin-input mt-1"
            defaultValue={measurementDefault(measurements, "note")}
            maxLength={1000}
            name="measurementsNote"
            placeholder="如：楼道堆放杂物，入口净宽待复测。"
          />
        </label>
      </fieldset>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">待补资料（客户可见）</span>
        <textarea
          className="admin-input mt-1 min-h-16"
          defaultValue={initialReport?.pendingMaterials ?? ""}
          disabled={pending || readOnly}
          maxLength={2000}
          name="pendingMaterials"
          placeholder="如无待补资料，可填写“无”。"
        />
      </label>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">下一步安排（客户可见）</span>
        <textarea
          className="admin-input mt-1 min-h-16"
          defaultValue={initialReport?.nextStep ?? ""}
          disabled={pending || readOnly}
          maxLength={500}
          name="nextStep"
          placeholder="如：资料已提交审核，预计 1 个工作日内反馈。"
          required
        />
      </label>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">内部备注（不向客户展示）</span>
        <textarea
          className="admin-input mt-1 min-h-16"
          defaultValue={initialReport?.note ?? ""}
          disabled={pending || readOnly}
          maxLength={2000}
          name="note"
        />
      </label>
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-sm font-medium">现场照片 / 图纸（原始附件）</p>
        <p className="mt-1 text-xs text-slate-600">
          支持 PDF、JPEG、PNG，单文件不超过 20 MiB；上传后由现有识别流程处理。
        </p>
        {!readOnly ? (
          <input
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            className="mt-2 block w-full text-sm"
            disabled={uploading || pending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) {
                void uploadFile(file);
              }
            }}
            type="file"
          />
        ) : null}
        {uploading ? (
          <p className="mt-2 text-xs text-slate-600">正在上传…</p>
        ) : null}
        {uploadError ? (
          <p className="mt-2 text-sm text-red-700">{uploadError}</p>
        ) : null}
        {attachments.length > 0 ? (
          <ul className="mt-3 space-y-2" data-survey-attachments>
            {attachments.map((attachment) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                key={attachment.fileVersionId}
              >
                <span>{attachment.displayName}</span>
                {!readOnly ? (
                  <button
                    className="text-xs text-violet-800 underline"
                    disabled={pending}
                    onClick={() =>
                      setAttachments((current) =>
                        current.filter(
                          (item) =>
                            item.fileVersionId !== attachment.fileVersionId,
                        ),
                      )
                    }
                    type="button"
                  >
                    移除
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-slate-500">尚未上传附件。</p>
        )}
      </div>
      {!readOnly ? (
        <button
          className="admin-button min-h-11 justify-self-start"
          disabled={pending || uploading}
          type="submit"
        >
          {pending ? "正在提交…" : "提交现场记录"}
        </button>
      ) : null}
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}