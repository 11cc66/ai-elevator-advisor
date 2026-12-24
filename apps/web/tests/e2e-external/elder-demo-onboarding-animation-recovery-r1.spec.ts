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

async function login(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page
    .getByRole("button", { name: "登录", exact: true })
    .click();
  await expect(page).toHaveURL(/\/projects$/);
}

async function rootState(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector<HTMLElement>(
      '[data-onboarding-root="true"]',
    );
    if (!element) {
      return null;
    }
    const style = window.getComputedStyle(element);
    return {
      className: element.className,
      opacity: style.opacity,
      pointerEvents: style.pointerEvents,
    };
  });
}

async function createCustomer(
  prisma: PrismaClient,
  input: { username: string; password: string },
): Promise<void> {
  const userId = await createSyntheticUser(prisma, {
    name: "DEMO_MOCK 动画恢复验收客户",
    password: input.password,
    username: input.username,
  });
  await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
}

test("clearing filters on /projects keeps the page visible and clickable", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/onboarding-animation-recovery-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    await createCustomer(prisma, {
      username: `recovery_filter_${suffix}`,
      password: customerPassword,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await login(page, `recovery_filter_${suffix}`, customerPassword);

    await page.goto("/projects?q=NO_SUCH_PROJECT_ONBOARDING", {
      waitUntil: "networkidle",
    });
    await expect(
      page.getByRole("heading", { name: "我的项目" }),
    ).toBeVisible();
    const clearFilterLink = page.getByRole("link", {
      name: "清除筛选",
      exact: true,
    });
    await expect(clearFilterLink).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "01-projects-with-filter-390.png",
      ),
      fullPage: true,
    });

    await clearFilterLink.click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(
      page.getByRole("heading", {
        name: "欢迎使用电梯选型顾问",
      }),
    ).toBeVisible();
    const state = await rootState(page);
    expect(state?.className).not.toContain(
      "onboarding-route-fade-out",
    );
    expect(state?.opacity).toBe("1");
    expect(state?.pointerEvents).not.toBe("none");

    // 页面仍可继续点击（不是透明或 pointer-events:none 的卡死状态）。
    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      page.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "02-after-clear-filter-click-390.png",
      ),
      fullPage: true,
    });
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});

test("an unfinished navigation recovers the page so it stays usable", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/onboarding-animation-recovery-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    await createCustomer(prisma, {
      username: `recovery_stall_${suffix}`,
      password: customerPassword,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await login(page, `recovery_stall_${suffix}`, customerPassword);
    await expect(
      page.getByRole("heading", {
        name: "欢迎使用电梯选型顾问",
      }),
    ).toBeVisible();

    // 让客户端路由的 RSC 请求一直挂起，模拟“导航未完成”。
    await page.route("**/*", async (route) => {
      const request = route.request();
      const isRsc =
        request.headers()["rsc"] === "1" ||
        request.url().includes("_rsc=");
      if (isRsc) {
        await new Promise(() => undefined);
        return;
      }
      await route.continue();
    });

    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(
      page.locator('[data-onboarding-root="true"]'),
    ).toHaveClass(/onboarding-route-fade-out/);
    // 导航挂起：页面先在淡出态，但恢复超时后必须重新可见、可点击。
    await page.waitForTimeout(2_400);
    const recovered = await rootState(page);
    expect(recovered?.className).not.toContain(
      "onboarding-route-fade-out",
    );
    expect(recovered?.opacity).toBe("1");
    expect(recovered?.pointerEvents).not.toBe("none");
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "03-recovered-after-stalled-navigation-390.png",
      ),
      fullPage: true,
    });

    // 页面仍能响应点击：再次点击链接会重新进入淡出过渡。
    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(
      page.locator('[data-onboarding-root="true"]'),
    ).toHaveClass(/onboarding-route-fade-out/);
    await page.waitForTimeout(2_400);
    expect((await rootState(page))?.opacity).toBe("1");

    // 去掉挂起后，导航可以正常继续完成。
    await page.unroute("**/*");
    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      page.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
