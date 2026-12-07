import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createSyntheticPdf(lines: string[]): Buffer {
  const commands = ["BT /F1 10 Tf"];
  let y = 720;
  for (const line of lines) {
    commands.push(
      `1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`,
    );
    y -= 36;
  }
  commands.push("ET");
  const stream = commands.join("\n");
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
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += 1;
    } else if (character === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (cell || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value !== ""));
}

async function signIn(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  const response = await page.request.post(
    "/api/auth/sign-in/username",
    { data: { username, password } },
  );
  expect(response.status()).toBe(200);
  const authState = await page.request.storageState();
  await page.context().addCookies(authState.cookies);
}

async function uploadPdf(input: {
  page: Page;
  projectId: string;
  name: string;
  buffer: Buffer;
}) {
  await input.page.goto(`/projects/${input.projectId}/files`);
  const fileInput = input.page.getByLabel("选择文件");
  await fileInput.waitFor({ state: "visible" });
  await fileInput.setInputFiles({
    name: input.name,
    mimeType: "application/pdf",
    buffer: input.buffer,
  });
  const uploadButton = input.page.getByRole("button", {
    name: "上传并识别",
  });
  await expect(uploadButton).toBeEnabled({ timeout: 15_000 });
  const responsePromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await uploadButton.click();
  const response = await responsePromise;
  expect(response.status()).toBe(201);
  const receipt = (await response.json()) as {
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
        const extractionResponse =
          await input.page.request.get(extractionPath);
        if (!extractionResponse.ok()) return -1;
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
  return receipt;
}

test("two PDF diff covers changes, source evidence and authorization boundaries", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/document-diff",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const baselinePdf = createSyntheticPdf([
    "Project: Guangzhou Yuexiu Baseline",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    "External installation: Allowed",
    "Building type: Masonry-concrete",
    "Building height: 24.0 m",
    "Shaft width: 2200 mm",
    "Shaft depth: 1800 mm",
    "Pit depth: 1500 mm",
    "Overhead: 4500 mm",
    "Site condition: baseline synthetic site",
  ]);
  const comparisonPdf = createSyntheticPdf([
    "Project: Guangzhou Yuexiu Comparison",
    "Building use: Residential",
    "Floors: 8",
    "Budget: 500000-600000 CNY",
    "External installation: Allowed",
    "Building description: =SUM(1,2)",
    "Building type: Masonry-concrete",
    "Building height: 24.0 m",
    "Shaft width: 2200 mm",
    "Shaft depth: 1800 mm",
    "Pit depth: 1500 mm",
    "Overhead: 4500 mm",
  ]);
  const revisionPdf = createSyntheticPdf([
    "Project: Guangzhou Yuexiu Revision",
    "Building use: Residential",
    "Floors: 8",
    "Budget: 550000-650000 CNY",
    "External installation: Allowed",
    "Building type: Masonry-concrete",
    "Building height: 24.0 m",
    "Shaft width: 2200 mm",
    "Shaft depth: 1800 mm",
    "Pit depth: 1500 mm",
    "Overhead: 4500 mm",
  ]);

  await signIn(page, customerUsername, customerPassword);
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: `DEMO_MOCK 两版 PDF 差异 ${Date.now().toString(36).toUpperCase()}`,
      address: "中国广东省广州市越秀区 DEMO_MOCK 两版资料比较地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status()).toBe(201);
  const projectBody = (await projectResponse.json()) as {
    project: { id: string };
  };
  const projectId = projectBody.project.id;

  const baseline = await uploadPdf({
    page,
    projectId,
    name: "guangzhou-baseline.pdf",
    buffer: baselinePdf,
  });
  const comparison = await uploadPdf({
    page,
    projectId,
    name: "guangzhou-comparison.pdf",
    buffer: comparisonPdf,
  });
  const revision = await uploadPdf({
    page,
    projectId,
    name: "guangzhou-revision.pdf",
    buffer: revisionPdf,
  });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const baselineBudget = await ownerPrisma.extractionField.findFirst({
    where: {
      extractionId: baseline.extractionId,
      fieldKey: "budgetMax",
    },
    select: { id: true },
  });
  const baselineFloors = await ownerPrisma.extractionField.findFirst({
    where: {
      extractionId: baseline.extractionId,
      fieldKey: "floorCount",
    },
    select: { id: true },
  });
  const comparisonBudget = await ownerPrisma.extractionField.findFirst({
    where: {
      extractionId: comparison.extractionId,
      fieldKey: "budgetMax",
    },
    select: { id: true },
  });
  const comparisonBuildingType =
    await ownerPrisma.extractionField.findFirst({
      where: {
        extractionId: comparison.extractionId,
        fieldKey: "buildingType",
      },
    });
  expect(baselineBudget).toBeTruthy();
  expect(baselineFloors).toBeTruthy();
  expect(comparisonBudget).toBeTruthy();
  expect(comparisonBuildingType).toBeTruthy();

  const reviewBase =
    `/api/projects/${projectId}/files/` +
    `${baseline.fileVersion.fileId}/versions/` +
    `${baseline.fileVersion.id}/extractions/${baseline.extractionId}` +
    `/fields`;
  const correction = await page.request.post(
    `${reviewBase}/${baselineBudget!.id}/reviews`,
    {
      data: {
        action: "CORRECT",
        correctedRawValue: 520_000,
        expectedReviewSequence: 0,
        note: "DEMO_MOCK 客户修正预算",
      },
    },
  );
  expect(correction.status()).toBe(201);
  const confirmation = await page.request.post(
    `${reviewBase}/${baselineFloors!.id}/reviews`,
    {
      data: {
        action: "CONFIRM",
        expectedReviewSequence: 0,
      },
    },
  );
  expect(confirmation.status()).toBe(201);

  await ownerPrisma.extractionField.create({
    data: {
      extractionId: comparison.extractionId,
      fieldKey: comparisonBuildingType!.fieldKey,
      fieldLabel: comparisonBuildingType!.fieldLabel,
      valueType: comparisonBuildingType!.valueType,
      originalRawValue: "Masonry-concrete duplicate",
      originalNormalizedValue: "Masonry-concrete duplicate",
      unit: comparisonBuildingType!.unit,
      pageNumber: comparisonBuildingType!.pageNumber,
      sourceText: "Building type: Masonry-concrete duplicate",
      sourceRefs: [
        {
          pageNumber: 1,
          blockIndex: 99,
          sourceRef: "pdf:page:1:item:99",
          positionData: { x: 72, y: 100, width: 200, height: 10 },
        },
      ],
      confidence: 0.75,
      fieldClassification: "PROFESSIONAL",
      initialStatus: "PENDING_VERIFICATION",
      customerConfirmable: false,
      requiresProfessionalReview: true,
    },
  });

  const incompleteExtraction = await ownerPrisma.fileExtraction.create({
    data: {
      fileVersionId: baseline.fileVersion.id,
      extractionVersion: 2,
      provider: "DEMO_MOCK",
      providerVersion: "fixture",
      status: "FAILED",
      dataClassification: "DEMO_MOCK",
      safeErrorCode: "DEMO_MOCK_INCOMPLETE",
      safeErrorMessage: "合成夹具：识别未完成",
    },
    select: { id: true, fileVersionId: true, extractionVersion: true },
  });

  const comparisonDocs = await ownerPrisma.fileExtraction.findMany({
    where: {
      status: "COMPLETED",
      fileVersion: {
        detectedMimeType: "application/pdf",
        file: { projectId },
      },
    },
    select: { id: true },
  });
  expect(comparisonDocs.map((row) => row.id)).toEqual(
    expect.arrayContaining([
      baseline.extractionId,
      comparison.extractionId,
    ]),
  );

  const role = await ownerPrisma.role.findUnique({
    where: { code: "CUSTOMER" },
    select: { id: true },
  });
  expect(role).toBeTruthy();

  try {
    await page.goto(`/projects/${projectId}/files`);
    const entry = page.getByRole("link", {
      name: "两版 PDF 差异核对",
    });
    await expect(entry).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "document-diff-entry.png"),
      fullPage: true,
    });
    await entry.click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/files/diff$`),
    );
    await page
      .locator('select[name="baseline"]')
      .selectOption(baseline.extractionId);
    await page
      .locator('select[name="comparison"]')
      .selectOption(comparison.extractionId);
    await page.getByRole("button", {
      name: "生成差异清单",
    }).click();

    const budget = page.locator(
      '[data-diff-field="budgetMax"]',
    );
    await expect(budget).toHaveAttribute(
      "data-diff-status",
      "CHANGED",
    );
    await expect(budget).toContainText("原始识别值：500000 CNY");
    await expect(budget).toContainText("客户修正值：520000");
    await expect(budget).toContainText("原始识别值：600000 CNY");
    await expect(budget).toContainText("pdf:page:1:item:");
    await expect(budget).toContainText("原文：");
    const diffUrl = page.url();
    const reviewFilters = page.getByRole("group", {
      name: "按人工核对状态筛选",
    });
    const statusFilters = page.getByRole("group", {
      name: "按字段状态筛选",
    });
    await expect(
      reviewFilters.getByRole("button", { name: /^全部/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^全部/ }),
    ).toContainText("14");
    await expect(
      reviewFilters.getByRole("button", { name: /^未核对/ }),
    ).toContainText("14");
    await expect(
      reviewFilters.getByRole("button", { name: /^需继续核对/ }),
    ).toContainText("0");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toContainText("0");
    const manualReview = budget.locator(
      '[data-diff-manual-review="budgetMax"]',
    );
    await expect(
      manualReview.getByText("尚未人工核对。"),
    ).toBeVisible();
    await manualReview
      .getByLabel("核对状态")
      .selectOption("FOLLOW_UP_REQUIRED");
    await manualReview
      .getByLabel("备注")
      .fill("DEMO_MOCK 预算原文差异需继续核对，并与客户修正值复核。");
    const reviewSaveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/files/diff/reviews`,
        ),
    );
    await manualReview
      .getByRole("button", { name: "保存人工核对" })
      .click();
    expect((await reviewSaveResponse).status()).toBe(201);
    await expect(
      manualReview.locator('[data-diff-manual-review-status]'),
    ).toHaveAttribute(
      "data-diff-manual-review-status",
      "FOLLOW_UP_REQUIRED",
    );
    await expect(manualReview).toContainText("需继续核对");
    await expect(manualReview).toContainText(
      "DEMO_MOCK 预算原文差异需继续核对，并与客户修正值复核。",
    );
    await expect(
      reviewFilters.getByRole("button", { name: /^未核对/ }),
    ).toContainText("13");
    await expect(
      reviewFilters.getByRole("button", { name: /^需继续核对/ }),
    ).toContainText("1");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toContainText("0");
    const savedManualReview =
      await ownerPrisma.documentDiffManualReview.findFirstOrThrow({
        where: {
          projectId,
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
        },
        orderBy: { revision: "desc" },
      });
    expect(savedManualReview.revision).toBe(1);
    expect(savedManualReview.actorUserId).toBeTruthy();
    const staleManualReviewResponse = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
          reviewStatus: "REVIEWED",
          note: "DEMO_MOCK 旧修订号应被拒绝",
          expectedRevision: 0,
        },
      },
    );
    expect(staleManualReviewResponse.status()).toBe(409);
    expect(
      await ownerPrisma.documentDiffManualReview.count({
        where: {
          projectId,
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
        },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.extractionFieldReview.count({
        where: {
          extractionField: {
            extractionId: {
              in: [
                baseline.extractionId,
                comparison.extractionId,
              ],
            },
            fieldKey: "budgetMax",
          },
        },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.auditLog.count({
        where: {
          action: "document_diff.manual_review.recorded",
          objectType: "DocumentDiffManualReview",
          objectId: savedManualReview.id,
        },
      }),
    ).toBe(1);
    const secondReviewResponse = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
          reviewStatus: "REVIEWED",
          note: "DEMO_MOCK 第二次核对：预算值已复核。",
          expectedRevision: 1,
        },
      },
    );
    expect(secondReviewResponse.status()).toBe(201);
    const secondSavedReview =
      await ownerPrisma.documentDiffManualReview.findFirstOrThrow({
        where: {
          projectId,
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
        },
        orderBy: { revision: "desc" },
      });
    expect(secondSavedReview.revision).toBe(2);
    expect(secondSavedReview.reviewStatus).toBe("REVIEWED");
    expect(
      await ownerPrisma.documentDiffManualReview.count({
        where: {
          projectId,
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
        },
      }),
    ).toBe(2);
    expect(
      await ownerPrisma.auditLog.count({
        where: {
          action: "document_diff.manual_review.recorded",
          objectType: "DocumentDiffManualReview",
          objectId: {
            in: [savedManualReview.id, secondSavedReview.id],
          },
        },
      }),
    ).toBe(2);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "document-diff-manual-review.png",
      ),
      fullPage: true,
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page
        .locator('[data-diff-manual-review="budgetMax"]')
        .locator('[data-diff-manual-review-status]'),
    ).toHaveAttribute(
      "data-diff-manual-review-status",
      "REVIEWED",
    );
    await expect(
      page.locator('[data-diff-manual-review="budgetMax"]'),
    ).toContainText(
      "DEMO_MOCK 第二次核对：预算值已复核。",
    );
    await expect(
      reviewFilters.getByRole("button", { name: /^未核对/ }),
    ).toContainText("13");
    await expect(
      reviewFilters.getByRole("button", { name: /^需继续核对/ }),
    ).toContainText("0");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toContainText("1");

    const floorFollowUpResponse = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "floorCount",
          reviewStatus: "FOLLOW_UP_REQUIRED",
          note: "DEMO_MOCK 楼层数仍需与现场资料继续核对。",
          expectedRevision: 0,
        },
      },
    );
    expect(floorFollowUpResponse.status()).toBe(201);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      reviewFilters.getByRole("button", { name: /^未核对/ }),
    ).toContainText("12");
    await expect(
      reviewFilters.getByRole("button", { name: /^需继续核对/ }),
    ).toContainText("1");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toContainText("1");

    await statusFilters.getByRole("button", { name: /^全部/ }).click();
    await reviewFilters
      .getByRole("button", { name: /^需继续核对/ })
      .click();
    await expect(
      page.locator('[data-diff-field="floorCount"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-diff-field="budgetMax"]'),
    ).toBeHidden();
    await reviewFilters
      .getByRole("button", { name: /^已核对/ })
      .click();
    await expect(
      page.locator('[data-diff-field="budgetMax"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-diff-field="floorCount"]'),
    ).toBeHidden();
    await reviewFilters
      .getByRole("button", { name: /^未核对/ })
      .click();
    await expect(
      page.getByText("显示 12 / 14 个字段"),
    ).toBeVisible();
    await reviewFilters
      .getByRole("button", { name: /^全部/ })
      .click();

    await statusFilters
      .getByRole("button", { name: /^变更/ })
      .click();
    await reviewFilters
      .getByRole("button", { name: /^已核对/ })
      .click();
    const search = page.getByRole("searchbox", {
      name: "搜索字段",
    });
    await search.fill("budgetMax");

    const historyLink = page.locator(
      '[data-diff-manual-review="budgetMax"] [data-diff-review-history-link="true"]',
    );
    await expect(historyLink).toBeVisible();
    const historyHref = await historyLink.getAttribute("href");
    expect(historyHref).toBeTruthy();
    await Promise.all([
      page.waitForURL(/\/files\/diff\/history\?/),
      historyLink.click(),
    ]);
    await expect(page.getByRole("heading", {
      name: "字段核对历史",
    })).toBeVisible();
    await expect(
      page.locator('[data-diff-manual-review-form="true"]'),
    ).toHaveCount(0);
    const historyRows = page.locator(
      '[data-review-history-row="true"]',
    );
    await expect(historyRows).toHaveCount(2);
    await expect(
      historyRows.nth(0),
    ).toHaveAttribute("data-review-history-revision", "2");
    await expect(
      historyRows.nth(1),
    ).toHaveAttribute("data-review-history-revision", "1");
    await expect(
      historyRows.nth(0).locator(
        '[data-review-history-status="REVIEWED"]',
      ),
    ).toBeVisible();
    await expect(historyRows.nth(0)).toContainText(
      "DEMO_MOCK 第二次核对：预算值已复核。",
    );
    await expect(
      historyRows.nth(1).locator(
        '[data-review-history-status="FOLLOW_UP_REQUIRED"]',
      ),
    ).toBeVisible();
    await expect(historyRows.nth(1)).toContainText(
      "DEMO_MOCK 预算原文差异需继续核对，并与客户修正值复核。",
    );
    await expect(
      historyRows.nth(0).locator('[data-review-history-actor="true"]'),
    ).not.toBeEmpty();
    await expect(
      historyRows.nth(0).locator('[data-review-history-time="true"]'),
    ).not.toBeEmpty();
    await page.goto(
      `${historyHref}&pageSize=1`,
    );
    await expect(historyRows).toHaveCount(1);
    await expect(
      historyRows.first(),
    ).toHaveAttribute("data-review-history-revision", "2");
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.searchParams.get("page") === "2" &&
          url.searchParams.get("pageSize") === "1",
      ),
      page.getByRole("link", { name: "下一页" }).click(),
    ]);
    await expect(historyRows).toHaveCount(1);
    await expect(
      historyRows.first(),
    ).toHaveAttribute("data-review-history-revision", "1");
    await expect(
      page.getByRole("link", { name: "上一页" }),
    ).toBeVisible();
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.pathname.endsWith("/files/diff") &&
          url.searchParams.get("view") === "CHANGED" &&
          url.searchParams.get("review") === "REVIEWED" &&
          url.searchParams.get("q") === "budgetMax",
      ),
      page.getByRole("link", { name: "返回差异报告" }).click(),
    ]);
    await expect(
      statusFilters.getByRole("button", { name: /^变更/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("budgetMax");

    await page.goto(`${historyHref}&pageSize=1`);
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.searchParams.get("page") === "2" &&
          url.searchParams.get("pageSize") === "1",
      ),
      page.getByRole("link", { name: "下一页" }).click(),
    ]);
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.searchParams.get("page") === "1" &&
          url.searchParams.get("pageSize") === "1",
      ),
      page.getByRole("link", { name: "上一页" }).click(),
    ]);
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.pathname.endsWith("/files/diff") &&
          url.searchParams.get("view") === "CHANGED" &&
          url.searchParams.get("review") === "REVIEWED" &&
          url.searchParams.get("q") === "budgetMax",
      ),
      page.getByRole("link", { name: "返回差异报告" }).click(),
    ]);
    await expect(
      statusFilters.getByRole("button", { name: /^变更/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("budgetMax");
    await page.goto(
      `${historyHref}&pageSize=1&page=999`,
    );
    await expect(
      page.getByText("第 2 / 2 页 · 共 2 条"),
    ).toBeVisible();
    await expect(historyRows).toHaveCount(1);
    await expect(
      historyRows.first(),
    ).toHaveAttribute("data-review-history-revision", "1");
    await page.goto(diffUrl);

    await page.goto(
      `/projects/${projectId}/files/diff` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${revision.extractionId}`,
    );
    const alternateBudget = page.locator(
      '[data-diff-field="budgetMax"]',
    );
    await expect(alternateBudget).toBeVisible();
    await expect(
      alternateBudget.locator(
        '[data-diff-manual-review-status]',
      ),
    ).toHaveCount(0);
    await expect(
      alternateBudget.locator(
        '[data-diff-manual-review="budgetMax"]',
      ),
    ).toContainText("尚未人工核对。");
    await page.goto(
      `/projects/${projectId}/files/diff/history` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${revision.extractionId}` +
        `&field=budgetMax`,
    );
    await expect(page.getByText(
      "该版本组合暂无核对历史。",
    )).toBeVisible();
    await page.goto(diffUrl);
    await expect(
      page
        .locator('[data-diff-manual-review="budgetMax"]')
        .locator('[data-diff-manual-review-status]'),
    ).toHaveAttribute(
      "data-diff-manual-review-status",
      "REVIEWED",
    );
    const baselineSource = budget.locator(
      '[data-diff-source-side="baseline"]',
    );
    const comparisonSource = budget.locator(
      '[data-diff-source-side="comparison"]',
    );
    const baselineSourceHref = await baselineSource.getAttribute("href");
    const comparisonSourceHref =
      await comparisonSource.getAttribute("href");
    const baselineSourceUrl = new URL(
      baselineSourceHref!,
      "http://localhost",
    );
    const comparisonSourceUrl = new URL(
      comparisonSourceHref!,
      "http://localhost",
    );
    expect(baselineSourceUrl.pathname).toBe(
      `/projects/${projectId}/files/${baseline.fileVersion.fileId}` +
        `/versions/${baseline.fileVersion.id}` +
        `/extractions/${baseline.extractionId}`,
    );
    expect(baselineSourceUrl.searchParams.get("field")).toBe(
      baselineBudget!.id,
    );
    expect(
      baselineSourceUrl.searchParams.get("returnBaseline"),
    ).toBe(baseline.extractionId);
    expect(
      baselineSourceUrl.searchParams.get("returnComparison"),
    ).toBe(comparison.extractionId);
    expect(
      baselineSourceUrl.searchParams.get("returnView"),
    ).toBe("FOCUS");
    expect(
      baselineSourceUrl.searchParams.get("returnField"),
    ).toBe("budgetMax");
    expect(comparisonSourceUrl.pathname).toBe(
      `/projects/${projectId}/files/${comparison.fileVersion.fileId}` +
        `/versions/${comparison.fileVersion.id}` +
        `/extractions/${comparison.extractionId}`,
    );
    expect(comparisonSourceUrl.searchParams.get("field")).toBe(
      comparisonBudget!.id,
    );
    await Promise.all([
      page.waitForURL((url) =>
        url.toString().includes(baselineSourceHref!),
      ),
      baselineSource.click(),
    ]);
    await expect(
      page.locator(
        `[data-extraction-field-id="${baselineBudget!.id}"]`,
      ),
    ).toHaveAttribute("data-source-target", "true");
    const returnLink = page.getByRole("link", {
      name: /返回差异报告/,
    });
    await expect(returnLink).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/files\/diff\?/),
      returnLink.click(),
    ]);
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toContainText("预算上限");
    await page.goto(
      `/projects/${projectId}/files/${baseline.fileVersion.fileId}` +
        `/versions/${baseline.fileVersion.id}` +
        `/extractions/${baseline.extractionId}` +
        `?field=${comparisonBudget!.id}` +
        `#extraction-field-${comparisonBudget!.id}`,
    );
    await expect(page.locator('[data-source-target="true"]')).toHaveCount(0);
    await page.goto(diffUrl);
    await Promise.all([
      page.waitForURL((url) =>
        url.toString().includes(comparisonSourceHref!),
      ),
      comparisonSource.click(),
    ]);
    await expect(
      page.locator(
        `[data-extraction-field-id="${comparisonBudget!.id}"]`,
      ),
    ).toHaveAttribute("data-source-target", "true");
    await expect(returnLink).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/files\/diff\?/),
      returnLink.click(),
    ]);
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toContainText("预算上限");

    await expect(
      page.locator('[data-diff-field="floorCount"]'),
    ).toHaveAttribute("data-diff-status", "UNCHANGED");
    await expect(
      page.locator('[data-diff-field="floorHeight"]'),
    ).toHaveAttribute("data-diff-status", "MISSING");
    await expect(
      page.locator('[data-diff-field="buildingDescription"]'),
    ).toHaveAttribute("data-diff-status", "ADDED");
    await expect(
      page.locator('[data-diff-field="buildingType"]'),
    ).toHaveAttribute("data-diff-status", "NEEDS_REVIEW");
    await expect(
      page.locator('[data-diff-field="buildingType"]'),
    ).toContainText("同一侧存在重复字段");
    await expect(
      page.locator('[data-diff-field="shaftWidthMm"]'),
    ).toContainText("工程字段，待专业核实");
    const filters = page.getByRole("region", { name: "差异筛选" });
    const unchanged = page.locator('[data-diff-field="floorCount"]');
    await statusFilters
      .getByRole("button", { name: /^重点核对/ })
      .click();
    await expect(
      statusFilters.getByRole("button", { name: /^重点核对/ }),
    ).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(budget).toBeVisible();
    await expect(unchanged).toBeHidden();
    await statusFilters.getByRole("button", { name: /^全部/ }).click();
    await expect(unchanged).toBeVisible();
    await statusFilters.getByRole("button", { name: /^待核对/ }).click();
    await expect(budget).toBeHidden();
    await expect(
      page.locator('[data-diff-field="buildingType"]'),
    ).toBeVisible();
    await search.fill("budgetMax");
    await expect(page.getByText("没有符合当前筛选的字段。")).toBeVisible();
    await search.clear();

    await statusFilters.getByRole("button", { name: /^全部/ }).click();
    await reviewFilters
      .getByRole("button", { name: /^已核对/ })
      .click();
    await statusFilters.getByRole("button", { name: /^变更/ }).click();
    await search.fill("budgetMax");
    await expect(budget).toBeVisible();
    await expect(unchanged).toBeHidden();
    await expect(
      page.getByText("显示 1 / 14 个字段"),
    ).toBeVisible();
    await reviewFilters
      .getByRole("button", { name: /^需继续核对/ })
      .click();
    await expect(
      page.getByText("没有符合当前筛选的字段。"),
    ).toBeVisible();
    await statusFilters.getByRole("button", { name: /^全部/ }).click();
    await search.fill("floorCount");
    await reviewFilters
      .getByRole("button", { name: /^已核对/ })
      .click();
    await expect(unchanged).toBeHidden();
    await reviewFilters
      .getByRole("button", { name: /^需继续核对/ })
      .click();
    await expect(unchanged).toBeVisible();

    const floorHistoryLink = unchanged.locator(
      '[data-diff-review-history-link="true"]',
    );
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.pathname.endsWith("/files/diff/history") &&
          url.searchParams.get("returnReview") ===
            "FOLLOW_UP_REQUIRED" &&
          url.searchParams.get("returnView") === "ALL" &&
          url.searchParams.get("returnQuery") === "floorCount",
      ),
      floorHistoryLink.click(),
    ]);
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.pathname.endsWith("/files/diff") &&
          url.searchParams.get("review") ===
            "FOLLOW_UP_REQUIRED" &&
          url.searchParams.get("view") === "ALL" &&
          url.searchParams.get("q") === "floorCount",
      ),
      page.getByRole("link", { name: "返回差异报告" }).click(),
    ]);
    await expect(
      reviewFilters.getByRole("button", { name: /^需继续核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("floorCount");

    await reviewFilters
      .getByRole("button", { name: /^已核对/ })
      .click();
    await search.fill("budgetMax");
    await statusFilters.getByRole("button", { name: /^变更/ }).click();
    await expect(budget).toBeVisible();
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.searchParams.get("returnView") === "CHANGED" &&
          url.searchParams.get("returnReview") === "REVIEWED" &&
          url.searchParams.get("returnQuery") === "budgetMax",
      ),
      baselineSource.click(),
    ]);
    await expect(returnLink).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/files\/diff\?/),
      returnLink.click(),
    ]);
    await expect(
      statusFilters.getByRole("button", { name: /^变更/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("budgetMax");
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toContainText("预算上限");

    await search.fill("预算上限");
    await Promise.all([
      page.waitForURL(
        (url) =>
          url.searchParams.get("returnView") === "CHANGED" &&
          url.searchParams.get("returnReview") === "REVIEWED" &&
          url.searchParams.get("returnQuery") === "预算上限",
      ),
      comparisonSource.click(),
    ]);
    await expect(returnLink).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/files\/diff\?/),
      returnLink.click(),
    ]);
    await expect(
      statusFilters.getByRole("button", { name: /^变更/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("预算上限");
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toContainText("预算上限");

    const exportLink = page.getByRole("link", {
      name: "导出完整差异 CSV",
    });
    await expect(exportLink).toBeVisible();
    const exportPath =
      `/api/projects/${projectId}/files/diff/export` +
      `?baseline=${baseline.extractionId}` +
      `&comparison=${comparison.extractionId}`;
    const exportResponse = await page.request.get(exportPath);
    expect(exportResponse.status()).toBe(200);
    expect(exportResponse.headers()["content-type"]).toContain(
      "text/csv",
    );
    expect(exportResponse.headers()["content-disposition"]).toContain(
      "attachment",
    );
    const csvText = await exportResponse.text();
    if (process.env.E2E_CSV_EXPORT_PATH) {
      fs.writeFileSync(
        path.resolve(process.env.E2E_CSV_EXPORT_PATH),
        csvText,
        "utf8",
      );
    }
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    const csvRows = parseCsv(csvText);
    expect(csvRows).toHaveLength(15);
    expect(csvRows[0]).toEqual([
      "字段名称",
      "字段键",
      "差异状态",
      "基准识别值",
      "对照识别值",
      "基准客户确认/修正值",
      "对照客户确认/修正值",
      "基准来源页码",
      "对照来源页码",
      "待核对原因",
    ]);
    const exportedBudget = csvRows.find(
      (row) => row[1] === "budgetMax",
    );
    expect(exportedBudget).toBeTruthy();
    expect(exportedBudget![3]).toContain("500000 CNY");
    expect(exportedBudget![4]).toContain("600000 CNY");
    expect(exportedBudget![5]).toContain("客户修正值：520000");
    expect(exportedBudget![7]).toBe("1");
    const exportedFormula = csvRows.find(
      (row) => row[1] === "buildingDescription",
    );
    expect(exportedFormula).toBeTruthy();
    expect(exportedFormula![4]).toBe("'=SUM(1,2)");

    await page.reload({ waitUntil: "domcontentloaded" });
    await filters.waitFor({ state: "visible" });
    await expect(
      statusFilters.getByRole("button", { name: /^变更/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reviewFilters.getByRole("button", { name: /^已核对/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(search).toHaveValue("预算上限");
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toContainText("预算上限");
    await expect
      .poll(() => new URL(page.url()).searchParams.get("field"))
      .toBe("budgetMax");
    await page.screenshot({
      path: path.join(screenshotRoot, "document-diff-returned.png"),
      fullPage: true,
    });

    const printedRows = page.locator(
      'section[aria-label="识别字段差异"] > div',
    );
    const printedRowCount = await printedRows.count();
    const printedManualReview = page.locator(
      '[data-diff-manual-review="budgetMax"]',
    );
    const printedManualReviewForm = printedManualReview.locator(
      '[data-diff-manual-review-form="true"]',
    );
    await page.emulateMedia({ media: "print" });
    await expect(filters).toBeHidden();
    await expect(printedManualReviewForm).toBeHidden();
    await expect(printedManualReview).toBeVisible();
    await expect(printedManualReview).toContainText(
      "DEMO_MOCK 第二次核对：预算值已复核。",
    );
    await expect(unchanged).toBeVisible();
    await expect
      .poll(() =>
        printedRows.evaluateAll(
          (nodes) =>
            nodes.filter(
              (node) => window.getComputedStyle(node).display !== "none",
            ).length,
        ),
      )
      .toBe(printedRowCount);
    await page.screenshot({
      path: path.join(screenshotRoot, "document-diff-print.png"),
      fullPage: true,
    });
    await page.emulateMedia({ media: "screen" });

    await page.goto(
      `/projects/${projectId}/files/diff` +
        `?baseline=${incompleteExtraction.id}` +
        `&comparison=${comparison.extractionId}`,
    );
    await expect(
      page.getByText("至少一份资料的识别尚未完成，暂不能比较。"),
    ).toBeVisible();

    const foreignExtraction =
      await ownerPrisma.fileExtraction.findFirst({
        where: {
          status: "COMPLETED",
          fileVersion: {
            detectedMimeType: "application/pdf",
            file: { projectId: { not: projectId } },
          },
        },
        select: {
          id: true,
          fileVersionId: true,
          fileVersion: {
            select: {
              fileId: true,
            },
          },
        },
      });
    expect(foreignExtraction).toBeTruthy();
    await page.goto(
      `/projects/${projectId}/files/diff` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${foreignExtraction!.id}`,
    );
    await expect(
      page.getByText(
        "所选资料不存在、不属于当前项目或不是 PDF 文件。",
      ),
    ).toBeVisible();
    const foreignExportResponse = await page.request.get(
      `/api/projects/${projectId}/files/diff/export` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${foreignExtraction!.id}`,
    );
    expect(foreignExportResponse.status()).toBe(404);
    const foreignReviewResponse = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: foreignExtraction!.id,
          fieldKey: "budgetMax",
          reviewStatus: "REVIEWED",
          note: "DEMO_MOCK 跨项目写入应被拒绝",
          expectedRevision: 0,
        },
      },
    );
    expect(foreignReviewResponse.status()).toBe(404);
    await page.goto(
      `/projects/${projectId}/files/diff/history` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${foreignExtraction!.id}` +
        `&field=budgetMax`,
    );
    await expect(
      page.getByRole("heading", { name: "页面不存在" }),
    ).toBeVisible();
    await page.goto(
      `/projects/${projectId}/files/${foreignExtraction!.fileVersion.fileId}` +
        `/versions/${foreignExtraction!.fileVersionId}` +
        `/extractions/${foreignExtraction!.id}` +
        "?field=foreign-field#extraction-field-foreign-field",
    );
    await expect(
      page.getByRole("heading", { name: "页面不存在" }),
    ).toBeVisible();

    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: role!.id,
        permissionCode: "file.confirm",
      },
    });
    const revokedReviewResponse = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
          reviewStatus: "REVIEWED",
          note: "DEMO_MOCK 撤权后不应保存",
          expectedRevision: 2,
        },
      },
    );
    expect(revokedReviewResponse.status()).toBe(403);
    await page.goto(diffUrl);
    await expect(page.getByRole("heading", {
      name: "识别字段差异清单",
    })).toBeVisible();
    await expect(
      page.locator('[data-diff-manual-review-form="true"]'),
    ).toHaveCount(0);
    await expect(page.getByText(
      "当前账号没有项目级资料确认权限，只能查看已有核对记录。",
    ).first()).toBeVisible();
    await page.goto(historyHref!);
    await expect(page.getByRole("heading", {
      name: "字段核对历史",
    })).toBeVisible();
    await expect(
      page.locator('[data-review-history-row="true"]'),
    ).toHaveCount(2);
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: role!.id,
          permissionCode: "file.confirm",
        },
      },
      create: {
        roleId: role!.id,
        permissionCode: "file.confirm",
      },
      update: {},
    });

    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: role!.id,
        permissionCode: "file.read",
      },
    });
    const revokedExportResponse = await page.request.get(exportPath);
    expect(revokedExportResponse.status()).toBe(403);
    await page.goto(baselineSourceHref!);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await page.goto(
      `/projects/${projectId}/files/diff` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${comparison.extractionId}`,
    );
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await page.goto(
      `/projects/${projectId}/files/diff/history` +
        `?baseline=${baseline.extractionId}` +
        `&comparison=${comparison.extractionId}` +
        `&field=budgetMax`,
    );
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
  } finally {
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: role!.id,
          permissionCode: "file.read",
        },
      },
      create: {
        roleId: role!.id,
        permissionCode: "file.read",
      },
      update: {},
    });
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: role!.id,
          permissionCode: "file.confirm",
        },
      },
      create: {
        roleId: role!.id,
        permissionCode: "file.confirm",
      },
      update: {},
    });
    await ownerPrisma.$disconnect();
  }
});
