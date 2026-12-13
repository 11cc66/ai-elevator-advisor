import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import {
  createReadyHandoffProject,
  createSyntheticPdf,
  createSyntheticUser,
  assignGlobalRole,
  expectBindingPreserved,
  formatBeijingDateTimeLabel,
  getDocumentReviewPanel,
  readBindingSnapshot,
  requiredEnv,
  signIn,
  toDateTimeLocalInput,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

interface PublishedQuote {
  versionId: string;
  publicationId: string;
}

async function createPublishedFirstQuote(input: {
  projectId: string;
  handoffId: string;
  salesRequest: APIRequestContext;
  reviewerRequest: APIRequestContext;
  scope: string;
  suffix: string;
}): Promise<PublishedQuote> {
  const quoteResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        lines: [
          {
            category: "EQUIPMENT",
            description: `DEMO_MOCK 首次勘察设备 ${input.suffix}`,
            amountYuan: "420000.00",
          },
          {
            category: "INSTALLATION",
            description: `DEMO_MOCK 首次勘察安装 ${input.suffix}`,
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: `DEMO_MOCK 首次勘察井道 ${input.suffix}`,
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: `DEMO_MOCK 首次勘察税费 ${input.suffix}`,
            amountYuan: "10000.00",
          },
        ],
      },
    },
  );
  expect(quoteResponse.status(), await quoteResponse.text()).toBe(201);
  const versionId = (
    (await quoteResponse.json()) as { versionId: string }
  ).versionId;

  const submitResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId: versionId,
      },
    },
  );
  expect(
    submitResponse.status(),
    await submitResponse.text(),
  ).toBe(200);

  const reviewResponse = await input.reviewerRequest.post(
    `/api/admin/quote-reviews/${versionId}`,
    {
      data: {
        projectId: input.projectId,
        versionId,
        decision: "APPROVED",
      },
    },
  );
  expect(
    reviewResponse.status(),
    await reviewResponse.text(),
  ).toBe(200);

  const publishResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId,
        validUntil: new Date(
          Date.now() + 7 * 24 * 60 * 60 * 1000,
        ).toISOString(),
      },
    },
  );
  expect(
    publishResponse.status(),
    await publishResponse.text(),
  ).toBe(200);
  return {
    versionId,
    publicationId: (
      (await publishResponse.json()) as {
        publicationId: string;
      }
    ).publicationId,
  };
}

async function uploadSyntheticPdfAndWait(input: {
  page: Page;
  projectId: string;
  fileName: string;
  label: string;
}): Promise<{
  fileVersionId: string;
  fileId: string;
  extractionId: string;
  sha256: string;
  sizeBytes: number;
}> {
  const pdf = createSyntheticPdf(input.label);
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const uploadPromise = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await input.page.getByLabel("选择文件").setInputFiles({
    name: input.fileName,
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await input.page.getByRole("button", { name: "上传并识别" }).click();
  const uploadResponse = await uploadPromise;
  expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
  const receipt = (await uploadResponse.json()) as {
    extractionId: string;
    fileVersion: { id: string; fileId: string };
  };
  const extractionPath =
    `/api/projects/${input.projectId}/files/` +
    `${receipt.fileVersion.fileId}/versions/` +
    `${receipt.fileVersion.id}/extractions/${receipt.extractionId}`;
  await expect
    .poll(
      async () => {
        const extractionResponse = await input.page.request.get(
          extractionPath,
        );
        if (!extractionResponse.ok()) {
          return -1;
        }
        const body = (await extractionResponse.json()) as {
          extraction: { status: string; fields: unknown[] };
        };
        return body.extraction.status === "COMPLETED"
          ? body.extraction.fields.length
          : -1;
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(0);
  return {
    fileVersionId: receipt.fileVersion.id,
    fileId: receipt.fileVersion.fileId,
    extractionId: receipt.extractionId,
    sha256,
    sizeBytes: pdf.byteLength,
  };
}

function futureMinute(days: number, hourOffset = 0): Date {
  const value = new Date(
    Date.now() + days * 24 * 60 * 60 * 1000 + hourOffset * 60 * 60 * 1000,
  );
  value.setSeconds(0, 0);
  return value;
}

test("first project survey and document closure stay bound", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/first-survey-document-closure",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 首次项目勘察闭环 ${suffix.toUpperCase()}`;
  const customerUsername = `survey_customer_${suffix}`;
  const salesUsername = `survey_sales_${suffix}`;
  const otherSalesUsername = `survey_sales_other_${suffix}`;
  const reviewerUsername = `survey_reviewer_${suffix}`;
  const firstContactStatus = `DEMO_MOCK 首次勘察前电话联系 ${suffix}`;
  const firstContactNote = `DEMO_MOCK 首次勘察前内部备注 ${suffix}`;
  const quoteResponseStatus = `DEMO_MOCK 首份报价客户确认意向 ${suffix}`;
  const quoteResponseNote = `DEMO_MOCK 首份报价内部处理 ${suffix}`;
  const initialChecklistLabel = `DEMO_MOCK 首次勘察井道尺寸图 ${suffix}`;
  const followUpChecklistLabel = `DEMO_MOCK 首次勘察电源资料 ${suffix}`;
  const publicSupplementRequirement =
    `请补充 DEMO_MOCK 电源容量资料，并确认最终版本 ${suffix}。`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 首次勘察客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(
      ownerPrisma,
      customerUserId,
      "CUSTOMER_ACCOUNT",
    );
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 首次勘察销售",
      password: salesPassword,
      username: salesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 未授权销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 首次勘察资料审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerContext = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    contexts.push(customerContext);
    const salesContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    contexts.push(salesContext);
    const otherSalesContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    contexts.push(otherSalesContext);
    const reviewerContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    contexts.push(reviewerContext);
    const adminContext = await browser.newContext({
      baseURL,
      viewport: { width: 1440, height: 1000 },
    });
    contexts.push(adminContext);

    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();

    await signIn(customerContext, customerUsername, customerPassword);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
    const before = await readBindingSnapshot(
      ownerPrisma,
      fixture.projectId,
      fixture.handoffId,
    );

    await signIn(adminContext, adminUsername, adminPassword);
    for (const userId of [salesUserId, otherSalesUserId, reviewerUserId]) {
      const qualification = await adminContext.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: userId } },
      );
      expect(
        qualification.status(),
        await qualification.text(),
      ).toBe(201);
    }
    const assignment = await adminContext.request.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          salesUserId,
        },
      },
    );
    expect(assignment.status(), await assignment.text()).toBe(201);
    for (const reviewerRole of [
      "QUOTE_REVIEWER",
      "SURVEY_REVIEWER",
    ]) {
      const reviewerAssignment = await adminContext.request.post(
        `/api/admin/projects/${fixture.projectId}/reviewers`,
        {
          data: {
            reviewerRole,
            userId: reviewerUserId,
          },
        },
      );
      expect(
        reviewerAssignment.status(),
        await reviewerAssignment.text(),
      ).toBe(201);
    }

    await signIn(salesContext, salesUsername, salesPassword);
    const firstFollowUp = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: firstContactStatus,
          note: firstContactNote,
        },
      },
    );
    expect(
      firstFollowUp.status(),
      await firstFollowUp.text(),
    ).toBe(201);

    await signIn(reviewerContext, reviewerUsername, salesPassword);
    const publishedQuote = await createPublishedFirstQuote({
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      scope: `DEMO_MOCK 首次项目公开报价范围 ${suffix}`,
      suffix,
    });
    const quoteResponse = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: publishedQuote.publicationId,
          responseType: "INTERESTED",
        },
      },
    );
    expect(
      quoteResponse.status(),
      await quoteResponse.text(),
    ).toBe(201);
    const quoteResponseId = (
      (await quoteResponse.json()) as { responseId: string }
    ).responseId;
    const quoteHandling = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: quoteResponseStatus,
          note: quoteResponseNote,
          quoteResponseId,
          quotePublicationId: publishedQuote.publicationId,
        },
      },
    );
    expect(
      quoteHandling.status(),
      await quoteHandling.text(),
    ).toBe(201);
    const quoteHandlingNoteId = (
      (await quoteHandling.json()) as { noteId: string }
    ).noteId;
    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        fixture.projectId,
        fixture.handoffId,
      ),
      2,
    );

    const initialAppointmentAt = futureMinute(3);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    let salesAppointmentSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const initialProposalForm = salesAppointmentSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "提出勘察预约",
        }),
      });
    await initialProposalForm
      .locator('input[name="proposedAt"]')
      .fill(toDateTimeLocalInput(initialAppointmentAt));
    const initialProposalPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-appointments`,
          ),
    );
    await initialProposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    const initialProposalResponse = await initialProposalPromise;
    expect(
      initialProposalResponse.status(),
      await initialProposalResponse.text(),
    ).toBe(201);
    const initialAppointment = (await initialProposalResponse.json()) as {
      appointmentId: string;
      proposedAt: string;
    };
    expect(new Date(initialAppointment.proposedAt).getTime()).toBe(
      initialAppointmentAt.getTime(),
    );
    await salesPage.screenshot({
      path: path.join(
        screenshotRoot,
        "01-sales-first-survey-proposed.png",
      ),
      fullPage: true,
    });

    await signIn(
      otherSalesContext,
      otherSalesUsername,
      salesPassword,
    );
    const forbiddenAppointment =
      await otherSalesContext.request.post(
        `/api/admin/sales/${fixture.handoffId}/survey-appointments`,
        {
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            proposedAt: futureMinute(8).toISOString(),
          },
        },
      );
    expect(
      forbiddenAppointment.status(),
      await forbiddenAppointment.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.surveyAppointment.count({
        where: { handoffId: fixture.handoffId },
      }),
    ).toBe(1);
    await otherSalesPage.goto("/admin/sales", {
      waitUntil: "networkidle",
    });
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-appointment`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerAppointmentSection = customerPage.locator(
      "#survey-appointment",
    );
    await expect(customerAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(initialAppointmentAt),
    );
    await customerAppointmentSection
      .getByRole("button", { name: "请求改期" })
      .click();
    const rescheduleReason = `DEMO_MOCK 首次项目客户改期说明 ${suffix}`;
    await customerAppointmentSection
      .getByPlaceholder("希望调整的时间或其他说明（可选）")
      .fill(rescheduleReason);
    const reschedulePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${fixture.projectId}/survey-appointments/` +
              `${initialAppointment.appointmentId}/responses`,
          ),
    );
    await customerAppointmentSection
      .getByRole("button", { name: "提交改期请求" })
      .click();
    const rescheduleResponse = await reschedulePromise;
    expect(
      rescheduleResponse.status(),
      await rescheduleResponse.text(),
    ).toBe(201);
    await expect(customerAppointmentSection).toContainText(
      "已请求改期",
    );
    await customerAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "02-customer-reschedule-requested.png",
      ),
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerAppointmentSection).toContainText(
      rescheduleReason,
    );
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "03-customer-reschedule-persisted-390.png",
      ),
      fullPage: true,
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const rescheduleTodo = salesPage.locator(
      `[data-sales-workbench-todo="APPOINTMENT_RESCHEDULE"]` +
        `[data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(rescheduleTodo).toBeVisible();
    await rescheduleTodo
      .getByRole("link", { name: "处理改期请求" })
      .click();
    salesAppointmentSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    await expect(salesAppointmentSection).toContainText(rescheduleReason);
    const revisedAppointmentAt = futureMinute(6);
    const revisedProposalForm = salesAppointmentSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "提出勘察预约",
        }),
      });
    await revisedProposalForm
      .locator('input[name="proposedAt"]')
      .fill(toDateTimeLocalInput(revisedAppointmentAt));
    const revisedProposalPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-appointments`,
          ),
    );
    await revisedProposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    const revisedProposalResponse = await revisedProposalPromise;
    expect(
      revisedProposalResponse.status(),
      await revisedProposalResponse.text(),
    ).toBe(201);
    const revisedAppointment = (await revisedProposalResponse.json()) as {
      appointmentId: string;
      proposedAt: string;
    };
    expect(new Date(revisedAppointment.proposedAt).getTime()).toBe(
      revisedAppointmentAt.getTime(),
    );

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-appointment`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(revisedAppointmentAt),
    );
    await customerAppointmentSection
      .getByRole("button", { name: "确认时间" })
      .click();
    const appointmentConfirmPromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/projects/${fixture.projectId}/survey-appointments/` +
              `${revisedAppointment.appointmentId}/responses`,
          ),
    );
    await customerAppointmentSection
      .getByRole("button", { name: "提交确认" })
      .click();
    const appointmentConfirmResponse = await appointmentConfirmPromise;
    expect(
      appointmentConfirmResponse.status(),
      await appointmentConfirmResponse.text(),
    ).toBe(201);
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerAppointmentSection).toContainText("已确认");
    await customerAppointmentSection
      .getByText("预约历史（2）")
      .click();
    await expect(customerAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(initialAppointmentAt),
    );
    await expect(customerAppointmentSection).toContainText(
      rescheduleReason,
    );
    await expect(customerAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(revisedAppointmentAt),
    );
    await customerAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "04-customer-appointment-history-confirmed.png",
      ),
    });

    const unauthorizedAttendance =
      await otherSalesContext.request.post(
        `/api/admin/sales/${fixture.handoffId}/survey-attendance`,
        {
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            appointmentId: revisedAppointment.appointmentId,
            arrivedAt: futureMinute(6, 2).toISOString(),
            pendingMaterials: initialChecklistLabel,
            nextStep: "DEMO_MOCK 未授权到场写入必须拒绝。",
          },
        },
      );
    expect(
      unauthorizedAttendance.status(),
      await unauthorizedAttendance.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.surveyAttendanceRecord.count({
        where: { handoffId: fixture.handoffId },
      }),
    ).toBe(0);

    const attendanceAt = new Date();
    attendanceAt.setSeconds(0, 0);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const attendanceSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const attendanceForm = attendanceSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "保存到场进展",
        }),
      });
    await attendanceForm
      .locator('input[name="arrivedAt"]')
      .fill(toDateTimeLocalInput(attendanceAt));
    await attendanceForm
      .locator('textarea[name="pendingMaterials"]')
      .fill(initialChecklistLabel);
    await attendanceForm
      .locator('textarea[name="nextStep"]')
      .fill("DEMO_MOCK 等待客户上传首次补充资料。");
    const attendancePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-attendance`,
          ),
    );
    await attendanceForm
      .getByRole("button", { name: "保存到场进展" })
      .click();
    const attendanceResponse = await attendancePromise;
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendanceId = (
      (await attendanceResponse.json()) as { attendanceId: string }
    ).attendanceId;
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(attendanceSection).toContainText("已到场");

    const addInitialChecklistForm = attendanceSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "添加待补项",
        }),
      });
    await addInitialChecklistForm
      .locator('input[name="label"]')
      .fill(initialChecklistLabel);
    const initialChecklistPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-attendance/` +
              `${attendanceId}/checklist-items`,
          ),
    );
    await addInitialChecklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const initialChecklistResponse = await initialChecklistPromise;
    expect(
      initialChecklistResponse.status(),
      await initialChecklistResponse.text(),
    ).toBe(201);
    const initialChecklistItemId = (
      (await initialChecklistResponse.json()) as { itemId: string }
    ).itemId;
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(attendanceSection).toContainText("等待资料");
    await attendanceSection.screenshot({
      path: path.join(
        screenshotRoot,
        "05-sales-attendance-checklist.png",
      ),
    });

    const unauthorizedReceive =
      await otherSalesContext.request.post(
        `/api/admin/sales/${fixture.handoffId}/survey-attendance/` +
          `${attendanceId}/checklist-items/${initialChecklistItemId}/received`,
        {
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            attendanceId,
            itemId: initialChecklistItemId,
          },
        },
      );
    expect(
      unauthorizedReceive.status(),
      await unauthorizedReceive.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: initialChecklistItemId },
        select: { status: true, receivedAt: true },
      }),
    ).toEqual({ status: "PENDING", receivedAt: null });

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    let customerChecklistSection =
      customerPage.locator("#survey-checklist");
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: initialChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerChecklistSection.screenshot({
      path: path.join(
        screenshotRoot,
        "06-customer-checklist-pending.png",
      ),
    });
    await customerPage
      .getByRole("link", { name: "上传补充资料" })
      .click();
    const firstPdfName = `first-survey-${suffix}.pdf`;
    const firstUpload = await uploadSyntheticPdfAndWait({
      page: customerPage,
      projectId: fixture.projectId,
      fileName: firstPdfName,
      label: initialChecklistLabel,
    });
    await expect(
      customerPage.getByText(/上传成功/).first(),
    ).toBeVisible();
    await customerPage.reload({ waitUntil: "networkidle" });
    const firstUploadedCard = customerPage
      .locator("[data-mobile-file-card]")
      .filter({ hasText: firstPdfName });
    await expect(firstUploadedCard).toContainText("已识别");
    await firstUploadedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "07-customer-first-upload-recognized.png",
      ),
    });
    await customerPage
      .getByRole("link", { name: "返回待补清单" })
      .click();
    customerChecklistSection = customerPage.locator("#survey-checklist");
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: initialChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    let salesChecklistSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const firstReceivePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/checklist-items/${initialChecklistItemId}/received`,
          ),
    );
    await salesChecklistSection
      .locator("li")
      .filter({ hasText: initialChecklistLabel })
      .getByRole("button", { name: "登记已收到" })
      .click();
    const firstReceiveResponse = await firstReceivePromise;
    expect(
      firstReceiveResponse.status(),
      await firstReceiveResponse.text(),
    ).toBe(201);
    const firstReceivedAt = new Date(
      (
        (await firstReceiveResponse.json()) as {
          receivedAt: string;
        }
      ).receivedAt,
    );
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: initialChecklistItemId },
        select: { status: true, receivedAt: true },
      }),
    ).toEqual({ status: "RECEIVED", receivedAt: firstReceivedAt });

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    customerChecklistSection = customerPage.locator("#survey-checklist");
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: initialChecklistLabel }),
    ).toContainText(
      `已收到：${formatBeijingDateTimeLabel(firstReceivedAt)}`,
    );
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "08-customer-first-document-received-390.png",
      ),
      fullPage: true,
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const firstReviewPanel = getDocumentReviewPanel(
      salesPage,
      salesChecklistSection,
    );
    const firstSubmissionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await firstReviewPanel
      .getByRole("button", { name: "提交资料完整性审核" })
      .click();
    const firstSubmissionResponse = await firstSubmissionPromise;
    expect(
      firstSubmissionResponse.status(),
      await firstSubmissionResponse.text(),
    ).toBe(201);
    const firstSubmission = (await firstSubmissionResponse.json()) as {
      submissionId: string;
      version: number;
      status: string;
    };
    expect(firstSubmission).toMatchObject({
      version: 1,
      status: "PENDING_REVIEW",
    });

    const unauthorizedReview =
      await otherSalesContext.request.post(
        `/api/admin/survey-document-reviews/${firstSubmission.submissionId}`,
        {
          data: {
            projectId: fixture.projectId,
            submissionId: firstSubmission.submissionId,
            decision: "RETURNED",
            publicRequirement: "DEMO_MOCK 未授权审核必须拒绝。",
          },
        },
      );
    expect(
      unauthorizedReview.status(),
      await unauthorizedReview.text(),
    ).toBe(403);
    expect(
      await ownerPrisma.surveyDocumentReview.count({
        where: { submissionId: firstSubmission.submissionId },
      }),
    ).toBe(0);

    await reviewerPage.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const firstReviewCard = reviewerPage.locator("article").filter({
      has: reviewerPage.getByRole("heading", { name: projectName }),
    });
    await expect(firstReviewCard).toContainText("送审 v1");
    await firstReviewCard
      .locator('textarea[name="publicRequirement"]')
      .fill(publicSupplementRequirement);
    const returnReviewPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/survey-document-reviews/${firstSubmission.submissionId}`,
          ),
    );
    await firstReviewCard
      .getByRole("button", { name: "填写要求并退回" })
      .click();
    const returnReviewResponse = await returnReviewPromise;
    expect(
      returnReviewResponse.status(),
      await returnReviewResponse.text(),
    ).toBe(200);
    expect(
      (await returnReviewResponse.json()) as {
        status: string;
        decision: string;
      },
    ).toMatchObject({
      status: "RETURNED",
      decision: "RETURNED",
    });
    await firstReviewCard.screenshot({
      path: path.join(
        screenshotRoot,
        "09-reviewer-returned-v1.png",
      ),
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerReturnedReview = getDocumentReviewPanel(customerPage);
    await expect(customerReturnedReview).toContainText("待补充");
    await expect(customerReturnedReview).toContainText(
      publicSupplementRequirement,
    );
    await expect(customerReturnedReview).not.toContainText(
      reviewerUsername,
    );
    await expect(customerReturnedReview).not.toContainText("快照摘要");
    await expect(customerReturnedReview).not.toContainText(
      before.selectionRunId,
    );
    await customerReturnedReview.screenshot({
      path: path.join(
        screenshotRoot,
        "10-customer-public-supplement-requirement.png",
      ),
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const followUpChecklistForm = salesChecklistSection
      .locator("form")
      .filter({
        has: salesPage.getByRole("button", {
          name: "添加待补项",
        }),
      });
    await followUpChecklistForm
      .locator('input[name="label"]')
      .fill(followUpChecklistLabel);
    const followUpChecklistPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-attendance/` +
              `${attendanceId}/checklist-items`,
          ),
    );
    await followUpChecklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const followUpChecklistResponse = await followUpChecklistPromise;
    expect(
      followUpChecklistResponse.status(),
      await followUpChecklistResponse.text(),
    ).toBe(201);
    const followUpChecklistItemId = (
      (await followUpChecklistResponse.json()) as { itemId: string }
    ).itemId;

    await customerPage.goto(
      `/projects/${fixture.projectId}#survey-checklist`,
      { waitUntil: "networkidle" },
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    customerChecklistSection = customerPage.locator("#survey-checklist");
    await expect(
      customerChecklistSection
        .locator("li")
        .filter({ hasText: followUpChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerPage
      .getByRole("link", { name: "上传补充资料" })
      .click();
    const secondPdfName = `first-survey-follow-up-${suffix}.pdf`;
    const secondUpload = await uploadSyntheticPdfAndWait({
      page: customerPage,
      projectId: fixture.projectId,
      fileName: secondPdfName,
      label: followUpChecklistLabel,
    });
    await customerPage.reload({ waitUntil: "networkidle" });
    const secondUploadedCard = customerPage
      .locator("[data-mobile-file-card]")
      .filter({ hasText: secondPdfName });
    await expect(secondUploadedCard).toContainText("已识别");
    await secondUploadedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "11-customer-follow-up-upload-recognized.png",
      ),
    });
    await customerPage
      .getByRole("link", { name: "返回待补清单" })
      .click();
    await expect(
      customerPage
        .locator("#survey-checklist li")
        .filter({ hasText: followUpChecklistLabel })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerPage.locator("#survey-checklist").screenshot({
      path: path.join(
        screenshotRoot,
        "12-customer-follow-up-upload-pending-receipt.png",
      ),
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const secondReceivePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/checklist-items/${followUpChecklistItemId}/received`,
          ),
    );
    await salesChecklistSection
      .locator("li")
      .filter({ hasText: followUpChecklistLabel })
      .getByRole("button", { name: "登记已收到" })
      .click();
    const secondReceiveResponse = await secondReceivePromise;
    expect(
      secondReceiveResponse.status(),
      await secondReceiveResponse.text(),
    ).toBe(201);
    const secondReceivedAt = new Date(
      (
        (await secondReceiveResponse.json()) as {
          receivedAt: string;
        }
      ).receivedAt,
    );

    await salesPage.reload({ waitUntil: "networkidle" });
    salesChecklistSection = salesPage.locator(
      `#sales-appointment-${fixture.handoffId}`,
    );
    const secondReviewPanel = getDocumentReviewPanel(
      salesPage,
      salesChecklistSection,
    );
    const secondSubmissionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/sales/${fixture.handoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await secondReviewPanel
      .getByRole("button", { name: "提交资料完整性审核" })
      .click();
    const secondSubmissionResponse = await secondSubmissionPromise;
    expect(
      secondSubmissionResponse.status(),
      await secondSubmissionResponse.text(),
    ).toBe(201);
    const secondSubmission = (await secondSubmissionResponse.json()) as {
      submissionId: string;
      version: number;
      status: string;
    };
    expect(secondSubmission).toMatchObject({
      version: 2,
      status: "PENDING_REVIEW",
    });

    await reviewerPage.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const secondReviewCard = reviewerPage.locator("article").filter({
      has: reviewerPage.getByRole("heading", { name: projectName }),
    });
    await expect(secondReviewCard).toContainText("送审 v2");
    await expect(secondReviewCard).toContainText(followUpChecklistLabel);
    const completeReviewPromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(
            `/api/admin/survey-document-reviews/${secondSubmission.submissionId}`,
          ),
    );
    await secondReviewCard
      .getByRole("button", { name: "确认资料齐全" })
      .click();
    const completeReviewResponse = await completeReviewPromise;
    expect(
      completeReviewResponse.status(),
      await completeReviewResponse.text(),
    ).toBe(200);
    expect(
      (await completeReviewResponse.json()) as {
        status: string;
        decision: string;
      },
    ).toMatchObject({
      status: "COMPLETE",
      decision: "CONFIRMED",
    });
    await secondReviewCard.screenshot({
      path: path.join(
        screenshotRoot,
        "13-reviewer-confirmed-v2.png",
      ),
    });
    await salesPage.close();
    await reviewerPage.close();

    await customerPage.reload({ waitUntil: "networkidle" });
    await customerPage
      .getByRole("link", { name: "← 返回项目列表" })
      .click();
    await expect(customerPage).toHaveURL(/\/projects$/);
    const finalProjectCard = customerPage.locator(
      `[data-project-id="${fixture.projectId}"]`,
    );
    await expect(finalProjectCard).toBeVisible();
    await finalProjectCard.click();
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${fixture.projectId}$`),
    );
    const finalAppointmentSection = customerPage.locator(
      "#survey-appointment",
    );
    await expect(finalAppointmentSection).toContainText("已确认");
    await finalAppointmentSection
      .getByText("预约历史（2）")
      .click();
    await expect(finalAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(initialAppointmentAt),
    );
    await expect(finalAppointmentSection).toContainText(
      formatBeijingDateTimeLabel(revisedAppointmentAt),
    );
    await expect(finalAppointmentSection).toContainText(rescheduleReason);
    const finalAttendance = customerPage.locator("#survey-attendance");
    await expect(finalAttendance).toContainText("已到场");
    await expect(finalAttendance).toContainText(
      `实际到场：${formatBeijingDateTimeLabel(attendanceAt)}`,
    );
    const finalReviewPanel = getDocumentReviewPanel(customerPage);
    await expect(finalReviewPanel).toContainText("资料齐全");
    await expect(finalReviewPanel).not.toContainText(
      publicSupplementRequirement,
    );
    const finalChecklist = customerPage.locator("#survey-checklist");
    await expect(finalChecklist.getByText(initialChecklistLabel)).toBeVisible();
    await expect(finalChecklist.getByText(followUpChecklistLabel)).toBeVisible();
    await expect(finalChecklist.getByText(/已收到：/)).toHaveCount(2);
    const customerBodyText = await customerPage.locator("body").innerText();
    const customerHtml = await customerPage.content();
    for (const internalText of [
      firstContactStatus,
      firstContactNote,
      quoteResponseStatus,
      quoteResponseNote,
      reviewerUsername,
    ]) {
      expect(customerBodyText).not.toContain(internalText);
      expect(customerHtml).not.toContain(internalText);
    }
    expect(customerBodyText).not.toContain(before.selectionRunId);
    await customerPage.screenshot({
      path: path.join(
        screenshotRoot,
        "14-customer-final-progress-390.png",
      ),
      fullPage: true,
    });

    const appointments = await ownerPrisma.surveyAppointment.findMany({
      where: { handoffId: fixture.handoffId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        projectId: true,
        handoffId: true,
        salesUserId: true,
        proposedAt: true,
        response: {
          select: { action: true, note: true },
        },
      },
    });
    expect(appointments).toHaveLength(2);
    expect(appointments[0]).toMatchObject({
      id: initialAppointment.appointmentId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      proposedAt: initialAppointmentAt,
      response: {
        action: "RESCHEDULE_REQUEST",
        note: rescheduleReason,
      },
    });
    expect(appointments[1]).toMatchObject({
      id: revisedAppointment.appointmentId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      proposedAt: revisedAppointmentAt,
      response: { action: "CONFIRM", note: null },
    });

    expect(
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: attendanceId },
        select: {
          projectId: true,
          handoffId: true,
          appointmentId: true,
          requirementId: true,
          selectionRunId: true,
          arrivedAt: true,
          pendingMaterials: true,
          nextStep: true,
        },
      }),
    ).toMatchObject({
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      appointmentId: revisedAppointment.appointmentId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      arrivedAt: attendanceAt,
      pendingMaterials: initialChecklistLabel,
      nextStep: "DEMO_MOCK 等待客户上传首次补充资料。",
    });

    const checklistItems =
      await ownerPrisma.surveyAttendanceChecklistItem.findMany({
        where: { attendanceId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      });
    expect(checklistItems).toHaveLength(2);
    expect(checklistItems[0]).toMatchObject({
      id: initialChecklistItemId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      attendanceId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      label: initialChecklistLabel,
      status: "RECEIVED",
      receivedAt: firstReceivedAt,
    });
    expect(checklistItems[1]).toMatchObject({
      id: followUpChecklistItemId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      attendanceId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      label: followUpChecklistLabel,
      status: "RECEIVED",
      receivedAt: secondReceivedAt,
    });

    for (const upload of [firstUpload, secondUpload]) {
      const storedVersion =
        await ownerPrisma.fileVersion.findUniqueOrThrow({
          where: { id: upload.fileVersionId },
          select: {
            id: true,
            fileId: true,
            sizeBytes: true,
            checksumSha256: true,
            file: { select: { projectId: true } },
            recognitionStatus: true,
            extractions: {
              select: { id: true, status: true },
            },
          },
        });
      expect(storedVersion.id).toBe(upload.fileVersionId);
      expect(storedVersion.fileId).toBe(upload.fileId);
      expect(storedVersion.sizeBytes).toBe(BigInt(upload.sizeBytes));
      expect(storedVersion.checksumSha256).toBe(upload.sha256);
      expect(storedVersion).toMatchObject({
        file: { projectId: fixture.projectId },
        recognitionStatus: "COMPLETED",
        extractions: [
          { id: upload.extractionId, status: "COMPLETED" },
        ],
      });
      expect(upload.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(firstUpload.fileVersionId).not.toBe(
      secondUpload.fileVersionId,
    );
    expect(firstUpload.extractionId).not.toBe(
      secondUpload.extractionId,
    );

    const documentSubmissions =
      await ownerPrisma.surveyDocumentSubmission.findMany({
        where: { attendanceId },
        orderBy: { version: "asc" },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          version: true,
          status: true,
          checklistSnapshot: true,
          review: {
            select: {
              decision: true,
              publicRequirement: true,
              reviewerUserId: true,
            },
          },
        },
      });
    expect(documentSubmissions).toHaveLength(2);
    expect(documentSubmissions[0]).toMatchObject({
      id: firstSubmission.submissionId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      attendanceId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      version: 1,
      status: "RETURNED",
      review: {
        decision: "RETURNED",
        publicRequirement: publicSupplementRequirement,
        reviewerUserId,
      },
    });
    expect(documentSubmissions[1]).toMatchObject({
      id: secondSubmission.submissionId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      attendanceId,
      requirementId: before.requirementId,
      selectionRunId: before.selectionRunId,
      version: 2,
      status: "COMPLETE",
      review: {
        decision: "CONFIRMED",
        publicRequirement: null,
        reviewerUserId,
      },
    });

    const firstSnapshot =
      documentSubmissions[0]?.checklistSnapshot as Array<{
        itemId: string;
        label: string;
        status: string;
      }>;
    const secondSnapshot =
      documentSubmissions[1]?.checklistSnapshot as Array<{
        itemId: string;
        label: string;
        status: string;
      }>;
    expect(firstSnapshot).toHaveLength(1);
    expect(firstSnapshot[0]).toMatchObject({
      itemId: initialChecklistItemId,
      label: initialChecklistLabel,
      status: "RECEIVED",
    });
    expect(secondSnapshot).toHaveLength(2);
    expect(secondSnapshot.map((item) => item.itemId)).toEqual([
      initialChecklistItemId,
      followUpChecklistItemId,
    ]);
    expect(secondSnapshot.map((item) => item.label)).toEqual([
      initialChecklistLabel,
      followUpChecklistLabel,
    ]);
    expect(
      secondSnapshot.every((item) => item.status === "RECEIVED"),
    ).toBe(true);

    const historicalFirstSubmission =
      await ownerPrisma.surveyDocumentSubmission.findUniqueOrThrow({
        where: { id: firstSubmission.submissionId },
        select: {
          status: true,
          checklistSnapshot: true,
          review: {
            select: {
              decision: true,
              publicRequirement: true,
            },
          },
        },
      });
    expect(historicalFirstSubmission).toEqual({
      status: "RETURNED",
      checklistSnapshot: firstSnapshot,
      review: {
        decision: "RETURNED",
        publicRequirement: publicSupplementRequirement,
      },
    });
    expect(
      await ownerPrisma.surveyDocumentSubmission.count({
        where: {
          attendanceId,
          status: "PENDING_REVIEW",
        },
      }),
    ).toBe(0);

    expectBindingPreserved(
      before,
      await readBindingSnapshot(
        ownerPrisma,
        fixture.projectId,
        fixture.handoffId,
      ),
      2,
    );

    console.log(`FIRST_SURVEY_PROJECT_ID=${fixture.projectId}`);
    console.log(`FIRST_SURVEY_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`FIRST_SURVEY_REQUIREMENT_ID=${before.requirementId}`);
    console.log(`FIRST_SURVEY_SELECTION_RUN_ID=${before.selectionRunId}`);
    console.log(`FIRST_SURVEY_PUBLICATION_ID=${publishedQuote.publicationId}`);
    console.log(`FIRST_SURVEY_QUOTE_RESPONSE_ID=${quoteResponseId}`);
    console.log(`FIRST_SURVEY_QUOTE_HANDLING_NOTE_ID=${quoteHandlingNoteId}`);
    console.log(`FIRST_SURVEY_APPOINTMENT_V1_ID=${initialAppointment.appointmentId}`);
    console.log(`FIRST_SURVEY_APPOINTMENT_V2_ID=${revisedAppointment.appointmentId}`);
    console.log(`FIRST_SURVEY_ATTENDANCE_ID=${attendanceId}`);
    console.log(`FIRST_SURVEY_CHECKLIST_V1_ID=${initialChecklistItemId}`);
    console.log(`FIRST_SURVEY_CHECKLIST_V2_ID=${followUpChecklistItemId}`);
    console.log(`FIRST_SURVEY_FILE_VERSION_V1_ID=${firstUpload.fileVersionId}`);
    console.log(`FIRST_SURVEY_EXTRACTION_V1_ID=${firstUpload.extractionId}`);
    console.log(`FIRST_SURVEY_FILE_VERSION_V2_ID=${secondUpload.fileVersionId}`);
    console.log(`FIRST_SURVEY_EXTRACTION_V2_ID=${secondUpload.extractionId}`);
    console.log(`FIRST_SURVEY_REVIEW_V1_ID=${firstSubmission.submissionId}`);
    console.log(`FIRST_SURVEY_REVIEW_V2_ID=${secondSubmission.submissionId}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(contexts.map((context) => context.close()));
  }
});
