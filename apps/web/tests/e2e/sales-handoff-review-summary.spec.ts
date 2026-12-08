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

async function signIn(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  const response = await page.request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status()).toBe(200);
  const state = await page.request.storageState();
  await page.context().addCookies(state.cookies);
}

async function signOut(page: Page): Promise<void> {
  const response = await page.request.post("/api/auth/sign-out", {
    data: {},
  });
  expect(response.status()).toBe(200);
}

async function uploadPdf(input: {
  page: Page;
  projectId: string;
  name: string;
  buffer: Buffer;
}) {
  const intentResponse = await input.page.request.post(
    `/api/projects/${input.projectId}/files/upload-intents`,
    {
      headers: {
        "Idempotency-Key": `r21-upload-${crypto.randomUUID()}`,
      },
      data: {
        displayName: input.name,
        originalFilename: input.name,
        declaredMimeType: "application/pdf",
        declaredSizeBytes: input.buffer.byteLength,
      },
    },
  );
  expect(intentResponse.status()).toBe(201);
  const intent = (
    (await intentResponse.json()) as {
      uploadIntent: { uploadPath: string };
    }
  ).uploadIntent;
  const response = await input.page.request.put(intent.uploadPath, {
    headers: {
      "Content-Type": "application/pdf",
    },
    data: input.buffer,
  });
  expect(response.status(), await response.text()).toBe(201);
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

test("sales handoff pending-review snapshot closes through the UI", async ({
  page,
}) => {
  test.setTimeout(360_000);
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const salesOtherUsername = requiredEnv("E2E_SALES_OTHER_USERNAME");
  const salesOtherPassword = requiredEnv("E2E_SALES_OTHER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/sales-handoff-review-summary",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const baselinePdf = createSyntheticPdf([
    "Project: Guangzhou Yuexiu Baseline",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    "External installation: Allowed",
    "Building description: Guangzhou synthetic old residential building",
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
    "Building description: Revised synthetic comparison document",
    "Building type: Masonry-concrete",
    "Building height: 24.0 m",
    "Shaft width: 2200 mm",
    "Shaft depth: 1800 mm",
    "Pit depth: 1500 mm",
    "Overhead: 4500 mm",
  ]);

  await signIn(page, customerUsername, customerPassword);
  const projectName = `DEMO_MOCK 广州旧楼交接待核对 ${Date.now().toString(36).toUpperCase()}`;
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: projectName,
      address: "中国广东省广州市越秀区 DEMO_MOCK 合成旧楼地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;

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

  await page.goto(`/projects/${projectId}/files`);
  await page
    .getByRole("link", { name: "两版 PDF 差异核对" })
    .click();
  await page.waitForURL(
    new RegExp(`/projects/${projectId}/files/diff$`),
  );
  await expect(
    page.getByRole("heading", { name: "两版 PDF 资料差异核对" }),
  ).toBeVisible();
  await page
    .locator('select[name="baseline"]')
    .selectOption(baseline.extractionId);
  await page
    .locator('select[name="comparison"]')
    .selectOption(comparison.extractionId);
  await page
    .getByRole("button", { name: "生成差异清单" })
    .click();
  const budget = page.locator('[data-diff-field="budgetMax"]');
  const manualReview = budget.locator(
    '[data-diff-manual-review="budgetMax"]',
  );
  await manualReview
    .getByLabel("核对状态")
    .selectOption("FOLLOW_UP_REQUIRED");
  await manualReview
    .getByLabel("备注")
    .fill("DEMO_MOCK budget difference needs review");
  await manualReview
    .getByRole("button", { name: "保存人工核对" })
    .click();
  await expect(
    manualReview.locator('[data-diff-manual-review-status]'),
  ).toHaveAttribute(
    "data-diff-manual-review-status",
    "FOLLOW_UP_REQUIRED",
  );

  const extractionPath =
    `/api/projects/${projectId}/files/${baseline.fileVersion.fileId}` +
    `/versions/${baseline.fileVersion.id}/extractions/${baseline.extractionId}`;
  const detailResponse = await page.request.get(extractionPath);
  expect(detailResponse.status()).toBe(200);
  const detail = (await detailResponse.json()) as {
    extraction: {
      fields: Array<{
        id: string;
        fieldKey: string;
        fieldClassification: "ORDINARY" | "PROFESSIONAL";
        latestReviewSequence: number;
        availableActions: { canConfirm: boolean };
      }>;
    };
  };
  const reviewBase =
    `/api/projects/${projectId}/files/${baseline.fileVersion.fileId}` +
    `/versions/${baseline.fileVersion.id}/extractions/${baseline.extractionId}` +
    `/fields`;
  for (const field of detail.extraction.fields.filter(
    (entry) => entry.fieldClassification === "ORDINARY",
  )) {
    const response = await page.request.post(
      `${reviewBase}/${field.id}/reviews`,
      {
        data:
          field.fieldKey === "budgetMax"
            ? {
                action: "CORRECT",
                correctedRawValue: 520_000,
                expectedReviewSequence: field.latestReviewSequence,
              }
            : {
                action: "CONFIRM",
                expectedReviewSequence: field.latestReviewSequence,
              },
      },
    );
    expect(response.status()).toBe(201);
  }

  const fromExtraction = await page.request.post(
    `/api/projects/${projectId}/requirements/from-extraction`,
    {
      data: {
        fileId: baseline.fileVersion.fileId,
        versionId: baseline.fileVersion.id,
        extractionId: baseline.extractionId,
      },
    },
  );
  expect(fromExtraction.status()).toBe(201);
  const advisorPath = (
    (await fromExtraction.json()) as { advisorPath: string }
  ).advisorPath;
  await page.goto(advisorPath);
  await page.getByRole("button", { name: "确认需求" }).click();
  await expect(page.getByText("需求已确认", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "生成初步方案" }).click();
  await page.waitForURL(new RegExp(`/projects/${projectId}$`));
  await expect(
    page.getByRole("heading", { name: "初步推荐历史" }),
  ).toBeVisible();

  await page.goto(
    `/projects/${projectId}?baseline=${baseline.extractionId}&comparison=${comparison.extractionId}#sales-handoff`,
  );
  await page
    .locator('textarea[name="summary"]')
    .fill("DEMO_MOCK 广州旧楼需求已确认，请销售继续跟进。");
  await page
    .locator('textarea[name="budgetConcern"]')
    .fill("请销售确认预算与安装范围。");
  await page.getByRole("button", { name: "加载核对摘要" }).click();
  await expect(
    page.getByText("预算上限", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("需继续核对", { exact: true })).toBeVisible();

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  try {
    const latest = await ownerPrisma.documentDiffManualReview.findFirst({
      where: {
        projectId,
        baselineExtractionId: baseline.extractionId,
        comparisonExtractionId: comparison.extractionId,
        fieldKey: "budgetMax",
      },
      orderBy: { revision: "desc" },
    });
    expect(latest).not.toBeNull();
    const staleRevision = await page.request.post(
      `/api/projects/${projectId}/files/diff/reviews`,
      {
        data: {
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: "budgetMax",
          reviewStatus: "FOLLOW_UP_REQUIRED",
          note: "DEMO_MOCK stale preview revision",
          expectedRevision: latest!.revision,
        },
      },
    );
    expect(staleRevision.status()).toBe(201);

    const staleHandoff = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await page.getByRole("button", { name: "提交销售交接" }).click();
    expect((await staleHandoff).status()).toBe(409);
    await expect(
      page.getByText("核对事项已在预览后更新，请重新加载后提交。"),
    ).toBeVisible();

    const refreshedPreview = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes(
          `/api/projects/${projectId}/sales-handoff/review-preview`,
        ),
    );
    await page.getByRole("button", { name: "加载核对摘要" }).click();
    expect((await refreshedPreview).status()).toBe(200);
    const handoffPayload = {
      summary: "DEMO_MOCK 广州旧楼需求已确认，请销售继续跟进。",
      budgetConcern: "请销售确认预算与安装范围。",
      reviewShareMode: "BOUND_PAIR",
      baselineExtractionId: baseline.extractionId,
      comparisonExtractionId: comparison.extractionId,
      reviewSnapshotDigest: (
        (await (
          await page.request.get(
            `/api/projects/${projectId}/sales-handoff/review-preview` +
              `?baseline=${baseline.extractionId}` +
              `&comparison=${comparison.extractionId}`,
          )
        ).json()) as { snapshotDigest: string }
      ).snapshotDigest,
    };
    const handoffResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await page.getByRole("button", { name: "提交销售交接" }).click();
    const handoffResponse = await handoffResponsePromise;
    expect(handoffResponse.status()).toBe(201);
    const handoff = (await handoffResponse.json()) as {
      handoffId: string;
      snapshotState: string;
      itemCount: number;
    };
    expect(handoff.snapshotState).toBe("SNAPSHOT_ITEMS");
    expect(handoff.itemCount).toBeGreaterThanOrEqual(1);
    const requestId = handoffResponse.headers()["x-request-id"];
    expect(requestId).toBeTruthy();

    const replayResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        headers: { "X-Request-Id": requestId! },
        data: handoffPayload,
      },
    );
    expect(replayResponse.status()).toBe(200);
    const replay = (await replayResponse.json()) as {
      handoffId: string;
      snapshotState: string;
      itemCount: number;
      replayed: boolean;
    };
    expect(replay).toMatchObject({
      handoffId: handoff.handoffId,
      snapshotState: handoff.snapshotState,
      itemCount: handoff.itemCount,
      replayed: true,
    });

    const customerUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: customerUsername.toLowerCase() },
      select: { id: true },
    });
    const customerRole = await ownerPrisma.userRole.findFirstOrThrow({
      where: {
        userId: customerUser.id,
        projectId,
        role: { code: "CUSTOMER" },
      },
    });
    let customerRoleRevoked = false;
    try {
      await ownerPrisma.userRole.delete({ where: { id: customerRole.id } });
      customerRoleRevoked = true;
      const revokedReplay = await page.request.post(
        `/api/projects/${projectId}/sales-handoff`,
        {
          headers: { "X-Request-Id": requestId! },
          data: handoffPayload,
        },
      );
      expect(revokedReplay.status()).toBe(403);
      const revokedBody = await revokedReplay.text();
      expect(revokedBody).not.toContain(handoff.handoffId);
      expect(revokedBody).not.toContain("SNAPSHOT_ITEMS");
    } finally {
      if (customerRoleRevoked) {
        await ownerPrisma.userRole.create({
          data: {
            id: customerRole.id,
            userId: customerRole.userId,
            roleId: customerRole.roleId,
            scope: customerRole.scope,
            projectId: customerRole.projectId,
          },
        });
      }
    }
    await page.screenshot({
      path: path.join(screenshotRoot, "customer-preview-and-handoff.png"),
      fullPage: true,
    });

    await signOut(page);
    await signIn(page, adminUsername, adminPassword);
    await page.goto("/admin/sales");
    const qualificationForm = page.locator("form").filter({
      has: page.getByRole("button", { name: "授予销售资格" }),
    });
    const qualificationOption = qualificationForm
      .locator("option")
      .filter({ hasText: salesUsername });
    if (await qualificationOption.count()) {
      const value = await qualificationOption.first().getAttribute("value");
      await qualificationForm
        .locator('select[name="salesUserId"]')
        .selectOption(value!);
      const qualificationResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/api/admin/sales/qualifications"),
      );
      await qualificationForm
        .getByRole("button", { name: "授予销售资格" })
        .click();
      expect((await qualificationResponse).status()).toBe(201);
      await page.reload();
    }
    const pendingArticle = page
      .locator("article")
      .filter({ hasText: projectName })
      .filter({ has: page.getByRole("button", { name: "确认分配" }) });
    await expect(pendingArticle).toBeVisible();
    const assignmentOption = pendingArticle
      .locator("option")
      .filter({ hasText: salesUsername });
    const assignmentValue =
      await assignmentOption.first().getAttribute("value");
    await pendingArticle
      .locator('select[name="salesUserId"]')
      .selectOption(assignmentValue!);
    const assignResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/admin/sales/assignments"),
    );
    await pendingArticle
      .getByRole("button", { name: "确认分配" })
      .click();
    expect((await assignResponsePromise).status()).toBe(201);
    await page.reload();
    const adminManagedCard = page
      .locator("section")
      .filter({ hasText: projectName })
      .first();
    await expect(adminManagedCard).toBeVisible();
    const adminReviewSummary = adminManagedCard.locator(
      '[data-sales-handoff-review-summary="UNAVAILABLE"]',
    );
    await expect(adminReviewSummary).toContainText("暂不可用");
    await expect(adminReviewSummary.locator("li")).toHaveCount(0);

    await signOut(page);
    await signIn(page, salesUsername, salesPassword);
    await page.goto("/admin/sales");
    const salesCard = page
      .locator("section")
      .filter({ hasText: projectName })
      .first();
    await expect(salesCard).toContainText("待核对事项");
    await expect(salesCard).toContainText("预算上限");
    await expect(salesCard).toContainText("需继续核对");
    await page.screenshot({
      path: path.join(screenshotRoot, "sales-review-summary.png"),
      fullPage: true,
    });

    const otherSales = await ownerPrisma.user.findFirst({
      where: { username: salesOtherUsername.toLowerCase() },
      select: { id: true },
    });
    expect(otherSales).not.toBeNull();
    await ownerPrisma.userRole.create({
      data: {
        userId: otherSales!.id,
        roleId: (
          await ownerPrisma.role.findUniqueOrThrow({
            where: { code: "SALES" },
            select: { id: true },
          })
        ).id,
        scope: "PROJECT",
        projectId,
      },
    });
    const qualifiedRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification = await ownerPrisma.userRole.findFirst({
      where: {
        userId: otherSales!.id,
        roleId: qualifiedRole.id,
        scope: "GLOBAL",
        projectId: null,
      },
    });
    if (!existingQualification) {
      await ownerPrisma.userRole.create({
        data: {
          userId: otherSales!.id,
          roleId: qualifiedRole.id,
          scope: "GLOBAL",
        },
      });
    }
    await expect(
      ownerPrisma.salesHandoff.update({
        where: { id: handoff.handoffId },
        data: { assignedToId: otherSales!.id },
      }),
    ).rejects.toThrow(/assignee is immutable after first assignment/);

    const snapshot = await ownerPrisma.salesHandoffReviewSnapshot.findUnique({
      where: { handoffId: handoff.handoffId },
    });
    expect(snapshot).not.toBeNull();
    const snapshotItems =
      await ownerPrisma.salesHandoffReviewSnapshotItem.findMany({
        where: { snapshotId: snapshot!.id },
        select: { fieldLabelSnapshot: true },
      });
    expect(snapshotItems.map((item) => item.fieldLabelSnapshot)).toContain(
      "预算上限",
    );
    const boundHandoff = await ownerPrisma.salesHandoff.findUnique({
      where: { id: handoff.handoffId },
      select: {
        projectId: true,
        boundRequirementId: true,
        boundSelectionRunId: true,
      },
    });
    expect(boundHandoff?.projectId).toBe(projectId);
    expect(boundHandoff?.boundRequirementId).toBeTruthy();
    expect(boundHandoff?.boundSelectionRunId).toBeTruthy();
    expect(snapshot?.projectId).toBe(projectId);
    expect(snapshot?.baselineExtractionId).toBe(baseline.extractionId);
    expect(snapshot?.comparisonExtractionId).toBe(comparison.extractionId);

    await signOut(page);
    await signIn(page, salesOtherUsername, salesOtherPassword);
    await page.goto("/admin/sales");
    await expect(page.getByText(projectName)).toHaveCount(0);
    await expect(page.getByText("预算上限", { exact: true })).toHaveCount(0);
    await expect(page.getByText("需继续核对", { exact: true })).toHaveCount(0);

    await signOut(page);
    await signIn(page, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expect(
      page.getByText("DEMO_MOCK budget difference needs review"),
    ).toHaveCount(0);
    await expect(page.getByText("请销售确认预算与安装范围。")).toHaveCount(0);
  } finally {
    await ownerPrisma.$disconnect();
  }
});
