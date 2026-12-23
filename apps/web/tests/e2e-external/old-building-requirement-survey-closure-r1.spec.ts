import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticPdf,
  createSyntheticUser,
  expectBindingPreserved,
  formatBeijingDateTimeLabel,
  getDocumentReviewPanel,
  readBindingSnapshot,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

const OLD_BUILDING_SCENARIO = "OLD_BUILDING_ADDITION" as const;
const INITIAL_SUGGESTION_ID = "site-measure-shaftWidthMm";
const INITIAL_CHECKLIST_LABEL = "现场测量井道净宽";

async function fillLogin(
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

async function createScreeningProduct(
  prisma: PrismaClient,
  input: {
    brandId: string;
    modelCode: string;
    name: string;
    wholeItemPriceAmount: number;
  },
): Promise<string> {
  const sourceReference =
    "DEMO_MOCK 广州旧楼需求到勘察资料核对合成规格来源";
  const priceSourceReference =
    "DEMO_MOCK 广州旧楼需求到勘察资料核对合成整项报价来源";
  const installationFeeAmount = 60_000;
  const product = await prisma.productModel.create({
    data: {
      brandId: input.brandId,
      modelCode: input.modelCode,
      configurationCode: "DEFAULT",
      name: input.name,
      applicableScenarios: [OLD_BUILDING_SCENARIO],
      verificationStatus: "DEMO_MOCK",
      sourceReference,
      specifications: {
        create: {
          version: 1,
          capacityKg: 630,
          speedMps: 1,
          maxFloors: 18,
          maxStops: 8,
          maxTravelM: 51,
          shaftWidthMm: 1500,
          shaftDepthMm: 1400,
          pitDepthMm: 1200,
          overheadMm: 3800,
          machineRoomType: "MRL",
          supportsWheelchairAccess: true,
          wheelchairAccessSourceReference:
            "DEMO_MOCK 轮椅通行配置来源（非工程适配）",
          sourceReference,
          verificationStatus: "DEMO_MOCK",
        },
      },
      prices: {
        create: {
          version: 1,
          currency: "CNY",
          region: "DEMO",
          minimumAmount: input.wholeItemPriceAmount,
          maximumAmount: input.wholeItemPriceAmount,
          equipmentPriceAmount:
            input.wholeItemPriceAmount - installationFeeAmount,
          installationFeeAmount,
          wholeItemPriceAmount: input.wholeItemPriceAmount,
          priceScope: "WHOLE_ITEM",
          priceEvidenceConflict: false,
          sourceReference: priceSourceReference,
          validityStatus: "DEMO_MOCK",
        },
      },
    },
    select: { id: true },
  });
  return product.id;
}

async function uploadSyntheticPdfAndWait(input: {
  page: Page;
  projectId: string;
  fileName: string;
  documentMarker: string;
}): Promise<{
  fileVersionId: string;
  fileId: string;
  extractionId: string;
  sha256: string;
  sizeBytes: number;
  documentMarker: string;
}> {
  const pdf = createSyntheticPdf(input.documentMarker);
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const uploadPromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await input.page.getByLabel("选择文件").setInputFiles({
    name: input.fileName,
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await input.page
    .getByRole("button", { name: "上传并识别" })
    .click();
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
          return -1;
        }
        const body = (await extractionResponse.json()) as {
          extraction: { status: string; fields: unknown[] };
        };
        return body.extraction.status === "COMPLETED"
          ? body.extraction.fields.length
          : -1;
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(0);
  return {
    fileVersionId: receipt.fileVersion.id,
    fileId: receipt.fileVersion.fileId,
    extractionId: receipt.extractionId,
    sha256,
    sizeBytes: pdf.byteLength,
    documentMarker: input.documentMarker,
  };
}

async function addScreeningSuggestion(input: {
  page: Page;
  handoffSection: ReturnType<Page["locator"]>;
  suggestionId: string;
}): Promise<string> {
  const suggestion = input.handoffSection.locator(
    `[data-screening-suggestion="${input.suggestionId}"]`,
  );
  await expect(suggestion).toBeVisible();
  const responsePromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/checklist-items"),
  );
  await suggestion
    .locator(
      `[data-screening-suggestion-add="${input.suggestionId}"]`,
    )
    .click();
  const response = await responsePromise;
  expect(response.status(), await response.text()).toBe(201);
  const body = (await response.json()) as { itemId: string };
  await expect(suggestion).toHaveCount(0);
  return body.itemId;
}

test("390px old-building requirement to survey document closure stays bound", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/old-building-survey-closure-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toUpperCase();
  const customerUsername = `closure_survey_customer_${suffix.toLowerCase()}`;
  const salesUsername = `closure_survey_sales_${suffix.toLowerCase()}`;
  const reviewerUsername = `closure_survey_reviewer_${suffix.toLowerCase()}`;
  const projectName = `DEMO_MOCK 广州旧楼需求到勘察资料核对 ${suffix}`;
  const followUpChecklistLabel =
    `DEMO_MOCK 首次勘察电源容量资料 ${suffix}`;
  const publicSupplementRequirement =
    `请补充 DEMO_MOCK 电源容量资料，并确认最终版本 ${suffix}。`;
  const quoteScope =
    `DEMO_MOCK 销售手工报价草稿 ${suffix}：设备与安装金额由销售填写；土建或井道及税费待确认，暂按 0.00 元占位，不构成正式报价或工程审批。`;
  const quoteLines = [
    {
      category: "EQUIPMENT" as const,
      description: `DEMO_MOCK 销售手工填写设备费 ${suffix}`,
      amountYuan: "418000.00",
      amountMinor: 41_800_000,
    },
    {
      category: "INSTALLATION" as const,
      description: `DEMO_MOCK 销售手工填写安装费 ${suffix}`,
      amountYuan: "64000.00",
      amountMinor: 6_400_000,
    },
    {
      category: "CIVIL_SHAFT" as const,
      description:
        `DEMO_MOCK 土建或井道费用待现场确认 ${suffix}，暂按 0.00 元占位`,
      amountYuan: "0.00",
      amountMinor: 0,
    },
    {
      category: "TAX" as const,
      description:
        `DEMO_MOCK 税费待财务确认 ${suffix}，暂按 0.00 元占位`,
      amountYuan: "0.00",
      amountMinor: 0,
    },
  ] as const;
  const quoteExpectedTaxMinor = quoteLines
    .filter((line) => line.category === "TAX")
    .reduce((total, line) => total + line.amountMinor, 0);
  const quoteExpectedSubtotalMinor = quoteLines
    .filter((line) => line.category !== "TAX")
    .reduce((total, line) => total + line.amountMinor, 0);
  const quoteExpectedTotalMinor =
    quoteExpectedSubtotalMinor + quoteExpectedTaxMinor;
  const quoteRejectionReason =
    `DEMO_MOCK 请补齐本轮报价的井道土建与税费明确金额，并清除待确认占位 ${suffix}。`;
  const revisedQuoteScope =
    `DEMO_MOCK 补齐后的合成报价范围 ${suffix}：含设备、安装、井道土建配合及税费；不含电力增容、结构加固和额外装饰。`;
  const revisedQuoteLines = [
    {
      category: "EQUIPMENT" as const,
      description: `DEMO_MOCK 销售补齐设备费 ${suffix}`,
      amountYuan: "426000.00",
      amountMinor: 42_600_000,
    },
    {
      category: "INSTALLATION" as const,
      description: `DEMO_MOCK 销售补齐安装费 ${suffix}`,
      amountYuan: "68000.00",
      amountMinor: 6_800_000,
    },
    {
      category: "CIVIL_SHAFT" as const,
      description: `DEMO_MOCK 销售补齐井道土建配合费 ${suffix}`,
      amountYuan: "30000.00",
      amountMinor: 3_000_000,
    },
    {
      category: "TAX" as const,
      description: `DEMO_MOCK 销售补齐税费 ${suffix}`,
      amountYuan: "12000.00",
      amountMinor: 1_200_000,
    },
  ] as const;
  const revisedQuoteExpectedTaxMinor = revisedQuoteLines
    .filter((line) => line.category === "TAX")
    .reduce((total, line) => total + line.amountMinor, 0);
  const revisedQuoteExpectedSubtotalMinor = revisedQuoteLines
    .filter((line) => line.category !== "TAX")
    .reduce((total, line) => total + line.amountMinor, 0);
  const revisedQuoteExpectedTotalMinor =
    revisedQuoteExpectedSubtotalMinor +
    revisedQuoteExpectedTaxMinor;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const manufacturer = await ownerPrisma.productManufacturer.create({
      data: {
        name: `虚构厂家十层八站 ${suffix}`,
        supplier: `虚构厂家十层八站 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
        sourceReference:
          "DEMO_MOCK 广州旧楼需求到勘察资料核对合成厂家来源",
      },
      select: { id: true },
    });
    const brand = await ownerPrisma.productBrand.create({
      data: {
        manufacturerId: manufacturer.id,
        name: `十层八站品牌 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
      },
      select: { id: true },
    });
    const productId = await createScreeningProduct(ownerPrisma, {
      brandId: brand.id,
      modelCode: `R630-108-${suffix}`,
      // Budget 550,000 keeps the 590,000 survey fixture outside this project's
      // within-budget candidates while preserving real engine score ordering.
      name: `DEMO 540,000 十层八站轮椅候选 ${suffix}`,
      wholeItemPriceAmount: 540_000,
    });

    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 需求到勘察资料核对客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 需求到勘察资料核对销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 需求到勘察资料核对审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    contexts.push(customerContext);
    const salesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    contexts.push(salesContext);
    const reviewerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
    });
    contexts.push(reviewerContext);
    const adminContext = await browser.newContext({ baseURL });
    contexts.push(adminContext);

    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [customerPage, salesPage, reviewerPage]) {
      page.setDefaultTimeout(20_000);
      page.setDefaultNavigationTimeout(40_000);
    }

    await fillLogin(
      customerPage,
      customerUsername,
      customerPassword,
    );
    await customerPage.getByRole("link", { name: "新建项目" }).click();
    await expect(customerPage).toHaveURL(/\/projects\/new$/);
    await customerPage.getByLabel("项目名称").fill(projectName);
    await customerPage
      .getByLabel("项目地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 十层八站合成地址");
    await customerPage
      .getByLabel("安装场景")
      .selectOption(OLD_BUILDING_SCENARIO);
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
      (await projectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );

    const conversationResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/advisor/conversations`),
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

    const messageResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await customerPage
      .getByPlaceholder(/住宅旧楼加装/)
      .fill(
        "住宅旧楼加装，10层，实际停靠8站，层高3米，预算55万，外装不允许，有图纸，需要轮椅通行。",
      );
    await customerPage
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const messageResponse = await messageResponsePromise;
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    const messageBody = (await messageResponse.json()) as {
      requirement: {
        id: string;
        version: number;
        missingFields: string[];
        fields: {
          floorCount?: number;
          stopCount?: number;
          wheelchairAccessRequired?: boolean;
          drawingStatus?: string;
        };
      };
    };
    expect(messageBody.requirement.fields).toMatchObject({
      floorCount: 10,
      stopCount: 8,
      wheelchairAccessRequired: true,
      drawingStatus: "AVAILABLE_NOT_ANALYZED",
    });
    expect(messageBody.requirement.missingFields).toEqual([]);
    await expect(
      customerPage.locator('input[name="floorCount"]'),
    ).toHaveValue("10");
    await expect(
      customerPage.locator('input[name="stopCount"]'),
    ).toHaveValue("8");
    await expect(
      customerPage.locator('select[name="wheelchairAccessRequired"]'),
    ).toHaveValue("true");

    const confirmResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/requirements/confirm`),
    );
    await customerPage
      .getByRole("button", { name: "确认需求" })
      .click();
    const confirmResponse = await confirmResponsePromise;
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(200);
    const confirmedRequirement = (
      (await confirmResponse.json()) as {
        requirement: {
          id: string;
          version: number;
          status: string;
        };
      }
    ).requirement;
    expect(confirmedRequirement.status).toBe("CUSTOMER_CONFIRMED");

    const selectionResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/selection-runs`),
    );
    await customerPage
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const selectionResponse = await selectionResponsePromise;
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    const selectionRun = (
      (await selectionResponse.json()) as {
        run: {
          id: string;
          requirementId: string;
          status: string;
          rulesVersion: string;
          result?: {
            recommendations?: Array<{
              product?: {
                productId?: string;
                specification?: { maxStops?: number };
              };
            }>;
            derivedTargets?: {
              stopCount?: number;
              estimatedBuildingHeightM?: number;
            };
          };
        };
      }
    ).run;
    expect(selectionRun).toMatchObject({
      requirementId: confirmedRequirement.id,
      status: "COMPLETED",
      rulesVersion: "1.1.0",
    });
    expect(selectionRun.result?.recommendations ?? []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          product: expect.objectContaining({
            productId,
            specification: expect.objectContaining({
              maxStops: 8,
            }),
          }),
        }),
      ]),
    );
    expect(selectionRun.result?.derivedTargets).toMatchObject({
      stopCount: 8,
      estimatedBuildingHeightM: 30,
    });
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await customerPage
      .locator("#sales-handoff")
      .scrollIntoViewIfNeeded();
    await customerPage
      .locator('textarea[name="summary"]')
      .fill(
        `DEMO_MOCK 十层八站轮椅需求已完成初筛并提交交接 ${suffix}`,
      );
    await customerPage
      .locator('textarea[name="budgetConcern"]')
      .fill("DEMO_MOCK 请销售按初筛摘要核对井道尺寸与现场条件。");
    const handoffResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await customerPage
      .getByRole("button", { name: "提交销售交接" })
      .click();
    const handoffResponse = await handoffResponsePromise;
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;
    const before = await readBindingSnapshot(
      ownerPrisma,
      projectId,
      handoffId,
    );
    expect(before).toMatchObject({
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      handoffId,
      boundRequirementId: confirmedRequirement.id,
      boundSelectionRunId: selectionRun.id,
      selectionRunRequirementId: confirmedRequirement.id,
    });

    await signIn(adminContext, adminUsername, adminPassword);
    const qualification = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId } },
    );
    expect(
      qualification.status(),
      await qualification.text(),
    ).toBe(201);
    const assignment = await adminContext.request.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId,
          handoffId,
          salesUserId,
        },
      },
    );
    expect(assignment.status(), await assignment.text()).toBe(201);
    const reviewerAssignment = await adminContext.request.post(
      `/api/admin/projects/${projectId}/reviewers`,
      {
        data: {
          reviewerRole: "SURVEY_REVIEWER",
          userId: reviewerUserId,
        },
      },
    );
    expect(
      reviewerAssignment.status(),
      await reviewerAssignment.text(),
    ).toBe(201);

    await signIn(salesContext, salesUsername, salesPassword);
    const proposedAt = new Date(
      Date.now() + 3 * 24 * 60 * 60 * 1000,
    );
    proposedAt.setSeconds(0, 0);
    const appointmentResponse = await salesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-appointments`,
      {
        data: {
          projectId,
          handoffId,
          proposedAt: proposedAt.toISOString(),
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
    const appointmentConfirm = await customerContext.request.post(
      `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
      {
        data: {
          projectId,
          appointmentId,
          action: "CONFIRM",
        },
      },
    );
    expect(
      appointmentConfirm.status(),
      await appointmentConfirm.text(),
    ).toBe(201);
    const attendanceAt = new Date();
    attendanceAt.setSeconds(0, 0);
    const attendanceResponse = await salesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance`,
      {
        data: {
          projectId,
          handoffId,
          appointmentId,
          arrivedAt: attendanceAt.toISOString(),
          pendingMaterials: "",
          nextStep:
            "DEMO_MOCK 等待销售依据初筛建议核对现场。",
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

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const handoffSection = salesPage.locator(
      `#sales-handoff-${handoffId}`,
    );
    await expect(handoffSection).toBeVisible();
    const summarySection = handoffSection.locator(
      '[data-sales-screening-summary="AVAILABLE"]',
    );
    await expect(summarySection).toBeVisible();
    await expect(summarySection).toHaveAttribute(
      "data-screening-requirement-id",
      confirmedRequirement.id,
    );
    await expect(summarySection).toHaveAttribute(
      "data-screening-selection-run-id",
      selectionRun.id,
    );
    await expect(summarySection).toContainText(
      `交接需求 v${confirmedRequirement.version}`,
    );
    await expect(summarySection).toContainText("规则 v1.1.0");
    await expect(
      summarySection.locator('[data-screening-stop-count="8"]'),
    ).toContainText("8 站");
    await expect(summarySection).toContainText("轮椅通行需求");
    await expect(summarySection).toContainText("需要");
    await expect(summarySection).toContainText("不是正式报价");
    await expect(summarySection).toContainText("不构成工程适配结论");
    const candidateCard = summarySection.locator(
      `[data-screening-candidate="${productId}"]`,
    );
    await expect(candidateCard).toHaveAttribute(
      "data-screening-candidate-group",
      "PRIMARY",
    );
    await expect(candidateCard).toContainText("首选方案");
    await expect(
      summarySection.locator(
        `[data-screening-suggestion="${INITIAL_SUGGESTION_ID}"]`,
      ),
    ).toBeVisible();
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.count({
        where: { attendanceId },
      }),
    ).toBe(0);

    const initialChecklistItemId = await addScreeningSuggestion({
      page: salesPage,
      handoffSection,
      suggestionId: INITIAL_SUGGESTION_ID,
    });
    const initialChecklistItem =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: initialChecklistItemId },
      });
    expect(initialChecklistItem).toMatchObject({
      id: initialChecklistItemId,
      projectId,
      handoffId,
      attendanceId,
      requirementId: confirmedRequirement.id,
      requirementProjectId: projectId,
      selectionRunId: selectionRun.id,
      selectionRunProjectId: projectId,
      selectionRunRequirementId: confirmedRequirement.id,
      createdByUserId: salesUserId,
      receivedByUserId: null,
      label: INITIAL_CHECKLIST_LABEL,
      status: "PENDING",
      receivedAt: null,
    });

    await customerPage.goto(
      `/projects/${projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    let customerChecklistSection = customerPage.locator(
      "#survey-checklist",
    );
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: INITIAL_CHECKLIST_LABEL })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await expect(customerChecklistSection).toContainText(
      "上传仅提交文件版本，待补项仍由销售负责人登记收到。",
    );
    await customerPage
      .getByRole("link", { name: "上传补充资料" })
      .click();

    const firstFileName =
      `survey-${initialChecklistItemId}.pdf`;
    const firstDocumentMarker =
      `CHECKLIST_ITEM_ID=${initialChecklistItemId}`;
    const firstUpload = await uploadSyntheticPdfAndWait({
      page: customerPage,
      projectId,
      fileName: firstFileName,
      documentMarker: firstDocumentMarker,
    });
    await expect(
      customerPage.getByText(/上传成功/).first(),
    ).toBeVisible();
    await customerPage.reload({ waitUntil: "networkidle" });
    const firstUploadedCard = customerPage
      .locator("[data-mobile-file-card]")
      .filter({ hasText: firstFileName });
    await expect(firstUploadedCard).toContainText("已识别");
    await customerPage
      .getByRole("link", { name: "返回待补清单" })
      .click();
    customerChecklistSection = customerPage.locator(
      "#survey-checklist",
    );
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: INITIAL_CHECKLIST_LABEL })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: initialChecklistItemId },
        select: {
          status: true,
          receivedByUserId: true,
          receivedAt: true,
        },
      }),
    ).toEqual({
      status: "PENDING",
      receivedByUserId: null,
      receivedAt: null,
    });

    const firstStoredVersion =
      await ownerPrisma.fileVersion.findUniqueOrThrow({
        where: { id: firstUpload.fileVersionId },
        select: {
          id: true,
          fileId: true,
          originalFilename: true,
          sizeBytes: true,
          checksumSha256: true,
          recognitionStatus: true,
          uploadedById: true,
          file: {
            select: {
              projectId: true,
              currentVersionId: true,
            },
          },
          uploadIntent: {
            select: {
              projectId: true,
              completedFileVersionId: true,
              uploadedById: true,
            },
          },
          extractions: {
            select: {
              id: true,
              status: true,
              extractedText: true,
              textBlocks: { select: { text: true } },
              fields: { select: { id: true } },
            },
          },
        },
      });
    expect(firstStoredVersion).toMatchObject({
      id: firstUpload.fileVersionId,
      fileId: firstUpload.fileId,
      originalFilename: firstFileName,
      recognitionStatus: "COMPLETED",
      uploadedById: customerUserId,
      file: {
        projectId,
        currentVersionId: firstUpload.fileVersionId,
      },
      uploadIntent: {
        projectId,
        completedFileVersionId: firstUpload.fileVersionId,
        uploadedById: customerUserId,
      },
    });
    expect(firstStoredVersion.sizeBytes).toBe(
      BigInt(firstUpload.sizeBytes),
    );
    expect(firstStoredVersion.checksumSha256).toBe(
      firstUpload.sha256,
    );
    expect(firstStoredVersion.extractions).toHaveLength(1);
    const firstExtraction = firstStoredVersion.extractions[0];
    expect(firstExtraction).toMatchObject({
      id: firstUpload.extractionId,
      status: "COMPLETED",
    });
    expect(firstExtraction?.fields.length).toBeGreaterThan(0);
    expect(
      firstExtraction?.textBlocks.some((block) =>
        block.text.includes(firstDocumentMarker),
      ),
    ).toBe(true);

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    let salesChecklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const firstReceivePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/checklist-items/${initialChecklistItemId}/received`,
          ),
    );
    await salesChecklistSection
      .locator("li")
      .filter({ hasText: INITIAL_CHECKLIST_LABEL })
      .getByRole("button", { name: "登记已收到" })
      .click();
    const firstReceiveResponse = await firstReceivePromise;
    expect(
      firstReceiveResponse.status(),
      await firstReceiveResponse.text(),
    ).toBe(201);
    const firstReceivedAt = new Date(
      (
        (await firstReceiveResponse.json()) as {
          receivedAt: string;
        }
      ).receivedAt,
    );
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: initialChecklistItemId },
        select: {
          status: true,
          receivedByUserId: true,
          receivedAt: true,
        },
      }),
    ).toEqual({
      status: "RECEIVED",
      receivedByUserId: salesUserId,
      receivedAt: firstReceivedAt,
    });

    await customerPage.goto(
      `/projects/${projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    customerChecklistSection = customerPage.locator(
      "#survey-checklist",
    );
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: INITIAL_CHECKLIST_LABEL }),
    ).toContainText(
      `已收到：${formatBeijingDateTimeLabel(firstReceivedAt)}`,
    );

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const firstReviewPanel = getDocumentReviewPanel(
      salesPage,
      salesChecklistSection,
    );
    const firstSubmissionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await firstReviewPanel
      .getByRole("button", { name: "提交资料完整性审核" })
      .click();
    const firstSubmissionResponse = await firstSubmissionPromise;
    expect(
      firstSubmissionResponse.status(),
      await firstSubmissionResponse.text(),
    ).toBe(201);
    const firstSubmission = (await firstSubmissionResponse.json()) as {
      submissionId: string;
      version: number;
      status: string;
    };
    expect(firstSubmission).toMatchObject({
      version: 1,
      status: "PENDING_REVIEW",
    });

    await signIn(
      reviewerContext,
      reviewerUsername,
      salesPassword,
    );
    await reviewerPage.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    await expect(reviewerPage.locator("body")).toContainText(
      /审核结果不构成工程结论，\s*也不代表正式报价审核通过。/,
    );
    const firstReviewCard = reviewerPage.locator("article").filter({
      has: reviewerPage.getByRole("heading", { name: projectName }),
    });
    await expect(firstReviewCard).toContainText("送审 v1");
    await expect(firstReviewCard).toContainText(
      INITIAL_CHECKLIST_LABEL,
    );
    await firstReviewCard
      .locator('textarea[name="publicRequirement"]')
      .fill(publicSupplementRequirement);
    const returnReviewPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/survey-document-reviews/${firstSubmission.submissionId}`,
          ),
    );
    await firstReviewCard
      .getByRole("button", { name: "填写要求并退回" })
      .click();
    const returnReviewResponse = await returnReviewPromise;
    expect(
      returnReviewResponse.status(),
      await returnReviewResponse.text(),
    ).toBe(200);
    expect(
      (await returnReviewResponse.json()) as {
        status: string;
        decision: string;
      },
    ).toMatchObject({
      status: "RETURNED",
      decision: "RETURNED",
    });

    await customerPage.goto(
      `/projects/${projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerReturnedReview = getDocumentReviewPanel(
      customerPage,
    );
    await expect(customerReturnedReview).toContainText("待补充");
    await expect(customerReturnedReview).toContainText(
      publicSupplementRequirement,
    );
    await expect(customerReturnedReview).not.toContainText(
      reviewerUsername,
    );

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const followUpChecklistForm = salesChecklistSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "添加待补项",
        }),
      });
    await followUpChecklistForm
      .locator('input[name="label"]')
      .fill(followUpChecklistLabel);
    const secondChecklistPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/survey-attendance/` +
              `${attendanceId}/checklist-items`,
          ),
    );
    await followUpChecklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const secondChecklistResponse = await secondChecklistPromise;
    expect(
      secondChecklistResponse.status(),
      await secondChecklistResponse.text(),
    ).toBe(201);
    const followUpChecklistItemId = (
      (await secondChecklistResponse.json()) as {
        itemId: string;
      }
    ).itemId;
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: followUpChecklistItemId },
        select: {
          projectId: true,
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      }),
    ).toEqual({
      projectId,
      handoffId,
      attendanceId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      label: followUpChecklistLabel,
      status: "PENDING",
      receivedAt: null,
    });

    await customerPage.goto(
      `/projects/${projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    customerChecklistSection = customerPage.locator(
      "#survey-checklist",
    );
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: followUpChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerPage
      .getByRole("link", { name: "上传补充资料" })
      .click();
    const secondFileName =
      `survey-${followUpChecklistItemId}.pdf`;
    const secondDocumentMarker =
      `CHECKLIST_ITEM_ID=${followUpChecklistItemId}`;
    const secondUpload = await uploadSyntheticPdfAndWait({
      page: customerPage,
      projectId,
      fileName: secondFileName,
      documentMarker: secondDocumentMarker,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    const secondUploadedCard = customerPage
      .locator("[data-mobile-file-card]")
      .filter({ hasText: secondFileName });
    await expect(secondUploadedCard).toContainText("已识别");
    await customerPage
      .getByRole("link", { name: "返回待补清单" })
      .click();
    await expect(
      customerPage
        .locator("#survey-checklist li")
        .filter({ hasText: followUpChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: followUpChecklistItemId },
        select: {
          status: true,
          receivedByUserId: true,
          receivedAt: true,
        },
      }),
    ).toEqual({
      status: "PENDING",
      receivedByUserId: null,
      receivedAt: null,
    });

    const secondStoredVersion =
      await ownerPrisma.fileVersion.findUniqueOrThrow({
        where: { id: secondUpload.fileVersionId },
        select: {
          id: true,
          fileId: true,
          originalFilename: true,
          sizeBytes: true,
          checksumSha256: true,
          recognitionStatus: true,
          uploadedById: true,
          file: {
            select: {
              projectId: true,
              currentVersionId: true,
            },
          },
          uploadIntent: {
            select: {
              projectId: true,
              completedFileVersionId: true,
              uploadedById: true,
            },
          },
          extractions: {
            select: {
              id: true,
              status: true,
              textBlocks: { select: { text: true } },
              fields: { select: { id: true } },
            },
          },
        },
      });
    expect(secondStoredVersion).toMatchObject({
      id: secondUpload.fileVersionId,
      fileId: secondUpload.fileId,
      originalFilename: secondFileName,
      recognitionStatus: "COMPLETED",
      uploadedById: customerUserId,
      file: {
        projectId,
        currentVersionId: secondUpload.fileVersionId,
      },
      uploadIntent: {
        projectId,
        completedFileVersionId: secondUpload.fileVersionId,
        uploadedById: customerUserId,
      },
    });
    expect(secondStoredVersion.sizeBytes).toBe(
      BigInt(secondUpload.sizeBytes),
    );
    expect(secondStoredVersion.checksumSha256).toBe(
      secondUpload.sha256,
    );
    expect(secondStoredVersion.extractions).toHaveLength(1);
    const secondExtraction = secondStoredVersion.extractions[0];
    expect(secondExtraction).toMatchObject({
      id: secondUpload.extractionId,
      status: "COMPLETED",
    });
    expect(secondExtraction?.fields.length).toBeGreaterThan(0);
    expect(
      secondExtraction?.textBlocks.some((block) =>
        block.text.includes(secondDocumentMarker),
      ),
    ).toBe(true);
    expect(firstUpload.fileVersionId).not.toBe(
      secondUpload.fileVersionId,
    );
    expect(firstUpload.extractionId).not.toBe(
      secondUpload.extractionId,
    );

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const secondReceivePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/checklist-items/${followUpChecklistItemId}/received`,
          ),
    );
    await salesChecklistSection
      .locator("li")
      .filter({ hasText: followUpChecklistLabel })
      .getByRole("button", { name: "登记已收到" })
      .click();
    const secondReceiveResponse = await secondReceivePromise;
    expect(
      secondReceiveResponse.status(),
      await secondReceiveResponse.text(),
    ).toBe(201);
    const secondReceivedAt = new Date(
      (
        (await secondReceiveResponse.json()) as {
          receivedAt: string;
        }
      ).receivedAt,
    );
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findMany({
        where: { attendanceId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          status: true,
          receivedByUserId: true,
          receivedAt: true,
        },
      }),
    ).toEqual([
      {
        id: initialChecklistItemId,
        status: "RECEIVED",
        receivedByUserId: salesUserId,
        receivedAt: firstReceivedAt,
      },
      {
        id: followUpChecklistItemId,
        status: "RECEIVED",
        receivedByUserId: salesUserId,
        receivedAt: secondReceivedAt,
      },
    ]);

    await salesPage.reload({ waitUntil: "networkidle" });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${handoffId}`,
    );
    const secondReviewPanel = getDocumentReviewPanel(
      salesPage,
      salesChecklistSection,
    );
    await expect(secondReviewPanel).toContainText(
      /仅确认到场资料是否齐全，\s*不形成工程结论或报价审核。/,
    );
    const secondSubmissionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await secondReviewPanel
      .getByRole("button", { name: "提交资料完整性审核" })
      .click();
    const secondSubmissionResponse =
      await secondSubmissionPromise;
    expect(
      secondSubmissionResponse.status(),
      await secondSubmissionResponse.text(),
    ).toBe(201);
    const secondSubmission = (await secondSubmissionResponse.json()) as {
      submissionId: string;
      version: number;
      status: string;
    };
    expect(secondSubmission).toMatchObject({
      version: 2,
      status: "PENDING_REVIEW",
    });

    await reviewerPage.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const secondReviewCard = reviewerPage.locator("article").filter({
      has: reviewerPage.getByRole("heading", { name: projectName }),
    });
    await expect(secondReviewCard).toContainText("送审 v2");
    await expect(secondReviewCard).toContainText(
      INITIAL_CHECKLIST_LABEL,
    );
    await expect(secondReviewCard).toContainText(
      followUpChecklistLabel,
    );
    const completeReviewPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/survey-document-reviews/${secondSubmission.submissionId}`,
          ),
    );
    await secondReviewCard
      .getByRole("button", { name: "确认资料齐全" })
      .click();
    const completeReviewResponse = await completeReviewPromise;
    expect(
      completeReviewResponse.status(),
      await completeReviewResponse.text(),
    ).toBe(200);
    expect(
      (await completeReviewResponse.json()) as {
        status: string;
        decision: string;
      },
    ).toMatchObject({
      status: "COMPLETE",
      decision: "CONFIRMED",
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    await customerPage
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    await expect(customerPage).toHaveURL(/\/projects$/);
    const finalProjectCard = customerPage.locator(
      `[data-project-id="${projectId}"]`,
    );
    await expect(finalProjectCard).toBeVisible();
    await finalProjectCard.click();
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );
    const finalAttendance = customerPage.locator(
      "#survey-attendance",
    );
    await expect(finalAttendance).toContainText("已到场");
    await expect(finalAttendance).toContainText(
      /现场进展仅代表勘察安排进度，\s*不构成工程结论、专业确认或正式报价。/,
    );
    const finalReviewPanel = getDocumentReviewPanel(customerPage);
    await expect(finalReviewPanel).toContainText("资料齐全");
    await expect(finalReviewPanel).not.toContainText(
      publicSupplementRequirement,
    );
    const finalChecklist = customerPage.locator("#survey-checklist");
    await expect(
      finalChecklist.getByText(INITIAL_CHECKLIST_LABEL),
    ).toBeVisible();
    await expect(
      finalChecklist.getByText(followUpChecklistLabel),
    ).toBeVisible();
    await expect(finalChecklist.getByText(/已收到：/)).toHaveCount(2);
    const customerBodyText = await customerPage.locator("body").innerText();
    const customerHtml = await customerPage.content();
    expect(customerBodyText).not.toContain(reviewerUsername);
    expect(customerHtml).not.toContain(reviewerUsername);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "acceptance-old-building-requirement-survey-closure-390.png",
      ),
      fullPage: true,
    });

    const finalRequirement =
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: confirmedRequirement.id },
        select: {
          id: true,
          projectId: true,
          installationScenario: true,
          version: true,
          status: true,
          fields: true,
        },
      });
    expect(finalRequirement).toMatchObject({
      id: confirmedRequirement.id,
      projectId,
      installationScenario: OLD_BUILDING_SCENARIO,
      version: confirmedRequirement.version,
      status: "CUSTOMER_CONFIRMED",
      fields: {
        floorCount: 10,
        stopCount: 8,
        wheelchairAccessRequired: true,
      },
    });
    const finalSelectionRun =
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: selectionRun.id },
        select: {
          id: true,
          projectId: true,
          requirementId: true,
          status: true,
          rulesVersion: true,
          outputSnapshot: true,
        },
      });
    expect(finalSelectionRun).toMatchObject({
      id: selectionRun.id,
      projectId,
      requirementId: confirmedRequirement.id,
      status: "COMPLETED",
      rulesVersion: "1.1.0",
    });
    const finalSelectionOutput =
      finalSelectionRun.outputSnapshot as {
        recommendations?: Array<{
          product?: {
            productId?: string;
            specification?: { maxStops?: number };
          };
        }>;
        derivedTargets?: {
          stopCount?: number;
          estimatedBuildingHeightM?: number;
        };
      };
    expect(finalSelectionOutput.recommendations ?? []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          product: expect.objectContaining({
            productId,
            specification: expect.objectContaining({
              maxStops: 8,
            }),
          }),
        }),
      ]),
    );
    expect(finalSelectionOutput.derivedTargets).toMatchObject({
      stopCount: 8,
      estimatedBuildingHeightM: 30,
    });
    expect(
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: handoffId },
        select: {
          projectId: true,
          assignedToId: true,
          boundRequirementId: true,
          boundSelectionRunId: true,
          selectionRunRequirementId: true,
        },
      }),
    ).toEqual({
      projectId,
      assignedToId: salesUserId,
      boundRequirementId: confirmedRequirement.id,
      boundSelectionRunId: selectionRun.id,
      selectionRunRequirementId: confirmedRequirement.id,
    });
    expect(
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: attendanceId },
        select: {
          projectId: true,
          handoffId: true,
          appointmentId: true,
          salesUserId: true,
          requirementId: true,
          requirementProjectId: true,
          selectionRunId: true,
          selectionRunProjectId: true,
          selectionRunRequirementId: true,
        },
      }),
    ).toEqual({
      projectId,
      handoffId,
      appointmentId,
      salesUserId,
      requirementId: confirmedRequirement.id,
      requirementProjectId: projectId,
      selectionRunId: selectionRun.id,
      selectionRunProjectId: projectId,
      selectionRunRequirementId: confirmedRequirement.id,
    });

    const documentSubmissions =
      await ownerPrisma.surveyDocumentSubmission.findMany({
        where: { attendanceId },
        orderBy: { version: "asc" },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          version: true,
          status: true,
          checklistSnapshot: true,
          review: {
            select: {
              decision: true,
              publicRequirement: true,
              reviewerUserId: true,
            },
          },
        },
      });
    expect(documentSubmissions).toHaveLength(2);
    expect(documentSubmissions[0]).toMatchObject({
      id: firstSubmission.submissionId,
      projectId,
      handoffId,
      attendanceId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      version: 1,
      status: "RETURNED",
      review: {
        decision: "RETURNED",
        publicRequirement: publicSupplementRequirement,
        reviewerUserId,
      },
    });
    expect(documentSubmissions[1]).toMatchObject({
      id: secondSubmission.submissionId,
      projectId,
      handoffId,
      attendanceId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      version: 2,
      status: "COMPLETE",
      review: {
        decision: "CONFIRMED",
        publicRequirement: null,
        reviewerUserId,
      },
    });

    const firstSnapshot =
      documentSubmissions[0]?.checklistSnapshot as Array<{
        itemId: string;
        label: string;
        status: string;
      }>;
    const secondSnapshot =
      documentSubmissions[1]?.checklistSnapshot as Array<{
        itemId: string;
        label: string;
        status: string;
      }>;
    expect(firstSnapshot).toHaveLength(1);
    expect(firstSnapshot[0]).toMatchObject({
      itemId: initialChecklistItemId,
      label: INITIAL_CHECKLIST_LABEL,
      status: "RECEIVED",
    });
    expect(secondSnapshot).toHaveLength(2);
    expect(secondSnapshot.map((item) => item.itemId)).toEqual([
      initialChecklistItemId,
      followUpChecklistItemId,
    ]);
    expect(secondSnapshot.map((item) => item.label)).toEqual([
      INITIAL_CHECKLIST_LABEL,
      followUpChecklistLabel,
    ]);
    expect(
      secondSnapshot.every((item) => item.status === "RECEIVED"),
    ).toBe(true);
    expect(
      await ownerPrisma.surveyDocumentSubmission.findUniqueOrThrow({
        where: { id: firstSubmission.submissionId },
        select: {
          status: true,
          checklistSnapshot: true,
          review: {
            select: {
              decision: true,
              publicRequirement: true,
            },
          },
        },
      }),
    ).toEqual({
      status: "RETURNED",
      checklistSnapshot: firstSnapshot,
      review: {
        decision: "RETURNED",
        publicRequirement: publicSupplementRequirement,
      },
    });
    expect(
      await ownerPrisma.surveyDocumentSubmission.count({
        where: { attendanceId, status: "PENDING_REVIEW" },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.quotationDraft.count({
        where: { projectId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId },
      }),
    ).toBe(0);
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        projectId,
        handoffId,
      ),
      0,
    );

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const quoteHandoffSection = salesPage.locator(
      `#sales-handoff-${handoffId}`,
    );
    await expect(quoteHandoffSection).toBeVisible();
    const openQuoteDraftLink = quoteHandoffSection.getByRole("link", {
      name: "打开报价草稿",
    });
    await expect(openQuoteDraftLink).toBeVisible();
    await openQuoteDraftLink.click();
    await expect(salesPage).toHaveURL(
      new RegExp(
        `/admin/sales/${handoffId}/quote\\?projectId=${projectId}$`,
      ),
    );
    await expect(
      salesPage.getByRole("heading", { name: "报价草稿" }),
    ).toBeVisible();
    await expect(salesPage.locator("body")).toContainText(
      "客户不可见",
    );
    await expect(salesPage.locator("body")).toContainText(
      "不构成正式报价、审核结论或采购依据",
    );
    await expect(
      salesPage.locator('textarea[name="scope"]'),
    ).toHaveValue("");
    for (const line of quoteLines) {
      await expect(
        salesPage.locator(
          `input[name="${line.category}Description"]`,
        ),
      ).toHaveValue("");
      await expect(
        salesPage.locator(
          `input[name="${line.category}Amount"]`,
        ),
      ).toHaveValue("0.00");
    }
    await salesPage
      .locator('textarea[name="scope"]')
      .fill(quoteScope);
    for (const line of quoteLines) {
      await salesPage
        .locator(
          `input[name="${line.category}Description"]`,
        )
        .fill(line.description);
      await salesPage
        .locator(`input[name="${line.category}Amount"]`)
        .fill(line.amountYuan);
    }
    const saveQuoteResponsePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/quote`),
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const saveQuoteResponse = await saveQuoteResponsePromise;
    expect(
      saveQuoteResponse.status(),
      await saveQuoteResponse.text(),
    ).toBe(201);
    const savedQuote = (await saveQuoteResponse.json()) as {
      draftId: string;
      versionId: string;
      version: number;
      status: string;
      replayed: boolean;
      customerVisible: boolean;
    };
    expect(savedQuote).toMatchObject({
      version: 1,
      status: "DRAFT",
      replayed: false,
      customerVisible: false,
    });
    await expect(
      salesPage.getByText(/服务端已核算并保存报价草稿 v1/),
    ).toBeVisible();
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(salesPage.locator("body")).toContainText("草稿");
    await expect(
      salesPage
        .locator("section")
        .filter({ hasText: "绑定需求版本" })
        .first(),
    ).toContainText(`v${before.requirementVersion}`);
    await expect(
      salesPage
        .locator("section")
        .filter({ hasText: "绑定选型运行" })
        .first(),
    ).toContainText(before.selectionRunId);
    await expect(
      salesPage.locator('textarea[name="scope"]'),
    ).toHaveValue(quoteScope);
    for (const line of quoteLines) {
      await expect(
        salesPage.locator(
          `input[name="${line.category}Description"]`,
        ),
      ).toHaveValue(line.description);
      await expect(
        salesPage.locator(
          `input[name="${line.category}Amount"]`,
        ),
      ).toHaveValue(line.amountYuan);
    }
    await expect(
      salesPage.getByText("服务端核算总额").locator(".."),
    ).toContainText("¥482,000.00");
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "acceptance-sales-quote-draft-390.png",
      ),
      fullPage: true,
    });

    const quoteDrafts = await ownerPrisma.quotationDraft.findMany({
      where: { projectId, handoffId },
      select: {
        id: true,
        projectId: true,
        handoffId: true,
        createdById: true,
        requirementId: true,
        selectionRunId: true,
        selectionRunRequirementId: true,
        versions: {
          orderBy: { version: "asc" },
          select: {
            id: true,
            version: true,
            status: true,
            scope: true,
            currency: true,
            dataClassification: true,
            subtotalAmountMinor: true,
            taxAmountMinor: true,
            totalAmountMinor: true,
            lines: {
              orderBy: { sortOrder: "asc" },
              select: {
                category: true,
                description: true,
                amountMinor: true,
                sortOrder: true,
              },
            },
            review: {
              select: { decision: true },
            },
            publication: {
              select: { id: true },
            },
          },
        },
      },
    });
    expect(quoteDrafts).toHaveLength(1);
    const quoteDraft = quoteDrafts[0];
    expect(quoteDraft).toMatchObject({
      id: savedQuote.draftId,
      projectId,
      handoffId,
      createdById: salesUserId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      selectionRunRequirementId: confirmedRequirement.id,
    });
    expect(quoteDraft?.versions).toHaveLength(1);
    const quoteDraftVersion = quoteDraft?.versions[0];
    expect(quoteDraftVersion).toMatchObject({
      id: savedQuote.versionId,
      version: 1,
      status: "DRAFT",
      scope: quoteScope,
      currency: "CNY",
      dataClassification: "DEMO_MOCK",
      subtotalAmountMinor: quoteExpectedSubtotalMinor,
      taxAmountMinor: quoteExpectedTaxMinor,
      totalAmountMinor: quoteExpectedTotalMinor,
      review: null,
      publication: null,
    });
    expect(quoteDraftVersion?.lines).toEqual(
      quoteLines.map((line, index) => ({
        category: line.category,
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: index + 1,
      })),
    );
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId },
      }),
    ).toBe(0);

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toHaveCount(0);
    await expect(getDocumentReviewPanel(customerPage)).toContainText(
      "资料齐全",
    );
    const customerAfterQuoteDraftText =
      await customerPage.locator("body").innerText();
    const customerAfterQuoteDraftHtml = await customerPage.content();
    for (const privateQuoteText of [
      quoteScope,
      ...quoteLines.map((line) => line.description),
    ]) {
      expect(customerAfterQuoteDraftText).not.toContain(
        privateQuoteText,
      );
      expect(customerAfterQuoteDraftHtml).not.toContain(
        privateQuoteText,
      );
    }
    expect(
      await ownerPrisma.surveyDocumentSubmission.findUniqueOrThrow({
        where: { id: secondSubmission.submissionId },
        select: { status: true },
      }),
    ).toEqual({ status: "COMPLETE" });
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        projectId,
        handoffId,
      ),
      0,
    );

    const quotePageUrl =
      `/admin/sales/${handoffId}/quote?projectId=${projectId}`;
    const quoteReviewerAssignment =
      await adminContext.request.post(
        `/api/admin/projects/${projectId}/reviewers`,
        {
          data: {
            reviewerRole: "QUOTE_REVIEWER",
            userId: reviewerUserId,
          },
        },
      );
    expect(
      quoteReviewerAssignment.status(),
      await quoteReviewerAssignment.text(),
    ).toBe(201);

    const submitQuoteV1Promise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/quote/submit`,
          ),
    );
    await salesPage
      .getByRole("button", { name: "提交内部审核" })
      .click();
    const submitQuoteV1Response = await submitQuoteV1Promise;
    expect(
      submitQuoteV1Response.status(),
      await submitQuoteV1Response.text(),
    ).toBe(200);
    expect(
      (await submitQuoteV1Response.json()) as {
        versionId: string;
        version: number;
        status: string;
        customerVisible: boolean;
      },
    ).toMatchObject({
      versionId: savedQuote.versionId,
      version: 1,
      status: "INTERNAL_REVIEW_PENDING",
      customerVisible: false,
    });
    await expect(
      salesPage.getByText(/报价草稿 v1 已提交内部审核/),
    ).toBeVisible();

    await reviewerPage.goto("/admin/quote-reviews", {
      waitUntil: "networkidle",
    });
    await expect(reviewerPage.locator("body")).toContainText(
      "审核通过不会自动向客户发布正式报价。",
    );
    const firstQuoteReviewCard = reviewerPage
      .locator("article")
      .filter({ hasText: projectName });
    await expect(firstQuoteReviewCard).toContainText("报价 v1");
    await expect(firstQuoteReviewCard).toContainText("未向客户发布");
    await firstQuoteReviewCard
      .getByRole("link", { name: "查看并发起审核" })
      .click();
    await expect(reviewerPage).toHaveURL(
      new RegExp(
        `/admin/quote-reviews/${savedQuote.versionId}\\?projectId=${projectId}$`,
      ),
    );
    await expect(reviewerPage.locator("h1")).toContainText(
      `${projectName} · 报价 v1`,
    );
    await reviewerPage
      .locator('textarea[name="reason"]')
      .fill(quoteRejectionReason);
    const rejectQuoteResponsePromise =
      reviewerPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response
            .url()
            .endsWith(
              `/api/admin/quote-reviews/${savedQuote.versionId}`,
            ),
      );
    await reviewerPage
      .getByRole("button", { name: "填写原因并退回" })
      .click();
    const rejectQuoteResponse =
      await rejectQuoteResponsePromise;
    expect(
      rejectQuoteResponse.status(),
      await rejectQuoteResponse.text(),
    ).toBe(200);
    expect(
      (await rejectQuoteResponse.json()) as {
        versionId: string;
        version: number;
        status: string;
        decision: string;
        reason: string;
      },
    ).toMatchObject({
      versionId: savedQuote.versionId,
      version: 1,
      status: "INTERNAL_REVIEW_REJECTED",
      decision: "REJECTED",
      reason: quoteRejectionReason,
    });
    await expect(reviewerPage).toHaveURL(
      /\/admin\/quote-reviews\?result=rejected$/,
    );
    await expect(reviewerPage.locator("body")).toContainText(
      "报价版本已退回销售，退回原因已保留在审核历史中。",
    );

    await salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await expect(salesPage.locator("body")).toContainText(
      "内部审核退回",
    );
    await expect(salesPage.locator("body")).toContainText(
      `退回原因：${quoteRejectionReason}`,
    );
    await expect(
      salesPage.getByRole("heading", { name: "发布给客户" }),
    ).toHaveCount(0);
    await expect(
      salesPage.getByRole("button", {
        name: "确认发布给客户",
      }),
    ).toHaveCount(0);
    const rejectedPublishAttempt =
      await salesContext.request.post(
        `/api/admin/sales/${handoffId}/quote/publish`,
        {
          data: {
            projectId,
            handoffId,
            versionId: savedQuote.versionId,
            validUntil: new Date(
              Date.now() + 7 * 24 * 60 * 60 * 1000,
            ).toISOString(),
          },
        },
      );
    expect(
      rejectedPublishAttempt.status(),
      await rejectedPublishAttempt.text(),
    ).toBe(409);
    expect(
      (await rejectedPublishAttempt.json()) as {
        error: { code: string };
      },
    ).toMatchObject({
      error: { code: "QUOTE_NOT_APPROVED" },
    });
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId },
      }),
    ).toBe(0);

    await customerPage.goto(
      `/projects/${projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toHaveCount(0);
    const customerAfterRejectedQuoteText =
      await customerPage.locator("body").innerText();
    for (const rejectedQuoteText of [
      quoteScope,
      ...quoteLines.map((line) => line.description),
    ]) {
      expect(customerAfterRejectedQuoteText).not.toContain(
        rejectedQuoteText,
      );
    }
    expect(customerAfterRejectedQuoteText).not.toContain("482,000.00");

    await salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await salesPage
      .locator('textarea[name="scope"]')
      .fill(revisedQuoteScope);
    for (const line of revisedQuoteLines) {
      await salesPage
        .locator(
          `input[name="${line.category}Description"]`,
        )
        .fill(line.description);
      await salesPage
        .locator(`input[name="${line.category}Amount"]`)
        .fill(line.amountYuan);
    }
    for (const line of revisedQuoteLines) {
      expect(line.description).not.toContain("待确认");
      expect(line.description).not.toContain("占位");
      expect(line.amountMinor).toBeGreaterThan(0);
    }
    const saveRevisedQuotePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/quote`),
    );
    await salesPage
      .getByRole("button", {
        name: "基于退回版本创建新草稿",
      })
      .click();
    const saveRevisedQuoteResponse =
      await saveRevisedQuotePromise;
    expect(
      saveRevisedQuoteResponse.status(),
      await saveRevisedQuoteResponse.text(),
    ).toBe(201);
    const savedRevisedQuote =
      (await saveRevisedQuoteResponse.json()) as {
        draftId: string;
        versionId: string;
        version: number;
        status: string;
        replayed: boolean;
        customerVisible: boolean;
      };
    expect(savedRevisedQuote).toMatchObject({
      draftId: savedQuote.draftId,
      version: 2,
      status: "DRAFT",
      replayed: false,
      customerVisible: false,
    });
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(salesPage.locator("body")).toContainText(
      "内部审核退回",
    );
    await expect(
      salesPage.locator('textarea[name="scope"]'),
    ).toHaveValue(revisedQuoteScope);
    for (const line of revisedQuoteLines) {
      await expect(
        salesPage.locator(
          `input[name="${line.category}Description"]`,
        ),
      ).toHaveValue(line.description);
      await expect(
        salesPage.locator(
          `input[name="${line.category}Amount"]`,
        ),
      ).toHaveValue(line.amountYuan);
    }
    await expect(
      salesPage.getByText("服务端核算总额").locator(".."),
    ).toContainText("¥536,000.00");

    const submitQuoteV2Promise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/quote/submit`,
          ),
    );
    await salesPage
      .getByRole("button", { name: "提交内部审核" })
      .click();
    const submitQuoteV2Response = await submitQuoteV2Promise;
    expect(
      submitQuoteV2Response.status(),
      await submitQuoteV2Response.text(),
    ).toBe(200);
    expect(
      (await submitQuoteV2Response.json()) as {
        versionId: string;
        version: number;
        status: string;
        customerVisible: boolean;
      },
    ).toMatchObject({
      versionId: savedRevisedQuote.versionId,
      version: 2,
      status: "INTERNAL_REVIEW_PENDING",
      customerVisible: false,
    });

    await reviewerPage.goto("/admin/quote-reviews", {
      waitUntil: "networkidle",
    });
    const revisedQuoteReviewCard = reviewerPage
      .locator("article")
      .filter({ hasText: projectName });
    await expect(revisedQuoteReviewCard).toContainText("报价 v2");
    await revisedQuoteReviewCard
      .getByRole("link", { name: "查看并发起审核" })
      .click();
    await expect(reviewerPage).toHaveURL(
      new RegExp(
        `/admin/quote-reviews/${savedRevisedQuote.versionId}\\?projectId=${projectId}$`,
      ),
    );
    await expect(reviewerPage.locator("h1")).toContainText(
      `${projectName} · 报价 v2`,
    );
    const approveQuoteResponsePromise =
      reviewerPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response
            .url()
            .endsWith(
              `/api/admin/quote-reviews/${savedRevisedQuote.versionId}`,
            ),
      );
    await reviewerPage
      .getByRole("button", { name: "审核通过" })
      .click();
    const approveQuoteResponse =
      await approveQuoteResponsePromise;
    expect(
      approveQuoteResponse.status(),
      await approveQuoteResponse.text(),
    ).toBe(200);
    expect(
      (await approveQuoteResponse.json()) as {
        versionId: string;
        version: number;
        status: string;
        decision: string;
      },
    ).toMatchObject({
      versionId: savedRevisedQuote.versionId,
      version: 2,
      status: "INTERNAL_REVIEW_APPROVED",
      decision: "APPROVED",
    });
    await expect(reviewerPage).toHaveURL(
      /\/admin\/quote-reviews\?result=approved$/,
    );
    await expect(reviewerPage.locator("body")).toContainText(
      "报价版本已通过内部审核并锁定。",
    );
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId },
      }),
    ).toBe(0);

    await customerPage.goto(
      `/projects/${projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toHaveCount(0);
    const customerAfterApprovalText =
      await customerPage.locator("body").innerText();
    for (const approvedUnpublishedText of [
      revisedQuoteScope,
      ...revisedQuoteLines.map((line) => line.description),
    ]) {
      expect(customerAfterApprovalText).not.toContain(
        approvedUnpublishedText,
      );
    }
    expect(customerAfterApprovalText).not.toContain("536,000.00");

    await salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await expect(salesPage.locator("body")).toContainText(
      "当前版本已通过内部审核并锁定，不能再生成替代草稿。客户仍不可见。",
    );
    await expect(
      salesPage.getByRole("heading", { name: "发布给客户" }),
    ).toBeVisible();
    await expect(
      salesPage.getByRole("button", {
        name: "确认发布给客户",
      }),
    ).toBeEnabled();
    const quoteValidUntilDate = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    )
      .toISOString()
      .slice(0, 10);
    await salesPage
      .locator('input[name="validUntil"]')
      .fill(quoteValidUntilDate);
    const publishQuoteResponsePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${handoffId}/quote/publish`,
          ),
    );
    await salesPage
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishQuoteResponse =
      await publishQuoteResponsePromise;
    expect(
      publishQuoteResponse.status(),
      await publishQuoteResponse.text(),
    ).toBe(200);
    const publishedQuote =
      (await publishQuoteResponse.json()) as {
        publicationId: string;
        versionId: string;
        version: number;
        replayed: boolean;
      };
    expect(publishedQuote).toMatchObject({
      versionId: savedRevisedQuote.versionId,
      version: 2,
      replayed: false,
    });
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(
      salesPage.getByRole("heading", { name: "报价已发布" }),
    ).toBeVisible();

    const quoteDraftsAfterPublish =
      await ownerPrisma.quotationDraft.findMany({
        where: { projectId, handoffId },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          createdById: true,
          requirementId: true,
          selectionRunId: true,
          selectionRunRequirementId: true,
          versions: {
            orderBy: { version: "asc" },
            select: {
              id: true,
              version: true,
              status: true,
              scope: true,
              subtotalAmountMinor: true,
              taxAmountMinor: true,
              totalAmountMinor: true,
              lines: {
                orderBy: { sortOrder: "asc" },
                select: {
                  category: true,
                  description: true,
                  amountMinor: true,
                  sortOrder: true,
                },
              },
              review: {
                select: {
                  decision: true,
                  reason: true,
                  reviewerUserId: true,
                },
              },
              publication: {
                select: {
                  id: true,
                  projectId: true,
                  handoffId: true,
                  requirementId: true,
                  selectionRunId: true,
                  selectionRunRequirementId: true,
                  publishedById: true,
                },
              },
            },
          },
        },
      });
    expect(quoteDraftsAfterPublish).toHaveLength(1);
    const quoteDraftAfterPublish =
      quoteDraftsAfterPublish[0];
    expect(quoteDraftAfterPublish).toMatchObject({
      id: savedQuote.draftId,
      projectId,
      handoffId,
      createdById: salesUserId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      selectionRunRequirementId: confirmedRequirement.id,
    });
    expect(quoteDraftAfterPublish?.versions).toHaveLength(2);
    const rejectedQuoteVersion =
      quoteDraftAfterPublish?.versions[0];
    const approvedQuoteVersion =
      quoteDraftAfterPublish?.versions[1];
    expect(rejectedQuoteVersion).toMatchObject({
      id: savedQuote.versionId,
      version: 1,
      status: "INTERNAL_REVIEW_REJECTED",
      scope: quoteScope,
      subtotalAmountMinor: quoteExpectedSubtotalMinor,
      taxAmountMinor: quoteExpectedTaxMinor,
      totalAmountMinor: quoteExpectedTotalMinor,
      review: {
        decision: "REJECTED",
        reason: quoteRejectionReason,
        reviewerUserId,
      },
      publication: null,
    });
    expect(approvedQuoteVersion).toMatchObject({
      id: savedRevisedQuote.versionId,
      version: 2,
      status: "INTERNAL_REVIEW_APPROVED",
      scope: revisedQuoteScope,
      subtotalAmountMinor: revisedQuoteExpectedSubtotalMinor,
      taxAmountMinor: revisedQuoteExpectedTaxMinor,
      totalAmountMinor: revisedQuoteExpectedTotalMinor,
      review: {
        decision: "APPROVED",
        reviewerUserId,
      },
      publication: {
        id: publishedQuote.publicationId,
        projectId,
        handoffId,
        requirementId: confirmedRequirement.id,
        selectionRunId: selectionRun.id,
        selectionRunRequirementId:
          confirmedRequirement.id,
        publishedById: salesUserId,
      },
    });
    expect(rejectedQuoteVersion?.lines).toEqual(
      quoteLines.map((line, index) => ({
        category: line.category,
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: index + 1,
      })),
    );
    expect(approvedQuoteVersion?.lines).toEqual(
      revisedQuoteLines.map((line, index) => ({
        category: line.category,
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: index + 1,
      })),
    );
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId, handoffId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { projectId },
      }),
    ).toBe(0);

    await customerPage.goto(
      `/projects/${projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerPublishedQuote =
      customerPage.locator("#published-quote");
    await expect(customerPublishedQuote).toBeVisible();
    await expect(customerPublishedQuote).toContainText(
      "报价版本 v2 · DEMO_MOCK",
    );
    await expect(customerPublishedQuote).toContainText(
      revisedQuoteScope,
    );
    for (const line of revisedQuoteLines) {
      await expect(customerPublishedQuote).toContainText(
        line.description,
      );
    }
    for (const expectedAmount of [
      "426,000.00",
      "68,000.00",
      "30,000.00",
      "12,000.00",
      "536,000.00",
    ]) {
      await expect(customerPublishedQuote).toContainText(
        expectedAmount,
      );
    }
    const currentPublishedScope = customerPublishedQuote.locator(
      "[data-published-quote-scope]",
    );
    await expect(currentPublishedScope).toContainText(
      revisedQuoteScope,
    );
    await expect(currentPublishedScope).not.toContainText(quoteScope);
    const currentPublishedLines = customerPublishedQuote.locator(
      "[data-quote-lines-scroll]",
    );
    for (const rejectedLine of quoteLines) {
      await expect(currentPublishedLines).not.toContainText(
        rejectedLine.description,
      );
    }
    const currentPublishedTotals = customerPublishedQuote.locator(
      "[data-published-quote-totals]",
    );
    await expect(currentPublishedTotals).toContainText(
      "536,000.00",
    );
    await expect(currentPublishedTotals).not.toContainText(
      "482,000.00",
    );
    await expect(customerPublishedQuote).not.toContainText(
      "0.00 元占位",
    );
    await expect(
      customerPublishedQuote.getByRole("link", {
        name: "打印报价单",
      }),
    ).toHaveAttribute(
      "href",
      `/projects/${projectId}/quotes/${publishedQuote.publicationId}/print`,
    );
    await expect(
      customerPublishedQuote.getByLabel("有意向"),
    ).toBeVisible();
    await expect(
      customerPublishedQuote.getByLabel("请销售联系"),
    ).toBeVisible();
    // 本轮范围限定为现有 CONTACT_REQUESTED（请销售联系）反馈。
    // 「需要调整」缺失仍保留为上一轮原始失败证据，不在本轮改判。
    await customerPublishedQuote.getByLabel("请销售联系").check();
    const quoteResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${projectId}/quote-responses`),
    );
    await customerPublishedQuote
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const quoteResponseApiResponse = await quoteResponsePromise;
    expect(
      quoteResponseApiResponse.status(),
      await quoteResponseApiResponse.text(),
    ).toBe(201);
    const quoteResponse = (await quoteResponseApiResponse.json()) as {
      responseId: string;
      publicationId: string;
      version: number;
      responseType: string;
      replayed: boolean;
    };
    expect(quoteResponse).toMatchObject({
      publicationId: publishedQuote.publicationId,
      version: 2,
      responseType: "CONTACT_REQUESTED",
      replayed: false,
    });
    await expect(
      customerPublishedQuote.getByText("已记录：请销售联系"),
    ).toBeVisible();
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPublishedQuote).toBeVisible();
    await expect(customerPublishedQuote).toContainText(
      "报价版本 v2 · DEMO_MOCK",
    );
    await expect(customerPublishedQuote).toContainText(
      "已记录：请销售联系",
    );
    await customerPublishedQuote.screenshot({
      path: path.join(
        screenshotRoot,
        "acceptance-customer-published-quote-contact-request-390.png",
      ),
    });

    const quoteResponses =
      await ownerPrisma.quotationDraftPublicationResponse.findMany({
        where: { projectId },
        select: {
          id: true,
          publicationId: true,
          projectId: true,
          requirementId: true,
          selectionRunId: true,
          customerUserId: true,
          responseType: true,
          publication: {
            select: {
              id: true,
              projectId: true,
              handoffId: true,
              requirementId: true,
              selectionRunId: true,
              selectionRunRequirementId: true,
              versionId: true,
            },
          },
        },
      });
    expect(quoteResponses).toHaveLength(1);
    expect(quoteResponses[0]).toMatchObject({
      id: quoteResponse.responseId,
      publicationId: publishedQuote.publicationId,
      projectId,
      requirementId: confirmedRequirement.id,
      selectionRunId: selectionRun.id,
      customerUserId,
      responseType: "CONTACT_REQUESTED",
      publication: {
        id: publishedQuote.publicationId,
        projectId,
        handoffId,
        requirementId: confirmedRequirement.id,
        selectionRunId: selectionRun.id,
        selectionRunRequirementId: confirmedRequirement.id,
        versionId: savedRevisedQuote.versionId,
      },
    });

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const quoteResponseTodo = salesPage.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"]` +
        `[data-sales-workbench-todo-handoff="${handoffId}"]`,
    );
    await expect(quoteResponseTodo).toBeVisible();
    await expect(quoteResponseTodo).toContainText(projectName);
    await expect(quoteResponseTodo).toContainText(
      "客户请求销售联系",
    );
    await expect(quoteResponseTodo).toContainText("报价 v2");
    await expect(
      quoteResponseTodo.getByRole("link", {
        name: "处理报价回应",
      }),
    ).toHaveAttribute(
      "href",
      new RegExp(
        `/admin/sales/${handoffId}/quote\\?projectId=${projectId}` +
          `&quoteResponseId=${quoteResponse.responseId}#customer-quote-response$`,
      ),
    );
    const salesQuoteResponsesSection = salesPage
      .locator("section")
      .filter({ hasText: "已回应的当前及历史报价" })
      .first();
    await expect(salesQuoteResponsesSection).toBeVisible();
    await expect(
      salesQuoteResponsesSection.locator("ul > li"),
    ).toHaveCount(1);
    await expect(salesQuoteResponsesSection).toContainText(
      projectName,
    );
    await expect(salesQuoteResponsesSection).toContainText(
      "客户请求销售联系 · 报价版本 v2",
    );
    await expect(salesQuoteResponsesSection).toContainText(
      "待联系",
    );
    await expect(salesQuoteResponsesSection).toContainText(
      "当前上下文",
    );
    await expect(
      salesQuoteResponsesSection.getByRole("link", {
        name: "打开对应报价",
      }),
    ).toHaveAttribute(
      "href",
      `/admin/sales/${handoffId}/quote?projectId=${projectId}` +
        `&quoteResponseId=${quoteResponse.responseId}#customer-quote-response`,
    );
    await salesQuoteResponsesSection.screenshot({
      path: path.join(
        screenshotRoot,
        "acceptance-sales-contact-request-workbench-390.png",
      ),
    });

    expect(
      await ownerPrisma.surveyDocumentSubmission.findMany({
        where: { attendanceId },
        orderBy: { version: "asc" },
        select: { version: true, status: true },
      }),
    ).toEqual([
      { version: 1, status: "RETURNED" },
      { version: 2, status: "COMPLETE" },
    ]);
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        projectId,
        handoffId,
      ),
      0,
    );

    console.log(`SURVEY_CLOSURE_PROJECT_ID=${projectId}`);
    console.log(`SURVEY_CLOSURE_HANDOFF_ID=${handoffId}`);
    console.log(
      `SURVEY_CLOSURE_REQUIREMENT_ID=${confirmedRequirement.id}`,
    );
    console.log(
      `SURVEY_CLOSURE_SELECTION_RUN_ID=${selectionRun.id}`,
    );
    console.log(
      `SURVEY_CLOSURE_ATTENDANCE_ID=${attendanceId}`,
    );
    console.log(
      `SURVEY_CLOSURE_CHECKLIST_ITEM_V1_ID=${initialChecklistItemId}`,
    );
    console.log(
      `SURVEY_CLOSURE_CHECKLIST_ITEM_V2_ID=${followUpChecklistItemId}`,
    );
    console.log(
      `SURVEY_CLOSURE_FILE_VERSION_V1_ID=${firstUpload.fileVersionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_EXTRACTION_V1_ID=${firstUpload.extractionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_FILE_VERSION_V2_ID=${secondUpload.fileVersionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_EXTRACTION_V2_ID=${secondUpload.extractionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_REVIEW_V1_ID=${firstSubmission.submissionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_REVIEW_V2_ID=${secondSubmission.submissionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_QUOTE_DRAFT_ID=${quoteDraft?.id}`,
    );
    console.log(
      `SURVEY_CLOSURE_QUOTE_VERSION_ID=${savedQuote.versionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_QUOTE_REVISED_VERSION_ID=${savedRevisedQuote.versionId}`,
    );
    console.log(
      `SURVEY_CLOSURE_QUOTE_PUBLICATION_ID=${publishedQuote.publicationId}`,
    );
    console.log(
      `SURVEY_CLOSURE_QUOTE_RESPONSE_ID=${quoteResponse.responseId}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(contexts.map((context) => context.close()));
  }
});
