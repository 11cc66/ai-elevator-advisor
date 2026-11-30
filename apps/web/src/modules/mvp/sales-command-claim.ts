import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";

import type { SalesFollowUpInput } from "@elevator/contracts";

import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

export interface SalesCommandSigningConfig {
  keyId: string;
  secret: Uint8Array;
  now?: () => Date;
  createNonce?: () => string;
}

export interface SalesCommandIdentity {
  actorUserId: string;
  authSessionId: string;
  requestId: string;
}

export interface SalesActorClaim {
  version: "2";
  keyId: string;
  actorUserId: string;
  authSessionId: string;
  requestId: string;
  operation: string;
  projectId: string | null;
  objectId: string;
  issuedAtEpoch: string;
  expiresAtEpoch: string;
  nonce: string;
  payloadDigest: string;
}

export interface SignedSalesActorClaim {
  claim: SalesActorClaim;
  signature: Buffer;
  payloadCanonical: string;
  claimCanonical: string;
}

export interface SalesHandoffCreateCommandResult {
  outcome: "OK";
  handoffId: string;
  contextState: string;
  replayed: boolean;
}

export interface ProjectCreateCommandResult {
  outcome: "OK";
  projectId: string;
  projectCode: string;
  customerId: string;
  replayed: boolean;
}

export interface SalesFollowUpCommandResult {
  outcome: "OK";
  noteId: string;
  statusAfter: string;
  replayed: boolean;
}

export interface SalesAssignmentCommandResult {
  outcome: "OK";
  handoffId: string;
  assignedUserId: string;
  replayed: boolean;
}

export interface SalesQualificationCommandResult {
  outcome: "OK";
  salesUserId: string;
  replayed: boolean;
}

export type CustomerSalesHandoffProgressState =
  | "NONE"
  | "WAITING_ASSIGNMENT"
  | "WAITING_FOLLOW_UP"
  | "IN_FOLLOW_UP"
  | "CUSTOMER_RESPONDED"
  | "CLOSED";

export interface CustomerSalesHandoffProgress {
  projectId: string;
  handoffId: string | null;
  progressState: CustomerSalesHandoffProgressState;
  status:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED"
    | null;
  summary: string | null;
  updatedAt: Date | null;
}

export interface SalesHandoffCommandReadRecord {
  id: string;
  projectId: string;
  projectName: string;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  assignedToId: string | null;
  status:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED";
  summary: string | null;
  budgetConcern: string | null;
  createdAt: Date;
  updatedAt: Date;
  currentSelectionStatus: string | null;
  notes: Array<{
    id: string;
    contactStatus: string;
    note: string;
    statusAfter: string | null;
    createdAt: Date;
  }>;
  contextState: string;
  currentRequirementId: string | null;
  currentSelectionRunId: string | null;
}

interface SalesHandoffCreateCommandRow {
  outcome: string;
  handoffId: string | null;
  contextState: string | null;
  replayed: boolean;
}

interface ProjectCreateCommandRow {
  outcome: string;
  projectId: string | null;
  projectCode: string | null;
  customerId: string | null;
  replayed: boolean;
}

interface SalesFollowUpCommandRow {
  outcome: string;
  noteId: string | null;
  statusAfter: string | null;
  replayed: boolean;
}

interface SalesAssignmentCommandRow {
  outcome: string;
  handoffId: string | null;
  assignedUserId: string | null;
  replayed: boolean;
}

interface SalesQualificationCommandRow {
  outcome: string;
  salesUserId: string | null;
  replayed: boolean;
}

interface SalesReadCommandRow {
  outcome: string;
  payload: unknown;
}

function signingError(message: string): AppError {
  return new AppError("SALES_COMMAND_SIGNING_UNAVAILABLE", message, 503);
}

function assertIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new AppError(
      "SALES_COMMAND_IDENTITY_INVALID",
      `${label} 不符合销售命令协议。`,
      400,
    );
  }
}

function assertRequestId(value: string): void {
  if (!REQUEST_PATTERN.test(value)) {
    throw new AppError(
      "SALES_COMMAND_REQUEST_ID_INVALID",
      "请求编号不符合销售命令协议。",
      400,
    );
  }
}

function compareCanonicalJsonKeys(left: string, right: string): number {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length - rightBytes.length ||
    Buffer.compare(leftBytes, rightBytes);
}

function assertWellFormedUnicode(value: string): void {
  if (value.includes("\u0000")) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷包含 PostgreSQL JSONB 无法表示的 NUL 字符。",
      400,
    );
  }
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || next < 0xdc00 || next > 0xdfff) {
        throw new AppError(
          "SALES_COMMAND_PAYLOAD_INVALID",
          "销售命令载荷包含无效 Unicode 字符串。",
          400,
        );
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷包含无效 Unicode 字符串。",
        400,
      );
    }
  }
}

function canonicalJsonNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷包含非有限数字。",
      400,
    );
  }
  const encoded = Object.is(value, -0) ? "0" : JSON.stringify(value);
  if (/[eE]/.test(encoded)) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷中的数字超出规范范围。",
      400,
    );
  }
  return encoded;
}

function canonicalJsonValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    assertWellFormedUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return canonicalJsonNumber(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonValue).join(",")}]`;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷只支持普通 JSON 对象。",
        400,
      );
    }
    const object = value as Record<string, unknown>;
    if (Object.getOwnPropertySymbols(object).length > 0) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷不支持 Symbol 键。",
        400,
      );
    }
    const keys = Object.keys(object);
    for (const key of keys) {
      assertWellFormedUnicode(key);
    }
    keys.sort(compareCanonicalJsonKeys);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(object[key])}`)
      .join(",")}}`;
  }
  throw new AppError(
    "SALES_COMMAND_PAYLOAD_INVALID",
    "销售命令载荷包含不支持的值。",
    400,
  );
}

export function canonicalFieldV2(value: string | null): string {
  if (value === null) {
    return "-";
  }
  assertWellFormedUnicode(value);
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

export function canonicalJsonV3(value: unknown): string {
  if (value === undefined) {
    return "-";
  }
  const text = canonicalJsonValue(value);
  return `j:${Buffer.byteLength(text, "utf8")}:${text}`;
}

export function buildSalesHandoffCreatePayload(input: {
  projectId: string;
  summary: string;
  budgetConcern: string | null;
}): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("PROJECT"),
    canonicalFieldV2(input.summary),
    canonicalFieldV2(input.budgetConcern),
  ].join("|");
}

export function buildProjectCreatePayload(input: {
  name: string;
  address: string;
  installationScenario: string;
}): string {
  return [
    canonicalFieldV2("PROJECT_CREATE"),
    canonicalFieldV2("PROJECT_CREATE"),
    canonicalFieldV2(input.name),
    canonicalFieldV2(input.address),
    canonicalFieldV2(input.installationScenario),
  ].join("|");
}

export function buildSalesFollowUpPayload(input: {
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput;
}): string {
  return [
    canonicalFieldV2("SALES_FOLLOW_UP_NOTE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.data.status),
    canonicalFieldV2(input.data.contactStatus),
    canonicalFieldV2(input.data.note),
  ].join("|");
}

export function buildSalesAssignmentPayload(input: {
  projectId: string;
  handoffId: string;
  salesUserId: string;
}): string {
  return [
    canonicalFieldV2("SALES_ASSIGN"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.salesUserId),
  ].join("|");
}

export function buildSalesQualificationPayload(input: {
  salesUserId: string;
}): string {
  return [
    canonicalFieldV2("SALES_QUALIFY"),
    canonicalFieldV2(input.salesUserId),
  ].join("|");
}

export function buildSalesListPayload(input: {
  search: string;
  offset: number;
  pageSize: number;
}): string {
  return [
    canonicalFieldV2("SALES_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("SALES_LIST"),
    canonicalFieldV2(input.search),
    String(input.offset),
    String(input.pageSize),
  ].join("|");
}

export function signSalesActorClaim(input: {
  operation:
    | "PROJECT_CREATE"
    | "SALES_HANDOFF_CREATE"
    | "SALES_FOLLOW_UP_NOTE"
    | "SALES_ASSIGN"
    | "SALES_QUALIFY"
    | "CUSTOMER_HANDOFF_PROGRESS"
    | "SALES_LIST"
    | "SALES_GET_CONTEXT";
  projectId: string | null;
  objectId: string;
  identity: SalesCommandIdentity;
  payloadCanonical: string;
  config: SalesCommandSigningConfig;
}): SignedSalesActorClaim {
  const { identity, config } = input;
  assertIdentifier(identity.actorUserId, "用户身份");
  if (!SESSION_PATTERN.test(identity.authSessionId)) {
    throw new AppError(
      "SALES_COMMAND_SESSION_INVALID",
      "认证会话不符合销售命令协议。",
      401,
    );
  }
  assertRequestId(identity.requestId);
  if (!KEY_PATTERN.test(config.keyId)) {
    throw signingError("销售命令测试密钥编号无效。");
  }
  const secret = Buffer.from(config.secret);
  if (secret.byteLength < 32) {
    throw signingError("销售命令测试密钥长度不足。");
  }
  if (input.projectId !== null) {
    assertIdentifier(input.projectId, "项目身份");
  }
  assertIdentifier(input.objectId, "对象身份");
  if (Buffer.byteLength(input.payloadCanonical, "utf8") > 262_144) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令规范化载荷超过限制。",
      400,
    );
  }

  const now = config.now?.() ?? new Date();
  const issuedAtEpoch = Math.floor(now.getTime() / 1000).toString();
  const expiresAtEpoch = (Number(issuedAtEpoch) + 60).toString();
  const nonce =
    config.createNonce?.() ?? randomBytes(24).toString("base64url");
  if (!REQUEST_PATTERN.test(nonce)) {
    throw signingError("销售命令 nonce 无效。");
  }
  const payloadDigest = createHash("sha256")
    .update(input.payloadCanonical, "utf8")
    .digest("hex");
  const claim: SalesActorClaim = {
    version: "2",
    keyId: config.keyId,
    actorUserId: identity.actorUserId,
    authSessionId: identity.authSessionId,
    requestId: identity.requestId,
    operation: input.operation,
    projectId: input.projectId,
    objectId: input.objectId,
    issuedAtEpoch,
    expiresAtEpoch,
    nonce,
    payloadDigest,
  };
  const claimCanonical = [
    "v2",
    claim.keyId,
    claim.actorUserId,
    claim.authSessionId,
    claim.requestId,
    claim.operation,
    claim.issuedAtEpoch,
    claim.expiresAtEpoch,
    claim.nonce,
    claim.payloadDigest,
  ].join("|");
  const signature = createHmac("sha256", secret)
    .update(claimCanonical, "utf8")
    .digest();

  return {
    claim,
    signature,
    payloadCanonical: input.payloadCanonical,
    claimCanonical,
  };
}

export function readSalesCommandSigningConfig(
  env: NodeJS.ProcessEnv = process.env,
): SalesCommandSigningConfig | null {
  const mode = env.SALES_HANDOFF_COMMAND_MODE;
  if (!mode || mode === "disabled") {
    return null;
  }
  if (mode !== "test" && mode !== "required") {
    throw signingError("销售命令 v2 配置模式无效。");
  }
  if (mode === "test" && env.NODE_ENV !== "test") {
    throw signingError("销售命令 v2 测试模式仅允许在 test 环境启用。");
  }
  const keyId =
    mode === "test"
      ? env.SALES_HANDOFF_CLAIM_TEST_KEY_ID
      : env.SALES_HANDOFF_CLAIM_KEY_ID;
  const secretHex =
    mode === "test"
      ? env.SALES_HANDOFF_CLAIM_TEST_SECRET_HEX
      : env.SALES_HANDOFF_CLAIM_SECRET_HEX;
  if (!keyId || !secretHex || !/^(?:[0-9a-fA-F]{2})+$/.test(secretHex)) {
    throw signingError("销售命令签名配置缺失或无效。");
  }
  if (Buffer.from(secretHex, "hex").byteLength < 32) {
    throw signingError("销售命令签名密钥长度不足。");
  }
  return {
    keyId,
    secret: Buffer.from(secretHex, "hex"),
  };
}

export function newSalesCommandRequestId(): string {
  return randomUUID();
}

function mapRejectedCommand(
  outcome: string,
  contextState: string | null,
  receipt: Record<string, unknown>,
): never {
  const suffix = contextState ? `：${contextState}` : "";
  if (outcome === "FORBIDDEN") {
    throw new AppError(
      "SALES_ACCESS_DENIED",
      "没有销售命令权限。",
      403,
      receipt,
    );
  }
  if (outcome === "NOT_FOUND") {
    throw new AppError(
      "SALES_HANDOFF_NOT_FOUND",
      "销售交接不存在。",
      404,
      receipt,
    );
  }
  if (outcome === "CLOSED") {
    throw new AppError(
      "SALES_HANDOFF_CLOSED",
      "销售交接已关闭。",
      409,
      receipt,
    );
  }
  if (outcome === "LEGACY_UNBOUND") {
    throw new AppError(
      "SALES_HANDOFF_LEGACY_UNBOUND",
      "旧交接没有持久绑定，历史记录只读。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_STALE") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_STALE",
      "当前需求、选型或交接上下文已经变化。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_EXISTS") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_EXISTS",
      `当前上下文已有交接${suffix}`,
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_UNAVAILABLE") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_UNAVAILABLE",
      `当前选型上下文不可用${suffix}`,
      409,
      receipt,
    );
  }
  if (outcome === "IDEMPOTENCY_KEY_REUSED") {
    throw new AppError(
      "IDEMPOTENCY_KEY_REUSED",
      "幂等键已用于不同销售命令。",
      409,
      receipt,
    );
  }
  if (outcome === "INVALID_SALES_USER") {
    throw new AppError(
      "SALES_ASSIGNMENT_TARGET_INVALID",
      "所选账号不具备有效销售资格。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_ASSIGNED") {
    throw new AppError(
      "SALES_ASSIGNMENT_ALREADY_EXISTS",
      "该交接已有有效的销售分配。",
      409,
      receipt,
    );
  }
  if (outcome === "ASSIGNMENT_CONFLICT") {
    throw new AppError(
      "SALES_ASSIGNMENT_CONFLICT",
      "交接已被其他销售账号分配，本次请求未生效。",
      409,
      receipt,
    );
  }
  if (
    outcome === "INVALID_ARGUMENT" ||
    outcome === "INVALID_REQUEST" ||
    outcome === "INVALID_CLAIM_SCOPE"
  ) {
    throw new AppError(
      "SALES_COMMAND_INVALID",
      "销售命令请求无效。",
      400,
      receipt,
    );
  }
  if (outcome === "INVALID_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_CLAIM_INVALID",
      "销售命令签名校验失败。",
      401,
      receipt,
    );
  }
  throw new AppError(
    "SALES_COMMAND_RESULT_UNKNOWN",
    "销售命令返回了无法确认的结果。",
    503,
    receipt,
  );
}

export function mapSalesHandoffCreateRow(
  row: SalesHandoffCreateCommandRow | undefined,
): SalesHandoffCreateCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, row.contextState, {
      outcome: row.outcome,
      handoffId: row.handoffId,
      contextState: row.contextState,
      replayed: row.replayed,
    });
  }
  if (!row.handoffId || !row.contextState) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    handoffId: row.handoffId,
    contextState: row.contextState,
    replayed: row.replayed,
  };
}

export function mapProjectCreateRow(
  row: ProjectCreateCommandRow | undefined,
): ProjectCreateCommandResult {
  if (!row) {
    throw new AppError(
      "PROJECT_COMMAND_RESULT_UNKNOWN",
      "项目创建命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "FORBIDDEN") {
    throw new AppError(
      "PROJECT_CREATE_FORBIDDEN",
      "当前账号无权创建客户项目。",
      403,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (
    row.outcome === "INVALID_ARGUMENT" ||
    row.outcome === "INVALID_REQUEST" ||
    row.outcome === "INVALID_CLAIM_SCOPE"
  ) {
    throw new AppError(
      "PROJECT_CREATE_INVALID",
      "项目创建请求无效。",
      400,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (row.outcome === "INVALID_CLAIM") {
    throw new AppError(
      "PROJECT_COMMAND_CLAIM_INVALID",
      "项目创建签名校验失败。",
      401,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (row.outcome !== "OK") {
    throw new AppError(
      "PROJECT_COMMAND_RESULT_UNKNOWN",
      "项目创建命令返回了无法确认的结果。",
      503,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (!row.projectId || !row.projectCode || !row.customerId) {
    throw new AppError(
      "PROJECT_COMMAND_RECEIPT_INVALID",
      "项目创建命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    projectId: row.projectId,
    projectCode: row.projectCode,
    customerId: row.customerId,
    replayed: row.replayed,
  };
}

export function mapSalesFollowUpRow(
  row: SalesFollowUpCommandRow | undefined,
): SalesFollowUpCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      noteId: row.noteId,
      statusAfter: row.statusAfter,
      replayed: row.replayed,
    });
  }
  if (!row.noteId || !row.statusAfter) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    noteId: row.noteId,
    statusAfter: row.statusAfter,
    replayed: row.replayed,
  };
}

export function mapSalesAssignmentRow(
  row: SalesAssignmentCommandRow | undefined,
): SalesAssignmentCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售分配命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      handoffId: row.handoffId,
      assignedUserId: row.assignedUserId,
      replayed: row.replayed,
    });
  }
  if (!row.handoffId || !row.assignedUserId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售分配命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    handoffId: row.handoffId,
    assignedUserId: row.assignedUserId,
    replayed: row.replayed,
  };
}

export function mapSalesQualificationRow(
  row: SalesQualificationCommandRow | undefined,
): SalesQualificationCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售资格命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      salesUserId: row.salesUserId,
      replayed: row.replayed,
    });
  }
  if (!row.salesUserId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售资格命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    salesUserId: row.salesUserId,
    replayed: row.replayed,
  };
}

export async function executeSalesHandoffCreateCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  summary: string;
  budgetConcern: string | null;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffCreateCommandResult> {
  const payloadCanonical = buildSalesHandoffCreatePayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_CREATE",
    projectId: input.projectId,
    objectId: "PROJECT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesHandoffCreateCommandRow[]>`
    SELECT outcome, handoff_id AS "handoffId",
           context_state AS "contextState", replayed
    FROM sales_command.app_sales_create_handoff_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.summary},
      ${input.budgetConcern}
    )
  `;
  return mapSalesHandoffCreateRow(rows[0]);
}

export async function executeProjectCreateCommand(input: {
  identity: SalesCommandIdentity;
  name: string;
  address: string;
  installationScenario: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectCreateCommandResult> {
  const payloadCanonical = buildProjectCreatePayload(input);
  const signed = signSalesActorClaim({
    operation: "PROJECT_CREATE",
    projectId: null,
    objectId: "PROJECT_CREATE",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<ProjectCreateCommandRow[]>`
    SELECT outcome,
           project_id AS "projectId",
           project_code AS "projectCode",
           customer_id AS "customerId",
           replayed
    FROM sales_command.app_create_customer_project_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.name},
      ${input.address},
      ${input.installationScenario},
      ${payloadCanonical}
    )
  `;
  return mapProjectCreateRow(rows[0]);
}

export async function executeSalesFollowUpCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput;
  config: SalesCommandSigningConfig;
}): Promise<SalesFollowUpCommandResult> {
  const payloadCanonical = buildSalesFollowUpPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_FOLLOW_UP_NOTE",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesFollowUpCommandRow[]>`
    SELECT outcome, note_id AS "noteId",
           status_after AS "statusAfter", replayed
    FROM sales_command.app_append_sales_followup_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.data.status}::"SalesHandoffStatus",
      ${input.data.contactStatus}::varchar,
      ${input.data.note}
    )
  `;
  return mapSalesFollowUpRow(rows[0]);
}

export async function executeSalesAssignmentCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesAssignmentCommandResult> {
  const payloadCanonical = buildSalesAssignmentPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_ASSIGN",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesAssignmentCommandRow[]>`
    SELECT outcome,
           handoff_id AS "handoffId",
           assigned_user_id AS "assignedUserId",
           replayed
    FROM sales_command.app_assign_sales_handoff_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.salesUserId},
      ${payloadCanonical}
    )
  `;
  return mapSalesAssignmentRow(rows[0]);
}

export async function executeSalesQualificationCommand(input: {
  identity: SalesCommandIdentity;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesQualificationCommandResult> {
  const payloadCanonical = buildSalesQualificationPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_QUALIFY",
    projectId: null,
    objectId: "SALES_QUALIFY",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesQualificationCommandRow[]>`
    SELECT outcome,
           sales_user_id AS "salesUserId",
           replayed
    FROM sales_command.app_grant_sales_qualification_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.salesUserId},
      ${payloadCanonical}
    )
  `;
  return mapSalesQualificationRow(rows[0]);
}

function parseSalesHandoffReadPayload(
  payload: unknown,
): SalesHandoffCommandReadRecord {
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售读取命令回执不完整。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    typeof value.projectId !== "string" ||
    typeof value.projectName !== "string" ||
    typeof value.status !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    typeof value.contextState !== "string" ||
    !Array.isArray(value.notes)
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售读取命令回执字段不完整。",
      503,
    );
  }
  return {
    id: value.id,
    projectId: value.projectId,
    projectName: value.projectName,
    boundRequirementId:
      typeof value.boundRequirementId === "string"
        ? value.boundRequirementId
        : null,
    boundSelectionRunId:
      typeof value.boundSelectionRunId === "string"
        ? value.boundSelectionRunId
        : null,
    assignedToId:
      typeof value.assignedToId === "string"
        ? value.assignedToId
        : null,
    status: value.status as SalesHandoffCommandReadRecord["status"],
    summary: typeof value.summary === "string" ? value.summary : null,
    budgetConcern:
      typeof value.budgetConcern === "string"
        ? value.budgetConcern
        : null,
    createdAt: new Date(value.createdAt),
    updatedAt: new Date(value.updatedAt),
    currentSelectionStatus:
      typeof value.currentSelectionStatus === "string"
        ? value.currentSelectionStatus
        : null,
    notes: value.notes.map((entry) => {
      const note = entry as Record<string, unknown>;
      if (
        typeof note.id !== "string" ||
        typeof note.contactStatus !== "string" ||
        typeof note.note !== "string" ||
        typeof note.createdAt !== "string"
      ) {
        throw new AppError(
          "SALES_COMMAND_RECEIPT_INVALID",
          "销售读取命令备注回执不完整。",
          503,
        );
      }
      return {
        id: note.id,
        contactStatus: note.contactStatus,
        note: note.note,
        statusAfter:
          typeof note.statusAfter === "string" ? note.statusAfter : null,
        createdAt: new Date(note.createdAt),
      };
    }),
    contextState: value.contextState,
    currentRequirementId:
      typeof value.currentRequirementId === "string"
        ? value.currentRequirementId
        : null,
    currentSelectionRunId:
      typeof value.currentSelectionRunId === "string"
        ? value.currentSelectionRunId
        : null,
  };
}

function mapSalesReadRow(
  row: SalesReadCommandRow | undefined,
  allowNotFound: boolean,
): SalesHandoffCommandReadRecord | null {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售读取命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome === "NOT_FOUND" && allowNotFound) {
    return null;
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseSalesHandoffReadPayload(row.payload);
}

function parseCustomerSalesHandoffProgress(
  payload: unknown,
): CustomerSalesHandoffProgress {
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "客户交接进度命令回执不完整。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  const validStates = new Set<CustomerSalesHandoffProgressState>([
    "NONE",
    "WAITING_ASSIGNMENT",
    "WAITING_FOLLOW_UP",
    "IN_FOLLOW_UP",
    "CUSTOMER_RESPONDED",
    "CLOSED",
  ]);
  if (
    typeof value.projectId !== "string" ||
    typeof value.progressState !== "string" ||
    !validStates.has(value.progressState as CustomerSalesHandoffProgressState)
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "客户交接进度命令回执字段不完整。",
      503,
    );
  }
  return {
    projectId: value.projectId,
    handoffId:
      typeof value.handoffId === "string" ? value.handoffId : null,
    progressState:
      value.progressState as CustomerSalesHandoffProgressState,
    status:
      value.status === null || typeof value.status === "string"
        ? (value.status as CustomerSalesHandoffProgress["status"])
        : null,
    summary:
      typeof value.summary === "string" ? value.summary : null,
    updatedAt:
      typeof value.updatedAt === "string"
        ? new Date(value.updatedAt)
        : null,
  };
}

export async function executeCustomerSalesHandoffProgressReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerSalesHandoffProgress> {
  const payloadCanonical = [
    canonicalFieldV2("CUSTOMER_HANDOFF_PROGRESS"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("CURRENT"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "CUSTOMER_HANDOFF_PROGRESS",
    projectId: input.projectId,
    objectId: "CURRENT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_get_customer_sales_handoff_progress_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${payloadCanonical}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "客户交接进度命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseCustomerSalesHandoffProgress(row.payload);
}

export async function executeSalesCurrentHandoffReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffCommandReadRecord | null> {
  const payloadCanonical = [
    canonicalFieldV2("SALES_GET_CONTEXT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("CURRENT"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SALES_GET_CONTEXT",
    projectId: input.projectId,
    objectId: "CURRENT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_get_sales_handoff_context_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      'CURRENT'
    )
  `;
  return mapSalesReadRow(rows[0], true);
}

export async function executeSalesListCommand(input: {
  identity: SalesCommandIdentity;
  search: string;
  offset: number;
  pageSize: number;
  config: SalesCommandSigningConfig;
}): Promise<{
  total: number;
  handoffs: SalesHandoffCommandReadRecord[];
}> {
  const payloadCanonical = buildSalesListPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_LIST",
    projectId: null,
    objectId: "SALES_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_list_sales_handoffs_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.search},
      ${input.offset}::integer,
      ${input.pageSize}::integer
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售列表命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK" || !row.payload || typeof row.payload !== "object") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as {
    total?: unknown;
    handoffs?: unknown;
  };
  if (!Array.isArray(payload.handoffs)) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售列表命令回执不完整。",
      503,
    );
  }
  return {
    total:
      typeof payload.total === "number"
        ? payload.total
        : payload.handoffs.length,
    handoffs: payload.handoffs.map(parseSalesHandoffReadPayload),
  };
}
