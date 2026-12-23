import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function verifyIsolatedTarget(ownerDatabaseUrl: string): Promise<void> {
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

async function signIn(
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

async function createSyntheticUser(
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

async function assignGlobalRole(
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

async function createReadyHandoffProject(
  request: APIRequestContext,
  projectName: string,
): Promise<{
  projectId: string;
  handoffId: string;
}> {
  const projectResponse = await request.post("/api/projects", {
    data: {
      name: projectName,
      address: "中国广东省广州市越秀区 DEMO_MOCK 管理员分配销售验收地址",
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

interface BindingSnapshot {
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

function expectBindingPreserved(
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

async function readBindingSnapshot(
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

test("assigned sales records first follow-up after administrator assignment", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/admin-first-sales-assignment",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 管理员首次分配销售 ${suffix.toUpperCase()}`;
  const customerUsername = `assign_customer_${suffix}`;
  const primarySalesUsername = `assign_sales_a_${suffix}`;
  const otherSalesUsername = `assign_sales_b_${suffix}`;
  const reviewerUsername = `assign_reviewer_${suffix}`;
  const firstContactStatus = `DEMO_MOCK 首次电话联系 ${suffix}`;
  const internalNote = `DEMO_MOCK 内部首次联系唯一备注 ${suffix}`;
  const quoteScope = `DEMO_MOCK 首份报价公开范围 ${suffix}`;
  const quoteEquipmentDescription = `DEMO_MOCK 首份报价设备 ${suffix}`;
  const quoteInstallationDescription = `DEMO_MOCK 首份报价安装 ${suffix}`;
  const quoteCivilDescription = `DEMO_MOCK 首份报价井道 ${suffix}`;
  const quoteTaxDescription = `DEMO_MOCK 首份报价税费 ${suffix}`;
  const quoteResponseContactStatus = `DEMO_MOCK 首份报价客户已电话确认 ${suffix}`;
  const quoteResponseInternalNote = `DEMO_MOCK 首份报价内部处理备注 ${suffix}`;
  const quoteValidUntilDate = new Date(
    Date.now() + 7 * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });

  let customerContext: BrowserContext | null = null;
  let adminContext: BrowserContext | null = null;
  let primarySalesContext: BrowserContext | null = null;
  let otherSalesContext: BrowserContext | null = null;
  let reviewerContext: BrowserContext | null = null;

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 管理员分配销售客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const primarySalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 获分配销售甲",
      password: salesPassword,
      username: primarySalesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 未获分配销售乙",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 首份报价审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    adminContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    primarySalesContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    otherSalesContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    reviewerContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    const customerPage = await customerContext.newPage();
    const adminPage = await adminContext.newPage();
    const primarySalesPage = await primarySalesContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();

    await signIn(customerContext, customerUsername, customerPassword);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
    const before = await readBindingSnapshot(
      ownerPrisma,
      fixture.projectId,
      fixture.handoffId,
    );
    expect(before.boundRequirementId).toBe(before.requirementId);
    expect(before.boundSelectionRunId).toBe(before.selectionRunId);
    expect(before.selectionRunRequirementId).toBe(
      before.requirementId,
    );
    expect(before.handoffCount).toBe(1);
    expect(before.selectionRunCount).toBe(1);
    expect(before.followUpNoteCount).toBe(0);

    await customerPage.goto(`/projects/${fixture.projectId}`, {
      waitUntil: "networkidle",
    });
    await expect(
      customerPage.locator(
        '[data-customer-next-action="customer-waiting"]',
      ),
    ).toBeVisible();
    await expect(
      customerPage.locator("[data-customer-next-action-label]"),
    ).toHaveText("等待管理员分配销售");
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "01-customer-waiting.png"),
      fullPage: true,
    });

    await signIn(adminContext, adminUsername, adminPassword);
    for (const salesUserId of [
      primarySalesUserId,
      otherSalesUserId,
    ]) {
      const qualificationResponse = await adminContext.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId } },
      );
      expect(
        qualificationResponse.status(),
        await qualificationResponse.text(),
      ).toBe(201);
    }

    await adminPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const pendingAssignment = adminPage
      .locator("article")
      .filter({
        has: adminPage.getByRole("heading", { name: projectName }),
      })
      .filter({
        has: adminPage.getByRole("button", { name: "确认分配" }),
      });
    await expect(pendingAssignment).toBeVisible();
    const assignmentSelect = pendingAssignment.locator(
      'select[name="salesUserId"]',
    );
    await expect(
      assignmentSelect.locator(
        `option[value="${primarySalesUserId}"]`,
      ),
    ).toHaveCount(1);
    await expect(
      assignmentSelect.locator(
        `option[value="${otherSalesUserId}"]`,
      ),
    ).toHaveCount(1);
    await adminPage.screenshot({
      path: path.join(screenshotRoot, "02-admin-pending.png"),
      fullPage: true,
    });

    await assignmentSelect.selectOption(primarySalesUserId);
    const assignmentResponsePromise = adminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/admin/sales/assignments"),
    );
    await pendingAssignment
      .getByRole("button", { name: "确认分配" })
      .click();
    const assignmentResponse = await assignmentResponsePromise;
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);
    await expect(
      adminPage.getByText("销售分配已完成。"),
    ).toBeVisible();
    await expect(pendingAssignment).toHaveCount(0);
    await adminPage.screenshot({
      path: path.join(screenshotRoot, "03-admin-assigned.png"),
      fullPage: true,
    });

    const handoffAfterAssignment =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { assignedToId: true },
      });
    expect(handoffAfterAssignment.assignedToId).toBe(
      primarySalesUserId,
    );
    const primaryProjectRoles = await ownerPrisma.userRole.count({
      where: {
        userId: primarySalesUserId,
        projectId: fixture.projectId,
        scope: "PROJECT",
        role: { code: "SALES" },
      },
    });
    const otherProjectRoles = await ownerPrisma.userRole.count({
      where: {
        userId: otherSalesUserId,
        projectId: fixture.projectId,
        scope: "PROJECT",
        role: { code: "SALES" },
      },
    });
    expect(primaryProjectRoles).toBe(1);
    expect(otherProjectRoles).toBe(0);

    await signIn(
      primarySalesContext,
      primarySalesUsername,
      salesPassword,
    );
    await primarySalesPage.goto(
      `/admin/sales#sales-handoff-${fixture.handoffId}`,
      { waitUntil: "networkidle" },
    );
    const assignedHandoff = primarySalesPage.locator(
      `#sales-handoff-${fixture.handoffId}`,
    );
    await expect(assignedHandoff).toBeVisible();
    await expect(assignedHandoff).toContainText(projectName);
    await primarySalesPage.screenshot({
      path: path.join(screenshotRoot, "04-assigned-sales-handoff.png"),
      fullPage: true,
    });
    await assignedHandoff
      .locator('input[name="contactStatus"]')
      .fill(firstContactStatus);
    await assignedHandoff
      .locator('input[name="note"]')
      .fill(internalNote);
    const firstFollowUpResponsePromise = primarySalesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${fixture.handoffId}/notes`,
        ),
    );
    await assignedHandoff
      .getByRole("button", { name: "记录跟进" })
      .click();
    const firstFollowUpResponse = await firstFollowUpResponsePromise;
    expect(
      firstFollowUpResponse.status(),
      await firstFollowUpResponse.text(),
    ).toBe(201);
    await expect(
      primarySalesPage.getByText("跟进已记录，销售状态已更新。"),
    ).toBeVisible();
    await primarySalesPage.reload({ waitUntil: "networkidle" });
    const refreshedAssignedHandoff = primarySalesPage.locator(
      `#sales-handoff-${fixture.handoffId}`,
    );
    await expect(refreshedAssignedHandoff).toBeVisible();
    await expect(
      refreshedAssignedHandoff.getByText(internalNote, { exact: true }),
    ).toBeVisible();
    await expect(
      refreshedAssignedHandoff.getByText(firstContactStatus, {
        exact: true,
      }),
    ).toBeVisible();
    await primarySalesPage.screenshot({
      path: path.join(screenshotRoot, "05-sales-first-follow-up.png"),
      fullPage: true,
    });

    const followUps = await ownerPrisma.salesFollowUpNote.findMany({
      where: { handoffId: fixture.handoffId },
      select: {
        id: true,
        handoffId: true,
        authorUserId: true,
        contactStatus: true,
        note: true,
        statusAfter: true,
      },
    });
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toMatchObject({
      handoffId: fixture.handoffId,
      authorUserId: primarySalesUserId,
      contactStatus: firstContactStatus,
      note: internalNote,
      statusAfter: "IN_FOLLOW_UP",
    });
    const handoffAfterFollowUp =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { status: true },
      });
    expect(handoffAfterFollowUp.status).toBe("IN_FOLLOW_UP");
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        fixture.projectId,
        fixture.handoffId,
      ),
      1,
    );

    await signIn(otherSalesContext, otherSalesUsername, salesPassword);
    await otherSalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);
    await expect(otherSalesPage.getByText(projectName)).toHaveCount(0);
    await otherSalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);
    const forbiddenList = await otherSalesContext.request.get(
      "/api/admin/sales",
    );
    expect(
      forbiddenList.status(),
      await forbiddenList.text(),
    ).toBe(403);
    const forbiddenWrite = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "DEMO_MOCK 未授权销售尝试",
          note: "DEMO_MOCK 此写入必须被拒绝。",
        },
      },
    );
    expect(
      forbiddenWrite.status(),
      await forbiddenWrite.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.salesFollowUpNote.findMany({
        where: { handoffId: fixture.handoffId },
        select: {
          id: true,
          handoffId: true,
          authorUserId: true,
          contactStatus: true,
          note: true,
          statusAfter: true,
        },
      }),
    ).toEqual(followUps);
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        fixture.projectId,
        fixture.handoffId,
      ),
      1,
    );
    await otherSalesPage.screenshot({
      path: path.join(screenshotRoot, "06-other-sales-forbidden.png"),
      fullPage: true,
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator(
        '[data-customer-next-action="customer-waiting"]',
      ),
    ).toBeVisible();
    await expect(
      customerPage.locator("[data-customer-next-action-label]"),
    ).toHaveText("销售正在跟进");
    const customerPageText = await customerPage.locator("body").innerText();
    expect(customerPageText).not.toContain(internalNote);
    expect(customerPageText).not.toContain(firstContactStatus);
    const customerPageHtml = await customerPage.content();
    expect(customerPageHtml).not.toContain(internalNote);
    expect(customerPageHtml).not.toContain(firstContactStatus);

    for (const customerApiPath of [
      `/api/projects/${fixture.projectId}/requirements`,
      `/api/projects/${fixture.projectId}/selection-runs`,
    ]) {
      const response = await customerContext.request.get(customerApiPath);
      const responseText = await response.text();
      expect(response.status(), responseText).toBe(200);
      expect(responseText).not.toContain(internalNote);
      expect(responseText).not.toContain(firstContactStatus);
    }
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "07-customer-follow-up-progress.png"),
      fullPage: true,
    });

    await customerPage
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    await expect(customerPage).toHaveURL(/\/projects$/);
    const customerProjectCard = customerPage.locator(
      `[data-project-id="${fixture.projectId}"]`,
    );
    await expect(customerProjectCard).toBeVisible();
    await customerProjectCard.click();
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${fixture.projectId}$`),
    );
    await expect(
      customerPage.locator("[data-customer-next-action-label]"),
    ).toHaveText("销售正在跟进");
    await expect(customerPage.locator("body")).not.toContainText(
      internalNote,
    );

    const after = await readBindingSnapshot(
      ownerPrisma,
      fixture.projectId,
      fixture.handoffId,
    );
    expectBindingPreserved(before, after, 1);

    await primarySalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      primarySalesPage.getByRole("heading", { name: "报价草稿" }),
    ).toBeVisible();
    await primarySalesPage
      .locator('textarea[name="scope"]')
      .fill(quoteScope);
    await primarySalesPage
      .locator('input[name="EQUIPMENTDescription"]')
      .fill(quoteEquipmentDescription);
    await primarySalesPage
      .locator('input[name="EQUIPMENTAmount"]')
      .fill("420000.00");
    await primarySalesPage
      .locator('input[name="INSTALLATIONDescription"]')
      .fill(quoteInstallationDescription);
    await primarySalesPage
      .locator('input[name="INSTALLATIONAmount"]')
      .fill("60000.00");
    await primarySalesPage
      .locator('input[name="CIVIL_SHAFTDescription"]')
      .fill(quoteCivilDescription);
    await primarySalesPage
      .locator('input[name="CIVIL_SHAFTAmount"]')
      .fill("30000.00");
    await primarySalesPage
      .locator('input[name="TAXDescription"]')
      .fill(quoteTaxDescription);
    await primarySalesPage.locator('input[name="TAXAmount"]').fill("10000.00");
    const saveQuoteResponsePromise = primarySalesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${fixture.handoffId}/quote`,
        ),
    );
    await primarySalesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const saveQuoteResponse = await saveQuoteResponsePromise;
    expect(
      saveQuoteResponse.status(),
      await saveQuoteResponse.text(),
    ).toBe(201);
    const savedQuote = (await saveQuoteResponse.json()) as {
      versionId: string;
    };
    await expect(
      primarySalesPage.getByText(/服务端已核算并保存报价草稿/),
    ).toBeVisible();
    await primarySalesPage.reload({ waitUntil: "networkidle" });
    await expect(
      primarySalesPage.getByRole("button", { name: "提交内部审核" }),
    ).toBeEnabled();
    await primarySalesPage.screenshot({
      path: path.join(screenshotRoot, "08-sales-quote-draft.png"),
      fullPage: true,
    });

    await customerPage.goto(`/projects/${fixture.projectId}`, {
      waitUntil: "networkidle",
    });
    await expect(customerPage.locator("#published-quote")).toHaveCount(0);
    await expect(customerPage.getByText(quoteScope)).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "09-customer-draft-hidden.png"),
      fullPage: true,
    });

    const submitQuoteResponsePromise = primarySalesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${fixture.handoffId}/quote/submit`,
        ),
    );
    await primarySalesPage
      .getByRole("button", { name: "提交内部审核" })
      .click();
    const submitQuoteResponse = await submitQuoteResponsePromise;
    expect(
      submitQuoteResponse.status(),
      await submitQuoteResponse.text(),
    ).toBe(200);
    await expect(
      primarySalesPage.getByText(
        /^报价草稿 v\d+ 已提交内部审核。客户不可见。$/,
      ),
    ).toBeVisible();

    const quoteReviewerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "QUOTE_REVIEWER" },
      select: { id: true },
    });
    await ownerPrisma.userRole.create({
      data: {
        userId: reviewerUserId,
        roleId: quoteReviewerRole.id,
        scope: "PROJECT",
        projectId: fixture.projectId,
      },
    });

    await signIn(reviewerContext, reviewerUsername, salesPassword);
    await reviewerPage.goto("/admin/quote-reviews", {
      waitUntil: "networkidle",
    });
    const reviewCard = reviewerPage
      .locator("article")
      .filter({ hasText: projectName });
    await expect(reviewCard).toBeVisible();
    const reviewLink = reviewCard.getByRole("link", {
      name: "查看并发起审核",
    });
    await reviewLink.click();
    const reviewResponsePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/api/admin/quote-reviews/"),
    );
    await reviewerPage
      .getByRole("button", { name: "审核通过" })
      .click();
    const reviewResponse = await reviewResponsePromise;
    expect(
      reviewResponse.status(),
      await reviewResponse.text(),
    ).toBe(200);
    await expect(
      reviewerPage.getByText("报价版本已通过内部审核。"),
    ).toBeVisible();

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toHaveCount(0);
    await expect(
      customerPage.getByRole("heading", {
        name: "已发布报价",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      customerPage.locator("[data-quote-print-link]"),
    ).toHaveCount(0);
    await expect(customerPage.getByText(quoteScope, { exact: true })).toHaveCount(
      0,
    );
    for (const amount of ["510,000.00", "10,000.00", "520,000.00"]) {
      await expect(customerPage.getByText(new RegExp(amount))).toHaveCount(0);
    }
    const approvedUnpublishedCustomerHtml = await customerPage.content();
    expect(approvedUnpublishedCustomerHtml).not.toContain(quoteScope);
    expect(approvedUnpublishedCustomerHtml).not.toContain("510,000.00");
    expect(approvedUnpublishedCustomerHtml).not.toContain("10,000.00");
    expect(approvedUnpublishedCustomerHtml).not.toContain("520,000.00");
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "09b-customer-approved-unpublished-hidden.png",
      ),
      fullPage: true,
    });

    await primarySalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      primarySalesPage.getByText(
        "当前版本已通过内部审核并锁定，不能再生成替代草稿。客户仍不可见。",
      ),
    ).toBeVisible();
    await primarySalesPage
      .locator('input[name="validUntil"]')
      .fill(quoteValidUntilDate);
    const publishQuoteResponsePromise = primarySalesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${fixture.handoffId}/quote/publish`,
        ),
    );
    await primarySalesPage
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishQuoteResponse = await publishQuoteResponsePromise;
    expect(
      publishQuoteResponse.status(),
      await publishQuoteResponse.text(),
    ).toBe(200);
    const publishedQuote = (await publishQuoteResponse.json()) as {
      publicationId: string;
    };
    await expect(
      primarySalesPage.getByText(
        "报价已发布，客户现在可在自己的项目页查看。",
      ),
    ).toBeVisible();
    await primarySalesPage.screenshot({
      path: path.join(screenshotRoot, "10-sales-quote-published.png"),
      fullPage: true,
    });

    const quoteDrafts = await ownerPrisma.quotationDraft.findMany({
      where: {
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
      },
      select: {
        id: true,
        requirementId: true,
        selectionRunId: true,
        selectionRunRequirementId: true,
        createdById: true,
        versions: {
          select: {
            id: true,
            version: true,
            status: true,
            scope: true,
            subtotalAmountMinor: true,
            taxAmountMinor: true,
            totalAmountMinor: true,
            createdById: true,
            lines: {
              orderBy: { sortOrder: "asc" },
              select: {
                category: true,
                description: true,
                amountMinor: true,
              },
            },
            review: {
              select: {
                reviewerUserId: true,
                decision: true,
              },
            },
            publication: {
              select: {
                id: true,
                projectId: true,
                handoffId: true,
                requirementId: true,
                selectionRunId: true,
                selectionRunRequirementId: true,
                publishedById: true,
              },
            },
          },
        },
      },
    });
    expect(quoteDrafts).toHaveLength(1);
    const quoteDraft = quoteDrafts[0];
    expect(quoteDraft?.createdById).toBe(primarySalesUserId);
    expect(quoteDraft?.requirementId).toBe(before.requirementId);
    expect(quoteDraft?.selectionRunId).toBe(before.selectionRunId);
    expect(quoteDraft?.selectionRunRequirementId).toBe(
      before.requirementId,
    );
    expect(quoteDraft?.versions).toHaveLength(1);
    const quoteVersion = quoteDraft?.versions[0];
    expect(quoteVersion?.id).toBe(savedQuote.versionId);
    expect(quoteVersion?.version).toBe(1);
    expect(quoteVersion?.status).toBe("INTERNAL_REVIEW_APPROVED");
    expect(quoteVersion?.scope).toBe(quoteScope);
    expect(quoteVersion?.subtotalAmountMinor).toBe(51_000_000);
    expect(quoteVersion?.taxAmountMinor).toBe(1_000_000);
    expect(quoteVersion?.totalAmountMinor).toBe(52_000_000);
    expect(quoteVersion?.review).toEqual({
      reviewerUserId,
      decision: "APPROVED",
    });
    expect(quoteVersion?.publication).toEqual({
      id: publishedQuote.publicationId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      selectionRunRequirementId: before.requirementId,
      publishedById: primarySalesUserId,
    });
    expectBindingPreserved(before, await readBindingSnapshot(
      ownerPrisma,
      fixture.projectId,
      fixture.handoffId,
    ), 1);

    await customerPage.reload({ waitUntil: "networkidle" });
    const customerPublishedQuote = customerPage.locator("#published-quote");
    await expect(customerPublishedQuote).toBeVisible();
    await expect(
      customerPublishedQuote.getByText("报价版本 v1 · DEMO_MOCK"),
    ).toBeVisible();
    await expect(customerPublishedQuote.getByText(quoteScope)).toBeVisible();
    await expect(
      customerPublishedQuote.getByText(/520,000\.00/),
    ).toBeVisible();
    await expect(customerPublishedQuote).not.toContainText(internalNote);
    await expect(customerPage.locator("body")).not.toContainText(
      firstContactStatus,
    );
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "11-customer-published-quote.png"),
      fullPage: true,
    });

    const quotePrintLink = customerPublishedQuote.getByRole("link", {
      name: "打印报价单",
    });
    await expect(quotePrintLink).toHaveAttribute(
      "href",
      `/projects/${fixture.projectId}/quotes/${publishedQuote.publicationId}/print`,
    );
    await quotePrintLink.click();
    await expect(customerPage).toHaveURL(
      new RegExp(
        `/projects/${fixture.projectId}/quotes/${publishedQuote.publicationId}/print$`,
      ),
    );
    await expect(
      customerPage.getByText("报价版本 v1 · 币种 CNY", { exact: true }),
    ).toBeVisible();
    await expect(
      customerPage.locator("[data-quote-print-publication-id]"),
    ).toHaveText(publishedQuote.publicationId);
    await expect(customerPage.getByText(quoteScope)).toBeVisible();
    await expect(
      customerPage
        .getByText("小计", { exact: true })
        .locator("..")
        .getByText(/510,000\.00/),
    ).toBeVisible();
    await expect(
      customerPage
        .getByText("税额", { exact: true })
        .locator("..")
        .getByText(/10,000\.00/),
    ).toBeVisible();
    await expect(
      customerPage
        .getByText("总计", { exact: true })
        .locator("..")
        .getByText(/520,000\.00/),
    ).toBeVisible();
    await expect(customerPage.locator("body")).not.toContainText(
      internalNote,
    );
    await expect(customerPage.locator("body")).not.toContainText(
      firstContactStatus,
    );
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "12-customer-quote-print.png"),
      fullPage: true,
    });

    await customerPage.goto(`/projects/${fixture.projectId}`, {
      waitUntil: "networkidle",
    });
    await customerPage
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    const quoteProjectCard = customerPage.locator(
      `[data-project-id="${fixture.projectId}"]`,
    );
    await expect(quoteProjectCard).toBeVisible();
    await quoteProjectCard.click();
    await expect(customerPage.locator("#published-quote")).toBeVisible();

    await customerPage.getByLabel("有意向").check();
    const quoteResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${fixture.projectId}/quote-responses`),
    );
    await customerPage
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const quoteResponseApiResponse = await quoteResponsePromise;
    expect(
      quoteResponseApiResponse.status(),
      await quoteResponseApiResponse.text(),
    ).toBe(201);
    const quoteResponseId = (
      (await quoteResponseApiResponse.json()) as {
        responseId: string;
      }
    ).responseId;
    await expect(customerPage.getByText("已记录：有意向")).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "12a-customer-first-quote-response-recorded.png",
      ),
      fullPage: true,
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.getByText("已记录：有意向")).toBeVisible();
    await customerPage
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    const responseProjectCard = customerPage.locator(
      `[data-project-id="${fixture.projectId}"]`,
    );
    await expect(responseProjectCard).toBeVisible();
    await responseProjectCard.click();
    await expect(customerPage.locator("#published-quote")).toBeVisible();
    await expect(customerPage.getByText("已记录：有意向")).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "12b-customer-first-quote-response-persisted.png",
      ),
      fullPage: true,
    });

    const quoteResponseRows =
      await ownerPrisma.quotationDraftPublicationResponse.findMany({
        where: {
          publicationId: publishedQuote.publicationId,
          customerUserId,
        },
        select: {
          id: true,
          publicationId: true,
          projectId: true,
          requirementId: true,
          selectionRunId: true,
          customerUserId: true,
          responseType: true,
        },
      });
    expect(quoteResponseRows).toHaveLength(1);
    expect(quoteResponseRows[0]).toMatchObject({
      id: quoteResponseId,
      publicationId: publishedQuote.publicationId,
      projectId: fixture.projectId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      customerUserId,
      responseType: "INTERESTED",
    });

    await primarySalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const quoteResponseTodo = primarySalesPage.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"]` +
        `[data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(quoteResponseTodo).toBeVisible();
    await expect(quoteResponseTodo).toContainText(projectName);
    await expect(quoteResponseTodo).toContainText("客户表示有意向");
    const quoteResponseTodoLink = quoteResponseTodo.getByRole("link", {
      name: "处理报价回应",
    });
    await expect(quoteResponseTodoLink).toHaveAttribute(
      "href",
      new RegExp(
        `/admin/sales/${fixture.handoffId}/quote\\?projectId=${fixture.projectId}` +
          `&quoteResponseId=${quoteResponseId}#customer-quote-response$`,
      ),
    );
    await quoteResponseTodo.screenshot({
      path: path.join(screenshotRoot, "12c-sales-quote-response-todo.png"),
    });
    await quoteResponseTodoLink.click();
    await expect(primarySalesPage).toHaveURL(
      new RegExp(
        `/admin/sales/${fixture.handoffId}/quote\\?projectId=${fixture.projectId}` +
          `&quoteResponseId=${quoteResponseId}#customer-quote-response$`,
      ),
    );
    const quoteResponseSection = primarySalesPage.locator(
      "#customer-quote-response",
    );
    await expect(quoteResponseSection).toBeVisible();
    await expect(quoteResponseSection).toContainText(
      "客户原回应：有意向",
    );

    await quoteResponseSection
      .locator('input[name="contactStatus"]')
      .fill(quoteResponseContactStatus);
    await quoteResponseSection
      .locator('input[name="note"]')
      .fill(quoteResponseInternalNote);
    const quoteResponseHandlingPromise =
      primarySalesPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response
            .url()
            .endsWith(`/api/admin/sales/${fixture.handoffId}/notes`),
      );
    await quoteResponseSection
      .getByRole("button", { name: "登记联系结果" })
      .click();
    const quoteResponseHandlingResponse =
      await quoteResponseHandlingPromise;
    expect(
      quoteResponseHandlingResponse.status(),
      await quoteResponseHandlingResponse.text(),
    ).toBe(201);
    const quoteResponseHandling =
      (await quoteResponseHandlingResponse.json()) as {
        noteId: string;
        quoteResponseId: string | null;
        quotePublicationId: string | null;
        handledAt: string | null;
      };
    expect(quoteResponseHandling).toMatchObject({
      quoteResponseId,
      quotePublicationId: publishedQuote.publicationId,
    });
    expect(quoteResponseHandling.handledAt).not.toBeNull();
    await expect(quoteResponseSection).toContainText("已处理");
    await expect(quoteResponseSection).toContainText(
      "客户原回应：有意向",
    );
    await expect(quoteResponseSection).toContainText(
      "该客户回应已经处理，原跟进记录和回应内容保持只读。",
    );
    await quoteResponseSection.screenshot({
      path: path.join(
        screenshotRoot,
        "12d-sales-first-quote-response-handled.png",
      ),
    });

    await primarySalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(
      primarySalesPage.locator(
        `[data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      primarySalesPage.locator(`#sales-handoff-${fixture.handoffId}`),
    ).toContainText(quoteResponseInternalNote);

    const quoteHandlingNotes =
      await ownerPrisma.salesFollowUpNote.findMany({
        where: { quoteResponseId },
        select: {
          id: true,
          handoffId: true,
          authorUserId: true,
          contactStatus: true,
          note: true,
          statusAfter: true,
          quoteResponseId: true,
          quotePublicationId: true,
        },
      });
    expect(quoteHandlingNotes).toHaveLength(1);
    const quoteHandlingNote = quoteHandlingNotes[0];
    expect(quoteHandlingNote).toMatchObject({
      id: quoteResponseHandling.noteId,
      handoffId: fixture.handoffId,
      authorUserId: primarySalesUserId,
      contactStatus: quoteResponseContactStatus,
      note: quoteResponseInternalNote,
      statusAfter: "IN_FOLLOW_UP",
      quoteResponseId,
      quotePublicationId: publishedQuote.publicationId,
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: {
          publicationId: publishedQuote.publicationId,
          customerUserId,
        },
      }),
    ).toBe(1);

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.getByText("已处理：有意向")).toBeVisible();
    const handledCustomerText =
      await customerPage.locator("body").innerText();
    const handledCustomerHtml = await customerPage.content();
    expect(handledCustomerText).not.toContain(quoteResponseInternalNote);
    expect(handledCustomerText).not.toContain(
      quoteResponseContactStatus,
    );
    expect(handledCustomerHtml).not.toContain(quoteResponseInternalNote);
    expect(handledCustomerHtml).not.toContain(
      quoteResponseContactStatus,
    );
    for (const customerApiPath of [
      `/api/projects/${fixture.projectId}/requirements`,
      `/api/projects/${fixture.projectId}/selection-runs`,
    ]) {
      const response = await customerContext.request.get(customerApiPath);
      const responseText = await response.text();
      expect(response.status(), responseText).toBe(200);
      expect(responseText).not.toContain(quoteResponseInternalNote);
      expect(responseText).not.toContain(quoteResponseContactStatus);
    }
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "12e-customer-first-quote-response-handled.png",
      ),
      fullPage: true,
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${publishedQuote.publicationId}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(customerPage.locator("body")).not.toContainText(
      quoteResponseInternalNote,
    );
    await expect(customerPage.locator("body")).not.toContainText(
      quoteResponseContactStatus,
    );
    await customerPage.goto(`/projects/${fixture.projectId}`, {
      waitUntil: "networkidle",
    });

    const quoteResponseHandlingBeforeDenied = {
      responses:
        await ownerPrisma.quotationDraftPublicationResponse.findMany({
          where: {
            publicationId: publishedQuote.publicationId,
            customerUserId,
          },
          select: {
            id: true,
            publicationId: true,
            projectId: true,
            requirementId: true,
            selectionRunId: true,
            responseType: true,
          },
        }),
      notes: await ownerPrisma.salesFollowUpNote.findMany({
        where: { quoteResponseId },
        select: {
          id: true,
          handoffId: true,
          authorUserId: true,
          contactStatus: true,
          note: true,
          statusAfter: true,
          quoteResponseId: true,
          quotePublicationId: true,
        },
      }),
    };
    await otherSalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}` +
        `&quoteResponseId=${quoteResponseId}#customer-quote-response`,
      { waitUntil: "networkidle" },
    );
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);
    const forbiddenQuoteResponseHandling =
      await otherSalesContext.request.post(
        `/api/admin/sales/${fixture.handoffId}/notes`,
        {
          data: {
            projectId: fixture.projectId,
            status: "IN_FOLLOW_UP",
            contactStatus: "DEMO_MOCK 未授权回应处理",
            note: "DEMO_MOCK 未授权销售不得处理客户报价回应。",
            quoteResponseId,
            quotePublicationId: publishedQuote.publicationId,
          },
        },
      );
    expect(
      forbiddenQuoteResponseHandling.status(),
      await forbiddenQuoteResponseHandling.text(),
    ).toBe(403);
    const quoteResponseHandlingAfterDenied = {
      responses:
        await ownerPrisma.quotationDraftPublicationResponse.findMany({
          where: {
            publicationId: publishedQuote.publicationId,
            customerUserId,
          },
          select: {
            id: true,
            publicationId: true,
            projectId: true,
            requirementId: true,
            selectionRunId: true,
            responseType: true,
          },
        }),
      notes: await ownerPrisma.salesFollowUpNote.findMany({
        where: { quoteResponseId },
        select: {
          id: true,
          handoffId: true,
          authorUserId: true,
          contactStatus: true,
          note: true,
          statusAfter: true,
          quoteResponseId: true,
          quotePublicationId: true,
        },
      }),
    };
    expect(quoteResponseHandlingAfterDenied).toEqual(
      quoteResponseHandlingBeforeDenied,
    );
    await otherSalesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "13b-other-sales-response-forbidden.png",
      ),
      fullPage: true,
    });

    const quoteStateBeforeDenied = {
      draftCount: await ownerPrisma.quotationDraft.count({
        where: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
        },
      }),
      versionCount: await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: quoteDraft?.id ?? "" },
      }),
      publicationCount: await ownerPrisma.quotationDraftPublication.count({
        where: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
        },
      }),
      publicationId: (
        await ownerPrisma.quotationDraftPublication.findFirstOrThrow({
          where: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
          },
          select: { id: true },
        })
      ).id,
    };
    const forbiddenQuoteRead = await otherSalesContext.request.get(
      `/api/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
    );
    expect(
      forbiddenQuoteRead.status(),
      await forbiddenQuoteRead.text(),
    ).toBe(403);
    const forbiddenQuoteWrite = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote`,
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          scope: "DEMO_MOCK 未授权销售不得创建报价。",
          lines: [
            {
              category: "EQUIPMENT",
              description: "DEMO_MOCK 未授权设备",
              amountYuan: "1.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 未授权安装",
              amountYuan: "1.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 未授权井道",
              amountYuan: "1.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 未授权税费",
              amountYuan: "1.00",
            },
          ],
        },
      },
    );
    expect(
      forbiddenQuoteWrite.status(),
      await forbiddenQuoteWrite.text(),
    ).toBe(403);
    const quoteStateAfterDenied = {
      draftCount: await ownerPrisma.quotationDraft.count({
        where: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
        },
      }),
      versionCount: await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: quoteDraft?.id ?? "" },
      }),
      publicationCount: await ownerPrisma.quotationDraftPublication.count({
        where: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
        },
      }),
      publicationId: (
        await ownerPrisma.quotationDraftPublication.findFirstOrThrow({
          where: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
          },
          select: { id: true },
        })
      ).id,
    };
    expect(quoteStateAfterDenied).toEqual(quoteStateBeforeDenied);
    await otherSalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);
    await otherSalesPage.screenshot({
      path: path.join(screenshotRoot, "13-other-sales-quote-forbidden.png"),
      fullPage: true,
    });
    expectBindingPreserved(before, await readBindingSnapshot(
      ownerPrisma,
      fixture.projectId,
      fixture.handoffId,
    ), 2);

    console.log(`ASSIGNMENT_PROJECT_ID=${fixture.projectId}`);
    console.log(`ASSIGNMENT_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`ASSIGNMENT_REQUIREMENT_ID=${before.requirementId}`);
    console.log(`ASSIGNMENT_SELECTION_RUN_ID=${before.selectionRunId}`);
    console.log(`ASSIGNMENT_SALES_USER_ID=${primarySalesUserId}`);
    console.log(`ASSIGNMENT_OTHER_SALES_USER_ID=${otherSalesUserId}`);
    console.log(`ASSIGNMENT_REVIEWER_USER_ID=${reviewerUserId}`);
    console.log(`QUOTE_DRAFT_ID=${quoteDraft?.id}`);
    console.log(`QUOTE_VERSION_ID=${savedQuote.versionId}`);
    console.log(`QUOTE_PUBLICATION_ID=${publishedQuote.publicationId}`);
    console.log(`QUOTE_RESPONSE_ID=${quoteResponseId}`);
    console.log(`QUOTE_RESPONSE_HANDLING_NOTE_ID=${quoteHandlingNote?.id}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      [
        customerContext,
        adminContext,
        primarySalesContext,
        otherSalesContext,
        reviewerContext,
      ].map((context) => context?.close() ?? Promise.resolve()),
    );
  }
});
