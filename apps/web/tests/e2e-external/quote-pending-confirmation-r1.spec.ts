import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

const DAY_MS = 86_400_000;

test("quote pending badge disappears after the customer confirms the published quote", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const reviewerUsername = requiredEnv("E2E_QUOTE_REVIEWER_USERNAME");
  const reviewerPassword = requiredEnv("E2E_QUOTE_REVIEWER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/quote-pending-confirmation-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 报价待回应确认回归 ${suffix.toUpperCase()}`;
  const customerUsername = `pending_customer_${suffix}`;

  const prisma = new PrismaClient({ datasources: { db: { url: ownerDatabaseUrl } } });
  const customerCtx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const salesCtx = await browser.newContext({ baseURL });
  const adminCtx = await browser.newContext({ baseURL });
  const reviewerCtx = await browser.newContext({ baseURL });

  try {
    const customerId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 待回应确认回归客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(prisma, customerId, "CUSTOMER_ACCOUNT");
    await signIn(customerCtx, customerUsername, customerPassword);
    await signIn(salesCtx, salesUsername, salesPassword);
    await signIn(adminCtx, adminUsername, adminPassword);
    await signIn(reviewerCtx, reviewerUsername, reviewerPassword);

    const { projectId, handoffId } = await createReadyHandoffProject(
      customerCtx.request,
      projectName,
    );
    const salesUser = await prisma.user.findUniqueOrThrow({
      where: { username: salesUsername },
      select: { id: true },
    });
    expect([200, 201]).toContain(
      (await adminCtx.request.post("/api/admin/sales/qualifications", { data: { salesUserId: salesUser.id } })).status(),
    );
    expect([200, 201]).toContain(
      (await adminCtx.request.post("/api/admin/sales/assignments", { data: { projectId, handoffId, salesUserId: salesUser.id } })).status(),
    );
    const reviewerUser = await prisma.user.findUniqueOrThrow({
      where: { username: reviewerUsername },
      select: { id: true },
    });
    expect([200, 201]).toContain(
      (await adminCtx.request.post(`/api/admin/projects/${projectId}/reviewers`, { data: { reviewerRole: "QUOTE_REVIEWER", userId: reviewerUser.id } })).status(),
    );

    const lines = [
      { category: "EQUIPMENT", description: "DEMO_MOCK 设备费", amountYuan: "420000.00" },
      { category: "INSTALLATION", description: "DEMO_MOCK 安装费", amountYuan: "60000.00" },
      { category: "CIVIL_SHAFT", description: "DEMO_MOCK 井道配合费", amountYuan: "30000.00" },
      { category: "TAX", description: "DEMO_MOCK 税费", amountYuan: "10000.00" },
    ];
    const save = await salesCtx.request.post(`/api/admin/sales/${handoffId}/quote`, {
      data: { projectId, handoffId, scope: "DEMO_MOCK 待回应确认回归范围", lines },
    });
    expect(save.status(), await save.text()).toBe(201);
    const v1 = (await save.json()) as { versionId: string };
    expect(
      (await salesCtx.request.post(`/api/admin/sales/${handoffId}/quote/submit`, { data: { projectId, handoffId, draftVersionId: v1.versionId } })).status(),
    ).toBe(200);
    expect(
      (await reviewerCtx.request.post(`/api/admin/quote-reviews/${v1.versionId}`, { data: { projectId, versionId: v1.versionId, decision: "APPROVED" } })).status(),
    ).toBe(200);
    const publish = await salesCtx.request.post(`/api/admin/sales/${handoffId}/quote/publish`, {
      data: { projectId, handoffId, versionId: v1.versionId, validUntil: new Date(Date.now() + 14 * DAY_MS).toISOString() },
    });
    expect(publish.status(), await publish.text()).toBe(200);
    const pub = (await publish.json()) as { publicationId: string };

    const listPage = await customerCtx.newPage();
    listPage.setDefaultTimeout(30_000);
    await listPage.goto("/projects", { waitUntil: "networkidle" });
    const badge = listPage.locator(`[data-quote-pending-link="${projectId}"]`);
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText("报价待回应");
    await listPage.screenshot({ path: path.join(screenshotRoot, "quote-pending-01-badge-before-confirm-390.png") });

    const confirm = await customerCtx.request.post(`/api/projects/${projectId}/quote-confirmations`, {
      data: { projectId, publicationId: pub.publicationId },
    });
    expect(confirm.status(), await confirm.text()).toBe(201);

    await listPage.reload({ waitUntil: "networkidle" });
    await expect(listPage.locator(`[data-quote-pending-link="${projectId}"]`)).toHaveCount(0);
    await listPage.screenshot({ path: path.join(screenshotRoot, "quote-pending-02-badge-after-confirm-390.png") });

    const projectPage = await customerCtx.newPage();
    projectPage.setDefaultTimeout(30_000);
    await projectPage.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    await expect(projectPage.getByText("已记录：此版报价已确认")).toBeVisible();
    await projectPage.screenshot({ path: path.join(screenshotRoot, "quote-pending-03-project-confirmed-390.png"), fullPage: true });

    expect(await prisma.quotationDraftPublicationConfirmation.count({ where: { projectId } })).toBe(1);
  } finally {
    await Promise.all(
      [customerCtx, salesCtx, adminCtx, reviewerCtx].map((c) => c.close().catch(() => undefined)),
    );
    await prisma.$disconnect();
  }
});
