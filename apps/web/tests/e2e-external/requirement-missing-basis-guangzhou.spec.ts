import { openCustomerSelectionDetails } from "../support/customer-selection-details";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function verifyIsolatedTarget(ownerDatabaseUrl: string): Promise<void> {
  const workerDatabaseUrl =
    process.env.TRI_ROLE_WORKER_DATABASE_URL?.trim() || null;
  const result = await verifyTriRoleTarget({
    ownerDatabaseUrl,
    webDatabaseUrl: requiredEnv("TRI_ROLE_WEB_DATABASE_URL"),
    workerDatabaseUrl,
    expectedDatabaseName: requiredEnv(
      "TRI_ROLE_EXPECTED_DATABASE_NAME",
    ),
    expectedMarker: requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
    forbiddenDatabaseNames: requiredEnv(
      "TRI_ROLE_FORBIDDEN_DATABASES",
    )
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    expectedWebRole: requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
    expectedWorkerRole:
      process.env.TRI_ROLE_EXPECTED_WORKER_ROLE?.trim() || null,
  });

  expect(result.owner.databaseRole).not.toBe(result.web.databaseRole);
  expect(result.web.databaseRole).toBe(
    requiredEnv("TRI_ROLE_EXPECTED_WEB_ROLE"),
  );
  expect(result.owner.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
  expect(result.web.marker).toBe(
    requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
  );
}

async function fillLogin(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", {
    name: "登录",
    exact: true,
  }).click();
}

interface RequirementResponse {
  requirement: {
    id: string;
    version: number;
    status: "DRAFT" | "CUSTOMER_CONFIRMED";
    missingFields: string[];
    fields: {
      buildingUse?: string;
      floorCount?: number;
      floorHeight?: number;
      buildingHeight?: number;
      budgetMax?: number;
      externalInstallationAllowed?: boolean;
    };
  };
}

interface SelectionResponse {
  run: {
    id: string;
    requirementId: string;
    status: "COMPLETED" | "NO_VALID_MATCH";
    result: {
      rulesVersion: string;
      derivedTargets: {
        stopCount?: number;
        minimumCapacityKg?: number;
        minimumSpeedMps?: number;
        estimatedBuildingHeightM?: number;
      };
    };
  };
}

test("missing-input follow-up and selection basis stay bound to confirmed requirement versions", async ({
  browser,
  page,
}) => {
  test.setTimeout(600_000);
  page.setDefaultTimeout(20_000);
  page.setDefaultNavigationTimeout(40_000);

  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const suffix = Date.now().toString(36).toLowerCase();
  const projectName =
    `DEMO_MOCK 广州旧楼需求依据 ${suffix.toUpperCase()}`;
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/requirement-missing-basis-guangzhou",
  );

  await verifyIsolatedTarget(ownerDatabaseUrl);
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: ownerDatabaseUrl,
      },
    },
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login", { waitUntil: "networkidle" });
    await fillLogin(page, customerUsername, customerPassword);
    await expect(page).toHaveURL(/\/projects$/);

    await page.getByRole("link", { name: "新建项目" }).click();
    await expect(page).toHaveURL(/\/projects\/new$/);
    await page.getByLabel("项目名称").fill(projectName);
    await page
      .getByLabel("项目地址")
      .fill("中国广东省广州市越秀区 DEMO_MOCK 需求依据合成地址");
    await page
      .getByLabel("安装场景")
      .selectOption("OLD_BUILDING_ADDITION");

    const projectResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/api/projects"),
    );
    await page
      .getByRole("button", { name: "创建并开始 AI 顾问" })
      .click();
    const projectResponse = await projectResponsePromise;
    expect(projectResponse.status(), await projectResponse.text()).toBe(201);
    const projectId = (
      (await projectResponse.json()) as {
        project: { id: string };
      }
    ).project.id;

    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor$`),
    );
    const conversationResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/advisor/conversations`,
        ),
    );
    await page
      .getByRole("button", { name: "开始需求对话" })
      .click();
    const conversationResponse = await conversationResponsePromise;
    expect(
      conversationResponse.status(),
      await conversationResponse.text(),
    ).toBe(201);
    const conversationId = (
      (await conversationResponse.json()) as {
        conversation: { id: string };
      }
    ).conversation.id;
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    const partialResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill("住宅，建筑总高24米。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const partialResponse = await partialResponsePromise;
    expect(partialResponse.status(), await partialResponse.text()).toBe(201);
    const partial = (await partialResponse.json()) as RequirementResponse;

    expect(partial.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      buildingHeight: 24,
    });
    expect(partial.requirement.fields.floorCount).toBeUndefined();
    expect(partial.requirement.missingFields).not.toContain(
      "buildingHeightOrFloorHeight",
    );
    expect(partial.requirement.missingFields).toEqual(
      expect.arrayContaining([
        "floorCount",
        "budgetMax",
        "externalInstallationAllowed",
      ]),
    );
    await expect(
      page.locator('input[name="buildingHeight"]'),
    ).toHaveValue("24");
    await expect(
      page.getByText(
        /待补充：楼层数量、预算上限、是否允许外装/,
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "确认需求" }),
    ).toBeDisabled();

    const prematureConfirm = await page.request.post(
      `/api/projects/${projectId}/requirements/confirm`,
      { data: { expectedVersion: partial.requirement.version } },
    );
    expect(
      prematureConfirm.status(),
      await prematureConfirm.text(),
    ).toBe(409);
    expect(
      ((await prematureConfirm.json()) as {
        error: { code: string };
      }).error.code,
    ).toBe("REQUIREMENT_INCOMPLETE");

    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-01-partial-follow-up.png",
      ),
      fullPage: true,
    });

    await page.locator('input[name="floorCount"]').fill("9");
    await page.locator('input[name="budgetMax"]').fill("600000");

    const externalResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill("外装不允许。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const externalResponse = await externalResponsePromise;
    expect(externalResponse.status(), await externalResponse.text()).toBe(201);
    const external =
      (await externalResponse.json()) as RequirementResponse;
    expect(
      external.requirement.fields.externalInstallationAllowed,
    ).toBe(false);
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toHaveValue("9");
    await expect(
      page.locator('input[name="budgetMax"]'),
    ).toHaveValue("600000");

    const completeResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill("共8层，预算40-50万。");
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const completeResponse = await completeResponsePromise;
    expect(completeResponse.status(), await completeResponse.text()).toBe(201);
    const complete =
      (await completeResponse.json()) as RequirementResponse;
    expect(complete.requirement.missingFields).toEqual([]);
    expect(complete.requirement.fields).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      buildingHeight: 24,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
    });
    await expect(
      page.locator('select[name="externalInstallationAllowed"]'),
    ).toHaveValue("false");
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toHaveValue("9");
    await expect(
      page.locator('input[name="budgetMax"]'),
    ).toHaveValue("600000");
    await expect(
      page.getByText(/页面已保留你的本地输入/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "确认需求" }),
    ).toBeDisabled();
    await expect(
      page.getByText("需求信息已基本齐全，请核对结构化需求并确认。"),
    ).toBeVisible();

    await page.locator('input[name="floorCount"]').fill("8");
    await page.locator('input[name="budgetMax"]').fill("500000");
    const saveCompleteResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements`,
        ),
    );
    await page
      .getByRole("button", { name: "保存修改" })
      .click();
    const saveCompleteResponse =
      await saveCompleteResponsePromise;
    expect(
      saveCompleteResponse.status(),
      await saveCompleteResponse.text(),
    ).toBe(200);
    const completeSaved =
      ((await saveCompleteResponse.json()) as RequirementResponse)
        .requirement;
    expect(completeSaved.fields).toMatchObject({
      floorCount: 8,
      budgetMax: 500_000,
    });
    await expect(
      page.getByText(/有未保存的表单修改/),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "确认需求" }),
    ).toBeEnabled();

    const confirmResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const confirmResponse = await confirmResponsePromise;
    expect(confirmResponse.status(), await confirmResponse.text()).toBe(200);
    const firstConfirmed =
      ((await confirmResponse.json()) as RequirementResponse)
        .requirement;
    expect(firstConfirmed.status).toBe("CUSTOMER_CONFIRMED");

    const firstSelectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const firstSelectionResponse =
      await firstSelectionResponsePromise;
    expect(
      firstSelectionResponse.status(),
      await firstSelectionResponse.text(),
    ).toBe(201);
    const firstRun =
      ((await firstSelectionResponse.json()) as SelectionResponse).run;
    expect(firstRun.requirementId).toBe(firstConfirmed.id);
    expect(firstRun.result.derivedTargets).toMatchObject({
      estimatedBuildingHeightM: 24,
    });
    expect(firstRun.result.derivedTargets.minimumCapacityKg).toBeUndefined();
    expect(firstRun.result.derivedTargets.minimumSpeedMps).toBeUndefined();
    const stalePatch = await page.request.patch(
      `/api/projects/${projectId}/requirements`,
      {
        data: {
          expectedVersion: firstConfirmed.version - 1,
          buildingUse: "办公",
        },
      },
    );
    expect(stalePatch.status(), await stalePatch.text()).toBe(409);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await openCustomerSelectionDetails(page, firstRun.id);
    const firstRunCard = page.locator(
      `[data-selection-run-id="${firstRun.id}"]`,
    );
    await expect(firstRunCard).toBeVisible();
    await expect(
      firstRunCard.locator(
        '[data-selection-basis="AVAILABLE"]',
      ),
    ).toBeVisible();
    await expect(
      firstRunCard.locator("[data-building-height-source]"),
    ).toHaveAttribute("data-building-height-source", "CUSTOMER_STATED");
    await expect(
      firstRunCard.locator("[data-requirement-version]"),
    ).toHaveAttribute(
      "data-requirement-version",
      String(firstConfirmed.version),
    );
    await expect(firstRunCard).toContainText("客户填写");
    await expect(firstRunCard).toContainText("24 m");
    await expect(firstRunCard).toContainText("规则版本 v1.1.0");
    await expect(firstRunCard).toContainText(
      "当前规则不根据楼层数推导最低载重或速度",
    );
    await expect(firstRunCard).toContainText(
      "本依据来自已记录需求与确定性规则",
    );
    const summaryCard = page
      .locator("article")
      .filter({ hasText: "需求摘要" });
    await expect(summaryCard).toContainText("建筑总高");
    await expect(summaryCard).toContainText("24 m");

    const storedFirstRun = await prisma.selectionRun.findUniqueOrThrow({
      where: { id: firstRun.id },
      select: {
        requirementId: true,
        inputSnapshot: true,
      },
    });
    expect(storedFirstRun.requirementId).toBe(firstConfirmed.id);
    expect(storedFirstRun.inputSnapshot).toMatchObject({
      projectId,
      requirementId: firstConfirmed.id,
      requirementVersion: firstConfirmed.version,
      requirementStatus: "CUSTOMER_CONFIRMED",
      confirmedFields: {
        buildingUse: "住宅",
        floorCount: 8,
        buildingHeight: 24,
        budgetMax: 500_000,
        externalInstallationAllowed: false,
      },
      buildingHeightBasis: {
        source: "CUSTOMER_STATED",
        valueM: 24,
      },
    });

    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-02-selection-basis-customer-height.png",
      ),
      fullPage: true,
    });

    await page
      .getByRole("link", { name: "AI 需求顾问" })
      .click();
    await page
      .getByRole("link")
      .filter({
        has: page.getByRole("heading", { name: "顾问会话" }),
      })
      .first()
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}/advisor/[^/]+$`),
    );

    await page.locator('input[name="floorCount"]').fill("9");
    await expect(
      page.getByRole("button", { name: "生成初步方案" }),
    ).toBeDisabled();
    await expect(
      page.getByText(/有未保存的表单修改/),
    ).toBeVisible();

    const messageCountBefore = await prisma.advisorMessage.count({
      where: { conversationId },
    });
    const requirementCountBefore =
      await prisma.buildingRequirement.count({
        where: { projectId },
      });
    const revisionCountBefore =
      await prisma.requirementRevision.count({
        where: {
          requirement: {
            projectId,
          },
        },
      });
    const otherContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport: { width: 390, height: 844 },
      storageState: await page.context().storageState(),
    });
    try {
      const otherPage = await otherContext.newPage();
      await otherPage.goto(`/projects/${projectId}`, {
        waitUntil: "networkidle",
      });
      const otherPatch = await otherPage.evaluate(
        async (input) => {
          const response = await fetch(input.url, {
            method: "PATCH",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input.body),
          });
          return {
            status: response.status,
            text: await response.text(),
          };
        },
        {
          url: `/api/projects/${projectId}/requirements`,
          body: {
            expectedVersion: firstConfirmed.version,
            floorHeight: 3,
            clearFields: ["buildingHeight"],
          },
        },
      );
      expect(
        otherPatch.status,
        otherPatch.text,
      ).toBe(200);
      const otherRequirement = (
        (JSON.parse(otherPatch.text) as RequirementResponse)
      ).requirement;
      expect(otherRequirement.status).toBe("DRAFT");
      expect(otherRequirement.fields.buildingHeight).toBeUndefined();
      expect(otherRequirement.fields.floorHeight).toBe(3);
    } finally {
      await otherContext.close();
    }

    await page
      .getByPlaceholder(/住宅旧楼加装/)
      .fill("共9层。");
    const syncResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements`,
        ),
    );
    const staleChatResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const staleChatResponse = await staleChatResponsePromise;
    expect(
      staleChatResponse.status(),
      await staleChatResponse.text(),
    ).toBe(409);
    const syncResponse = await syncResponsePromise;
    expect(syncResponse.status(), await syncResponse.text()).toBe(200);
    await expect(
      page.getByText(
        /需求已在其他页面更新，已同步到最新需求版本/,
      ),
    ).toBeVisible();
    await expect(
      page.getByText(/以下字段需要你核对/),
    ).toContainText("建筑总高");
    await expect(
      page.locator('input[name="floorCount"]'),
    ).toHaveValue("9");
    await expect(
      page.locator('input[name="buildingHeight"]'),
    ).toHaveValue("");
    await expect(
      page.locator('input[name="floorHeight"]'),
    ).toHaveValue("3");
    await expect(
      page.getByPlaceholder(/住宅旧楼加装/),
    ).toHaveValue("共9层。");
    expect(
      await prisma.advisorMessage.count({
        where: { conversationId },
      }),
    ).toBe(messageCountBefore);
    expect(
      await prisma.buildingRequirement.count({
        where: { projectId },
      }),
    ).toBe(requirementCountBefore + 1);
    expect(
      await prisma.requirementRevision.count({
        where: {
          requirement: {
            projectId,
          },
        },
      }),
    ).toBe(revisionCountBefore + 1);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-03-chat-version-conflict-in-page-sync.png",
      ),
      fullPage: true,
    });

    const retryResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await page
      .getByRole("button", { name: "发送", exact: true })
      .click();
    const retryResponse = await retryResponsePromise;
    expect(
      retryResponse.status(),
      await retryResponse.text(),
    ).toBe(201);
    const retried =
      (await retryResponse.json()) as RequirementResponse;
    expect(retried.requirement.version).toBe(
      firstConfirmed.version + 2,
    );
    expect(retried.requirement.fields).toMatchObject({
      floorCount: 9,
      floorHeight: 3,
    });
    expect(retried.requirement.fields.buildingHeight).toBeUndefined();
    await expect(
      page.getByPlaceholder(/住宅旧楼加装/),
    ).toHaveValue("");
    expect(
      await prisma.advisorMessage.count({
        where: { conversationId },
      }),
    ).toBe(messageCountBefore + 2);
    expect(
      await prisma.buildingRequirement.count({
        where: { projectId },
      }),
    ).toBe(requirementCountBefore + 2);
    expect(
      await prisma.requirementRevision.count({
        where: {
          requirement: {
            projectId,
          },
        },
      }),
    ).toBe(revisionCountBefore + 2);
    const latestMessages = await prisma.advisorMessage.findMany({
      where: { conversationId },
      orderBy: { sequence: "desc" },
      take: 2,
      select: {
        role: true,
        content: true,
      },
    });
    expect(latestMessages.reverse()).toMatchObject([
      {
        role: "USER",
        content: "共9层。",
      },
      {
        role: "ASSISTANT",
      },
    ]);
    await expect(
      page.locator('input[name="buildingHeight"]'),
    ).toHaveValue("");
    await expect(
      page.locator('input[name="floorHeight"]'),
    ).toHaveValue("3");

    const revisedResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements`,
        ),
    );
    await page.locator('input[name="floorCount"]').fill("8");
    await page
      .getByRole("button", { name: "保存修改" })
      .click();
    const revisedResponse = await revisedResponsePromise;
    expect(revisedResponse.status(), await revisedResponse.text()).toBe(200);
    const revised =
      ((await revisedResponse.json()) as RequirementResponse)
        .requirement;
    expect(revised.id).not.toBe(firstConfirmed.id);
    expect(revised.status).toBe("DRAFT");
    expect(revised.fields.buildingHeight).toBeUndefined();
    expect(revised.fields.floorHeight).toBe(3);

    const secondConfirmResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/requirements/confirm`,
        ),
    );
    await page
      .getByRole("button", { name: "确认需求" })
      .click();
    const secondConfirmResponse =
      await secondConfirmResponsePromise;
    expect(
      secondConfirmResponse.status(),
      await secondConfirmResponse.text(),
    ).toBe(200);
    const secondConfirmed =
      ((await secondConfirmResponse.json()) as RequirementResponse)
        .requirement;

    const secondSelectionResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(
          `/api/projects/${projectId}/selection-runs`,
        ),
    );
    await page
      .getByRole("button", { name: "生成初步方案" })
      .click();
    const secondSelectionResponse =
      await secondSelectionResponsePromise;
    expect(
      secondSelectionResponse.status(),
      await secondSelectionResponse.text(),
    ).toBe(201);
    const secondRun =
      ((await secondSelectionResponse.json()) as SelectionResponse).run;
    expect(secondRun.requirementId).toBe(secondConfirmed.id);
    expect(secondRun.requirementId).not.toBe(firstRun.requirementId);
    expect(
      secondRun.result.derivedTargets.estimatedBuildingHeightM,
    ).toBe(24);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${projectId}$`),
    );

    await openCustomerSelectionDetails(page, secondRun.id);
    await openCustomerSelectionDetails(page, firstRun.id);
    const runCards = page.locator("[data-selection-run-id]");
    await expect(runCards).toHaveCount(2);
    const secondRunCard = page.locator(
      `[data-selection-run-id="${secondRun.id}"]`,
    );
    await expect(firstRunCard).toHaveAttribute(
      "data-selection-current",
      "false",
    );
    await expect(secondRunCard).toHaveAttribute(
      "data-selection-current",
      "true",
    );
    await expect(
      firstRunCard.locator("[data-requirement-version]"),
    ).toHaveAttribute(
      "data-requirement-version",
      String(firstConfirmed.version),
    );
    await expect(
      secondRunCard.locator("[data-requirement-version]"),
    ).toHaveAttribute(
      "data-requirement-version",
      String(secondConfirmed.version),
    );
    await expect(
      firstRunCard.locator("[data-building-height-source]"),
    ).toHaveAttribute(
      "data-building-height-source",
      "CUSTOMER_STATED",
    );
    await expect(
      secondRunCard.locator("[data-building-height-source]"),
    ).toHaveAttribute("data-building-height-source", "DERIVED");
    await expect(firstRunCard).toContainText("24 m");
    await expect(secondRunCard).toContainText("24 m");
    await expect(secondRunCard).toContainText(
      "按楼层和层高推算",
    );
    await expect(firstRunCard).toContainText("历史选型");
    await expect(secondRunCard).toContainText("当前需求选型");

    const storedRuns = await prisma.selectionRun.findMany({
      where: {
        id: { in: [firstRun.id, secondRun.id] },
      },
      select: {
        id: true,
        requirementId: true,
      },
    });
    expect(storedRuns).toEqual(
      expect.arrayContaining([
        {
          id: firstRun.id,
          requirementId: firstConfirmed.id,
        },
        {
          id: secondRun.id,
          requirementId: secondConfirmed.id,
        },
      ]),
    );
    const storedFirstRequirement =
      await prisma.buildingRequirement.findUniqueOrThrow({
        where: { id: firstConfirmed.id },
        select: {
          status: true,
          fields: true,
        },
      });
    expect(storedFirstRequirement.status).toBe("CUSTOMER_CONFIRMED");
    expect(storedFirstRequirement.fields).toMatchObject({
      buildingHeight: 24,
      externalInstallationAllowed: false,
    });
    const storedSecondRequirement =
      await prisma.buildingRequirement.findUniqueOrThrow({
        where: { id: secondConfirmed.id },
        select: {
          status: true,
          fields: true,
        },
      });
    expect(storedSecondRequirement.status).toBe(
      "CUSTOMER_CONFIRMED",
    );
    expect(storedSecondRequirement.fields).toMatchObject({
      floorHeight: 3,
      externalInstallationAllowed: false,
    });
    expect(
      (storedSecondRequirement.fields as Record<string, unknown>)
        .buildingHeight,
    ).toBeUndefined();
    const storedSecondRun =
      await prisma.selectionRun.findUniqueOrThrow({
        where: { id: secondRun.id },
        select: { inputSnapshot: true },
      });
    expect(storedSecondRun.inputSnapshot).toMatchObject({
      projectId,
      requirementId: secondConfirmed.id,
      buildingHeightBasis: {
        source: "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT",
        valueM: 24,
      },
    });

    const runsApi = await page.request.get(
      `/api/projects/${projectId}/selection-runs`,
    );
    expect(runsApi.status(), await runsApi.text()).toBe(200);
    const runsApiBody = (await runsApi.json()) as {
      runs: Array<Record<string, unknown>>;
    };
    const firstFromApi = runsApiBody.runs.find(
      (run) => run.id === firstRun.id,
    );
    const secondFromApi = runsApiBody.runs.find(
      (run) => run.id === secondRun.id,
    );
    expect(firstFromApi).toBeDefined();
    expect(secondFromApi).toBeDefined();
    for (const run of [firstFromApi, secondFromApi]) {
      expect(Object.keys(run ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "projectId",
        "requirementId",
        "result",
        "rulesVersion",
        "status",
      ]);
      expect(run).not.toHaveProperty("inputSnapshot");
      expect(run).not.toHaveProperty("requirement");
      expect(JSON.stringify(run)).not.toContain("fieldSources");
      expect(JSON.stringify(run)).not.toContain("fieldProvenance");
    }
    expect(firstFromApi?.requirementId).toBe(firstConfirmed.id);
    expect(secondFromApi?.requirementId).toBe(secondConfirmed.id);

    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-04-version-bound-selection-history.png",
      ),
      fullPage: true,
    });

    console.log(`REQUIREMENT_BASIS_PROJECT_ID=${projectId}`);
    console.log(
      `REQUIREMENT_BASIS_FIRST_REQUIREMENT_ID=${firstConfirmed.id}`,
    );
    console.log(
      `REQUIREMENT_BASIS_SECOND_REQUIREMENT_ID=${secondConfirmed.id}`,
    );
    console.log(
      `REQUIREMENT_BASIS_FIRST_SELECTION_RUN_ID=${firstRun.id}`,
    );
    console.log(
      `REQUIREMENT_BASIS_SECOND_SELECTION_RUN_ID=${secondRun.id}`,
    );
  } finally {
    await prisma.$disconnect();
  }
});
