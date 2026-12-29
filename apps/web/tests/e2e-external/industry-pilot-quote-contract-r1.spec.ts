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
const PDF_BUFFER = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  "utf8",
);

test("industry pilot quote revision, stale confirmation rejection and signed contract archive", async ({
  browser,
}) => {
  test.setTimeout(900_000);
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
  const otherSalesUsername = requiredEnv("E2E_OTHER_SALES_USERNAME");
  const otherSalesPassword = requiredEnv("E2E_OTHER_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ?? "test-results/industry-pilot-quote-contract-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 行业试用报价合同闭环 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_customer_${suffix}`;
  const surveyorUsername = `quote_surveyor_${suffix}`;
  const otherCustomerUsername = `quote_other_customer_${suffix}`;
  const synthPassword = `Pilot-${suffix}-Pass-2026`;

  const prisma = new PrismaClient({ datasources: { db: { url: ownerDatabaseUrl } } });
  const customerCtx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const salesCtx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const surveyorCtx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const reviewerCtx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const adminCtx = await browser.newContext({ baseURL });
  const otherCustomerCtx = await browser.newContext({ baseURL });
  const otherSalesCtx = await browser.newContext({ baseURL });

  try {
    // 1. 角色账号与已确认需求/初筛/交接
    const customerId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 报价合同闭环客户", password: customerPassword, username: customerUsername });
    await assignGlobalRole(prisma, customerId, "CUSTOMER_ACCOUNT");
    const surveyorId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 闭环勘察员", password: synthPassword, username: surveyorUsername });
    const otherCustomerId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 其他客户", password: synthPassword, username: otherCustomerUsername });
    await assignGlobalRole(prisma, otherCustomerId, "CUSTOMER_ACCOUNT");

    await signIn(customerCtx, customerUsername, customerPassword);
    await signIn(salesCtx, salesUsername, salesPassword);
    await signIn(surveyorCtx, surveyorUsername, synthPassword);
    await signIn(reviewerCtx, reviewerUsername, reviewerPassword);
    await signIn(adminCtx, adminUsername, adminPassword);
    await signIn(otherCustomerCtx, otherCustomerUsername, synthPassword);
    await signIn(otherSalesCtx, otherSalesUsername, otherSalesPassword);

    const { projectId, handoffId } = await createReadyHandoffProject(customerCtx.request, projectName);

    const salesUser = await prisma.user.findUniqueOrThrow({ where: { username: salesUsername }, select: { id: true } });
    expect([200, 201]).toContain((await adminCtx.request.post("/api/admin/sales/qualifications", { data: { salesUserId: salesUser.id } })).status());
    expect([200, 201]).toContain((await adminCtx.request.post("/api/admin/sales/assignments", { data: { projectId, handoffId, salesUserId: salesUser.id } })).status());
    const reviewerUser = await prisma.user.findUniqueOrThrow({ where: { username: reviewerUsername }, select: { id: true } });
    for (const reviewerRole of ["SURVEY_REVIEWER", "QUOTE_REVIEWER"]) {
      expect([200, 201]).toContain((await adminCtx.request.post(`/api/admin/projects/${projectId}/reviewers`, { data: { reviewerRole, userId: reviewerUser.id } })).status());
    }

    // 2. 预约/派工/勘察/审核/专业复核/勘察后选型
    const appointment = await salesCtx.request.post(`/api/admin/sales/${handoffId}/survey-appointments`, { data: { projectId, handoffId, proposedAt: new Date(Date.now() + 2 * DAY_MS).toISOString() } });
    expect(appointment.status()).toBe(201);
    const appointmentId = ((await appointment.json()) as { appointmentId: string }).appointmentId;
    const confirmAppt = await customerCtx.request.post(`/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`, { data: { projectId, appointmentId, action: "CONFIRM" } });
    expect(confirmAppt.status()).toBe(201);
    const dispatch = () => salesCtx.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, { data: { projectId, handoffId, appointmentId, surveyorUserId: surveyorId } });
    const unqualified = await dispatch();
    expect(unqualified.status(), await unqualified.text()).toBe(400);
    expect(await unqualified.json()).toMatchObject({ error: { code: "SURVEY_FIELD_INVALID_SURVEYOR_USER" } });
    const qualification = await adminCtx.request.post("/api/admin/surveyor-qualifications", { data: { surveyorUserId: surveyorId } });
    expect([200, 201], await qualification.text()).toContain(qualification.status());
    const dispatchRes = await dispatch();
    expect(dispatchRes.status(), await dispatchRes.text()).toBe(201);
    const dispatchId = ((await dispatchRes.json()) as { dispatchId: string }).dispatchId;
    const reportRes = await surveyorCtx.request.post(`/api/survey-tasks/${dispatchId}/report`, { data: { projectId, dispatchId, arrivedAt: new Date(Date.now() - 3_600_000).toISOString(), surveyUnit: "DEMO_MOCK 广州旧楼加装勘察组", measurements: { floorCount: 8, stopCount: 7, floorHeightM: 3.2, shaftWidthMm: 1800, shaftDepthMm: 1900, pitDepthMm: 1500, overheadMm: 4000 }, pendingMaterials: "", nextStep: "DEMO_MOCK 现场记录已提交，等待审核。", attachments: [] } });
    expect(reportRes.status(), await reportRes.text()).toBe(201);
    const reportId = ((await reportRes.json()) as { reportId: string }).reportId;
    const reviewRes = await reviewerCtx.request.post(`/api/admin/survey-field-reviews/${reportId}`, { data: { projectId, reportId, expectedReportVersion: 1, decision: "CONFIRMED", comment: "DEMO_MOCK 资料齐全。" } });
    expect(reviewRes.status(), await reviewRes.text()).toBe(201);
    const verificationRes = await reviewerCtx.request.post(`/api/admin/survey-field-reports/${reportId}/verification`, { data: { projectId, reportId, expectedReportVersion: 1, fields: [{ fieldKey: "floorCount", valueNumber: 8 }, { fieldKey: "stopCount", valueNumber: 7 }, { fieldKey: "floorHeightM", valueNumber: 3.2 }, { fieldKey: "shaftWidthMm", valueNumber: 1800 }, { fieldKey: "shaftDepthMm", valueNumber: 1900 }, { fieldKey: "pitDepthMm", valueNumber: 1500 }, { fieldKey: "overheadMm", valueNumber: 4000 }] } });
    expect(verificationRes.status(), await verificationRes.text()).toBe(201);
    const selectionRes = await salesCtx.request.post(`/api/admin/sales/${handoffId}/survey-selection`, { data: { projectId, handoffId, reportId } });
    expect(selectionRes.status(), await selectionRes.text()).toBe(201);
    const { handoffId: newHandoffId, selectionRunId } = (await selectionRes.json()) as { handoffId: string; selectionRunId: string };

    // 3. 勘察后方案 → 报价草稿 v1 → 提交 → 独立审核 → 发布 → 客户确认
    const lines = [
      { category: "EQUIPMENT", description: "DEMO_MOCK 设备费", amountYuan: "420000.00" },
      { category: "INSTALLATION", description: "DEMO_MOCK 安装费", amountYuan: "60000.00" },
      { category: "CIVIL_SHAFT", description: "DEMO_MOCK 井道配合费", amountYuan: "30000.00" },
      { category: "TAX", description: "DEMO_MOCK 税费", amountYuan: "10000.00" },
    ];
    const save1 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote`, { data: { projectId, handoffId: newHandoffId, scope: "DEMO_MOCK 勘察后报价范围 v1", lines } });
    expect(save1.status(), await save1.text()).toBe(201);
    const v1 = (await save1.json()) as { versionId: string; version: number };
    const submit1 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote/submit`, { data: { projectId, handoffId: newHandoffId, draftVersionId: v1.versionId } });
    expect(submit1.status(), await submit1.text()).toBe(200);
    const approve1 = await reviewerCtx.request.post(`/api/admin/quote-reviews/${v1.versionId}`, { data: { projectId, versionId: v1.versionId, decision: "APPROVED" } });
    expect(approve1.status(), await approve1.text()).toBe(200);
    const publish1 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote/publish`, { data: { projectId, handoffId: newHandoffId, versionId: v1.versionId, validUntil: new Date(Date.now() + 14 * DAY_MS).toISOString() } });
    expect(publish1.status(), await publish1.text()).toBe(200);
    const pub1 = (await publish1.json()) as { publicationId: string; versionId: string; version: number };
    const confirm1 = await customerCtx.request.post(`/api/projects/${projectId}/quote-confirmations`, { data: { projectId, publicationId: pub1.publicationId } });
    expect(confirm1.status(), await confirm1.text()).toBe(201);
    const oldConfirmation: { confirmationId: string } = await confirm1.json();
    const archiveBase = `/api/admin/sales/${newHandoffId}/signed-contract`;
    const oldFile = "DEMO_MOCK 历史合同 v1.pdf";
    const historicalIntent = await salesCtx.request.post(`${archiveBase}/upload-intents?projectId=${encodeURIComponent(projectId)}`, {
      headers: { "Idempotency-Key": `historical-contract-${suffix}` },
      data: { displayName: oldFile, originalFilename: oldFile, declaredMimeType: "application/pdf", declaredSizeBytes: PDF_BUFFER.length },
    });
    expect(historicalIntent.status(), await historicalIntent.text()).toBe(201);
    const staged: { uploadIntent: { uploadPath: string } } = await historicalIntent.json();
    const oldPut = await salesCtx.request.put(staged.uploadIntent.uploadPath, { headers: { "Content-Type": "application/pdf" }, data: PDF_BUFFER });
    expect(oldPut.status(), await oldPut.text()).toBe(201);
    const oldUploaded: { fileVersion: { id: string; fileId: string } } = await oldPut.json();
    const oldArchive = await salesCtx.request.post(archiveBase, { data: {
      projectId, handoffId: newHandoffId, quoteConfirmationId: oldConfirmation.confirmationId,
      fileId: oldUploaded.fileVersion.fileId, fileVersionId: oldUploaded.fileVersion.id, displayName: oldFile,
    } });
    expect(oldArchive.status(), await oldArchive.text()).toBe(201);
    const historical: { archive: { id: string } } = await oldArchive.json();
    const oldPublish = await salesCtx.request.post(`${archiveBase}/${historical.archive.id}/publish`, {
      data: { projectId, handoffId: newHandoffId, archiveId: historical.archive.id },
    });
    expect(oldPublish.status(), await oldPublish.text()).toBe(200);

    // 4. 客户要求调整 → 销售修订 v2 → 审核通过但未发布时客户仍见 v1
    const adjustment = await customerCtx.request.post(`/api/projects/${projectId}/quote-responses`, { data: { projectId, publicationId: pub1.publicationId, responseType: "ADJUSTMENT_REQUESTED", adjustmentNote: "DEMO_MOCK 请调整安装费。" } });
    expect([200, 201], await adjustment.text()).toContain(adjustment.status());
    const quoteResponseId = ((await adjustment.json()) as { responseId: string }).responseId;
    const revision = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote/revisions`, { data: { projectId, handoffId: newHandoffId, quoteResponseId, quotePublicationId: pub1.publicationId } });
    expect(revision.status(), await revision.text()).toBe(201);
    // 修订后以调整后的安装费保存为新版本（v2）
    const revisedLines = [
      { category: "EQUIPMENT", description: "DEMO_MOCK 设备费", amountYuan: "420000.00" },
      { category: "INSTALLATION", description: "DEMO_MOCK 安装费（调整后）", amountYuan: "72000.00" },
      { category: "CIVIL_SHAFT", description: "DEMO_MOCK 井道配合费", amountYuan: "30000.00" },
      { category: "TAX", description: "DEMO_MOCK 税费", amountYuan: "10000.00" },
    ];
    const save2 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote`, { data: { projectId, handoffId: newHandoffId, scope: "DEMO_MOCK 勘察后报价范围 v2（调整安装费）", lines: revisedLines } });
    expect(save2.status(), await save2.text()).toBe(201);
    const v2 = (await save2.json()) as { versionId: string; version: number };
    const submit2 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote/submit`, { data: { projectId, handoffId: newHandoffId, draftVersionId: v2.versionId } });
    expect(submit2.status(), await submit2.text()).toBe(200);
    const approve2 = await reviewerCtx.request.post(`/api/admin/quote-reviews/${v2.versionId}`, { data: { projectId, versionId: v2.versionId, decision: "APPROVED" } });
    expect(approve2.status(), await approve2.text()).toBe(200);

    // 销售端版本对照：v1 已发布并确认；v2 已审核未发布 → 三态与差异清晰
    const salesQuotePage = await salesCtx.newPage();
    salesQuotePage.setDefaultTimeout(25_000);
    await salesQuotePage.goto(`/admin/sales/${newHandoffId}/quote?projectId=${projectId}`, { waitUntil: "networkidle" });
    const salesBudget = salesQuotePage.locator("[data-quote-budget-comparison]");
    await expect(salesBudget).toHaveAttribute("data-quote-budget-comparison-state", "NOT_COMPARABLE");
    await expect(salesBudget).toContainText("500,000");
    await expect(salesBudget).toContainText("532,000");
    const compare = salesQuotePage.locator("[data-quote-version-compare]");
    await expect(compare).toBeVisible();
    await salesQuotePage.getByRole("link", { name: "查看版本对照" }).click();
    await expect(salesQuotePage).toHaveURL(/#quote-version-compare$/);
    for (const width of [390, 768, 1280]) {
      await salesQuotePage.setViewportSize({ width, height: 844 });
      expect(await salesQuotePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 1280) {
        await compare.screenshot({ path: path.join(screenshotRoot, "industry-pilot-quote-version-compare-1280.png") });
      }
    }
    await salesQuotePage.setViewportSize({ width: 390, height: 844 });
    await expect(compare.locator('[data-quote-state="editing"]')).toContainText(`v${v2.version}`);
    await expect(compare.locator('[data-quote-state="published"]')).toContainText(`v${pub1.version}`);
    await expect(compare.locator('[data-quote-state="confirmed"]')).toContainText(`v${pub1.version}`);
    const diff = compare.locator("[data-quote-version-diff]");
    await expect(diff).toBeVisible();
    await expect(diff).toContainText("报价范围：已变化");
    await expect(diff).toContainText("安装费");
    await expect(diff).toContainText("¥72,000.00");
    await expect(diff).toContainText("差额 +¥12,000.00");
    await expect(diff).toContainText("总额");
    await expect(diff).toContainText("¥532,000.00");
    await compare.screenshot({ path: path.join(screenshotRoot, "industry-pilot-quote-04b-sales-version-compare-390.png") });
    await salesQuotePage.close();
    const customerPage = await customerCtx.newPage();
    customerPage.setDefaultTimeout(25_000);
    await customerPage.goto(`/projects/${projectId}`, { waitUntil: "networkidle" });
    await expect(customerPage.getByText(`报价版本 v${pub1.version}`).first()).toBeVisible();
    const customerBudget = customerPage.locator("[data-quote-budget-comparison]");
    await expect(customerBudget).toHaveAttribute("data-quote-budget-comparison-state", "NOT_COMPARABLE");
    await expect(customerBudget).toContainText("500,000");
    await expect(customerBudget).toContainText("520,000");

    await expect(customerPage.getByText(`报价版本 v${v2.version}`)).toHaveCount(0);

    // 5. 手动发布 v2 → 客户见 v2 → 旧标签页确认 v1 被拒
    const publish2 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote/publish`, { data: { projectId, handoffId: newHandoffId, versionId: v2.versionId, validUntil: new Date(Date.now() + 14 * DAY_MS).toISOString() } });
    expect(publish2.status(), await publish2.text()).toBe(200);
    const pub2 = (await publish2.json()) as { publicationId: string; versionId: string; version: number };
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.getByText(`报价版本 v${pub2.version}`).first()).toBeVisible();
    await expect(customerPage.locator('[data-customer-next-action="customer-respond-quote"]')).toBeVisible();
    await expect(customerPage.locator("[data-verified-survey-data]")).toContainText("1800");
    await expect(customerPage.locator("#customer-sales-progress")).not.toContainText("等待销售人员开始跟进");
    await expect(customerPage.locator("[data-journey-stage=CONTRACT]")).toContainText("历史合同");
    const oldLink = customerPage.getByRole("link", { name: `下载合同：${oldFile}` });
    const [historicalDownload] = await Promise.all([customerPage.waitForEvent("download"), oldLink.click()]);
    expect(fs.readFileSync(await historicalDownload.path())).toEqual(PDF_BUFFER);
    for (const width of [390, 768, 1280]) {
      await customerPage.setViewportSize({ width, height: 900 });
      const amount = customerPage.locator('[data-quote-line-row="EQUIPMENT"] [data-quote-line-cell="amount"]');
      await expect(amount).toBeVisible();
      expect(await amount.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
      await amount.scrollIntoViewIfNeeded();
      await expect(amount).toBeInViewport();
      await customerPage.screenshot({ path: path.join(screenshotRoot, `r1-current-quote-${width}.png`) });
    }
    await customerPage.setViewportSize({ width: 390, height: 844 });

    const confirmationCountBefore = await prisma.quotationDraftPublicationConfirmation.count({ where: { projectId } });
    const staleConfirm = await customerCtx.request.post(`/api/projects/${projectId}/quote-confirmations`, { data: { projectId, publicationId: pub1.publicationId } });
    expect(staleConfirm.status(), await staleConfirm.text()).toBe(409);
    expect(await prisma.quotationDraftPublicationConfirmation.count({ where: { projectId } })).toBe(confirmationCountBefore);

    const confirm2Res = await customerCtx.request.post(`/api/projects/${projectId}/quote-confirmations`, { data: { projectId, publicationId: pub2.publicationId } });
    expect(confirm2Res.status(), await confirm2Res.text()).toBe(201);
    const confirmation2 = (await confirm2Res.json()) as { confirmationId: string };
    const confirmationsForHandoff = await prisma.quotationDraftPublicationConfirmation.findMany({ where: { projectId, handoffId: newHandoffId } });
    expect(confirmationsForHandoff.some((item) => item.versionId === pub1.versionId)).toBe(true);
    expect(confirmationsForHandoff.some((item) => item.versionId === pub2.versionId)).toBe(true);
    const salesQuotePage2 = await salesCtx.newPage();
    salesQuotePage2.setDefaultTimeout(25_000);
    await salesQuotePage2.goto(`/admin/sales/${newHandoffId}/quote?projectId=${projectId}`, { waitUntil: "networkidle" });
    const compare2 = salesQuotePage2.locator("[data-quote-version-compare]");
    await expect(compare2).toBeVisible();
    await expect(compare2.locator('[data-quote-state="published"]')).toContainText(`v${pub2.version}`);
    await expect(compare2.locator('[data-quote-state="confirmed"]')).toContainText(`v${pub2.version}`);
    await salesQuotePage2.close();

    // 6. 已签合同归档：上传 PDF → 归档（草稿）→ 发布 → 客户可看可下载
    const intent = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract/upload-intents?projectId=${encodeURIComponent(projectId)}`, { headers: { "Idempotency-Key": `signed-contract-${suffix}-1` }, data: { displayName: "DEMO_MOCK 已签合同.pdf", originalFilename: "DEMO_MOCK 已签合同.pdf", declaredMimeType: "application/pdf", declaredSizeBytes: PDF_BUFFER.length } });
    expect(intent.status(), await intent.text()).toBe(201);
    const intentJson = (await intent.json()) as { uploadIntent: { uploadPath: string } };
    const put = await salesCtx.request.put(intentJson.uploadIntent.uploadPath, { headers: { "content-type": "application/pdf" }, data: PDF_BUFFER });
    expect(put.status(), await put.text()).toBe(201);
    const uploaded = (await put.json()) as { fileVersion: { id: string; fileId: string } };

    const archivePayload = { projectId, handoffId: newHandoffId, quoteConfirmationId: confirmation2.confirmationId, fileId: uploaded.fileVersion.fileId, fileVersionId: uploaded.fileVersion.id, displayName: "DEMO_MOCK 已签合同.pdf", note: "DEMO_MOCK 双方盖章扫描件。" };
    const archive = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract`, { data: archivePayload });
    expect(archive.status(), await archive.text()).toBe(201);
    const archiveBody = (await archive.json()) as { archive: { id: string } };
    const archiveId = archiveBody.archive.id;

    // 发布前客户不可见
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator('[data-customer-next-action="customer-contract-pending"]')).toBeVisible();
    await expect(customerPage.getByRole("link", { name: "下载合同：DEMO_MOCK 已签合同.pdf" })).toHaveCount(0);
    await expect(oldLink).toBeVisible();

    const publishArchive = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract/${archiveId}/publish`, { data: { projectId, handoffId: newHandoffId, archiveId } });
    expect(publishArchive.status(), await publishArchive.text()).toBe(200);

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator('[data-customer-next-action="customer-fulfillment"]')).toBeVisible();
    const contractSection = customerPage.locator("[data-customer-signed-contract]");
    await expect(contractSection).toBeVisible();
    const contractLink = contractSection.getByRole("link", { name: "下载合同：DEMO_MOCK 已签合同.pdf" });
    const href = await contractLink.getAttribute("href");
    expect(href).toBeTruthy();
    const download = await customerCtx.request.get(href!);
    expect(download.status(), await download.text()).toBe(200);
    const [browserDownload] = await Promise.all([
      customerPage.waitForEvent("download"),
      contractLink.click(),
    ]);
    expect(await browserDownload.failure()).toBeNull();
    expect(fs.readFileSync(await browserDownload.path())).toEqual(PDF_BUFFER);
    await contractSection.screenshot({ path: path.join(screenshotRoot, "industry-pilot-quote-06-customer-signed-contract-390.png") });

    // 7. 重复提交幂等
    const duplicate = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract`, { data: archivePayload });
    expect([200, 201]).toContain(duplicate.status());
    const dupBody = (await duplicate.json()) as { replayed?: boolean; archive?: { id: string } };
    expect(dupBody.archive?.id).toBe(archiveId);
    expect(await prisma.signedContractArchive.count({ where: { projectId } })).toBe(2);

    // 8. 其他客户读取被拒；非负责销售写入被拒；跨项目附件绑定被拒
    const otherCustomer = await otherCustomerCtx.request.get(href!);
    expect([403, 404]).toContain(otherCustomer.status());
    const otherSalesWrite = await otherSalesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract`, { data: { ...archivePayload, fileVersionId: uploaded.fileVersion.id } });
    expect([403, 404]).toContain(otherSalesWrite.status());

    const otherProject = await otherCustomerCtx.request.post("/api/projects", { data: { name: `DEMO_MOCK 其他客户项目 ${suffix}`, address: "广州市越秀区 DEMO_MOCK 其他地址", installationScenario: "OLD_BUILDING_ADDITION" } });
    expect(otherProject.status()).toBe(201);
    const otherProjectId = ((await otherProject.json()) as { project: { id: string } }).project.id;
    const otherIntent = await otherCustomerCtx.request.post(`/api/projects/${otherProjectId}/files/upload-intents`, { headers: { "Idempotency-Key": `other-file-${suffix}-1` }, data: { displayName: "other.pdf", originalFilename: "other.pdf", declaredMimeType: "application/pdf", declaredSizeBytes: PDF_BUFFER.length } });
    expect(otherIntent.status(), await otherIntent.text()).toBe(201);
    const otherIntentJson = (await otherIntent.json()) as { uploadIntent: { uploadPath: string } };
    const otherPut = await otherCustomerCtx.request.put(otherIntentJson.uploadIntent.uploadPath, { headers: { "content-type": "application/pdf" }, data: PDF_BUFFER });
    expect(otherPut.status(), await otherPut.text()).toBe(201);
    const otherUploaded = (await otherPut.json()) as { fileVersion: { id: string; fileId: string } };
    const crossProject = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract`, { data: { ...archivePayload, quoteConfirmationId: confirmation2.confirmationId, fileId: otherUploaded.fileVersion.fileId, fileVersionId: otherUploaded.fileVersion.id, displayName: "cross.pdf" } });
    expect([400, 403, 404]).toContain(crossProject.status());

    // 9. 记录核对：合同文件版本 → 客户确认 → 勘察后方案 → 专业复核与报告版本
    const archiveRow = await prisma.signedContractArchive.findUniqueOrThrow({ where: { id: archiveId } });
    const confirmationRow = await prisma.quotationDraftPublicationConfirmation.findUniqueOrThrow({ where: { id: confirmation2.confirmationId } });
    const runRow = await prisma.selectionRun.findUniqueOrThrow({ where: { id: selectionRunId } });
    const snapshot = runRow.inputSnapshot as { selectionBasis?: string; surveyReportId?: string; surveyReportVersion?: number; verifiedMeasurements?: unknown[] };
    const verificationCount = await prisma.surveyFieldVerification.count({ where: { reportId, reportVersion: 1 } });
    expect(archiveRow.fileVersionId).toBe(uploaded.fileVersion.id);
    expect(archiveRow.quoteVersionId).toBe(pub2.versionId);
    expect(archiveRow.quoteConfirmationId).toBe(confirmationRow.id);
    expect(confirmationRow.selectionRunId).toBe(selectionRunId);
    expect(snapshot.selectionBasis).toBe("POST_SURVEY");
    expect(snapshot.surveyReportId).toBe(reportId);
    expect(snapshot.surveyReportVersion).toBe(1);
    expect(verificationCount).toBe(7);
    console.log("SIGNED_CONTRACT_CUSTOMER", JSON.stringify({ projectId, username: customerUsername }));
  } finally {
    await Promise.all([customerCtx.close(), salesCtx.close(), surveyorCtx.close(), reviewerCtx.close(), adminCtx.close(), otherCustomerCtx.close(), otherSalesCtx.close()].map((p) => p.catch(() => undefined)));
    await prisma.$disconnect();
  }
});
