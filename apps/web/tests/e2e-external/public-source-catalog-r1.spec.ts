import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type Browser,
  type Page,
} from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";
import { PUBLIC_SOURCE_CATALOG_R1 } from "../fixtures/public-source-catalog-r1";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function verifyIsolatedTarget(ownerDatabaseUrl: string): Promise<void> {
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
    expectedWebRole: requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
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

async function createProduct(
  page: Page,
  input: (typeof PUBLIC_SOURCE_CATALOG_R1)[number]["create"],
  modelSuffix: string,
): Promise<string> {
  const response = await page.request.post(
    "/api/admin/catalog/products",
    {
      data: {
        ...input,
        modelCode: `${input.modelCode}-${modelSuffix}`,
      },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { productId: string }).productId;
}

async function reviewProduct(
  page: Page,
  productId: string,
  decision: "VERIFIED" | "UNVERIFIED" | "EXPIRED",
  note: string,
): Promise<void> {
  const productResponse = await page.request.get(
    `/api/admin/catalog/products/${productId}`,
  );
  expect(
    productResponse.status(),
    await productResponse.text(),
  ).toBe(200);
  const candidateVersion = (
    (await productResponse.json()) as {
      product: { candidateVersion: string };
    }
  ).product.candidateVersion;
  const response = await page.request.post(
    `/api/admin/catalog/products/${productId}/review`,
    { data: { decision, note, candidateVersion } },
  );
  expect(response.status(), await response.text()).toBe(200);
}

type CatalogCreateFixture = (typeof PUBLIC_SOURCE_CATALOG_R1)[number]["create"];

interface SelectionCandidateView {
  product: {
    productId: string;
    specification: {
      maxTravelM?: number;
      maxStops?: number;
    };
  };
  budgetAssessment: string;
  recommendationType: string;
  budgetComparison?: {
    totalPriceStatus?: string;
    totalPriceReason?: string;
    priceScope?: string;
    priceRegion?: string;
    equipmentPriceAmount?: number;
    installationFeeAmount?: number;
    wholeItemPriceAmount?: number;
    totalAmount?: number;
    worthComparing?: boolean;
  };
  requirementResolution?: {
    requirementCoverageStatus?: string;
  };
}

interface SelectionRunView {
  id: string;
  requirementId: string;
  rulesVersion: string;
  result: {
    recommendations: SelectionCandidateView[];
    alternatives: SelectionCandidateView[];
    improvementCandidates: SelectionCandidateView[];
    overBudgetCandidates?: SelectionCandidateView[];
    budgetUnknownCandidates?: SelectionCandidateView[];
    unknownCandidates?: SelectionCandidateView[];
    unmetCandidates?: SelectionCandidateView[];
    excludedCandidates?: Array<{
      product: { productId: string };
    }>;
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

function selectionRunContainsProduct(
  run: SelectionRunView,
  productId: string,
): boolean {
  return Boolean(
    findSelectionCandidate(run, productId) ||
      run.result.excludedCandidates?.some(
        (candidate) => candidate.product.productId === productId,
      ),
  );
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
      name: `DEMO_MOCK 广州旧楼公开资料选型 ${suffix}`,
      address:
        "广东省广州市越秀区 DEMO_MOCK 合成地址（公开资料验收）",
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

async function listSelectionRuns(
  page: Page,
  projectId: string,
): Promise<SelectionRunView[]> {
  const response = await page.request.get(
    `/api/projects/${projectId}/selection-runs`,
  );
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { runs: SelectionRunView[] }).runs;
}

function syntheticHistoricalCandidate(
  suffix: string,
): CatalogCreateFixture {
  return {
    manufacturerName: "SYNTHETIC_E2E 历史价验证厂商",
    brandName: "SYNTHETIC_E2E 合成品牌",
    modelCode: "SYNTHETIC-HIST",
    configurationCode: "HIST-630KG-MRL-8STOP",
    name: "SYNTHETIC_E2E 完整规格历史项目价候选",
    description:
      "SYNTHETIC_E2E 合成验证资料（非真实厂家资料或报价）：规格完整，仅用于验证浙江省衢州市历史项目公开价不会参与广州当前项目的预算判断。",
    applicableScenarios: ["OLD_BUILDING_ADDITION"],
    verificationStatus: "UNVERIFIED",
    sourceReference:
      `SYNTHETIC_E2E 合成公开来源（非真实资料）；来源日期：2024-05-09；` +
      `https://example.invalid/synthetic-historical-source-${suffix}`,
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
        "SYNTHETIC_E2E 合成轮椅配置来源（非真实资料）",
    },
    price: {
      minimumAmount: 570_000,
      maximumAmount: 570_000,
      equipmentPriceAmount: 510_000,
      installationFeeAmount: 60_000,
      wholeItemPriceAmount: 570_000,
      priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
      priceEvidenceConflict: false,
      currency: "CNY",
      region: "浙江省衢州市",
      validityStatus: "VALID",
      sourceReference:
        `SYNTHETIC_E2E 历史项目公开价（非当前可比报价）：` +
        `浙江省衢州市合成历史项目；设备费510,000元/台+安装费60,000元/台=570,000元/台；` +
        `来源日期：2024-05-09；` +
        `https://example.invalid/synthetic-historical-price-${suffix}`,
    },
  };
}

test("public source catalog moves through human review, candidate directory and selection basis at 390px", async ({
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
        "test-results/public-source-catalog-r1",
      ),
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  await verifyIsolatedTarget(ownerDatabaseUrl);

  const suffix = Date.now().toString(36);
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

    const [xioFixture, koneFixture, hitachiFixture, klwFixture, klksFixture] =
      PUBLIC_SOURCE_CATALOG_R1;
    if (
      !xioFixture ||
      !koneFixture ||
      !hitachiFixture ||
      !klwFixture ||
      !klksFixture
    ) {
      throw new Error("PUBLIC_SOURCE_FIXTURES_INCOMPLETE");
    }

    const xioId = await createProduct(
      adminPage,
      xioFixture.create,
      suffix,
    );
    const xioVersionResponse = await adminPage.request.get(
      `/api/admin/catalog/products/${xioId}`,
    );
    expect(xioVersionResponse.status()).toBe(200);
    const xioCandidateVersion = (
      (await xioVersionResponse.json()) as {
        product: { candidateVersion: string };
      }
    ).product.candidateVersion;
    const customerReviewAttempt =
      await customerPage.request.post(
        `/api/admin/catalog/products/${xioId}/review`,
        {
          data: {
            decision: "VERIFIED",
            note: "合成越权审核尝试，应被拒绝。",
            candidateVersion: xioCandidateVersion,
          },
        },
      );
    expect(
      customerReviewAttempt.status(),
      await customerReviewAttempt.text(),
    ).toBe(403);
    await adminPage.goto(`/admin/products/${xioId}`, {
      waitUntil: "networkidle",
    });
    const xioSummary = adminPage.locator(
      "[data-public-candidate-summary]",
    );
    await expect(xioSummary).toBeVisible();
    await expect(
      adminPage.getByText("正在加载管理端数据…"),
    ).toHaveCount(0);
    await expect(xioSummary).toContainText("西奥");
    await expect(xioSummary).toContainText("Xmodel 3");
    await expect(xioSummary).toContainText("630");
    await expect(xioSummary).toContainText("浙江省衢州市");
    await expect(xioSummary).toContainText("¥510,000");
    await expect(xioSummary).toContainText("¥60,000");
    await expect(xioSummary).toContainText("¥570,000");
    await expect(xioSummary).toContainText("待核实");
    await expect(xioSummary).toContainText("有来源支持");
    await expect(xioSummary).toContainText("ccgp.gov.cn");
    await expect(xioSummary).toContainText("报价文件第3页");
    await expect(xioSummary).toContainText(
      "不参与当前预算对照",
    );
    await expect(xioSummary).toContainText(
      "不直接视为通用报价",
    );

    await adminPage.screenshot({
      path: path.join(
        screenshotRoot,
        "01-public-source-admin-review-390.png",
      ),
      fullPage: true,
    });

    const xioReviewForm = adminPage.locator(
      "[data-product-review-form]",
    );
    await xioReviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await xioReviewForm
      .getByLabel("审核说明", { exact: true })
      .fill(xioFixture.reviewNote);
    await xioReviewForm
      .getByRole("button", { name: "提交人工审核" })
      .click();
    await expect(
      adminPage.getByText(/当前状态：已审核/),
    ).toBeVisible();

    await adminPage.goto("/admin/products");
    await adminPage
      .getByRole("link", { name: "登记公开资料候选" })
      .click();
    await expect(adminPage).toHaveURL(
      /\/admin\/products\/public-source$/,
    );
    const publicSourceForm = adminPage.locator(
      "[data-public-source-form]",
    );
    await publicSourceForm
      .getByLabel("厂商名称", { exact: true })
      .fill(hitachiFixture.create.manufacturerName);
    await publicSourceForm
      .getByLabel("品牌", { exact: true })
      .fill(hitachiFixture.create.brandName);
    await publicSourceForm
      .getByLabel("型号", { exact: true })
      .fill(`${hitachiFixture.create.modelCode}-${suffix}`);
    await publicSourceForm
      .getByLabel("配置标识", { exact: true })
      .fill(hitachiFixture.create.configurationCode);
    await publicSourceForm
      .getByLabel("产品名称", { exact: true })
      .fill(hitachiFixture.create.name);
    await publicSourceForm
      .getByLabel("来源链接", { exact: true })
      .fill(hitachiFixture.sourceUrl);
    await publicSourceForm
      .getByLabel("来源日期", { exact: true })
      .fill(hitachiFixture.sourceDate);
    await publicSourceForm
      .getByLabel("适用条件 / 说明", { exact: true })
      .fill(hitachiFixture.create.description ?? "");
    await expect(
      publicSourceForm.getByRole("checkbox", {
        name: /旧楼加装/,
      }),
    ).toBeChecked();
    await adminPage.screenshot({
      path: path.join(
        screenshotRoot,
        "02-public-source-entry-form-390.png",
      ),
      fullPage: true,
    });
    await publicSourceForm
      .getByRole("button", {
        name: "保存为待审核公开资料候选",
      })
      .click();
    await expect(adminPage).toHaveURL(
      /\/admin\/products\/[0-9a-f-]+$/,
    );
    const hitachiId = adminPage.url().split("/").at(-1);
    if (!hitachiId) {
      throw new Error("HITACHI_PRODUCT_ID_MISSING");
    }
    const hitachiSummary = adminPage.locator(
      "[data-public-candidate-summary]",
    );
    await expect(hitachiSummary).toContainText("LGE-E");
    await expect(hitachiSummary).toContainText("待核实");
    await expect(hitachiSummary).toContainText(
      "hitachi-helc.com",
    );
    const hitachiReviewForm = adminPage.locator(
      "[data-product-review-form]",
    );
    await hitachiReviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await hitachiReviewForm
      .getByLabel("审核说明", { exact: true })
      .fill(hitachiFixture.reviewNote);
    await hitachiReviewForm
      .getByRole("button", { name: "提交人工审核" })
      .click();
    await expect(
      adminPage.getByText(/当前状态：已审核/),
    ).toBeVisible();

    const koneId = await createProduct(
      adminPage,
      koneFixture.create,
      suffix,
    );
    const klwId = await createProduct(
      adminPage,
      klwFixture.create,
      suffix,
    );
    const klksId = await createProduct(
      adminPage,
      klksFixture.create,
      suffix,
    );

    await reviewProduct(
      adminPage,
      koneId,
      "VERIFIED",
      koneFixture.reviewNote,
    );
    await reviewProduct(
      adminPage,
      klwId,
      "VERIFIED",
      klwFixture.reviewNote,
    );

    const { projectId, requirement: confirmedRequirement } =
      await createConfirmedProject(customerPage, suffix);

    await customerPage.goto(
      "/catalog?scenario=NEW_BUILDING_INSTALLATION",
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${klksId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${koneId}"]`,
      ),
    ).toBeVisible();
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${klwId}"]`,
      ),
    ).toBeVisible();

    await customerPage.goto(
      "/catalog?scenario=OLD_BUILDING_ADDITION",
    );
    const catalogXio = customerPage.locator(
      `[data-catalog-product-id="${xioId}"]`,
    );
    const catalogKone = customerPage.locator(
      `[data-catalog-product-id="${koneId}"]`,
    );
    const catalogHitachi = customerPage.locator(
      `[data-catalog-product-id="${hitachiId}"]`,
    );
    await expect(catalogXio).toBeVisible();
    await expect(catalogXio).toHaveAttribute(
      "data-catalog-price-scope",
      "HISTORICAL_PROJECT_WHOLE_ITEM",
    );
    await expect(catalogXio).toContainText("Xmodel 3");
    await expect(catalogXio).toContainText("待核实");
    await expect(catalogXio).toContainText("历史项目整项");
    await expect(catalogXio).toContainText("¥570,000");
    await expect(catalogXio).toContainText("浙江省衢州市");
    await expect(catalogXio).toContainText("有来源支持");
    await expect(catalogXio).toContainText("ccgp.gov.cn");
    await expect(catalogKone).toBeVisible();
    await expect(catalogKone).toContainText("系列/型号上限");
    await expect(catalogKone).toContainText(
      "不是某一单一配置",
    );
    await expect(catalogKone).toContainText("待核实");
    await expect(catalogKone).toContainText("kone.cn");
    await expect(catalogHitachi).toBeVisible();
    await expect(catalogHitachi).toContainText("LGE-E");
    await expect(catalogHitachi).toContainText("待核实");
    await expect(catalogHitachi).toContainText(
      "hitachi-helc.com",
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${klwId}"]`,
      ),
    ).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "03-public-candidate-catalog-390.png",
      ),
      fullPage: true,
    });

    await reviewProduct(
      adminPage,
      klksId,
      "VERIFIED",
      klksFixture.reviewNote,
    );
    await customerPage.goto(
      "/catalog?scenario=NEW_BUILDING_INSTALLATION",
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${klksId}"]`,
      ),
    ).toBeVisible();

    const selectionRun = await runSelection(
      customerPage,
      projectId,
      confirmedRequirement.version,
    );
    expect(selectionRun.requirementId).toBe(
      confirmedRequirement.id,
    );

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    await openCustomerSelectionDetails(customerPage);
    await expect(
      customerPage.locator('[data-selection-basis="AVAILABLE"]'),
    ).toBeVisible();
    await expect(
      customerPage.locator('[data-selection-group="unknown-spec"]'),
    ).toBeVisible();

    const xioCard = customerPage.locator(
      `[data-selection-candidate="${xioId}"]`,
    );
    await expect(xioCard).toBeVisible();
    await expect(xioCard).toHaveAttribute(
      "data-requirement-status",
      "UNKNOWN",
    );
    await expect(xioCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(xioCard).toHaveAttribute(
      "data-total-price-status",
      "UNKNOWN",
    );
    await expect(xioCard).toHaveAttribute(
      "data-price-scope",
      "HISTORICAL_PROJECT_WHOLE_ITEM",
    );
    await expect(xioCard).toContainText("630 kg");
    await expect(xioCard).toContainText("5 站");
    await expect(xioCard).toContainText("待核实");
    await expect(xioCard).toContainText("历史项目整项价");
    await expect(xioCard).toContainText(
      "不参与当前预算对照",
    );
    await expect(xioCard).toContainText("¥570,000");
    await expect(xioCard).toContainText("浙江省衢州市");
    await expect(xioCard).toContainText("ccgp.gov.cn");
    await expect(
      customerPage.locator(
        `[data-selection-group="comparable"] [data-selection-candidate="${xioId}"]`,
      ),
    ).toHaveCount(0);

    const hitachiCard = customerPage.locator(
      `[data-selection-candidate="${hitachiId}"]`,
    );
    await expect(hitachiCard).toBeVisible();
    await expect(hitachiCard).toHaveAttribute(
      "data-requirement-status",
      "UNKNOWN",
    );
    await expect(hitachiCard).toContainText("待核实");
    await expect(hitachiCard).toContainText(
      "hitachi-helc.com",
    );
    await expect(
      customerPage.locator(
        `[data-selection-group="comparable"] [data-selection-candidate="${hitachiId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      customerPage.locator(
        `[data-selection-group="unknown-spec"] [data-selection-candidate="${koneId}"]`,
      ),
    ).toBeVisible();

    await xioCard.scrollIntoViewIfNeeded();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "04-public-selection-basis-390.png",
      ),
    });
    await xioCard.screenshot({
      path: path.join(
        screenshotRoot,
        "04a-xio-candidate-390.png",
      ),
    });
    await hitachiCard.scrollIntoViewIfNeeded();
    await hitachiCard.screenshot({
      path: path.join(
        screenshotRoot,
        "04b-hitachi-candidate-390.png",
      ),
    });
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "05-public-selection-viewport-390.png",
      ),
    });
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "06-public-selection-project-full-390.png",
      ),
      fullPage: true,
    });

    console.log(
      JSON.stringify({
        event: "PUBLIC_SOURCE_CATALOG_R1_RESULT",
        status: "PASS",
        viewport: "390x844",
        sources: PUBLIC_SOURCE_CATALOG_R1.length,
        reviewedViaUi: ["xio-xmodel3-mrl-630kg-65", "hitachi-lge-e"],
        unreviewedHidden: klksId,
        projectId,
        requirementId: confirmedRequirement.id,
        requirementVersion: confirmedRequirement.version,
        selectionRunId: selectionRun.id,
        productIds: {
          xio: xioId,
          kone: koneId,
          hitachi: hitachiId,
          klw: klwId,
          klks: klksId,
        },
        screenshots: [
          "01-public-source-admin-review-390.png",
          "02-public-source-entry-form-390.png",
          "03-public-candidate-catalog-390.png",
          "04-public-selection-basis-390.png",
          "04a-xio-candidate-390.png",
          "04b-hitachi-candidate-390.png",
          "05-public-selection-viewport-390.png",
          "06-public-selection-project-full-390.png",
        ],
      }),
    );
  } finally {
    await adminContext.close();
    await customerContext.close();
  }
});

test("public catalog edits invalidate human review and historical project prices stay out of current budget at 390px", async ({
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
        "test-results/public-source-catalog-r1",
      ),
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  await verifyIsolatedTarget(ownerDatabaseUrl);

  const suffix = Date.now().toString(36);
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

    const candidate = syntheticHistoricalCandidate(suffix);
    const expectedModelCode = `${candidate.modelCode}-${suffix}`;

    const directCreate = await adminPage.request.post(
      "/api/admin/catalog/products",
      {
        data: {
          ...candidate,
          modelCode: `${candidate.modelCode}-DIRECT-${suffix}`,
          verificationStatus: "VERIFIED",
        },
      },
    );
    expect(directCreate.status(), await directCreate.text()).toBe(409);
    expect(
      (
        (await directCreate.json()) as {
          error?: { code?: string };
        }
      ).error?.code,
    ).toBe("CATALOG_REVIEW_REQUIRED");
    const adminProductsResponse = await adminPage.request.get(
      "/api/admin/catalog/products",
    );
    expect(adminProductsResponse.status()).toBe(200);
    const adminProducts = (await adminProductsResponse.json()) as {
      products: Array<{ modelCode: string }>;
    };
    expect(
      adminProducts.products.some(
        (product) =>
          product.modelCode ===
          `${candidate.modelCode}-DIRECT-${suffix}`,
      ),
    ).toBe(false);

    const productId = await createProduct(
      adminPage,
      candidate,
      suffix,
    );
    const { projectId, requirement } =
      await createConfirmedProject(customerPage, suffix);

    await adminPage.goto(`/admin/products/${productId}`, {
      waitUntil: "networkidle",
    });
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="UNVERIFIED"]',
      ),
    ).toBeVisible();
    await adminPage.screenshot({
      path: path.join(
        screenshotRoot,
        "05-unreviewed-admin-pending-390.png",
      ),
      fullPage: true,
    });
    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      customerPage.getByText("当前筛选条件下没有可展示产品。"),
    ).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "05a-unreviewed-hidden-catalog-390.png",
      ),
      fullPage: true,
    });

    const reviewForm = adminPage.locator(
      "[data-product-review-form]",
    );
    await reviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await reviewForm
      .getByLabel("审核说明", { exact: true })
      .fill(
        "SYNTHETIC_E2E 人工审核：完整规格卡片仅用于验证历史项目价不参与当前预算判断。",
      );
    await reviewForm
      .getByRole("button", { name: "提交人工审核" })
      .click();
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="VERIFIED"]',
      ),
    ).toBeVisible();

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    const catalogCard = customerPage.locator(
      `[data-catalog-product-id="${productId}"]`,
    );
    await expect(catalogCard).toBeVisible();
    await expect(catalogCard).toHaveAttribute(
      "data-catalog-price-scope",
      "HISTORICAL_PROJECT_WHOLE_ITEM",
    );
    await expect(catalogCard).toContainText("SYNTHETIC_E2E");
    await expect(catalogCard).toContainText("历史项目整项");
    await expect(catalogCard).toContainText("¥570,000");
    await expect(catalogCard).toContainText("浙江省衢州市");
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "06-reviewed-visible-catalog-390.png",
      ),
      fullPage: true,
    });

    const initialRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    const initialCandidate = findSelectionCandidate(
      initialRun,
      productId,
    );
    expect(initialCandidate).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNKNOWN_BUDGET",
      requirementResolution: {
        requirementCoverageStatus: "SATISFIED",
      },
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        priceRegion: "浙江省衢州市",
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        worthComparing: false,
      },
    });
    expect(
      initialCandidate?.budgetComparison?.totalAmount,
    ).toBeUndefined();
    expect(
      initialRun.result.recommendations.some(
        (item) => item.product.productId === productId,
      ),
    ).toBe(false);
    expect(
      initialRun.result.alternatives.some(
        (item) => item.product.productId === productId,
      ),
    ).toBe(false);
    expect(
      initialRun.result.improvementCandidates.some(
        (item) => item.product.productId === productId,
      ),
    ).toBe(false);
    expect(
      (initialRun.result.overBudgetCandidates ?? []).some(
        (item) => item.product.productId === productId,
      ),
    ).toBe(false);

    const directUpdate = await adminPage.request.patch(
      `/api/admin/catalog/products/${productId}`,
      {
        data: {
          name: candidate.name,
          description: candidate.description,
          applicableScenarios: candidate.applicableScenarios,
          verificationStatus: "VERIFIED",
          sourceReference: candidate.sourceReference,
          specification: {
            ...candidate.specification,
            maxTravelM: 31,
          },
          price: candidate.price,
        },
      },
    );
    expect(directUpdate.status(), await directUpdate.text()).toBe(409);
    expect(
      (
        (await directUpdate.json()) as {
          error?: { code?: string };
        }
      ).error?.code,
    ).toBe("CATALOG_REVIEW_REQUIRED");
    const afterRejectedUpdate = await adminPage.request.get(
      `/api/admin/catalog/products/${productId}`,
    );
    expect(afterRejectedUpdate.status()).toBe(200);
    const rejectedProduct = (await afterRejectedUpdate.json()) as {
      product: {
        verificationStatus: string;
        specification: { maxTravelM?: number };
      };
    };
    expect(rejectedProduct.product.verificationStatus).toBe(
      "VERIFIED",
    );
    expect(rejectedProduct.product.specification.maxTravelM).toBe(
      30,
    );

    await adminPage.goto(`/admin/products/${productId}`, {
      waitUntil: "networkidle",
    });
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="VERIFIED"]',
      ),
    ).toBeVisible();
    await adminPage
      .locator("[data-public-source-edit-section] summary")
      .click();
    const editForm = adminPage.locator(
      "[data-public-source-edit-form]",
    );
    await expect(editForm).toBeVisible();
    const sourceField = editForm.getByRole("textbox", {
      name: "公开来源（链接、日期、页码/表项）",
      exact: true,
    });
    const existingSource = await sourceField.inputValue();
    await sourceField.fill(
      `${existingSource}；复核编辑：来源复核更新 2026-12-20`,
    );
    await editForm
      .getByRole("spinbutton", {
        name: "最大行程 m",
        exact: true,
      })
      .fill("32");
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
    await adminPage.screenshot({
      path: path.join(
        screenshotRoot,
        "07-edited-admin-pending-390.png",
      ),
      fullPage: true,
    });

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productId}"]`,
      ),
    ).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "08-edited-hidden-catalog-390.png",
      ),
      fullPage: true,
    });

    const runsAfterEdit = await listSelectionRuns(
      customerPage,
      projectId,
    );
    const preservedRun = runsAfterEdit.find(
      (run) => run.id === initialRun.id,
    );
    expect(preservedRun).toBeDefined();
    const preservedCandidate = preservedRun
      ? findSelectionCandidate(preservedRun, productId)
      : undefined;
    expect(preservedCandidate).toMatchObject({
      product: {
        specification: {
          maxTravelM: 30,
        },
      },
      budgetComparison: {
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        wholeItemPriceAmount: 570_000,
      },
    });
    const editedRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    expect(
      selectionRunContainsProduct(editedRun, productId),
    ).toBe(false);

    await adminPage.goto(`/admin/products/${productId}`, {
      waitUntil: "networkidle",
    });
    const reReviewForm = adminPage.locator(
      "[data-product-review-form]",
    );
    await reReviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await reReviewForm
      .getByLabel("审核说明", { exact: true })
      .fill(
        "SYNTHETIC_E2E 复审通过：修改后重新人工审核；历史项目价仍不参与当前预算判断。",
      );
    await reReviewForm
      .getByRole("button", { name: "提交人工审核" })
      .click();
    await expect(
      adminPage.locator(
        '[data-public-candidate-status="VERIFIED"]',
      ),
    ).toBeVisible();

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productId}"]`,
      ),
    ).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "09-rereviewed-visible-catalog-390.png",
      ),
      fullPage: true,
    });

    const restoredRun = await runSelection(
      customerPage,
      projectId,
      requirement.version,
    );
    const restoredCandidate = findSelectionCandidate(
      restoredRun,
      productId,
    );
    expect(restoredCandidate).toMatchObject({
      product: {
        specification: {
          maxTravelM: 32,
        },
      },
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNKNOWN_BUDGET",
      requirementResolution: {
        requirementCoverageStatus: "SATISFIED",
      },
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceScope: "HISTORICAL_PROJECT_WHOLE_ITEM",
        priceRegion: "浙江省衢州市",
        equipmentPriceAmount: 510_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 570_000,
        worthComparing: false,
      },
    });
    expect(
      restoredCandidate?.budgetComparison?.totalAmount,
    ).toBeUndefined();

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    await openCustomerSelectionDetails(customerPage, restoredRun.id);
    const restoredCard = customerPage.locator(
      `[data-selection-run-id="${restoredRun.id}"] [data-selection-group="budget-unknown"] [data-selection-candidate="${productId}"]`,
    );
    await restoredCard.scrollIntoViewIfNeeded();
    await expect(restoredCard).toBeVisible();
    await expect(restoredCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(restoredCard).toHaveAttribute(
      "data-total-price-status",
      "UNKNOWN",
    );
    await expect(restoredCard).toHaveAttribute(
      "data-price-scope",
      "HISTORICAL_PROJECT_WHOLE_ITEM",
    );
    await expect(restoredCard).toContainText(
      "总预算暂不可判断",
    );
    await expect(restoredCard).toContainText("历史项目整项价");
    await expect(restoredCard).toContainText("浙江省衢州市");
    await expect(restoredCard).toContainText("¥570,000");
    await expect(restoredCard).toContainText("¥510,000");
    await expect(restoredCard).toContainText("¥60,000");
    await expect(restoredCard).not.toContainText("参考预算内");
    await expect(restoredCard).not.toContainText("超出参考预算");
    await expect(restoredCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );
    await expect(
      customerPage.locator(
        `[data-selection-run-id="${restoredRun.id}"] [data-selection-group="comparable"] [data-selection-candidate="${productId}"]`,
      ),
    ).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "10-historical-price-budget-unknown-390.png",
      ),
    });
    await restoredCard.screenshot({
      path: path.join(
        screenshotRoot,
        "10a-historical-price-card-390.png",
      ),
    });
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "11-historical-project-full-390.png",
      ),
      fullPage: true,
    });

    const auditResponse = await adminPage.request.get(
      "/api/admin/audit",
    );
    expect(auditResponse.status(), await auditResponse.text()).toBe(
      200,
    );
    const auditBody = (await auditResponse.json()) as {
      auditLogs: Array<{ action: string; objectId: string }>;
    };
    expect(
      auditBody.auditLogs.filter(
        (entry) =>
          entry.action === "catalog.product.reviewed" &&
          entry.objectId === productId,
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      auditBody.auditLogs.filter(
        (entry) =>
          entry.action === "catalog.product.updated" &&
          entry.objectId === productId,
      ).length,
    ).toBeGreaterThanOrEqual(1);

    console.log(
      JSON.stringify({
        event: "PUBLIC_SOURCE_CATALOG_R2_RESULT",
        status: "PASS",
        viewport: "390x844",
        projectId,
        requirementId: requirement.id,
        productId,
        initialSelectionRunId: initialRun.id,
        editedSelectionRunId: editedRun.id,
        restoredSelectionRunId: restoredRun.id,
        screenshots: [
          "05-unreviewed-admin-pending-390.png",
          "05a-unreviewed-hidden-catalog-390.png",
          "06-reviewed-visible-catalog-390.png",
          "07-edited-admin-pending-390.png",
          "08-edited-hidden-catalog-390.png",
          "09-rereviewed-visible-catalog-390.png",
          "10-historical-price-budget-unknown-390.png",
          "10a-historical-price-card-390.png",
          "11-historical-project-full-390.png",
        ],
      }),
    );
  } finally {
    await adminContext.close();
    await customerContext.close();
  }
});

test("review rejects a stale candidate version from an old 390px window and audits the refreshed version", async ({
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
        "test-results/public-source-catalog-r1",
      ),
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  await verifyIsolatedTarget(ownerDatabaseUrl);
  const prisma = new PrismaClient({
    datasources: {
      db: { url: ownerDatabaseUrl },
    },
  });
  const adminAContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const adminBContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });

  try {
    const pageA = await adminAContext.newPage();
    const pageB = await adminBContext.newPage();
    const customerPage = await customerContext.newPage();
    await fillLogin(pageA, adminUsername, adminPassword);
    await fillLogin(pageB, adminUsername, adminPassword);
    await fillLogin(customerPage, customerUsername, customerPassword);

    const suffix = Date.now().toString(36);
    const projectResponse = await customerPage.request.post(
      "/api/projects",
      {
        data: {
          name: `DEMO_MOCK 审核版本双窗口 ${suffix}`,
          address:
            "广东省广州市越秀区 DEMO_MOCK 合成地址（审核版本双窗口）",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      },
    );
    expect(
      projectResponse.status(),
      await projectResponse.text(),
    ).toBe(201);

    const candidate = syntheticHistoricalCandidate(suffix);
    const expectedModelCode = `${candidate.modelCode}-${suffix}`;
    const productId = await createProduct(pageB, candidate, suffix);

    await pageA.goto(`/admin/products/${productId}`, {
      waitUntil: "networkidle",
    });
    const versionA = pageA.locator(
      "[data-public-candidate-version]",
    );
    await expect(versionA).toBeVisible();
    await expect(versionA).toHaveText("spec-1:price-1");
    await expect(
      pageA.locator(
        "[data-review-candidate-version='spec-1:price-1']",
      ),
    ).toBeVisible();

    await pageB.goto(`/admin/products/${productId}`, {
      waitUntil: "networkidle",
    });
    await pageB
      .locator("[data-public-source-edit-section] summary")
      .click();
    const editFormB = pageB.locator(
      "[data-public-source-edit-form]",
    );
    await expect(editFormB).toBeVisible();
    await editFormB
      .getByRole("spinbutton", {
        name: "最大行程 m",
        exact: true,
      })
      .fill("33");
    await editFormB
      .getByRole("spinbutton", {
        name: "设备价（元）",
        exact: true,
      })
      .fill("520000");
    await editFormB
      .getByRole("spinbutton", {
        name: "整项价格（元）",
        exact: true,
      })
      .fill("580000");
    const priceSourceFieldB = editFormB.getByRole("textbox", {
      name: "价格来源说明（项目、日期、页码/表项、链接、费用范围）",
      exact: true,
    });
    const existingPriceSource =
      await priceSourceFieldB.inputValue();
    await priceSourceFieldB.fill(
      existingPriceSource
        .replace("510,000", "520,000")
        .replace("570,000", "580,000"),
    );
    await editFormB
      .getByRole("button", {
        name: "保存修改并退回待审核",
      })
      .click();
    await expect(
      pageB.locator(
        '[data-public-candidate-status="UNVERIFIED"]',
      ),
    ).toBeVisible();
    await expect(
      pageB.locator("[data-public-candidate-version]"),
    ).toHaveText("spec-2:price-2");
    await expect(versionA).toHaveText("spec-1:price-1");

    const updatedProductResponse = await pageB.request.get(
      `/api/admin/catalog/products/${productId}`,
    );
    expect(updatedProductResponse.status()).toBe(200);
    expect(
      (
        (await updatedProductResponse.json()) as {
          product: {
            verificationStatus: string;
            candidateVersion: string;
            specificationVersion: number;
            priceVersion: number | null;
            specification: { maxTravelM?: number };
            price?: { wholeItemPriceAmount?: number };
          };
        }
      ).product,
    ).toMatchObject({
      verificationStatus: "UNVERIFIED",
      candidateVersion: "spec-2:price-2",
      specificationVersion: 2,
      priceVersion: 2,
      specification: { maxTravelM: 33 },
      price: { wholeItemPriceAmount: 580_000 },
    });

    const missingVersionResponse = await pageB.request.post(
      `/api/admin/catalog/products/${productId}/review`,
      {
        data: {
          decision: "VERIFIED",
          note: "缺少候选版本应被拒绝",
        },
      },
    );
    expect(
      missingVersionResponse.status(),
      await missingVersionResponse.text(),
    ).toBe(409);
    expect(
      (
        (await missingVersionResponse.json()) as {
          error?: { code?: string; message?: string };
        }
      ).error,
    ).toMatchObject({
      code: "CATALOG_CANDIDATE_VERSION_REQUIRED",
      message:
        "审核请求缺少候选版本，请刷新审核页面后重新核对。",
    });
    expect(
      await prisma.auditLog.count({
        where: {
          action: "catalog.product.reviewed",
          objectId: productId,
        },
      }),
    ).toBe(0);

    const reviewFormA = pageA.locator(
      "[data-product-review-form]",
    );
    await reviewFormA
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await reviewFormA
      .getByLabel("审核说明", { exact: true })
      .fill("双窗口旧页面审核尝试，应因版本变化被拒绝。");
    const [staleReviewResponse] = await Promise.all([
      pageA.waitForResponse(
        (response) =>
          response
            .url()
            .includes(
              `/api/admin/catalog/products/${productId}/review`,
            ) &&
          response.request().method() === "POST",
      ),
      reviewFormA
        .getByRole("button", { name: "提交人工审核" })
        .click(),
    ]);
    expect(
      staleReviewResponse.status(),
      await staleReviewResponse.text(),
    ).toBe(409);
    expect(
      (
        (await staleReviewResponse.json()) as {
          error?: { code?: string; message?: string };
        }
      ).error,
    ).toMatchObject({
      code: "CATALOG_CANDIDATE_VERSION_CONFLICT",
      message:
        "候选资料已变化，请刷新审核页面后重新核对。",
    });
    await expect(
      pageA.getByText(
        /候选资料已变化，请刷新审核页面后重新核对/,
      ),
    ).toBeVisible();
    await reviewFormA.scrollIntoViewIfNeeded();
    await pageA.screenshot({
      path: path.join(
        screenshotRoot,
        "12-version-conflict-old-window-390.png",
      ),
    });

    const afterStaleResponse = await pageB.request.get(
      `/api/admin/catalog/products/${productId}`,
    );
    expect(afterStaleResponse.status()).toBe(200);
    expect(
      (
        (await afterStaleResponse.json()) as {
          product: {
            verificationStatus: string;
            candidateVersion: string;
          };
        }
      ).product,
    ).toMatchObject({
      verificationStatus: "UNVERIFIED",
      candidateVersion: "spec-2:price-2",
    });
    expect(
      await prisma.auditLog.count({
        where: {
          action: "catalog.product.reviewed",
          objectId: productId,
        },
      }),
    ).toBe(0);
    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productId}"]`,
      ),
    ).toHaveCount(0);

    await pageA.reload({ waitUntil: "networkidle" });
    await expect(
      pageA.locator("[data-public-candidate-version]"),
    ).toHaveText("spec-2:price-2");
    await expect(
      pageA.locator(
        "[data-review-candidate-version='spec-2:price-2']",
      ),
    ).toBeVisible();
    const refreshedSummary = pageA.locator(
      "[data-public-candidate-summary]",
    );
    await expect(refreshedSummary).toContainText("33 m");
    await expect(refreshedSummary).toContainText("¥580,000");
    await refreshedSummary.screenshot({
      path: path.join(
        screenshotRoot,
        "13-version-conflict-refreshed-390.png",
      ),
    });

    const refreshedReviewForm = pageA.locator(
      "[data-product-review-form]",
    );
    await refreshedReviewForm
      .getByRole("combobox", { name: "审核结果", exact: true })
      .selectOption("VERIFIED");
    await refreshedReviewForm
      .getByLabel("审核说明", { exact: true })
      .fill("双窗口刷新后核对新版本并审核通过。");
    const [freshReviewResponse] = await Promise.all([
      pageA.waitForResponse(
        (response) =>
          response
            .url()
            .includes(
              `/api/admin/catalog/products/${productId}/review`,
            ) &&
          response.request().method() === "POST",
      ),
      refreshedReviewForm
        .getByRole("button", { name: "提交人工审核" })
        .click(),
    ]);
    expect(
      freshReviewResponse.status(),
      await freshReviewResponse.text(),
    ).toBe(200);
    await expect(
      pageA.locator(
        '[data-public-candidate-status="VERIFIED"]',
      ),
    ).toBeVisible();

    await customerPage.goto(
      `/catalog?scenario=OLD_BUILDING_ADDITION&q=${encodeURIComponent(expectedModelCode)}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator(
        `[data-catalog-product-id="${productId}"]`,
      ),
    ).toBeVisible();
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "14-version-conflict-approved-visible-390.png",
      ),
      fullPage: true,
    });

    const reviewAudits = await prisma.auditLog.findMany({
      where: {
        action: "catalog.product.reviewed",
        objectId: productId,
      },
      orderBy: { createdAt: "asc" },
    });
    expect(reviewAudits).toHaveLength(1);
    expect(reviewAudits[0]?.oldValue).toMatchObject({
      verificationStatus: "UNVERIFIED",
    });
    expect(reviewAudits[0]?.newValue).toMatchObject({
      verificationStatus: "VERIFIED",
      reviewNote: "双窗口刷新后核对新版本并审核通过。",
      reviewedCandidateVersion: "spec-2:price-2",
      reviewedSpecificationVersion: 2,
      reviewedPriceVersion: 2,
    });

    console.log(
      JSON.stringify({
        event: "PUBLIC_SOURCE_CATALOG_REVIEW_VERSION_RESULT",
        status: "PASS",
        viewport: "390x844",
        productId,
        oldCandidateVersion: "spec-1:price-1",
        staleCandidateVersion: "spec-2:price-2",
        reviewedCandidateVersion: "spec-2:price-2",
        screenshots: [
          "12-version-conflict-old-window-390.png",
          "13-version-conflict-refreshed-390.png",
          "14-version-conflict-approved-visible-390.png",
        ],
      }),
    );
  } finally {
    await prisma.$disconnect();
    await adminAContext.close();
    await adminBContext.close();
    await customerContext.close();
  }
});
