import { salesHandoffCreateSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  executeSalesHandoffCreateCommand,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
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
    const input = await parseJsonBody(request, salesHandoffCreateSchema);
    const commandConfig = readSalesCommandSigningConfig();
    if (commandConfig) {
      const result = await executeSalesHandoffCreateCommand({
        identity: {
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId,
        },
        projectId,
        summary: input.summary,
        budgetConcern: input.budgetConcern ?? null,
        reviewShareMode: input.reviewShareMode,
        baselineExtractionId: input.baselineExtractionId ?? null,
        comparisonExtractionId: input.comparisonExtractionId ?? null,
        reviewSnapshotDigest: input.reviewSnapshotDigest ?? null,
        config: commandConfig,
      });
      return NextResponse.json(
        {
          handoffId: result.handoffId,
          contextState: result.contextState,
          snapshotState: result.snapshotState,
          itemCount: result.itemCount,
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
    }
    throw new AppError(
      "SALES_COMMAND_NOT_CONFIGURED",
      "销售交接命令尚未配置。",
      503,
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
