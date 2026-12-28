import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { assignGlobalRole, createSyntheticUser, requiredEnv, signIn, verifyIsolatedTarget } from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });
const DAY_MS = 86_400_000;

async function readyHandoff(request: APIRequestContext, projectName: string, message: string) {
  const projectResponse = await request.post("/api/projects", { data: { name: projectName, address: "中国广东省广州市越秀区 DEMO_MOCK 正向选型报价合成地址", installationScenario: "OLD_BUILDING_ADDITION" } });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = ((await projectResponse.json()) as { project: { id: string } }).project.id;
  const conversationResponse = await request.post(`/api/projects/${projectId}/advisor/conversations`, { data: { installationScenario: "OLD_BUILDING_ADDITION" } });
  expect(conversationResponse.status()).toBe(201);
  const conversationId = ((await conversationResponse.json()) as { conversation: { id: string } }).conversation.id;
  const messageResponse = await request.post(`/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`, { data: { content: message } });
  expect(messageResponse.status(), await messageResponse.text()).toBe(201);
  const requirementVersion = ((await messageResponse.json()) as { requirement: { version: number } }).requirement.version;
  const confirmResponse = await request.post(`/api/projects/${projectId}/requirements/confirm`, { data: { expectedVersion: requirementVersion } });
  expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
  const confirmedVersion = ((await confirmResponse.json()) as { requirement: { version: number } }).requirement.version;
  const selectionResponse = await request.post(`/api/projects/${projectId}/selection-runs`, { data: { requirementVersion: confirmedVersion } });
  expect(selectionResponse.status(), await selectionResponse.text()).toBe(201);
  const handoffResponse = await request.post(`/api/projects/${projectId}/sales-handoff`, { data: { summary: "DEMO_MOCK 正向合成案例交接", budgetConcern: "DEMO_MOCK 预算63-65万，需轮椅通行。" } });
  expect(handoffResponse.status(), await handoffResponse.text()).toBe(201);
  return { projectId, handoffId: ((await handoffResponse.json()) as { handoffId: string }).handoffId };
}

test("forward synthetic case: 10F/8stop/63-65w/wheelchair, R630 adopted, professional review to customer confirmation", async ({ browser }) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const reviewerUsername = requiredEnv("E2E_REVIEWER_USERNAME");
  const reviewerPassword = requiredEnv("E2E_REVIEWER_PASSWORD");
  const screenshotRoot = path.resolve(process.env.E2E_SCREENSHOT_DIR ?? "test-results/forward-selection-quote");
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `fw_customer_${suffix}`;
  const surveyorUsername = `fw_surveyor_${suffix}`;
  const surveyorPassword = `Fw-surveyor-${suffix}-Pass-2026`;
  const projectName = `DEMO_MOCK 正向选型报价 ${suffix.toUpperCase()}`;
  const prisma = new PrismaClient({ datasources: { db: { url: ownerDatabaseUrl } } });
  const customerContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const salesContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const surveyorContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const reviewerContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const adminContext = await browser.newContext({ baseURL });
  const results: Record<string, unknown> = { suffix, projectName };
  try {
    const customerUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 正向客户", password: customerPassword, username: customerUsername });
    await assignGlobalRole(prisma, customerUserId, "CUSTOMER_ACCOUNT");
    const surveyorUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 正向勘察员", password: surveyorPassword, username: surveyorUsername });
    await signIn(customerContext, customerUsername, customerPassword);
    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, reviewerPassword);
    await signIn(adminContext, adminUsername, adminPassword);
    await signIn(surveyorContext, surveyorUsername, surveyorPassword);

    const { projectId, handoffId } = await readyHandoff(customerContext.request, projectName, "住宅旧楼加装，10层，实际停靠8站，层高3.2米，预算63-65万，外装不允许，有图纸，需要轮椅通行。");
    results.projectId = projectId; results.handoffId = handoffId;
    const requirement = await prisma.buildingRequirement.findFirstOrThrow({ where: { projectId }, orderBy: { version: "desc" } });
    results.requirementFields = requirement.fields;

    const salesUser = await prisma.user.findUniqueOrThrow({ where: { username: salesUsername }, select: { id: true } });
    const reviewerUser = await prisma.user.findUniqueOrThrow({ where: { username: reviewerUsername }, select: { id: true } });
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/qualifications", { data: { salesUserId: salesUser.id } })).status());
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/assignments", { data: { projectId, handoffId, salesUserId: salesUser.id } })).status());
    for (const reviewerRole of ["SURVEY_REVIEWER", "QUOTE_REVIEWER"]) {
      expect([200, 201]).toContain((await adminContext.request.post(`/api/admin/projects/${projectId}/reviewers`, { data: { reviewerRole, userId: reviewerUser.id } })).status());
    }
    // Grant surveyor qualification through the controlled admin command (not a DB write).
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/surveyor-qualifications", { data: { surveyorUserId } })).status());

    const appointment = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-appointments`, { data: { projectId, handoffId, proposedAt: new Date(Date.now() + 2 * DAY_MS).toISOString() } });
    expect(appointment.status()).toBe(201);
    const appointmentId = ((await appointment.json()) as { appointmentId: string }).appointmentId;
    expect((await customerContext.request.post(`/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`, { data: { projectId, appointmentId, action: "CONFIRM" } })).status()).toBe(201);
    const dispatchRes = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, { data: { projectId, handoffId, appointmentId, surveyorUserId } });
    expect(dispatchRes.status(), await dispatchRes.text()).toBe(201);
    const dispatchId = ((await dispatchRes.json()) as { dispatchId: string }).dispatchId;
    const reportRes = await surveyorContext.request.post(`/api/survey-tasks/${dispatchId}/report`, { data: { projectId, dispatchId, arrivedAt: new Date(Date.now() - 3_600_000).toISOString(), surveyUnit: "DEMO_MOCK 广州旧楼加装勘察组", measurements: { floorCount: 10, stopCount: 8, floorHeightM: 3.2, shaftWidthMm: 1800, shaftDepthMm: 1900, pitDepthMm: 1500, overheadMm: 4000 }, pendingMaterials: "", nextStep: "DEMO_MOCK 现场记录已提交，等待专业复核。", attachments: [] } });
    expect(reportRes.status(), await reportRes.text()).toBe(201);
    const reportId = ((await reportRes.json()) as { reportId: string }).reportId;
    results.reportId = reportId;

    // Professional review via visible browser: CONFIRMED then verify the 7 measured fields.
    const reviewerPage = await reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(25_000);
    await reviewerPage.goto("/admin/survey-field-reviews", { waitUntil: "networkidle" });
    const reviewForm = reviewerPage.locator(`[data-survey-field-review-form]`).first();
    await expect(reviewForm).toBeVisible();
    const confirmPromise = reviewerPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/survey-field-reviews/${reportId}`));
    await reviewForm.getByRole("button", { name: "通过", exact: true }).click();
    expect((await confirmPromise).status()).toBe(201);
    await reviewerPage.reload({ waitUntil: "networkidle" });
    const verificationForm = reviewerPage.locator(`[data-survey-verification="${reportId}"] [data-survey-verification-form]`);
    await expect(verificationForm).toBeVisible();
    const checkboxes = verificationForm.locator('input[type="checkbox"]');
    const count = await checkboxes.count();
    for (let i = 0; i < count; i++) { await checkboxes.nth(i).check(); }
    const verifyPromise = reviewerPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/survey-field-reports/${reportId}/verification`));
    await verificationForm.getByRole("button", { name: "保存专业复核" }).click();
    expect((await verifyPromise).status()).toBe(201);
    await reviewerPage.screenshot({ path: path.join(screenshotRoot, `fw-01-professional-review-${suffix}.png`) });

    // Post-survey re-selection via visible browser.
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(25_000);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const handoffCard = salesPage.locator(`#sales-handoff-${handoffId}`);
    await expect(handoffCard).toBeVisible();
    const selectPromise = salesPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/sales/${handoffId}/survey-selection`));
    await handoffCard.getByRole("button", { name: "基于勘察结果重新选型" }).click();
    const selectResp = await selectPromise;
    expect(selectResp.status(), await selectResp.text()).toBe(201);
    const selectBody = await selectResp.json() as { handoffId: string; selectionRunId: string };
    const newHandoffId = selectBody.handoffId;
    results.newHandoffId = newHandoffId; results.postSurveySelectionRunId = selectBody.selectionRunId;
    await salesPage.screenshot({ path: path.join(screenshotRoot, `fw-02-reselection-${suffix}.png`) });

    // Sales adopts the qualified R630 configuration via the quote draft page.
    await salesPage.goto(`/admin/sales/${newHandoffId}/quote?projectId=${projectId}`, { waitUntil: "networkidle" });
    const r630Option = salesPage.locator('[data-quote-config-option]').filter({ hasText: "R630" }).filter({ hasText: "630KG-1.0MPS-MRL-8STOP" }).first();
    await expect(r630Option).toBeVisible();
    await r630Option.locator('input[type="radio"]').check();
    await salesPage.locator('textarea[name="scope"]').fill("DEMO_MOCK 勘察后报价范围：含设备、安装、井道配合及税费；不含电力增容与结构加固。");
    await salesPage.locator('input[name="EQUIPMENTDescription"]').fill("DEMO_MOCK R630 设备费");
    await salesPage.locator('input[name="INSTALLATIONDescription"]').fill("DEMO_MOCK 安装费");
    await salesPage.locator('input[name="CIVIL_SHAFTDescription"]').fill("DEMO_MOCK 井道配合费");
    await salesPage.locator('input[name="TAXDescription"]').fill("DEMO_MOCK 税费");
    await salesPage.locator('input[name="EQUIPMENTAmount"]').fill("500000.00");
    await salesPage.locator('input[name="INSTALLATIONAmount"]').fill("60000.00");
    await salesPage.locator('input[name="CIVIL_SHAFTAmount"]').fill("40000.00");
    await salesPage.locator('input[name="TAXAmount"]').fill("30000.00");
    const savePromise = salesPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/sales/${newHandoffId}/quote`));
    await salesPage.getByRole("button", { name: "保存为新版本" }).click();
    const saveResp = await savePromise;
    expect(saveResp.status(), await saveResp.text()).toBe(201);
    const v1 = await saveResp.json() as { versionId: string; version: number };
    results.quoteVersionId = v1.versionId;
    await salesPage.screenshot({ path: path.join(screenshotRoot, `fw-03-quote-adopt-r630-${suffix}.png`) });
    const submitPromise = salesPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/sales/${newHandoffId}/quote/submit`));
    await salesPage.getByRole("button", { name: "提交内部审核" }).click();
    expect((await submitPromise).status()).toBe(200);

    // Independent quote review via visible browser.
    await reviewerPage.goto("/admin/quote-reviews", { waitUntil: "networkidle" });
    const reviewCard = reviewerPage.locator("article").filter({ hasText: projectName }).first();
    await expect(reviewCard).toBeVisible();
    await reviewCard.getByRole("link", { name: "查看并发起审核" }).click();
    await reviewerPage.waitForURL((url) => url.pathname === `/admin/quote-reviews/${v1.versionId}`);
    const approvePromise = reviewerPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/quote-reviews/${v1.versionId}`));
    await reviewerPage.getByRole("button", { name: "审核通过" }).click();
    expect((await approvePromise).status()).toBe(200);

    // Publish via visible browser.
    await salesPage.goto(`/admin/sales/${newHandoffId}/quote?projectId=${projectId}`, { waitUntil: "networkidle" });
    const validUntil = new Date(Date.now() + 14 * DAY_MS).toISOString().slice(0, 10);
    await salesPage.locator('input[name="validUntil"]').fill(validUntil);
    const publishPromise = salesPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/admin/sales/${newHandoffId}/quote/publish`));
    await salesPage.getByRole("button", { name: "确认发布给客户" }).click();
    const publishResp = await publishPromise;
    expect(publishResp.status(), await publishResp.text()).toBe(200);
    const pub1 = await publishResp.json() as { publicationId: string; version: number };
    results.publicationId = pub1.publicationId;

    // Customer views the same model/configuration/spec version and confirms via visible browser.
    const customerPage = await customerContext.newPage();
    customerPage.setDefaultTimeout(25_000);
    await customerPage.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    const adopted = customerPage.locator('[data-quote-adopted-configuration="SELECTED"][data-adopted-configuration-scope="CUSTOMER"]').first();
    await expect(adopted).toBeVisible();
    await expect(adopted).toContainText("R630");
    await expect(adopted).toContainText("630KG-1.0MPS-MRL-8STOP");
    const specVersion = await adopted.getAttribute("data-adopted-configuration-specification-version");
    const configCode = await adopted.getAttribute("data-adopted-configuration-configuration-code");
    results.customerAdopted = { specVersion, configCode };
    expect(configCode).toBe("630KG-1.0MPS-MRL-8STOP");
    const budgetComparison = customerPage.locator("[data-quote-budget-comparison]").first();
    await expect(budgetComparison).toHaveAttribute("data-quote-budget-comparison-state", "NOT_COMPARABLE");
    await customerPage.screenshot({ path: path.join(screenshotRoot, `fw-04-customer-quote-${suffix}.png`), fullPage: true });
    const confirmQuotePromise = customerPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/projects/${projectId}/quote-confirmations`));
    await customerPage.getByRole("button", { name: "确认此版报价，进入合同准备" }).click();
    expect((await confirmQuotePromise).status()).toBe(201);
    await expect(customerPage.locator("[data-quote-confirmation-recorded]").first()).toBeVisible();
    await customerPage.screenshot({ path: path.join(screenshotRoot, `fw-05-customer-confirmed-${suffix}.png`) });
    results.customerConfirmed = true;

    fs.writeFileSync(path.join(screenshotRoot, `forward-results-${suffix}.json`), JSON.stringify(results, null, 2));
    console.log("FORWARD_RESULTS=" + JSON.stringify(results));
  } finally {
    await Promise.all([customerContext, salesContext, surveyorContext, reviewerContext, adminContext].map((c) => c.close().catch(() => undefined)));
    await prisma.$disconnect();
  }
});
