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

async function submitGuidedChoice(
  page: Page,
  questionId: string,
  choiceName: string,
) {
  const card = page.locator(`[data-guided-question="${questionId}"]`);
  await expect(card).toBeVisible();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/messages"),
  );
  await card.getByRole("radio", { name: choiceName, exact: true }).check();
  await card.getByRole("button", { name: "提交选择", exact: true }).click();
  const response = await responsePromise;
  expect(response.status(), await response.text()).toBe(201);
}

interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

async function measureLayout(page: Page) {
  return page.evaluate(() => {
    const rect = (element: Element | null): Box | null => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        top: box.top,
        left: box.left,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    };
    const transcript = document.querySelector("[data-advisor-transcript]");
    const section = transcript ? transcript.closest("section") : null;
    const aside = document.querySelector("aside");
    const question = document.querySelector("[data-guided-question]");
    const textarea = document.querySelector('textarea[aria-label="补充楼栋情况"]');
    const inputRow = textarea ? textarea.parentElement : null;
    const main = document.querySelector("main");
    const mainStyle = main ? window.getComputedStyle(main) : null;
    return {
      innerWidth: window.innerWidth,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      mainPaddingLeft: mainStyle ? Number.parseFloat(mainStyle.paddingLeft) : 0,
      section: rect(section),
      aside: rect(aside),
      question: rect(question),
      textarea: rect(textarea),
      inputRow: rect(inputRow),
    };
  });
}

type LayoutMetrics = Awaited<ReturnType<typeof measureLayout>>;

function expectStacked(metrics: LayoutMetrics, expectedMargin: number) {
  expect(metrics.overflow).toBeLessThanOrEqual(0);
  expect(metrics.mainPaddingLeft).toBe(expectedMargin);
  expect(metrics.section).not.toBeNull();
  expect(metrics.aside).not.toBeNull();
  // 窄窗单列：需求摘要排在聊天区下方。
  expect(metrics.aside!.top).toBeGreaterThanOrEqual(
    metrics.section!.bottom - 1,
  );
  // 聊天区占满可用宽度（仅留小边距）。
  expect(metrics.section!.width).toBeGreaterThanOrEqual(
    metrics.innerWidth - expectedMargin * 2 - 2,
  );
  // 选项卡占满聊天区宽度。
  expect(metrics.question!.width).toBeGreaterThanOrEqual(
    metrics.section!.width - 50,
  );
  // 输入行占满聊天区宽度，输入框占输入行大部分（左侧留「＋」按钮）。
  expect(metrics.inputRow!.width).toBeGreaterThanOrEqual(
    metrics.section!.width - 50,
  );
  expect(metrics.textarea!.width).toBeGreaterThan(
    metrics.inputRow!.width * 0.6,
  );
}

test("guided advisor layout follows the window width without losing the conversation draft", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/guided-advisor-responsive-layout-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `guided_layout_${suffix}`;
  const projectName = `DEMO_MOCK 引导响应式布局 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 引导响应式布局客户",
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

    const projectResponse = await context.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 引导响应式地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;
    const conversationResponse = await context.request.post(
      `/api/projects/${projectId}/advisor/conversations`,
      { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
    );
    expect(conversationResponse.status()).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as { conversation: { id: string } }
    ).conversation.id;

    await page.goto(
      `/projects/${projectId}/advisor/${conversationId}?guided=1`,
      { waitUntil: "networkidle" },
    );
    await expect(page.locator('[data-guided-question="buildingUse"]')).toBeVisible();

    // 沿用气泡样式与「＋」上传入口
    await submitGuidedChoice(page, "buildingUse", "住宅");
    await expect(page.locator("[data-advisor-message-bubble]").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "上传资料" })).toBeVisible();
    await expect(page.locator('[data-guided-question="floorCount"]')).toBeVisible();

    // 未发送文字：调整窗口大小后必须保留
    const unsentText = "还没发送的补充：预算 35–36 万。";
    await page.getByLabel("补充楼栋情况").fill(unsentText);

    // 390px：窄窗单列，满宽小边距
    const at390 = await measureLayout(page);
    expectStacked(at390, 16);
    await page.screenshot({
      path: path.join(screenshotRoot, "guided-layout-390.png"),
      fullPage: true,
    });

    // 平板宽度 768px：仍然单列，占满可用宽度
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(400);
    const at768 = await measureLayout(page);
    expectStacked(at768, 24);
    await page.screenshot({
      path: path.join(screenshotRoot, "guided-layout-768.png"),
      fullPage: true,
    });
    await expect(page.getByLabel("补充楼栋情况")).toHaveValue(unsentText);

    // 1440px 桌面：左侧对话、右侧需求摘要
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(400);
    const at1440 = await measureLayout(page);
    expect(at1440.overflow).toBeLessThanOrEqual(0);
    expect(at1440.section).not.toBeNull();
    expect(at1440.aside).not.toBeNull();
    expect(at1440.aside!.left).toBeGreaterThanOrEqual(at1440.section!.right + 8);
    expect(Math.abs(at1440.aside!.top - at1440.section!.top)).toBeLessThanOrEqual(2);
    expect(at1440.section!.width).toBeGreaterThan(600);
    expect(at1440.aside!.width).toBeGreaterThan(360);
    await page.screenshot({
      path: path.join(screenshotRoot, "guided-layout-1440.png"),
      fullPage: true,
    });
    await expect(page.getByLabel("补充楼栋情况")).toHaveValue(unsentText);

    // 拖回窄窗：回到单列，未发送文字仍在
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const back390 = await measureLayout(page);
    expectStacked(back390, 16);
    await expect(page.getByLabel("补充楼栋情况")).toHaveValue(unsentText);
    await expect(
      page.locator('[data-advisor-message-role="USER"]').last(),
    ).toContainText("住宅");
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
