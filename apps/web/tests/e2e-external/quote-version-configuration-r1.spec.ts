import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import type { ProductCreateInput } from "@elevator/contracts";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

function isoAfterDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function dateAfterDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function configurationProductInput(input: {
  suffix: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  wholeItemPriceAmount: number;
  equipmentPriceAmount: number;
  historicalProjectPrice?: boolean;
  maxStops?: number;
  supportsWheelchairAccess?: boolean;
}): ProductCreateInput {
  return {
    manufacturerName: "SYNTHETIC_E2E 报价采用配置厂商",
    brandName: "SYNTHETIC_E2E 报价采用配置品牌",
    modelCode: input.modelCode,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 报价版本采用配置验收（非真实厂家资料或报价）：` +
      `型号 ${input.modelCode}，配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 合成公开来源（非真实资料）；来源日期：2024-05-09；` +
      `https://example.invalid/quote-config-source-${input.suffix}-${input.configurationCode}`,
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 10,
      maxStops: input.maxStops ?? 8,
      maxTravelM: 30,
      shaftWidthMm: 1300,
      shaftDepthMm: 1300,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
      supportsWheelchairAccess: input.supportsWheelchairAccess ?? true,
      wheelchairAccessSourceReference:
        `SYNTHETIC_E2E 合成轮椅配置来源 ${input.configurationCode}`,
    },
    price: {
      minimumAmount: input.wholeItemPriceAmount,
      maximumAmount: input.wholeItemPriceAmount,
      equipmentPriceAmount: input.equipmentPriceAmount,
      installationFeeAmount:
        input.wholeItemPriceAmount - input.equipmentPriceAmount,
      wholeItemPriceAmount: input.wholeItemPriceAmount,
      priceScope: input.historicalProjectPrice
        ? "HISTORICAL_PROJECT_WHOLE_ITEM"
        : "WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: input.historicalProjectPrice
        ? "浙江省衢州市"
        : "DEMO",
      validityStatus: "VALID",
      sourceReference:
        `SYNTHETIC_E2E 价格来源 ${input.configurationCode}；` +
        `2024-05-09；https://example.invalid/quote-config-price-${input.suffix}-${input.configurationCode}`,
    },
  };
}

async function createCatalogProduct(
  request: APIRequestContext,
  input: ProductCreateInput,
): Promise<string> {
  const response = await request.post("/api/admin/catalog/products", {
    data: input,
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { productId: string }).productId;
}

async function getCatalogProduct(
  request: APIRequestContext,
  productId: string,
): Promise<{
  productId: string;
  candidateVersion: string;
  specificationVersion: number;
  priceVersion: number | null;
  name: string;
}> {
  const response = await request.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(response.status(), await response.text()).toBe(200);
  return (
    (await response.json()) as {
      product: {
        productId: string;
        candidateVersion: string;
        specificationVersion: number;
        priceVersion: number | null;
        name: string;
      };
    }
  ).product;
}

async function reviewCatalogProduct(
  request: APIRequestContext,
  productId: string,
  note: string,
): Promise<void> {
  const product = await getCatalogProduct(request, productId);
  const response = await request.post(
    `/api/admin/catalog/products/${productId}/review`,
    {
      data: {
        decision: "VERIFIED",
        note,
        candidateVersion: product.candidateVersion,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

async function createConfirmedSelectionProject(input: {
  request: APIRequestContext;
  projectName: string;
}): Promise<{
  projectId: string;
  requirementId: string;
  requirementVersion: number;
  selectionRunId: string;
  handoffId: string;
}> {
  const projectResponse = await input.request.post("/api/projects", {
    data: {
      name: input.projectName,
      address:
        "中国广东省广州市越秀区 DEMO_MOCK 报价版本采用配置验收地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;
  const conversationResponse = await input.request.post(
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
  const messageResponse = await input.request.post(
    `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
    {
      data: {
        content:
          "住宅旧楼加装，8层，层高约3米，预算60万，外装不允许，需要轮椅通行。",
      },
    },
  );
  expect(
    messageResponse.status(),
    await messageResponse.text(),
  ).toBe(201);
  const draft = (
    (await messageResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement;
  const patched = await input.request.patch(
    `/api/projects/${projectId}/requirements`,
    {
      data: {
        expectedVersion: draft.version,
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        buildingType: "住宅",
        floorCount: 8,
        stopCount: 8,
        floorHeight: 3,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        wheelchairAccessRequired: true,
        shaftWidthMm: 1400,
        clearFields: ["buildingHeight"],
      },
    },
  );
  expect(patched.status(), await patched.text()).toBe(200);
  const editable = (
    (await patched.json()) as { requirement: { version: number } }
  ).requirement;
  const confirmed = await input.request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: editable.version } },
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const requirement = (
    (await confirmed.json()) as {
      requirement: { id: string; version: number };
    }
  ).requirement;
  const selectionResponse = await input.request.post(
    `/api/projects/${projectId}/selection-runs`,
    { data: { requirementVersion: requirement.version } },
  );
  expect(
    selectionResponse.status(),
    await selectionResponse.text(),
  ).toBe(201);
  const selectionRun = (
    (await selectionResponse.json()) as {
      run: { id: string; status: string };
    }
  ).run;
  expect(selectionRun.status).toBe("COMPLETED");
  const handoffResponse = await input.request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 报价采用配置验收交接。",
        budgetConcern: "DEMO_MOCK 请核对报价采用配置。",
      },
    },
  );
  expect(
    handoffResponse.status(),
    await handoffResponse.text(),
  ).toBe(201);
  return {
    projectId,
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    selectionRunId: selectionRun.id,
    handoffId: (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId,
  };
}

async function qualifySales(
  adminRequest: APIRequestContext,
  salesUserId: string,
): Promise<void> {
  const response = await adminRequest.post(
    "/api/admin/sales/qualifications",
    { data: { salesUserId } },
  );
  expect(response.status(), await response.text()).toBe(201);
}

async function assignProjectRoles(
  adminRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    salesUserId: string;
    reviewerUserId: string;
  },
): Promise<void> {
  const assignment = await adminRequest.post(
    "/api/admin/sales/assignments",
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        salesUserId: input.salesUserId,
      },
    },
  );
  expect(assignment.status(), await assignment.text()).toBe(201);
  const reviewerAssignment = await adminRequest.post(
    `/api/admin/projects/${input.projectId}/reviewers`,
    {
      data: {
        reviewerRole: "QUOTE_REVIEWER",
        userId: input.reviewerUserId,
      },
    },
  );
  expect(
    [200, 201],
    await reviewerAssignment.text(),
  ).toContain(reviewerAssignment.status());
}

async function fillAndSaveQuoteDraft(
  page: Page,
  input: {
    handoffId: string;
    scope: string;
    selectedProductId: string | null;
  },
): Promise<{
  draftId: string;
  versionId: string;
  version: number;
  status: string;
  replayed: boolean;
}> {
  const form = page.locator("#quote-draft-form form");
  await form.locator('textarea[name="scope"]').fill(input.scope);
  await form
    .locator('input[name="EQUIPMENTDescription"]')
    .fill("DEMO_MOCK 设备费用说明");
  await form
    .locator('input[name="EQUIPMENTAmount"]')
    .fill("410000.00");
  await form
    .locator('input[name="INSTALLATIONDescription"]')
    .fill("DEMO_MOCK 安装费用说明");
  await form
    .locator('input[name="INSTALLATIONAmount"]')
    .fill("60000.00");
  await form
    .locator('input[name="CIVIL_SHAFTDescription"]')
    .fill("DEMO_MOCK 井道配合说明");
  await form
    .locator('input[name="CIVIL_SHAFTAmount"]')
    .fill("30000.00");
  await form
    .locator('input[name="TAXDescription"]')
    .fill("DEMO_MOCK 税费说明");
  await form.locator('input[name="TAXAmount"]').fill("10000.00");
  const selectedValue = input.selectedProductId ?? "";
  const radio = form.locator(
    `input[name="selectedProductId"][value="${selectedValue}"]`,
  );
  await expect(radio).toBeEnabled();
  await radio.check();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${input.handoffId}/quote`,
  );
  await page
    .getByRole("button", { name: "保存为新版本" })
    .click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  const saved = JSON.parse(text) as {
    draftId: string;
    versionId: string;
    version: number;
    status: string;
    replayed: boolean;
  };
  await page.reload({ waitUntil: "networkidle" });
  return saved;
}

async function submitQuoteDraft(
  page: Page,
  handoffId: string,
): Promise<void> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${handoffId}/quote/submit`,
  );
  await page
    .getByRole("button", { name: "提交内部审核" })
    .click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(200);
  await page.reload({ waitUntil: "networkidle" });
}

async function openReviewAndApprove(
  page: Page,
  input: {
    projectId: string;
    versionId: string;
    expectedBrand: string;
    expectedModel: string;
    expectedConfiguration: string;
    screenshotPath?: string;
  },
): Promise<void> {
  await page.goto(
    `/admin/quote-reviews/${input.versionId}?projectId=${input.projectId}`,
    { waitUntil: "networkidle" },
  );
  const adopted = page.locator(
    '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="REVIEW"]',
  );
  await expect(adopted).toBeVisible();
  await expect(adopted).toContainText(input.expectedBrand);
  await expect(adopted).toContainText(input.expectedModel);
  await expect(adopted).toContainText(input.expectedConfiguration);
  await expect(adopted).toContainText("规格版本 v1");
  if (input.screenshotPath) {
    await adopted.screenshot({ path: input.screenshotPath });
  }
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/quote-reviews/${input.versionId}`,
  );
  await page.getByRole("button", { name: "审核通过" }).click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(200);
}

async function publishViaUi(
  page: Page,
  input: { projectId: string; handoffId: string },
): Promise<void> {
  await page.goto(
    `/admin/sales/${input.handoffId}/quote?projectId=${input.projectId}`,
    { waitUntil: "networkidle" },
  );
  await page
    .locator('input[name="validUntil"]')
    .fill(dateAfterDays(14));
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${input.handoffId}/quote/publish`,
  );
  await page
    .getByRole("button", { name: "确认发布给客户" })
    .click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(200);
  await page.reload({ waitUntil: "networkidle" });
}

function quoteSavePayload(input: {
  projectId: string;
  handoffId: string;
  scope: string;
  selectedProductId: string | null;
}) {
  return {
    projectId: input.projectId,
    handoffId: input.handoffId,
    scope: input.scope,
    selectedProductId: input.selectedProductId,
    lines: [
      {
        category: "EQUIPMENT",
        description: "DEMO_MOCK API 设备费用",
        amountYuan: "410000.00",
      },
      {
        category: "INSTALLATION",
        description: "DEMO_MOCK API 安装费用",
        amountYuan: "60000.00",
      },
      {
        category: "CIVIL_SHAFT",
        description: "DEMO_MOCK API 井道配合",
        amountYuan: "30000.00",
      },
      {
        category: "TAX",
        description: "DEMO_MOCK API 税费",
        amountYuan: "10000.00",
      },
    ],
  };
}

test("quote version adopted configuration follows save, review and manual publish at 390px", async ({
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
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/quote-version-configuration-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const brandName = "SYNTHETIC_E2E 报价采用配置品牌";
  const modelCode = `QB-CFG-${suffix}`;
  const configACode = "QB-630KG-1.0MPS-A";
  const configBCode = "QB-630KG-1.0MPS-B";
  const configCCode = "QB-HIST-630KG-1.0MPS-C";
  const projectName = `DEMO_MOCK 报价采用配置链 ${suffix.toUpperCase()}`;
  const project2Name = `DEMO_MOCK 报价配置隔离与旧流程 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_cfg_customer_${suffix}`;
  const salesUsername = `quote_cfg_sales_${suffix}`;
  const reviewerUsername = `quote_cfg_reviewer_${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  const createContext = async () => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return context;
  };

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价采用配置客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价采用配置销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价采用配置审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const adminContext = await createContext();
    const customerContext = await createContext();
    const salesContext = await createContext();
    const reviewerContext = await createContext();
    const adminRequest = adminContext.request;
    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [customerPage, salesPage, reviewerPage]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(adminContext, adminUsername, adminPassword);
    const productAId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configACode,
        name: "SYNTHETIC_E2E 报价采用配置 A",
        wholeItemPriceAmount: 580_000,
        equipmentPriceAmount: 520_000,
      }),
    );
    const productBId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configBCode,
        name: "SYNTHETIC_E2E 报价采用配置 B",
        wholeItemPriceAmount: 620_000,
        equipmentPriceAmount: 560_000,
      }),
    );
    const productUnmetId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode: `QB-UNMET-${suffix}`,
        configurationCode: "QB-630KG-7STOP-UNMET",
        name: "SYNTHETIC_E2E 不满足需求配置 U",
        wholeItemPriceAmount: 550_000,
        equipmentPriceAmount: 490_000,
        maxStops: 7,
      }),
    );
    await reviewCatalogProduct(
      adminRequest,
      productAId,
      "报价采用配置 A 审核通过（合成）。",
    );
    await reviewCatalogProduct(
      adminRequest,
      productBId,
      "报价采用配置 B 审核通过（合成）。",
    );
    await reviewCatalogProduct(
      adminRequest,
      productUnmetId,
      "报价采用配置 U 审核通过（合成）。",
    );
    await qualifySales(adminRequest, salesUserId);

    await signIn(
      customerContext,
      customerUsername,
      customerPassword,
    );
    const fixture = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName,
    });
    const selectionRun = await ownerPrisma.selectionRun.findUniqueOrThrow({
      where: { id: fixture.selectionRunId },
    });
    const outputRecord = selectionRun.outputSnapshot as Record<
      string,
      unknown
    >;
    const firstCandidateProductId = (
      group: string,
    ): string | null => {
      const list = outputRecord[group];
      if (!Array.isArray(list) || list.length === 0) {
        return null;
      }
      const first = list[0] as Record<string, unknown>;
      if (
        typeof first !== "object" ||
        first === null ||
        typeof first.product !== "object" ||
        first.product === null
      ) {
        return null;
      }
      const product = first.product as Record<string, unknown>;
      return typeof product.productId === "string"
        ? product.productId
        : null;
    };
    const excludedProductId = firstCandidateProductId(
      "excludedCandidates",
    );
    const unmetProductId = firstCandidateProductId("unmetCandidates");
    expect(excludedProductId).not.toBeNull();
    expect(unmetProductId).not.toBeNull();
    expect(
      (outputRecord.unmetCandidates as unknown[]).some((item) => {
        if (typeof item !== "object" || item === null) {
          return false;
        }
        const product = (item as Record<string, unknown>).product;
        return (
          typeof product === "object" &&
          product !== null &&
          (product as Record<string, unknown>).productId ===
            productUnmetId
        );
      }),
    ).toBe(true);

    // Project 2 is created after project 1's snapshot, with a unique
    // historical-price configuration C that is absent from project 1.
    const productCId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode: `QB-OTHER-${suffix}`,
        configurationCode: configCCode,
        name: "SYNTHETIC_E2E 历史项目价配置 C",
        wholeItemPriceAmount: 570_000,
        equipmentPriceAmount: 510_000,
        historicalProjectPrice: true,
      }),
    );
    await reviewCatalogProduct(
      adminRequest,
      productCId,
      "报价采用配置 C 审核通过（合成）。",
    );
    const fixture2 = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName: project2Name,
    });

    await assignProjectRoles(adminRequest, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await assignProjectRoles(adminRequest, {
      projectId: fixture2.projectId,
      handoffId: fixture2.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(
      reviewerContext,
      reviewerUsername,
      salesPassword,
    );

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const optionA = salesPage.locator(
      `[data-quote-config-option="${productAId}"]`,
    );
    const optionB = salesPage.locator(
      `[data-quote-config-option="${productBId}"]`,
    );
    await expect(optionA).toHaveAttribute(
      "data-quote-config-option-selectable",
      "true",
    );
    await expect(optionB).toHaveAttribute(
      "data-quote-config-option-selectable",
      "true",
    );
    await expect(
      salesPage.locator(
        '[data-quote-config-option-selectable="false"]',
      ).first(),
    ).toBeVisible();
    await expect(
      salesPage
        .locator('[data-quote-config-option-selectable="false"]')
        .first()
        .locator('input[type="radio"]'),
    ).toBeDisabled();

    const v1 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: `DEMO_MOCK 首版报价范围（采用配置 A） ${suffix}`,
      selectedProductId: productAId,
    });
    expect(v1).toMatchObject({
      version: 1,
      status: "DRAFT",
      replayed: false,
    });
    const v1Row = await ownerPrisma.quotationDraftVersion.findUniqueOrThrow(
      {
        where: { id: v1.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      },
    );
    expect(v1Row).toMatchObject({
      selectedProductId: productAId,
      selectedSpecificationVersion: 1,
      selectedBrand: brandName,
      selectedModelCode: modelCode,
      selectedConfigurationCode: configACode,
      totalAmountMinor: 51_000_000,
    });
    const salesAdoptedA = salesPage.locator(
      '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="SALES"]',
    );
    await expect(salesAdoptedA).toContainText(brandName);
    await expect(salesAdoptedA).toContainText(modelCode);
    await expect(salesAdoptedA).toContainText(configACode);
    await salesPage
      .locator("[data-quote-config-selection]")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "01-sales-quote-config-options-390.png",
        ),
      });
    await salesAdoptedA.screenshot({
      path: path.join(
        screenshotRoot,
        "02-sales-adopted-config-a-390.png",
      ),
    });

    // Cross-project configuration and forbidden groups are rejected before
    // any new version is created.
    const versionCountBeforeReject =
      await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: v1.draftId },
      });
    const crossProjectAttempt = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: quoteSavePayload({
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          scope: `DEMO_MOCK 跨项目配置拒绝 ${suffix}`,
          selectedProductId: productCId,
        }),
      },
    );
    expect(
      crossProjectAttempt.status(),
      await crossProjectAttempt.text(),
    ).toBe(409);
    expect(
      ((await crossProjectAttempt.json()) as {
        error?: { code?: string };
      }).error?.code,
    ).toBe("QUOTE_SELECTION_OPTION_NOT_FOUND");

    for (const invalidProductId of [
      excludedProductId,
      productUnmetId,
    ]) {
      const invalidAttempt = await salesContext.request.post(
        `/api/admin/sales/${fixture.handoffId}/quote`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: quoteSavePayload({
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            scope: `DEMO_MOCK 不可选配置拒绝 ${suffix}`,
            selectedProductId: invalidProductId,
          }),
        },
      );
      expect(
        invalidAttempt.status(),
        await invalidAttempt.text(),
      ).toBe(409);
      expect(
        ((await invalidAttempt.json()) as {
          error?: { code?: string };
        }).error?.code,
      ).toBe("QUOTE_SELECTION_OPTION_INVALID");
    }
    expect(
      await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: v1.draftId },
      }),
    ).toBe(versionCountBeforeReject);

    // Submit v1, reviewer sees adopted A, approve and manually publish.
    await submitQuoteDraft(salesPage, fixture.handoffId);
    await openReviewAndApprove(reviewerPage, {
      projectId: fixture.projectId,
      versionId: v1.versionId,
      expectedBrand: brandName,
      expectedModel: modelCode,
      expectedConfiguration: configACode,
    });
    await reviewerPage
      .locator(
        '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="REVIEW"]',
      )
      .screenshot({
        path: path.join(
          screenshotRoot,
          "03-reviewer-adopted-config-a-390.png",
        ),
      });
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    const publicationA =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { versionId: v1.versionId },
        select: { id: true },
      });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v1");
    const customerAdoptedA = customerPage.locator(
      '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
    );
    await expect(customerAdoptedA).toContainText(brandName);
    await expect(customerAdoptedA).toContainText(modelCode);
    await expect(customerAdoptedA).toContainText(configACode);
    await expect(customerAdoptedA).toContainText("规格版本 v1");
    await customerPage
      .locator("#published-quote")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "04-customer-published-config-a-390.png",
        ),
      });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${publicationA.id}/print`,
      { waitUntil: "networkidle" },
    );
    const printAdoptedA = customerPage.locator(
      '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="PRINT"]',
    );
    await expect(printAdoptedA).toContainText(configACode);
    await expect(printAdoptedA).toContainText("规格版本 v1");

    // Customer requests adjustment.
    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await customerPage.getByLabel("需要调整").check();
    const responsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerPage
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const adjustmentResponse = await responsePromise;
    const adjustmentText = await adjustmentResponse.text();
    expect(adjustmentResponse.status(), adjustmentText).toBe(201);
    const adjustment = JSON.parse(adjustmentText) as {
      responseId: string;
      publicationId: string;
      version: number;
      responseType: string;
    };
    expect(adjustment).toMatchObject({
      publicationId: publicationA.id,
      version: 1,
      responseType: "ADJUSTMENT_REQUESTED",
    });

    // Sales creates revision draft and changes adopted configuration to B.
    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}&quoteResponseId=${adjustment.responseId}#customer-quote-response`,
      { waitUntil: "networkidle" },
    );
    const revisionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
    );
    await salesPage
      .getByRole("button", { name: "创建修订草稿" })
      .click();
    const revisionResponse = await revisionPromise;
    const revisionText = await revisionResponse.text();
    expect(revisionResponse.status(), revisionText).toBe(201);
    const revision = JSON.parse(revisionText) as {
      versionId: string;
      version: number;
    };
    expect(revision.version).toBe(2);
    await salesPage.reload({ waitUntil: "networkidle" });

    const revised = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: `DEMO_MOCK 修订报价范围（改为配置 B） ${suffix}`,
      selectedProductId: productBId,
    });
    expect(revised).toMatchObject({
      version: 3,
      status: "DRAFT",
      replayed: false,
    });
    const allVersions =
      await ownerPrisma.quotationDraftVersion.findMany({
        where: { draftId: v1.draftId },
        orderBy: { version: "asc" },
        select: {
          id: true,
          version: true,
          selectedProductId: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(allVersions).toEqual([
      expect.objectContaining({
        id: v1.versionId,
        version: 1,
        selectedProductId: productAId,
        selectedConfigurationCode: configACode,
        totalAmountMinor: 51_000_000,
      }),
      expect.objectContaining({
        version: 2,
        selectedProductId: productAId,
        selectedConfigurationCode: configACode,
      }),
      expect.objectContaining({
        id: revised.versionId,
        version: 3,
        selectedProductId: productBId,
        selectedConfigurationCode: configBCode,
        totalAmountMinor: 51_000_000,
      }),
    ]);

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await openReviewAndApprove(reviewerPage, {
      projectId: fixture.projectId,
      versionId: revised.versionId,
      expectedBrand: brandName,
      expectedModel: modelCode,
      expectedConfiguration: configBCode,
    });
    await reviewerPage
      .locator(
        '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="REVIEW"]',
      )
      .screenshot({
        path: path.join(
          screenshotRoot,
          "05-reviewer-adopted-config-b-390.png",
        ),
      });

    // Approved but not yet published: customer still sees configuration A.
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId: fixture.projectId },
      }),
    ).toBe(1);
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerBeforePublish = customerPage.locator(
      '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
    );
    await expect(customerBeforePublish).toContainText(configACode);
    await expect(
      customerPage.locator("#published-quote"),
    ).not.toContainText(configBCode);

    // Manual publish of approved revision shows B to the customer.
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    const publicationB =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { versionId: revised.versionId },
        select: { id: true },
      });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v3");
    const customerAdoptedB = customerPage.locator(
      '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
    );
    await expect(customerAdoptedB).toContainText(configBCode);
    await expect(customerAdoptedB).toContainText(brandName);
    await expect(customerAdoptedB).toContainText(modelCode);
    await customerPage
      .locator("#published-quote")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "06-customer-published-config-b-390.png",
        ),
      });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${publicationB.id}/print`,
      { waitUntil: "networkidle" },
    );
    const printAdoptedB = customerPage.locator(
      '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="PRINT"]',
    );
    await expect(printAdoptedB).toContainText(configBCode);
    await expect(printAdoptedB).toContainText("规格版本 v1");
    await printAdoptedB.screenshot({
      path: path.join(
        screenshotRoot,
        "07-customer-print-config-b-390.png",
      ),
    });

    // Old print link remains invalid after publication switch.
    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${publicationA.id}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("[data-quote-print-stale]"),
    ).toContainText("该报价链接已不是当前版本");

    // Editing the live catalog after publish must not rewrite saved versions.
    const updatedCatalogB = await adminRequest.patch(
      `/api/admin/catalog/products/${productBId}`,
      {
        data: {
          name: "SYNTHETIC_E2E 报价采用配置 B（目录已修改）",
          applicableScenarios: ["OLD_BUILDING_ADDITION"],
          verificationStatus: "UNVERIFIED",
          sourceReference:
            `SYNTHETIC_E2E 目录更新来源；2026-12-01；https://example.invalid/quote-config-updated-${suffix}`,
          specification: {
            capacityKg: 800,
            speedMps: 1.5,
            maxFloors: 12,
            maxStops: 8,
            maxTravelM: 36,
            shaftWidthMm: 1300,
            shaftDepthMm: 1300,
            pitDepthMm: 1200,
            overheadMm: 3800,
            machineRoomType: "MRL",
            supportsWheelchairAccess: true,
            wheelchairAccessSourceReference:
              "SYNTHETIC_E2E 目录更新轮椅来源",
          },
          price: {
            currency: "CNY",
            region: "DEMO",
            equipmentPriceAmount: 600_000,
            wholeItemPriceAmount: 680_000,
            priceScope: "WHOLE_ITEM",
            priceEvidenceConflict: false,
            sourceReference:
              `SYNTHETIC_E2E 目录更新价格来源；2026-12-01；https://example.invalid/quote-config-updated-price-${suffix}`,
            validityStatus: "VALID",
          },
        },
      },
    );
    expect(
      updatedCatalogB.status(),
      await updatedCatalogB.text(),
    ).toBe(200);
    const updatedProductB = await getCatalogProduct(
      adminRequest,
      productBId,
    );
    expect(updatedProductB.specificationVersion).toBe(2);
    expect(updatedProductB.priceVersion).toBe(2);
    const savedVersionsAfterCatalogEdit =
      await ownerPrisma.quotationDraftVersion.findMany({
        where: { draftId: v1.draftId },
        orderBy: { version: "asc" },
        select: {
          version: true,
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(savedVersionsAfterCatalogEdit).toEqual([
      expect.objectContaining({
        version: 1,
        selectedProductId: productAId,
        selectedSpecificationVersion: 1,
        selectedConfigurationCode: configACode,
      }),
      expect.objectContaining({
        version: 2,
        selectedProductId: productAId,
        selectedConfigurationCode: configACode,
      }),
      expect.objectContaining({
        version: 3,
        selectedProductId: productBId,
        selectedSpecificationVersion: 1,
        selectedBrand: brandName,
        selectedModelCode: modelCode,
        selectedConfigurationCode: configBCode,
        totalAmountMinor: 51_000_000,
      }),
    ]);
    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
      ),
    ).toContainText("规格版本 v1");
    await customerPage
      .locator("#published-quote")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "08-customer-after-catalog-edit-390.png",
        ),
      });

    // Project 2: historical-price candidate C, idempotent duplicate save, and
    // a no-selection version that preserves the legacy flow.
    const project2Selection =
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: fixture2.selectionRunId },
      });
    expect(
      JSON.stringify(project2Selection.outputSnapshot).includes(
        productCId,
      ),
    ).toBe(true);
    const requestKeyC = randomUUID();
    const saveCPayload = quoteSavePayload({
      projectId: fixture2.projectId,
      handoffId: fixture2.handoffId,
      scope: `DEMO_MOCK 历史项目价配置 C 报价范围 ${suffix}`,
      selectedProductId: productCId,
    });
    const saveCFirst = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote`,
      {
        headers: { "X-Request-Id": requestKeyC },
        data: saveCPayload,
      },
    );
    expect(saveCFirst.status(), await saveCFirst.text()).toBe(201);
    const savedC = (await saveCFirst.json()) as {
      draftId: string;
      versionId: string;
      version: number;
      replayed: boolean;
    };
    const saveCReplay = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote`,
      {
        headers: { "X-Request-Id": requestKeyC },
        data: saveCPayload,
      },
    );
    expect(saveCReplay.status(), await saveCReplay.text()).toBe(200);
    const replayedC = (await saveCReplay.json()) as {
      versionId: string;
      version: number;
      replayed: boolean;
    };
    expect(replayedC).toMatchObject({
      versionId: savedC.versionId,
      version: 1,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: savedC.draftId },
      }),
    ).toBe(1);
    const savedCRow =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: savedC.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(savedCRow).toMatchObject({
      selectedProductId: productCId,
      selectedSpecificationVersion: 1,
      selectedBrand: brandName,
      selectedModelCode: `QB-OTHER-${suffix}`,
      selectedConfigurationCode: configCCode,
      totalAmountMinor: 51_000_000,
    });

    const saveNoSelection = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: quoteSavePayload({
          projectId: fixture2.projectId,
          handoffId: fixture2.handoffId,
          scope: `DEMO_MOCK 不指定配置的旧流程范围 ${suffix}`,
          selectedProductId: null,
        }),
      },
    );
    expect(
      saveNoSelection.status(),
      await saveNoSelection.text(),
    ).toBe(201);
    const v2Project2 = (await saveNoSelection.json()) as {
      draftId: string;
      versionId: string;
      version: number;
    };
    expect(v2Project2.version).toBe(2);
    const savedLegacyRow =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: v2Project2.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(savedLegacyRow).toEqual({
      selectedProductId: null,
      selectedSpecificationVersion: null,
      selectedBrand: null,
      selectedModelCode: null,
      selectedConfigurationCode: null,
      totalAmountMinor: 51_000_000,
    });
    const submitProject2 = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote/submit`,
      {
        data: {
          projectId: fixture2.projectId,
          handoffId: fixture2.handoffId,
          draftVersionId: v2Project2.versionId,
        },
      },
    );
    expect(
      submitProject2.status(),
      await submitProject2.text(),
    ).toBe(200);
    const reviewProject2 = await reviewerContext.request.post(
      `/api/admin/quote-reviews/${v2Project2.versionId}`,
      {
        data: {
          projectId: fixture2.projectId,
          versionId: v2Project2.versionId,
          decision: "APPROVED",
        },
      },
    );
    expect(
      reviewProject2.status(),
      await reviewProject2.text(),
    ).toBe(200);
    const publishProject2 = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote/publish`,
      {
        data: {
          projectId: fixture2.projectId,
          handoffId: fixture2.handoffId,
          versionId: v2Project2.versionId,
          validUntil: isoAfterDays(14),
        },
      },
    );
    expect(
      publishProject2.status(),
      await publishProject2.text(),
    ).toBe(200);
    const publicationLegacy = (
      (await publishProject2.json()) as { publicationId: string }
    ).publicationId;
    await customerPage.goto(
      `/projects/${fixture2.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        '#published-quote [data-quote-adopted-configuration]',
      ),
    ).toHaveCount(0);
    await customerPage.goto(
      `/projects/${fixture2.projectId}/quotes/${publicationLegacy}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("[data-quote-adopted-configuration]"),
    ).toHaveCount(0);

    // A revision created from a published version without a configuration
    // remains unassigned; inheritance never invents a selection.
    const legacyAdjustmentResponse = await customerContext.request.post(
      `/api/projects/${fixture2.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture2.projectId,
          publicationId: publicationLegacy,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      legacyAdjustmentResponse.status(),
      await legacyAdjustmentResponse.text(),
    ).toBe(201);
    const legacyAdjustment = (await legacyAdjustmentResponse.json()) as {
      responseId: string;
    };
    const legacyRevisionResponse = await salesContext.request.post(
      `/api/admin/sales/${fixture2.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture2.projectId,
          handoffId: fixture2.handoffId,
          quoteResponseId: legacyAdjustment.responseId,
          quotePublicationId: publicationLegacy,
        },
      },
    );
    expect(
      legacyRevisionResponse.status(),
      await legacyRevisionResponse.text(),
    ).toBe(201);
    const legacyRevision = (await legacyRevisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(legacyRevision.version).toBe(3);
    const legacyRevisionRow =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: legacyRevision.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          revision: {
            select: {
              sourceVersionId: true,
              sourcePublicationId: true,
            },
          },
        },
      });
    expect(legacyRevisionRow).toEqual({
      selectedProductId: null,
      selectedSpecificationVersion: null,
      selectedBrand: null,
      selectedModelCode: null,
      selectedConfigurationCode: null,
      revision: {
        sourceVersionId: v2Project2.versionId,
        sourcePublicationId: publicationLegacy,
      },
    });

    const project2Versions =
      await ownerPrisma.quotationDraftVersion.findMany({
        where: { draftId: savedC.draftId },
        orderBy: { version: "asc" },
        select: {
          version: true,
          selectedProductId: true,
          totalAmountMinor: true,
        },
      });
    expect(project2Versions).toEqual([
      expect.objectContaining({
        version: 1,
        selectedProductId: productCId,
        totalAmountMinor: 51_000_000,
      }),
      expect.objectContaining({
        version: 2,
        selectedProductId: null,
        totalAmountMinor: 51_000_000,
      }),
      expect.objectContaining({
        version: 3,
        selectedProductId: null,
        totalAmountMinor: 51_000_000,
      }),
    ]);

    console.log(
      JSON.stringify({
        event: "QUOTE_VERSION_CONFIGURATION_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        legacyProjectId: fixture2.projectId,
        selectionRunId: fixture.selectionRunId,
        productIds: {
          configA: productAId,
          configB: productBId,
          historicalConfigC: productCId,
        },
        versions: {
          v1: { versionId: v1.versionId, publicationId: publicationA.id, configuration: configACode },
          revisionDraft: revision.versionId,
          revised: { versionId: revised.versionId, publicationId: publicationB.id, configuration: configBCode },
        },
        quoteTotalMinor: 51_000_000,
        screenshots: [
          "01-sales-quote-config-options-390.png",
          "02-sales-adopted-config-a-390.png",
          "03-reviewer-adopted-config-a-390.png",
          "04-customer-published-config-a-390.png",
          "05-reviewer-adopted-config-b-390.png",
          "06-customer-published-config-b-390.png",
          "07-customer-print-config-b-390.png",
          "08-customer-after-catalog-edit-390.png",
        ],
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close()),
    );
    await ownerPrisma.$disconnect();
  }
});

test("revision draft inherits published configuration when only installation fee changes at 390px", async ({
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
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/quote-version-configuration-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}i`;
  const brandName = "SYNTHETIC_E2E 报价采用配置品牌";
  const modelCode = `QB-INHERIT-${suffix}`;
  const configCode = "QB-INHERIT-A-630KG";
  const projectName = `DEMO_MOCK 报价修订继承配置 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_inherit_customer_${suffix}`;
  const salesUsername = `quote_inherit_sales_${suffix}`;
  const reviewerUsername = `quote_inherit_reviewer_${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  const createContext = async () => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return context;
  };

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 修订继承配置客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 修订继承配置销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 修订继承配置审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const adminContext = await createContext();
    const customerContext = await createContext();
    const salesContext = await createContext();
    const reviewerContext = await createContext();
    const adminRequest = adminContext.request;
    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [customerPage, salesPage, reviewerPage]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(adminContext, adminUsername, adminPassword);
    const productAId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configCode,
        name: "SYNTHETIC_E2E 修订继承配置 A",
        wholeItemPriceAmount: 590_000,
        equipmentPriceAmount: 530_000,
      }),
    );
    await reviewCatalogProduct(
      adminRequest,
      productAId,
      "修订继承配置 A 审核通过（合成）。",
    );
    await qualifySales(adminRequest, salesUserId);
    await signIn(
      customerContext,
      customerUsername,
      customerPassword,
    );
    const fixture = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName,
    });
    await assignProjectRoles(adminRequest, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, salesPassword);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const v1 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: `DEMO_MOCK 首版采用配置 A 的范围 ${suffix}`,
      selectedProductId: productAId,
    });
    await submitQuoteDraft(salesPage, fixture.handoffId);
    await openReviewAndApprove(reviewerPage, {
      projectId: fixture.projectId,
      versionId: v1.versionId,
      expectedBrand: brandName,
      expectedModel: modelCode,
      expectedConfiguration: configCode,
    });
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    const publicationA =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { versionId: v1.versionId },
        select: { id: true },
      });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
      ),
    ).toContainText(configCode);
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("¥510,000.00");

    await customerPage.getByLabel("需要调整").check();
    const responsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerPage
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const adjustmentResponse = await responsePromise;
    const adjustmentText = await adjustmentResponse.text();
    expect(adjustmentResponse.status(), adjustmentText).toBe(201);
    const adjustment = JSON.parse(adjustmentText) as {
      responseId: string;
      publicationId: string;
    };
    expect(adjustment.publicationId).toBe(publicationA.id);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}&quoteResponseId=${adjustment.responseId}#customer-quote-response`,
      { waitUntil: "networkidle" },
    );
    const revisionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
    );
    await salesPage
      .getByRole("button", { name: "创建修订草稿" })
      .click();
    const revisionResponse = await revisionPromise;
    const revisionText = await revisionResponse.text();
    expect(revisionResponse.status(), revisionText).toBe(201);
    const revision = JSON.parse(revisionText) as {
      revisionId: string;
      versionId: string;
      version: number;
    };
    expect(revision.version).toBe(2);

    const inheritedDraft =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: revision.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(inheritedDraft).toMatchObject({
      selectedProductId: productAId,
      selectedSpecificationVersion: 1,
      selectedBrand: brandName,
      selectedModelCode: modelCode,
      selectedConfigurationCode: configCode,
      totalAmountMinor: 51_000_000,
    });

    // Replaying revision creation returns the same inherited draft and keeps
    // the revision/history append-only.
    const replayedRevision = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.id,
        },
      },
    );
    expect(
      replayedRevision.status(),
      await replayedRevision.text(),
    ).toBe(200);
    expect(
      (await replayedRevision.json()) as {
        versionId: string;
        version: number;
        replayed: boolean;
      },
    ).toMatchObject({
      versionId: revision.versionId,
      version: 2,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftRevision.count({
        where: { sourceResponseId: adjustment.responseId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: v1.draftId },
      }),
    ).toBe(2);

    await salesPage.reload({ waitUntil: "networkidle" });
    const form = salesPage.locator("#quote-draft-form form");
    await expect(
      form.locator(
        `input[name="selectedProductId"][value="${productAId}"]`,
      ),
    ).toBeChecked();
    const salesAdoptedA = salesPage.locator(
      '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="SALES"]',
    );
    await expect(salesAdoptedA).toContainText(configCode);
    await expect(
      form.locator('input[name="INSTALLATIONAmount"]'),
    ).toHaveValue("60000.00");
    await form
      .locator('input[name="INSTALLATIONAmount"]')
      .fill("65000.00");
    await salesPage
      .locator("#quote-draft-form")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "09-revision-inherits-a-only-install-fee-390.png",
        ),
      });
    const saveResponsePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote`,
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const saveResponse = await saveResponsePromise;
    const saveText = await saveResponse.text();
    expect(saveResponse.status(), saveText).toBe(201);
    const v3 = JSON.parse(saveText) as {
      versionId: string;
      version: number;
    };
    expect(v3.version).toBe(3);
    await salesPage.reload({ waitUntil: "networkidle" });

    const versionsAfterSave =
      await ownerPrisma.quotationDraftVersion.findMany({
        where: { draftId: v1.draftId },
        orderBy: { version: "asc" },
        select: {
          id: true,
          version: true,
          selectedProductId: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
          lines: {
            orderBy: { sortOrder: "asc" },
            select: { category: true, amountMinor: true },
          },
        },
      });
    expect(versionsAfterSave).toEqual([
      expect.objectContaining({
        id: v1.versionId,
        version: 1,
        selectedProductId: productAId,
        selectedConfigurationCode: configCode,
        totalAmountMinor: 51_000_000,
      }),
      expect.objectContaining({
        id: revision.versionId,
        version: 2,
        selectedProductId: productAId,
        selectedConfigurationCode: configCode,
        totalAmountMinor: 51_000_000,
      }),
      expect.objectContaining({
        id: v3.versionId,
        version: 3,
        selectedProductId: productAId,
        selectedConfigurationCode: configCode,
        totalAmountMinor: 51_500_000,
      }),
    ]);
    expect(
      versionsAfterSave[2]?.lines.map((line) => ({
        category: line.category,
        amountMinor: line.amountMinor,
      })),
    ).toEqual([
      { category: "EQUIPMENT", amountMinor: 41_000_000 },
      { category: "INSTALLATION", amountMinor: 6_500_000 },
      { category: "CIVIL_SHAFT", amountMinor: 3_000_000 },
      { category: "TAX", amountMinor: 1_000_000 },
    ]);
    expect(versionsAfterSave[0]?.lines).toEqual(
      versionsAfterSave[1]?.lines,
    );

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await openReviewAndApprove(reviewerPage, {
      projectId: fixture.projectId,
      versionId: v3.versionId,
      expectedBrand: brandName,
      expectedModel: modelCode,
      expectedConfiguration: configCode,
      screenshotPath: path.join(
        screenshotRoot,
        "10-reviewer-revision-inherits-a-390.png",
      ),
    });
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    const publicationV3 =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { versionId: v3.versionId },
        select: { id: true },
      });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v3");
    const customerAdopted = customerPage.locator(
      '#published-quote [data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]',
    );
    await expect(customerAdopted).toContainText(configCode);
    await expect(customerAdopted).toContainText(brandName);
    await expect(customerAdopted).toContainText(modelCode);
    await expect(
      customerPage.locator(
        '#published-quote [data-quote-line-cell="amount"]',
      ).nth(1),
    ).toContainText("¥65,000.00");
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("¥515,000.00");
    await customerPage
      .locator("#published-quote")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "11-customer-revision-inherits-a-390.png",
        ),
      });
    const historicalV1 =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: v1.versionId },
        select: {
          selectedProductId: true,
          selectedConfigurationCode: true,
          totalAmountMinor: true,
        },
      });
    expect(historicalV1).toEqual({
      selectedProductId: productAId,
      selectedConfigurationCode: configCode,
      totalAmountMinor: 51_000_000,
    });

    // Explicitly clearing the inherited selection on a later revision must
    // survive save; the inheritance trigger only handles revision creation.
    const clearAdjustmentResponse = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          publicationId: publicationV3.id,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      clearAdjustmentResponse.status(),
      await clearAdjustmentResponse.text(),
    ).toBe(201);
    const clearAdjustment = (await clearAdjustmentResponse.json()) as {
      responseId: string;
    };
    const clearRevisionResponse = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: clearAdjustment.responseId,
          quotePublicationId: publicationV3.id,
        },
      },
    );
    expect(
      clearRevisionResponse.status(),
      await clearRevisionResponse.text(),
    ).toBe(201);
    const clearRevision = (await clearRevisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(clearRevision.version).toBe(4);
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: clearRevision.versionId },
        select: { selectedProductId: true },
      }),
    ).toEqual({ selectedProductId: productAId });
    const clearedSaveResponse = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: quoteSavePayload({
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          scope: `DEMO_MOCK 修订显式清除配置范围 ${suffix}`,
          selectedProductId: null,
        }),
      },
    );
    expect(
      clearedSaveResponse.status(),
      await clearedSaveResponse.text(),
    ).toBe(201);
    const clearedVersion = (await clearedSaveResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(clearedVersion.version).toBe(5);
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: clearedVersion.versionId },
        select: {
          selectedProductId: true,
          selectedSpecificationVersion: true,
          selectedBrand: true,
          selectedModelCode: true,
          selectedConfigurationCode: true,
        },
      }),
    ).toEqual({
      selectedProductId: null,
      selectedSpecificationVersion: null,
      selectedBrand: null,
      selectedModelCode: null,
      selectedConfigurationCode: null,
    });

    console.log(
      JSON.stringify({
        event: "QUOTE_REVISION_CONFIGURATION_INHERITANCE_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        productId: productAId,
        configurationCode: configCode,
        versions: {
          v1: { versionId: v1.versionId, totalAmountMinor: 51_000_000 },
          revisionDraft: {
            versionId: revision.versionId,
            inheritedSelectedProductId: productAId,
          },
          v3: { versionId: v3.versionId, totalAmountMinor: 51_500_000 },
          inheritedForClear: {
            versionId: clearRevision.versionId,
            selectedProductId: productAId,
          },
          cleared: {
            versionId: clearedVersion.versionId,
            selectedProductId: null,
          },
        },
        screenshots: [
          "09-revision-inherits-a-only-install-fee-390.png",
          "10-reviewer-revision-inherits-a-390.png",
          "11-customer-revision-inherits-a-390.png",
        ],
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close()),
    );
    await ownerPrisma.$disconnect();
  }
});
