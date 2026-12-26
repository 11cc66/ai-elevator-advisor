import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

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

function createBlurryPhoto(width = 320, height = 200): Buffer {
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

function createSignagePhoto(): Buffer {
  const scriptPath = fileURLToPath(
    new URL(
      "../support/create-synthetic-signage-photo.ps1",
      import.meta.url,
    ),
  );
  const tempDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "elevator-signage-"),
  );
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

interface UploadedDocument {
  fileId: string;
  fileVersionId: string;
  extractionId: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
}

async function uploadAndWait(input: {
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
    sizeBytes: input.buffer.byteLength,
  };
}

function fieldArticle(page: Page, label: string) {
  return page.locator("[data-extraction-field-id]").filter({
    has: page.getByRole("heading", { name: label, exact: true }),
  });
}

test("a synthetic signage photo is OCR-read into ordinary requirement fields and a selection snapshot at 390px", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const expectedProvider =
    process.env.E2E_EXPECT_ADVISOR_PROVIDER?.trim() || "MOCK";
  const expectedProviderSource =
    process.env.E2E_EXPECT_ADVISOR_PROVIDER_SOURCE?.trim() || "MOCK";
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/elder-demo-photo-ocr-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 照片识别正向验收 ${suffix.toUpperCase()}`;
  const customerUsername = `photo_ocr_customer_${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 照片识别客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(customerUsername);
    await page.getByLabel("密码").fill(customerPassword);
    await page
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects$/);

    const projectResponse = await context.request.post(
      "/api/projects",
      {
        data: {
          name: projectName,
          address:
            "中国广东省广州市越秀区 DEMO_MOCK 照片识别验收地址",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      },
    );
    expect(
      projectResponse.status(),
      await projectResponse.text(),
    ).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;
    const conversationResponse = await context.request.post(
      `/api/projects/${projectId}/advisor/conversations`,
      { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
    );
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as {
        conversation: { id: string };
      }
    ).conversation.id;

    await page.goto(`/projects/${projectId}/files`, {
      waitUntil: "networkidle",
    });
    const signage = createSignagePhoto();
    const signageUpload = await uploadAndWait({
      page,
      projectId,
      fileName: `site-signage-${suffix}.png`,
      mimeType: "image/png",
      buffer: signage,
      expectFields: true,
    });
    expect(signage.byteLength).toBeGreaterThan(1_000);
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page
        .locator("[data-mobile-file-card]")
        .filter({ hasText: signageUpload.fileName }),
    ).toContainText("已识别");

    await page.goto(
      `/projects/${projectId}/files/${signageUpload.fileId}` +
        `/versions/${signageUpload.fileVersionId}` +
        `/extractions/${signageUpload.extractionId}`,
      { waitUntil: "networkidle" },
    );
    const buildingUseField = fieldArticle(page, "建筑用途");
    await expect(buildingUseField).toContainText("普通资料");
    await expect(buildingUseField).toContainText("来源第 1 页");
    await expect(buildingUseField).toContainText(
      "Building use: Residential",
    );
    await expect(buildingUseField).toContainText("原文位置");
    await expect(buildingUseField).toContainText("image:ocr:line:");
    const floorCountField = fieldArticle(page, "楼层数量");
    await expect(floorCountField).toContainText("普通资料");
    await expect(floorCountField).toContainText(/Floors:\s*8/);
    const floorHeightField = fieldArticle(page, "层高");
    await expect(floorHeightField).toContainText("普通资料");
    await expect(floorHeightField).toContainText(
      "Floor height: 3.0 m",
    );
    await expect(page.locator("body")).not.toContainText(
      "井道宽度",
    );
    await expect(page.locator("body")).not.toContainText(
      "底坑深度",
    );
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "01-photo-ocr-extracted-fields-390.png",
      ),
      fullPage: true,
    });
    const originalPhoto = await page.request.get(
      `/api/projects/${projectId}/files/${signageUpload.fileId}` +
        `/versions/${signageUpload.fileVersionId}/content`,
    );
    expect(originalPhoto.status()).toBe(200);
    expect((await originalPhoto.body()).byteLength).toBe(
      signage.byteLength,
    );

    async function confirmField(label: string) {
      const article = fieldArticle(page, label);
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
    await confirmField("建筑用途");
    await confirmField("楼层数量");

    const correctionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/reviews"),
    );
    await floorHeightField
      .getByLabel("修改后的资料")
      .fill("3.2");
    await floorHeightField
      .getByRole("button", { name: "修改后确认" })
      .click();
    const correctionResponse = await correctionPromise;
    expect(
      correctionResponse.status(),
      await correctionResponse.text(),
    ).toBe(201);
    await expect(floorHeightField).toContainText("客户已确认");

    const draftPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/requirements/from-extraction`,
          ),
    );
    await page
      .getByRole("button", {
        name: "用已确认资料生成需求草稿",
      })
      .click();
    const draftResponse = await draftPromise;
    expect(draftResponse.status(), await draftResponse.text()).toBe(
      201,
    );
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/${conversationId}$`),
    );
    const draftRequirement =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true },
      });
    expect(draftRequirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
    });
    expect(draftRequirement.fields).not.toHaveProperty("shaftWidthMm");
    const provenance = (
      draftRequirement.fields as {
        fieldProvenance?: Record<
          string,
          { kind?: string; confirmedValue?: unknown }
        >;
      }
    ).fieldProvenance;
    expect(provenance?.buildingUse?.kind).toBe("DOCUMENT_CONFIRMED");
    expect(provenance?.floorCount?.kind).toBe("DOCUMENT_CONFIRMED");
    expect(provenance?.floorHeight?.kind).toBe("DOCUMENT_CONFIRMED");
    expect(provenance?.floorHeight?.confirmedValue).toBe(3.2);

    const messagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill("预算 35–36 万，外装不允许。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const messageResponse = await messagePromise;
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    const turn = (await messageResponse.json()) as {
      requirement: {
        fields: Record<string, unknown>;
        missingFields: string[];
      };
      assistantMessage: {
        provider: "MOCK" | "REAL_PROVIDER";
        structuredPayload?: { providerSource?: string };
      };
    };
    expect(turn.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
      budgetMin: 350_000,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
    });
    expect(turn.requirement.missingFields).toEqual([]);
    expect(turn.assistantMessage.provider).toBe(expectedProvider);
    expect(turn.assistantMessage.structuredPayload?.providerSource).toBe(
      expectedProviderSource,
    );
    await expect(
      page
        .locator(
          `[data-advisor-provider-source="${expectedProviderSource}"]`,
        )
        .first(),
    ).toBeVisible();
    await expect(
      page
        .locator(
          `[data-advisor-provider-source="${expectedProviderSource}"]`,
        )
        .first(),
    ).toContainText(
      expectedProviderSource === "DEEPSEEK_OFFICIAL"
        ? "DeepSeek 官方 API"
        : expectedProviderSource === "DEEPSEEK_LOOPBACK"
          ? "本机回环替身"
          : expectedProviderSource === "MOCK_FALLBACK"
            ? "回退"
            : "未启用真实模型",
    );

    const savePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements`),
    );
    await page.getByRole("button", { name: "保存修改" }).click();
    expect((await savePromise).status()).toBe(200);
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
    await openCustomerSelectionDetails(page);
    await expect(
      page.locator('[data-selection-group="comparable"]'),
    ).toBeVisible();
    const selectionRun = await ownerPrisma.selectionRun.findFirstOrThrow(
      {
        where: { projectId },
        orderBy: { createdAt: "desc" },
        select: { inputSnapshot: true },
      },
    );
    const confirmedFields = (
      selectionRun.inputSnapshot as {
        confirmedFields?: Record<string, unknown>;
      }
    ).confirmedFields;
    expect(confirmedFields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
      budgetMin: 350_000,
      budgetMax: 360_000,
      externalInstallationAllowed: false,
    });
    expect(confirmedFields).not.toHaveProperty("shaftWidthMm");
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "02-photo-ocr-selection-snapshot-390.png",
      ),
      fullPage: true,
    });

    await page.goto(`/projects/${projectId}/files`, {
      waitUntil: "networkidle",
    });
    const blurryUpload = await uploadAndWait({
      page,
      projectId,
      fileName: `blurry-site-photo-${suffix}.png`,
      mimeType: "image/png",
      buffer: createBlurryPhoto(),
      expectFields: false,
    });
    await page.goto(
      `/projects/${projectId}/files/${blurryUpload.fileId}` +
        `/versions/${blurryUpload.fileVersionId}` +
        `/extractions/${blurryUpload.extractionId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      page.getByText(/当前识别版本没有结构化字段/),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "03-blurry-photo-zero-fields-390.png",
      ),
      fullPage: true,
    });
    console.log(`PHOTO_OCR_PROJECT_ID=${projectId}`);
    console.log(`PHOTO_OCR_EXTRACTION_ID=${signageUpload.extractionId}`);
  } finally {
    await context.close();
    await ownerPrisma.$disconnect();
  }
});
