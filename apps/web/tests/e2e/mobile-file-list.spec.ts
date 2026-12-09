import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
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
    "Shaft width: 2200 mm",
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

async function createSyntheticUser(
  ownerPrisma: PrismaClient,
  input: {
    name: string;
    password: string;
    username: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@dev.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
  });
  await ownerPrisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      password: await hashPassword(input.password),
      userId,
    },
  });
  return userId;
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
}): Promise<{
  fields: Array<{
    id: string;
    fieldKey: string;
    fieldLabel: string;
    fieldClassification: string;
    originalRawValue: unknown;
    unit: string | null;
    sourceText: string | null;
    pageNumber: number | null;
  }>;
}> {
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
  const response = await input.page.request.get(extractionPath);
  expect(response.status(), await response.text()).toBe(200);
  const body = (await response.json()) as {
    extraction: {
      fields: Array<{
        id: string;
        fieldKey: string;
        fieldLabel: string;
        fieldClassification: string;
        originalRawValue: unknown;
        unit: string | null;
        sourceText: string | null;
        pageNumber: number | null;
      }>;
    };
  };
  return { fields: body.extraction.fields };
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
  const salesOtherUsername = requiredEnv("E2E_SALES_OTHER_USERNAME");
  const salesOtherPassword = requiredEnv("E2E_SALES_OTHER_PASSWORD");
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
  const conflictingProjectId = randomUUID();
  const reviewerUsername =
    `mobile_revision_reviewer_${suffix.toLowerCase()}`;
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
  let customerRoleId = "";
  let fileConfirmPermissionRevoked = false;
  let oldQuoteDraftVersionId = "";
  let oldQuotePublicationId = "";

  try {
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 手机端换版报价审核员",
      password: customerPassword,
      username: reviewerUsername,
    });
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
    const reviewerAssignmentResponse = await page.request.post(
      `/api/admin/projects/${projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: reviewerUserId,
        },
      },
    );
    expect(
      reviewerAssignmentResponse.status(),
      await reviewerAssignmentResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const oldDraftResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote`,
      {
        data: {
          projectId,
          handoffId,
          scope: "DEMO_MOCK 旧版客户报价公开范围。",
          lines: [
            {
              category: "EQUIPMENT",
              description: "DEMO_MOCK 旧版设备",
              amountYuan: "440000.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 旧版安装",
              amountYuan: "70000.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 旧版井道",
              amountYuan: "35000.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 旧版税费",
              amountYuan: "12000.00",
            },
          ],
        },
      },
    );
    expect(
      oldDraftResponse.status(),
      await oldDraftResponse.text(),
    ).toBe(201);
    oldQuoteDraftVersionId = (
      (await oldDraftResponse.json()) as { versionId: string }
    ).versionId;
    const oldSubmitResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote/submit`,
      {
        data: {
          projectId,
          handoffId,
          draftVersionId: oldQuoteDraftVersionId,
        },
      },
    );
    expect(
      oldSubmitResponse.status(),
      await oldSubmitResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, reviewerUsername, customerPassword);
    const oldReviewResponse = await page.request.post(
      `/api/admin/quote-reviews/${oldQuoteDraftVersionId}`,
      {
        data: {
          projectId,
          versionId: oldQuoteDraftVersionId,
          decision: "APPROVED",
        },
      },
    );
    expect(
      oldReviewResponse.status(),
      await oldReviewResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const oldPublishResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote/publish`,
      {
        data: {
          projectId,
          handoffId,
          versionId: oldQuoteDraftVersionId,
          validUntil: new Date(
            Date.now() + 14 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(
      oldPublishResponse.status(),
      await oldPublishResponse.text(),
    ).toBe(200);
    oldQuotePublicationId = (
      (await oldPublishResponse.json()) as {
        publicationId: string;
      }
    ).publicationId;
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
      const extractionDetail = await waitForWorkerCompletion({
        page,
        ownerPrisma,
        projectId,
        receipt,
      });
      await page.reload();
      const ordinaryField = extractionDetail.fields
        .filter(
          (field) =>
            field.fieldClassification === "ORDINARY" &&
            !!field.sourceText,
        )
        .sort(
          (left, right) =>
            (right.sourceText?.length ?? 0) -
            (left.sourceText?.length ?? 0),
        )[0];
      expect(ordinaryField).toBeDefined();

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
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        "checklist",
      );
      expect(new URL(page.url()).searchParams.get("returnQ")).toBe(
        projectCode,
      );
      expect(new URL(page.url()).searchParams.get("returnStatus")).toBe(
        "DRAFT",
      );
      await expect(
        page.getByRole("heading", { name: filename }),
      ).toBeVisible();
      await expect(page.getByText("版本 1").first()).toBeVisible();
      const extractionLink = page.getByRole("link", {
        name: "查看最新识别结果",
      });
      await extractionLink.click();
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        "checklist",
      );
      expect(new URL(page.url()).searchParams.get("returnQ")).toBe(
        projectCode,
      );
      expect(new URL(page.url()).searchParams.get("returnStatus")).toBe(
        "DRAFT",
      );
      const ordinaryFieldCard = page.locator(
        `[data-extraction-field-id="${ordinaryField!.id}"]`,
      );
      await ordinaryFieldCard.scrollIntoViewIfNeeded();
      await expect(ordinaryFieldCard).toBeVisible();
      await expect(
        ordinaryFieldCard.getByRole("heading", {
          name: ordinaryField!.fieldLabel,
          exact: true,
        }),
      ).toBeVisible();
      await expect(ordinaryFieldCard).toContainText(
        typeof ordinaryField!.originalRawValue === "string"
          ? ordinaryField!.originalRawValue
          : String(ordinaryField!.originalRawValue),
      );
      await expect(ordinaryFieldCard).toContainText("来源原文");
      await expect(ordinaryFieldCard).toContainText(
        ordinaryField!.sourceText!,
      );
      await expectNoPageOverflow(page);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-02-recognition-field.png`,
        ),
      });

      const reviewResponsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response
            .url()
            .endsWith(`/fields/${ordinaryField!.id}/reviews`) &&
          response.url().includes(
            `/extractions/${receipt.extractionId}/fields/`,
          ),
      );
      if (viewportWidth === 360) {
        await ordinaryFieldCard
          .getByRole("button", { name: "信息正确，确认" })
          .click();
      } else {
        await ordinaryFieldCard
          .getByLabel("修改后的资料")
          .fill("520000");
        await ordinaryFieldCard
          .getByRole("button", { name: "修改后确认" })
          .click();
      }
      const reviewResponse = await reviewResponsePromise;
      expect(reviewResponse.status(), await reviewResponse.text()).toBe(
        201,
      );
      await expect(
        ordinaryFieldCard.getByText("资料状态已保存。"),
      ).toBeVisible();
      await expect(ordinaryFieldCard).toContainText("客户已确认");
      if (viewportWidth === 360) {
        await expect(ordinaryFieldCard).toContainText("确认资料");
      } else {
        await expect(ordinaryFieldCard).toContainText(
          "修改为：520000 CNY",
        );
      }
      await ordinaryFieldCard.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-02-field-reviewed.png`,
        ),
      });

      const professionalField = extractionDetail.fields.find(
        (field) =>
          field.fieldClassification === "PROFESSIONAL" &&
          !!field.sourceText,
      );
      expect(professionalField).toBeDefined();
      const professionalFieldCard = page.locator(
        `[data-extraction-field-id="${professionalField!.id}"]`,
      );
      await professionalFieldCard.scrollIntoViewIfNeeded();
      await expect(professionalFieldCard).toContainText("专业工程信息");
      await expect(professionalFieldCard).toContainText(
        "待专业人员核实",
      );
      await expect(
        professionalFieldCard.getByRole("button", {
          name: "信息正确，确认",
        }),
      ).toHaveCount(0);
      await expect(
        professionalFieldCard.getByRole("button", {
          name: "标记为不准确",
        }),
      ).toHaveCount(0);
      await professionalFieldCard
        .getByLabel("提交修正建议")
        .fill("2250");
      const professionalResponsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response
            .url()
            .endsWith(`/fields/${professionalField!.id}/reviews`),
      );
      await professionalFieldCard
        .getByRole("button", { name: "提交修正建议" })
        .click();
      const professionalResponse = await professionalResponsePromise;
      expect(
        professionalResponse.status(),
        await professionalResponse.text(),
      ).toBe(201);
      await expect(
        professionalFieldCard.getByText(
          "修正建议已提交，仍需专业人员核实。",
        ),
      ).toBeVisible();
      await expect(professionalFieldCard).toContainText(
        "待专业人员核实",
      );

      await page.reload();
      const reloadedOrdinaryField = page.locator(
        `[data-extraction-field-id="${ordinaryField!.id}"]`,
      );
      await reloadedOrdinaryField.scrollIntoViewIfNeeded();
      await expect(reloadedOrdinaryField).toContainText("客户已确认");
      await expect(reloadedOrdinaryField).toContainText("文件识别结果");
      await expect(reloadedOrdinaryField).toContainText("来源原文");
      await expect(reloadedOrdinaryField).toContainText(
        ordinaryField!.sourceText!,
      );
      if (viewportWidth === 360) {
        await expect(reloadedOrdinaryField).toContainText("确认资料");
      } else {
        await expect(reloadedOrdinaryField).toContainText(
          "修改为：520000 CNY",
        );
      }
      const reloadedProfessionalField = page.locator(
        `[data-extraction-field-id="${professionalField!.id}"]`,
      );
      await reloadedProfessionalField.scrollIntoViewIfNeeded();
      await expect(reloadedProfessionalField).toContainText(
        "待专业人员核实",
      );
      await expect(reloadedProfessionalField).toContainText(
        "修改为：2250 mm",
      );
      await expectNoPageOverflow(page);
      await reloadedProfessionalField.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-03-professional-reviewed.png`,
        ),
      });

      const persistedOrdinary =
        await ownerPrisma.extractionField.findUniqueOrThrow({
          where: { id: ordinaryField!.id },
          include: {
            reviews: {
              orderBy: { reviewSequence: "asc" },
            },
          },
        });
      expect(persistedOrdinary.reviews).toHaveLength(1);
      expect(persistedOrdinary.reviews[0]).toMatchObject({
        action: viewportWidth === 360 ? "CONFIRM" : "CORRECT",
        statusAfterReview: "CUSTOMER_CONFIRMED",
      });
      const persistedProfessional =
        await ownerPrisma.extractionField.findUniqueOrThrow({
          where: { id: professionalField!.id },
          include: { reviews: true },
        });
      expect(persistedProfessional.reviews).toHaveLength(1);
      expect(persistedProfessional.reviews[0]).toMatchObject({
        action: "CORRECT",
        statusAfterReview: "PENDING_VERIFICATION",
      });

      await page.getByRole("link", { name: "← 返回文件详情" }).click();
      await expect(page).toHaveURL(new RegExp(`/files/${receipt.fileVersion.fileId}\\?`));
      await page.getByRole("link", { name: "← 返回文件列表" }).click();
      await expect(page).toHaveURL(filePageUrl.replace(/#.*$/, ""));
      await page.getByRole("link", { name: "返回待补清单" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}\\?returnTo=`),
      );
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        filteredProjectsUrl,
      );
      expect(new URL(page.url()).hash).toBe("#survey-checklist");
      await expect(page.locator("#survey-checklist")).toBeInViewport();
      await expect(
        page.locator("#survey-checklist").getByText("待补", {
          exact: true,
        }),
      ).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-03-returned-checklist.png`,
        ),
      });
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
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-04-project-list-restored.png`,
        ),
      });

      await signOut(page.request);
    }

    const firstReceipt = uploadReceipts[0];
    const secondReceipt = uploadReceipts[1];
    if (!firstReceipt || !secondReceipt) {
      throw new Error("Two uploaded file receipts are required.");
    }
    await signIn(page.request, customerUsername, customerPassword);
    const directExtractionPath =
      `/projects/${projectId}/files/${firstReceipt.fileVersion.fileId}` +
      `/versions/${firstReceipt.fileVersion.id}/extractions/` +
      firstReceipt.extractionId;
    await page.goto(directExtractionPath);
    await expect(
      page.getByRole("link", { name: "← 返回文件详情" }),
    ).toHaveAttribute(
      "href",
      `/projects/${projectId}/files/${firstReceipt.fileVersion.fileId}`,
    );
    await page.goto(`/projects/${projectId}/files/${firstReceipt.fileVersion.fileId}`);
    await expect(
      page.getByRole("link", { name: "← 返回文件列表" }),
    ).toHaveAttribute("href", `/projects/${projectId}/files`);

    const deniedField =
      await ownerPrisma.extractionField.findFirstOrThrow({
        where: {
          extractionId: firstReceipt.extractionId,
          fieldKey: "budgetMax",
        },
        include: { reviews: true },
      });
    const deniedReviewCountBefore = deniedField.reviews.length;
    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    customerRoleId = customerRole.id;
    await page.goto(directExtractionPath);
    const deniedFieldCard = page.locator(
      `[data-extraction-field-id="${deniedField.id}"]`,
    );
    await deniedFieldCard.getByLabel("修改后的资料").fill("510000");
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRoleId,
        permissionCode: "file.confirm",
      },
    });
    fileConfirmPermissionRevoked = true;
    const deniedResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/fields/${deniedField.id}/reviews`),
    );
    await deniedFieldCard
      .getByRole("button", { name: "修改后确认" })
      .click();
    const deniedResponse = await deniedResponsePromise;
    expect(deniedResponse.status()).toBe(403);
    expect(await deniedResponse.json()).toMatchObject({
      error: { code: "PROJECT_ACCESS_DENIED" },
    });
    await expect(
      page.getByText("当前账号无权访问该项目。").first(),
    ).toBeVisible();
    const deniedReviewCountAfter =
      await ownerPrisma.extractionFieldReview.count({
        where: { extractionFieldId: deniedField.id },
      });
    expect(deniedReviewCountAfter).toBe(deniedReviewCountBefore);
    await page.reload();
    const reloadedDeniedField = page.locator(
      `[data-extraction-field-id="${deniedField.id}"]`,
    );
    await reloadedDeniedField.scrollIntoViewIfNeeded();
    await expect(reloadedDeniedField).toContainText("文件识别结果");
    await expect(reloadedDeniedField).toContainText("来源原文");
    await expect(reloadedDeniedField).toContainText("历史记录");
    await expect(reloadedDeniedField).toContainText("确认资料");
    await expect(
      reloadedDeniedField.getByRole("button", {
        name: "信息正确，确认",
      }),
    ).toHaveCount(0);
    await expect(
      reloadedDeniedField.getByRole("button", {
        name: "修改后确认",
      }),
    ).toHaveCount(0);
    await expect(
      reloadedDeniedField.getByRole("button", {
        name: "标记为不准确",
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "提交修正建议" }),
    ).toHaveCount(0);
    await expect(
      page.getByLabel("提交修正建议"),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "← 返回文件详情" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "当前账号没有项目级资料确认权限，识别值、来源原文和历史记录仅可查看。",
      ).first(),
    ).toBeVisible();
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: customerRoleId,
          permissionCode: "file.confirm",
        },
      },
      create: {
        roleId: customerRoleId,
        permissionCode: "file.confirm",
      },
      update: {},
    });
    fileConfirmPermissionRevoked = false;

    const pageLevelProjectListReturn =
      `/projects?q=${encodeURIComponent(projectCode)}&status=DRAFT`;
    await page.goto(
      `/projects/${projectId}/files?projectId=${conflictingProjectId}` +
        "&returnTo=checklist" +
        `&returnQ=${encodeURIComponent(projectCode)}` +
        "&returnStatus=DRAFT",
    );
    const checklistReturnLink = page.getByRole("link", {
      name: "返回待补清单",
    });
    await expect(checklistReturnLink).toHaveAttribute(
      "href",
      `/projects/${projectId}?returnTo=${encodeURIComponent(
        pageLevelProjectListReturn,
      )}#survey-checklist`,
    );
    await checklistReturnLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}\\?returnTo=`),
    );
    expect(new URL(page.url()).pathname).toBe(`/projects/${projectId}`);
    expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
      pageLevelProjectListReturn,
    );
    expect(new URL(page.url()).hash).toBe("#survey-checklist");
    await expect(page.locator("#survey-checklist")).toBeInViewport();

    const diffUrl =
      `/projects/${projectId}/files/diff?baseline=` +
      `${encodeURIComponent(secondReceipt.extractionId)}&comparison=` +
      `${encodeURIComponent(firstReceipt.extractionId)}&view=ALL&review=ALL`;
    await page.goto(diffUrl);
    await expect(
      page.getByRole("heading", { name: "识别字段差异清单" }),
    ).toBeVisible();
    const diffSource = page.getByRole("link", { name: "查看来源" }).first();
    await diffSource.click();
    const diffReturn = page.locator("[data-diff-return]");
    await expect(diffReturn).toBeVisible();
    await expect(diffReturn).toHaveAttribute("href", /view=ALL/);
    await diffReturn.click();
    await expect(page).toHaveURL(/\/files\/diff\?/);
    await expect(page).toHaveURL(/view=ALL/);
    await expect(page).toHaveURL(/field=/);
    await signOut(page.request);

    await signIn(page.request, salesOtherUsername, salesOtherPassword);
    await page.goto(directExtractionPath);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await signOut(page.request);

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

    const oldConfirmedRequirement =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: {
          projectId,
          status: "CUSTOMER_CONFIRMED",
        },
        orderBy: { version: "desc" },
        select: { id: true, version: true, status: true },
      });
    const oldSelectionRun =
      await ownerPrisma.selectionRun.findFirstOrThrow({
        where: {
          projectId,
          requirementId: oldConfirmedRequirement.id,
          status: "COMPLETED",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, requirementId: true, status: true },
      });
    const oldHandoff = await ownerPrisma.salesHandoff.findFirstOrThrow({
      where: {
        projectId,
        boundRequirementId: oldConfirmedRequirement.id,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        assignedToId: true,
        boundRequirementId: true,
        boundSelectionRunId: true,
      },
    });
    const oldChecklistSnapshot =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: checklistItemId },
        select: {
          id: true,
          attendanceId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      });

    const draftOrdinaryFields =
      await ownerPrisma.extractionField.findMany({
        where: {
          extractionId: secondReceipt.extractionId,
          fieldClassification: "ORDINARY",
        },
        select: {
          id: true,
          fieldKey: true,
          sourceText: true,
        },
      });
    const draftBudgetField = draftOrdinaryFields.find(
      (field) => field.fieldKey === "budgetMax",
    );
    expect(draftBudgetField).toBeDefined();
    const remainingOrdinaryFields = draftOrdinaryFields.filter(
      (field) => field.id !== draftBudgetField!.id,
    );
    expect(remainingOrdinaryFields.length).toBeGreaterThan(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const extractionWithReturn =
      `/projects/${projectId}/files/${secondReceipt.fileVersion.fileId}` +
      `/versions/${secondReceipt.fileVersion.id}/extractions/` +
      `${secondReceipt.extractionId}?returnTo=checklist` +
      `&returnQ=${encodeURIComponent(projectCode)}` +
      "&returnStatus=DRAFT";
    await page.goto(extractionWithReturn);
    const requirementButton = page.getByRole("button", {
      name: "用已确认资料生成需求草稿",
    });
    await requirementButton.scrollIntoViewIfNeeded();
    await expect(requirementButton).toBeDisabled();
    await expect(
      page.getByText("请先逐项确认或修正普通资料字段。").first(),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-05-requirement-blocked.png",
      ),
    });

    for (const field of remainingOrdinaryFields) {
      const card = page.locator(
        `[data-extraction-field-id="${field.id}"]`,
      );
      await card.scrollIntoViewIfNeeded();
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith(`/fields/${field.id}/reviews`),
      );
      await card
        .getByRole("button", { name: "信息正确，确认" })
        .click();
      const response = await responsePromise;
      expect(response.status(), await response.text()).toBe(201);
      await expect(card).toContainText("客户已确认");
    }

    await expect(requirementButton).toBeEnabled();
    const generateResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/requirements/from-extraction`),
    );
    await requirementButton.click();
    const generateResponse = await generateResponsePromise;
    expect(
      generateResponse.status(),
      await generateResponse.text(),
    ).toBe(201);
    const generated = (await generateResponse.json()) as {
      advisorPath: string;
      requirement: {
        id: string;
        version: number;
        professionalReviewRequired: boolean;
        fields: {
          budgetMax?: number;
          shaftWidthMm?: number;
          fieldSources?: Record<string, string>;
        };
      };
    };
    expect(generated.requirement.fields.budgetMax).toBe(520000);
    expect(generated.requirement.fields.shaftWidthMm).toBeUndefined();
    expect(generated.requirement.professionalReviewRequired).toBe(true);
    expect(
      generated.requirement.fields.fieldSources
        ?._professionalFieldsPending,
    ).toBe("1");

    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );
    await expect(
      page.getByText(
        `版本 ${generated.requirement.version} · 客户确认不替代工程专业审核`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByLabel("参考预算上限（元）")).toHaveValue(
      "520000",
    );
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-06-generated-requirement.png",
      ),
      fullPage: true,
    });

    await page.reload();
    await expect(
      page.getByText(
        `版本 ${generated.requirement.version} · 客户确认不替代工程专业审核`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByLabel("参考预算上限（元）")).toHaveValue(
      "520000",
    );

    await page.goto(`/projects/${projectId}`);
    await expect(
      page.getByText("需求已更新，需要重新生成初步方案").first(),
    ).toBeVisible();
    await expect(
      page.getByText("补充需求信息").first(),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "初步推荐历史" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "提交销售交接" }),
    ).toBeDisabled();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-07-revised-requirement-stale-selection.png",
      ),
      fullPage: true,
    });

    await page.goto(generated.advisorPath);
    await page.getByLabel("是否允许外装").selectOption("true");
    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/requirements`),
    );
    await page.getByRole("button", { name: "保存修改" }).click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);
    await expect(
      page.getByText("需求修改已保存。", { exact: true }),
    ).toBeVisible();

    const confirmResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/requirements/confirm`),
    );
    await page.getByRole("button", { name: "确认需求" }).click();
    const revisionConfirmResponse = await confirmResponsePromise;
    expect(
      revisionConfirmResponse.status(),
      await revisionConfirmResponse.text(),
    ).toBe(
      200,
    );
    await expect(
      page.getByText(
        "需求已由客户确认。工程条件仍需专业审核。",
        { exact: true },
      ),
    ).toBeVisible();

    const selectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/selection-runs`),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const revisionSelectionResponse = await selectionResponsePromise;
    expect(
      revisionSelectionResponse.status(),
      await revisionSelectionResponse.text(),
    ).toBe(201);
    await page.waitForURL(new RegExp(`/projects/${projectId}$`));
    await expect(
      page.getByRole("heading", { name: "初步推荐历史" }),
    ).toBeVisible();

    const newRequirement =
      await ownerPrisma.buildingRequirement.findFirstOrThrow({
        where: { projectId, status: "CUSTOMER_CONFIRMED" },
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          status: true,
        },
      });
    const newSelectionRun =
      await ownerPrisma.selectionRun.findFirstOrThrow({
        where: {
          projectId,
          requirementId: newRequirement.id,
          status: "COMPLETED",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, requirementId: true, status: true },
      });

    const handoffSummary =
      `DEMO_MOCK 换版后交接 v${newRequirement.version}`;
    await page
      .getByLabel("需求与推荐摘要")
      .fill(handoffSummary);
    await page
      .getByLabel("预算异议或待沟通事项（可选）")
      .fill("DEMO_MOCK 客户预算上限 520000 CNY");
    const handoffResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/sales-handoff`),
    );
    await page
      .getByRole("button", { name: "提交销售交接" })
      .click();
    const revisionHandoffResponse = await handoffResponsePromise;
    expect(
      revisionHandoffResponse.status(),
      await revisionHandoffResponse.text(),
    ).toBe(201);
    await expect(
      page.getByText(
        "销售交接已提交，本条记录不共享差异核对事项。",
        { exact: true },
      ),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByText(handoffSummary)).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-08-revised-requirement-handoff.png",
      ),
      fullPage: true,
    });

    const newHandoff = await ownerPrisma.salesHandoff.findFirstOrThrow({
      where: {
        projectId,
        boundRequirementId: newRequirement.id,
        boundSelectionRunId: newSelectionRun.id,
      },
      select: {
        id: true,
        status: true,
        assignedToId: true,
        boundRequirementId: true,
        boundSelectionRunId: true,
      },
    });
    expect(newHandoff.id).not.toBe(oldHandoff.id);
    expect(newHandoff.boundRequirementId).toBe(newRequirement.id);
    expect(newHandoff.boundSelectionRunId).toBe(newSelectionRun.id);
    if (!newHandoff.boundRequirementId) {
      throw new Error("New handoff must bind a requirement.");
    }
    const finalBoundRequirement =
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: newHandoff.boundRequirementId },
        select: {
          status: true,
          fields: true,
        },
      });
    expect(finalBoundRequirement.status).toBe("CUSTOMER_CONFIRMED");
    expect(finalBoundRequirement.fields).toMatchObject({
      budgetMax: 520000,
      professionalReviewRequired: true,
      fieldSources: {
        _professionalFieldsPending: "1",
      },
    });
    expect(finalBoundRequirement.fields).not.toHaveProperty(
      "shaftWidthMm",
    );

    expect(
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: oldConfirmedRequirement.id },
        select: { version: true, status: true },
      }),
    ).toEqual({
      version: oldConfirmedRequirement.version,
      status: oldConfirmedRequirement.status,
    });
    expect(
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: oldSelectionRun.id },
        select: { requirementId: true, status: true },
      }),
    ).toEqual({
      requirementId: oldSelectionRun.requirementId,
      status: oldSelectionRun.status,
    });
    expect(
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: oldHandoff.id },
        select: {
          status: true,
          assignedToId: true,
          boundRequirementId: true,
          boundSelectionRunId: true,
        },
      }),
    ).toEqual({
      status: oldHandoff.status,
      assignedToId: oldHandoff.assignedToId,
      boundRequirementId: oldHandoff.boundRequirementId,
      boundSelectionRunId: oldHandoff.boundSelectionRunId,
    });
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: checklistItemId },
        select: {
          id: true,
          attendanceId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      }),
    ).toEqual(oldChecklistSnapshot);
    expect(
      newRequirement.id,
    ).not.toBe(oldConfirmedRequirement.id);
    expect(
      newSelectionRun.id,
    ).not.toBe(oldSelectionRun.id);

    let assignedNewHandoff = newHandoff;
    if (!newHandoff.assignedToId) {
      await signOut(page.request);
      await signIn(page.request, adminUsername, adminPassword);
      const revisionAssignmentResponse = await page.request.post(
        "/api/admin/sales/assignments",
        {
          data: {
            projectId,
            handoffId: newHandoff.id,
            salesUserId: salesUser.id,
          },
        },
      );
      expect(
        revisionAssignmentResponse.status(),
        await revisionAssignmentResponse.text(),
      ).toBe(201);
      assignedNewHandoff =
        await ownerPrisma.salesHandoff.findUniqueOrThrow({
          where: { id: newHandoff.id },
          select: {
            id: true,
            status: true,
            assignedToId: true,
            boundRequirementId: true,
            boundSelectionRunId: true,
          },
        });
    } else {
      await signOut(page.request);
    }
    expect(assignedNewHandoff.assignedToId).toBe(salesUser.id);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales");
    const revisionTodo = page.locator(
      `[data-sales-workbench-todo-handoff="${newHandoff.id}"]`,
    );
    await expect(revisionTodo).toBeVisible();
    await expect(revisionTodo).toContainText(projectName);
    await expect(
      revisionTodo.getByRole("link", { name: "继续跟进交接" }),
    ).toHaveAttribute("href", `#sales-handoff-${newHandoff.id}`);
    const oldHandoffSection = page.locator(
      `#sales-handoff-${oldHandoff.id}`,
    );
    await expect(oldHandoffSection).toBeVisible();
    await expect(oldHandoffSection).toContainText(
      "旧选型和交接记录仅用于历史展示。",
    );
    await revisionTodo.screenshot({
      path: path.join(
        screenshotRoot,
        "390-09-sales-revision-todo.png",
      ),
    });
    await oldHandoffSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-09b-old-handoff-history.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesOtherUsername, salesOtherPassword);
    await page.goto("/admin/sales");
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${newHandoff.id}"]`,
      ),
    ).toHaveCount(0);
    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);

    const revisionDraftResponse = await page.request.post(
      `/api/admin/sales/${newHandoff.id}/quote`,
      {
        data: {
          projectId,
          handoffId: newHandoff.id,
          scope:
            "DEMO_MOCK 换版后客户报价公开范围，包含设备、安装、井道和税费。",
          lines: [
            {
              category: "EQUIPMENT",
              description: "DEMO_MOCK 换版后电梯设备",
              amountYuan: "450000.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 换版后安装工程",
              amountYuan: "75000.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 换版后井道工程",
              amountYuan: "35000.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 换版后税费",
              amountYuan: "15000.00",
            },
          ],
        },
      },
    );
    expect(
      revisionDraftResponse.status(),
      await revisionDraftResponse.text(),
    ).toBe(201);
    const revisionDraftVersionId = (
      (await revisionDraftResponse.json()) as { versionId: string }
    ).versionId;
    const revisionSubmitResponse = await page.request.post(
      `/api/admin/sales/${newHandoff.id}/quote/submit`,
      {
        data: {
          projectId,
          handoffId: newHandoff.id,
          draftVersionId: revisionDraftVersionId,
        },
      },
    );
    expect(
      revisionSubmitResponse.status(),
      await revisionSubmitResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, reviewerUsername, customerPassword);
    const revisionReviewResponse = await page.request.post(
      `/api/admin/quote-reviews/${revisionDraftVersionId}`,
      {
        data: {
          projectId,
          versionId: revisionDraftVersionId,
          decision: "APPROVED",
        },
      },
    );
    expect(
      revisionReviewResponse.status(),
      await revisionReviewResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const revisionPublishResponse = await page.request.post(
      `/api/admin/sales/${newHandoff.id}/quote/publish`,
      {
        data: {
          projectId,
          handoffId: newHandoff.id,
          versionId: revisionDraftVersionId,
          validUntil: new Date(
            Date.now() + 14 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(
      revisionPublishResponse.status(),
      await revisionPublishResponse.text(),
    ).toBe(200);
    const revisionPublicationId = (
      (await revisionPublishResponse.json()) as {
        publicationId: string;
      }
    ).publicationId;
    expect(revisionPublicationId).not.toBe(oldQuotePublicationId);
    const newPublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: revisionPublicationId },
        select: {
          handoffId: true,
          requirementId: true,
          selectionRunId: true,
          versionId: true,
        },
      });
    expect(newPublication).toMatchObject({
      handoffId: newHandoff.id,
      requirementId: newRequirement.id,
      selectionRunId: newSelectionRun.id,
      versionId: revisionDraftVersionId,
    });
    const oldPublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: oldQuotePublicationId },
        select: {
          handoffId: true,
          requirementId: true,
          selectionRunId: true,
          versionId: true,
        },
      });
    expect(oldPublication).toEqual({
      handoffId: oldHandoff.id,
      requirementId: oldConfirmedRequirement.id,
      selectionRunId: oldSelectionRun.id,
      versionId: oldQuoteDraftVersionId,
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${projectId}#published-quote`, {
      waitUntil: "networkidle",
    });
    const publishedQuote = page.locator("#published-quote");
    await expect(publishedQuote).toBeVisible();
    const requirementSummary = page
      .locator("article")
      .filter({
        has: page.getByRole("heading", {
          name: "需求摘要",
          exact: true,
        }),
      })
      .first();
    await expect(requirementSummary).toContainText("¥520,000");
    await expect(publishedQuote).toContainText("¥575,000.00");
    await expect(publishedQuote).toContainText(
      "DEMO_MOCK 换版后客户报价公开范围，包含设备、安装、井道和税费。",
    );
    const revisionPrintLink = page.locator("[data-quote-print-link]");
    await expect(revisionPrintLink).toHaveAttribute(
      "href",
      `/projects/${projectId}/quotes/${revisionPublicationId}/print`,
    );
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-10-revised-customer-quote.png",
      ),
      fullPage: true,
    });
    await revisionPrintLink.click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/quotes/${revisionPublicationId}/print$`,
      ),
    );
    await expect(
      page.locator("[data-quote-print-publication-id]"),
    ).toHaveText(revisionPublicationId);
    await expect(page.getByText("报价版本 v1")).toBeVisible();
    await expect(page.getByText("¥575,000.00")).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-11-revised-quote-print.png",
      ),
      fullPage: true,
    });

    await page.goto(
      `/projects/${projectId}/quotes/${oldQuotePublicationId}/print`,
    );
    await expect(page.locator("[data-quote-print-stale]")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "该报价链接已不是当前版本",
      }),
    ).toBeVisible();
    await expect(
      page.getByText("DEMO_MOCK 旧版客户报价公开范围。"),
    ).toHaveCount(0);

    await page.goto(extractionWithReturn);
    const retainedOrdinaryField = page.locator(
      `[data-extraction-field-id="${draftBudgetField!.id}"]`,
    );
    await retainedOrdinaryField.scrollIntoViewIfNeeded();
    await expect(retainedOrdinaryField).toContainText("文件识别结果");
    await expect(retainedOrdinaryField).toContainText(
      draftBudgetField!.sourceText!,
    );
    await expect(retainedOrdinaryField).toContainText(
      "修改为：520000 CNY",
    );
    const checklistAfterGeneration =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: checklistItemId },
        select: { status: true, receivedAt: true },
      });
    expect(checklistAfterGeneration).toEqual({
      status: "PENDING",
      receivedAt: null,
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
    if (fileConfirmPermissionRevoked && customerRoleId) {
      await ownerPrisma.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRoleId,
            permissionCode: "file.confirm",
          },
        },
        create: {
          roleId: customerRoleId,
          permissionCode: "file.confirm",
        },
        update: {},
      });
    }
    await ownerPrisma.$disconnect();
  }
});
