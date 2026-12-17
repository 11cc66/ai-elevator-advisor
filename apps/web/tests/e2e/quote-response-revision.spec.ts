import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";

const BUSINESS_TIME_ZONE = "Asia/Shanghai";
const OLD_CHECKLIST_LABEL = "DEMO_MOCK 旧版井道尺寸图";
const NEW_CHECKLIST_LABEL = "DEMO_MOCK 补充井道尺寸图";
const FOLLOW_UP_CHECKLIST_LABEL = "DEMO_MOCK 电源容量资料";
const PUBLIC_SUPPLEMENT_REQUIREMENT =
  "请补充 DEMO_MOCK 电源容量资料，并在回执中确认版本。";
const businessDateTimeFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

test.use({
  locale: "zh-CN",
  timezoneId: BUSINESS_TIME_ZONE,
});

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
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

function toDateTimeLocalInput(value: Date): string {
  const parts = new Map(
    businessDateTimeFormatter
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );
  return (
    `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}` +
    `T${parts.get("hour")}:${parts.get("minute")}`
  );
}

function formatBeijingDateTimeLabel(value: Date): string {
  const parts = new Map(
    businessDateTimeFormatter
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );
  return (
    "北京时间 " +
    `${parts.get("year")}/${parts.get("month")}/${parts.get("day")} ` +
    `${parts.get("hour")}:${parts.get("minute")}:${parts.get("second")}`
  );
}

function getDocumentReviewPanel(
  page: Page,
  scope: Page | Locator = page,
) {
  return scope
    .getByText("资料完整性审核", { exact: true })
    .locator(
      "xpath=ancestor::div[contains(@class, 'rounded-xl')][1]",
    );
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createSyntheticPdf(label: string): Buffer {
  const lines = [
    "DEMO_MOCK Guangzhou old-building elevator supplement",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 520000 CNY",
    "Shaft width: 2200 mm",
    `Document: ${label}`,
  ];
  const commands = ["BT /F1 10 Tf"];
  let y = 720;
  for (const line of lines) {
    commands.push(
      `1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`,
    );
    y -= 36;
  }
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function publishQuote(input: {
  page: Page;
  projectId: string;
  handoffId: string;
  salesUsername: string;
  salesPassword: string;
  reviewerUsername: string;
  reviewerPassword: string;
  scope: string;
  lines: Array<{
    category:
      | "EQUIPMENT"
      | "INSTALLATION"
      | "CIVIL_SHAFT"
      | "TAX";
    description: string;
    amountYuan: string;
  }>;
}): Promise<{ publicationId: string; versionId: string }> {
  await signIn(
    input.page.request,
    input.salesUsername,
    input.salesPassword,
  );
  const draftResponse = await input.page.request.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        lines: input.lines,
      },
    },
  );
  expect(
    draftResponse.status(),
    await draftResponse.text(),
  ).toBe(201);
  const versionId = (
    (await draftResponse.json()) as { versionId: string }
  ).versionId;

  const submitResponse = await input.page.request.post(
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

  await signOut(input.page.request);
  await signIn(
    input.page.request,
    input.reviewerUsername,
    input.reviewerPassword,
  );
  const reviewResponse = await input.page.request.post(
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

  await signOut(input.page.request);
  await signIn(
    input.page.request,
    input.salesUsername,
    input.salesPassword,
  );
  const publishResponse = await input.page.request.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId,
        validUntil: new Date(
          Date.now() + 14 * 24 * 60 * 60 * 1000,
        ).toISOString(),
      },
    },
  );
  expect(
    publishResponse.status(),
    await publishResponse.text(),
  ).toBe(200);
  const publicationId = (
    (await publishResponse.json()) as {
      publicationId: string;
    }
  ).publicationId;
  return { publicationId, versionId };
}

test("revised quote adjustment response, reschedule, attendance, checklist and document review stay bound", async ({
  page,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);

  const testStartedAt = new Date();
  testStartedAt.setSeconds(0, 0);
  const OLD_APPOINTMENT_AT = new Date(
    testStartedAt.getTime() + 3 * 24 * 60 * 60 * 1000,
  );
  const FIRST_NEW_APPOINTMENT_AT = new Date(
    testStartedAt.getTime() + 4 * 24 * 60 * 60 * 1000,
  );
  const REVISED_APPOINTMENT_AT = new Date(
    testStartedAt.getTime() + 5 * 24 * 60 * 60 * 1000,
  );
  const OLD_ATTENDANCE_AT = new Date(
    testStartedAt.getTime() - 2 * 24 * 60 * 60 * 1000,
  );
  const NEW_ATTENDANCE_AT = new Date(
    testStartedAt.getTime() - 24 * 60 * 60 * 1000,
  );
  const OLD_APPOINTMENT_BEIJING_LABEL =
    formatBeijingDateTimeLabel(OLD_APPOINTMENT_AT);
  const FIRST_NEW_APPOINTMENT_BEIJING_LABEL =
    formatBeijingDateTimeLabel(FIRST_NEW_APPOINTMENT_AT);
  const REVISED_APPOINTMENT_BEIJING_LABEL =
    formatBeijingDateTimeLabel(REVISED_APPOINTMENT_AT);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const salesOtherUsername = requiredEnv("E2E_SALES_OTHER_USERNAME");
  const salesOtherPassword = requiredEnv("E2E_SALES_OTHER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/quote-response-revision",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 换版报价回应 ${suffix}`;
  const pdfLabel = `DEMO_MOCK 换版后补件 ${suffix}`;
  const pdfName = `${pdfLabel}.pdf`;
  const pdf = createSyntheticPdf(pdfLabel);
  const pdfSha256 = createHash("sha256").update(pdf).digest("hex");

  try {
    const customerUser = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: customerUsername.toLowerCase() },
      select: { id: true },
    });
    const salesUser = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
    const salesOtherUser = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: salesOtherUsername.toLowerCase() },
      select: { id: true },
    });

    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 换版报价回应地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const project = (
      (await projectResponse.json()) as {
        project: { id: string; projectCode: string };
      }
    ).project;

    const conversationResponse = await page.request.post(
      `/api/projects/${project.id}/advisor/conversations`,
      { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
    );
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as {
        conversation: { id: string };
      }
    ).conversation.id;
    const firstMessageResponse = await page.request.post(
      `/api/projects/${project.id}/advisor/conversations/${conversationId}/messages`,
      {
        data: {
          content:
            "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
        },
      },
    );
    expect(
      firstMessageResponse.status(),
      await firstMessageResponse.text(),
    ).toBe(201);
    const firstRequirement = (
      (await firstMessageResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement;
    const firstConfirmResponse = await page.request.post(
      `/api/projects/${project.id}/requirements/confirm`,
      { data: { expectedVersion: firstRequirement.version } },
    );
    expect(
      firstConfirmResponse.status(),
      await firstConfirmResponse.text(),
    ).toBe(200);
    const firstConfirmedVersion = (
      (await firstConfirmResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const firstSelectionResponse = await page.request.post(
      `/api/projects/${project.id}/selection-runs`,
      { data: { requirementVersion: firstConfirmedVersion } },
    );
    expect(
      firstSelectionResponse.status(),
      await firstSelectionResponse.text(),
    ).toBe(201);
    const firstSelectionRunId = (
      (await firstSelectionResponse.json()) as {
        run: { id: string; status: string };
      }
    ).run.id;
    const firstHandoffResponse = await page.request.post(
      `/api/projects/${project.id}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 换版前销售交接。",
          budgetConcern: "DEMO_MOCK 换版前预算。",
        },
      },
    );
    expect(
      firstHandoffResponse.status(),
      await firstHandoffResponse.text(),
    ).toBe(201);
    const firstHandoffId = (
      (await firstHandoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification =
      await ownerPrisma.userRole.findFirst({
        where: {
          userId: salesUser.id,
          roleId: qualificationRole.id,
          scope: "GLOBAL",
          projectId: null,
        },
        select: { id: true },
      });
    if (!existingQualification) {
      const qualificationResponse = await page.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: salesUser.id } },
      );
      expect(
        qualificationResponse.status(),
        await qualificationResponse.text(),
      ).toBe(201);
    }
    const firstAssignment = await page.request.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId: project.id,
          handoffId: firstHandoffId,
          salesUserId: salesUser.id,
        },
      },
    );
    expect(
      firstAssignment.status(),
      await firstAssignment.text(),
    ).toBe(201);
    const reviewerAssignment = await page.request.post(
      `/api/admin/projects/${project.id}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: salesOtherUser.id,
        },
      },
    );
    expect(
      reviewerAssignment.status(),
      await reviewerAssignment.text(),
    ).toBe(201);
    const surveyReviewerAssignment = await page.request.post(
      `/api/admin/projects/${project.id}/reviewers`,
      {
        data: {
          reviewerRole: "SURVEY_REVIEWER",
          userId: salesOtherUser.id,
        },
      },
    );
    expect(
      surveyReviewerAssignment.status(),
      await surveyReviewerAssignment.text(),
    ).toBe(201);

    await signOut(page.request);
    const oldQuote = await publishQuote({
      page,
      projectId: project.id,
      handoffId: firstHandoffId,
      salesUsername,
      salesPassword,
      reviewerUsername: salesOtherUsername,
      reviewerPassword: salesOtherPassword,
      scope: "DEMO_MOCK 换版前客户报价公开范围。",
      lines: [
        {
          category: "EQUIPMENT",
          description: "DEMO_MOCK 换版前设备",
          amountYuan: "410000.00",
        },
        {
          category: "INSTALLATION",
          description: "DEMO_MOCK 换版前安装",
          amountYuan: "60000.00",
        },
        {
          category: "CIVIL_SHAFT",
          description: "DEMO_MOCK 换版前井道",
          amountYuan: "30000.00",
        },
        {
          category: "TAX",
          description: "DEMO_MOCK 换版前税费",
          amountYuan: "10000.00",
        },
      ],
    });
    const oldAppointmentResponse = await page.request.post(
      `/api/admin/sales/${firstHandoffId}/survey-appointments`,
      {
        data: {
          projectId: project.id,
          handoffId: firstHandoffId,
          proposedAt: OLD_APPOINTMENT_AT.toISOString(),
        },
      },
    );
    expect(
      oldAppointmentResponse.status(),
      await oldAppointmentResponse.text(),
    ).toBe(201);
    const oldAppointmentId = (
      (await oldAppointmentResponse.json()) as {
        appointmentId: string;
      }
    ).appointmentId;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const oldAppointmentConfirm = await page.request.post(
      `/api/projects/${project.id}/survey-appointments/${oldAppointmentId}/responses`,
      {
        data: {
          projectId: project.id,
          appointmentId: oldAppointmentId,
          action: "CONFIRM",
        },
      },
    );
    expect(
      oldAppointmentConfirm.status(),
      await oldAppointmentConfirm.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const oldAttendanceResponse = await page.request.post(
      `/api/admin/sales/${firstHandoffId}/survey-attendance`,
      {
        data: {
          projectId: project.id,
          handoffId: firstHandoffId,
          appointmentId: oldAppointmentId,
          arrivedAt: OLD_ATTENDANCE_AT.toISOString(),
          pendingMaterials: OLD_CHECKLIST_LABEL,
          nextStep: "DEMO_MOCK 等待旧版补充资料。",
        },
      },
    );
    expect(
      oldAttendanceResponse.status(),
      await oldAttendanceResponse.text(),
    ).toBe(201);
    const oldAttendanceId = (
      (await oldAttendanceResponse.json()) as {
        attendanceId: string;
      }
    ).attendanceId;
    const oldChecklistResponse = await page.request.post(
      `/api/admin/sales/${firstHandoffId}/survey-attendance/${oldAttendanceId}/checklist-items`,
      {
        data: {
          projectId: project.id,
          handoffId: firstHandoffId,
          attendanceId: oldAttendanceId,
          label: OLD_CHECKLIST_LABEL,
        },
      },
    );
    expect(
      oldChecklistResponse.status(),
      await oldChecklistResponse.text(),
    ).toBe(201);
    const oldChecklistItemId = (
      (await oldChecklistResponse.json()) as { itemId: string }
    ).itemId;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const oldResponseApi = await page.request.post(
      `/api/projects/${project.id}/quote-responses`,
      {
        data: {
          projectId: project.id,
          publicationId: oldQuote.publicationId,
          responseType: "CONTACT_REQUESTED",
        },
      },
    );
    expect(
      oldResponseApi.status(),
      await oldResponseApi.text(),
    ).toBe(201);
    const oldResponseId = (
      (await oldResponseApi.json()) as { responseId: string }
    ).responseId;

    const revisionMessageResponse = await page.request.post(
      `/api/projects/${project.id}/advisor/conversations/${conversationId}/messages`,
      { data: { content: "预算改为55万，其他条件不变。" } },
    );
    expect(
      revisionMessageResponse.status(),
      await revisionMessageResponse.text(),
    ).toBe(201);
    const revisedDraftRequirement = (
      (await revisionMessageResponse.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    expect(revisedDraftRequirement.version).toBeGreaterThan(
      firstConfirmedVersion,
    );
    const revisedConfirmResponse = await page.request.post(
      `/api/projects/${project.id}/requirements/confirm`,
      { data: { expectedVersion: revisedDraftRequirement.version } },
    );
    expect(
      revisedConfirmResponse.status(),
      await revisedConfirmResponse.text(),
    ).toBe(200);
    const revisedRequirement = (
      (await revisedConfirmResponse.json()) as {
        requirement: { id: string; version: number };
      }
    ).requirement;
    expect(revisedRequirement.version).toBeGreaterThan(
      revisedDraftRequirement.version,
    );
    const revisedSelectionResponse = await page.request.post(
      `/api/projects/${project.id}/selection-runs`,
      { data: { requirementVersion: revisedRequirement.version } },
    );
    expect(
      revisedSelectionResponse.status(),
      await revisedSelectionResponse.text(),
    ).toBe(201);
    const revisedSelectionRun = (
      (await revisedSelectionResponse.json()) as {
        run: { id: string; status: string };
      }
    ).run;
    expect(revisedSelectionRun.status).toBe("COMPLETED");
    const revisedHandoffResponse = await page.request.post(
      `/api/projects/${project.id}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 换版后销售交接。",
          budgetConcern: "DEMO_MOCK 换版后预算 550000 CNY。",
        },
      },
    );
    expect(
      revisedHandoffResponse.status(),
      await revisedHandoffResponse.text(),
    ).toBe(201);
    const revisedHandoffId = (
      (await revisedHandoffResponse.json()) as { handoffId: string }
    ).handoffId;
    const revisedHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: revisedHandoffId },
        select: {
          assignedToId: true,
          boundRequirementId: true,
          boundSelectionRunId: true,
        },
      });
    expect(revisedHandoff.boundRequirementId).toBe(
      revisedRequirement.id,
    );
    expect(revisedHandoff.boundSelectionRunId).toBe(
      revisedSelectionRun.id,
    );

    if (!revisedHandoff.assignedToId) {
      await signOut(page.request);
      await signIn(page.request, adminUsername, adminPassword);
      const revisionAssignment = await page.request.post(
        "/api/admin/sales/assignments",
        {
          data: {
            projectId: project.id,
            handoffId: revisedHandoffId,
            salesUserId: salesUser.id,
          },
        },
      );
      expect(
        revisionAssignment.status(),
        await revisionAssignment.text(),
      ).toBe(201);
    }
    const assignedRevisedHandoff =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: revisedHandoffId },
        select: { assignedToId: true },
      });
    expect(assignedRevisedHandoff.assignedToId).toBe(salesUser.id);

    await signOut(page.request);
    const revisedQuote = await publishQuote({
      page,
      projectId: project.id,
      handoffId: revisedHandoffId,
      salesUsername,
      salesPassword,
      reviewerUsername: salesOtherUsername,
      reviewerPassword: salesOtherPassword,
      scope: "DEMO_MOCK 换版后客户报价公开范围。",
      lines: [
        {
          category: "EQUIPMENT",
          description: "DEMO_MOCK 换版后设备",
          amountYuan: "430000.00",
        },
        {
          category: "INSTALLATION",
          description: "DEMO_MOCK 换版后安装",
          amountYuan: "70000.00",
        },
        {
          category: "CIVIL_SHAFT",
          description: "DEMO_MOCK 换版后井道",
          amountYuan: "35000.00",
        },
        {
          category: "TAX",
          description: "DEMO_MOCK 换版后税费",
          amountYuan: "15000.00",
        },
      ],
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#published-quote`, {
      waitUntil: "networkidle",
    });
    const publishedQuote = page.locator("#published-quote");
    await expect(publishedQuote).toBeVisible();
    await expect(publishedQuote).toContainText(
      "DEMO_MOCK 换版后客户报价公开范围。",
    );
    await expect(publishedQuote).toContainText("¥550,000.00");
    const revisedQuoteStateBeforeResponse =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: revisedQuote.versionId },
        select: {
          status: true,
          subtotalAmountMinor: true,
          taxAmountMinor: true,
          totalAmountMinor: true,
          review: {
            select: {
              decision: true,
              reviewerUserId: true,
            },
          },
          publication: {
            select: {
              id: true,
              projectId: true,
              handoffId: true,
              versionId: true,
              version: {
                select: { version: true },
              },
            },
          },
        },
      });
    expect(revisedQuoteStateBeforeResponse).toMatchObject({
      status: "INTERNAL_REVIEW_APPROVED",
      subtotalAmountMinor: 53_500_000,
      taxAmountMinor: 1_500_000,
      totalAmountMinor: 55_000_000,
      review: {
        decision: "APPROVED",
        reviewerUserId: salesOtherUser.id,
      },
      publication: {
        id: revisedQuote.publicationId,
        projectId: project.id,
        handoffId: revisedHandoffId,
        versionId: revisedQuote.versionId,
      },
    });
    const revisedQuoteVersion =
      revisedQuoteStateBeforeResponse.publication?.version
        .version ?? 0;
    expect(revisedQuoteVersion).toBeGreaterThan(0);

    await page.getByLabel("需要调整").check();
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/projects/${project.id}/quote-responses`),
    );
    await page
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const response = await responsePromise;
    expect(response.status(), await response.text()).toBe(201);
    const revisedResponseId = (
      (await response.json()) as { responseId: string }
    ).responseId;
    await expect(page.getByText("已记录：需要调整")).toBeVisible();
    await publishedQuote.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-customer-response-recorded.png",
      ),
    });
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByText("已记录：需要调整")).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-customer-response-persisted.png",
      ),
      fullPage: true,
    });

    const oldPublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: oldQuote.publicationId },
        select: {
          handoffId: true,
          requirementId: true,
          selectionRunId: true,
          versionId: true,
        },
      });
    const oldResponseRow =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: {
          publicationId_customerUserId: {
            publicationId: oldQuote.publicationId,
            customerUserId: customerUser.id,
          },
        },
        select: {
          id: true,
          publicationId: true,
          projectId: true,
          requirementId: true,
          selectionRunId: true,
          responseType: true,
        },
      });
    const revisedResponseRow =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: {
          publicationId_customerUserId: {
            publicationId: revisedQuote.publicationId,
            customerUserId: customerUser.id,
          },
        },
        select: {
          id: true,
          publicationId: true,
          projectId: true,
          requirementId: true,
          selectionRunId: true,
          responseType: true,
        },
      });
    expect(oldResponseRow).toMatchObject({
      id: oldResponseId,
      publicationId: oldQuote.publicationId,
      projectId: project.id,
      requirementId: oldPublication.requirementId,
      selectionRunId: firstSelectionRunId,
      responseType: "CONTACT_REQUESTED",
    });
    expect(revisedResponseRow).toMatchObject({
      id: revisedResponseId,
      publicationId: revisedQuote.publicationId,
      projectId: project.id,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    const duplicateAdjustmentResponse = await page.request.post(
      `/api/projects/${project.id}/quote-responses`,
      {
        data: {
          projectId: project.id,
          publicationId: revisedQuote.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      duplicateAdjustmentResponse.status(),
      await duplicateAdjustmentResponse.text(),
    ).toBe(200);
    expect(
      (await duplicateAdjustmentResponse.json()) as {
        responseId: string;
        publicationId: string;
        responseType: string;
        replayed: boolean;
      },
    ).toMatchObject({
      responseId: revisedResponseId,
      publicationId: revisedQuote.publicationId,
      responseType: "ADJUSTMENT_REQUESTED",
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: {
          publicationId: revisedQuote.publicationId,
          customerUserId: customerUser.id,
        },
      }),
    ).toBe(1);
    const revisedQuoteStateAfterResponse =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: revisedQuote.versionId },
        select: {
          status: true,
          subtotalAmountMinor: true,
          taxAmountMinor: true,
          totalAmountMinor: true,
          review: {
            select: {
              decision: true,
              reviewerUserId: true,
            },
          },
          publication: {
            select: {
              id: true,
              projectId: true,
              handoffId: true,
              versionId: true,
              version: {
                select: { version: true },
              },
            },
          },
        },
      });
    expect(revisedQuoteStateAfterResponse).toEqual(
      revisedQuoteStateBeforeResponse,
    );

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const revisionTodo = page.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"]` +
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
    );
    await expect(revisionTodo).toBeVisible();
    await expect(revisionTodo).toContainText(projectName);
    await expect(revisionTodo).toContainText("客户请求调整报价");
    await expect(
      revisionTodo.getByRole("link", { name: "处理报价回应" }),
    ).toHaveAttribute(
      "href",
      new RegExp(
        `/admin/sales/${revisedHandoffId}/quote\\?projectId=${project.id}` +
          `&quoteResponseId=${revisedResponseId}#customer-quote-response`,
      ),
    );
    await revisionTodo.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-sales-response-todo.png",
      ),
    });

    await revisionTodo
      .getByRole("link", { name: "处理报价回应" })
      .click();
    await expect(page).toHaveURL(
      new RegExp(
        `/admin/sales/${revisedHandoffId}/quote\\?projectId=${project.id}` +
          `&quoteResponseId=${revisedResponseId}#customer-quote-response$`,
      ),
    );
    const quoteContext = page
      .locator("section")
      .filter({ hasText: "绑定需求版本" })
      .first();
    await expect(quoteContext).toContainText(
      `v${revisedRequirement.version}`,
    );
    await expect(quoteContext).toContainText(revisedSelectionRun.id);
    const quoteResponseSection = page.locator(
      "#customer-quote-response",
    );
    await expect(quoteResponseSection).toBeVisible();
    await expect(quoteResponseSection).toContainText(
      "客户原回应：需要调整",
    );
    await expect(quoteResponseSection).toContainText(
      `报价版本 v${revisedQuoteVersion}`,
    );
    await quoteResponseSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-04-sales-response-before-handling.png",
      ),
    });

    await quoteResponseSection
      .locator('input[name="contactStatus"]')
      .fill("DEMO_MOCK 客户已电话确认");
    await quoteResponseSection
      .locator('input[name="note"]')
      .fill("DEMO_MOCK 客户确认愿意继续推进新版报价。");
    const handlingPromise = page.waitForResponse(
      (handlingResponse) =>
        handlingResponse.request().method() === "POST" &&
        handlingResponse
          .url()
          .endsWith(`/api/admin/sales/${revisedHandoffId}/notes`),
    );
    await quoteResponseSection
      .getByRole("button", { name: "登记联系结果" })
      .click();
    const handlingResponse = await handlingPromise;
    expect(
      handlingResponse.status(),
      await handlingResponse.text(),
    ).toBe(201);
    await expect(quoteResponseSection).toContainText("已处理");
    await expect(quoteResponseSection).toContainText(
      "该客户回应已经处理，原跟进记录和回应内容保持只读。",
    );
    await quoteResponseSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-05-sales-response-after-handling.png",
      ),
    });

    const handlingNote =
      await ownerPrisma.salesFollowUpNote.findFirstOrThrow({
        where: { quoteResponseId: revisedResponseId },
        select: {
          id: true,
          handoffId: true,
          authorUserId: true,
          contactStatus: true,
          note: true,
          quotePublicationId: true,
          statusAfter: true,
        },
      });
    expect(handlingNote).toMatchObject({
      handoffId: revisedHandoffId,
      authorUserId: salesUser.id,
      contactStatus: "DEMO_MOCK 客户已电话确认",
      note: "DEMO_MOCK 客户确认愿意继续推进新版报价。",
      quotePublicationId: revisedQuote.publicationId,
      statusAfter: "IN_FOLLOW_UP",
    });
    expect(
      await ownerPrisma.salesFollowUpNote.count({
        where: { quoteResponseId: revisedResponseId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.salesFollowUpNote.count({
        where: { quoteResponseId: oldResponseId },
      }),
    ).toBe(0);

    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
      ),
    ).toHaveCount(0);
    const revisedHandoffCard = page.locator(
      `#sales-handoff-${revisedHandoffId}`,
    );
    await expect(revisedHandoffCard).toContainText(
      "DEMO_MOCK 客户已电话确认",
    );
    await expect(revisedHandoffCard).toContainText(
      "DEMO_MOCK 客户确认愿意继续推进新版报价。",
    );
    await revisedHandoffCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-06-sales-handling-history.png",
      ),
    });

    const revisedAppointmentSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    await expect(revisedAppointmentSection).toBeVisible();
    const firstProposalForm = revisedAppointmentSection
      .locator("form")
      .filter({
        has: page.getByRole("button", {
          name: "提出勘察预约",
        }),
      });
    await firstProposalForm
      .locator('input[name="proposedAt"]')
      .fill(toDateTimeLocalInput(FIRST_NEW_APPOINTMENT_AT));
    const firstProposalPromise = page.waitForResponse(
      (proposalResponse) =>
        proposalResponse.request().method() === "POST" &&
        proposalResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-appointments`,
          ),
    );
    await firstProposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    const firstProposalResponse = await firstProposalPromise;
    expect(
      firstProposalResponse.status(),
      await firstProposalResponse.text(),
    ).toBe(201);
    const firstNewAppointment = (
      (await firstProposalResponse.json()) as {
        appointmentId: string;
        proposedAt: string;
      }
    );
    const firstNewAppointmentId = firstNewAppointment.appointmentId;
    const proposedNewAppointmentAt = new Date(
      firstNewAppointment.proposedAt,
    );
    expect(proposedNewAppointmentAt.getTime()).toBe(
      FIRST_NEW_APPOINTMENT_AT.getTime(),
    );

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#survey-appointment`, {
      waitUntil: "networkidle",
    });
    const customerAppointmentSection = page.locator(
      "#survey-appointment",
    );
    await expect(customerAppointmentSection).toBeVisible();
    await expect(customerAppointmentSection).toContainText(
      FIRST_NEW_APPOINTMENT_BEIJING_LABEL,
    );
    await customerAppointmentSection
      .getByRole("button", { name: "请求改期" })
      .click();
    await customerAppointmentSection
      .getByPlaceholder("希望调整的时间或其他说明（可选）")
      .fill("DEMO_MOCK 客户希望改到下周。");
    const rescheduleRequestPromise = page.waitForResponse(
      (appointmentResponse) =>
        appointmentResponse.request().method() === "POST" &&
        appointmentResponse
          .url()
          .endsWith(
            `/api/projects/${project.id}/survey-appointments/` +
              `${firstNewAppointmentId}/responses`,
          ),
    );
    await customerAppointmentSection
      .getByRole("button", { name: "提交改期请求" })
      .click();
    const rescheduleRequestResponse = await rescheduleRequestPromise;
    expect(
      rescheduleRequestResponse.status(),
      await rescheduleRequestResponse.text(),
    ).toBe(201);
    await expect(
      customerAppointmentSection.getByText(
        "改期请求已提交，销售会重新安排时间。",
      ),
    ).toBeVisible();
    await customerAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-10-customer-reschedule-requested.png",
      ),
    });
    await page.reload({ waitUntil: "networkidle" });
    await expect(customerAppointmentSection).toContainText(
      "已请求改期",
    );
    await expect(customerAppointmentSection).toContainText(
      "DEMO_MOCK 客户希望改到下周。",
    );
    await expect(
      customerAppointmentSection,
    ).not.toContainText(
      OLD_APPOINTMENT_BEIJING_LABEL,
    );
    await customerAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-10b-customer-reschedule-persisted.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const rescheduleTodo = page.locator(
      `[data-sales-workbench-todo="APPOINTMENT_RESCHEDULE"]` +
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
    );
    await expect(rescheduleTodo).toBeVisible();
    await expect(
      rescheduleTodo.getByRole("link", { name: "处理改期请求" }),
    ).toHaveAttribute(
      "href",
      `#sales-appointment-${revisedHandoffId}`,
    );
    await rescheduleTodo.screenshot({
      path: path.join(
        screenshotRoot,
        "390-11-sales-reschedule-todo.png",
      ),
    });
    await rescheduleTodo
      .getByRole("link", { name: "处理改期请求" })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`#sales-appointment-${revisedHandoffId}$`),
    );
    await expect(revisedAppointmentSection).toContainText(
      "已请求改期",
    );
    await expect(revisedAppointmentSection).toContainText(
      "DEMO_MOCK 客户希望改到下周。",
    );
    const revisedProposalForm = revisedAppointmentSection
      .locator("form")
      .filter({
        has: page.getByRole("button", {
          name: "提出勘察预约",
        }),
      });
    await revisedProposalForm
      .locator('input[name="proposedAt"]')
      .fill(toDateTimeLocalInput(REVISED_APPOINTMENT_AT));
    const revisedProposalPromise = page.waitForResponse(
      (proposalResponse) =>
        proposalResponse.request().method() === "POST" &&
        proposalResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-appointments`,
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
    const revisedAppointment = (
      (await revisedProposalResponse.json()) as {
        appointmentId: string;
        proposedAt: string;
      }
    );
    const revisedAppointmentId = revisedAppointment.appointmentId;
    const finalProposedAt = new Date(
      revisedAppointment.proposedAt,
    );
    expect(finalProposedAt.getTime()).toBe(
      REVISED_APPOINTMENT_AT.getTime(),
    );

    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
      ),
    ).toHaveCount(0);
    const reproposedAppointmentSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    await expect(reproposedAppointmentSection).toContainText(
      "待确认",
    );
    await reproposedAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-12-sales-rescheduled-proposal.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
      ),
    ).toHaveCount(0);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${project.id}#survey-appointment`, {
      waitUntil: "networkidle",
    });
    await expect(customerAppointmentSection).toContainText(
      REVISED_APPOINTMENT_BEIJING_LABEL,
    );
    await customerAppointmentSection
      .getByRole("button", { name: "确认时间" })
      .click();
    const appointmentConfirmPromise = page.waitForResponse(
      (appointmentResponse) =>
        appointmentResponse.request().method() === "POST" &&
        appointmentResponse
          .url()
          .endsWith(
            `/api/projects/${project.id}/survey-appointments/` +
              `${revisedAppointmentId}/responses`,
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
    await expect(
      customerAppointmentSection.getByText(
        "勘察预约已确认。",
      ),
    ).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    await expect(customerAppointmentSection).toContainText(
      "已确认",
    );
    await expect(customerAppointmentSection).toContainText(
      REVISED_APPOINTMENT_BEIJING_LABEL,
    );
    await customerAppointmentSection
      .getByText("预约历史（2）")
      .click();
    await expect(customerAppointmentSection).toContainText(
      FIRST_NEW_APPOINTMENT_BEIJING_LABEL,
    );
    await expect(customerAppointmentSection).toContainText(
      REVISED_APPOINTMENT_BEIJING_LABEL,
    );
    await expect(customerAppointmentSection).toContainText(
      "已请求改期",
    );
    await expect(customerAppointmentSection).toContainText(
      "已确认",
    );
    await customerAppointmentSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-13-customer-appointment-confirmed.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    const otherSalesAttendance = await page.request.post(
      `/api/admin/sales/${revisedHandoffId}/survey-attendance`,
      {
        data: {
          projectId: project.id,
          handoffId: revisedHandoffId,
          appointmentId: revisedAppointmentId,
          arrivedAt: NEW_ATTENDANCE_AT.toISOString(),
          pendingMaterials: NEW_CHECKLIST_LABEL,
          nextStep: "DEMO_MOCK 等待客户补充资料。",
        },
      },
    );
    expect(
      otherSalesAttendance.status(),
      await otherSalesAttendance.text(),
    ).toBe(403);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    let attendanceSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    const attendanceForm = attendanceSection
      .locator("form")
      .filter({
        has: page.getByRole("button", {
          name: "保存到场进展",
        }),
      });
    await attendanceForm
      .locator('input[name="arrivedAt"]')
      .fill(toDateTimeLocalInput(NEW_ATTENDANCE_AT));
    await attendanceForm
      .locator('textarea[name="pendingMaterials"]')
      .fill(NEW_CHECKLIST_LABEL);
    await attendanceForm
      .locator('textarea[name="nextStep"]')
      .fill("DEMO_MOCK 等待客户上传补充资料。");
    const attendancePromise = page.waitForResponse(
      (attendanceResponse) =>
        attendanceResponse.request().method() === "POST" &&
        attendanceResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-attendance`,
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
    await expect(page.getByText("到场进展已记录。")).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    attendanceSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    await expect(attendanceSection).toContainText("已到场");
    await expect(attendanceSection).toContainText(
      `实际到场：${formatBeijingDateTimeLabel(
        NEW_ATTENDANCE_AT,
      ).replace("北京时间 ", "")}`,
    );
    await expect(attendanceSection).toContainText(
      NEW_CHECKLIST_LABEL,
    );
    const addChecklistItemForm = attendanceSection
      .locator("form")
      .filter({
        has: page.getByRole("button", {
          name: "添加待补项",
        }),
      });
    await addChecklistItemForm
      .locator('input[name="label"]')
      .fill(NEW_CHECKLIST_LABEL);
    const checklistAddPromise = page.waitForResponse(
      (checklistResponse) =>
        checklistResponse.request().method() === "POST" &&
        checklistResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-attendance/` +
              `${attendanceId}/checklist-items`,
          ),
    );
    await addChecklistItemForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const checklistAddResponse = await checklistAddPromise;
    expect(
      checklistAddResponse.status(),
      await checklistAddResponse.text(),
    ).toBe(201);
    const checklistItemId = (
      (await checklistAddResponse.json()) as { itemId: string }
    ).itemId;
    await expect(page.getByText("待补资料已添加。")).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    attendanceSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    await expect(attendanceSection).toContainText(NEW_CHECKLIST_LABEL);
    await expect(attendanceSection).toContainText("等待资料");
    const documentReviewPanel = getDocumentReviewPanel(
      page,
      attendanceSection,
    );
    const documentReviewSubmit = documentReviewPanel.getByRole(
      "button",
      { name: "提交资料完整性审核" },
    );
    await expect(documentReviewSubmit).toBeDisabled();
    await expect(documentReviewPanel).toContainText(
      "仍有 1 项待补资料未登记收到。",
    );
    const incompleteSubmissionResponse = await page.request.post(
      `/api/admin/sales/${revisedHandoffId}/survey-attendance/${attendanceId}/document-review`,
      {
        data: {
          projectId: project.id,
          handoffId: revisedHandoffId,
          attendanceId,
        },
      },
    );
    expect(
      incompleteSubmissionResponse.status(),
      await incompleteSubmissionResponse.text(),
    ).toBe(409);
    expect(
      (
        (await incompleteSubmissionResponse.json()) as {
          error: { code: string };
        }
      ).error.code,
    ).toBe("SURVEY_DOCUMENT_CHECKLIST_INCOMPLETE");
    const pendingChecklistBeforeReceive =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: checklistItemId },
        select: {
          status: true,
          receivedAt: true,
        },
      });
    expect(pendingChecklistBeforeReceive).toEqual({
      status: "PENDING",
      receivedAt: null,
    });
    console.log(
      `CHECKLIST_BEFORE_RECEIVE=${JSON.stringify(
        pendingChecklistBeforeReceive,
      )}`,
    );
    await attendanceSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-14-sales-attendance-and-checklist.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    const otherSalesReceive = await page.request.post(
      `/api/admin/sales/${revisedHandoffId}/survey-attendance/` +
        `${attendanceId}/checklist-items/${checklistItemId}/received`,
      {
        data: {
          projectId: project.id,
          handoffId: revisedHandoffId,
          attendanceId,
          itemId: checklistItemId,
        },
      },
    );
    expect(
      otherSalesReceive.status(),
      await otherSalesReceive.text(),
    ).toBe(403);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    let customerChecklistSection = page.locator("#survey-checklist");
    let customerChecklistItem = customerChecklistSection
      .locator("li")
      .filter({ hasText: NEW_CHECKLIST_LABEL });
    await expect(customerChecklistItem).toBeVisible();
    await expect(
      customerChecklistItem.getByText("待补", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toBeVisible();
    await customerChecklistSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-15-customer-checklist-before-upload.png",
      ),
    });

    await page.getByRole("link", { name: "上传补充资料" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${project.id}/files\\?returnTo=checklist#file-upload$`,
      ),
    );
    const uploadResponsePromise = page.waitForResponse(
      (uploadResponse) =>
        uploadResponse.request().method() === "PUT" &&
        uploadResponse.url().includes("/files/upload-intents/") &&
        uploadResponse.url().endsWith("/content"),
    );
    await page.getByLabel("选择文件").setInputFiles({
      name: pdfName,
      mimeType: "application/pdf",
      buffer: pdf,
    });
    await page.getByRole("button", { name: "上传并识别" }).click();
    const uploadResponse = await uploadResponsePromise;
    expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
    const uploadReceipt = (await uploadResponse.json()) as {
      extractionId: string;
      fileVersion: { id: string; fileId: string };
    };
    await expect(page.getByText(/上传成功/).first()).toBeVisible();
    await expect(page.getByText(pdfName).first()).toBeVisible();

    const extractionPath =
      `/api/projects/${project.id}/files/${uploadReceipt.fileVersion.fileId}` +
      `/versions/${uploadReceipt.fileVersion.id}/extractions/` +
      uploadReceipt.extractionId;
    await expect
      .poll(
        async () => {
          const extractionResponse =
            await page.request.get(extractionPath);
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
    await page.reload({ waitUntil: "networkidle" });
    const uploadedCard = page
      .locator("[data-mobile-file-card]")
      .filter({ hasText: pdfName });
    await expect(uploadedCard).toBeVisible();
    await expect(uploadedCard).toContainText("已识别");
    await uploadedCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-16-upload-recognized.png",
      ),
    });
    await page.getByRole("link", { name: "返回待补清单" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project.id}#survey-checklist$`),
    );
    customerChecklistSection = page.locator("#survey-checklist");
    customerChecklistItem = customerChecklistSection
      .locator("li")
      .filter({ hasText: NEW_CHECKLIST_LABEL });
    await expect(customerChecklistItem).toBeVisible();
    await expect(
      customerChecklistItem.getByText("待补", { exact: true }),
    ).toBeVisible();
    await customerChecklistSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-17-checklist-still-pending.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const receiveSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    const checklistItem = receiveSection
      .locator("li")
      .filter({ hasText: NEW_CHECKLIST_LABEL });
    const receivePromise = page.waitForResponse(
      (receiveResponse) =>
        receiveResponse.request().method() === "POST" &&
        receiveResponse.url().endsWith("/received"),
    );
    await checklistItem
      .getByRole("button", { name: "登记已收到" })
      .click();
    const receiveResponse = await receivePromise;
    expect(receiveResponse.status(), await receiveResponse.text()).toBe(201);
    const receivedAt = new Date(
      (
        (await receiveResponse.json()) as {
          receivedAt: string;
        }
      ).receivedAt,
    );
    await expect(page.getByText("已登记资料收到。")).toBeVisible();

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${project.id}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    customerChecklistSection = page.locator("#survey-checklist");
    customerChecklistItem = customerChecklistSection
      .locator("li")
      .filter({ hasText: NEW_CHECKLIST_LABEL });
    await expect(customerChecklistItem).toBeVisible();
    await expect(
      customerChecklistItem.getByText(
        `已收到：${formatBeijingDateTimeLabel(receivedAt)}`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toHaveCount(0);
    await customerChecklistSection.screenshot({
      path: path.join(
        screenshotRoot,
        "390-18-customer-checklist-received.png",
      ),
    });
    const projectTimeline = page.locator("[data-project-timeline]");
    const attendanceTimelineEvent = projectTimeline.locator(
      '[data-event-kind="SURVEY_ATTENDANCE"]',
    );
    await expect(attendanceTimelineEvent).toContainText(
      "销售登记到场记录",
    );
    await expect(attendanceTimelineEvent).toContainText(
      formatBeijingDateTimeLabel(NEW_ATTENDANCE_AT),
    );
    const receivedTimelineEvent = projectTimeline.locator(
      '[data-event-kind="CHECKLIST_RECEIVED"]',
    );
    await expect(receivedTimelineEvent).toContainText(
      "销售登记资料已收到",
    );
    await expect(receivedTimelineEvent).toContainText(
      NEW_CHECKLIST_LABEL,
    );
    await projectTimeline.screenshot({
      path: path.join(
        screenshotRoot,
        "390-19-timeline-attendance-and-received.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const initialReviewPanel = getDocumentReviewPanel(
      page,
      page.locator(`#sales-appointment-${revisedHandoffId}`),
    );
    const initialReviewSubmit = initialReviewPanel.getByRole("button", {
      name: "提交资料完整性审核",
    });
    await expect(initialReviewSubmit).toBeEnabled();
    const firstSubmissionPromise = page.waitForResponse(
      (submissionResponse) =>
        submissionResponse.request().method() === "POST" &&
        submissionResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await initialReviewSubmit.click();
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
    await expect(page.getByText("资料已提交完整性审核。")).toBeVisible();
    await expect(initialReviewPanel).toContainText("送审版本 v1");
    await expect(initialReviewPanel).toContainText("待审核");
    await initialReviewPanel.screenshot({
      path: path.join(
        screenshotRoot,
        "390-20-sales-submission-v1-pending.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    await page.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const firstReviewCard = page.locator("article").filter({
      has: page.getByRole("heading", { name: projectName }),
    });
    await expect(firstReviewCard).toBeVisible();
    await expect(firstReviewCard).toContainText("送审 v1");
    await expect(firstReviewCard).toContainText(NEW_CHECKLIST_LABEL);
    await firstReviewCard
      .locator('textarea[name="publicRequirement"]')
      .fill(PUBLIC_SUPPLEMENT_REQUIREMENT);
    const returnReviewPromise = page.waitForResponse(
      (reviewResponse) =>
        reviewResponse.request().method() === "POST" &&
        reviewResponse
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
    const returnedReview = (await returnReviewResponse.json()) as {
      status: string;
      decision: string;
      publicRequirement: string;
    };
    expect(returnedReview).toMatchObject({
      status: "RETURNED",
      decision: "RETURNED",
      publicRequirement: PUBLIC_SUPPLEMENT_REQUIREMENT,
    });
    await expect(page.getByText("已退回销售补充资料。")).toBeVisible();
    await firstReviewCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-21-reviewer-returned-v1.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    const returnedCustomerReview = getDocumentReviewPanel(page);
    await expect(returnedCustomerReview).toContainText("待补充");
    await expect(returnedCustomerReview).toContainText(
      PUBLIC_SUPPLEMENT_REQUIREMENT,
    );
    await expect(returnedCustomerReview).not.toContainText(
      salesOtherUsername,
    );
    await expect(returnedCustomerReview).not.toContainText("快照摘要");
    await expect(returnedCustomerReview).not.toContainText(
      revisedSelectionRun.id,
    );
    await returnedCustomerReview.screenshot({
      path: path.join(
        screenshotRoot,
        "390-22-customer-public-requirement.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const returnedSalesReview = getDocumentReviewPanel(
      page,
      page.locator(`#sales-appointment-${revisedHandoffId}`),
    );
    await expect(returnedSalesReview).toContainText("待补充");
    await expect(returnedSalesReview).toContainText(
      PUBLIC_SUPPLEMENT_REQUIREMENT,
    );
    const followUpSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    const followUpChecklistForm = followUpSection
      .locator("form")
      .filter({
        has: page.getByRole("button", { name: "添加待补项" }),
      });
    await expect(followUpChecklistForm).toBeVisible();
    await followUpChecklistForm
      .locator('input[name="label"]')
      .fill(FOLLOW_UP_CHECKLIST_LABEL);
    const followUpChecklistPromise = page.waitForResponse(
      (checklistResponse) =>
        checklistResponse.request().method() === "POST" &&
        checklistResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-attendance/` +
              `${attendanceId}/checklist-items`,
          ),
    );
    await followUpChecklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    const followUpChecklistResponse =
      await followUpChecklistPromise;
    expect(
      followUpChecklistResponse.status(),
      await followUpChecklistResponse.text(),
    ).toBe(201);
    const followUpChecklistItemId = (
      (await followUpChecklistResponse.json()) as {
        itemId: string;
      }
    ).itemId;
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      getDocumentReviewPanel(
        page,
        page.locator(`#sales-appointment-${revisedHandoffId}`),
      ),
    ).toContainText("仍有 1 项待补资料未登记收到。");

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    const followUpCustomerSection = page.locator("#survey-checklist");
    const followUpCustomerItem = followUpCustomerSection
      .locator("li")
      .filter({ hasText: FOLLOW_UP_CHECKLIST_LABEL });
    await expect(followUpCustomerItem).toBeVisible();
    await expect(
      followUpCustomerItem.getByText("待补", { exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: "上传补充资料" }).click();
    const followUpPdfName = `review-follow-up-${project.projectCode}.pdf`;
    const followUpPdf = createSyntheticPdf(FOLLOW_UP_CHECKLIST_LABEL);
    const followUpPdfSha256 = createHash("sha256")
      .update(followUpPdf)
      .digest("hex");
    const followUpUploadPromise = page.waitForResponse(
      (uploadResponse) =>
        uploadResponse.request().method() === "PUT" &&
        uploadResponse.url().includes("/files/upload-intents/") &&
        uploadResponse.url().endsWith("/content"),
    );
    await page.getByLabel("选择文件").setInputFiles({
      name: followUpPdfName,
      mimeType: "application/pdf",
      buffer: followUpPdf,
    });
    await page.getByRole("button", { name: "上传并识别" }).click();
    const followUpUploadResponse = await followUpUploadPromise;
    expect(
      followUpUploadResponse.status(),
      await followUpUploadResponse.text(),
    ).toBe(201);
    const followUpUploadReceipt =
      (await followUpUploadResponse.json()) as {
        extractionId: string;
        fileVersion: { id: string; fileId: string };
      };
    const followUpExtractionPath =
      `/api/projects/${project.id}/files/` +
      `${followUpUploadReceipt.fileVersion.fileId}/versions/` +
      `${followUpUploadReceipt.fileVersion.id}/extractions/` +
      followUpUploadReceipt.extractionId;
    await expect
      .poll(
        async () => {
          const extractionResponse =
            await page.request.get(followUpExtractionPath);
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
    await page.getByRole("link", { name: "返回待补清单" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${project.id}#survey-checklist$`),
    );
    await expect(
      page
        .locator("#survey-checklist li")
        .filter({ hasText: FOLLOW_UP_CHECKLIST_LABEL })
        .getByText("待补", { exact: true }),
    ).toBeVisible();
    await page.locator("#survey-checklist").screenshot({
      path: path.join(
        screenshotRoot,
        "390-23-customer-follow-up-uploaded.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const followUpReceiveSection = page.locator(
      `#sales-appointment-${revisedHandoffId}`,
    );
    const followUpReceiveItem = followUpReceiveSection
      .locator("li")
      .filter({ hasText: FOLLOW_UP_CHECKLIST_LABEL });
    const followUpReceivePromise = page.waitForResponse(
      (receiveResponse) =>
        receiveResponse.request().method() === "POST" &&
        receiveResponse
          .url()
          .endsWith(
            `/checklist-items/${followUpChecklistItemId}/received`,
          ),
    );
    await followUpReceiveItem
      .getByRole("button", { name: "登记已收到" })
      .click();
    const followUpReceiveResponse = await followUpReceivePromise;
    expect(
      followUpReceiveResponse.status(),
      await followUpReceiveResponse.text(),
    ).toBe(201);
    await page.reload({ waitUntil: "networkidle" });
    const secondReviewPanel = getDocumentReviewPanel(
      page,
      page.locator(`#sales-appointment-${revisedHandoffId}`),
    );
    const secondReviewSubmit = secondReviewPanel.getByRole("button", {
      name: "提交资料完整性审核",
    });
    await expect(secondReviewSubmit).toBeEnabled();
    const secondSubmissionPromise = page.waitForResponse(
      (submissionResponse) =>
        submissionResponse.request().method() === "POST" &&
        submissionResponse
          .url()
          .endsWith(
            `/api/admin/sales/${revisedHandoffId}/survey-attendance/` +
              `${attendanceId}/document-review`,
          ),
    );
    await secondReviewSubmit.click();
    const secondSubmissionResponse = await secondSubmissionPromise;
    expect(
      secondSubmissionResponse.status(),
      await secondSubmissionResponse.text(),
    ).toBe(201);
    const secondSubmission =
      (await secondSubmissionResponse.json()) as {
        submissionId: string;
        version: number;
        status: string;
      };
    expect(secondSubmission).toMatchObject({
      version: 2,
      status: "PENDING_REVIEW",
    });
    await expect(secondReviewPanel).toContainText("送审版本 v2");
    await secondReviewPanel.screenshot({
      path: path.join(
        screenshotRoot,
        "390-24-sales-submission-v2-pending.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    await page.goto("/admin/survey-document-reviews", {
      waitUntil: "networkidle",
    });
    const secondReviewCard = page.locator("article").filter({
      has: page.getByRole("heading", { name: projectName }),
    });
    await expect(secondReviewCard).toContainText("送审 v2");
    await expect(secondReviewCard).toContainText(
      FOLLOW_UP_CHECKLIST_LABEL,
    );
    const completeReviewPromise = page.waitForResponse(
      (reviewResponse) =>
        reviewResponse.request().method() === "POST" &&
        reviewResponse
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
    await expect(page.getByText("已确认资料齐全。")).toBeVisible();
    await secondReviewCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-25-reviewer-confirmed-v2.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/projects/${project.id}#survey-checklist`, {
      waitUntil: "networkidle",
    });
    const completeCustomerReview = getDocumentReviewPanel(page);
    await expect(completeCustomerReview).toContainText("资料齐全");
    await expect(completeCustomerReview).not.toContainText(
      PUBLIC_SUPPLEMENT_REQUIREMENT,
    );
    const completeCustomerChecklist =
      page.locator("#survey-checklist");
    await expect(
      completeCustomerChecklist.getByText(NEW_CHECKLIST_LABEL),
    ).toBeVisible();
    await expect(
      completeCustomerChecklist.getByText(
        FOLLOW_UP_CHECKLIST_LABEL,
      ),
    ).toBeVisible();
    await expect(
      completeCustomerChecklist.getByText(/已收到：/),
    ).toHaveCount(2);
    await completeCustomerReview.screenshot({
      path: path.join(
        screenshotRoot,
        "390-26-customer-documents-complete.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const completeSalesReview = getDocumentReviewPanel(
      page,
      page.locator(`#sales-appointment-${revisedHandoffId}`),
    );
    await expect(completeSalesReview).toContainText("资料齐全");
    await expect(completeSalesReview).toContainText("送审版本 v2");
    await completeSalesReview
      .getByText("历史送审（2）", { exact: true })
      .click();
    await expect(completeSalesReview).toContainText("v1");
    await expect(completeSalesReview).toContainText("待补充");
    await expect(completeSalesReview).toContainText(
      PUBLIC_SUPPLEMENT_REQUIREMENT,
    );
    await completeSalesReview.screenshot({
      path: path.join(
        screenshotRoot,
        "390-27-sales-complete-with-v1-history.png",
      ),
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const responseHistory = page
      .getByRole("heading", {
        name: "已回应的当前及历史报价",
      })
      .locator("xpath=ancestor::section[1]");
    const oldResponseCard = responseHistory
      .locator("li")
      .filter({
        has: page.locator(
          `a[href*="quoteResponseId=${oldResponseId}"]`,
        ),
      });
    await expect(oldResponseCard).toBeVisible();
    await expect(oldResponseCard).toContainText("历史回应");
    await oldResponseCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-07-old-response-history.png",
      ),
    });
    const revisedResponseCard = responseHistory
      .locator("li")
      .filter({
        has: page.locator(
          `a[href*="quoteResponseId=${revisedResponseId}"]`,
        ),
      });
    await expect(revisedResponseCard).toContainText("当前上下文");
    await expect(revisedResponseCard).toContainText("已处理");
    await revisedResponseCard.screenshot({
      path: path.join(
        screenshotRoot,
        "390-08-revised-response-current.png",
      ),
    });

    await signOut(page.request);
    await signIn(
      page.request,
      salesOtherUsername,
      salesOtherPassword,
    );
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
      ),
    ).toHaveCount(0);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${project.id}#published-quote`, {
      waitUntil: "networkidle",
    });
    await expect(page.getByText("已处理：需要调整")).toBeVisible();
    await expect(
      page.getByText("DEMO_MOCK 客户确认愿意继续推进新版报价。"),
    ).toHaveCount(0);
    await page.locator("#published-quote").screenshot({
      path: path.join(
        screenshotRoot,
        "390-09-customer-response-handled.png",
      ),
    });
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByText("已处理：需要调整")).toBeVisible();

    const revisedPublication =
      await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
        where: { id: revisedQuote.publicationId },
        select: {
          handoffId: true,
          requirementId: true,
          selectionRunId: true,
          versionId: true,
        },
      });
    expect(revisedPublication).toEqual({
      handoffId: revisedHandoffId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      versionId: revisedQuote.versionId,
    });
    expect(oldPublication).toEqual({
      handoffId: firstHandoffId,
      requirementId: oldResponseRow.requirementId,
      selectionRunId: firstSelectionRunId,
      versionId: oldQuote.versionId,
    });

    const oldAppointmentRecord =
      await ownerPrisma.surveyAppointment.findUniqueOrThrow({
        where: { id: oldAppointmentId },
        select: {
          handoffId: true,
          salesUserId: true,
          proposedAt: true,
          response: {
            select: { action: true, note: true },
          },
        },
      });
    expect(oldAppointmentRecord).toMatchObject({
      handoffId: firstHandoffId,
      salesUserId: salesUser.id,
      proposedAt: OLD_APPOINTMENT_AT,
      response: {
        action: "CONFIRM",
        note: null,
      },
    });
    const rescheduleRequestedAppointment =
      await ownerPrisma.surveyAppointment.findUniqueOrThrow({
        where: { id: firstNewAppointmentId },
        select: {
          handoffId: true,
          salesUserId: true,
          proposedAt: true,
          response: {
            select: { action: true, note: true },
          },
        },
      });
    expect(rescheduleRequestedAppointment).toMatchObject({
      handoffId: revisedHandoffId,
      salesUserId: salesUser.id,
      proposedAt: proposedNewAppointmentAt,
      response: {
        action: "RESCHEDULE_REQUEST",
        note: "DEMO_MOCK 客户希望改到下周。",
      },
    });
    const confirmedAppointment =
      await ownerPrisma.surveyAppointment.findUniqueOrThrow({
        where: { id: revisedAppointmentId },
        select: {
          handoffId: true,
          salesUserId: true,
          proposedAt: true,
          response: {
            select: { action: true, note: true },
          },
        },
      });
    expect(confirmedAppointment).toMatchObject({
      handoffId: revisedHandoffId,
      salesUserId: salesUser.id,
      proposedAt: finalProposedAt,
      response: {
        action: "CONFIRM",
        note: null,
      },
    });
    expect(
      await ownerPrisma.surveyAppointment.count({
        where: { handoffId: revisedHandoffId },
      }),
    ).toBe(2);
    expect(
      await ownerPrisma.surveyAppointment.count({
        where: { handoffId: firstHandoffId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: attendanceId },
        select: {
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
      handoffId: revisedHandoffId,
      appointmentId: revisedAppointmentId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      arrivedAt: NEW_ATTENDANCE_AT,
      pendingMaterials: NEW_CHECKLIST_LABEL,
      nextStep: "DEMO_MOCK 等待客户上传补充资料。",
    });
    const receivedChecklistRecord =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: checklistItemId },
        select: {
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      });
    expect(receivedChecklistRecord).toMatchObject({
      handoffId: revisedHandoffId,
      attendanceId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      label: NEW_CHECKLIST_LABEL,
      status: "RECEIVED",
      receivedAt,
    });
    console.log(
      `CHECKLIST_AFTER_RECEIVE=${JSON.stringify(
        receivedChecklistRecord,
      )}`,
    );
    const oldAttendance =
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: oldAttendanceId },
        select: {
          handoffId: true,
          appointmentId: true,
          arrivedAt: true,
        },
      });
    expect(oldAttendance).toMatchObject({
      handoffId: firstHandoffId,
      appointmentId: oldAppointmentId,
      arrivedAt: OLD_ATTENDANCE_AT,
    });
    expect(
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: oldChecklistItemId },
        select: {
          handoffId: true,
          attendanceId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      }),
    ).toMatchObject({
      handoffId: firstHandoffId,
      attendanceId: oldAttendanceId,
      label: OLD_CHECKLIST_LABEL,
      status: "PENDING",
      receivedAt: null,
    });
    const uploadedFileVersion =
      await ownerPrisma.fileVersion.findUniqueOrThrow({
        where: { id: uploadReceipt.fileVersion.id },
        select: {
          recognitionStatus: true,
          fileId: true,
          extractions: {
            select: { id: true, status: true },
          },
        },
      });
    expect(uploadedFileVersion).toMatchObject({
      fileId: uploadReceipt.fileVersion.fileId,
      recognitionStatus: "COMPLETED",
      extractions: [
        {
          id: uploadReceipt.extractionId,
          status: "COMPLETED",
        },
      ],
    });
    expect(pdfSha256).toMatch(/^[a-f0-9]{64}$/);
    const followUpChecklistRecord =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: followUpChecklistItemId },
        select: {
          handoffId: true,
          attendanceId: true,
          requirementId: true,
          selectionRunId: true,
          label: true,
          status: true,
          receivedAt: true,
        },
      });
    expect(followUpChecklistRecord).toMatchObject({
      handoffId: revisedHandoffId,
      attendanceId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      label: FOLLOW_UP_CHECKLIST_LABEL,
      status: "RECEIVED",
    });
    expect(followUpChecklistRecord.receivedAt).toBeInstanceOf(Date);
    const followUpFileVersion =
      await ownerPrisma.fileVersion.findUniqueOrThrow({
        where: { id: followUpUploadReceipt.fileVersion.id },
        select: {
          recognitionStatus: true,
          fileId: true,
          extractions: {
            select: { id: true, status: true },
          },
        },
      });
    expect(followUpFileVersion).toMatchObject({
      fileId: followUpUploadReceipt.fileVersion.fileId,
      recognitionStatus: "COMPLETED",
      extractions: [
        {
          id: followUpUploadReceipt.extractionId,
          status: "COMPLETED",
        },
      ],
    });
    expect(followUpPdfSha256).toMatch(/^[a-f0-9]{64}$/);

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
          snapshotDigest: true,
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
      projectId: project.id,
      handoffId: revisedHandoffId,
      attendanceId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      version: 1,
      status: "RETURNED",
      review: {
        decision: "RETURNED",
        publicRequirement: PUBLIC_SUPPLEMENT_REQUIREMENT,
        reviewerUserId: salesOtherUser.id,
      },
    });
    expect(documentSubmissions[1]).toMatchObject({
      id: secondSubmission.submissionId,
      projectId: project.id,
      handoffId: revisedHandoffId,
      attendanceId,
      requirementId: revisedRequirement.id,
      selectionRunId: revisedSelectionRun.id,
      version: 2,
      status: "COMPLETE",
      review: {
        decision: "CONFIRMED",
        publicRequirement: null,
        reviewerUserId: salesOtherUser.id,
      },
    });
    for (const submission of documentSubmissions) {
      expect(submission.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
      const snapshotItems = submission.checklistSnapshot as Array<{
        itemId: string;
        label: string;
        status: string;
      }>;
      expect(snapshotItems.every((item) => item.status === "RECEIVED"))
        .toBe(true);
    }
    const firstDocumentSubmission = documentSubmissions[0];
    const secondDocumentSubmission = documentSubmissions[1];
    if (!firstDocumentSubmission || !secondDocumentSubmission) {
      throw new Error("Expected two document review submissions.");
    }
    const firstSnapshot =
      firstDocumentSubmission.checklistSnapshot as Array<{
        itemId: string;
        label: string;
      }>;
    const secondSnapshot =
      secondDocumentSubmission.checklistSnapshot as Array<{
        itemId: string;
        label: string;
      }>;
    expect(firstSnapshot.map((item) => item.itemId)).toEqual([
      checklistItemId,
    ]);
    expect(secondSnapshot.map((item) => item.itemId)).toEqual([
      checklistItemId,
      followUpChecklistItemId,
    ]);
    expect(firstSnapshot.map((item) => item.label)).toEqual([
      NEW_CHECKLIST_LABEL,
    ]);
    expect(secondSnapshot.map((item) => item.label)).toEqual([
      NEW_CHECKLIST_LABEL,
      FOLLOW_UP_CHECKLIST_LABEL,
    ]);
    expect(
      await ownerPrisma.surveyDocumentSubmission.count({
        where: { handoffId: firstHandoffId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.surveyDocumentSubmission.count({
        where: {
          attendanceId,
          status: "PENDING_REVIEW",
        },
      }),
    ).toBe(0);
    const finalRequirement =
      await ownerPrisma.buildingRequirement.findUniqueOrThrow({
        where: { id: revisedRequirement.id },
        select: {
          professionalReviewRequired: true,
          version: true,
        },
      });
    expect(finalRequirement).toEqual({
      professionalReviewRequired: true,
      version: revisedRequirement.version,
    });
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: revisedQuote.versionId },
        select: { status: true },
      }),
    ).toEqual({ status: "INTERNAL_REVIEW_APPROVED" });

    console.log(`QUOTE_RESPONSE_PROJECT_ID=${project.id}`);
    console.log(`QUOTE_RESPONSE_PROJECT_CODE=${project.projectCode}`);
    console.log(`OLD_PUBLICATION_ID=${oldQuote.publicationId}`);
    console.log(`NEW_PUBLICATION_ID=${revisedQuote.publicationId}`);
    console.log(`OLD_RESPONSE_ID=${oldResponseId}`);
    console.log(`NEW_RESPONSE_ID=${revisedResponseId}`);
    console.log(`NEW_HANDOFF_ID=${revisedHandoffId}`);
    console.log(`OLD_APPOINTMENT_ID=${oldAppointmentId}`);
    console.log(`RESCHEDULE_REQUEST_ID=${firstNewAppointmentId}`);
    console.log(`REVISED_APPOINTMENT_ID=${revisedAppointmentId}`);
    console.log(`ATTENDANCE_ID=${attendanceId}`);
    console.log(`CHECKLIST_ITEM_ID=${checklistItemId}`);
    console.log(`FILE_VERSION_ID=${uploadReceipt.fileVersion.id}`);
    console.log(`EXTRACTION_ID=${uploadReceipt.extractionId}`);
    console.log(`PDF_SHA256=${pdfSha256}`);
    console.log(
      `FOLLOW_UP_CHECKLIST_ITEM_ID=${followUpChecklistItemId}`,
    );
    console.log(
      `FOLLOW_UP_FILE_VERSION_ID=${followUpUploadReceipt.fileVersion.id}`,
    );
    console.log(
      `FOLLOW_UP_EXTRACTION_ID=${followUpUploadReceipt.extractionId}`,
    );
    console.log(`FOLLOW_UP_PDF_SHA256=${followUpPdfSha256}`);
    console.log(
      `DOCUMENT_REVIEW_V1_ID=${firstSubmission.submissionId}`,
    );
    console.log(
      `DOCUMENT_REVIEW_V2_ID=${secondSubmission.submissionId}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
  }
});
