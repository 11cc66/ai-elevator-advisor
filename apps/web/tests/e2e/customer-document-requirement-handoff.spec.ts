import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createGuangzhouSyntheticPdf(): Buffer {
  const lines = [
    "Project: Guangzhou Yuexiu Old Building Addition",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    "External installation: Allowed",
    "Building description: Guangzhou Yuexiu synthetic old residential building",
    "Building type: Masonry-concrete",
    "Building height: 24.0 m",
    "Shaft width: 2200 mm",
    "Shaft depth: 1800 mm",
    "Pit depth: 1500 mm",
    "Overhead: 4500 mm",
    "Site condition: Delivery access available; professional survey required",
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
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  const response = await page.request.post(
    "/api/auth/sign-in/username",
    {
      data: { username, password },
    },
  );
  expect(response.status()).toBe(200);
  await page.goto("/projects");
}

async function signOut(page: Page): Promise<void> {
  const response = await page.request.post("/api/auth/sign-out", {
    data: {},
  });
  expect(response.status()).toBe(200);
}

test("customer document facts become a confirmed requirement and sales handoff", async ({
  page,
}) => {
  test.setTimeout(180_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv(
    "E2E_DATABASE_OWNER_URL",
  );
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-document-requirement-handoff",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 广州旧楼加装资料闭环 ${suffix}`;
  const pdf = createGuangzhouSyntheticPdf();
  const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
  const pdfName = `guangzhou-old-building-${suffix}.pdf`;

  await signIn(page, customerUsername, customerPassword);
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: projectName,
      address: "中国广东省广州市越秀区 DEMO_MOCK 旧楼加装地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(
    projectResponse.status(),
    await projectResponse.text(),
  ).toBe(201);
  const projectBody = (await projectResponse.json()) as {
    project: { id: string };
  };
  const projectId = projectBody.project.id;

  await page.goto(`/projects/${projectId}/files`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  await page.getByLabel("选择文件").setInputFiles({
    name: pdfName,
    mimeType: "application/pdf",
    buffer: pdf,
  });
  const uploadButton = page.getByRole("button", {
    name: "上传并识别",
  });
  await expect(uploadButton).toBeEnabled();
  const uploadResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await uploadButton.click();
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.status()).toBe(201);
  const uploadReceipt = (await uploadResponse.json()) as {
    extractionId: string;
    fileVersion: { id: string; fileId: string };
    [key: string]: unknown;
  };
  const uploaded = uploadReceipt;

  const extractionApiPath =
    `/api/projects/${projectId}/files/${uploaded.fileVersion.fileId}` +
    `/versions/${uploaded.fileVersion.id}/extractions/${uploaded.extractionId}`;
  await expect
    .poll(
      async () => {
        const response = await page.request.get(extractionApiPath);
        if (!response.ok()) {
          return -1;
        }
        const body = (await response.json()) as {
          extraction: { status: string; fields: unknown[] };
        };
        return body.extraction.status === "COMPLETED"
          ? body.extraction.fields.length
          : -1;
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(0);

  const extractionEvidence = await (async () => {
    const evidencePrisma = new PrismaClient({
      datasources: {
        db: { url: ownerDatabaseUrl },
      },
    });
    try {
      const fieldRows = await evidencePrisma.extractionField.findMany({
        where: { extractionId: uploaded.extractionId },
        select: {
          fieldKey: true,
          originalNormalizedValue: true,
          fieldClassification: true,
        },
        orderBy: { fieldKey: "asc" },
      });
      const textBlockCount =
        await evidencePrisma.extractionTextBlock.count({
          where: { extractionId: uploaded.extractionId },
        });
      const completionAudit =
        await evidencePrisma.auditLog.findFirst({
          where: {
            action: "file.extraction.completed",
            objectType: "FileVersion",
            objectId: uploaded.fileVersion.id,
          },
          orderBy: { createdAt: "desc" },
          select: {
            action: true,
            newValue: true,
            createdAt: true,
          },
        });
      return { fieldRows, textBlockCount, completionAudit };
    } finally {
      await evidencePrisma.$disconnect();
    }
  })();
  const extractionFieldRows = extractionEvidence.fieldRows;
  const extractionTextBlockCount = extractionEvidence.textBlockCount;
  const completionAudit = extractionEvidence.completionAudit;

  expect(extractionTextBlockCount).toBeGreaterThan(0);
  expect(extractionFieldRows.length).toBeGreaterThan(0);
  expect(completionAudit).not.toBeNull();
  expect(completionAudit?.newValue).toEqual(
    expect.objectContaining({
      extractionId: uploaded.extractionId,
      derivedFieldCount: extractionFieldRows.length,
    }),
  );

  const extractionEvidencePath =
    process.env.E2E_EXTRACTION_EVIDENCE_PATH;
  if (extractionEvidencePath) {
    fs.writeFileSync(
      path.resolve(extractionEvidencePath),
      `${JSON.stringify(
        {
          projectId,
          pdfSha256,
          pdfSizeBytes: pdf.byteLength,
          uploadHttpStatus: uploadResponse.status(),
          uploadReceipt,
          extractionTextBlockCount,
          extractionFieldCount: extractionFieldRows.length,
          extractionFields: extractionFieldRows,
          completionAudit,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }

  const extractionPagePath =
    `/projects/${projectId}/files/${uploaded.fileVersion.fileId}` +
    `/versions/${uploaded.fileVersion.id}/extractions/` +
    uploaded.extractionId;
  await page.goto(extractionPagePath);
  await expect(
    page.getByRole("heading", { name: "识别字段" }),
  ).toBeVisible();
  await expect(
    page.getByText(/原文位置：pdf:page:1:item:/).first(),
  ).toBeVisible();

  const detailResponse = await page.request.get(extractionApiPath);
  expect(detailResponse.status()).toBe(200);
  const detail = (await detailResponse.json()) as {
    extraction: {
      fields: Array<{
        id: string;
        fieldKey: string;
        fieldLabel: string;
        fieldClassification: "ORDINARY" | "PROFESSIONAL";
        latestReviewSequence: number;
        availableActions: {
          canConfirm: boolean;
          canCorrect: boolean;
        };
      }>;
    };
  };
  const ordinaryFields = detail.extraction.fields.filter(
    (field) => field.fieldClassification === "ORDINARY",
  );
  const professionalFields = detail.extraction.fields.filter(
    (field) => field.fieldClassification === "PROFESSIONAL",
  );
  expect(ordinaryFields.length).toBeGreaterThanOrEqual(6);
  expect(professionalFields.length).toBeGreaterThanOrEqual(4);

  for (const field of ordinaryFields) {
    const card = page
      .locator("article")
      .filter({
        has: page.getByRole("heading", {
          name: field.fieldLabel,
          exact: true,
        }),
      })
      .first();
    if (field.fieldKey === "budgetMax") {
      await card.getByLabel("修改后的资料").fill("520000");
      await card
        .getByRole("button", { name: "修改后确认" })
        .click();
    } else if (field.availableActions.canConfirm) {
      await card
        .getByRole("button", { name: "信息正确，确认" })
        .click();
    }
    await expect
      .poll(
        async () => {
          const response = await page.request.get(extractionApiPath);
          const body = (await response.json()) as {
            extraction: {
              fields: Array<{
                id: string;
                latestReviewSequence: number;
              }>;
            };
          };
          return (
            body.extraction.fields.find(
              (candidate) => candidate.id === field.id,
            )?.latestReviewSequence ?? 0
          );
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(field.latestReviewSequence);
  }

  await page.reload();
  for (const field of professionalFields) {
    const card = page
      .locator("article")
      .filter({
        has: page.getByRole("heading", {
          name: field.fieldLabel,
          exact: true,
        }),
      })
      .first();
    await expect(card.getByText("待专业人员核实")).toBeVisible();
    await expect(
      card.getByRole("button", { name: "信息正确，确认" }),
    ).toHaveCount(0);
  }
  await page.screenshot({
    path: path.join(
      screenshotRoot,
      "customer-extraction-fields.png",
    ),
    fullPage: true,
  });

  const createRequirementButton = page.getByRole("button", {
    name: "用已确认资料生成需求草稿",
  });
  await expect(createRequirementButton).toBeEnabled();
  await createRequirementButton.click();
  await page.waitForURL(/\/advisor\/[^/]+$/);
  await expect(page.getByLabel("建筑用途")).toHaveValue("住宅");
  await expect(page.getByLabel("楼层", { exact: true })).toHaveValue(
    "8",
  );
  await expect(
    page.getByLabel("参考预算上限（元）"),
  ).toHaveValue("520000");

  await page.getByRole("button", { name: "确认需求" }).click();
  await expect(page.getByText("需求已确认", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "生成初步方案" })
    .click();
  await page.waitForURL(new RegExp(`/projects/${projectId}$`));
  await expect(
    page.getByRole("heading", { name: "初步推荐历史" }),
  ).toBeVisible();

  const requirementResponse = await page.request.get(
    `/api/projects/${projectId}/requirements`,
  );
  const requirementBody = (await requirementResponse.json()) as {
    requirement: {
      id: string;
      version: number;
      status: string;
      fields: {
        buildingUse?: string;
        floorCount?: number;
        budgetMax?: number;
        fieldSources?: Record<string, string>;
      };
    };
  };
  expect(requirementBody.requirement.status).toBe("CUSTOMER_CONFIRMED");
  expect(requirementBody.requirement.fields).toMatchObject({
    buildingUse: "住宅",
    floorCount: 8,
    budgetMax: 520000,
  });
  expect(
    requirementBody.requirement.fields.fieldSources?.buildingUse,
  ).toContain(`fileVersion:${uploaded.fileVersion.id}`);

  const runsResponse = await page.request.get(
    `/api/projects/${projectId}/selection-runs`,
  );
  const runsBody = (await runsResponse.json()) as {
    runs: Array<{
      id: string;
      requirementId: string;
      status: string;
      result: {
        recommendations: Array<{
          product: { modelCode: string };
        }>;
      };
    }>;
  };
  const selectionRun = runsBody.runs[0];
  expect(selectionRun?.status).toBe("COMPLETED");
  expect(selectionRun?.requirementId).toBe(
    requirementBody.requirement.id,
  );
  const selectedModelCode =
    selectionRun?.result.recommendations[0]?.product.modelCode;
  expect(selectedModelCode).toBeTruthy();

  await page
    .locator('textarea[name="summary"]')
    .fill("DEMO_MOCK 广州旧楼资料已确认，请销售基于当前需求继续跟进。");
  await page
    .locator('textarea[name="budgetConcern"]')
    .fill("客户希望销售确认最终安装范围与外装协调。");
  const handoffResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(
        `/api/projects/${projectId}/sales-handoff`,
      ),
  );
  await page.getByRole("button", { name: "提交销售交接" }).click();
  const handoffResponse = await handoffResponsePromise;
  expect(handoffResponse.status()).toBe(201);
  const handoffBody = (await handoffResponse.json()) as {
    handoffId: string;
  };
  await expect(
    page.getByText("销售交接信息已提交或更新。"),
  ).toBeVisible();
  await page.screenshot({
    path: path.join(screenshotRoot, "customer-requirement-handoff.png"),
    fullPage: true,
  });

  await signOut(page);
  await signIn(page, adminUsername, adminPassword);
  await page.goto("/admin/sales");
  await page.waitForLoadState("networkidle");
  await expect(
    page.getByRole("heading", { name: "销售资格管理" }),
  ).toBeVisible();
  const qualificationForm = page.locator("form").filter({
    has: page.getByRole("button", { name: "授予销售资格" }),
  });
  await expect(qualificationForm).toBeVisible();
  const qualificationOption = qualificationForm
    .locator("option")
    .filter({ hasText: salesUsername });
  const qualifiedSummary = page.getByText(/已具备销售资格：/);
  const alreadyQualified =
    (await qualifiedSummary.count()) > 0 &&
    (await qualifiedSummary.first().innerText()).includes(salesUsername);
  if (!alreadyQualified) {
    await expect(qualificationOption.first()).toBeAttached({
      timeout: 15_000,
    });
    const value = await qualificationOption.first().getAttribute("value");
    expect(value).toBeTruthy();
    await qualificationForm
      .locator('select[name="salesUserId"]')
      .selectOption(value!);
    await qualificationForm
      .getByRole("button", { name: "授予销售资格" })
      .click();
    await expect(
      page.getByText("销售资格已授予；该资格本身不会授予任何项目访问权限。"),
    ).toBeVisible();
    await page.reload();
  }

  const pendingArticle = page
    .locator("article")
    .filter({ hasText: projectName })
    .filter({ has: page.getByRole("button", { name: "确认分配" }) });
  await expect(pendingArticle).toBeVisible();
  const assignmentOption = pendingArticle
    .locator("option")
    .filter({ hasText: salesUsername });
  await expect(assignmentOption.first()).toBeAttached({
    timeout: 15_000,
  });
  const assignmentValue =
    await assignmentOption.first().getAttribute("value");
  expect(assignmentValue).toBeTruthy();
  await pendingArticle
    .locator('select[name="salesUserId"]')
    .selectOption(assignmentValue!);
  const assignmentResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/admin/sales/assignments"),
  );
  await pendingArticle
    .getByRole("button", { name: "确认分配" })
    .click();
  const assignmentResponse = await assignmentResponsePromise;
  expect(assignmentResponse.status()).toBe(201);
  await page.reload();

  const adminSalesResponse = await page.request.get("/api/admin/sales");
  expect(adminSalesResponse.status()).toBe(200);
  const adminSalesBody = (await adminSalesResponse.json()) as {
    handoffs: Array<{
      id: string;
      projectId: string;
      boundRequirementId: string;
      boundSelectionRunId: string;
    }>;
  };
  const adminHandoff = adminSalesBody.handoffs.find(
    (handoff) => handoff.id === handoffBody.handoffId,
  );
  expect(adminHandoff).toMatchObject({
    projectId,
    boundRequirementId: requirementBody.requirement.id,
    boundSelectionRunId: selectionRun?.id,
  });

  await signOut(page);
  await signIn(page, salesUsername, salesPassword);
  await page.goto("/admin/sales");
  const salesCard = page
    .locator("section")
    .filter({ hasText: projectName })
    .first();
  await expect(salesCard).toContainText(
    `客户需求 v${requirementBody.requirement.version}`,
  );
  await expect(salesCard).toContainText(selectedModelCode!);
  await salesCard
    .getByText("资料来源追溯", { exact: true })
    .click();
  await expect(salesCard).toContainText("PDF 原值：500000");
  await expect(salesCard).toContainText("客户确认值：520000");
  await expect(salesCard).toContainText(
    `文件版本：${uploaded.fileVersion.id}`,
  );
  await expect(salesCard).toContainText("第 1 页");
  await salesCard.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(screenshotRoot, "sales-requirement-handoff.png"),
    fullPage: true,
  });

  await signOut(page);
  await signIn(page, customerUsername, customerPassword);
  const requirementsPath =
    `/api/projects/${projectId}/requirements`;
  const beforeSourceWrite = await page.request.get(requirementsPath);
  const beforeSourceBody = (await beforeSourceWrite.json()) as {
    requirement: {
      fields: {
        buildingUse?: string;
        fieldSources?: Record<string, string>;
      };
    };
  };
  for (const forgedSource of [
    {
      fieldSources: {
        buildingUse: "forged-client-source",
      },
    },
    {
      fieldProvenance: {
        buildingUse: {
          kind: "MANUAL_ENTRY",
          value: "办公",
          requestId: "forged-request",
          updatedById: "forged-actor",
          updatedAt: "2026-12-04T01:02:03.000Z",
        },
      },
    },
  ]) {
    const sourceWriteRejection = await page.request.patch(
      requirementsPath,
      {
        data: {
          buildingUse: "办公",
          ...forgedSource,
        },
      },
    );
    expect(sourceWriteRejection.status()).toBe(400);
  }
  const afterSourceWrite = await page.request.get(requirementsPath);
  const afterSourceBody = (await afterSourceWrite.json()) as {
    requirement: {
      fields: {
        buildingUse?: string;
        fieldSources?: Record<string, string>;
      };
    };
  };
  expect(afterSourceBody.requirement.fields.buildingUse).toBe(
    beforeSourceBody.requirement.fields.buildingUse,
  );
  expect(
    afterSourceBody.requirement.fields.fieldSources?.buildingUse,
  ).toBe(
    beforeSourceBody.requirement.fields.fieldSources?.buildingUse,
  );

  const manualEdit = await page.request.patch(requirementsPath, {
    data: { buildingUse: "办公" },
  });
  expect(manualEdit.status()).toBe(200);
  const manualEditBody = (await manualEdit.json()) as {
    requirement: {
      version: number;
      fields: {
        buildingUse?: string;
        fieldSources?: Record<string, string>;
        fieldProvenance?: Record<
          string,
          { kind: string; value?: unknown }
        >;
      };
    };
  };
  expect(manualEditBody.requirement.version).toBe(
    requirementBody.requirement.version + 1,
  );
  expect(
    manualEditBody.requirement.fields.fieldSources?.buildingUse,
  ).toContain("manual-entry:");
  expect(
    manualEditBody.requirement.fields.fieldSources?.buildingUse,
  ).not.toContain(`fileVersion:${uploaded.fileVersion.id}`);
  expect(
    manualEditBody.requirement.fields.fieldProvenance?.buildingUse,
  ).toMatchObject({
    kind: "MANUAL_ENTRY",
    value: "办公",
  });

  const advisorConversationResponse = await page.request.post(
    `/api/projects/${projectId}/advisor/conversations`,
    {
      data: {
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    },
  );
  expect(advisorConversationResponse.status()).toBe(201);
  const advisorConversationBody =
    (await advisorConversationResponse.json()) as {
      conversation: { id: string };
    };
  const advisorConversationId =
    advisorConversationBody.conversation.id;

  const advisorMessageResponse = await page.request.post(
    `/api/projects/${projectId}/advisor/conversations/${advisorConversationId}/messages`,
    {
      data: {
        content: "预算53万",
      },
    },
  );
  expect(advisorMessageResponse.status()).toBe(201);
  const advisorMessageBody = (await advisorMessageResponse.json()) as {
    requirement: {
      id: string;
      version: number;
      fields: {
        budgetMax?: number;
        floorCount?: number;
        fieldSources?: Record<string, string>;
        fieldProvenance?: Record<
          string,
          {
            kind: string;
            value?: unknown;
            messageId?: string;
            conversationId?: string;
            provider?: string;
            originalValue?: unknown;
            sourceRef?: string | null;
          }
        >;
      };
    };
  };
  expect(advisorMessageBody.requirement.version).toBe(
    manualEditBody.requirement.version + 1,
  );
  expect(advisorMessageBody.requirement.fields.budgetMax).toBe(530_000);

  const advisorConversationResponseGet = await page.request.get(
    `/api/projects/${projectId}/advisor/conversations/${advisorConversationId}`,
  );
  expect(advisorConversationResponseGet.status()).toBe(200);
  const advisorConversationGetBody =
    (await advisorConversationResponseGet.json()) as {
      messages: Array<{
        id: string;
        role: "USER" | "ASSISTANT" | "SYSTEM";
        content: string;
      }>;
    };
  const advisorSourceMessage = advisorConversationGetBody.messages
    .filter(
      (message) =>
        message.role === "USER" && message.content === "预算53万",
    )
    .at(-1);
  expect(advisorSourceMessage).toBeTruthy();

  const currentRequirementResponse =
    await page.request.get(requirementsPath);
  expect(currentRequirementResponse.status()).toBe(200);
  const currentRequirementBody =
    (await currentRequirementResponse.json()) as {
      requirement: {
        id: string;
        version: number;
        fields: {
          budgetMax?: number;
          floorCount?: number;
          fieldSources?: Record<string, string>;
          fieldProvenance?: Record<
            string,
            {
              kind: string;
              value?: unknown;
              messageId?: string;
              conversationId?: string;
              provider?: string;
              originalValue?: unknown;
              sourceRef?: string | null;
            }
          >;
        };
      };
    };
  expect(currentRequirementBody.requirement).toMatchObject({
    id: advisorMessageBody.requirement.id,
    version: advisorMessageBody.requirement.version,
  });
  expect(currentRequirementBody.requirement.fields.budgetMax).toBe(
    530_000,
  );
  expect(
    currentRequirementBody.requirement.fields.fieldSources?.budgetMax,
  ).toBe(`advisor-message:${advisorSourceMessage!.id}`);
  expect(
    currentRequirementBody.requirement.fields.fieldProvenance?.budgetMax,
  ).toMatchObject({
    kind: "ADVISOR_MESSAGE",
    value: 530_000,
    messageId: advisorSourceMessage!.id,
    conversationId: advisorConversationId,
    provider: "MOCK",
  });
  expect(
    currentRequirementBody.requirement.fields.fieldProvenance?.floorCount,
  ).toMatchObject({
    kind: "DOCUMENT_CONFIRMED",
    originalValue: 8,
    sourceRef: "pdf:page:1:item:2",
  });
  expect(
    currentRequirementBody.requirement.fields.fieldSources?.floorCount,
  ).toContain(`fileVersion:${uploaded.fileVersion.id}`);

  await signOut(page);
  await signIn(page, salesUsername, salesPassword);
  await page.goto("/admin/sales");
  const oldHandoffSalesCard = page
    .locator("section")
    .filter({ hasText: projectName })
    .filter({
      hasText: `客户需求 v${requirementBody.requirement.version}`,
    })
    .first();
  await expect(oldHandoffSalesCard).toContainText(
    `客户需求 v${requirementBody.requirement.version}`,
  );
  await expect(oldHandoffSalesCard).not.toContainText(
    `客户需求 v${advisorMessageBody.requirement.version}`,
  );
  await expect(oldHandoffSalesCard).toContainText("预算上限 ¥520,000");
  await expect(oldHandoffSalesCard).toContainText(
    "暂停本交接的销售状态推进",
  );
  await expect(
    oldHandoffSalesCard.getByRole("button", { name: "记录跟进" }),
  ).toBeDisabled();
  await oldHandoffSalesCard
    .getByText("资料来源追溯", { exact: true })
    .click();
  const oldBudgetProvenanceRow = oldHandoffSalesCard
    .locator("li")
    .filter({ hasText: "预算上限" })
    .first();
  await expect(oldBudgetProvenanceRow).toContainText("PDF 原值：500000");
  await expect(oldBudgetProvenanceRow).toContainText(
    "客户确认值：520000",
  );
  await expect(oldBudgetProvenanceRow).toContainText(
    "客户修正 #1 · 修正为 520000",
  );
  await expect(oldBudgetProvenanceRow).not.toContainText(
    "当前顾问消息值：530000",
  );
  const oldFloorProvenanceRow = oldHandoffSalesCard
    .locator("li")
    .filter({ hasText: "楼层数量" })
    .first();
  await expect(oldFloorProvenanceRow).toContainText("PDF 原值：8");
  await expect(oldFloorProvenanceRow).toContainText("客户确认值：8");
  await expect(oldFloorProvenanceRow).toContainText(
    "pdf:page:1:item:2",
  );
  const blockedOldHandoff = await page.request.post(
    `/api/admin/sales/${handoffBody.handoffId}/notes`,
    {
      data: {
        projectId,
        status: "IN_FOLLOW_UP",
        contactStatus: "DEMO_MOCK blocked",
        note: "DEMO_MOCK old handoff must not advance",
      },
    },
  );
  expect(blockedOldHandoff.status()).toBe(409);
  await oldHandoffSalesCard.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(
      screenshotRoot,
      "sales-requirement-bound-v2.png",
    ),
    fullPage: true,
  });

  const oldReportLink = oldHandoffSalesCard.getByRole("link", {
    name: "打开资料核对报告",
  });
  await expect(oldReportLink).toBeVisible();
  const oldReportHref = await oldReportLink.getAttribute("href");
  expect(oldReportHref).toBeTruthy();
  const oldReportResponse = await page.goto(oldReportHref!);
  expect(oldReportResponse?.status()).toBe(200);
  await expect(page.getByText("报告受众：销售")).toBeVisible();
  const oldReportBudget = page.locator(
    '[data-report-field="budgetMax"]',
  );
  await expect(oldReportBudget).toContainText("当前值：520000");
  await expect(oldReportBudget).toContainText("PDF 原值：500000");
  await expect(oldReportBudget).toContainText("客户确认值：520000");
  await expect(oldReportBudget).toContainText(
    "客户修正 #1 · 修正为 520000",
  );
  const oldReportFloor = page.locator(
    '[data-report-field="floorCount"]',
  );
  await expect(oldReportFloor).toContainText("PDF 原值：8");
  await expect(oldReportFloor).toContainText("pdf:page:1:item:2");
  await page.emulateMedia({ media: "print" });
  await page.screenshot({
    path: path.join(screenshotRoot, "sales-report-v2-print.png"),
    fullPage: true,
  });
  await page.emulateMedia({ media: "screen" });

  const otherProjectId = adminSalesBody.handoffs.find(
    (handoff) => handoff.projectId !== projectId,
  )?.projectId;
  expect(otherProjectId).toBeTruthy();
  const crossProjectResponse = await page.goto(
    `/reports/sales/${handoffBody.handoffId}?projectId=${otherProjectId}`,
  );
  if (!page.url().endsWith("/admin/forbidden")) {
    expect(crossProjectResponse?.status()).toBe(404);
  }
  await page.goto("/admin/sales");

  await signOut(page);
  await signIn(page, customerUsername, customerPassword);
  const confirmCurrentRequirement = await page.request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    {
      data: {
        expectedVersion: currentRequirementBody.requirement.version,
      },
    },
  );
  expect(confirmCurrentRequirement.status()).toBe(200);
  const confirmedCurrentRequirementBody =
    (await confirmCurrentRequirement.json()) as {
      requirement: {
        id: string;
        version: number;
        status: string;
      };
    };
  expect(confirmedCurrentRequirementBody.requirement.status).toBe(
    "CUSTOMER_CONFIRMED",
  );

  const currentSelectionResponse = await page.request.post(
    `/api/projects/${projectId}/selection-runs`,
    {
      data: {
        requirementVersion:
          confirmedCurrentRequirementBody.requirement.version,
      },
    },
  );
  expect(currentSelectionResponse.status()).toBe(201);
  const currentSelectionBody =
    (await currentSelectionResponse.json()) as {
      run: {
        id: string;
        requirementId: string;
        status: string;
      };
    };
  expect(currentSelectionBody.run).toMatchObject({
    requirementId: confirmedCurrentRequirementBody.requirement.id,
    status: "COMPLETED",
  });

  const newHandoffResponse = await page.request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary:
          "DEMO_MOCK 顾问更新预算后重新确认并提交的新交接",
        budgetConcern: "DEMO_MOCK 新版本预算上限 530000",
      },
    },
  );
  expect(newHandoffResponse.status()).toBe(201);
  const newHandoffBody = (await newHandoffResponse.json()) as {
    handoffId: string;
  };
  expect(newHandoffBody.handoffId).not.toBe(handoffBody.handoffId);

  await signOut(page);
  await signIn(page, salesUsername, salesPassword);
  await page.goto("/admin/sales");
  const oldCardAfterNewHandoff = page
    .locator("section")
    .filter({ hasText: projectName })
    .filter({
      hasText: `客户需求 v${requirementBody.requirement.version}`,
    })
    .first();
  await expect(oldCardAfterNewHandoff).toContainText(
    `客户需求 v${requirementBody.requirement.version}`,
  );
  await expect(oldCardAfterNewHandoff).toContainText("预算上限 ¥520,000");

  const newHandoffCard = page
    .locator("section")
    .filter({ hasText: projectName })
    .filter({
      hasText: `客户需求 v${confirmedCurrentRequirementBody.requirement.version}`,
    })
    .first();
  await expect(newHandoffCard).toContainText(
    `客户需求 v${confirmedCurrentRequirementBody.requirement.version}`,
  );
  await expect(newHandoffCard).toContainText("预算上限 ¥530,000");
  await newHandoffCard
    .getByText("资料来源追溯", { exact: true })
    .click();
  const newBudgetProvenanceRow = newHandoffCard
    .locator("li")
    .filter({ hasText: "预算上限" })
    .first();
  await expect(newBudgetProvenanceRow).toContainText(
    "当前顾问消息值：530000",
  );
  const newFloorProvenanceRow = newHandoffCard
    .locator("li")
    .filter({ hasText: "楼层数量" })
    .first();
  await expect(newFloorProvenanceRow).toContainText("PDF 原值：8");
  await expect(newFloorProvenanceRow).toContainText(
    "pdf:page:1:item:2",
  );
  await expect(
    newHandoffCard.getByRole("button", { name: "记录跟进" }),
  ).toBeEnabled();
  await newHandoffCard.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(
      screenshotRoot,
      "sales-requirement-new-handoff-v5.png",
    ),
    fullPage: true,
  });
  const newReportLink = newHandoffCard.getByRole("link", {
    name: "打开资料核对报告",
  });
  await expect(newReportLink).toBeVisible();
  const newReportHref = await newReportLink.getAttribute("href");
  expect(newReportHref).toBeTruthy();
  const newReportResponse = await page.goto(newReportHref!);
  expect(newReportResponse?.status()).toBe(200);
  await expect(page.getByText("报告受众：销售")).toBeVisible();
  const newReportBudget = page.locator(
    '[data-report-field="budgetMax"]',
  );
  await expect(newReportBudget).toContainText("当前值：530000");
  await expect(newReportBudget).toContainText(
    "顾问消息值：530000",
  );
  await expect(newReportBudget).not.toContainText("PDF 原值：500000");
  const newReportFloor = page.locator(
    '[data-report-field="floorCount"]',
  );
  await expect(newReportFloor).toContainText("PDF 原值：8");
  await expect(newReportFloor).toContainText("pdf:page:1:item:2");
  await page.emulateMedia({ media: "print" });
  await page.screenshot({
    path: path.join(screenshotRoot, "sales-report-v5-print.png"),
    fullPage: true,
  });
  await page.emulateMedia({ media: "screen" });

  await signOut(page);
  await signIn(page, customerUsername, customerPassword);
  await page.goto(`/projects/${projectId}`);
  const customerReportLink = page.getByRole("link", {
    name: "资料核对报告",
  });
  await expect(customerReportLink).toBeVisible();
  await customerReportLink.click();
  await expect(page).toHaveURL(
    new RegExp(`/reports/customer/${projectId}$`),
  );
  await expect(page.getByText("报告受众：客户")).toBeVisible();
  const customerReportBudget = page.locator(
    '[data-report-field="budgetMax"]',
  );
  await expect(customerReportBudget).toContainText("当前值：530000");
  await expect(customerReportBudget).toContainText(
    "顾问消息值：530000",
  );
  await expect(page.getByText("交接摘要")).toHaveCount(0);
  await expect(page.getByText("预算关注事项")).toHaveCount(0);
  await expect(
    page.getByText(
      "DEMO_MOCK 广州旧楼资料已确认，请销售基于当前需求继续跟进。",
    ),
  ).toHaveCount(0);
  const customerReportUrl = page.url();
  await page.emulateMedia({ media: "print" });
  await page.screenshot({
    path: path.join(screenshotRoot, "customer-report-v5-print.png"),
    fullPage: true,
  });
  await page.emulateMedia({ media: "screen" });

  const ownerPrisma = new PrismaClient({
    datasources: {
      db: { url: ownerDatabaseUrl },
    },
  });
  const customerRole = await ownerPrisma.role.findUnique({
    where: { code: "CUSTOMER" },
    select: { id: true },
  });
  expect(customerRole).toBeTruthy();
  const salesUser = await ownerPrisma.user.findUnique({
    where: { username: salesUsername },
    select: { id: true },
  });
  const salesRole = await ownerPrisma.role.findUnique({
    where: { code: "SALES" },
    select: { id: true },
  });
  expect(salesUser).toBeTruthy();
  expect(salesRole).toBeTruthy();
  const salesAssignment = await ownerPrisma.userRole.findFirst({
    where: {
      userId: salesUser!.id,
      roleId: salesRole!.id,
      scope: "PROJECT",
      projectId,
    },
  });
  expect(salesAssignment).toBeTruthy();
  try {
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRole!.id,
        permissionCode: "file.read",
      },
    });

    const reportWithoutFileRead = await page.goto(customerReportUrl);
    expect(reportWithoutFileRead?.status()).toBe(200);
    const redactedFloor = page.locator(
      '[data-report-field="floorCount"]',
    );
    await expect(redactedFloor).toContainText("当前值：8");
    await expect(redactedFloor).toContainText(
      "来源不可用：当前账号缺少项目级 file.read",
    );
    await expect(redactedFloor).not.toContainText("PDF 原值：8");
    await expect(redactedFloor).not.toContainText(
      "pdf:page:1:item:2",
    );
    await expect(
      page.getByText(/当前账号缺少项目级 file.read/).first(),
    ).toBeVisible();

    await page.goto(extractionPagePath);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    const revokedImport = await page.request.post(
      `/api/projects/${projectId}/requirements/from-extraction`,
      {
        data: {
          fileId: uploaded.fileVersion.fileId,
          versionId: uploaded.fileVersion.id,
          extractionId: uploaded.extractionId,
        },
      },
    );
    expect(revokedImport.status()).toBe(403);

    await ownerPrisma.userRole.delete({
      where: { id: salesAssignment!.id },
    });
    await signOut(page);
    await signIn(page, salesUsername, salesPassword);
    await page.goto(oldReportHref!);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
  } finally {
    const restoredAssignment = await ownerPrisma.userRole.findUnique({
      where: { id: salesAssignment!.id },
    });
    if (!restoredAssignment) {
      await ownerPrisma.userRole.create({
        data: salesAssignment!,
      });
    }
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: customerRole!.id,
          permissionCode: "file.read",
        },
      },
      create: {
        roleId: customerRole!.id,
        permissionCode: "file.read",
      },
      update: {},
    });
    await ownerPrisma.$disconnect();
  }
});
