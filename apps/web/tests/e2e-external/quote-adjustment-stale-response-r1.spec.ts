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
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

function isoAfterDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

async function publishInitialQuote(input: {
  salesRequest: APIRequestContext;
  reviewerRequest: APIRequestContext;
  projectId: string;
  handoffId: string;
  scope: string;
}): Promise<{
  draftId: string;
  versionId: string;
  publicationId: string;
}> {
  const draftResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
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
            description: "DEMO_MOCK 换版前井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 换版前税费",
            amountYuan: "10000.00",
          },
        ],
      },
    },
  );
  expect(draftResponse.status(), await draftResponse.text()).toBe(201);
  const draft = (await draftResponse.json()) as {
    draftId: string;
    versionId: string;
  };

  const submitResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId: draft.versionId,
      },
    },
  );
  expect(submitResponse.status(), await submitResponse.text()).toBe(200);

  const reviewResponse = await input.reviewerRequest.post(
    `/api/admin/quote-reviews/${draft.versionId}`,
    {
      data: {
        projectId: input.projectId,
        versionId: draft.versionId,
        decision: "APPROVED",
      },
    },
  );
  expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);

  const publishResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId: draft.versionId,
        validUntil: isoAfterDays(14),
      },
    },
  );
  expect(publishResponse.status(), await publishResponse.text()).toBe(200);
  const publication = (await publishResponse.json()) as {
    publicationId: string;
  };

  return {
    draftId: draft.draftId,
    versionId: draft.versionId,
    publicationId: publication.publicationId,
  };
}

async function createPublishedRevision(input: {
  salesRequest: APIRequestContext;
  reviewerRequest: APIRequestContext;
  projectId: string;
  handoffId: string;
  sourceResponseId: string;
  sourcePublicationId: string;
  scope: string;
}): Promise<{
  revisionId: string;
  versionId: string;
  publicationId: string;
  version: number;
}> {
  const revisionResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/revisions`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        quoteResponseId: input.sourceResponseId,
        quotePublicationId: input.sourcePublicationId,
      },
    },
  );
  expect(revisionResponse.status(), await revisionResponse.text()).toBe(201);
  const revision = (await revisionResponse.json()) as {
    revisionId: string;
    versionId: string;
    version: number;
  };

  const saveResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        lines: [
          {
            category: "EQUIPMENT",
            description: "DEMO_MOCK 换版后设备",
            amountYuan: "420000.00",
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 换版后安装",
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 换版后井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 换版后税费",
            amountYuan: "10000.00",
          },
        ],
      },
    },
  );
  expect(saveResponse.status(), await saveResponse.text()).toBe(201);
  const saved = (await saveResponse.json()) as {
    versionId: string;
    version: number;
  };

  const submitResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId: saved.versionId,
      },
    },
  );
  expect(submitResponse.status(), await submitResponse.text()).toBe(200);

  const reviewResponse = await input.reviewerRequest.post(
    `/api/admin/quote-reviews/${saved.versionId}`,
    {
      data: {
        projectId: input.projectId,
        versionId: saved.versionId,
        decision: "APPROVED",
      },
    },
  );
  expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);

  const publishResponse = await input.salesRequest.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId: saved.versionId,
        validUntil: isoAfterDays(14),
      },
    },
  );
  expect(publishResponse.status(), await publishResponse.text()).toBe(200);
  const publication = (await publishResponse.json()) as {
    publicationId: string;
  };

  return {
    revisionId: revision.revisionId,
    versionId: saved.versionId,
    publicationId: publication.publicationId,
    version: saved.version,
  };
}

async function configurePage(page: Page): Promise<void> {
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(30_000);
}

test("unhandled old adjustment response is stale after a new published version", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/quote-adjustment-stale-response-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 换版后旧回应陈旧 ${suffix.toUpperCase()}`;
  const customerUsername = `stale_quote_customer_${suffix}`;
  const salesUsername = `stale_quote_sales_${suffix}`;
  const reviewerUsername = `stale_quote_reviewer_${suffix}`;
  const v1Scope = `DEMO_MOCK 换版前公开报价范围 ${suffix}`;
  const v2Scope = `DEMO_MOCK 换版后公开报价范围 ${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];
  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 换版旧回应客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(ownerPrisma, customerUserId, "CUSTOMER_ACCOUNT");
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 换版旧回应销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 换版旧回应审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const createContext = async () => {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
        extraHTTPHeaders: { Origin: baseURL },
      });
      contexts.push(context);
      return context;
    };
    const customerContext = await createContext();
    const adminContext = await createContext();
    const salesContext = await createContext();
    const reviewerContext = await createContext();
    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    await Promise.all([
      configurePage(customerPage),
      configurePage(salesPage),
    ]);

    await signIn(customerContext, customerUsername, customerPassword);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );

    await signIn(adminContext, adminUsername, adminPassword);
    const qualification = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId } },
    );
    expect(qualification.status(), await qualification.text()).toBe(201);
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
    const reviewerAssignment = await adminContext.request.post(
      `/api/admin/projects/${fixture.projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: reviewerUserId,
        },
      },
    );
    expect(
      [200, 201],
      await reviewerAssignment.text(),
    ).toContain(reviewerAssignment.status());

    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, salesPassword);

    const initialQuote = await publishInitialQuote({
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: v1Scope,
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const initialQuoteSection = customerPage.locator("#published-quote");
    await expect(initialQuoteSection).toContainText("报价版本 v1");
    await initialQuoteSection.getByLabel("需要调整").check();
    const responsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerPage
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const responseHttp = await responsePromise;
    expect(responseHttp.status(), await responseHttp.text()).toBe(201);
    const responseBody = (await responseHttp.json()) as {
      responseId: string;
      publicationId: string;
      version: number;
      responseType: string;
    };
    expect(responseBody).toMatchObject({
      publicationId: initialQuote.publicationId,
      version: 1,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    await expect(
      customerPage.getByText("已记录：需要调整"),
    ).toBeVisible();
    await customerPage.locator("#published-quote").screenshot({
      path: path.join(screenshotRoot, "01-customer-unhandled-v1-response.png"),
    });

    const handoffBefore = await ownerPrisma.salesHandoff.findUniqueOrThrow({
      where: { id: fixture.handoffId },
      select: { status: true, updatedAt: true },
    });
    expect(handoffBefore.status).toBe("PENDING_FOLLOW_UP");
    expect(
      await ownerPrisma.salesFollowUpNote.count({
        where: { quoteResponseId: responseBody.responseId },
      }),
    ).toBe(0);

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const quoteResponseTodo = salesPage.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"][data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(quoteResponseTodo).toBeVisible();
    await expect(quoteResponseTodo).toContainText(
      "客户请求调整报价 · 报价 v1",
    );
    await quoteResponseTodo.screenshot({
      path: path.join(screenshotRoot, "02-sales-unhandled-v1-todo.png"),
    });

    await quoteResponseTodo
      .getByRole("link", { name: "处理报价回应" })
      .click();
    const responseSection = salesPage.locator("#customer-quote-response");
    await expect(responseSection).toContainText("客户原回应：需要调整");
    await expect(responseSection.getByText("待处理", { exact: true })).toBeVisible();
    await responseSection.screenshot({
      path: path.join(screenshotRoot, "03-sales-unhandled-v1-response.png"),
    });

    const newQuote = await createPublishedRevision({
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      sourceResponseId: responseBody.responseId,
      sourcePublicationId: initialQuote.publicationId,
      scope: v2Scope,
    });
    expect(newQuote.version).toBe(3);

    const responseAfterPublish =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: { id: responseBody.responseId },
        select: { publicationId: true, responseType: true },
      });
    expect(responseAfterPublish).toEqual({
      publicationId: initialQuote.publicationId,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    expect(
      await ownerPrisma.salesFollowUpNote.count({
        where: { quoteResponseId: responseBody.responseId },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { status: true },
      }),
    ).toEqual({ status: handoffBefore.status });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toContainText(
      "报价版本 v3",
    );
    await expect(customerPage.locator("#published-quote")).toContainText(
      v2Scope,
    );
    await expect(
      customerPage.locator("#published-quote").getByText("对当前报价回应"),
    ).toBeVisible();
    await customerPage.locator("#published-quote").screenshot({
      path: path.join(screenshotRoot, "04-customer-new-v3-quote.png"),
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    await expect(
      salesPage.locator(
        `[data-sales-workbench-todo="QUOTE_RESPONSE"][data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
      ),
    ).toHaveCount(0);
    const oldResponseCard = salesPage.locator("li").filter({
      has: salesPage.locator(
        `a[href*="quoteResponseId=${responseBody.responseId}"]`,
      ),
    });
    await expect(oldResponseCard).toContainText("历史回应");
    await expect(oldResponseCard).toContainText("待处理");
    await expect(oldResponseCard).not.toContainText("当前上下文");
    await oldResponseCard.screenshot({
      path: path.join(screenshotRoot, "05-sales-historical-pending-response.png"),
    });

    const notesBeforeRejectedWrite =
      await ownerPrisma.salesFollowUpNote.findMany({
        where: { handoffId: fixture.handoffId },
        select: { id: true, note: true },
      });
    const handoffBeforeRejectedWrite =
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { status: true, updatedAt: true },
      });

    const staleFollowUp = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "DEMO_MOCK 换版后旧回应处理尝试",
          note: "DEMO_MOCK 旧报价回应应被陈旧上下文拒绝",
          quoteResponseId: responseBody.responseId,
          quotePublicationId: initialQuote.publicationId,
        },
      },
    );
    expect(staleFollowUp.status(), await staleFollowUp.text()).toBe(409);
    const staleFollowUpBody = (await staleFollowUp.json()) as {
      error?: { code?: string };
    };
    expect(staleFollowUpBody.error?.code).toBe(
      "SALES_QUOTE_RESPONSE_CONTEXT_STALE",
    );

    expect(
      await ownerPrisma.salesFollowUpNote.findMany({
        where: { handoffId: fixture.handoffId },
        select: { id: true, note: true },
      }),
    ).toEqual(notesBeforeRejectedWrite);
    expect(
      await ownerPrisma.salesHandoff.findUniqueOrThrow({
        where: { id: fixture.handoffId },
        select: { status: true, updatedAt: true },
      }),
    ).toEqual(handoffBeforeRejectedWrite);

    const publishedVersion =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: newQuote.versionId },
        select: {
          status: true,
          revisionId: true,
          lines: {
            orderBy: { sortOrder: "asc" },
            select: { category: true, amountMinor: true },
          },
        },
      });
    expect(publishedVersion).toEqual({
      status: "INTERNAL_REVIEW_APPROVED",
      revisionId: newQuote.revisionId,
      lines: [
        { category: "EQUIPMENT", amountMinor: 42_000_000 },
        { category: "INSTALLATION", amountMinor: 6_000_000 },
        { category: "CIVIL_SHAFT", amountMinor: 3_000_000 },
        { category: "TAX", amountMinor: 1_000_000 },
      ],
    });

    console.log(`STALE_RESPONSE_PROJECT_ID=${fixture.projectId}`);
    console.log(`STALE_RESPONSE_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`STALE_RESPONSE_ID=${responseBody.responseId}`);
    console.log(`STALE_RESPONSE_PUBLICATION_ID=${initialQuote.publicationId}`);
    console.log(`STALE_RESPONSE_REVISION_ID=${newQuote.revisionId}`);
    console.log(`STALE_RESPONSE_NEW_VERSION_ID=${newQuote.versionId}`);
    console.log(
      `STALE_RESPONSE_NEW_PUBLICATION_ID=${newQuote.publicationId}`,
    );
    console.log(`STALE_RESPONSE_REJECT_STATUS=${staleFollowUp.status()}`);
    console.log(
      `STALE_RESPONSE_REJECT_CODE=${
        staleFollowUpBody.error?.code ?? "MISSING"
      }`,
    );
    console.log(
      `STALE_RESPONSE_HANDOFF_STATUS=${handoffBeforeRejectedWrite.status}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});
