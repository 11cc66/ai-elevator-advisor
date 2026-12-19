import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured`);
  }
  return value;
}

async function signIn(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function signOut(request: APIRequestContext): Promise<void> {
  const response = await request.post("/api/auth/sign-out", { data: {} });
  expect(response.status(), await response.text()).toBe(200);
}

async function createCustomer(
  page: Page,
  name: string,
): Promise<string> {
  const response = await page.request.post("/api/admin/customers", {
    data: {
      organizationName: name,
      contactName: "DEMO_MOCK 联系人",
      contactPhone: "",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (
    (await response.json()) as {
      customer: { id: string };
    }
  ).customer.id;
}

async function createProjectForCustomer(
  page: Page,
  customerId: string,
  name: string,
): Promise<{ id: string; projectCode: string }> {
  const response = await page.request.post("/api/admin/projects", {
    data: {
      customerId,
      name,
      address: "中国广东省广州市越秀区 DEMO_MOCK 筛选地址",
      projectType: "OLD_BUILDING_ELEVATOR",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (
    (await response.json()) as {
      project: { id: string; projectCode: string };
    }
  ).project;
}

async function createCustomerUser(
  ownerPrisma: PrismaClient,
  input: {
    username: string;
    name: string;
    password: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@dev.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
  });
  await ownerPrisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      password: await hashPassword(input.password),
      userId,
    },
  });
  return userId;
}

async function applyFilters(
  page: Page,
  query: string,
  status = "",
): Promise<void> {
  await page
    .getByLabel("搜索项目名称或编号")
    .fill(query);
  await page.getByLabel("项目状态").selectOption(status);
  await Promise.all([
    page.waitForURL(/\/projects\?/),
    page.getByRole("button", { name: "应用筛选" }).click(),
  ]);
  await page.waitForLoadState("networkidle");
}

test("project search and status filters persist and isolate customers", async ({
  page,
}) => {
  test.setTimeout(300_000);

  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/project-search-filter",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });

  try {
    const suffix = Date.now().toString(36).toUpperCase();
    const prefix = `DEMO_MOCK 筛选项目 ${suffix}`;

    await signIn(page.request, adminUsername, adminPassword);
    const primaryCustomerId = await createCustomer(
      page,
      `DEMO_MOCK 筛选客户甲 ${suffix}`,
    );
    const otherCustomerId = await createCustomer(
      page,
      `DEMO_MOCK 筛选客户乙 ${suffix}`,
    );
    const alpha = await createProjectForCustomer(
      page,
      primaryCustomerId,
      `${prefix} ALPHA`,
    );
    const beta = await createProjectForCustomer(
      page,
      primaryCustomerId,
      `${prefix} BETA`,
    );
    const gamma = await createProjectForCustomer(
      page,
      primaryCustomerId,
      `${prefix} GAMMA`,
    );
    const otherProject = await createProjectForCustomer(
      page,
      otherCustomerId,
      `DEMO_MOCK 客户乙项目 ${suffix}`,
    );

    await ownerPrisma.project.update({
      where: { id: alpha.id },
      data: { status: "ACTIVE" },
    });
    await ownerPrisma.project.update({
      where: { id: beta.id },
      data: { status: "DRAFT" },
    });
    await ownerPrisma.project.update({
      where: { id: gamma.id },
      data: { status: "ARCHIVED" },
    });

    const primaryUsername = `filter_primary_${suffix.toLowerCase()}`;
    const secondaryUsername = `filter_secondary_${suffix.toLowerCase()}`;
    const primaryUserId = await createCustomerUser(ownerPrisma, {
      username: primaryUsername,
      name: `DEMO_MOCK 筛选客户甲 ${suffix}`,
      password: customerPassword,
    });
    const otherUserId = await createCustomerUser(ownerPrisma, {
      username: secondaryUsername,
      name: `DEMO_MOCK 筛选客户乙 ${suffix}`,
      password: customerPassword,
    });
    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    await ownerPrisma.userRole.createMany({
      data: [
        ...[alpha, beta, gamma].map((project) => ({
          userId: primaryUserId,
          roleId: customerRole.id,
          scope: "PROJECT" as const,
          projectId: project.id,
        })),
        {
          userId: otherUserId,
          roleId: customerRole.id,
          scope: "PROJECT" as const,
          projectId: otherProject.id,
        },
      ],
    });
    console.log(`PRIMARY_CUSTOMER_USERNAME=${primaryUsername}`);
    console.log(`SECONDARY_CUSTOMER_USERNAME=${secondaryUsername}`);

    await signOut(page.request);
    await signIn(page.request, secondaryUsername, customerPassword);
    await page.goto("/projects");
    await expect(
      page.locator(`[data-project-id="${otherProject.id}"]`),
    ).toContainText(otherProject.projectCode);
    await expect(page.getByText(prefix, { exact: false })).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "01-other-customer-projects.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, primaryUsername, customerPassword);
    await page.goto("/projects");
    await expect(page.getByLabel("项目状态")).toContainText(
      "事项推进中",
    );

    await applyFilters(page, prefix);
    await expect(page.locator("[data-project-id]")).toHaveCount(3);
    await expect(page.locator("[data-project-id]").nth(0)).toHaveAttribute(
      "data-project-id",
      gamma.id,
    );
    await expect(page.locator("[data-project-id]").nth(1)).toHaveAttribute(
      "data-project-id",
      beta.id,
    );
    await expect(page.locator("[data-project-id]").nth(2)).toHaveAttribute(
      "data-project-id",
      alpha.id,
    );

    await page.getByLabel("项目状态").selectOption("ACTIVE");
    await Promise.all([
      page.waitForURL(
        /\/projects\?q=.*&status=ACTIVE$/,
      ),
      page.getByRole("button", { name: "应用筛选" }).click(),
    ]);
    await expect(page.locator("[data-project-id]")).toHaveCount(1);
    await expect(page.locator("[data-project-id]").first()).toHaveAttribute(
      "data-project-id",
      alpha.id,
    );
    await page.reload();
    await expect(page.getByLabel("搜索项目名称或编号")).toHaveValue(prefix);
    await expect(page.getByLabel("项目状态")).toHaveValue("ACTIVE");
    await expect(page.locator("[data-project-id]")).toHaveCount(1);
    await expect(page.locator("[data-project-id]").first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "02-combined-filter.png"),
      fullPage: true,
    });

    const returnHref = `/projects?${new URLSearchParams({
      q: prefix,
      status: "ACTIVE",
    }).toString()}`;
    await page.locator("[data-project-id]").first().click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${alpha.id}\\?returnTo=`),
    );
    await expect(
      page.getByRole("link", { name: "← 返回项目列表" }),
    ).toHaveAttribute("href", returnHref);
    await page.getByRole("link", { name: "← 返回项目列表" }).click();
    await expect(page).toHaveURL(returnHref);
    await expect(page.getByLabel("搜索项目名称或编号")).toHaveValue(prefix);
    await expect(page.getByLabel("项目状态")).toHaveValue("ACTIVE");
    await expect(page.locator("[data-project-id]")).toHaveCount(1);
    await expect(page.locator("[data-project-id]").first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "03-return-restored.png"),
      fullPage: true,
    });

    await applyFilters(page, beta.projectCode.toLowerCase());
    await expect(page.locator("[data-project-id]")).toHaveCount(1);
    await expect(page.locator("[data-project-id]").first()).toHaveAttribute(
      "data-project-id",
      beta.id,
    );

    await applyFilters(
      page,
      `DEMO_MOCK 客户乙项目 ${suffix}`,
    );
    await expect(
      page.locator('[data-project-list-empty="NO_MATCHES"]'),
    ).toBeVisible();
    await expect(page.locator("[data-project-id]")).toHaveCount(0);
    await expect(page.getByText("DEMO_MOCK 客户乙项目", { exact: false })).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "04-no-matches.png"),
      fullPage: true,
    });

    await page
      .getByRole("link", { name: "清除筛选，查看全部项目" })
      .click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByLabel("搜索项目名称或编号")).toHaveValue("");
    await expect(page.getByLabel("项目状态")).toHaveValue("");
    await expect(page.locator(`[data-project-id="${alpha.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-project-id="${beta.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-project-id="${gamma.id}"]`)).toBeVisible();
    await expect(
      page.locator(`[data-project-id="${otherProject.id}"]`),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "05-cleared-filters.png"),
      fullPage: true,
    });
  } finally {
    await ownerPrisma.$disconnect();
  }
});
