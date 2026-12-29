import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { assignGlobalRole, createSyntheticUser, requiredEnv, signIn, verifyIsolatedTarget } from "../support/first-project-survey";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2uoAAAAASUVORK5CYII=",
  "base64",
);

test("ordinary uploads reject internal claims before creating an intent", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const databaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(databaseUrl);
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const customer = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const outsider = await browser.newContext({ baseURL });

  try {
    const password = requiredEnv("E2E_CUSTOMER_PASSWORD");
    const customerName = requiredEnv("E2E_CUSTOMER_USERNAME");
    const outsiderName = `attachment_outsider_${Date.now().toString(36)}`;
    const outsiderId = await createSyntheticUser(db, { username: outsiderName, name: "DEMO_MOCK 未授权客户", password });
    await assignGlobalRole(db, outsiderId, "CUSTOMER_ACCOUNT");
    await signIn(customer, customerName, password);
    await signIn(outsider, outsiderName, password);

    const project = await customer.request.post("/api/projects", { data: {
      name: "DEMO_MOCK 附件边界验证",
      address: "DEMO_MOCK 广州合成地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    } });
    expect(project.status(), await project.text()).toBe(201);
    const { project: { id: projectId } }: { project: { id: string } } = await project.json();
    const api = `/api/projects/${projectId}/files`;
    const scopeKey = randomUUID();
    const payload = {
      displayName: "DEMO_MOCK 内部附件声明",
      originalFilename: "demo.png",
      declaredMimeType: "image/png",
      declaredSizeBytes: png.byteLength,
      purpose: "FULFILLMENT",
      visibility: "INTERNAL",
      reportVersion: 2,
    };
    const responses = await Promise.all(Array.from({ length: 2 }, () =>
      customer.request.post(`${api}/upload-intents`, {
        headers: { "Idempotency-Key": scopeKey },
        data: payload,
      }),
    ));
    for (const response of responses) {
      expect(response.status(), await response.text()).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    }
    expect(await db.fileUploadIntent.count({ where: { requestKey: scopeKey, projectId } })).toBe(0);
    expect(await db.file.count({ where: { projectId } })).toBe(0);

    const page = await customer.newPage();
    await page.goto(`/projects/${projectId}/files`);
    await expect(page.getByRole("heading", { name: "文件与版本" })).toBeVisible();
    await page.getByLabel("选择文件").setInputFiles({ name: "DEMO_MOCK-customer.png", mimeType: "image/png", buffer: png });
    const [uploaded] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/upload-intents/")),
      page.getByRole("button", { name: "上传并识别" }).click(),
    ]);
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const { fileVersion }: { fileVersion: { id: string; fileId: string } } = await uploaded.json();
    const download = `${api}/${fileVersion.fileId}/versions/${fileVersion.id}/content`;
    const content = await customer.request.get(download);
    expect(content.status()).toBe(200);
    expect(await content.body()).toEqual(png);
    expect(content.headers()["cache-control"]).toBe("private, no-store");
    expect((await outsider.request.get(download)).status()).toBe(403);
    expect((await customer.request.get(download.replace(fileVersion.id, "unbound-version"))).status()).toBe(404);

    const screenshots = path.resolve(requiredEnv("E2E_SCREENSHOT_DIR"));
    fs.mkdirSync(screenshots, { recursive: true });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(screenshots, `attachment-boundary-customer-${width}.png`) });
    }
    console.info(`DEMO_MOCK_PROJECT_ID=${projectId}`);
  } finally {
    await Promise.all([db.$disconnect(), customer.close(), outsider.close()]);
  }
});
