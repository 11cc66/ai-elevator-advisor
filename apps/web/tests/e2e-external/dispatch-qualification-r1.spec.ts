import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import {
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";

test.use({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });

const DAY_MS = 86_400_000;

async function confirmAppointment(
  customerContext: any,
  salesContext: any,
  projectId: string,
  handoffId: string,
): Promise<string> {
  const proposedAt = new Date(Date.now() + 2 * DAY_MS);
  proposedAt.setSeconds(0, 0);
  const proposalResp = await salesContext.request.post(
    `/api/admin/sales/${handoffId}/survey-appointments`,
    { data: { projectId, handoffId, proposedAt: proposedAt.toISOString() } },
  );
  expect(proposalResp.status()).toBe(201);
  const appointmentId = ((await proposalResp.json()) as { appointmentId: string }).appointmentId;
  const confirmResp = await customerContext.request.post(
    `/api/projects/${projectId}/survey-appointments/${appointmentId}/responses`,
    { data: { projectId, appointmentId, action: "CONFIRM" } },
  );
  expect(confirmResp.status()).toBe(201);
  return appointmentId;
}

test("dispatch qualification acceptance: qualified-only candidates, server re-check, positive and negative flows", async ({ browser }) => {
  test.setTimeout(900_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const salesUsername = requiredEnv("E2E_SALES_USERNAME");
  const salesPassword = requiredEnv("E2E_SALES_PASSWORD");
  const screenshotRoot = path.resolve(process.env.E2E_SCREENSHOT_DIR ?? "test-results/dispatch-qualification");
  fs.mkdirSync(screenshotRoot, { recursive: true });
  const suffix = Date.now().toString(36).toLowerCase();
  const customerUsername = `dq_customer_${suffix}`;
  const surveyorUsername = `dq_surveyor_${suffix}`;
  const unqualifiedUsername = `dq_unqualified_${suffix}`;
  const disabledUsername = `dq_disabled_${suffix}`;
  const staleUsername = `dq_stale_${suffix}`;
  const outsiderUsername = `dq_outsider_${suffix}`;
  const pass = (label: string) => `Dq-${label}-${suffix}-Pass-2026`;
  const projectName = `DEMO_MOCK 派工资格验收 ${suffix.toUpperCase()}`;

  const prisma = new PrismaClient({ datasources: { db: { url: ownerDatabaseUrl } } });
  const customerContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const salesContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const surveyorContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const outsiderContext = await browser.newContext({ baseURL });
  const adminContext = await browser.newContext({ baseURL });
  const desktopContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });

  const results: Record<string, unknown> = { suffix, projectName };

  try {
    const customerUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 派工验收客户", password: customerPassword, username: customerUsername });
    await assignGlobalRole(prisma, customerUserId, "CUSTOMER_ACCOUNT");
    const surveyorUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 合格勘察员", password: pass("surveyor"), username: surveyorUsername });
    await assignGlobalRole(prisma, surveyorUserId, "SURVEYOR_QUALIFIED");
    const unqualifiedUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 无资格账号", password: pass("unqualified"), username: unqualifiedUsername });
    const disabledUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 禁用资格账号", password: pass("disabled"), username: disabledUsername });
    await assignGlobalRole(prisma, disabledUserId, "SURVEYOR_QUALIFIED");
    await prisma.user.update({ where: { id: disabledUserId }, data: { emailVerified: false } });
    const staleUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 资格变化账号", password: pass("stale"), username: staleUsername });
    await assignGlobalRole(prisma, staleUserId, "SURVEYOR_QUALIFIED");
    const outsiderUserId = await createSyntheticUser(prisma, { name: "DEMO_MOCK 未授权访客", password: pass("outsider"), username: outsiderUsername });

    await signIn(customerContext, customerUsername, customerPassword);
    const { projectId, handoffId } = await createReadyHandoffProject(customerContext.request, projectName);
    results.projectId = projectId; results.handoffId = handoffId;

    const salesUser = await prisma.user.findUniqueOrThrow({ where: { username: salesUsername }, select: { id: true } });
    await signIn(adminContext, adminUsername, adminPassword);
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/qualifications", { data: { salesUserId: salesUser.id } })).status());
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/assignments", { data: { projectId, handoffId, salesUserId: salesUser.id } })).status());

    await signIn(salesContext, salesUsername, salesPassword);
    const appointmentId = await confirmAppointment(customerContext, salesContext, projectId, handoffId);
    results.appointmentId = appointmentId;

    // Candidate list must contain only the qualified, active surveyor.
    const salesPage = await salesContext.newPage();
    salesPage.setDefaultTimeout(25_000);
    await salesPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const handoffCard = salesPage.locator(`#sales-handoff-${handoffId}`);
    await expect(handoffCard).toBeVisible();
    const dispatchForm = handoffCard.locator("[data-survey-dispatch-form]");
    await expect(dispatchForm).toBeVisible();
    const options = await dispatchForm.locator('select[name="surveyorUserId"] option').evaluateAll(
      (els) => els.map((el) => ({ value: (el as HTMLOptionElement).value, text: (el as HTMLOptionElement).textContent?.trim() ?? "" })).filter((o) => o.value),
    );
    results.candidateOptions = options;
    const optionIds = options.map((o) => o.value);
    expect(optionIds).toContain(surveyorUserId);
    expect(optionIds).not.toContain(unqualifiedUserId);
    expect(optionIds).not.toContain(disabledUserId);
    expect(optionIds).not.toContain(customerUserId);
    expect(optionIds).not.toContain(salesUser.id);
    expect(optionIds).not.toContain(outsiderUserId);
    await dispatchForm.scrollIntoViewIfNeeded();
    await salesPage.screenshot({ path: path.join(screenshotRoot, `after-01-candidate-list-390-${suffix}.png`) });

    // Negative: unqualified, disabled, customer, outsider dispatch must be rejected with no task/state change.
    const negatives = [
      { label: "unqualified", userId: unqualifiedUserId },
      { label: "disabled", userId: disabledUserId },
      { label: "customer", userId: customerUserId },
      { label: "outsider", userId: outsiderUserId },
    ];
    results.negative = [];
    for (const n of negatives) {
      const resp = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, {
        data: { projectId, handoffId, appointmentId, surveyorUserId: n.userId, note: `DEMO_MOCK 负例 ${n.label}` },
      });
      const body = await resp.text();
      const row = await prisma.surveyDispatch.findFirst({ where: { appointmentId } });
      const targetRoles = await prisma.userRole.findMany({ where: { userId: n.userId, projectId }, include: { role: true } });
      const entry = { label: n.label, status: resp.status(), body, dispatchCreated: Boolean(row), targetProjectRoles: targetRoles.map((r) => r.role.code) };
      (results.negative as any[]).push(entry);
      expect(resp.status(), `${n.label} must be rejected: ${body}`).toBeGreaterThanOrEqual(400);
      expect(row, `${n.label} must not create a dispatch`).toBeNull();
      expect(targetRoles.map((r) => r.role.code), `${n.label} must not gain SURVEYOR`).not.toContain("SURVEYOR");
    }

    // Qualification change before submit: stale surveyor was qualified, now revoked; server re-check rejects.
    await prisma.userRole.deleteMany({ where: { userId: staleUserId, role: { code: "SURVEYOR_QUALIFIED" } } });
    const staleResp = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, {
      data: { projectId, handoffId, appointmentId, surveyorUserId: staleUserId, note: "DEMO_MOCK 资格已撤销" },
    });
    results.staleQualification = { status: staleResp.status(), body: await staleResp.text(), dispatchCreated: Boolean(await prisma.surveyDispatch.findFirst({ where: { appointmentId } })) };
    expect(staleResp.status()).toBeGreaterThanOrEqual(400);
    expect(await prisma.surveyDispatch.findFirst({ where: { appointmentId } })).toBeNull();

    // Positive: dispatch to the qualified surveyor.
    const okResp = await salesContext.request.post(`/api/admin/sales/${handoffId}/survey-dispatch`, {
      data: { projectId, handoffId, appointmentId, surveyorUserId, note: "DEMO_MOCK 周三上午到场。" },
    });
    expect(okResp.status(), await okResp.text()).toBe(201);
    const dispatch = await prisma.surveyDispatch.findUniqueOrThrow({ where: { appointmentId } });
    expect(dispatch.surveyorUserId).toBe(surveyorUserId);
    results.positiveDispatch = { dispatchId: dispatch.id, surveyorUserId };
    const surveyorProjectRoles = await prisma.userRole.findMany({ where: { userId: surveyorUserId, projectId }, include: { role: true } });
    expect(surveyorProjectRoles.map((r) => r.role.code)).toContain("SURVEYOR");
    await salesPage.reload({ waitUntil: "networkidle" });
    await expect(handoffCard.locator("[data-survey-handler]")).toContainText("DEMO_MOCK 合格勘察员", { timeout: 15_000 });
    await handoffCard.scrollIntoViewIfNeeded();
    await salesPage.screenshot({ path: path.join(screenshotRoot, `after-02-dispatched-390-${suffix}.png`) });

    // Surveyor signs in, sees the task, fills and submits the field report.
    await signIn(surveyorContext, surveyorUsername, pass("surveyor"));
    const surveyorPage = await surveyorContext.newPage();
    surveyorPage.setDefaultTimeout(25_000);
    await surveyorPage.goto("/admin/survey-tasks", { waitUntil: "networkidle" });
    const taskCard = surveyorPage.locator(`[data-survey-task="${dispatch.id}"]`);
    await expect(taskCard).toBeVisible();
    await expect(taskCard).toContainText(projectName);
    await surveyorPage.screenshot({ path: path.join(screenshotRoot, `after-03-surveyor-todos-390-${suffix}.png`) });
    await taskCard.getByRole("link", { name: "打开任务" }).click();
    await surveyorPage.waitForURL((url) => url.pathname === `/admin/survey-tasks/${dispatch.id}`);
    const reportForm = surveyorPage.locator("[data-survey-field-report-form]");
    await expect(reportForm).toBeVisible();
    await reportForm.locator('input[name="surveyUnit"]').fill("DEMO_MOCK 广州旧楼加装勘察组");
    await reportForm.locator('input[name="floorCount"]').fill("8");
    await reportForm.locator('input[name="stopCount"]').fill("7");
    await reportForm.locator('input[name="floorHeightM"]').fill("3.2");
    await reportForm.locator('input[name="shaftWidthMm"]').fill("2200");
    await reportForm.locator('input[name="shaftDepthMm"]').fill("1800");
    await reportForm.locator('textarea[name="pendingMaterials"]').fill("DEMO_MOCK 需补：原建筑竣工图。");
    await reportForm.locator('textarea[name="nextStep"]').fill("DEMO_MOCK 现场记录已提交，等待独立审核。");
    const submitPromise = surveyorPage.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/survey-tasks/${dispatch.id}/report`));
    await reportForm.getByRole("button", { name: "提交现场记录" }).click();
    const submitResp = await submitPromise;
    expect(submitResp.status(), await submitResp.text()).toBe(201);
    results.surveyorSubmit = { status: submitResp.status() };
    await surveyorPage.screenshot({ path: path.join(screenshotRoot, `after-04-surveyor-submitted-390-${suffix}.png`) });

    // Outsider cannot operate the task nor see the surveyor task list.
    await signIn(outsiderContext, outsiderUsername, pass("outsider"));
    const tamper = await outsiderContext.request.post(`/api/survey-tasks/${dispatch.id}/report`, {
      data: { projectId, dispatchId: dispatch.id, arrivedAt: new Date(Date.now() - 3_600_000).toISOString(), surveyUnit: "DEMO_MOCK 未授权单位", measurements: { stopCount: 1 }, pendingMaterials: "", nextStep: "未授权修改", attachments: [] },
    });
    results.outsiderTamper = { status: tamper.status() };
    expect(tamper.status()).toBe(403);
    const outsiderList = await outsiderContext.request.get("/admin/survey-tasks");
    expect(await outsiderList.text()).not.toContain("data-surveyor-task-list");

    // Desktop candidate list on a fresh confirmed appointment (second project).
    const second = await createReadyHandoffProject(customerContext.request, `DEMO_MOCK 派工资格桌面 ${suffix.toUpperCase()}`);
    expect([200, 201]).toContain((await adminContext.request.post("/api/admin/sales/assignments", { data: { projectId: second.projectId, handoffId: second.handoffId, salesUserId: salesUser.id } })).status());
    const secondAppointment = await confirmAppointment(customerContext, salesContext, second.projectId, second.handoffId);
    await signIn(desktopContext, salesUsername, salesPassword);
    const desktopPage = await desktopContext.newPage();
    desktopPage.setDefaultTimeout(25_000);
    await desktopPage.goto("/admin/sales", { waitUntil: "networkidle" });
    const desktopForm = desktopPage.locator(`#sales-handoff-${second.handoffId} [data-survey-dispatch-form]`);
    await expect(desktopForm).toBeVisible();
    await desktopForm.scrollIntoViewIfNeeded();
    await desktopPage.screenshot({ path: path.join(screenshotRoot, `after-05-candidate-list-desktop-${suffix}.png`) });

    // Empty state: revoke all surveyor qualifications, reload; the form must show a clear notice.
    await prisma.userRole.deleteMany({ where: { role: { code: "SURVEYOR_QUALIFIED" } } });
    await desktopPage.reload({ waitUntil: "networkidle" });
    const emptyNotice = desktopPage.locator(`#sales-handoff-${second.handoffId} [data-survey-dispatch-empty]`);
    await expect(emptyNotice).toBeVisible();
    await expect(emptyNotice).toContainText("当前没有具备勘察资格的有效账号");
    await desktopForm.scrollIntoViewIfNeeded();
    await desktopPage.screenshot({ path: path.join(screenshotRoot, `after-06-empty-state-desktop-${suffix}.png`) });
    results.emptyState = "shown";

    // Restore the seeded demo surveyor qualification so the isolated demo stays usable.
    const seededSurveyor = await prisma.user.findFirst({
      where: { username: requiredEnv("E2E_SURVEYOR_USERNAME") },
      select: { id: true },
    });
    if (seededSurveyor) {
      await assignGlobalRole(prisma, seededSurveyor.id, "SURVEYOR_QUALIFIED").catch(() => undefined);
    }

    fs.writeFileSync(path.join(screenshotRoot, `acceptance-results-${suffix}.json`), JSON.stringify(results, null, 2));
    console.log("ACCEPTANCE_RESULTS=" + JSON.stringify(results));
  } finally {
    await Promise.all([customerContext, salesContext, surveyorContext, outsiderContext, adminContext, desktopContext].map((c) => c.close().catch(() => undefined)));
    await prisma.$disconnect();
  }
});
