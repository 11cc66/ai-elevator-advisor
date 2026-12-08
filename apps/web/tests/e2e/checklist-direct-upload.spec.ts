import { createHash } from "node:crypto";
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
    throw new Error(`${name} must be configured`);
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
    "Project: Guangzhou checklist supplement",
    "Building use: Residential",
    "Floors: 8",
    "Floor height: 3.0 m",
    "Budget: 400000-500000 CNY",
    "External installation: Allowed",
    "Building description: Synthetic supplement document",
    "Site condition: Supplemental drawing for checklist",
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

test("customer uploads checklist supplement and returns to pending item", async ({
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
      "test-results/checklist-direct-upload",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const checklistReadFunction =
    "app_get_survey_attendance_checklist_v1";
  const offlineChecklistReadFunction =
    "app_get_survey_attendance_checklist_v1_e2e_offline";
  let checklistFunctionRenamed = false;
  let uploadPermissionRemoved = false;
  let customerRoleId: string | null = null;

  try {
    const suffix = Date.now().toString(36).toUpperCase();
    const pdf = createSyntheticPdf();
    const pdfName = `checklist-supplement-${suffix}.pdf`;
    const pdfSha256 = createHash("sha256").update(pdf).digest("hex");

    await signIn(page.request, customerUsername, customerPassword);
    const projectResponse = await page.request.post("/api/projects", {
      data: {
        name: `DEMO_MOCK 待补资料上传 ${suffix}`,
        address: "中国广东省广州市越秀区 DEMO_MOCK 合成地址",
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
    const requirementVersion = (
      (await messageResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    const confirmRequirementResponse = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: requirementVersion } },
    );
    expect(
      confirmRequirementResponse.status(),
      await confirmRequirementResponse.text(),
    ).toBe(200);
    const confirmedRequirementVersion = (
      (await confirmRequirementResponse.json()) as {
        requirement: { version: number };
      }
    ).requirement.version;
    expect(
      (
        await page.request.post(
          `/api/projects/${projectId}/selection-runs`,
          { data: { requirementVersion: confirmedRequirementVersion } },
        )
      ).status(),
    ).toBe(201);
    const handoffResponse = await page.request.post(
      `/api/projects/${projectId}/sales-handoff`,
      {
        data: {
          summary: "DEMO_MOCK 待补资料上传验收。",
          budgetConcern: "DEMO_MOCK 预算确认。",
        },
      },
    );
    expect(
      handoffResponse.status(),
      await handoffResponse.text(),
    ).toBe(201);
    const handoffId = (
      (await handoffResponse.json()) as { handoffId: string }
    ).handoffId;

    await signOut(page.request);
    await signIn(page.request, adminUsername, adminPassword);
    const salesUser = await ownerPrisma.user.findFirstOrThrow({
      where: { username: salesUsername.toLowerCase() },
      select: { id: true },
    });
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

    const otherCustomerResponse = await page.request.post(
      "/api/admin/customers",
      {
        data: {
          organizationName: `DEMO_MOCK 跨项目客户 ${suffix}`,
          contactName: "DEMO_MOCK 联系人",
          contactPhone: "",
        },
      },
    );
    expect(
      otherCustomerResponse.status(),
      await otherCustomerResponse.text(),
    ).toBe(201);
    const otherCustomerId = (
      (await otherCustomerResponse.json()) as {
        customer: { id: string };
      }
    ).customer.id;
    const otherProjectResponse = await page.request.post(
      "/api/admin/projects",
      {
        data: {
          customerId: otherCustomerId,
          name: `DEMO_MOCK 跨项目访问 ${suffix}`,
          address: "DEMO_MOCK 不可访问地址",
          projectType: "OLD_BUILDING_ELEVATOR",
        },
      },
    );
    expect(
      otherProjectResponse.status(),
      await otherProjectResponse.text(),
    ).toBe(201);
    const otherProjectId = (
      (await otherProjectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;

    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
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
    const confirmAppointmentResponse = await page.request.post(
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
      confirmAppointmentResponse.status(),
      await confirmAppointmentResponse.text(),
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
          arrivedAt: new Date(
            Date.now() - 60 * 60 * 1000,
          ).toISOString(),
          pendingMaterials: "DEMO_MOCK 补充井道尺寸图",
          nextStep: "DEMO_MOCK 等待客户补充资料。",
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
          label: "DEMO_MOCK 井道尺寸补充图",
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
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "01-pending-checklist.png"),
      fullPage: true,
    });

    await page.getByRole("link", { name: "上传补充资料" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/projects/${projectId}/files\\?returnTo=checklist#file-upload$`,
      ),
    );
    await expect(
      page.getByRole("link", { name: "返回待补清单" }),
    ).toHaveAttribute(
      "href",
      `/projects/${projectId}#survey-checklist`,
    );
    await page.getByLabel("选择文件").setInputFiles({
      name: pdfName,
      mimeType: "application/pdf",
      buffer: pdf,
    });
    const uploadResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/files/upload-intents/") &&
        response.url().endsWith("/content"),
    );
    await page.getByRole("button", { name: "上传并识别" }).click();
    const uploadResponse = await uploadResponsePromise;
    expect(uploadResponse.status()).toBe(201);
    const uploadReceipt = (await uploadResponse.json()) as {
      extractionId: string;
      fileVersion: { id: string; fileId: string };
    };
    await expect(page.getByText(/上传成功/).first()).toBeVisible();
    await expect(page.getByText(pdfName).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "返回待补清单" }),
    ).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "02-upload-success.png"),
      fullPage: true,
    });

    const extractionPath =
      `/api/projects/${projectId}/files/${uploadReceipt.fileVersion.fileId}` +
      `/versions/${uploadReceipt.fileVersion.id}/extractions/${uploadReceipt.extractionId}`;
    await expect
      .poll(
        async () => {
          const response = await page.request.get(extractionPath);
          if (!response.ok()) {
            return -1;
          }
          const body = (await response.json()) as {
            extraction: { status: string; fields: unknown[] };
          };
          return body.extraction.status === "COMPLETED"
            ? body.extraction.fields.length
            : -1;
        },
        { timeout: 120_000 },
      )
      .toBeGreaterThan(0);

    await page.getByRole("link", { name: "返回待补清单" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}#survey-checklist$`),
    );
    await expect(page.getByText("待补", { exact: true })).toBeVisible();
    await page.screenshot({
      path: path.join(screenshotRoot, "03-returned-checklist.png"),
      fullPage: true,
    });

    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    customerRoleId = customerRole.id;
    await ownerPrisma.rolePermission.deleteMany({
      where: {
        roleId: customerRole.id,
        permissionCode: "file.upload",
      },
    });
    uploadPermissionRemoved = true;
    await page.reload();
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toHaveCount(0);
    await page.goto(
      `/projects/${projectId}/files?returnTo=checklist#file-upload`,
    );
    await expect(
      page.getByRole("button", { name: "上传并识别" }),
    ).toHaveCount(0);
    await ownerPrisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: customerRole.id,
          permissionCode: "file.upload",
        },
      },
      create: {
        roleId: customerRole.id,
        permissionCode: "file.upload",
      },
      update: {},
    });
    uploadPermissionRemoved = false;

    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${checklistReadFunction}(jsonb,bytea,text,text,text,text) RENAME TO ${offlineChecklistReadFunction}`,
    );
    checklistFunctionRenamed = true;
    await page.goto(`/projects/${projectId}`);
    await expect(
      page.getByText("待补资料清单暂不可用", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toHaveCount(0);
    await ownerPrisma.$executeRawUnsafe(
      `ALTER FUNCTION sales_command.${offlineChecklistReadFunction}(jsonb,bytea,text,text,text,text) RENAME TO ${checklistReadFunction}`,
    );
    checklistFunctionRenamed = false;

    const crossProjectResponse = await page.goto(
      `/projects/${otherProjectId}/files?returnTo=checklist#file-upload`,
    );
    const crossProjectStatus = crossProjectResponse?.status();
    expect([200, 403, 404]).toContain(crossProjectStatus);
    if (crossProjectStatus === 200) {
      await expect(
        page.getByRole("heading", { name: "没有访问权限" }),
      ).toBeVisible();
    }
    await expect(page.getByText(pdfName)).toHaveCount(0);

    await page.goto(`/projects/${projectId}`);
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toBeVisible();
    await signOut(page.request);
    await signIn(page.request, salesUsername, salesPassword);
    await page.goto(
      `/admin/sales#sales-appointment-${handoffId}`,
    );
    await page.waitForLoadState("networkidle");
    const appointmentSection = page.locator(
      `#sales-appointment-${handoffId}`,
    );
    const checklistItem = appointmentSection
      .locator("li")
      .filter({ hasText: "DEMO_MOCK 井道尺寸补充图" });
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
    await page.goto(`/projects/${projectId}#survey-checklist`);
    await expect(page.getByText(/已收到：/).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "上传补充资料" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: path.join(screenshotRoot, "04-sales-received.png"),
      fullPage: true,
    });

    expect(pdfSha256).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    if (checklistFunctionRenamed) {
      await ownerPrisma.$executeRawUnsafe(
        `ALTER FUNCTION sales_command.${offlineChecklistReadFunction}(jsonb,bytea,text,text,text,text) RENAME TO ${checklistReadFunction}`,
      );
    }
    if (uploadPermissionRemoved && customerRoleId) {
      await ownerPrisma.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRoleId,
            permissionCode: "file.upload",
          },
        },
        create: {
          roleId: customerRoleId,
          permissionCode: "file.upload",
        },
        update: {},
      });
    }
    await ownerPrisma.$disconnect();
  }
});
