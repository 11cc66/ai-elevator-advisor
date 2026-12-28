import { randomUUID } from "node:crypto";

import type {
  PostSurveySelectionInput,
  RequirementDraft,
  SurveyFieldVerificationInput,
  SurveyRecheckRequestInput,
  SurveyVerificationFieldKey,
} from "@elevator/contracts";

import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { prisma } from "@/server/prisma";
import { AppError } from "@/server/http/errors";
import {
  evaluateSelection,
  type SelectionSiteMeasurement,
  type SelectionSiteMeasurements,
} from "../../../../../packages/selection-engine/src/index";

import {
  canonicalFieldV2,
  signSalesActorClaim,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "./sales-command-claim";
import { getLatestRequirement, listCatalogProducts } from "./store";

export interface SurveyVerificationFieldDefinition {
  key: SurveyVerificationFieldKey;
  label: string;
  unit: string;
}

export const SURVEY_VERIFICATION_FIELDS: readonly SurveyVerificationFieldDefinition[] =
  [
    { key: "floorCount", label: "实测楼层数", unit: "层" },
    { key: "stopCount", label: "实测停站数", unit: "站" },
    { key: "floorHeightM", label: "实测层高", unit: "米" },
    { key: "shaftWidthMm", label: "井道净宽", unit: "毫米" },
    { key: "shaftDepthMm", label: "井道净深", unit: "毫米" },
    { key: "pitDepthMm", label: "底坑深度", unit: "毫米" },
    { key: "overheadMm", label: "顶层高度", unit: "毫米" },
  ];

export const KEY_SURVEY_DIMENSION_FIELDS: readonly SurveyVerificationFieldKey[] = [
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
];

export interface SurveyFieldVerificationRecord {
  id: string;
  fieldKey: SurveyVerificationFieldKey;
  valueNumber: number;
  verifiedByUserId: string;
  verifiedByName: string;
  note: string | null;
  batchId: string;
  createdAt: Date;
}

export interface SurveyReportState {
  reportId: string;
  projectId: string;
  handoffId: string;
  appointmentId: string;
  version: number;
  status: "SUBMITTED" | "RETURNED" | "CONFIRMED";
  surveyorUserId: string;
  surveyUnit: string;
  submittedAt: Date;
  measurements: Record<string, unknown>;
  verifiedFields: SurveyFieldVerificationRecord[];
  missingVerificationFields: SurveyVerificationFieldDefinition[];
  latestVerificationAt: Date | null;
  latestVerificationByName: string | null;
  pendingRecheck: { reason: string; createdAt: Date } | null;
}

function toMeasurementRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toReportStatus(
  value: string,
): "SUBMITTED" | "RETURNED" | "CONFIRMED" {
  if (value === "CONFIRMED" || value === "RETURNED") {
    return value;
  }
  return "SUBMITTED";
}

export async function loadSurveyReportState(input: {
  projectId: string;
  reportId: string;
}): Promise<SurveyReportState | null> {
  const report = await prisma.surveyFieldReport.findFirst({
    where: { id: input.reportId, projectId: input.projectId },
  });
  if (!report) {
    return null;
  }
  const dispatch = await prisma.surveyDispatch.findUnique({
    where: { appointmentId: report.appointmentId },
  });
  const [verifications, recheck] = await Promise.all([
    prisma.surveyFieldVerification.findMany({
      where: { reportId: report.id, reportVersion: report.version },
      orderBy: { createdAt: "asc" },
    }),
    prisma.surveyRecheckRequest.findFirst({
      where: { reportId: report.id, projectId: input.projectId },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const verifierIds = [...new Set(verifications.map((item) => item.verifiedByUserId))];
  const verifiers =
    verifierIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: verifierIds } },
          select: { id: true, name: true, username: true, displayUsername: true },
        })
      : [];
  const nameById = new Map(
    verifiers.map((user) => [
      user.id,
      user.name || user.displayUsername || user.username || user.id,
    ]),
  );
  const verifiedFields: SurveyFieldVerificationRecord[] = verifications.map(
    (item) => ({
      id: item.id,
      fieldKey: item.fieldKey as SurveyVerificationFieldKey,
      valueNumber: item.valueNumber,
      verifiedByUserId: item.verifiedByUserId,
      verifiedByName: nameById.get(item.verifiedByUserId) ?? "审核员",
      note: item.note,
      batchId: item.batchId,
      createdAt: item.createdAt,
    }),
  );
  const verifiedKeys = new Set(verifiedFields.map((item) => item.fieldKey));
  const missingVerificationFields = SURVEY_VERIFICATION_FIELDS.filter(
    (field) => !verifiedKeys.has(field.key),
  );
  const lastVerification = verifiedFields.at(-1) ?? null;
  return {
    reportId: report.id,
    projectId: report.projectId,
    handoffId: dispatch?.handoffId ?? report.handoffId,
    appointmentId: report.appointmentId,
    version: report.version,
    status: toReportStatus(report.status),
    surveyorUserId: report.surveyorUserId,
    surveyUnit: report.surveyUnit,
    submittedAt: report.submittedAt,
    measurements: toMeasurementRecord(report.measurements),
    verifiedFields,
    missingVerificationFields,
    latestVerificationAt: lastVerification?.createdAt ?? null,
    latestVerificationByName: lastVerification?.verifiedByName ?? null,
    pendingRecheck:
      recheck && recheck.reportVersion === report.version
        ? { reason: recheck.reason, createdAt: recheck.createdAt }
        : null,
  };
}

export async function saveSurveyFieldVerification(input: {
  actor: Actor;
  data: SurveyFieldVerificationInput;
}): Promise<SurveyReportState> {
  if (!canAccessProject(input.actor, input.data.projectId, PERMISSIONS.SURVEY_REVIEW)) {
    throw new AppError("FORBIDDEN", "当前账号没有勘察资料审核权限。", 403);
  }
  const report = await prisma.surveyFieldReport.findFirst({
    where: { id: input.data.reportId, projectId: input.data.projectId },
  });
  if (!report) {
    throw new AppError("SURVEY_FIELD_REPORT_NOT_FOUND", "现场记录不存在。", 404);
  }
  if (report.surveyorUserId === input.actor.userId) {
    throw new AppError("SURVEY_FIELD_SELF_REVIEW_FORBIDDEN", "不能复核自己提交的现场记录。", 403);
  }
  if (report.version !== input.data.expectedReportVersion) {
    throw new AppError("SURVEY_FIELD_REPORT_VERSION_STALE", "现场记录已有新版本，请刷新后复核。", 409);
  }
  if (report.status !== "CONFIRMED") {
    throw new AppError(
      "SURVEY_FIELD_REPORT_NOT_CONFIRMED",
      "只有资料核对通过的现场记录才能进行专业复核。",
      409,
    );
  }
  const latestForDispatch = await prisma.surveyFieldReport.findFirst({
    where: { dispatchId: report.dispatchId },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });
  if (latestForDispatch && latestForDispatch.id !== report.id) {
    throw new AppError(
      "SURVEY_FIELD_REPORT_SUPERSEDED",
      "现场记录已有新版本，请刷新后复核最新版本。",
      409,
    );
  }
  const batchId = randomUUID();
  const now = new Date();
  await prisma.$transaction(
    input.data.fields.map((field) =>
      prisma.surveyFieldVerification.upsert({
        where: {
          reportId_reportVersion_fieldKey: {
            reportId: report.id,
            reportVersion: report.version,
            fieldKey: field.fieldKey,
          },
        },
        create: {
          id: randomUUID(),
          projectId: input.data.projectId,
          reportId: report.id,
          reportVersion: report.version,
          fieldKey: field.fieldKey,
          valueNumber: field.valueNumber,
          verifiedByUserId: input.actor.userId,
          note: field.note ?? null,
          batchId,
          createdAt: now,
        },
        update: {
          valueNumber: field.valueNumber,
          verifiedByUserId: input.actor.userId,
          note: field.note ?? null,
          batchId,
          createdAt: now,
        },
      }),
    ),
  );
  const state = await loadSurveyReportState({
    projectId: input.data.projectId,
    reportId: report.id,
  });
  if (!state) {
    throw new AppError("SURVEY_FIELD_REPORT_NOT_FOUND", "现场记录不存在。", 404);
  }
  return state;
}

export function buildPostSurveySelectionInput(
  requirementFields: RequirementDraft,
  installationScenario: RequirementDraft["installationScenario"],
  verified: ReadonlyMap<SurveyVerificationFieldKey, number>,
) {
  const floorCount = verified.get("floorCount") ?? requirementFields.floorCount;
  const stopCount = verified.get("stopCount") ?? requirementFields.stopCount;
  const floorHeight = verified.get("floorHeightM") ?? requirementFields.floorHeight;
  const siteMeasurements: SelectionSiteMeasurements = {};
  const dimensionKeys: Array<
    ["shaftWidthMm" | "shaftDepthMm" | "pitDepthMm" | "overheadMm"]
  > = [
    ["shaftWidthMm"],
    ["shaftDepthMm"],
    ["pitDepthMm"],
    ["overheadMm"],
  ];
  for (const [key] of dimensionKeys) {
    const value = verified.get(key);
    if (value !== undefined) {
      const measurement: SelectionSiteMeasurement = {
        valueMm: value,
        source: "MANUAL_ENTRY",
      };
      siteMeasurements[key] = measurement;
    }
  }
  return {
    installationScenario,
    buildingUse: requirementFields.buildingUse,
    buildingType: requirementFields.buildingType,
    floorCount,
    stopCount,
    floorHeight,
    buildingHeight: requirementFields.buildingHeight,
    budgetMin: requirementFields.budgetMin,
    budgetMax: requirementFields.budgetMax,
    hardBudget: false,
    externalInstallationAllowed: requirementFields.externalInstallationAllowed,
    wheelchairAccessRequired: requirementFields.wheelchairAccessRequired,
    siteMeasurements:
      Object.keys(siteMeasurements).length > 0 ? siteMeasurements : undefined,
  };
}

interface PostSurveyBindRow {
  outcome: string;
  handoffId: string | null;
  selectionRunId: string | null;
  replayed: boolean;
}

export function buildSurveyBindPayload(input: {
  projectId: string;
  handoffId: string;
  selectionRunId: string;
  reportId: string;
  reportVersion: number;
  summary: string;
}): string {
  return [
    canonicalFieldV2("SURVEY_POST_SURVEY_SELECTION_BIND"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.selectionRunId),
    canonicalFieldV2(input.reportId),
    canonicalFieldV2(String(input.reportVersion)),
    canonicalFieldV2(input.summary),
  ].join("|");
}

export function buildSurveyRecheckPayload(input: {
  projectId: string;
  reportId: string;
  reason: string;
}): string {
  return [
    canonicalFieldV2("SURVEY_FIELD_RECHECK_REQUEST"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.reportId),
    canonicalFieldV2(input.reason),
  ].join("|");
}

function mapPostSurveyOutcome(outcome: string): never {
  switch (outcome) {
    case "FORBIDDEN":
      throw new AppError("FORBIDDEN", "当前账号无权执行该勘察后选型操作。", 403);
    case "NOT_FOUND":
      throw new AppError("SURVEY_SELECTION_NOT_FOUND", "工单或现场记录不存在。", 404);
    case "CLOSED":
      throw new AppError("SALES_HANDOFF_CLOSED", "销售交接已关闭，不能重新选型。", 409);
    case "SELECTION_NOT_READY":
      throw new AppError(
        "POST_SURVEY_SELECTION_NOT_READY",
        "选型记录尚未生成或不属于当前工单。",
        409,
      );
    case "REPORT_NOT_CONFIRMED":
      throw new AppError(
        "POST_SURVEY_REPORT_NOT_CONFIRMED",
        "现场记录尚未通过资料核对，不能用于勘察后选型。",
        409,
      );
    case "CONTEXT_STALE":
      throw new AppError(
        "POST_SURVEY_CONTEXT_STALE",
        "需求或选型上下文已变化，请刷新后重试。",
        409,
      );
    case "NOT_CONFIRMED":
      throw new AppError(
        "SURVEY_FIELD_REPORT_NOT_CONFIRMED",
        "只有资料核对通过的现场记录才能退回补测。",
        409,
      );
    default:
      throw new AppError(
        "POST_SURVEY_SELECTION_INVALID",
        "勘察后选型请求无效，请刷新后重试。",
        400,
      );
  }
}

export async function runPostSurveySelection(input: {
  identity: SalesCommandIdentity;
  data: PostSurveySelectionInput;
  config: SalesCommandSigningConfig;
}): Promise<{
  selectionRunId: string;
  handoffId: string;
  summary: string;
  rulesVersion: string;
}> {
  const reportState = await loadSurveyReportState({
    projectId: input.data.projectId,
    reportId: input.data.reportId,
  });
  if (!reportState) {
    throw new AppError("SURVEY_FIELD_REPORT_NOT_FOUND", "现场记录不存在。", 404);
  }
  if (reportState.status !== "CONFIRMED") {
    throw new AppError(
      "POST_SURVEY_REPORT_NOT_CONFIRMED",
      "现场记录尚未通过资料核对，不能用于勘察后选型。",
      409,
    );
  }
  if (reportState.handoffId !== input.data.handoffId) {
    throw new AppError(
      "POST_SURVEY_REPORT_HANDOFF_MISMATCH",
      "现场记录与当前工单不匹配。",
      409,
    );
  }
  if (reportState.verifiedFields.length === 0) {
    throw new AppError(
      "POST_SURVEY_VERIFICATION_REQUIRED",
      "请先完成专业复核，由审核员核实实测字段后再重新选型。",
      409,
    );
  }
  const requirement = await getLatestRequirement(input.data.projectId);
  if (!requirement || requirement.status !== "CUSTOMER_CONFIRMED") {
    throw new AppError(
      "REQUIREMENT_NOT_CONFIRMED",
      "客户确认需求后才能进行勘察后选型。",
      409,
    );
  }
  const verified = new Map<SurveyVerificationFieldKey, number>(
    reportState.verifiedFields.map((field) => [field.fieldKey, field.valueNumber]),
  );
  const selectionInput = buildPostSurveySelectionInput(
    requirement.fields,
    requirement.installationScenario,
    verified,
  );
  const products = await listCatalogProducts();
  const result = evaluateSelection(selectionInput, products);
  const selectionRunId = randomUUID();
  const summary = `DEMO_MOCK 勘察后重新选型：基于现场记录 v${reportState.version} 的 ${reportState.verifiedFields.length} 项已核实实测值重新生成初步方案。`;
  const payloadCanonical = buildSurveyBindPayload({
    projectId: input.data.projectId,
    handoffId: input.data.handoffId,
    selectionRunId,
    reportId: reportState.reportId,
    reportVersion: reportState.version,
    summary,
  });
  const signed = signSalesActorClaim({
    operation: "SURVEY_POST_SURVEY_SELECTION_BIND",
    projectId: input.data.projectId,
    objectId: selectionRunId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const inputSnapshot = {
    projectId: input.data.projectId,
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    requirementStatus: requirement.status,
    selectionBasis: "POST_SURVEY",
    surveyReportId: reportState.reportId,
    surveyReportVersion: reportState.version,
    surveyVerificationBatchIds: [
      ...new Set(reportState.verifiedFields.map((field) => field.batchId)),
    ],
    verifiedMeasurements: reportState.verifiedFields.map((field) => ({
      fieldKey: field.fieldKey,
      valueNumber: field.valueNumber,
      verifiedByUserId: field.verifiedByUserId,
      verifiedByName: field.verifiedByName,
      verifiedAt: field.createdAt,
      note: field.note,
    })),
    confirmedFields: {
      ...requirement.fields,
      installationScenario: requirement.installationScenario,
      missingFields: [],
      professionalReviewRequired: true,
    },
    siteMeasurements: selectionInput.siteMeasurements ?? null,
    products: products.map((product) => ({
      productId: product.productId,
      modelCode: product.modelCode,
      configurationCode: product.configurationCode,
      specificationVersion: product.specificationVersion,
      specificationId: product.specificationId,
      priceVersion: product.priceVersion,
      verificationStatus: product.verificationStatus,
    })),
  };

  let outcomeRow: PostSurveyBindRow | undefined;
  try {
    outcomeRow = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "selection_run"
          ("id", "projectId", "requirementId", "requirementProjectId", "createdById",
           "rulesVersion", "status", "inputSnapshot", "outputSnapshot", "createdAt")
        VALUES
          (${selectionRunId}, ${input.data.projectId}, ${requirement.id}, ${input.data.projectId},
           ${input.identity.actorUserId}, ${result.rulesVersion},
           ${result.status}::"SelectionRunStatus",
           ${JSON.stringify(inputSnapshot)}::jsonb,
           ${JSON.stringify(result)}::jsonb, NOW())
      `;
      for (const candidate of [
        ...result.recommendations,
        ...result.alternatives,
        ...result.improvementCandidates,
        ...(result.overBudgetCandidates ?? []),
      ]) {
        await tx.$executeRaw`
          INSERT INTO "selection_recommendation"
            ("id", "selectionRunId", "productId", "specVersion",
             "budgetAssessment", "recommendationType", "reasons",
             "limitations", "sourceReferences", "createdAt")
          VALUES
            (${randomUUID()}, ${selectionRunId}, ${candidate.product.productId},
             ${candidate.product.specificationVersion},
             ${candidate.budgetAssessment}::"BudgetAssessment",
             ${candidate.recommendationType},
             ${JSON.stringify(candidate.matchingReasons)}::jsonb,
             ${JSON.stringify([...candidate.unmatchedConstraints, ...candidate.warnings])}::jsonb,
             ${JSON.stringify(candidate.sourceReferences)}::jsonb, NOW())
        `;
      }
      const rows = await tx.$queryRaw<PostSurveyBindRow[]>`
        SELECT outcome, handoff_id AS "handoffId",
               selection_run_id AS "selectionRunId", replayed
        FROM sales_command.app_sales_post_survey_selection_bind_v1(
          ${JSON.stringify(signed.claim)}::jsonb,
          ${signed.signature}::bytea,
          ${input.data.projectId},
          ${input.data.handoffId},
          ${selectionRunId},
          ${reportState.reportId},
          ${reportState.version}::integer,
          ${summary},
          ${payloadCanonical}
        )
      `;
      return rows[0];
    });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes("app_sales_post_survey_selection_bind_v1")) {
      throw new AppError(
        "POST_SURVEY_SELECTION_COMMAND_UNAVAILABLE",
        "勘察后选型命令尚未安装或不可用，当前请求已安全拒绝。",
        503,
      );
    }
    throw error;
  }
  if (!outcomeRow) {
    throw new AppError("POST_SURVEY_SELECTION_UNKNOWN", "勘察后选型没有返回结果。", 503);
  }
  if (outcomeRow.outcome !== "OK" || !outcomeRow.handoffId) {
    mapPostSurveyOutcome(outcomeRow.outcome);
  }
  return {
    selectionRunId,
    handoffId: outcomeRow.handoffId,
    summary,
    rulesVersion: result.rulesVersion,
  };
}

interface RecheckRow {
  outcome: string;
  reportId: string | null;
  reportStatus: string | null;
  reportVersion: number | null;
  replayed: boolean;
}

export async function requestSurveyRecheck(input: {
  identity: SalesCommandIdentity;
  data: SurveyRecheckRequestInput;
  config: SalesCommandSigningConfig;
}): Promise<{ reportId: string; reportVersion: number; status: string }> {
  const payloadCanonical = buildSurveyRecheckPayload({
    projectId: input.data.projectId,
    reportId: input.data.reportId,
    reason: input.data.reason,
  });
  const signed = signSalesActorClaim({
    operation: "SURVEY_FIELD_RECHECK_REQUEST",
    projectId: input.data.projectId,
    objectId: input.data.reportId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: RecheckRow[];
  try {
    rows = await prisma.$queryRaw<RecheckRow[]>`
      SELECT outcome, report_id AS "reportId",
             report_status AS "reportStatus",
             report_version AS "reportVersion", replayed
      FROM sales_command.app_sales_request_survey_recheck_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.reportId},
        ${input.data.reason},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes("app_sales_request_survey_recheck_v1")) {
      throw new AppError(
        "SURVEY_RECHECK_COMMAND_UNAVAILABLE",
        "退回补测命令尚未安装或不可用，当前请求已安全拒绝。",
        503,
      );
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError("SURVEY_RECHECK_UNKNOWN", "退回补测没有返回结果。", 503);
  }
  if (row.outcome !== "OK") {
    mapPostSurveyOutcome(row.outcome);
  }
  return {
    reportId: row.reportId ?? input.data.reportId,
    reportVersion: row.reportVersion ?? 0,
    status: row.reportStatus ?? "RETURNED",
  };
}

export interface PostSurveyPanelState {
  report: SurveyReportState | null;
  latestReportForProject: { reportId: string; version: number; status: string } | null;
  alreadySelectedForReportVersion: boolean;
  postSurvey: {
    reportId: string;
    reportVersion: number;
    selectionRunId: string;
    needsReview: boolean;
    needsReviewReason: string | null;
  } | null;
}

export async function loadPostSurveyPanelByHandoff(
  handoffs: ReadonlyArray<{
    id: string;
    projectId: string;
    boundSelectionRunId: string | null;
  }>,
): Promise<Map<string, PostSurveyPanelState>> {
  const result = new Map<string, PostSurveyPanelState>();
  if (handoffs.length === 0) {
    return result;
  }
  const projectIds = [...new Set(handoffs.map((handoff) => handoff.projectId))];
  const dispatches = await prisma.surveyDispatch.findMany({
    where: { handoffId: { in: handoffs.map((handoff) => handoff.id) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const reports = await prisma.surveyFieldReport.findMany({
    where: { projectId: { in: projectIds } },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });
  const runs = await prisma.selectionRun.findMany({
    where: { projectId: { in: projectIds } },
    select: { id: true, projectId: true, inputSnapshot: true },
  });
  const runById = new Map(runs.map((run) => [run.id, run]));
  const latestReportByProject = new Map<
    string,
    { reportId: string; version: number; status: string }
  >();
  for (const report of reports) {
    if (!latestReportByProject.has(report.projectId)) {
      latestReportByProject.set(report.projectId, {
        reportId: report.id,
        version: report.version,
        status: report.status,
      });
    }
  }
  const dispatchByHandoff = new Map<string, (typeof dispatches)[number]>();
  for (const dispatch of dispatches) {
    dispatchByHandoff.set(dispatch.handoffId, dispatch);
  }
  for (const handoff of handoffs) {
    const dispatch = dispatchByHandoff.get(handoff.id) ?? null;
    let report: SurveyReportState | null = null;
    if (dispatch) {
      const latestForDispatch = reports.find(
        (item) => item.dispatchId === dispatch.id,
      );
      if (latestForDispatch) {
        report = await loadSurveyReportState({
          projectId: handoff.projectId,
          reportId: latestForDispatch.id,
        });
      }
    }
    let postSurvey: PostSurveyPanelState["postSurvey"] = null;
    const run = handoff.boundSelectionRunId
      ? runById.get(handoff.boundSelectionRunId) ?? null
      : null;
    if (run) {
      const snapshot = run.inputSnapshot as {
        selectionBasis?: unknown;
        surveyReportId?: unknown;
        surveyReportVersion?: unknown;
      } | null;
      if (
        snapshot &&
        snapshot.selectionBasis === "POST_SURVEY" &&
        typeof snapshot.surveyReportId === "string" &&
        typeof snapshot.surveyReportVersion === "number"
      ) {
        const latest = latestReportByProject.get(handoff.projectId) ?? null;
        let needsReviewReason: string | null = null;
        if (!latest) {
          needsReviewReason = "现场记录已不可读取，需重新确认。";
        } else if (latest.reportId !== snapshot.surveyReportId) {
          needsReviewReason = "现场记录已更新，需按最新报告重新核实。";
        } else if (latest.version !== snapshot.surveyReportVersion) {
          needsReviewReason = `现场记录已更新到 v${latest.version}，需重新核对后再次选型。`;
        } else if (latest.status !== "CONFIRMED") {
          needsReviewReason = "现场记录当前未处于资料核对通过状态，方案需复核。";
        }
        postSurvey = {
          reportId: snapshot.surveyReportId,
          reportVersion: snapshot.surveyReportVersion,
          selectionRunId: run.id,
          needsReview: needsReviewReason !== null,
          needsReviewReason,
        };
      }
    }
    const alreadySelectedForReportVersion = Boolean(
      report &&
        runs.some((candidate) => {
          const candidateSnapshot = candidate.inputSnapshot as {
            selectionBasis?: unknown;
            surveyReportId?: unknown;
            surveyReportVersion?: unknown;
          } | null;
          return (
            candidate.projectId === handoff.projectId &&
            candidateSnapshot?.selectionBasis === "POST_SURVEY" &&
            candidateSnapshot.surveyReportId === report.reportId &&
            candidateSnapshot.surveyReportVersion === report.version
          );
        }),
    );
    result.set(handoff.id, {
      alreadySelectedForReportVersion,
      report,
      latestReportForProject: latestReportByProject.get(handoff.projectId) ?? null,
      postSurvey,
    });
  }
  return result;
}

export interface ConfirmedSurveyReportForVerification {
  reportId: string;
  isLatest: boolean;
  projectId: string;
  projectName: string;
  reportVersion: number;
  surveyUnit: string;
  surveyorName: string;
  submittedAt: Date;
  verifiedFields: SurveyFieldVerificationRecord[];
  missingVerificationFields: SurveyVerificationFieldDefinition[];
  measurements: Record<string, unknown>;
}

export async function loadConfirmedReportsForVerification(
  actor: Actor,
): Promise<ConfirmedSurveyReportForVerification[]> {
  const globalReview = actor.globalPermissions.has(PERMISSIONS.SURVEY_REVIEW);
  const projectIds = [...actor.projectPermissions.entries()]
    .filter(([, permissions]) => permissions.has(PERMISSIONS.SURVEY_REVIEW))
    .map(([projectId]) => projectId);
  if (!globalReview && projectIds.length === 0) {
    return [];
  }
  const allReports = await prisma.surveyFieldReport.findMany({
    where: globalReview ? {} : { projectId: { in: projectIds } },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });
  const latestByDispatch = new Map<string, string>();
  for (const report of allReports) {
    if (!latestByDispatch.has(report.dispatchId)) {
      latestByDispatch.set(report.dispatchId, report.id);
    }
  }
  const currentReports = allReports.filter(
    (report) => report.status === "CONFIRMED",
  );
  if (currentReports.length === 0) {
    return [];
  }
  const [projects, surveyors] = await Promise.all([
    prisma.project.findMany({
      where: { id: { in: [...new Set(currentReports.map((r) => r.projectId))] } },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: {
        id: { in: [...new Set(currentReports.map((r) => r.surveyorUserId))] },
      },
      select: { id: true, name: true, username: true, displayUsername: true },
    }),
  ]);
  const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
  const surveyorNameById = new Map(
    surveyors.map((u) => [u.id, u.name || u.displayUsername || u.username || u.id]),
  );
  const result: ConfirmedSurveyReportForVerification[] = [];
  for (const report of currentReports) {
    const state = await loadSurveyReportState({
      projectId: report.projectId,
      reportId: report.id,
    });
    if (!state) {
      continue;
    }
    result.push({
      reportId: report.id,
      isLatest: latestByDispatch.get(report.dispatchId) === report.id,
      projectId: report.projectId,
      projectName: projectNameById.get(report.projectId) ?? "未命名项目",
      reportVersion: report.version,
      surveyUnit: report.surveyUnit,
      surveyorName: surveyorNameById.get(report.surveyorUserId) ?? "勘察人员",
      submittedAt: report.submittedAt,
      verifiedFields: state.verifiedFields,
      missingVerificationFields: state.missingVerificationFields,
      measurements: state.measurements,
    });
  }
  return result;
}
