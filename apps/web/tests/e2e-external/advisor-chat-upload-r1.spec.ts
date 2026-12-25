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
    commands.push(`1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`);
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

function fieldArticle(page: Page, label: string) {
  return page.locator("[data-extraction-field-id]").filter({
    has: page.getByRole("heading", { name: label, exact: true }),
  });
}

async function messageLabelGaps(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("[data-advisor-message-role]"))
      .map((element) => {
        const bubble = element.querySelector("[data-advisor-message-bubble]");
        const label = element.querySelector("[data-advisor-message-sender]");
        if (!bubble || !label) return null;
        return (
          bubble.getBoundingClientRect().top -
          label.getBoundingClientRect().bottom
        );
      })
      .filter((gap): gap is number => gap !== null),
  );
}
function attachmentCard(page: Page, fileName: string) {
  return page.locator("[data-advisor-attachment]").filter({ hasText: fileName });
}

async function uploadThroughChat(input: {
  page: Page;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}) {
  const uploadButton = input.page.getByRole("button", { name: "上传资料" });
  const uploadPromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  const [chooser] = await Promise.all([
    input.page.waitForEvent("filechooser"),
    uploadButton.click(),
  ]);
  await chooser.setFiles({
    name: input.fileName,
    mimeType: input.mimeType,
    buffer: input.buffer,
  });
  const uploadResponse = await uploadPromise;
  expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
  return (await uploadResponse.json()) as {
    extractionId: string;
    fileVersion: { id: string; fileId: string };
  };
}

test("advisor chat upload: role contrast, in-chat upload, review and restore at 390px and desktop", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/advisor-chat-upload-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `chat_upload_${suffix}`;
  const projectName = `DEMO_MOCK 聊天上传验收 ${suffix.toUpperCase()}`;
  const signageFileName = `chat-signage-${suffix}.png`;
  const pdfFileName = `chat-supplement-${suffix}.pdf`;
  const blurryFileName = `chat-blurry-${suffix}.png`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 聊天上传验收客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(ownerPrisma, customerUserId, "CUSTOMER_ACCOUNT");
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(customerUsername);
    await page.getByLabel("密码").fill(customerPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/\/projects$/);

    const projectResponse = await context.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 聊天上传合成地址",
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
    expect(conversationResponse.status(), await conversationResponse.text()).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as { conversation: { id: string } }
    ).conversation.id;
    const conversationUrl = `/projects/${projectId}/advisor/${conversationId}`;

    await page.goto(conversationUrl, { waitUntil: "networkidle" });

    // 1) 角色配色：客户靠右蓝底标「你」，顾问靠左浅灰底标「AI 顾问」
    const textarea = page.getByLabel("补充楼栋情况");
    await textarea.fill("住宅旧楼加装，预算 35–36 万。");
    const firstMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const firstMessageResponse = await firstMessagePromise;
    expect(firstMessageResponse.status(), await firstMessageResponse.text()).toBe(201);

    const userBubble = page.locator('[data-advisor-message-role="USER"]').last();
    const advisorBubble = page
      .locator('[data-advisor-message-role="ASSISTANT"]')
      .last();
    await expect(userBubble.locator("[data-advisor-message-sender]")).toHaveText("你");
    await expect(
      advisorBubble.locator("[data-advisor-message-sender]"),
    ).toHaveText("AI 顾问");
    await expect(userBubble.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(230, 237, 252)");
    await expect(advisorBubble.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(238, 240, 242)");
    await expect(page.locator("[data-advisor-provider-source]").last()).toBeVisible();

    const alignment = await userBubble.evaluate((element) => {
      const transcript = element.parentElement;
      const advisor = transcript?.querySelectorAll(
        '[data-advisor-message-role="ASSISTANT"]',
      );
      const userRect = element.getBoundingClientRect();
      const advisorRect = advisor?.[advisor.length - 1]?.getBoundingClientRect();
      return {
        userRight: userRect.right,
        advisorLeft: advisorRect?.left,
        transcriptLeft: transcript?.getBoundingClientRect().left,
        transcriptRight: transcript
          ? transcript.getBoundingClientRect().left + transcript.clientWidth
          : undefined,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(alignment.advisorLeft).toBeCloseTo(alignment.transcriptLeft ?? -1, 0);
    expect(alignment.userRight).toBeCloseTo(alignment.transcriptRight ?? -1, 0);
    expect(alignment.overflow).toBeLessThanOrEqual(0);

    // 短消息收紧 + 标签在气泡上方
    await textarea.fill("好的");
    const shortMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const shortMessageResponse = await shortMessagePromise;
    expect(shortMessageResponse.status(), await shortMessageResponse.text()).toBe(201);
    const shortBubble = page.locator('[data-advisor-message-role="USER"]').last();
    const shortMetrics = await shortBubble.evaluate((element) => {
      const bubble = element.querySelector("[data-advisor-message-bubble]")!;
      const label = element.querySelector("[data-advisor-message-sender]")!;
      const transcript = element.closest("[data-advisor-transcript]")!;
      const bubbleRect = bubble.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      return {
        labelGap: bubbleRect.top - labelRect.bottom,
        bubbleWidth: bubbleRect.width,
        transcriptWidth: transcript.clientWidth,
      };
    });
    expect(shortMetrics.labelGap).toBeGreaterThanOrEqual(3);
    expect(shortMetrics.bubbleWidth).toBeLessThan(shortMetrics.transcriptWidth * 0.5);
    const mobileLabelGaps = await messageLabelGaps(page);
    expect(mobileLabelGaps.length).toBeGreaterThan(0);
    for (const gap of mobileLabelGaps) {
      expect(gap).toBeGreaterThanOrEqual(3);
    }

    // 长消息在气泡内换行
    const longMessage = `长消息换行验证：${"旧楼加装电梯需结合现场条件与专业核实".repeat(6)}`;
    await textarea.fill(longMessage);
    const longMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const longMessageResponse = await longMessagePromise;
    expect(longMessageResponse.status(), await longMessageResponse.text()).toBe(201);
    const longBubble = page.locator('[data-advisor-message-role="USER"]').last();
    const longMetrics = await longBubble.evaluate((element) => {
      const bubble = element.querySelector("[data-advisor-message-bubble]")!;
      const text = bubble.querySelector("p")!;
      const transcript = element.closest("[data-advisor-transcript]")!;
      return {
        bubbleWidth: bubble.getBoundingClientRect().width,
        transcriptWidth: transcript.clientWidth,
        lines: Math.round(
          text.getBoundingClientRect().height /
            Number.parseFloat(window.getComputedStyle(text).lineHeight),
        ),
        scrollWidth: bubble.scrollWidth,
        clientWidth: bubble.clientWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(longMetrics.bubbleWidth).toBeLessThanOrEqual(
      longMetrics.transcriptWidth * 0.82 + 2,
    );
    expect(longMetrics.lines).toBeGreaterThan(1);
    expect(longMetrics.scrollWidth).toBeLessThanOrEqual(longMetrics.clientWidth + 1);
    expect(longMetrics.overflow).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-01-role-colors-390.png"),
      fullPage: true,
    });

    // 2) 「＋」上传按钮位于输入框左侧，无障碍名称「上传资料」
    const uploadButton = page.getByRole("button", { name: "上传资料" });
    await expect(uploadButton).toBeVisible();
    await expect(uploadButton).toHaveText("＋");
    const buttonBox = await uploadButton.boundingBox();
    const textareaBox = await textarea.boundingBox();
    expect(buttonBox).not.toBeNull();
    expect(textareaBox).not.toBeNull();
    expect((buttonBox?.x ?? 999) < (textareaBox?.x ?? 0)).toBe(true);

    // 3) 上传清晰合成照片：先 识别中，期间仍可写字发送，随后变 待核对
    const signage = createSignagePhoto();
    const signageReceipt = await uploadThroughChat({
      page,
      fileName: signageFileName,
      mimeType: "image/png",
      buffer: signage,
    });
    const signageFileId = signageReceipt.fileVersion.fileId;
    const signageVersionId = signageReceipt.fileVersion.id;
    const signageExtractionId = signageReceipt.extractionId;
    const signageCard = attachmentCard(page, signageFileName);
    await expect(signageCard).toBeVisible();

    await expect(textarea).toBeEnabled();
    await textarea.fill("识别的时候也可以继续补充消息。");
    const duringRecognitionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    const duringRecognition = await duringRecognitionPromise;
    expect(duringRecognition.status(), await duringRecognition.text()).toBe(201);
    await expect(
      page.locator('[data-advisor-message-role="USER"]').last(),
    ).toContainText("识别的时候也可以继续补充消息。");

    const recognizingSeen = await page
      .locator('[data-advisor-attachment][data-advisor-attachment-status="RECOGNIZING"]')
      .filter({ hasText: signageFileName })
      .count();
    await expect(signageCard).toHaveAttribute(
      "data-advisor-attachment-status",
      "PENDING_REVIEW",
      { timeout: 120_000 },
    );
    await expect(
      signageCard.locator("[data-advisor-attachment-status-label]"),
    ).toHaveText("待核对");
    await expect(
      signageCard.getByRole("link", { name: "查看识别结果" }),
    ).toBeVisible();
    console.log(`CHAT_UPLOAD_RECOGNIZING_SEEN=${recognizingSeen}`);
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-02-attachment-pending-390.png"),
      fullPage: true,
    });

    // 确认前：识别字段还没有进入需求草稿
    const draftBeforeConfirm =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true },
      });
    expect(draftBeforeConfirm.fields).not.toHaveProperty("floorCount");
    expect(draftBeforeConfirm.fields).not.toHaveProperty("floorHeight");

    // 4) 留下未发送文字 → 打开识别结果 → 确认/修正 → 生成需求草稿
    const unsentText = "核对完成后我还要补充预算说明。";
    await textarea.fill(unsentText);
    await signageCard.getByRole("link", { name: "查看识别结果" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/files/${signageFileId}/versions/${signageVersionId}/extractions/${signageExtractionId}$`,
      ),
    );
    const buildingUseField = fieldArticle(page, "建筑用途");
    await expect(buildingUseField).toContainText("来源第 1 页");
    await expect(buildingUseField).toContainText("Building use: Residential");
    await expect(fieldArticle(page, "楼层数量")).toContainText(/Floors:\s*8/);
    await expect(fieldArticle(page, "层高")).toContainText("Floor height: 3.0 m");
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-03-photo-extraction-390.png"),
      fullPage: true,
    });

    async function reviewField(
      label: string,
      action: "CONFIRM" | "CORRECT",
      corrected?: string,
    ) {
      const article = fieldArticle(page, label);
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().includes("/reviews"),
      );
      if (action === "CONFIRM") {
        await article.getByRole("button", { name: "信息正确，确认" }).click();
      } else {
        await article.getByLabel("修改后的资料").fill(corrected ?? "");
        await article.getByRole("button", { name: "修改后确认" }).click();
      }
      const response = await responsePromise;
      expect(response.status(), await response.text()).toBe(201);
    }

    await reviewField("建筑用途", "CONFIRM");
    await reviewField("楼层数量", "CONFIRM");
    await reviewField("层高", "CORRECT", "3.2");

    const draftBeforeGenerate =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true },
      });
    expect(draftBeforeGenerate.fields).not.toHaveProperty("floorCount");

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
    await expect(page).toHaveURL(new RegExp(`${conversationUrl}$`));

    // 返回对话：未发送文字保留、附件状态恢复为已核对、草稿含确认字段
    await expect(page.getByLabel("补充楼栋情况")).toHaveValue(unsentText);
    const signageCardReviewed = attachmentCard(page, signageFileName);
    await expect(signageCardReviewed).toHaveAttribute(
      "data-advisor-attachment-status",
      "REVIEWED",
      { timeout: 60_000 },
    );
    await expect(
      signageCardReviewed.locator("[data-advisor-attachment-status-label]"),
    ).toHaveText("已核对");
    const draftAfterConfirm = await ownerPrisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true },
      },
    );
    expect(draftAfterConfirm.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3.2,
    });
    expect(draftAfterConfirm.fields).not.toHaveProperty("shaftWidthMm");
    const provenance = (
      draftAfterConfirm.fields as {
        fieldProvenance?: Record<string, { kind?: string }>;
      }
    ).fieldProvenance;
    expect(provenance?.floorCount?.kind).toBe("DOCUMENT_CONFIRMED");
    expect(provenance?.floorHeight?.kind).toBe("DOCUMENT_CONFIRMED");
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-04-after-draft-390.png"),
      fullPage: true,
    });

    // 5) 上传 PDF：专业尺寸仍待核实，普通字段确认后变已核对
    const pdfReceipt = await uploadThroughChat({
      page,
      fileName: pdfFileName,
      mimeType: "application/pdf",
      buffer: createLabeledPdf([
        "DEMO_MOCK Guangzhou old-building elevator supplement",
        "Building use: Residential",
        "Floors: 8",
        "Floor height: 3.2 m",
        "Budget: 360000 CNY",
        "Shaft width: 2200 mm",
      ]),
    });
    const pdfCard = attachmentCard(page, pdfFileName);
    await expect(pdfCard).toHaveAttribute(
      "data-advisor-attachment-status",
      "PENDING_REVIEW",
      { timeout: 120_000 },
    );
    await pdfCard.getByRole("link", { name: "查看识别结果" }).click();
    const professionalField = fieldArticle(page, "井道宽度");
    await expect(professionalField).toContainText("待专业人员核实");
    await expect(
      professionalField.getByRole("button", { name: "信息正确，确认" }),
    ).toHaveCount(0);
    await expect(
      professionalField.getByRole("button", { name: "提交修正建议" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-05-pdf-extraction-390.png"),
      fullPage: true,
    });
    for (const label of ["建筑用途", "楼层数量", "层高", "预算上限"]) {
      await reviewField(label, "CONFIRM");
    }
    await page.goto(conversationUrl, { waitUntil: "networkidle" });
    const pdfCardReviewed = attachmentCard(page, pdfFileName);
    await expect(pdfCardReviewed).toHaveAttribute(
      "data-advisor-attachment-status",
      "REVIEWED",
      { timeout: 60_000 },
    );

    // 6) 刷新后状态恢复 + 未发送文字仍在
    await page.reload({ waitUntil: "networkidle" });
    await expect(attachmentCard(page, signageFileName)).toHaveAttribute(
      "data-advisor-attachment-status",
      "REVIEWED",
    );
    await expect(attachmentCard(page, pdfFileName)).toHaveAttribute(
      "data-advisor-attachment-status",
      "REVIEWED",
    );
    await expect(page.getByLabel("补充楼栋情况")).toHaveValue(unsentText);
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-06-after-refresh-390.png"),
      fullPage: true,
    });

    // 7) 模糊照片：不填未知字段，提示手动补充，专业尺寸仍待核实
    const blurryReceipt = await uploadThroughChat({
      page,
      fileName: blurryFileName,
      mimeType: "image/png",
      buffer: createBlurryPhoto(),
    });
    const blurryCard = attachmentCard(page, blurryFileName);
    await expect(blurryCard).toHaveAttribute(
      "data-advisor-attachment-status",
      "NEEDS_MANUAL",
      { timeout: 120_000 },
    );
    await expect(
      blurryCard.locator("[data-advisor-attachment-status-label]"),
    ).toHaveText("需手动补充");
    await expect(blurryCard).toContainText("没有识别到可用字段");
    const draftAfterBlurry = await ownerPrisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId },
        orderBy: [{ version: "desc" }, { id: "desc" }],
        select: { fields: true },
      },
    );
    expect(draftAfterBlurry.fields).not.toHaveProperty("shaftWidthMm");
    expect(
      (draftAfterBlurry.fields as { floorCount?: number }).floorCount,
    ).toBe(8);
    await page.screenshot({
      path: path.join(screenshotRoot, "chat-07-blurry-needs-manual-390.png"),
      fullPage: true,
    });
    await blurryCard.getByRole("link", { name: "查看识别结果" }).click();
    await expect(
      page.getByText(/当前识别版本没有结构化字段/),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText("井道宽度");

    // 8) 跨项目文件不可读取
    const otherProjectResponse = await context.request.post("/api/projects", {
      data: {
        name: `DEMO_MOCK 聊天上传对照 ${suffix.toUpperCase()}`,
        address: "中国广东省广州市越秀区 DEMO_MOCK 聊天上传对照地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(otherProjectResponse.status()).toBe(201);
    const otherProjectId = (
      (await otherProjectResponse.json()) as { project: { id: string } }
    ).project.id;
    const crossRead = await context.request.get(
      `/api/projects/${otherProjectId}/files/${signageFileId}` +
        `/versions/${signageVersionId}/extractions/${signageExtractionId}`,
    );
    expect(crossRead.status()).toBe(404);
    await page.goto(
      `/projects/${otherProjectId}/files/${signageFileId}` +
        `/versions/${signageVersionId}/extractions/${signageExtractionId}`,
      { waitUntil: "networkidle" },
    );
    await expect(page.getByText("页面不存在")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(signageFileName);
    console.log(`CHAT_UPLOAD_BLURRY_EXTRACTION_ID=${blurryReceipt.extractionId}`);

    // 9) 桌面视图：角色配色与附件卡仍清晰
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(conversationUrl, { waitUntil: "networkidle" });
    await expect(attachmentCard(page, signageFileName)).toBeVisible();
    await expect(attachmentCard(page, pdfFileName)).toBeVisible();
    const desktopUser = page.locator('[data-advisor-message-role="USER"]').last();
    const desktopAdvisor = page
      .locator('[data-advisor-message-role="ASSISTANT"]')
      .last();
    await expect(desktopUser.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(230, 237, 252)");
    await expect(desktopAdvisor.locator("[data-advisor-message-bubble]")).toHaveCSS("background-color", "rgb(238, 240, 242)");
    await expect(desktopUser.locator("[data-advisor-message-sender]")).toHaveText(
      "你",
    );
    await expect(
      desktopAdvisor.locator("[data-advisor-message-sender]"),
    ).toHaveText("AI 顾问");
    const desktopLabelGaps = await messageLabelGaps(page);
    expect(desktopLabelGaps.length).toBeGreaterThan(0);
    for (const gap of desktopLabelGaps) {
      expect(gap).toBeGreaterThanOrEqual(3);
    }
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(desktopOverflow).toBeLessThanOrEqual(0);

    await page.screenshot({
      path: path.join(screenshotRoot, "chat-08-desktop-1440.png"),
      fullPage: true,
    });
  } finally {
    await context.close().catch(() => undefined);
    await ownerPrisma.$disconnect();
  }
});
