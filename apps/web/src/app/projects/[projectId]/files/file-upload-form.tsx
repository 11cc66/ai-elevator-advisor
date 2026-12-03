"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

interface FileUploadFormProps {
  projectId: string;
}

interface UploadIntentResponse {
  uploadIntent: {
    id: string;
    uploadPath: string;
    expiresAt: string;
  };
}

interface UploadResponse {
  extractionId: string;
  recognitionQueue:
    | {
        status: "CONFIRMED";
        jobId: string;
      }
    | {
        status: "DEFERRED" | "NOT_ATTEMPTED";
      };
  fileVersion: {
    fileId: string;
    recognitionStatus: string;
  };
}

interface UploadDraft {
  version: 1;
  fingerprint: string;
  idempotencyKey: string;
  intent?: {
    id: string;
    uploadPath: string;
    expiresAt: string;
  };
}

function uploadDraftKey(projectId: string): string {
  return `elevator-upload-draft:${projectId}`;
}

function readUploadDraft(projectId: string): UploadDraft | null {
  try {
    const raw = sessionStorage.getItem(uploadDraftKey(projectId));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<UploadDraft>;
    if (
      parsed.version !== 1 ||
      typeof parsed.fingerprint !== "string" ||
      typeof parsed.idempotencyKey !== "string"
    ) {
      return null;
    }
    const intent =
      parsed.intent &&
      typeof parsed.intent.id === "string" &&
      typeof parsed.intent.uploadPath === "string" &&
      typeof parsed.intent.expiresAt === "string"
        ? {
            id: parsed.intent.id,
            uploadPath: parsed.intent.uploadPath,
            expiresAt: parsed.intent.expiresAt,
          }
        : undefined;
    return {
      version: 1,
      fingerprint: parsed.fingerprint,
      idempotencyKey: parsed.idempotencyKey,
      intent,
    };
  } catch {
    return null;
  }
}

function writeUploadDraft(projectId: string, draft: UploadDraft): void {
  sessionStorage.setItem(uploadDraftKey(projectId), JSON.stringify(draft));
}

function clearUploadDraft(projectId: string): void {
  sessionStorage.removeItem(uploadDraftKey(projectId));
}

async function fileFingerprint(file: File): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  const checksum = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return JSON.stringify({
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    checksum,
  });
}

function declaredMimeType(file: File): string {
  if (
    file.type === "application/pdf" ||
    file.type === "image/jpeg" ||
    file.type === "image/png"
  ) {
    return file.type;
  }

  const extension = file.name.toLowerCase().split(".").at(-1);
  if (extension === "pdf") {
    return "application/pdf";
  }
  if (extension === "jpg" || extension === "jpeg") {
    return "image/jpeg";
  }
  if (extension === "png") {
    return "image/png";
  }
  return file.type || "application/octet-stream";
}

async function responseMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "object" &&
      body.error !== null &&
      "message" in body.error &&
      typeof body.error.message === "string"
    ) {
      return body.error.message;
    }
  } catch {
    // Use the generic message below when the response is not JSON.
  }
  return `上传失败（HTTP ${response.status}）。`;
}

export function FileUploadForm({ projectId }: FileUploadFormProps) {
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
      let draft =
        storedDraft?.fingerprint === fingerprint
          ? storedDraft
          : {
              version: 1 as const,
              fingerprint,
              idempotencyKey: `web-upload-${crypto.randomUUID()}`,
            };
      const storedIntentIsUsable =
        draft.intent !== undefined &&
        Date.parse(draft.intent.expiresAt) > Date.now();
      if (draft.intent && !storedIntentIsUsable) {
        draft = {
          ...draft,
          intent: undefined,
          idempotencyKey: `web-upload-${crypto.randomUUID()}`,
        };
      }
      writeUploadDraft(projectId, draft);

      if (!draft.intent) {
        const intentResponse = await fetch(
          `/api/projects/${projectId}/files/upload-intents`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": draft.idempotencyKey,
            },
            body: JSON.stringify({
              displayName: file.name,
              originalFilename: file.name,
              declaredMimeType: mimeType,
              declaredSizeBytes: file.size,
            }),
          },
        );
        if (intentResponse.status !== 201) {
          throw new Error(await responseMessage(intentResponse));
        }
        const intent = (await intentResponse.json()) as UploadIntentResponse;
        draft = {
          ...draft,
          intent: intent.uploadIntent,
        };
        writeUploadDraft(projectId, draft);
      }

      setStatus("正在写入私有存储、执行基础校验与病毒扫描…");
      const uploadResponse = await fetch(draft.intent!.uploadPath, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": mimeType },
        body: file,
      });
      if (uploadResponse.status !== 201) {
        throw new Error(await responseMessage(uploadResponse));
      }
      const uploaded = (await uploadResponse.json()) as UploadResponse;

      if (uploaded.recognitionQueue.status === "CONFIRMED") {
        setStatus(
          `上传成功，识别任务已确认入队（${uploaded.recognitionQueue.jobId}）。文件版本 ${uploaded.fileVersion.fileId}`,
        );
      } else if (uploaded.recognitionQueue.status === "NOT_ATTEMPTED") {
        setStatus(
          `上传成功，已复用此前完成结果，本次未重复入队。文件版本 ${uploaded.fileVersion.fileId}`,
        );
      } else {
        setStatus(
          `上传成功，但识别任务尚未确认入队；维护任务会执行补偿。文件版本 ${uploaded.fileVersion.fileId}`,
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
      className="mt-8 rounded-2xl border border-slate-200 bg-white p-6"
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
          className="rounded-lg bg-cyan-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-900 focus:outline-none focus:ring-2 focus:ring-cyan-700 focus:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400"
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
