import fs from "node:fs";
import path from "node:path";

import {
  expect,
  test,
  type BrowserContext,
} from "@playwright/test";

import {
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

test("390px isolated preview accounts authenticate and enforce unassigned role gates", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const reviewerUsername = requiredEnv("E2E_QUOTE_REVIEWER_USERNAME");
  const reviewerPassword = requiredEnv("E2E_QUOTE_REVIEWER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/old-building-mvp-preview-smoke",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const contexts: BrowserContext[] = [];
  const createContext = async () => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      locale: "zh-CN",
      timezoneId: "Asia/Shanghai",
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return context;
  };

  try {
    const customerContext = await createContext();
    const customerPage = await customerContext.newPage();
    await signIn(customerContext, customerUsername, customerPassword);
    await customerPage.goto("/projects", { waitUntil: "networkidle" });
    await expect(
      customerPage.getByRole("heading", { name: "我的项目" }),
    ).toBeVisible();
    await expect(
      customerPage.getByRole("link", { name: "新建项目" }),
    ).toBeVisible();
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "preview-customer-projects-390.png"),
    });

    const salesContext = await createContext();
    const salesPage = await salesContext.newPage();
    await signIn(salesContext, salesUsername, salesPassword);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    if (/\/admin\/forbidden$/.test(salesPage.url())) {
      // 演示销售账号尚未被分配项目：应被未分配门禁拒绝。
      await salesPage.screenshot({
        path: path.join(screenshotRoot, "preview-sales-unassigned-390.png"),
      });
    } else {
      // 现场演示把该账号分配到项目后，未分配门禁不再适用；
      // 此时应看到销售工作台，而不是权限错误或空白页。
      await expect(salesPage).toHaveURL(/\/admin\/sales$/);
      await expect(
        salesPage.getByRole("heading", { name: "销售跟进工作台" }),
      ).toBeVisible();
      await salesPage.screenshot({
        path: path.join(screenshotRoot, "preview-sales-workbench-390.png"),
      });
    }

    const adminContext = await createContext();
    const adminPage = await adminContext.newPage();
    await signIn(adminContext, adminUsername, adminPassword);
    await adminPage.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      adminPage.getByRole("heading", { name: "销售跟进工作台" }),
    ).toBeVisible();

    const reviewerContext = await createContext();
    const reviewerPage = await reviewerContext.newPage();
    await signIn(reviewerContext, reviewerUsername, reviewerPassword);
    await reviewerPage.goto("/projects", { waitUntil: "networkidle" });
    await expect(
      reviewerPage.getByRole("heading", { name: "我的项目" }),
    ).toBeVisible();
    await reviewerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "preview-reviewer-projects-390.png",
      ),
    });

    console.log(`PREVIEW_SMOKE_BASE_URL=${baseURL}`);
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});
