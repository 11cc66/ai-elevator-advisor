import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { assignGlobalRole, createReadyHandoffProject, createSyntheticUser, requiredEnv, signIn, verifyIsolatedTarget } from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });
const DAY_MS = 86_400_000;

test("admin surveyor qualification via formal page: grant, idempotent, non-admin rejected, appears in dispatch list", async ({ browser }) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(process.env.E2E_SCREENSHOT_DIR ?? "test-results/surveyor-qualification");
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `sq_customer_${suffix}`;
  const surveyorUsername = `sq_surveyor_${suffix}`;
  const surveyorName = "DEMO_MOCK 合成勘察员";
  const projectName = `DEMO_MOCK 勘察资格配置 ${suffix.toUpperCase()}`;
  const prisma = new PrismaClient({ datasources: { db: { url: ownerDatabaseUrl } } });
  const customerContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const salesContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const adminContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const results: Record<string, unknown> = { suffix };
  try {
    const customerUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 资格配置客户", password: customerPassword, username: customerUsername });
    await assignGlobalRole(prisma, customerUserId, "CUSTOMER_ACCOUNT");
    const surveyorUserId = await createSyntheticUser(prisma, { name: surveyorName, password: `Sq-surveyor-${suffix}-Pass-2026`, username: surveyorUsername });
    results.surveyorUserId = surveyorUserId;

    await signIn(customerContext, customerUsername, customerPassword);
    const { projectId, handoffId } = await createReadyHandoffProject(customerContext.request, projectName);
    const salesUser = await prisma.user.findUniqueOrThrow({ where: { username: salesUsername }, select: { id: true } });
    await signIn(adminContext, adminUsername, adminPassword);
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/qualifications", { data: { salesUserId: salesUser.id } })).status());
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/assignments", { data: { projectId, handoffId, salesUserId: salesUser.id } })).status());
    await signIn(salesContext, salesUsername, salesPassword);
    const proposedAt = new Date(Date.now() + 2 * DAY_MS); proposedAt.setSeconds(0, 0);
    const proposalResp = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-appointments`, { data: { projectId, handoffId, proposedAt: proposedAt.toISOString() } });
    expect(proposalResp.status()).toBe(201);
    const appointmentId = ((await proposalResp.json()) as { appointmentId: string }).appointmentId;
    expect((await customerContext.request.post(`/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`, { data: { projectId, appointmentId, action: "CONFIRM" } })).status()).toBe(201);
    results.projectId = projectId; results.handoffId = handoffId; results.appointmentId = appointmentId;

    // Before grant: surveyor must NOT be a dispatch candidate.
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(25_000);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const dispatchForm = salesPage.locator(`#sales-handoff-${handoffId} [data-survey-dispatch-form]`);
    await expect(dispatchForm).toBeVisible();
    const beforeIds = await dispatchForm.locator('select[name="surveyorUserId"] option').evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
    expect(beforeIds).not.toContain(surveyorUserId);
    results.beforeGrantCandidate = false;

    // Non-admin (sales) cannot grant qualification.
    const salesGrant = await salesContext.request.post("/api/admin/surveyor-qualifications", { data: { surveyorUserId } });
    results.nonAdminGrantStatus = salesGrant.status();
    expect(salesGrant.status()).toBe(403);

    // Admin grants via the formal page (visible browser).
    const adminPage = await adminContext.newPage();
    adminPage.setDefaultTimeout(25_000);
    await adminPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const qualSection = adminPage.locator("[data-surveyor-qualification-section]");
    await expect(qualSection).toBeVisible();
    const qualForm = qualSection.locator("[data-surveyor-qualification-form]");
    await qualForm.locator('select[name="surveyorUserId"]').selectOption(surveyorUserId);
    await qualSection.scrollIntoViewIfNeeded();
    await adminPage.screenshot({ path: path.join(screenshotRoot, `qual-01-admin-form-${suffix}.png`) });
    const grantPromise = adminPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/admin/surveyor-qualifications"));
    await qualForm.getByRole("button", { name: "授予勘察资格" }).click();
    const grantResp = await grantPromise;
    results.grantStatus = grantResp.status();
    expect(grantResp.status(), await grantResp.text()).toBe(201);
    await expect(qualSection).toContainText("勘察资格已授予");
    await adminPage.screenshot({ path: path.join(screenshotRoot, `qual-02-admin-granted-${suffix}.png`) });

    // Idempotent repeat grant via API (same admin) returns 200 replayed.
    const repeat = await adminContext.request.post("/api/admin/surveyor-qualifications", { data: { surveyorUserId } });
    results.repeatGrantStatus = repeat.status();
    expect(repeat.status()).toBe(200);
    const repeatBody = await repeat.json() as { replayed?: boolean };
    expect(repeatBody.replayed).toBe(true);
    // Only one global qualification row exists.
    const qualRows = await prisma.userRole.count({ where: { userId: surveyorUserId, role: { code: "SURVEYOR_QUALIFIED" }, scope: "GLOBAL" } });
    results.qualificationRowCount = qualRows;
    expect(qualRows).toBe(1);

    // Qualification grants no project access.
    const projectRoles = await prisma.userRole.findMany({ where: { userId: surveyorUserId, projectId }, include: { role: true } });
    results.surveyorProjectRolesAfterGrant = projectRoles.map((r) => r.role.code);
    expect(projectRoles.length).toBe(0);

    // After grant: surveyor appears in the sales dispatch candidate list.
    await salesPage.reload({ waitUntil: "networkidle" });
    const afterIds = await dispatchForm.locator('select[name="surveyorUserId"] option').evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
    expect(afterIds).toContain(surveyorUserId);
    results.afterGrantCandidate = true;
    await dispatchForm.scrollIntoViewIfNeeded();
    await salesPage.screenshot({ path: path.join(screenshotRoot, `qual-03-dispatch-list-after-${suffix}.png`) });

    fs.writeFileSync(path.join(screenshotRoot, `qualification-results-${suffix}.json`), JSON.stringify(results, null, 2));
    console.log("QUALIFICATION_RESULTS=" + JSON.stringify(results));
  } finally {
    await Promise.all([customerContext, salesContext, adminContext].map((c) => c.close().catch(() => undefined)));
    await prisma.$disconnect();
  }
});
