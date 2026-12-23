import { quoteContractPreparationItemUpdateSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { updateContractPreparationItem } from "@/modules/mvp/quote-draft-service";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      handoffId: string;
      preparationId: string;
      itemId: string;
    }>;
  },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { handoffId, preparationId, itemId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(
      request,
      quoteContractPreparationItemUpdateSchema,
    );
    if (
      input.handoffId !== handoffId ||
      input.preparationId !== preparationId ||
      input.itemId !== itemId
    ) {
      throw new AppError(
        "CONTRACT_PREPARATION_ITEM_CONTEXT_CONFLICT",
        "路径中的合同准备清单项上下文与请求体不一致。",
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
        "CONTRACT_PREPARATION_ITEM_COMMAND_UNAVAILABLE",
        "合同准备清单跟进命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await updateContractPreparationItem({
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
