import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  readBindingSnapshot,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

const WHEELCHAIR_STEPS_LABEL =
  "楼栋入口到电梯、电梯到家门是否仍有台阶";
const OLD_BUILDING_SCENARIO = "OLD_BUILDING_ADDITION" as const;
const NEW_BUILDING_SCENARIO = "NEW_BUILDING_INSTALLATION" as const;
const EXISTING_RENOVATION_SCENARIO =
  "EXISTING_ELEVATOR_RENOVATION" as const;
type ScreeningScenario =
  | typeof OLD_BUILDING_SCENARIO
  | typeof NEW_BUILDING_SCENARIO
  | typeof EXISTING_RENOVATION_SCENARIO;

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
    maxStops: number | null;
    supportsWheelchairAccess: boolean;
    wheelchairAccessSourceReference: string;
    priceScope: "WHOLE_ITEM" | "EQUIPMENT_ONLY";
    wholeItemPriceAmount: number;
    applicableScenarios?: ScreeningScenario[];
  },
): Promise<string> {
  const sourceReference =
    "DEMO_MOCK 广州旧楼初筛到勘察合成规格来源";
  const priceSourceReference =
    "DEMO_MOCK 广州旧楼初筛到勘察合成整项报价来源";
  const installationFeeAmount =
    input.priceScope === "WHOLE_ITEM" ? 60_000 : null;
  const product = await prisma.productModel.create({
    data: {
      brandId: input.brandId,
      modelCode: input.modelCode,
      configurationCode: "DEFAULT",
      name: input.name,
      applicableScenarios:
        input.applicableScenarios ?? [OLD_BUILDING_SCENARIO],
      verificationStatus: "DEMO_MOCK",
      sourceReference,
      specifications: {
        create: {
          version: 1,
          capacityKg: 630,
          speedMps: 1,
          // Keep this synthetic primary candidate deterministic when other
          // isolated specs leave same-scenario products in the shared test DB.
          maxFloors: 20,
          maxStops: input.maxStops,
          maxTravelM: 51,
          shaftWidthMm: 1500,
          shaftDepthMm: 1400,
          pitDepthMm: 1200,
          overheadMm: 3800,
          machineRoomType: "MRL",
          supportsWheelchairAccess:
            input.supportsWheelchairAccess,
          wheelchairAccessSourceReference:
            input.wheelchairAccessSourceReference,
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
            input.wholeItemPriceAmount -
            (installationFeeAmount ?? 0),
          installationFeeAmount,
          wholeItemPriceAmount:
            input.priceScope === "WHOLE_ITEM"
              ? input.wholeItemPriceAmount
              : null,
          priceScope: input.priceScope,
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

function createReceiptOnlyPdf(label: string): Buffer {
  const escaped = label
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 1 0 0 1 72 720 Tm (${escaped}) Tj ET`;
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
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

async function createHandoffViaApi(
  request: APIRequestContext,
  input: {
    projectName: string;
    installationScenario: ScreeningScenario;
    message: string;
    summary: string;
  },
): Promise<{
  projectId: string;
  handoffId: string;
  requirementId: string;
  selectionRunId: string;
  primaryModelCode: string | null;
}> {
  const projectResponse = await request.post("/api/projects", {
    data: {
      name: input.projectName,
      address:
        "中国广东省广州市越秀区 DEMO_MOCK 初筛到勘察合成地址",
      installationScenario: input.installationScenario,
    },
  });
  expect(
    projectResponse.status(),
    await projectResponse.text(),
  ).toBe(201);
  const projectId = (
    (await projectResponse.json()) as {
      project: { id: string };
    }
  ).project.id;

  const conversationResponse = await request.post(
    `/api/projects/${projectId}/advisor/conversations`,
    {
      data: {
        installationScenario: input.installationScenario,
      },
    },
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

  const messageResponse = await request.post(
    `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
    { data: { content: input.message } },
  );
  expect(
    messageResponse.status(),
    await messageResponse.text(),
  ).toBe(201);
  const messageBody = (await messageResponse.json()) as {
    requirement: {
      id: string;
      version: number;
      missingFields: string[];
    };
  };
  expect(messageBody.requirement.missingFields).toEqual([]);

  const confirmResponse = await request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    {
      data: {
        expectedVersion: messageBody.requirement.version,
      },
    },
  );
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

  const selectionResponse = await request.post(
    `/api/projects/${projectId}/selection-runs`,
    { data: { requirementVersion: confirmedRequirement.version } },
  );
  expect(
    selectionResponse.status(),
    await selectionResponse.text(),
  ).toBe(201);
  const selectionRun = (
    (await selectionResponse.json()) as {
      run: {
        id: string;
        status: string;
        requirementId: string;
        result?: {
          recommendations?: Array<{
            product?: { modelCode?: string };
          }>;
        };
      };
    }
  ).run;
  expect(selectionRun.requirementId).toBe(
    confirmedRequirement.id,
  );
  expect(selectionRun.status).toBe("COMPLETED");

  const handoffResponse = await request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: input.summary,
        budgetConcern:
          "DEMO_MOCK 请销售确认预算与安装范围。",
      },
    },
  );
  expect(
    handoffResponse.status(),
    await handoffResponse.text(),
  ).toBe(201);

  return {
    projectId,
    handoffId: (
      (await handoffResponse.json()) as {
        handoffId: string;
      }
    ).handoffId,
    requirementId: confirmedRequirement.id,
    selectionRunId: selectionRun.id,
    primaryModelCode:
      selectionRun.result?.recommendations?.[0]?.product
        ?.modelCode ?? null,
  };
}

async function addSuggestionFromChecklist(input: {
  page: Page;
  handoffSection: ReturnType<Page["locator"]>;
  suggestionId: string;
}): Promise<void> {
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
  await expect(suggestion).toHaveCount(0);
}

test("390px old-building screening reaches the bound sales survey checklist", async ({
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
      "test-results/old-building-survey-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toUpperCase();
  const customerUsername = `screening_survey_customer_${suffix.toLowerCase()}`;
  const salesUsername = `screening_survey_sales_${suffix.toLowerCase()}`;
  const otherSalesUsername = `screening_survey_other_${suffix.toLowerCase()}`;
  const projectName = `DEMO_MOCK 广州旧楼初筛到勘察 ${suffix}`;
  const projectBName = `DEMO_MOCK 广州旧楼旧交接快照 ${suffix}`;
  const handoffSummary = `DEMO_MOCK 客户确认并初筛后提交销售交接 ${suffix}`;
  const handoffBudgetConcern = `DEMO_MOCK 请核对整项报价与现场尺寸 ${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const manufacturer = await ownerPrisma.productManufacturer.create({
      data: {
        name: `虚构厂家初筛勘察 ${suffix}`,
        supplier: `虚构厂家初筛勘察 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK 初筛到勘察合成厂家来源",
      },
      select: { id: true },
    });
    const brand = await ownerPrisma.productBrand.create({
      data: {
        manufacturerId: manufacturer.id,
        name: `初筛到勘察品牌 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
      },
      select: { id: true },
    });
    const wheelchairSource =
      "DEMO_MOCK 轮椅通行配置来源（非工程适配）";
    const withinBudgetProductId = await createScreeningProduct(
      ownerPrisma,
      {
        brandId: brand.id,
        modelCode: `R630-590-${suffix}`,
        name: `DEMO 590,000 八站基准候选 ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 590_000,
      },
    );
    const overBudgetProductId = await createScreeningProduct(
      ownerPrisma,
      {
        brandId: brand.id,
        modelCode: `R630-630-${suffix}`,
        name: `DEMO 630,000 八站对比候选 ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 630_000,
      },
    );
    const noWheelchairProductId = await createScreeningProduct(
      ownerPrisma,
      {
        brandId: brand.id,
        modelCode: `R630-NW-${suffix}`,
        name: `DEMO 580,000 无轮椅配置候选 ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成配置：不支持轮椅通行",
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 580_000,
      },
    );
    const equipmentOnlyProductId = await createScreeningProduct(
      ownerPrisma,
      {
        brandId: brand.id,
        modelCode: `R630-EQ-${suffix}`,
        name: `DEMO 仅设备价候选 ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "EQUIPMENT_ONLY",
        wholeItemPriceAmount: 580_000,
      },
    );
    const unknownStopsProductId = await createScreeningProduct(
      ownerPrisma,
      {
        brandId: brand.id,
        modelCode: `R630-UNKNOWN-${suffix}`,
        name: `DEMO 停靠站未知候选 ${suffix}`,
        maxStops: null,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 580_000,
      },
    );

    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 初筛到勘察客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 初筛到勘察销售",
      password: salesPassword,
      username: salesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 初筛到勘察另一销售",
      password: salesPassword,
      username: otherSalesUsername,
    });

    const customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    contexts.push(customerContext);
    const salesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    contexts.push(salesContext);
    const otherSalesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    contexts.push(otherSalesContext);
    const adminContext = await browser.newContext({ baseURL });
    contexts.push(adminContext);

    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();
    customerPage.setDefaultTimeout(20_000);
    customerPage.setDefaultNavigationTimeout(40_000);
    salesPage.setDefaultTimeout(20_000);
    salesPage.setDefaultNavigationTimeout(40_000);
    otherSalesPage.setDefaultTimeout(20_000);
    otherSalesPage.setDefaultNavigationTimeout(40_000);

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
      .fill("中国广东省广州市越秀区 DEMO_MOCK 初筛到勘察合成地址");
    await customerPage
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");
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
    const conversationResponse =
      await conversationResponsePromise;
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
        "住宅旧楼加装，8层，实际停靠8站，层高3米，预算60万，外装不允许，有图纸，需要轮椅通行。",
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
          drawingStatus?: string;
          stopCount?: number;
          wheelchairAccessRequired?: boolean;
        };
      };
    };
    expect(messageBody.requirement.fields).toMatchObject({
      stopCount: 8,
      drawingStatus: "AVAILABLE_NOT_ANALYZED",
      wheelchairAccessRequired: true,
    });
    expect(messageBody.requirement.missingFields).toEqual([]);
    await expect(
      customerPage.locator('input[name="stopCount"]'),
    ).toHaveValue("8");
    await expect(
      customerPage.locator('input[name="budgetMax"]'),
    ).toHaveValue("600000");

    const confirmResponsePromise = customerPage.waitForResponse(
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
        };
      }
    ).run;
    expect(selectionRun).toMatchObject({
      requirementId: confirmedRequirement.id,
      status: "COMPLETED",
    });
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await customerPage
      .locator("#sales-handoff")
      .scrollIntoViewIfNeeded();
    await customerPage
      .locator('textarea[name="summary"]')
      .fill(handoffSummary);
    await customerPage
      .locator('textarea[name="budgetConcern"]')
      .fill(handoffBudgetConcern);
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

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("body")).toContainText(
      handoffSummary,
    );
    await expect(customerPage.locator("body")).toContainText(
      "销售交接进度",
    );
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "customer-390-screening-to-handoff.png",
      ),
      fullPage: true,
    });

    await signIn(adminContext, adminUsername, adminPassword);
    for (const userId of [salesUserId, otherSalesUserId]) {
      const qualification = await adminContext.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: userId } },
      );
      expect(
        qualification.status(),
        await qualification.text(),
      ).toBe(201);
    }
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

    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(
      otherSalesContext,
      otherSalesUsername,
      salesPassword,
    );
    await otherSalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);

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
          nextStep: "DEMO_MOCK 等待销售依据初筛建议核对现场。",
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
    await expect(summarySection).toContainText("初筛快照摘要");
    await expect(summarySection).toContainText(
      `交接需求 v${confirmedRequirement.version}`,
    );
    await expect(summarySection).toContainText("规则 v1.1.0");
    await expect(summarySection).toContainText("实际停靠站数");
    await expect(
      summarySection.locator('[data-screening-stop-count="8"]'),
    ).toContainText("8 站");
    await expect(summarySection).toContainText(
      "不是正式报价",
    );
    await expect(summarySection).toContainText(
      "不构成工程适配结论",
    );

    for (const key of [
      "shaftWidthMm",
      "shaftDepthMm",
      "pitDepthMm",
      "overheadMm",
    ]) {
      const check = summarySection.locator(
        `[data-screening-site-check="${key}"]`,
      );
      await expect(check).toHaveAttribute(
        "data-screening-site-status",
        "MISSING_MEASUREMENT",
      );
      await expect(check).toContainText("待现场测量");
    }

    const withinCard = summarySection.locator(
      `[data-screening-candidate="${withinBudgetProductId}"]`,
    );
    await expect(withinCard).toHaveAttribute(
      "data-screening-candidate-group",
      "PRIMARY",
    );
    await expect(withinCard).toContainText("首选方案");
    await expect(withinCard).toContainText(
      "参考预算内，较参考预算上限低 ¥10,000",
    );

    const overBudgetCard = summarySection.locator(
      `[data-screening-candidate="${overBudgetProductId}"]`,
    );
    await expect(overBudgetCard).toHaveAttribute(
      "data-screening-candidate-group",
      "IMPROVEMENT",
    );
    await expect(overBudgetCard).toContainText("值得比较");
    await expect(overBudgetCard).toContainText(
      "超出参考预算 ¥30,000（5%）",
    );

    const unmetCard = summarySection.locator(
      `[data-screening-candidate="${noWheelchairProductId}"]`,
    );
    await expect(unmetCard).toHaveAttribute(
      "data-screening-candidate-group",
      "UNMET",
    );
    await expect(unmetCard).toContainText("不满足需求");
    await expect(unmetCard).toContainText(
      "不进入预算判断",
    );
    await expect(unmetCard).toContainText(
      "原始整项报价（仅留档）：¥580,000",
    );

    const equipmentOnlyCard = summarySection.locator(
      `[data-screening-candidate="${equipmentOnlyProductId}"]`,
    );
    await expect(equipmentOnlyCard).toHaveAttribute(
      "data-screening-candidate-group",
      "BUDGET_UNKNOWN",
    );
    await expect(equipmentOnlyCard).toContainText(
      "总预算暂不可判断：仅有设备价",
    );

    const unknownStopsCard = summarySection.locator(
      `[data-screening-candidate="${unknownStopsProductId}"]`,
    );
    await expect(unknownStopsCard).toHaveAttribute(
      "data-screening-candidate-group",
      "UNKNOWN_SPEC",
    );
    await expect(unknownStopsCard).toContainText(
      "关键规格未知",
    );

    const suggestions = summarySection.locator(
      "[data-screening-suggestion]",
    );
    await expect(suggestions).toHaveCount(5);
    for (const key of [
      "shaftWidthMm",
      "shaftDepthMm",
      "pitDepthMm",
      "overheadMm",
    ]) {
      await expect(
        summarySection.locator(
          `[data-screening-suggestion="site-measure-${key}"]`,
        ),
      ).toBeVisible();
    }
    await expect(
      summarySection.locator(
        '[data-screening-suggestion="drawing-shaft-section"]',
      ),
    ).toHaveCount(0);
    const wheelchairSuggestion = summarySection.locator(
      '[data-screening-suggestion="wheelchair-steps"]',
    );
    await expect(wheelchairSuggestion).toContainText(
      WHEELCHAIR_STEPS_LABEL,
    );
    await expect(wheelchairSuggestion).toContainText(
      "设备支持轮椅通行不等于全程无台阶",
    );
    await expect(
      summarySection.locator('[data-screening-suggestion-mode]'),
    ).toHaveAttribute("data-screening-suggestion-mode", "EDITABLE");
    await handoffSection.screenshot({
      path: path.join(
        screenshotRoot,
        "sales-390-screening-summary.png",
      ),
    });

    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.count({
        where: { attendanceId },
      }),
    ).toBe(0);

    await addSuggestionFromChecklist({
      page: salesPage,
      handoffSection,
      suggestionId: "wheelchair-steps",
    });
    await addSuggestionFromChecklist({
      page: salesPage,
      handoffSection,
      suggestionId: "site-measure-shaftWidthMm",
    });
    await expect(
      handoffSection.locator(
        '[data-screening-suggestion="wheelchair-steps"]',
      ),
    ).toHaveCount(0);
    await expect(
      handoffSection.locator(
        '[data-screening-suggestion="site-measure-shaftWidthMm"]',
      ),
    ).toHaveCount(0);
    await expect(
      handoffSection.locator("li").filter({
        hasText: WHEELCHAIR_STEPS_LABEL,
      }),
    ).toContainText("等待资料");

    const checklistItems =
      await ownerPrisma.surveyAttendanceChecklistItem.findMany({
        where: { attendanceId },
        orderBy: { createdAt: "asc" },
      });
    expect(checklistItems).toHaveLength(2);
    expect(checklistItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId,
          handoffId,
          attendanceId,
          requirementId: confirmedRequirement.id,
          selectionRunId: selectionRun.id,
          createdByUserId: salesUserId,
          label: WHEELCHAIR_STEPS_LABEL,
          status: "PENDING",
          receivedAt: null,
        }),
        expect.objectContaining({
          projectId,
          handoffId,
          attendanceId,
          requirementId: confirmedRequirement.id,
          selectionRunId: selectionRun.id,
          createdByUserId: salesUserId,
          label: "现场测量井道净宽",
          status: "PENDING",
          receivedAt: null,
        }),
      ]),
    );
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.count({
        where: { attendanceId, status: "RECEIVED" },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.surveyDocumentSubmission.count({
        where: { attendanceId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: attendanceId },
        select: {
          arrivedAt: true,
          pendingMaterials: true,
          nextStep: true,
        },
      }),
    ).toMatchObject({
      arrivedAt: attendanceAt,
      pendingMaterials: "",
      nextStep: "DEMO_MOCK 等待销售依据初筛建议核对现场。",
    });

    const duplicateSuggestion = await salesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          label: WHEELCHAIR_STEPS_LABEL,
        },
      },
    );
    expect(
      duplicateSuggestion.status(),
      await duplicateSuggestion.text(),
    ).toBe(409);
    expect(
      ((await duplicateSuggestion.json()) as {
        error: { code: string };
      }).error.code,
    ).toBe("SURVEY_CHECKLIST_ITEM_EXISTS");
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.count({
        where: { attendanceId },
      }),
    ).toBe(2);
    await handoffSection.screenshot({
      path: path.join(
        screenshotRoot,
        "sales-390-screening-suggestions-used.png",
      ),
    });

    const forbiddenSuggestion = await otherSalesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          label: "现场测量井道净深",
        },
      },
    );
    expect(
      forbiddenSuggestion.status(),
      await forbiddenSuggestion.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.count({
        where: { attendanceId },
      }),
    ).toBe(2);

    const projectB = await createReadyHandoffProject(
      customerContext.request,
      projectBName,
    );
    const beforeB = await readBindingSnapshot(
      ownerPrisma,
      projectB.projectId,
      projectB.handoffId,
    );
    const assignmentB = await adminContext.request.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId: projectB.projectId,
          handoffId: projectB.handoffId,
          salesUserId: otherSalesUserId,
        },
      },
    );
    expect(assignmentB.status(), await assignmentB.text()).toBe(201);

    const patchB = await customerContext.request.patch(
      `/api/projects/${projectB.projectId}/requirements`,
      {
        data: {
          expectedVersion: beforeB.requirementVersion,
          budgetMax: 450_000,
        },
      },
    );
    expect(patchB.status(), await patchB.text()).toBe(200);
    const updatedB = (
      (await patchB.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    const confirmB = await customerContext.request.post(
      `/api/projects/${projectB.projectId}/requirements/confirm`,
      { data: { expectedVersion: updatedB.version } },
    );
    expect(confirmB.status(), await confirmB.text()).toBe(200);
    const confirmedB = (
      (await confirmB.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    const selectionB = await customerContext.request.post(
      `/api/projects/${projectB.projectId}/selection-runs`,
      { data: { requirementVersion: confirmedB.version } },
    );
    expect(selectionB.status(), await selectionB.text()).toBe(201);
    const selectionBRun = (
      (await selectionB.json()) as { run: { id: string } }
    ).run;
    expect(selectionBRun.id).not.toBe(beforeB.selectionRunId);

    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(salesPage.locator("body")).not.toContainText(
      projectBName,
    );
    await otherSalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(otherSalesPage.locator("body")).toContainText(
      projectBName,
    );
    await expect(otherSalesPage.locator("body")).not.toContainText(
      projectName,
    );

    const staleSection = otherSalesPage.locator(
      `#sales-handoff-${projectB.handoffId}`,
    );
    await expect(staleSection).toBeVisible();
    const staleSummary = staleSection.locator(
      '[data-sales-screening-summary="AVAILABLE"]',
    );
    await expect(staleSummary).toHaveAttribute(
      "data-screening-requirement-id",
      beforeB.requirementId,
    );
    await expect(staleSummary).toHaveAttribute(
      "data-screening-selection-run-id",
      beforeB.selectionRunId,
    );
    await expect(staleSummary).toContainText("¥500,000");
    await expect(staleSummary).not.toContainText("¥450,000");
    await expect(
      staleSection.locator("[data-screening-suggestion-mode]"),
    ).toHaveAttribute(
      "data-screening-suggestion-mode",
      "READ_ONLY",
    );
    await expect(
      staleSection.locator("[data-screening-suggestion-add]"),
    ).toHaveCount(0);

    const staleFollowUp = await otherSalesContext.request.post(
      `/api/admin/sales/${projectB.handoffId}/notes`,
      {
        data: {
          projectId: projectB.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "DEMO_MOCK 旧交接写入尝试",
          note: "DEMO_MOCK 客户更新需求后不得继续使用旧交接写入",
        },
      },
    );
    expect(
      staleFollowUp.status(),
      await staleFollowUp.text(),
    ).toBe(409);
    expect(
      ((await staleFollowUp.json()) as {
        error: { code: string };
      }).error.code,
    ).toBe("SALES_HANDOFF_CONTEXT_STALE");
    expect(
      await ownerPrisma.salesFollowUpNote.count({
        where: { handoffId: projectB.handoffId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: projectB.handoffId },
        select: {
          boundRequirementId: true,
          boundSelectionRunId: true,
          assignedToId: true,
        },
      }),
    ).toEqual({
      boundRequirementId: beforeB.boundRequirementId,
      boundSelectionRunId: beforeB.boundSelectionRunId,
      assignedToId: otherSalesUserId,
    });

    console.log(`SCREENING_SURVEY_PROJECT_ID=${projectId}`);
    console.log(`SCREENING_SURVEY_HANDOFF_ID=${handoffId}`);
    console.log(
      `SCREENING_SURVEY_REQUIREMENT_ID=${confirmedRequirement.id}`,
    );
    console.log(
      `SCREENING_SURVEY_SELECTION_RUN_ID=${selectionRun.id}`,
    );
    console.log(`SCREENING_SURVEY_ATTENDANCE_ID=${attendanceId}`);
    console.log(
      `SCREENING_SURVEY_STALE_PROJECT_ID=${projectB.projectId}`,
    );
    console.log(`SCREENING_SURVEY_CUSTOMER_USERNAME=${customerUsername}`);
    console.log(`SCREENING_SURVEY_SALES_USERNAME=${salesUsername}`);
    console.log(
      `SCREENING_SURVEY_OTHER_SALES_USERNAME=${otherSalesUsername}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("390px old-building receipt upload does not hide the drawing suggestion", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/old-building-survey-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toUpperCase();
  const customerUsername = `receipt_survey_customer_${suffix.toLowerCase()}`;
  const salesUsername = `receipt_survey_sales_${suffix.toLowerCase()}`;
  const projectName = `DEMO_MOCK 广州旧楼收据补图 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const manufacturer = await ownerPrisma.productManufacturer.create({
      data: {
        name: `虚构厂家收据补图 ${suffix}`,
        supplier: `虚构厂家收据补图 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK 收据补图合成厂家来源",
      },
      select: { id: true },
    });
    const brand = await ownerPrisma.productBrand.create({
      data: {
        manufacturerId: manufacturer.id,
        name: `收据补图品牌 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
      },
      select: { id: true },
    });
    await createScreeningProduct(ownerPrisma, {
      brandId: brand.id,
      modelCode: `R630-RECEIPT-${suffix}`,
      name: `DEMO 590,000 收据补图候选 ${suffix}`,
      maxStops: 8,
      supportsWheelchairAccess: false,
      wheelchairAccessSourceReference:
        "DEMO_MOCK 合成配置：未要求轮椅通行",
      priceScope: "WHOLE_ITEM",
      wholeItemPriceAmount: 590_000,
      applicableScenarios: [OLD_BUILDING_SCENARIO],
    });

    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 收据补图客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 收据补图销售",
      password: salesPassword,
      username: salesUsername,
    });

    const customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const salesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const adminContext = await browser.newContext({ baseURL });
    contexts.push(customerContext, salesContext, adminContext);
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(20_000);
    salesPage.setDefaultNavigationTimeout(40_000);

    await signIn(customerContext, customerUsername, customerPassword);
    const handoff = await createHandoffViaApi(
      customerContext.request,
      {
        projectName,
        installationScenario: OLD_BUILDING_SCENARIO,
        message:
          "住宅旧楼加装，8层，实际停靠8站，层高3米，预算60万，外装不允许。",
        summary: `DEMO_MOCK 仅上传收据仍应提示补图 ${suffix}`,
      },
    );

    const receiptPdf = createReceiptOnlyPdf(
      `DEMO_MOCK RECEIPT ONLY ${suffix}`,
    );
    const intentResponse =
      await customerContext.request.post(
        `/api/projects/${handoff.projectId}/files/upload-intents`,
        {
          headers: {
            "Idempotency-Key": `receipt-${suffix.toLowerCase()}-${Date.now()}`,
          },
          data: {
            displayName: `DEMO_MOCK 收据附件 ${suffix}.pdf`,
            originalFilename: `receipt-${suffix.toLowerCase()}.pdf`,
            declaredMimeType: "application/pdf",
            declaredSizeBytes: receiptPdf.byteLength,
          },
        },
      );
    expect(
      intentResponse.status(),
      await intentResponse.text(),
    ).toBe(201);
    const uploadPath = (
      (await intentResponse.json()) as {
        uploadIntent: { uploadPath: string };
      }
    ).uploadIntent.uploadPath;
    const uploadResponse = await customerContext.request.put(
      uploadPath,
      {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Length": String(receiptPdf.byteLength),
        },
        data: receiptPdf,
      },
    );
    expect(
      uploadResponse.status(),
      await uploadResponse.text(),
    ).toBe(201);
    expect(
      await ownerPrisma.file.count({
        where: {
          projectId: handoff.projectId,
          status: "ACTIVE",
          currentVersionId: { not: null },
        },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: handoff.requirementId },
        select: { fields: true },
      }),
    ).not.toMatchObject({
      fields: { drawingStatus: expect.anything() },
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
          projectId: handoff.projectId,
          handoffId: handoff.handoffId,
          salesUserId,
        },
      },
    );
    expect(
      assignment.status(),
      await assignment.text(),
    ).toBe(201);

    await signIn(salesContext, salesUsername, salesPassword);
    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const handoffSection = salesPage.locator(
      `#sales-handoff-${handoff.handoffId}`,
    );
    await expect(handoffSection).toBeVisible();
    const summarySection = handoffSection.locator(
      '[data-sales-screening-summary="AVAILABLE"]',
    );
    await expect(summarySection).toBeVisible();
    await expect(summarySection).toHaveAttribute(
      "data-screening-requirement-id",
      handoff.requirementId,
    );
    await expect(summarySection).toHaveAttribute(
      "data-screening-selection-run-id",
      handoff.selectionRunId,
    );
    for (const key of [
      "shaftWidthMm",
      "shaftDepthMm",
      "pitDepthMm",
      "overheadMm",
    ]) {
      await expect(
        summarySection.locator(
          `[data-screening-site-check="${key}"]`,
        ),
      ).toHaveAttribute(
        "data-screening-site-status",
        "MISSING_MEASUREMENT",
      );
      await expect(
        summarySection.locator(
          `[data-screening-suggestion="site-measure-${key}"]`,
        ),
      ).toBeVisible();
    }
    await expect(
      summarySection.locator(
        '[data-screening-suggestion="drawing-shaft-section"]',
      ),
    ).toBeVisible();
    await expect(
      summarySection.locator("[data-screening-suggestion]"),
    ).toHaveCount(5);
    await handoffSection.screenshot({
      path: path.join(
        screenshotRoot,
        "sales-390-receipt-keeps-drawing-suggestion.png",
      ),
    });

    console.log(`RECEIPT_SURVEY_PROJECT_ID=${handoff.projectId}`);
    console.log(`RECEIPT_SURVEY_HANDOFF_ID=${handoff.handoffId}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("390px non-old-building handoffs keep the existing sales selection display", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/old-building-survey-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toUpperCase();
  const customerUsername = `non_old_survey_customer_${suffix.toLowerCase()}`;
  const salesUsername = `non_old_survey_sales_${suffix.toLowerCase()}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const manufacturer = await ownerPrisma.productManufacturer.create({
      data: {
        name: `虚构厂家非旧楼 ${suffix}`,
        supplier: `虚构厂家非旧楼 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK 非旧楼合成厂家来源",
      },
      select: { id: true },
    });
    const brand = await ownerPrisma.productBrand.create({
      data: {
        manufacturerId: manufacturer.id,
        name: `非旧楼品牌 ${suffix}`,
        verificationStatus: "DEMO_MOCK",
      },
      select: { id: true },
    });
    const modelCode = `R630-NON-OLD-${suffix}`;
    await createScreeningProduct(ownerPrisma, {
      brandId: brand.id,
      modelCode,
      name: `DEMO 590,000 非旧楼候选 ${suffix}`,
      maxStops: 8,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference:
        "DEMO_MOCK 非旧楼合成配置来源",
      priceScope: "WHOLE_ITEM",
      wholeItemPriceAmount: 590_000,
      applicableScenarios: [
        NEW_BUILDING_SCENARIO,
        EXISTING_RENOVATION_SCENARIO,
      ],
    });

    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 非旧楼客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 非旧楼销售",
      password: salesPassword,
      username: salesUsername,
    });

    const customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const salesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const adminContext = await browser.newContext({ baseURL });
    contexts.push(customerContext, salesContext, adminContext);
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(20_000);
    salesPage.setDefaultNavigationTimeout(40_000);

    await signIn(customerContext, customerUsername, customerPassword);
    const newBuilding = await createHandoffViaApi(
      customerContext.request,
      {
        projectName: `DEMO_MOCK 新建楼非旧楼回归 ${suffix}`,
        installationScenario: NEW_BUILDING_SCENARIO,
        message:
          "新建办公楼，8层，层高3米，预算60万，外装允许，有图纸。",
        summary: `DEMO_MOCK 新建楼保留原销售展示 ${suffix}`,
      },
    );
    const renovation = await createHandoffViaApi(
      customerContext.request,
      {
        projectName: `DEMO_MOCK 既有电梯改造非旧楼回归 ${suffix}`,
        installationScenario: EXISTING_RENOVATION_SCENARIO,
        message:
          "现有电梯改造，办公，6层，层高3米，预算60万，外装不允许，有图纸，现电梯已使用10年。",
        summary: `DEMO_MOCK 既有电梯改造保留原销售展示 ${suffix}`,
      },
    );
    expect(
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: newBuilding.requirementId },
        select: { installationScenario: true },
      }),
    ).toEqual({
      installationScenario: NEW_BUILDING_SCENARIO,
    });
    expect(
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: renovation.requirementId },
        select: { installationScenario: true },
      }),
    ).toEqual({
      installationScenario: EXISTING_RENOVATION_SCENARIO,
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
    for (const handoff of [newBuilding, renovation]) {
      const assignment = await adminContext.request.post(
        "/api/admin/sales/assignments",
        {
          data: {
            projectId: handoff.projectId,
            handoffId: handoff.handoffId,
            salesUserId,
          },
        },
      );
      expect(
        assignment.status(),
        await assignment.text(),
      ).toBe(201);
    }

    await signIn(salesContext, salesUsername, salesPassword);
    await salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    for (const handoff of [newBuilding, renovation]) {
      const section = salesPage.locator(
        `#sales-handoff-${handoff.handoffId}`,
      );
      await expect(section).toBeVisible();
      await expect(
        section.getByText("初步选型", { exact: true }),
      ).toBeVisible();
      await expect(
        section.locator("[data-sales-screening-summary]"),
      ).toHaveCount(0);
      await expect(
        section.locator("[data-screening-suggestion]"),
      ).toHaveCount(0);
      await expect(section).not.toContainText("初筛快照摘要");
      if (handoff.primaryModelCode) {
        await expect(section).toContainText(
          handoff.primaryModelCode,
        );
      } else {
        await expect(section).toContainText(
          "当前没有有效推荐，需人工核对约束。",
        );
      }
    }
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "sales-390-non-old-preserves-original-selection.png",
      ),
      fullPage: true,
    });

    console.log(`NON_OLD_NEW_PROJECT_ID=${newBuilding.projectId}`);
    console.log(
      `NON_OLD_RENOVATION_PROJECT_ID=${renovation.projectId}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(contexts.map((context) => context.close()));
  }
});
