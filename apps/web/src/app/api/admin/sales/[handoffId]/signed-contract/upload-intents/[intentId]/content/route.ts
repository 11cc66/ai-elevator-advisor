import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";

import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { completeUpload } from "@/modules/files/upload-service";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { assertAssignedSalesHandoff } from "@/modules/mvp/signed-contract-archive-service";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";
import {
  getObjectStorageAdapter,
  getPrivateStorage,
} from "@/server/files/storage";
import { getMalwareScanner } from "@/server/files/malware-scanner";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function PUT(
  request: Request,
  context: { params: Promise<{ handoffId: string; intentId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { handoffId, intentId } = await context.params;
    const projectId = new URL(request.url).searchParams.get("projectId") ?? "";
    if (!projectId || !intentId) {
      throw new AppError("UPLOAD_TARGET_REQUIRED", "缺少项目或上传意图编号。", 400);
    }
    const { actor, session } = await requireApiActor(request);
    requireProjectPermission(actor, projectId, PERMISSIONS.SALES_MANAGE);
    assertSameOrigin(request);
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SIGNED_CONTRACT_COMMAND_UNAVAILABLE",
        "已签合同归档命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    await assertAssignedSalesHandoff({
      actor,
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      config,
      projectId,
      handoffId,
    });
    if (!request.body) {
      throw new AppError("UPLOAD_BODY_REQUIRED", "上传请求缺少文件内容。", 400);
    }
    const rawContentLength = request.headers.get("content-length");
    const contentLength =
      rawContentLength && /^\d+$/.test(rawContentLength)
        ? Number(rawContentLength)
        : null;
    const requestMimeType =
      request.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? null;
    const completed = await completeUpload({
      actor,
      projectId,
      intentId,
      requestContentLength: contentLength,
      requestMimeType,
      source: Readable.fromWeb(
        request.body as unknown as NodeWebReadableStream<Uint8Array>,
      ),
      requestId,
      storage: getPrivateStorage(),
      objectStorage: getObjectStorageAdapter(),
      malwareScanner: getMalwareScanner(),
    });
    const { version } = completed;
    return NextResponse.json(
      {
        extractionId: completed.extractionId,
        recognitionQueue: completed.recognitionQueue,
        fileVersion: {
          id: version.id,
          fileId: version.fileId,
          versionNumber: version.versionNumber,
          uploadStatus: version.uploadStatus,
          validationStatus: version.validationStatus,
          malwareScanStatus: version.malwareScanStatus,
          integrityStatus: version.integrityStatus,
          recognitionStatus: version.recognitionStatus,
        },
      },
      {
        status: 201,
        headers: { "Cache-Control": "no-store", "X-Request-Id": requestId },
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}