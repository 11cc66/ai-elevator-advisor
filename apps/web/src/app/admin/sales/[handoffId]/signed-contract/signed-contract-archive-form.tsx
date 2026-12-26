"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { FormFeedback } from "@/components/form-feedback";
import {
  UploadApiError,
  declaredMimeType,
} from "@/modules/files/web-upload-client";

interface UploadIntentResponse {
  uploadIntent: { id: string; uploadPath: string; expiresAt: string };
}

interface UploadResponse {
  fileVersion: { id: string; fileId: string };
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function SignedContractArchiveForm({
  projectId,
  handoffId,
  quoteConfirmationId,
  archiveId,
  publishOnly = false,
}: {
  projectId: string;
  handoffId: string;
  quoteConfirmationId: string;
  archiveId?: string;
  publishOnly?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function publish() {
    if (!archiveId || pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/signed-contract/${encodeURIComponent(archiveId)}/publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, handoffId, archiveId }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "已发布，客户现在可以在自己的项目页查看已签合同。"
          : body?.error?.message ?? "发布失败，请稍后重试。",
      );
      if (response.ok) router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(error instanceof Error ? error.message : "发布失败。");
    } finally {
      setPending(false);
    }
  }

  async function uploadAndArchive(file: File) {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const mimeType = declaredMimeType(file);
      const intentResponse = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/signed-contract/upload-intents?projectId=${encodeURIComponent(projectId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `signed-contract-${crypto.randomUUID()}`,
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
        const body = (await intentResponse.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new UploadApiError(
          intentResponse.status,
          body?.error?.message ?? null,
          body?.error?.message ?? "创建上传意图失败。",
        );
      }
      const intent = ((await intentResponse.json()) as UploadIntentResponse)
        .uploadIntent;
      const putResponse = await fetch(intent.uploadPath, {
        method: "PUT",
        headers: { "Content-Type": mimeType },
        body: file,
      });
      if (putResponse.status !== 201) {
        const body = (await putResponse.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new UploadApiError(
          putResponse.status,
          body?.error?.message ?? null,
          body?.error?.message ?? "上传已签合同失败。",
        );
      }
      const uploaded = (await putResponse.json()) as UploadResponse;
      const archiveResponse = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/signed-contract`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            quoteConfirmationId,
            fileId: uploaded.fileVersion.fileId,
            fileVersionId: uploaded.fileVersion.id,
            displayName: file.name,
            ...(note.trim() ? { note: note.trim() } : {}),
          }),
        },
      );
      const archiveBody = (await archiveResponse.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(archiveResponse.ok ? "success" : "error");
      setMessage(
        archiveResponse.ok
          ? "已归档（待发布）。发布后客户才能看到这份已签合同。"
          : archiveBody?.error?.message ?? "归档失败，请稍后重试。",
      );
      if (archiveResponse.ok) router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "归档失败，请稍后重试。",
      );
    } finally {
      setPending(false);
    }
  }

  if (publishOnly) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button
          className="admin-button min-h-11"
          disabled={pending}
          onClick={() => void publish()}
          type="button"
        >
          {pending ? "正在发布…" : "发布给客户"}
        </button>
        <FormFeedback kind={kind} message={message} />
      </span>
    );
  }

  return (
    <div className="mt-3 grid gap-3" data-signed-contract-form>
      <label className="block text-sm">
        <span className="text-xs font-medium text-slate-700">归档备注（可选）</span>
        <input
          className="admin-input mt-1"
          disabled={pending}
          maxLength={2000}
          onChange={(event) => setNote(event.target.value)}
          placeholder="如：双方盖章扫描件。"
          value={note}
        />
      </label>
      <input
        accept=".pdf,application/pdf"
        className="block w-full text-sm"
        data-signed-contract-file
        disabled={pending}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void uploadAndArchive(file);
        }}
        type="file"
      />
      <p className="text-xs text-slate-500">
        使用合成已签 PDF。上传后先保存为「待发布」，点「发布给客户」后客户才可见。
      </p>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}