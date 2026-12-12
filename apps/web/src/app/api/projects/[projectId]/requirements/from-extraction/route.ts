import { requirementFromExtractionSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { createRequirementFromExtraction } from "@/modules/files/document-requirement-service";
import { parseJsonBody } from "@/server/http/body";
import { errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.ADVISOR_USE,
    );
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.FILE_READ,
    );
    const input = await parseJsonBody(
      request,
      requirementFromExtractionSchema,
    );
    const result = await createRequirementFromExtraction({
      actorUserId: actor.userId,
      projectId,
      fileId: input.fileId,
      versionId: input.versionId,
      extractionId: input.extractionId,
    });
    return NextResponse.json(
      {
        requirement: result.requirement,
        conversationId: result.conversationId,
        advisorPath:
          `/projects/${projectId}/advisor/` +
          result.conversationId,
      },
      {
        status: 201,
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
