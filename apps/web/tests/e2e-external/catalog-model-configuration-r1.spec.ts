import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import type { ProductCreateInput } from "@elevator/contracts";
import {
  expect,
  test,
  type Browser,
  type Page,
} from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function verifyIsolatedTarget(
  ownerDatabaseUrl: string,
): Promise<void> {
  const result = await verifyTriRoleTarget({
    ownerDatabaseUrl,
    webDatabaseUrl: requiredEnv("TRI_ROLE_WEB_DATABASE_URL"),
    workerDatabaseUrl:
      process.env.TRI_ROLE_WORKER_DATABASE_URL?.trim() || null,
    expectedDatabaseName: requiredEnv(
      "TRI_ROLE_EXPECTED_DATABASE_NAME",
    ),
    expectedMarker: requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
    forbiddenDatabaseNames: requiredEnv(
      "TRI_ROLE_FORBIDDEN_DATABASES",
    )
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    expectedWebRole: requiredEnv(
      "TRI_ROLE_EXPECTED_WEB_ROLE",
    ),
    expectedWorkerRole:
      process.env.TRI_ROLE_EXPECTED_WORKER_ROLE?.trim() || null,
  });
  expect(result.web.databaseRole).toBe(
    requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
  );
  expect(result.owner.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
  expect(result.web.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
}

async function fillLogin(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", {
    name: "登录",
    exact: true,
  }).click();
  await expect(page).toHaveURL(/\/(?:projects|admin)(?:\/|$)/);
}

async function createCatalogProduct(
  page: Page,
  input: ProductCreateInput,
): Promise<string> {
  const response = await page.request.post(
    "/api/admin/catalog/products",
    { data: input },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { productId: string }).productId;
}

interface AdminProductView {
  productId: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  verificationStatus: string;
  candidateVersion: string;
  specificationVersion: number;
  priceVersion: number | null;
  specification: {
    maxTravelM?: number;
  };
  price?: {
    wholeItemPriceAmount?: number;
  };
}

async function getCatalogProduct(
  page: Page,
  productId: string,
): Promise<AdminProductView> {
  const response = await page.request.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { product: AdminProductView }).product;
}

async function reviewProduct(
  page: Page,
  productId: string,
  note: string,
): Promise<void> {
  const product = await getCatalogProduct(page, productId);
  const response = await page.request.post(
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

async function createConfirmedProject(
  page: Page,
  suffix: string,
): Promise<{
  projectId: string;
  requirement: { id: string; version: number };
}> {
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: `DEMO_MOCK 同型号多配置验收 ${suffix}`,
      address:
        "广东省广州市越秀区 DEMO_MOCK 同型号多配置合成地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as {
      project: { id: string };
    }
  ).project.id;
  const conversationResponse = await page.request.post(
    `/api/projects/${projectId}/advisor/conversations`,
    {
      data: {
        installationScenario: "OLD_BUILDING_ADDITION",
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
  const messageResponse = await page.request.post(
    `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
    {
      data: {
        content:
          "广州住宅旧楼加装，6层，实际5站，层高2.75米，预算60万，外装不允许，需要轮椅通行。",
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
  const patched = await page.request.patch(
    `/api/projects/${projectId}/requirements`,
    {
      data: {
        expectedVersion: draft.version,
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        buildingType: "住宅",
        floorCount: 6,
        stopCount: 5,
        floorHeight: 2.75,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        wheelchairAccessRequired: true,
        clearFields: ["buildingHeight"],
      },
    },
  );
  expect(patched.status(), await patched.text()).toBe(200);
  const editable = (
    (await patched.json()) as {
      requirement: { version: number };
    }
  ).requirement;
  const confirmed = await page.request.post(
    `/api/projects/${projectId}/requirements/confirm`,
    { data: { expectedVersion: editable.version } },
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  const requirement = (
    (await confirmed.json()) as {
      requirement: { id: string; version: number };
    }
  ).requirement;
  return { projectId, requirement };
}

interface SelectionCandidateView {
  product: {
    productId: string;
    modelCode: string;
    configurationCode?: string;
    specificationVersion?: number;
  };
  budgetAssessment: string;
  recommendationType: string;
}

interface SelectionRunView {
  id: string;
  result: {
    recommendations: SelectionCandidateView[];
    alternatives: SelectionCandidateView[];
    improvementCandidates: SelectionCandidateView[];
    overBudgetCandidates?: SelectionCandidateView[];
    budgetUnknownCandidates?: SelectionCandidateView[];
    unknownCandidates?: SelectionCandidateView[];
    unmetCandidates?: SelectionCandidateView[];
  };
}

function allSelectionCandidates(
  result: SelectionRunView["result"],
): SelectionCandidateView[] {
  return [
    ...result.recommendations,
    ...result.alternatives,
    ...result.improvementCandidates,
    ...(result.overBudgetCandidates ?? []),
    ...(result.budgetUnknownCandidates ?? []),
    ...(result.unknownCandidates ?? []),
    ...(result.unmetCandidates ?? []),
  ];
}

function findSelectionCandidate(
  run: SelectionRunView,
  productId: string,
): SelectionCandidateView | undefined {
  return allSelectionCandidates(run.result).find(
    (candidate) => candidate.product.productId === productId,
  );
}

async function runSelection(
  page: Page,
  projectId: string,
  requirementVersion: number,
): Promise<SelectionRunView> {
  const response = await page.request.post(
    `/api/projects/${projectId}/selection-runs`,
    { data: { requirementVersion } },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { run: SelectionRunView }).run;
}

function snapshotProductConfiguration(
  snapshot: unknown,
  productId: string,
): string | null {
  if (typeof snapshot !== "object" || snapshot === null) {
    return null;
  }
  const products = (snapshot as Record<string, unknown>).products;
  if (!Array.isArray(products)) {
    return null;
  }
  const entry = products.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as Record<string, unknown>).productId === productId,
  );
  if (typeof entry !== "object" || entry === null) {
    return null;
  }
  const configurationCode = (
    entry as Record<string, unknown>
  ).configurationCode;
  return typeof configurationCode === "string"
    ? configurationCode
    : null;
}

function sameModelConfiguration(input: {
  suffix: string;
  modelCode: string;
  configurationCode: string;
  name: string;
  wholeItemPriceAmount: number;
  equipmentPriceAmount: number;
}): ProductCreateInput {
  return {
    manufacturerName: "SYNTHETIC_E2E 同型号多配置厂商",
    brandName: "SYNTHETIC_E2E 双配置品牌",
    modelCode: input.modelCode,
    configurationCode: input.configurationCode,
    name: input.name,
    description:
      `SYNTHETIC_E2E 同型号多配置验收（非真实厂家资料或报价）：` +
      `型号 ${input.modelCode}，配置 ${input.configurationCode}。`,
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 合成公开来源（非真实资料）；来源日期：2024-05-09；` +
      `https://example.invalid/same-model-source-${input.suffix}-${input.configurationCode}`,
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
        `2024-05-09；https://example.invalid/same-model-price-${input.suffix}`,
    },
  };
}

test("same-model configurations stay distinct through review, edit and customer selection at 390px", async ({
  browser,
}: {
  browser: Browser;
}) => {
  test.setTimeout(600_000);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      path.join(
        process.cwd(),
        "test-results/catalog-model-configuration-r1",
      ),
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  await verifyIsolatedTarget(ownerDatabaseUrl);
  const prisma = new PrismaClient({
    datasources: {
      db: { url: ownerDatabaseUrl },
    },
  });
  const adminContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });

  try {
    const adminPage = await adminContext.newPage();
    const customerPage = await customerContext.newPage();
    await fillLogin(adminPage, adminUsername, adminPassword);
    await fillLogin(customerPage, customerUsername, customerPassword);

    const suffix = Date.now().toString(36);
    const modelCode = `R630-DUAL-${suffix}`;
    const configACode = "630KG-1.0MPS-MRL-8STOP-A";
    const configBCode = "630KG-1.0MPS-MRL-8STOP-B";
    const configAInput = sameModelConfiguration({
      suffix,
      modelCode,
      configurationCode: configACode,
      name: "SYNTHETIC_E2E 同型号配置 A",
      wholeItemPriceAmount: 590_000,
      equipmentPriceAmount: 530_000,
    });
    const configBInput = sameModelConfiguration({
      suffix,
      modelCode,
      configurationCode: configBCode,
      name: "SYNTHETIC_E2E 同型号配置 B",
      wholeItemPriceAmount: 595_000,
      equipmentPriceAmount: 535_000,
    });
    const { projectId, requirement } =
      await createConfirmedProject(customerPage, suffix);

    const productAId = await createCatalogProduct(
      adminPage,
      configAInput,
    );
    const productBId = await createCatalogProduct(
      adminPage,
      configBInput,
    );
    expect(productAId).not.toBe(productBId);

    const productABeforeDuplicate = await getCatalogProduct(
      adminPage,
      productAId,
    );
    const duplicateResponse = await adminPage.request.post(
      "/api/admin/catalog/products",
      { data: configAInput },
    );
    expect(
      duplicateResponse.status(),
      await duplicateResponse.text(),
    ).toBe(409);
    const duplicateBody = (await duplicateResponse.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(duplicateBody.error).toMatchObject({
      code: "CATALOG_CONFIGURATION_DUPLICATE",
    });
    expect(duplicateBody.error?.message).toContain("已存在");
    expect(duplicateBody.error?.message).toContain(
      "未覆盖已有资料",
    );
    const productAAfterDuplicate = await getCatalogProduct(
      adminPage,
      productAId,
    );
    expect(productAAfterDuplicate).toMatchObject({
      productId: productAId,
      modelCode,
      configurationCode: configACode,
      name: productABeforeDuplicate.name,
      verificationStatus: "UNVERIFIED",
      specificationVersion: 1,
      priceVersion: 1,
    });
    expect(productAAfterDuplicate.specification.maxTravelM).toBe(
      productABeforeDuplicate.specification.maxTravelM,
    );
    expect(
      productAAfterDuplicate.price?.wholeItemPriceAmount,
    ).toBe(productABeforeDuplicate.price?.wholeItemPriceAmount);

    const adminProductsResponse = await adminPage.request.get(
      "/api/admin/catalog/products",
    );
    expect(adminProductsResponse.status()).toBe(200);
    const adminProducts = (await adminProductsResponse.json()) as {
      products: Array<{
        productId: string;
        modelCode: string;
        configurationCode: string;
      }>;
    };
    const sameModelProducts = adminProducts.products.filter(
      (product) => product.modelCode === modelCode,
    );
    expect(
      sameModelProducts.map((product) => product.configurationCode),
    ).toEqual(
      expect.arrayContaining([configACode, configBCode]),
    );
    expect(sameModelProducts).toHaveLength(2);

    await reviewProduct(
      adminPage,
      productAId,
      "同型号配置 A 审核通过。",
    );
    await reviewProduct(
      adminPage,
      productBId,
      "同型号配置 B 审核通过。",
    );
    const reviewedA = await getCatalogProduct(
      adminPage,
      productAId,
    );
    expect(reviewedA).toMatchObject({
      productId: productAId,
      configurationCode: configACode,
      verificationStatus: "VERIFIED",
      specificationVersion: 1,
    });
    const reviewedB = await getCatalogProduct(
      adminPage,
      productBId,
    );
    expect(reviewedB).toMatchObject({
      productId: productBId,
      configurationCode: configBCode,
      verificationStatus: "VERIFIED",
      specificationVersion: 1,
    });

    await adminPage.goto("/admin/products", {
      waitUntil: "networkidle",
    });
    const adminRowsForModel = adminPage
      .locator("tr")
      .filter({
        has: adminPage.getByRole("link", {
          name: modelCode,
          exact: true,
        }),
      });
    const adminRowA = adminRowsForModel.filter({
      hasText: `配置 ${configACode}`,
    });
    const adminRowB = adminRowsForModel.filter({
      hasText: `配置 ${configBCode}`,
    });
    await expect(adminRowsForModel).toHaveCount(2);
    await expect(adminRowA).toHaveCount(1);
    await expect(
      adminRowA.getByText(`配置 ${configACode}`, {
        exact: true,
      }),
    ).toBeVisible();
    await expect(adminRowB).toHaveCount(1);
    await expect(
      adminRowB.getByText(`配置 ${configBCode}`, {
        exact: true,
      }),
    ).toBeVisible();

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(modelCode)}`,
      { waitUntil: "networkidle" },
    );
    const catalogA = customerPage.locator(
      `[data-catalog-product-id="${productAId}"]`,
    );
    const catalogB = customerPage.locator(
      `[data-catalog-product-id="${productBId}"]`,
    );
    await expect(catalogA).toBeVisible();
    await expect(catalogB).toBeVisible();
    await expect(catalogA).toHaveAttribute(
      "data-catalog-configuration-code",
      configACode,
    );
    await expect(catalogB).toHaveAttribute(
      "data-catalog-configuration-code",
      configBCode,
    );
    await expect(catalogA).toContainText(`配置：${configACode}`);
    await expect(catalogB).toContainText(`配置：${configBCode}`);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "01-same-model-catalog-two-configs-390.png",
      ),
      fullPage: true,
    });

    const initialRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    expect(findSelectionCandidate(initialRun, productAId)).toMatchObject({
      product: {
        productId: productAId,
        modelCode,
        configurationCode: configACode,
        specificationVersion: 1,
      },
    });
    expect(findSelectionCandidate(initialRun, productBId)).toMatchObject({
      product: {
        productId: productBId,
        modelCode,
        configurationCode: configBCode,
        specificationVersion: 1,
      },
    });
    const initialRecommendations =
      await prisma.selectionRecommendation.findMany({
        where: { selectionRunId: initialRun.id },
        select: { productId: true, specVersion: true },
      });
    expect(initialRecommendations).toEqual(
      expect.arrayContaining([
        { productId: productAId, specVersion: 1 },
        { productId: productBId, specVersion: 1 },
      ]),
    );
    const initialSnapshot = await prisma.selectionRun.findUnique({
      where: { id: initialRun.id },
      select: { inputSnapshot: true },
    });
    expect(
      snapshotProductConfiguration(
        initialSnapshot?.inputSnapshot,
        productAId,
      ),
    ).toBe(configACode);
    expect(
      snapshotProductConfiguration(
        initialSnapshot?.inputSnapshot,
        productBId,
      ),
    ).toBe(configBCode);

    await adminPage.goto(`/admin/products/${productBId}`, {
      waitUntil: "networkidle",
    });
    await adminPage
      .locator("[data-public-source-edit-section] summary")
      .click();
    const editForm = adminPage.locator(
      "[data-public-source-edit-form]",
    );
    await expect(editForm).toBeVisible();
    await editForm
      .getByRole("spinbutton", {
        name: "最大行程 m",
        exact: true,
      })
      .fill("31");
    await editForm
      .getByRole("button", {
        name: "保存修改并退回待审核",
      })
      .click();
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="UNVERIFIED"]',
      ),
    ).toBeVisible();
    await expect(
      adminPage.locator("[data-public-candidate-version]"),
    ).toHaveText("spec-2:price-2");

    const productAAfterEdit = await getCatalogProduct(
      adminPage,
      productAId,
    );
    const productBAfterEdit = await getCatalogProduct(
      adminPage,
      productBId,
    );
    expect(productAAfterEdit).toMatchObject({
      productId: productAId,
      configurationCode: configACode,
      verificationStatus: "VERIFIED",
      specificationVersion: 1,
    });
    expect(productBAfterEdit).toMatchObject({
      productId: productBId,
      configurationCode: configBCode,
      verificationStatus: "UNVERIFIED",
      specificationVersion: 2,
      priceVersion: 2,
      specification: { maxTravelM: 31 },
    });

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(modelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productAId}"]`,
      ),
    ).toBeVisible();
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productBId}"]`,
      ),
    ).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "02-same-model-edit-invalidates-only-b-390.png",
      ),
      fullPage: true,
    });

    const afterEditRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    expect(findSelectionCandidate(afterEditRun, productAId)).toBeDefined();
    expect(findSelectionCandidate(afterEditRun, productBId)).toBeUndefined();
    const afterEditRecommendations =
      await prisma.selectionRecommendation.findMany({
        where: { selectionRunId: afterEditRun.id },
        select: { productId: true, specVersion: true },
      });
    expect(afterEditRecommendations).toEqual(
      expect.arrayContaining([
        { productId: productAId, specVersion: 1 },
      ]),
    );
    expect(
      afterEditRecommendations.some(
        (row) => row.productId === productBId,
      ),
    ).toBe(false);

    await expect(
      adminPage.locator(
        '[data-public-candidate-status="UNVERIFIED"]',
      ),
    ).toBeVisible();
    await expect(
      adminPage.locator(
        '[data-review-candidate-version="spec-2:price-2"]',
      ),
    ).toBeVisible();
    const reviewForm = adminPage.locator(
      "[data-product-review-form]",
    );
    await reviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await reviewForm
      .getByLabel("审核说明", { exact: true })
      .fill("同型号配置 B 修订后复审通过。");
    await reviewForm
      .getByRole("button", { name: "提交人工审核" })
      .click();
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="VERIFIED"]',
      ),
    ).toBeVisible();

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(modelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productAId}"]`,
      ),
    ).toBeVisible();
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productBId}"]`,
      ),
    ).toBeVisible();

    const finalRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    expect(findSelectionCandidate(finalRun, productAId)).toMatchObject({
      product: {
        productId: productAId,
        configurationCode: configACode,
        specificationVersion: 1,
      },
    });
    expect(findSelectionCandidate(finalRun, productBId)).toMatchObject({
      product: {
        productId: productBId,
        configurationCode: configBCode,
        specificationVersion: 2,
      },
    });
    const finalRecommendations =
      await prisma.selectionRecommendation.findMany({
        where: { selectionRunId: finalRun.id },
        select: { productId: true, specVersion: true },
      });
    expect(finalRecommendations).toEqual(
      expect.arrayContaining([
        { productId: productAId, specVersion: 1 },
        { productId: productBId, specVersion: 2 },
      ]),
    );
    const finalSnapshot = await prisma.selectionRun.findUnique({
      where: { id: finalRun.id },
      select: { inputSnapshot: true },
    });
    expect(
      snapshotProductConfiguration(
        finalSnapshot?.inputSnapshot,
        productBId,
      ),
    ).toBe(configBCode);

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    await openCustomerSelectionDetails(customerPage, finalRun.id);
    const finalRunSection = customerPage.locator(
      `[data-selection-run-id="${finalRun.id}"]`,
    );
    await expect(finalRunSection).toBeVisible();
    const finalCardA = finalRunSection.locator(
      `[data-selection-candidate="${productAId}"]`,
    );
    const finalCardB = finalRunSection.locator(
      `[data-selection-candidate="${productBId}"]`,
    );
    await expect(finalCardA).toBeVisible();
    await expect(finalCardB).toBeVisible();
    await expect(finalCardA).toHaveAttribute(
      "data-selection-configuration-code",
      configACode,
    );
    await expect(finalCardB).toHaveAttribute(
      "data-selection-configuration-code",
      configBCode,
    );
    await expect(finalCardA).toContainText(`配置 ${configACode}`);
    await expect(finalCardB).toContainText(`配置 ${configBCode}`);
    await finalCardB.scrollIntoViewIfNeeded();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "03-same-model-final-selection-390.png",
      ),
    });
    await finalCardA.screenshot({
      path: path.join(
        screenshotRoot,
        "03a-config-a-card-390.png",
      ),
    });
    await finalCardB.screenshot({
      path: path.join(
        screenshotRoot,
        "03b-config-b-card-390.png",
      ),
    });

    console.log(
      JSON.stringify({
        event: "CATALOG_MODEL_CONFIGURATION_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId,
        modelCode,
        configurations: [configACode, configBCode],
        productIds: {
          configA: productAId,
          configB: productBId,
        },
        initialSelectionRunId: initialRun.id,
        afterEditSelectionRunId: afterEditRun.id,
        finalSelectionRunId: finalRun.id,
        screenshots: [
          "01-same-model-catalog-two-configs-390.png",
          "02-same-model-edit-invalidates-only-b-390.png",
          "03-same-model-final-selection-390.png",
          "03a-config-a-card-390.png",
          "03b-config-b-card-390.png",
        ],
      }),
    );
  } finally {
    await prisma.$disconnect();
    await adminContext.close();
    await customerContext.close();
  }
});
