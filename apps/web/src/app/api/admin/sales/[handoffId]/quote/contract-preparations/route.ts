import { contractPreparationDraftCreateSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { createContractPreparationDraft } from "@/modules/mvp/quote-draft-service";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ handoffId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { handoffId } = await context.params;
    if (!handoffId) {
      throw new AppError(
        "CONTRACT_PREPARATION_HANDOFF_REQUIRED",
        "缺少销售交接编号。",
        400,
      );
    }
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(
      request,
      contractPreparationDraftCreateSchema,
    );
    if (input.handoffId !== handoffId) {
      throw new AppError(
        "CONTRACT_PREPARATION_CONTEXT_CONFLICT",
        "路径中的销售交接与请求体不一致。",
        409,
      );
    }
    requireProjectPermission(
      actor,
      input.projectId,
      PERMISSIONS.SALES_MANAGE,
    );
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "CONTRACT_PREPARATION_COMMAND_UNAVAILABLE",
        "合同准备草稿命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await createContractPreparationDraft({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      data: input,
      config,
    });
    return NextResponse.json(
      {
        ...result,
        dataClassification: "DEMO_MOCK",
        customerVisible: false,
      },
      {
        status: result.replayed ? 200 : 201,
        headers: {
          "Cache-Control": "no-store",
          "X-Request-Id": requestId,
        },
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
