import { surveyFieldReportSubmitSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { submitSurveyFieldReport } from "@/modules/mvp/survey-field-service";
import { prisma } from "@/server/prisma";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ dispatchId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { dispatchId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(request, surveyFieldReportSubmitSchema);
    if (input.dispatchId !== dispatchId) {
      throw new AppError(
        "SURVEY_FIELD_REPORT_CONTEXT_CONFLICT",
        "路径中的勘察任务与请求体不一致。",
        409,
      );
    }
    requireProjectPermission(
      actor,
      input.projectId,
      PERMISSIONS.SURVEY_EXECUTE,
    );
    if (input.attachments.length > 0) {
      const fileIds = [...new Set(input.attachments.map((item) => item.fileId))];
      const [files, versions] = await Promise.all([
        prisma.file.findMany({
          where: { id: { in: fileIds }, projectId: input.projectId, fulfillmentInternal: false },
          select: { id: true },
        }),
        prisma.fileVersion.findMany({
          where: {
            id: {
              in: [...new Set(input.attachments.map((item) => item.fileVersionId))],
            },
            fileId: { in: fileIds },
            fulfillmentInternal: false,
          },
          select: { id: true, fileId: true },
        }),
      ]);
      const fileIdSet = new Set(files.map((file) => file.id));
      const versionByKey = new Set(
        versions.map((version) => `${version.fileId}:${version.id}`),
      );
      for (const attachment of input.attachments) {
        if (
          !fileIdSet.has(attachment.fileId) ||
          !versionByKey.has(`${attachment.fileId}:${attachment.fileVersionId}`)
        ) {
          throw new AppError(
            "SURVEY_FIELD_ATTACHMENT_INVALID",
            "附件必须来自当前项目的已上传文件版本。",
            400,
          );
        }
      }
    }
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SURVEY_FIELD_REPORT_COMMAND_UNAVAILABLE",
        "现场记录提交命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await submitSurveyFieldReport({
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
        headers: { "Cache-Control": "no-store", "X-Request-Id": requestId },
      },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
