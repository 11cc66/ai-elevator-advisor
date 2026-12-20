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
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";
import { PUBLIC_SOURCE_CATALOG_R1 } from "../fixtures/public-source-catalog-r1";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

function sameModelConfiguration(input: {
  suffix: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  wholeItemPriceAmount: number;
  equipmentPriceAmount: number;
}): ProductCreateInput {
  return {
    manufacturerName: "SYNTHETIC_E2E 报价选型双配置厂商",
    brandName: "SYNTHETIC_E2E 报价选型双配置品牌",
    modelCode: input.modelCode,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 报价选型依据验收（非真实厂家资料或报价）：` +
      `型号 ${input.modelCode}，配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 合成公开来源（非真实资料）；来源日期：2024-05-09；` +
      `https://example.invalid/quote-selection-source-${input.suffix}-${input.configurationCode}`,
    specification: {
      capacityKg: 630,
      speedMps: 1,
      maxFloors: 10,
      maxStops: 8,
      maxTravelM: 30,
      shaftWidthMm: 1500,
      shaftDepthMm: 1400,
      pitDepthMm: 1200,
      overheadMm: 3800,
      machineRoomType: "MRL",
      supportsWheelchairAccess: true,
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
      priceScope: "WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "DEMO",
      validityStatus: "VALID",
      sourceReference:
        `SYNTHETIC_E2E 当前可比整项报价来源 ${input.configurationCode}；` +
        `2024-05-09；https://example.invalid/quote-selection-price-${input.suffix}-${input.configurationCode}`,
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
  return (
    (await response.json()) as { productId: string }
  ).productId;
}

async function reviewCatalogProduct(
  request: APIRequestContext,
  productId: string,
  note: string,
): Promise<void> {
  const productResponse = await request.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(
    productResponse.status(),
    await productResponse.text(),
  ).toBe(200);
  const product = (
    (await productResponse.json()) as {
      product: { candidateVersion: string };
    }
  ).product;
  const reviewResponse = await request.post(
    `/api/admin/catalog/products/${productId}/review`,
    {
      data: {
        decision: "VERIFIED",
        note,
        candidateVersion: product.candidateVersion,
      },
    },
  );
  expect(
    reviewResponse.status(),
    await reviewResponse.text(),
  ).toBe(200);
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

async function assignSalesAndReviewer(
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

async function createConfirmedProject(
  request: APIRequestContext,
  projectName: string,
): Promise<{
  projectId: string;
  requirementId: string;
  requirementVersion: number;
}> {
  const projectResponse = await request.post("/api/projects", {
    data: {
      name: projectName,
      address:
        "中国广东省广州市越秀区 DEMO_MOCK 报价选型旧快照地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as {
      project: { id: string };
    }
  ).project.id;
  const conversationResponse = await request.post(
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
  const messageResponse = await request.post(
    `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
    {
      data: {
        content:
          "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
      },
    },
  );
  expect(
    messageResponse.status(),
    await messageResponse.text(),
  ).toBe(201);
  const draftVersion = (
    (await messageResponse.json()) as {
      requirement: { version: number };
    }
  ).requirement.version;
  const confirmResponse = await request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: draftVersion } },
  );
  expect(
    confirmResponse.status(),
    await confirmResponse.text(),
  ).toBe(200);
  const confirmed = (
    (await confirmResponse.json()) as {
      requirement: { id: string; version: number };
    }
  ).requirement;
  return {
    projectId,
    requirementId: confirmed.id,
    requirementVersion: confirmed.version,
  };
}

async function createSalesHandoff(
  request: APIRequestContext,
  projectId: string,
): Promise<string> {
  const response = await request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 旧快照报价项目已提交交接。",
        budgetConcern: "DEMO_MOCK 历史项目价不写入报价金额。",
      },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  return (
    (await response.json()) as { handoffId: string }
  ).handoffId;
}

async function createAndSubmitQuote(
  salesRequest: APIRequestContext,
  input: {
    projectId: string;
    handoffId: string;
    scope: string;
  },
): Promise<{
  draftId: string;
  versionId: string;
}> {
  const draftResponse = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        lines: [
          {
            category: "EQUIPMENT",
            description: "DEMO_MOCK 报价设备费用",
            amountYuan: "410000.00",
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 报价安装费用",
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 报价井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 报价税费",
            amountYuan: "10000.00",
          },
        ],
      },
    },
  );
  expect(draftResponse.status(), await draftResponse.text()).toBe(201);
  const draft = (await draftResponse.json()) as {
    draftId: string;
    versionId: string;
  };
  const submitResponse = await salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId: draft.versionId,
      },
    },
  );
  expect(submitResponse.status(), await submitResponse.text()).toBe(200);
  return draft;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function candidateProductsInSnapshot(
  snapshot: unknown,
): Record<string, unknown>[] {
  const root = asRecord(snapshot);
  if (!root) {
    return [];
  }
  const groups = [
    "recommendations",
    "alternatives",
    "improvementCandidates",
    "overBudgetCandidates",
    "unmetCandidates",
    "unknownCandidates",
    "budgetUnknownCandidates",
    "excludedCandidates",
  ];
  const products: Record<string, unknown>[] = [];
  for (const group of groups) {
    const list = root[group];
    if (!Array.isArray(list)) {
      continue;
    }
    for (const rawCandidate of list) {
      const candidate = asRecord(rawCandidate);
      const product = asRecord(candidate?.product);
      if (product) {
        products.push(product);
      }
    }
  }
  return products;
}

interface LegacyPriceTarget {
  productId: string;
  sourceText: string;
}

function transformLegacySnapshot(
  value: unknown,
  targets: readonly LegacyPriceTarget[],
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      transformLegacySnapshot(item, targets),
    );
  }
  if (!isRecord(value)) {
    return value;
  }
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "configurationCode") {
      continue;
    }
    next[key] = transformLegacySnapshot(
      child,
      targets,
    );
  }
  const productId =
    typeof value.productId === "string" ? value.productId : null;
  const candidateProductId =
    isRecord(value.product) &&
    typeof value.product.productId === "string"
      ? value.product.productId
      : null;
  const matchedTarget = targets.find(
    (target) =>
      target.productId === productId ||
      target.productId === candidateProductId,
  );
  if (
    matchedTarget &&
    productId === matchedTarget.productId &&
    (typeof value.modelCode === "string" ||
      isRecord(value.specification) ||
      isRecord(value.price))
  ) {
    const existingPrice = isRecord(value.price) ? value.price : {};
    next.price = {
      ...existingPrice,
      wholeItemPriceAmount: 570_000,
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
      sourceReference: matchedTarget.sourceText,
      region: "华南历史项目",
    };
    next.priceSourceReference = matchedTarget.sourceText;
  }
  if (
    matchedTarget &&
    candidateProductId === matchedTarget.productId &&
    isRecord(value.budgetComparison) &&
    isRecord(next.budgetComparison)
  ) {
    next.budgetComparison = {
      ...next.budgetComparison,
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
    };
  }
  return next;
}

async function expectSameModelBasis(
  page: Page,
  input: {
    productAId: string;
    productBId: string;
    brandName: string;
    modelCode: string;
    configACode: string;
    configBCode: string;
  },
): Promise<void> {
  const basis = page.locator('[data-quote-selection-basis="AVAILABLE"]');
  await expect(basis).toBeVisible();
  const cardA = basis.locator(
    `[data-quote-selection-candidate="${input.productAId}"]`,
  );
  const cardB = basis.locator(
    `[data-quote-selection-candidate="${input.productBId}"]`,
  );
  await expect(cardA).toBeVisible();
  await expect(cardB).toBeVisible();
  await expect(cardA).toHaveAttribute(
    "data-quote-selection-configuration-code",
    input.configACode,
  );
  await expect(cardB).toHaveAttribute(
    "data-quote-selection-configuration-code",
    input.configBCode,
  );
  await expect(cardA).toContainText(input.brandName);
  await expect(cardA).toContainText(input.modelCode);
  await expect(cardA).toContainText(input.configACode);
  await expect(cardA).toContainText("规格版本 v1");
  await expect(cardA).toHaveAttribute(
    "data-quote-selection-specification-version",
    "1",
  );
  await expect(cardA).toHaveAttribute(
    "data-quote-selection-price-scope",
    "WHOLE_ITEM",
  );
  await expect(cardA).toContainText(
    "整项价格（设备、安装及已声明范围）",
  );
  await expect(cardB).toContainText(input.brandName);
  await expect(cardB).toContainText(input.modelCode);
  await expect(cardB).toContainText(input.configBCode);
  await expect(cardB).toContainText("规格版本 v1");
  await expect(cardB).toHaveAttribute(
    "data-quote-selection-specification-version",
    "1",
  );
  await expect(cardB).toHaveAttribute(
    "data-quote-selection-price-scope",
    "WHOLE_ITEM",
  );
  await expect(basis).toContainText(
    "报价未默认采用其中任一配置",
  );
  await expect(basis).not.toContainText("报价采用配置：");
}

async function expectSafeHistoricalSourceBasis(
  page: Page,
  input: {
    productId: string;
    noLinkProductId: string;
    expectedSourceUrl: string;
  },
): Promise<void> {
  const basis = page.locator(
    '[data-quote-selection-basis="AVAILABLE"]',
  );
  await expect(basis).toBeVisible();
  await expect(basis).toContainText("历史记录未登记配置");

  const historicalCard = basis.locator(
    `[data-quote-selection-candidate="${input.productId}"]`,
  );
  await expect(historicalCard).toBeVisible();
  await expect(historicalCard).toHaveAttribute(
    "data-quote-selection-historical-price",
    "true",
  );
  await expect(historicalCard).toContainText("历史项目整项价");
  await expect(historicalCard).toContainText(
    "历史记录未登记配置",
  );
  const sourceLink = historicalCard.locator(
    "a[data-quote-selection-source-link]",
  );
  await expect(sourceLink).toBeVisible();
  await expect(sourceLink).toHaveText("查看来源链接");
  await expect(sourceLink).toHaveAttribute(
    "href",
    input.expectedSourceUrl,
  );
  await expect(sourceLink).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  await expect(sourceLink).toHaveAttribute("target", "_blank");

  for (const rawFragment of [
    "510,000",
    "60,000",
    "7,980,000",
    "570,000",
    "历史项目公开价",
    "第3页",
    "QCGZ2024008",
  ]) {
    await expect(basis).not.toContainText(rawFragment);
  }

  const noLinkCard = basis.locator(
    `[data-quote-selection-candidate="${input.noLinkProductId}"]`,
  );
  await expect(noLinkCard).toBeVisible();
  await expect(noLinkCard).toHaveAttribute(
    "data-quote-selection-historical-price",
    "true",
  );
  await expect(noLinkCard).toContainText("来源链接未登记");
  await expect(
    noLinkCard.locator("a[data-quote-selection-source-link]"),
  ).toHaveCount(0);
  for (const rawFragment of [
    "510,000",
    "60,000",
    "7,980,000",
    "历史项目公开价",
  ]) {
    await expect(noLinkCard).not.toContainText(rawFragment);
  }
}

test("quote page selection basis keeps same-model configurations distinct and legacy snapshots readable at 390px", async ({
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
      "test-results/quote-selection-basis-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const brandName = "SYNTHETIC_E2E 报价选型双配置品牌";
  const modelCode = `QB-R630-${suffix}`;
  const configACode = "QB-630KG-1.0MPS-A";
  const configBCode = "QB-630KG-1.0MPS-B";
  const projectName = `DEMO_MOCK 报价选型依据双配置 ${suffix.toUpperCase()}`;
  const legacyProjectName = `DEMO_MOCK 报价旧快照历史价 ${suffix.toUpperCase()}`;
  const xioFixture = PUBLIC_SOURCE_CATALOG_R1.find(
    (fixture) => fixture.key === "xio-xmodel3-mrl-630kg-65",
  );
  const legacySource =
    xioFixture?.create.price?.sourceReference ?? "";
  const legacySourceUrl =
    /https?:\/\/[^\s]+/.exec(legacySource)?.[0] ?? "";
  if (
    !legacySource ||
    !legacySourceUrl ||
    !legacySource.includes("510,000") ||
    !legacySource.includes("60,000") ||
    !legacySource.includes("7,980,000")
  ) {
    throw new Error(
      "Xio historical source fixture must contain equipment fee, installation fee, bid total and source URL",
    );
  }
  const customerUsername = `quote_basis_customer_${suffix}`;
  const salesUsername = `quote_basis_sales_${suffix}`;
  const reviewerUsername = `quote_basis_reviewer_${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: {
      db: { url: ownerDatabaseUrl },
    },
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
      name: "DEMO_MOCK 报价选型依据客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价选型依据销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价选型依据审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const adminContext = await createContext();
    const customerContext = await createContext();
    const salesContext = await createContext();
    const reviewerContext = await createContext();
    const adminRequest = adminContext.request;
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [salesPage, reviewerPage]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(adminContext, adminUsername, adminPassword);
    const productAId = await createCatalogProduct(
      adminRequest,
      sameModelConfiguration({
        suffix,
        modelCode,
        configurationCode: configACode,
        name: "SYNTHETIC_E2E 报价选型配置 A",
        wholeItemPriceAmount: 590_000,
        equipmentPriceAmount: 530_000,
      }),
    );
    const productBId = await createCatalogProduct(
      adminRequest,
      sameModelConfiguration({
        suffix,
        modelCode,
        configurationCode: configBCode,
        name: "SYNTHETIC_E2E 报价选型配置 B",
        wholeItemPriceAmount: 630_000,
        equipmentPriceAmount: 570_000,
      }),
    );
    await reviewCatalogProduct(
      adminRequest,
      productAId,
      "报价选型配置 A 审核通过（合成）。",
    );
    await reviewCatalogProduct(
      adminRequest,
      productBId,
      "报价选型配置 B 审核通过（合成）。",
    );
    await qualifySales(adminRequest, salesUserId);

    await signIn(
      customerContext,
      customerUsername,
      customerPassword,
    );
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
    const requirement = await ownerPrisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId: fixture.projectId },
        orderBy: { version: "desc" },
        select: { id: true, version: true },
      },
    );
    const selectionRun = await ownerPrisma.selectionRun.findFirstOrThrow(
      {
        where: {
          projectId: fixture.projectId,
          requirementId: requirement.id,
        },
        orderBy: { createdAt: "desc" },
      },
    );
    const snapshotProducts = candidateProductsInSnapshot(
      selectionRun.outputSnapshot,
    );
    expect(
      snapshotProducts.find(
        (product) =>
          product.productId === productAId &&
          product.configurationCode === configACode,
      ),
    ).toBeTruthy();
    expect(
      snapshotProducts.find(
        (product) =>
          product.productId === productBId &&
          product.configurationCode === configBCode,
      ),
    ).toBeTruthy();

    await assignSalesAndReviewer(adminRequest, {
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(
      reviewerContext,
      reviewerUsername,
      salesPassword,
    );
    const quote = await createAndSubmitQuote(
      salesContext.request,
      {
        projectId: fixture.projectId,
        handoffId: fixture.handoffId,
        scope: `DEMO_MOCK 报价选型依据首版范围 ${suffix}`,
      },
    );
    const quoteVersion =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: quote.versionId },
        select: { totalAmountMinor: true, draftId: true },
      });
    expect(quoteVersion.totalAmountMinor).toBe(51_000_000);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    const salesBasis = salesPage.locator(
      '[data-quote-selection-basis="AVAILABLE"]',
    );
    await expect(salesBasis).toHaveAttribute(
      "data-quote-selection-run-id",
      selectionRun.id,
    );
    await expectSameModelBasis(salesPage, {
      productAId,
      productBId,
      brandName,
      modelCode,
      configACode,
      configBCode,
    });
    await expect(
      salesPage.locator("#quote-draft-form"),
    ).toContainText("¥510,000.00");
    await salesBasis.screenshot({
      path: path.join(
        screenshotRoot,
        "01-sales-quote-selection-basis-390.png",
      ),
    });

    await reviewerPage.goto(
      `/admin/quote-reviews/${quote.versionId}?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expectSameModelBasis(reviewerPage, {
      productAId,
      productBId,
      brandName,
      modelCode,
      configACode,
      configBCode,
    });
    await reviewerPage
      .locator('[data-quote-selection-basis="AVAILABLE"]')
      .screenshot({
        path: path.join(
          screenshotRoot,
          "02-reviewer-quote-selection-basis-390.png",
        ),
      });

    // Modify the live catalog after the quotation snapshot was bound.
    const updatedCatalogResponse = await adminRequest.patch(
      `/api/admin/catalog/products/${productAId}`,
      {
        data: {
          name: "SYNTHETIC_E2E 报价选型配置 A（目录已修改）",
          description:
            "目录后续修改不应改变既有报价的选型快照依据。",
          applicableScenarios: ["OLD_BUILDING_ADDITION"],
          verificationStatus: "UNVERIFIED",
          sourceReference:
            `SYNTHETIC_E2E 目录更新来源；2026-12-01；https://example.invalid/quote-selection-updated-${suffix}`,
          specification: {
            capacityKg: 800,
            speedMps: 1.5,
            maxFloors: 12,
            maxStops: 8,
            maxTravelM: 36,
            shaftWidthMm: 1600,
            shaftDepthMm: 1500,
            pitDepthMm: 1300,
            overheadMm: 3900,
            machineRoomType: "MRL",
            supportsWheelchairAccess: true,
            wheelchairAccessSourceReference:
              "SYNTHETIC_E2E 目录更新后的轮椅来源",
          },
          price: {
            currency: "CNY",
            region: "DEMO",
            equipmentPriceAmount: 500_000,
            priceScope: "EQUIPMENT_ONLY",
            priceEvidenceConflict: false,
            sourceReference:
              `SYNTHETIC_E2E 目录更新设备价来源；2026-12-01；https://example.invalid/quote-selection-updated-price-${suffix}`,
            validityStatus: "VALID",
          },
        },
      },
    );
    expect(
      updatedCatalogResponse.status(),
      await updatedCatalogResponse.text(),
    ).toBe(200);
    const updatedCatalog = await adminRequest.get(
      `/api/admin/catalog/products/${productAId}`,
    );
    expect(
      updatedCatalog.status(),
      await updatedCatalog.text(),
    ).toBe(200);
    const updatedProduct = (
      (await updatedCatalog.json()) as {
        product: {
          name: string;
          specificationVersion: number;
          priceVersion: number;
        };
      }
    ).product;
    expect(updatedProduct.name).toContain("目录已修改");
    expect(updatedProduct.specificationVersion).toBe(2);
    expect(updatedProduct.priceVersion).toBe(2);

    await salesPage.reload({ waitUntil: "networkidle" });
    await reviewerPage.reload({ waitUntil: "networkidle" });
    for (const page of [salesPage, reviewerPage]) {
      const cardA = page
        .locator('[data-quote-selection-basis="AVAILABLE"]')
        .locator(
          `[data-quote-selection-candidate="${productAId}"]`,
        );
      await expect(cardA).toBeVisible();
      await expect(cardA).toHaveAttribute(
        "data-quote-selection-specification-version",
        "1",
      );
      await expect(cardA).toHaveAttribute(
        "data-quote-selection-price-scope",
        "WHOLE_ITEM",
      );
      await expect(cardA).toContainText("规格版本 v1");
      await expect(cardA).not.toContainText("规格版本 v2");
      await expect(cardA).not.toContainText(
        "设备价（未含安装及整项费用）",
      );
    }
    await salesPage
      .locator('[data-quote-selection-basis="AVAILABLE"]')
      .screenshot({
        path: path.join(
          screenshotRoot,
          "03-sales-basis-after-catalog-change-390.png",
        ),
      });

    // Legacy snapshot: no configurationCode and a historical project price.
    const legacyProject = await createConfirmedProject(
      customerContext.request,
      legacyProjectName,
    );
    const baseSelectionResponse =
      await customerContext.request.post(
        `/api/projects/${legacyProject.projectId}/selection-runs`,
        {
          data: {
            requirementVersion: legacyProject.requirementVersion,
          },
        },
      );
    expect(
      baseSelectionResponse.status(),
      await baseSelectionResponse.text(),
    ).toBe(201);
    const baseSelectionRunId = (
      (await baseSelectionResponse.json()) as {
        run: { id: string };
      }
    ).run.id;
    const baseSelectionRun =
      await ownerPrisma.selectionRun.findUniqueOrThrow({
        where: { id: baseSelectionRunId },
      });
    const legacyProducts = candidateProductsInSnapshot(
      baseSelectionRun.outputSnapshot,
    );
    expect(
      legacyProducts.some(
        (product) => product.productId === productBId,
      ),
    ).toBe(true);
    const noLinkProduct = legacyProducts.find(
      (product) =>
        typeof product.productId === "string" &&
        product.productId !== productBId &&
        product.verificationStatus === "DEMO_MOCK",
    );
    if (
      !noLinkProduct ||
      typeof noLinkProduct.productId !== "string"
    ) {
      throw new Error(
        "Legacy snapshot fixture requires a second demo candidate without a source URL",
      );
    }
    const noLinkProductId = noLinkProduct.productId;
    const noLinkSource =
      "历史项目公开价：设备费510,000元，安装费60,000元，投标总额7,980,000元；无可用链接";
    const legacyTargets: LegacyPriceTarget[] = [
      { productId: productBId, sourceText: legacySource },
      { productId: noLinkProductId, sourceText: noLinkSource },
    ];
    const legacyInput = transformLegacySnapshot(
      baseSelectionRun.inputSnapshot,
      legacyTargets,
    );
    const legacyOutput = transformLegacySnapshot(
      baseSelectionRun.outputSnapshot,
      legacyTargets,
    );
    const legacyRunId = randomUUID();
    await ownerPrisma.$executeRaw`
      INSERT INTO "selection_run"
        ("id", "projectId", "requirementId", "requirementProjectId",
         "createdById", "rulesVersion", "status", "inputSnapshot",
         "outputSnapshot", "createdAt")
      VALUES
        (${legacyRunId}, ${legacyProject.projectId},
         ${legacyProject.requirementId}, ${legacyProject.projectId},
         ${customerUserId}, ${baseSelectionRun.rulesVersion},
         'COMPLETED'::"SelectionRunStatus",
         ${JSON.stringify(legacyInput)}::jsonb,
         ${JSON.stringify(legacyOutput)}::jsonb,
         NOW() + INTERVAL '1 second')
    `;
    const legacyHandoffId = await createSalesHandoff(
      customerContext.request,
      legacyProject.projectId,
    );
    const legacyHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: legacyHandoffId },
        select: { boundSelectionRunId: true },
      });
    expect(legacyHandoff.boundSelectionRunId).toBe(legacyRunId);

    await assignSalesAndReviewer(adminRequest, {
      projectId: legacyProject.projectId,
      handoffId: legacyHandoffId,
      salesUserId,
      reviewerUserId,
    });
    const legacyQuote = await createAndSubmitQuote(
      salesContext.request,
      {
        projectId: legacyProject.projectId,
        handoffId: legacyHandoffId,
        scope: `DEMO_MOCK 旧快照历史项目价报价范围 ${suffix}`,
      },
    );
    const legacyQuoteVersion =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: legacyQuote.versionId },
        select: { totalAmountMinor: true, draftId: true },
      });
    expect(legacyQuoteVersion.totalAmountMinor).toBe(51_000_000);
    const legacyDraft =
      await ownerPrisma.quotationDraft.findUniqueOrThrow({
        where: { id: legacyQuoteVersion.draftId },
        select: { selectionRunId: true },
      });
    expect(legacyDraft.selectionRunId).toBe(legacyRunId);

    await salesPage.goto(
      `/admin/sales/${legacyHandoffId}/quote?projectId=${legacyProject.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expectSafeHistoricalSourceBasis(salesPage, {
      productId: productBId,
      noLinkProductId,
      expectedSourceUrl: legacySourceUrl,
    });
    const legacySalesBasis = salesPage.locator(
      '[data-quote-selection-basis="AVAILABLE"]',
    );
    await expect(legacySalesBasis).not.toContainText(configACode);
    await expect(legacySalesBasis).not.toContainText(configBCode);
    await expect(
      salesPage.locator("#quote-draft-form"),
    ).toContainText("¥510,000.00");
    await legacySalesBasis.screenshot({
      path: path.join(
        screenshotRoot,
        "04-legacy-snapshot-sales-basis-390.png",
      ),
    });

    await reviewerPage.goto(
      `/admin/quote-reviews/${legacyQuote.versionId}?projectId=${legacyProject.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expectSafeHistoricalSourceBasis(reviewerPage, {
      productId: productBId,
      noLinkProductId,
      expectedSourceUrl: legacySourceUrl,
    });
    const legacyReviewerBasis = reviewerPage.locator(
      '[data-quote-selection-basis="AVAILABLE"]',
    );
    await expect(reviewerPage.locator("body")).toContainText(
      "¥510,000.00",
    );
    await legacyReviewerBasis.screenshot({
      path: path.join(
        screenshotRoot,
        "05-legacy-snapshot-reviewer-basis-390.png",
      ),
    });
    const legacyQuoteVersionAfter =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: legacyQuote.versionId },
        select: { totalAmountMinor: true },
      });
    expect(legacyQuoteVersionAfter.totalAmountMinor).toBe(51_000_000);

    console.log(
      JSON.stringify({
        event: "QUOTE_SELECTION_BASIS_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId: fixture.projectId,
        legacyProjectId: legacyProject.projectId,
        selectionRunId: selectionRun.id,
        legacySelectionRunId: legacyRunId,
        productIds: { configA: productAId, configB: productBId },
        configurations: [configACode, configBCode],
        quoteTotalMinor: 51_000_000,
        screenshots: [
          "01-sales-quote-selection-basis-390.png",
          "02-reviewer-quote-selection-basis-390.png",
          "03-sales-basis-after-catalog-change-390.png",
          "04-legacy-snapshot-sales-basis-390.png",
          "05-legacy-snapshot-reviewer-basis-390.png",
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
