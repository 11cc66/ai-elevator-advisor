import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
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

async function fillLogin(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", {
    name: "登录",
    exact: true,
  }).click();
}

async function createEmptyCustomer(
  prisma: PrismaClient,
  input: {
    password: string;
    username: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "DEMO_MOCK 广州首次使用客户",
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
      userId,
      password: await hashPassword(input.password),
    },
  });
  const customerAccountRole = await prisma.role.findUniqueOrThrow({
    where: { code: "CUSTOMER_ACCOUNT" },
    select: { id: true },
  });
  await prisma.userRole.create({
    data: {
      userId,
      roleId: customerAccountRole.id,
      scope: "GLOBAL",
    },
  });
  return userId;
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

interface ExactHandoffBinding {
  handoffId: string;
  requirementId: string;
  selectionRunId: string;
}

async function expectExactHandoffBinding(
  prisma: PrismaClient,
  input: {
    projectId: string;
    customerUserId: string;
    expected?: ExactHandoffBinding;
  },
): Promise<ExactHandoffBinding> {
  const requirements = await prisma.buildingRequirement.findMany({
    where: { projectId: input.projectId },
    orderBy: [{ version: "desc" }, { id: "desc" }],
    select: {
      id: true,
      version: true,
      status: true,
    },
  });
  const requirement = requirements[0];
  expect(requirement).toBeDefined();
  expect(requirement?.status).toBe("CUSTOMER_CONFIRMED");

  const selectionRuns = await prisma.selectionRun.findMany({
    where: { projectId: input.projectId },
    select: {
      id: true,
      requirementId: true,
      status: true,
    },
  });
  expect(selectionRuns).toHaveLength(1);
  const selectionRun = selectionRuns[0];
  expect(selectionRun?.status).toBe("COMPLETED");
  expect(selectionRun?.requirementId).toBe(requirement?.id);

  const handoffs = await prisma.salesHandoff.findMany({
    where: { projectId: input.projectId },
    select: {
      id: true,
      createdById: true,
      projectId: true,
      boundRequirementId: true,
      boundSelectionRunId: true,
      selectionRunRequirementId: true,
    },
  });
  expect(handoffs).toHaveLength(1);
  const handoff = handoffs[0];
  expect(handoff?.createdById).toBe(input.customerUserId);
  expect(handoff?.projectId).toBe(input.projectId);
  expect(handoff?.boundRequirementId).toBe(requirement?.id);
  expect(handoff?.boundSelectionRunId).toBe(selectionRun?.id);
  expect(handoff?.selectionRunRequirementId).toBe(requirement?.id);

  const binding = {
    handoffId: handoff?.id ?? "",
    requirementId: requirement?.id ?? "",
    selectionRunId: selectionRun?.id ?? "",
  };
  if (input.expected) {
    expect(binding).toEqual(input.expected);
  }
  return binding;
}

test("new Guangzhou customer can complete first use on mobile", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(40_000);

  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `demo_gz_first_${suffix}`;
  const otherCustomerUsername = `demo_gz_other_${suffix}`;
  const projectName = `DEMO_MOCK 广州旧楼加装首次使用 ${suffix.toUpperCase()}`;
  const projectAddress =
    "中国广东省广州市越秀区 DEMO_MOCK 首次使用合成地址";
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-first-use-guangzhou",
  );

  await verifyIsolatedTarget(ownerDatabaseUrl);
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: ownerDatabaseUrl,
      },
    },
  });

  try {
    const customerUserId = await createEmptyCustomer(prisma, {
      password: customerPassword,
      username: customerUsername,
    });
    const otherCustomerUserId = await createEmptyCustomer(prisma, {
      password: customerPassword,
      username: otherCustomerUsername,
    });
    expect(
      await prisma.customer.findUnique({
        where: { userId: customerUserId },
        select: { id: true },
      }),
    ).toBeNull();
    expect(
      await prisma.project.count({
        where: { createdById: customerUserId },
      }),
    ).toBe(0);
    expect(
      await prisma.project.count({
        where: { createdById: otherCustomerUserId },
      }),
    ).toBe(0);

    expect(await prisma.productModel.count()).toBeGreaterThan(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/projects$/);
    await expect(
      page.locator('[data-project-list-empty="NO_PROJECTS"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "新建项目" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-empty-project-list.png",
      ),
      fullPage: true,
    });

    await page.getByRole("link", { name: "新建项目" }).click();
    await expect(page).toHaveURL(/\/projects\/new$/);
    await expect(
      page.getByRole("heading", { name: "新建安装需求" }),
    ).toBeVisible();
    await page.getByLabel("项目名称").fill(projectName);
    await page.getByLabel("项目地址").fill(projectAddress);
    await page
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-new-project-form.png",
      ),
      fullPage: true,
    });

    const projectResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page
      .getByRole("button", {
        name: "创建并开始 AI 顾问",
      })
      .click();
    const projectResponse = await projectResponsePromise;
    expect(
      projectResponse.status(),
      await projectResponse.text(),
    ).toBe(201);
    const projectId = (
      (await projectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );
    await expect(
      page.getByRole("heading", { name: projectName }),
    ).toBeVisible();
    await expect(page.getByText("演示顾问").first()).toBeVisible();

    const conversationResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/advisor/conversations`,
        ),
    );
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    const conversationResponse =
      await conversationResponsePromise;
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    const messageResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill(
        "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
      );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const messageResponse = await messageResponsePromise;
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    await expect(
      page.getByText("Mock AI 已更新结构化需求。"),
    ).toBeVisible();
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toHaveValue("8");
    await expect(
      page.locator('input[name="budgetMax"]'),
    ).toHaveValue("500000");

    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements`,
        ),
    );
    await page
      .getByRole("button", { name: "保存修改" })
      .click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);
    await expect(page.getByText("需求修改已保存。")).toBeVisible();

    const confirmResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const confirmResponse = await confirmResponsePromise;
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(200);
    await expect(
      page.getByRole("button", { name: "需求已确认" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "需求确认只表示客户提供了基础信息，不表示工程条件已经专业确认。",
      ),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-confirmed-requirement.png",
      ),
      fullPage: true,
    });

    const selectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const selectionResponse = await selectionResponsePromise;
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );
    await expect(
      page.getByText("初步方案已生成", { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText("演示数据").first()).toBeVisible();
    await expect(
      page.getByText(/不替代现场勘察、结构评估/),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-04-generated-selection.png",
      ),
      fullPage: true,
    });

    await expect(
      page.locator(
        '[data-customer-next-action="customer-submit-handoff"]',
      ),
    ).toBeVisible();
    await page
      .getByRole("link", { name: "填写销售交接" })
      .click();
    await expect(page).toHaveURL(/#sales-handoff$/);
    await page
      .locator('textarea[name="summary"]')
      .fill(
        "DEMO_MOCK 广州旧楼加装客户已保存并确认需求，已查看初步方案。",
      );
    await page
      .locator('textarea[name="budgetConcern"]')
      .fill("DEMO_MOCK 请销售确认设备与安装预算范围。");
    const handoffResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/sales-handoff`,
        ),
    );
    await page
      .getByRole("button", { name: "提交销售交接" })
      .click();
    const handoffResponse = await handoffResponsePromise;
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as {
        handoffId: string;
      }
    ).handoffId;
    await expect(
      page.getByText("销售交接已提交，本条记录不共享差异核对事项。"),
    ).toBeVisible();

    const exactBinding = await expectExactHandoffBinding(prisma, {
      projectId,
      customerUserId,
    });
    expect(exactBinding.handoffId).toBe(handoffId);

    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.locator(
        '[data-customer-next-action="customer-waiting"]',
      ),
    ).toBeVisible();
    await expect(
      page.locator("[data-customer-next-action-label]"),
    ).toHaveText("等待管理员分配销售");
    await expect(
      page.getByText("已记录 3/4 个阶段"),
    ).toBeVisible();
    await expect(
      page.getByText("已提交当前销售交接"),
    ).toBeVisible();
    await expectExactHandoffBinding(prisma, {
      projectId,
      customerUserId,
      expected: exactBinding,
    });

    await page
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    await expect(page).toHaveURL(/\/projects$/);
    await expectExactHandoffBinding(prisma, {
      projectId,
      customerUserId,
      expected: exactBinding,
    });
    const projectCard = page.locator(
      `[data-project-id="${projectId}"]`,
    );
    await expect(projectCard).toBeVisible();
    await expect(projectCard.getByText("演示数据")).toBeVisible();
    await projectCard.click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );
    await expect(
      page.locator(
        '[data-customer-next-action="customer-waiting"]',
      ),
    ).toBeVisible();
    await expectExactHandoffBinding(prisma, {
      projectId,
      customerUserId,
      expected: exactBinding,
    });
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-05-refreshed-project-progress.png",
      ),
      fullPage: true,
    });

    const otherContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width: 390, height: 844 },
    });
    try {
      const otherPage = await otherContext.newPage();
      await otherPage.goto("/login", {
        waitUntil: "networkidle",
      });
      await fillLogin(
        otherPage,
        otherCustomerUsername,
        customerPassword,
      );
      await expect(otherPage).toHaveURL(/\/projects$/);
      await otherPage.goto(`/projects/${projectId}`, {
        waitUntil: "networkidle",
      });
      await expect(otherPage).toHaveURL(/\/admin\/forbidden$/);
      await expect(
        otherPage.getByRole("heading", {
          name: "没有访问权限",
        }),
      ).toBeVisible();
      await expect(
        otherPage.getByText(projectName),
      ).toHaveCount(0);
      const forbiddenApi = await otherContext.request.get(
        `${new URL(otherPage.url()).origin}/api/projects/${projectId}/requirements`,
      );
      expect(
        forbiddenApi.status(),
        await forbiddenApi.text(),
      ).toBe(403);
      await otherPage.screenshot({
        path: path.join(
          screenshotRoot,
          "390-06-cross-customer-denied.png",
        ),
        fullPage: true,
      });
    } finally {
      await otherContext.close();
    }

    console.log(`FIRST_USE_CUSTOMER_USERNAME=${customerUsername}`);
    console.log(`FIRST_USE_PROJECT_ID=${projectId}`);
    console.log(`FIRST_USE_HANDOFF_ID=${handoffId}`);
    console.log(`FIRST_USE_REQUIREMENT_ID=${exactBinding.requirementId}`);
    console.log(
      `FIRST_USE_SELECTION_RUN_ID=${exactBinding.selectionRunId}`,
    );
  } finally {
    await prisma.$disconnect();
  }
});
