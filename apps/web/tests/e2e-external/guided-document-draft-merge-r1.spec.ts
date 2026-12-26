import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

function createSignagePhoto(): Buffer {
  const scriptPath = fileURLToPath(
    new URL("../support/create-synthetic-signage-photo.ps1", import.meta.url),
  );
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "elevator-signage-"));
  const outPath = path.join(tempDir, "signage.png");
  try {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-OutPath",
        outPath,
      ],
      { timeout: 60_000 },
    );
    return fs.readFileSync(outPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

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

function fieldArticle(page: Page, label: string) {
  return page.locator("[data-extraction-field-id]").filter({
    has: page.getByRole("heading", { name: label, exact: true }),
  });
}

test("guided document draft merges confirmed fields into the current answers and stays in the guided conversation", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/guided-document-draft-merge-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `guided_merge_${suffix}`;
  const buildingName = `DEMO_MOCK 引导合并草稿 ${suffix.toUpperCase()}`;
  const photoName = `guided-merge-signage-${suffix}.png`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 引导合并草稿客户",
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

    await page.getByRole("link", { name: "开始旧楼加装选型" }).click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await page.getByLabel("楼栋名称").fill(buildingName);
    await page
      .getByRole("button", { name: "列表里找不到？手动填写" })
      .click();
    await page
      .getByLabel("手动填写完整地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 引导合并合成地址");
    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    await expect(page).toHaveURL(/\/projects\/[^/]+\/advisor\?guided=1$/);
    const projectId = new URL(page.url()).pathname.split("/")[2] ?? "";
    await page.getByRole("button", { name: "开始需求对话" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/?]+\\?guided=1$`),
    );
    const conversationId = new URL(page.url()).pathname.split("/")[4] ?? "";

    // 1) 引导问答：点选住宅/楼层/预算/停站，自由输入层高与外装
    await submitGuidedChoice(page, "buildingUse", "住宅");
    await submitGuidedChoice(page, "floorCount", "8 层");
    await page.getByLabel("补充楼栋情况").fill("层高 3 米，外装不允许。");
    const textResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    expect((await textResponsePromise).status()).toBe(201);
    await submitGuidedChoice(page, "budgetMax", "上限 36 万元");
    await submitGuidedChoice(page, "stopCount", "7 站");

    // 2) 「＋」上传合成照片并进入识别结果
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "上传资料" }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: photoName,
      mimeType: "image/png",
      buffer: createSignagePhoto(),
    });
    const photoCard = page
      .locator("[data-advisor-attachment]")
      .filter({ hasText: photoName });
    await expect(photoCard).toHaveAttribute(
      "data-advisor-attachment-status",
      "PENDING_REVIEW",
      { timeout: 120_000 },
    );
    const reviewLink = photoCard.getByRole("link", { name: "查看识别结果" });
    const reviewHref = await reviewLink.getAttribute("href");
    expect(reviewHref).toContain("from=advisor");
    expect(reviewHref).toContain(`advisorConversationId=${conversationId}`);
    expect(reviewHref).toContain("guided=1");
    await reviewLink.click();
    await page.waitForURL(/\/extractions\//);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/files/[^/]+/versions/[^/]+/extractions/[^/?]+\\?from=advisor&advisorConversationId=${conversationId}&guided=1$`),
    );

    // 3) 往返：返回顾问对话 → 同一项目同一会话且保留 ?guided=1
    const returnLink = page.locator("[data-advisor-return]");
    await expect(returnLink).toBeVisible();
    await expect(returnLink).toHaveAttribute(
      "href",
      `/projects/${projectId}/advisor/${conversationId}?guided=1`,
    );
    await returnLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/${conversationId}\\?guided=1$`),
    );
    await expect(page.getByText("下一步：核对已整理的需求")).toBeVisible();

    // 4) 再次进入识别结果：确认普通字段并把层高由 3.0 修正为 3.2
    await photoCard.getByRole("link", { name: "查看识别结果" }).click();
    await page.waitForURL(/\/extractions\//);
    await fieldArticle(page, "建筑用途")
      .getByRole("button", { name: "信息正确，确认" })
      .click();
    await expect(
      fieldArticle(page, "建筑用途"),
    ).toContainText("客户已确认");
    await fieldArticle(page, "楼层数量")
      .getByRole("button", { name: "信息正确，确认" })
      .click();
    await expect(
      fieldArticle(page, "楼层数量"),
    ).toContainText("客户已确认");
    await fieldArticle(page, "层高").getByLabel("修改后的资料").fill("3.2");
    await fieldArticle(page, "层高")
      .getByRole("button", { name: "修改后确认" })
      .click();
    await expect(fieldArticle(page, "层高")).toContainText("客户已确认");

    // 5) 生成需求草稿：合并到当前需求，并回到同一引导会话
    const draftPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements/from-extraction`),
    );
    await page
      .getByRole("button", { name: "用已确认资料生成需求草稿" })
      .click();
    const draftResponse = await draftPromise;
    expect(draftResponse.status(), await draftResponse.text()).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/${conversationId}\\?guided=1$`),
    );

    // 6) 引导核对页显示合并后的需求，无需重填
    await expect(page.getByText("第 3 步 · 核对需求")).toBeVisible();
    await expect(page.locator("[data-guided-question]")).toHaveCount(0);
    const guidedSummary = await page.locator("main").innerText();
    for (const expected of [
      "层高 3.2 米",
      "预算上限 360000 元",
      "不允许外装",
      "实际停 7 站",
      "建筑 8 层",
    ]) {
      expect(guidedSummary).toContain(expected);
    }
    await page.screenshot({
      path: path.join(screenshotRoot, "guided-merge-review-390.png"),
      fullPage: true,
    });

    const requirement = await prisma.buildingRequirement.findFirstOrThrow({
      where: { projectId },
      orderBy: [{ version: "desc" }, { id: "desc" }],
      select: { fields: true, missingFields: true, status: true, conversationId: true },
    });
    expect(requirement.conversationId).toBe(conversationId);
    expect(requirement.missingFields).toEqual([]);
    expect(requirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      stopCount: 7,
      floorHeight: 3.2,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
    });
    const fieldSources = (
      requirement.fields as { fieldSources?: Record<string, string> }
    ).fieldSources;
    expect(fieldSources?.budgetMax ?? "").toContain("manual-entry:");
    expect(fieldSources?.stopCount ?? "").toContain("manual-entry:");
    expect(fieldSources?.externalInstallationAllowed ?? "").toContain(
      "advisor-message:",
    );
    expect(fieldSources?.floorHeight ?? "").toContain("extraction:");
    const provenance = (
      requirement.fields as {
        fieldProvenance?: Record<string, { kind?: string; confirmedValue?: unknown }>;
      }
    ).fieldProvenance;
    expect(provenance?.floorHeight).toMatchObject({
      kind: "DOCUMENT_CONFIRMED",
      confirmedValue: 3.2,
    });
    expect(provenance?.floorCount?.kind).toBe("DOCUMENT_CONFIRMED");
    expect(provenance?.budgetMax?.kind).toBe("MANUAL_ENTRY");
    expect(provenance?.stopCount?.kind).toBe("MANUAL_ENTRY");
    expect(provenance?.externalInstallationAllowed?.kind).toBe("ADVISOR_MESSAGE");

    // 7) 可以直接继续核对，无需重填已答问题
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
    await expect(page.getByRole("button", { name: "需求已确认" })).toBeVisible();
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
