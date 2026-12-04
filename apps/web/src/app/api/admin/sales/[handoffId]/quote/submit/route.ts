import { quoteDraftSubmitSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { submitSalesQuoteDraft } from "@/modules/mvp/quote-draft-service";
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
        "QUOTE_HANDOFF_REQUIRED",
        "缺少销售交接编号。",
        400,
      );
    }
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(request, quoteDraftSubmitSchema);
    if (input.handoffId !== handoffId) {
      throw new AppError(
        "QUOTE_CONTEXT_CONFLICT",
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
        "QUOTE_COMMAND_UNAVAILABLE",
        "报价草稿命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await submitSalesQuoteDraft({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      projectId: input.projectId,
      handoffId: input.handoffId,
      versionId: input.draftVersionId,
      config,
    });
    return NextResponse.json(
      {
        ...result,
        dataClassification: "DEMO_MOCK",
        customerVisible: false,
      },
      {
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

