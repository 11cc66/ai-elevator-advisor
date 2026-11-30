import { salesAssignmentSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  readSalesCommandSigningConfig,
  newSalesCommandRequestId,
} from "@/modules/mvp/sales-command-claim";
import {
  assignSalesHandoff,
  loadSalesAssignmentInbox,
} from "@/modules/mvp/sales-assignment";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

function requireAssignmentCommand() {
  const config = readSalesCommandSigningConfig();
  if (!config) {
    throw new AppError(
      "SALES_ASSIGNMENT_COMMAND_UNAVAILABLE",
      "销售分配命令尚未配置，当前请求已安全拒绝。",
      503,
    );
  }
  return config;
}

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { actor, session } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE);
    const config = requireAssignmentCommand();
    const inbox = await loadSalesAssignmentInbox({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
      },
      config,
    });
    return NextResponse.json(inbox, {
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { actor, session } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE);
    const input = await parseJsonBody(request, salesAssignmentSchema);
    const config = requireAssignmentCommand();
    const result = await assignSalesHandoff({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId,
      },
      projectId: input.projectId,
      handoffId: input.handoffId,
      salesUserId: input.salesUserId,
      config,
    });
    return NextResponse.json(
      {
        handoffId: result.handoffId,
        assignedUserId: result.assignedUserId,
        replayed: result.replayed,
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
