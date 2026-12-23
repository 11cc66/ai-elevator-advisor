import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

async function qualifySales(
  adminRequest: APIRequestContext,
  salesUserId: string,
): Promise<void> {
  const response = await adminRequest.post(
    "/api/admin/sales/qualifications",
    { data: { salesUserId } },
  );
  expect(response.status(), await response.text()).toBe(201);
}

function countAssignmentAudits(
  ownerDatabaseUrl: string,
  projectId: string,
  handoffId: string,
): number {
  const databaseUrl = new URL(ownerDatabaseUrl);
  const psql = path.join(
    requiredEnv("E2E_POSTGRES_BIN"),
    process.platform === "win32" ? "psql.exe" : "psql",
  );
  const args = [
    "-h",
    databaseUrl.hostname,
    "-p",
    databaseUrl.port,
    "-d",
    decodeURIComponent(databaseUrl.pathname.replace(/^\//, "")),
    "-U",
    "postgres",
    "-w",
    "-X",
    "-v",
    "ON_ERROR_STOP=1",
    "-At",
    "-F",
    "|",
    "-v",
    `projectId=${projectId}`,
    "-v",
    `handoffId=${handoffId}`,
    "-f",
    "-",
  ];
  try {
    const output = execFileSync(psql, args, {
      encoding: "utf8",
      input: `
        SELECT count(*)::text
        FROM sales_security.r2_audit_event
        WHERE project_id = :'projectId'
          AND object_id = :'handoffId'
          AND operation IN ('SALES_ASSIGN','SALES_HANDOFF_REASSIGN')
      `,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    return Number(output.split(/\r?\n/)[0] ?? "0");
  } catch {
    throw new Error(
      "DEMO_MOCK isolated assignment audit verification query failed",
    );
  }
}

test("stale assignment version cannot reassign after A to B to A at 390px", async ({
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
      "test-results/sales-handoff-reassignment-version-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}v`;
  const projectName =
    `DEMO_MOCK 销售改派版本核对 ${suffix.toUpperCase()}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  const createContext = async () => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return context;
  };

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 改派版本核对客户",
      password: customerPassword,
      username: `reassign_version_customer_${suffix}`,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesAUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 改派版本销售甲",
      password: salesPassword,
      username: `reassign_version_sales_a_${suffix}`,
    });
    const salesBUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 改派版本销售乙",
      password: salesPassword,
      username: `reassign_version_sales_b_${suffix}`,
    });
    const salesCUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 改派版本销售丙",
      password: salesPassword,
      username: `reassign_version_sales_c_${suffix}`,
    });

    const customerContext = await createContext();
    await signIn(
      customerContext,
      `reassign_version_customer_${suffix}`,
      customerPassword,
    );
    const adminOldContext = await createContext();
    await signIn(adminOldContext, adminUsername, adminPassword);
    const adminOtherContext = await createContext();
    await signIn(adminOtherContext, adminUsername, adminPassword);

    await qualifySales(adminOtherContext.request, salesAUserId);
    await qualifySales(adminOtherContext.request, salesBUserId);
    await qualifySales(adminOtherContext.request, salesCUserId);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
    const assignmentResponse = await adminOtherContext.request.post(
      "/api/admin/sales/assignments",
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          salesUserId: salesAUserId,
        },
      },
    );
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);

    const auditCountAfterAssignment = countAssignmentAudits(
      ownerDatabaseUrl,
      fixture.projectId,
      fixture.handoffId,
    );
    expect(auditCountAfterAssignment).toBe(1);

    const salesAContext = await createContext();
    await signIn(
      salesAContext,
      `reassign_version_sales_a_${suffix}`,
      salesPassword,
    );
    const proposedAt = new Date(
      Date.now() + 3 * 24 * 60 * 60 * 1000,
    );
    proposedAt.setSeconds(0, 0);
    const appointmentResponse = await salesAContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/survey-appointments`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          proposedAt: proposedAt.toISOString(),
        },
      },
    );
    expect(
      appointmentResponse.status(),
      await appointmentResponse.text(),
    ).toBe(201);
    const appointmentId = (
      (await appointmentResponse.json()) as {
        appointmentId: string;
      }
    ).appointmentId;
    const appointmentConfirmation = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/survey-appointments/${appointmentId}/responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          appointmentId,
          action: "CONFIRM",
        },
      },
    );
    expect(
      appointmentConfirmation.status(),
      await appointmentConfirmation.text(),
    ).toBe(201);
    const attendanceResponse = await salesAContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/survey-attendance`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          appointmentId,
          arrivedAt: new Date().toISOString(),
          pendingMaterials: "",
          nextStep: "DEMO_MOCK 改派前完成到场记录。",
        },
      },
    );
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendance = (await attendanceResponse.json()) as {
      attendanceId: string;
    };

    const oldPage = await adminOldContext.newPage();
    const otherPage = await adminOtherContext.newPage();
    for (const page of [oldPage, otherPage]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
      await page.goto("/admin/sales", { waitUntil: "networkidle" });
    }
    const cardFor = (page: Page) =>
      page.locator(
        `[data-sales-reassignment-card="${fixture.handoffId}"]`,
      );
    const oldCard = cardFor(oldPage);
    const otherCard = cardFor(otherPage);
    await expect(oldCard).toBeVisible();
    await expect(otherCard).toBeVisible();
    await expect(
      oldPage
        .locator(`#sales-handoff-${fixture.handoffId}`)
        .getByText("已到场", { exact: true }),
    ).toBeVisible();
    await expect(
      oldCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      salesAUserId,
    );
    const initialVersion = await oldCard.getAttribute(
      "data-sales-reassignment-assignment-version",
    );
    expect(initialVersion).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    if (!initialVersion) {
      throw new Error("expected initial assignment version");
    }
    await expect(otherCard).toHaveAttribute(
      "data-sales-reassignment-assignment-version",
      initialVersion,
    );

    const reassignPath =
      `/api/admin/sales/${fixture.handoffId}/reassignments`;
    const reassignViaPage = async (
      page: Page,
      targetUserId: string,
      reason: string,
    ) => {
      const card = cardFor(page);
      const form = card.locator(
        `[data-sales-reassignment-form="${fixture.handoffId}"]`,
      );
      await form
        .locator('select[name="salesUserId"]')
        .selectOption(targetUserId);
      await form.locator('textarea[name="reason"]').fill(reason);
      const requestPromise = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname === reassignPath,
      );
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === reassignPath,
      );
      await form
        .locator(
          `[data-sales-reassignment-submit="${fixture.handoffId}"]`,
        )
        .click();
      const request = await requestPromise;
      const response = await responsePromise;
      const body = (await response.json()) as Record<string, unknown>;
      return {
        status: response.status(),
        body,
        requestId: request.headers()["x-request-id"] ?? "",
        requestBody:
          request.postDataJSON() as Record<string, unknown>,
      };
    };

    const firstReassign = await reassignViaPage(
      otherPage,
      salesBUserId,
      "DEMO_MOCK 另一页面完成甲到乙",
    );
    expect(firstReassign.status).toBe(201);
    expect(firstReassign.requestBody).toMatchObject({
      expectedAssigneeId: salesAUserId,
      expectedAssignmentVersion: initialVersion,
      salesUserId: salesBUserId,
    });
    const versionAfterB = firstReassign.body.assignmentVersion;
    expect(typeof versionAfterB).toBe("string");
    expect(versionAfterB).not.toBe(initialVersion);
    await expect(
      otherCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      salesBUserId,
    );
    await expect(otherCard).toHaveAttribute(
      "data-sales-reassignment-assignment-version",
      String(versionAfterB),
    );

    const salesBContext = await createContext();
    await signIn(
      salesBContext,
      `reassign_version_sales_b_${suffix}`,
      salesPassword,
    );
    const salesBPage = await salesBContext.newPage();
    salesBPage.setDefaultTimeout(30_000);
    salesBPage.setDefaultNavigationTimeout(30_000);
    await salesBPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const salesBHandoff = salesBPage.locator(
      `#sales-handoff-${fixture.handoffId}`,
    );
    await expect(salesBHandoff).toBeVisible();
    await expect(
      salesBHandoff.getByText("已到场", { exact: true }),
    ).toBeVisible();
    await expect(
      salesBPage.locator('[id^="sales-handoff-"]'),
    ).toHaveCount(1);
    const customerPage = await customerContext.newPage();
    customerPage.setDefaultTimeout(30_000);
    customerPage.setDefaultNavigationTimeout(30_000);
    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-attendance`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage
        .locator("#survey-attendance")
        .getByText("已到场", { exact: true }),
    ).toBeVisible();
    const formerSalesPage = await salesAContext.newPage();
    await formerSalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(
      formerSalesPage.locator(`#sales-handoff-${fixture.handoffId}`),
    ).toHaveCount(0);

    const secondReassign = await reassignViaPage(
      otherPage,
      salesAUserId,
      "DEMO_MOCK 另一页面完成乙回甲",
    );
    expect(secondReassign.status).toBe(201);
    expect(secondReassign.requestBody).toMatchObject({
      expectedAssigneeId: salesBUserId,
      expectedAssignmentVersion: versionAfterB,
      salesUserId: salesAUserId,
    });
    const versionAfterReturn = secondReassign.body.assignmentVersion;
    expect(typeof versionAfterReturn).toBe("string");
    expect(versionAfterReturn).not.toBe(versionAfterB);
    await expect(
      otherCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      salesAUserId,
    );
    await expect(otherCard).toHaveAttribute(
      "data-sales-reassignment-assignment-version",
      String(versionAfterReturn),
    );

    const replayResponse = await adminOtherContext.request.post(
      reassignPath,
      {
        headers: { "X-Request-Id": firstReassign.requestId },
        data: firstReassign.requestBody,
      },
    );
    expect(
      replayResponse.status(),
      await replayResponse.text(),
    ).toBe(200);
    await expect(replayResponse.json()).resolves.toMatchObject({
      assignedUserId: salesBUserId,
      assignmentVersion: versionAfterB,
      replayed: true,
    });
    expect(
      (
        await ownerPrisma.salesHandoff.findUniqueOrThrow({
          where: { id: fixture.handoffId },
          select: { assignedToId: true },
        })
      ).assignedToId,
    ).toBe(salesAUserId);
    expect(
      countAssignmentAudits(
        ownerDatabaseUrl,
        fixture.projectId,
        fixture.handoffId,
      ),
    ).toBe(3);

    const beforeStaleHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { assignedToId: true, updatedAt: true },
      });
    const staleAttempt = await reassignViaPage(
      oldPage,
      salesCUserId,
      "DEMO_MOCK 旧页面使用过期分配版本",
    );
    expect(staleAttempt.status).toBe(409);
    expect(staleAttempt.requestBody).toMatchObject({
      expectedAssigneeId: salesAUserId,
      expectedAssignmentVersion: initialVersion,
      salesUserId: salesCUserId,
    });
    expect(staleAttempt.body).toMatchObject({
      error: {
        code: "SALES_HANDOFF_REASSIGN_VERSION_STALE",
      },
    });
    const refreshButton = oldPage.locator(
      `[data-sales-reassignment-refresh="${fixture.handoffId}"]`,
    );
    await expect(refreshButton).toBeVisible();
    await expect(oldCard).toContainText("刷新页面");
    const afterStaleHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { assignedToId: true, updatedAt: true },
      });
    expect(afterStaleHandoff.assignedToId).toBe(salesAUserId);
    expect(afterStaleHandoff.updatedAt.toISOString()).toBe(
      beforeStaleHandoff.updatedAt.toISOString(),
    );
    expect(
      countAssignmentAudits(
        ownerDatabaseUrl,
        fixture.projectId,
        fixture.handoffId,
      ),
    ).toBe(3);
    await oldCard.screenshot({
      path: path.join(
        screenshotRoot,
        "sales-reassignment-version-stale-390.png",
      ),
    });

    await refreshButton.click();
    await expect(oldCard).toHaveAttribute(
      "data-sales-reassignment-assignment-version",
      String(versionAfterReturn),
    );
    const refreshedReassign = await reassignViaPage(
      oldPage,
      salesCUserId,
      "DEMO_MOCK 刷新后使用最新分配版本改派",
    );
    expect(refreshedReassign.status).toBe(201);
    expect(refreshedReassign.requestBody).toMatchObject({
      expectedAssigneeId: salesAUserId,
      expectedAssignmentVersion: versionAfterReturn,
      salesUserId: salesCUserId,
    });
    const finalHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { assignedToId: true },
      });
    expect(finalHandoff.assignedToId).toBe(salesCUserId);
    const finalAuditCount = countAssignmentAudits(
      ownerDatabaseUrl,
      fixture.projectId,
      fixture.handoffId,
    );
    expect(finalAuditCount).toBe(4);

    console.log(
      JSON.stringify({
        event: "SALES_HANDOFF_REASSIGNMENT_VERSION_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        appointmentId,
        attendanceId: attendance.attendanceId,
        customerUserId,
        salesAUserId,
        salesBUserId,
        salesCUserId,
        initialVersion,
        versionAfterB,
        versionAfterReturn,
        sequence: "A->B->A",
        staleAttemptStatus: staleAttempt.status,
        staleAuditCount: 3,
        refreshedAttemptStatus: refreshedReassign.status,
        finalAssignedUserId: finalHandoff.assignedToId,
        finalAuditCount,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});
