import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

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

test("revised quote response stays bound and can be handled", async ({
  page,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(30_000);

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

    await page.getByLabel("有意向").check();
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
    await expect(page.getByText("已记录：有意向")).toBeVisible();
    await publishedQuote.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-customer-response-recorded.png",
      ),
    });
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByText("已记录：有意向")).toBeVisible();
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
      responseType: "INTERESTED",
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const revisionTodo = page.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"]` +
        `[data-sales-workbench-todo-handoff="${revisedHandoffId}"]`,
    );
    await expect(revisionTodo).toBeVisible();
    await expect(revisionTodo).toContainText(projectName);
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
      "客户原回应：有意向",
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
    await expect(page.getByText("已处理：有意向")).toBeVisible();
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
    await expect(page.getByText("已处理：有意向")).toBeVisible();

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

    console.log(`QUOTE_RESPONSE_PROJECT_ID=${project.id}`);
    console.log(`QUOTE_RESPONSE_PROJECT_CODE=${project.projectCode}`);
    console.log(`OLD_PUBLICATION_ID=${oldQuote.publicationId}`);
    console.log(`NEW_PUBLICATION_ID=${revisedQuote.publicationId}`);
    console.log(`OLD_RESPONSE_ID=${oldResponseId}`);
    console.log(`NEW_RESPONSE_ID=${revisedResponseId}`);
    console.log(`NEW_HANDOFF_ID=${revisedHandoffId}`);
  } finally {
    await ownerPrisma.$disconnect();
  }
});
