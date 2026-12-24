import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

async function backgroundColor(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().evaluate((element) => {
    return window.getComputedStyle(element).backgroundColor;
  });
}

test("quiet customer UI: welcome, answer cards and project progress at 390px", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/customer-quiet-ui-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `quiet_ui_${suffix}`;
  const buildingName = `DEMO_MOCK 安静界面验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 安静界面验收客户",
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);

    await page.goto("/login", { waitUntil: "networkidle" });
    await expect(page.locator('[data-customer-shell="true"]')).toBeVisible();
    await page.getByLabel("账号").fill(username);
    await page.getByLabel("密码").fill(customerPassword);
    await page
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects$/);

    // 1) 欢迎页：单一强调色主按钮与稳定背景
    await expect(
      page.getByRole("heading", { name: "欢迎使用电梯选型顾问" }),
    ).toBeVisible();
    const startLink = page.getByRole("link", {
      name: "开始旧楼加装选型",
    });
    await expect(startLink).toBeVisible();
    expect(await backgroundColor(page, "body")).toBe("rgb(246, 247, 248)");
    expect(
      await startLink.evaluate((element) => {
        return window.getComputedStyle(element).backgroundColor;
      }),
    ).toBe("rgb(36, 88, 197)");
    await page.screenshot({
      path: path.join(screenshotRoot, "quiet-01-welcome-390.png"),
      fullPage: true,
    });

    // 2) 新建项目后先看进度页：尚未整理需求时第 1 步为「当前」并带浅强调底色
    await startLink.click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await page.getByLabel("楼栋名称").fill(buildingName);
    await page
      .getByRole("button", { name: "列表里找不到？手动填写" })
      .click();
    await page
      .getByLabel("手动填写完整地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 安静界面合成地址");
    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    await expect(page).toHaveURL(/\/projects\/[^/]+\/advisor\?guided=1$/);
    const projectId = new URL(page.url()).pathname.split("/")[2] ?? "";
    expect(projectId.length).toBeGreaterThan(0);

    await page.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "当前处理路径" }),
    ).toBeVisible();
    const steps = page.locator("[data-workbench-step-state]");
    await expect(steps).toHaveCount(4);
    const currentStep = page.locator(
      '[data-workbench-step-state="CURRENT"]',
    );
    await expect(currentStep).toHaveCount(1);
    expect(
      await currentStep.first().evaluate((element) => {
        return window.getComputedStyle(element).backgroundColor;
      }),
    ).toBe("rgb(241, 245, 255)");
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth - window.innerWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "quiet-02-project-progress-390.png"),
      fullPage: true,
    });

    // 3) 答题卡：用角色标签、底色、对齐区分用户和顾问
    await page.goto(`/projects/${projectId}/advisor?guided=1`, {
      waitUntil: "networkidle",
    });
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/?]+\\?guided=1$`),
    );

    const useCard = page.locator('[data-guided-question="buildingUse"]');
    await expect(useCard).toBeVisible();
    const choicePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await useCard.getByRole("radio", { name: "住宅", exact: true }).check();
    await useCard
      .getByRole("button", { name: "提交选择", exact: true })
      .click();
    const choiceResponse = await choicePromise;
    expect(choiceResponse.status(), await choiceResponse.text()).toBe(201);

    const userMessage = page.locator('[data-advisor-message-role="USER"]').last();
    const advisorMessage = page.locator('[data-advisor-message-role="ASSISTANT"]').last();
    await expect(userMessage.locator("[data-advisor-message-sender]")).toHaveText("你");
    await expect(advisorMessage.locator("[data-advisor-message-sender]")).toHaveText("AI 顾问");
    await expect(advisorMessage.getByText("来自你的选择")).toBeVisible();

    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(userMessage.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(230, 237, 252)");
      await expect(advisorMessage.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(238, 240, 242)");
      const positions = await userMessage.evaluate((element) => {
        const transcript = element.parentElement;
        const advisor = transcript?.querySelectorAll('[data-advisor-message-role="ASSISTANT"]');
        const userRect = element.querySelector("[data-advisor-message-bubble]")!.getBoundingClientRect();
        const lastAdvisor = advisor?.[advisor.length - 1];
        const advisorRect = lastAdvisor?.querySelector("[data-advisor-message-bubble]")?.getBoundingClientRect();
        const advisorLabel = lastAdvisor?.querySelector("[data-advisor-message-sender]")?.getBoundingClientRect();
        return {
          userRight: userRect.right,
          userWidth: userRect.width,
          advisorWidth: advisorRect?.width ?? Infinity,
          advisorLabelGap: (advisorRect?.top ?? 0) - (advisorLabel?.bottom ?? 0),
          transcriptWidth: transcript?.clientWidth ?? 0,
          advisorLeft: advisorRect?.left,
          transcriptLeft: transcript?.getBoundingClientRect().left,
          transcriptRight: transcript ? transcript.getBoundingClientRect().left + transcript.clientWidth : undefined,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(positions.advisorLeft).toBeCloseTo(positions.transcriptLeft ?? -1, 0);
      expect(positions.userRight).toBeCloseTo(positions.transcriptRight ?? -1, 0);
      expect(positions.userWidth).toBeLessThan(positions.transcriptWidth * 0.5);
      expect(positions.advisorLabelGap).toBeGreaterThanOrEqual(3);
      expect(positions.advisorWidth).toBeLessThan(positions.transcriptWidth * 0.65);
      expect(positions.overflow).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(screenshotRoot, "quiet-03-answer-cards-390.png"),
      fullPage: true,
    });

    // 4) 从客户项目页退出。失败时原页面保留，重试成功后受保护页面要求登录。
    await page.goto("/projects");
    const logout = page.getByRole("button", { name: "退出登录", exact: true });
    await expect(logout).toBeVisible();
    const signOutEndpoint = "**/api/auth/sign-out";
    await page.route(signOutEndpoint, (route) => route.fulfill({ status: 503 }));
    await logout.click();
    await expect(page.getByRole("alert").filter({ hasText: "退出失败，请重试。" })).toHaveText("退出失败，请重试。");
    await expect(page).toHaveURL(/\/projects$/);
    await expect(logout).toBeEnabled();
    await page.unroute(signOutEndpoint);
    await logout.click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/projects");
    await expect(page).toHaveURL(/\/login\?next=/);
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
