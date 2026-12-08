import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  executeSalesHandoffReviewPreviewCommand,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.SALES_HANDOFF_CREATE,
    );
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.FILE_READ,
    );

    const url = new URL(request.url);
    const baselineExtractionId = url.searchParams.get("baseline") ?? "";
    const comparisonExtractionId = url.searchParams.get("comparison") ?? "";
    if (
      !ID_PATTERN.test(baselineExtractionId) ||
      !ID_PATTERN.test(comparisonExtractionId) ||
      baselineExtractionId === comparisonExtractionId
    ) {
      throw new AppError(
        "SALES_HANDOFF_REVIEW_PAIR_INVALID",
        "请选择不同的有序基准和对照识别版本。",
        400,
      );
    }

    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SALES_COMMAND_NOT_CONFIGURED",
        "销售交接核对预览尚未配置。",
        503,
      );
    }
    const preview = await executeSalesHandoffReviewPreviewCommand({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      projectId,
      baselineExtractionId,
      comparisonExtractionId,
      config,
    });
    return NextResponse.json(preview, {
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
