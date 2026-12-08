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
  const value = process.env[name];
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

async function expectNextAction(
  page: Page,
  actionId: string,
): Promise<void> {
  await expect(
    page.locator(`[data-customer-next-action="${actionId}"]`),
  ).toBeVisible();
}

async function createReadyHandoffProject(
  page: Page,
  suffix: string,
): Promise<{ projectId: string; handoffId: string }> {
  const projectResponse = await page.request.post("/api/projects", {
    data: {
      name: `DEMO_MOCK 客户下一步 ${suffix}`,
      address: "中国广东省广州市越秀区 DEMO_MOCK 合成项目地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(projectResponse.status(), await projectResponse.text()).toBe(201);
  const projectId = (
    (await projectResponse.json()) as { project: { id: string } }
  ).project.id;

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
  expect(
    (
      await page.request.post(
        `/api/projects/${projectId}/selection-runs`,
        { data: { requirementVersion } },
      )
    ).status(),
  ).toBe(201);

  const handoffResponse = await page.request.post(
    `/api/projects/${projectId}/sales-handoff`,
    {
      data: {
        summary: "DEMO_MOCK 关闭交接预约回归。",
        budgetConcern: "DEMO_MOCK 权限回归。",
      },
    },
  );
  expect(
    handoffResponse.status(),
    await handoffResponse.text(),
  ).toBe(201);
  return {
    projectId,
    handoffId: (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId,
  };
}

test("customer project next action follows authoritative project state", async ({
  page,
}) => {
  test.setTimeout(600_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const reviewerUsername = requiredEnv("E2E_REVIEWER_USERNAME");
  const reviewerPassword = requiredEnv("E2E_REVIEWER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-project-next-actions",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const originalFunctionName =
    "app_get_customer_quote_publication_v1";
  const offlineFunctionName =
    "app_get_customer_quote_publication_v1_e2e_offline";
  let functionRenamed = false;
  let customerPermissionsRemoved = false;
  let handoffCreatePermissionRemoved = false;

  const salesUser = await ownerPrisma.user.findFirstOrThrow({
    where: { username: salesUsername.toLowerCase() },
    select: { id: true },
  });
  const reviewerUser = await ownerPrisma.user.findFirstOrThrow({
    where: { username: reviewerUsername.toLowerCase() },
    select: { id: true },
  });

  try {
    await signIn(page.request, customerUsername, customerPassword);
    const suffix = Date.now().toString(36).toUpperCase();
    const projectName = `DEMO_MOCK 客户下一步 ${suffix}`;
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: projectName,
        address: "中国广东省广州市越秀区 DEMO_MOCK 合成项目地址",
        installationScenario: "OLD_BUILDING_ADDITION",
      },
    });
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as { project: { id: string } }
    ).project.id;

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-start-requirement");
    await page.screenshot({
      path: path.join(screenshotRoot, "01-start-requirement.png"),
      fullPage: true,
    });

    const nextActionCard = page.locator(
      "[data-customer-next-action]",
    );
    await expect(
      nextActionCard.getByRole("link", { name: "开始需求对话" }),
    ).toHaveAttribute("href", `/projects/${projectId}/advisor`);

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

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-confirm-requirement");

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

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-generate-selection");

    const selectionResponse = await page.request.post(
      `/api/projects/${projectId}/selection-runs`,
      { data: { requirementVersion } },
    );
    expect(
      selectionResponse.status(),
      await selectionResponse.text(),
    ).toBe(201);
    const selection = (
      (await selectionResponse.json()) as {
        run: { status: string };
      }
    ).run;
    expect(selection.status).toBe("COMPLETED");

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-submit-handoff");
    await expect(
      page.locator("[data-customer-next-action]").getByRole("link", {
        name: "填写销售交接",
      }),
    ).toHaveAttribute("href", "#sales-handoff");
    await page.screenshot({
      path: path.join(screenshotRoot, "02-ready-for-handoff.png"),
      fullPage: true,
    });

    await page
      .locator("[data-customer-next-action]")
      .getByRole("link", { name: "填写销售交接" })
      .click();
    await expect(page).toHaveURL(/#sales-handoff$/);
    await page
      .locator('textarea[name="summary"]')
      .fill("DEMO_MOCK 客户已确认需求，请销售继续跟进。");
    await page
      .locator('textarea[name="budgetConcern"]')
      .fill("请销售确认预算范围。");
    const handoffResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/api/projects/${projectId}/sales-handoff`),
    );
    await page
      .getByRole("button", { name: "提交销售交接" })
      .click();
    const handoffResponse = await handoffResponsePromise;
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-waiting");
    await expect(
      page.locator("[data-customer-next-action-label]"),
    ).toHaveText("等待管理员分配销售");

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);

    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification =
      await ownerPrisma.userRole.findFirst({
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
          userId: reviewerUser.id,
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
            "DEMO_MOCK 广州旧楼加装设备、安装、土建井道及税费范围。",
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
      {
        data: {
          projectId,
          handoffId,
          draftVersionId,
        },
      },
    );
    expect(
      submitResponse.status(),
      await submitResponse.text(),
    ).toBe(200);

    await signOut(page.request);
    await signIn(page.request, reviewerUsername, reviewerPassword);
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
    expect(
      reviewResponse.status(),
      await reviewResponse.text(),
    ).toBe(200);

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
    expect(
      publishResponse.status(),
      await publishResponse.text(),
    ).toBe(200);

    const firstAppointmentResponse = await page.request.post(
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
      firstAppointmentResponse.status(),
      await firstAppointmentResponse.text(),
    ).toBe(201);
    const firstAppointmentId = (
      (await firstAppointmentResponse.json()) as {
        appointmentId: string;
      }
    ).appointmentId;

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-confirm-appointment");
    await expect(
      page.locator("[data-customer-next-action]").getByRole("link", {
        name: "查看并回应预约",
      }),
    ).toHaveAttribute("href", "#survey-appointment");
    await page.screenshot({
      path: path.join(screenshotRoot, "03-appointment-priority.png"),
      fullPage: true,
    });

    const appointmentConfirmResponse = await page.request.post(
      `/api/projects/${projectId}/survey-appointments/${firstAppointmentId}/responses`,
      {
        data: {
          projectId,
          appointmentId: firstAppointmentId,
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
          appointmentId: firstAppointmentId,
          arrivedAt: new Date(
            Date.now() - 60 * 60 * 1000,
          ).toISOString(),
          pendingMaterials: "DEMO_MOCK 待补结构图",
          nextStep: "DEMO_MOCK 等待客户补充资料后复核。",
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
    const checklistResponse = await page.request.post(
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
      checklistResponse.status(),
      await checklistResponse.text(),
    ).toBe(201);

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-respond-quote");
    await expect(
      page.locator("[data-customer-next-action]").getByRole("link", {
        name: "查看当前报价",
      }),
    ).toHaveAttribute("href", "#published-quote");
    await page.screenshot({
      path: path.join(screenshotRoot, "04-quote-priority.png"),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${originalFunctionName}(jsonb,bytea,text,text) RENAME TO ${offlineFunctionName}`,
    );
    functionRenamed = true;
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-review-checklist");
    await expect(page.getByText("报价暂不可用")).toBeVisible();
    await expect(page.getByText("DEMO_MOCK 结构图")).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "05-partial-command-unavailable.png"),
      fullPage: true,
    });

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineFunctionName}(jsonb,bytea,text,text) RENAME TO ${originalFunctionName}`,
    );
    functionRenamed = false;

    await signOut(page.request);
    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    const responsePermissions = ["quote.respond"];
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRole.id,
        permissionCode: { in: responsePermissions },
      },
    });
    customerPermissionsRemoved = true;

    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-review-checklist");
    await expect(
      page.getByRole("button", { name: "提交当前回应" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "06-read-only-checklist.png"),
      fullPage: true,
    });

    for (const permissionCode of responsePermissions) {
      await ownerPrisma.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRole.id,
            permissionCode,
          },
        },
        create: {
          roleId: customerRole.id,
          permissionCode,
        },
        update: {},
      });
    }
    customerPermissionsRemoved = false;

    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-respond-quote");
    await page.screenshot({
      path: path.join(screenshotRoot, "07-restored-quote-action.png"),
      fullPage: true,
    });

    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRole.id,
        permissionCode: "sales.handoff.create",
      },
    });
    handoffCreatePermissionRemoved = true;
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-respond-quote");
    await expect(
      page.getByRole("button", { name: "提交当前回应" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "08-quote-without-handoff-create.png",
      ),
      fullPage: true,
    });

    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: customerRole.id,
          permissionCode: "sales.handoff.create",
        },
      },
      create: {
        roleId: customerRole.id,
        permissionCode: "sales.handoff.create",
      },
      update: {},
    });
    handoffCreatePermissionRemoved = false;
  } finally {
    if (functionRenamed) {
      await ownerPrisma.$executeRawUnsafe(
        `ALTER FUNCTION sales_command.${offlineFunctionName}(jsonb,bytea,text,text) RENAME TO ${originalFunctionName}`,
      );
    }
    if (customerPermissionsRemoved) {
      const customerRole = await ownerPrisma.role.findUnique({
        where: { code: "CUSTOMER" },
        select: { id: true },
      });
      if (customerRole) {
        for (const permissionCode of [
          "quote.respond",
          "survey.appointment.respond",
        ]) {
          await ownerPrisma.rolePermission.upsert({
            where: {
              roleId_permissionCode: {
                roleId: customerRole.id,
                permissionCode,
              },
            },
            create: {
              roleId: customerRole.id,
              permissionCode,
            },
            update: {},
          });
        }
      }
    }
    if (handoffCreatePermissionRemoved) {
      const customerRole = await ownerPrisma.role.findUnique({
        where: { code: "CUSTOMER" },
        select: { id: true },
      });
      if (customerRole) {
        await ownerPrisma.rolePermission.upsert({
          where: {
            roleId_permissionCode: {
              roleId: customerRole.id,
              permissionCode: "sales.handoff.create",
            },
          },
          create: {
            roleId: customerRole.id,
            permissionCode: "sales.handoff.create",
          },
          update: {},
        });
      }
    }
    await ownerPrisma.$disconnect();
  }
});

test("closed handoff keeps legacy appointment history without response actions", async ({
  page,
}) => {
  test.setTimeout(360_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/customer-project-next-actions",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });

  try {
    const suffix = Date.now().toString(36).toUpperCase();
    const salesUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });

    await signIn(page.request, customerUsername, customerPassword);
    const { projectId, handoffId } =
      await createReadyHandoffProject(page, suffix);

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const qualificationRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "SALES_QUALIFIED" },
      select: { id: true },
    });
    const existingQualification =
      await ownerPrisma.userRole.findFirst({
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

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    const closeResponse = await page.request.post(
      `/api/admin/sales/${handoffId}/notes`,
      {
        data: {
          projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 已关闭",
          note: "DEMO_MOCK 关闭交接后保留预约历史。",
        },
      },
    );
    expect(closeResponse.status(), await closeResponse.text()).toBe(201);

    await ownerPrisma.surveyAppointment.create({
      data: {
        projectId,
        handoffId,
        salesUserId: salesUser.id,
        proposedAt: new Date(
          Date.now() + 2 * 24 * 60 * 60 * 1000,
        ),
        requestKey: `legacyProposed${suffix}`,
        requestPayload: {
          dataClassification: "DEMO_MOCK",
          fixture: "legacy PROPOSED appointment under closed handoff",
        },
      },
    });

    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);
    await page.goto(`/projects/${projectId}`);
    await expectNextAction(page, "customer-waiting");
    await expect(
      page.locator("[data-customer-next-action-label]"),
    ).toHaveText("销售交接已关闭");

    const appointmentSection = page.locator("#survey-appointment");
    await expect(appointmentSection).toBeVisible();
    await expect(
      appointmentSection.getByText("待确认", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      appointmentSection.getByRole("button", { name: "提交确认" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "09-closed-handoff-legacy-appointment.png",
      ),
      fullPage: true,
    });
  } finally {
    await ownerPrisma.$disconnect();
  }
});
