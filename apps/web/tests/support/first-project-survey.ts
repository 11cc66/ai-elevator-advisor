import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

const BUSINESS_TIME_ZONE = "Asia/Shanghai";
const businessDateTimeFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

export async function verifyIsolatedTarget(
  ownerDatabaseUrl: string,
): Promise<void> {
  const workerDatabaseUrl =
    process.env.TRI_ROLE_WORKER_DATABASE_URL?.trim() || null;
  const result = await verifyTriRoleTarget({
    ownerDatabaseUrl,
    webDatabaseUrl: requiredEnv("TRI_ROLE_WEB_DATABASE_URL"),
    workerDatabaseUrl,
    expectedDatabaseName: requiredEnv(
      "TRI_ROLE_EXPECTED_DATABASE_NAME",
    ),
    expectedMarker: requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
    forbiddenDatabaseNames: requiredEnv(
      "TRI_ROLE_FORBIDDEN_DATABASES",
    )
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    expectedWebRole: requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
    expectedWorkerRole:
      process.env.TRI_ROLE_EXPECTED_WORKER_ROLE?.trim() || null,
  });

  expect(result.owner.databaseRole).not.toBe(result.web.databaseRole);
  expect(result.web.databaseRole).toBe(
    requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
  );
  expect(result.owner.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
  expect(result.web.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
}

export async function signIn(
  context: BrowserContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await context.request.post(
    "/api/auth/sign-in/username",
    { data: { username, password } },
  );
  expect(response.status(), await response.text()).toBe(200);
}

export async function signInRequest(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status(), await response.text()).toBe(200);
}

export async function signOutRequest(
  request: APIRequestContext,
): Promise<void> {
  const response = await request.post("/api/auth/sign-out", { data: {} });
  expect(response.status(), await response.text()).toBe(200);
}

export async function createSyntheticUser(
  prisma: PrismaClient,
  input: {
    name: string;
    password: string;
    username: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@demo.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      password: await hashPassword(input.password),
      userId,
    },
  });
  return userId;
}

export async function assignGlobalRole(
  prisma: PrismaClient,
  userId: string,
  roleCode: string,
): Promise<void> {
  const role = await prisma.role.findUniqueOrThrow({
    where: { code: roleCode },
    select: { id: true },
  });
  await prisma.userRole.create({
    data: {
      userId,
      roleId: role.id,
      scope: "GLOBAL",
    },
  });
}

export async function createReadyHandoffProject(
  request: APIRequestContext,
  projectName: string,
): Promise<{
  projectId: string;
  handoffId: string;
}> {
  const projectResponse = await request.post("/api/projects", {
    data: {
      name: projectName,
      address: "中国广东省广州市越秀区 DEMO_MOCK 首次项目勘察闭环地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;

  const conversationResponse = await request.post(
    `/api/projects/${projectId}/advisor/conversations`,
    { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
  );
  expect(
    conversationResponse.status(),
    await conversationResponse.text(),
  ).toBe(201);
  const conversationId = (
    (await conversationResponse.json()) as {
      conversation: { id: string };
    }
  ).conversation.id;

  const messageResponse = await request.post(
    `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
    {
      data: {
        content:
          "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
      },
    },
  );
  expect(
    messageResponse.status(),
    await messageResponse.text(),
  ).toBe(201);
  const requirementVersion = (
    (await messageResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement.version;

  const confirmResponse = await request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: requirementVersion } },
  );
  expect(
    confirmResponse.status(),
    await confirmResponse.text(),
  ).toBe(200);
  const confirmedVersion = (
    (await confirmResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement.version;

  const selectionResponse = await request.post(
    `/api/projects/${projectId}/selection-runs`,
    { data: { requirementVersion: confirmedVersion } },
  );
  expect(
    selectionResponse.status(),
    await selectionResponse.text(),
  ).toBe(201);
  expect(
    (
      (await selectionResponse.json()) as {
        run: { status: string };
      }
    ).run.status,
  ).toBe("COMPLETED");

  const handoffResponse = await request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 客户已提交当前交接，等待管理员分配销售。",
        budgetConcern: "DEMO_MOCK 请销售确认预算与安装范围。",
      },
    },
  );
  expect(
    handoffResponse.status(),
    await handoffResponse.text(),
  ).toBe(201);
  return {
    projectId,
    handoffId: (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId,
  };
}

export interface BindingSnapshot {
  requirementId: string;
  requirementVersion: number;
  requirementCount: number;
  selectionRunId: string;
  selectionRunCount: number;
  handoffId: string;
  handoffCount: number;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  selectionRunRequirementId: string | null;
  followUpNoteCount: number;
}

export function expectBindingPreserved(
  before: BindingSnapshot,
  after: BindingSnapshot,
  followUpNoteCount: number,
): void {
  expect(after).toEqual({
    requirementId: before.requirementId,
    requirementVersion: before.requirementVersion,
    requirementCount: before.requirementCount,
    selectionRunId: before.selectionRunId,
    selectionRunCount: before.selectionRunCount,
    handoffId: before.handoffId,
    handoffCount: before.handoffCount,
    boundRequirementId: before.boundRequirementId,
    boundSelectionRunId: before.boundSelectionRunId,
    selectionRunRequirementId: before.selectionRunRequirementId,
    followUpNoteCount,
  });
}

export async function readBindingSnapshot(
  prisma: PrismaClient,
  projectId: string,
  handoffId: string,
): Promise<BindingSnapshot> {
  const requirements = await prisma.buildingRequirement.findMany({
    where: { projectId },
    orderBy: [{ version: "desc" }, { id: "desc" }],
    select: {
      id: true,
      version: true,
      status: true,
    },
  });
  const requirement = requirements[0];
  if (!requirement || requirement.status !== "CUSTOMER_CONFIRMED") {
    throw new Error("EXPECTED_CONFIRMED_REQUIREMENT_MISSING");
  }

  const selectionRuns = await prisma.selectionRun.findMany({
    where: { projectId },
    select: {
      id: true,
      requirementId: true,
      status: true,
    },
  });
  const selectionRun = selectionRuns[0];
  if (
    selectionRuns.length !== 1 ||
    !selectionRun ||
    selectionRun.status !== "COMPLETED"
  ) {
    throw new Error("EXPECTED_SINGLE_COMPLETED_SELECTION_MISSING");
  }

  const handoffs = await prisma.salesHandoff.findMany({
    where: { projectId },
    select: {
      id: true,
      assignedToId: true,
      boundRequirementId: true,
      boundSelectionRunId: true,
      selectionRunRequirementId: true,
    },
  });
  const handoff = handoffs[0];
  if (
    handoffs.length !== 1 ||
    !handoff ||
    handoff.id !== handoffId
  ) {
    throw new Error("EXPECTED_SINGLE_CURRENT_HANDOFF_MISSING");
  }

  return {
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    requirementCount: requirements.length,
    selectionRunId: selectionRun.id,
    selectionRunCount: selectionRuns.length,
    handoffId: handoff.id,
    handoffCount: handoffs.length,
    boundRequirementId: handoff.boundRequirementId,
    boundSelectionRunId: handoff.boundSelectionRunId,
    selectionRunRequirementId: handoff.selectionRunRequirementId,
    followUpNoteCount: await prisma.salesFollowUpNote.count({
      where: { handoffId },
    }),
  };
}

export function toDateTimeLocalInput(value: Date): string {
  const parts = new Map(
    businessDateTimeFormatter
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );
  return (
    `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}` +
    `T${parts.get("hour")}:${parts.get("minute")}`
  );
}

export function formatBeijingDateTimeLabel(value: Date): string {
  const parts = new Map(
    businessDateTimeFormatter
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );
  return (
    "北京时间 " +
    `${parts.get("year")}/${parts.get("month")}/${parts.get("day")} ` +
    `${parts.get("hour")}:${parts.get("minute")}:${parts.get("second")}`
  );
}

export function getDocumentReviewPanel(
  page: Page,
  scope: Page | Locator = page,
) {
  return scope
    .getByText("资料完整性审核", { exact: true })
    .locator(
      "xpath=ancestor::div[contains(@class, 'rounded-xl')][1]",
    );
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

export function createSyntheticPdf(label: string): Buffer {
  const lines = [
    "DEMO_MOCK Guangzhou old-building elevator supplement",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 520000 CNY",
    "Shaft width: 2200 mm",
    `Document: ${label}`,
  ];
  const commands = ["BT /F1 10 Tf"];
  let y = 720;
  for (const line of lines) {
    commands.push(
      `1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`,
    );
    y -= 36;
  }
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}
