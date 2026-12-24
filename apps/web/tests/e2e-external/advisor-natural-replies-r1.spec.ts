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

interface AdvisorTurnResponse {
  assistantMessage: { content: string };
  requirement: {
    fields: Record<string, unknown>;
    missingFields: string[];
  };
}

async function sendAdvisorText(
  page: Page,
  content: string,
): Promise<AdvisorTurnResponse> {
  const messagePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/messages"),
  );
  await page.getByLabel("补充楼栋情况").fill(content);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const response = await messagePromise;
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as AdvisorTurnResponse;
}

async function submitGuidedChoice(
  page: Page,
  questionId: string,
  choiceName: string,
): Promise<AdvisorTurnResponse> {
  const card = page.locator(`[data-guided-question="${questionId}"]`);
  await expect(card).toBeVisible();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/messages"),
  );
  await card.getByRole("radio", { name: choiceName, exact: true }).check();
  await card
    .getByRole("button", { name: "提交选择", exact: true })
    .click();
  const response = await responsePromise;
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as AdvisorTurnResponse;
}

test("advisor natural replies: opening, guided choices, free-input follow-up and review summary", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/advisor-natural-replies-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `natural_replies_${suffix}`;
  const freeProjectName = `DEMO_MOCK 自然回复自由输入 ${suffix.toUpperCase()}`;
  const guidedBuildingName = `DEMO_MOCK 自然回复引导 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 自然回复验收客户",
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

    // 1) 非引导会话：新会话开场 + 自由输入
    const projectResponse = await context.request.post("/api/projects", {
      data: {
        name: freeProjectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 自然回复合成地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;

    await page.goto(`/projects/${projectId}/advisor`, {
      waitUntil: "networkidle",
    });
    await page.getByRole("button", { name: "开始需求对话" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/?]+$`),
    );

    const welcomeBubble = page
      .locator('[data-advisor-message-role="ASSISTANT"]')
      .first();
    await expect(welcomeBubble).toContainText(
      "你好，我来帮你把电梯需求理一理。我们先了解一下这栋楼。",
    );
    await expect(welcomeBubble).toContainText(
      "这栋建筑主要用于住宅、办公、商业还是其他用途？",
    );
    const welcomeText = await welcomeBubble
      .locator("[data-advisor-message-bubble]")
      .innerText();
    expect((welcomeText.match(/？/g) ?? []).length).toBe(1);
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-01-opening-390.png"),
      fullPage: true,
    });

    // 自由输入：只追问缺失字段，不重复已记录的预算
    const firstTurn = await sendAdvisorText(
      page,
      "住宅旧楼加装，预算 35–36 万。",
    );
    expect(firstTurn.requirement.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(firstTurn.assistantMessage.content).toContain(
      "我记下了这些信息：用途为住宅、预算 35–36 万元。",
    );
    expect(firstTurn.assistantMessage.content).toContain(
      "建筑大约有多少层？",
    );
    expect(firstTurn.assistantMessage.content).not.toContain("总预算范围");
    expect(
      (firstTurn.assistantMessage.content.match(/？/g) ?? []).length,
    ).toBe(1);
    await expect(
      page.locator('[data-advisor-message-role="ASSISTANT"]').last(),
    ).toContainText("建筑大约有多少层？");
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-02-free-followup-390.png"),
      fullPage: true,
    });

    // 资料齐备：给出核对摘要
    const secondTurn = await sendAdvisorText(
      page,
      "建筑 8 层，实际停 7 站，层高 3 米，外装不允许。",
    );
    expect(secondTurn.requirement.missingFields).toEqual([]);
    expect(secondTurn.assistantMessage.content).toContain(
      "我整理好了目前的需求：",
    );
    for (const fact of [
      "用途为住宅",
      "建筑共 8 层",
      "预计停 7 站",
      "层高约 3 米",
      "预算 35–36 万元",
      "不允许外装",
    ]) {
      expect(secondTurn.assistantMessage.content).toContain(fact);
    }
    expect(secondTurn.assistantMessage.content).toContain(
      "你可以先核对，确认后就能查看初步方案。",
    );
    expect(secondTurn.assistantMessage.content).toContain("现场勘察");
    expect(secondTurn.assistantMessage.content).not.toContain("？");
    await expect(
      page.locator('[data-advisor-message-role="ASSISTANT"]').last(),
    ).toContainText("我整理好了目前的需求：");
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-03-review-summary-390.png"),
      fullPage: true,
    });

    // 2) 引导卡片会话：点选楼层与预算后的回复 + 齐备后的核对摘要
    await page.goto("/projects/new?guided=1", { waitUntil: "networkidle" });
    await page.getByLabel("楼栋名称").fill(guidedBuildingName);
    await page
      .getByRole("button", { name: "列表里找不到？手动填写" })
      .click();
    await page
      .getByLabel("手动填写完整地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 自然回复引导地址");
    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    await expect(page).toHaveURL(/\/projects\/[^/]+\/advisor\?guided=1$/);
    const guidedProjectId =
      new URL(page.url()).pathname.split("/")[2] ?? "";
    await page.getByRole("button", { name: "开始需求对话" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${guidedProjectId}/advisor/[^/?]+\\?guided=1$`),
    );

    const useTurn = await submitGuidedChoice(page, "buildingUse", "住宅");
    expect(useTurn.assistantMessage.content).toBe(
      "明白，这栋楼主要用作住宅。",
    );

    const floorTurn = await submitGuidedChoice(page, "floorCount", "8 层");
    expect(floorTurn.assistantMessage.content).toBe("楼栋层数记为 8 层。");
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-04-guided-floor-390.png"),
      fullPage: true,
    });

    const heightTurn = await submitGuidedChoice(
      page,
      "buildingHeightOrFloorHeight",
      "约 3 米",
    );
    expect(heightTurn.assistantMessage.content).toBe(
      "层高先按约 3 米记录。",
    );

    const budgetTurn = await submitGuidedChoice(
      page,
      "budgetMax",
      "上限 36 万元",
    );
    expect(budgetTurn.requirement.missingFields).toEqual([
      "externalInstallationAllowed",
    ]);
    expect(budgetTurn.assistantMessage.content).toBe(
      "我会按预算上限 36 万元来做初步比较。",
    );
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-05-guided-budget-390.png"),
      fullPage: true,
    });

    const externalTurn = await submitGuidedChoice(
      page,
      "externalInstallationAllowed",
      "不允许外装",
    );
    expect(externalTurn.requirement.missingFields).toEqual([]);
    expect(externalTurn.assistantMessage.content).toContain(
      "我整理好了目前的需求：",
    );
    for (const fact of [
      "用途为住宅",
      "建筑共 8 层",
      "层高约 3 米",
      "预算上限 36 万元",
      "不允许外装",
    ]) {
      expect(externalTurn.assistantMessage.content).toContain(fact);
    }
    expect(externalTurn.assistantMessage.content).toContain(
      "你可以先核对，确认后就能查看初步方案。",
    );
    expect(externalTurn.assistantMessage.content).not.toContain("？");
    await expect(
      page.locator('[data-advisor-message-role="ASSISTANT"]').last(),
    ).toContainText("我整理好了目前的需求：");
    await expect(page.locator('[data-guided-question="stopCount"]')).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "natural-06-guided-review-summary-390.png"),
      fullPage: true,
    });
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
