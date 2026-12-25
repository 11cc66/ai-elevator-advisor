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

test("customer can sign out and the sales account can still enter the workbench", async ({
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
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/customer-project-sign-out-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `sign_out_${suffix}`;
  const projectName = `DEMO_MOCK 退出登录验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const adminContext = await browser.newContext({ baseURL });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 退出登录验收客户",
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    const page = await customerContext.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(username);
    await page.getByLabel("密码").fill(customerPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/\/projects$/);

    const projectResponse = await customerContext.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 退出登录合成地址",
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
      const body = (await messageResponse.json()) as {
        requirement: { version: number; missingFields: string[] };
      };
      requirementVersion = body.requirement.version;
      if (content.startsWith("层高")) {
        expect(body.requirement.missingFields).toEqual([]);
      }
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
    expect([200, 201], await assignmentResponse.text()).toContain(assignmentResponse.status());

    // 退出前：客户可以访问自己的项目页
    await page.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
    await page.goto("/projects", { waitUntil: "networkidle" });

    // 客户项目页可以退出登录
    const logout = page.getByRole("button", { name: "退出登录", exact: true });
    await expect(logout).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "sign-out-01-customer-projects-390.png"),
      fullPage: true,
    });
    await logout.click();
    await expect(page).toHaveURL(/\/login$/);

    // 退出后访问项目页会要求登录
    await page.goto(`/projects/${projectId}`);
    await expect(page).toHaveURL(/\/login\?next=/);

    // 用原销售账号登录并进入工作台
    await page.getByLabel("账号").fill(salesUsername);
    await page.getByLabel("密码").fill(salesPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForLoadState("networkidle");
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/admin\/sales$/);
    await expect(
      page.getByRole("heading", { name: "销售跟进工作台" }),
    ).toBeVisible();
    await expect(page.getByText(projectName).first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "sign-out-02-sales-workbench-390.png"),
      fullPage: true,
    });
  } finally {
    await Promise.all([
      customerContext.close().catch(() => undefined),
      adminContext.close().catch(() => undefined),
    ]);
    await prisma.$disconnect();
  }
});
