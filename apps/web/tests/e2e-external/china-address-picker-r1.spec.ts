import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

test("guided Guangzhou customer picks province, city, district and street then enters advisor", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/china-address-picker-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `address_picker_${suffix}`;
  const buildingName = `DEMO_MOCK 广州越秀北京街道 ${suffix.toUpperCase()}`;
  const detailAddress = "DEMO_MOCK 北京街道合成门牌 1 号";
  const expectedAddress =
    `广东省 广州市 越秀区 北京街道 ${detailAddress}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 地址选择验收客户",
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);

    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(username);
    await page.getByLabel("密码").fill(customerPassword);
    await page
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await expect(page).toHaveURL(/\/projects$/);
    await page
      .getByRole("link", { name: "开始旧楼加装选型" })
      .click();
    await expect(page).toHaveURL(/\/projects\/new\?guided=1$/);
    await expect(
      page.getByRole("heading", {
        name: "你想给哪栋楼加装电梯？",
      }),
    ).toBeVisible();

    await page.getByLabel("楼栋名称").fill(buildingName);
    await page
      .getByRole("button", { name: /选择所在地区/ })
      .click();
    const regionPicker = page.getByRole("dialog");
    await expect(regionPicker).toBeVisible();
    for (const division of ["广东省", "广州市", "越秀区", "北京街道"]) {
      await regionPicker
        .getByRole("button", { name: division, exact: true })
        .click();
    }
    await regionPicker
      .getByRole("button", { name: "确认地区", exact: true })
      .click();
    await expect(regionPicker).not.toBeVisible();
    await expect(
      page.getByRole("button", { name: /广东省 广州市 越秀区 北京街道/ }),
    ).toBeVisible();

    await page.getByLabel("详细地址（选填）").fill(detailAddress);
    await expect(
      page.locator('input[name="address"]'),
    ).toHaveValue(expectedAddress);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-address-picked-北京街道.png",
      ),
      fullPage: true,
    });

    const projectPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page
      .getByRole("button", { name: "下一步：告诉顾问楼栋情况" })
      .click();
    const projectResponse = await projectPromise;
    expect(
      projectResponse.status(),
      await projectResponse.text(),
    ).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor\\?guided=1$`),
    );
    await expect(
      page.getByRole("heading", { name: "一起了解这栋楼" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-entered-advisor.png",
      ),
      fullPage: true,
    });

    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { name: true, address: true, projectType: true },
    });
    expect(project.name).toBe(buildingName);
    expect(project.address).toBe(expectedAddress);
    expect(project.projectType).toBe("OLD_BUILDING_ADDITION");

    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.getByRole("heading", { name: "一起了解这栋楼" }),
    ).toBeVisible();
    console.log(`ADDRESS_PICKER_PROJECT_ID=${projectId}`);
    console.log(`ADDRESS_PICKER_PROJECT_ADDRESS=${project.address}`);
  } finally {
    await context.close().catch(() => undefined);
    await prisma.$disconnect();
  }
});
