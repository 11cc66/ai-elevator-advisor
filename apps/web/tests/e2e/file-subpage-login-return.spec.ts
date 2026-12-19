import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function signOut(page: Page): Promise<void> {
  const response = await page.request.post("/api/auth/sign-out", {
    data: {},
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function fillLogin(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  const signInResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/auth/sign-in/username"),
  );
  await page.getByRole("button", { name: "登录", exact: true }).click();
  expect((await signInResponse).status()).toBe(200);
  await page.waitForURL(
    (url) => !url.pathname.startsWith("/login"),
    { timeout: 30_000 },
  );
}

test("file subpages resume their original route after login", async ({
  page,
}) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const ownerUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/file-subpage-login-return",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerUrl } },
  });
  let customerRoleId: string | null = null;
  let fileReadRemoved = false;

  try {
    const customer = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: customerUsername.toLowerCase() },
      select: { id: true },
    });
    const projectRoles = await ownerPrisma.userRole.findMany({
      where: {
        userId: customer.id,
        scope: "PROJECT",
        projectId: { not: null },
      },
      select: { projectId: true },
    });
    const projectIds = projectRoles
      .map((assignment) => assignment.projectId)
      .filter((value): value is string => Boolean(value));
    expect(projectIds.length).toBeGreaterThan(0);

    const files = await ownerPrisma.file.findMany({
      where: {
        projectId: { in: projectIds },
        currentVersionId: { not: null },
      },
      select: {
        id: true,
        projectId: true,
        displayName: true,
        currentVersion: {
          select: {
            id: true,
            extractions: {
              where: {
                status: "COMPLETED",
                fields: { some: {} },
              },
              orderBy: { extractionVersion: "desc" },
              take: 1,
              select: {
                id: true,
                fields: {
                  orderBy: { fieldKey: "asc" },
                  take: 1,
                  select: { id: true, fieldKey: true },
                },
              },
            },
          },
        },
      },
    });
    const usable = files.flatMap((file) => {
      const extraction = file.currentVersion?.extractions[0];
      const field = extraction?.fields[0];
      if (!file.currentVersion || !extraction || !field) {
        return [];
      }
      return [
        {
          fileId: file.id,
          projectId: file.projectId,
          displayName: file.displayName,
          versionId: file.currentVersion.id,
          extractionId: extraction.id,
          fieldId: field.id,
          fieldKey: field.fieldKey,
        },
      ];
    });
    const projectPair = [...new Set(usable.map((item) => item.projectId))]
      .map((projectId) => ({
        projectId,
        items: usable.filter((item) => item.projectId === projectId),
      }))
      .find((group) => group.items.length >= 2);
    expect(projectPair).toBeTruthy();
    if (!projectPair) {
      throw new Error("Expected two completed PDF extractions.");
    }
    const [baseline, comparison] = projectPair.items;
    if (!baseline || !comparison) {
      throw new Error("Expected baseline and comparison files.");
    }

    const latestReview =
      await ownerPrisma.documentDiffManualReview.findFirst({
        where: {
          projectId: baseline.projectId,
          baselineExtractionId: baseline.extractionId,
          comparisonExtractionId: comparison.extractionId,
          fieldKey: baseline.fieldKey,
        },
        orderBy: { revision: "desc" },
        select: { reviewStatus: true },
      });
    const reviewFilter = latestReview?.reviewStatus ?? "UNREVIEWED";
    const otherProject = await ownerPrisma.project.findFirst({
      where: { id: { notIn: projectIds } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    expect(otherProject).not.toBeNull();
    if (!otherProject) {
      throw new Error("Expected a cross-project fixture.");
    }

    const projectListReturn = "/projects?q=DEMO-MVP&status=ACTIVE";
    const filePath =
      `/projects/${baseline.projectId}/files/${baseline.fileId}` +
      "?returnTo=checklist&returnQ=DEMO-MVP&returnStatus=ACTIVE" +
      `&projectListReturnTo=${encodeURIComponent(projectListReturn)}`;
    const extractionPath =
      `/projects/${baseline.projectId}/files/${baseline.fileId}` +
      `/versions/${baseline.versionId}/extractions/${baseline.extractionId}` +
      `?field=${baseline.fieldId}` +
      `&returnBaseline=${baseline.extractionId}` +
      `&returnComparison=${comparison.extractionId}` +
      "&returnView=ALL" +
      `&returnQuery=${baseline.fieldKey}` +
      `&returnReview=${reviewFilter}` +
      `&returnField=${baseline.fieldKey}` +
      "&returnTo=checklist&returnQ=DEMO-MVP&returnStatus=ACTIVE" +
      `&projectListReturnTo=${encodeURIComponent(projectListReturn)}`;
    const diffPath =
      `/projects/${baseline.projectId}/files/diff` +
      `?baseline=${baseline.extractionId}` +
      `&comparison=${comparison.extractionId}` +
      "&view=ALL" +
      `&q=${baseline.fieldKey}` +
      `&review=${reviewFilter}` +
      `&field=${baseline.fieldKey}`;

    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(filePath, { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${baseline.projectId}/files/${baseline.fileId}\\?`),
    );
    const returnedFileUrl = new URL(page.url());
    expect(returnedFileUrl.searchParams.get("returnTo")).toBe("checklist");
    expect(returnedFileUrl.searchParams.get("returnQ")).toBe("DEMO-MVP");
    expect(returnedFileUrl.searchParams.get("returnStatus")).toBe("ACTIVE");
    expect(returnedFileUrl.searchParams.get("projectListReturnTo")).toBe(
      projectListReturn,
    );
    await expect(
      page.getByRole("heading", { name: baseline.displayName }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /返回文件列表/ }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-01-file-detail-return.png"),
      fullPage: true,
    });

    await signOut(page);
    await page.goto(extractionPath, { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    const returnedExtractionUrl = new URL(page.url());
    expect(returnedExtractionUrl.pathname).toBe(
      `/projects/${baseline.projectId}/files/${baseline.fileId}` +
        `/versions/${baseline.versionId}/extractions/${baseline.extractionId}`,
    );
    expect(returnedExtractionUrl.searchParams.get("field")).toBe(
      baseline.fieldId,
    );
    expect(
      returnedExtractionUrl.searchParams.get("returnBaseline"),
    ).toBe(baseline.extractionId);
    expect(
      returnedExtractionUrl.searchParams.get("returnComparison"),
    ).toBe(comparison.extractionId);
    expect(returnedExtractionUrl.searchParams.get("returnView")).toBe("ALL");
    expect(returnedExtractionUrl.searchParams.get("returnQuery")).toBe(
      baseline.fieldKey,
    );
    expect(returnedExtractionUrl.searchParams.get("returnReview")).toBe(
      reviewFilter,
    );
    expect(returnedExtractionUrl.searchParams.get("returnField")).toBe(
      baseline.fieldKey,
    );
    expect(returnedExtractionUrl.searchParams.get("returnQ")).toBe(
      "DEMO-MVP",
    );
    await expect(
      page.locator(
        `[data-extraction-field-id="${baseline.fieldId}"]`,
      ),
    ).toHaveAttribute("data-source-target", "true");
    const diffReturn = page.locator('[data-diff-return="true"]');
    await expect(diffReturn).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-extraction-field-return.png",
      ),
      fullPage: true,
    });
    await Promise.all([
      page.waitForURL(/\/files\/diff\?/),
      diffReturn.click(),
    ]);
    const returnedDiffUrl = new URL(page.url());
    expect(returnedDiffUrl.searchParams.get("baseline")).toBe(
      baseline.extractionId,
    );
    expect(returnedDiffUrl.searchParams.get("comparison")).toBe(
      comparison.extractionId,
    );
    expect(returnedDiffUrl.searchParams.get("view")).toBe("ALL");
    expect(returnedDiffUrl.searchParams.get("q")).toBe(baseline.fieldKey);
    expect(returnedDiffUrl.searchParams.get("review")).toBe(reviewFilter);
    expect(returnedDiffUrl.searchParams.get("field")).toBe(
      baseline.fieldKey,
    );
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toBeVisible();

    await signOut(page);
    await page.goto(diffPath, { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    const directDiffUrl = new URL(page.url());
    expect(directDiffUrl.searchParams.get("baseline")).toBe(
      baseline.extractionId,
    );
    expect(directDiffUrl.searchParams.get("comparison")).toBe(
      comparison.extractionId,
    );
    expect(directDiffUrl.searchParams.get("view")).toBe("ALL");
    expect(directDiffUrl.searchParams.get("q")).toBe(baseline.fieldKey);
    expect(directDiffUrl.searchParams.get("review")).toBe(reviewFilter);
    expect(directDiffUrl.searchParams.get("field")).toBe(
      baseline.fieldKey,
    );
    await expect(
      page.getByRole("heading", { name: "识别字段差异清单" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "按字段状态筛选" })
        .getByRole("button", { name: /^全部/ }),
    ).toHaveAttribute("aria-pressed", "true");
    const reviewLabel =
      reviewFilter === "REVIEWED"
        ? "已核对"
        : reviewFilter === "FOLLOW_UP_REQUIRED"
          ? "需继续核对"
          : "未核对";
    await expect(
      page
        .getByRole("group", { name: "按人工核对状态筛选" })
        .getByRole("button", { name: new RegExp(`^${reviewLabel}`) }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("搜索字段")).toHaveValue(
      baseline.fieldKey,
    );
    await expect(
      page.locator('[data-diff-return-target="true"]'),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-diff-report-return.png",
      ),
      fullPage: true,
    });

    await signOut(page);
    const crossProjectNext =
      `/projects/${otherProject.id}/files/cross-project-file`;
    await page.goto(
      `/login?next=${encodeURIComponent(crossProjectNext)}`,
      { waitUntil: "networkidle" },
    );
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await expect(
      page.getByRole("heading", { name: "没有访问权限" }),
    ).toBeVisible();

    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    customerRoleId = customerRole.id;
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRole.id,
        permissionCode: "file.read",
      },
    });
    fileReadRemoved = true;
    for (const pathUnderTest of [filePath, extractionPath, diffPath]) {
      await page.goto(pathUnderTest, { waitUntil: "networkidle" });
      await expect(page).toHaveURL(/\/admin\/forbidden$/);
      await expect(
        page.getByRole("heading", { name: "没有访问权限" }),
      ).toBeVisible();
    }
    await page.screenshot({
      path: path.join(screenshotRoot, "390-04-file-read-revoked.png"),
      fullPage: true,
    });

    console.log(`FILE_SUBPAGE_PROJECT_ID=${baseline.projectId}`);
    console.log(`FILE_SUBPAGE_FILE_ID=${baseline.fileId}`);
    console.log(`FILE_SUBPAGE_EXTRACTION_ID=${baseline.extractionId}`);
    console.log(`FILE_SUBPAGE_FIELD_ID=${baseline.fieldId}`);
    console.log(`FILE_SUBPAGE_FIELD_KEY=${baseline.fieldKey}`);
    console.log(
      `FILE_SUBPAGE_COMPARISON_EXTRACTION_ID=${comparison.extractionId}`,
    );
  } finally {
    if (fileReadRemoved && customerRoleId) {
      await ownerPrisma.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRoleId,
            permissionCode: "file.read",
          },
        },
        create: {
          roleId: customerRoleId,
          permissionCode: "file.read",
        },
        update: {},
      });
    }
    await ownerPrisma.$disconnect();
  }
});
