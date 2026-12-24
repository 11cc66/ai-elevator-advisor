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

async function rootAnimation(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector<HTMLElement>(
      '[data-onboarding-root="true"]',
    );
    if (!element) {
      return null;
    }
    const style = window.getComputedStyle(element);
    return {
      animationName: style.animationName,
      animationDuration: style.animationDuration,
      opacity: style.opacity,
      className: element.className,
    };
  });
}

async function settle(page: Page): Promise<void> {
  // 等 200ms 淡入完成，截图为稳定态（不影响断言）。
  await page.waitForTimeout(320);
}

async function createCustomer(
  prisma: PrismaClient,
  input: { username: string; password: string },
): Promise<string> {
  const userId = await createSyntheticUser(prisma, {
    name: "DEMO_MOCK 引导验收客户",
    password: input.password,
    username: input.username,
  });
  await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
  return userId;
}

test("new customer walks welcome to plan with 200ms fades, stable inputs, back and refresh at 390px", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/onboarding-transition-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `onboarding_customer_${suffix}`;
  const buildingName = `DEMO_MOCK 广州旧楼加装引导 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    recordVideo: {
      dir: path.join(screenshotRoot, "video"),
      size: { width: 390, height: 844 },
    },
  });
  try {
    await createCustomer(prisma, {
      username: customerUsername,
      password: customerPassword,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await login(page, customerUsername, customerPassword);

    await expect(
      page.getByRole("heading", { name: "欢迎使用电梯选型顾问" }),
    ).toBeVisible();
    const startLink = page.getByRole("link", {
      name: "开始旧楼加装选型",
    });
    await expect(startLink).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "我的项目" }),
    ).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "01-welcome-390.png"),
      fullPage: true,
    });

    const welcomeAnimation = await rootAnimation(page);
    expect(welcomeAnimation?.animationName).toContain(
      "onboarding-fade-in",
    );
    const durationMs =
      Number.parseFloat(welcomeAnimation?.animationDuration ?? "0") *
      1000;
    expect(durationMs).toBeGreaterThanOrEqual(180);
    expect(durationMs).toBeLessThanOrEqual(240);

    await startLink.click();
    await expect(
      page.locator('[data-onboarding-root="true"]'),
    ).toHaveClass(/onboarding-route-fade-out/);
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      page.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();
    await expect(page.getByText("第 1 步 · 建立项目")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "02-guided-new-project-390.png"),
      fullPage: true,
    });

    const nameInput = page.getByLabel("楼栋名称");
    await nameInput.fill(buildingName);
    await page.getByRole("button", { name: "列表里找不到？手动填写" }).click();
    await page
      .getByLabel("手动填写完整地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 引导合成地址");
    await expect(nameInput).toHaveValue(buildingName);
    await expect(page.getByLabel("安装场景")).toHaveCount(0);

    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    await expect(page).toHaveURL(
      /\/projects\/[^/]+\/advisor\?guided=1$/,
    );
    await expect(
      page.getByRole("heading", { name: "一起了解这栋楼" }),
    ).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "03-guided-advisor-390.png"),
      fullPage: true,
    });
    const projectId =
      new URL(page.url()).pathname.split("/")[2] ?? "";
    expect(projectId.length).toBeGreaterThan(0);

    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/advisor/[^/?]+\\?guided=1$`,
      ),
    );
    await expect(
      page.getByRole("heading", { name: "告诉我楼栋的情况" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "第 2 步 · 和顾问说说楼栋情况",
      }),
    ).toBeVisible();
    const messageInput = page.getByLabel("补充楼栋情况");
    await expect(messageInput).toBeVisible();
    await expect(page.locator('input[name="floorCount"]')).toBeHidden();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "04-guided-chat-390.png"),
      fullPage: true,
    });
    await page.evaluate(() => {
      const element = document.querySelector(
        'textarea[aria-label="补充楼栋情况"]',
      );
      (
        window as unknown as { __onboardingTextarea?: Element | null }
      ).__onboardingTextarea = element;
    });

    const useQuestion = page.locator('[data-guided-question="buildingUse"]');
    await expect(useQuestion.getByRole("button", { name: "提交选择" })).toBeDisabled();
    const choiceResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().endsWith("/messages"),
    );
    await useQuestion.getByRole("radio", { name: "住宅", exact: true }).check();
    await useQuestion.getByRole("button", { name: "提交选择" }).click();
    const choiceResponse = await choiceResponsePromise;
    expect(choiceResponse.status(), await choiceResponse.text()).toBe(201);
    expect((await choiceResponse.json()).requirement.fields.buildingUse).toBe("住宅");
    await expect(page.locator('[data-guided-question="floorCount"]')).toBeVisible();

    const firstMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await messageInput.fill("住宅旧楼加装，预算 35–36 万。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const firstMessageResponse = await firstMessagePromise;
    expect(
      firstMessageResponse.status(),
      await firstMessageResponse.text(),
    ).toBe(201);
    const firstTurn = (await firstMessageResponse.json()) as {
      requirement: { fields: Record<string, unknown> };
      assistantMessage: { content: string };
    };
    expect(firstTurn.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
    });
    expect(firstTurn.assistantMessage.content).not.toContain(
      "客户期望的设备与安装总预算范围",
    );
    await expect(
      page.getByText(/预算 350000–360000 元/),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (
            window as unknown as {
              __onboardingTextarea?: Element | null;
            }
          ).__onboardingTextarea ===
          document.querySelector(
            'textarea[aria-label="补充楼栋情况"]',
          ),
      ),
    ).toBe(true);

    await page
      .getByRole("button", { name: "查看或修改详细资料" })
      .click();
    await expect(
      page.locator('input[name="budgetMin"]'),
    ).toHaveValue("350000");
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "收起详细资料" })
      .click();
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toBeHidden();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "05-guided-summary-390.png"),
      fullPage: true,
    });

    const secondMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await messageInput.fill("8层，层高约3米，外装不允许。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const secondMessageResponse = await secondMessagePromise;
    expect(
      secondMessageResponse.status(),
      await secondMessageResponse.text(),
    ).toBe(201);
    await expect(
      page.getByRole("heading", { name: "第 3 步 · 核对需求" }),
    ).toBeVisible();
    await expect(page.getByText(/建筑 8 层/).first()).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "06-guided-review-390.png"),
      fullPage: true,
    });

    const confirmPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/requirements/confirm`,
          ),
    );
    await page.getByRole("button", { name: "确认需求" }).click();
    expect((await confirmPromise).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "需求已确认" }),
    ).toBeVisible();

    const selectionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/selection-runs`),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    expect((await selectionPromise).status()).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );
    await expect(
      page.getByText("初步方案已生成", { exact: true }).first(),
    ).toBeVisible();
    const selectionAnimation = await rootAnimation(page);
    expect(selectionAnimation?.animationName).toContain(
      "onboarding-fade-in",
    );
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "07-guided-selection-390.png"),
      fullPage: true,
    });

    const requirement = await prisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { status: true, fields: true, missingFields: true },
      },
    );
    expect(requirement.status).toBe("CUSTOMER_CONFIRMED");
    expect(requirement.missingFields).toEqual([]);
    expect(requirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMin: 350_000,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
    });

    await page.goBack({ waitUntil: "networkidle" });
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/advisor/[^/?]+\\?guided=1$`,
      ),
    );
    await expect(
      page.getByRole("heading", { name: "第 3 步 · 核对需求" }),
    ).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "第 3 步 · 核对需求" }),
    ).toBeVisible();
    await expect(page.getByText(/建筑 8 层/).first()).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "08-guided-after-back-refresh-390.png"),
      fullPage: true,
    });
    console.log(`ONBOARDING_PROJECT_ID=${projectId}`);
    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      console.log(`ONBOARDING_VIDEO_PATH=${videoPath}`);
    }
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});

test("guided onboarding keeps desktop layout and respects reduced motion", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/onboarding-transition-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const desktopContext = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 900 },
  });
  const reducedContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  try {
    const desktopUsername = `onboarding_desktop_${suffix}`;
    await createCustomer(prisma, {
      username: desktopUsername,
      password: customerPassword,
    });
    const desktopPage = await desktopContext.newPage();
    await login(desktopPage, desktopUsername, customerPassword);
    await expect(
      desktopPage.getByRole("heading", {
        name: "欢迎使用电梯选型顾问",
      }),
    ).toBeVisible();
    await desktopPage
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(desktopPage).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      desktopPage.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();
    expect(
      await desktopPage.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          window.innerWidth + 1,
      ),
    ).toBe(true);
    await desktopPage.screenshot({
      path: path.join(
        screenshotRoot,
        "09-guided-desktop-1280.png",
      ),
      fullPage: true,
    });
    await desktopContext.close();

    const reducedUsername = `onboarding_reduced_${suffix}`;
    await createCustomer(prisma, {
      username: reducedUsername,
      password: customerPassword,
    });
    const reducedPage = await reducedContext.newPage();
    await login(reducedPage, reducedUsername, customerPassword);
    await expect(
      reducedPage.getByRole("heading", {
        name: "欢迎使用电梯选型顾问",
      }),
    ).toBeVisible();
    const reducedAnimation = await rootAnimation(reducedPage);
    expect(reducedAnimation?.animationName).toBe("none");
    expect(reducedAnimation?.opacity).toBe("1");
    await reducedPage
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(reducedPage).toHaveURL(
      /\/projects\/new\?guided=1$/,
    );
    await expect(
      reducedPage.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();
    const reducedAfter = await rootAnimation(reducedPage);
    expect(reducedAfter?.animationName).toBe("none");
    await reducedPage.screenshot({
      path: path.join(
        screenshotRoot,
        "10-guided-reduced-motion-390.png",
      ),
      fullPage: true,
    });
    await reducedContext.close();
  } finally {
    await desktopContext.close().catch(() => undefined);
    await reducedContext.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
