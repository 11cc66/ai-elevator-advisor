import type {
  ExtractionFieldClassification,
  ExtractionFieldStatus,
} from "@prisma/client";

import { prisma } from "@/server/prisma";

import type { AdvisorChatAttachment } from "./advisor-chat-attachment-presentation";
import { deriveEffectiveFieldStatus } from "./field-review-policy";

interface AttachmentFieldSnapshot {
  fieldClassification: ExtractionFieldClassification;
  initialStatus: ExtractionFieldStatus;
  customerConfirmable: boolean;
  reviews: { statusAfterReview: ExtractionFieldStatus }[];
}

interface AttachmentExtractionSnapshot {
  id: string;
  status: string;
  fields: AttachmentFieldSnapshot[];
}

export const ADVISOR_CHAT_ATTACHMENT_LIMIT = 6;

export interface AdvisorChatAttachmentList {
  attachments: AdvisorChatAttachment[];
  totalCount: number;
}

export async function listAdvisorChatAttachments(
  projectId: string,
): Promise<AdvisorChatAttachmentList> {
  // The conversation attachment area belongs to the customer's own uploads.
  // Surveyor field photos and sales contract archives are internal uploads and
  // must not appear here (their recognition status is not customer-actionable).
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { customer: { select: { userId: true } } },
  });
  const customerUserId = project?.customer.userId ?? null;
  if (!customerUserId) {
    return { attachments: [], totalCount: 0 };
  }
  const where = { projectId, createdById: customerUserId, fulfillmentInternal: false };
  const [totalCount, files] = await Promise.all([
    prisma.file.count({ where }),
    prisma.file.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: ADVISOR_CHAT_ATTACHMENT_LIMIT,
      select: {
        id: true,
        displayName: true,
        createdAt: true,
        currentVersion: {
          select: {
            id: true,
            uploadStatus: true,
            validationStatus: true,
            malwareScanStatus: true,
            recognitionStatus: true,
            extractions: {
              orderBy: [{ extractionVersion: "desc" }],
              take: 1,
              select: {
                id: true,
                status: true,
                fields: {
                  select: {
                    fieldClassification: true,
                    initialStatus: true,
                    customerConfirmable: true,
                    reviews: {
                      orderBy: { reviewSequence: "desc" },
                      take: 1,
                      select: { statusAfterReview: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
  ]);

  const attachments = files.map((file) => {
    const version = file.currentVersion;
    const extraction = version?.extractions[0] ?? null;
    const detailHref = `/projects/${projectId}/files/${file.id}`;
    const extractionHref =
      version && extraction
        ? `/projects/${projectId}/files/${file.id}/versions/${version.id}/extractions/${extraction.id}`
        : null;

    const { status, pendingFieldCount } = deriveAttachmentStatus({
      version,
      extraction,
    });

    return {
      fileId: file.id,
      displayName: file.displayName,
      createdAt: file.createdAt.toISOString(),
      status,
      extractionHref,
      detailHref,
      pendingFieldCount,
    } satisfies AdvisorChatAttachment;
  });

  return { attachments, totalCount };
}

function deriveAttachmentStatus(input: {
  version:
    | {
        uploadStatus: string;
        validationStatus: string;
        malwareScanStatus: string;
        recognitionStatus: string;
        extractions: AttachmentExtractionSnapshot[];
      }
    | null;
  extraction: AttachmentExtractionSnapshot | null;
}): {
  status: AdvisorChatAttachment["status"];
  pendingFieldCount: number;
} {
  const { version, extraction } = input;

  if (!version) {
    return { status: "FAILED", pendingFieldCount: 0 };
  }

  if (
    version.uploadStatus === "FAILED" ||
    version.uploadStatus === "EXPIRED" ||
    version.validationStatus === "FAILED" ||
    version.validationStatus === "REJECTED" ||
    version.malwareScanStatus === "INFECTED" ||
    version.malwareScanStatus === "FAILED" ||
    version.recognitionStatus === "FAILED" ||
    version.recognitionStatus === "BLOCKED"
  ) {
    return { status: "FAILED", pendingFieldCount: 0 };
  }

  if (!extraction) {
    return version.recognitionStatus === "COMPLETED"
      ? { status: "NEEDS_MANUAL", pendingFieldCount: 0 }
      : { status: "RECOGNIZING", pendingFieldCount: 0 };
  }

  if (extraction.status === "FAILED") {
    return { status: "FAILED", pendingFieldCount: 0 };
  }
  if (extraction.status === "UNSUPPORTED") {
    return { status: "NEEDS_MANUAL", pendingFieldCount: 0 };
  }
  if (extraction.status !== "COMPLETED") {
    return { status: "RECOGNIZING", pendingFieldCount: 0 };
  }
  if (extraction.fields.length === 0) {
    return { status: "NEEDS_MANUAL", pendingFieldCount: 0 };
  }

  let pendingFieldCount = 0;
  let reviewedFieldCount = 0;
  let professionalFieldCount = 0;

  for (const field of extraction.fields) {
    const latestReview = field.reviews[0] ?? null;
    const effectiveStatus = deriveEffectiveFieldStatus({
      fieldClassification: field.fieldClassification,
      initialStatus: field.initialStatus,
      latestReviewStatus: latestReview?.statusAfterReview ?? null,
    });

    if (
      field.fieldClassification === "ORDINARY" &&
      field.customerConfirmable &&
      effectiveStatus === "EXTRACTED"
    ) {
      pendingFieldCount += 1;
    }
    if (
      effectiveStatus === "CUSTOMER_CONFIRMED" ||
      effectiveStatus === "CUSTOMER_REJECTED"
    ) {
      reviewedFieldCount += 1;
    }
    if (field.fieldClassification === "PROFESSIONAL") {
      professionalFieldCount += 1;
    }
  }

  if (pendingFieldCount > 0) {
    return { status: "PENDING_REVIEW", pendingFieldCount };
  }
  if (reviewedFieldCount > 0) {
    return { status: "REVIEWED", pendingFieldCount: 0 };
  }
  if (professionalFieldCount > 0) {
    return { status: "PROFESSIONAL_PENDING", pendingFieldCount: 0 };
  }
  return { status: "REVIEWED", pendingFieldCount: 0 };
}
