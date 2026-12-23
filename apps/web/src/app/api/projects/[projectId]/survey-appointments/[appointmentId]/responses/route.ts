import { surveyAppointmentResponseSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { respondToSurveyAppointment } from "@/modules/mvp/survey-appointment-service";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: {
    params: Promise<{ projectId: string; appointmentId: string }>;
  },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { projectId, appointmentId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.PROJECT_READ,
    );
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.SURVEY_APPOINTMENT_RESPOND,
    );
    const input = await parseJsonBody(
      request,
      surveyAppointmentResponseSchema,
    );
    if (
      input.projectId !== projectId ||
      input.appointmentId !== appointmentId
    ) {
      throw new AppError(
        "SURVEY_APPOINTMENT_CONTEXT_CONFLICT",
        "路径中的项目或预约与请求体不一致。",
        409,
      );
    }
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SURVEY_APPOINTMENT_COMMAND_UNAVAILABLE",
        "勘察预约命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await respondToSurveyAppointment({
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
