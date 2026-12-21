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

function configurationProductInput(input: {
  suffix: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  wholeItemPriceAmount: number;
  equipmentPriceAmount: number;
}): ProductCreateInput {
  return {
    manufacturerName: "SYNTHETIC_E2E 客户变更厂商",
    brandName: "SYNTHETIC_E2E 客户变更品牌",
    modelCode: input.modelCode,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 客户已发布报价变更验收（非真实资料或报价）：` +
      `型号 ${input.modelCode}，配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 客户变更合成来源；2026-12-22；` +
      `https://example.invalid/customer-quote-change-source-${input.suffix}-${input.configurationCode}`,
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
        `SYNTHETIC_E2E 客户变更轮椅来源 ${input.configurationCode}`,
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
        `SYNTHETIC_E2E 客户变更价格来源 ${input.configurationCode}；` +
        `2026-12-22；https://example.invalid/customer-quote-change-price-${input.suffix}-${input.configurationCode}`,
    },
  };
}

async function createAndReviewProduct(
  adminRequest: APIRequestContext,
  input: ProductCreateInput,
): Promise<string> {
  const created = await adminRequest.post("/api/admin/catalog/products", {
    data: input,
  });
  const createdText = await created.text();
  expect(created.status(), createdText).toBe(201);
  const productId = (
    JSON.parse(createdText) as { productId: string }
  ).productId;
  const detail = await adminRequest.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(detail.status(), await detail.text()).toBe(200);
  const candidateVersion = (
    (await detail.json()) as {
      product: { candidateVersion: string };
    }
  ).product.candidateVersion;
  const reviewed = await adminRequest.post(
    `/api/admin/catalog/products/${productId}/review`,
    {
      data: {
        decision: "VERIFIED",
        note: "客户已发布报价变更合成产品审核通过。",
        candidateVersion,
      },
    },
  );
  expect(reviewed.status(), await reviewed.text()).toBe(200);
  return productId;
}

async function createConfirmedProject(
  customerRequest: APIRequestContext,
  projectName: string,
): Promise<{
  projectId: string;
  requirementId: string;
  selectionRunId: string;
  handoffId: string;
}> {
  const projectResponse = await customerRequest.post("/api/projects", {
    data: {
      name: projectName,
      address:
        "中国广东省广州市越秀区 DEMO_MOCK 客户已发布报价变更验收地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;
  const conversationResponse = await customerRequest.post(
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
  const messageResponse = await customerRequest.post(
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
  const patched = await customerRequest.patch(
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
  const confirmed = await customerRequest.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: editableVersion } },
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const requirement = (
    (await confirmed.json()) as {
      requirement: { id: string; version: number };
    }
  ).requirement;
  const selectionResponse = await customerRequest.post(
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
  const handoffResponse = await customerRequest.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 客户已发布报价变更验收交接。",
        budgetConcern: "DEMO_MOCK 请核对已发布报价变更。",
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
  const assigned = await adminRequest.post(
    "/api/admin/sales/assignments",
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        salesUserId: input.salesUserId,
      },
    },
  );
  expect([200, 201], await assigned.text()).toContain(assigned.status());
  const reviewerAssigned = await adminRequest.post(
    `/api/admin/projects/${input.projectId}/reviewers`,
    {
      data: {
        reviewerRole: "QUOTE_REVIEWER",
        userId: input.reviewerUserId,
      },
    },
  );
  expect([200, 201], await reviewerAssigned.text()).toContain(
    reviewerAssigned.status(),
  );
}

async function saveQuote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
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
        lines: [
          {
            category: "EQUIPMENT",
            description: "DEMO_MOCK 设备费用说明",
            amountYuan: input.equipmentAmount,
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 安装费用说明",
            amountYuan: input.installationAmount,
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 井道配合说明",
            amountYuan: input.civilAmount,
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 税费说明",
            amountYuan: input.taxAmount,
          },
        ],
      },
    },
  );
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  return JSON.parse(text) as {
    draftId: string;
    versionId: string;
    version: number;
    status: string;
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
    reason?: string;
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
        ...(input.reason ? { reason: input.reason } : {}),
      },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
}

async function publishQuote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    versionId: string;
  },
): Promise<string> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId: input.versionId,
        validUntil: isoAfterDays(14),
      },
    },
  );
  const text = await response.text();
  expect(response.status(), text).toBe(200);
  return (JSON.parse(text) as { publicationId: string }).publicationId;
}

async function createCustomerResponse(
  customerRequest: APIRequestContext,
  input: {
    projectId: string;
    publicationId: string;
    responseType:
      | "INTERESTED"
      | "CONTACT_REQUESTED"
      | "ADJUSTMENT_REQUESTED";
  },
): Promise<{
  responseId: string;
  publicationId: string;
  version: number;
}> {
  const response = await customerRequest.post(
    `/api/projects/${input.projectId}/quote-responses`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        publicationId: input.publicationId,
        responseType: input.responseType,
      },
    },
  );
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  return JSON.parse(text) as {
    responseId: string;
    publicationId: string;
    version: number;
  };
}

async function createSalesNote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    quoteResponseId: string;
    quotePublicationId: string;
    note: string;
  },
): Promise<void> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/notes`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        status: "IN_FOLLOW_UP",
        contactStatus: "已核对客户调整要求",
        note: input.note,
        quoteResponseId: input.quoteResponseId,
        quotePublicationId: input.quotePublicationId,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
}

async function createRevision(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    quoteResponseId: string;
    quotePublicationId: string;
  },
): Promise<{
  revisionId: string;
  versionId: string;
  version: number;
}> {
  const response = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/revisions`,
    {
      headers: { "X-Request-Id": randomUUID() },
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        quoteResponseId: input.quoteResponseId,
        quotePublicationId: input.quotePublicationId,
      },
    },
  );
  const text = await response.text();
  expect(response.status(), text).toBe(201);
  return JSON.parse(text) as {
    revisionId: string;
    versionId: string;
    version: number;
  };
}

async function openCustomerPublishedQuote(
  page: Page,
  projectId: string,
) {
  await page.goto(`/projects/${projectId}#published-quote`, {
    waitUntil: "networkidle",
  });
  await page.reload({ waitUntil: "networkidle" });
  return page.locator("#published-quote");
}

test("customer published quote change follows v1, reviewed-unpublished v3 and manual publish at 390px", async ({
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
      "test-results/customer-published-quote-change-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const modelCode = `CQ-DIFF-${suffix}`;
  const configACode = "CQ-630KG-1.0MPS-A";
  const configBCode = "CQ-630KG-1.0MPS-B";
  const scopeV1 = `DEMO_MOCK 客户已发布报价初版范围 ${suffix}`;
  const scopeV3 = `DEMO_MOCK 客户已发布报价修订范围 ${suffix}`;
  const scopeOtherProject = `DEMO_MOCK 其他项目报价范围 ${suffix}`;
  const internalSalesNote = `INTERNAL_SALES_NOTE_SECRET_${suffix.toUpperCase()}`;
  const internalReviewReason = `INTERNAL_REVIEW_REASON_SECRET_${suffix.toUpperCase()}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  const createContext = async (withPage = false) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return {
      context,
      page: withPage ? await context.newPage() : null,
    };
  };

  try {
    const customerUsername = `customer_quote_change_${suffix}`;
    const salesUsername = `sales_quote_change_${suffix}`;
    const reviewerUsername = `reviewer_quote_change_${suffix}`;
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 客户已发布报价变更客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 客户已发布报价变更销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 客户已发布报价变更审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const admin = await createContext();
    const customer = await createContext(true);
    const sales = await createContext();
    const reviewer = await createContext();
    expect(admin.page).toBeNull();
    expect(customer.page).not.toBeNull();

    await signIn(admin.context, adminUsername, adminPassword);
    await signIn(
      customer.context,
      customerUsername,
      customerPassword,
    );
    await signIn(sales.context, salesUsername, salesPassword);
    await signIn(reviewer.context, reviewerUsername, salesPassword);

    const productAId = await createAndReviewProduct(
      admin.context.request,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configACode,
        name: "SYNTHETIC_E2E 客户变更配置 A",
        wholeItemPriceAmount: 590_000,
        equipmentPriceAmount: 530_000,
      }),
    );
    const productBId = await createAndReviewProduct(
      admin.context.request,
      configurationProductInput({
        suffix,
        modelCode,
        configurationCode: configBCode,
        name: "SYNTHETIC_E2E 客户变更配置 B",
        wholeItemPriceAmount: 620_000,
        equipmentPriceAmount: 560_000,
      }),
    );
    await qualifySales(admin.context.request, salesUserId);

    const projectA = await createConfirmedProject(
      customer.context.request,
      `DEMO_MOCK 客户已发布报价变更项目 A ${suffix.toUpperCase()}`,
    );
    await assignProjectRoles(admin.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      salesUserId,
      reviewerUserId,
    });

    const v1 = await saveQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      scope: scopeV1,
      selectedProductId: productAId,
      equipmentAmount: "410000.00",
      installationAmount: "60000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    await submitQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      versionId: v1.versionId,
    });
    await approveQuote(reviewer.context.request, {
      projectId: projectA.projectId,
      versionId: v1.versionId,
    });
    const publicationV1 = await publishQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      versionId: v1.versionId,
    });

    const customerPage = customer.page!;
    customerPage.setDefaultTimeout(30_000);
    customerPage.setDefaultNavigationTimeout(30_000);
    let published = await openCustomerPublishedQuote(
      customerPage,
      projectA.projectId,
    );
    await expect(published).toContainText("报价版本 v1");
    await expect(published).toContainText("¥510,000.00");
    await expect(published).toContainText(configACode);
    await expect(
      published.locator('[data-customer-quote-change="READY"]'),
    ).toHaveCount(0);
    await expect(published).not.toContainText("本次报价变更");
    await published.screenshot({
      path: path.join(
        screenshotRoot,
        "01-customer-v1-first-version-390.png",
      ),
    });

    const adjustment = await createCustomerResponse(
      customer.context.request,
      {
        projectId: projectA.projectId,
        publicationId: publicationV1,
        responseType: "ADJUSTMENT_REQUESTED",
      },
    );
    await createSalesNote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      quoteResponseId: adjustment.responseId,
      quotePublicationId: publicationV1,
      note: internalSalesNote,
    });
    const revision = await createRevision(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      quoteResponseId: adjustment.responseId,
      quotePublicationId: publicationV1,
    });
    expect(revision.version).toBe(2);
    const v3 = await saveQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      scope: scopeV3,
      selectedProductId: productBId,
      equipmentAmount: "420000.00",
      installationAmount: "65000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    expect(v3.version).toBe(3);
    await submitQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      versionId: v3.versionId,
    });
    await approveQuote(reviewer.context.request, {
      projectId: projectA.projectId,
      versionId: v3.versionId,
      reason: internalReviewReason,
    });

    // v3 is approved but not published: customer still sees only v1.
    published = await openCustomerPublishedQuote(
      customerPage,
      projectA.projectId,
    );
    await expect(published).toContainText("报价版本 v1");
    await expect(published).toContainText(configACode);
    await expect(published).toContainText("¥510,000.00");
    await expect(
      published.locator('[data-customer-quote-change="READY"]'),
    ).toHaveCount(0);
    await expect(published).not.toContainText("报价版本 v3");
    await expect(published).not.toContainText(configBCode);
    await expect(published).not.toContainText("¥525,000.00");

    // Publish a different project's first quote so cross-project scoping
    // can be checked on project A.
    const projectB = await createConfirmedProject(
      customer.context.request,
      `DEMO_MOCK 客户已发布报价变更项目 B ${suffix.toUpperCase()}`,
    );
    await assignProjectRoles(admin.context.request, {
      projectId: projectB.projectId,
      handoffId: projectB.handoffId,
      salesUserId,
      reviewerUserId,
    });
    const otherV1 = await saveQuote(sales.context.request, {
      projectId: projectB.projectId,
      handoffId: projectB.handoffId,
      scope: scopeOtherProject,
      selectedProductId: productAId,
      equipmentAmount: "437000.00",
      installationAmount: "60000.00",
      civilAmount: "30000.00",
      taxAmount: "10000.00",
    });
    await submitQuote(sales.context.request, {
      projectId: projectB.projectId,
      handoffId: projectB.handoffId,
      versionId: otherV1.versionId,
    });
    await approveQuote(reviewer.context.request, {
      projectId: projectB.projectId,
      versionId: otherV1.versionId,
    });
    await publishQuote(sales.context.request, {
      projectId: projectB.projectId,
      handoffId: projectB.handoffId,
      versionId: otherV1.versionId,
    });

    const publicationV3 = await publishQuote(sales.context.request, {
      projectId: projectA.projectId,
      handoffId: projectA.handoffId,
      versionId: v3.versionId,
    });
    published = await openCustomerPublishedQuote(
      customerPage,
      projectA.projectId,
    );
    await expect(published).toContainText("报价版本 v3");
    await expect(published).toContainText(configBCode);
    await expect(published).toContainText("¥525,000.00");
    const changeSummary = published.locator(
      '[data-customer-quote-change="READY"]',
    );
    await expect(changeSummary).toBeVisible();
    await expect(changeSummary).toHaveAttribute(
      "data-customer-quote-source-version",
      "1",
    );
    await expect(changeSummary).toHaveAttribute(
      "data-customer-quote-current-version",
      "3",
    );
    await expect(changeSummary).toContainText("本次报价变更");
    const configChange = changeSummary.locator(
      '[data-customer-quote-configuration-change="REPLACED"]',
    );
    await expect(configChange).toContainText("替换配置");
    await expect(configChange).toContainText(configACode);
    await expect(configChange).toContainText(configBCode);
    await expect(configChange).toContainText(modelCode);
    const scopeChange = changeSummary.locator(
      '[data-customer-quote-scope-change="CHANGED"]',
    );
    await expect(scopeChange).toContainText(scopeV1);
    await expect(scopeChange).toContainText(scopeV3);
    await expect(
      changeSummary.locator(
        '[data-customer-quote-line-change="EQUIPMENT"]',
      ),
    ).toContainText("¥410,000.00");
    await expect(
      changeSummary.locator(
        '[data-customer-quote-line-change="EQUIPMENT"]',
      ),
    ).toContainText("¥420,000.00");
    await expect(
      changeSummary.locator(
        '[data-customer-quote-line-change="INSTALLATION"]',
      ),
    ).toContainText("¥60,000.00");
    await expect(
      changeSummary.locator(
        '[data-customer-quote-line-change="INSTALLATION"]',
      ),
    ).toContainText("¥65,000.00");
    const totalChange = changeSummary.locator(
      '[data-customer-quote-total-change="CHANGED"]',
    );
    await expect(totalChange).toContainText("¥510,000.00");
    await expect(totalChange).toContainText("¥525,000.00");
    await expect(totalChange).toContainText("+¥15,000.00");
    await expect(changeSummary).not.toContainText(scopeOtherProject);
    await expect(changeSummary).not.toContainText("¥537,000.00");

    const pageHtml = await customerPage.content();
    const rawResponse = await customer.context.request.get(
      `/projects/${projectA.projectId}`,
    );
    expect(rawResponse.status(), await rawResponse.text()).toBe(200);
    const rawHtml = await rawResponse.text();
    for (const responseBody of [pageHtml, rawHtml]) {
      expect(responseBody).not.toContain(internalSalesNote);
      expect(responseBody).not.toContain(internalReviewReason);
    }

    await changeSummary.screenshot({
      path: path.join(
        screenshotRoot,
        "02-customer-v1-to-v3-change-390.png",
      ),
    });
    await published.screenshot({
      path: path.join(
        screenshotRoot,
        "03-customer-v3-published-390.png",
      ),
    });

    // Existing print behavior: old v1 link is stale, current v3 print page
    // stays as before and does not add the change summary.
    await customerPage.goto(
      `/projects/${projectA.projectId}/quotes/${publicationV1}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator('[data-quote-print-stale="true"]'),
    ).toContainText("该报价链接已不是当前版本");
    await customerPage.goto(
      `/projects/${projectA.projectId}/quotes/${publicationV3}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator('[data-quote-print-page]'),
    ).toContainText("报价版本 v3");
    await expect(
      customerPage.locator('[data-quote-print-page]'),
    ).toContainText("¥525,000.00");
    await expect(
      customerPage.locator("[data-customer-quote-change]"),
    ).toHaveCount(0);
    const printHtml = await customerPage.content();
    expect(printHtml).not.toContain(internalSalesNote);
    expect(printHtml).not.toContain(internalReviewReason);

    // Existing customer response behavior remains available on v3.
    published = await openCustomerPublishedQuote(
      customerPage,
      projectA.projectId,
    );
    await published.getByLabel("请销售联系").check();
    const responsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${projectA.projectId}/quote-responses`,
    );
    await published
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const contactResponse = await responsePromise;
    expect(contactResponse.status(), await contactResponse.text()).toBe(
      201,
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("已记录：请销售联系");
    await expect(
      customerPage.locator("#published-quote"),
    ).toContainText("本次报价变更");

    // Project B is a first published version and must not acquire a summary.
    const otherPublished = await openCustomerPublishedQuote(
      customerPage,
      projectB.projectId,
    );
    await expect(otherPublished).toContainText("报价版本 v1");
    await expect(otherPublished).toContainText(scopeOtherProject);
    await expect(otherPublished).toContainText("¥537,000.00");
    await expect(
      otherPublished.locator("[data-customer-quote-change]"),
    ).toHaveCount(0);
    await expect(otherPublished).not.toContainText("本次报价变更");

    console.log(
      JSON.stringify({
        event: "CUSTOMER_PUBLISHED_QUOTE_CHANGE_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: projectA.projectId,
        handoffId: projectA.handoffId,
        otherProjectId: projectB.projectId,
        v1VersionId: v1.versionId,
        v1PublicationId: publicationV1,
        pendingVersionId: v3.versionId,
        v3PublicationId: publicationV3,
        productIds: { configA: productAId, configB: productBId },
        internalNoteExcluded: true,
        reviewReasonExcluded: true,
        otherProjectExcluded: true,
        screenshots: [
          "01-customer-v1-first-version-390.png",
          "02-customer-v1-to-v3-change-390.png",
          "03-customer-v3-published-390.png",
        ],
      }),
    );
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await ownerPrisma.$disconnect();
  }
});
