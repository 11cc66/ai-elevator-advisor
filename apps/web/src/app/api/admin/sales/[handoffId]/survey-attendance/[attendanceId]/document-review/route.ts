import { surveyDocumentReviewSubmitSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import {
  submitSurveyDocumentReview,
} from "@/modules/mvp/survey-document-review-service";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: {
    params: Promise<{ handoffId: string; attendanceId: string }>;
  },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { handoffId, attendanceId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(
      request,
      surveyDocumentReviewSubmitSchema,
    );
    if (
      input.handoffId !== handoffId ||
      input.attendanceId !== attendanceId
    ) {
      throw new AppError(
        "SURVEY_DOCUMENT_REVIEW_CONTEXT_CONFLICT",
        "路径中的交接或到场记录与请求体不一致。",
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
        "SURVEY_DOCUMENT_REVIEW_COMMAND_UNAVAILABLE",
        "勘察资料送审命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await submitSurveyDocumentReview({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      data: input,
      config,
    });
    return NextResponse.json(
      { ...result, dataClassification: "DEMO_MOCK" },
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
