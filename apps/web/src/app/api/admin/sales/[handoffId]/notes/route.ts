import { salesFollowUpSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { hasGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import {
  executeSalesFollowUpCommand,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import {
  addSalesFollowUp,
  getSalesHandoffProjectId,
} from "@/modules/mvp/store";
import { parseJsonBody } from "@/server/http/body";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ handoffId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { handoffId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    const input = await parseJsonBody(request, salesFollowUpSchema);
    const projectId = input.projectId;
    const scopedSalesAccess =
      projectId !== null &&
      (actor.projectPermissions
        .get(projectId)
        ?.has(PERMISSIONS.SALES_MANAGE) ??
        false);
    if (
      !hasGlobalPermission(actor, PERMISSIONS.SALES_MANAGE) &&
      !scopedSalesAccess
    ) {
      throw new AppError("SALES_ACCESS_DENIED", "没有销售跟进权限。", 403);
    }
    const commandConfig = readSalesCommandSigningConfig();
    if (commandConfig) {
      const result = await executeSalesFollowUpCommand({
        identity: {
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId,
        },
        projectId,
        handoffId,
        data: input,
        config: commandConfig,
      });
      return NextResponse.json(
        {
          saved: true,
          noteId: result.noteId,
          statusAfter: result.statusAfter,
          quoteResponseId: result.quoteResponseId ?? null,
          quotePublicationId: result.quotePublicationId ?? null,
          handledAt: result.handledAt ?? null,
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
    if (input.quoteResponseId) {
      throw new AppError(
        "SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE",
        "客户报价回应处理命令尚未配置，当前请求已安全拒绝。",
        503,
      );
    }
    const persistedProjectId = await getSalesHandoffProjectId(handoffId);
    if (persistedProjectId !== projectId) {
      throw new AppError("SALES_HANDOFF_NOT_FOUND", "销售交接不存在。", 404);
    }
    await addSalesFollowUp({
      handoffId,
      authorUserId: actor.userId,
      data: input,
    });
    return NextResponse.json(
      { saved: true },
      { status: 201, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } },
    );
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
