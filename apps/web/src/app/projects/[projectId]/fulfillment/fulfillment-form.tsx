"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { Action } from "@/modules/fulfillment/model";
import { createUploadIntent, declaredMimeType, fileFingerprint, putUpload, responseError, type UploadIntentResponse } from "@/modules/files/web-upload-client";

export type Field = {
  name: string;
  label: string;
  kind?: "date" | "textarea" | "files";
  optional?: boolean;
  options?: { value: string; label: string }[];
};

export function FulfillmentForm({ projectId, version, label, kind, fields = [], fixed = {} }: {
  projectId: string; version: number; label: string; kind: Action["kind"];
  fields?: Field[]; fixed?: Record<string, string | number | boolean>;
}) {
  const router = useRouter();
  const busy = useRef(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const attached = useRef(new Map<File, string>());
  const internalDraft = useRef(new Map<string, { key: string; uploadPath?: string; versionId?: string }>());
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <form className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy.current) return;
        const data = new FormData(event.currentTarget);
        busy.current = true;
        setPending(true);
        try {
          const action: Record<string, unknown> = { kind, ...fixed };
          for (const field of fields) {
            if (field.kind !== "files") {
              const value = String(data.get(field.name) ?? "").trim();
              if (value) action[field.name] = value;
              continue;
            }
            const selected = data.getAll(field.name).filter((file): file is File => file instanceof File && file.size > 0);
            if (selected.length > 12) throw new Error("每次最多上传 12 个附件。");
            const versions: string[] = [];
            for (const file of selected) {
              if (kind !== "request") {
                const fingerprint = `${version}:${await fileFingerprint(file)}`;
                const draft = internalDraft.current.get(fingerprint) ?? { key: crypto.randomUUID() };
                internalDraft.current.set(fingerprint, draft);
                const mimeType = declaredMimeType(file);
                if (!draft.uploadPath) {
                  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/fulfillment/attachments`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "Idempotency-Key": draft.key },
                    body: JSON.stringify({
                      kind, expectedVersion: version, ticketId: fixed.ticketId,
                      file: {
                        displayName: file.name, originalFilename: file.name,
                        declaredMimeType: mimeType, declaredSizeBytes: file.size,
                      },
                    }),
                  });
                  if (response.status !== 201) throw await responseError(response);
                  const result: UploadIntentResponse = await response.json();
                  draft.uploadPath = result.uploadIntent.uploadPath;
                }
                if (!draft.versionId) {
                  const response = await fetch(draft.uploadPath, {
                    method: "PUT", headers: { "Content-Type": mimeType }, body: file,
                  });
                  if (response.status !== 201) throw await responseError(response);
                  const result: { fileVersion: { id: string } } = await response.json();
                  draft.versionId = result.fileVersion.id;
                }
                versions.push(draft.versionId);
                continue;
              }
              let uploadedVersion = attached.current.get(file);
              if (!uploadedVersion) {
                const mimeType = file.type;
                const intent = await createUploadIntent({ projectId, idempotencyKey: crypto.randomUUID(), file, mimeType });
                const uploaded = await putUpload({ uploadPath: intent.uploadPath, file, mimeType });
                uploadedVersion = uploaded.fileVersion.id;
                attached.current.set(file, uploadedVersion);
              }
              versions.push(uploadedVersion);
            }
            action[field.name] = versions;
          }
        if (["work", "submit", "review", "deliver", "resolve", "request"].includes(kind) && !("files" in action)) {
          action.files = [];
        }
        const payload = JSON.stringify(action);
          if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
          const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/fulfillment`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expectedVersion: version, requestId: request.current.id, action }),
          });
          const result = await response.json();
          setFeedback({ ok: response.ok, message: response.ok ? "已保存" : result.error?.message ?? "保存失败。" });
          if (response.ok) router.refresh();
        } catch (error) {
          setFeedback({ ok: false, message: error instanceof Error ? error.message : "未能确认保存结果，请重试。" });
        } finally {
          busy.current = false;
          setPending(false);
        }
      }}>
      {fields.map((field) => (
        <label className="grid gap-1 text-sm font-medium" key={field.name}>
          {field.label}
          {field.options ? (
            <select className="admin-input" name={field.name} required={!field.optional} defaultValue="">
              <option value="">请选择</option>
              {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          ) : field.kind === "textarea" ? (
            <textarea className="admin-input" name={field.name} required={!field.optional} maxLength={2000} />
          ) : field.kind === "files" ? (
            <input className="admin-input" name={field.name} type="file" multiple
              accept="application/pdf,image/jpeg,image/png" required={!field.optional}
              onChange={() => attached.current.clear()} />
          ) : (
            <input className="admin-input" name={field.name} type={field.kind === "date" ? "date" : "text"}
              required={!field.optional} maxLength={128} />
          )}
        </label>
      ))}
      <button className="admin-button min-h-11 justify-self-start" disabled={pending} type="submit">
        {pending ? "正在保存…" : label}
      </button>
      {feedback ? <p role={feedback.ok ? "status" : "alert"} className={feedback.ok ? "text-sm text-slate-700" : "text-sm text-red-700"}>{feedback.message}</p> : null}
    </form>
  );
}
