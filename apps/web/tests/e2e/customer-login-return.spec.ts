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
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

test("customer login returns to authorized application pages", async ({
  page,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const reviewerUsername = requiredEnv("E2E_SALES_OTHER_USERNAME");
  const reviewerPassword = requiredEnv("E2E_SALES_OTHER_PASSWORD");
  const ownerUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-login-return",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerUrl } },
  });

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

    const publication =
      await ownerPrisma.quotationDraftPublication.findFirst({
        where: { projectId: { in: projectIds } },
        orderBy: { publishedAt: "desc" },
        select: { id: true, projectId: true },
      });
    expect(publication).not.toBeNull();
    if (!publication) {
      throw new Error("Expected an accessible published quote fixture.");
    }
    const project = await ownerPrisma.project.findUniqueOrThrow({
      where: { id: publication.projectId },
      select: { id: true, name: true },
    });
    let otherProject = await ownerPrisma.project.findFirst({
      where: { id: { notIn: projectIds } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (!otherProject) {
      const adminLogin = await page.request.post(
        "/api/auth/sign-in/username",
        {
          data: {
            username: adminUsername,
            password: adminPassword,
          },
        },
      );
      expect(adminLogin.status(), await adminLogin.text()).toBe(200);
      const crossProject = await page.request.post("/api/projects", {
        data: {
          name: `DEMO_MOCK 跨项目隔离 ${Date.now().toString(36)}`,
          address: "中国广东省广州市 DEMO_MOCK 隔离地址",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      });
      expect(
        crossProject.status(),
        await crossProject.text(),
      ).toBe(201);
      otherProject = (
        (await crossProject.json()) as {
          project: { id: string };
        }
      ).project;
      await signOut(page);
    }

    const sales = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
    const reviewer = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: reviewerUsername.toLowerCase() },
      select: { id: true },
    });
    const [salesRole, reviewerRole] = await Promise.all([
      ownerPrisma.role.findUniqueOrThrow({
        where: { code: "SALES" },
        select: { id: true },
      }),
      ownerPrisma.role.findUniqueOrThrow({
        where: { code: "SURVEY_REVIEWER" },
        select: { id: true },
      }),
    ]);
    for (const assignment of [
      { userId: sales.id, roleId: salesRole.id },
      { userId: reviewer.id, roleId: reviewerRole.id },
    ]) {
      const existing = await ownerPrisma.userRole.findFirst({
        where: {
          ...assignment,
          scope: "PROJECT",
          projectId: project.id,
        },
        select: { id: true },
      });
      if (!existing) {
        await ownerPrisma.userRole.create({
          data: {
            ...assignment,
            scope: "PROJECT",
            projectId: project.id,
          },
        });
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByText(project.name).first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-01-default-projects.png"),
      fullPage: true,
    });

    await signOut(page);
    const projectReturnTo =
      `/projects?q=${encodeURIComponent(project.name)}&status=ACTIVE`;
    const projectNext =
      `/projects/${project.id}?returnTo=${encodeURIComponent(projectReturnTo)}` +
      "&baseline=DEMO-baseline&comparison=DEMO-comparison";
    await page.goto(projectNext, { waitUntil: "networkidle" });
    expect(new URL(page.url()).searchParams.get("next")).toBe(projectNext);
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project.id}\\?returnTo=`),
    );
    const returnedProjectUrl = new URL(page.url());
    expect(returnedProjectUrl.searchParams.get("returnTo")).toBe(
      projectReturnTo,
    );
    expect(returnedProjectUrl.searchParams.get("baseline")).toBe(
      "DEMO-baseline",
    );
    expect(returnedProjectUrl.searchParams.get("comparison")).toBe(
      "DEMO-comparison",
    );
    await expect(page.getByRole("heading", { name: project.name })).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-02-project-return.png"),
      fullPage: true,
    });

    await signOut(page);
    const filesNext =
      `/projects/${project.id}/files?returnTo=checklist` +
      "&returnQ=DEMO-001&returnStatus=ACTIVE" +
      `&projectListReturnTo=${encodeURIComponent(projectReturnTo)}`;
    await page.goto(filesNext, { waitUntil: "networkidle" });
    expect(new URL(page.url()).searchParams.get("next")).toBe(filesNext);
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project.id}/files\\?returnTo=checklist`),
    );
    const returnedFilesUrl = new URL(page.url());
    expect(returnedFilesUrl.searchParams.get("returnTo")).toBe("checklist");
    expect(returnedFilesUrl.searchParams.get("returnQ")).toBe("DEMO-001");
    expect(returnedFilesUrl.searchParams.get("returnStatus")).toBe(
      "ACTIVE",
    );
    expect(returnedFilesUrl.searchParams.get("projectListReturnTo")).toBe(
      projectReturnTo,
    );
    await expect(
      page.getByRole("heading", { name: "文件与版本" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "返回待补清单" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-03-files-filter-return.png"),
      fullPage: true,
    });

    await signOut(page);
    const quoteNext =
      `/projects/${project.id}/quotes/${publication.id}/print`;
    await page.goto(quoteNext, { waitUntil: "networkidle" });
    expect(new URL(page.url()).searchParams.get("next")).toBe(quoteNext);
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(new RegExp(`${quoteNext}$`));
    await expect(
      page.locator("[data-quote-print-page]"),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-04-quote-print-return.png"),
      fullPage: true,
    });

    await page.goto(
      `/login?next=${encodeURIComponent(`/projects/${project.id}`)}`,
      { waitUntil: "networkidle" },
    );
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`));

    await page.goto(
      `/login?next=${encodeURIComponent("https://external.invalid/phish")}`,
      { waitUntil: "networkidle" },
    );
    await expect(page).toHaveURL(/\/projects$/);

    await signOut(page);
    const crossProjectNext =
      `/projects/${otherProject.id}/files?returnTo=checklist`;
    await page.goto(
      `/login?next=${encodeURIComponent(crossProjectNext)}`,
      { waitUntil: "networkidle" },
    );
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await expect(
      page.getByRole("heading", { name: "没有访问权限" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-05-cross-project-denied.png"),
      fullPage: true,
    });

    await signOut(page);
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, salesUsername, salesPassword);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(
      page.getByRole("link", { name: "销售跟进", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-06-sales-admin-entry.png"),
    });

    await signOut(page);
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, reviewerUsername, reviewerPassword);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(
      page.getByRole("link", { name: "勘察资料审核", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "390-07-reviewer-admin-entry.png"),
    });

    console.log(`LOGIN_RETURN_PROJECT_ID=${project.id}`);
    console.log(`LOGIN_RETURN_PUBLICATION_ID=${publication.id}`);
    console.log(`LOGIN_RETURN_CROSS_PROJECT_ID=${otherProject.id}`);
  } finally {
    await ownerPrisma.$disconnect();
  }
});
