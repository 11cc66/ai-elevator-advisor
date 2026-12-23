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

function dateAfterDays(days: number): string {
  return new Date(
    Date.now() + days * 24 * 60 * 60 * 1000,
  )
    .toISOString()
    .slice(0, 10);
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

test("customer-facing quote note appears only after manual publication and stays with its version", async ({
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
      "test-results/quote-customer-facing-note-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const suffix = Date.now().toString(36).toLowerCase();
  const projectName = `DEMO_MOCK 公开报价说明 ${suffix.toUpperCase()}`;
  const customerUsername = `quote_public_note_customer_${suffix}`;
  const salesUsername = `quote_public_note_sales_${suffix}`;
  const reviewerUsername = `quote_public_note_reviewer_${suffix}`;
  const v1Scope = `DEMO_MOCK 首版公开范围 ${suffix}`;
  const revisedScope = `DEMO_MOCK 修订公开范围 ${suffix}`;
  const customerNote =
    "DEMO_MOCK 客户请求调整安装范围和井道配合。";
  const internalNote =
    "DEMO_MOCK 销售内部跟进备注不得出现在客户页面或公开说明。";
  const firstPublicNote =
    "DEMO_MOCK 公开说明 A：本版报价已重新核对安装费用。";
  const finalPublicNote =
    "DEMO_MOCK 公开说明 B：本版包含设备、安装与井道配合，不含电力增容。";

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
      name: "DEMO_MOCK 公开说明客户",
      password: customerPassword,
      username: customerUsername,
    });
    await assignGlobalRole(ownerPrisma, customerUserId, "CUSTOMER_ACCOUNT");
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 公开说明销售",
      password: salesPassword,
      username: salesUsername,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 公开说明审核员",
      password: salesPassword,
      username: reviewerUsername,
    });

    const customerContext = await createContext();
    const adminContext = await createContext();
    const salesContext = await createContext();
    const reviewerContext = await createContext();
    const customerPage = await customerContext.newPage();
    const salesPage = await salesContext.newPage();
    const reviewerPage = await reviewerContext.newPage();
    for (const page of [customerPage, salesPage, reviewerPage]) {
      page.setDefaultTimeout(30_000);
      page.setDefaultNavigationTimeout(30_000);
    }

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
    const customerQuote = customerPage.locator("#published-quote");
    await expect(customerQuote).toContainText("报价版本 v1");
    await customerQuote.getByLabel("需要调整").check();
    await customerQuote
      .getByLabel("调整说明（可选）")
      .fill(customerNote);
    const adjustmentResponsePromise = customerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/projects/${fixture.projectId}/quote-responses`,
    );
    await customerQuote
      .getByRole("button", { name: "提交当前回应" })
      .click();
    const adjustmentResponse = await adjustmentResponsePromise;
    expect(
      adjustmentResponse.status(),
      await adjustmentResponse.text(),
    ).toBe(201);
    const adjustment = (await adjustmentResponse.json()) as {
      responseId: string;
    };
    await expect(customerQuote).toContainText("已记录：需要调整");

    const internalFollowUp = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/notes`,
      {
        data: {
          projectId: fixture.projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "DEMO_MOCK 已联系客户",
          note: internalNote,
          quoteResponseId: adjustment.responseId,
          quotePublicationId: initialQuote.publicationId,
        },
      },
    );
    expect(
      internalFollowUp.status(),
      await internalFollowUp.text(),
    ).toBe(201);

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}&quoteResponseId=${adjustment.responseId}#customer-quote-response`,
      { waitUntil: "networkidle" },
    );
    const responseSection = salesPage.locator("#customer-quote-response");
    await expect(responseSection).toContainText("客户原回应：需要调整");
    const revisionPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/revisions`,
    );
    await responseSection
      .getByRole("button", { name: "创建修订草稿" })
      .click();
    const revisionResponse = await revisionPromise;
    expect(revisionResponse.status(), await revisionResponse.text()).toBe(
      201,
    );
    const revision = (await revisionResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(revision.version).toBe(2);
    await expect(
      salesPage.locator("[data-quote-revision-existing]"),
    ).toBeVisible();

    const draftForm = salesPage.locator("#quote-draft-form form");
    const noteField = draftForm.locator(
      'textarea[name="customerFacingNote"]',
    );
    await expect(noteField).toBeVisible();
    await expect(noteField).toHaveValue("");
    await expect(noteField).toHaveAttribute("maxlength", "300");
    await draftForm
      .locator('textarea[name="scope"]')
      .fill(revisedScope);
    await draftForm
      .locator('input[name="INSTALLATIONAmount"]')
      .fill("65000.00");
    await noteField.fill(firstPublicNote);

    const saveNotePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote`,
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const saveNoteResponse = await saveNotePromise;
    expect(
      saveNoteResponse.status(),
      await saveNoteResponse.text(),
    ).toBe(201);
    const savedWithNote = (await saveNoteResponse.json()) as {
      versionId: string;
      version: number;
      replayed: boolean;
    };
    expect(savedWithNote).toMatchObject({
      version: 3,
      replayed: false,
    });
    const savedRequestHeaders = saveNoteResponse.request().headers();
    const savedRequestBody = saveNoteResponse.request().postDataJSON() as Record<
      string,
      unknown
    >;
    expect(savedRequestBody.customerFacingNote).toBe(firstPublicNote);

    const replayedSave = await salesContext.request.post(
      `/api/admin/sales/${fixture.handoffId}/quote`,
      {
        headers: {
          "X-Request-Id": savedRequestHeaders["x-request-id"] ?? "",
        },
        data: savedRequestBody,
      },
    );
    expect(
      replayedSave.status(),
      await replayedSave.text(),
    ).toBe(200);
    await expect(replayedSave.json()).resolves.toMatchObject({
      versionId: savedWithNote.versionId,
      version: 3,
      replayed: true,
    });

    await salesPage.reload({ waitUntil: "networkidle" });
    const reloadedNoteField = salesPage.locator(
      '#quote-draft-form textarea[name="customerFacingNote"]',
    );
    await expect(reloadedNoteField).toHaveValue(firstPublicNote);
    await reloadedNoteField.fill("");
    const clearNotePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote`,
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const clearNoteResponse = await clearNotePromise;
    expect(
      clearNoteResponse.status(),
      await clearNoteResponse.text(),
    ).toBe(201);
    const clearedVersion = (await clearNoteResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(clearedVersion.version).toBe(4);

    await salesPage.reload({ waitUntil: "networkidle" });
    const clearedField = salesPage.locator(
      '#quote-draft-form textarea[name="customerFacingNote"]',
    );
    await expect(clearedField).toHaveValue("");
    await clearedField.fill(finalPublicNote);
    const finalSavePromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote`,
    );
    await salesPage
      .getByRole("button", { name: "保存为新版本" })
      .click();
    const finalSaveResponse = await finalSavePromise;
    expect(
      finalSaveResponse.status(),
      await finalSaveResponse.text(),
    ).toBe(201);
    const finalDraft = (await finalSaveResponse.json()) as {
      versionId: string;
      version: number;
    };
    expect(finalDraft.version).toBe(5);

    await salesPage.reload({ waitUntil: "networkidle" });
    const submitPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/submit`,
    );
    await salesPage
      .getByRole("button", { name: "提交内部审核" })
      .click();
    const submitResponse = await submitPromise;
    expect(submitResponse.status(), await submitResponse.text()).toBe(200);

    await reviewerPage.goto("/admin/quote-reviews", {
      waitUntil: "networkidle",
    });
    const reviewCard = reviewerPage
      .locator("article")
      .filter({
        has: reviewerPage.getByRole("heading", { name: projectName }),
      })
      .filter({ hasText: "报价 v5" });
    await expect(reviewCard).toBeVisible();
    await reviewCard
      .getByRole("link", { name: "查看并发起审核" })
      .click();
    await expect(reviewerPage).toHaveURL(
      new RegExp(
        `/admin/quote-reviews/.+\\?projectId=${encodeURIComponent(
          fixture.projectId,
        )}$`,
      ),
    );
    const reviewVersionId = decodeURIComponent(
      new URL(reviewerPage.url()).pathname.split("/").filter(Boolean).at(-1) ??
        "",
    );
    expect(reviewVersionId).toBe(finalDraft.versionId);
    await expect(
      reviewerPage.locator(
        "[data-quote-review-customer-facing-note-value]",
      ),
    ).toContainText(finalPublicNote);
    const reviewerHtml = await reviewerPage.content();
    expect(reviewerHtml).not.toContain(customerNote);
    expect(reviewerHtml).not.toContain(internalNote);
    await reviewerPage.screenshot({
      path: path.join(screenshotRoot, "02-reviewer-pending-note.png"),
      fullPage: true,
    });

    const approvePromise = reviewerPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/quote-reviews/${reviewVersionId}`,
    );
    await reviewerPage
      .getByRole("button", { name: "审核通过" })
      .click();
    const approveResponse = await approvePromise;
    expect(approveResponse.status(), await approveResponse.text()).toBe(200);

    await customerPage.goto(
      `/projects/${fixture.projectId}#published-quote`,
      { waitUntil: "networkidle" },
    );
    const beforePublishQuote = customerPage.locator("#published-quote");
    await expect(beforePublishQuote).toContainText("报价版本 v1");
    await expect(beforePublishQuote).toContainText(v1Scope);
    await expect(
      beforePublishQuote.locator(
        "[data-published-quote-customer-facing-note]",
      ),
    ).toHaveCount(0);
    const beforePublishHtml = await customerPage.content();
    expect(beforePublishHtml).not.toContain(finalPublicNote);
    expect(beforePublishHtml).not.toContain(internalNote);
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "03-customer-before-publish.png"),
      fullPage: true,
    });

    await salesPage.goto(
      `/admin/sales/${fixture.handoffId}/quote?projectId=${fixture.projectId}`,
      { waitUntil: "networkidle" },
    );
    await expect(
      salesPage.getByRole("heading", { name: "发布给客户" }),
    ).toBeVisible();
    await salesPage
      .locator('input[name="validUntil"]')
      .fill(dateAfterDays(14));
    const publishPromise = salesPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/sales/${fixture.handoffId}/quote/publish`,
    );
    await salesPage
      .getByRole("button", { name: "确认发布给客户" })
      .click();
    const publishResponse = await publishPromise;
    expect(publishResponse.status(), await publishResponse.text()).toBe(200);
    const publication = (await publishResponse.json()) as {
      publicationId: string;
    };
    await expect(
      salesPage.getByRole("heading", { name: "报价已发布" }),
    ).toBeVisible();

    await customerPage.reload({ waitUntil: "networkidle" });
    const publishedQuote = customerPage.locator("#published-quote");
    await expect(publishedQuote).toContainText("报价版本 v5");
    await expect(publishedQuote).toContainText(revisedScope);
    const noteCard = publishedQuote.locator(
      "[data-published-quote-customer-facing-note]",
    );
    await expect(noteCard).toBeVisible();
    await expect(noteCard).toContainText(finalPublicNote);
    await expect(noteCard).not.toContainText(customerNote);
    await expect(noteCard).not.toContainText(internalNote);
    const changeSummary = publishedQuote.locator(
      '[data-customer-quote-change="READY"]',
    );
    await expect(changeSummary).toBeVisible();
    await expect(changeSummary).toContainText(
      "来源发布版本 v1 → 当前已发布版本 v5",
    );
    await expect(
      changeSummary.locator(
        '[data-customer-quote-scope-change="CHANGED"]',
      ),
    ).toBeVisible();
    await expect(
      changeSummary.locator(
        '[data-customer-quote-total-change="CHANGED"]',
      ),
    ).toBeVisible();
    const customerAfterPublishHtml = await customerPage.content();
    expect(customerAfterPublishHtml).not.toContain(internalNote);
    await customerPage.screenshot({
      path: path.join(screenshotRoot, "04-customer-published-note-and-diff.png"),
      fullPage: true,
    });

    await customerPage.goto(
      `/projects/${fixture.projectId}/quotes/${publication.publicationId}/print`,
      { waitUntil: "networkidle" },
    );
    await expect(customerPage.getByText("报价版本 v5")).toBeVisible();
    await expect(customerPage.getByText(revisedScope)).toBeVisible();
    await expect(
      customerPage.locator(
        "[data-published-quote-customer-facing-note]",
      ),
    ).toHaveCount(0);
    expect(await customerPage.content()).not.toContain(finalPublicNote);

    const versions = await ownerPrisma.quotationDraftVersion.findMany({
      where: { draftId: initialQuote.draftId },
      orderBy: { version: "asc" },
      select: {
        id: true,
        version: true,
        status: true,
        scope: true,
        customerFacingNote: true,
        requestPayload: true,
        publication: { select: { id: true } },
      },
    });
    expect(versions.map((version) => version.version)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(versions.map((version) => version.status)).toEqual([
      "INTERNAL_REVIEW_APPROVED",
      "SUPERSEDED",
      "SUPERSEDED",
      "SUPERSEDED",
      "INTERNAL_REVIEW_APPROVED",
    ]);
    expect(versions.map((version) => version.customerFacingNote)).toEqual([
      null,
      null,
      firstPublicNote,
      null,
      finalPublicNote,
    ]);
    expect(
      versions.map((version) =>
        Object.prototype.hasOwnProperty.call(
          version.requestPayload as Record<string, unknown>,
          "customerFacingNote",
        ),
      ),
    ).toEqual([false, false, true, false, true]);
    expect(versions[0]?.publication?.id).toBe(
      initialQuote.publicationId,
    );
    expect(versions[4]?.publication?.id).toBe(publication.publicationId);
    expect(versions[4]?.scope).toBe(revisedScope);

    const responses =
      await ownerPrisma.quotationDraftPublicationResponse.findMany({
        where: { publicationId: initialQuote.publicationId },
        select: { adjustmentNote: true },
      });
    expect(responses).toEqual([{ adjustmentNote: customerNote }]);
    const followUps = await ownerPrisma.salesFollowUpNote.findMany({
      where: {
        quoteResponseId: adjustment.responseId,
        quotePublicationId: initialQuote.publicationId,
      },
      select: { note: true },
    });
    expect(followUps).toEqual([{ note: internalNote }]);
    await expect(
      ownerPrisma.$executeRaw`
        UPDATE public."quotation_draft_version"
        SET "customerFacingNote" = ${"篡改后的公开说明"}
        WHERE "id" = ${finalDraft.versionId}
      `,
    ).rejects.toThrow(/immutable/i);

    console.log(`PUBLIC_NOTE_PROJECT_ID=${fixture.projectId}`);
    console.log(`PUBLIC_NOTE_HANDOFF_ID=${fixture.handoffId}`);
    console.log(`PUBLIC_NOTE_SOURCE_VERSION_ID=${initialQuote.versionId}`);
    console.log(`PUBLIC_NOTE_V5_VERSION_ID=${finalDraft.versionId}`);
    console.log(
      `PUBLIC_NOTE_V5_PUBLICATION_ID=${publication.publicationId}`,
    );
    console.log(`PUBLIC_NOTE_REPLAY_STATUS=${replayedSave.status()}`);
  } finally {
    await ownerPrisma.$disconnect();
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});
