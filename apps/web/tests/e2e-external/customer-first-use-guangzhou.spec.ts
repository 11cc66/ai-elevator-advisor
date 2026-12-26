import { openCustomerSelectionDetails } from "../support/customer-selection-details";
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

test("new Guangzhou customer can record an en-dash budget range and complete first use on mobile", async ({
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
    "DEMO_MOCK 首次使用合成地址";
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
    await expect(page.getByRole("heading", { name: "欢迎使用电梯选型顾问" })).toBeVisible();
    await expect(
      page.locator('[data-project-list-empty="NO_PROJECTS"]'),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "开始旧楼加装选型" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-empty-project-list.png",
      ),
      fullPage: true,
    });

    await page.getByRole("link", { name: "开始旧楼加装选型" }).click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      page.getByRole("heading", { name: "你想给哪栋楼加装电梯？" }),
    ).toBeVisible();
    await page.getByLabel("楼栋名称").fill(projectName);
    await page.getByRole("button", { name: /选择所在地区/ }).click();
    const regionPicker = page.getByRole("dialog");
    for (const district of ["广东省", "广州市", "越秀区", "北京街道"]) {
      await regionPicker.getByRole("button", { name: district, exact: true }).click();
    }
    await regionPicker.getByRole("button", { name: "确认地区", exact: true }).click();
    await page.getByLabel("详细地址（选填）").fill(projectAddress);
    await expect(page.locator('input[name="address"]')).toHaveValue(
      `广东省 广州市 越秀区 北京街道 ${projectAddress}`,
    );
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
        name: "下一步：告诉顾问楼栋情况",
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
      `/projects/${projectId}/advisor?guided=1`,
    );
    await expect(
      page.getByRole("heading", { name: "一起了解这栋楼" }),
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
      new RegExp(`/projects/${projectId}/advisor/[^/?]+[?]guided=1$`),
    );

    await expect(page.getByLabel("补充楼栋情况")).toBeVisible();
    await expect(page.locator('input[name="floorCount"]')).toBeHidden();

    const messageResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByLabel("补充楼栋情况")
      .fill(
        "住宅旧楼加装，预算 35–36 万。",
      );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const messageResponse = await messageResponsePromise;
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    const firstTurn = (await messageResponse.json()) as {
      requirement: {
        fields: {
          buildingUse?: string;
          budgetMin?: number;
          budgetMax?: number;
        };
        missingFields: string[];
      };
      assistantMessage: { content: string };
    };
    expect(firstTurn.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
    });
    expect(firstTurn.requirement.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(firstTurn.assistantMessage.content).toContain(
      "建筑大约有多少层",
    );
    expect(firstTurn.assistantMessage.content).not.toContain(
      "客户期望的设备与安装总预算范围",
    );
    await page.getByRole("button", { name: "查看或修改详细资料" }).click();
    await expect(
      page.locator('input[name="budgetMin"]'),
    ).toHaveValue("350000");
    await expect(
      page.locator('input[name="budgetMax"]'),
    ).toHaveValue("360000");
    await expect(
      page.getByText(
        "待补充：楼层数量、层高或建筑总高、是否允许外装",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "确认需求" }),
    ).toBeDisabled();
    await expect(
      page.getByText(/建筑大约有多少层/).last(),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-budget-range-missing-info.png",
      ),
      fullPage: true,
    });

    const advisorUrl = page.url();
    await page.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    const incompleteAction = page.locator(
      '[data-customer-next-action="customer-complete-requirement"]',
    );
    await expect(incompleteAction).toBeVisible();
    await expect(
      incompleteAction.locator("[data-customer-next-action-label]"),
    ).toHaveText("补充需求信息");
    await expect(
      incompleteAction.getByRole("link", { name: "补充需求信息" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03a-missing-info-next-step.png",
      ),
      fullPage: true,
    });
    await page.goto(advisorUrl, { waitUntil: "networkidle" });

    const followUpResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByLabel("补充楼栋情况")
      .fill("8层，层高约3米，外装不允许。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const followUpResponse = await followUpResponsePromise;
    expect(
      followUpResponse.status(),
      await followUpResponse.text(),
    ).toBe(201);
    const followUpTurn = (await followUpResponse.json()) as {
      requirement: {
        fields: {
          budgetMin?: number;
          budgetMax?: number;
          floorCount?: number;
          floorHeight?: number;
          externalInstallationAllowed?: boolean;
        };
        missingFields: string[];
      };
      assistantMessage: { content: string };
    };
    expect(followUpTurn.requirement.fields).toMatchObject({
      budgetMin: 350_000,
      budgetMax: 360_000,
      floorCount: 8,
      floorHeight: 3,
      externalInstallationAllowed: false,
    });
    expect(followUpTurn.requirement.missingFields).toEqual([]);
    expect(followUpTurn.assistantMessage.content).toContain(
      "我整理好了目前的需求",
    );
    expect(followUpTurn.assistantMessage.content).not.toContain(
      "客户期望的设备与安装总预算范围",
    );
    await expect(page.getByRole("heading", { name: "第 3 步 · 核对需求" })).toBeVisible();
    await page.getByRole("button", { name: "查看或修改详细资料" }).click();
    await expect(
      page.locator('input[name="budgetMin"]'),
    ).toHaveValue("350000");
    await expect(
      page.locator('input[name="budgetMax"]'),
    ).toHaveValue("360000");
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toHaveValue("8");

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
      page.getByText(
        "当前页面展示的是 DEMO_MOCK 的初步建议，不替代现场勘察、结构评估、正式技术审核或销售报价。",
      ),
    ).toBeVisible();
    await expect(page.getByText("首推型号", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "其他可比较型号" })).toBeVisible();
    await expect(page.locator('[data-selection-basis="AVAILABLE"]').first()).toBeHidden();
    const progress = page.locator("[data-customer-next-action]");
    await expect(progress.locator('[data-workbench-step-state="COMPLETE"]')).toHaveCount(3);
    await expect(progress.locator('[data-workbench-step-state="COMPLETE"]').first())
      .toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(progress.getByRole("heading", { name: "已完成", exact: true })).toHaveCount(0);
    await expect(progress.getByRole("heading", { name: "待处理", exact: true })).toHaveCount(0);
    await openCustomerSelectionDetails(page);
    await expect(
      page.locator('[data-selection-basis="AVAILABLE"]').first(),
    ).toBeVisible();
    const comparableGroup = page.locator(
      '[data-selection-group="comparable"]',
    );
    await expect(comparableGroup).toBeVisible();
    await expect(
      comparableGroup.locator(
        "[data-recommendation-table-scroll] table",
      ),
    ).toBeVisible();
    await expect(
      comparableGroup.locator("[data-selection-candidate]").first(),
    ).toBeVisible();
    const missingMeasurement = comparableGroup
      .locator('[data-site-status="MISSING_MEASUREMENT"]')
      .first();
    await expect(missingMeasurement).toBeVisible();
    await expect(
      missingMeasurement.getByText("可比较，待现场测量"),
    ).toBeVisible();
    await expect(
      page.getByText("尚缺信息：实际停靠站数"),
    ).toBeVisible();
    await comparableGroup
      .locator("[data-recommendation-table-scroll]")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "390-04a-comparable-candidates-table.png",
        ),
      });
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
      page.locator('[data-workbench-step-state="CURRENT"][aria-current="step"]'),
    ).toContainText("销售跟进");
    await expect(
      page.getByText(
        "已提交摘要：DEMO_MOCK 广州旧楼加装客户已保存并确认需求，已查看初步方案。",
      ),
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
