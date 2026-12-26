import { signedContractArchivePublishSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { requireApiActor } from "@/modules/auth/api-session";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { publishSignedContractArchive } from "@/modules/mvp/signed-contract-archive-service";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ handoffId: string; archiveId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { handoffId, archiveId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(request, signedContractArchivePublishSchema);
    if (input.handoffId !== handoffId || input.archiveId !== archiveId) {
      throw new AppError(
        "SIGNED_CONTRACT_CONTEXT_CONFLICT",
        "路径中的归档记录与请求体不一致。",
        409,
      );
    }
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SIGNED_CONTRACT_COMMAND_UNAVAILABLE",
        "已签合同归档命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const archive = await publishSignedContractArchive({
      actor,
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      data: input,
      config,
    });
    return NextResponse.json(
      { archive, dataClassification: "DEMO_MOCK" },
      {
        status: 200,
        headers: { "Cache-Control": "no-store", "X-Request-Id": requestId },
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}