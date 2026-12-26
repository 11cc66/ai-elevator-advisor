import { surveyFieldVerificationSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { requireApiActor } from "@/modules/auth/api-session";
import { saveSurveyFieldVerification } from "@/modules/mvp/post-survey-selection-service";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ reportId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { reportId } = await context.params;
    const { actor } = await requireApiActor(request);
    const input = await parseJsonBody(request, surveyFieldVerificationSchema);
    if (input.reportId !== reportId) {
      throw new AppError(
        "SURVEY_VERIFICATION_CONTEXT_CONFLICT",
        "路径中的现场记录与请求体不一致。",
        409,
      );
    }
    const state = await saveSurveyFieldVerification({ actor, data: input });
    return NextResponse.json(
      { ...state, dataClassification: "DEMO_MOCK" },
      {
        status: 201,
        headers: { "Cache-Control": "no-store", "X-Request-Id": requestId },
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}