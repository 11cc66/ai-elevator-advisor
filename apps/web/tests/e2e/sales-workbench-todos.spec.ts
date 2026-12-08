import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function signIn(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function signOut(request: APIRequestContext): Promise<void> {
  const response = await request.post("/api/auth/sign-out", { data: {} });
  expect(response.status(), await response.text()).toBe(200);
}

async function createReadyHandoffProject(
  page: Page,
  suffix: string,
): Promise<{ projectId: string; handoffId: string }> {
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: `DEMO_MOCK 销售待办 ${suffix}`,
      address: "中国广东省广州市越秀区 DEMO_MOCK 合成项目地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;

  const conversationResponse = await page.request.post(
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

  const messageResponse = await page.request.post(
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
  const requirement = (
    (await messageResponse.json()) as {
      requirement: { version: number; missingFields: string[] };
    }
  ).requirement;
  expect(requirement.missingFields).toHaveLength(0);

  const confirmResponse = await page.request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: requirement.version } },
  );
  expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
  const requirementVersion = (
    (await confirmResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement.version;
  const selectionResponse = await page.request.post(
    `/api/projects/${projectId}/selection-runs`,
    { data: { requirementVersion } },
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

  const handoffResponse = await page.request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 销售待办综合验收。",
        budgetConcern: "DEMO_MOCK 请销售确认预算。",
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

async function assignSales(
  page: Page,
  input: {
    projectId: string;
    handoffId: string;
    salesUserId: string;
  },
): Promise<void> {
  const response = await page.request.post(
    "/api/admin/sales/assignments",
    { data: input },
  );
  expect(response.status(), await response.text()).toBe(201);
}

async function createSyntheticSalesUser(
  ownerPrisma: PrismaClient,
  input: {
    username: string;
    name: string;
    password: string;
  },
): Promise<{ id: string; username: string }> {
  const userId = randomUUID();
  const user = await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@dev.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
    select: { id: true, username: true },
  });
  await ownerPrisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      password: await hashPassword(input.password),
      userId,
    },
  });
  return {
    id: user.id,
    username: user.username ?? input.username,
  };
}

test("sales workbench todos follow priority, permissions and history", async ({
  page,
}) => {
  test.setTimeout(600_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/sales-workbench-todos",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const appointmentFunction =
    "app_list_survey_appointments_v1";
  const offlineAppointmentFunction =
    "app_list_survey_appointments_v1_e2e_offline";
  let appointmentFunctionRenamed = false;

  try {
    const suffix = Date.now().toString(36).toUpperCase();
    const salesUser = await createSyntheticSalesUser(ownerPrisma, {
      username: `todo_sales_a_${suffix.toLowerCase()}`,
      name: `待办销售甲 ${suffix}`,
      password: salesPassword,
    });
    const otherSalesUser = await createSyntheticSalesUser(ownerPrisma, {
      username: `todo_sales_b_${suffix.toLowerCase()}`,
      name: `待办销售乙 ${suffix}`,
      password: salesPassword,
    });

    await signIn(page.request, customerUsername, customerPassword);
    const primary = await createReadyHandoffProject(
      page,
      `${suffix}-PRIMARY`,
    );
    const newHandoff = await createReadyHandoffProject(
      page,
      `${suffix}-NEW`,
    );
    const otherSalesProject = await createReadyHandoffProject(
      page,
      `${suffix}-OTHER`,
    );

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    for (const salesUserId of [salesUser.id, otherSalesUser.id]) {
      const existing = await ownerPrisma.userRole.findFirst({
        where: {
          userId: salesUserId,
          roleId: qualificationRole.id,
          scope: "GLOBAL",
          projectId: null,
        },
        select: { id: true },
      });
      if (!existing) {
        const response = await page.request.post(
          "/api/admin/sales/qualifications",
          { data: { salesUserId } },
        );
        expect(response.status(), await response.text()).toBe(201);
      }
    }

    await assignSales(page, {
      projectId: primary.projectId,
      handoffId: primary.handoffId,
      salesUserId: salesUser.id,
    });
    await assignSales(page, {
      projectId: newHandoff.projectId,
      handoffId: newHandoff.handoffId,
      salesUserId: salesUser.id,
    });
    await assignSales(page, {
      projectId: otherSalesProject.projectId,
      handoffId: otherSalesProject.handoffId,
      salesUserId: otherSalesUser.id,
    });
    const reviewerResponse = await page.request.post(
      `/api/admin/projects/${primary.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: otherSalesUser.id,
        },
      },
    );
    expect(
      reviewerResponse.status(),
      await reviewerResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUser.username, salesPassword);
    const draftResponse = await page.request.post(
      `/api/admin/sales/${primary.handoffId}/quote`,
      {
        data: {
          projectId: primary.projectId,
          handoffId: primary.handoffId,
          scope: "DEMO_MOCK 销售待办报价范围。",
          lines: [
            {
              category: "EQUIPMENT",
              description: "DEMO_MOCK 设备",
              amountYuan: "420000.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 安装",
              amountYuan: "60000.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 土建井道",
              amountYuan: "30000.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 税费",
              amountYuan: "10000.00",
            },
          ],
        },
      },
    );
    expect(draftResponse.status(), await draftResponse.text()).toBe(201);
    const draftVersionId = (
      (await draftResponse.json()) as { versionId: string }
    ).versionId;
    const submitResponse = await page.request.post(
      `/api/admin/sales/${primary.handoffId}/quote/submit`,
      {
        data: {
          projectId: primary.projectId,
          handoffId: primary.handoffId,
          draftVersionId,
        },
      },
    );
    expect(
      submitResponse.status(),
      await submitResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, otherSalesUser.username, salesPassword);
    const reviewResponse = await page.request.post(
      `/api/admin/quote-reviews/${draftVersionId}`,
      {
        data: {
          projectId: primary.projectId,
          versionId: draftVersionId,
          decision: "APPROVED",
        },
      },
    );
    expect(
      reviewResponse.status(),
      await reviewResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, salesUser.username, salesPassword);
    const publishResponse = await page.request.post(
      `/api/admin/sales/${primary.handoffId}/quote/publish`,
      {
        data: {
          projectId: primary.projectId,
          handoffId: primary.handoffId,
          versionId: draftVersionId,
          validUntil: new Date(
            Date.now() + 14 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(
      publishResponse.status(),
      await publishResponse.text(),
    ).toBe(200);
    const publicationId = (
      (await publishResponse.json()) as { publicationId: string }
    ).publicationId;
    const appointmentResponse = await page.request.post(
      `/api/admin/sales/${primary.handoffId}/survey-appointments`,
      {
        data: {
          projectId: primary.projectId,
          handoffId: primary.handoffId,
          proposedAt: new Date(
            Date.now() + 2 * 24 * 60 * 60 * 1000,
          ).toISOString(),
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

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const quoteResponse = await page.request.post(
      `/api/projects/${primary.projectId}/quote-responses`,
      {
        data: {
          projectId: primary.projectId,
          publicationId,
          responseType: "CONTACT_REQUESTED",
        },
      },
    );
    expect(
      quoteResponse.status(),
      await quoteResponse.text(),
    ).toBe(201);
    const rescheduleResponse = await page.request.post(
      `/api/projects/${primary.projectId}/survey-appointments/${appointmentId}/responses`,
      {
        data: {
          projectId: primary.projectId,
          appointmentId,
          action: "RESCHEDULE_REQUEST",
          note: "DEMO_MOCK 客户请求改期。",
        },
      },
    );
    expect(
      rescheduleResponse.status(),
      await rescheduleResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUser.username, salesPassword);
    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${appointmentFunction}(jsonb,bytea,text,text,text) RENAME TO ${offlineAppointmentFunction}`,
    );
    appointmentFunctionRenamed = true;
    await page.goto("/admin/sales");
    await expect(
      page.locator(
        '[data-sales-todo-data-unavailable="APPOINTMENT_RESCHEDULE"]',
      ),
    ).toBeVisible();
    await expect(
      page.locator('[data-sales-workbench-todo="QUOTE_RESPONSE"]'),
    ).toBeVisible();
    await expect(
      page.locator(
        '[data-sales-workbench-todo="NEW_HANDOFF_FOLLOW_UP"]',
      ),
    ).toBeVisible();
    await expect(
      page
        .locator("[data-sales-workbench-todos]")
        .getByText("2 项待处理", { exact: true }),
    ).toBeVisible();
    const unavailablePrimaryCard = page.locator(
      `#sales-handoff-${primary.handoffId}`,
    );
    await expect(
      unavailablePrimaryCard.getByText("预约暂不可用", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      unavailablePrimaryCard.getByText("尚未预约", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      unavailablePrimaryCard.getByRole("button", {
        name: "提出勘察预约",
      }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "01-todo-partial-unavailable.png",
      ),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineAppointmentFunction}(jsonb,bytea,text,text,text) RENAME TO ${appointmentFunction}`,
    );
    appointmentFunctionRenamed = false;
    await page.goto("/admin/sales");
    const todoItems = page.locator("[data-sales-workbench-todo]");
    await expect(todoItems).toHaveCount(2);
    await expect(todoItems.nth(0)).toHaveAttribute(
      "data-sales-workbench-todo",
      "APPOINTMENT_RESCHEDULE",
    );
    await expect(todoItems.nth(1)).toHaveAttribute(
      "data-sales-workbench-todo",
      "NEW_HANDOFF_FOLLOW_UP",
    );
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${primary.handoffId}"]`,
      ),
    ).toHaveCount(1);
    await expect(
      page.getByText(
        `DEMO_MOCK 销售待办 ${suffix}-OTHER`,
        { exact: true },
      ),
    ).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "02-todo-priority.png"),
      fullPage: true,
    });

    const appointmentTodo = page.locator(
      '[data-sales-workbench-todo="APPOINTMENT_RESCHEDULE"]',
    );
    await expect(appointmentTodo.getByRole("link")).toHaveAttribute(
      "href",
      `#sales-appointment-${primary.handoffId}`,
    );
    await appointmentTodo.getByRole("link").click();
    await expect(page).toHaveURL(
      new RegExp(`#sales-appointment-${primary.handoffId}$`),
    );
    const appointmentSection = page.locator(
      `#sales-appointment-${primary.handoffId}`,
    );
    await expect(appointmentSection).toBeVisible();
    const rescheduleProposal = appointmentSection.locator("form").filter({
      has: page.getByRole("button", { name: "提出勘察预约" }),
    });
    await rescheduleProposal
      .locator('input[name="proposedAt"]')
      .fill(
        new Date(Date.now() + 4 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 16),
      );
    const proposalSave = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${primary.handoffId}/survey-appointments`,
        ),
    );
    await rescheduleProposal
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    expect((await proposalSave).status()).toBe(201);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);
    await expect(
      page.locator(
        '[data-sales-workbench-todo="APPOINTMENT_RESCHEDULE"]',
      ),
    ).toHaveCount(0);
    await expect(
      page
        .locator("[data-sales-workbench-todo]")
        .first(),
    ).toHaveAttribute("data-sales-workbench-todo", "QUOTE_RESPONSE");
    await page.screenshot({
      path: path.join(screenshotRoot, "03-after-reschedule.png"),
      fullPage: true,
    });

    const quoteTodo = page.locator(
      '[data-sales-workbench-todo="QUOTE_RESPONSE"]',
    );
    await quoteTodo.getByRole("link").click();
    await expect(page).toHaveURL(/\/quote\?.*quoteResponseId=/);
    const quoteResponseSection = page.locator(
      "#customer-quote-response",
    );
    await expect(quoteResponseSection).toBeVisible();
    await quoteResponseSection
      .locator('input[name="contactStatus"]')
      .fill("DEMO_MOCK 已联系客户");
    await quoteResponseSection
      .locator('input[name="note"]')
      .fill("DEMO_MOCK 已登记报价回应。");
    const quoteHandlingSave = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${primary.handoffId}/notes`,
        ),
    );
    await quoteResponseSection
      .getByRole("button", { name: "登记联系结果" })
      .click();
    expect((await quoteHandlingSave).status()).toBe(201);

    await page.goto("/admin/sales");
    await expect(
      page.locator('[data-sales-workbench-todo="QUOTE_RESPONSE"]'),
    ).toHaveCount(0);
    await expect(todoItems).toHaveCount(1);
    await expect(todoItems.first()).toHaveAttribute(
      "data-sales-workbench-todo",
      "NEW_HANDOFF_FOLLOW_UP",
    );
    await page.screenshot({
      path: path.join(screenshotRoot, "04-after-quote-response.png"),
      fullPage: true,
    });

    await todoItems.first().getByRole("link").click();
    await expect(page).toHaveURL(
      new RegExp(`#sales-handoff-${newHandoff.handoffId}$`),
    );
    const newHandoffSection = page.locator(
      `#sales-handoff-${newHandoff.handoffId}`,
    );
    await newHandoffSection
      .locator('input[name="contactStatus"]')
      .fill("DEMO_MOCK 已首次联系");
    await newHandoffSection
      .locator('input[name="note"]')
      .fill("DEMO_MOCK 客户表示继续推进。");
    await newHandoffSection
      .locator('select[name="status"]')
      .selectOption("CLOSED");
    const closeSave = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${newHandoff.handoffId}/notes`,
        ),
    );
    await newHandoffSection
      .getByRole("button", { name: "记录跟进" })
      .click();
    expect((await closeSave).status()).toBe(201);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);

    await expect(
      page.locator("[data-sales-workbench-todo]"),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-sales-todos-empty="CONFIRMED"]'),
    ).toHaveText("当前没有需要您处理的待办。");
    const historicalCard = page.locator(
      `#sales-handoff-${newHandoff.handoffId}`,
    );
    await expect(historicalCard).toBeVisible();
    await expect(historicalCard).toContainText("跟进已关闭");
    await page.screenshot({
      path: path.join(screenshotRoot, "05-complete-and-history.png"),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${appointmentFunction}(jsonb,bytea,text,text,text) RENAME TO ${offlineAppointmentFunction}`,
    );
    appointmentFunctionRenamed = true;
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);
    await expect(
      page
        .locator("[data-sales-workbench-todos]")
        .getByText("部分数据暂不可用", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("当前无待办", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-sales-todos-empty="PARTIAL"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-sales-todos-empty="CONFIRMED"]'),
    ).toHaveCount(0);
    const zeroTodoCard = page.locator(
      `#sales-handoff-${primary.handoffId}`,
    );
    await expect(
      zeroTodoCard.getByText("预约暂不可用", { exact: true }),
    ).toBeVisible();
    await expect(
      zeroTodoCard.getByText("尚未预约", { exact: true }),
    ).toHaveCount(0);
    await expect(
      zeroTodoCard.getByRole("button", {
        name: "提出勘察预约",
      }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "06-zero-todos-partial.png"),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineAppointmentFunction}(jsonb,bytea,text,text,text) RENAME TO ${appointmentFunction}`,
    );
    appointmentFunctionRenamed = false;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const liveDemo = await createReadyHandoffProject(
      page,
      `${suffix}-LIVE`,
    );
    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    await assignSales(page, {
      projectId: liveDemo.projectId,
      handoffId: liveDemo.handoffId,
      salesUserId: salesUser.id,
    });

    await signOut(page.request);
    await signIn(page.request, salesUser.username, salesPassword);
    await page.goto("/admin/sales");
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);
    await expect(
      page.locator(
        '[data-sales-workbench-todo="NEW_HANDOFF_FOLLOW_UP"]',
      ),
    ).toBeVisible();
    await expect(
      page
        .locator("[data-sales-workbench-todos]")
        .getByText("1 项待处理", { exact: true }),
    ).toBeVisible();
    const liveCard = page.locator(
      `#sales-handoff-${liveDemo.handoffId}`,
    );
    await expect(
      liveCard.getByText("尚未预约", { exact: true }),
    ).toBeVisible();
    await expect(
      liveCard.getByRole("button", {
        name: "提出勘察预约",
      }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "07-live-demo-todo.png"),
      fullPage: true,
    });
  } finally {
    if (appointmentFunctionRenamed) {
      await ownerPrisma.$executeRawUnsafe(
        `ALTER FUNCTION sales_command.${offlineAppointmentFunction}(jsonb,bytea,text,text,text) RENAME TO ${appointmentFunction}`,
      );
    }
    await ownerPrisma.$disconnect();
  }
});
