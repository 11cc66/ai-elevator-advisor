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
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function dateAfterDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

async function fillQuoteDraft(
  page: Page,
  input: {
    scope: string;
    equipmentDescription: string;
    equipmentAmount: string;
    installationDescription: string;
    installationAmount: string;
    civilDescription: string;
    civilAmount: string;
    taxDescription: string;
    taxAmount: string;
  },
): Promise<void> {
  const form = page.locator("#quote-draft-form form");
  await form.locator('textarea[name="scope"]').fill(input.scope);
  await form
    .locator('input[name="EQUIPMENTDescription"]')
    .fill(input.equipmentDescription);
  await form
    .locator('input[name="EQUIPMENTAmount"]')
    .fill(input.equipmentAmount);
  await form
    .locator('input[name="INSTALLATIONDescription"]')
    .fill(input.installationDescription);
  await form
    .locator('input[name="INSTALLATIONAmount"]')
    .fill(input.installationAmount);
  await form
    .locator('input[name="CIVIL_SHAFTDescription"]')
    .fill(input.civilDescription);
  await form
    .locator('input[name="CIVIL_SHAFTAmount"]')
    .fill(input.civilAmount);
  await form
    .locator('input[name="TAXDescription"]')
    .fill(input.taxDescription);
  await form.locator('input[name="TAXAmount"]').fill(input.taxAmount);
}

async function saveQuoteDraft(
  page: Page,
  handoffId: string,
  input: Parameters<typeof fillQuoteDraft>[1],
): Promise<{ version: number; versionId: string; draftId: string }> {
  await fillQuoteDraft(page, input);
  const saveResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${handoffId}/quote`,
  );
  await page
    .getByRole("button", {
      name: /^(?:保存为新版本|基于退回版本创建新草稿)$/,
    })
    .click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.status(), await saveResponse.text()).toBe(201);
  const saved = (await saveResponse.json()) as {
    version: number;
    versionId: string;
    draftId: string;
  };
  await page.reload({ waitUntil: "networkidle" });
  return saved;
}

async function submitQuoteDraft(
  page: Page,
  handoffId: string,
  expectedVersion: number,
): Promise<void> {
  const submitResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/sales/${handoffId}/quote/submit`,
  );
  await page.getByRole("button", { name: "提交内部审核" }).click();
  const submitResponse = await submitResponsePromise;
  expect(submitResponse.status(), await submitResponse.text()).toBe(200);
  const submitted = (await submitResponse.json()) as {
    version: number;
    status: string;
  };
  expect(submitted).toMatchObject({
    version: expectedVersion,
    status: "INTERNAL_REVIEW_PENDING",
  });
  await page.reload({ waitUntil: "networkidle" });
}

async function reviewQuoteVersion(
  page: Page,
  input: {
    projectName: string;
    projectId: string;
    version: number;
    decision: "APPROVED" | "REJECTED";
    reason?: string;
  },
): Promise<string> {
  await page.goto("/admin/quote-reviews", { waitUntil: "networkidle" });
  const reviewCard = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: input.projectName }) })
    .filter({ hasText: `报价 v${input.version}` });
  await expect(reviewCard).toBeVisible();
  await reviewCard.getByRole("link", { name: "查看并发起审核" }).click();
  await expect(page).toHaveURL(
    new RegExp(
      `/admin/quote-reviews/.+\\?projectId=${encodeURIComponent(
        input.projectId,
      )}$`,
    ),
  );
  const versionId = decodeURIComponent(
    new URL(page.url()).pathname.split("/").filter(Boolean).at(-1) ?? "",
  );
  expect(versionId).not.toBe("");

  if (input.decision === "REJECTED") {
    await page.locator('textarea[name="reason"]').fill(input.reason ?? "");
  }
  const reviewResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/quote-reviews/${versionId}`,
  );
  await page
    .getByRole("button", {
      name: input.decision === "APPROVED" ? "审核通过" : "填写原因并退回",
    })
    .click();
  const reviewResponse = await reviewResponsePromise;
  expect(reviewResponse.status(), await reviewResponse.text()).toBe(200);
  const reviewResult = (await reviewResponse.json()) as {
    decision: string;
    status: string;
  };
  expect(reviewResult).toMatchObject({
    decision: input.decision,
    status:
      input.decision === "APPROVED"
        ? "INTERNAL_REVIEW_APPROVED"
        : "INTERNAL_REVIEW_REJECTED",
  });
  return versionId;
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
            description: "DEMO_MOCK 首版报价设备",
            amountYuan: "410000.00",
          },
          {
            category: "INSTALLATION",
            description: "DEMO_MOCK 首版报价安装",
            amountYuan: "60000.00",
          },
          {
            category: "CIVIL_SHAFT",
            description: "DEMO_MOCK 首版报价井道配合",
            amountYuan: "30000.00",
          },
          {
            category: "TAX",
            description: "DEMO_MOCK 首版报价税费",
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

test("customer adjustment request drives one traceable revision through independent review and manual publication", async ({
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
      "test-results/quote-adjustment-revision-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 需要调整报价修订 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_rev_customer_${suffix}`;
  const customer2Username = `quote_rev_customer2_${suffix}`;
  const salesUsername = `quote_rev_sales_${suffix}`;
  const otherSalesUsername = `quote_rev_other_sales_${suffix}`;
  const reviewerUsername = `quote_rev_reviewer_${suffix}`;
  const v1Scope = `DEMO_MOCK 首版报价公开范围 ${suffix}`;
  const v3Scope = `DEMO_MOCK 审核中修订范围 ${suffix}`;
  const v4Scope = `DEMO_MOCK 最终发布修订范围 ${suffix}`;
  const v1InternalNote = `DEMO_MOCK 内部调整处理备注 ${suffix}`;
  const v3RejectReason = `DEMO_MOCK 请补充安装与费用范围 ${suffix}`;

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
      name: "DEMO_MOCK 调整报价客户",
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
      name: "DEMO_MOCK 负责销售",
      password: salesPassword,
      username: salesUsername,
    });
    const otherSalesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 未授权具资格销售",
      password: salesPassword,
      username: otherSalesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 独立报价审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerContext = await createContext();
    const adminContext = await createContext();
    const salesContext = await createContext();
    const otherSalesContext = await createContext();
    const reviewerContext = await createContext();
    const customer2Context = await createContext();
    const customerPage = await customerContext.newPage();
    const adminRequest = adminContext.request;
    const salesRequest = salesContext.request;
    const reviewerRequest = reviewerContext.request;
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    const otherSalesPage = await otherSalesContext.newPage();
    const customer2Page = await customer2Context.newPage();
    for (const page of [
      customerPage,
      salesPage,
      reviewerPage,
      otherSalesPage,
      customer2Page,
    ]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

    await signIn(customerContext, customerUsername, customerPassword);
    const fixture = await createReadyHandoffProject(
      customerContext.request,
      projectName,
    );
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

    await signIn(adminContext, adminUsername, adminPassword);
    for (const userId of [salesUserId, otherSalesUserId]) {
      const qualificationResponse = await adminRequest.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: userId } },
      );
      expect(
        qualificationResponse.status(),
        await qualificationResponse.text(),
      ).toBe(201);
    }
    const assignmentResponse = await adminRequest.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          salesUserId,
        },
      },
    );
    expect(
      assignmentResponse.status(),
      await assignmentResponse.text(),
    ).toBe(201);
    const reviewerAssignment = await adminRequest.post(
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
    await signIn(otherSalesContext, otherSalesUsername, salesPassword);

    const firstQuote = await publishInitialQuote({
      salesRequest,
      reviewerRequest,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      scope: v1Scope,
    });
    expect(firstQuote.draftId).not.toBe("");
    expect(firstQuote.versionId).not.toBe("");
    expect(firstQuote.publicationId).not.toBe("");

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const publishedQuote = customerPage.locator("#published-quote");
    await expect(publishedQuote).toContainText("报价版本 v1");
    await expect(publishedQuote).toContainText(v1Scope);
    await expect(publishedQuote).toContainText("¥510,000.00");
    await publishedQuote.screenshot({
      path: path.join(screenshotRoot, "01-customer-v1-quote.png"),
    });

    const staleCustomerPage = await customerContext.newPage();
    await staleCustomerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const staleQuote = staleCustomerPage.locator("#published-quote");
    await expect(staleQuote).toContainText("报价版本 v1");
    await staleQuote.getByLabel("需要调整").check();

    await customerPage.getByLabel("需要调整").check();
    const adjustmentResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerPage
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const adjustmentResponse = await adjustmentResponsePromise;
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const firstResponse = (await adjustmentResponse.json()) as {
      responseId: string;
      publicationId: string;
      version: number;
      responseType: string;
      replayed: boolean;
    };
    expect(firstResponse).toMatchObject({
      publicationId: firstQuote.publicationId,
      version: 1,
      responseType: "ADJUSTMENT_REQUESTED",
      replayed: false,
    });
    await expect(
      customerPage.getByText("已记录：需要调整"),
    ).toBeVisible();
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.getByText("已记录：需要调整"),
    ).toBeVisible();
    await customerPage.locator("#published-quote").screenshot({
      path: path.join(screenshotRoot, "02-customer-adjustment-recorded.png"),
    });

    await expect(
      customerPage.locator(
        '[data-customer-next-action="customer-quote-response-pending"]',
      ),
    ).toContainText("报价回应已提交");

    const duplicateResponse = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: firstQuote.publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
        },
      },
    );
    expect(
      duplicateResponse.status(),
      await duplicateResponse.text(),
    ).toBe(200);
    const duplicatePayload = (await duplicateResponse.json()) as {
      responseId: string;
      replayed: boolean;
    };
    expect(duplicatePayload).toMatchObject({
      responseId: firstResponse.responseId,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: firstQuote.publicationId },
      }),
    ).toBe(1);

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const adjustmentTodo = salesPage.locator(
      `[data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(adjustmentTodo).toBeVisible();
    await expect(adjustmentTodo).toContainText(
      "客户请求调整报价 · 报价 v1",
    );
    await salesPage
      .locator("[data-sales-workbench-todos]")
      .screenshot({
        path: path.join(screenshotRoot, "03-sales-adjustment-todo.png"),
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
    await expect(responseSection).toContainText("客户原回应：需要调整");
    await expect(responseSection).toContainText("报价版本 v1");

    await responseSection
      .locator('select[name="status"]')
      .selectOption("IN_FOLLOW_UP");
    await responseSection
      .locator('input[name="contactStatus"]')
      .fill("已核对客户调整要求");
    await responseSection
      .locator('input[name="note"]')
      .fill(v1InternalNote);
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
    expect(followUpResponse.status(), await followUpResponse.text()).toBe(201);
    await expect(
      responseSection.getByText("已处理", { exact: true }),
    ).toBeVisible();
    await responseSection.screenshot({
      path: path.join(screenshotRoot, "04-sales-handling-recorded.png"),
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(
      customerPage.locator(
        '[data-customer-next-action="customer-quote-response-handled"]',
      ),
    ).toContainText("销售已登记报价跟进");
    const followUpEvent = customerPage.locator(
      '[data-project-timeline-event][data-event-kind="QUOTE_RESPONSE_HANDLED"]',
    );
    await expect(followUpEvent).toContainText("报价版本 v1");
    await expect(
      customerPage.getByText(v1InternalNote, { exact: true }),
    ).toHaveCount(0);

    const revisionCreatePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
    );
    await salesPage
      .getByRole("button", { name: "创建修订草稿" })
      .click();
    const revisionCreateResponse = await revisionCreatePromise;
    expect(
      revisionCreateResponse.status(),
      await revisionCreateResponse.text(),
    ).toBe(201);
    const revisionCreated = (await revisionCreateResponse.json()) as {
      revisionId: string;
      draftId: string;
      versionId: string;
      version: number;
      status: string;
      replayed: boolean;
    };
    expect(revisionCreated).toMatchObject({
      draftId: firstQuote.draftId,
      version: 2,
      status: "DRAFT",
      replayed: false,
    });
    await expect(salesPage.getByText("修订依据", { exact: true })).toBeVisible();
    await expect(
      salesPage.locator('input[name="EQUIPMENTAmount"]'),
    ).toBeEnabled();
    await expect(
      salesPage.locator('input[name="EQUIPMENTAmount"]'),
    ).toHaveValue("410000.00");
    await salesPage
      .locator("#quote-draft-form")
      .screenshot({
        path: path.join(screenshotRoot, "05-sales-revision-draft-created.png"),
      });

    const replayedRevision = await salesRequest.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        headers: { "X-Request-Id": randomUUID() },
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: firstResponse.responseId,
          quotePublicationId: firstQuote.publicationId,
        },
      },
    );
    expect(
      replayedRevision.status(),
      await replayedRevision.text(),
    ).toBe(200);
    const replayedRevisionBody = (await replayedRevision.json()) as {
      revisionId: string;
      versionId: string;
      version: number;
      replayed: boolean;
    };
    expect(replayedRevisionBody).toMatchObject({
      revisionId: revisionCreated.revisionId,
      versionId: revisionCreated.versionId,
      version: 2,
      replayed: true,
    });
    expect(
      await ownerPrisma.quotationDraftRevision.count({
        where: { sourceResponseId: firstResponse.responseId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraft.count({
        where: { projectId: fixture.projectId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: firstQuote.draftId },
      }),
    ).toBe(2);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}&quoteResponseId=${firstResponse.responseId}#quote-draft-form`,
      { waitUntil: "networkidle" },
    );
    const rejectedDraft = await saveQuoteDraft(
      salesPage,
      fixture.handoffId,
      {
        scope: v3Scope,
        equipmentDescription: "DEMO_MOCK 审核中设备",
        equipmentAmount: "380000.00",
        installationDescription: "DEMO_MOCK 审核中安装",
        installationAmount: "55000.00",
        civilDescription: "DEMO_MOCK 审核中井道配合",
        civilAmount: "25000.00",
        taxDescription: "DEMO_MOCK 审核中税费",
        taxAmount: "10000.00",
      },
    );
    expect(rejectedDraft).toMatchObject({
      draftId: firstQuote.draftId,
      version: 3,
    });
    await submitQuoteDraft(
      salesPage,
      fixture.handoffId,
      rejectedDraft.version,
    );

    const draftBeforeReview =
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: rejectedDraft.versionId },
        select: {
          status: true,
          revisionId: true,
          totalAmountMinor: true,
        },
      });
    expect(draftBeforeReview).toMatchObject({
      status: "INTERNAL_REVIEW_PENDING",
      revisionId: revisionCreated.revisionId,
      totalAmountMinor: 47_000_000,
    });

    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toContainText(
      "报价版本 v1",
    );
    await expect(customerPage.locator("#published-quote")).not.toContainText(
      v3Scope,
    );
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId: fixture.projectId },
      }),
    ).toBe(1);

    const rejectedVersionId = await reviewQuoteVersion(reviewerPage, {
      projectName,
      projectId: fixture.projectId,
      version: rejectedDraft.version,
      decision: "REJECTED",
      reason: v3RejectReason,
    });
    expect(rejectedVersionId).toBe(rejectedDraft.versionId);
    await expect(reviewerPage.getByText("报价版本已退回销售")).toBeVisible();
    await reviewerPage.screenshot({
      path: path.join(screenshotRoot, "06-reviewer-rejected-v3.png"),
      fullPage: true,
    });

    const publishRejectedAttempt = await salesRequest.post(
      `/api/admin/sales/${fixture.handoffId}/quote/publish`,
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          versionId: rejectedDraft.versionId,
          validUntil: isoAfterDays(14),
        },
      },
    );
    expect(
      publishRejectedAttempt.status(),
      await publishRejectedAttempt.text(),
    ).toBe(409);
    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId: fixture.projectId },
      }),
    ).toBe(1);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(salesPage.getByText("内部审核退回").first()).toBeVisible();
    await expect(
      salesPage.getByText(v3RejectReason).first(),
    ).toBeVisible();
    const finalDraft = await saveQuoteDraft(
      salesPage,
      fixture.handoffId,
      {
        scope: v4Scope,
        equipmentDescription: "DEMO_MOCK 最终修订设备",
        equipmentAmount: "395000.00",
        installationDescription: "DEMO_MOCK 最终修订安装",
        installationAmount: "50000.00",
        civilDescription: "DEMO_MOCK 最终修订井道配合",
        civilAmount: "25000.00",
        taxDescription: "DEMO_MOCK 最终修订税费",
        taxAmount: "10000.00",
      },
    );
    expect(finalDraft).toMatchObject({
      draftId: firstQuote.draftId,
      version: 4,
    });
    await submitQuoteDraft(salesPage, fixture.handoffId, finalDraft.version);

    const approvedVersionId = await reviewQuoteVersion(reviewerPage, {
      projectName,
      projectId: fixture.projectId,
      version: finalDraft.version,
      decision: "APPROVED",
    });
    expect(approvedVersionId).toBe(finalDraft.versionId);
    await expect(
      reviewerPage.getByText("报价版本已通过内部审核并锁定。"),
    ).toBeVisible();
    await reviewerPage.screenshot({
      path: path.join(screenshotRoot, "07-reviewer-approved-v4.png"),
      fullPage: true,
    });

    expect(
      await ownerPrisma.quotationDraftPublication.count({
        where: { projectId: fixture.projectId },
      }),
    ).toBe(1);
    await customerPage.reload({ waitUntil: "networkidle" });
    await expect(customerPage.locator("#published-quote")).toContainText(
      "报价版本 v1",
    );
    await expect(customerPage.locator("#published-quote")).not.toContainText(
      v4Scope,
    );

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      salesPage.getByRole("heading", { name: "发布给客户" }),
    ).toBeVisible();
    await salesPage
      .locator('input[name="validUntil"]')
      .fill(dateAfterDays(10));
    const publishRevisionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/publish`,
    );
    await salesPage
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishRevisionResponse = await publishRevisionPromise;
    expect(
      publishRevisionResponse.status(),
      await publishRevisionResponse.text(),
    ).toBe(200);
    const finalPublication = (await publishRevisionResponse.json()) as {
      publicationId: string;
      versionId: string;
      version: number;
    };
    expect(finalPublication).toMatchObject({
      versionId: finalDraft.versionId,
      version: 4,
    });
    await expect(
      salesPage.getByRole("heading", { name: "报价已发布" }),
    ).toBeVisible();
    await salesPage.screenshot({
      path: path.join(screenshotRoot, "08-sales-manual-publish.png"),
      fullPage: true,
    });
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: rejectedDraft.versionId },
        select: { status: true, revisionId: true },
      }),
    ).toEqual({
      status: "INTERNAL_REVIEW_REJECTED",
      revisionId: revisionCreated.revisionId,
    });
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: finalDraft.versionId },
        select: { status: true, revisionId: true },
      }),
    ).toEqual({
      status: "INTERNAL_REVIEW_APPROVED",
      revisionId: revisionCreated.revisionId,
    });

    const publications =
      await ownerPrisma.quotationDraftPublication.findMany({
        where: { projectId: fixture.projectId },
        orderBy: { publishedAt: "asc" },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          requirementId: true,
          selectionRunId: true,
          versionId: true,
          publishedById: true,
        },
      });
    expect(publications).toHaveLength(2);
    expect(publications[0]).toMatchObject({
      id: firstQuote.publicationId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      requirementId: requirement.id,
      selectionRunId: selectionRun.id,
      versionId: firstQuote.versionId,
      publishedById: salesUserId,
    });
    expect(publications[1]).toMatchObject({
      id: finalPublication.publicationId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      requirementId: requirement.id,
      selectionRunId: selectionRun.id,
      versionId: finalDraft.versionId,
      publishedById: salesUserId,
    });

    const quoteResponsesPath = `/api/projects/${fixture.projectId}/quote-responses`;
    const staleResponsePromise = staleCustomerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === quoteResponsesPath,
    );
    const staleSubmit = staleQuote.getByRole("button", { name: "提交当前回应" });
    await staleSubmit.click();
    const staleResponseHttp = await staleResponsePromise;
    expect(staleResponseHttp.status()).toBe(409);
    expect(await staleResponseHttp.json()).toMatchObject({
      error: { code: "QUOTE_RESPONSE_CONTEXT_STALE" },
    });
    await expect(staleSubmit).toBeDisabled();

    await staleQuote.getByRole("button", { name: "刷新报价" }).click();
    await expect(staleQuote).toContainText("报价版本 v4");
    await expect(staleQuote).toContainText(v4Scope);
    await expect(
      staleCustomerPage.locator('[data-event-kind="QUOTE_RESPONSE_HANDLED"]'),
    ).toHaveCount(0);
    await expect(staleSubmit).toBeDisabled();
    await expect(
      staleQuote.locator('input[name="responseType"]:checked'),
    ).toHaveCount(0);
    await expect(
      staleQuote.getByRole("button", { name: "刷新报价" }),
    ).toHaveCount(0);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: finalPublication.publicationId },
      }),
    ).toBe(0);
    await customerPage.goto("/projects", { waitUntil: "networkidle" });
    await customerPage
      .locator(`[data-project-id="${fixture.projectId}"]`)
      .click();
    await expect(customerPage).toHaveURL(
      new RegExp(`/projects/${fixture.projectId}$`),
    );
    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const currentQuote = customerPage.locator("#published-quote");
    await expect(currentQuote).toContainText("报价版本 v4");
    await expect(currentQuote).toContainText(v4Scope);
    await expect(currentQuote).toContainText("¥480,000.00");
    await expect(
      currentQuote.locator("[data-quote-print-link]"),
    ).toHaveAttribute(
      "href",
      `/projects/${fixture.projectId}/quotes/${finalPublication.publicationId}/print`,
    );
    await expect(
      currentQuote.getByRole("heading", { name: "对当前报价回应" }),
    ).toBeVisible();
    await expect(
      currentQuote.locator("[data-published-quote-scope]"),
    ).toContainText(v4Scope);
    await expect(
      currentQuote.locator("[data-published-quote-scope]"),
    ).not.toContainText(v1Scope);
    await expect(currentQuote).not.toContainText(v1InternalNote);
    await expect(currentQuote).not.toContainText(v3RejectReason);
    const customerPageContent = await customerPage.content();
    expect(customerPageContent).not.toContain(v1InternalNote);
    expect(customerPageContent).not.toContain(v3RejectReason);
    expect(customerPageContent).not.toContain(reviewerUsername);
    await currentQuote.screenshot({
      path: path.join(screenshotRoot, "09-customer-current-v4.png"),
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${firstQuote.publicationId}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(
      customerPage.locator("[data-quote-print-stale]"),
    ).toBeVisible();
    await expect(
      customerPage.getByRole("heading", {
        name: "该报价链接已不是当前版本",
      }),
    ).toBeVisible();
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "10-customer-old-print-stale.png"),
      fullPage: true,
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${finalPublication.publicationId}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(customerPage.getByText("报价版本 v4")).toBeVisible();
    await expect(customerPage.getByText(v4Scope)).toBeVisible();
    await expect(customerPage.getByText("¥480,000.00")).toBeVisible();
    const printPageContent = await customerPage.content();
    expect(printPageContent).not.toContain(v1InternalNote);
    expect(printPageContent).not.toContain(v3RejectReason);

    const oldResponseRow =
      await ownerPrisma.quotationDraftPublicationResponse.findUniqueOrThrow({
        where: { id: firstResponse.responseId },
        select: {
          id: true,
          publicationId: true,
          projectId: true,
          requirementId: true,
          selectionRunId: true,
          responseType: true,
        },
      });
    expect(oldResponseRow).toEqual({
      id: firstResponse.responseId,
      publicationId: firstQuote.publicationId,
      projectId: fixture.projectId,
      requirementId: requirement.id,
      selectionRunId: selectionRun.id,
      responseType: "ADJUSTMENT_REQUESTED",
    });
    const followUpNote =
      await ownerPrisma.salesFollowUpNote.findFirstOrThrow({
        where: { quoteResponseId: firstResponse.responseId },
        select: {
          id: true,
          quoteResponseId: true,
          quotePublicationId: true,
          note: true,
        },
      });
    expect(followUpNote).toMatchObject({
      quoteResponseId: firstResponse.responseId,
      quotePublicationId: firstQuote.publicationId,
      note: v1InternalNote,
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
    await expect(oldResponseCard).not.toContainText("当前上下文");
    await expect(responseHistory).toContainText("历史回应");
    await oldResponseCard.screenshot({
      path: path.join(screenshotRoot, "11-sales-historical-response.png"),
    });

    await staleQuote.getByLabel("需要调整").check();
    await expect(staleSubmit).toBeEnabled();
    const secondResponsePromise = staleCustomerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await staleSubmit.click();
    const secondResponseHttp = await secondResponsePromise;
    expect(
      secondResponseHttp.status(),
      await secondResponseHttp.text(),
    ).toBe(201);
    const secondResponse = (await secondResponseHttp.json()) as {
      responseId: string;
      publicationId: string;
      version: number;
    };
    expect(secondResponse).toMatchObject({
      publicationId: finalPublication.publicationId,
      version: 4,
    });
    await expect(staleQuote.getByText("已记录：需要调整")).toBeVisible();
    await staleCustomerPage.close();

    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const v4Todo = salesPage.locator(
      `[data-sales-workbench-todo-handoff="${fixture.handoffId}"]`,
    );
    await expect(v4Todo).toBeVisible();
    await expect(v4Todo).toContainText(
      "客户请求调整报价 · 报价 v4",
    );

    const revisionsBeforeConcurrent =
      await ownerPrisma.quotationDraftRevision.count({
        where: { sourcePublicationId: finalPublication.publicationId },
      });
    expect(revisionsBeforeConcurrent).toBe(0);
    const [concurrentA, concurrentB] = await Promise.all([
      salesRequest.post(
        `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            quoteResponseId: secondResponse.responseId,
            quotePublicationId: finalPublication.publicationId,
          },
        },
      ),
      salesRequest.post(
        `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: fixture.projectId,
            handoffId: fixture.handoffId,
            quoteResponseId: secondResponse.responseId,
            quotePublicationId: finalPublication.publicationId,
          },
        },
      ),
    ]);
    expect(
      [200, 201],
      `${await concurrentA.text()} | ${await concurrentB.text()}`,
    ).toContain(concurrentA.status());
    expect([200, 201]).toContain(concurrentB.status());
    const concurrentABody = (await concurrentA.json()) as {
      revisionId: string;
      versionId: string;
      replayed: boolean;
    };
    const concurrentBBody = (await concurrentB.json()) as {
      revisionId: string;
      versionId: string;
      replayed: boolean;
    };
    expect(concurrentABody.revisionId).toBe(concurrentBBody.revisionId);
    expect(concurrentABody.versionId).toBe(concurrentBBody.versionId);
    expect([
      concurrentABody.replayed,
      concurrentBBody.replayed,
    ].sort()).toEqual([false, true]);

    const v4Revision =
      await ownerPrisma.quotationDraftRevision.findUniqueOrThrow({
        where: {
          id: concurrentABody.revisionId,
        },
        select: {
          id: true,
          projectId: true,
          handoffId: true,
          draftId: true,
          sourcePublicationId: true,
          sourceVersionId: true,
          sourceResponseId: true,
        },
      });
    expect(v4Revision).toEqual({
      id: concurrentABody.revisionId,
      projectId: fixture.projectId,
      handoffId: fixture.handoffId,
      draftId: firstQuote.draftId,
      sourcePublicationId: finalPublication.publicationId,
      sourceVersionId: finalDraft.versionId,
      sourceResponseId: secondResponse.responseId,
    });
    expect(
      await ownerPrisma.quotationDraftRevision.count({
        where: { sourceResponseId: secondResponse.responseId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftVersion.count({
        where: { revisionId: concurrentABody.revisionId },
      }),
    ).toBe(1);
    expect(
      await ownerPrisma.quotationDraftVersion.findUniqueOrThrow({
        where: { id: concurrentABody.versionId },
        select: { version: true, status: true, revisionId: true },
      }),
    ).toEqual({
      version: 5,
      status: "DRAFT",
      revisionId: concurrentABody.revisionId,
    });

    const revisionHistory =
      await ownerPrisma.quotationDraftRevision.findMany({
        where: { projectId: fixture.projectId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          sourcePublicationId: true,
          sourceVersionId: true,
          sourceResponseId: true,
          versions: {
            orderBy: { version: "asc" },
            select: {
              id: true,
              version: true,
              status: true,
            },
          },
        },
      });
    expect(revisionHistory).toHaveLength(2);
    expect(revisionHistory[0]).toMatchObject({
      id: revisionCreated.revisionId,
      sourcePublicationId: firstQuote.publicationId,
      sourceVersionId: firstQuote.versionId,
      sourceResponseId: firstResponse.responseId,
    });
    expect(revisionHistory[1]).toMatchObject({
      id: concurrentABody.revisionId,
      sourcePublicationId: finalPublication.publicationId,
      sourceVersionId: finalDraft.versionId,
      sourceResponseId: secondResponse.responseId,
    });

    const staleResponse = await customerContext.request.post(
      `/api/projects/${fixture.projectId}/quote-responses`,
      {
        data: {
          projectId: fixture.projectId,
          publicationId: firstQuote.publicationId,
          responseType: "INTERESTED",
        },
      },
    );
    expect(
      staleResponse.status(),
      await staleResponse.text(),
    ).toBe(409);
    expect(
      await ownerPrisma.quotationDraftPublicationResponse.count({
        where: { publicationId: firstQuote.publicationId },
      }),
    ).toBe(1);

    const quoteSnapshotBeforeDenied = {
      drafts: await ownerPrisma.quotationDraft.count({
        where: { projectId: fixture.projectId },
      }),
      versions: await ownerPrisma.quotationDraftVersion.count({
        where: { draftId: firstQuote.draftId },
      }),
      publications: await ownerPrisma.quotationDraftPublication.count({
        where: { projectId: fixture.projectId },
      }),
      revisions: await ownerPrisma.quotationDraftRevision.count({
        where: { projectId: fixture.projectId },
      }),
    };

    const unauthorizedQuoteRead = await otherSalesContext.request.get(
      `/api/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
    );
    expect(
      unauthorizedQuoteRead.status(),
      await unauthorizedQuoteRead.text(),
    ).toBe(403);
    const unauthorizedRevision = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          quoteResponseId: firstResponse.responseId,
          quotePublicationId: firstQuote.publicationId,
        },
      },
    );
    expect(
      unauthorizedRevision.status(),
      await unauthorizedRevision.text(),
    ).toBe(403);
    const unauthorizedPublish = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote/publish`,
      {
        data: {
          projectId: fixture.projectId,
          handoffId: fixture.handoffId,
          versionId: finalDraft.versionId,
          validUntil: isoAfterDays(14),
        },
      },
    );
    expect(
      unauthorizedPublish.status(),
      await unauthorizedPublish.text(),
    ).toBe(403);
    const unauthorizedFollowUp = await otherSalesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "未授权处理尝试",
          note: "DEMO_MOCK 未授权销售不得处理当前交接",
          quoteResponseId: secondResponse.responseId,
          quotePublicationId: finalPublication.publicationId,
        },
      },
    );
    expect(
      unauthorizedFollowUp.status(),
      await unauthorizedFollowUp.text(),
    ).toBe(403);
    await otherSalesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(otherSalesPage).toHaveURL(/\/admin\/forbidden$/);

    await signIn(customer2Context, customer2Username, customerPassword);
    const secondProjectResponse = await customer2Context.request.post(
      "/api/projects",
      {
        data: {
          name: `DEMO_MOCK 跨项目隔离 ${suffix}`,
          address: "中国广东省广州市 DEMO_MOCK 跨项目隔离地址",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      },
    );
    expect(
      secondProjectResponse.status(),
      await secondProjectResponse.text(),
    ).toBe(201);
    const secondProjectId = (
      (await secondProjectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;

    const crossProjectRevision = await salesRequest.post(
      `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
      {
        data: {
          projectId: secondProjectId,
          handoffId: fixture.handoffId,
          quoteResponseId: secondResponse.responseId,
          quotePublicationId: finalPublication.publicationId,
        },
      },
    );
    expect(
      crossProjectRevision.status(),
      await crossProjectRevision.text(),
    ).toBe(403);
    await customer2Page.goto(
      `/projects/${fixture.projectId}/quotes/${finalPublication.publicationId}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(customer2Page).toHaveURL(/\/admin\/forbidden$/);

    expect(
      {
        drafts: await ownerPrisma.quotationDraft.count({
          where: { projectId: fixture.projectId },
        }),
        versions: await ownerPrisma.quotationDraftVersion.count({
          where: { draftId: firstQuote.draftId },
        }),
        publications: await ownerPrisma.quotationDraftPublication.count({
          where: { projectId: fixture.projectId },
        }),
        revisions: await ownerPrisma.quotationDraftRevision.count({
          where: { projectId: fixture.projectId },
        }),
      },
    ).toEqual(quoteSnapshotBeforeDenied);

    const handoffAfter = await ownerPrisma.salesHandoff.findUniqueOrThrow({
      where: { id: fixture.handoffId },
      select: {
        projectId: true,
        boundRequirementId: true,
        boundSelectionRunId: true,
        assignedToId: true,
      },
    });
    expect(handoffAfter).toEqual({
      projectId: fixture.projectId,
      boundRequirementId: requirement.id,
      boundSelectionRunId: selectionRun.id,
      assignedToId: salesUserId,
    });

    console.log(`QUOTE_REVISION_PROJECT_ID=${fixture.projectId}`);
    console.log(`QUOTE_REVISION_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`QUOTE_REVISION_REQUIREMENT_ID=${requirement.id}`);
    console.log(`QUOTE_REVISION_SELECTION_RUN_ID=${selectionRun.id}`);
    console.log(`QUOTE_REVISION_DRAFT_ID=${firstQuote.draftId}`);
    console.log(`QUOTE_REVISION_V1_VERSION_ID=${firstQuote.versionId}`);
    console.log(`QUOTE_REVISION_V1_PUBLICATION_ID=${firstQuote.publicationId}`);
    console.log(`QUOTE_REVISION_V1_RESPONSE_ID=${firstResponse.responseId}`);
    console.log(`QUOTE_REVISION_V1_NOTE_ID=${followUpNote.id}`);
    console.log(`QUOTE_REVISION_REV1_ID=${revisionCreated.revisionId}`);
    console.log(`QUOTE_REVISION_V3_VERSION_ID=${rejectedDraft.versionId}`);
    console.log(`QUOTE_REVISION_V4_VERSION_ID=${finalDraft.versionId}`);
    console.log(
      `QUOTE_REVISION_V4_PUBLICATION_ID=${finalPublication.publicationId}`,
    );
    console.log(`QUOTE_REVISION_V4_RESPONSE_ID=${secondResponse.responseId}`);
    console.log(`QUOTE_REVISION_REV2_ID=${concurrentABody.revisionId}`);
    console.log(`QUOTE_REVISION_V5_VERSION_ID=${concurrentABody.versionId}`);
    console.log(
      `QUOTE_REVISION_SNAPSHOT=${JSON.stringify(quoteSnapshotBeforeDenied)}`,
    );
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});
