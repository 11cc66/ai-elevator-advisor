import { projectReviewerAssignmentSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  assignProjectReviewer,
  revokeProjectReviewer,
} from "@/modules/mvp/project-reviewer-assignment";
import { readSalesCommandSigningConfig } from "@/modules/mvp/sales-command-claim";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

function requireCommandConfig() {
  const config = readSalesCommandSigningConfig();
  if (!config) {
    throw new AppError(
      "PROJECT_REVIEWER_COMMAND_UNAVAILABLE",
      "项目审核员分配命令尚未配置，当前请求已安全拒绝。",
      503,
    );
  }
  return config;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { projectId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE);
    const input = await parseJsonBody(
      request,
      projectReviewerAssignmentSchema,
    );
    const result = await assignProjectReviewer({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      projectId,
      reviewerRole: input.reviewerRole,
      userId: input.userId,
      config: requireCommandConfig(),
    });
    return NextResponse.json(result, {
      status: result.replayed ? 200 : 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    assertSameOrigin(request);
    const { projectId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE);
    const input = await parseJsonBody(
      request,
      projectReviewerAssignmentSchema,
    );
    const result = await revokeProjectReviewer({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      projectId,
      reviewerRole: input.reviewerRole,
      userId: input.userId,
      config: requireCommandConfig(),
    });
    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
