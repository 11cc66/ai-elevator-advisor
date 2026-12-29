import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { appendAuditLog } from "@/modules/audit/log";
import { prisma } from "@/server/prisma";
import { AppError } from "@/server/http/errors";
import { applyAction, qualified, stages, stateSchema, type Action, type State } from "./model";
import type { FulfillmentUploadScope } from "@/modules/files/upload-service";
import { fulfillmentAttachmentsEnabled } from "./attachment-mode";
import { describeFulfillment } from "./presentation";

const contextDenied = () => new AppError("FULFILLMENT_FORBIDDEN", "当前账号无权处理此项目或任务。", 403);

export async function loadCustomerFulfillmentSummary(actor: Actor, projectId: string, archiveId: string) {
  if (!canAccessProject(actor, projectId, PERMISSIONS.PROJECT_READ)) return null;
  const project = await prisma.project.findFirst({
    where: { id: projectId, dataClassification: "DEMO_MOCK", customer: { userId: actor.userId } },
    select: { id: true },
  });
  if (!project) return null;
  const row = await prisma.projectFulfillment.findFirst({ where: { projectId, archiveId }, select: { state: true } });
  if (!row) return null;
  const state = stateSchema.parse(row.state);
  return describeFulfillment(state, state.tickets.filter((ticket) => ticket.requesterId === actor.userId));
}
const conflict = () => new AppError("FULFILLMENT_VERSION_CONFLICT", "项目已经更新，请刷新后重试。", 409);
const managerKinds = new Set(["plan","assign","advance","pause","resume","delay","reviewer","deliver","dispatch","publish","withdrawAttachment"]);

export type AttachmentAction = "work" | "submit" | "review" | "deliver" | "resolve";

function attachmentScope(
  state: State, actorId: string, manager: boolean, version: number, kind: AttachmentAction, ticketId?: string,
): FulfillmentUploadScope {
  const task = state.tasks[String(state.stage)];
  const constructionOpen = state.status === "施工中" || state.status === "退回整改";
  switch (kind) {
    case "work":
      if (constructionOpen && task?.engineerId === actorId && (!task.completedOn || state.status === "退回整改")) {
        return { purpose: "CONSTRUCTION_TASK", target: String(state.stage), expectedVersion: version };
      }
      break;
    case "submit":
      if (constructionOpen && task?.engineerId === actorId && task.completedOn && state.stage === stages.length - 1 &&
          state.reviewerId && state.reviewerId !== actorId) {
        return { purpose: "ACCEPTANCE_SUBMISSION", target: String(state.reportVersion + 1), expectedVersion: version };
      }
      break;
    case "review":
      if (state.status === "待验收" && state.reviewerId === actorId && state.submittedBy !== actorId &&
          qualified(state, actorId, "REVIEWER") && !Object.values(state.tasks).some((entry) => entry.engineerId === actorId)) {
        return { purpose: "ACCEPTANCE_REVIEW", target: String(state.reportVersion), expectedVersion: version };
      }
      break;
    case "deliver":
      if (manager && state.status === "待交付") {
        return { purpose: "DELIVERY", target: "DELIVERY", expectedVersion: version };
      }
      break;
    case "resolve": {
      const ticket = state.tickets.find((item) => item.id === ticketId);
      if (state.status === "已交付" && ticket?.assigneeId === actorId && ticket.status === "处理中" && ticket.arrivedOn &&
          qualified(state, actorId, "MAINTAINER")) {
        return { purpose: "MAINTENANCE_TICKET", target: ticket.id, expectedVersion: version };
      }
      break;
    }
  }
  throw contextDenied();
}

export async function authorizeAttachmentUpload(
  actor: Actor, projectId: string, expectedVersion: number,
  kind: AttachmentAction, ticketId?: string,
) {
  const project = await getProject(prisma, projectId);
  const row = await prisma.projectFulfillment.findUnique({ where: { projectId } });
  if (!row || project.customer.userId === actor.userId) throw contextDenied();
  const manager = isAdmin(actor, projectId) || await isOwner(prisma, actor, projectId, row.archiveId, row.ownerId);
  if (row.version !== expectedVersion) throw conflict();
  const scope = attachmentScope(stateSchema.parse(row.state), actor.userId, manager, row.version, kind, ticketId);
  if (kind === "review" && await prisma.fulfillmentEvent.findFirst({
    where: { projectId, actorId: actor.userId, action: { in: ["work", "submit"] } },
    select: { sequence: true },
  })) throw contextDenied();
  return scope;
}

const attachmentKindByPurpose = {
  CONSTRUCTION_TASK: "work",
  ACCEPTANCE_SUBMISSION: "submit",
  ACCEPTANCE_REVIEW: "review",
  DELIVERY: "deliver",
  MAINTENANCE_TICKET: "resolve",
} satisfies Record<FulfillmentUploadScope["purpose"], AttachmentAction>;

export async function authorizeAttachmentCompletion(actor: Actor, projectId: string, intentId: string) {
  const intent = await prisma.fileUploadIntent.findFirst({
    where: { id: intentId, projectId, uploadedById: actor.userId },
    select: { fulfillmentPurpose: true, fulfillmentTarget: true, fulfillmentExpectedVersion: true },
  });
  if (!intent?.fulfillmentPurpose || !intent.fulfillmentExpectedVersion || !intent.fulfillmentTarget) throw contextDenied();
  const scope = await authorizeAttachmentUpload(actor, projectId, intent.fulfillmentExpectedVersion,
    attachmentKindByPurpose[intent.fulfillmentPurpose], intent.fulfillmentTarget);
  if (scope.purpose !== intent.fulfillmentPurpose || scope.target !== intent.fulfillmentTarget) throw conflict();
}

async function getProject(tx: Prisma.TransactionClient, projectId: string) {
  const project = await tx.project.findFirst({
    where: { id: projectId, dataClassification: "DEMO_MOCK" },
    select: { id: true, name: true, customer: { select: { userId: true } } },
  });
  if (!project) throw contextDenied();
  return project;
}

function isAdmin(actor: Actor, projectId: string) {
  return canAccessProject(actor, projectId, PERMISSIONS.PROJECT_MANAGE);
}

async function isOwner(
  tx: Prisma.TransactionClient, actor: Actor, projectId: string, archiveId: string, ownerId: string,
) {
  if (actor.userId !== ownerId || !canAccessProject(actor, projectId, PERMISSIONS.SALES_MANAGE)) return false;
  return (await loadBasis(tx, actor.userId, projectId, archiveId, false))?.ownerId === actor.userId;
}

async function loadBasis(tx: Prisma.TransactionClient, userId: string, projectId: string, archiveId: string, current: boolean) {
  const [row] = await tx.$queryRaw<Array<State["basis"] & { ownerId: string }>>`
    SELECT * FROM sales_command.fulfillment_contract_basis(${userId}, ${projectId}, ${archiveId}, ${current})
  `;
  return row;
}

function participant(state: State, userId: string) {
  return state.reviewerId === userId || Object.values(state.tasks).some((task) => task.engineerId === userId) ||
    state.equipment?.maintainerId === userId || state.tickets.some((ticket) => ticket.assigneeId === userId);
}

export async function runFulfillment(
  actor: Actor, projectId: string, expectedVersion: number, requestId: string, action: Action,
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const project = await getProject(tx, projectId);
      const row = await tx.projectFulfillment.findUnique({ where: { projectId } });
      const admin = isAdmin(actor, projectId);
      const customer = project.customer.userId === actor.userId;
      const state = row ? stateSchema.parse(row.state) : null;
      const owner = row ? await isOwner(tx, actor, projectId, row.archiveId, row.ownerId) : false;
      if (action.kind === "start") {
        const archive = await tx.signedContractArchive.findFirst({
          where: { id: action.archiveId, projectId, status: "PUBLISHED", publishedAt: { not: null } },
        });
        if (!archive || customer) throw contextDenied();
        const linked = await loadBasis(tx, actor.userId, projectId, archive.id, false);
        if (!linked) throw contextDenied();
        if (row) {
          if (row.archiveId === archive.id && await replay(tx, projectId, requestId, actor.userId, action)) {
            return { version: row.version };
          }
          throw conflict();
        }
        if (expectedVersion !== 0) throw conflict();
        const current = await loadBasis(tx, actor.userId, projectId, archive.id, true);
        if (!current) throw conflict();
        const file = await tx.fileVersion.findFirst({
          where: { id: archive.fileVersionId, fileId: archive.fileId, file: { projectId }, finalizedAt: { not: null } },
          select: { id: true },
        });
        if (!file) throw conflict();
        const { ownerId, ...basis } = current;
        if (!basis.configuration) throw new AppError("FULFILLMENT_CONFIGURATION_REQUIRED", "请先归档绑定明确配置的已确认报价。", 409);
        const initial: State = {
          stage: 0, status: "施工中", plan: null, qualifications: [], tasks: {}, reportVersion: 0,
          submittedBy: null, reviewerId: null, equipment: null, tickets: [],
          basis,
        };
        await tx.projectFulfillment.create({
          data: { projectId, archiveId: archive.id, ownerId, version: 1, state: initial },
        });
        await record(tx, projectId, 1, actor.userId, requestId, action, null, 0);
        return { version: 1 };
      }
      if (!row || !state) throw contextDenied();
      if (action.kind === "qualify") {
        if (!admin || customer) throw contextDenied();
        const person = await tx.user.findFirst({
          where: { id: action.person, emailVerified: true, customerProfile: { is: null },
            accounts: { some: { providerId: "credential" } } },
          select: { id: true },
        });
        if (!person) throw contextDenied();
      } else if (managerKinds.has(action.kind)) {
        if (!owner && !admin) throw contextDenied();
      } else if (action.kind === "request" || action.kind === "close") {
        if (!customer) throw contextDenied();
      } else if (customer || !participant(state, actor.userId)) {
        throw contextDenied();
      }

      if (await replay(tx, projectId, requestId, actor.userId, action)) return { version: row.version };
      if (expectedVersion !== row.version) throw conflict();
      const taskStage = state.stage;
      const reviewerIdAtDecision = state.reviewerId;
      if (action.kind === "review" || action.kind === "reviewer") {
        const reviewerId = action.kind === "reviewer" ? action.person : actor.userId;
        const priorWork = await tx.fulfillmentEvent.findFirst({
          where: { projectId, actorId: reviewerId, action: { in: ["work", "submit"] } },
          select: { sequence: true },
        });
        if (priorWork) throw contextDenied();
      }
      let internalIds: string[] = [];
      if ("files" in action && action.files.length) {
        const ids = [...new Set(action.files)];
        if (ids.length !== action.files.length) throw conflict();
        const scope = action.kind === "request" ? null :
          attachmentScope(state, actor.userId, owner || admin, row.version, action.kind,
            action.kind === "resolve" ? action.ticketId : undefined);
        if (scope && !fulfillmentAttachmentsEnabled()) throw contextDenied();
        if (!scope && !canAccessProject(actor, projectId, PERMISSIONS.FILE_READ)) throw contextDenied();
        const count = await tx.fileVersion.count({
          where: { id: { in: ids }, finalizedAt: { not: null }, uploadStatus: "UPLOADED", validationStatus: "PASSED", integrityStatus: { not: "FAILED" },
            uploadedById: actor.userId, file: { projectId }, fulfillmentInternal: Boolean(scope),
            ...(scope ? {
              fulfillmentAttachment: null, malwareScanStatus: "CLEAN",
              uploadIntent: { projectId, uploadedById: actor.userId, fulfillmentPurpose: scope.purpose,
                fulfillmentTarget: scope.target, fulfillmentExpectedVersion: row.version },
            } : {}) },
        });
        if (count !== ids.length) throw contextDenied();
        if (scope) internalIds = ids;
      }

      let publicText: string | null = null;
      if (action.kind === "publish") {
        const source = await tx.fulfillmentEvent.findFirst({
          where: { projectId, sequence: action.sequence, action: { in: ["work", "submit", "review", "deliver", "resolve", "delay", "pause", "resume"] } },
          select: { sequence: true },
        });
        if (!source) throw conflict();
        if (action.attachmentVersionId) {
          if (!fulfillmentAttachmentsEnabled()) throw contextDenied();
          const link = await tx.fulfillmentAttachment.findUnique({ where: { versionId: action.attachmentVersionId } });
          if (!link || link.projectId !== projectId || link.eventSequence !== action.sequence) throw contextDenied();
          if ((await attachmentPublication(tx, projectId, action.attachmentVersionId))?.action === "publish") throw conflict();
        }
        publicText = action.text;
      }
      if (action.kind === "withdrawAttachment" && (!fulfillmentAttachmentsEnabled() ||
          (await attachmentPublication(tx, projectId, action.attachmentVersionId))?.action !== "publish")) throw conflict();
      const version = row.version + 1;
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
      applyAction(state, action, version, actor.userId, today);
      const updated = await tx.projectFulfillment.updateMany({
        where: { projectId, version: expectedVersion }, data: { version, state },
      });
      if (updated.count !== 1) throw conflict();
      await record(tx, projectId, version, actor.userId, requestId, action, publicText, state.reportVersion,
        taskStage, reviewerIdAtDecision);
      if (internalIds.length) {
        await tx.fulfillmentAttachment.createMany({
          data: internalIds.map((versionId) => ({ versionId, projectId, eventSequence: version })),
        });
      }
      return { version };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
      throw conflict();
    }
    throw error;
  }
}

async function replay(tx: Prisma.TransactionClient, projectId: string, requestId: string, actorId: string, action: Action) {
  const event = await tx.fulfillmentEvent.findUnique({
    where: { projectId_requestId: { projectId, requestId } },
  });
  if (!event) return false;
  if (event.actorId !== actorId || !isDeepStrictEqual((event.detail as { command?: unknown }).command, action)) {
    throw conflict();
  }
  return true;
}

async function record(tx: Prisma.TransactionClient, projectId: string, sequence: number, actorId: string,
  requestId: string, command: Action, publicText: string | null, reportVersion: number,
  taskStage?: number, reviewerId?: string | null) {
  await tx.fulfillmentEvent.create({
    data: { projectId, sequence, actorId, requestId, action: command.kind,
      detail: { command, reportVersion, taskStage: taskStage ?? null, reviewerId: reviewerId ?? null }, publicText },
  });
  await appendAuditLog(tx, {
    actorUserId: actorId, action: "fulfillment." + command.kind, objectType: "ProjectFulfillment",
    objectId: projectId, requestId, newValue: { sequence, reportVersion },
  });
}

function attachmentPublication(tx: Prisma.TransactionClient, projectId: string, versionId: string) {
  return tx.fulfillmentEvent.findFirst({
    where: {
      projectId, action: { in: ["publish", "withdrawAttachment"] },
      detail: { path: ["command", "attachmentVersionId"], equals: versionId },
    },
    orderBy: { sequence: "desc" },
  });
}

function staffCanReadAttachment(state: State, actorId: string, attachment: {
  event: { actorId: string; detail: Prisma.JsonValue };
  version: { uploadIntent: { fulfillmentPurpose: FulfillmentUploadScope["purpose"] | null; fulfillmentTarget: string | null } };
}) {
  const { fulfillmentPurpose: purpose, fulfillmentTarget: target } = attachment.version.uploadIntent;
  if (!target || !purpose) return false;
  if (purpose === "CONSTRUCTION_TASK") {
    return attachment.event.actorId === actorId && state.tasks[target]?.engineerId === actorId;
  }
  if (purpose === "MAINTENANCE_TICKET") {
    return attachment.event.actorId === actorId && state.tickets.some((ticket) =>
      ticket.id === target && ticket.assigneeId === actorId);
  }
  if (purpose === "DELIVERY") return false;
  const detail = attachment.event.detail;
  const assignedReviewer = detail && typeof detail === "object" && !Array.isArray(detail) ? detail.reviewerId : null;
  return (attachment.event.actorId === actorId && state.tasks[String(stages.length - 1)]?.engineerId === actorId) ||
    (assignedReviewer === actorId && state.reviewerId === actorId && qualified(state, actorId, "REVIEWER"));
}

const attachmentSelect = {
  versionId: true, eventSequence: true,
  event: { select: { actorId: true, detail: true } },
  version: { select: {
    fileId: true, fulfillmentInternal: true, sanitizedFilename: true,
    uploadIntent: { select: { fulfillmentPurpose: true, fulfillmentTarget: true } },
  } },
} satisfies Prisma.FulfillmentAttachmentSelect;

export async function authorizeAttachmentDownload(actor: Actor, projectId: string, versionId: string) {
  const project = await getProject(prisma, projectId);
  const row = await prisma.projectFulfillment.findUnique({ where: { projectId } });
  const link = await prisma.fulfillmentAttachment.findFirst({
    where: { projectId, versionId, version: { fulfillmentInternal: true, file: { projectId } } },
    select: attachmentSelect,
  });
  if (!row || !link) throw contextDenied();
  const customer = project.customer.userId === actor.userId;
  if (customer) {
    if (!canAccessProject(actor, projectId, PERMISSIONS.FILE_READ) ||
        (await attachmentPublication(prisma, projectId, versionId))?.action !== "publish") throw contextDenied();
  } else if (!isAdmin(actor, projectId) && !(await isOwner(prisma, actor, projectId, row.archiveId, row.ownerId)) &&
      !staffCanReadAttachment(stateSchema.parse(row.state), actor.userId, link)) throw contextDenied();
  return { fileId: link.version.fileId, customer };
}

export async function readFulfillment(actor: Actor, projectId: string) {
  const project = await getProject(prisma, projectId);
  const row = await prisma.projectFulfillment.findUnique({ where: { projectId } });
  const state = row ? stateSchema.parse(row.state) : null;
  const admin = isAdmin(actor, projectId);
  const customer = project.customer.userId === actor.userId;
  const owner = row ? await isOwner(prisma, actor, projectId, row.archiveId, row.ownerId) : false;
  const manager = admin || owner;
  const staff = state && !customer && participant(state, actor.userId);
  if (!manager && !customer && !staff && !canAccessProject(actor, projectId, PERMISSIONS.SALES_MANAGE)) throw contextDenied();
  const candidates = !row && !customer ? await prisma.signedContractArchive.findMany({
    where: { projectId, status: "PUBLISHED" },
    select: { id: true, displayName: true, archiveVersion: true },
    orderBy: { publishedAt: "desc" },
  }) : [];
  const archives = (await Promise.all(candidates.map(async (item) =>
    await loadBasis(prisma, actor.userId, projectId, item.id, true) ? item : null,
  ))).filter((item) => item !== null);
  const publicEvents = row ? await prisma.fulfillmentEvent.findMany({
    where: { projectId, publicText: { not: null } },
    select: { sequence: true, createdAt: true, publicText: true }, orderBy: { sequence: "asc" },
  }) : [];
  const internalEvents = row && !customer && (manager || staff) ? await prisma.fulfillmentEvent.findMany({
    where: { projectId, ...(manager ? {} : { OR: [
      { actorId: actor.userId },
      ...(state?.reviewerId === actor.userId ? [{
        action: { in: ["submit", "review"] },
        OR: [{ detail: { path: ["reviewerId"], equals: actor.userId } }, { attachments: { none: {} } }],
      }] : []),
    ] }) }, orderBy: { sequence: "desc" },
  }) : [];
  const tickets = state?.tickets.filter((ticket) => manager || ticket.requesterId === actor.userId ||
    ticket.assigneeId === actor.userId) ?? [];
  const files = fulfillmentAttachmentsEnabled() && state && (customer || manager || staff) ? await prisma.fulfillmentAttachment.findMany({
    where: { projectId, version: { fulfillmentInternal: true, file: { projectId } } },
    select: attachmentSelect,
    orderBy: [{ eventSequence: "desc" }, { versionId: "asc" }],
  }) : [];
  const attachments = await Promise.all(files.filter((file) => customer || manager ||
    (state && staffCanReadAttachment(state, actor.userId, file))).map(async (file) => {
    const published = customer || manager
      ? (await attachmentPublication(prisma, projectId, file.versionId))?.action === "publish"
      : false;
    return { versionId: file.versionId, eventSequence: file.eventSequence,
      label: customer ? "已发布附件" : file.version.sanitizedFilename, published };
  }));
  return { name: project.name, version: row?.version ?? 0, state, customer, manager, admin, staff, archives,
    publicEvents, internalEvents, tickets, attachments: customer ? attachments.filter((item) => item.published) : attachments };
}
