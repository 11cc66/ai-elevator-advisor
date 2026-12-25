export interface UploadIntent {
  id: string;
  uploadPath: string;
  expiresAt: string;
}

export interface UploadIntentResponse {
  uploadIntent: UploadIntent;
}

export interface UploadResponse {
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
    id: string;
    fileId: string;
    versionNumber?: number;
    recognitionStatus: string;
  };
}

export interface UploadDraft {
  version: 1;
  fingerprint: string;
  idempotencyKey: string;
  intent?: UploadIntent;
}

function uploadDraftKey(projectId: string): string {
  return `elevator-upload-draft:${projectId}`;
}

export function readUploadDraft(projectId: string): UploadDraft | null {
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

export function writeUploadDraft(projectId: string, draft: UploadDraft): void {
  sessionStorage.setItem(uploadDraftKey(projectId), JSON.stringify(draft));
}

export function clearUploadDraft(projectId: string): void {
  sessionStorage.removeItem(uploadDraftKey(projectId));
}

export async function fileFingerprint(file: File): Promise<string> {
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

export class UploadApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "UploadApiError";
  }
}

export async function responseError(response: Response): Promise<UploadApiError> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "object" &&
      body.error !== null
    ) {
      const code =
        "code" in body.error && typeof body.error.code === "string"
          ? body.error.code
          : null;
      const message =
        "message" in body.error && typeof body.error.message === "string"
          ? body.error.message
          : `上传失败（HTTP ${response.status}）。`;
      return new UploadApiError(response.status, code, message);
    }
  } catch {
    // Use the generic message below when the response is not JSON.
  }
  return new UploadApiError(
    response.status,
    null,
    `上传失败（HTTP ${response.status}）。`,
  );
}

export async function createUploadIntent(input: {
  projectId: string;
  idempotencyKey: string;
  file: File;
  mimeType: string;
}): Promise<UploadIntent> {
  const response = await fetch(
    `/api/projects/${input.projectId}/files/upload-intents`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        displayName: input.file.name,
        originalFilename: input.file.name,
        declaredMimeType: input.mimeType,
        declaredSizeBytes: input.file.size,
      }),
    },
  );
  if (response.status !== 201) {
    throw await responseError(response);
  }
  return ((await response.json()) as UploadIntentResponse).uploadIntent;
}

export async function putUpload(input: {
  uploadPath: string;
  file: File;
  mimeType: string;
}): Promise<UploadResponse> {
  const response = await fetch(input.uploadPath, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": input.mimeType },
    body: input.file,
  });
  if (response.status !== 201) {
    throw await responseError(response);
  }
  return (await response.json()) as UploadResponse;
}

export function declaredMimeType(file: File): string {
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
