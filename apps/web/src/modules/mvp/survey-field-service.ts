import type {
  SurveyDispatchAssignInput,
  SurveyFieldAttachment,
  SurveyFieldReportReviewInput,
  SurveyFieldReportSubmitInput,
} from "@elevator/contracts";

import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { requireProjectPermission } from "@/modules/access/policy";
import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

import {
  canonicalFieldV2,
  canonicalJsonV3,
  executeSurveyorQualificationCommand,
  signSalesActorClaim,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SurveyorQualificationCommandResult,
} from "./sales-command-claim";

export type SurveyFieldReportStatus = "SUBMITTED" | "RETURNED" | "CONFIRMED";

export interface SurveyFieldReportReviewRecord {
  id: string;
  decision: "CONFIRMED" | "RETURNED";
  comment: string | null;
  reviewedAt: Date;
  reviewerName: string;
}

export interface SurveyFieldReportSummary {
  id: string;
  status: SurveyFieldReportStatus;
  version: number;
  submittedAt: Date;
  arrivedAt: Date;
  surveyUnit: string;
  nextStep: string;
  pendingMaterials: string;
  note: string | null;
  measurements: Record<string, unknown>;
  attachments: SurveyFieldAttachment[];
}

export interface SurveyFieldDispatchState {
  dispatchId: string;
  projectId: string;
  handoffId: string;
  appointmentId: string;
  surveyorUserId: string;
  surveyorName: string;
  note: string | null;
  assignedAt: Date;
  report: SurveyFieldReportSummary | null;
  latestReview: SurveyFieldReportReviewRecord | null;
}

export interface SurveyorFieldTask {
  dispatchId: string;
  projectId: string;
  projectName: string;
  projectAddress: string;
  handoffId: string;
  appointmentId: string;
  proposedAt: Date;
  customerName: string;
  note: string | null;
  assignedAt: Date;
  report: SurveyFieldReportSummary | null;
  latestReview: SurveyFieldReportReviewRecord | null;
}

export interface SurveyorCandidate {
  userId: string;
  name: string;
  username: string;
}

export interface SurveyorQualificationUser {
  id: string;
  name: string;
  username: string;
}

export interface SurveyorQualificationInbox {
  qualified: SurveyorQualificationUser[];
  available: SurveyorQualificationUser[];
}

export interface PendingFieldReportReview {
  reportId: string;
  projectId: string;
  projectName: string;
  surveyorName: string;
  surveyUnit: string;
  arrivedAt: Date;
  submittedAt: Date;
  version: number;
  nextStep: string;
  pendingMaterials: string;
  measurements: Record<string, unknown>;
  attachments: SurveyFieldAttachment[];
  reviewCount: number;
}

export interface CustomerFieldSurveyProgress {
  dispatchId: string;
  reportId: string | null;
  reportVersion: number | null;
  reportStatus: string | null;
  verifiedMeasurements: { fieldKey: string; valueNumber: number }[];
  surveyorName: string;
  destinationLabel: string;
  statusLabel: string;
  statusTone: "neutral" | "info" | "success" | "warning" | "danger";
  description: string;
  nextStep: string | null;
  pendingMaterials: string | null;
  revisedFromReview: string | null;
  surveyUnit: string | null;
  arrivedAt: Date | null;
  submittedAt: Date | null;
}

const SURVEYOR_QUALIFICATION_ROLE = "SURVEYOR_QUALIFIED";

const SURVEY_FIELD_COMMAND_NAMES = [
  "app_sales_dispatch_survey_v1",
  "app_surveyor_submit_field_report_v1",
  "app_survey_field_report_review_v2",
] as const;

function surveyFieldRejection(outcome: string): AppError {
  switch (outcome) {
    case "REPORT_VERSION_STALE":
      return new AppError("SURVEY_FIELD_REPORT_VERSION_STALE", "现场记录已有新版本，请刷新后核对并审核。", 409);
    case "FORBIDDEN":
      return new AppError(
        "SURVEY_FIELD_FORBIDDEN",
        "当前账号无权执行该现场勘察操作。",
        403,
        { outcome },
      );
    case "NOT_FOUND":
      return new AppError(
        "SURVEY_FIELD_NOT_FOUND",
        "现场勘察任务不存在，或已不再可用。",
        404,
        { outcome },
      );
    case "APPOINTMENT_STALE":
      return new AppError(
        "SURVEY_FIELD_APPOINTMENT_STALE",
        "预约已更新，请刷新页面后重试。",
        409,
        { outcome },
      );
    case "APPOINTMENT_NOT_CONFIRMED":
      return new AppError(
        "SURVEY_FIELD_APPOINTMENT_NOT_CONFIRMED",
        "客户尚未确认当前预约，暂不能派工或提交现场记录。",
        409,
        { outcome },
      );
    case "CONTEXT_STALE":
      return new AppError(
        "SURVEY_FIELD_CONTEXT_STALE",
        "需求或初步方案已更新，请刷新页面后重试。",
        409,
        { outcome },
      );
    case "ALREADY_DISPATCHED":
      return new AppError(
        "SURVEY_FIELD_ALREADY_DISPATCHED",
        "该预约已派给其他勘察人员。",
        409,
        { outcome },
      );
    case "SURVEYOR_NOT_FOUND":
      return new AppError(
        "SURVEY_FIELD_SURVEYOR_NOT_FOUND",
        "所选勘察人员不存在。",
        400,
        { outcome },
      );
    case "INVALID_SURVEYOR_USER":
      return new AppError(
        "SURVEY_FIELD_INVALID_SURVEYOR_USER",
        "所选账号不是当前有效且具备勘察资格的勘察人员，不能派工。",
        400,
        { outcome },
      );
    case "ALREADY_SUBMITTED":
      return new AppError(
        "SURVEY_FIELD_ALREADY_SUBMITTED",
        "现场记录已提交，正在等待审核。",
        409,
        { outcome },
      );
    case "ALREADY_CONFIRMED":
      return new AppError(
        "SURVEY_FIELD_ALREADY_CONFIRMED",
        "现场记录已通过审核，无需再次提交。",
        409,
        { outcome },
      );
    case "SELF_REVIEW_FORBIDDEN":
      return new AppError(
        "SURVEY_FIELD_SELF_REVIEW_FORBIDDEN",
        "不能审核自己提交的现场记录，请由独立审核员处理。",
        403,
        { outcome },
      );
    case "NOT_SUBMITTED":
      return new AppError(
        "SURVEY_FIELD_NOT_SUBMITTED",
        "该现场记录当前不在待审核状态，请刷新页面。",
        409,
        { outcome },
      );
    default:
      return new AppError(
        "SURVEY_FIELD_INVALID_REQUEST",
        "现场勘察请求无效，请检查填写内容后重试。",
        400,
        { outcome },
      );
  }
}

function rethrowCommandError(error: unknown): never {
  const text = error instanceof Error ? error.message : String(error);
  if (SURVEY_FIELD_COMMAND_NAMES.some((name) => text.includes(name))) {
    throw new AppError(
      "SURVEY_FIELD_COMMAND_UNAVAILABLE",
      "现场勘察命令尚未安装或不可用，当前请求已安全拒绝。",
      503,
    );
  }
  throw error;
}

export function buildSurveyDispatchPayload(
  input: SurveyDispatchAssignInput,
): string {
  return [
    canonicalFieldV2("SURVEY_DISPATCH_ASSIGN"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.appointmentId),
    canonicalFieldV2(input.surveyorUserId),
    canonicalFieldV2(input.note ?? null),
  ].join("|");
}

function pruneUndefinedFields(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      result[key] = entry;
    }
  }
  return result;
}

export function buildSurveyFieldReportPayload(
  input: SurveyFieldReportSubmitInput,
): string {
  return [
    canonicalFieldV2("SURVEY_FIELD_REPORT_SUBMIT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.dispatchId),
    canonicalFieldV2(input.arrivedAt),
    canonicalFieldV2(input.surveyUnit),
    canonicalJsonV3(pruneUndefinedFields(input.measurements)),
    canonicalFieldV2(input.note ?? null),
    canonicalFieldV2(input.pendingMaterials),
    canonicalFieldV2(input.nextStep),
    canonicalJsonV3(input.attachments),
  ].join("|");
}

export function buildSurveyFieldReviewPayload(
  input: SurveyFieldReportReviewInput,
): string {
  return [
    canonicalFieldV2("SURVEY_FIELD_REPORT_REVIEW"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.reportId),
    canonicalFieldV2(String(input.expectedReportVersion)),
    canonicalFieldV2(input.decision),
    canonicalFieldV2(input.comment ?? null),
  ].join("|");
}

interface SurveyDispatchRow {
  outcome: string;
  dispatchId: string | null;
  surveyorUserId: string | null;
  replayed: boolean;
}

export async function dispatchSurveyToSurveyor(input: {
  identity: SalesCommandIdentity;
  data: SurveyDispatchAssignInput;
  config: SalesCommandSigningConfig;
}): Promise<{ dispatchId: string; surveyorUserId: string; replayed: boolean }> {
  const payloadCanonical = buildSurveyDispatchPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_DISPATCH_ASSIGN",
    projectId: input.data.projectId,
    objectId: input.data.appointmentId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyDispatchRow[];
  try {
    rows = await prisma.$queryRaw<SurveyDispatchRow[]>`
      SELECT outcome,
             dispatch_id AS "dispatchId",
             surveyor_user_id AS "surveyorUserId",
             replayed
      FROM sales_command.app_sales_dispatch_survey_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.appointmentId},
        ${input.data.surveyorUserId},
        ${input.data.note ?? null}::text,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    rethrowCommandError(error);
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_FIELD_DISPATCH_UNKNOWN",
      "派工命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    throw surveyFieldRejection(row.outcome);
  }
  if (
    typeof row.dispatchId !== "string" ||
    typeof row.surveyorUserId !== "string"
  ) {
    throw new AppError(
      "SURVEY_FIELD_DISPATCH_RECEIPT_INVALID",
      "派工回执不完整。",
      503,
    );
  }
  return {
    dispatchId: row.dispatchId,
    surveyorUserId: row.surveyorUserId,
    replayed: row.replayed === true,
  };
}

interface SurveyFieldReportRow {
  outcome: string;
  reportId: string | null;
  reportVersion: number | null;
  status: string | null;
  submittedAt: Date | null;
  replayed: boolean;
}

export async function submitSurveyFieldReport(input: {
  identity: SalesCommandIdentity;
  data: SurveyFieldReportSubmitInput;
  config: SalesCommandSigningConfig;
}): Promise<{
  reportId: string;
  version: number;
  status: SurveyFieldReportStatus;
  submittedAt: Date;
  replayed: boolean;
}> {
  const payloadCanonical = buildSurveyFieldReportPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_FIELD_REPORT_SUBMIT",
    projectId: input.data.projectId,
    objectId: input.data.dispatchId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyFieldReportRow[];
  try {
    rows = await prisma.$queryRaw<SurveyFieldReportRow[]>`
      SELECT outcome,
             report_id AS "reportId",
             report_version AS "reportVersion",
             status,
             submitted_at AS "submittedAt",
             replayed
      FROM sales_command.app_surveyor_submit_field_report_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.dispatchId},
        ${input.data.arrivedAt}::timestamptz,
        ${input.data.surveyUnit},
        ${JSON.stringify(input.data.measurements)}::jsonb,
        ${input.data.note ?? null}::text,
        ${input.data.pendingMaterials},
        ${input.data.nextStep},
        ${JSON.stringify(input.data.attachments)}::jsonb,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    rethrowCommandError(error);
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_FIELD_REPORT_UNKNOWN",
      "现场记录提交命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    throw surveyFieldRejection(row.outcome);
  }
  if (
    typeof row.reportId !== "string" ||
    typeof row.reportVersion !== "number" ||
    typeof row.status !== "string" ||
    !(row.submittedAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_FIELD_REPORT_RECEIPT_INVALID",
      "现场记录回执不完整。",
      503,
    );
  }
  return {
    reportId: row.reportId,
    version: row.reportVersion,
    status: row.status as SurveyFieldReportStatus,
    submittedAt: row.submittedAt,
    replayed: row.replayed === true,
  };
}

interface SurveyFieldReviewRow {
  outcome: string;
  reportId: string | null;
  decision: string | null;
  status: string | null;
  reportVersion: number | null;
  replayed: boolean;
}

export async function reviewSurveyFieldReport(input: {
  identity: SalesCommandIdentity;
  data: SurveyFieldReportReviewInput;
  config: SalesCommandSigningConfig;
}): Promise<{
  reportId: string;
  decision: "CONFIRMED" | "RETURNED";
  status: SurveyFieldReportStatus;
  reportVersion: number;
  replayed: boolean;
}> {
  const payloadCanonical = buildSurveyFieldReviewPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_FIELD_REPORT_REVIEW",
    projectId: input.data.projectId,
    objectId: input.data.reportId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyFieldReviewRow[];
  try {
    rows = await prisma.$queryRaw<SurveyFieldReviewRow[]>`
      SELECT outcome,
             report_id AS "reportId",
             decision,
             status,
             report_version AS "reportVersion",
             replayed
      FROM sales_command.app_survey_field_report_review_v2(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.reportId},
        ${input.data.expectedReportVersion}::integer,
        ${input.data.decision},
        ${input.data.comment ?? null}::text,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    rethrowCommandError(error);
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_FIELD_REVIEW_UNKNOWN",
      "现场记录审核命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    throw surveyFieldRejection(row.outcome);
  }
  if (
    typeof row.reportId !== "string" ||
    (row.decision !== "CONFIRMED" && row.decision !== "RETURNED") ||
    typeof row.status !== "string" ||
    typeof row.reportVersion !== "number"
  ) {
    throw new AppError(
      "SURVEY_FIELD_REVIEW_RECEIPT_INVALID",
      "现场记录审核回执不完整。",
      503,
    );
  }
  return {
    reportId: row.reportId,
    decision: row.decision,
    status: row.status as SurveyFieldReportStatus,
    reportVersion: row.reportVersion,
    replayed: row.replayed === true,
  };
}

export function getSurveyFieldStatusPresentation(
  status: SurveyFieldReportStatus | null,
): {
  label: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  description: string;
} {
  if (status === "SUBMITTED") {
    return {
      label: "待资料审核",
      tone: "warning",
      description: "现场记录已提交，等待独立审核员处理。",
    };
  }
  if (status === "RETURNED") {
    return {
      label: "需补资料",
      tone: "danger",
      description: "审核退回，请按审核意见补充后重新提交。",
    };
  }
  if (status === "CONFIRMED") {
    return {
      label: "资料已核对",
      tone: "success",
      description: "现场记录已通过独立审核。",
    };
  }
  return {
    label: "已安排勘察",
    tone: "info",
    description: "销售已派工给勘察人员，等待现场到场并提交现场记录。",
  };
}

function toMeasurementsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toAttachments(value: unknown): SurveyFieldAttachment[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const attachments: SurveyFieldAttachment[] = [];
  for (const item of value) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { fileId?: unknown }).fileId === "string" &&
      typeof (item as { fileVersionId?: unknown }).fileVersionId === "string" &&
      typeof (item as { displayName?: unknown }).displayName === "string"
    ) {
      attachments.push({
        fileId: (item as { fileId: string }).fileId,
        fileVersionId: (item as { fileVersionId: string }).fileVersionId,
        displayName: (item as { displayName: string }).displayName,
      });
    }
  }
  return attachments;
}

export async function requireSurveyReportAttachmentAccess(
  actor: Actor,
  input: { projectId: string; reportId: string; reportVersion: number; fileId: string; versionId: string },
): Promise<void> {
  requireProjectPermission(actor, input.projectId, PERMISSIONS.SURVEY_REVIEW);
  if (!Number.isInteger(input.reportVersion) || input.reportVersion < 1 || input.reportVersion > 2_147_483_647) {
    throw new AppError("SURVEY_REPORT_VERSION_REQUIRED", "请从当前勘察报告打开附件。", 400);
  }
  const report = await prisma.surveyFieldReportSnapshot.findFirst({
    where: {
      reportId: input.reportId,
      projectId: input.projectId,
      version: input.reportVersion,
      surveyorUserId: { not: actor.userId },
    },
    select: { attachments: true },
  });
  if (
    !report ||
    !toAttachments(report.attachments).some(
      (attachment) =>
        attachment.fileId === input.fileId && attachment.fileVersionId === input.versionId,
    )
  ) {
    throw new AppError("SURVEY_ATTACHMENT_NOT_FOUND", "当前报告未关联该附件版本。", 404);
  }
}

function toReportSummary(report: {
  id: string;
  status: string;
  version: number;
  submittedAt: Date;
  arrivedAt: Date;
  surveyUnit: string;
  nextStep: string;
  pendingMaterials: string;
  note: string | null;
  measurements: unknown;
  attachments: unknown;
}): SurveyFieldReportSummary {
  return {
    id: report.id,
    status: report.status as SurveyFieldReportStatus,
    version: report.version,
    submittedAt: report.submittedAt,
    arrivedAt: report.arrivedAt,
    surveyUnit: report.surveyUnit,
    nextStep: report.nextStep,
    pendingMaterials: report.pendingMaterials,
    note: report.note,
    measurements: toMeasurementsRecord(report.measurements),
    attachments: toAttachments(report.attachments),
  };
}

async function loadUserNames(
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(userIds)];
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

export async function loadSurveyFieldStatesByHandoff(
  handoffIds: readonly string[],
): Promise<Map<string, SurveyFieldDispatchState>> {
  const result = new Map<string, SurveyFieldDispatchState>();
  if (handoffIds.length === 0) {
    return result;
  }
  const dispatches = await prisma.surveyDispatch.findMany({
    where: { handoffId: { in: [...handoffIds] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (dispatches.length === 0) {
    return result;
  }
  const dispatchIds = dispatches.map((dispatch) => dispatch.id);
  const [reports, reviews, names] = await Promise.all([
    prisma.surveyFieldReport.findMany({
      where: { dispatchId: { in: dispatchIds } },
    }),
    prisma.surveyFieldReportReview.findMany({
      where: {
        projectId: {
          in: [...new Set(dispatches.map((dispatch) => dispatch.projectId))],
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    loadUserNames(
      dispatches.flatMap((dispatch) => [dispatch.surveyorUserId]),
    ),
  ]);
  const reportByDispatch = new Map(
    reports.map((report) => [report.dispatchId, report]),
  );
  const reviewByReport = new Map<string, SurveyFieldReportReviewRecord>();
  const reviewUserIds = reviews.map((review) => review.reviewerUserId);
  const reviewerNames =
    reviewUserIds.length > 0
      ? await loadUserNames(reviewUserIds)
      : new Map<string, string>();
  for (const review of reviews) {
    reviewByReport.set(review.reportId, {
      id: review.id,
      decision:
        review.decision === "CONFIRMED" ? "CONFIRMED" : "RETURNED",
      comment: review.comment,
      reviewedAt: review.createdAt,
      reviewerName: reviewerNames.get(review.reviewerUserId) ?? "审核员",
    });
  }
  for (const dispatch of dispatches) {
    const report = reportByDispatch.get(dispatch.id) ?? null;
    const summary = report ? toReportSummary(report) : null;
    result.set(dispatch.handoffId, {
      dispatchId: dispatch.id,
      projectId: dispatch.projectId,
      handoffId: dispatch.handoffId,
      appointmentId: dispatch.appointmentId,
      surveyorUserId: dispatch.surveyorUserId,
      surveyorName: names.get(dispatch.surveyorUserId) ?? "勘察人员",
      note: dispatch.note,
      assignedAt: dispatch.createdAt,
      report: summary,
      latestReview: report ? reviewByReport.get(report.id) ?? null : null,
    });
  }
  return result;
}

export async function listSurveyorCandidates(): Promise<SurveyorCandidate[]> {
  const users = await prisma.user.findMany({
    where: {
      emailVerified: true,
      accounts: { some: { providerId: "credential" } },
      roleAssignments: {
        some: {
          scope: "GLOBAL",
          projectId: null,
          role: { code: SURVEYOR_QUALIFICATION_ROLE },
        },
      },
    },
    select: { id: true, name: true, username: true, displayUsername: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 100,
  });
  return users.map((user) => ({
    userId: user.id,
    name: user.name || user.displayUsername || user.username || user.id,
    username: user.displayUsername ?? user.username ?? user.id,
  }));
}

export async function loadSurveyorQualificationInbox(): Promise<SurveyorQualificationInbox> {
  const users = await prisma.user.findMany({
    where: {
      emailVerified: true,
      accounts: {
        some: {
          providerId: "credential",
        },
      },
    },
    select: {
      id: true,
      name: true,
      username: true,
      displayUsername: true,
      roleAssignments: {
        where: {
          role: {
            code: SURVEYOR_QUALIFICATION_ROLE,
          },
        },
        select: {
          id: true,
          scope: true,
          projectId: true,
        },
      },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const mapUser = (user: (typeof users)[number]): SurveyorQualificationUser => ({
    id: user.id,
    name: user.name,
    username: user.displayUsername ?? user.username ?? user.id,
  });
  const hasGlobalQualification = (user: (typeof users)[number]) =>
    user.roleAssignments.some(
      (assignment) => assignment.scope === "GLOBAL" && assignment.projectId === null,
    );
  return {
    qualified: users.filter(hasGlobalQualification).map(mapUser),
    available: users.filter((user) => !hasGlobalQualification(user)).map(mapUser),
  };
}

export async function grantSurveyorQualification(input: {
  identity: SalesCommandIdentity;
  surveyorUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyorQualificationCommandResult> {
  return executeSurveyorQualificationCommand(input);
}

export async function loadSurveyorFieldTasks(
  surveyorUserId: string,
): Promise<SurveyorFieldTask[]> {
  const dispatches = await prisma.surveyDispatch.findMany({
    where: { surveyorUserId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (dispatches.length === 0) {
    return [];
  }
  const projectIds = [...new Set(dispatches.map((dispatch) => dispatch.projectId))];
  const dispatchIds = dispatches.map((dispatch) => dispatch.id);
  const [projects, reports] = await Promise.all([
    prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: {
        id: true,
        name: true,
        address: true,
        customerId: true,
      },
    }),
    prisma.surveyFieldReport.findMany({
      where: { dispatchId: { in: dispatchIds } },
    }),
  ]);
  const customerIds = [
    ...new Set(projects.map((project) => project.customerId).filter(Boolean)),
  ];
  const customers =
    customerIds.length > 0
      ? await prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, organizationName: true, contactName: true },
        })
      : [];
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const customerNameById = new Map(
    customers.map((customer) => [
      customer.id,
      customer.organizationName || customer.contactName || "",
    ]),
  );
  const reportByDispatch = new Map(
    reports.map((report) => [report.dispatchId, report]),
  );
  const reportIds = reports.map((report) => report.id);
  const reviews =
    reportIds.length > 0
      ? await prisma.surveyFieldReportReview.findMany({
          where: { reportId: { in: reportIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      : [];

  const reviewNames =
    reviews.length > 0
      ? await loadUserNames(reviews.map((review) => review.reviewerUserId))
      : new Map<string, string>();
  const latestReviewByReport = new Map<string, SurveyFieldReportReviewRecord>();
  for (const review of reviews) {
    latestReviewByReport.set(review.reportId, {
      id: review.id,
      decision: review.decision === "CONFIRMED" ? "CONFIRMED" : "RETURNED",
      comment: review.comment,
      reviewedAt: review.createdAt,
      reviewerName: reviewNames.get(review.reviewerUserId) ?? "审核员",
    });
  }

  return dispatches.map((dispatch) => {
    const project = projectById.get(dispatch.projectId);
    const report = reportByDispatch.get(dispatch.id) ?? null;
    return {
      dispatchId: dispatch.id,
      projectId: dispatch.projectId,
      projectName: project?.name ?? "未命名项目",
      projectAddress: project?.address ?? "",
      handoffId: dispatch.handoffId,
      appointmentId: dispatch.appointmentId,
      proposedAt: dispatch.proposedAt,
      customerName: project ? customerNameById.get(project.customerId) ?? "" : "",
      note: dispatch.note,
      assignedAt: dispatch.createdAt,
      report: report ? toReportSummary(report) : null,
      latestReview: report ? latestReviewByReport.get(report.id) ?? null : null,
    };
  });
}

export async function loadPendingSurveyFieldReviews(
  actor: Actor,
): Promise<PendingFieldReportReview[]> {
  const globalReview = actor.globalPermissions.has(PERMISSIONS.SURVEY_REVIEW);
  const projectIds = [...actor.projectPermissions.entries()]
    .filter(([, permissions]) => permissions.has(PERMISSIONS.SURVEY_REVIEW))
    .map(([projectId]) => projectId);
  if (!globalReview && projectIds.length === 0) {
    return [];
  }
  const reports = await prisma.surveyFieldReport.findMany({
    where: {
      status: "SUBMITTED",
      surveyorUserId: { not: actor.userId },
      ...(globalReview ? {} : { projectId: { in: projectIds } }),
    },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
  });
  if (reports.length === 0) {
    return [];
  }
  const [projects, names] = await Promise.all([
    prisma.project.findMany({
      where: { id: { in: [...new Set(reports.map((report) => report.projectId))] } },
      select: { id: true, name: true },
    }),
    loadUserNames(reports.map((report) => report.surveyorUserId)),
  ]);
  const projectNameById = new Map(
    projects.map((project) => [project.id, project.name]),
  );
  return reports.map((report) => ({
    reportId: report.id,
    projectId: report.projectId,
    projectName: projectNameById.get(report.projectId) ?? "未命名项目",
    surveyorName: names.get(report.surveyorUserId) ?? "勘察人员",
    surveyUnit: report.surveyUnit,
    arrivedAt: report.arrivedAt,
    submittedAt: report.submittedAt,
    version: report.version,
    nextStep: report.nextStep,
    pendingMaterials: report.pendingMaterials,
    measurements: toMeasurementsRecord(report.measurements),
    attachments: toAttachments(report.attachments),
    reviewCount: 0,
  }));
}

export async function loadSurveyReportHistory(actor: Actor) {
  const projectIds = [...actor.projectPermissions.entries()]
    .filter(([, permissions]) => permissions.has(PERMISSIONS.SURVEY_REVIEW))
    .map(([projectId]) => projectId);
  const reports = await prisma.surveyFieldReport.findMany({
    where: {
      surveyorUserId: { not: actor.userId },
      ...(actor.globalPermissions.has(PERMISSIONS.SURVEY_REVIEW)
        ? {}
        : { projectId: { in: projectIds } }),
    },
    select: { id: true, projectId: true, version: true, status: true },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });
  if (reports.length === 0) return [];
  const reportIds = reports.map((report) => report.id);
  const [snapshots, decisions, projects] = await Promise.all([
    prisma.surveyFieldReportSnapshot.findMany({ where: { reportId: { in: reportIds } } }),
    prisma.surveyFieldReportReview.findMany({
      where: { reportId: { in: reportIds } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.project.findMany({
      where: { id: { in: [...new Set(reports.map((report) => report.projectId))] } },
      select: { id: true, name: true },
    }),
  ]);
  const names = await loadUserNames([
    ...snapshots.map((snapshot) => snapshot.surveyorUserId),
    ...decisions.map((decision) => decision.reviewerUserId),
  ]);
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  return reports.map((report) => {
    const belongs = (record: { reportId: string; projectId: string }) =>
      record.reportId === report.id && record.projectId === report.projectId;
    const reportSnapshots = snapshots.filter(belongs);
    const reportDecisions = decisions.filter(belongs);
    const versions = new Set([
      report.version,
      ...reportSnapshots.map((snapshot) => snapshot.version),
      ...reportDecisions.map((decision) => decision.reportVersion),
    ]);
    return {
      ...report,
      projectName: projectNames.get(report.projectId) ?? "未命名项目",
      history: [...versions].sort((left, right) => right - left).map((version) => {
        const snapshot = reportSnapshots.find((entry) => entry.version === version);
        return {
          version,
          snapshot: snapshot ? {
            ...snapshot,
            measurements: toMeasurementsRecord(snapshot.measurements),
            attachments: toAttachments(snapshot.attachments),
            surveyorName: names.get(snapshot.surveyorUserId) ?? "勘察人员",
          } : null,
          decisions: reportDecisions.filter((entry) => entry.reportVersion === version).map((entry) => ({
            ...entry,
            reviewerName: names.get(entry.reviewerUserId) ?? "审核员",
          })),
        };
      }),
    };
  });
}

export async function loadCustomerFieldSurveyProgress(
  projectId: string,
): Promise<CustomerFieldSurveyProgress | null> {
  const dispatch = await prisma.surveyDispatch.findFirst({
    where: { projectId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!dispatch) {
    return null;
  }
  const [report, surveyorNames] = await Promise.all([
    prisma.surveyFieldReport.findFirst({
      where: { dispatchId: dispatch.id, projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    loadUserNames([dispatch.surveyorUserId]),
  ]);
  const presentation = getSurveyFieldStatusPresentation(
    report ? (report.status as SurveyFieldReportStatus) : null,
  );
  let revisedFromReview: string | null = null;
  const verifiedMeasurements = report?.status === "CONFIRMED" ? await prisma.surveyFieldVerification.findMany({
    where: { projectId, reportId: report.id, reportVersion: report.version },
    select: { fieldKey: true, valueNumber: true },
  }) : [];
  if (report && report.status === "RETURNED") {
    const latestReview = await prisma.surveyFieldReportReview.findFirst({
      where: { reportId: report.id, projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    revisedFromReview = latestReview?.comment ?? null;
  }
  return {
    dispatchId: dispatch.id,
    reportId: report?.id ?? null,
    reportVersion: report?.version ?? null,
    reportStatus: report?.status ?? null,
    verifiedMeasurements,
    surveyorName: surveyorNames.get(dispatch.surveyorUserId) ?? "勘察人员",
    destinationLabel: presentation.label,
    statusLabel: presentation.label,
    statusTone: presentation.tone,
    description: presentation.description,
    nextStep: report?.nextStep ?? null,
    pendingMaterials: report?.pendingMaterials || null,
    revisedFromReview,
    surveyUnit: report?.surveyUnit ?? null,
    arrivedAt: report?.arrivedAt ?? null,
    submittedAt: report?.submittedAt ?? null,
  };
}
