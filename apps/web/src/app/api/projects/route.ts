import { mvpProjectCreateSchema } from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireGlobalPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { listProjects } from "@/modules/projects/service";
import {
  executeProjectCreateCommand,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { createCustomerProject } from "@/modules/mvp/store";
import { errorResponse } from "@/server/http/errors";
import { parseJsonBody } from "@/server/http/body";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { actor } = await requireApiActor(request);
    return NextResponse.json(
      { projects: await listProjects(actor) },
      {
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

export async function POST(request: Request): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { actor, session } = await requireApiActor(request);
    requireGlobalPermission(actor, PERMISSIONS.PROJECT_CREATE);
    const input = await parseJsonBody(request, mvpProjectCreateSchema);
    const commandConfig = readSalesCommandSigningConfig();
    if (commandConfig) {
      const result = await executeProjectCreateCommand({
        identity: {
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId,
        },
        name: input.name,
        address: input.address,
        installationScenario: input.installationScenario,
        config: commandConfig,
      });
      return NextResponse.json(
        {
          project: {
            id: result.projectId,
            projectCode: result.projectCode,
            customerId: result.customerId,
          },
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
    const project = await createCustomerProject({
      userId: actor.userId,
      requestId,
      data: input,
    });
    return NextResponse.json(
      { project },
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
