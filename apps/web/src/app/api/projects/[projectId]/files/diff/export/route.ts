import { NextResponse } from "next/server";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { requireApiActor } from "@/modules/auth/api-session";
import { createDocumentDiffCsv } from "@/modules/files/document-diff-csv";
import { loadDocumentDiff } from "@/modules/files/document-diff-service";
import { AppError, errorResponse } from "@/server/http/errors";
import { getRequestId } from "@/server/http/request-id";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const requestId = getRequestId(request);
  try {
    const { projectId } = await context.params;
    const { actor } = await requireApiActor(request);
    requireProjectPermission(actor, projectId, PERMISSIONS.FILE_READ);

    const searchParams = new URL(request.url).searchParams;
    const baselineExtractionId = searchParams.get("baseline")?.trim();
    const comparisonExtractionId = searchParams.get("comparison")?.trim();
    if (!baselineExtractionId || !comparisonExtractionId) {
      throw new AppError(
        "DIFF_EXPORT_SELECTION_REQUIRED",
        "请同时提供基准和对照 PDF 识别版本。",
        400,
      );
    }

    const result = await loadDocumentDiff({
      projectId,
      baselineExtractionId,
      comparisonExtractionId,
    });
    if (result.state !== "READY") {
      throw new AppError(
        "DIFF_EXPORT_UNAVAILABLE",
        result.state === "UNAVAILABLE"
          ? result.message
          : "尚未选择可导出的差异结果。",
        result.state === "UNAVAILABLE" &&
          result.message.includes("识别尚未完成")
          ? 409
          : 404,
      );
    }

    const csv = createDocumentDiffCsv(result.report);
    const filename = "两版PDF差异完整清单.csv";
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition":
          `attachment; filename="pdf-diff-complete.csv"; ` +
          `filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Content-Type": "text/csv; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
