import { NextResponse } from "next/server";
import { requireApiActor } from "@/modules/auth/api-session";
import { commandSchema } from "@/modules/fulfillment/model";
import { runFulfillment } from "@/modules/fulfillment/service";
import { parseJsonBody } from "@/server/http/body";
import { errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export async function POST(request: Request, context: { params: Promise<{ projectId: string }> }) {
  try {
    assertSameOrigin(request);
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    const input = await parseJsonBody(request, commandSchema);
    const result = await runFulfillment(actor, projectId, input.expectedVersion, input.requestId, input.action);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error, getRequestId(request));
  }
}
