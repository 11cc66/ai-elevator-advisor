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
const PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2uoAAAAASUVORK5CYII=",
  "base64",
);
const PNG_V2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("fulfillment from archived contract through customer service closure", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const attachmentsEnabled = process.env.E2E_FULFILLMENT_ATTACHMENTS === "true";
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
  const projectName = `DEMO_MOCK 履约与维保验收 ${suffix.toUpperCase()}`;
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
    const qualification = await adminCtx.request.post("/api/admin/surveyor-qualifications", { data: { surveyorUserId: surveyorId } });
    expect([200, 201], await qualification.text()).toContain(qualification.status());
    const dispatchRes = await salesCtx.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, { data: { projectId, handoffId, appointmentId, surveyorUserId: surveyorId } });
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
    const configurePage = await salesCtx.newPage();
    await configurePage.goto(`/admin/sales/${newHandoffId}/quote?projectId=${projectId}`, { waitUntil: "networkidle" });
    const option = configurePage.locator('input[name="selectedProductId"][value]:not([value=""]):enabled').first();
    const selectedProductId = await option.getAttribute("value");
    expect(selectedProductId).toBeTruthy();
    await configurePage.close();
    const save1 = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/quote`, { data: { projectId, handoffId: newHandoffId, scope: "DEMO_MOCK 勘察后报价范围 v1", lines, selectedProductId } });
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


    const confirmation1 = (await confirm1.json()) as { confirmationId: string };
    const intent = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract/upload-intents?projectId=${encodeURIComponent(projectId)}`, { headers: { "Idempotency-Key": `signed-contract-${suffix}-1` }, data: { displayName: "DEMO_MOCK 已签合同.pdf", originalFilename: "DEMO_MOCK 已签合同.pdf", declaredMimeType: "application/pdf", declaredSizeBytes: PDF_BUFFER.length } });
    expect(intent.status(), await intent.text()).toBe(201);
    const intentJson = (await intent.json()) as { uploadIntent: { uploadPath: string } };
    const put = await salesCtx.request.put(intentJson.uploadIntent.uploadPath, { headers: { "content-type": "application/pdf" }, data: PDF_BUFFER });
    expect(put.status(), await put.text()).toBe(201);
    const uploaded = (await put.json()) as { fileVersion: { id: string; fileId: string } };

    const archivePayload = { projectId, handoffId: newHandoffId, quoteConfirmationId: confirmation1.confirmationId, fileId: uploaded.fileVersion.fileId, fileVersionId: uploaded.fileVersion.id, displayName: "DEMO_MOCK 已签合同.pdf", note: "DEMO_MOCK 双方盖章扫描件。" };
    const archive = await salesCtx.request.post(`/api/admin/sales/${newHandoffId}/signed-contract`, { data: archivePayload });
    expect(archive.status(), await archive.text()).toBe(201);
    const archiveBody = (await archive.json()) as { archive: { id: string } };
    const archiveId = archiveBody.archive.id;

    // 发布前客户不可见

    const publishedArchive = await salesCtx.request.post(
      `/api/admin/sales/${newHandoffId}/signed-contract/${archiveId}/publish`,
      { data: { projectId, handoffId: newHandoffId, archiveId } },
    );
    expect(publishedArchive.status(), await publishedArchive.text()).toBe(200);
    const route = `/projects/${projectId}/fulfillment`;
    const sales = await salesCtx.newPage();
    const admin = await adminCtx.newPage();
    const customer = await customerCtx.newPage();
    const engineer = await surveyorCtx.newPage();
    const reviewer = await reviewerCtx.newPage();
    const maintainer = await otherSalesCtx.newPage();
    const maintainerUser = await prisma.user.findUniqueOrThrow({ where: { username: otherSalesUsername }, select: { id: true } });
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
    const end = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(Date.now() + 10 * DAY_MS));
    async function save(page: typeof sales, label: string, values: Record<string, string> = {}, attachment?: string) {
      await page.goto(route, { waitUntil: "networkidle" });
      const button = page.getByRole("button", { name: label, exact: true });
      const form = page.locator("form").filter({ has: button });
      for (const [field, value] of Object.entries(values)) {
        const select = form.locator(`select[name="${field}"]`);
        if (await select.count()) await select.selectOption(value);
        else await form.locator(`[name="${field}"]`).fill(value);
      }
      if (attachment) await form.locator("input[type=file]").setInputFiles({
        name: attachment, mimeType: "image/png", buffer: attachment.includes("-v2.") ? PNG_V2 : PNG_BUFFER,
      });
      const [reply] = await Promise.all([
        page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/fulfillment")),
        button.click(),
      ]);
      expect(reply.status(), await reply.text()).toBe(200);
    }
    async function shot(page: typeof sales, label: string) {
      await page.goto(route, { waitUntil: "networkidle" });
      await page.waitForTimeout(2200);
      await page.screenshot({ path: path.join(screenshotRoot, label + ".png"), fullPage: true });
    }

    await save(sales, "确认启动履约", { archiveId });
    for (const [person, duty] of [[surveyorId, "ENGINEER"], [reviewerUser.id, "REVIEWER"], [maintainerUser.id, "MAINTAINER"]] as const) {
      await save(admin, "登记项目资格", { person, duty });
    }
    const endpoint = `/api/projects/${projectId}/fulfillment`;
    const attachmentPath = (id: string) => `${endpoint}/attachments?versionId=${id}`;
    const findAttachment = (name: string) => prisma.fulfillmentAttachment.findFirstOrThrow({
      where: { projectId, version: { sanitizedFilename: name } },
      include: { version: { include: { uploadIntent: true } } },
    });
    const current = () => prisma.projectFulfillment.findUniqueOrThrow({ where: { projectId } });
    const from = (await current()).version;
    const plan = { expectedVersion: from, requestId: crypto.randomUUID(), action: { kind: "plan", start: today, end, description: "DEMO_MOCK 安装施工计划" } };
    expect((await customerCtx.request.post(endpoint, { data: plan })).status()).toBe(403);
    expect((await salesCtx.request.post(endpoint, { data: { ...plan, action: { kind: "advance" } } })).status()).toBe(409);
    await save(sales, "保存施工计划", { start: today, end, description: "DEMO_MOCK 安装施工计划" });
    const planVersion = (await current()).version;
    const pause = { expectedVersion: planVersion, requestId: crypto.randomUUID(), action: { kind: "pause", note: "DEMO_MOCK 等候场地交接" } };
    const concurrent = await Promise.all([
      salesCtx.request.post(endpoint, { data: pause }),
      salesCtx.request.post(endpoint, { data: { ...pause, requestId: crypto.randomUUID() } }),
    ]);
    expect(concurrent.map((result) => result.status()).sort()).toEqual([200, 409]);
    const winner = concurrent[0]?.status() === 200 ? pause : {
      ...pause, requestId: (await prisma.fulfillmentEvent.findFirstOrThrow({ where: { projectId, action: "pause" } })).requestId,
    };
    expect((await salesCtx.request.post(endpoint, { data: winner })).status()).toBe(200);
    expect((await current()).version).toBe(planVersion + 1);
    await save(sales, "恢复施工", { note: "DEMO_MOCK 场地可用" });
    await save(sales, "指定独立审核员", { person: reviewerUser.id });
    let staleIntentPath: string | undefined;
    for (const stage of ["施工准备", "土建及井道施工", "设备到场", "安装施工", "调试", "资料核对"]) {
      await save(sales, "进入" + stage);
      await save(sales, "分配当前工序", { person: surveyorId });
      if (attachmentsEnabled && stage === "安装施工") {
        const key = crypto.randomUUID();
        const declaration = {
          kind: "work", expectedVersion: (await current()).version,
          file: { displayName: "DEMO_MOCK-unbound.png", originalFilename: "DEMO_MOCK-unbound.png",
            declaredMimeType: "image/png", declaredSizeBytes: PNG_BUFFER.length },
        };
        const intentPath = `${endpoint}/attachments`;
        const createIntent = () => surveyorCtx.request.post(intentPath, {
          headers: { "Idempotency-Key": key }, data: declaration,
        });
        const [first, second] = await Promise.all([createIntent(), createIntent()]);
        expect(first.status(), await first.text()).toBe(201);
        expect(second.status(), await second.text()).toBe(201);
        const metadata: { uploadIntent: { id: string; uploadPath: string } } = await first.json();
        expect(await second.json()).toEqual(metadata);
        const intentId = metadata.uploadIntent.id;
        const change = await surveyorCtx.request.post(intentPath, {
          headers: { "Idempotency-Key": key }, data: { ...declaration, file: { ...declaration.file, displayName: "DEMO_MOCK other" } },
        });
        expect(change.status()).toBe(409);
        expect((await otherSalesCtx.request.post(intentPath, {
          headers: { "Idempotency-Key": crypto.randomUUID() }, data: declaration,
        })).status()).toBe(403);
        const putOptions = { headers: { "Content-Type": "image/png" }, data: PNG_BUFFER };
        const unbound = await surveyorCtx.request.put(metadata.uploadIntent.uploadPath, putOptions);
        expect(unbound.status(), await unbound.text()).toBe(201);
        const unboundData: { fileVersion: { id: string } } = await unbound.json();
        const replay = await surveyorCtx.request.put(metadata.uploadIntent.uploadPath, putOptions);
        expect(replay.status()).toBe(201);
        expect(await replay.json()).toEqual(unboundData);
        expect((await customerCtx.request.get(attachmentPath(unboundData.fileVersion.id))).status()).toBe(403);
        expect((await surveyorCtx.request.get(attachmentPath(unboundData.fileVersion.id))).status()).toBe(403);
        const source = await prisma.fileUploadIntent.findUniqueOrThrow({ where: { id: intentId } });
        expect(source.completedFileVersionId).toBe(unboundData.fileVersion.id);
        expect(await prisma.fileExtraction.count({ where: { fileVersionId: unboundData.fileVersion.id } })).toBe(0);
        await expect(prisma.fileUploadIntent.update({ where: { id: intentId },
          data: { fulfillmentTarget: "5" } })).rejects.toThrow(/immutable/);
        await expect(prisma.fileVersion.update({ where: { id: unboundData.fileVersion.id },
          data: { fulfillmentInternal: false } })).rejects.toThrow(/immutable/);
        const stale = await surveyorCtx.request.post(intentPath, {
          headers: { "Idempotency-Key": crypto.randomUUID() }, data: declaration,
        });
        expect(stale.status()).toBe(201);
        staleIntentPath = ((await stale.json()) as { uploadIntent: { uploadPath: string } }).uploadIntent.uploadPath;
      }
      await save(engineer, "保存现场记录", { note: "DEMO_MOCK " + stage + "已登记", completedOn: today },
        attachmentsEnabled && stage === "安装施工" ? "DEMO_MOCK-construction.png" : undefined);
      if (stage === "安装施工") await shot(engineer, "01-engineer-installation");
    }
    if (staleIntentPath) {
      expect((await surveyorCtx.request.put(staleIntentPath, {
        headers: { "Content-Type": "image/png" }, data: PNG_BUFFER,
      })).status()).toBe(409);
    }
    await save(engineer, "提交验收资料", { note: "DEMO_MOCK 验收报告第 1 版" },
      attachmentsEnabled ? "DEMO_MOCK-acceptance-v1.png" : undefined);
    if (attachmentsEnabled) {
      const first = await findAttachment("DEMO_MOCK-acceptance-v1.png");
      expect(first.version.uploadIntent.fulfillmentTarget).toBe("1");
      await reviewer.goto(route);
      await reviewer.locator('details[data-fulfillment-event="submit"]').first().locator("summary").click();
      const [download] = await Promise.all([reviewer.waitForEvent("download"),
        reviewer.getByText("下载内部附件 DEMO_MOCK-acceptance-v1.png").click()]);
      expect(fs.readFileSync(await download.path())).toEqual(PNG_BUFFER);
      expect((await customerCtx.request.get(attachmentPath(first.versionId))).status()).toBe(403);
      expect((await otherSalesCtx.request.get(attachmentPath(first.versionId))).status()).toBe(403);
      const ordinary = `/api/projects/${projectId}/files/${first.version.fileId}`;
      expect((await customerCtx.request.get(`${ordinary}/versions/${first.versionId}/content`)).status()).toBe(404);
      expect((await customerCtx.request.get(`${ordinary}/versions/${first.versionId}/extractions`)).status()).toBe(404);
      expect((await customerCtx.request.get(attachmentPath(uploaded.fileVersion.id))).status()).toBe(403);
      expect((await reviewerCtx.request.get(attachmentPath(first.versionId).replace(projectId, "other-project"))).status()).toBe(403);
      expect((await customerCtx.request.post(`/api/projects/${projectId}/files/upload-intents`, {
        headers: { "Idempotency-Key": crypto.randomUUID() },
        data: { displayName: "DEMO_MOCK append", originalFilename: "demo.png",
          declaredMimeType: "image/png", declaredSizeBytes: PNG_BUFFER.length, existingFileId: first.version.fileId },
      })).status()).toBe(400);
    }
    const beforeReview = (await current()).version;
    expect((await surveyorCtx.request.post(endpoint, {
      data: { expectedVersion: beforeReview, requestId: crypto.randomUUID(), action: { kind: "review", approve: true, note: "DEMO_MOCK 自审", files: [] } },
    })).status()).toBe(403);
    await save(reviewer, "退回整改", { note: "DEMO_MOCK 补核对交付清单" });
    await save(engineer, "保存现场记录", { note: "DEMO_MOCK 已补核对", completedOn: today });
    await save(engineer, "提交验收资料", { note: "DEMO_MOCK 验收报告第 2 版" },
      attachmentsEnabled ? "DEMO_MOCK-acceptance-v2.png" : undefined);
    await save(reviewer, "登记内部验收通过", { note: "DEMO_MOCK 内部交付材料已核对" });
    await shot(reviewer, "02-review-history");
    await save(sales, "登记交付并建立设备档案", { person: maintainerUser.id, serial: "DEMO-MOCK-DEVICE-01", date: today, note: "DEMO_MOCK 外部交付凭证编号 DEMO-01" },
      attachmentsEnabled ? "DEMO_MOCK-delivery.png" : undefined);
    if (attachmentsEnabled) {
      const delivery = await findAttachment("DEMO_MOCK-delivery.png");
      const second = await findAttachment("DEMO_MOCK-acceptance-v2.png");
      expect(second.version.uploadIntent.fulfillmentTarget).toBe("2");
      const reviewDownload = await reviewerCtx.request.get(attachmentPath(second.versionId));
      expect(reviewDownload.status()).toBe(200);
      expect(await reviewDownload.body()).toEqual(PNG_V2);
      expect((await customerCtx.request.get(attachmentPath(delivery.versionId))).status()).toBe(403);
      await sales.goto(route);
      const deliveryDetails = sales.locator('details[data-fulfillment-event="deliver"]');
      await deliveryDetails.locator("summary").click();
      const publish = deliveryDetails.locator("form").filter({ hasText: "发布指定附件版本" });
      await publish.locator('[name="text"]').fill("DEMO_MOCK 交付凭证已公开");
      const [reply] = await Promise.all([
        sales.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/fulfillment")),
        publish.getByRole("button", { name: "发布指定附件版本" }).click(),
      ]);
      expect(reply.status(), await reply.text()).toBe(200);
      await customer.goto(route);
      const [served] = await Promise.all([customer.waitForEvent("download"),
        customer.getByRole("link", { name: "下载已发布附件 1" }).click()]);
      expect(fs.readFileSync(await served.path())).toEqual(PNG_BUFFER);
      expect(served.suggestedFilename()).toBe("published-attachment.png");
      expect((await customerCtx.request.get(attachmentPath(second.versionId))).status()).toBe(403);
      expect(await customer.getByText("DEMO_MOCK-delivery.png").count()).toBe(0);
      for (const width of [390, 1280]) {
        await customer.setViewportSize({ width, height: 844 });
        expect(await customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shot(customer, `attachment-customer-${width}`);
      }
      const publishedVersion = (await current()).version;
      const withdrawal = {
        requestId: crypto.randomUUID(), expectedVersion: publishedVersion,
        action: { kind: "withdrawAttachment", attachmentVersionId: delivery.versionId },
      };
      const concurrentWithdrawals = await Promise.all([withdrawal, { ...withdrawal, requestId: crypto.randomUUID() }]
        .map((data) => salesCtx.request.post(endpoint, { data })));
      expect(concurrentWithdrawals.map((result) => result.status()).sort()).toEqual([200, 409]);
      expect((await customerCtx.request.get(attachmentPath(delivery.versionId))).status()).toBe(403);
      const republish = {
        requestId: crypto.randomUUID(), expectedVersion: (await current()).version,
        action: { kind: "publish", sequence: delivery.eventSequence, attachmentVersionId: delivery.versionId,
          text: "DEMO_MOCK 复核后重新公开同一版本" },
      };
      const concurrentPublications = await Promise.all([republish, { ...republish, requestId: crypto.randomUUID() }]
        .map((data) => salesCtx.request.post(endpoint, { data })));
      expect(concurrentPublications.map((result) => result.status()).sort()).toEqual([200, 409]);
    }
    await shot(customer, "03-customer-delivery");
    await save(customer, "提交服务请求", { type: "维保", note: "DEMO_MOCK 请求例行维保" },
      attachmentsEnabled ? "DEMO_MOCK-service-customer.png" : undefined);
    await save(sales, "分配维保人员", { person: maintainerUser.id });
    await save(maintainer, "受理工单");
    await save(maintainer, "登记到场", { date: today, note: "DEMO_MOCK 到场" });
    await save(maintainer, "提交处理结果", { nextDate: end, note: "DEMO_MOCK 已登记处理结果及下次计划" },
      attachmentsEnabled ? "DEMO_MOCK-service-internal.png" : undefined);
    await save(customer, "确认结果并关闭");
    await shot(customer, "04-customer-service-closed");
    await customer.goto(`/projects/${projectId}`);
    const projectJourney = customer.locator('[data-customer-next-action="customer-fulfillment"]');
    await expect(projectJourney).toContainText("售后服务开放");
    await expect(projectJourney.getByRole("link", { name: "进入工程履约与售后" })).toHaveAttribute("href", route);
    await expect(customer.getByRole("heading", { name: "内部记录与审核历史" })).toHaveCount(0);
    expect(await prisma.fulfillmentEvent.count({ where: { projectId, action: "submit" } })).toBe(2);
    expect(await prisma.fulfillmentEvent.count({ where: { projectId, action: "review" } })).toBe(2);
    expect(await prisma.fulfillmentEvent.count({ where: { projectId, action: "pause" } })).toBe(1);
    const final = await current();
    expect(final.state).toMatchObject({ status: "已交付", reportVersion: 2, tickets: [{ status: "已关闭" }] });
    if (attachmentsEnabled) {
      const links = await prisma.fulfillmentAttachment.findMany({ where: { projectId }, select: { versionId: true } });
      expect(links).toHaveLength(5);
      expect(await prisma.fileExtraction.count({ where: { fileVersionId: { in: links.map((link) => link.versionId) } } })).toBe(0);
      const original = await prisma.fileVersion.findFirstOrThrow({ where: {
        file: { projectId }, sanitizedFilename: "DEMO_MOCK-service-customer.png",
      } });
      expect(original.fulfillmentInternal).toBe(false);
    }
    fs.writeFileSync(path.join(screenshotRoot, "fulfillment-project.json"), JSON.stringify({ projectId, customerUsername, version: final.version }, null, 2));
    console.log("FULFILLMENT_PROJECT", projectId, customerUsername);
  } finally {
    await Promise.all([customerCtx, salesCtx, surveyorCtx, reviewerCtx, adminCtx, otherCustomerCtx, otherSalesCtx].map((ctx) => ctx.close()));
    await prisma.$disconnect();
  }
});
