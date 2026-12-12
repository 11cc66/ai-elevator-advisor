import { salesQualificationSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import {
  grantSalesQualification,
  loadSalesQualificationInbox,
} from "@/modules/mvp/sales-assignment";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { actor } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE);
    return NextResponse.json(await loadSalesQualificationInbox(), {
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
    const input = await parseJsonBody(request, salesQualificationSchema);
    const config = readSalesCommandSigningConfig();
    if (!config) {
      throw new AppError(
        "SALES_QUALIFICATION_COMMAND_UNAVAILABLE",
        "销售资格命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const result = await grantSalesQualification({
      identity: {
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
      },
      salesUserId: input.salesUserId,
      config,
    });
    return NextResponse.json(
      {
        salesUserId: result.salesUserId,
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
