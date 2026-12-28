import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  signIn,
  toDateTimeLocalInput,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

const DAY_MS = 86_400_000;

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createLabeledPdf(lines: readonly string[]): Buffer {
  const commands = ["BT /F1 10 Tf"];
  let y = 720;
  for (const line of lines) {
    commands.push(
      `1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`,
    );
    y -= 36;
  }
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function createSyntheticSitePhoto(
  width = 320,
  height = 200,
): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = y * stride + 1 + x * 3;
      raw[offset] = (x * 3 + y) % 256;
      raw[offset + 1] = (x + y * 5) % 256;
      raw[offset + 2] = (x * 7 + y * 3) % 256;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

interface UploadedDocument {
  fileId: string;
  fileVersionId: string;
  extractionId: string;
  fileName: string;
  sha256: string;
}

async function uploadAndWaitForRecognition(input: {
  page: Page;
  projectId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  expectFields: boolean;
}): Promise<UploadedDocument> {
  const sha256 = createHash("sha256").update(input.buffer).digest("hex");
  const uploadPromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await input.page.getByLabel("选择文件").setInputFiles({
    name: input.fileName,
    mimeType: input.mimeType,
    buffer: input.buffer,
  });
  await input.page.getByRole("button", { name: "上传并识别" }).click();
  const uploadResponse = await uploadPromise;
  expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
  const receipt = (await uploadResponse.json()) as {
    extractionId: string;
    fileVersion: { id: string; fileId: string };
  };
  const extractionPath =
    `/api/projects/${input.projectId}/files/` +
    `${receipt.fileVersion.fileId}/versions/` +
    `${receipt.fileVersion.id}/extractions/${receipt.extractionId}`;
  await expect
    .poll(
      async () => {
        const extractionResponse = await input.page.request.get(
          extractionPath,
        );
        if (!extractionResponse.ok()) {
          return "UNAVAILABLE";
        }
        const body = (await extractionResponse.json()) as {
          extraction: { status: string; fields: unknown[] };
        };
        return body.extraction.status === "COMPLETED"
          ? body.extraction.fields.length > 0
            ? "FIELDS"
            : "EMPTY"
          : body.extraction.status;
      },
      { timeout: 120_000 },
    )
    .toBe(input.expectFields ? "FIELDS" : "EMPTY");
  return {
    fileId: receipt.fileVersion.fileId,
    fileVersionId: receipt.fileVersion.id,
    extractionId: receipt.extractionId,
    fileName: input.fileName,
    sha256,
  };
}

function fieldArticle(page: Page, label: string) {
  return page
    .locator("[data-extraction-field-id]")
    .filter({
      has: page.getByRole("heading", { name: label, exact: true }),
    });
}

async function confirmExtractedField(
  page: Page,
  label: string,
): Promise<void> {
  const article = fieldArticle(page, label);
  await expect(article).toBeVisible();
  const reviewPromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/reviews"),
  );
  await article
    .getByRole("button", { name: "信息正确，确认" })
    .click();
  const response = await reviewPromise;
  expect(response.status(), await response.text()).toBe(201);
  await expect(article).toContainText("客户已确认");
}

test("elder demo MVP walks one Guangzhou old-building project from first use to the internal review sheet at 390px", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const expectedAdvisorProvider =
    process.env.E2E_EXPECT_ADVISOR_PROVIDER?.trim() || "MOCK";
  const expectedAdvisorProviderSource =
    process.env.E2E_EXPECT_ADVISOR_PROVIDER_SOURCE?.trim() || "MOCK";
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/elder-demo-mvp-walkthrough-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 前辈演示走查 ${suffix.toUpperCase()}`;
  const customerUsername = `elder_demo_customer_${suffix}`;
  const salesUsername = `elder_demo_sales_${suffix}`;
  const reviewerUsername = `elder_demo_reviewer_${suffix}`;
  const quoteScope = `DEMO_MOCK 广州旧楼加装整项报价范围 ${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const salesContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const reviewerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const adminContext = await browser.newContext({ baseURL });

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 前辈演示客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 前辈演示销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 前辈演示审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerPage = await customerContext.newPage();
    customerPage.setDefaultTimeout(25_000);
    customerPage.setDefaultNavigationTimeout(45_000);
    await customerPage.goto("/login", { waitUntil: "networkidle" });
    await customerPage.getByLabel("账号").fill(customerUsername);
    await customerPage.getByLabel("密码").fill(customerPassword);
    await customerPage
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await expect(customerPage).toHaveURL(/\/projects$/);

    await customerPage.goto("/projects/new", {
      waitUntil: "networkidle",
    });
    await customerPage
      .getByLabel("项目名称")
      .fill(projectName);
    await customerPage
      .getByLabel("项目地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 前辈演示地址");
    await customerPage
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");
    await expect(
      customerPage.getByLabel("项目名称"),
    ).toHaveValue(projectName);
    await expect(
      customerPage.getByLabel("项目地址"),
    ).toHaveValue(
      "中国广东省广州市越秀区 DEMO_MOCK 前辈演示地址",
    );
    const projectResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await customerPage
      .getByRole("button", { name: "创建并开始 AI 顾问" })
      .click();
    const projectResponse = await projectResponsePromise;
    expect(
      projectResponse.status(),
      await projectResponse.text(),
    ).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );

    const conversationResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/advisor/conversations`,
        ),
    );
    await customerPage
      .getByRole("button", { name: "开始需求对话" })
      .click();
    const conversationResponse = await conversationResponsePromise;
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    async function sendAdvisorMessage(content: string) {
      const messagePromise = customerPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/messages"),
      );
      await customerPage
        .getByRole("textbox", { name: "补充楼栋情况" })
        .fill(content);
      await customerPage
        .getByRole("button", { name: "发送", exact: true })
        .click();
      const response = await messagePromise;
      expect(response.status(), await response.text()).toBe(201);
      const body = (await response.json()) as {
        requirement: {
          version: number;
          fields: Record<string, unknown>;
          missingFields: string[];
        };
        assistantMessage: {
          content: string;
          provider: "MOCK" | "REAL_PROVIDER";
          structuredPayload?: { providerSource?: string };
        };
      };
      expect(body.assistantMessage.provider).toBe(
        expectedAdvisorProvider,
      );
      expect(body.assistantMessage.structuredPayload?.providerSource).toBe(
        expectedAdvisorProviderSource,
      );
      return body;
    }

    const firstTurn = await sendAdvisorMessage(
      "住宅旧楼加装，预算 35–36 万。",
    );
    expect(firstTurn.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
    });
    expect(firstTurn.requirement.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(firstTurn.assistantMessage.content).toContain(
      "建筑大约有多少层",
    );
    expect(firstTurn.assistantMessage.content).not.toContain(
      "客户期望的设备与安装总预算范围",
    );
    expect(firstTurn.assistantMessage.provider).toBe(
      expectedAdvisorProvider,
    );
    const providerSourceBadges = customerPage.locator(
      `[data-advisor-provider-source="${expectedAdvisorProviderSource}"]`,
    );
    await expect(providerSourceBadges.first()).toBeVisible();
    await expect(providerSourceBadges.first()).toHaveAttribute(
      "data-advisor-provider",
      expectedAdvisorProvider,
    );
    await expect(providerSourceBadges.first()).toContainText(
      expectedAdvisorProviderSource === "DEEPSEEK_OFFICIAL"
        ? "DeepSeek 官方 API"
        : expectedAdvisorProviderSource === "DEEPSEEK_LOOPBACK"
          ? "本机回环替身"
          : expectedAdvisorProviderSource === "MOCK_FALLBACK"
            ? "回退"
            : "未启用真实模型",
    );
    await expect(
      customerPage.locator('input[name="budgetMin"]'),
    ).toHaveValue("350000");
    await expect(
      customerPage.locator('input[name="budgetMax"]'),
    ).toHaveValue("360000");
    await expect(customerPage.getByText("以下字段需要你核对", { exact: false })).toHaveCount(0);
    await expect(customerPage.getByRole("button", { name: "上传资料", exact: true })).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "01-ai-budget-range-390.png",
      ),
      fullPage: true,
    });
    for (const width of [390, 768, 1280]) {
      await customerPage.setViewportSize({ width, height: 844 });
      expect(await customerPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 1280) {
        await customerPage.screenshot({ path: path.join(screenshotRoot, "01-ai-budget-range-1280.png") });
      }
    }
    await customerPage.setViewportSize({ width: 390, height: 844 });

    const secondTurn = await sendAdvisorMessage(
      "建筑 8 层，实际停 7 站。",
    );
    expect(secondTurn.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
      floorCount: 8,
      stopCount: 7,
    });
    expect(secondTurn.requirement.missingFields).toEqual([
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(secondTurn.assistantMessage.content).toContain(
      "每层层高或建筑总高度",
    );
    expect(secondTurn.assistantMessage.content).not.toContain(
      "建筑大约有多少层",
    );
    expect(secondTurn.assistantMessage.provider).toBe(
      expectedAdvisorProvider,
    );

    const thirdTurn = await sendAdvisorMessage(
      "层高 3 米，外装不允许。",
    );
    expect(thirdTurn.requirement.fields).toMatchObject({
      floorCount: 8,
      stopCount: 7,
      floorHeight: 3,
      externalInstallationAllowed: false,
    });
    expect(thirdTurn.requirement.missingFields).toEqual([]);
    expect(thirdTurn.assistantMessage.provider).toBe(
      expectedAdvisorProvider,
    );
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "02-ai-requirement-complete-390.png",
      ),
      fullPage: true,
    });

    const saveResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements`),
    );
    await customerPage
      .getByRole("button", { name: "保存修改" })
      .click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);

    await customerPage.goto(`/projects/${projectId}/files`, {
      waitUntil: "networkidle",
    });
    const sitePhotoBuffer = createSyntheticSitePhoto();
    const sitePhoto = await uploadAndWaitForRecognition({
      page: customerPage,
      projectId,
      fileName: `site-photo-${suffix}.png`,
      mimeType: "image/png",
      buffer: sitePhotoBuffer,
      expectFields: false,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage
        .locator("[data-mobile-file-card]")
        .filter({ hasText: sitePhoto.fileName }),
    ).toContainText("已识别");
    await customerPage.goto(
      `/projects/${projectId}/files/${sitePhoto.fileId}` +
        `/versions/${sitePhoto.fileVersionId}` +
        `/extractions/${sitePhoto.extractionId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.getByText(/当前识别版本没有结构化字段/),
    ).toBeVisible();
    await expect(
      customerPage.getByText(/不会根据普通文本自动编造资料字段/),
    ).toBeVisible();
    await expect(
      customerPage.getByRole("button", {
        name: "用已确认资料生成需求草稿",
      }),
    ).toBeDisabled();
    await expect(customerPage.getByText(/当前识别版本没有可生成需求的结构化字段/)).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "03-site-photo-no-auto-fields-390.png",
      ),
      fullPage: true,
    });
    const photoDownload = await customerPage.request.get(
      `/api/projects/${projectId}/files/${sitePhoto.fileId}` +
        `/versions/${sitePhoto.fileVersionId}/content`,
    );
    expect(photoDownload.status()).toBe(200);
    expect((await photoDownload.body()).byteLength).toBe(
      sitePhotoBuffer.byteLength,
    );

    await customerPage.goto(`/projects/${projectId}/files`, {
      waitUntil: "networkidle",
    });
    const supplement = await uploadAndWaitForRecognition({
      page: customerPage,
      projectId,
      fileName: `supplement-${suffix}.pdf`,
      mimeType: "application/pdf",
      buffer: createLabeledPdf([
        "DEMO_MOCK Guangzhou old-building elevator supplement",
        "Building use: Residential",
        "Floors: 8",
        "Floor height: 3.2 m",
        "Budget: 360000 CNY",
        "Shaft width: 2200 mm",
      ]),
      expectFields: true,
    });
    await customerPage.goto(
      `/projects/${projectId}/files/${supplement.fileId}` +
        `/versions/${supplement.fileVersionId}` +
        `/extractions/${supplement.extractionId}`,
      { waitUntil: "networkidle" },
    );
    const ordinaryField = fieldArticle(customerPage, "楼层数量");
    await expect(ordinaryField).toContainText("普通资料");
    await expect(ordinaryField).toContainText("来源第 1 页");
    await expect(ordinaryField).toContainText("来源原文");
    await expect(ordinaryField).toContainText("原文位置");
    await expect(ordinaryField).toContainText("pdf:page:1:item:");
    const professionalField = fieldArticle(customerPage, "井道宽度");
    await expect(professionalField).toContainText("专业工程信息");
    await expect(professionalField).toContainText("待专业人员核实");
    await expect(professionalField).toContainText(
      "客户只能提交修正建议，仍需由专业人员在现场勘察、测量或审核后确认",
    );
    await expect(
      professionalField.getByRole("button", {
        name: "信息正确，确认",
      }),
    ).toHaveCount(0);
    await expect(
      professionalField.getByRole("button", {
        name: "提交修正建议",
      }),
    ).toBeVisible();

    for (const label of ["建筑用途", "楼层数量", "层高", "预算上限"]) {
      await confirmExtractedField(customerPage, label);
    }
    await expect(
      fieldArticle(customerPage, "井道宽度"),
    ).toContainText("待专业人员核实");
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "04-supplement-fields-confirmed-390.png",
      ),
      fullPage: true,
    });

    const requirementDraftPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/requirements/from-extraction`,
          ),
    );
    await customerPage
      .getByRole("button", {
        name: "用已确认资料生成需求草稿",
      })
      .click();
    const requirementDraftResponse = await requirementDraftPromise;
    expect(
      requirementDraftResponse.status(),
      await requirementDraftResponse.text(),
    ).toBe(201);
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );
    const docDraftRequirement =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { id: true, version: true, fields: true },
      });
    expect(docDraftRequirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
      budgetMax: 360_000,
    });
    expect(docDraftRequirement.fields).not.toHaveProperty(
      "shaftWidthMm",
    );
    const floorHeightProvenance = (
      docDraftRequirement.fields as {
        fieldProvenance?: Record<string, { kind?: string }>;
      }
    ).fieldProvenance?.floorHeight;
    expect(floorHeightProvenance?.kind).toBe("DOCUMENT_CONFIRMED");

    const completionTurn = await sendAdvisorMessage(
      "预算下限 35 万，实际停 7 站，外装不允许。",
    );
    expect(completionTurn.requirement.fields).toMatchObject({
      budgetMin: 350_000,
      budgetMax: 360_000,
      floorCount: 8,
      stopCount: 7,
      floorHeight: 3.2,
      externalInstallationAllowed: false,
    });
    expect(completionTurn.requirement.missingFields).toEqual([]);
    expect(completionTurn.assistantMessage.provider).toBe(
      expectedAdvisorProvider,
    );

    const finalSavePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements`),
    );
    await customerPage
      .getByRole("button", { name: "保存修改" })
      .click();
    const finalSave = await finalSavePromise;
    expect(finalSave.status(), await finalSave.text()).toBe(200);

    const confirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/requirements/confirm`,
          ),
    );
    await customerPage
      .getByRole("button", { name: "确认需求" })
      .click();
    const confirmResponse = await confirmPromise;
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(
      200,
    );
    await expect(
      customerPage.getByRole("button", { name: "需求已确认" }),
    ).toBeVisible();

    const selectionPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/selection-runs`),
    );
    await customerPage
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const selectionResponse = await selectionPromise;
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );
    await openCustomerSelectionDetails(customerPage);
    const comparableGroup = customerPage.locator(
      '[data-selection-group="comparable"]',
    );
    await expect(comparableGroup).toBeVisible();
    await expect(
      comparableGroup.locator(
        "[data-recommendation-table-scroll] table",
      ),
    ).toBeVisible();
    await expect(
      comparableGroup
        .locator('[data-site-status="MISSING_MEASUREMENT"]')
        .first(),
    ).toContainText("可比较，待现场测量");
    await expect(
      comparableGroup
        .getByText("现场条件初筛（非工程适配结论）")
        .first(),
    ).toBeVisible();
    const selectionRun = await ownerPrisma.selectionRun.findFirstOrThrow({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      select: { id: true, inputSnapshot: true },
    });
    const confirmedFields = (
      selectionRun.inputSnapshot as {
        confirmedFields?: Record<string, unknown>;
      }
    ).confirmedFields;
    expect(confirmedFields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      stopCount: 7,
      floorHeight: 3.2,
      budgetMin: 350_000,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
    });
    expect(confirmedFields).not.toHaveProperty("shaftWidthMm");
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "05-selection-comparison-390.png",
      ),
      fullPage: true,
    });

    const advisorCard = customerPage.getByRole("complementary", { name: "加装顾问" });
    await expect(advisorCard.getByRole("heading", { name: "林嘉 · 加装顾问" })).toBeVisible();
    await expect(advisorCard.getByRole("link", { name: "查看勘察安排" })).toHaveCount(0);
    const handoffPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await advisorCard.getByRole("button", { name: "申请顾问联系" }).click();
    const handoffResponse = await handoffPromise;
    expect(handoffResponse.status(), await handoffResponse.text()).toBe(
      201,
    );
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await expect(advisorCard.getByRole("link", { name: "查看跟进进度" })).toBeVisible();

    await signIn(adminContext, adminUsername, adminPassword);
    const qualificationResponse = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId } },
    );
    expect(
      qualificationResponse.status(),
      await qualificationResponse.text(),
    ).toBe(201);
    const assignmentResponse = await adminContext.request.post(
      "/api/admin/sales/assignments",
      { data: { projectId, handoffId, salesUserId } },
    );
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);
    for (const reviewerRole of [
      "SURVEY_REVIEWER",
      "QUOTE_REVIEWER",
    ]) {
      const reviewerResponse = await adminContext.request.post(
        `/api/admin/projects/${projectId}/reviewers`,
        { data: { reviewerRole, userId: reviewerUserId } },
      );
      expect(
        reviewerResponse.status(),
        await reviewerResponse.text(),
      ).toBe(201);
    }

    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, salesPassword);
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(25_000);
    salesPage.setDefaultNavigationTimeout(45_000);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const appointmentSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    await expect(appointmentSection).toBeVisible();
    const screening = salesPage.locator(`#sales-handoff-${handoffId} [data-sales-screening-summary="AVAILABLE"]`);
    const candidate = screening.locator("[data-screening-candidate]").first();
    await expect(candidate).toBeHidden();
    const screeningToggle = screening.locator("summary", { hasText: "候选初筛依据" });
    await screeningToggle.click();
    await expect(candidate).toBeVisible();
    await screeningToggle.click();
    const followUp = salesPage.locator(`#sales-follow-up-${handoffId}`);
    await followUp.locator('select[name="status"]').selectOption("CUSTOMER_RESPONDED");
    await followUp.getByPlaceholder("联系结果").fill("DEMO_MOCK 客户表示有加装意向，愿意上门勘察");
    await followUp.getByPlaceholder("跟进备注").fill("DEMO_MOCK 内部意向备注，不向客户展示");
    await followUp.getByRole("button", { name: "记录跟进" }).click();
    await expect(followUp.getByText("跟进已记录，销售状态已更新。")).toBeVisible();
    await expect(appointmentSection.getByText("周工 · 现场勘察（演示）", { exact: false })).toBeVisible();
    const proposalForm = appointmentSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "提出勘察预约",
        }),
      });
    const proposedAtInput = proposalForm.locator('input[name="proposedAt"]');
    const pastTime = new Date(Date.now() - DAY_MS);
    pastTime.setSeconds(0, 0);
    await proposedAtInput.fill(toDateTimeLocalInput(pastTime));
    await proposalForm.getByRole("button", { name: "提出勘察预约" }).click();
    await expect(proposalForm.getByText("请选择晚于当前时间的预约时段。")).toBeVisible();
    const proposedAt = new Date(Date.now() + 3 * DAY_MS);
    proposedAt.setSeconds(0, 0);
    await proposalForm
      .locator('input[name="proposedAt"]')
      .fill(toDateTimeLocalInput(proposedAt));
    const proposalPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/survey-appointments`,
          ),
    );
    await proposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    const proposalResponse = await proposalPromise;
    expect(
      proposalResponse.status(),
      await proposalResponse.text(),
    ).toBe(201);
    const appointmentId = (
      (await proposalResponse.json()) as { appointmentId: string }
    ).appointmentId;
    await expect(appointmentSection).toContainText("当前预约正在等待客户确认");
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "06-sales-proposed-survey-appointment-390.png",
      ),
      fullPage: true,
    });

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    await expect(advisorCard.getByRole("link", { name: "查看并确认勘察时间" })).toBeVisible();
    await expect(customerPage.locator("#survey-appointment")).toContainText("周工 · 现场勘察（演示）");
    await expect(customerPage.getByText("DEMO_MOCK 内部意向备注，不向客户展示")).toHaveCount(0);
    const appointmentConfirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
          ),
    );
    await customerPage
      .getByRole("button", { name: "确认时间" })
      .click();
    const appointmentConfirmResponse =
      await appointmentConfirmPromise;
    expect(
      appointmentConfirmResponse.status(),
      await appointmentConfirmResponse.text(),
    ).toBe(201);

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const attendanceSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const attendanceForm = attendanceSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "保存到场进展",
        }),
      });
    const arrivedAt = new Date();
    arrivedAt.setSeconds(0, 0);
    await attendanceForm
      .locator('input[name="arrivedAt"]')
      .fill(toDateTimeLocalInput(arrivedAt));
    await attendanceForm
      .locator('textarea[name="pendingMaterials"]')
      .fill("DEMO_MOCK 井道尺寸图");
    await attendanceForm
      .locator('textarea[name="nextStep"]')
      .fill("DEMO_MOCK 待客户补传井道尺寸图后送审。");
    const attendancePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/survey-attendance`),
    );
    await attendanceForm
      .getByRole("button", { name: "保存到场进展" })
      .click();
    const attendanceResponse = await attendancePromise;
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendanceId = (
      (await attendanceResponse.json()) as { attendanceId: string }
    ).attendanceId;
    await salesPage.reload({ waitUntil: "networkidle" });

    const checklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const checklistLabel = `DEMO_MOCK 井道尺寸图 ${suffix}`;
    const checklistForm = checklistSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", { name: "添加待补项" }),
      });
    await checklistForm
      .locator('input[name="label"]')
      .fill(checklistLabel);
    const addChecklistPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/checklist-items"),
    );
    await checklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const addChecklistResponse = await addChecklistPromise;
    expect(
      addChecklistResponse.status(),
      await addChecklistResponse.text(),
    ).toBe(201);
    await salesPage.reload({ waitUntil: "networkidle" });

    await customerPage.goto(`/projects/${projectId}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerChecklist = customerPage.locator("#survey-checklist");
    await expect(
      customerChecklist
        .locator("li")
        .filter({ hasText: checklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerPage
      .getByRole("link", { name: "上传补充资料" })
      .click();
    const surveyDocument = await uploadAndWaitForRecognition({
      page: customerPage,
      projectId,
      fileName: `survey-shaft-drawing-${suffix}.pdf`,
      mimeType: "application/pdf",
      buffer: createLabeledPdf([
        "DEMO_MOCK Guangzhou old-building survey shaft drawing",
        "Shaft width: 2000 mm",
        "Shaft depth: 1800 mm",
        "Pit depth: 1400 mm",
        "Overhead: 3900 mm",
      ]),
      expectFields: true,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage
        .locator("[data-mobile-file-card]")
        .filter({ hasText: surveyDocument.fileName }),
    ).toContainText("已识别");

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const receivedSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const receivedRow = receivedSection
      .locator("li")
      .filter({ hasText: checklistLabel });
    const receivedPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/received"),
    );
    await receivedRow
      .getByRole("button", { name: "登记已收到" })
      .click();
    const receivedResponse = await receivedPromise;
    expect(
      receivedResponse.status(),
      await receivedResponse.text(),
    ).toBe(201);
    await salesPage.reload({ waitUntil: "networkidle" });
    const reviewSubmitSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const docReviewPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/document-review`,
          ),
    );
    await reviewSubmitSection
      .getByRole("button", { name: "提交资料完整性审核" })
      .click();
    const docReviewResponse = await docReviewPromise;
    expect(
      docReviewResponse.status(),
      await docReviewResponse.text(),
    ).toBe(201);

    const reviewerPage = await reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(25_000);
    reviewerPage.setDefaultNavigationTimeout(45_000);
    await reviewerPage.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const surveyReviewCard = reviewerPage.locator("article").filter({
      has: reviewerPage.getByRole("heading", { name: projectName }),
    });
    await expect(surveyReviewCard).toBeVisible();
    const completeReviewPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/api/admin/survey-document-reviews/"),
    );
    await surveyReviewCard
      .getByRole("button", { name: "确认资料齐全" })
      .click();
    const completeReviewResponse = await completeReviewPromise;
    expect(
      completeReviewResponse.status(),
      await completeReviewResponse.text(),
    ).toBe(200);
    await reviewerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "07-reviewer-confirmed-survey-documents-390.png",
      ),
      fullPage: true,
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const quoteHandoffSection = salesPage.locator(
      `#sales-handoff-${handoffId}`,
    );
    await quoteHandoffSection
      .getByRole("link", { name: "打开报价草稿" })
      .click();
    await expect(salesPage).toHaveURL(
      new RegExp(`/admin/sales/${handoffId}/quote\\?`),
    );
    await salesPage.waitForLoadState("networkidle");
    await salesPage
      .locator('textarea[name="scope"]')
      .fill(quoteScope);
    const quoteLines = [
      {
        category: "EQUIPMENT",
        description: "DEMO_MOCK 设备费",
        amount: "420000.00",
      },
      {
        category: "INSTALLATION",
        description: "DEMO_MOCK 安装费",
        amount: "60000.00",
      },
      {
        category: "CIVIL_SHAFT",
        description: "DEMO_MOCK 井道配合费",
        amount: "30000.00",
      },
      {
        category: "TAX",
        description: "DEMO_MOCK 税费",
        amount: "10000.00",
      },
    ];
    for (const line of quoteLines) {
      await salesPage
        .locator(`input[name="${line.category}Description"]`)
        .fill(line.description);
      await salesPage
        .locator(`input[name="${line.category}Amount"]`)
        .fill(line.amount);
    }
    const quoteSavePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/quote`),
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const quoteSaveResponse = await quoteSavePromise;
    expect(
      quoteSaveResponse.status(),
      await quoteSaveResponse.text(),
    ).toBe(201);
    const quotedVersion = (await quoteSaveResponse.json()) as {
      versionId: string;
      version: number;
    };
    await salesPage.reload({ waitUntil: "networkidle" });
    const quoteSubmitPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/quote/submit`),
    );
    await salesPage
      .getByRole("button", { name: "提交内部审核" })
      .click();
    const quoteSubmitResponse = await quoteSubmitPromise;
    expect(
      quoteSubmitResponse.status(),
      await quoteSubmitResponse.text(),
    ).toBe(200);

    await reviewerPage.goto("/admin/quote-reviews", {
      waitUntil: "networkidle",
    });
    const quoteReviewCard = reviewerPage
      .locator("article")
      .filter({
        has: reviewerPage.getByRole("heading", {
          name: projectName,
        }),
      })
      .filter({ hasText: `报价 v${quotedVersion.version}` });
    await expect(quoteReviewCard).toBeVisible();
    await quoteReviewCard
      .getByRole("link", { name: "查看并发起审核" })
      .click();
    await reviewerPage.waitForLoadState("networkidle");
    await expect(reviewerPage).toHaveURL(
      new RegExp(
        `/admin/quote-reviews/.+\\?projectId=${encodeURIComponent(projectId)}$`,
      ),
    );
    const quoteApprovalPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/quote-reviews/${quotedVersion.versionId}`,
          ),
    );
    await reviewerPage
      .getByRole("button", { name: "审核通过" })
      .click();
    const quoteApprovalResponse = await quoteApprovalPromise;
    expect(
      quoteApprovalResponse.status(),
      await quoteApprovalResponse.text(),
    ).toBe(200);

    await salesPage.goto(
      `/admin/sales/${handoffId}/quote?projectId=${projectId}`,
      { waitUntil: "networkidle" },
    );
    const publishForm = salesPage
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "确认发布给客户",
        }),
      });
    const validUntil = new Date(Date.now() + 14 * DAY_MS)
      .toISOString()
      .slice(0, 10);
    await publishForm
      .locator('input[name="validUntil"]')
      .fill(validUntil);
    const publishPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/quote/publish`),
    );
    await publishForm
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishResponse = await publishPromise;
    expect(
      publishResponse.status(),
      await publishResponse.text(),
    ).toBe(200);
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "08-sales-published-quote-390.png",
      ),
      fullPage: true,
    });

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    const confirmCard = customerPage.locator(
      "[data-quote-confirmation]",
    );
    await expect(confirmCard).toContainText(
      "确认此版报价，进入合同准备",
    );
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "09-customer-published-quote-390.png",
      ),
      fullPage: true,
    });
    const quoteConfirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/quote-confirmations`),
    );
    await confirmCard
      .getByRole("button", {
        name: "确认此版报价，进入合同准备",
      })
      .click();
    const quoteConfirmResponse = await quoteConfirmPromise;
    expect(
      quoteConfirmResponse.status(),
      await quoteConfirmResponse.text(),
    ).toBe(201);
    const confirmation = (await quoteConfirmResponse.json()) as {
      confirmationId: string;
      versionId: string;
      version: number;
    };

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const workbenchConfirmation = salesPage
      .locator("[data-sales-workbench-quote-confirmation]")
      .filter({ hasText: projectName });
    await expect(workbenchConfirmation).toContainText(
      `客户已确认报价版本 v${confirmation.version}`,
    );
    await workbenchConfirmation
      .getByRole("link", { name: "创建合同准备草稿" })
      .click();
    await expect(salesPage).toHaveURL(/#contract-preparation$/);
    await salesPage.waitForLoadState("networkidle");
    const confirmationPanel = salesPage.locator(
      "#contract-preparation",
    );
    const currentConfirmationCard = confirmationPanel
      .locator(
        '[data-sales-quote-confirmation][data-quote-confirmation-version="1"]',
      )
      .filter({ hasText: "当前确认" });
    const createDraftPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/quote/contract-preparations`,
          ),
    );
    await currentConfirmationCard
      .getByRole("button", { name: "创建合同准备草稿" })
      .click();
    const createDraftResponse = await createDraftPromise;
    expect(
      createDraftResponse.status(),
      await createDraftResponse.text(),
    ).toBe(201);
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(
      salesPage.locator("[data-contract-preparation-draft]"),
    ).toBeVisible();

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const pendingItems = salesPage.locator(
        '[data-contract-preparation-item][data-item-status="PENDING"]',
      );
      const pendingCount = await pendingItems.count();
      if (pendingCount === 0) {
        break;
      }
      const item = pendingItems.first();
      const noteField = item.locator(
        'textarea[name="internalNote"]',
      );
      if ((await noteField.count()) > 0) {
        await noteField.fill(`DEMO_MOCK 已核对 ${attempt + 1}`);
      }
      const followupPromise = salesPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().includes("/contract-preparations/") &&
          response.url().includes("/items/"),
      );
      await item
        .getByRole("button", { name: "标记已核对" })
        .click();
      const followupResponse = await followupPromise;
      expect(
        followupResponse.status(),
        await followupResponse.text(),
      ).toBe(201);
      await salesPage.reload({ waitUntil: "networkidle" });
    }
    await expect(
      salesPage.locator(
        '[data-contract-preparation-item][data-item-status="PENDING"]',
      ),
    ).toHaveCount(0);
    await expect(
      salesPage.locator("[data-contract-preparation-complete]"),
    ).toBeVisible();
    const reviewSection = salesPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "NONE",
    );
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "10-sales-contract-preparation-complete-390.png",
      ),
      fullPage: true,
    });
    const reviewSubmitPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/review-submissions"),
    );
    await reviewSection
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const reviewSubmitResponse = await reviewSubmitPromise;
    expect(
      reviewSubmitResponse.status(),
      await reviewSubmitResponse.text(),
    ).toBe(201);
    const reviewSubmission = (await reviewSubmitResponse.json()) as {
      submissionId: string;
    };

    await reviewerPage.goto(
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        reviewSubmission.submissionId,
      )}?projectId=${encodeURIComponent(projectId)}`,
      { waitUntil: "networkidle" },
    );
    const approveButton = reviewerPage.locator(
      "[data-contract-preparation-review-approve]",
    );
    await expect(approveButton).toBeEnabled();
    const approvePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/contract-preparation-reviews/${reviewSubmission.submissionId}`,
          ),
    );
    await approveButton.click();
    const approveResponse = await approvePromise;
    expect(
      approveResponse.status(),
      await approveResponse.text(),
    ).toBe(201);
    await reviewerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "11-reviewer-approved-contract-preparation-390.png",
      ),
      fullPage: true,
    });

    await salesPage.goto(
      `/admin/sales/${handoffId}/quote?projectId=${projectId}&quoteConfirmationId=${confirmation.confirmationId}#contract-preparation`,
      { waitUntil: "networkidle" },
    );
    await salesPage.reload({ waitUntil: "networkidle" });
    const approvedReview = salesPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(approvedReview).toHaveAttribute(
      "data-review-state",
      "APPROVED",
    );
    const sheetLink = salesPage.locator(
      `[data-contract-preparation-review-sheet-link="${reviewSubmission.submissionId}"]`,
    );
    await expect(sheetLink).toHaveText("查看合同准备核对单");
    await salesPage.addInitScript(() => {
      const printWindow = window as Window & {
        __contractPreparationSheetPrintCalls?: number;
      };
      printWindow.__contractPreparationSheetPrintCalls = 0;
      window.print = () => {
        printWindow.__contractPreparationSheetPrintCalls =
          (printWindow.__contractPreparationSheetPrintCalls ?? 0) + 1;
      };
    });
    await salesPage.reload({ waitUntil: "networkidle" });
    await sheetLink.click();
    await salesPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    await salesPage.waitForLoadState("networkidle");
    const sheet = salesPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(sheet).toHaveAttribute("data-sheet-usable", "true");
    await expect(
      sheet.getByText("内部合同准备核对单", { exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByText("可用于合同准备", { exact: true }),
    ).toBeVisible();
    await expect(sheet).toContainText("¥520,000.00");
    await expect(sheet).toContainText(quoteScope);
    expect(
      await salesPage.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          window.innerWidth + 1,
      ),
    ).toBe(true);
    await sheet.screenshot({
      path: path.join(
        screenshotRoot,
        "12-contract-preparation-review-sheet-390.png",
      ),
    });
    await salesPage
      .locator("[data-contract-preparation-sheet-print-button]")
      .click();
    await salesPage.waitForSelector(
      '[data-contract-preparation-auto-print="PRINTED"]',
      { state: "attached" },
    );
    expect(
      await salesPage.evaluate(
        () =>
          (window as Window & {
            __contractPreparationSheetPrintCalls?: number;
          }).__contractPreparationSheetPrintCalls ?? 0,
      ),
    ).toBeGreaterThanOrEqual(1);
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "13-contract-preparation-review-sheet-printed-390.png",
      ),
      fullPage: true,
    });

    console.log(`ELDER_DEMO_PROJECT_ID=${projectId}`);
    console.log(`ELDER_DEMO_HANDOFF_ID=${handoffId}`);
    console.log(`ELDER_DEMO_APPOINTMENT_ID=${appointmentId}`);
    console.log(`ELDER_DEMO_ATTENDANCE_ID=${attendanceId}`);
    console.log(`ELDER_DEMO_QUOTE_VERSION_ID=${quotedVersion.versionId}`);
    console.log(`ELDER_DEMO_CONFIRMATION_ID=${confirmation.confirmationId}`);
    console.log(
      `ELDER_DEMO_CONTRACT_REVIEW_SUBMISSION_ID=${reviewSubmission.submissionId}`,
    );
  } finally {
    await Promise.all([
      customerContext.close(),
      salesContext.close(),
      reviewerContext.close(),
      adminContext.close(),
    ]);
    await ownerPrisma.$disconnect();
  }
});
