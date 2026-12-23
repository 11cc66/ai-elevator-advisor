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
}): ProductCreateInput {
  return {
    manufacturerName: "SYNTHETIC_E2E 修订差异厂商",
    brandName: "SYNTHETIC_E2E 修订差异品牌",
    modelCode: input.modelCode,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 报价修订差异摘要验收（非真实厂家资料或报价）：` +
      `型号 ${input.modelCode}，配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 修订差异合成来源；来源日期：2026-12-22；` +
      `https://example.invalid/quote-diff-source-${input.suffix}-${input.configurationCode}`,
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 10,
      maxStops: 8,
      maxTravelM: 30,
      shaftWidthMm: 1300,
      shaftDepthMm: 1300,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference:
        `SYNTHETIC_E2E 修订差异轮椅来源 ${input.configurationCode}`,
    },
    price: {
      minimumAmount: input.wholeItemPriceAmount,
      maximumAmount: input.wholeItemPriceAmount,
      equipmentPriceAmount: input.equipmentPriceAmount,
      installationFeeAmount:
        input.wholeItemPriceAmount - input.equipmentPriceAmount,
      wholeItemPriceAmount: input.wholeItemPriceAmount,
      priceScope: "WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "VALID",
      sourceReference:
        `SYNTHETIC_E2E 修订差异价格来源 ${input.configurationCode}；` +
        `2026-12-22；https://example.invalid/quote-diff-price-${input.suffix}-${input.configurationCode}`,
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
): Promise<{ candidateVersion: string }> {
  const response = await request.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(response.status(), await response.text()).toBe(200);
  return (
    (await response.json()) as {
      product: { candidateVersion: string };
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
  selectionRunId: string;
  handoffId: string;
}> {
  const projectResponse = await input.request.post("/api/projects", {
    data: {
      name: input.projectName,
      address:
        "中国广东省广州市越秀区 DEMO_MOCK 修订差异摘要验收地址",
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
  expect(messageResponse.status(), await messageResponse.text()).toBe(201);
  const draftVersion = (
    (await messageResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement.version;

  const patched = await input.request.patch(
    `/api/projects/${projectId}/requirements`,
    {
      data: {
        expectedVersion: draftVersion,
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
  const editableVersion = (
    (await patched.json()) as { requirement: { version: number } }
  ).requirement.version;
  const confirmed = await input.request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: editableVersion } },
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
        summary: "DEMO_MOCK 修订差异摘要验收交接。",
        budgetConcern: "DEMO_MOCK 请核对修订前后差异。",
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
  expect([200, 201], await response.text()).toContain(response.status());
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
  expect([200, 201], await assignment.text()).toContain(
    assignment.status(),
  );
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
    equipmentAmount: string;
    installationAmount: string;
    civilAmount: string;
    taxAmount: string;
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
    .fill(input.equipmentAmount);
  await form
    .locator('input[name="INSTALLATIONDescription"]')
    .fill("DEMO_MOCK 安装费用说明");
  await form
    .locator('input[name="INSTALLATIONAmount"]')
    .fill(input.installationAmount);
  await form
    .locator('input[name="CIVIL_SHAFTDescription"]')
    .fill("DEMO_MOCK 井道配合说明");
  await form
    .locator('input[name="CIVIL_SHAFTAmount"]')
    .fill(input.civilAmount);
  await form
    .locator('input[name="TAXDescription"]')
    .fill("DEMO_MOCK 税费说明");
  await form.locator('input[name="TAXAmount"]').fill(input.taxAmount);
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

async function approveCurrentReview(
  page: Page,
  versionId: string,
): Promise<void> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/quote-reviews/${versionId}`,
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
  await page.locator('input[name="validUntil"]').fill(dateAfterDays(14));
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

async function createCustomerAdjustment(
  page: Page,
  projectId: string,
): Promise<{
  responseId: string;
  publicationId: string;
  version: number;
  responseType: string;
}> {
  await page.goto(`/projects/${projectId}#published-quote`, {
    waitUntil: "networkidle",
  });
  await page.getByLabel("需要调整").check();
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/projects/${projectId}/quote-responses`,
  );
  await page
    .getByRole("button", { name: "提交当前回应" })
    .click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  return JSON.parse(text) as {
    responseId: string;
    publicationId: string;
    version: number;
    responseType: string;
  };
}

async function createRevisionViaUi(
  page: Page,
  input: {
    projectId: string;
    handoffId: string;
    quoteResponseId: string;
  },
): Promise<{
  revisionId: string;
  versionId: string;
  version: number;
}> {
  await page.goto(
    `/admin/sales/${input.handoffId}/quote?projectId=${input.projectId}&quoteResponseId=${input.quoteResponseId}#customer-quote-response`,
    { waitUntil: "networkidle" },
  );
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${input.handoffId}/quote/revisions`,
  );
  await page
    .getByRole("button", { name: "创建修订草稿" })
    .click();
  const response = await responsePromise;
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  const revision = JSON.parse(text) as {
    revisionId: string;
    versionId: string;
    version: number;
  };
  await page.reload({ waitUntil: "networkidle" });
  return revision;
}

test("quote revision diff summary compares the bound source version on sales and review pages at 390px", async ({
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
      "test-results/quote-revision-diff-summary-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const brandName = "SYNTHETIC_E2E 修订差异品牌";
  const modelCode = `QD-DIFF-${suffix}`;
  const configACode = "QD-630KG-1.0MPS-A";
  const configBCode = "QD-630KG-1.0MPS-B";
  const initialScope = `DEMO_MOCK 初版报价范围 ${suffix}`;
  const revisedScope = `DEMO_MOCK 更换配置与设备的报价范围 ${suffix}`;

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
      name: "DEMO_MOCK 修订差异客户",
      password: customerPassword,
      username: `quote_diff_customer_${suffix}`,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 修订差异销售",
      password: salesPassword,
      username: `quote_diff_sales_${suffix}`,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 修订差异审核员",
      password: salesPassword,
      username: `quote_diff_reviewer_${suffix}`,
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
        name: "SYNTHETIC_E2E 修订差异配置 A",
        wholeItemPriceAmount: 590_000,
        equipmentPriceAmount: 530_000,
      }),
    );
    const productBId = await createCatalogProduct(
      adminRequest,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configBCode,
        name: "SYNTHETIC_E2E 修订差异配置 B",
        wholeItemPriceAmount: 620_000,
        equipmentPriceAmount: 560_000,
      }),
    );
    await reviewCatalogProduct(
      adminRequest,
      productAId,
      "修订差异配置 A 审核通过（合成）。",
    );
    await reviewCatalogProduct(
      adminRequest,
      productBId,
      "修订差异配置 B 审核通过（合成）。",
    );
    await qualifySales(adminRequest, salesUserId);

    await signIn(
      customerContext,
      `quote_diff_customer_${suffix}`,
      customerPassword,
    );
    const fixture = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName: `DEMO_MOCK 修订差异摘要项目 ${suffix.toUpperCase()}`,
    });
    await assignProjectRoles(adminRequest, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await signIn(
      salesContext,
      `quote_diff_sales_${suffix}`,
      salesPassword,
    );
    await signIn(
      reviewerContext,
      `quote_diff_reviewer_${suffix}`,
      salesPassword,
    );

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const v1 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: initialScope,
      selectedProductId: productAId,
      equipmentAmount: "410000.00",
      installationAmount: "60000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    expect(v1.version).toBe(1);
    await expect(
      salesPage.locator("[data-quote-revision-diff-summary]"),
    ).toHaveCount(0);

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await reviewerPage.goto(
      `/admin/quote-reviews/${v1.versionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      reviewerPage.locator(
        '[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="REVIEW"]',
      ),
    ).toContainText(configACode);
    await expect(
      reviewerPage.locator("[data-quote-revision-diff-summary]"),
    ).toHaveCount(0);
    await approveCurrentReview(reviewerPage, v1.versionId);
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v1");
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("¥510,000.00");
    const adjustment1 = await createCustomerAdjustment(
      customerPage,
      fixture.projectId,
    );
    expect(adjustment1).toMatchObject({
      version: 1,
      responseType: "ADJUSTMENT_REQUESTED",
    });

    const revision1 = await createRevisionViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      quoteResponseId: adjustment1.responseId,
    });
    expect(revision1.version).toBe(2);
    const v3 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: initialScope,
      selectedProductId: productAId,
      equipmentAmount: "410000.00",
      installationAmount: "65000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    expect(v3.version).toBe(3);

    const salesInstallationDiff = salesPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="SALES"]',
    );
    await expect(salesInstallationDiff).toBeVisible();
    await expect(salesInstallationDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "1",
    );
    await expect(salesInstallationDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "3",
    );
    await expect(
      salesInstallationDiff.locator(
        '[data-quote-revision-configuration-change="UNCHANGED"]',
      ),
    ).toContainText("配置保持原样");
    await expect(
      salesInstallationDiff.locator(
        '[data-quote-revision-configuration-change="UNCHANGED"]',
      ),
    ).toContainText(configACode);
    await expect(
      salesInstallationDiff.locator(
        '[data-quote-revision-scope-change="UNCHANGED"]',
      ),
    ).toContainText("报价范围未变化");
    const salesInstallationLines = salesInstallationDiff.locator(
      "[data-quote-revision-line-change]",
    );
    await expect(salesInstallationLines).toHaveCount(1);
    await expect(salesInstallationLines.first()).toHaveAttribute(
      "data-quote-revision-line-change",
      "INSTALLATION",
    );
    await expect(salesInstallationLines.first()).toContainText(
      "安装费用",
    );
    await expect(salesInstallationLines.first()).toContainText(
      "¥60,000.00",
    );
    await expect(salesInstallationLines.first()).toContainText(
      "¥65,000.00",
    );
    await expect(salesInstallationLines.first()).toContainText(
      "+¥5,000.00",
    );
    await expect(
      salesInstallationDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥510,000.00");
    await expect(
      salesInstallationDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥515,000.00");
    await salesInstallationDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "01-sales-installation-fee-diff-390.png",
      ),
    });

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await reviewerPage.goto(
      `/admin/quote-reviews/${v3.versionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const reviewInstallationDiff = reviewerPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="REVIEW"]',
    );
    await expect(reviewInstallationDiff).toBeVisible();
    await expect(reviewInstallationDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "1",
    );
    await expect(reviewInstallationDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "3",
    );
    await expect(
      reviewInstallationDiff.locator(
        '[data-quote-revision-configuration-change="UNCHANGED"]',
      ),
    ).toContainText("配置保持原样");
    await expect(
      reviewInstallationDiff.locator(
        '[data-quote-revision-line-change="INSTALLATION"]',
      ),
    ).toContainText("¥65,000.00");
    await expect(
      reviewInstallationDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥515,000.00");
    await reviewInstallationDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "02-reviewer-installation-fee-diff-390.png",
      ),
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const customerPendingV1 = customerPage.locator("#published-quote");
    await expect(customerPendingV1).toContainText("报价版本 v1");
    await expect(customerPendingV1).toContainText("¥510,000.00");
    await expect(customerPendingV1).toContainText(configACode);
    await expect(customerPendingV1).not.toContainText("报价版本 v3");
    await expect(customerPendingV1).not.toContainText("¥515,000.00");
    await customerPendingV1.screenshot({
      path: path.join(
        screenshotRoot,
        "03-customer-still-v1-while-v3-pending-390.png",
      ),
    });

    await approveCurrentReview(reviewerPage, v3.versionId);
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v3");

    const adjustment2 = await createCustomerAdjustment(
      customerPage,
      fixture.projectId,
    );
    expect(adjustment2).toMatchObject({
      version: 3,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    const revision2 = await createRevisionViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      quoteResponseId: adjustment2.responseId,
    });
    expect(revision2.version).toBe(4);
    const v5 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: revisedScope,
      selectedProductId: productBId,
      equipmentAmount: "420000.00",
      installationAmount: "65000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    expect(v5.version).toBe(5);

    const salesReplacementDiff = salesPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="SALES"]',
    );
    await expect(salesReplacementDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "3",
    );
    await expect(salesReplacementDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "5",
    );
    const salesReplacementConfig = salesReplacementDiff.locator(
      '[data-quote-revision-configuration-change="REPLACED"]',
    );
    await expect(salesReplacementConfig).toContainText("替换配置");
    await expect(salesReplacementConfig).toContainText(configACode);
    await expect(salesReplacementConfig).toContainText(configBCode);
    await expect(salesReplacementConfig).toContainText(modelCode);
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-scope-change="CHANGED"]',
      ),
    ).toContainText(initialScope);
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-scope-change="CHANGED"]',
      ),
    ).toContainText(revisedScope);
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-line-change="EQUIPMENT"]',
      ),
    ).toContainText("¥410,000.00");
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-line-change="EQUIPMENT"]',
      ),
    ).toContainText("¥420,000.00");
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥515,000.00");
    await expect(
      salesReplacementDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥525,000.00");
    await salesReplacementDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "04-sales-replaced-config-diff-390.png",
      ),
    });

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await reviewerPage.goto(
      `/admin/quote-reviews/${v5.versionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const reviewReplacementDiff = reviewerPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="REVIEW"]',
    );
    await expect(reviewReplacementDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "3",
    );
    await expect(reviewReplacementDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "5",
    );
    await expect(
      reviewReplacementDiff.locator(
        '[data-quote-revision-configuration-change="REPLACED"]',
      ),
    ).toContainText(configBCode);
    await expect(
      reviewReplacementDiff.locator(
        '[data-quote-revision-scope-change="CHANGED"]',
      ),
    ).toContainText(revisedScope);
    await expect(
      reviewReplacementDiff.locator(
        '[data-quote-revision-total-change="CHANGED"]',
      ),
    ).toContainText("¥525,000.00");
    await reviewReplacementDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "05-reviewer-replaced-config-diff-390.png",
      ),
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v3");
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("¥515,000.00");
    await expect(
      customerPage.locator("#published-quote"),
    ).not.toContainText("报价版本 v5");
    await expect(
      customerPage.locator("#published-quote"),
    ).not.toContainText("¥525,000.00");

    await approveCurrentReview(reviewerPage, v5.versionId);
    await publishViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("报价版本 v5");
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText(configBCode);

    const adjustment3 = await createCustomerAdjustment(
      customerPage,
      fixture.projectId,
    );
    expect(adjustment3).toMatchObject({
      version: 5,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    const revision3 = await createRevisionViaUi(salesPage, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      quoteResponseId: adjustment3.responseId,
    });
    expect(revision3.version).toBe(6);
    const v7 = await fillAndSaveQuoteDraft(salesPage, {
      handoffId: fixture.handoffId,
      scope: revisedScope,
      selectedProductId: null,
      equipmentAmount: "420000.00",
      installationAmount: "65000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    expect(v7.version).toBe(7);

    const salesClearedDiff = salesPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="SALES"]',
    );
    await expect(salesClearedDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "5",
    );
    await expect(salesClearedDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "7",
    );
    const salesClearedConfig = salesClearedDiff.locator(
      '[data-quote-revision-configuration-change="CLEARED"]',
    );
    await expect(salesClearedConfig).toContainText("清除配置");
    await expect(salesClearedConfig).toContainText(configBCode);
    await expect(salesClearedConfig).toContainText("未指定");
    await expect(
      salesClearedDiff.locator(
        '[data-quote-revision-scope-change="UNCHANGED"]',
      ),
    ).toContainText("报价范围未变化");
    await expect(
      salesClearedDiff.locator(
        '[data-quote-revision-lines-change="UNCHANGED"]',
      ),
    ).toContainText("费用项未变化");
    await expect(
      salesClearedDiff.locator(
        '[data-quote-revision-total-change="UNCHANGED"]',
      ),
    ).toContainText("总额未变化");
    await salesClearedDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "06-sales-cleared-config-diff-390.png",
      ),
    });

    await submitQuoteDraft(salesPage, fixture.handoffId);
    await reviewerPage.goto(
      `/admin/quote-reviews/${v7.versionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const reviewClearedDiff = reviewerPage.locator(
      '[data-quote-revision-diff-summary="READY"][data-revision-diff-scope="REVIEW"]',
    );
    await expect(reviewClearedDiff).toHaveAttribute(
      "data-revision-diff-source-version",
      "5",
    );
    await expect(reviewClearedDiff).toHaveAttribute(
      "data-revision-diff-current-version",
      "7",
    );
    await expect(
      reviewClearedDiff.locator(
        '[data-quote-revision-configuration-change="CLEARED"]',
      ),
    ).toContainText("清除配置");
    await expect(
      reviewClearedDiff.locator(
        '[data-quote-revision-configuration-change="CLEARED"]',
      ),
    ).toContainText(configBCode);
    await reviewClearedDiff.screenshot({
      path: path.join(
        screenshotRoot,
        "07-reviewer-cleared-config-diff-390.png",
      ),
    });

    console.log(
      JSON.stringify({
        event: "QUOTE_REVISION_DIFF_SUMMARY_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        productIds: {
          configA: productAId,
          configB: productBId,
        },
        versions: {
          sourceV1: v1.versionId,
          installationRevision: v3.versionId,
          replacementRevision: v5.versionId,
          clearedRevision: v7.versionId,
        },
        screenshots: [
          "01-sales-installation-fee-diff-390.png",
          "02-reviewer-installation-fee-diff-390.png",
          "03-customer-still-v1-while-v3-pending-390.png",
          "04-sales-replaced-config-diff-390.png",
          "05-reviewer-replaced-config-diff-390.png",
          "06-sales-cleared-config-diff-390.png",
          "07-reviewer-cleared-config-diff-390.png",
        ],
      }),
    );
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await ownerPrisma.$disconnect();
  }
});
