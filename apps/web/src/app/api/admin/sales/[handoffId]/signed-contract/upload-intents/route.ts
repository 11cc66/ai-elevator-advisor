import { uploadIntentSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { createUploadIntent } from "@/modules/files/upload-service";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { assertAssignedSalesHandoff } from "@/modules/mvp/signed-contract-archive-service";
import { getPrivateStorage } from "@/server/files/storage";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";
import { readWebEnv } from "@/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{16,100}$/;

export async function POST(
  request: Request,
  context: { params: Promise<{ handoffId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { handoffId } = await context.params;
    const projectId = new URL(request.url).searchParams.get("projectId") ?? "";
    if (!projectId) {
      throw new AppError("PROJECT_ID_REQUIRED", "缺少项目编号。", 400);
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
    const requestKey = request.headers.get("idempotency-key") ?? "";
    if (!IDEMPOTENCY_KEY_PATTERN.test(requestKey)) {
      throw new AppError(
        "IDEMPOTENCY_KEY_INVALID",
        "必须提供 16 至 100 个安全字符的 Idempotency-Key。",
        400,
      );
    }
    const input = await parseJsonBody(request, uploadIntentSchema);
    const intent = await createUploadIntent(
      actor,
      projectId,
      requestKey,
      input,
      getPrivateStorage(),
      { ttlMs: readWebEnv().UPLOAD_INTENT_TTL_MS },
    );
    return NextResponse.json(
      {
        uploadIntent: {
          id: intent.id,
          status: intent.status,
          expiresAt: intent.expiresAt.toISOString(),
          declaredSizeBytes: intent.declaredSizeBytes.toString(),
          uploadPath: `/api/admin/sales/${encodeURIComponent(handoffId)}/signed-contract/upload-intents/${intent.id}/content?projectId=${encodeURIComponent(projectId)}`,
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