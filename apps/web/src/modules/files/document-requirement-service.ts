import type {
  InstallationScenario,
  RequirementDraft,
} from "@elevator/contracts";

import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

import {
  createConversation,
  createRequirementVersion,
  getLatestRequirement,
} from "@/modules/mvp/store";

import {
  buildRequirementDraftFromConfirmedDocumentFields,
  mergeConfirmedDocumentFieldsIntoRequirement,
  type ConfirmedDocumentField,
} from "./document-requirement-fields";

function sourceMatches(
  fields: RequirementDraft,
  extractionId: string,
  fingerprint: string,
): boolean {
  return (
    fields.fieldSources?._documentExtractionId === extractionId &&
    fields.fieldSources?._documentReviewFingerprint === fingerprint
  );
}

export async function createRequirementFromExtraction(input: {
  actorUserId: string;
  projectId: string;
  fileId: string;
  versionId: string;
  extractionId: string;
}) {
  const extraction = await prisma.fileExtraction.findFirst({
    where: {
      id: input.extractionId,
      fileVersionId: input.versionId,
      fileVersion: {
        fileId: input.fileId,
        file: {
          projectId: input.projectId,
        },
      },
    },
    select: {
      id: true,
      status: true,
      fileVersionId: true,
      fileVersion: {
        select: {
          fileId: true,
          versionNumber: true,
          file: {
            select: {
              project: {
                select: {
                  projectType: true,
                },
              },
            },
          },
        },
      },
      fields: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          fieldKey: true,
          originalRawValue: true,
          originalNormalizedValue: true,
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
              id: true,
              reviewSequence: true,
              action: true,
              statusAfterReview: true,
              correctedRawValue: true,
              correctedNormalizedValue: true,
              note: true,
              actorUserId: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });

  if (!extraction) {
    throw new AppError(
      "DOCUMENT_EXTRACTION_NOT_FOUND",
      "识别结果不存在或不属于当前项目文件版本。",
      404,
    );
  }
  if (extraction.status !== "COMPLETED") {
    throw new AppError(
      "DOCUMENT_EXTRACTION_NOT_READY",
      "文件识别尚未完成，不能生成需求草稿。",
      409,
    );
  }

  const projectType =
    extraction.fileVersion.file.project
      .projectType as InstallationScenario;
  const built = buildRequirementDraftFromConfirmedDocumentFields({
    projectType,
    fileId: extraction.fileVersion.fileId,
    versionId: extraction.fileVersionId,
    extractionId: extraction.id,
    fields:
      extraction.fields as ConfirmedDocumentField[],
  });
  if (built.confirmedOrdinaryCount === 0) {
    throw new AppError(
      "DOCUMENT_CONFIRMED_FIELDS_REQUIRED",
      "请先确认至少一项普通资料字段，再生成需求草稿。",
      409,
    );
  }

  const current = await getLatestRequirement(input.projectId);
  if (
    current &&
    sourceMatches(
      current.fields,
      extraction.id,
      built.fingerprint,
    )
  ) {
    const conversationId =
      current.conversationId ??
      (
        await createConversation({
          projectId: input.projectId,
          userId: input.actorUserId,
        })
      ).id;
    return { requirement: current, conversationId };
  }

  const conversationId =
    current?.conversationId ??
    (
      await createConversation({
        projectId: input.projectId,
        userId: input.actorUserId,
      })
    ).id;
  const mergedFields = mergeConfirmedDocumentFieldsIntoRequirement({
    current: current?.fields ?? null,
    document: built.fields,
  });
  const requirement = await createRequirementVersion({
    projectId: input.projectId,
    conversationId,
    installationScenario: projectType,
    fields: mergedFields,
    missingFields: mergedFields.missingFields,
    createdById: input.actorUserId,
    source: "USER_EDIT",
    expectedVersion: current?.version,
  });

  return { requirement, conversationId };
}
