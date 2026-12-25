import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

const DAY_MS = 86_400_000;

function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

test("survey appointment rejects past times, accepts a future time and keeps workbench and project detail in sync", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/sales-appointment-and-workbench-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const username = `appointment_r1_${suffix}`;
  const projectName = `DEMO_MOCK 预约与工作台验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const customerContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const adminContext = await browser.newContext({ baseURL });
  const salesContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  try {
    const userId = await createSyntheticUser(prisma, {
      name: "DEMO_MOCK 预约与工作台验收客户",
      password: customerPassword,
      username,
    });
    await assignGlobalRole(prisma, userId, "CUSTOMER_ACCOUNT");
    await signIn(customerContext, username, customerPassword);

    const projectResponse = await customerContext.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 预约与工作台合成地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;

    const conversationResponse = await customerContext.request.post(
      `/api/projects/${projectId}/advisor/conversations`,
      { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
    );
    expect(conversationResponse.status()).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as { conversation: { id: string } }
    ).conversation.id;

    let requirementVersion = 0;
    for (const content of [
      "住宅旧楼加装，预算 35–36 万。",
      "建筑 8 层，实际停 7 站。",
      "层高 3 米，外装不允许。",
    ]) {
      const messageResponse = await customerContext.request.post(
        `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
        { data: { content } },
      );
      expect(messageResponse.status(), await messageResponse.text()).toBe(201);
      requirementVersion = (
        (await messageResponse.json()) as {
          requirement: { version: number };
        }
      ).requirement.version;
    }
    const confirmResponse = await customerContext.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirementVersion } },
    );
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
    requirementVersion = (
      (await confirmResponse.json()) as { requirement: { version: number } }
    ).requirement.version;
    const selectionResponse = await customerContext.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion } },
    );
    expect(selectionResponse.status(), await selectionResponse.text()).toBe(201);
    const handoffResponse = await customerContext.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 客户已确认需求并查看初步方案，申请顾问联系。",
          reviewShareMode: "NOT_SHARED",
        },
      },
    );
    expect(handoffResponse.status(), await handoffResponse.text()).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    const salesUser = await prisma.user.findUniqueOrThrow({
      where: { username: salesUsername },
      select: { id: true },
    });
    await signIn(adminContext, adminUsername, adminPassword);
    const qualificationResponse = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId: salesUser.id } },
    );
    expect([200, 201], await qualificationResponse.text()).toContain(
      qualificationResponse.status(),
    );
    const assignmentResponse = await adminContext.request.post(
      "/api/admin/sales/assignments",
      { data: { projectId, handoffId, salesUserId: salesUser.id } },
    );
    expect([200, 201], await assignmentResponse.text()).toContain(
      assignmentResponse.status(),
    );

    // 销售登录工作台
    const page = await salesContext.newPage();
    page.setDefaultTimeout(25_000);
    page.setDefaultNavigationTimeout(45_000);
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.getByLabel("账号").fill(salesUsername);
    await page.getByLabel("密码").fill(salesPassword);
    const signInPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().includes("/api/auth/sign-in/username"),
    );
    await page.getByRole("button", { name: "登录", exact: true }).click();
    expect((await signInPromise).status()).toBe(200);
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));

    await page.goto("/admin/sales", { waitUntil: "networkidle" });
    const workbench = page.locator("[data-sales-workbench]");
    await expect(workbench).toBeVisible();
    const handoffCard = workbench.locator(`#sales-handoff-${handoffId}`);
    await expect(handoffCard).toBeVisible();
    await expect(handoffCard.getByText(projectName).first()).toBeVisible();
    await expect(
      handoffCard.getByText("待销售跟进").first(),
    ).toBeVisible();
    await handoffCard.evaluate((element) =>
      element.scrollIntoView({ block: "start" }),
    );
    await page.screenshot({
      path: path.join(screenshotRoot, "appointment-00-workbench-card-390.png"),
    });

    // 项目详情：同一工单显示同一跟进阶段（销售跟进为「当前」）
    const detailPage = await salesContext.newPage();
    await detailPage.goto(`/admin/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    const detailWorkbench = detailPage.locator(
      '[data-workbench-appearance="sales"]',
    );
    await expect(detailWorkbench).toBeVisible();
    const currentStep = detailWorkbench.locator(
      '[data-workbench-step-state="CURRENT"]',
    );
    await expect(currentStep).toHaveCount(1);
    await expect(currentStep).toContainText("销售跟进");
    await expect(
      detailWorkbench.getByText("查看待跟进工单", { exact: true }),
    ).toBeVisible();
    await expect(
      detailWorkbench.getByRole("link", { name: "打开销售工作台" }),
    ).toHaveAttribute("href", "/admin/sales");
    // 详情页的「销售交接」区与工作台显示同一状态
    const detailBody = await detailPage.locator("main").innerText();
    expect(detailBody).not.toContain("尚无销售交接记录");
    expect(detailBody).toContain("待销售跟进");
    await detailPage.screenshot({
      path: path.join(screenshotRoot, "appointment-01-project-detail-390.png"),
      fullPage: true,
    });
    await detailPage.close();

    // 过去时间：明确提示且不发起预约
    const appointmentSection = page.locator(
      `#sales-appointment-${handoffId}`,
    );
    await appointmentSection.scrollIntoViewIfNeeded();
    await expect(appointmentSection).toBeVisible();
    const proposalForm = appointmentSection.locator("form").filter({
      has: page.getByRole("button", { name: "提出勘察预约" }),
    });
    const proposedAtInput = proposalForm.locator('input[name="proposedAt"]');
    const past = new Date(Date.now() - DAY_MS);
    past.setSeconds(0, 0);
    await proposedAtInput.fill(toDateTimeLocalValue(past));
    await proposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    await expect(
      proposalForm.getByText("请选择晚于当前时间的预约时段。"),
    ).toBeVisible();
    await expect(appointmentSection).toContainText("尚未预约");
    await appointmentSection.screenshot({
      path: path.join(screenshotRoot, "appointment-02-past-time-error-390.png"),
    });

    // 服务端同样拒绝过去时间
    const serverPastResponse = await salesContext.request.post(
      `/api/admin/sales/${handoffId}/survey-appointments`,
      {
        data: {
          projectId,
          handoffId,
          proposedAt: new Date(Date.now() - DAY_MS).toISOString(),
        },
      },
    );
    expect(serverPastResponse.status()).toBe(400);
    expect(await serverPastResponse.text()).toContain("预约时间无效");

    // 未来时间：提交成功，进入待确认
    const future = new Date(Date.now() + 3 * DAY_MS);
    future.setSeconds(0, 0);
    await proposedAtInput.fill(toDateTimeLocalValue(future));
    const proposalPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response
          .url()
          .endsWith(`/api/admin/sales/${handoffId}/survey-appointments`),
    );
    await proposalForm
      .getByRole("button", { name: "提出勘察预约" })
      .click();
    expect((await proposalPromise).status()).toBe(201);
    await expect(appointmentSection).toContainText("待确认", {
      timeout: 15_000,
    });
    await appointmentSection.screenshot({
      path: path.join(screenshotRoot, "appointment-03-future-proposed-390.png"),
    });

    // 客户确认预约
    const customerPage = await customerContext.newPage();
    customerPage.setDefaultTimeout(25_000);
    await customerPage.goto(`/projects/${projectId}`, {
      waitUntil: "networkidle",
    });
    const customerAppointment = customerPage.locator("#survey-appointment");
    await expect(customerAppointment).toContainText("待确认");
    await customerPage.getByRole("button", { name: "确认时间", exact: true }).click();
    await customerPage.getByRole("button", { name: "提交确认" }).click();
    await expect(customerAppointment).toContainText("已确认", {
      timeout: 15_000,
    });
    // 等待 router.refresh 完成：预约状态徽标变为「已确认」，回应表单消失。
    await expect(
      customerAppointment.getByText("已确认", { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      customerAppointment.getByText("客户已确认该勘察预约时间。"),
    ).toBeVisible();
    await expect(
      customerPage.getByRole("button", { name: "提交确认" }),
    ).toHaveCount(0);
    await customerAppointment.screenshot({
      path: path.join(screenshotRoot, "appointment-04-customer-confirmed-390.png"),
    });
  } finally {
    await Promise.all([
      customerContext.close().catch(() => undefined),
      adminContext.close().catch(() => undefined),
      salesContext.close().catch(() => undefined),
    ]);
    await prisma.$disconnect();
  }
});
