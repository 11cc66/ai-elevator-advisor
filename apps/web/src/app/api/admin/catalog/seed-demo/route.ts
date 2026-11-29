import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { seedDemoCatalog } from "@/modules/mvp/store";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    if (process.env.NODE_ENV !== "test") {
      throw new AppError(
        "DEMO_CATALOG_INITIALIZATION_ONLY",
        "DEMO 目录由独立初始化身份在测试或安装阶段载入，运行期 Web 不执行该操作。",
        403,
      );
    }
    const { actor } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.CATALOG_MANAGE);
    const count = await seedDemoCatalog({
      actorUserId: actor.userId,
      requestId,
    });
    return NextResponse.json(
      { seededProducts: count },
      { status: 201, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
