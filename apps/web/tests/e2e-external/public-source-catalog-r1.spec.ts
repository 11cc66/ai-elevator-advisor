import fs from "node:fs";
import path from "node:path";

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
  const response = await page.request.post(
    `/api/admin/catalog/products/${productId}/review`,
    { data: { decision, note } },
  );
  expect(response.status(), await response.text()).toBe(200);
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
    const customerReviewAttempt =
      await customerPage.request.post(
        `/api/admin/catalog/products/${xioId}/review`,
        {
          data: {
            decision: "VERIFIED",
            note: "合成越权审核尝试，应被拒绝。",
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

    const projectResponse = await customerPage.request.post(
      "/api/projects",
      {
        data: {
          name: `DEMO_MOCK 广州旧楼公开资料选型 ${suffix}`,
          address:
            "广东省广州市越秀区 DEMO_MOCK 合成地址（公开资料验收）",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      },
    );
    expect(projectResponse.status(), await projectResponse.text()).toBe(
      201,
    );
    const projectId = (
      (await projectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;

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
    await expect(catalogXio).toContainText("Xmodel 3");
    await expect(catalogXio).toContainText("待核实");
    await expect(catalogXio).toContainText("¥570,000");
    await expect(catalogXio).toContainText("浙江省衢州市");
    await expect(catalogXio).toContainText("有来源支持");
    await expect(catalogXio).toContainText("ccgp.gov.cn");
    await expect(catalogKone).toBeVisible();
    await expect(catalogKone).toContainText("2500 kg");
    await expect(catalogKone).toContainText("120 m");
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

    const conversationResponse =
      await customerPage.request.post(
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
    const messageResponse = await customerPage.request.post(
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
    const patched = await customerPage.request.patch(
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
    const confirmed = await customerPage.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: editable.version } },
    );
    expect(confirmed.status(), await confirmed.text()).toBe(200);
    const confirmedRequirement = (
      (await confirmed.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    const selectionResponse = await customerPage.request.post(
      `/api/projects/${projectId}/selection-runs`,
      {
        data: {
          requirementVersion: confirmedRequirement.version,
        },
      },
    );
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    const selectionRun = (
      (await selectionResponse.json()) as {
        run: { id: string; requirementId: string };
      }
    ).run;
    expect(selectionRun.requirementId).toBe(
      confirmedRequirement.id,
    );

    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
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
    await expect(xioCard).toContainText("630 kg");
    await expect(xioCard).toContainText("5 站");
    await expect(xioCard).toContainText("待核实");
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
