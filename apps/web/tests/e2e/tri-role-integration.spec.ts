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

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createSyntheticPdf(): Buffer {
  const lines = [
    "Project: Guangzhou old-building elevator supplement",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    "External installation: Allowed",
    "Document: Synthetic checklist supplement",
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
    name: "DEMO_MOCK 隔离客户",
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

async function expectNextAction(
  page: Page,
  actionId: string,
): Promise<void> {
  await expect(
    page.locator(`[data-customer-next-action="${actionId}"]`),
  ).toBeVisible();
}

test("three-role Guangzhou project integration", async ({ page }) => {
  test.setTimeout(900_000);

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
      "test-results/tri-role-integration",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const salesUser = await ownerPrisma.user.findFirstOrThrow({
    where: { username: salesUsername.toLowerCase() },
    select: { id: true },
  });
  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 广州旧楼三角色联调 ${suffix}`;
  const checklistLabel = `DEMO_MOCK 结构补充图 ${suffix}`;
  const reviewerUsername = `tri_reviewer_${suffix.toLowerCase()}`;
  const secondaryCustomerUsername =
    `tri_customer_other_${suffix.toLowerCase()}`;

  try {
    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 三角色联调地址",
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
    await page.waitForLoadState("networkidle");
    await expectNextAction(page, "customer-start-requirement");
    const startAdvisorLink = page
      .locator('[data-customer-next-action="customer-start-requirement"]')
      .getByRole("link", { name: "开始需求对话" });
    await expect(startAdvisorLink).toHaveAttribute(
      "href",
      `/projects/${projectId}/advisor`,
    );
    await page.goto(
      (await startAdvisorLink.getAttribute("href")) ??
        `/projects/${projectId}/advisor`,
    );
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );
    await page.waitForLoadState("networkidle");
    const conversationResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/advisor/conversations`,
        ),
    );
    await page.getByRole("button", { name: "开始需求对话" }).click();
    const conversationResponse = await conversationResponsePromise;
    expect(conversationResponse.status()).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as {
        conversation: { id: string };
      }
    ).conversation.id;
    await page.goto(
      `/projects/${projectId}/advisor/${conversationId}`,
    );
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill(
        "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
      );
    const messageResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page.getByRole("button", { name: "发送", exact: true }).click();
    expect((await messageResponse).status()).toBe(201);
    await expect(page.getByText("Mock AI 已更新结构化需求。")).toBeVisible();
    const confirmRequirementResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page.getByRole("button", { name: "确认需求" }).click();
    expect((await confirmRequirementResponse).status()).toBe(200);
    await expect(
      page.getByRole("button", { name: "需求已确认" }),
    ).toBeVisible();
    const selectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page.getByRole("button", { name: "生成初步方案" }).click();
    expect((await selectionResponsePromise).status()).toBe(201);
    await page.goto(`/projects/${projectId}`);
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
    await expect(page.getByText("初步推荐历史")).toBeVisible();
    await expectNextAction(page, "customer-submit-handoff");
    const handoffLink = page
      .locator('[data-customer-next-action="customer-submit-handoff"]')
      .getByRole("link", { name: "填写销售交接" });
    await expect(handoffLink).toHaveAttribute("href", "#sales-handoff");
    await page.goto(`/projects/${projectId}#sales-handoff`);
    await page
      .locator('textarea[name="summary"]')
      .fill("DEMO_MOCK 广州旧楼确认需求和初步方案，请销售继续跟进。");
    await page
      .locator('textarea[name="budgetConcern"]')
      .fill("DEMO_MOCK 请销售确认预算范围。");
    const handoffResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await page.getByRole("button", { name: "提交销售交接" }).click();
    const handoffResponse = await handoffResponsePromise;
    expect(handoffResponse.status()).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;
    await page.goto(`/projects/${projectId}`);
    await page.screenshot({
      path: path.join(screenshotRoot, "01-customer-handoff.png"),
      fullPage: true,
    });

    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 三角色报价审核员",
      password: customerPassword,
      username: reviewerUsername,
    });

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const qualified = await ownerPrisma.userRole.findFirst({
      where: {
        userId: salesUser.id,
        roleId: qualificationRole.id,
        scope: "GLOBAL",
        projectId: null,
      },
      select: { id: true },
    });
    if (!qualified) {
      const qualificationResponse = await page.request.post(
        "/api/admin/sales/qualifications",
        { data: { salesUserId: salesUser.id } },
      );
      expect(
        qualificationResponse.status(),
        await qualificationResponse.text(),
      ).toBe(201);
    }
    await page.goto("/admin/sales");
    const pendingAssignment = page.locator("article").filter({
      has: page.getByRole("heading", { name: projectName }),
    });
    await expect(pendingAssignment).toBeVisible();
    await pendingAssignment
      .locator('select[name="salesUserId"]')
      .selectOption(salesUser.id);
    await pendingAssignment
      .getByRole("button", { name: "确认分配" })
      .click();
    await expect(page.getByText("销售分配已完成。")).toBeVisible();
    const reviewerAssignment = await page.request.post(
      `/api/admin/projects/${projectId}/reviewers`,
      {
        data: {
          reviewerRole: "QUOTE_REVIEWER",
          userId: reviewerUserId,
        },
      },
    );
    expect(
      reviewerAssignment.status(),
      await reviewerAssignment.text(),
    ).toBe(201);
    await page.screenshot({
      path: path.join(screenshotRoot, "02-admin-assignment.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales");
    const handoffSection = page.locator(`#sales-handoff-${handoffId}`);
    await expect(handoffSection).toBeVisible();
    const quoteDraftLink = handoffSection.getByRole("link", {
      name: "打开报价草稿",
    });
    await page.goto(
      (await quoteDraftLink.getAttribute("href")) ??
        `/admin/sales/${handoffId}/quote?projectId=${projectId}`,
    );
    await expect(page).toHaveURL(
      new RegExp(
        `/admin/sales/${handoffId}/quote\\?projectId=${projectId}$`,
      ),
    );
    await page
      .locator('textarea[name="scope"]')
      .fill("DEMO_MOCK 广州旧楼设备、安装、井道和税费范围。");
    await page
      .locator('input[name="EQUIPMENTDescription"]')
      .fill("DEMO_MOCK 电梯设备");
    await page.locator('input[name="EQUIPMENTAmount"]').fill("420000.00");
    await page
      .locator('input[name="INSTALLATIONDescription"]')
      .fill("DEMO_MOCK 安装工程");
    await page
      .locator('input[name="INSTALLATIONAmount"]')
      .fill("60000.00");
    await page
      .locator('input[name="CIVIL_SHAFTDescription"]')
      .fill("DEMO_MOCK 土建井道");
    await page
      .locator('input[name="CIVIL_SHAFTAmount"]')
      .fill("30000.00");
    await page.locator('input[name="TAXDescription"]').fill("DEMO_MOCK 税费");
    await page.locator('input[name="TAXAmount"]').fill("10000.00");
    const saveDraft = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/sales/${handoffId}/quote`),
    );
    await page.getByRole("button", { name: "保存为新版本" }).click();
    expect((await saveDraft).status()).toBe(201);
    await expect(page.getByText(/服务端已核算并保存报价草稿/)).toBeVisible();
    const submitReview = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/admin/sales/${handoffId}/quote/submit`),
    );
    await page.getByRole("button", { name: "提交内部审核" }).click();
    expect((await submitReview).status()).toBe(200);
    await expect(page.getByText(/已提交内部审核/)).toBeVisible();

    await signOut(page.request);
    await signIn(page.request, reviewerUsername, customerPassword);
    await page.goto("/admin/quote-reviews");
    const reviewCard = page.locator("article").filter({
      has: page.getByRole("heading", { name: projectName }),
    });
    await expect(reviewCard).toBeVisible();
    const reviewLink = reviewCard.getByRole("link", {
      name: "查看并发起审核",
    });
    await page.goto((await reviewLink.getAttribute("href")) ?? "/admin/quote-reviews");
    const reviewResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/api/admin/quote-reviews/"),
    );
    await page.getByRole("button", { name: "审核通过" }).click();
    expect((await reviewResponsePromise).status()).toBe(200);
    await page.goto("/admin/quote-reviews?result=approved");
    await expect(page).toHaveURL(/\/admin\/quote-reviews\?result=approved$/);
    await expect(page.getByText("报价版本已通过内部审核并锁定。")).toBeVisible();

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto(
      `/admin/sales/${handoffId}/quote?projectId=${projectId}`,
    );
    await expect(page.getByRole("heading", { name: "发布给客户" })).toBeVisible();
    await page.getByLabel("报价有效期").fill(
      new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10),
    );
    const publishResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${handoffId}/quote/publish`,
        ),
    );
    await page.getByRole("button", { name: "确认发布给客户" }).click();
    expect((await publishResponse).status()).toBe(200);
    await expect(page.getByText("报价已发布，客户现在可在自己的项目页查看。")).toBeVisible();

    await page.goto(`/admin/sales#sales-appointment-${handoffId}`);
    await page.waitForLoadState("networkidle");
    const appointmentSection = page.locator(
      `#sales-appointment-${handoffId}`,
    );
    await appointmentSection
      .locator('input[name="proposedAt"]')
      .fill(
        new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 16),
      );
    const appointmentProposal = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${handoffId}/survey-appointments`,
        ),
    );
    await appointmentSection
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    expect((await appointmentProposal).status()).toBe(201);
    await expect(
      page.getByText("勘察预约提案已发出，等待客户确认。"),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "03-sales-published-and-proposed.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-confirm-appointment");
    const appointmentActionLink = page
      .locator('[data-customer-next-action="customer-confirm-appointment"]')
      .getByRole("link", { name: "查看并回应预约" });
    await expect(appointmentActionLink).toHaveAttribute(
      "href",
      "#survey-appointment",
    );
    await page.goto(`/projects/${projectId}#survey-appointment`);
    const appointmentResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/survey-appointments/") &&
        response.url().endsWith("/responses"),
    );
    await page.getByRole("button", { name: "提交确认" }).click();
    expect((await appointmentResponse).status()).toBe(201);
    await expect(page.getByText("勘察预约已确认。")).toBeVisible();

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-respond-quote");
    const quoteActionLink = page
      .locator('[data-customer-next-action="customer-respond-quote"]')
      .getByRole("link", { name: "查看当前报价" });
    await expect(quoteActionLink).toHaveAttribute(
      "href",
      "#published-quote",
    );
    await page.goto(`/projects/${projectId}#published-quote`);
    await page.getByLabel("有意向").check();
    const quoteResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/quote-responses`,
        ),
    );
    await page.getByRole("button", { name: "提交当前回应" }).click();
    expect((await quoteResponse).status()).toBe(201);
    await expect(page.getByText("已记录：有意向")).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "04-customer-responses.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto("/admin/sales");
    const todo = page.locator(
      `[data-sales-workbench-todo="QUOTE_RESPONSE"][data-sales-workbench-todo-handoff="${handoffId}"]`,
    );
    await expect(todo).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "05-sales-quote-response-todo.png"),
      fullPage: true,
    });
    await page.goto((await todo.getByRole("link").getAttribute("href")) ?? "/admin/sales");
    await expect(page).toHaveURL(/\/quote\?.*quoteResponseId=/);
    const quoteResponseSection = page.locator("#customer-quote-response");
    await quoteResponseSection
      .locator('input[name="contactStatus"]')
      .fill("DEMO_MOCK 已联系客户");
    await quoteResponseSection
      .locator('input[name="note"]')
      .fill("DEMO_MOCK 客户确认继续推进。");
    const handleResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${handoffId}/notes`,
        ),
    );
    await quoteResponseSection
      .getByRole("button", { name: "登记联系结果" })
      .click();
    expect((await handleResponse).status()).toBe(201);
    await page.goto("/admin/sales");
    await expect(todo).toHaveCount(0);

    await page.goto(`/admin/sales#sales-appointment-${handoffId}`);
    await page.waitForLoadState("networkidle");
    const attendanceSection = page.locator(
      `#sales-appointment-${handoffId}`,
    );
    await attendanceSection
      .locator('input[name="arrivedAt"]')
      .fill(new Date().toISOString().slice(0, 16));
    await attendanceSection
      .locator('textarea[name="pendingMaterials"]')
      .fill(checklistLabel);
    await attendanceSection
      .locator('textarea[name="nextStep"]')
      .fill("DEMO_MOCK 等待客户补充结构图。");
    const attendanceResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/admin/sales/${handoffId}/survey-attendance`,
        ),
    );
    await attendanceSection
      .getByRole("button", { name: "保存到场进展" })
      .click();
    expect((await attendanceResponse).status()).toBe(201);
    await page.goto(`/admin/sales#sales-appointment-${handoffId}`);
    await page.waitForLoadState("networkidle");
    const checklistForm = page
      .locator(`#sales-appointment-${handoffId}`)
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "添加待补项" }) });
    await checklistForm
      .locator('input[name="label"]')
      .fill(checklistLabel);
    const addChecklist = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/checklist-items"),
    );
    await checklistForm
      .getByRole("button", { name: "添加待补项" })
      .click();
    expect((await addChecklist).status()).toBe(201);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    const uploadLink = page.getByRole("link", {
      name: "上传补充资料",
    });
    await expect(uploadLink).toBeVisible();
    const pdfName = `tri-role-supplement-${suffix}.pdf`;
    await page.goto(
      (await uploadLink.getAttribute("href")) ??
        `/projects/${projectId}/files?returnTo=checklist#file-upload`,
    );
    await page.waitForLoadState("networkidle");
    await page.getByLabel("选择文件").setInputFiles({
      name: pdfName,
      mimeType: "application/pdf",
      buffer: createSyntheticPdf(),
    });
    const uploadButton = page.getByRole("button", {
      name: "上传并识别",
    });
    await expect(uploadButton).toBeEnabled();
    const uploadResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/files/upload-intents/") &&
        response.url().endsWith("/content"),
    );
    await uploadButton.click();
    expect((await uploadResponse).status()).toBe(201);
    await expect(page.getByText(/上传成功/).first()).toBeVisible();
    await page.getByRole("link", { name: "返回待补清单" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}#survey-checklist$`),
    );
    await expect(page.getByText(checklistLabel).first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "06-customer-uploaded-supplement.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto(`/admin/sales#sales-appointment-${handoffId}`);
    await page.waitForLoadState("networkidle");
    const checklistItem = page
      .locator(`#sales-appointment-${handoffId}`)
      .locator("li")
      .filter({ hasText: checklistLabel });
    const receiveResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/received"),
    );
    await checklistItem
      .getByRole("button", { name: "登记已收到" })
      .click();
    expect((await receiveResponse).status()).toBe(201);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expect(page.locator("[data-project-timeline-event]")).toHaveCount(6);
    await expect(
      page.locator('[data-event-kind="QUOTE_PUBLISHED"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-event-kind="QUOTE_RESPONDED"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_PROPOSED"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-event-kind="APPOINTMENT_RESPONDED"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-event-kind="SURVEY_ATTENDANCE"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-event-kind="CHECKLIST_RECEIVED"]'),
    ).toBeVisible();
    await expect(page.getByText(/已收到：/).first()).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "07-customer-timeline.png"),
      fullPage: true,
    });

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const secondaryCustomerResponse = await page.request.post(
      "/api/admin/customers",
      {
        data: {
          organizationName: `DEMO_MOCK 三角色隔离客户 ${suffix}`,
          contactName: "DEMO_MOCK 隔离客户联系人",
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
          name: `DEMO_MOCK 三角色隔离项目 ${suffix}`,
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
    await createCustomerUser(ownerPrisma, {
      password: customerPassword,
      projectId: secondaryProjectId,
      username: secondaryCustomerUsername,
    });
    console.log(`PRIMARY_CUSTOMER_USERNAME=${customerUsername}`);
    console.log(`SECONDARY_CUSTOMER_USERNAME=${secondaryCustomerUsername}`);
    console.log(`PRIMARY_SALES_USERNAME=${salesUsername}`);
    console.log(`OTHER_SALES_USERNAME=${salesOtherUsername}`);
    console.log(`REVIEWER_USERNAME=${reviewerUsername}`);

    await signOut(page.request);
    await signIn(
      page.request,
      secondaryCustomerUsername,
      customerPassword,
    );
    await page.goto(`/projects/${secondaryProjectId}`);
    await expect(
      page.locator('[data-project-timeline-empty="NO_EVENTS"]'),
    ).toBeVisible();
    await page.goto(`/projects/${projectId}`);
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await expect(page.getByText(projectName)).toHaveCount(0);

    await signOut(page.request);
    await signIn(page.request, salesOtherUsername, salesOtherPassword);
    await page.goto("/admin/sales");
    await expect(page.getByText(projectName)).toHaveCount(0);
    await expect(
      page.locator(
        `[data-sales-workbench-todo-handoff="${handoffId}"]`,
      ),
    ).toHaveCount(0);
    await page.goto(
      `/admin/sales/${handoffId}/quote?projectId=${projectId}`,
    );
    await expect(page).toHaveURL(/\/admin\/forbidden$/);
    await page.screenshot({
      path: path.join(screenshotRoot, "08-role-isolation.png"),
      fullPage: true,
    });
  } finally {
    await ownerPrisma.$disconnect();
  }
});
