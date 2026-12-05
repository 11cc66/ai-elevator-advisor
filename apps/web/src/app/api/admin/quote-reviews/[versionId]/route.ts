import { quoteReviewInputSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { reviewSalesQuoteDraft } from "@/modules/mvp/quote-draft-service";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ versionId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { versionId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(request, quoteReviewInputSchema);
    if (input.versionId !== versionId) {
      throw new AppError(
        "QUOTE_REVIEW_CONTEXT_CONFLICT",
        "路径中的报价版本与请求体不一致。",
        409,
      );
    }
    requireProjectPermission(
      actor,
      input.projectId,
      PERMISSIONS.QUOTE_REVIEW,
    );
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "QUOTE_REVIEW_COMMAND_UNAVAILABLE",
        "报价审核命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await reviewSalesQuoteDraft({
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
