import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} must be configured for this isolated E2E run.`,
    );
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

  expect(result.owner.databaseRole).not.toBe(
    result.web.databaseRole,
  );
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
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page
    .getByRole("button", { name: "登录", exact: true })
    .click();
}

async function createScreeningProduct(
  prisma: PrismaClient,
  input: {
    brandId: string;
    modelCode: string;
    name: string;
    maxFloors?: number;
    maxStops?: number | null;
    supportsWheelchairAccess?: boolean;
    wheelchairAccessSourceReference?: string;
    priceScope: "WHOLE_ITEM" | "EQUIPMENT_ONLY";
    wholeItemPriceAmount?: number;
    equipmentPriceAmount?: number;
    installationFeeAmount?: number;
    currency?: string;
    priceSourceReference?: string | null;
    conflictingWholeItemPriceAmount?: number;
    priceEvidenceConflict?: boolean;
  },
): Promise<string> {
  const sourceReference =
    "DEMO_MOCK 广州旧楼8站初筛与方案对比合成来源";
  const wholeItemPriceAmount =
    input.wholeItemPriceAmount ?? 630_000;
  const installationFeeAmount =
    input.priceScope === "WHOLE_ITEM"
      ? input.installationFeeAmount ?? 60_000
      : null;
  const equipmentPriceAmount =
    input.equipmentPriceAmount ??
    (input.priceScope === "WHOLE_ITEM"
      ? wholeItemPriceAmount - (installationFeeAmount ?? 0)
      : 570_000);
  const priceSourceReference =
    input.priceSourceReference === undefined
      ? sourceReference
      : input.priceSourceReference;
  const product = await prisma.productModel.create({
    data: {
      brandId: input.brandId,
      modelCode: input.modelCode,
      configurationCode: "DEFAULT",
      name: input.name,
      applicableScenarios: ["OLD_BUILDING_ADDITION"],
      verificationStatus: "DEMO_MOCK",
      sourceReference,
      specifications: {
        create: {
          version: 1,
          capacityKg: 630,
          speedMps: 1,
          maxFloors: input.maxFloors ?? 18,
          maxStops:
            input.maxStops === undefined ? 8 : input.maxStops,
          maxTravelM: 51,
          shaftWidthMm: 1500,
          shaftDepthMm: 1400,
          pitDepthMm: 1200,
          overheadMm: 3800,
          machineRoomType: "MRL",
          supportsWheelchairAccess:
            input.supportsWheelchairAccess ?? null,
          wheelchairAccessSourceReference:
            input.wheelchairAccessSourceReference ?? null,
          sourceReference,
          verificationStatus: "DEMO_MOCK",
        },
      },
      prices: {
        create: {
          version: 1,
          currency: input.currency ?? "CNY",
          region: "DEMO",
          minimumAmount: wholeItemPriceAmount,
          maximumAmount: wholeItemPriceAmount,
          equipmentPriceAmount,
          installationFeeAmount,
          wholeItemPriceAmount:
            input.priceScope === "WHOLE_ITEM"
              ? wholeItemPriceAmount
              : null,
          conflictingWholeItemPriceAmount:
            input.conflictingWholeItemPriceAmount ?? null,
          priceScope: input.priceScope,
          priceEvidenceConflict: input.priceEvidenceConflict ?? false,
          sourceReference: priceSourceReference,
          validityStatus: "DEMO_MOCK",
        },
      },
    },
    select: { id: true },
  });
  return product.id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function readRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Expected ${label} to be an object.`);
  }
  return value;
}

function readArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Expected ${label} to be an array.`);
  }
  return value;
}

function findCandidate(
  value: unknown,
  productId: string,
): Record<string, unknown> | undefined {
  if (!Array.isArray(value)) {
    throw new Error("Expected candidate list to be an array.");
  }
  for (const item of value) {
    const candidate = readRecord(item, "candidate");
    const product = readRecord(candidate.product, "candidate product");
    if (product.productId === productId) {
      return candidate;
    }
  }
  return undefined;
}

test("Guangzhou old-building screening separates stops, measurements, and whole-item price at 390px", async ({
  page,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(40_000);

  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const suffix = Date.now().toString(36).toUpperCase();
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/old-building-screening-comparison",
  );

  await verifyIsolatedTarget(ownerDatabaseUrl);
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const prisma = new PrismaClient({
    datasources: {
      db: { url: ownerDatabaseUrl },
    },
  });

  try {
    const manufacturer = await prisma.productManufacturer.upsert({
      where: { name: "虚构厂家初筛对比" },
      create: {
        name: "虚构厂家初筛对比",
        supplier: "虚构厂家初筛对比",
        verificationStatus: "DEMO_MOCK",
        sourceReference: "DEMO_MOCK 广州旧楼初筛对比合成厂家",
      },
      update: {},
      select: { id: true },
    });
    const brand = await prisma.productBrand.upsert({
      where: {
        manufacturerId_name: {
          manufacturerId: manufacturer.id,
          name: "初筛对比品牌",
        },
      },
      create: {
        manufacturerId: manufacturer.id,
        name: "初筛对比品牌",
        verificationStatus: "DEMO_MOCK",
      },
      update: {},
      select: { id: true },
    });

    const wheelchairSource =
      "DEMO_MOCK 轮椅通行合成配置来源（非工程适配）";
    const eligibleProductId = await createScreeningProduct(prisma, {
      brandId: brand.id,
      modelCode: `R630-${suffix}`,
      name: `DEMO 基准型 630kg ${suffix}`,
      maxStops: 8,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference: wheelchairSource,
      priceScope: "WHOLE_ITEM",
      wholeItemPriceAmount: 630_000,
    });
    const unsupportedProductId = await createScreeningProduct(
      prisma,
      {
        brandId: brand.id,
        modelCode: `R630-NW-${suffix}`,
        name: `DEMO 58万对照型（无轮椅配置）${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: false,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 合成配置：不支持轮椅通行",
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 580_000,
      },
    );
    const limitedProductId = await createScreeningProduct(prisma, {
      brandId: brand.id,
      modelCode: `R630-L7-${suffix}`,
      name: `DEMO 59万对照型（7站上限）${suffix}`,
      maxStops: 7,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference: wheelchairSource,
      priceScope: "WHOLE_ITEM",
      wholeItemPriceAmount: 590_000,
    });
    const equipmentOnlyProductId = await createScreeningProduct(
      prisma,
      {
        brandId: brand.id,
        modelCode: `R630-EQ-${suffix}`,
        name: `DEMO 仅设备价 630kg ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "EQUIPMENT_ONLY",
      },
    );
    const conflictingPriceProductId = await createScreeningProduct(
      prisma,
      {
        brandId: brand.id,
        modelCode: `R630-CONFLICT-${suffix}`,
        name: `DEMO 同口径总价冲突 630kg ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        conflictingWholeItemPriceAmount: 660_000,
        priceEvidenceConflict: true,
      },
    );
    const usdProductId = await createScreeningProduct(prisma, {
      brandId: brand.id,
      modelCode: `R630-USD-${suffix}`,
      name: `DEMO 非人民币 580 USD ${suffix}`,
      maxStops: 8,
      supportsWheelchairAccess: true,
      wheelchairAccessSourceReference: wheelchairSource,
      priceScope: "WHOLE_ITEM",
      wholeItemPriceAmount: 580_000,
      currency: "USD",
    });
    const missingPriceSourceProductId =
      await createScreeningProduct(prisma, {
        brandId: brand.id,
        modelCode: `R630-NO-PRICE-SOURCE-${suffix}`,
        name: `DEMO 缺整项价格来源 580k ${suffix}`,
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 580_000,
        priceSourceReference: null,
      });
    const unknownSpecProductId = await createScreeningProduct(
      prisma,
      {
        brandId: brand.id,
        modelCode: `R630-UNKNOWN-STOPS-${suffix}`,
        name: `DEMO 停靠站未知 580k ${suffix}`,
        maxStops: null,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference: wheelchairSource,
        priceScope: "WHOLE_ITEM",
        wholeItemPriceAmount: 580_000,
      },
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/projects$/);

    await page.getByRole("link", { name: "新建项目" }).click();
    await expect(page).toHaveURL(/\/projects\/new$/);
    const projectName = `DEMO_MOCK 广州旧楼初筛对比 ${suffix}`;
    await page.getByLabel("项目名称").fill(projectName);
    await page
      .getByLabel("项目地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 初筛对比合成地址");
    await page
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");

    const projectResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page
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
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );

    const conversationResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/advisor/conversations`,
        ),
    );
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    const conversationResponse =
      await conversationResponsePromise;
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    const messageResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill(
        "住宅旧楼加装，8层，实际停靠8站，层高3米，预算60万，外装不允许，需要轮椅通行。",
      );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const messageResponse = await messageResponsePromise;
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    await expect(page.locator('input[name="floorCount"]')).toHaveValue(
      "8",
    );
    await expect(page.locator('input[name="stopCount"]')).toHaveValue(
      "8",
    );
    await expect(page.locator('input[name="budgetMax"]')).toHaveValue(
      "600000",
    );
    await expect(
      page.locator('select[name="wheelchairAccessRequired"]'),
    ).toHaveValue("true");

    const confirmResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const confirmResponse = await confirmResponsePromise;
    expect(
      confirmResponse.status(),
      await confirmResponse.text(),
    ).toBe(200);
    const firstConfirmed = (
      (await confirmResponse.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;

    const firstSelectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const firstSelectionResponse =
      await firstSelectionResponsePromise;
    expect(
      firstSelectionResponse.status(),
      await firstSelectionResponse.text(),
    ).toBe(201);
    const firstRunId = (
      (await firstSelectionResponse.json()) as {
        run: { id: string };
      }
    ).run.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await openCustomerSelectionDetails(page, firstRunId);
    const firstRunCard = page.locator(
      `[data-selection-run-id="${firstRunId}"]`,
    );
    await expect(firstRunCard).toBeVisible();
    await expect(
      firstRunCard.locator("[data-requirement-version]"),
    ).toHaveAttribute(
      "data-requirement-version",
      String(firstConfirmed.version),
    );
    await expect(firstRunCard).toContainText("规则版本 v1.1.0");
    await expect(firstRunCard).toContainText(
      "实际停靠站数 8 站",
    );
    await expect(
      firstRunCard.getByText("首选方案", { exact: true }),
    ).toHaveCount(0);
    await expect(
      firstRunCard.getByText("备选方案", { exact: true }),
    ).toHaveCount(0);

    const comparableGroup = firstRunCard.locator(
      '[data-selection-group="comparable"]',
    );
    const unmetGroup = firstRunCard.locator(
      '[data-selection-group="unmet"]',
    );
    const unknownSpecGroup = firstRunCard.locator(
      '[data-selection-group="unknown-spec"]',
    );
    const budgetUnknownGroup = firstRunCard.locator(
      '[data-selection-group="budget-unknown"]',
    );

    const eligibleCard = comparableGroup.locator(
      `[data-selection-candidate="${eligibleProductId}"]`,
    );
    await expect(eligibleCard).toBeVisible();
    await expect(eligibleCard).toHaveAttribute(
      "data-budget-assessment",
      "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
    );
    await expect(eligibleCard).toHaveAttribute(
      "data-wheelchair-coverage",
      "COVERED",
    );
    await expect(eligibleCard).toHaveAttribute(
      "data-requirement-status",
      "SATISFIED",
    );
    await expect(eligibleCard).toHaveAttribute(
      "data-worth-comparing",
      "true",
    );
    await expect(eligibleCard).toContainText("630 kg / 1 m/s");
    await expect(eligibleCard).toContainText(
      "作为初筛对比基准参数，不代表工程适配",
    );
    await expect(eligibleCard).toContainText("设备价");
    await expect(eligibleCard).toContainText("¥570,000");
    await expect(eligibleCard).toContainText("安装费");
    await expect(eligibleCard).toContainText("¥60,000");
    await expect(eligibleCard).toContainText("整项价格");
    await expect(eligibleCard).toContainText("¥630,000");
    await expect(eligibleCard).toContainText(
      "整项价格（设备、安装及已声明范围）",
    );
    await expect(eligibleCard).toContainText(
      "值得比较：整项价格超出参考预算 ¥30,000",
    );
    await expect(eligibleCard).toContainText(
      "轮椅通行：电梯设备有来源支持轮椅通行；楼栋入口到家门是否有台阶，待现场确认",
    );
    await expect(eligibleCard).toContainText(
      "候选明确支持已记录的轮椅通行需求",
    );
    await expect(
      eligibleCard.locator(
        '[data-site-status="MISSING_MEASUREMENT"]',
      ),
    ).toHaveCount(4);
    await expect(eligibleCard).toContainText(
      "可比较，待现场测量",
    );
    await expect(eligibleCard).toContainText(
      "井道净尺寸（宽）",
    );
    await expect(eligibleCard).toContainText("底坑深度");
    await expect(eligibleCard).toContainText("顶层高度");
    await expect(eligibleCard).toContainText(
      "不构成工程适配结论",
    );
    await expect(eligibleCard).toContainText(
      "DEMO_MOCK 广州旧楼8站初筛与方案对比合成来源",
    );
    await expect(eligibleCard).toContainText(
      "DEMO_MOCK 轮椅通行合成配置来源（非工程适配）",
    );

    const unsupportedCard = unmetGroup.locator(
      `[data-selection-candidate="${unsupportedProductId}"]`,
    );
    await expect(unsupportedCard).toBeVisible();
    await expect(unsupportedCard).toHaveAttribute(
      "data-requirement-status",
      "NOT_MET",
    );
    await expect(unsupportedCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(unsupportedCard).toHaveAttribute(
      "data-worth-comparing",
      "false",
    );
    await expect(unsupportedCard).toHaveAttribute(
      "data-wheelchair-coverage",
      "NOT_MET",
    );
    await expect(unsupportedCard).toContainText(
      "不满足需求",
    );
    await expect(unsupportedCard).toContainText(
      "¥580,000",
    );
    await expect(unsupportedCard).toContainText(
      "轮椅通行：明确不满足",
    );
    await expect(unsupportedCard).toContainText(
      "候选明确不支持已记录的轮椅通行需求",
    );
    await expect(unsupportedCard).not.toContainText(
      "参考预算内",
    );
    await expect(unsupportedCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );
    await expect(unsupportedCard).not.toContainText(
      "超出参考预算",
    );
    await expect(
      comparableGroup.locator(
        `[data-selection-candidate="${unsupportedProductId}"]`,
      ),
    ).toHaveCount(0);

    const limitedCard = unmetGroup.locator(
      `[data-selection-candidate="${limitedProductId}"]`,
    );
    await expect(limitedCard).toBeVisible();
    await expect(limitedCard).toHaveAttribute(
      "data-requirement-status",
      "NOT_MET",
    );
    await expect(limitedCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(limitedCard).toHaveAttribute(
      "data-worth-comparing",
      "false",
    );
    await expect(limitedCard).toHaveAttribute(
      "data-wheelchair-coverage",
      "COVERED",
    );
    await expect(limitedCard).toContainText(
      "不满足需求",
    );
    await expect(limitedCard).toContainText(
      "¥590,000",
    );
    await expect(limitedCard).toContainText(
      "候选最大停靠站 7 站，低于已记录实际停靠 8 站需求",
    );
    await expect(limitedCard).not.toContainText(
      "参考预算内",
    );
    await expect(limitedCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );
    await expect(limitedCard).not.toContainText(
      "超出参考预算",
    );
    await expect(
      comparableGroup.locator(
        `[data-selection-candidate="${limitedProductId}"]`,
      ),
    ).toHaveCount(0);

    const unknownSpecCard = unknownSpecGroup.locator(
      `[data-selection-candidate="${unknownSpecProductId}"]`,
    );
    await expect(unknownSpecCard).toBeVisible();
    await expect(unknownSpecCard).toHaveAttribute(
      "data-requirement-status",
      "UNKNOWN",
    );
    await expect(unknownSpecCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(unknownSpecCard).toHaveAttribute(
      "data-wheelchair-coverage",
      "COVERED",
    );
    await expect(unknownSpecCard).toContainText("关键规格未知");
    await expect(unknownSpecCard).toContainText("¥580,000");
    await expect(unknownSpecCard).toContainText(
      "候选未提供最大停靠站数，无法证明覆盖已记录实际停靠 8 站需求",
    );
    await expect(unknownSpecCard).not.toContainText(
      "参考预算内",
    );
    await expect(unknownSpecCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );
    await expect(
      comparableGroup.locator(
        `[data-selection-candidate="${unknownSpecProductId}"]`,
      ),
    ).toHaveCount(0);

    const equipmentOnlyCard = budgetUnknownGroup.locator(
      `[data-selection-candidate="${equipmentOnlyProductId}"]`,
    );
    await expect(equipmentOnlyCard).toBeVisible();
    await expect(equipmentOnlyCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(equipmentOnlyCard).toHaveAttribute(
      "data-requirement-status",
      "SATISFIED",
    );
    await expect(equipmentOnlyCard).toContainText(
      "总预算暂不可判断",
    );
    await expect(equipmentOnlyCard).toContainText(
      "仅有设备价，无法判断整项总预算",
    );

    const conflictingPriceCard = budgetUnknownGroup.locator(
      `[data-selection-candidate="${conflictingPriceProductId}"]`,
    );
    await expect(conflictingPriceCard).toBeVisible();
    await expect(conflictingPriceCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(conflictingPriceCard).toHaveAttribute(
      "data-worth-comparing",
      "false",
    );
    await expect(conflictingPriceCard).toContainText(
      "证据冲突：¥630,000 / ¥660,000",
    );
    await expect(conflictingPriceCard).toContainText(
      "总预算暂不可判断",
    );
    await expect(conflictingPriceCard).toContainText(
      "同口径整项报价证据相互冲突",
    );
    await expect(conflictingPriceCard).toContainText(
      "不自行取低价",
    );
    await expect(
      comparableGroup.locator(
        `[data-selection-candidate="${equipmentOnlyProductId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      comparableGroup.locator(
        `[data-selection-candidate="${conflictingPriceProductId}"]`,
      ),
    ).toHaveCount(0);

    const usdCard = budgetUnknownGroup.locator(
      `[data-selection-candidate="${usdProductId}"]`,
    );
    await expect(usdCard).toBeVisible();
    await expect(usdCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(usdCard).toContainText("USD 580,000");
    await expect(usdCard).toContainText("非人民币报价（USD）");
    await expect(usdCard).toContainText("不自行换汇");
    await expect(usdCard).not.toContainText("参考预算内");
    await expect(usdCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );

    const missingPriceSourceCard = budgetUnknownGroup.locator(
      `[data-selection-candidate="${missingPriceSourceProductId}"]`,
    );
    await expect(missingPriceSourceCard).toBeVisible();
    await expect(missingPriceSourceCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(missingPriceSourceCard).toContainText(
      "总预算暂不可判断",
    );
    await expect(missingPriceSourceCard).toContainText(
      "缺少整项价格来源",
    );
    await expect(missingPriceSourceCard).not.toContainText(
      "参考预算内",
    );
    await expect(missingPriceSourceCard).not.toContainText(
      "值得比较：整项价格超出参考预算",
    );

    const storedFirstRun =
      await prisma.selectionRun.findUniqueOrThrow({
        where: { id: firstRunId },
        select: {
          id: true,
          requirementId: true,
          requirementProjectId: true,
          rulesVersion: true,
          inputSnapshot: true,
          outputSnapshot: true,
        },
      });
    expect(storedFirstRun).toMatchObject({
      requirementId: firstConfirmed.id,
      requirementProjectId: projectId,
      rulesVersion: "1.1.0",
      inputSnapshot: {
        requirementId: firstConfirmed.id,
        requirementVersion: firstConfirmed.version,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: {
          floorCount: 8,
          stopCount: 8,
          budgetMax: 600_000,
          wheelchairAccessRequired: true,
        },
      },
    });
    const firstInput = readRecord(
      storedFirstRun.inputSnapshot,
      "first run input snapshot",
    );
    if (!Array.isArray(firstInput.products)) {
      throw new Error("Expected product snapshots.");
    }
    const eligibleInputProduct = firstInput.products
      .map((item) => readRecord(item, "input product"))
      .find((item) => item.productId === eligibleProductId);
    expect(eligibleInputProduct).toMatchObject({
      productId: eligibleProductId,
      specificationVersion: 1,
      priceVersion: 1,
      specificationSourceReference:
        "DEMO_MOCK 广州旧楼8站初筛与方案对比合成来源",
      priceSourceReference:
        "DEMO_MOCK 广州旧楼8站初筛与方案对比合成来源",
      specification: {
        maxStops: 8,
        supportsWheelchairAccess: true,
        wheelchairAccessSourceReference:
          "DEMO_MOCK 轮椅通行合成配置来源（非工程适配）",
      },
      price: {
        priceScope: "WHOLE_ITEM",
        equipmentPriceAmount: 570_000,
        installationFeeAmount: 60_000,
        wholeItemPriceAmount: 630_000,
      },
    });
    const firstOutput = readRecord(
      storedFirstRun.outputSnapshot,
      "first run output",
    );
    expect(
      findCandidate(
        firstOutput.improvementCandidates,
        eligibleProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
      budgetComparison: {
        referenceBudgetMax: 600_000,
        totalAmount: 630_000,
        overBudgetAmount: 30_000,
        overBudgetPercent: 5,
        worthComparing: true,
      },
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        wheelchairAccessCovered: true,
        wheelchairAccessEvidenceComplete: true,
        requirementCoverageStatus: "SATISFIED",
        resolvesRecordedRequirements: true,
      },
    });
    expect(
      readArray(firstOutput.recommendations, "recommendations"),
    ).toHaveLength(0);
    expect(
      readArray(firstOutput.alternatives, "alternatives"),
    ).toHaveLength(0);
    expect(
      readArray(firstOutput.overBudgetCandidates, "over-budget candidates"),
    ).toHaveLength(0);

    expect(
      findCandidate(
        firstOutput.unmetCandidates,
        unsupportedProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 580_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: true,
        wheelchairAccessCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      findCandidate(
        firstOutput.unmetCandidates,
        limitedProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNMET_REQUIREMENT",
      budgetComparison: {
        totalAmount: 590_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      findCandidate(
        firstOutput.unknownCandidates,
        unknownSpecProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      recommendationType: "UNKNOWN_REQUIREMENT",
      budgetComparison: {
        totalAmount: 580_000,
        worthComparing: false,
      },
      requirementResolution: {
        stopCovered: false,
        requirementCoverageStatus: "UNKNOWN",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      findCandidate(
        firstOutput.budgetUnknownCandidates,
        equipmentOnlyProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        worthComparing: false,
      },
    });
    const conflictingPersisted = findCandidate(
      firstOutput.budgetUnknownCandidates,
      conflictingPriceProductId,
    );
    expect(conflictingPersisted).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        priceEvidenceConflict: true,
        wholeItemPriceEvidenceAmounts: [630_000, 660_000],
      },
    });
    const conflictingComparison = readRecord(
      conflictingPersisted?.budgetComparison,
      "conflicting comparison",
    );
    expect(conflictingComparison.totalAmount).toBeUndefined();
    expect(conflictingComparison.wholeItemPriceAmount).toBeUndefined();
    const usdPersisted = findCandidate(
      firstOutput.budgetUnknownCandidates,
      usdProductId,
    );
    expect(usdPersisted).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        currency: "USD",
        totalPriceStatus: "UNKNOWN",
        worthComparing: false,
      },
    });
    expect(
      String(
        readRecord(usdPersisted?.budgetComparison, "USD comparison")
          .totalPriceReason,
      ),
    ).toContain("不自行换汇");
    const missingPriceSourcePersisted = findCandidate(
      firstOutput.budgetUnknownCandidates,
      missingPriceSourceProductId,
    );
    expect(missingPriceSourcePersisted).toMatchObject({
      budgetAssessment: "UNKNOWN",
      budgetComparison: {
        totalPriceStatus: "UNKNOWN",
        worthComparing: false,
      },
    });
    expect(
      String(
        readRecord(
          missingPriceSourcePersisted?.budgetComparison,
          "missing price source comparison",
        ).totalPriceReason,
      ),
    ).toContain("缺少整项价格来源");
    expect(
      findCandidate(
        firstOutput.improvementCandidates,
        unsupportedProductId,
      ),
    ).toBeUndefined();
    expect(
      findCandidate(
        firstOutput.improvementCandidates,
        limitedProductId,
      ),
    ).toBeUndefined();

    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-screening-groups.png",
      ),
      fullPage: true,
    });
    await eligibleCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-worthy-comparison-card.png",
      ),
    });
    await unsupportedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-unmet-no-wheelchair-580.png",
      ),
    });
    await limitedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-04-unmet-seven-stop-590.png",
      ),
    });
    await unknownSpecCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-05-unknown-key-spec-580.png",
      ),
    });
    await equipmentOnlyCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-06-equipment-only-unknown-budget.png",
      ),
    });
    await conflictingPriceCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-07-same-scope-price-conflict.png",
      ),
    });
    await usdCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-08-non-cny-unknown-budget.png",
      ),
    });
    await missingPriceSourceCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-09-missing-price-source-unknown-budget.png",
      ),
    });

    await page
      .getByRole("link", { name: "AI 需求顾问" })
      .click();
    await page
      .getByRole("link")
      .filter({
        has: page.getByRole("heading", { name: "顾问会话" }),
      })
      .first()
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    await page
      .locator('input[name="shaftWidthMm"]')
      .fill("1400");
    const saveResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements`,
        ),
    );
    await page
      .getByRole("button", { name: "保存修改" })
      .click();
    const saveResponse = await saveResponsePromise;
    expect(saveResponse.status(), await saveResponse.text()).toBe(
      200,
    );

    const secondConfirmPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const secondConfirm = await secondConfirmPromise;
    expect(secondConfirm.status(), await secondConfirm.text()).toBe(
      200,
    );
    const secondConfirmed = (
      (await secondConfirm.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    expect(secondConfirmed.id).not.toBe(firstConfirmed.id);
    expect(secondConfirmed.version).toBeGreaterThan(
      firstConfirmed.version,
    );

    const secondSelectionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const secondSelection = await secondSelectionPromise;
    expect(
      secondSelection.status(),
      await secondSelection.text(),
    ).toBe(201);
    const secondRunId = (
      (await secondSelection.json()) as {
        run: { id: string };
      }
    ).run.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await openCustomerSelectionDetails(page, secondRunId);
    await openCustomerSelectionDetails(page, firstRunId);
    const runCards = page.locator("[data-selection-run-id]");
    await expect(runCards).toHaveCount(2);
    const secondRunCard = page.locator(
      `[data-selection-run-id="${secondRunId}"]`,
    );
    await expect(secondRunCard).toHaveAttribute(
      "data-selection-current",
      "true",
    );
    await expect(firstRunCard).toHaveAttribute(
      "data-selection-current",
      "false",
    );
    await expect(
      firstRunCard.locator(
        `[data-selection-candidate="${eligibleProductId}"]`,
      ),
    ).toBeVisible();
    await expect(
      secondRunCard.locator(
        `[data-selection-candidate="${eligibleProductId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      secondRunCard.locator(
        `[data-selection-candidate="${limitedProductId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      secondRunCard.locator(
        `[data-selection-candidate="${unsupportedProductId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      secondRunCard.locator(
        `[data-selection-candidate="${equipmentOnlyProductId}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      secondRunCard.locator(
        `[data-selection-candidate="${conflictingPriceProductId}"]`,
      ),
    ).toHaveCount(0);
    for (const productId of [
      usdProductId,
      missingPriceSourceProductId,
      unknownSpecProductId,
    ]) {
      await expect(
        secondRunCard.locator(
          `[data-selection-candidate="${productId}"]`,
        ),
      ).toHaveCount(0);
    }

    const excludedEligible = secondRunCard.locator(
      `[data-excluded-candidate="${eligibleProductId}"]`,
    );
    await expect(excludedEligible).toBeVisible();
    await expect(excludedEligible).toContainText(
      "尺寸冲突，已排除",
    );
    await expect(excludedEligible).toContainText(
      "井道净尺寸（宽）",
    );
    await expect(excludedEligible).toContainText(
      "1400 mm 小于候选要求 1500 mm",
    );
    await expect(excludedEligible).toContainText(
      "不构成工程适配结论",
    );
    await expect(
      secondRunCard.locator(
        `[data-excluded-candidate="${limitedProductId}"]`,
      ),
    ).toBeVisible();

    const storedSecondRun =
      await prisma.selectionRun.findUniqueOrThrow({
        where: { id: secondRunId },
        select: {
          requirementId: true,
          inputSnapshot: true,
          outputSnapshot: true,
        },
      });
    expect(storedSecondRun.requirementId).toBe(
      secondConfirmed.id,
    );
    expect(storedSecondRun.inputSnapshot).toMatchObject({
      requirementId: secondConfirmed.id,
      requirementVersion: secondConfirmed.version,
      siteMeasurements: {
        shaftWidthMm: {
          valueMm: 1400,
          source: "MANUAL_ENTRY",
        },
      },
    });
    const secondOutput = readRecord(
      storedSecondRun.outputSnapshot,
      "second run output",
    );
    for (const productId of [
      eligibleProductId,
      unsupportedProductId,
      limitedProductId,
      conflictingPriceProductId,
      usdProductId,
      missingPriceSourceProductId,
      unknownSpecProductId,
    ]) {
      const excluded = findCandidate(
        secondOutput.excludedCandidates,
        productId,
      );
      expect(excluded).toMatchObject({
        exclusionReason: "SITE_DIMENSION_CONFLICT",
      });
      const conflictItems = excluded?.conflictItems;
      if (!Array.isArray(conflictItems)) {
        throw new Error("Expected conflict items.");
      }
      expect(
        conflictItems.map((item) => readRecord(item, "conflict")),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: "shaftWidthMm",
            measuredMm: 1400,
            candidateRequirementMm: 1500,
          }),
        ]),
      );
    }

    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-10-dimension-conflict-exclusion.png",
      ),
      fullPage: true,
    });
    await excludedEligible.screenshot({
      path: path.join(
        screenshotRoot,
        "390-11-dimension-conflict-card.png",
      ),
    });

    await page
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    await expect(page).toHaveURL(/\/projects$/);
    await page.getByRole("link", { name: "新建项目" }).click();
    await expect(page).toHaveURL(/\/projects\/new$/);
    const mixedProjectName = `DEMO_MOCK 广州旧楼10层8站 ${suffix}`;
    await page.getByLabel("项目名称").fill(mixedProjectName);
    await page
      .getByLabel("项目地址")
      .fill("中国广东省广州市天河区 DEMO_MOCK 10层8站合成地址");
    await page
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");
    const mixedProjectResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page
      .getByRole("button", { name: "创建并开始 AI 顾问" })
      .click();
    const mixedProjectResponse =
      await mixedProjectResponsePromise;
    expect(
      mixedProjectResponse.status(),
      await mixedProjectResponse.text(),
    ).toBe(201);
    const mixedProjectId = (
      (await mixedProjectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${mixedProjectId}/advisor$`),
    );

    const mixedConversationPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${mixedProjectId}/advisor/conversations`,
        ),
    );
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    const mixedConversation = await mixedConversationPromise;
    expect(
      mixedConversation.status(),
      await mixedConversation.text(),
    ).toBe(201);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${mixedProjectId}/advisor/[^/]+$`),
    );

    const mixedMessagePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill(
        "住宅旧楼加装，10层，实际停靠8站，层高3米，预算60万，外装不允许，需要轮椅通行。",
      );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const mixedMessage = await mixedMessagePromise;
    expect(
      mixedMessage.status(),
      await mixedMessage.text(),
    ).toBe(201);
    await expect(page.locator('input[name="floorCount"]')).toHaveValue(
      "10",
    );
    await expect(page.locator('input[name="stopCount"]')).toHaveValue(
      "8",
    );
    await expect(
      page.locator('select[name="wheelchairAccessRequired"]'),
    ).toHaveValue("true");

    const mixedConfirmPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${mixedProjectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const mixedConfirm = await mixedConfirmPromise;
    expect(mixedConfirm.status(), await mixedConfirm.text()).toBe(
      200,
    );
    const mixedConfirmed = (
      (await mixedConfirm.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;

    const mixedSelectionPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${mixedProjectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const mixedSelection = await mixedSelectionPromise;
    expect(
      mixedSelection.status(),
      await mixedSelection.text(),
    ).toBe(201);
    const mixedRunId = (
      (await mixedSelection.json()) as {
        run: { id: string };
      }
    ).run.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${mixedProjectId}$`),
    );

    const mixedSummaryCard = page
      .locator("article")
      .filter({ hasText: "需求摘要" });
    await expect(mixedSummaryCard).toContainText("10");
    await expect(mixedSummaryCard).toContainText("8 站");
    await expect(mixedSummaryCard).toContainText("轮椅通行需求");
    await expect(mixedSummaryCard).toContainText("需要");

    await openCustomerSelectionDetails(page, mixedRunId);
    const mixedRunCard = page.locator(
      `[data-selection-run-id="${mixedRunId}"]`,
    );
    await expect(mixedRunCard).toBeVisible();
    await expect(mixedRunCard).toContainText(
      "实际停靠站数 8 站",
    );
    await expect(
      mixedRunCard.getByText("首选方案", { exact: true }),
    ).toHaveCount(0);
    await expect(
      mixedRunCard.getByText("备选方案", { exact: true }),
    ).toHaveCount(0);
    const mixedEligibleCard = mixedRunCard.locator(
      `[data-selection-candidate="${eligibleProductId}"]`,
    );
    await expect(mixedEligibleCard).toBeVisible();
    await expect(mixedEligibleCard).toHaveAttribute(
      "data-budget-assessment",
      "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
    );
    await expect(mixedEligibleCard).toHaveAttribute(
      "data-wheelchair-coverage",
      "COVERED",
    );
    await expect(mixedEligibleCard).toHaveAttribute(
      "data-requirement-status",
      "SATISFIED",
    );
    await expect(mixedEligibleCard).toHaveAttribute(
      "data-worth-comparing",
      "true",
    );
    await expect(mixedEligibleCard).toContainText(
      "候选最大楼层 18，建筑楼层 10 层",
    );
    await expect(mixedEligibleCard).toContainText(
      "实际停靠 8 站，候选最大停靠 8 站",
    );
    const mixedLimitedCard = mixedRunCard.locator(
      `[data-selection-candidate="${limitedProductId}"]`,
    );
    await expect(mixedLimitedCard).toBeVisible();
    await expect(mixedLimitedCard).toHaveAttribute(
      "data-requirement-status",
      "NOT_MET",
    );
    await expect(mixedLimitedCard).toHaveAttribute(
      "data-budget-assessment",
      "UNKNOWN",
    );
    await expect(mixedLimitedCard).toHaveAttribute(
      "data-worth-comparing",
      "false",
    );
    await expect(mixedLimitedCard).toContainText("不满足需求");
    await expect(mixedLimitedCard).toContainText(
      "候选最大停靠站 7 站，低于已记录实际停靠 8 站需求",
    );
    await expect(mixedLimitedCard).not.toContainText(
      "参考预算内",
    );
    await expect(mixedLimitedCard).not.toContainText(
      "实际停靠 10 站需求",
    );

    const storedMixedRun =
      await prisma.selectionRun.findUniqueOrThrow({
        where: { id: mixedRunId },
        select: {
          requirementId: true,
          rulesVersion: true,
          inputSnapshot: true,
          outputSnapshot: true,
        },
      });
    expect(storedMixedRun).toMatchObject({
      requirementId: mixedConfirmed.id,
      rulesVersion: "1.1.0",
    });
    expect(storedMixedRun.inputSnapshot).toMatchObject({
      requirementId: mixedConfirmed.id,
      requirementVersion: mixedConfirmed.version,
      confirmedFields: {
        floorCount: 10,
        stopCount: 8,
        wheelchairAccessRequired: true,
      },
    });
    const mixedOutput = readRecord(
      storedMixedRun.outputSnapshot,
      "mixed run output",
    );
    expect(
      findCandidate(
        mixedOutput.improvementCandidates,
        eligibleProductId,
      ),
    ).toMatchObject({
      requirementResolution: {
        floorCovered: true,
        stopCovered: true,
        requirementCoverageStatus: "SATISFIED",
        resolvesRecordedRequirements: true,
      },
    });
    expect(
      findCandidate(
        mixedOutput.unmetCandidates,
        limitedProductId,
      ),
    ).toMatchObject({
      budgetAssessment: "UNKNOWN",
      requirementResolution: {
        stopCovered: false,
        requirementCoverageStatus: "NOT_MET",
        resolvesRecordedRequirements: false,
      },
    });
    expect(
      readArray(mixedOutput.recommendations, "mixed recommendations"),
    ).toHaveLength(0);
    expect(
      readArray(mixedOutput.alternatives, "mixed alternatives"),
    ).toHaveLength(0);

    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-12-floor-count-different-from-stop-count.png",
      ),
      fullPage: true,
    });
    await mixedEligibleCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-13-ten-floor-eight-stop-worthy.png",
      ),
    });
    await mixedLimitedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-14-seven-stop-not-covered.png",
      ),
    });

    console.log(`SCREENING_PRODUCT_ELIGIBLE_ID=${eligibleProductId}`);
    console.log(
      `SCREENING_PRODUCT_UNSUPPORTED_ID=${unsupportedProductId}`,
    );
    console.log(`SCREENING_PRODUCT_LIMITED_ID=${limitedProductId}`);
    console.log(
      `SCREENING_PRODUCT_EQUIPMENT_ONLY_ID=${equipmentOnlyProductId}`,
    );
    console.log(
      `SCREENING_PRODUCT_CONFLICTING_PRICE_ID=${conflictingPriceProductId}`,
    );
    console.log(`SCREENING_PRODUCT_USD_ID=${usdProductId}`);
    console.log(
      `SCREENING_PRODUCT_MISSING_PRICE_SOURCE_ID=${missingPriceSourceProductId}`,
    );
    console.log(
      `SCREENING_PRODUCT_UNKNOWN_SPEC_ID=${unknownSpecProductId}`,
    );
    console.log(`SCREENING_PROJECT_ID=${projectId}`);
    console.log(
      `SCREENING_FIRST_REQUIREMENT_ID=${firstConfirmed.id}`,
    );
    console.log(
      `SCREENING_SECOND_REQUIREMENT_ID=${secondConfirmed.id}`,
    );
    console.log(`SCREENING_FIRST_SELECTION_RUN_ID=${firstRunId}`);
    console.log(`SCREENING_SECOND_SELECTION_RUN_ID=${secondRunId}`);
    console.log(`SCREENING_MIXED_PROJECT_ID=${mixedProjectId}`);
    console.log(
      `SCREENING_MIXED_REQUIREMENT_ID=${mixedConfirmed.id}`,
    );
    console.log(`SCREENING_MIXED_SELECTION_RUN_ID=${mixedRunId}`);
  } finally {
    await prisma.$disconnect();
  }
});
