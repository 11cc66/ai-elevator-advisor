import { prisma } from "@/server/prisma";

import {
  compareDocumentExtractions,
  type DocumentDiffFieldInput,
  type DocumentDiffReport,
} from "./document-diff";
import {
  loadDocumentDiffManualReviews,
  type DocumentDiffManualReviewView,
} from "./document-diff-manual-review-service";

export interface DocumentDiffCandidate {
  extractionId: string;
  fileId: string;
  fileVersionId: string;
  displayName: string;
  versionNumber: number;
  extractionVersion: number;
  completedAt: Date | null;
}

export interface DocumentDiffDocument {
  extractionId: string;
  fileId: string;
  fileVersionId: string;
  displayName: string;
  originalFilename: string;
  versionNumber: number;
  extractionVersion: number;
  provider: string;
  parserVersion: string | null;
  completedAt: Date | null;
  fieldCount: number;
}

type DocumentDiffLoadResult =
  | {
      state: "SELECT";
      candidates: DocumentDiffCandidate[];
    }
  | {
      state: "UNAVAILABLE";
      candidates: DocumentDiffCandidate[];
      message: string;
    }
  | {
      state: "READY";
      candidates: DocumentDiffCandidate[];
      baseline: DocumentDiffDocument;
      comparison: DocumentDiffDocument;
      report: DocumentDiffReport;
      manualReviews: Record<string, DocumentDiffManualReviewView>;
    };

const extractionSummarySelect = {
  id: true,
  extractionVersion: true,
  completedAt: true,
  fileVersionId: true,
  fileVersion: {
    select: {
      id: true,
      fileId: true,
      versionNumber: true,
      originalFilename: true,
      detectedMimeType: true,
      file: {
        select: {
          id: true,
          displayName: true,
          projectId: true,
        },
      },
    },
  },
} as const;

function candidateFromRow(row: {
  id: string;
  extractionVersion: number;
  completedAt: Date | null;
  fileVersionId: string;
  fileVersion: {
    fileId: string;
    versionNumber: number;
    file: {
      id: string;
      displayName: string;
    };
  };
}): DocumentDiffCandidate {
  return {
    extractionId: row.id,
    fileId: row.fileVersion.fileId,
    fileVersionId: row.fileVersionId,
    displayName: row.fileVersion.file.displayName,
    versionNumber: row.fileVersion.versionNumber,
    extractionVersion: row.extractionVersion,
    completedAt: row.completedAt,
  };
}

async function listCandidates(
  projectId: string,
): Promise<DocumentDiffCandidate[]> {
  const rows = await prisma.fileExtraction.findMany({
    where: {
      status: "COMPLETED",
      fileVersion: {
        detectedMimeType: "application/pdf",
        file: { projectId },
      },
    },
    orderBy: [
      { completedAt: "desc" },
      { extractionVersion: "desc" },
    ],
    select: extractionSummarySelect,
  });
  return rows.map(candidateFromRow);
}

async function loadExtraction(
  projectId: string,
  extractionId: string,
) {
  return prisma.fileExtraction.findFirst({
    where: {
      id: extractionId,
      fileVersion: {
        file: { projectId },
      },
    },
    select: {
      id: true,
      status: true,
      extractionVersion: true,
      provider: true,
      parserVersion: true,
      completedAt: true,
      outputCharacterCount: true,
      fileVersionId: true,
      fileVersion: {
        select: {
          id: true,
          fileId: true,
          versionNumber: true,
          originalFilename: true,
          detectedMimeType: true,
          file: {
            select: {
              id: true,
              displayName: true,
              projectId: true,
            },
          },
        },
      },
      fields: {
        orderBy: [{ fieldKey: "asc" }, { id: "asc" }],
        select: {
          id: true,
          fieldKey: true,
          fieldLabel: true,
          valueType: true,
          originalRawValue: true,
          originalNormalizedValue: true,
          unit: true,
          pageNumber: true,
          sourceText: true,
          sourceRefs: true,
          fieldClassification: true,
          initialStatus: true,
          customerConfirmable: true,
          requiresProfessionalReview: true,
          reviews: {
            orderBy: [{ reviewSequence: "asc" }],
            select: {
              reviewSequence: true,
              action: true,
              correctedRawValue: true,
              correctedNormalizedValue: true,
              note: true,
              statusAfterReview: true,
            },
          },
        },
      },
    },
  });
}

function documentIdentity(row: {
  id: string;
  extractionVersion: number;
  provider: string;
  parserVersion: string | null;
  completedAt: Date | null;
  fileVersionId: string;
  fileVersion: {
    fileId: string;
    versionNumber: number;
    originalFilename: string;
    file: {
      id: string;
      displayName: string;
    };
  };
  fields: unknown[];
}): DocumentDiffDocument {
  return {
    extractionId: row.id,
    fileId: row.fileVersion.fileId,
    fileVersionId: row.fileVersionId,
    displayName: row.fileVersion.file.displayName,
    originalFilename: row.fileVersion.originalFilename,
    versionNumber: row.fileVersion.versionNumber,
    extractionVersion: row.extractionVersion,
    provider: row.provider,
    parserVersion: row.parserVersion,
    completedAt: row.completedAt,
    fieldCount: row.fields.length,
  };
}

export async function loadDocumentDiff(input: {
  projectId: string;
  baselineExtractionId?: string;
  comparisonExtractionId?: string;
}): Promise<DocumentDiffLoadResult> {
  const candidates = await listCandidates(input.projectId);
  if (!input.baselineExtractionId && !input.comparisonExtractionId) {
    return { state: "SELECT", candidates };
  }
  if (
    !input.baselineExtractionId ||
    !input.comparisonExtractionId
  ) {
    return {
      state: "UNAVAILABLE",
      candidates,
      message: "请同时选择基准和对照两份 PDF。",
    };
  }
  if (input.baselineExtractionId === input.comparisonExtractionId) {
    return {
      state: "UNAVAILABLE",
      candidates,
      message: "基准和对照必须是不同的 PDF 识别版本。",
    };
  }

  const [baseline, comparison] = await Promise.all([
    loadExtraction(input.projectId, input.baselineExtractionId),
    loadExtraction(input.projectId, input.comparisonExtractionId),
  ]);
  if (!baseline || !comparison) {
    return {
      state: "UNAVAILABLE",
      candidates,
      message: "所选资料不存在、不属于当前项目或不是 PDF 文件。",
    };
  }
  if (
    baseline.fileVersion.detectedMimeType !== "application/pdf" ||
    comparison.fileVersion.detectedMimeType !== "application/pdf"
  ) {
    return {
      state: "UNAVAILABLE",
      candidates,
      message: "当前差异核对只支持 PDF 文件。",
    };
  }
  if (
    baseline.status !== "COMPLETED" ||
    comparison.status !== "COMPLETED"
  ) {
    return {
      state: "UNAVAILABLE",
      candidates,
      message: "至少一份资料的识别尚未完成，暂不能比较。",
    };
  }

  const report = compareDocumentExtractions({
    baselineFields: baseline.fields as DocumentDiffFieldInput[],
    comparisonFields: comparison.fields as DocumentDiffFieldInput[],
    baselineIncomplete:
      baseline.fields.length === 0 ||
      baseline.outputCharacterCount === 0,
    comparisonIncomplete:
      comparison.fields.length === 0 ||
      comparison.outputCharacterCount === 0,
  });
  const manualReviews = await loadDocumentDiffManualReviews({
    projectId: input.projectId,
    baselineExtractionId: input.baselineExtractionId,
    comparisonExtractionId: input.comparisonExtractionId,
  });

  return {
    state: "READY",
    candidates,
    baseline: documentIdentity(baseline),
    comparison: documentIdentity(comparison),
    report,
    manualReviews: Object.fromEntries(manualReviews),
  };
}
