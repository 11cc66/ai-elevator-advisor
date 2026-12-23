import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import type { ProductCreateInput } from "@elevator/contracts";
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
} from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  expectBindingPreserved,
  readBindingSnapshot,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

function isoAfterDays(days: number): string {
  return new Date(
    Date.now() + days * 24 * 60 * 60 * 1000,
  ).toISOString();
}

function dateAfterDays(days: number): string {
  return new Date(
    Date.now() + days * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
}

function syntheticProductInput(input: {
  suffix: string;
  configurationCode: string;
  name: string;
  equipmentPriceAmount: number;
}): ProductCreateInput {
  const installationFeeAmount = 30_000;
  const wholeItemPriceAmount =
    input.equipmentPriceAmount + installationFeeAmount;
  return {
    manufacturerName: "SYNTHETIC_E2E 确认合同准备厂商",
    brandName: "SYNTHETIC_E2E 确认合同准备品牌",
    modelCode: `CONF-MODEL-${input.suffix}`,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 报价确认与合同准备验收（非真实产品资料）：` +
      `配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 合成来源 ${input.suffix}-${input.configurationCode}；` +
      `来源日期：2024-05-09；` +
      `https://example.invalid/confirmation-source-${input.suffix}-${input.configurationCode}`,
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
        `SYNTHETIC_E2E 合成轮椅通行来源 ${input.configurationCode}`,
    },
    price: {
      minimumAmount: wholeItemPriceAmount,
      maximumAmount: wholeItemPriceAmount,
      equipmentPriceAmount: input.equipmentPriceAmount,
      installationFeeAmount,
      wholeItemPriceAmount,
      priceScope: "WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "VALID",
      sourceReference:
        `SYNTHETIC_E2E 整项价格来源 ${input.configurationCode}；` +
        `2024-05-09；` +
        `https://example.invalid/confirmation-price-${input.suffix}-${input.configurationCode}`,
    },
  };
}

async function createAndReviewProduct(
  adminRequest: APIRequestContext,
  input: ProductCreateInput,
): Promise<string> {
  const createResponse = await adminRequest.post(
    "/api/admin/catalog/products",
    { data: input },
  );
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const productId = (
    (await createResponse.json()) as { productId: string }
  ).productId;
  const detailResponse = await adminRequest.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(detailResponse.status(), await detailResponse.text()).toBe(200);
  const candidateVersion = (
    (await detailResponse.json()) as {
      product: { candidateVersion: string };
    }
  ).product.candidateVersion;
  const reviewResponse = await adminRequest.post(
    `/api/admin/catalog/products/${productId}/review`,
    {
      data: {
        decision: "VERIFIED",
        note: "SYNTHETIC_E2E 报价确认合同准备验收审核通过。",
        candidateVersion,
      },
    },
  );
  expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);
  return productId;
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
        "中国广东省广州市越秀区 DEMO_MOCK 报价确认合同准备验收地址",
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
  expect(selectionResponse.status(), await selectionResponse.text()).toBe(
    201,
  );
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
        summary: "DEMO_MOCK 报价确认合同准备验收交接。",
        budgetConcern: "DEMO_MOCK 请核对已确认报价与合同准备资料。",
      },
    },
  );
  expect(handoffResponse.status(), await handoffResponse.text()).toBe(201);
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
  const reviewer = await adminRequest.post(
    `/api/admin/projects/${input.projectId}/reviewers`,
    {
      data: {
        reviewerRole: "QUOTE_REVIEWER",
        userId: input.reviewerUserId,
      },
    },
  );
  expect([200, 201], await reviewer.text()).toContain(reviewer.status());
}

function quoteLines(input: {
  equipmentAmountYuan: string;
  installationAmountYuan: string;
}) {
  return [
    {
      category: "EQUIPMENT",
      description: "DEMO_MOCK 报价确认设备费用",
      amountYuan: input.equipmentAmountYuan,
    },
    {
      category: "INSTALLATION",
      description: "DEMO_MOCK 报价确认安装费用",
      amountYuan: input.installationAmountYuan,
    },
    {
      category: "CIVIL_SHAFT",
      description: "DEMO_MOCK 报价确认井道配合",
      amountYuan: "30000.00",
    },
    {
      category: "TAX",
      description: "DEMO_MOCK 报价确认税费",
      amountYuan: "10000.00",
    },
  ];
}

async function saveQuote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    scope: string;
    selectedProductId: string;
    equipmentAmountYuan: string;
    installationAmountYuan: string;
  },
): Promise<{
  draftId: string;
  versionId: string;
  version: number;
}> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        selectedProductId: input.selectedProductId,
        lines: quoteLines(input),
      },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as {
    draftId: string;
    versionId: string;
    version: number;
  };
}

async function submitQuote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    versionId: string;
  },
): Promise<void> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId: input.versionId,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

async function approveQuote(
  reviewerRequest: APIRequestContext,
  input: {
    projectId: string;
    versionId: string;
  },
): Promise<void> {
  const response = await reviewerRequest.post(
    `/api/admin/quote-reviews/${input.versionId}`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        versionId: input.versionId,
        decision: "APPROVED",
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

async function publishQuoteByApi(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    versionId: string;
    validUntil: string;
  },
): Promise<{ publicationId: string }> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId: input.versionId,
        validUntil: input.validUntil,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as {
    publicationId: string;
  };
}

test("customer confirms A, sales prepares an immutable draft, and B does not inherit A at 390px", async ({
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
      "test-results/quote-confirmation-contract-preparation-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}c`;
  const brandName = "SYNTHETIC_E2E 确认合同准备品牌";
  const modelCode = `CONF-MODEL-${suffix}`;
  const configACode = "CONF-A-630KG-1.0MPS";
  const configBCode = "CONF-B-630KG-1.0MPS";
  const projectName =
    `DEMO_MOCK 报价确认与合同准备 ${suffix.toUpperCase()}`;
  const expiredProjectName =
    `DEMO_MOCK 报价确认过期校验 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_confirm_customer_${suffix}`;
  const otherCustomerUsername = `quote_confirm_other_customer_${suffix}`;
  const salesUsername = `quote_confirm_sales_${suffix}`;
  const otherSalesUsername = `quote_confirm_other_sales_${suffix}`;
  const reviewerUsername = `quote_confirm_reviewer_${suffix}`;
  const scopeA = `DEMO_MOCK A 版确认范围 ${suffix}`;
  const scopeB = `DEMO_MOCK B 版换版范围 ${suffix}`;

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
      name: "DEMO_MOCK 报价确认客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const otherCustomerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 无权确认客户",
      password: customerPassword,
      username: otherCustomerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      otherCustomerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价确认销售",
      password: salesPassword,
      username: salesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 非负责销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价确认审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const adminContext = await createContext();
    const customerContext = await createContext();
    const otherCustomerContext = await createContext();
    const salesContext = await createContext();
    const otherSalesContext = await createContext();
    const reviewerContext = await createContext();
    const customerPage = await customerContext.newPage();
    const customerOldPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [
      customerPage,
      customerOldPage,
      salesPage,
      reviewerPage,
    ]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(adminContext, adminUsername, adminPassword);
    const productAId = await createAndReviewProduct(
      adminContext.request,
      syntheticProductInput({
        suffix,
        configurationCode: configACode,
        name: "SYNTHETIC_E2E 报价确认配置 A",
        equipmentPriceAmount: 480_000,
      }),
    );
    const productBId = await createAndReviewProduct(
      adminContext.request,
      syntheticProductInput({
        suffix,
        configurationCode: configBCode,
        name: "SYNTHETIC_E2E 报价确认配置 B",
        equipmentPriceAmount: 500_000,
      }),
    );
    await qualifySales(adminContext.request, salesUserId);

    await signIn(customerContext, customerUsername, customerPassword);
    await signIn(
      otherCustomerContext,
      otherCustomerUsername,
      customerPassword,
    );
    const fixture = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName,
    });
    const expiredFixture = await createConfirmedSelectionProject({
      request: customerContext.request,
      projectName: expiredProjectName,
    });
    await assignProjectRoles(adminContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await assignProjectRoles(adminContext.request, {
      projectId: expiredFixture.projectId,
      handoffId: expiredFixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(otherSalesContext, otherSalesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, salesPassword);

    const v1 = await saveQuote(salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: scopeA,
      selectedProductId: productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v1.version).toBe(1);
    await submitQuote(salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(reviewerContext.request, {
      projectId: fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v1.versionId,
      validUntil: isoAfterDays(14),
    });

    await customerOldPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const oldConfirmation = customerOldPage.locator(
      "[data-quote-confirmation]",
    );
    await expect(oldConfirmation).toContainText("报价版本 v1");
    await expect(oldConfirmation).toContainText(configACode);
    await expect(oldConfirmation).toContainText("¥510,000.00");

    const customerQuote = customerPage.locator("#published-quote");
    await customerQuote.getByLabel("需要调整").check();
    await customerQuote
      .getByLabel("调整说明（可选）")
      .fill("DEMO_MOCK 客户先记录调整回应，再独立确认 A 版。");
    const adjustmentPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerQuote
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const adjustmentResponse = await adjustmentPromise;
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };
    await expect(customerQuote).toContainText("已记录：需要调整");
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: {
          publicationId: publicationA.publicationId,
          customerUserId,
        },
      }),
    ).toBe(0);

    const confirmCard = customerPage.locator(
      "[data-quote-confirmation]",
    );
    await expect(confirmCard).toContainText(
      "确认此版报价，进入合同准备",
    );
    await confirmCard.screenshot({
      path: path.join(
        screenshotRoot,
        "01-customer-confirm-quote-basis-390.png",
      ),
    });
    const confirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-confirmations`,
    );
    await confirmCard
      .getByRole("button", {
        name: "确认此版报价，进入合同准备",
      })
      .click();
    const confirmResponse = await confirmPromise;
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
      version: number;
      replayed: boolean;
    };
    expect(confirmation).toMatchObject({
      publicationId: publicationA.publicationId,
      versionId: v1.versionId,
      version: 1,
      replayed: false,
    });
    await expect(customerPage.locator("[data-quote-confirmation]")).toContainText(
      "已记录：此版报价已确认",
    );
    await customerPage
      .locator("[data-quote-confirmation]")
      .screenshot({
        path: path.join(
          screenshotRoot,
          "02-customer-confirmed-quote-390.png",
        ),
      });

    const legacyResponse =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow(
        {
          where: {
            publicationId_customerUserId: {
              publicationId: publicationA.publicationId,
              customerUserId,
            },
          },
          select: {
            id: true,
            responseType: true,
            adjustmentNote: true,
          },
        },
      );
    expect(legacyResponse).toMatchObject({
      id: adjustment.responseId,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: "DEMO_MOCK 客户先记录调整回应，再独立确认 A 版。",
    });
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: {
          publicationId: publicationA.publicationId,
          customerUserId,
        },
      }),
    ).toBe(1);
    const repeatedConfirmation = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      repeatedConfirmation.status(),
      await repeatedConfirmation.text(),
    ).toBe(200);
    await expect(repeatedConfirmation.json()).resolves.toMatchObject({
      confirmationId: confirmation.confirmationId,
      version: 1,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: {
          publicationId: publicationA.publicationId,
          customerUserId,
        },
      }),
    ).toBe(1);

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const workbenchConfirmation = salesPage
      .locator("[data-sales-workbench-quote-confirmation]")
      .filter({ hasText: projectName });
    await expect(workbenchConfirmation).toContainText(
      "客户已确认报价版本 v1",
    );
    await expect(workbenchConfirmation).toContainText(
      "待创建合同准备草稿",
    );
    await workbenchConfirmation
      .getByRole("link", { name: "创建合同准备草稿" })
      .click();
    await expect(salesPage).toHaveURL(/#contract-preparation$/);
    const confirmationPanel = salesPage.locator(
      "#contract-preparation",
    );
    const confirmationCard = confirmationPanel
      .locator(
        '[data-sales-quote-confirmation][data-quote-confirmation-version="1"]',
      )
      .filter({ hasText: "当前确认" });
    await expect(confirmationCard).toContainText(configACode);
    await expect(confirmationCard).toContainText("¥510,000.00");
    const createPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations`,
    );
    await confirmationCard
      .getByRole("button", { name: "创建合同准备草稿" })
      .click();
    const createResponse = await createPromise;
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const preparation = (await createResponse.json()) as {
      preparationId: string;
      confirmationId: string;
      publicationId: string;
      versionId: string;
      version: number;
      replayed: boolean;
    };
    expect(preparation).toMatchObject({
      confirmationId: confirmation.confirmationId,
      publicationId: publicationA.publicationId,
      versionId: v1.versionId,
      version: 1,
      replayed: false,
    });
    const draftPanel = salesPage.locator(
      "[data-contract-preparation-draft]",
    );
    await expect(draftPanel).toBeVisible();
    await expect(draftPanel).toContainText("内部合同准备草稿");
    await expect(draftPanel).toContainText(configACode);
    await expect(draftPanel).toContainText(scopeA);
    await expect(draftPanel).toContainText("¥510,000.00");
    await expect(
      draftPanel.locator(
        "[data-contract-preparation-pending-item]",
      ),
    ).toHaveCount(3);
    await draftPanel.screenshot({
      path: path.join(
        screenshotRoot,
        "03-sales-contract-preparation-draft-390.png",
      ),
    });

    const repeatedPreparation = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      repeatedPreparation.status(),
      await repeatedPreparation.text(),
    ).toBe(200);
    await expect(repeatedPreparation.json()).resolves.toMatchObject({
      preparationId: preparation.preparationId,
      version: 1,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(1);

    const initialSnapshot =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            lines: { orderBy: { sortOrder: "asc" } },
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    expect(initialSnapshot).toMatchObject({
      confirmationId: confirmation.confirmationId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      publicationId: publicationA.publicationId,
      versionId: v1.versionId,
      quotationVersion: 1,
      subtotalAmountMinor: 50_000_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_000_000,
      selectedProductId: productAId,
      selectedBrand: brandName,
      selectedModelCode: modelCode,
      selectedConfigurationCode: configACode,
    });
    expect(
      initialSnapshot.lines.map((line) => ({
        category: line.category,
        amountMinor: line.amountMinor,
      })),
    ).toEqual([
      { category: "EQUIPMENT", amountMinor: 41_000_000 },
      { category: "INSTALLATION", amountMinor: 6_000_000 },
      { category: "CIVIL_SHAFT", amountMinor: 3_000_000 },
      { category: "TAX", amountMinor: 1_000_000 },
    ]);
    expect(initialSnapshot.pendingMaterials).toHaveLength(3);

    const revisionResponse = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(revisionResponse.status(), await revisionResponse.text()).toBe(
      201,
    );
    const revision = (await revisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(revision.version).toBe(2);
    const v3 = await saveQuote(salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: scopeB,
      selectedProductId: productBId,
      equipmentAmountYuan: "430000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v3.version).toBe(3);
    await submitQuote(salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(reviewerContext.request, {
      projectId: fixture.projectId,
      versionId: v3.versionId,
    });

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      salesPage.getByRole("heading", { name: "发布给客户" }),
    ).toBeVisible();
    await salesPage
      .locator('input[name="validUntil"]')
      .fill(dateAfterDays(14));
    const publishPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/publish`,
    );
    await salesPage
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishResponse = await publishPromise;
    expect(publishResponse.status(), await publishResponse.text()).toBe(200);
    const publicationB = (await publishResponse.json()) as {
      publicationId: string;
    };
    await salesPage.reload({ waitUntil: "networkidle" });

    const historicalCard = salesPage
      .locator(
        '[data-sales-quote-confirmation][data-quote-confirmation-version="1"]',
      )
      .filter({ hasText: "历史确认" });
    await expect(historicalCard).toBeVisible();
    await expect(historicalCard).toContainText(
      "仅保留历史绑定及原草稿快照",
    );
    const historicalDraft = historicalCard.locator(
      "[data-contract-preparation-draft]",
    );
    await expect(historicalDraft).toContainText(configACode);
    await expect(historicalDraft).toContainText(scopeA);
    await expect(historicalDraft).toContainText("¥510,000.00");
    await expect(
      salesPage.locator("[data-sales-quote-confirmation]"),
    ).toHaveCount(1);
    await historicalCard.screenshot({
      path: path.join(
        screenshotRoot,
        "04-sales-historical-confirmation-preserved-390.png",
      ),
    });

    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);
    const snapshotAfterB =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            lines: { orderBy: { sortOrder: "asc" } },
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    expect(snapshotAfterB).toEqual(initialSnapshot);

    const staleConfirmationPromise = customerOldPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-confirmations`,
    );
    await oldConfirmation
      .getByRole("button", {
        name: "确认此版报价，进入合同准备",
      })
      .click();
    const staleResponse = await staleConfirmationPromise;
    expect(staleResponse.status(), await staleResponse.text()).toBe(409);
    await expect(staleResponse.json()).resolves.toMatchObject({
      error: { code: "QUOTE_CONFIRMATION_CONTEXT_STALE" },
    });
    await expect(
      customerOldPage.locator('[data-quote-confirmation="REFRESH_REQUIRED"]'),
    ).toContainText("请刷新报价");
    await customerOldPage
      .locator('[data-quote-confirmation="REFRESH_REQUIRED"]')
      .screenshot({
        path: path.join(
          screenshotRoot,
          "05-customer-old-tab-refresh-required-390.png",
        ),
      });
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);

    await customerOldPage
      .getByRole("button", { name: "刷新报价" })
      .click();
    await expect(customerOldPage.locator("#published-quote")).toContainText(
      "报价版本 v3",
    );
    const refreshedConfirmation = customerOldPage.locator(
      "[data-quote-confirmation]",
    );
    await expect(refreshedConfirmation).toHaveAttribute(
      "data-quote-confirmation",
      "PENDING",
    );
    await expect(
      refreshedConfirmation.getByRole("button", {
        name: "确认此版报价，进入合同准备",
      }),
    ).toBeVisible();
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);

    const expiredV1 = await saveQuote(salesContext.request, {
      projectId: expiredFixture.projectId,
      handoffId: expiredFixture.handoffId,
      scope: `DEMO_MOCK 过期校验范围 ${suffix}`,
      selectedProductId: productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(salesContext.request, {
      projectId: expiredFixture.projectId,
      handoffId: expiredFixture.handoffId,
      versionId: expiredV1.versionId,
    });
    await approveQuote(reviewerContext.request, {
      projectId: expiredFixture.projectId,
      versionId: expiredV1.versionId,
    });
    const shortValidity = await publishQuoteByApi(
      salesContext.request,
      {
        projectId: expiredFixture.projectId,
        handoffId: expiredFixture.handoffId,
        versionId: expiredV1.versionId,
        validUntil: new Date(Date.now() + 5000).toISOString(),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5500));
    const expiredResponse = await customerContext.request.post(
      `/api/projects/${expiredFixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: expiredFixture.projectId,
          publicationId: shortValidity.publicationId,
        },
      },
    );
    expect(expiredResponse.status(), await expiredResponse.text()).toBe(409);
    await expect(expiredResponse.json()).resolves.toMatchObject({
      error: { code: "QUOTE_CONFIRMATION_EXPIRED" },
    });
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: shortValidity.publicationId },
      }),
    ).toBe(0);

    const unauthorizedCustomerResponse =
      await otherCustomerContext.request.post(
        `/api/projects/${fixture.projectId}/quote-confirmations`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: fixture.projectId,
            publicationId: publicationB.publicationId,
          },
        },
      );
    expect(
      unauthorizedCustomerResponse.status(),
      await unauthorizedCustomerResponse.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);

    const unauthorizedSalesResponse = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      unauthorizedSalesResponse.status(),
      await unauthorizedSalesResponse.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(1);

    const crossProjectPreparation = await salesContext.request.post(
      `/api/admin/sales/${expiredFixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: expiredFixture.projectId,
          handoffId: expiredFixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      crossProjectPreparation.status(),
      await crossProjectPreparation.text(),
    ).toBe(404);
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(1);

    await expect(
      ownerPrisma.$executeRaw`
        UPDATE public."quotation_contract_preparation_draft"
        SET "totalAmountMinor" = ${1}
        WHERE "id" = ${preparation.preparationId}
      `,
    ).rejects.toThrow(/append-only/i);

    console.log(
      JSON.stringify({
        event: "QUOTE_CONFIRMATION_CONTRACT_PREPARATION_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        confirmationId: confirmation.confirmationId,
        preparationId: preparation.preparationId,
        publicationA: publicationA.publicationId,
        publicationB: publicationB.publicationId,
        legacyResponseId: adjustment.responseId,
        crossProjectStatus: crossProjectPreparation.status(),
        unauthorizedCustomerStatus: unauthorizedCustomerResponse.status(),
        unauthorizedSalesStatus: unauthorizedSalesResponse.status(),
        expiredStatus: expiredResponse.status(),
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("contract preparation internal review enforces snapshots and supports return, resubmit, and approval at 390px", async ({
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
      "test-results/contract-preparation-internal-review-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = `${Date.now().toString(36).toLowerCase()}i`;
  const projectName = `DEMO_MOCK 合同准备内部复核 ${suffix.toUpperCase()}`;
  const scopeA = `DEMO_MOCK 合同准备复核 A 范围 ${suffix}`;
  const scopeB = `DEMO_MOCK 合同准备复核 B 范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const createContext = async () => {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
        extraHTTPHeaders: { Origin: baseURL },
      });
      contexts.push(context);
      return context;
    };
    const adminContext = await createContext();
    await signIn(adminContext, adminUsername, adminPassword);
    const otherSalesContext = await createContext();
    const otherSalesUsername = `quote_cp_review_other_${suffix}`;
    await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 非复核员销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    await signIn(otherSalesContext, otherSalesUsername, salesPassword);
    const salesUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_sales_${suffix}`,
      },
      select: { id: true },
    });

    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeA,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    const initialItems = initialDraft.pendingMaterials;
    expect(initialItems).toHaveLength(3);
    const item1 = initialItems[0];
    if (!item1) {
      throw new Error("expected at least one checklist item");
    }
    const itemPath = (itemId: string) =>
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    const reviewSubmitPath =
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/review-submissions`;
    const reviewDecisionPath = (submissionId: string) =>
      `/api/admin/contract-preparation-reviews/${submissionId}`;
    const latestFollowupIdFor = async (itemId: string) => {
      const latest =
        await ownerPrisma.quotationContractPreparationItemFollowup.findFirst({
          where: {
            preparationId: preparation.preparationId,
            itemId,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true },
        });
      return latest?.id ?? null;
    };
    const postItem = async (
      itemId: string,
      status: "PENDING" | "VERIFIED",
      note: string,
    ) => {
      const expectedLatestFollowupId =
        await latestFollowupIdFor(itemId);
      const response = await base.salesContext.request.post(
        itemPath(itemId),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            handoffId: base.fixture.handoffId,
            preparationId: preparation.preparationId,
            itemId,
            status,
            expectedLatestFollowupId,
            internalNote: note,
          },
        },
      );
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as { followupId: string };
    };
    for (const [index, item] of initialItems.entries()) {
      await postItem(
        item.id,
        "VERIFIED",
        `DEMO_MOCK 初始核对说明 ${index + 1}`,
      );
    }

    const quotePageUrl =
      `/admin/sales/${base.fixture.handoffId}/quote` +
      `?projectId=${base.fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}`;
    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    const reviewSection = base.salesPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "NONE",
    );
    await expect(
      reviewSection.locator(
        "[data-contract-preparation-review-submit-button]",
      ),
    ).toHaveText("提交内部复核");
    const submitRequestPromise = base.salesPage.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === reviewSubmitPath,
    );
    const submitResponsePromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reviewSubmitPath,
    );
    await reviewSection
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const submitRequest = await submitRequestPromise;
    const submitResponse = await submitResponsePromise;
    expect(
      submitResponse.status(),
      await submitResponse.text(),
    ).toBe(201);
    const submission1 = (await submitResponse.json()) as {
      submissionId: string;
      replayed: boolean;
    };
    expect(submission1.replayed).toBe(false);
    const submitRequestId =
      submitRequest.headers()["x-request-id"] ?? "";
    const submitRequestBody = submitRequest.postDataJSON() as Record<
      string,
      unknown
    >;
    expect(submitRequestId.length).toBeGreaterThanOrEqual(16);
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "PENDING",
    );
    await expect(
      reviewSection.locator(
        `[data-contract-preparation-review-submission="${submission1.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-decision", "PENDING");

    const submitReplay =
      await base.salesContext.request.post(reviewSubmitPath, {
        headers: { "X-Request-Id": submitRequestId },
        data: submitRequestBody,
      });
    expect(
      submitReplay.status(),
      await submitReplay.text(),
    ).toBe(200);
    await expect(submitReplay.json()).resolves.toMatchObject({
      submissionId: submission1.submissionId,
      replayed: true,
    });
    const submitDedupe =
      await base.salesContext.request.post(reviewSubmitPath, {
        headers: { "X-Request-Id": randomUUID() },
        data: submitRequestBody,
      });
    expect(
      submitDedupe.status(),
      await submitDedupe.text(),
    ).toBe(200);
    await expect(submitDedupe.json()).resolves.toMatchObject({
      submissionId: submission1.submissionId,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationContractPreparationReviewSubmission.count({
        where: { preparationId: preparation.preparationId },
      }),
    ).toBe(1);

    await postItem(
      item1.id,
      "PENDING",
      "DEMO_MOCK 提交后修改内部说明",
    );
    await postItem(
      item1.id,
      "VERIFIED",
      "DEMO_MOCK 提交后补充核对说明",
    );

    const otherSalesPage = await otherSalesContext.newPage();
    await otherSalesPage.goto("/admin/contract-preparation-reviews", {
      waitUntil: "networkidle",
    });
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden/);
    const nonReviewerDecision =
      await otherSalesContext.request.post(
        reviewDecisionPath(submission1.submissionId),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            submissionId: submission1.submissionId,
            decision: "APPROVED",
          },
        },
      );
    expect(
      nonReviewerDecision.status(),
      await nonReviewerDecision.text(),
    ).toBe(403);

    const reviewerPage = await base.reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(30_000);
    reviewerPage.setDefaultNavigationTimeout(30_000);
    await reviewerPage.goto("/admin/contract-preparation-reviews", {
      waitUntil: "networkidle",
    });
    const submission1Card = reviewerPage.locator(
      `[data-contract-preparation-review-card="${submission1.submissionId}"]`,
    );
    await expect(submission1Card).toHaveAttribute(
      "data-review-card-checklist-state",
      "CHANGED",
    );
    await expect(submission1Card).toContainText(
      "清单已变化，不可通过",
    );
    const detailUrl = (submissionId: string) =>
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        submissionId,
      )}?projectId=${encodeURIComponent(base.fixture.projectId)}`;
    await reviewerPage.goto(detailUrl(submission1.submissionId), {
      waitUntil: "networkidle",
    });
    await expect(
      reviewerPage.locator(
        "[data-contract-preparation-review-checklist-changed]",
      ),
    ).toBeVisible();
    await expect(
      reviewerPage.locator(
        "[data-contract-preparation-review-approve]",
      ),
    ).toBeDisabled();
    const reviewerDetail = reviewerPage.locator(
      "[data-contract-preparation-review-detail]",
    );
    await expect(reviewerDetail).toContainText(
      "DEMO_MOCK 初始核对说明 1",
    );
    await expect(reviewerDetail).not.toContainText(
      "DEMO_MOCK 提交后补充核对说明",
    );
    await reviewerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "11-contract-preparation-review-detail-390.png",
      ),
      fullPage: true,
    });

    const staleApprove = await base.reviewerContext.request.post(
      reviewDecisionPath(submission1.submissionId),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          submissionId: submission1.submissionId,
          decision: "APPROVED",
        },
      },
    );
    expect(staleApprove.status(), await staleApprove.text()).toBe(409);
    await expect(staleApprove.json()).resolves.toMatchObject({
      error: {
        code: "CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED",
      },
    });

    const selfAssign = await adminContext.request.post(
      `/api/admin/projects/${base.fixture.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: salesUser.id,
        },
      },
    );
    expect([200, 201], await selfAssign.text()).toContain(
      selfAssign.status(),
    );
    const selfReviewAttempt =
      await base.salesContext.request.post(
        reviewDecisionPath(submission1.submissionId),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            submissionId: submission1.submissionId,
            decision: "APPROVED",
          },
        },
      );
    expect(
      selfReviewAttempt.status(),
      await selfReviewAttempt.text(),
    ).toBe(403);
    await expect(selfReviewAttempt.json()).resolves.toMatchObject({
      error: {
        code: "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN",
      },
    });

    const returnReason =
      "请补充授权联系人，并重新核对付款节点与工期说明。";
    await reviewerPage
      .locator('textarea[name="reason"]')
      .fill(returnReason);
    const returnRequestPromise = reviewerPage.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          reviewDecisionPath(submission1.submissionId),
    );
    const returnResponsePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          reviewDecisionPath(submission1.submissionId),
    );
    await reviewerPage
      .locator("[data-contract-preparation-review-return]")
      .click();
    const returnRequest = await returnRequestPromise;
    const returnResponse = await returnResponsePromise;
    expect(
      returnResponse.status(),
      await returnResponse.text(),
    ).toBe(201);
    const decision1 = (await returnResponse.json()) as {
      decisionId: string;
      decision: string;
      reason: string;
      replayed: boolean;
    };
    expect(decision1).toMatchObject({
      decision: "RETURNED",
      reason: returnReason,
      replayed: false,
    });
    await expect(reviewerPage).toHaveURL(
      /\/admin\/contract-preparation-reviews\?result=returned/,
    );
    await expect(
      reviewerPage.locator(
        '[data-contract-preparation-review-result="returned"]',
      ),
    ).toContainText("已退回销售");
    const returnRequestId =
      returnRequest.headers()["x-request-id"] ?? "";
    const returnRequestBody = returnRequest.postDataJSON() as Record<
      string,
      unknown
    >;
    const returnReplay = await base.reviewerContext.request.post(
      reviewDecisionPath(submission1.submissionId),
      {
        headers: { "X-Request-Id": returnRequestId },
        data: returnRequestBody,
      },
    );
    expect(
      returnReplay.status(),
      await returnReplay.text(),
    ).toBe(200);
    await expect(returnReplay.json()).resolves.toMatchObject({
      decisionId: decision1.decisionId,
      decision: "RETURNED",
      replayed: true,
    });
    const alreadyDecided = await base.reviewerContext.request.post(
      reviewDecisionPath(submission1.submissionId),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          submissionId: submission1.submissionId,
          decision: "APPROVED",
        },
      },
    );
    expect(
      alreadyDecided.status(),
      await alreadyDecided.text(),
    ).toBe(409);
    await expect(alreadyDecided.json()).resolves.toMatchObject({
      error: {
        code: "CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED",
      },
    });
    expect(
      await ownerPrisma.quotationContractPreparationReviewDecision.count({
        where: { submissionId: submission1.submissionId },
      }),
    ).toBe(1);

    await postItem(
      item1.id,
      "PENDING",
      "DEMO_MOCK 退回后修订说明",
    );
    await postItem(
      item1.id,
      "VERIFIED",
      "DEMO_MOCK 退回后补充核对说明",
    );
    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "RETURNED",
    );
    await expect(
      reviewSection.locator(
        "[data-contract-preparation-review-reason]",
      ),
    ).toContainText(returnReason);
    await expect(
      reviewSection.locator(
        "[data-contract-preparation-review-submit-button]",
      ),
    ).toHaveText("重新提交内部复核");
    await reviewSection.screenshot({
      path: path.join(
        screenshotRoot,
        "09-contract-preparation-review-sales-returned-390.png",
      ),
    });
    const resubmitResponsePromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reviewSubmitPath,
    );
    await reviewSection
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const resubmitResponse = await resubmitResponsePromise;
    expect(
      resubmitResponse.status(),
      await resubmitResponse.text(),
    ).toBe(201);
    const submission2 = (await resubmitResponse.json()) as {
      submissionId: string;
    };
    expect(submission2.submissionId).not.toBe(
      submission1.submissionId,
    );
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "PENDING",
    );

    await reviewerPage.goto(detailUrl(submission2.submissionId), {
      waitUntil: "networkidle",
    });
    await expect(reviewerDetail).toContainText(
      "DEMO_MOCK 退回后补充核对说明",
    );
    await expect(
      reviewerPage.locator(
        "[data-contract-preparation-review-approve]",
      ),
    ).toBeEnabled();
    const approveResponsePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          reviewDecisionPath(submission2.submissionId),
    );
    await reviewerPage
      .locator("[data-contract-preparation-review-approve]")
      .click();
    const approveResponse = await approveResponsePromise;
    expect(
      approveResponse.status(),
      await approveResponse.text(),
    ).toBe(201);
    const decision2 = (await approveResponse.json()) as {
      decisionId: string;
      decision: string;
      replayed: boolean;
    };
    expect(decision2).toMatchObject({
      decision: "APPROVED",
      replayed: false,
    });
    await expect(reviewerPage).toHaveURL(
      /\/admin\/contract-preparation-reviews\?result=approved/,
    );

    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "APPROVED",
    );
    await expect(
      reviewSection.locator(
        "[data-contract-preparation-review-submit-button]",
      ),
    ).toHaveCount(0);
    await expect(
      reviewSection.locator(
        `[data-contract-preparation-review-submission="${submission1.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-decision", "RETURNED");
    await expect(
      reviewSection.locator(
        `[data-contract-preparation-review-submission="${submission2.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-decision", "APPROVED");
    await reviewSection.screenshot({
      path: path.join(
        screenshotRoot,
        "10-contract-preparation-review-sales-approved-390.png",
      ),
    });

    await postItem(
      item1.id,
      "PENDING",
      "DEMO_MOCK 复核通过后修改说明",
    );
    await postItem(
      item1.id,
      "VERIFIED",
      "DEMO_MOCK 复核通过后重新核对",
    );
    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "STALE",
    );
    const staleSubmitResponsePromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reviewSubmitPath,
    );
    await reviewSection
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const staleSubmitResponse = await staleSubmitResponsePromise;
    expect(
      staleSubmitResponse.status(),
      await staleSubmitResponse.text(),
    ).toBe(201);
    const submission3 = (await staleSubmitResponse.json()) as {
      submissionId: string;
    };

    const adjustmentResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };
    const revisionResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      revisionResponse.status(),
      await revisionResponse.text(),
    ).toBe(201);
    const v3 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeB,
      selectedProductId: base.productBId,
      equipmentAmountYuan: "430000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v3.versionId,
    });
    const publicationB = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v3.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    expect(publicationB.publicationId).not.toBe(
      publicationA.publicationId,
    );

    await reviewerPage.goto(detailUrl(submission3.submissionId), {
      waitUntil: "networkidle",
    });
    await expect(
      reviewerPage.locator(
        "[data-contract-preparation-review-readonly]",
      ),
    ).toBeVisible();
    await expect(
      reviewerPage.locator(
        "[data-contract-preparation-review-decision-form]",
      ),
    ).toHaveCount(0);
    const staleVersionDecision =
      await base.reviewerContext.request.post(
        reviewDecisionPath(submission3.submissionId),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            submissionId: submission3.submissionId,
            decision: "APPROVED",
          },
        },
      );
    expect(
      staleVersionDecision.status(),
      await staleVersionDecision.text(),
    ).toBe(409);
    await expect(staleVersionDecision.json()).resolves.toMatchObject({
      error: {
        code: "CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE",
      },
    });
    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "HISTORICAL",
    );

    const closeResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/notes`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 已关闭交接",
          note: "DEMO_MOCK 关闭后合同准备复核记录保持只读。",
        },
      },
    );
    expect(
      closeResponse.status(),
      await closeResponse.text(),
    ).toBe(201);
    await reviewerPage.goto("/admin/contract-preparation-reviews", {
      waitUntil: "networkidle",
    });
    await expect(
      reviewerPage.locator(
        `[data-contract-preparation-review-card="${submission3.submissionId}"]`,
      ),
    ).toHaveAttribute(
      "data-review-card-context-state",
      "CLOSED",
    );
    const closedDecision = await base.reviewerContext.request.post(
      reviewDecisionPath(submission3.submissionId),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          submissionId: submission3.submissionId,
          decision: "APPROVED",
        },
      },
    );
    expect(closedDecision.status(), await closedDecision.text()).toBe(
      409,
    );
    await expect(closedDecision.json()).resolves.toMatchObject({
      error: { code: "SALES_HANDOFF_CLOSED" },
    });
    const closedSubmit = await base.salesContext.request.post(
      reviewSubmitPath,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          preparationId: preparation.preparationId,
        },
      },
    );
    expect(closedSubmit.status(), await closedSubmit.text()).toBe(409);
    await expect(closedSubmit.json()).resolves.toMatchObject({
      error: { code: "SALES_HANDOFF_CLOSED" },
    });
    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(reviewSection).toHaveAttribute(
      "data-review-state",
      "CLOSED",
    );
    await expect(
      base.salesPage.locator("[data-closed-handoff-readonly]"),
    ).toBeVisible();

    const submissions =
      await ownerPrisma.quotationContractPreparationReviewSubmission.findMany(
        {
          where: { preparationId: preparation.preparationId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      );
    const decisions =
      await ownerPrisma.quotationContractPreparationReviewDecision.findMany(
        {
          where: { projectId: base.fixture.projectId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      );
    expect(submissions).toHaveLength(3);
    expect(decisions).toHaveLength(2);
    expect(decisions[0]).toMatchObject({
      submissionId: submission1.submissionId,
      decision: "RETURNED",
      reason: returnReason,
    });
    expect(decisions[1]).toMatchObject({
      submissionId: submission2.submissionId,
      decision: "APPROVED",
    });
    const draftAfterReview =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
        },
      );
    expect({
      totalAmountMinor: draftAfterReview.totalAmountMinor,
      selectedProductId: draftAfterReview.selectedProductId,
      selectedModelCode: draftAfterReview.selectedModelCode,
      selectedConfigurationCode:
        draftAfterReview.selectedConfigurationCode,
      scope: draftAfterReview.scope,
      versionId: draftAfterReview.versionId,
      publicationId: draftAfterReview.publicationId,
    }).toEqual({
      totalAmountMinor: initialDraft.totalAmountMinor,
      selectedProductId: initialDraft.selectedProductId,
      selectedModelCode: initialDraft.selectedModelCode,
      selectedConfigurationCode:
        initialDraft.selectedConfigurationCode,
      scope: initialDraft.scope,
      versionId: initialDraft.versionId,
      publicationId: initialDraft.publicationId,
    });

    console.log(
      JSON.stringify({
        event: "CONTRACT_PREPARATION_INTERNAL_REVIEW_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        preparationId: preparation.preparationId,
        submission1: submission1.submissionId,
        submission2: submission2.submissionId,
        submission3: submission3.submissionId,
        decision1: decision1.decisionId,
        decision2: decision2.decisionId,
        nonReviewerStatus: nonReviewerDecision.status(),
        selfReviewStatus: selfReviewAttempt.status(),
        staleApproveStatus: staleApprove.status(),
        staleVersionStatus: staleVersionDecision.status(),
        closedDecisionStatus: closedDecision.status(),
        closedSubmitStatus: closedSubmit.status(),
        submissionCount: submissions.length,
        decisionCount: decisions.length,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("contract preparation review sheet exposes usable and historical states with print and permission boundaries at 390px", async ({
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
      "test-results/contract-preparation-review-sheet-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}r`;
  const projectName =
    `DEMO_MOCK 合同准备核对单 ${suffix.toUpperCase()}`;
  const scopeV1 = `DEMO_MOCK 合同准备核对单原报价范围 ${suffix}`;
  const scopeV2 = `DEMO_MOCK 合同准备核对单换版范围 ${suffix}`;
  const adjustmentNote = `DEMO_MOCK 核对单换版客户调整说明 ${suffix}`;
  const approvalReason1 = `DEMO_MOCK 首次合同准备核对通过 ${suffix}`;
  const approvalReason2 = `DEMO_MOCK 补充清单后复核通过 ${suffix}`;
  const reassignmentReason = `DEMO_MOCK 核对单验收改派 ${suffix}`;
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
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const adminContext = await createContext();
    await signIn(adminContext, adminUsername, adminPassword);
    const salesAUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_sales_${suffix}`,
      },
      select: { id: true, name: true },
    });
    const reviewerUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_reviewer_${suffix}`,
      },
      select: { id: true, name: true },
    });

    const salesBUsername = `quote_sheet_sales_b_${suffix}`;
    const salesBUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 核对单接手销售乙",
      password: salesPassword,
      username: salesBUsername,
    });
    await qualifySales(adminContext.request, salesBUserId);
    const salesBContext = await createContext();
    await signIn(salesBContext, salesBUsername, salesPassword);

    const otherCustomerUsername = `quote_sheet_other_customer_${suffix}`;
    const otherCustomerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 其他项目客户",
      password: customerPassword,
      username: otherCustomerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      otherCustomerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const otherCustomerContext = await createContext();
    await signIn(
      otherCustomerContext,
      otherCustomerUsername,
      customerPassword,
    );
    const otherProjectResponse = await otherCustomerContext.request.post(
      "/api/projects",
      {
        data: {
          name: `DEMO_MOCK 核对单其他项目 ${suffix.toUpperCase()}`,
          address:
            "中国广东省广州市越秀区 DEMO_MOCK 核对单其他项目地址",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      },
    );
    expect(
      otherProjectResponse.status(),
      await otherProjectResponse.text(),
    ).toBe(201);
    const otherProjectId = (
      (await otherProjectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;
    const otherReviewerUsername = `quote_sheet_other_reviewer_${suffix}`;
    await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 其他项目复核员",
      password: salesPassword,
      username: otherReviewerUsername,
    });
    const otherReviewerUser = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: otherReviewerUsername },
      select: { id: true },
    });
    const assignOtherReviewer = await adminContext.request.post(
      `/api/admin/projects/${otherProjectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: otherReviewerUser.id,
        },
      },
    );
    expect(
      [200, 201],
      await assignOtherReviewer.text(),
    ).toContain(assignOtherReviewer.status());
    const otherReviewerContext = await createContext();
    await signIn(
      otherReviewerContext,
      otherReviewerUsername,
      salesPassword,
    );

    const fixture = base.fixture;
    const v1 = await saveQuote(base.salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: scopeV1,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v1.version).toBe(1);
    await submitQuote(base.salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );

    const adjustmentResponse = await base.customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          publicationId: publicationA.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote,
        },
      },
    );
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };

    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
      version: number;
    };
    const confirmationRow =
      await ownerPrisma.quotationDraftPublicationConfirmation.findUniqueOrThrow(
        {
          where: { id: confirmation.confirmationId },
          select: { createdAt: true },
        },
      );
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    const initialItems = initialDraft.pendingMaterials;
    expect(initialItems).toHaveLength(3);
    const firstItem = initialItems[0];
    if (!firstItem) {
      throw new Error("expected at least one contract preparation item");
    }

    const itemPath = (itemId: string) =>
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    const latestFollowupIdFor = async (itemId: string) => {
      const latest =
        await ownerPrisma.quotationContractPreparationItemFollowup.findFirst({
          where: {
            preparationId: preparation.preparationId,
            itemId,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true },
        });
      return latest?.id ?? null;
    };
    const postItem = async (
      request: APIRequestContext,
      itemId: string,
      status: "PENDING" | "VERIFIED",
      note: string,
    ) => {
      const expectedLatestFollowupId =
        await latestFollowupIdFor(itemId);
      const response = await request.post(itemPath(itemId), {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          preparationId: preparation.preparationId,
          itemId,
          status,
          expectedLatestFollowupId,
          internalNote: note,
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as { followupId: string };
    };
    for (const [index, item] of initialItems.entries()) {
      await postItem(
        base.salesContext.request,
        item.id,
        "VERIFIED",
        `DEMO_MOCK 初始核对说明 ${index + 1}`,
      );
    }

    const reviewSubmitPath =
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/review-submissions`;
    const decisionPath = (submissionId: string) =>
      `/api/admin/contract-preparation-reviews/${submissionId}`;
    const submitReview = async (request: APIRequestContext) => {
      const response = await request.post(reviewSubmitPath, {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          preparationId: preparation.preparationId,
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as {
        submissionId: string;
        replayed: boolean;
      };
    };
    const approveReview = async (
      submissionId: string,
      reason: string,
    ) => {
      const response = await base.reviewerContext.request.post(
        decisionPath(submissionId),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: fixture.projectId,
            submissionId,
            decision: "APPROVED",
            reason,
          },
        },
      );
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()) as {
        decisionId: string;
        decision: string;
      };
    };

    const submission1 = await submitReview(
      base.salesContext.request,
    );
    expect(submission1.replayed).toBe(false);
    const approval1 = await approveReview(
      submission1.submissionId,
      approvalReason1,
    );
    expect(approval1.decision).toBe("APPROVED");

    const quotePageUrl =
      `/admin/sales/${fixture.handoffId}/quote` +
      `?projectId=${fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}` +
      `#contract-preparation`;
    const sheetPath = (submissionId: string) =>
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        submissionId,
      )}/sheet?projectId=${encodeURIComponent(fixture.projectId)}`;
    const salesAPage = await base.salesContext.newPage();
    salesAPage.setDefaultTimeout(30_000);
    salesAPage.setDefaultNavigationTimeout(30_000);
    await salesAPage.addInitScript(() => {
      const printWindow = window as Window & {
        __contractPreparationSheetPrintCalls?: number;
      };
      printWindow.__contractPreparationSheetPrintCalls = 0;
      window.print = () => {
        printWindow.__contractPreparationSheetPrintCalls =
          (printWindow.__contractPreparationSheetPrintCalls ?? 0) + 1;
      };
    });
    await salesAPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    await expect(
      salesAPage.locator("[data-contract-preparation-review]"),
    ).toHaveAttribute("data-review-state", "APPROVED");
    const sheetLink1 = salesAPage.locator(
      `[data-contract-preparation-review-sheet-link="${submission1.submissionId}"]`,
    );
    await expect(sheetLink1).toBeVisible();
    await expect(sheetLink1).toHaveText("查看合同准备核对单");
    await sheetLink1.click();
    await salesAPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    const currentSheetUrl = salesAPage.url();
    expect(new URL(currentSheetUrl).pathname).toBe(
      `/admin/contract-preparation-reviews/${submission1.submissionId}/sheet`,
    );
    expect(new URL(currentSheetUrl).searchParams.get("projectId")).toBe(
      fixture.projectId,
    );

    let sheet = salesAPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(sheet).toHaveAttribute("data-sheet-usable", "true");
    await expect(sheet).toHaveAttribute("data-sheet-quote-version", "1");
    await expect(sheet).toHaveAttribute("data-sheet-total", "51000000");
    await expect(sheet).toHaveAttribute(
      "data-sheet-confirmed-at",
      confirmationRow.createdAt.toISOString(),
    );
    await expect(
      sheet.getByText("内部合同准备核对单", { exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByText("可用于合同准备", { exact: true }),
    ).toBeVisible();
    await expect(sheet).toContainText("客户确认时间");
    await expect(sheet).toContainText(scopeV1);
    await expect(sheet).toContainText("¥510,000.00");
    await expect(sheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(sheet).toContainText(approvalReason1);
    await expect(sheet).toContainText(reviewerUser.name);
    await expect(
      sheet.locator("[data-quote-adopted-configuration]"),
    ).toHaveAttribute(
      "data-adopted-configuration-configuration-code",
      "REG-A-630KG-1.0MPS",
    );
    await expect(sheet).toContainText("DEMO_MOCK 初始核对说明 1");
    await sheet.screenshot({
      path: path.join(
        screenshotRoot,
        "01-contract-preparation-sheet-usable-390.png",
      ),
    });

    expect(
      await salesAPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
    const checkedAtBeforePrint = await sheet.getAttribute(
      "data-sheet-status-checked-at",
    );
    expect(checkedAtBeforePrint).toBeTruthy();
    await salesAPage
      .locator("[data-contract-preparation-sheet-print-button]")
      .click();
    await salesAPage.waitForSelector(
      '[data-contract-preparation-auto-print="PRINTED"]',
      { state: "attached" },
    );
    expect(
      await salesAPage.evaluate(
        () =>
          (window as Window & {
            __contractPreparationSheetPrintCalls?: number;
          }).__contractPreparationSheetPrintCalls ?? 0,
      ),
    ).toBeGreaterThanOrEqual(1);
    sheet = salesAPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(sheet).toContainText("状态核对时间");
    const checkedAtAfterPrint = await sheet.getAttribute(
      "data-sheet-status-checked-at",
    );
    expect(new Date(checkedAtAfterPrint ?? "").getTime()).toBeGreaterThanOrEqual(
      new Date(checkedAtBeforePrint ?? "").getTime(),
    );
    await expect(
      salesAPage.locator(
        "[data-contract-preparation-sheet-print-button]",
      ),
    ).toBeVisible();
    await salesAPage.emulateMedia({ media: "print" });
    await expect(
      salesAPage.locator(
        "[data-contract-preparation-sheet-print-button]",
      ),
    ).toBeHidden();
    await expect(salesAPage.locator("header").first()).toBeHidden();
    await expect(sheet.locator("header")).toBeVisible();
    expect(
      await salesAPage.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await salesAPage.screenshot({
      path: path.join(
        screenshotRoot,
        "02-contract-preparation-sheet-print-layout-390.png",
      ),
      fullPage: true,
    });
    await salesAPage.emulateMedia({ media: "screen" });

    await postItem(
      base.salesContext.request,
      firstItem.id,
      "PENDING",
      "DEMO_MOCK 复核后清单发生变化",
    );
    await salesAPage.reload({ waitUntil: "networkidle" });
    sheet = salesAPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute(
      "data-sheet-status",
      "NEEDS_REREVIEW",
    );
    await expect(sheet).toHaveAttribute("data-sheet-usable", "false");
    await expect(sheet).toHaveAttribute(
      "data-sheet-checklist-state",
      "CHANGED",
    );
    await expect(
      sheet.getByText("需重新复核", { exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByText("可用于合同准备", { exact: true }),
    ).toHaveCount(0);
    await expect(sheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(sheet).toContainText("¥510,000.00");
    await sheet.screenshot({
      path: path.join(
        screenshotRoot,
        "03-contract-preparation-sheet-checklist-changed-390.png",
      ),
    });

    await postItem(
      base.salesContext.request,
      firstItem.id,
      "VERIFIED",
      "DEMO_MOCK 按最新清单重新核对",
    );
    const submission2 = await submitReview(
      base.salesContext.request,
    );
    expect(submission2.replayed).toBe(false);
    expect(submission2.submissionId).not.toBe(submission1.submissionId);
    const approval2 = await approveReview(
      submission2.submissionId,
      approvalReason2,
    );
    expect(approval2.decision).toBe("APPROVED");

    await salesAPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    const sheetLink2 = salesAPage.locator(
      `[data-contract-preparation-review-sheet-link="${submission2.submissionId}"]`,
    );
    await expect(sheetLink2).toBeVisible();
    await sheetLink2.click();
    await salesAPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    sheet = salesAPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute(
      "data-sheet-submission-id",
      submission2.submissionId,
    );
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(
      sheet.getByText("可用于合同准备", { exact: true }),
    ).toBeVisible();
    await expect(sheet).toContainText(approvalReason2);

    const sheet2Path = sheetPath(submission2.submissionId);
    const salesBPage = await salesBContext.newPage();
    salesBPage.setDefaultTimeout(30_000);
    salesBPage.setDefaultNavigationTimeout(30_000);
    await salesBPage.goto(sheet2Path, { waitUntil: "networkidle" });
    await expect(salesBPage).toHaveURL(/\/admin\/forbidden/);

    const adminPage = await adminContext.newPage();
    adminPage.setDefaultTimeout(30_000);
    adminPage.setDefaultNavigationTimeout(30_000);
    await adminPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const reassignmentCard = adminPage.locator(
      `[data-sales-reassignment-card="${fixture.handoffId}"]`,
    );
    await expect(reassignmentCard).toBeVisible();
    const assignmentVersion = await reassignmentCard.getAttribute(
      "data-sales-reassignment-assignment-version",
    );
    expect(assignmentVersion).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    const reassignmentResponse = await adminContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/reassignments`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          expectedAssigneeId: salesAUser.id,
          expectedAssignmentVersion: assignmentVersion,
          salesUserId: salesBUserId,
          reason: reassignmentReason,
        },
      },
    );
    expect(
      reassignmentResponse.status(),
      await reassignmentResponse.text(),
    ).toBe(201);

    await salesBPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    const salesBSheetLink = salesBPage.locator(
      `[data-contract-preparation-review-sheet-link="${submission2.submissionId}"]`,
    );
    await expect(salesBSheetLink).toBeVisible();
    await salesBSheetLink.click();
    await salesBPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    await expect(
      salesBPage.locator("[data-contract-preparation-review-sheet]"),
    ).toHaveAttribute("data-sheet-status", "USABLE");

    const oldOwnerPage = await base.salesContext.newPage();
    oldOwnerPage.setDefaultTimeout(30_000);
    oldOwnerPage.setDefaultNavigationTimeout(30_000);
    await oldOwnerPage.goto(sheet2Path, { waitUntil: "networkidle" });
    await expect(oldOwnerPage).toHaveURL(/\/admin\/forbidden/);
    const grantOldOwnerReviewer = await adminContext.request.post(
      `/api/admin/projects/${fixture.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: salesAUser.id,
        },
      },
    );
    expect(
      [200, 201],
      await grantOldOwnerReviewer.text(),
    ).toContain(grantOldOwnerReviewer.status());
    await oldOwnerPage.goto(sheet2Path, { waitUntil: "networkidle" });
    await expect(
      oldOwnerPage.locator("[data-contract-preparation-review-sheet]"),
    ).toHaveAttribute("data-sheet-status", "USABLE");

    const otherReviewerPage = await otherReviewerContext.newPage();
    otherReviewerPage.setDefaultTimeout(30_000);
    otherReviewerPage.setDefaultNavigationTimeout(30_000);
    await otherReviewerPage.goto(sheet2Path, {
      waitUntil: "networkidle",
    });
    await expect(otherReviewerPage).toHaveURL(/\/admin\/forbidden/);

    const reviewerPage = await base.reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(30_000);
    reviewerPage.setDefaultNavigationTimeout(30_000);
    await reviewerPage.goto(
      `/admin/contract-preparation-reviews/${submission2.submissionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const reviewerSheetLink = reviewerPage.locator(
      `[data-contract-preparation-review-sheet-link="${submission2.submissionId}"]`,
    );
    await expect(reviewerSheetLink).toBeVisible();
    await reviewerSheetLink.click();
    await reviewerPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    await expect(
      reviewerPage.locator("[data-contract-preparation-review-sheet]"),
    ).toHaveAttribute("data-sheet-status", "USABLE");

    const revisionResponse = await salesBContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      revisionResponse.status(),
      await revisionResponse.text(),
    ).toBe(201);
    const revision = (await revisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    const v3 = await saveQuote(salesBContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: scopeV2,
      selectedProductId: base.productBId,
      equipmentAmountYuan: "430000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v3.version).toBeGreaterThan(revision.version);
    await submitQuote(salesBContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: fixture.projectId,
      versionId: v3.versionId,
    });
    const publicationB = await publishQuoteByApi(
      salesBContext.request,
      {
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        versionId: v3.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    expect(publicationB.publicationId).not.toBe(
      publicationA.publicationId,
    );

    await salesBPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    const historicalSheetLink = salesBPage.locator(
      `[data-contract-preparation-review-sheet-link="${submission2.submissionId}"]`,
    );
    await expect(historicalSheetLink).toBeVisible();
    await historicalSheetLink.click();
    await salesBPage.waitForURL((url) => url.pathname.endsWith("/sheet"));
    const historicalSheet = salesBPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(historicalSheet).toHaveAttribute(
      "data-sheet-status",
      "HISTORICAL",
    );
    await expect(historicalSheet).toHaveAttribute(
      "data-sheet-usable",
      "false",
    );
    await expect(
      historicalSheet.getByText("历史记录", { exact: true }),
    ).toBeVisible();
    await expect(
      historicalSheet.getByText("可用于合同准备", { exact: true }),
    ).toHaveCount(0);
    await expect(historicalSheet).toContainText(scopeV1);
    await expect(historicalSheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(historicalSheet).toContainText("¥510,000.00");
    await expect(historicalSheet).not.toContainText(scopeV2);
    await expect(historicalSheet).not.toContainText(
      "REG-B-630KG-1.0MPS",
    );
    await historicalSheet.screenshot({
      path: path.join(
        screenshotRoot,
        "04-contract-preparation-sheet-historical-version-390.png",
      ),
    });

    const closeResponse = await salesBContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 核对单验收关闭交接",
          note: "DEMO_MOCK 合同准备核对单验收完成后关闭交接。",
        },
      },
    );
    expect(
      closeResponse.status(),
      await closeResponse.text(),
    ).toBe(201);
    await expect(closeResponse.json()).resolves.toMatchObject({
      statusAfter: "CLOSED",
    });

    await salesBPage.goto(sheet2Path, { waitUntil: "networkidle" });
    const closedSheet = salesBPage.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(closedSheet).toHaveAttribute(
      "data-sheet-status",
      "HISTORICAL_CLOSED",
    );
    await expect(closedSheet).toHaveAttribute(
      "data-sheet-usable",
      "false",
    );
    await expect(
      closedSheet.getByText("历史记录", { exact: true }),
    ).toBeVisible();
    await expect(
      closedSheet.getByText("可用于合同准备", { exact: true }),
    ).toHaveCount(0);
    await expect(closedSheet).toContainText("交接已关闭");
    await expect(closedSheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(closedSheet).toContainText("¥510,000.00");
    await closedSheet.screenshot({
      path: path.join(
        screenshotRoot,
        "05-contract-preparation-sheet-closed-390.png",
      ),
    });

    await oldOwnerPage.goto(sheet2Path, { waitUntil: "networkidle" });
    await expect(
      oldOwnerPage.locator("[data-contract-preparation-review-sheet]"),
    ).toHaveAttribute("data-sheet-status", "HISTORICAL_CLOSED");

    console.log(
      JSON.stringify({
        event: "CONTRACT_PREPARATION_REVIEW_SHEET_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        preparationId: preparation.preparationId,
        confirmationId: confirmation.confirmationId,
        publicationV1Id: publicationA.publicationId,
        publicationV2Id: publicationB.publicationId,
        submission1Id: submission1.submissionId,
        submission2Id: submission2.submissionId,
        confirmedAt: confirmationRow.createdAt.toISOString(),
        usableSheetStatus: "USABLE",
        checklistChangedStatus: "NEEDS_REREVIEW",
        historicalVersionStatus: "HISTORICAL",
        closedStatus: "HISTORICAL_CLOSED",
        nonResponsibleSalesDenied: true,
        oldOwnerWithoutReviewerDenied: true,
        oldOwnerWithReviewerAllowed: true,
        otherProjectReviewerDenied: true,
        reassignedSalesAllowed: true,
        printButtonInvoked: true,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("in-app contract preparation printing re-reads controlled status across two tabs and stops after permission loss at 390px", async ({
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
      "test-results/contract-preparation-review-sheet-print-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}p`;
  const projectName =
    `DEMO_MOCK 合同准备打印刷新 ${suffix.toUpperCase()}`;
  const scope = `DEMO_MOCK 合同准备打印范围 ${suffix}`;
  const approvalReason = `DEMO_MOCK 打印刷新独立复核通过 ${suffix}`;
  const reassignmentReason = `DEMO_MOCK 打印权限失效验收 ${suffix}`;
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
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const adminContext = await createContext();
    await signIn(adminContext, adminUsername, adminPassword);
    const salesAUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_sales_${suffix}`,
      },
      select: { id: true },
    });
    const salesBUsername = `contract_sheet_print_sales_b_${suffix}`;
    const salesBUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 打印权限销售乙",
      password: salesPassword,
      username: salesBUsername,
    });
    await qualifySales(adminContext.request, salesBUserId);

    const fixture = base.fixture;
    const v1 = await saveQuote(base.salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: fixture.projectId,
      versionId: v1.versionId,
    });
    const publication = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          publicationId: publication.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publication.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    const initialItems = initialDraft.pendingMaterials;
    expect(initialItems).toHaveLength(3);
    const firstItem = initialItems[0];
    if (!firstItem) {
      throw new Error("expected at least one contract preparation item");
    }
    const itemPath = (itemId: string) =>
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    for (const [index, item] of initialItems.entries()) {
      const itemResponse = await base.salesContext.request.post(
        itemPath(item.id),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            preparationId: preparation.preparationId,
            itemId: item.id,
            status: "VERIFIED",
            expectedLatestFollowupId: null,
            internalNote: `DEMO_MOCK 打印核对说明 ${index + 1}`,
          },
        },
      );
      expect(
        itemResponse.status(),
        await itemResponse.text(),
      ).toBe(201);
    }
    const reviewSubmitPath =
      `/api/admin/sales/${fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/review-submissions`;
    const submitReview = await base.salesContext.request.post(
      reviewSubmitPath,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          preparationId: preparation.preparationId,
        },
      },
    );
    expect(
      submitReview.status(),
      await submitReview.text(),
    ).toBe(201);
    const submission = (await submitReview.json()) as {
      submissionId: string;
    };
    const approveReview = await base.reviewerContext.request.post(
      `/api/admin/contract-preparation-reviews/${submission.submissionId}`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          submissionId: submission.submissionId,
          decision: "APPROVED",
          reason: approvalReason,
        },
      },
    );
    expect(
      approveReview.status(),
      await approveReview.text(),
    ).toBe(201);

    const quotePageUrl =
      `/admin/sales/${fixture.handoffId}/quote` +
      `?projectId=${fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}` +
      `#contract-preparation`;
    const sheetPath =
      `/admin/contract-preparation-reviews/${submission.submissionId}/sheet` +
      `?projectId=${encodeURIComponent(fixture.projectId)}`;
    const printTabA = await base.salesContext.newPage();
    printTabA.setDefaultTimeout(30_000);
    printTabA.setDefaultNavigationTimeout(30_000);
    await printTabA.addInitScript(() => {
      const printWindow = window as Window & {
        __contractPreparationSheetPrintCalls?: number;
      };
      printWindow.__contractPreparationSheetPrintCalls = 0;
      window.print = () => {
        printWindow.__contractPreparationSheetPrintCalls =
          (printWindow.__contractPreparationSheetPrintCalls ?? 0) + 1;
      };
    });
    await printTabA.goto(quotePageUrl, { waitUntil: "networkidle" });
    const sheetLink = printTabA.locator(
      `[data-contract-preparation-review-sheet-link="${submission.submissionId}"]`,
    );
    await expect(sheetLink).toBeVisible();
    await sheetLink.click();
    await printTabA.waitForURL((url) => url.pathname.endsWith("/sheet"));
    let sheet = printTabA.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(sheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(sheet).toContainText("¥510,000.00");

    await printTabA
      .locator("[data-contract-preparation-sheet-print-button]")
      .click();
    await printTabA.waitForSelector(
      '[data-contract-preparation-auto-print="PRINTED"]',
      { state: "attached" },
    );
    sheet = printTabA.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute("data-sheet-status", "USABLE");
    await expect(sheet).toHaveAttribute("data-sheet-usable", "true");
    await expect(sheet).toContainText("状态核对时间");
    const checkedAtBeforeChecklistChange = await sheet.getAttribute(
      "data-sheet-status-checked-at",
    );
    expect(checkedAtBeforeChecklistChange).toBeTruthy();
    expect(
      await printTabA.evaluate(
        () =>
          (window as Window & {
            __contractPreparationSheetPrintCalls?: number;
          }).__contractPreparationSheetPrintCalls ?? 0,
      ),
    ).toBeGreaterThanOrEqual(1);
    await expect(
      printTabA.locator(
        "[data-contract-preparation-sheet-print-button]",
      ),
    ).toBeVisible();
    await sheet.screenshot({
      path: path.join(
        screenshotRoot,
        "00-usable-in-app-print-refreshed-390.png",
      ),
    });

    const printTabB = await base.salesContext.newPage();
    printTabB.setDefaultTimeout(30_000);
    printTabB.setDefaultNavigationTimeout(30_000);
    await printTabB.goto(quotePageUrl, { waitUntil: "networkidle" });
    const firstItemForTabB = printTabB
      .locator(
        `[data-contract-preparation-item][data-item-id="${firstItem.id}"]`,
      )
      .locator(
        `[data-contract-preparation-item-form="${firstItem.id}"]`,
      );
    await expect(firstItemForTabB).toBeVisible();
    const itemChangePromise = printTabB.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(firstItem.id),
    );
    await firstItemForTabB
      .locator('[data-contract-preparation-item-action="RESTORE_PENDING"]')
      .click();
    const itemChangeResponse = await itemChangePromise;
    expect(
      itemChangeResponse.status(),
      await itemChangeResponse.text(),
    ).toBe(201);
    await expect(
      printTabB.locator(
        `[data-contract-preparation-item][data-item-id="${firstItem.id}"]`,
      ),
    ).toHaveAttribute("data-item-status", "PENDING");
    await expect(printTabA.locator(
      "[data-contract-preparation-review-sheet]",
    )).toHaveAttribute("data-sheet-status", "USABLE");

    await printTabA
      .locator("[data-contract-preparation-sheet-print-button]")
      .click();
    await printTabA.waitForSelector(
      '[data-contract-preparation-review-sheet][data-sheet-status="NEEDS_REREVIEW"]',
    );
    await printTabA.waitForSelector(
      '[data-contract-preparation-auto-print="PRINTED"]',
      { state: "attached" },
    );
    sheet = printTabA.locator(
      "[data-contract-preparation-review-sheet]",
    );
    await expect(sheet).toHaveAttribute("data-sheet-usable", "false");
    await expect(sheet).toHaveAttribute(
      "data-sheet-checklist-state",
      "CHANGED",
    );
    await expect(
      sheet.getByText("需重新复核", { exact: true }),
    ).toBeVisible();
    await expect(
      sheet.getByText("可用于合同准备", { exact: true }),
    ).toHaveCount(0);
    await expect(sheet).toContainText("REG-A-630KG-1.0MPS");
    await expect(sheet).toContainText("¥510,000.00");
    const checkedAtAfterChecklistChange = await sheet.getAttribute(
      "data-sheet-status-checked-at",
    );
    expect(
      new Date(checkedAtAfterChecklistChange ?? "").getTime(),
    ).toBeGreaterThan(
      new Date(checkedAtBeforeChecklistChange ?? "").getTime(),
    );
    await expect(sheet).toContainText("状态核对时间");
    await sheet.screenshot({
      path: path.join(
        screenshotRoot,
        "01-two-tab-print-refreshed-checklist-changed-390.png",
      ),
    });

    const adminPage = await adminContext.newPage();
    adminPage.setDefaultTimeout(30_000);
    adminPage.setDefaultNavigationTimeout(30_000);
    await adminPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const reassignmentCard = adminPage.locator(
      `[data-sales-reassignment-card="${fixture.handoffId}"]`,
    );
    await expect(reassignmentCard).toBeVisible();
    const assignmentVersion = await reassignmentCard.getAttribute(
      "data-sales-reassignment-assignment-version",
    );
    expect(assignmentVersion).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    const reassignmentResponse = await adminContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/reassignments`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          expectedAssigneeId: salesAUser.id,
          expectedAssignmentVersion: assignmentVersion,
          salesUserId: salesBUserId,
          reason: reassignmentReason,
        },
      },
    );
    expect(
      reassignmentResponse.status(),
      await reassignmentResponse.text(),
    ).toBe(201);

    await printTabA
      .locator("[data-contract-preparation-sheet-print-button]")
      .click();
    await printTabA.waitForSelector(
      "[data-contract-preparation-print-stopped]",
    );
    const printStopped = printTabA.locator(
      "[data-contract-preparation-print-stopped]",
    );
    await expect(printStopped).toBeVisible();
    await expect(printStopped).toContainText("应用内打印已停止");
    await expect(printStopped).toContainText("权限");
    await expect(
      printTabA.locator(
        '[data-contract-preparation-auto-print="PRINTED"]',
      ),
    ).toHaveCount(0);
    expect(
      await printTabA.evaluate(
        () =>
          (window as Window & {
            __contractPreparationSheetPrintCalls?: number;
          }).__contractPreparationSheetPrintCalls ?? 0,
      ),
    ).toBe(0);
    await printStopped.screenshot({
      path: path.join(
        screenshotRoot,
        "02-in-app-print-stopped-after-permission-loss-390.png",
      ),
    });

    console.log(
      JSON.stringify({
        event: "CONTRACT_PREPARATION_REVIEW_SHEET_PRINT_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        submissionId: submission.submissionId,
        sheetPath,
        usablePrintVerified: true,
        twoTabChecklistChangedPrintStatus: "NEEDS_REREVIEW",
        originalConfigurationPreserved: "REG-A-630KG-1.0MPS",
        originalTotalPreserved: "¥510,000.00",
        statusCheckedAtRefreshed: true,
        permissionLossPrintStopped: true,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("administrator reassigns a sales handoff during contract preparation and preserves review independence at 390px", async ({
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
      "test-results/sales-handoff-reassignment-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = `${Date.now().toString(36).toLowerCase()}r`;
  const projectName = `DEMO_MOCK 销售负责人改派 ${suffix.toUpperCase()}`;
  const scope = `DEMO_MOCK 销售负责人改派范围 ${suffix}`;
  const reassignmentReason = `DEMO_MOCK 管理员改派原因 ${suffix}`;
  const concurrentReasonA = `DEMO_MOCK 并发改派页面 A ${suffix}`;
  const concurrentReasonB = `DEMO_MOCK 并发改派页面 B ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  const jsonRecord = (value: unknown): Record<string, unknown> => {
    if (typeof value === "string") {
      return JSON.parse(value) as Record<string, unknown>;
    }
    if (value && typeof value === "object") {
      return value as Record<string, unknown>;
    }
    return {};
  };

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const createContext = async () => {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
        extraHTTPHeaders: { Origin: baseURL },
      });
      contexts.push(context);
      return context;
    };
    const adminContext = await createContext();
    await signIn(adminContext, adminUsername, adminPassword);
    const adminPage = await adminContext.newPage();
    adminPage.setDefaultTimeout(30_000);
    adminPage.setDefaultNavigationTimeout(30_000);
    const databaseUrl = new URL(ownerDatabaseUrl);
    const psqlPath = path.join(
      requiredEnv("E2E_POSTGRES_BIN"),
      process.platform === "win32" ? "psql.exe" : "psql",
    );
    const queryIsolatedAsPostgres = (
      sql: string,
      variables: Record<string, string> = {},
    ): string => {
      const args = [
        "-h",
        databaseUrl.hostname,
        "-p",
        databaseUrl.port,
        "-d",
        decodeURIComponent(databaseUrl.pathname.replace(/^\//, "")),
        "-U",
        "postgres",
        "-w",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-At",
        "-F",
        "|",
      ];
      for (const [key, value] of Object.entries(variables)) {
        args.push("-v", `${key}=${value}`);
      }
      args.push("-f", "-");
      try {
        return execFileSync(psqlPath, args, {
          encoding: "utf8",
          input: sql,
          stdio: ["pipe", "pipe", "pipe"],
        }).trim();
      } catch {
        throw new Error(
          "DEMO_MOCK isolated PostgreSQL verification query failed",
        );
      }
    };

    const adminUser = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: adminUsername },
      select: { id: true },
    });
    const salesAUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_sales_${suffix}`,
      },
      select: { id: true },
    });
    const reviewerUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_reviewer_${suffix}`,
      },
      select: { id: true, name: true },
    });

    const salesBUsername = `quote_confirm_reg_sales_b_${suffix}`;
    const salesBUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 接手销售乙",
      password: salesPassword,
      username: salesBUsername,
    });
    await qualifySales(adminContext.request, salesBUserId);

    const unqualifiedUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 无销售资格目标",
      password: salesPassword,
      username: `quote_confirm_reg_unqualified_${suffix}`,
    });

    const salesCUsername = `quote_confirm_reg_sales_c_${suffix}`;
    const salesCUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 并发改派销售丙",
      password: salesPassword,
      username: salesCUsername,
    });
    await qualifySales(adminContext.request, salesCUserId);
    const salesCContext = await createContext();
    await signIn(salesCContext, salesCUsername, salesPassword);

    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publication = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publication.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publication.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    const initialItems = initialDraft.pendingMaterials;
    expect(initialItems).toHaveLength(3);
    expect(initialDraft.createdById).toBe(salesAUser.id);

    const beforeBinding = await readBindingSnapshot(
      ownerPrisma,
      base.fixture.projectId,
      base.fixture.handoffId,
    );
    const beforeHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: base.fixture.handoffId },
      });
    const beforeRequirement =
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: base.fixture.requirementId },
      });
    const beforeSelectionRun =
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: base.fixture.selectionRunId },
      });
    const beforeDraft = await ownerPrisma.quotationDraft.findFirstOrThrow({
      where: {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
      },
    });
    const beforeVersion =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: v1.versionId },
      });
    const beforePublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: publication.publicationId },
      });
    const beforeConfirmation =
      await ownerPrisma.quotationDraftPublicationConfirmation.findUniqueOrThrow(
        {
          where: { id: confirmation.confirmationId },
        },
      );
    const beforePreparation =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
        },
      );
    expect(beforeHandoff.assignedToId).toBe(salesAUser.id);
    expect(beforeHandoff.status).not.toBe("CLOSED");

    const quotePageUrl =
      `/admin/sales/${base.fixture.handoffId}/quote` +
      `?projectId=${base.fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}` +
      `#contract-preparation`;
    const itemPath = (itemId: string) =>
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    const reviewSubmitPath =
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/review-submissions`;

    const oldSalesAPage = await base.salesContext.newPage();
    oldSalesAPage.setDefaultTimeout(30_000);
    oldSalesAPage.setDefaultNavigationTimeout(30_000);
    await oldSalesAPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    const firstItem = initialItems[0];
    if (!firstItem) {
      throw new Error("expected at least one contract preparation item");
    }
    const oldItem = oldSalesAPage.locator(
      `[data-contract-preparation-item][data-item-id="${firstItem.id}"]`,
    );
    await expect(oldItem).toBeVisible();
    await expect(
      oldItem.locator(
        `[data-contract-preparation-item-form="${firstItem.id}"]`,
      ),
    ).toBeVisible();

    const reassignPath =
      `/api/admin/sales/${base.fixture.handoffId}/reassignments`;
    await adminPage.goto("/admin/sales", { waitUntil: "networkidle" });
    let adminCard = adminPage.locator(
      `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
    );
    await expect(adminCard).toBeVisible();
    expect(
      await adminCard.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    await expect(
      adminCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      salesAUser.id,
    );
    await adminCard.screenshot({
      path: path.join(
        screenshotRoot,
        "01-admin-reassignment-before-390.png",
      ),
    });
    let adminForm = adminCard.locator(
      `[data-sales-reassignment-form="${base.fixture.handoffId}"]`,
    );
    await adminForm
      .locator('select[name="salesUserId"]')
      .selectOption(salesBUserId);
    await adminForm
      .locator('textarea[name="reason"]')
      .fill(reassignmentReason);
    const reassignRequestPromise = adminPage.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === reassignPath,
    );
    const reassignResponsePromise = adminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reassignPath,
    );
    await adminForm
      .locator(
        `[data-sales-reassignment-submit="${base.fixture.handoffId}"]`,
      )
      .click();
    const reassignRequest = await reassignRequestPromise;
    const reassignResponse = await reassignResponsePromise;
    expect(
      reassignResponse.status(),
      await reassignResponse.text(),
    ).toBe(201);
    const reassignment = (await reassignResponse.json()) as {
      outcome: string;
      projectId: string;
      handoffId: string;
      previousAssigneeId: string;
      assignedUserId: string;
      reason: string;
      createdAt: string;
      replayed: boolean;
    };
    expect(reassignment).toMatchObject({
      outcome: "OK",
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      previousAssigneeId: salesAUser.id,
      assignedUserId: salesBUserId,
      reason: reassignmentReason,
      replayed: false,
    });
    const reassignRequestId =
      reassignRequest.headers()["x-request-id"] ?? "";
    const reassignBody =
      reassignRequest.postDataJSON() as Record<string, unknown>;
    expect(reassignRequestId.length).toBeGreaterThanOrEqual(16);

    adminCard = adminPage.locator(
      `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
    );
    await expect(
      adminCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      salesBUserId,
    );
    expect(
      await adminCard.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
    await adminCard.screenshot({
      path: path.join(
        screenshotRoot,
        "02-admin-reassigned-to-b-390.png",
      ),
    });

    const loadReassignmentAudits = () => {
      const output = queryIsolatedAsPostgres(
        `
        SELECT coalesce(
          jsonb_agg(
            jsonb_build_object(
              'id', id,
              'actor_user_id', actor_user_id,
              'operation', operation,
              'object_type', object_type,
              'object_id', object_id,
              'reason', reason,
              'old_value', old_value,
              'new_value', new_value,
              'created_at', created_at
            )
            ORDER BY created_at ASC, id ASC
          ),
          '[]'::jsonb
        )::text
        FROM sales_security.r2_audit_event
        WHERE project_id = :'projectId'
          AND operation = 'SALES_HANDOFF_REASSIGN'
        `,
        { projectId: base.fixture.projectId },
      );
      return JSON.parse(output) as Array<{
        id: string;
        actor_user_id: string;
        operation: string;
        object_type: string;
        object_id: string;
        reason: string | null;
        old_value: unknown;
        new_value: unknown;
        created_at: string;
      }>;
    };

    let reassignmentAudits = await loadReassignmentAudits();
    expect(reassignmentAudits).toHaveLength(1);
    const firstAudit = reassignmentAudits[0];
    if (!firstAudit) {
      throw new Error("expected reassignment audit record");
    }
    expect(firstAudit.actor_user_id).toBe(adminUser.id);
    expect(firstAudit.object_type).toBe("SalesHandoff");
    expect(firstAudit.object_id).toBe(base.fixture.handoffId);
    expect(firstAudit.reason).toBe(reassignmentReason);
    expect(jsonRecord(firstAudit.old_value).assignedToId).toBe(
      salesAUser.id,
    );
    expect(jsonRecord(firstAudit.new_value)).toMatchObject({
      assignedToId: salesBUserId,
      previousAssigneeId: salesAUser.id,
      reason: reassignmentReason,
      requirementId: base.fixture.requirementId,
      selectionRunId: base.fixture.selectionRunId,
    });

    const replayResponse = await adminContext.request.post(reassignPath, {
      headers: { "X-Request-Id": reassignRequestId },
      data: reassignBody,
    });
    expect(
      replayResponse.status(),
      await replayResponse.text(),
    ).toBe(200);
    const replay = (await replayResponse.json()) as {
      assignedUserId: string;
      previousAssigneeId: string;
      createdAt: string;
      replayed: boolean;
    };
    expect(replay).toMatchObject({
      previousAssigneeId: salesAUser.id,
      assignedUserId: salesBUserId,
      replayed: true,
    });
    expect(new Date(replay.createdAt).toISOString()).toBe(
      new Date(reassignment.createdAt).toISOString(),
    );
    reassignmentAudits = await loadReassignmentAudits();
    expect(reassignmentAudits).toHaveLength(1);

    let directUpdateAllowed = false;
    try {
      await ownerPrisma.$executeRawUnsafe(
        'UPDATE public."sales_handoff" SET "assignedToId" = $1 WHERE id = $2',
        salesCUserId,
        base.fixture.handoffId,
      );
      directUpdateAllowed = true;
    } catch (error) {
      expect(String(error)).toMatch(/assignee is immutable/i);
    }
    expect(directUpdateAllowed).toBe(false);
    expect(
      (
        await ownerPrisma.salesHandoff.findUniqueOrThrow({
          where: { id: base.fixture.handoffId },
          select: { assignedToId: true },
        })
      ).assignedToId,
    ).toBe(salesBUserId);

    const oldItemForm = oldItem.locator(
      `[data-contract-preparation-item-form="${firstItem.id}"]`,
    );
    await oldItemForm
      .locator('textarea[name="internalNote"]')
      .fill("DEMO_MOCK 原负责人旧标签页尝试更新");
    const oldAttemptResponsePromise = oldSalesAPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(firstItem.id),
    );
    await oldItemForm
      .locator('[data-contract-preparation-item-action="VERIFY"]')
      .click();
    const oldAttemptResponse = await oldAttemptResponsePromise;
    expect(
      oldAttemptResponse.status(),
      await oldAttemptResponse.text(),
    ).toBe(403);
    await expect(oldItemForm).toContainText("没有销售命令权限");
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { preparationId: preparation.preparationId },
      }),
    ).toBe(0);

    const salesBContext = await createContext();
    await signIn(salesBContext, salesBUsername, salesPassword);
    const salesBPage = await salesBContext.newPage();
    salesBPage.setDefaultTimeout(30_000);
    salesBPage.setDefaultNavigationTimeout(30_000);
    await salesBPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const salesBHandoffCard = salesBPage.locator(
      `[id="sales-handoff-${base.fixture.handoffId}"]`,
    );
    await expect(salesBHandoffCard).toBeVisible();
    await expect(salesBHandoffCard).toContainText(projectName);
    await salesBPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    await expect(
      salesBPage.locator("#contract-preparation"),
    ).toBeVisible();

    for (const [index, item] of initialItems.entries()) {
      const itemLocator = salesBPage.locator(
        `[data-contract-preparation-item][data-item-id="${item.id}"]`,
      );
      await expect(itemLocator).toHaveAttribute(
        "data-item-status",
        "PENDING",
      );
      const itemForm = itemLocator.locator(
        `[data-contract-preparation-item-form="${item.id}"]`,
      );
      await itemForm
        .locator('textarea[name="internalNote"]')
        .fill(`DEMO_MOCK 乙接手后核对说明 ${index + 1}`);
      const itemResponsePromise = salesBPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === itemPath(item.id),
      );
      await itemForm
        .locator('[data-contract-preparation-item-action="VERIFY"]')
        .click();
      const itemResponse = await itemResponsePromise;
      expect(
        itemResponse.status(),
        await itemResponse.text(),
      ).toBe(201);
      await expect(itemResponse.json()).resolves.toMatchObject({
        status: "VERIFIED",
        replayed: false,
      });
      await expect(
        salesBPage.locator(
          `[data-contract-preparation-item][data-item-id="${item.id}"]`,
        ),
      ).toHaveAttribute("data-item-status", "VERIFIED");
    }
    await expect(
      salesBPage.locator("[data-contract-preparation-complete]"),
    ).toBeVisible();

    const reviewSectionB = salesBPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(reviewSectionB).toHaveAttribute(
      "data-review-state",
      "NONE",
    );
    const reviewSubmitResponsePromise = salesBPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reviewSubmitPath,
    );
    await reviewSectionB
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const reviewSubmitResponse = await reviewSubmitResponsePromise;
    expect(
      reviewSubmitResponse.status(),
      await reviewSubmitResponse.text(),
    ).toBe(201);
    const submission = (await reviewSubmitResponse.json()) as {
      submissionId: string;
      replayed: boolean;
    };
    expect(submission.replayed).toBe(false);
    await expect(reviewSectionB).toHaveAttribute(
      "data-review-state",
      "PENDING",
    );
    await reviewSectionB.screenshot({
      path: path.join(
        screenshotRoot,
        "03-sales-b-review-submitted-390.png",
      ),
    });
    const storedSubmission =
      await ownerPrisma.quotationContractPreparationReviewSubmission.findUniqueOrThrow(
        {
          where: { id: submission.submissionId },
        },
      );
    expect(storedSubmission.submittedById).toBe(salesBUserId);
    expect(storedSubmission.preparationId).toBe(
      preparation.preparationId,
    );
    expect(storedSubmission.handoffId).toBe(base.fixture.handoffId);
    expect(storedSubmission.publicationId).toBe(
      publication.publicationId,
    );

    const assignAReviewer = await adminContext.request.post(
      `/api/admin/projects/${base.fixture.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: salesAUser.id,
        },
      },
    );
    expect(
      [200, 201],
      await assignAReviewer.text(),
    ).toContain(assignAReviewer.status());

    const salesAReviewerPage = await base.salesContext.newPage();
    salesAReviewerPage.setDefaultTimeout(30_000);
    salesAReviewerPage.setDefaultNavigationTimeout(30_000);
    await salesAReviewerPage.goto(
      "/admin/contract-preparation-reviews",
      { waitUntil: "networkidle" },
    );
    const selfReviewCard = salesAReviewerPage.locator(
      `[data-contract-preparation-review-card="${submission.submissionId}"]`,
    );
    await expect(selfReviewCard).toBeVisible();
    await expect(selfReviewCard).toHaveAttribute(
      "data-review-card-self",
      "true",
    );
    await expect(selfReviewCard).toContainText(
      "本人创建或提交，不可复核",
    );

    const reviewDetailPath =
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        submission.submissionId,
      )}?projectId=${encodeURIComponent(base.fixture.projectId)}`;
    await salesAReviewerPage.goto(reviewDetailPath, {
      waitUntil: "networkidle",
    });
    const selfReviewDetail = salesAReviewerPage.locator(
      "[data-contract-preparation-review-detail]",
    );
    await expect(selfReviewDetail).toHaveAttribute(
      "data-review-self",
      "true",
    );
    await expect(
      selfReviewDetail.locator(
        "[data-contract-preparation-review-decision-form]",
      ),
    ).toHaveCount(0);
    await expect(
      selfReviewDetail.locator(
        "[data-contract-preparation-review-approve]",
      ),
    ).toHaveCount(0);
    await expect(
      selfReviewDetail.locator(
        "[data-contract-preparation-review-return]",
      ),
    ).toHaveCount(0);
    await selfReviewDetail.screenshot({
      path: path.join(
        screenshotRoot,
        "04-sales-a-self-review-readonly-390.png",
      ),
    });

    const decisionPath =
      `/api/admin/contract-preparation-reviews/${submission.submissionId}`;
    for (const decision of ["APPROVED", "RETURNED"] as const) {
      const attempt = await base.salesContext.request.post(decisionPath, {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          submissionId: submission.submissionId,
          decision,
          ...(decision === "RETURNED"
            ? { reason: "DEMO_MOCK 自审尝试不应写入" }
            : {}),
        },
      });
      expect(attempt.status(), await attempt.text()).toBe(403);
      await expect(attempt.json()).resolves.toMatchObject({
        error: {
          code: "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN",
        },
      });
    }
    expect(
      await ownerPrisma.quotationContractPreparationReviewDecision.count({
        where: { submissionId: submission.submissionId },
      }),
    ).toBe(0);

    const independentReviewerPage =
      await base.reviewerContext.newPage();
    independentReviewerPage.setDefaultTimeout(30_000);
    independentReviewerPage.setDefaultNavigationTimeout(30_000);
    await independentReviewerPage.goto(
      "/admin/contract-preparation-reviews",
      { waitUntil: "networkidle" },
    );
    const independentReviewerCard = independentReviewerPage.locator(
      `[data-contract-preparation-review-card="${submission.submissionId}"]`,
    );
    await expect(independentReviewerCard).toBeVisible();
    await expect(independentReviewerCard).toHaveAttribute(
      "data-review-card-self",
      "false",
    );
    await independentReviewerPage.goto(reviewDetailPath, {
      waitUntil: "networkidle",
    });
    const independentReviewerDetail = independentReviewerPage.locator(
      "[data-contract-preparation-review-detail]",
    );
    await expect(independentReviewerDetail).toHaveAttribute(
      "data-review-self",
      "false",
    );
    const approveResponsePromise = independentReviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === decisionPath,
    );
    await independentReviewerPage
      .locator("[data-contract-preparation-review-approve]")
      .click();
    const approveResponse = await approveResponsePromise;
    expect(
      approveResponse.status(),
      await approveResponse.text(),
    ).toBe(201);
    const approval = (await approveResponse.json()) as {
      decisionId: string;
      decision: string;
    };
    expect(approval.decision).toBe("APPROVED");
    const decisionRow =
      await ownerPrisma.quotationContractPreparationReviewDecision.findUniqueOrThrow(
        {
          where: { submissionId: submission.submissionId },
        },
      );
    expect(decisionRow.id).toBe(approval.decisionId);
    expect(decisionRow.reviewerUserId).toBe(reviewerUser.id);
    expect(decisionRow.reviewerUserId).not.toBe(salesAUser.id);
    expect(decisionRow.reviewerUserId).not.toBe(salesBUserId);

    const afterBinding = await readBindingSnapshot(
      ownerPrisma,
      base.fixture.projectId,
      base.fixture.handoffId,
    );
    expectBindingPreserved(
      beforeBinding,
      afterBinding,
      beforeBinding.followUpNoteCount,
    );
    const afterHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: base.fixture.handoffId },
      });
    expect(afterHandoff.id).toBe(beforeHandoff.id);
    expect(afterHandoff.assignedToId).toBe(salesBUserId);
    expect(afterHandoff.boundRequirementId).toBe(
      beforeHandoff.boundRequirementId,
    );
    expect(afterHandoff.boundSelectionRunId).toBe(
      beforeHandoff.boundSelectionRunId,
    );
    expect(afterHandoff.requirementProjectId).toBe(
      beforeHandoff.requirementProjectId,
    );
    expect(afterHandoff.selectionRunProjectId).toBe(
      beforeHandoff.selectionRunProjectId,
    );
    expect(afterHandoff.selectionRunRequirementId).toBe(
      beforeHandoff.selectionRunRequirementId,
    );
    expect(afterHandoff.createdAt.toISOString()).toBe(
      beforeHandoff.createdAt.toISOString(),
    );

    const afterRequirement =
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: base.fixture.requirementId },
      });
    expect(afterRequirement.id).toBe(beforeRequirement.id);
    expect(afterRequirement.createdAt.toISOString()).toBe(
      beforeRequirement.createdAt.toISOString(),
    );
    expect(afterRequirement.version).toBe(beforeRequirement.version);
    expect(afterRequirement.status).toBe(beforeRequirement.status);

    const afterSelectionRun =
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: base.fixture.selectionRunId },
      });
    expect(afterSelectionRun.id).toBe(beforeSelectionRun.id);
    expect(afterSelectionRun.createdAt.toISOString()).toBe(
      beforeSelectionRun.createdAt.toISOString(),
    );

    const afterDraft = await ownerPrisma.quotationDraft.findUniqueOrThrow({
      where: { id: beforeDraft.id },
    });
    expect(afterDraft.createdAt.toISOString()).toBe(
      beforeDraft.createdAt.toISOString(),
    );
    expect(afterDraft.handoffId).toBe(base.fixture.handoffId);
    expect(afterDraft.requirementId).toBe(base.fixture.requirementId);
    expect(afterDraft.selectionRunId).toBe(base.fixture.selectionRunId);

    const afterVersion =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: v1.versionId },
      });
    expect(afterVersion.createdAt.toISOString()).toBe(
      beforeVersion.createdAt.toISOString(),
    );
    expect(afterVersion.submittedAt?.toISOString()).toBe(
      beforeVersion.submittedAt?.toISOString(),
    );
    expect(afterVersion.status).toBe(beforeVersion.status);
    expect(afterVersion.totalAmountMinor).toBe(
      beforeVersion.totalAmountMinor,
    );

    const afterPublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: publication.publicationId },
      });
    expect(afterPublication.publishedAt.toISOString()).toBe(
      beforePublication.publishedAt.toISOString(),
    );
    expect(afterPublication.handoffId).toBe(base.fixture.handoffId);
    expect(afterPublication.versionId).toBe(v1.versionId);

    const afterConfirmation =
      await ownerPrisma.quotationDraftPublicationConfirmation.findUniqueOrThrow(
        {
          where: { id: confirmation.confirmationId },
        },
      );
    expect(afterConfirmation.createdAt.toISOString()).toBe(
      beforeConfirmation.createdAt.toISOString(),
    );
    expect(afterConfirmation.handoffId).toBe(base.fixture.handoffId);
    expect(afterConfirmation.publicationId).toBe(
      publication.publicationId,
    );

    const afterPreparation =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
        },
      );
    expect(afterPreparation.createdAt.toISOString()).toBe(
      beforePreparation.createdAt.toISOString(),
    );
    expect(afterPreparation.createdById).toBe(salesAUser.id);
    expect(afterPreparation.handoffId).toBe(base.fixture.handoffId);
    expect(afterPreparation.publicationId).toBe(
      publication.publicationId,
    );
    expect(afterPreparation.totalAmountMinor).toBe(
      beforePreparation.totalAmountMinor,
    );

    const invalidTarget = await adminContext.request.post(reassignPath, {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        expectedAssigneeId: salesBUserId,
        salesUserId: unqualifiedUserId,
        reason: "DEMO_MOCK 无资格目标应被拒绝",
      },
    });
    expect(
      invalidTarget.status(),
      await invalidTarget.text(),
    ).toBe(409);
    await expect(invalidTarget.json()).resolves.toMatchObject({
      error: { code: "SALES_ASSIGNMENT_TARGET_INVALID" },
    });

    const unauthorizedReassign = await base.salesContext.request.post(
      reassignPath,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          expectedAssigneeId: salesBUserId,
          salesUserId: salesCUserId,
          reason: "DEMO_MOCK 非管理员不得改派",
        },
      },
    );
    expect(
      unauthorizedReassign.status(),
      await unauthorizedReassign.text(),
    ).toBe(403);
    await expect(unauthorizedReassign.json()).resolves.toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    expect(
      await loadReassignmentAudits(),
    ).toHaveLength(1);

    const concurrentPageA = await adminContext.newPage();
    const concurrentPageB = await adminContext.newPage();
    for (const page of [concurrentPageA, concurrentPageB]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
      await page.goto("/admin/sales", { waitUntil: "networkidle" });
      const card = page.locator(
        `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
      );
      await expect(card).toBeVisible();
      await expect(
        card.locator("[data-sales-reassignment-current-owner]"),
      ).toHaveAttribute(
        "data-sales-reassignment-current-owner",
        salesBUserId,
      );
    }
    const concurrentFormA = concurrentPageA
      .locator(
        `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
      )
      .locator(
        `[data-sales-reassignment-form="${base.fixture.handoffId}"]`,
      );
    const concurrentFormB = concurrentPageB
      .locator(
        `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
      )
      .locator(
        `[data-sales-reassignment-form="${base.fixture.handoffId}"]`,
      );
    await concurrentFormA
      .locator('select[name="salesUserId"]')
      .selectOption(salesCUserId);
    await concurrentFormA
      .locator('textarea[name="reason"]')
      .fill(concurrentReasonA);
    await concurrentFormB
      .locator('select[name="salesUserId"]')
      .selectOption(salesAUser.id);
    await concurrentFormB
      .locator('textarea[name="reason"]')
      .fill(concurrentReasonB);
    const concurrentResponseAPromise =
      concurrentPageA.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === reassignPath,
      );
    const concurrentResponseBPromise =
      concurrentPageB.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === reassignPath,
      );
    await Promise.all([
      concurrentFormA
        .locator(
          `[data-sales-reassignment-submit="${base.fixture.handoffId}"]`,
        )
        .click(),
      concurrentFormB
        .locator(
          `[data-sales-reassignment-submit="${base.fixture.handoffId}"]`,
        )
        .click(),
    ]);
    const [concurrentResponseA, concurrentResponseB] = await Promise.all([
      concurrentResponseAPromise,
      concurrentResponseBPromise,
    ]);
    const concurrentStatuses = [
      concurrentResponseA.status(),
      concurrentResponseB.status(),
    ].sort((left, right) => left - right);
    expect(concurrentStatuses).toEqual([201, 409]);
    const conflictResponse =
      concurrentResponseA.status() === 409
        ? concurrentResponseA
        : concurrentResponseB;
    const conflictPage =
      concurrentResponseA.status() === 409
        ? concurrentPageA
        : concurrentPageB;
    await expect(conflictResponse.json()).resolves.toMatchObject({
      error: {
        code: "SALES_HANDOFF_REASSIGN_CONFLICT",
      },
    });
    await expect(
      conflictPage.locator(
        `[data-sales-reassignment-refresh="${base.fixture.handoffId}"]`,
      ),
    ).toBeVisible();
    await conflictPage
      .locator(
        `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
      )
      .screenshot({
        path: path.join(
          screenshotRoot,
          "05-admin-concurrent-conflict-refresh-390.png",
        ),
      });
    const winningResponse =
      concurrentResponseA.status() === 201
        ? concurrentResponseA
        : concurrentResponseB;
    const winningReassignment = (await winningResponse.json()) as {
      assignedUserId: string;
    };
    const winningOwnerId = winningReassignment.assignedUserId;
    expect([salesAUser.id, salesCUserId]).toContain(winningOwnerId);
    const afterConcurrentHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: base.fixture.handoffId },
      });
    expect(afterConcurrentHandoff.assignedToId).toBe(winningOwnerId);
    reassignmentAudits = await loadReassignmentAudits();
    expect(reassignmentAudits).toHaveLength(2);
    const secondAudit = reassignmentAudits[1];
    if (!secondAudit) {
      throw new Error("expected second reassignment audit record");
    }
    expect(jsonRecord(secondAudit.old_value).assignedToId).toBe(
      salesBUserId,
    );
    expect(jsonRecord(secondAudit.new_value).assignedToId).toBe(
      winningOwnerId,
    );

    const closingAdminPage = await adminContext.newPage();
    closingAdminPage.setDefaultTimeout(30_000);
    closingAdminPage.setDefaultNavigationTimeout(30_000);
    await closingAdminPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const closingCard = closingAdminPage.locator(
      `[data-sales-reassignment-card="${base.fixture.handoffId}"]`,
    );
    await expect(closingCard).toBeVisible();
    await expect(
      closingCard.locator("[data-sales-reassignment-current-owner]"),
    ).toHaveAttribute(
      "data-sales-reassignment-current-owner",
      winningOwnerId,
    );
    const currentOwnerContext =
      winningOwnerId === salesAUser.id
        ? base.salesContext
        : salesCContext;
    const closeResponse = await currentOwnerContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/notes`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 验收关闭交接",
          note: "DEMO_MOCK 销售负责人改派验收完成后关闭交接。",
        },
      },
    );
    expect(
      closeResponse.status(),
      await closeResponse.text(),
    ).toBe(201);
    await expect(closeResponse.json()).resolves.toMatchObject({
      statusAfter: "CLOSED",
    });
    const closingForm = closingCard.locator(
      `[data-sales-reassignment-form="${base.fixture.handoffId}"]`,
    );
    await closingForm
      .locator('select[name="salesUserId"]')
      .selectOption(
        winningOwnerId === salesAUser.id
          ? salesCUserId
          : salesAUser.id,
      );
    await closingForm
      .locator('textarea[name="reason"]')
      .fill("DEMO_MOCK 已关闭交接不得再改派");
    const closedResponsePromise = closingAdminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reassignPath,
    );
    await closingForm
      .locator(
        `[data-sales-reassignment-submit="${base.fixture.handoffId}"]`,
      )
      .click();
    const closedResponse = await closedResponsePromise;
    expect(
      closedResponse.status(),
      await closedResponse.text(),
    ).toBe(409);
    await expect(closedResponse.json()).resolves.toMatchObject({
      error: { code: "SALES_HANDOFF_CLOSED" },
    });
    await expect(
      closingAdminPage.locator(
        `[data-sales-reassignment-refresh="${base.fixture.handoffId}"]`,
      ),
    ).toBeVisible();
    const closedHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: base.fixture.handoffId },
      });
    expect(closedHandoff.status).toBe("CLOSED");
    expect(closedHandoff.assignedToId).toBe(winningOwnerId);
    expect(await loadReassignmentAudits()).toHaveLength(2);

    const triggerRows = JSON.parse(
      queryIsolatedAsPostgres(`
        SELECT coalesce(
          jsonb_agg(
            jsonb_build_object(
              'tgname', tgname,
              'tgenabled', tgenabled::text
            )
            ORDER BY tgname
          ),
          '[]'::jsonb
        )::text
        FROM pg_trigger
        WHERE tgrelid = 'public."sales_handoff"'::regclass
          AND tgname IN (
            'sales_handoff_context_guard',
            'sales_handoff_truncate_guard'
          )
          AND NOT tgisinternal
      `),
    ) as Array<{ tgname: string; tgenabled: string }>;
    expect(triggerRows).toHaveLength(2);
    expect(triggerRows.every((row) => row.tgenabled !== "D")).toBe(true);

    const customerPage = await base.customerContext.newPage();
    customerPage.setDefaultTimeout(30_000);
    customerPage.setDefaultNavigationTimeout(30_000);
    await customerPage.goto(
      `/projects/${base.fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const publishedQuote = customerPage.locator("#published-quote");
    await expect(publishedQuote).toBeVisible();
    await expect(publishedQuote).toContainText("¥510,000.00");
    const customerBody = await customerPage.locator("body").innerText();
    expect(customerBody).not.toContain(reassignmentReason);
    expect(customerBody).not.toContain(concurrentReasonA);
    expect(customerBody).not.toContain(concurrentReasonB);
    expect(customerBody).not.toContain("改派原因");
    expect(customerBody).not.toContain("乙接手后核对说明");
    await publishedQuote.screenshot({
      path: path.join(
        screenshotRoot,
        "06-customer-published-quote-after-reassignment-390.png",
      ),
    });

    console.log(
      JSON.stringify({
        event: "SALES_HANDOFF_REASSIGNMENT_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        requirementId: base.fixture.requirementId,
        selectionRunId: base.fixture.selectionRunId,
        publicationId: publication.publicationId,
        preparationId: preparation.preparationId,
        submissionId: submission.submissionId,
        decisionId: approval.decisionId,
        reassignmentAuditCount: 2,
        oldOwnerWriteStatus: 403,
        unauthorizedReassignStatus: 403,
        unqualifiedTargetStatus: 409,
        concurrentStatuses,
        closedHandoffStatus: 409,
        triggerEnabled: true,
        independentReviewer: reviewerUser.name,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("contract preparation checklist follow-up persists, completes, and becomes read-only after version change at 390px", async ({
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
      "test-results/contract-preparation-checklist-followup-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = `${Date.now().toString(36).toLowerCase()}f`;
  const projectName =
    `DEMO_MOCK 合同准备清单跟进 ${suffix.toUpperCase()}`;
  const scopeA = `DEMO_MOCK 合同准备清单 A 范围 ${suffix}`;
  const scopeB = `DEMO_MOCK 合同准备清单 B 范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const otherSalesUsername = `quote_cp_followup_other_${suffix}`;
    await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 非负责销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const otherSalesContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(otherSalesContext);
    await signIn(otherSalesContext, otherSalesUsername, salesPassword);

    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeA,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
      confirmationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            lines: { orderBy: { sortOrder: "asc" } },
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    expect(initialDraft.pendingMaterials).toHaveLength(3);
    const [item1, item2, item3] = initialDraft.pendingMaterials;
    if (!item1 || !item2 || !item3) {
      throw new Error("expected three contract preparation checklist items");
    }
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { preparationId: preparation.preparationId },
      }),
    ).toBe(0);

    const itemPath = (itemId: string) =>
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    const latestFollowupIdFor = async (itemId: string) => {
      const latest =
        await ownerPrisma.quotationContractPreparationItemFollowup.findFirst({
          where: {
            preparationId: preparation.preparationId,
            itemId,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true },
        });
      return latest?.id ?? null;
    };
    const itemBody = (
      itemId: string,
      status: "PENDING" | "VERIFIED",
      expectedLatestFollowupId: string | null,
      note?: string,
    ) => ({
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      preparationId: preparation.preparationId,
      itemId,
      status,
      expectedLatestFollowupId,
      ...(note ? { internalNote: note } : {}),
    });
    const deniedAttempt = await otherSalesContext.request.post(
      itemPath(item1.id),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: itemBody(item1.id, "VERIFIED", null),
      },
    );
    expect(
      deniedAttempt.status(),
      await deniedAttempt.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { preparationId: preparation.preparationId },
      }),
    ).toBe(0);

    const quotePageUrl =
      `/admin/sales/${base.fixture.handoffId}/quote` +
      `?projectId=${base.fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}`;
    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    let panel = base.salesPage.locator("#contract-preparation");
    await expect(panel).toBeVisible();
    const progressText = panel.locator(
      "[data-contract-preparation-progress]",
    );
    await expect(progressText).toContainText("已核对 0 项 · 剩余 3 项");

    const item1Locator = panel.locator(
      `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
    );
    await expect(item1Locator).toHaveAttribute(
      "data-item-status",
      "PENDING",
    );
    await expect(
      item1Locator.locator('textarea[name="internalNote"]'),
    ).toHaveValue("");

    const firstNote = "DEMO_MOCK 已核对授权联系人，内部说明。";
    await item1Locator
      .locator('textarea[name="internalNote"]')
      .fill(firstNote);
    const firstActionPromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await item1Locator
      .getByRole("button", { name: "标记已核对" })
      .click();
    const firstActionResponse = await firstActionPromise;
    expect(
      firstActionResponse.status(),
      await firstActionResponse.text(),
    ).toBe(201);
    await expect(
      firstActionResponse.json(),
    ).resolves.toMatchObject({
      status: "VERIFIED",
      internalNote: firstNote,
      replayed: false,
    });
    await expect(item1Locator).toHaveAttribute(
      "data-item-status",
      "VERIFIED",
    );
    await expect(progressText).toContainText("已核对 1 项 · 剩余 2 项");
    await expect(
      item1Locator.locator("[data-contract-preparation-item-note]"),
    ).toContainText(firstNote);

    await base.salesPage.reload({ waitUntil: "networkidle" });
    panel = base.salesPage.locator("#contract-preparation");
    const reloadedItem1 = panel.locator(
      `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
    );
    await expect(reloadedItem1).toHaveAttribute(
      "data-item-status",
      "VERIFIED",
    );
    await expect(
      panel.locator("[data-contract-preparation-progress]"),
    ).toContainText("已核对 1 项 · 剩余 2 项");
    await expect(
      reloadedItem1.locator("[data-contract-preparation-item-note]"),
    ).toContainText(firstNote);
    const customerPageResponse = await base.customerContext.request.get(
      `/projects/${base.fixture.projectId}`,
    );
    expect(
      customerPageResponse.status(),
      await customerPageResponse.text(),
    ).toBe(200);
    expect(await customerPageResponse.text()).not.toContain(firstNote);

    const restoreNote = "DEMO_MOCK 恢复待补，仍需补充授权信息。";
    await expect(
      reloadedItem1.locator('textarea[name="internalNote"]'),
    ).toHaveValue(firstNote);
    await reloadedItem1
      .locator('textarea[name="internalNote"]')
      .fill(restoreNote);
    const restorePromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await reloadedItem1
      .getByRole("button", { name: "恢复待补" })
      .click();
    const restoreResponse = await restorePromise;
    expect(restoreResponse.status(), await restoreResponse.text()).toBe(
      201,
    );
    await expect(restoreResponse.json()).resolves.toMatchObject({
      status: "PENDING",
      internalNote: restoreNote,
      replayed: false,
    });
    await expect(
      panel
        .locator(
          `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
        ),
    ).toHaveAttribute("data-item-status", "PENDING");
    await expect(
      panel.locator("[data-contract-preparation-progress]"),
    ).toContainText("已核对 0 项 · 剩余 3 项");

    const finalNote = "DEMO_MOCK 已补齐并核对授权信息。";
    const finalItem1 = panel.locator(
      `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
    );
    await finalItem1
      .locator('textarea[name="internalNote"]')
      .fill(finalNote);
    const finalItem1Promise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await finalItem1
      .getByRole("button", { name: "标记已核对" })
      .click();
    const finalItem1Response = await finalItem1Promise;
    expect(
      finalItem1Response.status(),
      await finalItem1Response.text(),
    ).toBe(201);
    await expect(
      panel
        .locator(
          `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
        ),
    ).toHaveAttribute("data-item-status", "VERIFIED");

    const item2Locator = panel.locator(
      `[data-contract-preparation-item][data-item-id="${item2.id}"]`,
    );
    await expect(item2Locator).toHaveAttribute(
      "data-item-status",
      "PENDING",
    );
    const item2ActionPromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item2.id),
    );
    await item2Locator
      .getByRole("button", { name: "标记已核对" })
      .click();
    const item2ActionResponse = await item2ActionPromise;
    expect(
      item2ActionResponse.status(),
      await item2ActionResponse.text(),
    ).toBe(201);
    const item2Followup = (await item2ActionResponse.json()) as {
      followupId: string;
      status: string;
      replayed: boolean;
    };
    expect(item2Followup).toMatchObject({
      status: "VERIFIED",
      replayed: false,
    });
    const item2RequestId =
      item2ActionResponse.request().headers()["x-request-id"] ?? "";
    const item2RequestBody =
      item2ActionResponse.request().postDataJSON() as Record<
        string,
        unknown
      >;
    expect(item2RequestId.length).toBeGreaterThanOrEqual(16);
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item2.id },
      }),
    ).toBe(1);

    const replayResponse = await base.salesContext.request.post(
      itemPath(item2.id),
      {
        headers: { "X-Request-Id": item2RequestId },
        data: item2RequestBody,
      },
    );
    expect(replayResponse.status(), await replayResponse.text()).toBe(200);
    await expect(replayResponse.json()).resolves.toMatchObject({
      followupId: item2Followup.followupId,
      status: "VERIFIED",
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item2.id },
      }),
    ).toBe(1);
    await expect(progressText).toContainText("已核对 2 项 · 剩余 1 项");

    const item3Locator = panel.locator(
      `[data-contract-preparation-item][data-item-id="${item3.id}"]`,
    );
    await expect(item3Locator).toHaveAttribute(
      "data-item-status",
      "PENDING",
    );
    const item3ActionPromise = base.salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item3.id),
    );
    await item3Locator
      .getByRole("button", { name: "标记已核对" })
      .click();
    const item3ActionResponse = await item3ActionPromise;
    expect(
      item3ActionResponse.status(),
      await item3ActionResponse.text(),
    ).toBe(201);
    await expect(progressText).toContainText(
      "已核对 3 项 · 剩余 0 项",
    );
    const completionCard = panel.locator(
      "[data-contract-preparation-complete]",
    );
    await expect(completionCard).toContainText("资料核对完成");
    await expect(completionCard).toContainText(
      "不自动签约或触发下一阶段",
    );
    await panel.screenshot({
      path: path.join(
        screenshotRoot,
        "06-contract-preparation-checklist-complete-390.png",
      ),
    });

    const draftAfterProgress =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            lines: { orderBy: { sortOrder: "asc" } },
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    expect({
      id: draftAfterProgress.id,
      confirmationId: draftAfterProgress.confirmationId,
      publicationId: draftAfterProgress.publicationId,
      versionId: draftAfterProgress.versionId,
      scope: draftAfterProgress.scope,
      currency: draftAfterProgress.currency,
      subtotalAmountMinor: draftAfterProgress.subtotalAmountMinor,
      taxAmountMinor: draftAfterProgress.taxAmountMinor,
      totalAmountMinor: draftAfterProgress.totalAmountMinor,
      selectedProductId: draftAfterProgress.selectedProductId,
      selectedBrand: draftAfterProgress.selectedBrand,
      selectedModelCode: draftAfterProgress.selectedModelCode,
      selectedConfigurationCode:
        draftAfterProgress.selectedConfigurationCode,
      lines: draftAfterProgress.lines.map((line) => ({
        category: line.category,
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: line.sortOrder,
      })),
      pendingMaterials: draftAfterProgress.pendingMaterials.map(
        (item) => ({
          id: item.id,
          label: item.label,
          sortOrder: item.sortOrder,
        }),
      ),
    }).toEqual({
      id: initialDraft.id,
      confirmationId: initialDraft.confirmationId,
      publicationId: initialDraft.publicationId,
      versionId: initialDraft.versionId,
      scope: initialDraft.scope,
      currency: initialDraft.currency,
      subtotalAmountMinor: initialDraft.subtotalAmountMinor,
      taxAmountMinor: initialDraft.taxAmountMinor,
      totalAmountMinor: initialDraft.totalAmountMinor,
      selectedProductId: initialDraft.selectedProductId,
      selectedBrand: initialDraft.selectedBrand,
      selectedModelCode: initialDraft.selectedModelCode,
      selectedConfigurationCode:
        initialDraft.selectedConfigurationCode,
      lines: initialDraft.lines.map((line) => ({
        category: line.category,
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: line.sortOrder,
      })),
      pendingMaterials: initialDraft.pendingMaterials.map((item) => ({
        id: item.id,
        label: item.label,
        sortOrder: item.sortOrder,
      })),
    });

    const adjustmentResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };
    const revisionResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      revisionResponse.status(),
      await revisionResponse.text(),
    ).toBe(201);
    const revision = (await revisionResponse.json()) as {
      version: number;
    };
    const v3 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeB,
      selectedProductId: base.productBId,
      equipmentAmountYuan: "430000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v3.version).toBeGreaterThan(revision.version);
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v3.versionId,
    });
    const publicationB = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v3.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    expect(publicationB.publicationId).not.toBe(
      publicationA.publicationId,
    );

    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await base.salesPage.reload({ waitUntil: "networkidle" });
    panel = base.salesPage.locator("#contract-preparation");
    await expect(
      panel.locator(
        `[data-sales-quote-confirmation][data-confirmation-id="${confirmation.confirmationId}"]`,
      ),
    ).toHaveAttribute("data-confirmation-context", "HISTORICAL");
    await expect(
      panel.locator("[data-contract-preparation-complete]"),
    ).toContainText("资料核对完成");
    for (const item of [item1, item2, item3]) {
      await expect(
        panel.locator(
          `[data-contract-preparation-item][data-item-id="${item.id}"]`,
        ),
      ).toHaveAttribute("data-item-status", "VERIFIED");
    }
    await expect(
      panel.locator(
        "[data-contract-preparation-item-action]",
      ),
    ).toHaveCount(0);
    await expect(
      panel.locator('textarea[name="internalNote"]'),
    ).toHaveCount(0);
    await expect(
      panel.locator("[data-contract-preparation-item-note]"),
    ).toContainText(finalNote);
    const item1CountBeforeStale =
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item1.id },
      });
    const staleAttempt = await base.salesContext.request.post(
      itemPath(item1.id),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: itemBody(
          item1.id,
          "PENDING",
          await latestFollowupIdFor(item1.id),
          "不应写入旧版本",
        ),
      },
    );
    expect(staleAttempt.status(), await staleAttempt.text()).toBe(409);
    await expect(staleAttempt.json()).resolves.toMatchObject({
      error: { code: "CONTRACT_PREPARATION_PROGRESS_STALE" },
    });
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item1.id },
      }),
    ).toBe(item1CountBeforeStale);
    await panel.screenshot({
      path: path.join(
        screenshotRoot,
        "07-contract-preparation-checklist-historical-readonly-390.png",
      ),
    });

    const closeResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/notes`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 已关闭交接",
          note: "DEMO_MOCK 关闭后合同准备清单保持只读。",
        },
      },
    );
    expect(
      closeResponse.status(),
      await closeResponse.text(),
    ).toBe(201);
    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await base.salesPage.reload({ waitUntil: "networkidle" });
    await expect(
      base.salesPage.locator("[data-closed-handoff-readonly]"),
    ).toBeVisible();
    panel = base.salesPage.locator("#contract-preparation");
    await expect(
      panel.locator("[data-contract-preparation-complete]"),
    ).toContainText("资料核对完成");
    await expect(
      panel.locator(
        "[data-contract-preparation-item-action]",
      ),
    ).toHaveCount(0);
    await expect(
      panel.locator("[data-contract-preparation-item-note]"),
    ).toContainText(finalNote);
    const item1CountBeforeClosed =
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item1.id },
      });
    const closedAttempt = await base.salesContext.request.post(
      itemPath(item1.id),
      {
        headers: { "X-Request-Id": randomUUID() },
        data: itemBody(
          item1.id,
          "PENDING",
          await latestFollowupIdFor(item1.id),
          "不应写入已关闭交接",
        ),
      },
    );
    expect(closedAttempt.status(), await closedAttempt.text()).toBe(409);
    await expect(closedAttempt.json()).resolves.toMatchObject({
      error: { code: "SALES_HANDOFF_CLOSED" },
    });
    expect(
      await ownerPrisma.quotationContractPreparationItemFollowup.count({
        where: { itemId: item1.id },
      }),
    ).toBe(item1CountBeforeClosed);

    console.log(
      JSON.stringify({
        event: "CONTRACT_PREPARATION_CHECKLIST_FOLLOWUP_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        confirmationId: confirmation.confirmationId,
        preparationId: preparation.preparationId,
        publicationA: publicationA.publicationId,
        publicationB: publicationB.publicationId,
        nonResponsibleStatus: deniedAttempt.status(),
        duplicateReplayStatus: replayResponse.status(),
        staleStatus: staleAttempt.status(),
        closedStatus: closedAttempt.status(),
        finalVerifiedCount: 3,
        finalPendingCount: 0,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("contract preparation checklist rejects stale two-tab submissions and allows refresh at 390px", async ({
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
      "test-results/contract-preparation-checklist-concurrency-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = `${Date.now().toString(36).toLowerCase()}t`;
  const projectName =
    `DEMO_MOCK 合同准备并发保护 ${suffix.toUpperCase()}`;
  const scope = `DEMO_MOCK 合同准备并发范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publication = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publication.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publication.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    const [item1, item2] = initialDraft.pendingMaterials;
    if (!item1 || !item2) {
      throw new Error("expected at least two contract preparation items");
    }

    const itemPath = (itemId: string) =>
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    const quotePageUrl =
      `/admin/sales/${base.fixture.handoffId}/quote` +
      `?projectId=${base.fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}`;

    const pageA = base.salesPage;
    const pageB = await base.salesContext.newPage();
    pageB.setDefaultTimeout(30_000);
    pageB.setDefaultNavigationTimeout(30_000);
    await Promise.all([
      pageA.goto(quotePageUrl, { waitUntil: "networkidle" }),
      pageB.goto(quotePageUrl, { waitUntil: "networkidle" }),
    ]);
    const panelA = pageA.locator("#contract-preparation");
    const panelB = pageB.locator("#contract-preparation");
    await expect(panelA).toBeVisible();
    await expect(panelB).toBeVisible();
    const item1A = panelA.locator(
      `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
    );
    const item1B = panelB.locator(
      `[data-contract-preparation-item][data-item-id="${item1.id}"]`,
    );
    await expect(item1A).toHaveAttribute("data-item-status", "PENDING");
    await expect(item1B).toHaveAttribute("data-item-status", "PENDING");
    await expect(
      item1A.locator('textarea[name="internalNote"]'),
    ).toHaveValue("");
    await expect(
      item1B.locator('textarea[name="internalNote"]'),
    ).toHaveValue("");

    const noteA = "DEMO_MOCK A 页已核对授权联系人。";
    await item1A
      .locator('textarea[name="internalNote"]')
      .fill(noteA);
    const requestAPromise = pageA.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === itemPath(item1.id),
    );
    const responseAPromise = pageA.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await item1A
      .getByRole("button", { name: "标记已核对" })
      .click();
    const requestA = await requestAPromise;
    const responseA = await responseAPromise;
    expect(responseA.status(), await responseA.text()).toBe(201);
    const followupA = (await responseA.json()) as {
      followupId: string;
      status: string;
      replayed: boolean;
    };
    expect(followupA).toMatchObject({
      status: "VERIFIED",
      replayed: false,
    });
    const requestABody = requestA.postDataJSON() as Record<
      string,
      unknown
    >;
    const requestAId = requestA.headers()["x-request-id"] ?? "";
    expect(requestABody.expectedLatestFollowupId).toBeNull();
    expect(requestAId.length).toBeGreaterThanOrEqual(16);
    await expect(item1A).toHaveAttribute(
      "data-item-status",
      "VERIFIED",
    );
    await expect(
      item1A.locator("[data-contract-preparation-item-note]"),
    ).toContainText(noteA);
    const rowsAfterA =
      await ownerPrisma.quotationContractPreparationItemFollowup.findMany(
        {
          where: {
            preparationId: preparation.preparationId,
            itemId: item1.id,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        },
      );
    expect(rowsAfterA).toHaveLength(1);
    expect(rowsAfterA[0]).toMatchObject({
      id: followupA.followupId,
      status: "VERIFIED",
      internalNote: noteA,
    });

    const staleNote = "DEMO_MOCK B 页过期提交不应覆盖。";
    await item1B
      .locator('textarea[name="internalNote"]')
      .fill(staleNote);
    const requestBPromise = pageB.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === itemPath(item1.id),
    );
    const responseBPromise = pageB.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await item1B
      .getByRole("button", { name: "标记已核对" })
      .click();
    const requestB = await requestBPromise;
    const responseB = await responseBPromise;
    expect(responseB.status(), await responseB.text()).toBe(409);
    await expect(responseB.json()).resolves.toMatchObject({
      error: { code: "CONTRACT_PREPARATION_ITEM_CONFLICT" },
    });
    const requestBBody = requestB.postDataJSON() as Record<
      string,
      unknown
    >;
    expect(requestBBody.expectedLatestFollowupId).toBeNull();
    await expect(item1B).toContainText(
      "该清单项已被其他操作更新，请刷新后重新核对。",
    );
    await expect(
      item1B.getByRole("button", { name: "刷新页面" }),
    ).toBeVisible();
    await expect(item1B).toHaveAttribute("data-item-status", "PENDING");
    await panelB.screenshot({
      path: path.join(
        screenshotRoot,
        "08-contract-preparation-checklist-conflict-390.png",
      ),
    });
    const rowsAfterConflict =
      await ownerPrisma.quotationContractPreparationItemFollowup.findMany(
        {
          where: {
            preparationId: preparation.preparationId,
            itemId: item1.id,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        },
      );
    expect(rowsAfterConflict).toHaveLength(1);
    expect(rowsAfterConflict[0]).toMatchObject({
      id: followupA.followupId,
      status: "VERIFIED",
      internalNote: noteA,
    });

    await item1B.getByRole("button", { name: "刷新页面" }).click();
    await expect(item1B).toHaveAttribute("data-item-status", "VERIFIED");
    await expect(
      item1B.locator('textarea[name="internalNote"]'),
    ).toHaveValue(noteA);
    const refreshedNote = "DEMO_MOCK B 页刷新后恢复待补。";
    await item1B
      .locator('textarea[name="internalNote"]')
      .fill(refreshedNote);
    const responseB2Promise = pageB.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === itemPath(item1.id),
    );
    await item1B.getByRole("button", { name: "恢复待补" }).click();
    const responseB2 = await responseB2Promise;
    expect(responseB2.status(), await responseB2.text()).toBe(201);
    const followupB = (await responseB2.json()) as {
      followupId: string;
      status: string;
      replayed: boolean;
    };
    expect(followupB).toMatchObject({
      status: "PENDING",
      replayed: false,
    });
    expect(followupB.followupId).not.toBe(followupA.followupId);
    await expect(
      item1B.locator("[data-contract-preparation-item-note]"),
    ).toContainText(refreshedNote);

    const replayResponse = await base.salesContext.request.post(
      itemPath(item1.id),
      {
        headers: { "X-Request-Id": requestAId },
        data: requestABody,
      },
    );
    expect(replayResponse.status(), await replayResponse.text()).toBe(200);
    await expect(replayResponse.json()).resolves.toMatchObject({
      followupId: followupA.followupId,
      status: "VERIFIED",
      replayed: true,
    });
    const rowsAfterReplay =
      await ownerPrisma.quotationContractPreparationItemFollowup.findMany(
        {
          where: {
            preparationId: preparation.preparationId,
            itemId: item1.id,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        },
      );
    expect(rowsAfterReplay).toHaveLength(2);
    expect(rowsAfterReplay[0]).toMatchObject({
      id: followupB.followupId,
      status: "PENDING",
      internalNote: refreshedNote,
    });

    const concurrentNote1 = "DEMO_MOCK 并发 A 页说明。";
    const concurrentNote2 = "DEMO_MOCK 并发 B 页说明。";
    const raceResponses = await Promise.all([
      base.salesContext.request.post(itemPath(item2.id), {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          preparationId: preparation.preparationId,
          itemId: item2.id,
          status: "VERIFIED",
          expectedLatestFollowupId: null,
          internalNote: concurrentNote1,
        },
      }),
      base.salesContext.request.post(itemPath(item2.id), {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          preparationId: preparation.preparationId,
          itemId: item2.id,
          status: "VERIFIED",
          expectedLatestFollowupId: null,
          internalNote: concurrentNote2,
        },
      }),
    ]);
    const racePayloads = await Promise.all(
      raceResponses.map(async (response) => ({
        status: response.status(),
        body: (await response.json()) as Record<string, unknown>,
      })),
    );
    const raceStatuses = racePayloads
      .map((payload) => payload.status)
      .sort((left, right) => left - right);
    expect(raceStatuses).toEqual([201, 409]);
    const raceConflict = racePayloads.find(
      (payload) => payload.status === 409,
    );
    expect(raceConflict?.body).toMatchObject({
      error: { code: "CONTRACT_PREPARATION_ITEM_CONFLICT" },
    });
    const item2Rows =
      await ownerPrisma.quotationContractPreparationItemFollowup.findMany(
        {
          where: {
            preparationId: preparation.preparationId,
            itemId: item2.id,
          },
        },
      );
    expect(item2Rows).toHaveLength(1);
    expect(item2Rows[0]?.status).toBe("VERIFIED");
    expect([
      concurrentNote1,
      concurrentNote2,
    ]).toContain(item2Rows[0]?.internalNote);

    console.log(
      JSON.stringify({
        event:
          "CONTRACT_PREPARATION_CHECKLIST_CONCURRENCY_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        confirmationId: confirmation.confirmationId,
        preparationId: preparation.preparationId,
        followupA: followupA.followupId,
        followupB: followupB.followupId,
        staleStatus: responseB.status(),
        refreshedStatus: responseB2.status(),
        replayStatus: replayResponse.status(),
        concurrentStatuses: raceStatuses,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

async function prepareConfirmationRegressionBase(input: {
  browser: Browser;
  ownerPrisma: PrismaClient;
  contexts: BrowserContext[];
  suffix: string;
  projectName: string;
  adminUsername: string;
  adminPassword: string;
  customerPassword: string;
  salesPassword: string;
}) {
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const createContext = async () => {
    const context = await input.browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    input.contexts.push(context);
    return context;
  };

  const adminContext = await createContext();
  const customerContext = await createContext();
  const salesContext = await createContext();
  const reviewerContext = await createContext();
  const salesPage = await salesContext.newPage();
  salesPage.setDefaultTimeout(30_000);
  salesPage.setDefaultNavigationTimeout(30_000);

  const customerUsername =
    `quote_confirm_reg_customer_${input.suffix}`;
  const salesUsername = `quote_confirm_reg_sales_${input.suffix}`;
  const reviewerUsername =
    `quote_confirm_reg_reviewer_${input.suffix}`;

  const customerUserId = await createSyntheticUser(input.ownerPrisma, {
    name: "DEMO_MOCK 确认状态回归客户",
    password: input.customerPassword,
    username: customerUsername,
  });
  await assignGlobalRole(
    input.ownerPrisma,
    customerUserId,
    "CUSTOMER_ACCOUNT",
  );
  const salesUserId = await createSyntheticUser(input.ownerPrisma, {
    name: "DEMO_MOCK 确认状态回归销售",
    password: input.salesPassword,
    username: salesUsername,
  });
  const reviewerUserId = await createSyntheticUser(input.ownerPrisma, {
    name: "DEMO_MOCK 确认状态回归审核员",
    password: input.salesPassword,
    username: reviewerUsername,
  });

  await signIn(
    adminContext,
    input.adminUsername,
    input.adminPassword,
  );
  const productAId = await createAndReviewProduct(
    adminContext.request,
    syntheticProductInput({
      suffix: input.suffix,
      configurationCode: "REG-A-630KG-1.0MPS",
      name: "SYNTHETIC_E2E 确认状态配置 A",
      equipmentPriceAmount: 480_000,
    }),
  );
  const productBId = await createAndReviewProduct(
    adminContext.request,
    syntheticProductInput({
      suffix: input.suffix,
      configurationCode: "REG-B-630KG-1.0MPS",
      name: "SYNTHETIC_E2E 确认状态配置 B",
      equipmentPriceAmount: 500_000,
    }),
  );
  await qualifySales(adminContext.request, salesUserId);

  await signIn(
    customerContext,
    customerUsername,
    input.customerPassword,
  );
  const fixture = await createConfirmedSelectionProject({
    request: customerContext.request,
    projectName: input.projectName,
  });
  await assignProjectRoles(adminContext.request, {
    projectId: fixture.projectId,
    handoffId: fixture.handoffId,
    salesUserId,
    reviewerUserId,
  });
  await signIn(salesContext, salesUsername, input.salesPassword);
  await signIn(
    reviewerContext,
    reviewerUsername,
    input.salesPassword,
  );

  return {
    customerContext,
    salesContext,
    reviewerContext,
    salesPage,
    fixture,
    productAId,
    productBId,
  };
}

test("closed handoff keeps confirmed quote read-only and rejects contract preparation draft at 390px", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const suffix = `${Date.now().toString(36).toLowerCase()}h`;
  const projectName =
    `DEMO_MOCK 确认后关闭交接只读 ${suffix.toUpperCase()}`;
  const scope = `DEMO_MOCK 关闭交接只读范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(0);

    const closeResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/notes`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 已关闭交接",
          note: "DEMO_MOCK 关闭交接后确认与合同准备入口应为只读。",
        },
      },
    );
    expect(
      closeResponse.status(),
      await closeResponse.text(),
    ).toBe(201);
    const closedHandoff = await ownerPrisma.salesHandoff.findUniqueOrThrow({
      where: { id: base.fixture.handoffId },
      select: { status: true },
    });
    expect(closedHandoff.status).toBe("CLOSED");

    await base.salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const workbenchCard = base.salesPage.locator(
      `[data-sales-workbench-quote-confirmation][data-confirmation-id="${confirmation.confirmationId}"]`,
    );
    await expect(workbenchCard).toBeVisible();
    await expect(workbenchCard).toHaveAttribute(
      "data-handoff-status",
      "CLOSED",
    );
    await expect(workbenchCard).toHaveAttribute(
      "data-confirmation-actionability",
      "READ_ONLY",
    );
    await expect(workbenchCard).toContainText("交接已关闭");
    await expect(
      workbenchCard.getByRole("link", { name: "查看确认（只读）" }),
    ).toBeVisible();
    await expect(
      workbenchCard.getByRole("link", {
        name: "创建合同准备草稿",
      }),
    ).toHaveCount(0);

    await workbenchCard
      .getByRole("link", { name: "查看确认（只读）" })
      .click();
    await expect(base.salesPage).toHaveURL(/#contract-preparation$/);
    const panel = base.salesPage.locator("#contract-preparation");
    const quoteConfirmation = panel.locator(
      `[data-sales-quote-confirmation][data-confirmation-id="${confirmation.confirmationId}"]`,
    );
    await expect(quoteConfirmation).toBeVisible();
    await expect(quoteConfirmation).toHaveAttribute(
      "data-handoff-status",
      "CLOSED",
    );
    await expect(quoteConfirmation).toHaveAttribute(
      "data-confirmation-actionability",
      "READ_ONLY",
    );
    await expect(quoteConfirmation).toContainText(
      "客户已确认报价版本 v1",
    );
    await expect(quoteConfirmation).toContainText("¥510,000.00");
    await expect(quoteConfirmation).toContainText("交接已关闭");
    await expect(quoteConfirmation).toContainText(
      "不能新建合同准备草稿",
    );
    await expect(
      panel.locator("[data-contract-preparation-create]"),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("button", {
        name: "创建合同准备草稿",
      }),
    ).toHaveCount(0);

    const createAttempt = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: confirmation.publicationId,
        },
      },
    );
    expect(
      createAttempt.status(),
      await createAttempt.text(),
    ).toBe(409);
    await expect(createAttempt.json()).resolves.toMatchObject({
      error: { code: "SALES_HANDOFF_CLOSED" },
    });
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { id: confirmation.confirmationId },
      }),
    ).toBe(1);

    console.log(
      JSON.stringify({
        event: "QUOTE_CONFIRMATION_CLOSED_HANDOFF_REGRESSION_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        confirmationId: confirmation.confirmationId,
        createAttemptStatus: createAttempt.status(),
        draftCount: 0,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("historical A confirmation without draft cannot create after B is published at 390px", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const suffix = `${Date.now().toString(36).toLowerCase()}s`;
  const projectName =
    `DEMO_MOCK 历史确认未建稿不可新建 ${suffix.toUpperCase()}`;
  const scopeA = `DEMO_MOCK 历史确认 A 范围 ${suffix}`;
  const scopeB = `DEMO_MOCK 换版 B 范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeA,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publicationA = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const adjustmentResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };
    const confirmationResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      confirmationResponse.status(),
      await confirmationResponse.text(),
    ).toBe(201);
    const confirmation = (await confirmationResponse.json()) as {
      confirmationId: string;
      publicationId: string;
      versionId: string;
    };
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(0);

    const revisionResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: publicationA.publicationId,
        },
      },
    );
    expect(
      revisionResponse.status(),
      await revisionResponse.text(),
    ).toBe(201);
    const revision = (await revisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    const v3 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope: scopeB,
      selectedProductId: base.productBId,
      equipmentAmountYuan: "430000.00",
      installationAmountYuan: "60000.00",
    });
    expect(v3.version).toBeGreaterThan(revision.version);
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v3.versionId,
    });
    const publicationB = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v3.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);

    await base.salesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    const workbenchCard = base.salesPage.locator(
      `[data-sales-workbench-quote-confirmation][data-confirmation-id="${confirmation.confirmationId}"]`,
    );
    await expect(workbenchCard).toBeVisible();
    await expect(workbenchCard).toHaveAttribute(
      "data-confirmation-context",
      "HISTORICAL",
    );
    await expect(workbenchCard).toHaveAttribute(
      "data-confirmation-actionability",
      "READ_ONLY",
    );
    await expect(workbenchCard).toContainText("历史确认");
    await expect(
      workbenchCard.getByRole("link", { name: "查看历史确认" }),
    ).toBeVisible();
    await expect(
      workbenchCard.getByRole("link", {
        name: "创建合同准备草稿",
      }),
    ).toHaveCount(0);

    await workbenchCard
      .getByRole("link", { name: "查看历史确认" })
      .click();
    await expect(base.salesPage).toHaveURL(/#contract-preparation$/);
    const panel = base.salesPage.locator("#contract-preparation");
    const quoteConfirmation = panel.locator(
      `[data-sales-quote-confirmation][data-confirmation-id="${confirmation.confirmationId}"]`,
    );
    await expect(quoteConfirmation).toBeVisible();
    await expect(quoteConfirmation).toHaveAttribute(
      "data-confirmation-context",
      "HISTORICAL",
    );
    await expect(quoteConfirmation).toHaveAttribute(
      "data-confirmation-actionability",
      "READ_ONLY",
    );
    await expect(quoteConfirmation).toContainText(
      "该确认属于旧报价版本",
    );
    await expect(quoteConfirmation).toContainText(
      "当前合同准备须由客户确认最新已发布版本后重新创建",
    );
    await expect(
      panel.locator("[data-contract-preparation-create]"),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("button", {
        name: "创建合同准备草稿",
      }),
    ).toHaveCount(0);

    const createAttempt = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: confirmation.publicationId,
        },
      },
    );
    expect(
      createAttempt.status(),
      await createAttempt.text(),
    ).toBe(409);
    await expect(createAttempt.json()).resolves.toMatchObject({
      error: { code: "CONTRACT_PREPARATION_CONTEXT_STALE" },
    });
    expect(
      await ownerPrisma.quotationContractPreparationDraft.count({
        where: { confirmationId: confirmation.confirmationId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { id: confirmation.confirmationId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftPublicationConfirmation.count({
        where: { publicationId: publicationB.publicationId },
      }),
    ).toBe(0);

    console.log(
      JSON.stringify({
        event: "QUOTE_CONFIRMATION_STALE_A_NO_DRAFT_REGRESSION_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        confirmationId: confirmation.confirmationId,
        publicationA: publicationA.publicationId,
        publicationB: publicationB.publicationId,
        createAttemptStatus: createAttempt.status(),
        draftCount: 0,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});

test("contract preparation self-review flag covers draft creator after sales takeover at 390px", async ({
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
      "test-results/contract-preparation-self-review-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = `${Date.now().toString(36).toLowerCase()}s`;
  const projectName =
    `DEMO_MOCK 合同准备自审标志 ${suffix.toUpperCase()}`;
  const scope = `DEMO_MOCK 合同准备自审范围 ${suffix}`;
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const base = await prepareConfirmationRegressionBase({
      browser,
      ownerPrisma,
      contexts,
      suffix,
      projectName,
      adminUsername,
      adminPassword,
      customerPassword,
      salesPassword,
    });
    const createContext = async () => {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
        extraHTTPHeaders: { Origin: baseURL },
      });
      contexts.push(context);
      return context;
    };
    const adminContext = await createContext();
    await signIn(adminContext, adminUsername, adminPassword);
    const salesAUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_sales_${suffix}`,
      },
      select: { id: true },
    });
    const reviewerUser = await ownerPrisma.user.findUniqueOrThrow({
      where: {
        username: `quote_confirm_reg_reviewer_${suffix}`,
      },
      select: { id: true },
    });
    const salesBUsername = `quote_cp_self_b_${suffix}`;
    const salesBUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 接手销售乙",
      password: salesPassword,
      username: salesBUsername,
    });
    await qualifySales(adminContext.request, salesBUserId);
    const salesRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES" },
      select: { id: true },
    });
    await ownerPrisma.userRole.create({
      data: {
        userId: salesBUserId,
        roleId: salesRole.id,
        scope: "PROJECT",
        projectId: base.fixture.projectId,
      },
    });
    const salesBContext = await createContext();
    await signIn(salesBContext, salesBUsername, salesPassword);
    const salesBPage = await salesBContext.newPage();
    salesBPage.setDefaultTimeout(30_000);
    salesBPage.setDefaultNavigationTimeout(30_000);

    const v1 = await saveQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      scope,
      selectedProductId: base.productAId,
      equipmentAmountYuan: "410000.00",
      installationAmountYuan: "60000.00",
    });
    await submitQuote(base.salesContext.request, {
      projectId: base.fixture.projectId,
      handoffId: base.fixture.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(base.reviewerContext.request, {
      projectId: base.fixture.projectId,
      versionId: v1.versionId,
    });
    const publication = await publishQuoteByApi(
      base.salesContext.request,
      {
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        versionId: v1.versionId,
        validUntil: isoAfterDays(14),
      },
    );
    const confirmResponse = await base.customerContext.request.post(
      `/api/projects/${base.fixture.projectId}/quote-confirmations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          publicationId: publication.publicationId,
        },
      },
    );
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(
      201,
    );
    const confirmation = (await confirmResponse.json()) as {
      confirmationId: string;
    };
    const preparationResponse = await base.salesContext.request.post(
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: base.fixture.projectId,
          handoffId: base.fixture.handoffId,
          quoteConfirmationId: confirmation.confirmationId,
          quotePublicationId: publication.publicationId,
        },
      },
    );
    expect(
      preparationResponse.status(),
      await preparationResponse.text(),
    ).toBe(201);
    const preparation = (await preparationResponse.json()) as {
      preparationId: string;
    };
    const initialDraft =
      await ownerPrisma.quotationContractPreparationDraft.findUniqueOrThrow(
        {
          where: { id: preparation.preparationId },
          include: {
            pendingMaterials: { orderBy: { sortOrder: "asc" } },
          },
        },
      );
    expect(initialDraft.createdById).toBe(salesAUser.id);
    const initialItems = initialDraft.pendingMaterials;
    expect(initialItems).toHaveLength(3);

    const salesAReviewerAssign = await adminContext.request.post(
      `/api/admin/projects/${base.fixture.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: salesAUser.id,
        },
      },
    );
    expect(
      [200, 201],
      await salesAReviewerAssign.text(),
    ).toContain(salesAReviewerAssign.status());

    const setHandoffAssigneeForFixture = async (
      nextSalesUserId: string,
    ) => {
      await ownerPrisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          'ALTER TABLE public."sales_handoff" DISABLE TRIGGER sales_handoff_context_guard',
        );
        await tx.salesHandoff.update({
          where: { id: base.fixture.handoffId },
          data: { assignedToId: nextSalesUserId },
        });
        await tx.$executeRawUnsafe(
          'ALTER TABLE public."sales_handoff" ENABLE TRIGGER sales_handoff_context_guard',
        );
      });
    };
    await setHandoffAssigneeForFixture(salesBUserId);

    const itemPath = (itemId: string) =>
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/items/${itemId}`;
    for (const [index, item] of initialItems.entries()) {
      const itemResponse = await salesBContext.request.post(
        itemPath(item.id),
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            handoffId: base.fixture.handoffId,
            preparationId: preparation.preparationId,
            itemId: item.id,
            status: "VERIFIED",
            expectedLatestFollowupId: null,
            internalNote: `DEMO_MOCK 乙接手后核对说明 ${index + 1}`,
          },
        },
      );
      expect(itemResponse.status(), await itemResponse.text()).toBe(201);
    }

    const quotePageUrl =
      `/admin/sales/${base.fixture.handoffId}/quote` +
      `?projectId=${base.fixture.projectId}` +
      `&quoteConfirmationId=${confirmation.confirmationId}`;
    const reviewSubmitPath =
      `/api/admin/sales/${base.fixture.handoffId}/quote/contract-preparations/${preparation.preparationId}/review-submissions`;
    await salesBPage.goto(quotePageUrl, { waitUntil: "networkidle" });
    const reviewSectionB = salesBPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(reviewSectionB).toHaveAttribute(
      "data-review-state",
      "NONE",
    );
    const submitResponsePromise = salesBPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === reviewSubmitPath,
    );
    await reviewSectionB
      .locator("[data-contract-preparation-review-submit-button]")
      .click();
    const submitResponse = await submitResponsePromise;
    expect(
      submitResponse.status(),
      await submitResponse.text(),
    ).toBe(201);
    const submission = (await submitResponse.json()) as {
      submissionId: string;
    };
    await expect(reviewSectionB).toHaveAttribute(
      "data-review-state",
      "PENDING",
    );
    await expect(
      reviewSectionB.locator(
        "[data-contract-preparation-review-latest]",
      ),
    ).toHaveAttribute("data-review-self", "true");
    const storedSubmission =
      await ownerPrisma.quotationContractPreparationReviewSubmission.findUniqueOrThrow(
        {
          where: { id: submission.submissionId },
        },
      );
    expect(storedSubmission.submittedById).toBe(salesBUserId);
    expect(storedSubmission.preparationId).toBe(
      preparation.preparationId,
    );

    await setHandoffAssigneeForFixture(salesAUser.id);
    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    const reviewSectionA = base.salesPage.locator(
      "[data-contract-preparation-review]",
    );
    await expect(reviewSectionA).toHaveAttribute(
      "data-review-state",
      "PENDING",
    );
    await expect(
      reviewSectionA.locator(
        "[data-contract-preparation-review-latest]",
      ),
    ).toHaveAttribute("data-review-self", "true");
    await expect(
      reviewSectionA.locator(
        `[data-contract-preparation-review-submission="${submission.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-self", "true");
    await expect(
      reviewSectionA.locator(
        "[data-contract-preparation-review-approve]",
      ),
    ).toHaveCount(0);
    await expect(
      reviewSectionA.locator(
        "[data-contract-preparation-review-return]",
      ),
    ).toHaveCount(0);
    await reviewSectionA.screenshot({
      path: path.join(
        screenshotRoot,
        "12-contract-preparation-self-review-sales-390.png",
      ),
    });

    await base.salesPage.goto("/admin/contract-preparation-reviews", {
      waitUntil: "networkidle",
    });
    const selfCard = base.salesPage.locator(
      `[data-contract-preparation-review-card="${submission.submissionId}"]`,
    );
    await expect(selfCard).toBeVisible();
    await expect(selfCard).toHaveAttribute(
      "data-review-card-self",
      "true",
    );
    await expect(selfCard).toHaveAttribute(
      "data-review-card-decision",
      "PENDING",
    );
    await expect(selfCard).toContainText(
      "本人创建或提交，不可复核",
    );
    await expect(selfCard.locator("a")).toHaveText(
      "查看快照（只读）",
    );
    await expect(
      base.salesPage.locator(
        `[data-contract-preparation-review-history] [data-contract-preparation-review-card="${submission.submissionId}"]`,
      ),
    ).toBeVisible();

    await base.salesPage.goto(
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        submission.submissionId,
      )}?projectId=${encodeURIComponent(base.fixture.projectId)}`,
      { waitUntil: "networkidle" },
    );
    const selfDetail = base.salesPage.locator(
      "[data-contract-preparation-review-detail]",
    );
    await expect(selfDetail).toHaveAttribute(
      "data-review-self",
      "true",
    );
    await expect(
      selfDetail.locator(
        "[data-contract-preparation-review-self]",
      ),
    ).toContainText("创建人或复核提交人");
    await expect(selfDetail).toContainText(
      "DEMO_MOCK 乙接手后核对说明 1",
    );
    await expect(
      selfDetail.locator(
        "[data-contract-preparation-review-decision-form]",
      ),
    ).toHaveCount(0);
    await expect(
      selfDetail.locator(
        "[data-contract-preparation-review-approve]",
      ),
    ).toHaveCount(0);
    await expect(
      selfDetail.locator(
        "[data-contract-preparation-review-return]",
      ),
    ).toHaveCount(0);
    await selfDetail.screenshot({
      path: path.join(
        screenshotRoot,
        "13-contract-preparation-self-review-detail-390.png",
      ),
    });

    const decisionPath =
      `/api/admin/contract-preparation-reviews/${submission.submissionId}`;
    for (const decision of ["APPROVED", "RETURNED"] as const) {
      const attempt = await base.salesContext.request.post(
        decisionPath,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: base.fixture.projectId,
            submissionId: submission.submissionId,
            decision,
            ...(decision === "RETURNED"
              ? { reason: "不应写入自审决定" }
              : {}),
          },
        },
      );
      expect(attempt.status(), await attempt.text()).toBe(403);
      await expect(attempt.json()).resolves.toMatchObject({
        error: {
          code: "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN",
        },
      });
    }
    expect(
      await ownerPrisma.quotationContractPreparationReviewDecision.count({
        where: { submissionId: submission.submissionId },
      }),
    ).toBe(0);

    const reviewerPage = await base.reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(30_000);
    reviewerPage.setDefaultNavigationTimeout(30_000);
    await reviewerPage.goto("/admin/contract-preparation-reviews", {
      waitUntil: "networkidle",
    });
    const reviewerCard = reviewerPage.locator(
      `[data-contract-preparation-review-card="${submission.submissionId}"]`,
    );
    await expect(reviewerCard).toBeVisible();
    await expect(reviewerCard).toHaveAttribute(
      "data-review-card-self",
      "false",
    );
    await expect(reviewerCard.locator("a")).toHaveText(
      "查看快照并复核",
    );
    await reviewerPage.goto(
      `/admin/contract-preparation-reviews/${encodeURIComponent(
        submission.submissionId,
      )}?projectId=${encodeURIComponent(base.fixture.projectId)}`,
      { waitUntil: "networkidle" },
    );
    const independentDetail = reviewerPage.locator(
      "[data-contract-preparation-review-detail]",
    );
    await expect(independentDetail).toHaveAttribute(
      "data-review-self",
      "false",
    );
    const approveResponsePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === decisionPath,
    );
    await reviewerPage
      .locator("[data-contract-preparation-review-approve]")
      .click();
    const approveResponse = await approveResponsePromise;
    expect(
      approveResponse.status(),
      await approveResponse.text(),
    ).toBe(201);
    const approval = (await approveResponse.json()) as {
      decisionId: string;
      decision: string;
      replayed: boolean;
    };
    expect(approval).toMatchObject({
      decision: "APPROVED",
      replayed: false,
    });
    const decisionRow =
      await ownerPrisma.quotationContractPreparationReviewDecision.findUniqueOrThrow(
        {
          where: { submissionId: submission.submissionId },
        },
      );
    expect(decisionRow.id).toBe(approval.decisionId);
    expect(decisionRow.reviewerUserId).toBe(reviewerUser.id);
    expect(decisionRow.reviewerUserId).not.toBe(salesAUser.id);
    expect(decisionRow.reviewerUserId).not.toBe(salesBUserId);

    await base.salesPage.goto(quotePageUrl, {
      waitUntil: "networkidle",
    });
    await expect(reviewSectionA).toHaveAttribute(
      "data-review-state",
      "APPROVED",
    );
    await expect(
      reviewSectionA.locator(
        `[data-contract-preparation-review-submission="${submission.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-decision", "APPROVED");
    await expect(
      reviewSectionA.locator(
        `[data-contract-preparation-review-submission="${submission.submissionId}"]`,
      ),
    ).toHaveAttribute("data-review-self", "true");

    console.log(
      JSON.stringify({
        event: "CONTRACT_PREPARATION_SELF_REVIEW_TAKEOVER_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: base.fixture.projectId,
        handoffId: base.fixture.handoffId,
        preparationId: preparation.preparationId,
        submissionId: submission.submissionId,
        decisionId: approval.decisionId,
        draftCreatorMatchesReviewer: true,
        submitterDiffersFromCreator:
          storedSubmission.submittedById !== salesAUser.id,
        selfReviewOnSalesRead: true,
        selfReviewOnReviewerList: true,
        selfReviewOnReviewerDetail: true,
        writeStatuses: [403, 403],
        decisionCountBeforeIndependentReview: 0,
        decisionCountAfterIndependentReview: 1,
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});
