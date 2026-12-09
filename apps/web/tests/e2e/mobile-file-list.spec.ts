import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createSyntheticPdf(label: string): Buffer {
  const lines = [
    "DEMO_MOCK Guangzhou old-building elevator supplement",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    `Document: ${label}`,
  ];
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

async function signIn(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function signOut(request: APIRequestContext): Promise<void> {
  const response = await request.post("/api/auth/sign-out", { data: {} });
  expect(response.status(), await response.text()).toBe(200);
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

async function uploadPdf(input: {
  page: Page;
  filename: string;
  label: string;
}): Promise<{
  extractionId: string;
  fileVersion: { fileId: string; id: string; recognitionStatus: string };
}> {
  await input.page.getByLabel("选择文件").setInputFiles({
    name: input.filename,
    mimeType: "application/pdf",
    buffer: createSyntheticPdf(input.label),
  });
  const uploadResponsePromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await input.page.getByRole("button", { name: "上传并识别" }).click();
  const response = await uploadResponsePromise;
  expect(response.status(), await response.text()).toBe(201);
  const receipt = (await response.json()) as {
    extractionId: string;
    fileVersion: { fileId: string; id: string; recognitionStatus: string };
  };
  await expect(input.page.getByText(/上传成功/).first()).toBeVisible();
  return receipt;
}

async function waitForWorkerCompletion(input: {
  page: Page;
  ownerPrisma: PrismaClient;
  projectId: string;
  receipt: {
    extractionId: string;
    fileVersion: { fileId: string; id: string };
  };
}): Promise<void> {
  const extractionPath =
    `/api/projects/${input.projectId}/files/` +
    `${input.receipt.fileVersion.fileId}/versions/` +
    `${input.receipt.fileVersion.id}/extractions/` +
    input.receipt.extractionId;
  await expect
    .poll(
      async () => {
        const response = await input.page.request.get(extractionPath);
        if (!response.ok()) {
          return -1;
        }
        const body = (await response.json()) as {
          extraction: { status: string };
        };
        return body.extraction.status;
      },
      { timeout: 120_000 },
    )
    .toBe("COMPLETED");

  const persisted = await input.ownerPrisma.fileVersion.findUniqueOrThrow({
    where: { id: input.receipt.fileVersion.id },
    select: {
      recognitionStatus: true,
      extractions: {
        select: { id: true, status: true },
      },
    },
  });
  expect(persisted.recognitionStatus).toBe("COMPLETED");
  expect(persisted.extractions).toHaveLength(1);
  expect(persisted.extractions[0]).toMatchObject({
    id: input.receipt.extractionId,
    status: "COMPLETED",
  });
}

test("mobile file cards and real supplemental upload stay isolated", async ({
  page,
}) => {
  test.setTimeout(900_000);
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(30_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/mobile-file-list",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 手机端资料列表 ${suffix}`;
  const checklistLabel = `DEMO_MOCK 手机端补件资料 ${suffix}`;
  const firstFilename =
    `DEMO_MOCK_广州市越秀区旧楼加装电梯井道尺寸与结构补充资料_` +
    `客户确认版_${suffix}_第一份.pdf`;
  const secondFilename =
    `DEMO_MOCK_旧楼加装电梯现场复核照片说明及井道剖面补充资料_` +
    `客户补充版_${suffix}_第二份.pdf`;
  let projectId = "";
  let projectCode = "";
  let checklistItemId = "";
  let filePageUrl = "";

  try {
    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 手机端资料地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const project = (
      (await projectResponse.json()) as {
        project: { id: string; projectCode: string };
      }
    ).project;
    projectId = project.id;
    projectCode = project.projectCode;

    const conversationResponse = await page.request.post(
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
    const messageResponse = await page.request.post(
      `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
      {
        data: {
          content:
            "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
        },
      },
    );
    expect(messageResponse.status(), await messageResponse.text()).toBe(201);
    const requirementVersion = (
      (await messageResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const confirmResponse = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirementVersion } },
    );
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
    const confirmedVersion = (
      (await confirmResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const selectionResponse = await page.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion: confirmedVersion } },
    );
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    const handoffResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 手机端资料列表验收交接。",
          budgetConcern: "DEMO_MOCK 等待客户补充资料。",
        },
      },
    );
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const salesUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification = await ownerPrisma.userRole.findFirst({
      where: {
        userId: salesUser.id,
        roleId: qualificationRole.id,
        scope: "GLOBAL",
        projectId: null,
      },
      select: { id: true },
    });
    if (!existingQualification) {
      const qualificationResponse = await page.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: salesUser.id } },
      );
      expect(
        qualificationResponse.status(),
        await qualificationResponse.text(),
      ).toBe(201);
    }
    const assignmentResponse = await page.request.post(
      "/api/admin/sales/assignments",
      {
        data: { projectId, handoffId, salesUserId: salesUser.id },
      },
    );
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const appointmentResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-appointments`,
      {
        data: {
          projectId,
          handoffId,
          proposedAt: new Date(
            Date.now() + 2 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(
      appointmentResponse.status(),
      await appointmentResponse.text(),
    ).toBe(201);
    const appointmentId = (
      (await appointmentResponse.json()) as {
        appointmentId: string;
      }
    ).appointmentId;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const appointmentConfirmResponse = await page.request.post(
      `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
      {
        data: { projectId, appointmentId, action: "CONFIRM" },
      },
    );
    expect(
      appointmentConfirmResponse.status(),
      await appointmentConfirmResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const attendanceResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance`,
      {
        data: {
          projectId,
          handoffId,
          appointmentId,
          arrivedAt: new Date().toISOString(),
          pendingMaterials: checklistLabel,
          nextStep: "DEMO_MOCK 等待客户补充资料。",
        },
      },
    );
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendanceId = (
      (await attendanceResponse.json()) as {
        attendanceId: string;
      }
    ).attendanceId;
    const checklistResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: { projectId, handoffId, attendanceId, label: checklistLabel },
      },
    );
    expect(
      checklistResponse.status(),
      await checklistResponse.text(),
    ).toBe(201);
    checklistItemId = (
      (await checklistResponse.json()) as { itemId: string }
    ).itemId;
    await signOut(page.request);

    const filteredProjectsUrl =
      `/projects?q=${encodeURIComponent(projectCode)}&status=DRAFT`;
    const uploadReceipts: Array<{
      extractionId: string;
      fileVersion: { fileId: string; id: string };
      filename: string;
    }> = [];

    for (const viewportWidth of [360, 390]) {
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      await signIn(page.request, customerUsername, customerPassword);
      await page.goto(filteredProjectsUrl);
      const projectCard = page.locator(`[data-project-id="${projectId}"]`);
      await expect(projectCard).toBeVisible();
      await projectCard.click();
      await page.goto(
        `/projects/${projectId}?returnTo=${encodeURIComponent(
          filteredProjectsUrl,
        )}#survey-checklist`,
      );
      const uploadLink = page.locator("[data-checklist-upload-link]");
      await expect(uploadLink).toBeVisible();
      await uploadLink.click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}/files\\?`),
      );
      filePageUrl = page.url();

      if (viewportWidth === 360) {
        await expect(
          page.locator('[data-file-list-empty="NO_FILES"]'),
        ).toBeVisible();
        await expect(page.locator("[data-mobile-file-card]")).toHaveCount(0);
        await expectNoPageOverflow(page);
      }

      const filename =
        viewportWidth === 360 ? firstFilename : secondFilename;
      const receipt = await uploadPdf({
        page,
        filename,
        label: `${projectName} ${viewportWidth}`,
      });
      uploadReceipts.push({
        extractionId: receipt.extractionId,
        fileVersion: receipt.fileVersion,
        filename,
      });
      await waitForWorkerCompletion({
        page,
        ownerPrisma,
        projectId,
        receipt,
      });
      await page.reload();

      const mobileCard = page
        .locator("[data-mobile-file-card]")
        .filter({ hasText: filename });
      await expect(mobileCard).toBeVisible();
      await expect(
        page.locator("[data-file-table]"),
      ).toBeHidden();
      await expect(mobileCard).toContainText("当前版本");
      await expect(mobileCard).toContainText("v1");
      await expect(mobileCard).toContainText("基础校验");
      await expect(mobileCard).toContainText("校验通过");
      await expect(mobileCard).toContainText("病毒扫描");
      await expect(mobileCard).toContainText("未发现威胁");
      await expect(mobileCard).toContainText("完整性");
      await expect(mobileCard).toContainText("完整性已核验");
      await expect(
        mobileCard.locator("[data-file-recognition-status]"),
      ).toContainText("已识别");
      const cardMetrics = await mobileCard.evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }));
      expect(cardMetrics.scrollWidth).toBeLessThanOrEqual(
        cardMetrics.clientWidth + 1,
      );
      await expectNoPageOverflow(page);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-01-uploaded-mobile-card.png`,
        ),
        fullPage: true,
      });

      await mobileCard.getByRole("link", { name: "打开文件详情" }).click();
      await expect(
        page.getByRole("heading", { name: filename }),
      ).toBeVisible();
      await expect(page.getByText("版本 1").first()).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(filePageUrl);
      await page.getByRole("link", { name: "返回待补清单" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}\\?returnTo=`),
      );
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        filteredProjectsUrl,
      );
      expect(new URL(page.url()).hash).toBe("#survey-checklist");
      await expect(
        page.locator("#survey-checklist").getByText("待补", {
          exact: true,
        }),
      ).toBeVisible();
      const checklist = await ownerPrisma.surveyAttendanceChecklistItem
        .findUniqueOrThrow({
          where: { id: checklistItemId },
          select: { status: true, receivedAt: true },
        });
      expect(checklist).toEqual({ status: "PENDING", receivedAt: null });

      await page
        .getByRole("link", { name: "← 返回项目列表" })
        .click();
      await expect(page).toHaveURL(
        new RegExp(
          `/projects\\?q=${encodeURIComponent(
            projectCode,
          )}&status=DRAFT$`,
        ),
      );
      await expect(
        page.locator('input[name="q"]'),
      ).toHaveValue(projectCode);
      await expect(page.locator('select[name="status"]')).toHaveValue(
        "DRAFT",
      );
      await signOut(page.request);
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(filePageUrl);
    await expect(page.locator("[data-file-table]")).toBeVisible();
    await expect(
      page.locator("[data-mobile-file-card]").first(),
    ).toBeHidden();
    for (const receipt of uploadReceipts) {
      const row = page
        .locator(`[data-file-table] [data-file-id="${receipt.fileVersion.fileId}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText(receipt.filename);
      await expect(row).toContainText("v1");
      await expect(row).toContainText("校验通过");
      await expect(row).toContainText("未发现威胁");
      await expect(row).toContainText("完整性已核验");
      await expect(row).toContainText("已识别");
    }
    await expectNoPageOverflow(page);
    await page.screenshot({
      path: path.join(screenshotRoot, "desktop-02-file-table.png"),
      fullPage: true,
    });
    await signOut(page.request);

    console.log(`MOBILE_FILE_PROJECT_ID=${projectId}`);
    console.log(`MOBILE_FILE_PROJECT_CODE=${projectCode}`);
    console.log(
      `MOBILE_FILE_IDS=${uploadReceipts
        .map((receipt) => receipt.fileVersion.fileId)
        .join(",")}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
  }
});
