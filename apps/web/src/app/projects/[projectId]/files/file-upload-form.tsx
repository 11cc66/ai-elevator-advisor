"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import {
  UploadApiError,
  clearUploadDraft,
  createUploadIntent,
  declaredMimeType,
  fileFingerprint,
  putUpload,
  readUploadDraft,
  writeUploadDraft,
  type UploadResponse,
} from "@/modules/files/web-upload-client";

interface FileUploadFormProps {
  projectId: string;
  mobileTouchTarget?: boolean;
}

export function FileUploadForm({
  projectId,
  mobileTouchTarget = false,
}: FileUploadFormProps) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  async function uploadSelectedFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!file) {
      setError("请选择一个 PDF、JPEG 或 PNG 文件。");
      return;
    }

    setUploading(true);
    setError(null);
    setStatus("正在创建受控上传意图…");
    const mimeType = declaredMimeType(file);

    try {
      const fingerprint = await fileFingerprint(file);
      const storedDraft = readUploadDraft(projectId);
      const retryingExistingIntent =
        storedDraft?.fingerprint === fingerprint &&
        storedDraft.intent !== undefined;
      let draft =
        storedDraft?.fingerprint === fingerprint
          ? storedDraft
          : {
              version: 1 as const,
              fingerprint,
              idempotencyKey: `web-upload-${crypto.randomUUID()}`,
            };
      writeUploadDraft(projectId, draft);

      if (!draft.intent) {
        const intent = await createUploadIntent({
          projectId,
          idempotencyKey: draft.idempotencyKey,
          file,
          mimeType,
        });
        draft = {
          ...draft,
          intent,
        };
        writeUploadDraft(projectId, draft);
      }

      setStatus(
        retryingExistingIntent
          ? "正在向服务端确认原上传结果…"
          : "正在写入私有存储、执行基础校验与病毒扫描…",
      );
      let uploaded: UploadResponse;
      try {
        uploaded = await putUpload({
          uploadPath: draft.intent!.uploadPath,
          file,
          mimeType,
        });
      } catch (uploadError) {
        if (
          !(uploadError instanceof UploadApiError) ||
          uploadError.code !== "UPLOAD_INTENT_RESTART_REQUIRED"
        ) {
          throw uploadError;
        }

        draft = {
          ...draft,
          idempotencyKey: `web-upload-${crypto.randomUUID()}`,
          intent: undefined,
        };
        writeUploadDraft(projectId, draft);
        setStatus("原上传未完成且已不可继续，正在重新创建上传意图…");
        draft = {
          ...draft,
          intent: await createUploadIntent({
            projectId,
            idempotencyKey: draft.idempotencyKey,
            file,
            mimeType,
          }),
        };
        writeUploadDraft(projectId, draft);
        setStatus("正在写入私有存储、执行基础校验与病毒扫描…");
        uploaded = await putUpload({
          uploadPath: draft.intent!.uploadPath,
          file,
          mimeType,
        });
      }

      if (uploaded.recognitionQueue.status === "CONFIRMED") {
        setStatus(
          `上传成功，识别任务已确认入队（${uploaded.recognitionQueue.jobId}）。文件 ${uploaded.fileVersion.fileId}`,
        );
      } else if (uploaded.recognitionQueue.status === "NOT_ATTEMPTED") {
        setStatus(
          `上传成功，已复用此前完成结果，本次未重复入队。文件 ${uploaded.fileVersion.fileId}`,
        );
      } else {
        setStatus(
          `上传成功，但识别任务尚未确认入队；维护任务会执行补偿。文件 ${uploaded.fileVersion.fileId}`,
        );
      }
      clearUploadDraft(projectId);
      setFile(null);
      form.reset();
      router.refresh();
    } catch (uploadError) {
      setStatus(null);
      setError(
        uploadError instanceof Error
          ? `${uploadError.message} 可重新选择同一文件并使用原上传意图重试。`
          : "上传失败，请稍后重试。",
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <form
      className="mt-8 scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-6"
      id="file-upload"
      onSubmit={uploadSelectedFile}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">上传项目资料</h2>
          <p className="mt-1 text-sm text-slate-600">
            支持 PDF、JPEG、PNG，最大 20 MiB。文件先经过真实类型校验和恶意文件扫描。
          </p>
        </div>
        <span className="rounded-full bg-cyan-50 px-3 py-1 text-xs font-medium text-cyan-800">
          私有存储
        </span>
      </div>

      <div className="mt-5 flex flex-wrap items-end gap-3">
        <label className="min-w-64 flex-1 text-sm font-medium text-slate-700">
          选择文件
          <input
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            className="mt-2 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:font-medium file:text-slate-800 hover:border-cyan-700 focus:border-cyan-700 focus:outline-none focus:ring-2 focus:ring-cyan-700 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            disabled={uploading}
            name="file"
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null);
              setError(null);
            }}
            type="file"
          />
        </label>
        <button
          className={`rounded-lg bg-cyan-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-900 focus:outline-none focus:ring-2 focus:ring-cyan-700 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400 ${
            mobileTouchTarget ? "max-sm:min-h-11" : ""
          }`}
          disabled={!file || uploading}
          type="submit"
        >
          {uploading ? "正在上传…" : "上传并识别"}
        </button>
      </div>

      <p aria-live="polite" className="mt-4 min-h-5 text-sm text-cyan-800">
        {status}
      </p>
      {error ? (
        <p className="mt-2 text-sm font-medium text-red-700" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
