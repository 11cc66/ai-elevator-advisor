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
  const firstContactStatus = `DEMO_MOCK 首次电话联系 ${suffix}`;
  const internalNote = `DEMO_MOCK 内部首次联系唯一备注 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });

  let customerContext: BrowserContext | null = null;
  let adminContext: BrowserContext | null = null;
  let primarySalesContext: BrowserContext | null = null;
  let otherSalesContext: BrowserContext | null = null;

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
    const customerPage = await customerContext.newPage();
    const adminPage = await adminContext.newPage();
    const primarySalesPage = await primarySalesContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();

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
    console.log(`ASSIGNMENT_PROJECT_ID=${fixture.projectId}`);
    console.log(`ASSIGNMENT_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`ASSIGNMENT_REQUIREMENT_ID=${before.requirementId}`);
    console.log(`ASSIGNMENT_SELECTION_RUN_ID=${before.selectionRunId}`);
    console.log(`ASSIGNMENT_SALES_USER_ID=${primarySalesUserId}`);
    console.log(`ASSIGNMENT_OTHER_SALES_USER_ID=${otherSalesUserId}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      [
        customerContext,
        adminContext,
        primarySalesContext,
        otherSalesContext,
      ].map((context) => context?.close() ?? Promise.resolve()),
    );
  }
});
