import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { uploadIntentSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiActor } from "@/modules/auth/api-session";
import { createVerifiedDownloadStream } from "@/modules/files/download-response-stream";
import { prepareFileDownload } from "@/modules/files/download-service";
import { completeFulfillmentUpload, createUploadIntent } from "@/modules/files/upload-service";
import { authorizeAttachmentCompletion, authorizeAttachmentDownload, authorizeAttachmentUpload } from "@/modules/fulfillment/service";
import { fulfillmentAttachmentsEnabled } from "@/modules/fulfillment/attachment-mode";
import { readWebEnv } from "@/server/env";
import { getMalwareScanner } from "@/server/files/malware-scanner";
import { getObjectStorageAdapter, getPrivateStorage } from "@/server/files/storage";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ projectId: string }> };
const headers = { "Cache-Control": "private, no-store" };
function requireAttachmentsEnabled() {
  if (!fulfillmentAttachmentsEnabled()) throw new AppError("FULFILLMENT_ATTACHMENTS_DISABLED", "内部附件尚未开放。", 404);
}
const intentInput = z.strictObject({
  kind: z.enum(["work", "submit", "review", "deliver", "resolve"]),
  expectedVersion: z.number().int().positive(),
  ticketId: z.string().max(40).optional(),
  file: uploadIntentSchema.omit({ buildingId: true, installationUnitId: true, existingFileId: true }),
});

export async function POST(request: Request, context: Context) {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    requireAttachmentsEnabled();
    assertSameOrigin(request);
    const key = request.headers.get("idempotency-key") ?? "";
    if (!/^[A-Za-z0-9._:-]{16,100}$/.test(key)) {
      throw new AppError("IDEMPOTENCY_KEY_INVALID", "缺少有效的上传请求编号。", 400);
    }
    const input = await parseJsonBody(request, intentInput);
    const scope = await authorizeAttachmentUpload(actor, projectId, input.expectedVersion, input.kind, input.ticketId);
    const intent = await createUploadIntent(actor, projectId, key, {
      ...input.file, buildingId: undefined, installationUnitId: undefined, existingFileId: undefined,
    }, getPrivateStorage(), {
      ttlMs: readWebEnv().UPLOAD_INTENT_TTL_MS,
      fulfillment: scope,
    });
    const uploadPath = `/api/projects/${encodeURIComponent(projectId)}/fulfillment/attachments?intentId=${encodeURIComponent(intent.id)}`;
    return NextResponse.json({
      uploadIntent: { id: intent.id, uploadPath, expiresAt: intent.expiresAt.toISOString() },
    }, { status: 201, headers });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function PUT(request: Request, context: Context) {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    requireAttachmentsEnabled();
    assertSameOrigin(request);
    const intentId = new URL(request.url).searchParams.get("intentId");
    if (!intentId || !request.body) throw new AppError("UPLOAD_TARGET_REQUIRED", "缺少上传意图或文件内容。", 400);
    await authorizeAttachmentCompletion(actor, projectId, intentId);
    const length = request.headers.get("content-length");
    const result = await completeFulfillmentUpload({
      actor, projectId, intentId, requestId,
      requestContentLength: length && /^\d+$/.test(length) ? Number(length) : null,
      requestMimeType: request.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? null,
      source: Readable.fromWeb(request.body as unknown as NodeReadableStream<Uint8Array>),
      storage: getPrivateStorage(), objectStorage: getObjectStorageAdapter(), malwareScanner: getMalwareScanner(),
    });
    return NextResponse.json({ fileVersion: { id: result.version.id } }, { status: 201, headers });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function GET(request: Request, context: Context) {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    requireAttachmentsEnabled();
    const versionId = new URL(request.url).searchParams.get("versionId");
    if (!versionId) throw new AppError("FILE_VERSION_NOT_FOUND", "缺少文件版本。", 400);
    const { fileId, customer } = await authorizeAttachmentDownload(actor, projectId, versionId);
    const download = await prepareFileDownload({
      actor, projectId, fileId, versionId, requestId, fulfillmentInternal: true,
      env: readWebEnv(), storage: getPrivateStorage(), objectStorage: getObjectStorageAdapter(),
    });
    try {
      const body = createVerifiedDownloadStream(download.body, download.release, {
        timeoutMs: download.responseTimeoutMs,
        signal: request.signal,
        onInterrupted: download.reportInterruption,
      });
      const extension = download.mimeType === "application/pdf" ? "pdf" :
        download.mimeType === "image/jpeg" ? "jpg" : "png";
      const name = customer ? `published-attachment.${extension}` : download.fileName;
      const encoded = encodeURIComponent(name).replace(/['()*]/g, (part) =>
        `%${part.charCodeAt(0).toString(16).toUpperCase()}`);
      return new Response(body, { headers: {
        ...headers,
        "Content-Disposition": `attachment; filename="attachment"; filename*=UTF-8''${encoded}`,
        "Content-Length": download.body.byteLength.toString(),
        "Content-Security-Policy": "sandbox",
        "Content-Type": download.mimeType,
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      } });
    } catch (error) {
      download.reportInterruption("RESPONSE_CONSTRUCTION_ERROR");
      download.release();
      throw error;
    }
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
