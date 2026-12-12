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

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      clientWidth: root.clientWidth,
      scrollWidth: root.scrollWidth,
    };
  });
  expect(
    overflow.scrollWidth,
    `page overflow: ${JSON.stringify(overflow)}`,
  ).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function expectMinimumTapHeight(
  page: Page,
  locator: ReturnType<Page["locator"]>,
): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
}

test("mobile customer project experience preserves context and action clarity", async ({
  page,
}) => {
  test.setTimeout(900_000);
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(30_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/mobile-project-experience",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const suffix = Date.now().toString(36).toUpperCase();
  const projectName = `DEMO_MOCK 手机端项目体验 ${suffix}`;
  const reviewerUsername = `mobile_reviewer_${suffix.toLowerCase()}`;
  const checklistLabel =
    `DEMO_MOCK 手机端待补结构图 ${suffix}`;
  let projectId = "";
  let projectCode = "";
  let handoffId = "";

  try {
    const salesUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 手机端报价审核员",
      password: customerPassword,
      username: reviewerUsername,
    });

    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 手机端验收地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const project = (
      (await projectResponse.json()) as {
        project: { id: string; projectCode: string };
      }
    ).project;
    projectId = project.id;
    projectCode = project.projectCode;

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
          summary: "DEMO_MOCK 手机端项目体验销售交接。",
          budgetConcern: "DEMO_MOCK 请销售确认设备金额。",
        },
      },
    );
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    handoffId = (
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
      {
        data: {
          projectId,
          handoffId,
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
    const draftResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/quote`,
      {
        data: {
          projectId,
          handoffId,
          scope:
            "DEMO_MOCK 手机端报价公开范围，包含设备、安装、井道和税费。",
          lines: [
            {
              category: "EQUIPMENT",
              description:
                "DEMO_MOCK 旧楼加装电梯设备及配套控制系统",
              amountYuan: "462000.00",
            },
            {
              category: "INSTALLATION",
              description: "DEMO_MOCK 安装工程与调试服务",
              amountYuan: "66000.00",
            },
            {
              category: "CIVIL_SHAFT",
              description: "DEMO_MOCK 土建井道改造",
              amountYuan: "33000.00",
            },
            {
              category: "TAX",
              description: "DEMO_MOCK 税费",
              amountYuan: "11000.00",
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

    const appointmentResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-appointments`,
      {
        data: {
          projectId,
          handoffId,
          proposedAt: new Date(
            Date.now() + 2 * 24 * 60 * 60 * 1000,
          ).toISOString(),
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
    const attendanceResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance`,
      {
        data: {
          projectId,
          handoffId,
          appointmentId,
          arrivedAt: new Date().toISOString(),
          pendingMaterials: checklistLabel,
          nextStep: "DEMO_MOCK 等待客户补充结构图。",
        },
      },
    );
    expect(
      attendanceResponse.status(),
      await attendanceResponse.text(),
    ).toBe(201);
    const attendanceId = (
      (await attendanceResponse.json()) as {
        attendanceId: string;
      }
    ).attendanceId;
    const checklistResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/survey-attendance/${attendanceId}/checklist-items`,
      {
        data: {
          projectId,
          handoffId,
          attendanceId,
          label: checklistLabel,
        },
      },
    );
    expect(
      checklistResponse.status(),
      await checklistResponse.text(),
    ).toBe(201);
    await signOut(page.request);

    for (const viewportWidth of [360, 390]) {
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      await signIn(page.request, customerUsername, customerPassword);

      const filteredProjectsUrl =
        `/projects?q=${encodeURIComponent(projectCode)}&status=DRAFT`;
      await page.goto("/projects");
      await page.locator('input[name="q"]').fill(projectCode);
      await page.locator('select[name="status"]').selectOption("DRAFT");
      await page.getByRole("button", { name: "应用筛选" }).click();
      await expect(page).toHaveURL(
        new RegExp(
          `/projects\\?q=${encodeURIComponent(
            projectCode,
          )}&status=DRAFT$`,
        ),
      );
      await expect(
        page.locator('input[name="q"]'),
      ).toHaveValue(projectCode);
      await expect(page.locator('select[name="status"]')).toHaveValue(
        "DRAFT",
      );
      const projectCard = page.locator(`[data-project-id="${projectId}"]`);
      await expect(projectCard).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoPageOverflow(page);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-01-project-list-filtered.png`,
        ),
        fullPage: true,
      });

      await projectCard.click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}\\?returnTo=`),
      );
      await expect(
        page.getByRole("heading", { name: projectName }),
      ).toBeVisible();
      await expectNoPageOverflow(page);

      const nextAction = page.locator("[data-customer-next-action]");
      await expect(
        nextAction.locator("[data-customer-next-action-label]"),
      ).toHaveText("查看并回应报价");
      const quoteAction = nextAction.getByRole("link", {
        name: "查看当前报价",
      });
      await expectMinimumTapHeight(page, quoteAction);
      await quoteAction.click();
      await expect(page).toHaveURL(/#published-quote$/);
      await expect(page.locator("#published-quote")).toBeInViewport();
      await expect(
        page
          .locator("#published-quote")
          .getByRole("heading", { name: "已发布报价" }),
      ).toBeVisible();
      await expect(page.getByText("¥572,000.00")).toBeVisible();
      await expect(
        page.getByText("DEMO_MOCK 旧楼加装电梯设备及配套控制系统"),
      ).toBeVisible();
      const quoteLinesScroll = page.locator("[data-quote-lines-scroll]");
      await expect(quoteLinesScroll).toHaveCSS("overflow-x", "auto");
      const amountCell = page.locator(
        '[data-quote-line-row="EQUIPMENT"] [data-quote-line-cell="amount"]',
      );
      const scrollBefore = await quoteLinesScroll.evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollLeft: element.scrollLeft,
        scrollWidth: element.scrollWidth,
      }));
      expect(scrollBefore.scrollWidth).toBeGreaterThan(
        scrollBefore.clientWidth,
      );
      expect(scrollBefore.scrollLeft).toBe(0);
      await quoteLinesScroll.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      const scrollAfter = await quoteLinesScroll.evaluate((element) => ({
        scrollLeft: element.scrollLeft,
      }));
      expect(scrollAfter.scrollLeft).toBeGreaterThan(0);
      const scrollBox = await quoteLinesScroll.boundingBox();
      const amountBox = await amountCell.boundingBox();
      expect(scrollBox).not.toBeNull();
      expect(amountBox).not.toBeNull();
      expect(amountBox?.x ?? 0).toBeGreaterThanOrEqual(scrollBox?.x ?? 0);
      expect((amountBox?.x ?? 0) + (amountBox?.width ?? 0)).toBeLessThanOrEqual(
        (scrollBox?.x ?? 0) + (scrollBox?.width ?? 0) + 1,
      );
      await expect(amountCell).toHaveText("¥462,000.00");
      await expectNoPageOverflow(page);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-02-project-quote.png`,
        ),
      });

      const uploadLink = page.locator("[data-checklist-upload-link]");
      await expect(uploadLink).toBeVisible();
      await expectMinimumTapHeight(page, uploadLink);
      await uploadLink.scrollIntoViewIfNeeded();
      await uploadLink.click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}/files\\?`),
      );
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        "checklist",
      );
      expect(new URL(page.url()).searchParams.get("returnQ")).toBe(
        projectCode,
      );
      expect(
        new URL(page.url()).searchParams.get("returnStatus"),
      ).toBe("DRAFT");
      await expect(page.locator("#file-upload")).toBeInViewport();
      await expect(page.getByLabel("选择文件")).toBeVisible();
      await expectMinimumTapHeight(
        page,
        page.getByRole("button", { name: "上传并识别" }),
      );
      await expectNoPageOverflow(page);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-03-upload-page.png`,
        ),
      });

      await page.getByRole("link", { name: "返回待补清单" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/projects/${projectId}\\?returnTo=`),
      );
      expect(new URL(page.url()).searchParams.get("returnTo")).toBe(
        filteredProjectsUrl,
      );
      expect(new URL(page.url()).hash).toBe("#survey-checklist");
      await expect(page.locator("#survey-checklist")).toBeInViewport();
      await expect(
        page
          .locator("#survey-checklist")
          .getByText(checklistLabel, { exact: true }),
      ).toBeVisible();
      await expectNoPageOverflow(page);
      await page.screenshot({
        path: path.join(
          screenshotRoot,
          `${viewportWidth}-04-returned-checklist.png`,
        ),
      });

      await page
        .getByRole("link", { name: "← 返回项目列表" })
        .click();
      await expect(page).toHaveURL(
        new RegExp(
          `/projects\\?q=${encodeURIComponent(
            projectCode,
          )}&status=DRAFT$`,
        ),
      );
      await expect(
        page.locator('input[name="q"]'),
      ).toHaveValue(projectCode);
      await expect(page.locator('select[name="status"]')).toHaveValue(
        "DRAFT",
      );
      await expect(projectCard).toHaveCount(1);
      await expectNoPageOverflow(page);

      await signOut(page.request);
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}#published-quote`, {
      waitUntil: "networkidle",
    });
    await expect(
      page
        .locator("#published-quote")
        .getByRole("heading", { name: "已发布报价" }),
    ).toBeVisible();
    const desktopQuoteScroll = page.locator("[data-quote-lines-scroll]");
    const desktopScrollMetrics = await desktopQuoteScroll.evaluate(
      (element) => ({
        clientWidth: element.clientWidth,
        scrollLeft: element.scrollLeft,
        scrollWidth: element.scrollWidth,
      }),
    );
    expect(desktopScrollMetrics.scrollWidth).toBeLessThanOrEqual(
      desktopScrollMetrics.clientWidth + 1,
    );
    expect(desktopScrollMetrics.scrollLeft).toBe(0);
    for (const column of ["category", "description", "amount"]) {
      await expect(
        page.locator(`[data-quote-line-header="${column}"]`),
      ).toBeVisible();
    }
    const desktopAmountCell = page.locator(
      '[data-quote-line-row="EQUIPMENT"] [data-quote-line-cell="amount"]',
    );
    await expect(desktopAmountCell).toHaveText("¥462,000.00");
    await desktopAmountCell.scrollIntoViewIfNeeded();
    await expect(desktopAmountCell).toBeInViewport();
    await expectNoPageOverflow(page);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "desktop-05-project-quote.png",
      ),
    });
    await signOut(page.request);

    console.log(`MOBILE_PROJECT_ID=${projectId}`);
    console.log(`MOBILE_PROJECT_CODE=${projectCode}`);
    console.log(`MOBILE_HANDOFF_ID=${handoffId}`);
  } finally {
    await ownerPrisma.$disconnect();
  }
});
