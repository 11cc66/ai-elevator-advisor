import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
  type Browser,
  type Page,
  type Response,
} from "@playwright/test";

import { verifyTriRoleTarget } from "../../scripts/test-db/verify-tri-role-target";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

async function verifyIsolatedTarget(ownerDatabaseUrl: string): Promise<void> {
  const result = await verifyTriRoleTarget({
    ownerDatabaseUrl,
    webDatabaseUrl: requiredEnv("TRI_ROLE_WEB_DATABASE_URL"),
    workerDatabaseUrl:
      process.env.TRI_ROLE_WORKER_DATABASE_URL?.trim() || null,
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
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", {
    name: "登录",
    exact: true,
  }).click();
  await expect(page).toHaveURL(/\/(?:projects|admin)(?:\/|$)/);
}

async function createUser(
  prisma: PrismaClient,
  input: {
    username: string;
    password: string;
    displayName: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: input.displayName,
      email: `${input.username}@demo.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
  });
  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(input.password),
    },
  });
  return userId;
}

async function assignRole(
  prisma: PrismaClient,
  input: {
    userId: string;
    roleCode: string;
    projectId?: string;
  },
): Promise<void> {
  const role = await prisma.role.findUniqueOrThrow({
    where: { code: input.roleCode },
    select: { id: true },
  });
  await prisma.userRole.create({
    data: {
      id: randomUUID(),
      userId: input.userId,
      roleId: role.id,
      scope: input.projectId ? "PROJECT" : "GLOBAL",
      projectId: input.projectId ?? null,
    },
  });
}

async function requestAs(
  browser: Browser,
  input: {
    username: string;
    password: string;
    projectId: string;
  },
): Promise<{
  status: number;
  body: unknown;
  html: string;
  rscStatus: number;
  rsc: string;
}> {
  const context = await browser.newContext({
    baseURL: requiredEnv("E2E_EXTERNAL_BASE_URL"),
  });
  try {
    const page = await context.newPage();
    await fillLogin(page, input.username, input.password);
    const response = await page.request.get(
      `/api/projects/${input.projectId}/selection-runs`,
    );
    const body = await response.json().catch(() => null);
    if (response.status() !== 200) {
      return {
        status: response.status(),
        body,
        html: "",
        rscStatus: 0,
        rsc: "",
      };
    }
    const htmlResponse = await page.request.get(
      `/projects/${input.projectId}`,
    );
    const rscCapture: { response: Response | null } = {
      response: null,
    };
    page.on("response", (response) => {
      const isTarget = response
        .url()
        .includes(`/projects/${input.projectId}`);
      const isRsc =
        response.headers()["content-type"]?.includes(
          "text/x-component",
        ) === true ||
        response.request().headers().rsc === "1" ||
        response.request().headers()["next-router-state-tree"] !==
          undefined;
      if (isTarget && isRsc && rscCapture.response === null) {
        rscCapture.response = response;
      }
    });
    await page.goto("/projects", {
      waitUntil: "domcontentloaded",
    });
    const projectCard = page.locator(
      `[data-project-id="${input.projectId}"]`,
    );
    await expect(projectCard).toBeVisible();
    await projectCard.click();
    await page.waitForURL(
      new RegExp(`/projects/${input.projectId}(?:\\?|$)`),
    );
    await expect
      .poll(() => rscCapture.response !== null)
      .toBe(true);
    const rscResponse = rscCapture.response;
    if (rscResponse === null) {
      throw new Error("RSC_NAVIGATION_RESPONSE_NOT_CAPTURED");
    }
    return {
      status: response.status(),
      body,
      html: await htmlResponse.text(),
      rscStatus: rscResponse.status(),
      rsc: await rscResponse.text(),
    };
  } finally {
    await context.close();
  }
}

function collectObjectKeys(
  value: unknown,
  keys = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectObjectKeys(item, keys);
    }
    return keys;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      collectObjectKeys(item, keys);
    }
  }
  return keys;
}

test("selection public API and RSC surface use a minimal authorized DTO", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const suffix = Date.now().toString(36).toLowerCase();
  const marker = `SENSITIVE_R2_${suffix.toUpperCase()}`;

  await verifyIsolatedTarget(ownerDatabaseUrl);
  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: ownerDatabaseUrl,
      },
    },
  });

  try {
    const ownerContext = await browser.newContext({
      baseURL: requiredEnv("E2E_EXTERNAL_BASE_URL"),
    });
    let projectId: string;
    let requirementId: string;
    let selectionRunId: string;
    let ownerUserId: string;
    try {
      const page = await ownerContext.newPage();
      await fillLogin(page, customerUsername, customerPassword);
      const projectResponse = await page.request.post("/api/projects", {
        data: {
          name: `DEMO_MOCK R2 API matrix ${suffix}`,
          address: "中国广东省广州市越秀区 DEMO_MOCK R2 合成地址",
          installationScenario: "OLD_BUILDING_ADDITION",
        },
      });
      expect(
        projectResponse.status(),
        await projectResponse.text(),
      ).toBe(201);
      projectId = (
        (await projectResponse.json()) as {
          project: { id: string };
        }
      ).project.id;

      const conversation = await page.request.post(
        `/api/projects/${projectId}/advisor/conversations`,
        { data: { installationScenario: "OLD_BUILDING_ADDITION" } },
      );
      expect(conversation.status(), await conversation.text()).toBe(201);
      const conversationId = (
        (await conversation.json()) as {
          conversation: { id: string };
        }
      ).conversation.id;
      const message = await page.request.post(
        `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
        {
          data: {
            content:
              "住宅旧楼加装，8层，层高3米，预算40-50万，外装不允许。",
          },
        },
      );
      expect(message.status(), await message.text()).toBe(201);
      const draft = (
        (await message.json()) as {
          requirement: { version: number };
        }
      ).requirement;
      const manualPatch = await page.request.patch(
        `/api/projects/${projectId}/requirements`,
        {
          data: {
            expectedVersion: draft.version,
            buildingDescription: marker,
          },
        },
      );
      expect(
        manualPatch.status(),
        await manualPatch.text(),
      ).toBe(200);
      const editable = (
        (await manualPatch.json()) as {
          requirement: { version: number };
        }
      ).requirement;
      const confirmed = await page.request.post(
        `/api/projects/${projectId}/requirements/confirm`,
        { data: { expectedVersion: editable.version } },
      );
      expect(confirmed.status(), await confirmed.text()).toBe(200);
      const confirmedRequirement = (
        (await confirmed.json()) as {
          requirement: { id: string; version: number };
        }
      ).requirement;
      requirementId = confirmedRequirement.id;
      const selection = await page.request.post(
        `/api/projects/${projectId}/selection-runs`,
        {
          data: {
            requirementVersion: confirmedRequirement.version,
          },
        },
      );
      expect(selection.status(), await selection.text()).toBe(201);
      selectionRunId = (
        (await selection.json()) as { run: { id: string } }
      ).run.id;
      ownerUserId = (
        await prisma.user.findFirstOrThrow({
          where: { username: customerUsername },
          select: { id: true },
        })
      ).id;
    } finally {
      await ownerContext.close();
    }

    const readOnlyRole = await prisma.role.upsert({
      where: { code: "TEST_R2_PROJECT_READ_ONLY" },
      create: {
        code: "TEST_R2_PROJECT_READ_ONLY",
        name: "R2 项目只读隔离身份",
        description: "Synthetic isolated test role",
        isSystem: false,
      },
      update: {},
    });
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionCode: {
          roleId: readOnlyRole.id,
          permissionCode: "project.read",
        },
      },
      create: {
        roleId: readOnlyRole.id,
        permissionCode: "project.read",
      },
      update: {},
    });

    const identities = {
      sales: {
        username: `r2_sales_${suffix}`,
        roleCode: "SALES",
      },
      quoteReviewer: {
        username: `r2_quote_${suffix}`,
        roleCode: "QUOTE_REVIEWER",
      },
      surveyReviewer: {
        username: `r2_survey_${suffix}`,
        roleCode: "SURVEY_REVIEWER",
      },
      unauthorizedSales: {
        username: `r2_unassigned_sales_${suffix}`,
        roleCode: null,
      },
      otherCustomer: {
        username: `r2_other_customer_${suffix}`,
        roleCode: "CUSTOMER_ACCOUNT",
      },
      readOnly: {
        username: `r2_readonly_${suffix}`,
        roleCode: "TEST_R2_PROJECT_READ_ONLY",
      },
    } as const;

    for (const identity of Object.values(identities)) {
      const userId = await createUser(prisma, {
        username: identity.username,
        password: customerPassword,
        displayName: `DEMO_MOCK ${identity.username}`,
      });
      if (identity.roleCode) {
        await assignRole(prisma, {
          userId,
          roleCode: identity.roleCode,
          projectId:
            identity.roleCode === "CUSTOMER_ACCOUNT"
              ? undefined
              : projectId,
        });
      }
    }

    const authorized = [
      {
        label: "customer",
        username: customerUsername,
      },
      {
        label: "project sales",
        username: identities.sales.username,
      },
      {
        label: "quote reviewer",
        username: identities.quoteReviewer.username,
      },
      {
        label: "survey reviewer",
        username: identities.surveyReviewer.username,
      },
      {
        label: "project read only",
        username: identities.readOnly.username,
      },
    ];
    for (const identity of authorized) {
      const result = await requestAs(browser, {
        username: identity.username,
        password: customerPassword,
        projectId,
      });
      expect(
        result.status,
        `${identity.label}: ${JSON.stringify(result.body)}`,
      ).toBe(200);
      console.log(
        `R3_API_MATRIX_ACCESS=${identity.label}:200`,
      );
      const body = result.body as {
        runs: Array<Record<string, unknown>>;
      };
      expect(body.runs).toHaveLength(1);
      expect(Object.keys(body.runs[0] ?? {}).sort()).toEqual([
        "createdAt",
        "id",
        "projectId",
        "requirementId",
        "result",
        "rulesVersion",
        "status",
      ]);
      const serialized = JSON.stringify(body);
      const objectKeys = collectObjectKeys(body);
      for (const forbidden of [
        "inputSnapshot",
        "requirement",
        "fieldSources",
        "fieldProvenance",
        "sourceText",
        "sourceRef",
        "sourceRefs",
        "positionData",
        "conversationId",
        "messageId",
        "requestId",
      ]) {
        expect(objectKeys.has(forbidden), forbidden).toBe(false);
      }
      expect(serialized).not.toContain(marker);
      expect(result.html).not.toContain(marker);
      expect(result.html).not.toContain("inputSnapshot");
      expect(result.html).not.toContain("fieldSources");
      expect(result.html).not.toContain("fieldProvenance");
      expect(result.rscStatus).toBe(200);
      expect(result.rsc).not.toContain(marker);
      expect(result.rsc).not.toContain("inputSnapshot");
      expect(result.rsc).not.toContain("fieldSources");
      expect(result.rsc).not.toContain("fieldProvenance");
    }

    for (const identity of [
      {
        label: "unauthorized sales",
        username: identities.unauthorizedSales.username,
      },
      {
        label: "other customer",
        username: identities.otherCustomer.username,
      },
    ]) {
      const result = await requestAs(browser, {
        username: identity.username,
        password: customerPassword,
        projectId,
      });
      expect(
        result.status,
        `${identity.label}: ${JSON.stringify(result.body)}`,
      ).toBe(403);
      console.log(
        `R3_API_MATRIX_ACCESS=${identity.label}:403`,
      );
    }

    const storedRun = await prisma.selectionRun.findUniqueOrThrow({
      where: { id: selectionRunId },
      select: {
        projectId: true,
        requirementId: true,
        inputSnapshot: true,
      },
    });
    expect(storedRun).toMatchObject({
      projectId,
      requirementId,
      inputSnapshot: {
        projectId,
        requirementId,
        requirementStatus: "CUSTOMER_CONFIRMED",
        products: expect.any(Array),
      },
    });
    const storedRequirement =
      await prisma.buildingRequirement.findUniqueOrThrow({
        where: { id: requirementId },
        select: { fields: true },
      });
    expect(JSON.stringify(storedRequirement.fields)).toContain(marker);
    expect(JSON.stringify(storedRequirement.fields)).toContain(
      "fieldSources",
    );
    expect(JSON.stringify(storedRequirement.fields)).toContain(
      "fieldProvenance",
    );

    console.log(`R3_API_MATRIX_PROJECT_ID=${projectId}`);
    console.log(`R3_API_MATRIX_OWNER_USER_ID=${ownerUserId}`);
    console.log(`R3_API_MATRIX_REQUIREMENT_ID=${requirementId}`);
    console.log(`R3_API_MATRIX_SELECTION_RUN_ID=${selectionRunId}`);
  } finally {
    await prisma.$disconnect();
  }
});
