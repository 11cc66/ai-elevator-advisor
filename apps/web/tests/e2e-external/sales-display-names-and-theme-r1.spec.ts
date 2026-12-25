import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

test("sales sees 林嘉 in the admin bar, a clean customer name and the violet workbench theme", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/sales-display-names-and-theme-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `sales_theme_${suffix}`;
  const customerDisplayName = `销售主题验收客户${suffix.toUpperCase()}`;
  const projectName = `DEMO_MOCK 销售主题验收项目 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const adminContext = await browser.newContext({ baseURL });
  const salesContext = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: `DEMO_MOCK ${customerDisplayName}`,
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    await signIn(customerContext, username, customerPassword);

    const projectResponse = await customerContext.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 销售主题验收地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;

    const conversationResponse = await customerContext.request.post(
      `/api/projects/${projectId}/advisor/conversations`,
      { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
    );
    expect(conversationResponse.status()).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as { conversation: { id: string } }
    ).conversation.id;

    let requirementVersion = 0;
    for (const content of [
      "住宅旧楼加装，预算 35–36 万。",
      "建筑 8 层，实际停 7 站。",
      "层高 3 米，外装不允许。",
    ]) {
      const messageResponse = await customerContext.request.post(
        `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
        { data: { content } },
      );
      expect(messageResponse.status(), await messageResponse.text()).toBe(201);
      requirementVersion = (
        (await messageResponse.json()) as {
          requirement: { version: number };
        }
      ).requirement.version;
    }
    const confirmResponse = await customerContext.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirementVersion } },
    );
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
    requirementVersion = (
      (await confirmResponse.json()) as { requirement: { version: number } }
    ).requirement.version;
    const selectionResponse = await customerContext.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion } },
    );
    expect(selectionResponse.status(), await selectionResponse.text()).toBe(201);
    const handoffResponse = await customerContext.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 客户已确认需求并查看初步方案，申请顾问联系。",
          reviewShareMode: "NOT_SHARED",
        },
      },
    );
    expect(handoffResponse.status(), await handoffResponse.text()).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    const salesUser = await prisma.user.findUniqueOrThrow({
      where: { username: salesUsername },
      select: { id: true },
    });
    await signIn(adminContext, adminUsername, adminPassword);
    const qualificationResponse = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId: salesUser.id } },
    );
    expect([200, 201], await qualificationResponse.text()).toContain(
      qualificationResponse.status(),
    );
    const assignmentResponse = await adminContext.request.post(
      "/api/admin/sales/assignments",
      { data: { projectId, handoffId, salesUserId: salesUser.id } },
    );
    expect([200, 201], await assignmentResponse.text()).toContain(
      assignmentResponse.status(),
    );

    // 用现有演示销售账号登录
    const page = await salesContext.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(salesUsername);
    await page.getByLabel("密码").fill(salesPassword);
    const signInPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/api/auth/sign-in/username"),
    );
    await page.getByRole("button", { name: "登录", exact: true }).click();
    expect((await signInPromise).status()).toBe(200);
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    await page.goto("/admin/sales", { waitUntil: "networkidle" });

    // 右上角显示「林嘉」而不是 DEMO_MOCK Preview Sales
    const headerNav = page.locator("header nav");
    await expect(headerNav.getByText("林嘉", { exact: true })).toBeVisible();
    await expect(headerNav).not.toContainText("DEMO_MOCK Preview Sales");
    await page.screenshot({
      path: path.join(screenshotRoot, "sales-theme-01-admin-sales-1440.png"),
      fullPage: true,
    });

    // 项目页：客户名称去掉 DEMO_MOCK 夹具前缀
    await page.goto(`/admin/projects/${projectId}`, { waitUntil: "networkidle" });
    const customerValue = page.locator('dt:has-text("客户") + dd').first();
    await expect(customerValue).toHaveText(customerDisplayName);
    const contactValue = page.locator('dt:has-text("联系人") + dd').first();
    await expect(contactValue).toHaveText(customerDisplayName);
    const bodyText = await page.locator("main").innerText();
    expect(bodyText).not.toContain("DEMO_MOCK " + customerDisplayName);
    expect(bodyText).not.toContain("（DEMO 账户）");

    // 进度区使用白灰 + 淡紫（appearance=sales）
    const workbench = page.locator('[data-workbench-appearance="sales"]');
    await expect(workbench).toBeVisible();
    // 已完成步骤：白底 + 淡紫描边
    const completed = workbench.locator('[data-workbench-step-state="COMPLETE"]');
    await expect(completed).toHaveCount(3);
    await expect(completed.first()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    expect(await completed.first().getAttribute("class")).toContain("border-violet-200");
    // 工单已分配，项目详情与工作台显示同一阶段。
    const followUp = workbench.locator('[data-workbench-step-state="CURRENT"]');
    await expect(followUp).toHaveCount(1);
    await expect(followUp).toContainText("销售跟进");
    await expect(followUp).toHaveClass(/bg-violet-50/);
    await expect(workbench.getByText("查看待跟进工单", { exact: true })).toBeVisible();
    await expect(workbench.getByRole("link", { name: "打开销售工作台" })).toHaveAttribute("href", "/admin/sales");
    // 标题与「下一步」区：淡紫
    expect(
      await workbench.getByText("项目进展", { exact: true }).getAttribute("class"),
    ).toContain("text-violet-800");
    const nextActionBox = workbench
      .getByText("下一步", { exact: true })
      .locator("xpath=..");
    expect(await nextActionBox.getAttribute("class")).toContain("bg-violet-50");
    expect(await nextActionBox.getAttribute("class")).toContain("border-violet-200");
    // 进度条：已完成段 violet-700，当前段 violet-300
    const bars = workbench.locator('[aria-hidden="true"] span');
    await expect(bars).toHaveCount(4);
    expect(await bars.nth(0).getAttribute("class")).toContain("bg-violet-700");
    expect(await bars.nth(3).getAttribute("class")).toContain("bg-violet-300");
    // 进度区不再出现旧的青色主题
    expect(await workbench.innerHTML()).not.toContain("cyan");
    await page.screenshot({
      path: path.join(screenshotRoot, "sales-theme-02-project-page-1440.png"),
      fullPage: true,
    });
  } finally {
    await Promise.all([
      customerContext.close().catch(() => undefined),
      adminContext.close().catch(() => undefined),
      salesContext.close().catch(() => undefined),
    ]);
    await prisma.$disconnect();
  }
});
