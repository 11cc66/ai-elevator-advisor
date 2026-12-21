import { randomUUID } from "node:crypto";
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
  return new Date(
    Date.now() + days * 24 * 60 * 60 * 1000,
  ).toISOString();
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
            description: "DEMO_MOCK 首版设备",
            amountYuan: "410000.00",
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 首版安装",
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 首版井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 首版税费",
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
            description: "DEMO_MOCK 修订设备",
            amountYuan: "420000.00",
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 修订安装",
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 修订井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 修订税费",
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

async function assignProjectWorkflow(input: {
  adminRequest: APIRequestContext;
  projectId: string;
  handoffId: string;
  salesUserId: string;
  reviewerUserId: string;
}): Promise<void> {
  const assignment = await input.adminRequest.post(
    "/api/admin/sales/assignments",
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        salesUserId: input.salesUserId,
      },
    },
  );
  expect(assignment.status(), await assignment.text()).toBe(201);

  const reviewer = await input.adminRequest.post(
    `/api/admin/projects/${input.projectId}/reviewers`,
    {
      data: {
        reviewerRole: "QUOTE_REVIEWER",
        userId: input.reviewerUserId,
      },
    },
  );
  expect(
    [200, 201],
    await reviewer.text(),
  ).toContain(reviewer.status());
}

test("customer adjustment note persists, reaches assigned sales, and stays bound to its publication", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);

  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/quote-adjustment-note-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 调整说明项目 ${suffix.toUpperCase()}`;
  const secondProjectName = `DEMO_MOCK 调整说明对照 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_note_customer_${suffix}`;
  const customer2Username = `quote_note_customer2_${suffix}`;
  const salesUsername = `quote_note_sales_${suffix}`;
  const otherSalesUsername = `quote_note_other_sales_${suffix}`;
  const reviewerUsername = `quote_note_reviewer_${suffix}`;
  const customerNote =
    "DEMO_MOCK 请调整安装范围和夜间施工费用，并说明井道配合是否包含。";
  const staleNote = "DEMO_MOCK 旧标签页尚未提交的调整说明";
  const internalNote = "DEMO_MOCK 销售内部处理备注不应出现在客户页面";
  const revisedScope = `DEMO_MOCK 调整后公开范围 ${suffix}`;

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  const createContext = async () => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { Origin: baseURL },
    });
    contexts.push(context);
    return context;
  };

  try {
    const customerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 调整说明客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(ownerPrisma, customerUserId, "CUSTOMER_ACCOUNT");
    const customer2UserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 跨项目客户",
      password: customerPassword,
      username: customer2Username,
    });
    await assignGlobalRole(ownerPrisma, customer2UserId, "CUSTOMER_ACCOUNT");
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价负责销售",
      password: salesPassword,
      username: salesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 未负责销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 独立报价审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerContext = await createContext();
    const customer2Context = await createContext();
    const adminContext = await createContext();
    const salesContext = await createContext();
    const otherSalesContext = await createContext();
    const reviewerContext = await createContext();
    const customerPage = await customerContext.newPage();
    const customer2Page = await customer2Context.newPage();
    const salesPage = await salesContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();
    for (const page of [
      customerPage,
      customer2Page,
      salesPage,
      otherSalesPage,
    ]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(customerContext, customerUsername, customerPassword);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
    const secondFixture = await createReadyHandoffProject(
      customerContext.request,
      secondProjectName,
    );

    await signIn(adminContext, adminUsername, adminPassword);
    for (const userId of [salesUserId, otherSalesUserId]) {
      const qualification = await adminContext.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: userId } },
      );
      expect(qualification.status(), await qualification.text()).toBe(201);
    }
    await assignProjectWorkflow({
      adminRequest: adminContext.request,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      salesUserId,
      reviewerUserId,
    });
    await assignProjectWorkflow({
      adminRequest: adminContext.request,
      projectId: secondFixture.projectId,
      handoffId: secondFixture.handoffId,
      salesUserId,
      reviewerUserId,
    });

    await signIn(salesContext, salesUsername, salesPassword);
    await signIn(otherSalesContext, otherSalesUsername, salesPassword);
    await signIn(reviewerContext, reviewerUsername, salesPassword);

    const initialQuote = await publishInitialQuote({
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: `DEMO_MOCK 首版公开范围 ${suffix}`,
    });
    const secondQuote = await publishInitialQuote({
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      projectId: secondFixture.projectId,
      handoffId: secondFixture.handoffId,
      scope: `DEMO_MOCK 对照首版范围 ${suffix}`,
    });

    const invalidNoteForInterest = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: initialQuote.publicationId,
          responseType: "INTERESTED",
          adjustmentNote: customerNote,
        },
      },
    );
    expect(
      invalidNoteForInterest.status(),
      await invalidNoteForInterest.text(),
    ).toBe(400);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: initialQuote.publicationId },
      }),
    ).toBe(0);

    const staleCustomerPage = await customerContext.newPage();
    staleCustomerPage.setDefaultTimeout(30_000);
    staleCustomerPage.setDefaultNavigationTimeout(30_000);
    await staleCustomerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const staleQuote = staleCustomerPage.locator("#published-quote");
    await expect(staleQuote).toContainText("报价版本 v1");
    await staleQuote.getByLabel("需要调整").check();
    await staleQuote.getByLabel("调整说明（可选）").fill(staleNote);

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const publishedQuote = customerPage.locator("#published-quote");
    await expect(publishedQuote).toContainText("报价版本 v1");
    await expect(
      publishedQuote.locator('input[name="responseType"]:checked'),
    ).toHaveCount(0);
    await expect(
      publishedQuote.getByRole("button", { name: "提交当前回应" }),
    ).toBeDisabled();
    await publishedQuote.getByLabel("需要调整").check();
    const noteField = publishedQuote.getByLabel("调整说明（可选）");
    await expect(noteField).toBeVisible();
    await expect(noteField).toHaveAttribute("maxlength", "300");
    await noteField.fill(customerNote);

    const responsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await publishedQuote
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const responseHttp = await responsePromise;
    expect(responseHttp.status(), await responseHttp.text()).toBe(201);
    const firstResponse = (await responseHttp.json()) as {
      responseId: string;
      publicationId: string;
      version: number;
      responseType: string;
      adjustmentNote: string | null;
      replayed: boolean;
    };
    expect(firstResponse).toMatchObject({
      publicationId: initialQuote.publicationId,
      version: 1,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: customerNote,
      replayed: false,
    });
    await expect(
      publishedQuote.getByText("已记录：需要调整"),
    ).toBeVisible();
    await expect(
      publishedQuote.locator("[data-quote-response-adjustment-note]"),
    ).toContainText(customerNote);
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage
        .locator("#published-quote [data-quote-response-adjustment-note]"),
    ).toContainText(customerNote);
    await customerPage.locator("#published-quote").screenshot({
      path: path.join(
        screenshotRoot,
        "01-customer-adjustment-note-recorded.png",
      ),
    });

    const duplicateResponse = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: initialQuote.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: customerNote,
        },
      },
    );
    expect(
      duplicateResponse.status(),
      await duplicateResponse.text(),
    ).toBe(200);
    await expect(duplicateResponse.json()).resolves.toMatchObject({
      responseId: firstResponse.responseId,
      adjustmentNote: customerNote,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: initialQuote.publicationId },
      }),
    ).toBe(1);

    const conflictingNoteResponse =
      await customerContext.request.post(
        `/api/projects/${fixture.projectId}/quote-responses`,
        {
          data: {
            projectId: fixture.projectId,
            publicationId: initialQuote.publicationId,
            responseType: "ADJUSTMENT_REQUESTED",
            adjustmentNote:
              "DEMO_MOCK 另一条不同的调整说明，不应覆盖原说明",
          },
        },
      );
    const conflictingNoteText = await conflictingNoteResponse.text();
    expect(
      conflictingNoteResponse.status(),
      conflictingNoteText,
    ).toBe(409);
    expect(JSON.parse(conflictingNoteText)).toMatchObject({
      error: { code: "QUOTE_RESPONSE_ALREADY_RECORDED" },
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: initialQuote.publicationId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow(
        {
          where: { id: firstResponse.responseId },
          select: { adjustmentNote: true },
        },
      ),
    ).toEqual({ adjustmentNote: customerNote });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const adjustmentTodo = salesPage.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"][data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(adjustmentTodo).toBeVisible();
    await expect(
      adjustmentTodo.locator("[data-sales-todo-adjustment-note]"),
    ).toContainText(customerNote);
    await adjustmentTodo.screenshot({
      path: path.join(
        screenshotRoot,
        "02-sales-todo-adjustment-note.png",
      ),
    });

    await adjustmentTodo
      .getByRole("link", { name: "处理报价回应" })
      .click();
    await expect(salesPage).toHaveURL(
      new RegExp(
        `/admin/sales/${fixture.handoffId}/quote\\?projectId=${fixture.projectId}&quoteResponseId=${firstResponse.responseId}#customer-quote-response$`,
      ),
    );
    const responseSection = salesPage.locator("#customer-quote-response");
    await expect(
      responseSection.locator("[data-sales-response-adjustment-note]"),
    ).toContainText(customerNote);
    await responseSection.screenshot({
      path: path.join(
        screenshotRoot,
        "03-sales-detail-adjustment-note.png",
      ),
    });

    await responseSection
      .locator('select[name="status"]')
      .selectOption("IN_FOLLOW_UP");
    await responseSection
      .locator('input[name="contactStatus"]')
      .fill("已核对客户调整说明");
    await responseSection
      .locator('input[name="note"]')
      .fill(internalNote);
    const followUpResponsePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/notes`,
    );
    await responseSection
      .getByRole("button", { name: "登记联系结果" })
      .click();
    const followUpResponse = await followUpResponsePromise;
    expect(
      followUpResponse.status(),
      await followUpResponse.text(),
    ).toBe(201);

    const responseAfterHandling = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: initialQuote.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: customerNote,
        },
      },
    );
    expect(
      responseAfterHandling.status(),
      await responseAfterHandling.text(),
    ).toBe(200);
    const responseAfterHandlingPayload =
      await responseAfterHandling.json();
    expect(JSON.stringify(responseAfterHandlingPayload)).not.toContain(
      internalNote,
    );
    await customerPage.reload({ waitUntil: "networkidle" });
    const customerBeforeRevision = await customerPage
      .locator("#published-quote")
      .innerHTML();
    expect(customerBeforeRevision).toContain(customerNote);
    expect(customerBeforeRevision).not.toContain(internalNote);

    const requirement = await ownerPrisma.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId: fixture.projectId },
        orderBy: { version: "desc" },
        select: { id: true, version: true },
      },
    );
    const selectionRun = await ownerPrisma.selectionRun.findFirstOrThrow({
      where: {
        projectId: fixture.projectId,
        requirementId: requirement.id,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });

    const finalPublication = await createPublishedRevision({
      salesRequest: salesContext.request,
      reviewerRequest: reviewerContext.request,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      sourceResponseId: firstResponse.responseId,
      sourcePublicationId: initialQuote.publicationId,
      scope: revisedScope,
    });
    expect(finalPublication.version).toBe(3);

    const oldResponseRow =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: { id: firstResponse.responseId },
        select: {
          id: true,
          projectId: true,
          publicationId: true,
          requirementId: true,
          selectionRunId: true,
          responseType: true,
          adjustmentNote: true,
        },
      });
    expect(oldResponseRow).toEqual({
      id: firstResponse.responseId,
      projectId: fixture.projectId,
      publicationId: initialQuote.publicationId,
      requirementId: requirement.id,
      selectionRunId: selectionRun.id,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: customerNote,
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    const currentQuote = customerPage.locator("#published-quote");
    await expect(currentQuote).toContainText("报价版本 v3");
    await expect(currentQuote).toContainText(revisedScope);
    await expect(
      currentQuote.locator("[data-quote-response-adjustment-note]"),
    ).toHaveCount(0);
    const currentQuoteContent = await currentQuote.innerHTML();
    expect(currentQuoteContent).not.toContain(customerNote);
    expect(currentQuoteContent).not.toContain(internalNote);
    await currentQuote.screenshot({
      path: path.join(
        screenshotRoot,
        "04-customer-new-version-clean.png",
      ),
    });

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const responseHistory = salesPage
      .getByRole("heading", { name: "已回应的当前及历史报价" })
      .locator("xpath=ancestor::section[1]");
    const oldResponseCard = responseHistory.locator("li").filter({
      has: salesPage.locator(
        `a[href*="quoteResponseId=${firstResponse.responseId}"]`,
      ),
    });
    await expect(oldResponseCard).toContainText("历史回应");
    await expect(
      oldResponseCard.locator(
        "[data-sales-quote-response-adjustment-note]",
      ),
    ).toContainText(customerNote);
    await expect(
      salesPage.locator(
        `[data-sales-workbench-todo="QUOTE_RESPONSE"][data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
      ),
    ).toHaveCount(0);
    await oldResponseCard.screenshot({
      path: path.join(
        screenshotRoot,
        "05-sales-historical-adjustment-note.png",
      ),
    });

    const staleResponsePromise = staleCustomerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await staleQuote
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const staleResponseHttp = await staleResponsePromise;
    expect(staleResponseHttp.status()).toBe(409);
    await expect(staleResponseHttp.json()).resolves.toMatchObject({
      error: { code: "QUOTE_RESPONSE_CONTEXT_STALE" },
    });
    await expect(
      staleQuote.getByRole("button", { name: "提交当前回应" }),
    ).toBeDisabled();

    await staleQuote.getByRole("button", { name: "刷新报价" }).click();
    await expect(staleQuote).toContainText("报价版本 v3");
    await expect(staleQuote).toContainText(revisedScope);
    await expect(
      staleQuote.locator('input[name="responseType"]:checked'),
    ).toHaveCount(0);
    await expect(
      staleQuote.getByRole("button", { name: "提交当前回应" }),
    ).toBeDisabled();
    await expect(
      staleQuote.locator('textarea[name="adjustmentNote"]'),
    ).toHaveCount(0);
    await expect(staleQuote).not.toContainText(staleNote);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: finalPublication.publicationId },
      }),
    ).toBe(0);

    const unauthorizedSalesRead = await otherSalesContext.request.get(
      `/api/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
    );
    expect(
      unauthorizedSalesRead.status(),
      await unauthorizedSalesRead.text(),
    ).toBe(403);
    await otherSalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);
    expect(await otherSalesPage.content()).not.toContain(customerNote);

    await customerPage.goto(
      `/projects/${secondFixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    await expect(customerPage.locator("#published-quote")).toContainText(
      "报价版本 v1",
    );
    expect(
      await customerPage.locator("#published-quote").innerHTML(),
    ).not.toContain(customerNote);

    const tooLong = await customerContext.request.post(
      `/api/projects/${secondFixture.projectId}/quote-responses`,
      {
        data: {
          projectId: secondFixture.projectId,
          publicationId: secondQuote.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: "调".repeat(301),
        },
      },
    );
    expect(tooLong.status(), await tooLong.text()).toBe(400);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: secondQuote.publicationId },
      }),
    ).toBe(0);

    const fixedRequestId = randomUUID();
    const blankPayload = {
      projectId: secondFixture.projectId,
      publicationId: secondQuote.publicationId,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: "   ",
    };
    const blankResponse = await customerContext.request.post(
      `/api/projects/${secondFixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": fixedRequestId },
        data: blankPayload,
      },
    );
    expect(
      blankResponse.status(),
      await blankResponse.text(),
    ).toBe(201);
    const blankBody = (await blankResponse.json()) as {
      responseId: string;
      adjustmentNote: string | null;
      replayed: boolean;
    };
    expect(blankBody).toMatchObject({
      adjustmentNote: null,
      replayed: false,
    });

    const secondResponseRow =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: { id: blankBody.responseId },
        select: {
          adjustmentNote: true,
          requestPayload: true,
          responseType: true,
        },
      });
    expect(secondResponseRow).toEqual({
      adjustmentNote: null,
      requestPayload: {
        operation: "QUOTE_RESPONSE_CREATE",
        projectId: secondFixture.projectId,
        publicationId: secondQuote.publicationId,
        responseType: "ADJUSTMENT_REQUESTED",
      },
      responseType: "ADJUSTMENT_REQUESTED",
    });

    const replayedBlank = await customerContext.request.post(
      `/api/projects/${secondFixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": fixedRequestId },
        data: blankPayload,
      },
    );
    expect(
      replayedBlank.status(),
      await replayedBlank.text(),
    ).toBe(200);
    await expect(replayedBlank.json()).resolves.toMatchObject({
      responseId: blankBody.responseId,
      adjustmentNote: null,
      replayed: true,
    });

    const replayedBlankWithNewRequestId =
      await customerContext.request.post(
        `/api/projects/${secondFixture.projectId}/quote-responses`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: secondFixture.projectId,
            publicationId: secondQuote.publicationId,
            responseType: "ADJUSTMENT_REQUESTED",
          },
        },
      );
    expect(
      replayedBlankWithNewRequestId.status(),
      await replayedBlankWithNewRequestId.text(),
    ).toBe(200);
    await expect(
      replayedBlankWithNewRequestId.json(),
    ).resolves.toMatchObject({
      responseId: blankBody.responseId,
      adjustmentNote: null,
      replayed: true,
    });

    const reusedRequestId = await customerContext.request.post(
      `/api/projects/${secondFixture.projectId}/quote-responses`,
      {
        headers: { "X-Request-Id": fixedRequestId },
        data: {
          ...blankPayload,
          adjustmentNote: "DEMO_MOCK 同一请求编号更换说明",
        },
      },
    );
    expect(
      reusedRequestId.status(),
      await reusedRequestId.text(),
    ).toBe(409);
    await expect(reusedRequestId.json()).resolves.toMatchObject({
      error: { code: "SALES_COMMAND_REQUEST_CONFLICT" },
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: secondQuote.publicationId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: { id: blankBody.responseId },
        select: { adjustmentNote: true },
      }),
    ).toEqual({ adjustmentNote: null });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toContainText(
      "已记录：需要调整",
    );
    await expect(
      customerPage.locator(
        "#published-quote [data-quote-response-adjustment-note]",
      ),
    ).toHaveCount(0);
    expect(
      await customerPage.locator("#published-quote").innerHTML(),
    ).not.toContain(customerNote);

    await signIn(customer2Context, customer2Username, customerPassword);
    await customer2Page.goto(`/projects/${fixture.projectId}`, {
      waitUntil: "networkidle",
    });
    await expect(customer2Page).toHaveURL(/\/admin\/forbidden$/);
    expect(await customer2Page.content()).not.toContain(customerNote);

    console.log(`QUOTE_NOTE_PROJECT_ID=${fixture.projectId}`);
    console.log(`QUOTE_NOTE_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`QUOTE_NOTE_RESPONSE_ID=${firstResponse.responseId}`);
    console.log(
      `QUOTE_NOTE_V1_PUBLICATION_ID=${initialQuote.publicationId}`,
    );
    console.log(
      `QUOTE_NOTE_V3_PUBLICATION_ID=${finalPublication.publicationId}`,
    );
    console.log(
      `QUOTE_NOTE_SECOND_PROJECT_ID=${secondFixture.projectId}`,
    );
    console.log(
      `QUOTE_NOTE_SECOND_RESPONSE_ID=${blankBody.responseId}`,
    );
    console.log(`QUOTE_NOTE_REPLAY_STATUS=${replayedBlank.status()}`);
    console.log(`QUOTE_NOTE_REQUEST_CONFLICT_STATUS=${reusedRequestId.status()}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});
