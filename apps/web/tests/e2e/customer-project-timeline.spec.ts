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
import { formatBusinessDateTimeLabel } from "../../src/modules/time/business-time";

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

async function timelineRows(page: Page): Promise<
  Array<{ eventAt: string; kind: string }>
> {
  return page
    .locator("[data-project-timeline-event]")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        eventAt: node.getAttribute("data-event-at") ?? "",
        kind: node.getAttribute("data-event-kind") ?? "",
      })),
    );
}

async function createSyntheticUser(
  ownerPrisma: PrismaClient,
  input: {
    name: string;
    password: string;
    userName: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.userName}@dev.invalid`,
      emailVerified: true,
      username: input.userName,
      displayUsername: input.userName,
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

async function createCustomerUser(
  ownerPrisma: PrismaClient,
  input: {
    password: string;
    projectId: string;
    userName: string;
  },
): Promise<string> {
  const userId = await createSyntheticUser(ownerPrisma, {
    name: "DEMO_MOCK 时间线隔离客户",
    password: input.password,
    userName: input.userName,
  });
  const customerRole = await ownerPrisma.role.findUniqueOrThrow({
    where: { code: "CUSTOMER" },
    select: { id: true },
  });
  await ownerPrisma.userRole.create({
    data: {
      userId,
      roleId: customerRole.id,
      scope: "PROJECT",
      projectId: input.projectId,
    },
  });
  return userId;
}

test("customer project timeline follows business events and degrades safely", async ({
  page,
}) => {
  test.setTimeout(600_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-project-timeline",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const quoteReadFunction = "app_get_customer_quote_publication_v1";
  const offlineQuoteReadFunction =
    "app_get_customer_quote_publication_v1_e2e_offline";
  let quoteFunctionRenamed = false;

  const salesUser = await ownerPrisma.user.findFirstOrThrow({
    where: { username: salesUsername.toLowerCase() },
    select: { id: true },
  });
  try {
    const suffix = Date.now().toString(36).toUpperCase();
    const reviewerUsername = `timeline_reviewer_${suffix.toLowerCase()}`;
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 时间线报价审核员",
      password: customerPassword,
      userName: reviewerUsername,
    });
    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: `DEMO_MOCK 项目进展时间线 ${suffix}`,
        address: "中国广东省广州市越秀区 DEMO_MOCK 时间线地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;

    await page.goto(`/projects/${projectId}`);
    const timeline = page.locator("[data-project-timeline]");
    await expect(timeline).toBeVisible();
    await expect(
      timeline.locator('[data-project-timeline-empty="NO_EVENTS"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-customer-next-action="customer-start-requirement"]'),
    ).toBeVisible();
    await timeline.screenshot({
      path: path.join(screenshotRoot, "01-timeline-empty.png"),
    });

    const conversationResponse = await page.request.post(
      `/api/projects/${projectId}/advisor/conversations`,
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
    const messageResponse = await page.request.post(
      `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
      {
        data: {
          content:
            "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
        },
      },
    );
    expect(
      messageResponse.status(),
      await messageResponse.text(),
    ).toBe(201);
    const requirement = (
      (await messageResponse.json()) as {
        requirement: { version: number; missingFields: string[] };
      }
    ).requirement;
    expect(requirement.missingFields).toHaveLength(0);

    const confirmResponse = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirement.version } },
    );
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
    const requirementVersion = (
      (await confirmResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const selectionResponse = await page.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion } },
    );
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);

    const handoffResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 项目进展时间线验收。",
          budgetConcern: "DEMO_MOCK 预算沟通事项。",
        },
      },
    );
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification = await ownerPrisma.userRole.findFirst({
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
    const assignmentResponse = await page.request.post(
      "/api/admin/sales/assignments",
      { data: { projectId, handoffId, salesUserId: salesUser.id } },
    );
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);
    const reviewerAssignmentResponse = await page.request.post(
      `/api/admin/projects/${projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: reviewerUserId,
        },
      },
    );
    expect(
      reviewerAssignmentResponse.status(),
      await reviewerAssignmentResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const draftResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote`,
      {
        data: {
          projectId,
          handoffId,
          scope: "DEMO_MOCK 项目进展时间线公开报价范围。",
          lines: [
            {
              category: "EQUIPMENT",
              description: "DEMO_MOCK 电梯设备",
              amountYuan: "420000.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 安装工程",
              amountYuan: "60000.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 土建井道",
              amountYuan: "30000.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 税费",
              amountYuan: "10000.00",
            },
          ],
        },
      },
    );
    expect(draftResponse.status(), await draftResponse.text()).toBe(201);
    const draftVersionId = (
      (await draftResponse.json()) as { versionId: string }
    ).versionId;
    const submitResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote/submit`,
      { data: { projectId, handoffId, draftVersionId } },
    );
    expect(submitResponse.status(), await submitResponse.text()).toBe(200);

    await signOut(page.request);
    await signIn(page.request, reviewerUsername, customerPassword);
    const reviewResponse = await page.request.post(
      `/api/admin/quote-reviews/${draftVersionId}`,
      {
        data: {
          projectId,
          versionId: draftVersionId,
          decision: "APPROVED",
        },
      },
    );
    expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const publishResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote/publish`,
      {
        data: {
          projectId,
          handoffId,
          versionId: draftVersionId,
          validUntil: new Date(
            Date.now() + 14 * 24 * 60 * 60 * 1000,
          ).toISOString(),
        },
      },
    );
    expect(publishResponse.status(), await publishResponse.text()).toBe(200);

    const proposedAt = new Date(
      Date.now() + 3 * 24 * 60 * 60 * 1000,
    );
    const appointmentResponse = await page.request.post(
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
      appointmentResponse.status(),
      await appointmentResponse.text(),
    ).toBe(201);
    const appointmentId = (
      (await appointmentResponse.json()) as {
        appointmentId: string;
      }
    ).appointmentId;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    const publication = await ownerPrisma.quotationDraftPublication.findUniqueOrThrow({
      where: { versionId: draftVersionId },
      select: { id: true, publishedAt: true },
    });
    const quoteResponse = await page.request.post(
      `/api/projects/${projectId}/quote-responses`,
      {
        data: {
          projectId,
          publicationId: publication.id,
          responseType: "INTERESTED",
        },
      },
    );
    expect(quoteResponse.status(), await quoteResponse.text()).toBe(201);
    const appointmentConfirmResponse = await page.request.post(
      `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
      {
        data: {
          projectId,
          appointmentId,
          action: "CONFIRM",
        },
      },
    );
    expect(
      appointmentConfirmResponse.status(),
      await appointmentConfirmResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const attendanceArrivedAt = new Date(Date.now() - 10 * 60 * 1000);
    const attendanceResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance`,
      {
        data: {
          projectId,
          handoffId,
          appointmentId,
          arrivedAt: attendanceArrivedAt.toISOString(),
          pendingMaterials: "DEMO_MOCK 结构图、电梯布置图",
          nextStep: "DEMO_MOCK 等待客户补件后继续跟进。",
        },
      },
    );
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendanceId = (
      (await attendanceResponse.json()) as { attendanceId: string }
    ).attendanceId;

    const receivedItemResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          label: "DEMO_MOCK 结构图",
        },
      },
    );
    expect(
      receivedItemResponse.status(),
      await receivedItemResponse.text(),
    ).toBe(201);
    const receivedItemId = (
      (await receivedItemResponse.json()) as { itemId: string }
    ).itemId;
    const pendingItemResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          label: "DEMO_MOCK 电梯布置图",
        },
      },
    );
    expect(
      pendingItemResponse.status(),
      await pendingItemResponse.text(),
    ).toBe(201);
    const receiveResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items/${receivedItemId}/received`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          itemId: receivedItemId,
        },
      },
    );
    expect(receiveResponse.status(), await receiveResponse.text()).toBe(201);

    const appointment = await ownerPrisma.surveyAppointment.findUniqueOrThrow({
      where: { id: appointmentId },
      select: { createdAt: true, proposedAt: true },
    });
    const appointmentReply =
      await ownerPrisma.surveyAppointmentResponse.findUniqueOrThrow({
        where: { appointmentId },
        select: { createdAt: true },
      });
    const quoteReply =
      await ownerPrisma.quotationDraftPublicationResponse.findFirstOrThrow({
        where: { publicationId: publication.id },
        select: { createdAt: true },
      });
    const attendanceRecord =
      await ownerPrisma.surveyAttendanceRecord.findUniqueOrThrow({
        where: { id: attendanceId },
        select: { arrivedAt: true },
      });
    const receivedChecklist =
      await ownerPrisma.surveyAttendanceChecklistItem.findUniqueOrThrow({
        where: { id: receivedItemId },
        select: { receivedAt: true },
      });
    if (!receivedChecklist.receivedAt) {
      throw new Error("RECEIVED_CHECKLIST_TIME_MISSING");
    }

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    const expectedRows = [
      {
        eventAt: receivedChecklist.receivedAt.toISOString(),
        kind: "CHECKLIST_RECEIVED",
      },
      {
        eventAt: quoteReply.createdAt.toISOString(),
        kind: "QUOTE_RESPONDED",
      },
      {
        eventAt: publication.publishedAt.toISOString(),
        kind: "QUOTE_PUBLISHED",
      },
      {
        eventAt: appointmentReply.createdAt.toISOString(),
        kind: "APPOINTMENT_RESPONDED",
      },
      {
        eventAt: appointment.createdAt.toISOString(),
        kind: "APPOINTMENT_PROPOSED",
      },
      {
        eventAt: attendanceRecord.arrivedAt.toISOString(),
        kind: "SURVEY_ATTENDANCE",
      },
    ].sort(
      (left, right) =>
        new Date(right.eventAt).getTime() -
        new Date(left.eventAt).getTime(),
    );
    const quotePublishedLabel = formatBusinessDateTimeLabel(
      publication.publishedAt,
    );
    const quoteResponseLabel = formatBusinessDateTimeLabel(
      quoteReply.createdAt,
    );
    const appointmentCreatedLabel = formatBusinessDateTimeLabel(
      appointment.createdAt,
    );
    const appointmentScheduleLabel = formatBusinessDateTimeLabel(
      appointment.proposedAt,
    );
    const appointmentResponseLabel = formatBusinessDateTimeLabel(
      appointmentReply.createdAt,
    );
    const attendanceLabel = formatBusinessDateTimeLabel(
      attendanceRecord.arrivedAt,
    );
    const checklistLabel = formatBusinessDateTimeLabel(
      receivedChecklist.receivedAt,
    );

    await expect(page.locator("[data-project-timeline-event]")).toHaveCount(6);
    expect(await timelineRows(page)).toEqual(expectedRows);
    await expect(page.locator("[data-project-timeline]")).toContainText(
      "时间均为北京时间",
    );
    await expect(
      page.locator('[data-event-kind="QUOTE_PUBLISHED"]'),
    ).toContainText(quotePublishedLabel);
    await expect(
      page.locator('[data-event-kind="QUOTE_RESPONDED"]'),
    ).toContainText(quoteResponseLabel);
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_PROPOSED"]'),
    ).toContainText(appointmentCreatedLabel);
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_PROPOSED"]'),
    ).toContainText(appointmentScheduleLabel);
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_RESPONDED"]'),
    ).toContainText(appointmentResponseLabel);
    await expect(
      page.locator('[data-event-kind="SURVEY_ATTENDANCE"]'),
    ).toContainText(attendanceLabel);
    await expect(
      page.locator('[data-event-kind="CHECKLIST_RECEIVED"]'),
    ).toContainText(checklistLabel);
    await expect(page.locator("#published-quote")).toContainText(
      `发布时间：${quotePublishedLabel}`,
    );
    await expect(page.locator("#published-quote")).toContainText(
      `回应记录于：${quoteResponseLabel}`,
    );
    await expect(page.locator("#survey-appointment")).toContainText(
      `提出时间：${appointmentCreatedLabel}`,
    );
    await expect(page.locator("#survey-appointment")).toContainText(
      `预约安排：${appointmentScheduleLabel}`,
    );
    await expect(page.locator("#survey-appointment")).toContainText(
      `客户回应：${appointmentResponseLabel}`,
    );
    await expect(page.locator("#survey-attendance")).toContainText(
      `实际到场：${attendanceLabel}`,
    );
    await expect(page.locator("#survey-checklist")).toContainText(
      `已收到：${checklistLabel}`,
    );
    await expect(
      page.locator(
        '[data-event-kind="APPOINTMENT_PROPOSED"]',
      ),
    ).toHaveAttribute("data-event-at", appointment.createdAt.toISOString());
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_PROPOSED"]'),
    ).not.toHaveAttribute("data-event-at", appointment.proposedAt.toISOString());
    await expect(
      page.locator('[data-event-kind="QUOTE_PUBLISHED"] a'),
    ).toHaveAttribute("href", "#published-quote");
    await expect(
      page.locator('[data-event-kind="SURVEY_ATTENDANCE"] a'),
    ).toHaveAttribute("href", "#survey-attendance");
    await expect(
      page.locator('[data-event-kind="CHECKLIST_RECEIVED"] a'),
    ).toHaveAttribute("href", "#survey-checklist");
    await expect(
      page.locator('[data-customer-next-action="customer-review-checklist"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-customer-next-action] a'),
    ).toHaveAttribute("href", "#survey-checklist");
    await expect(page.getByText("已记录：有意向")).toBeVisible();
    await expect(
      page.locator("[data-checklist-upload-link]"),
    ).toBeVisible();
    await page.locator("[data-project-timeline]").screenshot({
      path: path.join(screenshotRoot, "02-timeline-events.png"),
    });
    await page.screenshot({
      path: path.join(screenshotRoot, "02-project-page-with-timeline.png"),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${quoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${offlineQuoteReadFunction}`,
    );
    quoteFunctionRenamed = true;
    await page.goto(`/projects/${projectId}`);
    await expect(
      page.locator("[data-project-timeline-unavailable]"),
    ).toContainText("部分进展暂不可用");
    await expect(page.getByText("报价暂不可用")).toBeVisible();
    await expect(page.locator("[data-project-timeline-event]")).toHaveCount(4);
    const partialRows = await timelineRows(page);
    expect(partialRows.map((row) => row.kind)).toEqual(
      expectedRows
        .filter((row) => !row.kind.startsWith("QUOTE_"))
        .map((row) => row.kind),
    );
    await page.locator("[data-project-timeline]").screenshot({
      path: path.join(screenshotRoot, "03-timeline-partial-unavailable.png"),
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineQuoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${quoteReadFunction}`,
    );
    quoteFunctionRenamed = false;
    await page.goto(`/projects/${projectId}`);
    await expect(page.locator("[data-project-timeline-event]")).toHaveCount(6);
    await expect(
      page.locator("[data-project-timeline-unavailable]"),
    ).toHaveCount(0);

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const secondaryCustomerResponse = await page.request.post(
      "/api/admin/customers",
      {
        data: {
          organizationName: `DEMO_MOCK 时间线隔离客户 ${suffix}`,
          contactName: "DEMO_MOCK 隔离联系人",
          contactPhone: "",
        },
      },
    );
    expect(
      secondaryCustomerResponse.status(),
      await secondaryCustomerResponse.text(),
    ).toBe(201);
    const secondaryCustomerId = (
      (await secondaryCustomerResponse.json()) as {
        customer: { id: string };
      }
    ).customer.id;
    const secondaryProjectResponse = await page.request.post(
      "/api/admin/projects",
      {
        data: {
          customerId: secondaryCustomerId,
          name: `DEMO_MOCK 时间线隔离项目 ${suffix}`,
          address: "DEMO_MOCK 隔离项目地址",
          projectType: "OLD_BUILDING_ELEVATOR",
        },
      },
    );
    expect(
      secondaryProjectResponse.status(),
      await secondaryProjectResponse.text(),
    ).toBe(201);
    const secondaryProjectId = (
      (await secondaryProjectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;
    const secondaryUsername = `timeline_secondary_${suffix.toLowerCase()}`;
    await createCustomerUser(ownerPrisma, {
      password: customerPassword,
      projectId: secondaryProjectId,
      userName: secondaryUsername,
    });
    console.log(`PRIMARY_CUSTOMER_USERNAME=${customerUsername}`);
    console.log(`SECONDARY_CUSTOMER_USERNAME=${secondaryUsername}`);
    console.log(`REVIEWER_USERNAME=${reviewerUsername}`);

    await signOut(page.request);
    await signIn(page.request, secondaryUsername, customerPassword);
    await page.goto(`/projects/${secondaryProjectId}`);
    await expect(
      page.locator('[data-project-timeline-empty="NO_EVENTS"]'),
    ).toBeVisible();
    await page.goto(`/projects/${projectId}`);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await expect(page.locator("[data-project-timeline-event]")).toHaveCount(0);
    await expect(
      page.getByText("DEMO_MOCK 项目进展时间线", { exact: false }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "04-cross-customer-denied.png"),
      fullPage: true,
    });
  } finally {
    if (quoteFunctionRenamed) {
      await ownerPrisma.$executeRawUnsafe(
        `ALTER FUNCTION sales_command.${offlineQuoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${quoteReadFunction}`,
      );
    }
    await ownerPrisma.$disconnect();
  }
});
