import type {
  DocumentDiffManualReviewInput,
  DocumentDiffManualReviewStatus,
} from "@elevator/contracts";
import {
  Prisma,
  type DocumentDiffManualReviewStatus as DatabaseReviewStatus,
  type PrismaClient,
} from "@prisma/client";

import type { Actor } from "@/modules/access/actor";
import { appendAuditLog } from "@/modules/audit/log";
import {
  executeSalesHandoffReviewLockCommand,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

const REVIEW_TRANSACTION_ATTEMPTS = 3;
const REVIEW_RETRY_DELAY_MS = 10;

export interface DocumentDiffManualReviewView {
  id: string;
  fieldKey: string;
  revision: number;
  reviewStatus: DocumentDiffManualReviewStatus;
  note: string | null;
  actorUserId: string;
  actorName: string;
  createdAt: string;
}

export interface DocumentDiffManualReviewHistory {
  rows: DocumentDiffManualReviewView[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

function isRetryableReviewTransactionError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  ) {
    return true;
  }

  const message =
    error instanceof Error ? error.message : "";

  return (
    /(?:^|[^0-9])(?:40001|40P01)(?:[^0-9]|$)/.test(message) &&
    (error instanceof Prisma.PrismaClientKnownRequestError ||
      error instanceof Prisma.PrismaClientUnknownRequestError)
  );
}

function toView(row: {
  id: string;
  fieldKey: string;
  revision: number;
  reviewStatus: DatabaseReviewStatus;
  note: string | null;
  actorUserId: string;
  createdAt: Date;
  actor: {
    name: string;
  };
}): DocumentDiffManualReviewView {
  return {
    id: row.id,
    fieldKey: row.fieldKey,
    revision: row.revision,
    reviewStatus: row.reviewStatus,
    note: row.note,
    actorUserId: row.actorUserId,
    actorName: row.actor.name,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function loadDocumentDiffManualReviews(input: {
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  database?: PrismaClient;
}): Promise<Map<string, DocumentDiffManualReviewView>> {
  const database = input.database ?? prisma;
  const rows = await database.documentDiffManualReview.findMany({
    where: {
      projectId: input.projectId,
      baselineExtractionId: input.baselineExtractionId,
      comparisonExtractionId: input.comparisonExtractionId,
    },
    orderBy: [{ fieldKey: "asc" }, { revision: "desc" }],
    select: {
      id: true,
      fieldKey: true,
      revision: true,
      reviewStatus: true,
      note: true,
      actorUserId: true,
      createdAt: true,
      actor: {
        select: {
          name: true,
        },
      },
    },
  });

  const latestByFieldKey = new Map<
    string,
    DocumentDiffManualReviewView
  >();
  for (const row of rows) {
    if (!latestByFieldKey.has(row.fieldKey)) {
      latestByFieldKey.set(row.fieldKey, toView(row));
    }
  }
  return latestByFieldKey;
}

export async function loadDocumentDiffManualReviewHistory(input: {
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  fieldKey: string;
  page?: number;
  pageSize?: number;
  database?: PrismaClient;
}): Promise<DocumentDiffManualReviewHistory> {
  const database = input.database ?? prisma;
  const pageSize = Math.min(
    50,
    Math.max(1, Math.trunc(input.pageSize ?? 10)),
  );
  const requestedPage = Math.max(
    1,
    Math.trunc(input.page ?? 1),
  );
  const where = {
    projectId: input.projectId,
    baselineExtractionId: input.baselineExtractionId,
    comparisonExtractionId: input.comparisonExtractionId,
    fieldKey: input.fieldKey,
  } as const;
  const total = await database.documentDiffManualReview.count({
    where,
  });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const rows = await database.documentDiffManualReview.findMany({
    where,
    orderBy: {
      revision: "desc",
    },
    skip: (page - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      fieldKey: true,
      revision: true,
      reviewStatus: true,
      note: true,
      actorUserId: true,
      createdAt: true,
      actor: {
        select: {
          name: true,
        },
      },
    },
  });

  return {
    rows: rows.map(toView),
    page,
    pageSize,
    total,
    totalPages,
  };
}

async function requireExactExtractionPair(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    baselineExtractionId: string;
    comparisonExtractionId: string;
    fieldKey: string;
  },
): Promise<void> {
  const select = {
    id: true,
    fields: {
      where: {
        fieldKey: input.fieldKey,
      },
      select: {
        id: true,
      },
      take: 1,
    },
  } as const;
  const [baseline, comparison] = await Promise.all([
    tx.fileExtraction.findFirst({
      where: {
        id: input.baselineExtractionId,
        status: "COMPLETED",
        fileVersion: {
          detectedMimeType: "application/pdf",
          file: {
            projectId: input.projectId,
          },
        },
      },
      select,
    }),
    tx.fileExtraction.findFirst({
      where: {
        id: input.comparisonExtractionId,
        status: "COMPLETED",
        fileVersion: {
          detectedMimeType: "application/pdf",
          file: {
            projectId: input.projectId,
          },
        },
      },
      select,
    }),
  ]);

  if (!baseline || !comparison) {
    throw new AppError(
      "DOCUMENT_DIFF_REVIEW_TARGET_NOT_FOUND",
      "所选识别版本不存在或不属于当前项目。",
      404,
    );
  }

  if (baseline.fields.length === 0 && comparison.fields.length === 0) {
    throw new AppError(
      "DOCUMENT_DIFF_REVIEW_FIELD_NOT_FOUND",
      "该字段不属于当前识别版本组合。",
      404,
    );
  }
}

export async function submitDocumentDiffManualReview(input: {
  actor: Actor;
  authSessionId: string;
  projectId: string;
  review: DocumentDiffManualReviewInput;
  requestId: string;
  database?: PrismaClient;
  transactionIsolationLevel?: Prisma.TransactionIsolationLevel;
}) {
  const database = input.database ?? prisma;
  const commandConfig = readSalesCommandSigningConfig();
  if (!commandConfig) {
    throw new AppError(
      "SALES_COMMAND_NOT_CONFIGURED",
      "人工核对写入锁尚未配置。",
      503,
    );
  }
  const runTransaction = database.$transaction.bind(database) as <T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: {
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ) => Promise<T>;

  for (
    let attempt = 1;
    attempt <= REVIEW_TRANSACTION_ATTEMPTS;
    attempt += 1
  ) {
    try {
      return await runTransaction(
        async (tx) => {
          await executeSalesHandoffReviewLockCommand({
            identity: {
              actorUserId: input.actor.userId,
              authSessionId: input.authSessionId,
              requestId: input.requestId,
            },
            projectId: input.projectId,
            baselineExtractionId:
              input.review.baselineExtractionId,
            comparisonExtractionId:
              input.review.comparisonExtractionId,
            fieldKey: input.review.fieldKey,
            config: commandConfig,
            database: tx,
          });

          await requireExactExtractionPair(tx, {
            projectId: input.projectId,
            baselineExtractionId:
              input.review.baselineExtractionId,
            comparisonExtractionId:
              input.review.comparisonExtractionId,
            fieldKey: input.review.fieldKey,
          });

          const latest =
            await tx.documentDiffManualReview.findFirst({
              where: {
                projectId: input.projectId,
                baselineExtractionId:
                  input.review.baselineExtractionId,
                comparisonExtractionId:
                  input.review.comparisonExtractionId,
                fieldKey: input.review.fieldKey,
              },
              orderBy: {
                revision: "desc",
              },
              select: {
                revision: true,
                reviewStatus: true,
                note: true,
              },
            });
          const latestRevision = latest?.revision ?? 0;

          if (input.review.expectedRevision !== latestRevision) {
            throw new AppError(
              "DOCUMENT_DIFF_REVIEW_STALE",
              "人工核对记录已更新，请刷新页面后重试。",
              409,
            );
          }

          const revision = latestRevision + 1;
          const saved =
            await tx.documentDiffManualReview.create({
              data: {
                projectId: input.projectId,
                baselineExtractionId:
                  input.review.baselineExtractionId,
                comparisonExtractionId:
                  input.review.comparisonExtractionId,
                fieldKey: input.review.fieldKey,
                revision,
                reviewStatus: input.review.reviewStatus,
                note: input.review.note ?? null,
                actorUserId: input.actor.userId,
              },
              select: {
                id: true,
                fieldKey: true,
                revision: true,
                reviewStatus: true,
                note: true,
                actorUserId: true,
                createdAt: true,
                actor: {
                  select: {
                    name: true,
                  },
                },
              },
            });

          await appendAuditLog(tx, {
            actorUserId: input.actor.userId,
            action: "document_diff.manual_review.recorded",
            objectType: "DocumentDiffManualReview",
            objectId: saved.id,
            requestId: input.requestId,
            oldValue: {
              revision: latestRevision,
              reviewStatus: latest?.reviewStatus ?? null,
              note: latest?.note ?? null,
            },
            newValue: {
              projectId: input.projectId,
              baselineExtractionId:
                input.review.baselineExtractionId,
              comparisonExtractionId:
                input.review.comparisonExtractionId,
              fieldKey: input.review.fieldKey,
              revision,
              reviewStatus: input.review.reviewStatus,
              note: input.review.note ?? null,
            },
          });

          return {
            review: toView(saved),
          };
        },
        input.transactionIsolationLevel
          ? {
              isolationLevel:
                input.transactionIsolationLevel,
            }
          : undefined,
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new AppError(
          "DOCUMENT_DIFF_REVIEW_CONFLICT",
          "人工核对记录发生并发更新，请刷新页面后重试。",
          409,
        );
      }

      if (isRetryableReviewTransactionError(error)) {
        if (attempt < REVIEW_TRANSACTION_ATTEMPTS) {
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              REVIEW_RETRY_DELAY_MS * attempt,
            ),
          );
          continue;
        }

        throw new AppError(
          "DOCUMENT_DIFF_REVIEW_CONFLICT",
          "人工核对记录并发更新，请刷新页面后重试。",
          409,
        );
      }

      throw error;
    }
  }

  throw new AppError(
    "DOCUMENT_DIFF_REVIEW_CONFLICT",
    "人工核对记录并发更新，请刷新页面后重试。",
    409,
  );
}
