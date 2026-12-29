import type {
  SignedContractArchiveCreateInput,
  SignedContractArchivePublishInput,
} from "@elevator/contracts";

import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

import { loadSalesQuoteConfirmationState } from "./quote-draft-service";
import {
  newSalesCommandRequestId,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "./sales-command-claim";
import { loadControlledSalesHandoffs } from "./sales-command-read";

export type SignedContractArchiveStatus = "DRAFT" | "PUBLISHED" | "SUPERSEDED";

export interface SignedContractArchiveRecord {
  id: string;
  projectId: string;
  handoffId: string;
  quoteConfirmationId: string;
  quotePublicationId: string;
  quoteVersionId: string;
  fileId: string;
  fileVersionId: string;
  displayName: string;
  note: string | null;
  status: SignedContractArchiveStatus;
  archiveVersion: number;
  uploadedByUserId: string;
  uploadedByName: string;
  uploadedAt: Date;
  publishedByUserId: string | null;
  publishedByName: string | null;
  publishedAt: Date | null;
}

function toStatus(value: string): SignedContractArchiveStatus {
  if (value === "PUBLISHED" || value === "SUPERSEDED") {
    return value;
  }
  return "DRAFT";
}

async function loadUserNames(
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) {
    return new Map();
  }
  const users = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true, username: true, displayUsername: true },
  });
  return new Map(
    users.map((user) => [
      user.id,
      user.name || user.displayUsername || user.username || user.id,
    ]),
  );
}

export async function assertAssignedSalesHandoff(input: {
  actor: Actor;
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
  projectId: string;
  handoffId: string;
}): Promise<void> {
  await requireAssignedHandoff(input);
}

export async function loadSignedContractArchives(input: {
  projectId: string;
  handoffId?: string;
}): Promise<SignedContractArchiveRecord[]> {
  const rows = await prisma.signedContractArchive.findMany({
    where: {
      projectId: input.projectId,
      ...(input.handoffId ? { handoffId: input.handoffId } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (rows.length === 0) {
    return [];
  }
  const names = await loadUserNames(
    rows.flatMap((row) => [row.uploadedByUserId, row.publishedByUserId]),
  );
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    handoffId: row.handoffId,
    quoteConfirmationId: row.quoteConfirmationId,
    quotePublicationId: row.quotePublicationId,
    quoteVersionId: row.quoteVersionId,
    fileId: row.fileId,
    fileVersionId: row.fileVersionId,
    displayName: row.displayName,
    note: row.note,
    status: toStatus(row.status),
    archiveVersion: row.archiveVersion,
    uploadedByUserId: row.uploadedByUserId,
    uploadedByName: names.get(row.uploadedByUserId) ?? "销售",
    uploadedAt: row.uploadedAt,
    publishedByUserId: row.publishedByUserId,
    publishedByName: row.publishedByUserId
      ? names.get(row.publishedByUserId) ?? "销售"
      : null,
    publishedAt: row.publishedAt,
  }));
}

async function requireAssignedHandoff(input: {
  actor: Actor;
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
  projectId: string;
  handoffId: string;
}) {
  const handoffs = await loadControlledSalesHandoffs({
    actorUserId: input.identity.actorUserId,
    authSessionId: input.identity.authSessionId,
    requestId: newSalesCommandRequestId(),
    config: input.config,
  });
  const handoff = handoffs.find(
    (item) => item.id === input.handoffId && item.projectId === input.projectId,
  );
  if (!handoff) {
    throw new AppError("SALES_HANDOFF_NOT_FOUND", "工单不存在或无权访问。", 404);
  }
  if (handoff.assignedToId !== input.actor.userId) {
    throw new AppError(
      "SALES_HANDOFF_NOT_ASSIGNED",
      "只有当前负责销售可以归档或发布已签合同。",
      403,
    );
  }
  if (handoff.status === "CLOSED") {
    throw new AppError("SALES_HANDOFF_CLOSED", "销售交接已关闭，不能继续归档。", 409);
  }
  return handoff;
}

async function requireCurrentConfirmation(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
  projectId: string;
  handoffId: string;
  confirmationId: string;
}) {
  const state = await loadSalesQuoteConfirmationState({
    identity: {
      actorUserId: input.identity.actorUserId,
      authSessionId: input.identity.authSessionId,
      requestId: newSalesCommandRequestId(),
    },
    config: input.config,
  });
  if (state.state !== "AVAILABLE") {
    throw new AppError(
      "QUOTE_CONFIRMATION_UNAVAILABLE",
      "客户报价确认记录暂不可用，请稍后重试。",
      503,
    );
  }
  const confirmation = state.confirmations.find(
    (item) => item.confirmationId === input.confirmationId,
  );
  if (
    !confirmation ||
    confirmation.projectId !== input.projectId ||
    confirmation.handoffId !== input.handoffId
  ) {
    throw new AppError(
      "SIGNED_CONTRACT_CONFIRMATION_NOT_FOUND",
      "找不到对应的客户确认记录。",
      404,
    );
  }
  if (confirmation.contextState !== "CURRENT") {
    throw new AppError(
      "SIGNED_CONTRACT_CONFIRMATION_STALE",
      "该客户确认已不是当前版本，请刷新页面后重新归档。",
      409,
    );
  }
  return confirmation;
}

export async function createSignedContractArchive(input: {
  actor: Actor;
  identity: SalesCommandIdentity;
  data: SignedContractArchiveCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<{ archive: SignedContractArchiveRecord; replayed: boolean }> {
  requireProjectPermission(input.actor, input.data.projectId, PERMISSIONS.SALES_MANAGE);
  await requireAssignedHandoff({
    actor: input.actor,
    identity: input.identity,
    config: input.config,
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
  });
  const confirmation = await requireCurrentConfirmation({
    identity: input.identity,
    config: input.config,
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
    confirmationId: input.data.quoteConfirmationId,
  });
  const [file, version] = await Promise.all([
    prisma.file.findFirst({
      where: { id: input.data.fileId, projectId: input.data.projectId, fulfillmentInternal: false },
    }),
    prisma.fileVersion.findFirst({
      where: {
        id: input.data.fileVersionId,
        fileId: input.data.fileId,
        uploadStatus: "UPLOADED",
        fulfillmentInternal: false,
      },
    }),
  ]);
  if (!file || !version) {
    throw new AppError(
      "SIGNED_CONTRACT_ATTACHMENT_INVALID",
      "已签合同附件必须是当前项目已上传完成的文件版本。",
      400,
    );
  }
  if (version.uploadedById !== input.actor.userId) {
    throw new AppError(
      "SIGNED_CONTRACT_ATTACHMENT_OWNER_INVALID",
      "只能归档由当前账号上传的已签合同附件。",
      403,
    );
  }
  const existing = await prisma.signedContractArchive.findFirst({
    where: {
      projectId: input.data.projectId,
      fileVersionId: input.data.fileVersionId,
    },
  });
  if (existing) {
    const records = await loadSignedContractArchives({
      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
    });
    const record = records.find((item) => item.id === existing.id);
    if (record) {
      return { archive: record, replayed: true };
    }
  }
  const latest = await prisma.signedContractArchive.findFirst({
    where: {
      projectId: input.data.projectId,
      quoteConfirmationId: confirmation.confirmationId,
    },
    orderBy: { archiveVersion: "desc" },
  });
  const created = await prisma.signedContractArchive.create({
    data: {

      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
      quoteConfirmationId: confirmation.confirmationId,
      quotePublicationId: confirmation.publicationId,
      quoteVersionId: confirmation.versionId,
      fileId: input.data.fileId,
      fileVersionId: input.data.fileVersionId,
      displayName: input.data.displayName,
      note: input.data.note ?? null,
      status: "DRAFT",
      archiveVersion: (latest?.archiveVersion ?? 0) + 1,
      uploadedByUserId: input.actor.userId,
      uploadedAt: new Date(),
    },
  });
  const records = await loadSignedContractArchives({
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
  });
  const record = records.find((item) => item.id === created.id);
  if (!record) {
    throw new AppError("SIGNED_CONTRACT_ARCHIVE_UNKNOWN", "归档记录没有返回。", 503);
  }
  return { archive: record, replayed: false };
}

export async function publishSignedContractArchive(input: {
  actor: Actor;
  identity: SalesCommandIdentity;
  data: SignedContractArchivePublishInput;
  config: SalesCommandSigningConfig;
}): Promise<SignedContractArchiveRecord> {
  requireProjectPermission(input.actor, input.data.projectId, PERMISSIONS.SALES_MANAGE);
  await requireAssignedHandoff({
    actor: input.actor,
    identity: input.identity,
    config: input.config,
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
  });
  const archive = await prisma.signedContractArchive.findFirst({
    where: {
      id: input.data.archiveId,
      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
    },
  });
  if (!archive) {
    throw new AppError("SIGNED_CONTRACT_ARCHIVE_NOT_FOUND", "归档记录不存在。", 404);
  }
  if (archive.status === "PUBLISHED") {
    const records = await loadSignedContractArchives({
      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
    });
    const record = records.find((item) => item.id === archive.id);
    if (record) {
      return record;
    }
  }
  if (archive.status !== "DRAFT") {
    throw new AppError(
      "SIGNED_CONTRACT_ARCHIVE_NOT_DRAFT",
      "只有草稿状态的归档可以发布。",
      409,
    );
  }
  await requireCurrentConfirmation({
    identity: input.identity,
    config: input.config,
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
    confirmationId: archive.quoteConfirmationId,
  });
  const now = new Date();
  await prisma.$transaction([
    prisma.signedContractArchive.updateMany({
      where: {
        projectId: input.data.projectId,
        quoteConfirmationId: archive.quoteConfirmationId,
        status: "PUBLISHED",
        id: { not: archive.id },
      },
      data: { status: "SUPERSEDED" },
    }),
    prisma.signedContractArchive.update({
      where: { id: archive.id },
      data: {
        status: "PUBLISHED",
        publishedByUserId: input.actor.userId,
        publishedAt: now,
      },
    }),
  ]);
  const records = await loadSignedContractArchives({
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
  });
  const record = records.find((item) => item.id === archive.id);
  if (!record) {
    throw new AppError("SIGNED_CONTRACT_ARCHIVE_UNKNOWN", "归档记录没有返回。", 503);
  }
  return record;
}

export async function loadPublishedSignedContractsForCustomer(
  projectId: string,
): Promise<SignedContractArchiveRecord[]> {
  const all = await loadSignedContractArchives({ projectId });
  return all.filter((item) => item.status === "PUBLISHED");
}
