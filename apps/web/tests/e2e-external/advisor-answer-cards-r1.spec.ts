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
  await card
    .getByRole("radio", { name: choiceName, exact: true })
    .check();
  await card
    .getByRole("button", { name: "提交选择", exact: true })
    .click();
  const response = await responsePromise;
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as {
    requirement: {
      fields: Record<string, unknown>;
      missingFields: string[];
    };
  };
}

test("guided advisor answer cards: residence, floor options, skip, free input and installation position", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/advisor-answer-cards-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `answer_cards_${suffix}`;
  const buildingName = `DEMO_MOCK 答案卡片验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 答案卡片验收客户",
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
    await page
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects$/);
    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await page.getByLabel("楼栋名称").fill(buildingName);
    await page
      .getByRole("button", { name: "列表里找不到？手动填写" })
      .click();
    await page
      .getByLabel("手动填写完整地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 答案卡片合成地址");
    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    await expect(page).toHaveURL(
      /\/projects\/[^/]+\/advisor\?guided=1$/,
    );
    const projectId =
      new URL(page.url()).pathname.split("/")[2] ?? "";
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/advisor/[^/?]+\\?guided=1$`,
      ),
    );

    // 1) 选住宅 → 提交 → 出现楼层选项
    const useCard = page.locator(
      '[data-guided-question="buildingUse"]',
    );
    await expect(useCard).toBeVisible();
    await expect(
      useCard.getByRole("button", {
        name: "提交选择",
        exact: true,
      }),
    ).toBeDisabled();
    const residence = await submitGuidedChoice(
      page,
      "buildingUse",
      "住宅",
    );
    expect(residence.requirement.fields).toMatchObject({
      buildingUse: "住宅",
    });
    const floorCard = page.locator(
      '[data-guided-question="floorCount"]',
    );
    await expect(floorCard).toBeVisible();
    await expect(
      floorCard.getByRole("radio", { name: "8 层", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("来自你的选择").first()).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-residence-then-floor-options.png",
      ),
      fullPage: true,
    });

    // 2) 跳过必填问题 → 暂缓提示 → 继续补答
    await floorCard
      .getByRole("button", {
        name: "不确定，稍后补充",
        exact: true,
      })
      .click();
    await expect(
      page.locator(
        '[data-guided-question="buildingHeightOrFloorHeight"]',
      ),
    ).toBeVisible();
    await expect(
      page.getByText("暂缓的必填信息仍待补充。"),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "继续补答", exact: true })
      .click();
    await expect(floorCard).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-floor-skip-and-resume.png",
      ),
      fullPage: true,
    });

    // 3) 自己填写：自由输入 8 层、层高 3 米
    await floorCard
      .getByRole("button", { name: "自己填写", exact: true })
      .click();
    const messageInput = page.getByLabel("补充楼栋情况");
    await expect(messageInput).toBeFocused();
    const freeInputPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await messageInput.fill("8层，层高约3米");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const freeInputResponse = await freeInputPromise;
    expect(
      freeInputResponse.status(),
      await freeInputResponse.text(),
    ).toBe(201);
    const freeInputBody = (await freeInputResponse.json()) as {
      requirement: { fields: Record<string, unknown> };
    };
    expect(freeInputBody.requirement.fields).toMatchObject({
      floorCount: 8,
      floorHeight: 3,
    });
    await expect(
      page.locator('[data-guided-question="budgetMax"]'),
    ).toBeVisible();

    // 4) 预算 + 外装 → 停靠站可跳过 → 安装位置意向
    await submitGuidedChoice(page, "budgetMax", "上限 36 万元");
    await submitGuidedChoice(
      page,
      "externalInstallationAllowed",
      "可以考虑外装",
    );
    const stopCard = page.locator(
      '[data-guided-question="stopCount"]',
    );
    await expect(stopCard).toBeVisible();
    await stopCard
      .getByRole("button", {
        name: "暂不确定，先跳过",
        exact: true,
      })
      .click();
    const positionCard = page.locator(
      '[data-guided-question="installationPosition"]',
    );
    await expect(positionCard).toBeVisible();
    await expect(positionCard).toContainText(
      "这里只记录你的意向，位置仍需现场勘察后确认。",
    );
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-installation-position-question.png",
      ),
      fullPage: true,
    });
    const positionResponse = await submitGuidedChoice(
      page,
      "installationPosition",
      "建筑正面（主要入口一侧）",
    );
    expect(positionResponse.requirement.fields).toMatchObject({
      siteConditions: expect.stringContaining(
        "客户安装位置意向：建筑正面（主要入口一侧）",
      ),
    });
    await expect(
      page.getByRole("heading", { name: "第 3 步 · 核对需求" }),
    ).toBeVisible();
    await expect(page.getByText(/可考虑外装/).first()).toBeVisible();
    await expect(
      page.getByText(/客户安装位置意向：建筑正面/).first(),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-04-review-with-position-intent.png",
      ),
      fullPage: true,
    });

    const requirement = await prisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true, missingFields: true },
      },
    );
    expect(requirement.missingFields).toEqual([]);
    expect(requirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 360_000,
      externalInstallationAllowed: true,
    });
    expect(
      (requirement.fields as { siteConditions?: string })
        .siteConditions ?? "",
    ).toContain("客户安装位置意向：建筑正面（主要入口一侧）");
    const provenance = (
      requirement.fields as {
        fieldProvenance?: Record<string, { kind?: string }>;
      }
    ).fieldProvenance;
    expect(provenance?.buildingUse?.kind).toBe("MANUAL_ENTRY");
    console.log(`ANSWER_CARDS_PROJECT_ID=${projectId}`);
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
