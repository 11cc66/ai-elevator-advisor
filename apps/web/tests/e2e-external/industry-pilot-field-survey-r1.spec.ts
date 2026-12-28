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
const PHOTO_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("industry pilot field survey closure: single-click confirm, dispatch, field upload and independent review", async ({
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
  const reviewerUsername =
    process.env.E2E_QUOTE_REVIEWER_USERNAME ?? requiredEnv("E2E_REVIEWER_USERNAME");
  const reviewerPassword =
    process.env.E2E_QUOTE_REVIEWER_PASSWORD ?? requiredEnv("E2E_REVIEWER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/industry-pilot-field-survey-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `industry_customer_${suffix}`;
  const surveyorUsername = `industry_surveyor_${suffix}`;
  const outsiderUsername = `industry_outsider_${suffix}`;
  const surveyorPassword = `Surveyor-${suffix}-Pass-2026`;
  const outsiderPassword = `Outsider-${suffix}-Pass-2026`;
  const projectName = `DEMO_MOCK 行业试用现场勘察闭环 ${suffix.toUpperCase()}`;
  const surveyorName = "DEMO_MOCK 行业试用勘察员";

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const salesContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const surveyorContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const reviewerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const outsiderContext = await browser.newContext({ baseURL });
  const adminContext = await browser.newContext({ baseURL });

  try {
    // 1. 客户：合成账号 + 已确认需求与交接
    const customerUserId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 行业试用客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(prisma, customerUserId, "CUSTOMER_ACCOUNT");
    await signIn(customerContext, customerUsername, customerPassword);
    const { projectId, handoffId } = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );

    // 2. 管理员：授予演示销售资格并分配工单
    const salesUser = await prisma.user.findUniqueOrThrow({
      where: { username: salesUsername },
      select: { id: true },
    });
    await signIn(adminContext, adminUsername, adminPassword);
    const qualificationResponse = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId: salesUser.id } },
    );
    expect([200, 201], await qualificationResponse.text()).toContain(
      qualificationResponse.status(),
    );
    const assignmentResponse = await adminContext.request.post(
      "/api/admin/sales/assignments",
      { data: { projectId, handoffId, salesUserId: salesUser.id } },
    );
    expect([200, 201], await assignmentResponse.text()).toContain(
      assignmentResponse.status(),
    );

    // 3. 销售：提出预约
    await signIn(salesContext, salesUsername, salesPassword);
    const proposedAt = new Date(Date.now() + 2 * DAY_MS);
    proposedAt.setSeconds(0, 0);
    const proposalResponse = await salesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-appointments`,
      {
        data: {
          projectId,
          handoffId,
          proposedAt: proposedAt.toISOString(),
        },
      },
    );
    expect(
      proposalResponse.status(),
      await proposalResponse.text(),
    ).toBe(201);
    const appointmentId = (
      (await proposalResponse.json()) as { appointmentId: string }
    ).appointmentId;

    // 4. 客户：一次点击「确认时间」完成确认（另可展开「请求改期」）
    const customerPage = await customerContext.newPage();
    customerPage.setDefaultTimeout(25_000);
    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    const customerAppointment = customerPage.locator("#survey-appointment");
    await expect(customerAppointment).toContainText("待确认");
    const confirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
          ),
    );
    await customerPage
      .getByRole("button", { name: "确认时间" })
      .click();
    expect((await confirmPromise).status()).toBe(201);
    await expect(customerAppointment).toContainText("已确认", {
      timeout: 15_000,
    });
    await expect(
      customerAppointment.getByText("请求改期").first(),
    ).toBeVisible();
    // 单次点击后不应再出现第二步「提交确认」按钮。
    await expect(
      customerPage.getByRole("button", { name: "提交确认" }),
    ).toHaveCount(0);
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-01-customer-confirm-390.png"),
      fullPage: false,
    });

    // 5. 销售：在工作台把已确认预约派给勘察人员
    const surveyorUserId = await createSyntheticUser(prisma, {
      name: surveyorName,
      password: surveyorPassword,
      username: surveyorUsername,
    });
    // 勘察资格是派工候选与服务器校验的前置条件；项目访问仍在派工时授予。
    await assignGlobalRole(prisma, surveyorUserId, "SURVEYOR_QUALIFIED");
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(25_000);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const handoffCard = salesPage.locator(`#sales-handoff-${handoffId}`);
    await expect(handoffCard).toBeVisible();
    const dispatchForm = handoffCard.locator("[data-survey-dispatch-form]");
    await dispatchForm
      .locator('select[name="surveyorUserId"]')
      .selectOption(surveyorUserId);
    await dispatchForm.locator('input[name="note"]').fill("DEMO_MOCK 周三上午到场。");
    const dispatchPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/sales/${handoffId}/survey-dispatch`),
    );
    await dispatchForm
      .getByRole("button", { name: "派工给勘察人员" })
      .click();
    expect((await dispatchPromise).status()).toBe(201);
    await expect(handoffCard.locator("[data-survey-handler]")).toContainText(
      surveyorName,
      { timeout: 15_000 },
    );
    await expect(handoffCard).toContainText("已安排勘察");
    await handoffCard.scrollIntoViewIfNeeded();
    await salesPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-02-sales-dispatch-390.png"),
    });

    const dispatch = await prisma.surveyDispatch.findUniqueOrThrow({
      where: { appointmentId },
    });

    // 6. 勘察人员：自己的账号登录 → 看到待办 → 打开任务 → 上传照片 → 填实测 → 提交
    await signIn(surveyorContext, surveyorUsername, surveyorPassword);
    const surveyorPage = await surveyorContext.newPage();
    surveyorPage.setDefaultTimeout(25_000);
    await surveyorPage.goto("/admin/survey-tasks", { waitUntil: "networkidle" });
    const taskCard = surveyorPage.locator(
      `[data-survey-task="${dispatch.id}"]`,
    );
    await expect(taskCard).toBeVisible();
    await expect(taskCard).toContainText(projectName);
    await surveyorPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-03-surveyor-todos-390.png"),
    });
    await taskCard.getByRole("link", { name: "打开任务" }).click();
    await surveyorPage.waitForURL(
      (url) => url.pathname === `/admin/survey-tasks/${dispatch.id}`,
    );
    const reportForm = surveyorPage.locator("[data-survey-field-report-form]");
    await expect(reportForm).toBeVisible();

    const photoPath = path.join(screenshotRoot, `survey-photo-${suffix}.png`);
    fs.writeFileSync(photoPath, Buffer.from(PHOTO_PNG_BASE64, "base64"));
    await reportForm.locator('input[type="file"]').setInputFiles(photoPath);
    await expect(reportForm.locator("[data-survey-attachments]")).toContainText(
      `survey-photo-${suffix}.png`,
      { timeout: 30_000 },
    );

    await reportForm.locator('input[name="surveyUnit"]').fill("DEMO_MOCK 广州旧楼加装勘察组");
    await reportForm.locator('input[name="floorCount"]').fill("8");
    await reportForm.locator('input[name="stopCount"]').fill("7");
    await reportForm.locator('input[name="floorHeightM"]').fill("3.2");
    await reportForm.locator('input[name="shaftWidthMm"]').fill("2200");
    await reportForm.locator('input[name="shaftDepthMm"]').fill("1800");
    await reportForm
      .locator('textarea[name="pendingMaterials"]')
      .fill("DEMO_MOCK 需补：原建筑竣工图。");
    await reportForm
      .locator('textarea[name="nextStep"]')
      .fill("DEMO_MOCK 现场记录已提交，等待独立审核员审核。");
    await reportForm
      .locator('textarea[name="note"]')
      .fill("DEMO_MOCK 内部备注：东侧楼梯间堆放杂物，不向客户展示。");

    const submitPromise = surveyorPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/survey-tasks/${dispatch.id}/report`),
    );
    await reportForm
      .getByRole("button", { name: "提交现场记录" })
      .click();
    const submitResponse = await submitPromise;
    expect(submitResponse.status(), await submitResponse.text()).toBe(201);
    await expect(reportForm).toContainText("现场记录已提交，等待独立审核员审核。", {
      timeout: 15_000,
    });
    await surveyorPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-04-surveyor-report-390.png"),
      fullPage: true,
    });

    const report = await prisma.surveyFieldReport.findUniqueOrThrow({
      where: { dispatchId: dispatch.id },
    });
    expect(report.surveyorUserId).toBe(surveyorUserId);
    expect(report.surveyUnit).toBe("DEMO_MOCK 广州旧楼加装勘察组");
    expect(report.status).toBe("SUBMITTED");
    expect(report.version).toBe(1);
    const storedAttachments = report.attachments as Array<{
      fileId: string;
      fileVersionId: string;
      displayName: string;
    }>;
    expect(storedAttachments).toHaveLength(1);
    expect(storedAttachments[0]?.displayName).toBe(`survey-photo-${suffix}.png`);

    // 7. 客户：看到「待资料审核」
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerFieldSurvey = customerPage.locator("[data-field-survey-progress]");
    await expect(customerFieldSurvey).toContainText("待资料审核");
    await expect(customerFieldSurvey).toContainText(surveyorName);
    await expect(customerPage.getByText("不向客户展示")).toHaveCount(0);

    // 8. 独立审核员：被指派为项目勘察资料审核员 → 看到待审核 → 先退回 → 勘察员补录 → 通过
    const reviewerUser = await prisma.user.findUniqueOrThrow({
      where: { username: reviewerUsername },
      select: { id: true },
    });
    const reviewerAssignment = await adminContext.request.post(
      `/api/admin/projects/${projectId}/reviewers`,
      { data: { reviewerRole: "SURVEY_REVIEWER", userId: reviewerUser.id } },
    );
    expect([200, 201], await reviewerAssignment.text()).toContain(
      reviewerAssignment.status(),
    );
    await signIn(reviewerContext, reviewerUsername, reviewerPassword);
    const reviewerPage = await reviewerContext.newPage();
    reviewerPage.setDefaultTimeout(25_000);
    await reviewerPage.goto("/admin/survey-field-reviews", {
      waitUntil: "networkidle",
    });
    const reviewCard = reviewerPage.locator(
      `[data-survey-field-review="${report.id}"]`,
    );
    await expect(reviewCard).toBeVisible();
    await expect(reviewCard).toContainText(surveyorName);
    const staleReviewerPage = await reviewerContext.newPage();
    await staleReviewerPage.goto("/admin/survey-field-reviews", { waitUntil: "networkidle" });
    const staleReviewCard = staleReviewerPage.locator(`[data-survey-field-review="${report.id}"]`);
    await expect(staleReviewCard).toContainText("提交 v1");
    await reviewCard
      .locator("textarea")
      .fill("DEMO_MOCK 请补充井道净深现场记录。");
    const returnPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/survey-field-reviews/${report.id}`),
    );
    await reviewCard.getByRole("button", { name: "退回补充" }).click();
    expect((await returnPromise).status()).toBe(201);
    await expect(
      reviewerPage.getByText("已退回，等待勘察人员补充后重新提交。"),
    ).toBeVisible();

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerFieldSurvey).toContainText("需补资料");
    await expect(customerFieldSurvey).toContainText(
      "DEMO_MOCK 请补充井道净深现场记录。",
    );
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-05-customer-needs-more-390.png"),
    });

    // 勘察员：看到退回意见，补充后重新提交（v2）
    await surveyorPage.reload({ waitUntil: "networkidle" });
    await expect(
      surveyorPage.locator(`[data-survey-task-detail="${dispatch.id}"]`),
    ).toContainText("DEMO_MOCK 请补充井道净深现场记录。");
    await surveyorPage
      .locator('[data-survey-field-report-form] input[name="shaftDepthMm"]')
      .fill("1900");
    const resubmitPromise = surveyorPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/survey-tasks/${dispatch.id}/report`),
    );
    await surveyorPage
      .locator("[data-survey-field-report-form]")
      .getByRole("button", { name: "提交现场记录" })
      .click();
    expect((await resubmitPromise).status()).toBe(201);
    const resubmitted = await prisma.surveyFieldReport.findUniqueOrThrow({
      where: { dispatchId: dispatch.id },
    });
    expect(resubmitted.version).toBe(2);
    expect(resubmitted.status).toBe("SUBMITTED");
    const snapshots = await prisma.surveyFieldReportSnapshot.findMany({
      where: { projectId, reportId: report.id },
      orderBy: { version: "asc" },
    });
    expect(snapshots.map((snapshot) => snapshot.version)).toEqual([1, 2]);
    expect(snapshots[0]?.measurements).toEqual(report.measurements);
    expect(snapshots[0]?.attachments).toEqual(report.attachments);
    expect(snapshots[1]?.measurements).toEqual(resubmitted.measurements);

    const staleApproval = staleReviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/survey-field-reviews/${report.id}`),
    );
    await staleReviewCard.getByRole("button", { name: "通过", exact: true }).click();
    expect((await staleApproval).status()).toBe(409);
    await expect(staleReviewCard.getByText("现场记录已有新版本，请刷新后核对并审核。")).toBeVisible();
    await staleReviewerPage.close();

    // 审核员：通过
    await reviewerPage.reload({ waitUntil: "networkidle" });
    const reviewCardAgain = reviewerPage.locator(
      `[data-survey-field-review="${report.id}"]`,
    );
    await expect(reviewCardAgain).toBeVisible();
    await reviewCardAgain.locator("textarea").fill("DEMO_MOCK 资料齐全。");
    const approvePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/survey-field-reviews/${report.id}`),
    );
    await reviewCardAgain.getByRole("button", { name: "通过", exact: true }).click();
    expect((await approvePromise).status()).toBe(201);
    await expect(reviewerPage.getByText("现场记录已通过审核。")).toBeVisible();

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerFieldSurvey).toContainText("资料已核对");
    await customerFieldSurvey.scrollIntoViewIfNeeded();
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "industry-pilot-06-customer-confirmed-390.png"),
    });

    // 9. 未授权访问：非项目人员不能读取附件，也不能修改/提交任务
    const outsiderUserId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 未授权访客",
      password: outsiderPassword,
      username: outsiderUsername,
    });
    expect(outsiderUserId).toBeTruthy();
    await signIn(outsiderContext, outsiderUsername, outsiderPassword);
    const attachment = storedAttachments[0]!;
    const downloadAttempt = await outsiderContext.request.get(
      `/api/projects/${projectId}/files/${attachment.fileId}/versions/${attachment.fileVersionId}/content`,
    );
    expect(downloadAttempt.status()).toBe(403);
    const tamperAttempt = await outsiderContext.request.post(
      `/api/survey-tasks/${dispatch.id}/report`,
      {
        data: {
          projectId,
          dispatchId: dispatch.id,
          arrivedAt: new Date(Date.now() - 3_600_000).toISOString(),
          surveyUnit: "DEMO_MOCK 未授权单位",
          measurements: { stopCount: 1 },
          pendingMaterials: "",
          nextStep: "未授权修改",
          attachments: [],
        },
      },
    );
    expect(tamperAttempt.status()).toBe(403);
    const outsiderDispatchRead = await outsiderContext.request.get(
      "/admin/survey-tasks",
    );
    // 无权限账号拿不到勘察任务页：App Router 会返回重定向（或 200 + NEXT_REDIRECT 载荷），
    // 两种形态都不得渲染任务列表。
    expect(await outsiderDispatchRead.text()).not.toContain("data-surveyor-task-list");
  } finally {
    await Promise.all([
      customerContext.close().catch(() => undefined),
      salesContext.close().catch(() => undefined),
      surveyorContext.close().catch(() => undefined),
      reviewerContext.close().catch(() => undefined),
      outsiderContext.close().catch(() => undefined),
      adminContext.close().catch(() => undefined),
    ]);
    await prisma.$disconnect();
  }
});
