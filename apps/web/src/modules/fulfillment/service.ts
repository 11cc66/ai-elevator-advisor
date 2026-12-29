import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { appendAuditLog } from "@/modules/audit/log";
import { prisma } from "@/server/prisma";
import { AppError } from "@/server/http/errors";
import { applyAction, stateSchema, type Action, type State } from "./model";

const contextDenied = () => new AppError("FULFILLMENT_FORBIDDEN", "当前账号无权处理此项目或任务。", 403);
const conflict = () => new AppError("FULFILLMENT_VERSION_CONFLICT", "项目已经更新，请刷新后重试。", 409);
const managerKinds = new Set(["plan","assign","advance","pause","resume","delay","reviewer","deliver","dispatch","publish"]);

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
      if (action.kind === "review" || action.kind === "reviewer") {
        const reviewerId = action.kind === "reviewer" ? action.person : actor.userId;
        const priorWork = await tx.fulfillmentEvent.findFirst({
          where: { projectId, actorId: reviewerId, action: { in: ["work", "submit"] } },
          select: { sequence: true },
        });
        if (priorWork) throw contextDenied();
      }
      if ("files" in action && action.files.length) {
        if (!customer) {
          throw new AppError("FULFILLMENT_PRIVATE_UPLOAD_UNAVAILABLE", "内部附件尚未开放。请勿将未发布资料上传到项目资料区。", 409);
        }
        if (!canAccessProject(actor, projectId, PERMISSIONS.FILE_READ)) throw contextDenied();
        const ids = [...new Set(action.files)];
        const count = await tx.fileVersion.count({
          where: { id: { in: ids }, finalizedAt: { not: null }, uploadStatus: "UPLOADED", validationStatus: "PASSED", integrityStatus: { not: "FAILED" },
            uploadedById: actor.userId, file: { projectId } },
        });
        if (count !== ids.length) throw contextDenied();
      }

      let publicText: string | null = null;
      if (action.kind === "publish") {
        const source = await tx.fulfillmentEvent.findFirst({
          where: { projectId, sequence: action.sequence, action: { in: ["work", "review", "deliver", "delay", "pause", "resume"] } },
          select: { sequence: true },
        });
        if (!source) throw conflict();
        publicText = action.text;
      }
      const version = row.version + 1;
      const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
      applyAction(state, action, version, actor.userId, today);
      const updated = await tx.projectFulfillment.updateMany({
        where: { projectId, version: expectedVersion }, data: { version, state },
      });
      if (updated.count !== 1) throw conflict();
      await record(tx, projectId, version, actor.userId, requestId, action, publicText, state.reportVersion);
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
  requestId: string, command: Action, publicText: string | null, reportVersion: number) {
  await tx.fulfillmentEvent.create({
    data: { projectId, sequence, actorId, requestId, action: command.kind, detail: { command, reportVersion }, publicText },
  });
  await appendAuditLog(tx, {
    actorUserId: actorId, action: "fulfillment." + command.kind, objectType: "ProjectFulfillment",
    objectId: projectId, requestId, newValue: { sequence, reportVersion },
  });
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
      ...(state?.reviewerId === actor.userId ? [{ action: { in: ["submit", "review"] } }] : []),
    ] }) }, orderBy: { sequence: "desc" },
  }) : [];
  const tickets = state?.tickets.filter((ticket) => manager || ticket.requesterId === actor.userId ||
    ticket.assigneeId === actor.userId) ?? [];
  return { name: project.name, version: row?.version ?? 0, state, customer, manager, admin, staff, archives,
    publicEvents, internalEvents, tickets };
}
