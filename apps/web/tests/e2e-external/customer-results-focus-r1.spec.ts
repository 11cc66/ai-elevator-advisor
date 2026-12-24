import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

test("customer results focus: primary highlight, expandable details and clear workbench states at 390px and desktop", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/customer-results-focus-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `results_focus_${suffix}`;
  const projectName = `DEMO_MOCK 结果聚焦验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 结果聚焦验收客户",
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(username);
    await page.getByLabel("密码").fill(customerPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/\/projects$/);

    await page.goto("/projects/new", { waitUntil: "networkidle" });
    await page.getByLabel("项目名称").fill(projectName);
    await page
      .getByLabel("项目地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 结果聚焦合成地址");
    await page.getByLabel("安装场景").selectOption("OLD_BUILDING_ADDITION");
    const projectPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page.getByRole("button", { name: "创建并开始 AI 顾问" }).click();
    const projectResponse = await projectPromise;
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );

    // 新建后尚未整理需求：「需求整理」为当前步骤
    await page.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    const currentStep = page.locator('[data-workbench-step-state="CURRENT"]');
    await expect(currentStep).toHaveCount(1);
    await expect(currentStep.first()).toHaveAttribute("aria-current", "step");
    expect(
      await currentStep.first().evaluate((element) => {
        return window.getComputedStyle(element).backgroundColor;
      }),
    ).toBe("rgb(241, 245, 255)");

    await page.goto(`/projects/${projectId}/advisor`, {
      waitUntil: "networkidle",
    });
    const conversationPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/advisor/conversations`),
    );
    await page.getByRole("button", { name: "开始需求对话" }).click();
    const conversationResponse = await conversationPromise;
    expect(conversationResponse.status(), await conversationResponse.text()).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    async function sendAdvisorMessage(content: string) {
      const messagePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/messages"),
      );
      await page.getByPlaceholder(/住宅旧楼加装/).fill(content);
      await page.getByRole("button", { name: "发送", exact: true }).click();
      const response = await messagePromise;
      expect(response.status(), await response.text()).toBe(201);
    }

    await sendAdvisorMessage("住宅旧楼加装，预算 35–36 万。");
    await sendAdvisorMessage("建筑 8 层，实际停 7 站。");
    await sendAdvisorMessage("层高 3 米，外装不允许。");

    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(`/api/projects/${projectId}/requirements`),
    );
    await page.getByRole("button", { name: "保存修改" }).click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);

    const confirmPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements/confirm`),
    );
    await page.getByRole("button", { name: "确认需求" }).click();
    const confirmResponse = await confirmPromise;
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);

    const selectionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/selection-runs`),
    );
    await page.getByRole("button", { name: "生成初步方案" }).click();
    const selectionResponse = await selectionPromise;
    expect(selectionResponse.status(), await selectionResponse.text()).toBe(201);
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

    // 390px：首推醒目、其他型号列表、明细默认收起可展开
    const highlights = page.locator("[data-customer-selection-highlights]");
    await expect(highlights).toBeVisible();
    await expect(highlights.getByText("首推型号", { exact: true })).toBeVisible();
    await expect(
      highlights.getByRole("heading", { name: "其他可比较型号" }),
    ).toBeVisible();
    await expect(highlights.locator("ul li").first()).toBeVisible();
    const details = page.locator("[data-selection-technical-details]");
    await expect(details).toHaveCount(1);
    expect(await details.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
    await expect(page.locator('[data-selection-basis="AVAILABLE"]').first()).toBeHidden();

    const completedSteps = page.locator('[data-workbench-step-state="COMPLETE"]');
    await expect(completedSteps).toHaveCount(3);
    await expect(completedSteps.first()).toContainText("已完成");
    await expect(
      page.locator("[data-customer-workbench-step]").first(),
    ).toContainText("✓");
    expect(
      await completedSteps.first().evaluate((element) => {
        return window.getComputedStyle(element).backgroundColor;
      }),
    ).toBe("rgb(255, 255, 255)");
    await expect(page.getByRole("heading", { name: "已完成", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "待处理", exact: true })).toHaveCount(0);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "results-focus-01-selection-390.png"),
      fullPage: true,
    });

    await details.locator(":scope > summary").click();
    await expect(page.locator('[data-selection-basis="AVAILABLE"]').first()).toBeVisible();
    await expect(details).toContainText("查看全部型号和技术明细");
    await page.screenshot({
      path: path.join(screenshotRoot, "results-focus-02-details-open-390.png"),
      fullPage: true,
    });
    await details.locator(":scope > summary").click();

    // 销售跟进入口：申请顾问联系 → 201 → 查看跟进进度，销售步骤变为「当前」
    const advisorCard = page.getByRole("complementary", { name: "加装顾问" });
    await expect(advisorCard).toBeVisible();
    await expect(
      advisorCard.getByRole("heading", { name: "林嘉 · 加装顾问" }),
    ).toBeVisible();
    const handoffPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await advisorCard.getByRole("button", { name: "申请顾问联系" }).click();
    const handoffResponse = await handoffPromise;
    expect(handoffResponse.status(), await handoffResponse.text()).toBe(201);
    await expect(
      advisorCard.getByRole("link", { name: "查看跟进进度" }),
    ).toBeVisible();
    await expect(page.locator("#customer-sales-progress")).toBeVisible();
    const salesStep = page.locator('[data-workbench-step-state="CURRENT"]');
    await expect(salesStep).toHaveCount(1);
    await expect(salesStep.first()).toHaveAttribute("aria-current", "step");

    // 桌面：同样显示首推与可展开明细
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    const desktopHighlights = page.locator("[data-customer-selection-highlights]");
    await expect(desktopHighlights).toBeVisible();
    await expect(desktopHighlights.getByText("首推型号", { exact: true })).toBeVisible();
    const desktopDetails = page.locator("[data-selection-technical-details]");
    await expect(desktopDetails).toHaveCount(1);
    expect(await desktopDetails.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
    await expect(page.locator('[data-selection-basis="AVAILABLE"]').first()).toBeHidden();
    await page.screenshot({
      path: path.join(screenshotRoot, "results-focus-03-selection-desktop.png"),
      fullPage: true,
    });
    await desktopDetails.locator(":scope > summary").click();
    await expect(page.locator('[data-selection-basis="AVAILABLE"]').first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "results-focus-04-details-open-desktop.png"),
      fullPage: true,
    });
    const desktopCompleted = page.locator('[data-workbench-step-state="COMPLETE"]');
    await expect(desktopCompleted).toHaveCount(3);
    expect(
      await desktopCompleted.first().evaluate((element) => {
        return window.getComputedStyle(element).backgroundColor;
      }),
    ).toBe("rgb(255, 255, 255)");
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
