import { randomUUID } from "node:crypto";

import type {
  InstallationScenario,
  MvpProjectCreateInput,
  ProductCreateInput,
  ProductReviewInput,
  ProductUpdateInput,
  RequirementDraft,
  SalesFollowUpInput,
} from "@elevator/contracts";
import type { SelectionResult } from "../../../../../packages/selection-engine/src/index";

import { appendAuditLog } from "@/modules/audit/log";
import {
  resolveSalesHandoffSelection,
  type SalesHandoffSelectionContext,
} from "@/modules/workbench/selection-consistency";
import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

import {
  buildCatalogCandidateVersion,
  resolveCatalogCreateVerificationStatus,
  resolveCatalogUpdateVerificationStatus,
  type CatalogVerificationStatus,
} from "./catalog-review-policy";
import type {
  AdvisorMessageRecord,
  CatalogProductRecord,
  ConversationSummary,
  RequirementRecord,
  SalesHandoffRecord,
  SelectionRunRecord,
} from "./types";

interface ConversationRow {
  id: string;
  projectId: string;
  provider: "MOCK" | "REAL_PROVIDER";
  status: "ACTIVE" | "CLOSED";
  createdAt: Date;
  messageCount: bigint | number;
  latestMessage: string | null;
}

interface MessageRow {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  provider: "MOCK" | "REAL_PROVIDER";
  structuredPayload: unknown;
  createdAt: Date;
}

interface RequirementRow {
  id: string;
  projectId: string;
  conversationId: string | null;
  installationScenario: InstallationScenario;
  status: "DRAFT" | "CUSTOMER_CONFIRMED";
  version: number;
  fields: RequirementDraft;
  missingFields: string[];
  professionalReviewRequired: boolean;
  updatedAt: Date;
}

interface ProductRow {
  productId: string;
  manufacturer: string;
  brand: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  description: string | null;
  applicableScenarios: InstallationScenario[];
  verificationStatus: "DEMO_MOCK" | "UNVERIFIED" | "VERIFIED" | "EXPIRED";
  sourceReference: string | null;
  specificationSourceReference: string | null;
  priceSourceReference: string | null;
  specificationId: string;
  specificationVersion: number;
  capacityKg: number | null;
  speedMps: string | number | null;
  maxFloors: number | null;
  maxStops: number | null;
  maxTravelM: string | number | null;
  shaftWidthMm: number | null;
  shaftDepthMm: number | null;
  pitDepthMm: number | null;
  overheadMm: number | null;
  machineRoomType: "MRL" | "MR" | "UNKNOWN" | null;
  supportsWheelchairAccess: boolean | null;
  wheelchairAccessSourceReference: string | null;
  priceVersion: number | null;
  minimumAmount: number | null;
  maximumAmount: number | null;
  equipmentPriceAmount: number | null;
  installationFeeAmount: number | null;
  wholeItemPriceAmount: number | null;
  conflictingWholeItemPriceAmount: number | null;
  priceScope:
    | "EQUIPMENT_ONLY"
    | "INSTALLATION_ONLY"
    | "WHOLE_ITEM"
    | "UNKNOWN"
    | "HISTORICAL_PROJECT_EQUIPMENT_ONLY"
    | "HISTORICAL_PROJECT_INSTALLATION_ONLY"
    | "HISTORICAL_PROJECT_WHOLE_ITEM"
    | "HISTORICAL_PROJECT_UNKNOWN"
    | null;
  priceEvidenceConflict: boolean;
  currency: string | null;
  priceRegion: string | null;
  priceValidityStatus: "DEMO_MOCK" | "VALID" | "EXPIRED" | null;
  updatedAt: Date;
}

interface ProductAuditContext {
  actorUserId: string;
  requestId: string;
}

function asJson(value: unknown): string {
  return JSON.stringify(value);
}

function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as Record<string, unknown>;
  if (record.code === "P2002") {
    return true;
  }
  const meta = record.meta;
  if (
    typeof meta === "object" &&
    meta !== null &&
    (meta as Record<string, unknown>).code === "23505"
  ) {
    return true;
  }
  return (
    typeof record.message === "string" &&
    (record.message.includes("23505") ||
      record.message.includes(
        "duplicate key value violates unique constraint",
      ))
  );
}

function assertActionableSalesHandoffSelection<
  T extends {
    id: string;
    requirementId: string;
    status: string;
    createdAt: Date;
  },
>(context: SalesHandoffSelectionContext<T>): void {
  if (context.isActionable) {
    return;
  }
  if (
    context.state === "STALE" ||
    context.handoffRequiresReview
  ) {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_STALE",
      "需求已更新，旧选型仅保留历史。请为当前需求重新生成初步选型后再提交销售交接。",
      409,
    );
  }
  if (
    context.state === "AMBIGUOUS" ||
    context.state === "INVALID_TIMESTAMP"
  ) {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_REVIEW_REQUIRED",
      "当前选型记录存在歧义或时间异常，请先人工核对。",
      409,
    );
  }
  throw new AppError(
    "SALES_HANDOFF_SELECTION_REQUIRED",
    "请先确认当前需求并生成完成的初步选型。",
    409,
  );
}

export async function listConversations(
  projectId: string,
): Promise<ConversationSummary[]> {
  const rows = await prisma.$queryRaw<ConversationRow[]>`
    SELECT
      c."id",
      c."projectId",
      c."provider",
      c."status",
      c."createdAt",
      COUNT(m."id") AS "messageCount",
      (
        SELECT latest."content"
        FROM "advisor_message" latest
        WHERE latest."conversationId" = c."id"
        ORDER BY latest."sequence" DESC
        LIMIT 1
      ) AS "latestMessage"
    FROM "advisor_conversation" c
    LEFT JOIN "advisor_message" m ON m."conversationId" = c."id"
    WHERE c."projectId" = ${projectId}
    GROUP BY c."id"
    ORDER BY c."createdAt" DESC
  `;
  return rows.map((row) => ({
    ...row,
    messageCount: Number(row.messageCount),
  }));
}

export async function createConversation(input: {
  projectId: string;
  userId: string;
}): Promise<{ id: string }> {
  const id = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO "advisor_conversation"
      ("id", "projectId", "createdById", "provider", "status", "createdAt", "updatedAt")
    VALUES
      (${id}, ${input.projectId}, ${input.userId}, 'MOCK', 'ACTIVE', NOW(), NOW())
  `;
  return { id };
}

export async function conversationBelongsToProject(
  conversationId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "advisor_conversation"
    WHERE "id" = ${conversationId} AND "projectId" = ${projectId}
    LIMIT 1
  `;
  return rows.length === 1;
}

export async function listMessages(
  conversationId: string,
): Promise<AdvisorMessageRecord[]> {
  return prisma.$queryRaw<MessageRow[]>`
    SELECT
      "id", "role", "content", "provider", "structuredPayload", "createdAt"
    FROM "advisor_message"
    WHERE "conversationId" = ${conversationId}
    ORDER BY "sequence" ASC
  `;
}

export async function appendMessage(input: {
  conversationId: string;
  role: "USER" | "ASSISTANT";
  content: string;
  provider: "MOCK" | "REAL_PROVIDER";
  structuredPayload?: unknown;
}): Promise<AdvisorMessageRecord> {
  const id = randomUUID();
  return prisma.$transaction(async (tx) => {
    const conversations = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "advisor_conversation"
      WHERE "id" = ${input.conversationId}
      FOR UPDATE
    `;
    if (!conversations[0]) {
      throw new AppError(
        "CONVERSATION_NOT_FOUND",
        "顾问会话不存在。",
        404,
      );
    }
    const sequences = await tx.$queryRaw<Array<{ value: number }>>`
      SELECT COALESCE(MAX("sequence"), 0) + 1 AS value
      FROM "advisor_message"
      WHERE "conversationId" = ${input.conversationId}
    `;
    const sequence = sequences[0]?.value ?? 1;
    await tx.$executeRaw`
      INSERT INTO "advisor_message"
        ("id", "conversationId", "sequence", "role", "content", "provider", "structuredPayload", "createdAt")
      VALUES
        (${id}, ${input.conversationId}, ${sequence},
         ${input.role}::"AdvisorMessageRole", ${input.content},
         ${input.provider}::"AdvisorProviderKind",
         ${input.structuredPayload === undefined ? null : asJson(input.structuredPayload)}::jsonb,
         NOW())
    `;
    await tx.$executeRaw`
      UPDATE "advisor_conversation"
      SET "updatedAt" = NOW()
      WHERE "id" = ${input.conversationId}
    `;
    const rows = await tx.$queryRaw<MessageRow[]>`
      SELECT "id", "role", "content", "provider", "structuredPayload", "createdAt"
      FROM "advisor_message"
      WHERE "id" = ${id}
    `;
    if (!rows[0]) {
      throw new AppError("MESSAGE_CREATE_FAILED", "消息保存失败。", 500);
    }
    return rows[0];
  });
}

export async function getLatestRequirement(
  projectId: string,
): Promise<RequirementRecord | null> {
  const rows = await prisma.$queryRaw<RequirementRow[]>`
    SELECT
      "id", "projectId", "conversationId", "installationScenario",
      "status", "version", "fields", "missingFields",
      "professionalReviewRequired", "updatedAt"
    FROM "building_requirement"
    WHERE "projectId" = ${projectId}
    ORDER BY "version" DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getRequirementById(input: {
  projectId: string;
  requirementId: string;
}): Promise<RequirementRecord | null> {
  const rows = await prisma.$queryRaw<RequirementRow[]>`
    SELECT
      "id", "projectId", "conversationId", "installationScenario",
      "status", "version", "fields", "missingFields",
      "professionalReviewRequired", "updatedAt"
    FROM "building_requirement"
    WHERE "id" = ${input.requirementId}
      AND "projectId" = ${input.projectId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function createRequirementVersion(input: {
  projectId: string;
  conversationId: string | null;
  installationScenario: InstallationScenario;
  fields: RequirementDraft;
  missingFields: string[];
  createdById: string;
  source: "CHAT_USER" | "MOCK_AI" | "USER_EDIT";
  status?: "DRAFT" | "CUSTOMER_CONFIRMED";
  expectedVersion?: number;
}): Promise<RequirementRecord> {
  const id = randomUUID();
  const revisionId = randomUUID();
  return prisma.$transaction(async (tx) => {
    const projects = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project"
      WHERE "id" = ${input.projectId}
      FOR UPDATE
    `;
    if (!projects[0]) {
      throw new AppError("PROJECT_NOT_FOUND", "项目不存在。", 404);
    }
    if (input.expectedVersion !== undefined) {
      const latest = await tx.$queryRaw<Array<{ version: number }>>`
        SELECT "version" FROM "building_requirement"
        WHERE "projectId" = ${input.projectId}
        ORDER BY "version" DESC
        LIMIT 1
      `;
      if (latest[0]?.version !== input.expectedVersion) {
        throw new AppError(
          "REQUIREMENT_VERSION_CONFLICT",
          "需求已被更新，请刷新后重新确认。",
          409,
        );
      }
    }
    const versions = await tx.$queryRaw<Array<{ value: number }>>`
      SELECT COALESCE(MAX("version"), 0) + 1 AS value
      FROM "building_requirement"
      WHERE "projectId" = ${input.projectId}
    `;
    const version = versions[0]?.value ?? 1;
    await tx.$executeRaw`
      INSERT INTO "building_requirement"
        ("id", "projectId", "conversationId", "installationScenario",
         "status", "version", "fields", "missingFields",
         "professionalReviewRequired", "createdById", "updatedById",
         "createdAt", "updatedAt")
      VALUES
        (${id}, ${input.projectId}, ${input.conversationId},
         ${input.installationScenario}::"InstallationScenario",
         ${input.status ?? "DRAFT"}::"RequirementStatus",
         ${version}, ${asJson(input.fields)}::jsonb,
         ${asJson(input.missingFields)}::jsonb,
         TRUE, ${input.createdById}, ${input.createdById}, NOW(), NOW())
    `;
    await tx.$executeRaw`
      INSERT INTO "requirement_revision"
        ("id", "requirementId", "version", "source", "snapshot",
         "missingFields", "status", "createdById", "createdAt")
      VALUES
        (${revisionId}, ${id}, ${version},
         ${input.source}::"RequirementRevisionSource",
         ${asJson(input.fields)}::jsonb,
         ${asJson(input.missingFields)}::jsonb,
         ${input.status ?? "DRAFT"}::"RequirementStatus",
         ${input.createdById}, NOW())
    `;
    const rows = await tx.$queryRaw<RequirementRow[]>`
      SELECT
        "id", "projectId", "conversationId", "installationScenario",
        "status", "version", "fields", "missingFields",
        "professionalReviewRequired", "updatedAt"
      FROM "building_requirement"
      WHERE "id" = ${id}
    `;
    if (!rows[0]) {
      throw new AppError("REQUIREMENT_CREATE_FAILED", "需求保存失败。", 500);
    }
    return rows[0];
  });
}

export async function finishAdvisorRequirementTurn(input: {
  projectId: string;
  conversationId: string;
  expectedRequirementId: string;
  expectedRequirementVersion: number;
  installationScenario: InstallationScenario;
  fields: RequirementDraft;
  missingFields: string[];
  createdById: string;
  source: "MOCK_AI" | "USER_EDIT";
  occurredAt: Date;
  userMessage: {
    id: string;
    content: string;
  };
  assistantMessage: {
    id: string;
    content: string;
    provider?: "MOCK" | "REAL_PROVIDER";
    structuredPayload: unknown;
  };
}): Promise<{
  assistantMessage: AdvisorMessageRecord;
  requirement: RequirementRecord;
}> {
  const requirementId = randomUUID();
  const revisionId = randomUUID();
  return prisma.$transaction(async (tx) => {
    const projects = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project"
      WHERE "id" = ${input.projectId}
      FOR UPDATE
    `;
    if (!projects[0]) {
      throw new AppError("PROJECT_NOT_FOUND", "项目不存在。", 404);
    }
    const conversations = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "advisor_conversation"
      WHERE "id" = ${input.conversationId}
        AND "projectId" = ${input.projectId}
      FOR UPDATE
    `;
    if (!conversations[0]) {
      throw new AppError(
        "CONVERSATION_NOT_FOUND",
        "顾问会话不存在或不属于当前项目。",
        404,
      );
    }
    const latest = await tx.$queryRaw<
      Array<{ id: string; version: number }>
    >`
      SELECT "id", "version"
      FROM "building_requirement"
      WHERE "projectId" = ${input.projectId}
      ORDER BY "version" DESC, "id" DESC
      LIMIT 1
    `;
    if (
      latest[0]?.id !== input.expectedRequirementId ||
      latest[0]?.version !== input.expectedRequirementVersion
    ) {
      throw new AppError(
        "REQUIREMENT_VERSION_CONFLICT",
        "需求已在其他页面更新，请刷新后重新发送本次补答；页面中的未保存内容不会被清除。",
        409,
      );
    }
    const version = input.expectedRequirementVersion + 1;
    await tx.$executeRaw`
      INSERT INTO "building_requirement"
        ("id", "projectId", "conversationId", "installationScenario",
         "status", "version", "fields", "missingFields",
         "professionalReviewRequired", "createdById", "updatedById",
         "createdAt", "updatedAt")
      VALUES
        (${requirementId}, ${input.projectId}, ${input.conversationId},
         ${input.installationScenario}::"InstallationScenario",
         'DRAFT'::"RequirementStatus", ${version},
         ${asJson(input.fields)}::jsonb,
         ${asJson(input.missingFields)}::jsonb,
         TRUE, ${input.createdById}, ${input.createdById},
         ${input.occurredAt}, ${input.occurredAt})
    `;
    await tx.$executeRaw`
      INSERT INTO "requirement_revision"
        ("id", "requirementId", "version", "source", "snapshot",
         "missingFields", "status", "createdById", "createdAt")
      VALUES
        (${revisionId}, ${requirementId}, ${version},
         ${input.source}::"RequirementRevisionSource",
         ${asJson(input.fields)}::jsonb,
         ${asJson(input.missingFields)}::jsonb,
         'DRAFT'::"RequirementStatus",
         ${input.createdById}, ${input.occurredAt})
    `;
    const sequences = await tx.$queryRaw<Array<{ value: number }>>`
      SELECT COALESCE(MAX("sequence"), 0) + 1 AS value
      FROM "advisor_message"
      WHERE "conversationId" = ${input.conversationId}
    `;
    const userSequence = sequences[0]?.value ?? 1;
    const assistantSequence = userSequence + 1;
    await tx.$executeRaw`
      INSERT INTO "advisor_message"
        ("id", "conversationId", "sequence", "role", "content", "provider",
         "structuredPayload", "createdAt")
      VALUES
        (${input.userMessage.id}, ${input.conversationId}, ${userSequence},
         'USER'::"AdvisorMessageRole", ${input.userMessage.content},
         'MOCK'::"AdvisorProviderKind", NULL, ${input.occurredAt})
    `;
    await tx.$executeRaw`
      INSERT INTO "advisor_message"
        ("id", "conversationId", "sequence", "role", "content", "provider",
         "structuredPayload", "createdAt")
      VALUES
        (${input.assistantMessage.id}, ${input.conversationId},
         ${assistantSequence}, 'ASSISTANT'::"AdvisorMessageRole",
         ${input.assistantMessage.content},
         ${input.assistantMessage.provider ?? "MOCK"}::"AdvisorProviderKind",
         ${asJson(input.assistantMessage.structuredPayload)}::jsonb,
         ${input.occurredAt})
    `;
    await tx.$executeRaw`
      UPDATE "advisor_conversation"
      SET "updatedAt" = ${input.occurredAt}
      WHERE "id" = ${input.conversationId}
    `;
    const requirementRows = await tx.$queryRaw<RequirementRow[]>`
      SELECT
        "id", "projectId", "conversationId", "installationScenario",
        "status", "version", "fields", "missingFields",
        "professionalReviewRequired", "updatedAt"
      FROM "building_requirement"
      WHERE "id" = ${requirementId}
    `;
    const assistantRows = await tx.$queryRaw<MessageRow[]>`
      SELECT "id", "role", "content", "provider", "structuredPayload", "createdAt"
      FROM "advisor_message"
      WHERE "id" = ${input.assistantMessage.id}
    `;
    if (!requirementRows[0] || !assistantRows[0]) {
      throw new AppError(
        "ADVISOR_TURN_CREATE_FAILED",
        "顾问需求更新失败。",
        500,
      );
    }
    return {
      requirement: requirementRows[0],
      assistantMessage: assistantRows[0],
    };
  });
}

export async function confirmRequirement(input: {
  projectId: string;
  expectedVersion: number;
  actorUserId: string;
}): Promise<RequirementRecord> {
  const current = await getLatestRequirement(input.projectId);
  if (!current || current.version !== input.expectedVersion) {
    throw new AppError(
      "REQUIREMENT_VERSION_CONFLICT",
      "需求已被更新，请刷新后重新确认。",
      409,
    );
  }
  if (current.missingFields.length > 0) {
    throw new AppError(
      "REQUIREMENT_INCOMPLETE",
      "仍有必填需求未补充。",
      409,
    );
  }
  return createRequirementVersion({
    projectId: current.projectId,
    conversationId: current.conversationId,
    installationScenario: current.installationScenario,
    fields: current.fields,
    missingFields: [],
    createdById: input.actorUserId,
    source: "USER_EDIT",
    status: "CUSTOMER_CONFIRMED",
    expectedVersion: input.expectedVersion,
  });
}

function productFromRow(row: ProductRow): CatalogProductRecord {
  const speed =
    row.speedMps === null ? undefined : Number(row.speedMps);
  const maxTravel =
    row.maxTravelM === null ? undefined : Number(row.maxTravelM);
  return {
    productId: row.productId,
    manufacturer: row.manufacturer,
    brand: row.brand,
    modelCode: row.modelCode,
    configurationCode: row.configurationCode,
    name: row.name,
    description: row.description ?? undefined,
    sourceReference: row.sourceReference ?? undefined,
    candidateVersion: buildCatalogCandidateVersion({
      specificationVersion: row.specificationVersion,
      priceVersion: row.priceVersion,
    }),
    applicableScenarios: row.applicableScenarios,
    verificationStatus: row.verificationStatus,
    specification: {
      capacityKg: row.capacityKg ?? undefined,
      speedMps: speed,
      maxFloors: row.maxFloors ?? undefined,
      maxStops: row.maxStops ?? undefined,
      maxTravelM: maxTravel,
      shaftWidthMm: row.shaftWidthMm ?? undefined,
      shaftDepthMm: row.shaftDepthMm ?? undefined,
      pitDepthMm: row.pitDepthMm ?? undefined,
      overheadMm: row.overheadMm ?? undefined,
      machineRoomType: row.machineRoomType ?? undefined,
      supportsWheelchairAccess:
        row.supportsWheelchairAccess ?? undefined,
      wheelchairAccessSourceReference:
        row.wheelchairAccessSourceReference ?? undefined,
    },
    price:
      row.priceVersion === null
        ? undefined
        : {
            minimumAmount: row.minimumAmount ?? undefined,
            maximumAmount: row.maximumAmount ?? undefined,
            equipmentPriceAmount:
              row.equipmentPriceAmount ?? undefined,
            installationFeeAmount:
              row.installationFeeAmount ?? undefined,
            wholeItemPriceAmount:
              row.wholeItemPriceAmount ?? undefined,
            conflictingWholeItemPriceAmount:
              row.conflictingWholeItemPriceAmount ?? undefined,
            priceScope: row.priceScope ?? undefined,
            priceEvidenceConflict: row.priceEvidenceConflict,
            currency: row.currency ?? "CNY",
            region: row.priceRegion ?? undefined,
            validityStatus: row.priceValidityStatus ?? "EXPIRED",
            sourceReference: row.priceSourceReference ?? undefined,
          },
    specificationSourceReference:
      row.specificationSourceReference ?? undefined,
    priceSourceReference: row.priceSourceReference ?? undefined,
    sourceReferences: [
      row.sourceReference,
      row.specificationSourceReference,
      row.wheelchairAccessSourceReference,
      row.priceSourceReference,
    ].filter((value): value is string => Boolean(value)),
    specificationId: row.specificationId,
    specificationVersion: row.specificationVersion,
    priceVersion: row.priceVersion,
    updatedAt: row.updatedAt,
  };
}

export async function listCatalogProducts(): Promise<CatalogProductRecord[]> {
  const rows = await prisma.$queryRaw<ProductRow[]>`
    SELECT
      p."id" AS "productId", m."name" AS "manufacturer", b."name" AS "brand",
      p."modelCode", p."configurationCode", p."name", p."description",
      p."applicableScenarios",
      p."verificationStatus",
      p."sourceReference",
      s."sourceReference" AS "specificationSourceReference",
      pr."sourceReference" AS "priceSourceReference",
      s."id" AS "specificationId",
      s."version" AS "specificationVersion", s."capacityKg", s."speedMps",
      s."maxFloors", s."maxStops", s."maxTravelM", s."shaftWidthMm", s."shaftDepthMm",
      s."pitDepthMm", s."overheadMm", s."machineRoomType",
      s."supportsWheelchairAccess", s."wheelchairAccessSourceReference",
      pr."version" AS "priceVersion", pr."minimumAmount", pr."maximumAmount",
      pr."equipmentPriceAmount", pr."installationFeeAmount",
      pr."wholeItemPriceAmount", pr."conflictingWholeItemPriceAmount",
      pr."priceScope",
      pr."priceEvidenceConflict",
      pr."currency", pr."region" AS "priceRegion",
      pr."validityStatus" AS "priceValidityStatus",
      GREATEST(p."updatedAt", s."createdAt") AS "updatedAt"
    FROM "product_model" p
    JOIN "product_brand" b ON b."id" = p."brandId"
    JOIN "product_manufacturer" m ON m."id" = b."manufacturerId"
    JOIN LATERAL (
      SELECT * FROM "product_specification"
      WHERE "productId" = p."id"
      ORDER BY "version" DESC
      LIMIT 1
    ) s ON TRUE
    LEFT JOIN LATERAL (
      SELECT * FROM "product_price"
      WHERE "productId" = p."id"
      ORDER BY "version" DESC
      LIMIT 1
    ) pr ON TRUE
    WHERE p."active" = TRUE
    ORDER BY m."name", b."name", p."modelCode", p."configurationCode"
  `;
  return rows.map(productFromRow);
}

export async function getCatalogProduct(
  productId: string,
): Promise<CatalogProductRecord | null> {
  const rows = await prisma.$queryRaw<ProductRow[]>`
    SELECT
      p."id" AS "productId", m."name" AS "manufacturer", b."name" AS "brand",
      p."modelCode", p."configurationCode", p."name", p."description",
      p."applicableScenarios",
      p."verificationStatus",
      p."sourceReference",
      s."sourceReference" AS "specificationSourceReference",
      pr."sourceReference" AS "priceSourceReference",
      s."id" AS "specificationId",
      s."version" AS "specificationVersion", s."capacityKg", s."speedMps",
      s."maxFloors", s."maxStops", s."maxTravelM", s."shaftWidthMm", s."shaftDepthMm",
      s."pitDepthMm", s."overheadMm", s."machineRoomType",
      s."supportsWheelchairAccess", s."wheelchairAccessSourceReference",
      pr."version" AS "priceVersion", pr."minimumAmount", pr."maximumAmount",
      pr."equipmentPriceAmount", pr."installationFeeAmount",
      pr."wholeItemPriceAmount", pr."conflictingWholeItemPriceAmount",
      pr."priceScope",
      pr."priceEvidenceConflict",
      pr."currency", pr."region" AS "priceRegion",
      pr."validityStatus" AS "priceValidityStatus",
      GREATEST(p."updatedAt", s."createdAt") AS "updatedAt"
    FROM "product_model" p
    JOIN "product_brand" b ON b."id" = p."brandId"
    JOIN "product_manufacturer" m ON m."id" = b."manufacturerId"
    JOIN LATERAL (
      SELECT * FROM "product_specification"
      WHERE "productId" = p."id"
      ORDER BY "version" DESC
      LIMIT 1
    ) s ON TRUE
    LEFT JOIN LATERAL (
      SELECT * FROM "product_price"
      WHERE "productId" = p."id"
      ORDER BY "version" DESC
      LIMIT 1
    ) pr ON TRUE
    WHERE p."id" = ${productId}
    LIMIT 1
  `;
  return rows[0] ? productFromRow(rows[0]) : null;
}

export async function createCatalogProduct(
  input: ProductCreateInput,
  audit: ProductAuditContext,
): Promise<string> {
  const createPolicy = resolveCatalogCreateVerificationStatus(
    input.verificationStatus,
  );
  if (!createPolicy.ok) {
    throw new AppError(
      createPolicy.code,
      createPolicy.message,
      createPolicy.status,
    );
  }
  const effectiveStatus = createPolicy.verificationStatus;
  const manufacturerId = randomUUID();
  const brandId = randomUUID();
  const productId = randomUUID();
  const specificationId = randomUUID();
  const priceId = randomUUID();

  try {
    await prisma.$transaction(async (tx) => {
      const manufacturers = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "product_manufacturer"
          ("id", "name", "supplier", "verificationStatus", "sourceReference", "createdAt", "updatedAt")
        VALUES
          (${manufacturerId}, ${input.manufacturerName}, ${input.manufacturerName},
           ${effectiveStatus}::"CatalogVerificationStatus",
           ${input.sourceReference ?? null}, NOW(), NOW())
        ON CONFLICT ("name") DO NOTHING
        RETURNING "id"
      `;
      let resolvedManufacturerId = manufacturers[0]?.id;
      if (!resolvedManufacturerId) {
        const existingManufacturers = await tx.$queryRaw<
          Array<{ id: string }>
        >`
          SELECT "id"
          FROM "product_manufacturer"
          WHERE "name" = ${input.manufacturerName}
          LIMIT 1
        `;
        resolvedManufacturerId = existingManufacturers[0]?.id;
      }
      if (!resolvedManufacturerId) {
        throw new AppError("CATALOG_WRITE_FAILED", "厂商保存失败。", 500);
      }
      const brands = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "product_brand"
          ("id", "manufacturerId", "name", "verificationStatus", "createdAt", "updatedAt")
        VALUES
          (${brandId}, ${resolvedManufacturerId}, ${input.brandName},
           ${effectiveStatus}::"CatalogVerificationStatus", NOW(), NOW())
        ON CONFLICT ("manufacturerId", "name") DO NOTHING
        RETURNING "id"
      `;
      let resolvedBrandId = brands[0]?.id;
      if (!resolvedBrandId) {
        const existingBrands = await tx.$queryRaw<
          Array<{ id: string }>
        >`
          SELECT "id"
          FROM "product_brand"
          WHERE "manufacturerId" = ${resolvedManufacturerId}
            AND "name" = ${input.brandName}
          LIMIT 1
        `;
        resolvedBrandId = existingBrands[0]?.id;
      }
      if (!resolvedBrandId) {
        throw new AppError("CATALOG_WRITE_FAILED", "品牌保存失败。", 500);
      }
      const duplicateProducts = await tx.$queryRaw<
        Array<{ id: string }>
      >`
        SELECT "id"
        FROM "product_model"
        WHERE "brandId" = ${resolvedBrandId}
          AND "modelCode" = ${input.modelCode}
          AND "configurationCode" = ${input.configurationCode}
        LIMIT 1
      `;
      if (duplicateProducts[0]) {
        throw new AppError(
          "CATALOG_CONFIGURATION_DUPLICATE",
          `同品牌、型号和配置标识“${input.configurationCode}”的产品已存在；请修改配置标识或直接编辑已有配置，系统未覆盖已有资料。`,
          409,
        );
      }
      await tx.$executeRaw`
        INSERT INTO "product_model"
          ("id", "brandId", "modelCode", "configurationCode", "name",
           "description", "applicableScenarios", "verificationStatus",
           "sourceReference", "active", "createdAt", "updatedAt")
        VALUES
          (${productId}, ${resolvedBrandId}, ${input.modelCode},
           ${input.configurationCode}, ${input.name},
           ${input.description ?? null}, ${asJson(input.applicableScenarios)}::jsonb,
           ${effectiveStatus}::"CatalogVerificationStatus",
           ${input.sourceReference ?? null}, TRUE, NOW(), NOW())
      `;
      await tx.$executeRaw`
        INSERT INTO "product_specification"
          ("id", "productId", "version", "capacityKg", "speedMps", "maxFloors",
           "maxStops", "maxTravelM", "shaftWidthMm", "shaftDepthMm", "pitDepthMm",
           "overheadMm", "doorConfiguration", "machineRoomType",
           "supportsWheelchairAccess", "wheelchairAccessSourceReference",
           "sourceReference", "verificationStatus", "createdAt")
        VALUES
          (${specificationId}, ${productId}, 1,
           ${input.specification.capacityKg ?? null},
           ${input.specification.speedMps ?? null},
           ${input.specification.maxFloors ?? null},
           ${input.specification.maxStops ?? null},
           ${input.specification.maxTravelM ?? null},
           ${input.specification.shaftWidthMm ?? null},
           ${input.specification.shaftDepthMm ?? null},
           ${input.specification.pitDepthMm ?? null},
           ${input.specification.overheadMm ?? null},
           ${input.specification.doorConfiguration ?? null},
           ${input.specification.machineRoomType},
           ${input.specification.supportsWheelchairAccess ?? null},
           ${input.specification.wheelchairAccessSourceReference ?? null},
           ${input.sourceReference ?? null},
           ${effectiveStatus}::"CatalogVerificationStatus", NOW())
      `;
      if (input.price) {
        await tx.$executeRaw`
          INSERT INTO "product_price"
            ("id", "productId", "version", "currency", "region",
             "minimumAmount", "maximumAmount",
             "equipmentPriceAmount", "installationFeeAmount",
             "wholeItemPriceAmount", "conflictingWholeItemPriceAmount",
             "priceScope", "priceEvidenceConflict",
             "sourceReference",
             "validityStatus", "createdAt")
          VALUES
            (${priceId}, ${productId}, 1, ${input.price.currency},
             ${input.price.region}, ${input.price.minimumAmount ?? null},
             ${input.price.maximumAmount ?? null},
             ${input.price.equipmentPriceAmount ?? null},
             ${input.price.installationFeeAmount ?? null},
             ${input.price.wholeItemPriceAmount ?? null},
             ${input.price.conflictingWholeItemPriceAmount ?? null},
             ${input.price.priceScope ?? null},
             ${input.price.priceEvidenceConflict ?? false},
             ${input.price.sourceReference ?? null},
             ${input.price.validityStatus}::"PriceValidityStatus", NOW())
        `;
      }
      await appendAuditLog(tx, {
        actorUserId: audit.actorUserId,
        action: "catalog.product.created",
        objectType: "ProductModel",
        objectId: productId,
        newValue: {
          manufacturerName: input.manufacturerName,
          brandName: input.brandName,
          modelCode: input.modelCode,
          configurationCode: input.configurationCode,
          name: input.name,
          applicableScenarios: input.applicableScenarios,
          verificationStatus: effectiveStatus,
          sourceReference: input.sourceReference ?? null,
          specificationVersion: 1,
          priceVersion: input.price ? 1 : null,
        },
        requestId: audit.requestId,
      });
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    if (isUniqueConstraintViolation(error)) {
      throw new AppError(
        "CATALOG_CONFIGURATION_DUPLICATE",
        `同品牌、型号和配置标识“${input.configurationCode}”的产品已存在；请修改配置标识或直接编辑已有配置，系统未覆盖已有资料。`,
        409,
      );
    }
    throw error;
  }

  return productId;
}

export async function seedDemoCatalog(
  audit: ProductAuditContext,
): Promise<number> {
  const existing = await listCatalogProducts();
  if (existing.length > 0) {
    throw new AppError(
      "CATALOG_NOT_EMPTY",
      "目录已有数据，不能重复载入演示产品。",
      409,
    );
  }
  const products: ProductCreateInput[] = [
    {
      manufacturerName: "虚构厂家甲",
      brandName: "甲品牌",
      modelCode: "E100",
      configurationCode: "1000KG-1.0MPS-MRL",
      name: "DEMO 经济型 1000kg",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference: "Blueprint DEMO_MOCK catalog",
      specification: {
        capacityKg: 1000,
        speedMps: 1,
        maxFloors: 18,
        maxStops: 18,
        maxTravelM: 51,
        shaftWidthMm: 2200,
        shaftDepthMm: 2100,
        pitDepthMm: 1500,
        overheadMm: 4500,
        machineRoomType: "MRL",
      },
      price: {
        minimumAmount: 280_000,
        maximumAmount: 310_000,
        equipmentPriceAmount: 240_000,
        installationFeeAmount: 40_000,
        wholeItemPriceAmount: 280_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "Blueprint DEMO_MOCK catalog",
      },
    },
    {
      manufacturerName: "虚构厂家甲",
      brandName: "甲品牌",
      modelCode: "E200",
      configurationCode: "1000KG-1.5MPS-MRL",
      name: "DEMO 均衡型 1000kg",
      applicableScenarios: [
        "OLD_BUILDING_ADDITION",
        "NEW_BUILDING_INSTALLATION",
      ],
      verificationStatus: "DEMO_MOCK",
      sourceReference: "Blueprint DEMO_MOCK catalog",
      specification: {
        capacityKg: 1000,
        speedMps: 1.5,
        maxFloors: 18,
        maxStops: 18,
        maxTravelM: 51,
        shaftWidthMm: 2200,
        shaftDepthMm: 2100,
        pitDepthMm: 1500,
        overheadMm: 4500,
        machineRoomType: "MRL",
      },
      price: {
        minimumAmount: 320_000,
        maximumAmount: 360_000,
        equipmentPriceAmount: 280_000,
        installationFeeAmount: 40_000,
        wholeItemPriceAmount: 320_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "Blueprint DEMO_MOCK catalog",
      },
    },
    {
      manufacturerName: "虚构厂家乙",
      brandName: "乙品牌",
      modelCode: "B300",
      configurationCode: "1150KG-1.75MPS-MRL",
      name: "DEMO 改善型 1150kg",
      applicableScenarios: [
        "OLD_BUILDING_ADDITION",
        "EXISTING_ELEVATOR_RENOVATION",
        "NEW_BUILDING_INSTALLATION",
      ],
      verificationStatus: "DEMO_MOCK",
      sourceReference: "Blueprint DEMO_MOCK catalog",
      specification: {
        capacityKg: 1150,
        speedMps: 1.75,
        maxFloors: 18,
        maxStops: 18,
        maxTravelM: 51,
        shaftWidthMm: 2300,
        shaftDepthMm: 2200,
        pitDepthMm: 1500,
        overheadMm: 4500,
        machineRoomType: "MRL",
      },
      price: {
        minimumAmount: 330_000,
        maximumAmount: 370_000,
        equipmentPriceAmount: 290_000,
        installationFeeAmount: 40_000,
        wholeItemPriceAmount: 330_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "Blueprint DEMO_MOCK catalog",
      },
    },
    {
      manufacturerName: "虚构厂家乙",
      brandName: "乙品牌",
      modelCode: "B400",
      configurationCode: "800KG-1.0MPS-MRL",
      name: "DEMO 紧凑型 800kg",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference: "Blueprint DEMO_MOCK catalog",
      specification: {
        capacityKg: 800,
        speedMps: 1,
        maxFloors: 18,
        maxStops: 18,
        maxTravelM: 51,
        shaftWidthMm: 2000,
        shaftDepthMm: 1900,
        pitDepthMm: 1500,
        overheadMm: 4500,
        machineRoomType: "MRL",
      },
      price: {
        minimumAmount: 250_000,
        maximumAmount: 280_000,
        equipmentPriceAmount: 230_000,
        installationFeeAmount: 20_000,
        wholeItemPriceAmount: 250_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "Blueprint DEMO_MOCK catalog",
      },
    },
    {
      manufacturerName: "虚构厂家丙",
      brandName: "丙品牌",
      modelCode: "R630",
      configurationCode: "630KG-1.0MPS-MRL-8STOP",
      name: "DEMO 基准型 630kg",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference: "DEMO_MOCK 广州旧楼8站对比基准（非工程适配）",
      specification: {
        capacityKg: 630,
        speedMps: 1,
        maxFloors: 18,
        maxStops: 8,
        maxTravelM: 51,
        shaftWidthMm: 1500,
        shaftDepthMm: 1400,
        pitDepthMm: 1200,
        overheadMm: 3800,
        machineRoomType: "MRL",
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成轮椅通行配置来源（非工程适配）",
      },
      price: {
        minimumAmount: 630_000,
        maximumAmount: 630_000,
        equipmentPriceAmount: 570_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 630_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK synthetic 8-stop whole-item quote",
      },
    },
    {
      manufacturerName: "虚构厂家丙",
      brandName: "丙品牌",
      modelCode: "R630-NW",
      configurationCode: "630KG-1.0MPS-MRL-8STOP-NO-WHEELCHAIR",
      name: "DEMO 对照型 630kg（无轮椅配置）",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference:
        "DEMO_MOCK 广州旧楼8站对比：未覆盖轮椅通行的同价候选（非工程适配）",
      specification: {
        capacityKg: 630,
        speedMps: 1,
        maxFloors: 18,
        maxStops: 8,
        maxTravelM: 51,
        shaftWidthMm: 1500,
        shaftDepthMm: 1400,
        pitDepthMm: 1200,
        overheadMm: 3800,
        machineRoomType: "MRL",
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成配置：不提供轮椅通行配置（非工程适配）",
      },
      price: {
        minimumAmount: 630_000,
        maximumAmount: 630_000,
        equipmentPriceAmount: 570_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 630_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference:
          "DEMO_MOCK synthetic 8-stop whole-item quote (no wheelchair support)",
      },
    },
    {
      manufacturerName: "虚构厂家丙",
      brandName: "丙品牌",
      modelCode: "R630-L7",
      configurationCode: "630KG-1.0MPS-MRL-7STOP",
      name: "DEMO 对照型 630kg（7站上限）",
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference:
        "DEMO_MOCK 广州旧楼8站对比：停靠覆盖不足的预算外对照（非工程适配）",
      specification: {
        capacityKg: 630,
        speedMps: 1,
        maxFloors: 18,
        maxStops: 7,
        maxTravelM: 51,
        shaftWidthMm: 1500,
        shaftDepthMm: 1400,
        pitDepthMm: 1200,
        overheadMm: 3800,
        machineRoomType: "MRL",
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成配置：7站上限且不提供轮椅通行配置（非工程适配）",
      },
      price: {
        minimumAmount: 630_000,
        maximumAmount: 630_000,
        equipmentPriceAmount: 570_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 630_000,
        priceScope: "WHOLE_ITEM",
        priceEvidenceConflict: false,
        currency: "CNY",
        region: "DEMO",
        validityStatus: "DEMO_MOCK",
        sourceReference:
          "DEMO_MOCK synthetic 8-stop whole-item quote (7-stop limit)",
      },
    },
  ];
  for (const product of products) {
    await createCatalogProduct(product, audit);
  }
  return products.length;
}

export async function updateCatalogProduct(
  productId: string,
  input: ProductUpdateInput,
  audit: ProductAuditContext,
): Promise<{
  verificationStatus: CatalogVerificationStatus;
  reviewInvalidated: boolean;
}> {
  return prisma.$transaction(async (tx) => {
    const previousRows = await tx.$queryRaw<Array<{
      name: string;
      configurationCode: string;
      verificationStatus: CatalogVerificationStatus;
    }>>`
      SELECT "name", "configurationCode",
             "verificationStatus"::text AS "verificationStatus"
      FROM "product_model"
      WHERE "id" = ${productId}
      FOR UPDATE
    `;
    const previous = previousRows[0];
    if (!previous) {
      throw new AppError("PRODUCT_NOT_FOUND", "产品不存在。", 404);
    }
    const updatePolicy = resolveCatalogUpdateVerificationStatus({
      currentStatus: previous.verificationStatus,
      requestedStatus: input.verificationStatus,
    });
    if (!updatePolicy.ok) {
      throw new AppError(
        updatePolicy.code,
        updatePolicy.message,
        updatePolicy.status,
      );
    }
    const effectiveStatus = updatePolicy.verificationStatus;
    const changed = await tx.$executeRaw`
      UPDATE "product_model"
      SET "name" = ${input.name},
          "description" = ${input.description ?? null},
          "applicableScenarios" = ${asJson(input.applicableScenarios)}::jsonb,
          "verificationStatus" = ${effectiveStatus}::"CatalogVerificationStatus",
          "sourceReference" = ${input.sourceReference ?? null},
          "updatedAt" = NOW()
      WHERE "id" = ${productId}
    `;
    if (changed !== 1) {
      throw new AppError("PRODUCT_NOT_FOUND", "产品不存在。", 404);
    }
    await tx.$executeRaw`
      INSERT INTO "product_specification"
        ("id", "productId", "version", "capacityKg", "speedMps", "maxFloors",
         "maxStops", "maxTravelM", "shaftWidthMm", "shaftDepthMm", "pitDepthMm",
         "overheadMm", "doorConfiguration", "machineRoomType",
         "supportsWheelchairAccess", "wheelchairAccessSourceReference",
         "sourceReference", "verificationStatus", "createdAt")
      VALUES
        (${randomUUID()}, ${productId},
        (SELECT COALESCE(MAX("version"), 0) + 1 FROM "product_specification" WHERE "productId" = ${productId}),
        ${input.specification.capacityKg ?? null},
        ${input.specification.speedMps ?? null},
        ${input.specification.maxFloors ?? null},
        ${input.specification.maxStops ?? null},
        ${input.specification.maxTravelM ?? null},
        ${input.specification.shaftWidthMm ?? null},
        ${input.specification.shaftDepthMm ?? null},
        ${input.specification.pitDepthMm ?? null},
        ${input.specification.overheadMm ?? null},
        ${input.specification.doorConfiguration ?? null},
        ${input.specification.machineRoomType},
        ${input.specification.supportsWheelchairAccess ?? null},
        ${input.specification.wheelchairAccessSourceReference ?? null},
        ${input.sourceReference ?? null},
        ${effectiveStatus}::"CatalogVerificationStatus", NOW())
    `;
    if (input.price) {
      await tx.$executeRaw`
        INSERT INTO "product_price"
          ("id", "productId", "version", "currency", "region",
           "minimumAmount", "maximumAmount",
           "equipmentPriceAmount", "installationFeeAmount",
           "wholeItemPriceAmount", "conflictingWholeItemPriceAmount",
           "priceScope", "priceEvidenceConflict",
           "sourceReference",
           "validityStatus", "createdAt")
        VALUES
          (${randomUUID()}, ${productId},
          (SELECT COALESCE(MAX("version"), 0) + 1 FROM "product_price" WHERE "productId" = ${productId}),
          ${input.price.currency}, ${input.price.region},
          ${input.price.minimumAmount ?? null},
          ${input.price.maximumAmount ?? null},
          ${input.price.equipmentPriceAmount ?? null},
          ${input.price.installationFeeAmount ?? null},
          ${input.price.wholeItemPriceAmount ?? null},
          ${input.price.conflictingWholeItemPriceAmount ?? null},
          ${input.price.priceScope ?? null},
          ${input.price.priceEvidenceConflict ?? false},
          ${input.price.sourceReference ?? null},
          ${input.price.validityStatus}::"PriceValidityStatus", NOW())
      `;
    }
    await appendAuditLog(tx, {
      actorUserId: audit.actorUserId,
      action: "catalog.product.updated",
      objectType: "ProductModel",
      objectId: productId,
      oldValue: {
        name: previous.name,
        configurationCode: previous.configurationCode,
        verificationStatus: previous.verificationStatus,
      },
      newValue: {
        name: input.name,
        configurationCode: previous.configurationCode,
        applicableScenarios: input.applicableScenarios,
        verificationStatus: effectiveStatus,
        reviewInvalidated: updatePolicy.reviewInvalidated,
        sourceReference: input.sourceReference ?? null,
        specificationChanged: true,
        priceChanged: Boolean(input.price),
      },
      requestId: audit.requestId,
    });
    return {
      verificationStatus: effectiveStatus,
      reviewInvalidated: updatePolicy.reviewInvalidated,
    };
  });
}

export async function reviewCatalogProduct(
  productId: string,
  input: ProductReviewInput,
  audit: ProductAuditContext,
): Promise<{
  productId: string;
  verificationStatus: ProductReviewInput["decision"];
}> {
  let result: {
    productId: string;
    verificationStatus: ProductReviewInput["decision"];
  } | null = null;
  await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "product_model"
      WHERE "id" = ${productId}
      FOR UPDATE
    `;
    if (!lockedRows[0]) {
      throw new AppError("PRODUCT_NOT_FOUND", "产品不存在。", 404);
    }
    const currentRows = await tx.$queryRaw<
      Array<{
        verificationStatus: string;
        sourceReference: string | null;
        configurationCode: string;
        specificationVersion: number;
        priceVersion: number | null;
      }>
    >`
      SELECT
        p."verificationStatus"::text AS "verificationStatus",
        p."sourceReference",
        p."configurationCode",
        s."version" AS "specificationVersion",
        pr."version" AS "priceVersion"
      FROM "product_model" p
      JOIN LATERAL (
        SELECT "version"
        FROM "product_specification"
        WHERE "productId" = p."id"
        ORDER BY "version" DESC
        LIMIT 1
      ) s ON TRUE
      LEFT JOIN LATERAL (
        SELECT "version"
        FROM "product_price"
        WHERE "productId" = p."id"
        ORDER BY "version" DESC
        LIMIT 1
      ) pr ON TRUE
      WHERE p."id" = ${productId}
      LIMIT 1
    `;
    const current = currentRows[0];
    if (!current) {
      throw new AppError("PRODUCT_NOT_FOUND", "产品不存在。", 404);
    }
    if (current.verificationStatus === "DEMO_MOCK") {
      throw new AppError(
        "DEMO_PRODUCT_REVIEW_NOT_ALLOWED",
        "DEMO_MOCK 演示产品不进入公开资料来源人工审核。",
        409,
      );
    }
    const currentCandidateVersion = buildCatalogCandidateVersion({
      specificationVersion: current.specificationVersion,
      priceVersion: current.priceVersion,
    });
    const requestedCandidateVersion =
      input.candidateVersion?.trim() ?? "";
    if (!requestedCandidateVersion) {
      throw new AppError(
        "CATALOG_CANDIDATE_VERSION_REQUIRED",
        "审核请求缺少候选版本，请刷新审核页面后重新核对。",
        409,
      );
    }
    if (requestedCandidateVersion !== currentCandidateVersion) {
      throw new AppError(
        "CATALOG_CANDIDATE_VERSION_CONFLICT",
        "候选资料已变化，请刷新审核页面后重新核对。",
        409,
      );
    }
    const sourceReference =
      current.sourceReference?.trim() ?? "";
    if (input.decision === "VERIFIED") {
      const hasSourceUrl =
        /https?:\/\/[^\s]+/i.test(sourceReference);
      const hasSourceDate =
        /(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|未标注发布日期)/.test(
          sourceReference,
        );
      if (!hasSourceUrl || !hasSourceDate) {
        throw new AppError(
          "PUBLIC_SOURCE_EVIDENCE_REQUIRED",
          "公开资料候选通过审核前必须保留来源链接和来源日期。",
          409,
        );
      }
    }
    const updated = await tx.$executeRaw`
      UPDATE "product_model"
      SET
        "verificationStatus" =
          ${input.decision}::"CatalogVerificationStatus",
        "updatedAt" = NOW()
      WHERE "id" = ${productId}
    `;
    if (updated !== 1) {
      throw new AppError("CATALOG_WRITE_FAILED", "产品审核状态保存失败。", 500);
    }
    await appendAuditLog(tx, {
      actorUserId: audit.actorUserId,
      action: "catalog.product.reviewed",
      objectType: "ProductModel",
      objectId: productId,
      oldValue: {
        verificationStatus: current.verificationStatus,
      },
      newValue: {
        verificationStatus: input.decision,
        reviewNote: input.note,
        sourceReference: sourceReference || null,
        reviewedCandidateVersion: currentCandidateVersion,
        reviewedConfigurationCode: current.configurationCode,
        reviewedSpecificationVersion: current.specificationVersion,
        reviewedPriceVersion: current.priceVersion,
      },
      requestId: audit.requestId,
    });
    result = {
      productId,
      verificationStatus: input.decision,
    };
  });
  if (!result) {
    throw new AppError("CATALOG_WRITE_FAILED", "产品审核状态保存失败。", 500);
  }
  return result;
}

export async function createSelectionRun(input: {
  projectId: string;
  requirementId: string;
  expectedRequirementVersion: number;
  createdById: string;
  inputSnapshot: unknown;
  result: SelectionResult;
}): Promise<SelectionRunRecord> {
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    const projects = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project"
      WHERE "id" = ${input.projectId}
      FOR UPDATE
    `;
    if (!projects[0]) {
      throw new AppError("PROJECT_NOT_FOUND", "项目不存在。", 404);
    }
    const [currentRequirement] = await tx.$queryRaw<
      Array<{
        id: string;
        status: string;
        version: number;
      }>
    >`
      SELECT "id", "status", "version"
      FROM "building_requirement"
      WHERE "projectId" = ${input.projectId}
      ORDER BY "version" DESC, "id" DESC
      LIMIT 1
    `;
    if (
      !currentRequirement ||
      currentRequirement.id !== input.requirementId ||
      currentRequirement.version !==
        input.expectedRequirementVersion ||
      currentRequirement.status !== "CUSTOMER_CONFIRMED"
    ) {
      throw new AppError(
        "REQUIREMENT_VERSION_CONFLICT",
        "需求已更新或尚未确认，请重新生成当前需求的初步选型。",
        409,
      );
    }
    await tx.$executeRaw`
      INSERT INTO "selection_run"
        ("id", "projectId", "requirementId", "requirementProjectId", "createdById",
         "rulesVersion", "status", "inputSnapshot", "outputSnapshot", "createdAt")
      VALUES
        (${id}, ${input.projectId}, ${input.requirementId}, ${input.projectId}, ${input.createdById},
         ${input.result.rulesVersion},
         ${input.result.status}::"SelectionRunStatus",
         ${asJson(input.inputSnapshot)}::jsonb,
         ${asJson(input.result)}::jsonb, NOW())
    `;
    for (const candidate of [
      ...input.result.recommendations,
      ...input.result.alternatives,
      ...input.result.improvementCandidates,
      ...(input.result.overBudgetCandidates ?? []),
    ]) {
      await tx.$executeRaw`
        INSERT INTO "selection_recommendation"
          ("id", "selectionRunId", "productId", "specVersion",
           "budgetAssessment", "recommendationType", "reasons",
           "limitations", "sourceReferences", "createdAt")
        VALUES
          (${randomUUID()}, ${id}, ${candidate.product.productId},
           ${candidate.product.specificationVersion},
           ${candidate.budgetAssessment}::"BudgetAssessment",
           ${candidate.recommendationType},
           ${asJson(candidate.matchingReasons)}::jsonb,
           ${asJson([...candidate.unmatchedConstraints, ...candidate.warnings])}::jsonb,
           ${asJson(candidate.sourceReferences)}::jsonb, NOW())
      `;
    }
  });

  return {
    id,
    projectId: input.projectId,
    requirementId: input.requirementId,
    status: input.result.status,
    rulesVersion: input.result.rulesVersion,
    result: input.result,
    createdAt: new Date(),
  };
}

export async function listSelectionRuns(
  projectId: string,
): Promise<SelectionRunRecord[]> {
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    projectId: string;
    requirementId: string;
    status: "COMPLETED" | "NO_VALID_MATCH";
    rulesVersion: string;
    result: SelectionResult;
    inputSnapshot: unknown;
    boundRequirementId: string | null;
    boundRequirementConversationId: string | null;
    boundRequirementScenario: InstallationScenario | null;
    boundRequirementStatus: "DRAFT" | "CUSTOMER_CONFIRMED" | null;
    boundRequirementVersion: number | null;
    boundRequirementFields: RequirementDraft | null;
    boundRequirementMissingFields: string[] | null;
    boundRequirementProfessionalReviewRequired: boolean | null;
    boundRequirementUpdatedAt: Date | null;
    createdAt: Date;
  }>>`
    SELECT
      run."id", run."projectId", run."requirementId", run."status",
      run."rulesVersion", run."outputSnapshot" AS "result",
      run."inputSnapshot", run."createdAt",
      requirement."id" AS "boundRequirementId",
      requirement."conversationId" AS "boundRequirementConversationId",
      requirement."installationScenario" AS "boundRequirementScenario",
      requirement."status" AS "boundRequirementStatus",
      requirement."version" AS "boundRequirementVersion",
      requirement."fields" AS "boundRequirementFields",
      requirement."missingFields" AS "boundRequirementMissingFields",
      requirement."professionalReviewRequired"
        AS "boundRequirementProfessionalReviewRequired",
      requirement."updatedAt" AS "boundRequirementUpdatedAt"
    FROM "selection_run" run
    LEFT JOIN "building_requirement" requirement
      ON requirement."id" = run."requirementId"
      AND requirement."projectId" = run."projectId"
    WHERE run."projectId" = ${projectId}
    ORDER BY run."createdAt" DESC
  `;
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    requirementId: row.requirementId,
    status: row.status,
    rulesVersion: row.rulesVersion,
    result: row.result,
    inputSnapshot: row.inputSnapshot,
    requirement:
      row.boundRequirementId &&
      row.boundRequirementScenario &&
      row.boundRequirementStatus &&
      row.boundRequirementVersion !== null &&
      row.boundRequirementFields &&
      row.boundRequirementMissingFields &&
      row.boundRequirementProfessionalReviewRequired !== null &&
      row.boundRequirementUpdatedAt
        ? {
            id: row.boundRequirementId,
            projectId: row.projectId,
            conversationId:
              row.boundRequirementConversationId,
            installationScenario:
              row.boundRequirementScenario,
            status: row.boundRequirementStatus,
            version: row.boundRequirementVersion,
            fields: row.boundRequirementFields,
            missingFields:
              row.boundRequirementMissingFields,
            professionalReviewRequired:
              row.boundRequirementProfessionalReviewRequired,
            updatedAt: row.boundRequirementUpdatedAt,
          }
        : null,
    createdAt: row.createdAt,
  }));
}

export async function listRecentSelectionRuns(
  projectIds: string[],
  limit = 3,
): Promise<Array<SelectionRunRecord & { projectName: string }>> {
  if (projectIds.length === 0) {
    return [];
  }
  return prisma.$queryRaw<Array<
    SelectionRunRecord & { projectName: string }
  >>`
    SELECT
      r."id", r."projectId", r."requirementId", r."status",
      r."rulesVersion", r."outputSnapshot" AS "result", r."createdAt",
      p."name" AS "projectName"
    FROM "selection_run" r
    JOIN "project" p ON p."id" = r."projectId"
    WHERE r."projectId" = ANY(${projectIds}::text[])
    ORDER BY r."createdAt" DESC
    LIMIT ${limit}
  `;
}

export async function createCustomerProject(input: {
  userId: string;
  requestId: string;
  data: MvpProjectCreateInput;
}): Promise<{ id: string; projectCode: string }> {
  const id = randomUUID();
  const projectCode = `DEMO-MVP-${randomUUID().slice(0, 8).toUpperCase()}`;
  return prisma.$transaction(async (tx) => {
    const users = await tx.$queryRaw<Array<{ name: string; id: string }>>`
      SELECT "name", "id" FROM "user"
      WHERE "id" = ${input.userId}
      LIMIT 1
    `;
    if (!users[0]) {
      throw new AppError("USER_NOT_FOUND", "用户不存在。", 404);
    }

    const linkedCustomer = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "customer"
      WHERE "userId" = ${input.userId}
    `;
    let customerId = linkedCustomer[0]?.id;

    if (!customerId) {
      const customerRows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO "customer"
          ("id", "userId", "organizationName", "contactName",
           "dataClassification", "createdById", "createdAt", "updatedAt")
        VALUES
          (${randomUUID()}, ${input.userId},
           ${`${users[0].name}（DEMO 账户）`},
           ${users[0].name}, 'DEMO_MOCK', ${input.userId}, NOW(), NOW())
        ON CONFLICT ("userId") DO NOTHING
        RETURNING "id"
      `;
      customerId = customerRows[0]?.id;
    }
    if (!customerId) {
      const linked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "customer"
        WHERE "userId" = ${input.userId}
      `;
      customerId = linked[0]?.id;
    }
    if (!customerId) {
      throw new AppError(
        "CUSTOMER_RESOLUTION_FAILED",
        "客户账户关联失败。",
        500,
      );
    }

    await tx.$executeRaw`
      INSERT INTO "project"
        ("id", "projectCode", "customerId", "name", "address",
         "projectType", "status", "dataClassification",
         "createdById", "createdAt", "updatedAt")
      VALUES
        (${id}, ${projectCode}, ${customerId}, ${input.data.name},
         ${input.data.address},
         ${input.data.installationScenario}::"ProjectType",
         'DRAFT', 'DEMO_MOCK', ${input.userId}, NOW(), NOW())
    `;
    const role = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "role" WHERE "code" = 'CUSTOMER' LIMIT 1
    `;
    if (!role[0]) {
      throw new AppError(
        "CUSTOMER_ROLE_NOT_CONFIGURED",
        "客户项目权限尚未初始化。",
        500,
      );
    }
    await tx.$executeRaw`
      INSERT INTO "user_role"
        ("id", "userId", "roleId", "scope", "projectId", "createdAt")
      VALUES
        (${randomUUID()}, ${input.userId}, ${role[0].id},
         'PROJECT', ${id}, NOW())
      ON CONFLICT DO NOTHING
    `;
    await appendAuditLog(tx, {
      actorUserId: input.userId,
      action: "project.created",
      objectType: "Project",
      objectId: id,
      newValue: {
        projectCode,
        name: input.data.name,
        customerId,
        projectType: input.data.installationScenario,
      },
      requestId: input.requestId,
    });
    return { id, projectCode };
  });
}

export async function createSalesHandoff(input: {
  projectId: string;
  createdById: string;
  summary: string;
  budgetConcern?: string;
}): Promise<string> {
  const id = randomUUID();
  return prisma.$transaction(async (tx) => {
    const projects = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project"
      WHERE "id" = ${input.projectId}
      FOR UPDATE
    `;
    if (!projects[0]) {
      throw new AppError("PROJECT_NOT_FOUND", "项目不存在。", 404);
    }
    const existingHandoffs = await tx.$queryRaw<
      Array<{ id: string; status: string }>
    >`
      SELECT "id", "status"
      FROM "sales_handoff"
      WHERE "projectId" = ${input.projectId}
      LIMIT 1
    `;
    const [requirement] = await tx.$queryRaw<
      Array<{ id: string; status: string }>
    >`
      SELECT "id", "status"
      FROM "building_requirement"
      WHERE "projectId" = ${input.projectId}
      ORDER BY "version" DESC, "id" DESC
      LIMIT 1
    `;
    const selectionRuns = await tx.$queryRaw<
      Array<{
        id: string;
        requirementId: string;
        status: string;
        createdAt: Date;
      }>
    >`
      SELECT "id", "requirementId", "status", "createdAt"
      FROM "selection_run"
      WHERE "projectId" = ${input.projectId}
      ORDER BY "createdAt" DESC, "id" DESC
    `;
    const context = resolveSalesHandoffSelection(
      requirement ?? null,
      selectionRuns,
    );
    assertActionableSalesHandoffSelection(context);
    if (!context.run) {
      throw new AppError(
        "SALES_HANDOFF_SELECTION_REQUIRED",
        "请先确认当前需求并生成完成的初步选型。",
        409,
      );
    }

    const createPayload = {
      operation: "SALES_HANDOFF_CREATE",
      projectId: input.projectId,
      requirementId: context.run.requirementId,
      selectionRunId: context.run.id,
      summary: input.summary,
      budgetConcern: input.budgetConcern ?? null,
    };
    const exactContext = await tx.$queryRaw<Array<{
      id: string;
      status: string;
      samePayload: boolean;
    }>>`
      SELECT "id", "status",
             ("createPayload" = ${asJson(createPayload)}::jsonb) AS "samePayload"
      FROM "sales_handoff"
      WHERE "projectId" = ${input.projectId}
        AND "boundRequirementId" = ${context.run.requirementId}
        AND "boundSelectionRunId" = ${context.run.id}
      FOR UPDATE
    `;
    if (exactContext[0]?.status === "CLOSED") {
      throw new AppError(
        "SALES_HANDOFF_CLOSED",
        "销售交接已关闭，历史记录只读。",
        409,
      );
    }
    if (exactContext[0]?.samePayload) {
      return exactContext[0].id;
    }
    if (exactContext[0]) {
      throw new AppError(
        "SALES_HANDOFF_CONTEXT_EXISTS",
        "当前需求与选型已有交接；同一上下文不接受不同提交内容。",
        409,
      );
    }
    if (
      process.env.SALES_HANDOFF_MULTI_CONTEXT_WRITE !== "true" &&
      existingHandoffs[0]
    ) {
      throw new AppError(
        "SALES_HANDOFF_PERSISTENT_BINDING_NOT_READY",
        "新的需求与选型需要独立交接，当前环境尚未完成持久绑定切换。",
        409,
      );
    }
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "sales_handoff"
        ("id", "projectId", "createdById", "status", "summary",
         "budgetConcern", "boundRequirementId", "requirementProjectId",
         "boundSelectionRunId", "selectionRunProjectId",
         "selectionRunRequirementId", "createPayload", "createdAt", "updatedAt")
      VALUES
        (${id}, ${input.projectId}, ${input.createdById},
         'PENDING_FOLLOW_UP', ${input.summary},
         ${input.budgetConcern ?? null}, ${context.run.requirementId},
         ${input.projectId}, ${context.run.id}, ${input.projectId},
         ${context.run.requirementId}, ${asJson(createPayload)}::jsonb,
         NOW(), NOW())
      ON CONFLICT (
        "projectId", "boundRequirementId", "boundSelectionRunId"
      )
      DO NOTHING
      RETURNING "id"
    `;
    if (!rows[0]) {
      throw new AppError(
        "SALES_HANDOFF_CONCURRENT_CONTEXT",
        "交接上下文已被并发创建，请刷新后继续。",
        409,
      );
    }
    return rows[0].id;
  });
}

export async function listSalesHandoffs(): Promise<SalesHandoffRecord[]> {
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    projectId: string;
    projectName: string;
    status: SalesHandoffRecord["status"];
    summary: string | null;
    budgetConcern: string | null;
    boundRequirementId: string | null;
    boundSelectionRunId: string | null;
    assignedToId: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>>`
    SELECT
      h."id", h."projectId", p."name" AS "projectName", h."status",
      h."summary", h."budgetConcern", h."boundRequirementId",
      h."boundSelectionRunId", h."assignedToId",
      h."createdAt", h."updatedAt"
    FROM "sales_handoff" h
    JOIN "project" p ON p."id" = h."projectId"
    ORDER BY h."updatedAt" DESC, h."id" DESC
  `;
  return Promise.all(
    rows.map(async (row) => {
      const [
        notes,
        currentRequirement,
        boundRequirement,
        selectionRuns,
      ] = await Promise.all([
        prisma.$queryRaw<Array<{
          id: string;
          contactStatus: string;
          note: string;
          createdAt: Date;
        }>>`
          SELECT "id", "contactStatus", "note", "createdAt"
          FROM "sales_follow_up_note"
          WHERE "handoffId" = ${row.id}
          ORDER BY "createdAt" DESC, "id" DESC
        `,
        getLatestRequirement(row.projectId),
        row.boundRequirementId
          ? getRequirementById({
              projectId: row.projectId,
              requirementId: row.boundRequirementId,
            })
          : Promise.resolve(null),
        listSelectionRuns(row.projectId),
      ]);
      const selectionContext = resolveSalesHandoffSelection(
        currentRequirement,
        selectionRuns,
        {
          boundRequirementId: row.boundRequirementId,
          boundSelectionRunId: row.boundSelectionRunId,
        },
      );
      return {
        ...row,
        requirement: boundRequirement,
        selectionState: selectionContext.state,
        selectionActionable: selectionContext.isActionable,
        currentSelectionStatus:
          selectionContext.run?.status ?? null,
        handoffRequiresReview:
          selectionContext.handoffRequiresReview,
        selectionRuns,
        selectionRun: selectionContext.run,
        notes,
        followUpNotes: notes,
      };
    }),
  );
}

export async function getLatestSalesHandoff(
  projectId: string,
): Promise<{
  id: string;
  status: SalesHandoffRecord["status"];
  summary: string | null;
  budgetConcern: string | null;
  updatedAt: Date;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  createdById?: string;
  assignedToId?: string | null;
} | null> {
  return prisma.salesHandoff.findFirst({
    where: { projectId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      createdById: true,
      assignedToId: true,
      status: true,
      summary: true,
      budgetConcern: true,
      updatedAt: true,
      boundRequirementId: true,
      boundSelectionRunId: true,
    },
  });
}

export async function hasProjectSalesAssignment(
  projectId: string,
): Promise<boolean> {
  const assignment = await prisma.userRole.findFirst({
    where: {
      scope: "PROJECT",
      projectId,
      role: {
        code: "SALES",
      },
    },
    select: {
      id: true,
    },
  });
  return assignment !== null;
}

export async function getSalesHandoffProjectId(
  handoffId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ projectId: string }>>`
    SELECT "projectId" FROM "sales_handoff"
    WHERE "id" = ${handoffId}
    LIMIT 1
  `;
  return rows[0]?.projectId ?? null;
}

export async function addSalesFollowUp(input: {
  handoffId: string;
  authorUserId: string;
  data: SalesFollowUpInput;
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const projects = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT p."id"
      FROM "project" p
      WHERE p."id" = (
        SELECT h."projectId"
        FROM "sales_handoff" h
        WHERE h."id" = ${input.handoffId}
      )
      FOR UPDATE
    `;
    if (!projects[0]) {
      throw new AppError(
        "SALES_HANDOFF_NOT_FOUND",
        "销售交接不存在。",
        404,
      );
    }
    const handoffs = await tx.$queryRaw<
      Array<{
        projectId: string;
        status: string;
        updatedAt: Date;
      }>
    >`
      SELECT "projectId", "status", "updatedAt"
      FROM "sales_handoff"
      WHERE "id" = ${input.handoffId}
      FOR UPDATE
    `;
    if (!handoffs[0]) {
      throw new AppError(
        "SALES_HANDOFF_NOT_FOUND",
        "销售交接不存在。",
        404,
      );
    }
    if (handoffs[0].status === "CLOSED") {
      throw new AppError(
        "SALES_HANDOFF_CLOSED",
        "销售交接已关闭，历史记录只读，不能继续更新状态或追加备注。",
        409,
      );
    }
    const [requirement] = await tx.$queryRaw<
      Array<{ id: string; status: string }>
    >`
      SELECT "id", "status"
      FROM "building_requirement"
      WHERE "projectId" = ${handoffs[0].projectId}
      ORDER BY "version" DESC, "id" DESC
      LIMIT 1
    `;
    const selectionRuns = await tx.$queryRaw<
      Array<{
        id: string;
        requirementId: string;
        status: string;
        createdAt: Date;
      }>
    >`
      SELECT "id", "requirementId", "status", "createdAt"
      FROM "selection_run"
      WHERE "projectId" = ${handoffs[0].projectId}
      ORDER BY "createdAt" DESC, "id" DESC
    `;
    const context = resolveSalesHandoffSelection(
      requirement ?? null,
      selectionRuns,
      handoffs[0].updatedAt,
    );
    assertActionableSalesHandoffSelection(context);

    const updated = await tx.$executeRaw`
      UPDATE "sales_handoff"
      SET "status" = ${input.data.status}::"SalesHandoffStatus",
          "updatedAt" = NOW()
      WHERE "id" = ${input.handoffId}
    `;
    if (updated !== 1) {
      throw new AppError("SALES_HANDOFF_NOT_FOUND", "销售交接不存在。", 404);
    }
    await tx.$executeRaw`
      INSERT INTO "sales_follow_up_note"
        ("id", "handoffId", "authorUserId", "contactStatus", "note", "createdAt")
      VALUES
        (${randomUUID()}, ${input.handoffId}, ${input.authorUserId},
         ${input.data.contactStatus}, ${input.data.note}, NOW())
    `;
  });
}
