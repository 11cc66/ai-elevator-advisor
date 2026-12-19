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

async function openProjectPage(
  page: Page,
  projectId: string,
  hash?: string,
): Promise<void> {
  const query = `e2e=${Date.now()}`;
  const fragment = hash ? `#${hash}` : "";
  await page.goto(`/projects/${projectId}?${query}${fragment}`, {
    waitUntil: "networkidle",
  });
}

async function createSyntheticUser(
  ownerPrisma: PrismaClient,
  input: {
    name: string;
    password: string;
    username: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@dev.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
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
    username: string;
  },
): Promise<string> {
  const userId = await createSyntheticUser(ownerPrisma, {
    name: "DEMO_MOCK 报价打印隔离客户",
    password: input.password,
    username: input.username,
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

function quoteLines(amountMultiplier = 1) {
  return [
    {
      category: "EQUIPMENT",
      description: "DEMO_MOCK 电梯设备",
      amountYuan: (420_000 * amountMultiplier).toFixed(2),
    },
    {
      category: "INSTALLATION",
      description: "DEMO_MOCK 安装工程",
      amountYuan: (60_000 * amountMultiplier).toFixed(2),
    },
    {
      category: "CIVIL_SHAFT",
      description: "DEMO_MOCK 土建井道",
      amountYuan: (30_000 * amountMultiplier).toFixed(2),
    },
    {
      category: "TAX",
      description: "DEMO_MOCK 税费",
      amountYuan: (10_000 * amountMultiplier).toFixed(2),
    },
  ];
}

async function saveSubmitReviewAndPublishQuote(input: {
  request: APIRequestContext;
  projectId: string;
  handoffId: string;
  salesUsername: string;
  salesPassword: string;
  reviewerUsername: string;
  customerPassword: string;
  scope: string;
  validUntil: string;
  amountMultiplier?: number;
}): Promise<{ draftVersionId: string; publicationId: string }> {
  const draftResponse = await input.request.post(
    `/api/admin/sales/${input.handoffId}/quote`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        scope: input.scope,
        lines: quoteLines(input.amountMultiplier),
      },
    },
  );
  expect(
    draftResponse.status(),
    await draftResponse.text(),
  ).toBe(201);
  const draftVersionId = (
    (await draftResponse.json()) as { versionId: string }
  ).versionId;

  const submitResponse = await input.request.post(
    `/api/admin/sales/${input.handoffId}/quote/submit`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        draftVersionId,
      },
    },
  );
  expect(
    submitResponse.status(),
    await submitResponse.text(),
  ).toBe(200);

  await signOut(input.request);
  await signIn(
    input.request,
    input.reviewerUsername,
    input.customerPassword,
  );
  const reviewResponse = await input.request.post(
    `/api/admin/quote-reviews/${draftVersionId}`,
    {
      data: {
        projectId: input.projectId,
        versionId: draftVersionId,
        decision: "APPROVED",
      },
    },
  );
  expect(
    reviewResponse.status(),
    await reviewResponse.text(),
  ).toBe(200);

  await signOut(input.request);
  await signIn(
    input.request,
    input.salesUsername,
    input.salesPassword,
  );
  const publishResponse = await input.request.post(
    `/api/admin/sales/${input.handoffId}/quote/publish`,
    {
      data: {
        projectId: input.projectId,
        handoffId: input.handoffId,
        versionId: draftVersionId,
        validUntil: input.validUntil,
      },
    },
  );
  expect(
    publishResponse.status(),
    await publishResponse.text(),
  ).toBe(200);
  const publicationId = (
    (await publishResponse.json()) as { publicationId: string }
  ).publicationId;

  return { draftVersionId, publicationId };
}

test("customer published quote print view is current, read-only, and isolated", async ({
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
      "test-results/customer-quote-print",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const quoteReadFunction = "app_get_customer_quote_publication_v1";
  const offlineQuoteReadFunction =
    "app_get_customer_quote_publication_v1_e2e_quote_print_offline";
  let quoteFunctionRenamed = false;
  let quoteRespondRemoved = false;
  let customerRoleId: string | null = null;

  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 客户报价打印 ${suffix}`;
  const reviewerUsername = `quote_print_reviewer_${suffix.toLowerCase()}`;

  try {
    const salesUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 报价打印审核员",
      password: customerPassword,
      username: reviewerUsername,
    });

    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 报价打印地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as {
        project: { id: string; name: string; projectCode: string };
      }
    ).project.id;
    const projectRecord = await ownerPrisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { name: true, projectCode: true },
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
    expect(messageResponse.status(), await messageResponse.text()).toBe(201);
    const requirement = (
      (await messageResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement;
    const firstConfirmResponse = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirement.version } },
    );
    expect(
      firstConfirmResponse.status(),
      await firstConfirmResponse.text(),
    ).toBe(200);
    const firstRequirementVersion = (
      (await firstConfirmResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const firstSelectionResponse = await page.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion: firstRequirementVersion } },
    );
    expect(
      firstSelectionResponse.status(),
      await firstSelectionResponse.text(),
    ).toBe(201);
    const firstHandoffResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 首版报价交接。",
          budgetConcern: "DEMO_MOCK 确认设备预算。",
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

    await openProjectPage(page, projectId);
    await expect(page.locator("[data-quote-print-link]")).toHaveCount(0);
    await expect(page.getByText("已发布报价")).toHaveCount(0);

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
      {
        data: {
          projectId,
          handoffId: firstHandoffId,
          salesUserId: salesUser.id,
        },
      },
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
    const firstValidUntil = new Date(Date.now() + 20_000);
    const firstQuote = await saveSubmitReviewAndPublishQuote({
      request: page.request,
      projectId,
      handoffId: firstHandoffId,
      salesUsername,
      salesPassword,
      reviewerUsername,
      customerPassword,
      scope: "DEMO_MOCK 首版客户报价公开范围。",
      validUntil: firstValidUntil.toISOString(),
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await openProjectPage(page, projectId, "published-quote");
    const printLink = page.locator("[data-quote-print-link]");
    await expect(printLink).toBeVisible();
    await expect(printLink).toHaveAttribute(
      "href",
      `/projects/${projectId}/quotes/${firstQuote.publicationId}/print`,
    );

    customerRoleId = (
      await ownerPrisma.role.findUniqueOrThrow({
        where: { code: "CUSTOMER" },
        select: { id: true },
      })
    ).id;
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRoleId,
        permissionCode: "quote.respond",
      },
    });
    quoteRespondRemoved = true;
    await openProjectPage(page, projectId, "published-quote");
    await expect(printLink).toBeVisible();
    await expect(
      page.getByRole("button", { name: "提交当前回应" }),
    ).toHaveCount(0);

    await printLink.click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/quotes/${firstQuote.publicationId}/print$`,
      ),
    );
    await expect(
      page.getByRole("heading", { name: "客户报价单" }),
    ).toBeVisible();
    await expect(page.getByText("DEMO_MOCK · 客户可见报价")).toBeVisible();
    await expect(page.getByText("报价版本 v1")).toBeVisible();
    await expect(
      page.locator("[data-quote-print-project-name]"),
    ).toHaveText(projectRecord.name);
    await expect(
      page.locator("[data-quote-print-project-code]"),
    ).toHaveText(projectRecord.projectCode);
    await expect(
      page.locator("[data-quote-print-publication-id]"),
    ).toHaveText(firstQuote.publicationId);
    await expect(
      page.getByText("DEMO_MOCK 首版客户报价公开范围。"),
    ).toBeVisible();
    await expect(page.getByText("DEMO_MOCK 电梯设备")).toBeVisible();
    await expect(page.getByText("¥420,000.00")).toBeVisible();
    await expect(page.getByText("¥520,000.00")).toBeVisible();
    await expect(
      page.locator("[data-quote-print-total]"),
    ).toHaveAttribute("data-quote-print-total", "52000000");
    await expect(
      page.getByRole("button", { name: "提交当前回应" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "01-quote-print-screen.png"),
      fullPage: true,
    });

    await page.emulateMedia({ media: "print" });
    await expect(
      page.getByRole("button", { name: "打印 / 另存为 PDF" }),
    ).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "客户报价单" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "02-quote-print-media.png"),
      fullPage: true,
    });
    await page.emulateMedia({ media: "screen" });

    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: customerRoleId,
          permissionCode: "quote.respond",
        },
      },
      create: {
        roleId: customerRoleId,
        permissionCode: "quote.respond",
      },
      update: {},
    });
    quoteRespondRemoved = false;

    const waitMs = firstValidUntil.getTime() - Date.now() + 1_000;
    if (waitMs > 0) {
      await page.waitForTimeout(waitMs);
    }
    await openProjectPage(page, projectId, "published-quote");
    await expect(
      page.locator("#published-quote").getByText("已过期", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(printLink).toBeVisible();
    await printLink.click();
    await expect(
      page.locator("[data-quote-print-expired]"),
    ).toContainText("已过期");

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${quoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${offlineQuoteReadFunction}`,
    );
    quoteFunctionRenamed = true;
    await openProjectPage(page, projectId);
    await expect(page.getByText("报价暂不可用")).toBeVisible();
    await expect(page.locator("[data-quote-print-link]")).toHaveCount(0);
    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineQuoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${quoteReadFunction}`,
    );
    quoteFunctionRenamed = false;

    const changedRequirementResponse = await page.request.patch(
      `/api/projects/${projectId}/requirements`,
      { data: { floorCount: 9 } },
    );
    expect(
      changedRequirementResponse.status(),
      await changedRequirementResponse.text(),
    ).toBe(200);
    const changedRequirement = (
      (await changedRequirementResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement;
    const secondConfirmResponse = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: changedRequirement.version } },
    );
    expect(
      secondConfirmResponse.status(),
      await secondConfirmResponse.text(),
    ).toBe(200);
    const secondRequirementVersion = (
      (await secondConfirmResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const secondSelectionResponse = await page.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion: secondRequirementVersion } },
    );
    expect(
      secondSelectionResponse.status(),
      await secondSelectionResponse.text(),
    ).toBe(201);
    const secondHandoffResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 第二版报价交接。",
          budgetConcern: "DEMO_MOCK 复核更新后的预算。",
        },
      },
    );
    expect(
      secondHandoffResponse.status(),
      await secondHandoffResponse.text(),
    ).toBe(201);
    const secondHandoffId = (
      (await secondHandoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const secondAssignmentResponse = await page.request.post(
      "/api/admin/sales/assignments",
      {
        data: {
          projectId,
          handoffId: secondHandoffId,
          salesUserId: salesUser.id,
        },
      },
    );
    expect(
      [200, 201],
      await secondAssignmentResponse.text(),
    ).toContain(secondAssignmentResponse.status());

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const secondQuote = await saveSubmitReviewAndPublishQuote({
      request: page.request,
      projectId,
      handoffId: secondHandoffId,
      salesUsername,
      salesPassword,
      reviewerUsername,
      customerPassword,
      scope: "DEMO_MOCK 第二版客户报价公开范围。",
      validUntil: new Date(
        Date.now() + 14 * 24 * 60 * 60 * 1000,
      ).toISOString(),
      amountMultiplier: 1.1,
    });
    expect(secondQuote.publicationId).not.toBe(firstQuote.publicationId);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await openProjectPage(page, projectId, "published-quote");
    await expect(printLink).toHaveAttribute(
      "href",
      `/projects/${projectId}/quotes/${secondQuote.publicationId}/print`,
    );
    await expect(
      page.getByText("DEMO_MOCK 第二版客户报价公开范围。"),
    ).toBeVisible();

    const staleUrl =
      `/projects/${projectId}/quotes/${firstQuote.publicationId}/print`;
    await page.goto(staleUrl);
    await expect(page.locator("[data-quote-print-stale]")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "该报价链接已不是当前版本",
      }),
    ).toBeVisible();
    await expect(
      page.getByText("DEMO_MOCK 首版客户报价公开范围。"),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "客户报价单" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "03-stale-quote-link.png"),
      fullPage: true,
    });

    const currentPrintUrl =
      `/projects/${projectId}/quotes/${secondQuote.publicationId}/print`;
    await page.goto(currentPrintUrl);
    await expect(page.getByText("报价版本 v1")).toBeVisible();
    await expect(
      page.locator("[data-quote-print-project-name]"),
    ).toHaveText(projectRecord.name);
    await expect(
      page.locator("[data-quote-print-project-code]"),
    ).toHaveText(projectRecord.projectCode);
    await expect(
      page.locator("[data-quote-print-publication-id]"),
    ).toHaveText(secondQuote.publicationId);
    await expect(
      page.getByText("DEMO_MOCK 第二版客户报价公开范围。"),
    ).toBeVisible();
    await expect(
      page.locator("[data-quote-print-expired]"),
    ).toHaveCount(0);
    const samplePdfPath = path.join(
      screenshotRoot,
      "customer-quote-print-a4.pdf",
    );
    await page.emulateMedia({ media: null });
    await page.pdf({
      path: samplePdfPath,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
    });
    await page.emulateMedia({ media: "screen" });
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "04-current-quote-identification.png",
      ),
      fullPage: true,
    });
    console.log(`QUOTE_PRINT_SAMPLE_PDF=${samplePdfPath}`);

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const secondaryCustomerResponse = await page.request.post(
      "/api/admin/customers",
      {
        data: {
          organizationName: `DEMO_MOCK 报价打印隔离客户 ${suffix}`,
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
          name: `DEMO_MOCK 报价打印隔离项目 ${suffix}`,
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
    const secondaryUsername =
      `quote_print_secondary_${suffix.toLowerCase()}`;
    await createCustomerUser(ownerPrisma, {
      password: customerPassword,
      projectId: secondaryProjectId,
      username: secondaryUsername,
    });

    await signOut(page.request);
    await signIn(page.request, secondaryUsername, customerPassword);
    await openProjectPage(page, secondaryProjectId);
    await expect(page.locator("[data-quote-print-link]")).toHaveCount(0);
    await page.goto(currentPrintUrl);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await expect(
      page.getByText("DEMO_MOCK 第二版客户报价公开范围。"),
    ).toHaveCount(0);

    console.log(`QUOTE_PRINT_PROJECT_ID=${projectId}`);
    console.log(`QUOTE_PRINT_FIRST_PUBLICATION_ID=${firstQuote.publicationId}`);
    console.log(
      `QUOTE_PRINT_SECOND_PUBLICATION_ID=${secondQuote.publicationId}`,
    );
    console.log(`QUOTE_PRINT_REVIEWER_USERNAME=${reviewerUsername}`);
    console.log(`QUOTE_PRINT_SECONDARY_USERNAME=${secondaryUsername}`);
  } finally {
    if (quoteFunctionRenamed) {
      await ownerPrisma.$executeRawUnsafe(
        `ALTER FUNCTION sales_command.${offlineQuoteReadFunction}(jsonb,bytea,text,text) RENAME TO ${quoteReadFunction}`,
      );
    }
    if (quoteRespondRemoved && customerRoleId) {
      await ownerPrisma.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRoleId,
            permissionCode: "quote.respond",
          },
        },
        create: {
          roleId: customerRoleId,
          permissionCode: "quote.respond",
        },
        update: {},
      });
    }
    await ownerPrisma.$disconnect();
  }
});
