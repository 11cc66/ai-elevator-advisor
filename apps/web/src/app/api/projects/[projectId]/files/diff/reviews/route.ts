import {
  documentDiffManualReviewInputSchema,
  type DocumentDiffManualReviewInput,
} from "@elevator/contracts";
import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { submitDocumentDiffManualReview } from "@/modules/files/document-diff-manual-review-service";
import { parseJsonBody } from "@/server/http/body";
import { errorResponse } from "@/server/http/errors";
import { assertSameOrigin } from "@/server/http/origin";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: {
    params: Promise<{
      projectId: string;
    }>;
  },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor, session } = await requireApiActor(request);
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.FILE_READ,
    );
    requireProjectPermission(
      actor,
      projectId,
      PERMISSIONS.FILE_CONFIRM,
    );
    assertSameOrigin(request);

    const review: DocumentDiffManualReviewInput =
      await parseJsonBody(
        request,
        documentDiffManualReviewInputSchema,
      );
    const result = await submitDocumentDiffManualReview({
      actor,
      authSessionId: session.session.id,
      projectId,
      review,
      requestId,
    });

    return NextResponse.json(result, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
