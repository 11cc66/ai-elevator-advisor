import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PrismaClient } from "@prisma/client";
import {
  expect,
  test,
  type APIResponse,
  type Browser,
  type BrowserContext,
} from "@playwright/test";

import {
  assignGlobalRole,
  createReadyHandoffProject,
  createSyntheticUser,
  requiredEnv,
  signIn,
  verifyIsolatedTarget,
} from "../support/first-project-survey";
import {
  buildCustomerQuotePendingListPayload,
  executeCustomerQuotePendingListCommand,
  readSalesCommandSigningConfig,
  signSalesActorClaim,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../../src/modules/mvp/sales-command-claim";
import { prisma as webPrisma } from "../../src/server/prisma";

test.use({
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});

interface ProjectFixture {
  projectId: string;
  handoffId: string;
}

interface PublishedQuote {
  versionId: string;
  publicationId: string;
}

interface QuoteResponseResult {
  responseId: string;
  publicationId: string;
  responseType: string;
  version: number;
}

function isoAfterDays(days: number): string {
  return new Date(
    Date.now() + days * 24 * 60 * 60 * 1000,
  ).toISOString();
}

async function jsonResponse<T>(
  response: APIResponse,
  allowedStatuses: readonly number[],
  label: string,
): Promise<T> {
  const status = response.status();
  const text = await response.text();
  expect(
    allowedStatuses,
    `${label} failed with HTTP ${status}: ${text.slice(0, 800)}`,
  ).toContain(status);
  return (text ? JSON.parse(text) : {}) as T;
}

async function createAuthenticatedContext(
  browser: Browser,
  baseURL: string,
  contexts: BrowserContext[],
  username: string,
  password: string,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    extraHTTPHeaders: { Origin: baseURL },
  });
  contexts.push(context);
  await signIn(context, username, password);
  return context;
}

function queryIsolatedAsPostgres(
  ownerDatabaseUrl: string,
  sql: string,
  variables: Record<string, string> = {},
): string {
  const databaseUrl = new URL(ownerDatabaseUrl);
  const postgresBin = requiredEnv("E2E_POSTGRES_BIN");
  const psql = path.join(
    postgresBin,
    process.platform === "win32" ? "psql.exe" : "psql",
  );
  const args = [
    "-h",
    databaseUrl.hostname,
    "-p",
    databaseUrl.port,
    "-d",
    decodeURIComponent(databaseUrl.pathname.replace(/^\//, "")),
    "-U",
    "postgres",
    "-w",
    "-X",
    "-v",
    "ON_ERROR_STOP=1",
    "-At",
    "-F",
    "|",
  ];
  for (const [key, value] of Object.entries(variables)) {
    args.push("-v", `${key}=${value}`);
  }
  args.push("-f", "-");
  try {
    return execFileSync(psql, args, {
      encoding: "utf8",
      input: sql,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(
      "DEMO_MOCK isolated PostgreSQL verification query failed",
    );
  }
}

function countClaims(
  ownerDatabaseUrl: string,
  actorUserId: string,
  operation: string,
): number {
  const output = queryIsolatedAsPostgres(
    ownerDatabaseUrl,
    `
    SELECT count(*)::text
    FROM sales_security.actor_claim_consumption
    WHERE actor_user_id = :'actorUserId'
      AND operation = :'operation'
    `,
    { actorUserId, operation },
  );
  return Number(output.split(/\r?\n/)[0] ?? "0");
}

function claimReceiptsForRequest(
  ownerDatabaseUrl: string,
  requestId: string,
): { total: number; successful: number } {
  const output = queryIsolatedAsPostgres(
    ownerDatabaseUrl,
    `
    SELECT count(*)::text || '|' ||
      count(*) FILTER (
        WHERE state = 'COMPLETED'
          AND response_payload->>'outcome' = 'OK'
      )::text
    FROM sales_security.actor_claim_consumption
    WHERE request_id = :'requestId'
    `,
    { requestId },
  );
  const [total, successful] = (
    output.split(/\r?\n/)[0] ?? "0|0"
  )
    .split("|")
    .map(Number);
  return {
    total: total ?? 0,
    successful: successful ?? 0,
  };
}

async function latestSessionId(
  ownerPrisma: PrismaClient,
  userId: string,
): Promise<string> {
  const session = await ownerPrisma.session.findFirst({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!session) {
    throw new Error(`DEMO_MOCK active session missing for ${userId}`);
  }
  return session.id;
}

async function identityFor(
  ownerPrisma: PrismaClient,
  userId: string,
): Promise<SalesCommandIdentity> {
  return {
    actorUserId: userId,
    authSessionId: await latestSessionId(ownerPrisma, userId),
    requestId: randomUUID(),
  };
}

test("project list shows quote pending only for eligible current customer publications", async ({
  browser,
}) => {
  test.setTimeout(900_000);

  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  await verifyIsolatedTarget(ownerDatabaseUrl);
  const baseURL = requiredEnv("E2E_EXTERNAL_BASE_URL");
  const adminUsername = requiredEnv("E2E_ADMIN_USERNAME");
  const adminPassword = requiredEnv("E2E_ADMIN_PASSWORD");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/project-list-quote-pending-r1",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const contexts: BrowserContext[] = [];

  try {
    const signingConfig = readSalesCommandSigningConfig();
    expect(
      signingConfig,
      "isolated preview must expose sales command signing config",
    ).not.toBeNull();
    const config = signingConfig as SalesCommandSigningConfig;
    const canonicalPayload = buildCustomerQuotePendingListPayload();

    const webRole = await webPrisma.$queryRaw<
      Array<{ role: string }>
    >`SELECT current_user::text AS role`;
    expect(webRole[0]?.role).toBe("elevator_web_runtime_v2");

    const suffix = `${Date.now().toString(36)}${Math.floor(
      Math.random() * 1296,
    )
      .toString(36)
      .padStart(2, "0")}`.toUpperCase();
    const prefix = `DEMO_MOCK 报价待回应 ${suffix}`;

    const mainUsername = `pending_list_customer_${suffix.toLowerCase()}`;
    const helperUsername = `pending_list_helper_${suffix.toLowerCase()}`;
    const readOnlyUsername = `pending_list_readonly_${suffix.toLowerCase()}`;
    const otherUsername = `pending_list_other_${suffix.toLowerCase()}`;
    const salesUsername = `pending_list_sales_${suffix.toLowerCase()}`;
    const reviewerUsername = `pending_list_reviewer_${suffix.toLowerCase()}`;

    const mainUserId = await createSyntheticUser(ownerPrisma, {
      username: mainUsername,
      name: `DEMO_MOCK 报价待回应主客户 ${suffix}`,
      password: customerPassword,
    });
    const helperUserId = await createSyntheticUser(ownerPrisma, {
      username: helperUsername,
      name: `DEMO_MOCK 报价待回应协同客户 ${suffix}`,
      password: customerPassword,
    });
    const readOnlyUserId = await createSyntheticUser(ownerPrisma, {
      username: readOnlyUsername,
      name: `DEMO_MOCK 报价待回应只读客户 ${suffix}`,
      password: customerPassword,
    });
    const otherUserId = await createSyntheticUser(ownerPrisma, {
      username: otherUsername,
      name: `DEMO_MOCK 报价待回应其他客户 ${suffix}`,
      password: customerPassword,
    });
    const salesUserId = await createSyntheticUser(ownerPrisma, {
      username: salesUsername,
      name: `DEMO_MOCK 报价待回应销售 ${suffix}`,
      password: customerPassword,
    });
    const reviewerUserId = await createSyntheticUser(ownerPrisma, {
      username: reviewerUsername,
      name: `DEMO_MOCK 报价待回应审核员 ${suffix}`,
      password: customerPassword,
    });

    for (const customerUserId of [
      mainUserId,
      helperUserId,
      readOnlyUserId,
      otherUserId,
    ]) {
      await assignGlobalRole(
        ownerPrisma,
        customerUserId,
        "CUSTOMER_ACCOUNT",
      );
    }

    const adminContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      adminUsername,
      adminPassword,
    );
    const mainContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      mainUsername,
      customerPassword,
    );
    const helperContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      helperUsername,
      customerPassword,
    );
    const readOnlyContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      readOnlyUsername,
      customerPassword,
    );
    const otherContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      otherUsername,
      customerPassword,
    );
    const salesContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      salesUsername,
      customerPassword,
    );
    const reviewerContext = await createAuthenticatedContext(
      browser,
      baseURL,
      contexts,
      reviewerUsername,
      customerPassword,
    );

    const qualification = await adminContext.request.post(
      "/api/admin/sales/qualifications",
      { data: { salesUserId } },
    );
    await jsonResponse(qualification, [200, 201], "qualify sales");

    const customerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "CUSTOMER" },
      select: { id: true },
    });
    const quoteReviewerRole = await ownerPrisma.role.findUniqueOrThrow({
      where: { code: "QUOTE_REVIEWER" },
      select: { id: true },
    });

    const prepareProject = async (
      customerContext: BrowserContext,
      projectName: string,
    ): Promise<ProjectFixture> => {
      const project = await createReadyHandoffProject(
        customerContext.request,
        projectName,
      );
      const assignment = await adminContext.request.post(
        "/api/admin/sales/assignments",
        {
          data: {
            projectId: project.projectId,
            handoffId: project.handoffId,
            salesUserId,
          },
        },
      );
      await jsonResponse(
        assignment,
        [200, 201],
        "assign project sales",
      );
      const reviewerAssignment = await adminContext.request.post(
        `/api/admin/projects/${project.projectId}/reviewers`,
        {
          data: {
            reviewerRole: "QUOTE_REVIEWER",
            userId: reviewerUserId,
          },
        },
      );
      await jsonResponse(
        reviewerAssignment,
        [200, 201],
        "assign project quote reviewer",
      );
      return project;
    };

    const createDraft = async (
      project: ProjectFixture,
      label: string,
    ): Promise<{ draftId: string; versionId: string; version: number }> => {
      const response = await salesContext.request.post(
        `/api/admin/sales/${project.handoffId}/quote`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: project.projectId,
            handoffId: project.handoffId,
            scope: `DEMO_MOCK ${prefix} ${label} 报价范围`,
            lines: [
              {
                category: "EQUIPMENT",
                description: `DEMO_MOCK ${label} 设备`,
                amountYuan: "410000.00",
              },
              {
                category: "INSTALLATION",
                description: `DEMO_MOCK ${label} 安装`,
                amountYuan: "60000.00",
              },
              {
                category: "CIVIL_SHAFT",
                description: `DEMO_MOCK ${label} 井道`,
                amountYuan: "30000.00",
              },
              {
                category: "TAX",
                description: `DEMO_MOCK ${label} 税费`,
                amountYuan: "10000.00",
              },
            ],
          },
        },
      );
      return jsonResponse(response, [201], "save quote draft");
    };

    const submitDraft = async (
      project: ProjectFixture,
      versionId: string,
    ): Promise<void> => {
      const response = await salesContext.request.post(
        `/api/admin/sales/${project.handoffId}/quote/submit`,
        {
          data: {
            projectId: project.projectId,
            handoffId: project.handoffId,
            draftVersionId: versionId,
          },
        },
      );
      await jsonResponse(response, [200], "submit quote draft");
    };

    const approveVersion = async (
      project: ProjectFixture,
      versionId: string,
    ): Promise<void> => {
      const response = await reviewerContext.request.post(
        `/api/admin/quote-reviews/${versionId}`,
        {
          data: {
            projectId: project.projectId,
            versionId,
            decision: "APPROVED",
          },
        },
      );
      await jsonResponse(response, [200], "approve quote version");
    };

    const publishVersion = async (
      project: ProjectFixture,
      versionId: string,
      validUntil: string,
    ): Promise<PublishedQuote> => {
      const response = await salesContext.request.post(
        `/api/admin/sales/${project.handoffId}/quote/publish`,
        {
          data: {
            projectId: project.projectId,
            handoffId: project.handoffId,
            versionId,
            validUntil,
          },
        },
      );
      const body = await jsonResponse<{ publicationId: string }>(
        response,
        [200],
        "publish quote version",
      );
      return { versionId, publicationId: body.publicationId };
    };

    const publishFreshQuote = async (
      project: ProjectFixture,
      label: string,
      validUntil = isoAfterDays(2),
    ): Promise<PublishedQuote> => {
      const draft = await createDraft(project, label);
      await submitDraft(project, draft.versionId);
      await approveVersion(project, draft.versionId);
      return publishVersion(project, draft.versionId, validUntil);
    };

    const respondToQuote = async (
      context: BrowserContext,
      project: ProjectFixture,
      publicationId: string,
      responseType: "INTERESTED" | "CONTACT_REQUESTED" | "ADJUSTMENT_REQUESTED",
    ): Promise<QuoteResponseResult> => {
      const response = await context.request.post(
        `/api/projects/${project.projectId}/quote-responses`,
        {
          data: {
            projectId: project.projectId,
            publicationId,
            responseType,
          },
        },
      );
      return jsonResponse(response, [201], "customer quote response");
    };

    const createRevisionDraft = async (
      project: ProjectFixture,
      sourcePublicationId: string,
      sourceResponseId: string,
    ): Promise<{ versionId: string; version: number }> => {
      const response = await salesContext.request.post(
        `/api/admin/sales/${project.handoffId}/quote/revisions`,
        {
          headers: { "X-Request-Id": randomUUID() },
          data: {
            projectId: project.projectId,
            handoffId: project.handoffId,
            quoteResponseId: sourceResponseId,
            quotePublicationId: sourcePublicationId,
          },
        },
      );
      return jsonResponse(response, [200, 201], "create revision draft");
    };

    const pendingProject = await prepareProject(
      mainContext,
      `${prefix} 当前待回应`,
    );
    const answeredProject = await prepareProject(
      mainContext,
      `${prefix} 已经回应`,
    );
    const expiredProject = await prepareProject(
      mainContext,
      `${prefix} 单版报价过期`,
    );
    const closedHandoffProject = await prepareProject(
      mainContext,
      `${prefix} 交接已关闭`,
    );
    const revisedPendingProject = await prepareProject(
      mainContext,
      `${prefix} 换版后新版待回应`,
    );
    const latestExpiredOlderValidProject = await prepareProject(
      mainContext,
      `${prefix} 最新过期旧版仍有效`,
    );
    const noQuoteProject = await prepareProject(
      mainContext,
      `${prefix} 尚未创建报价`,
    );
    const readOnlyProject = await prepareProject(
      readOnlyContext,
      `${prefix} 权限撤回后只读`,
    );

    const pendingQuote = await publishFreshQuote(
      pendingProject,
      "待回应",
    );

    const answeredQuote = await publishFreshQuote(
      answeredProject,
      "已回应",
    );
    await respondToQuote(
      mainContext,
      answeredProject,
      answeredQuote.publicationId,
      "INTERESTED",
    );

    const closedHandoffQuote = await publishFreshQuote(
      closedHandoffProject,
      "交接关闭",
    );
    expect(closedHandoffQuote.publicationId).not.toBe("");
    const closeResponse = await salesContext.request.post(
      `/api/admin/sales/${closedHandoffProject.handoffId}/notes`,
      {
        data: {
          projectId: closedHandoffProject.projectId,
          status: "CLOSED",
          contactStatus: "DEMO_MOCK 已关闭交接",
          note: "DEMO_MOCK 关闭交接用于项目列表报价待回应验收。",
        },
      },
    );
    await jsonResponse(closeResponse, [200, 201], "close handoff");

    const revisedV1 = await publishFreshQuote(
      revisedPendingProject,
      "换版前 v1",
    );
    const revisedV1Response = await respondToQuote(
      mainContext,
      revisedPendingProject,
      revisedV1.publicationId,
      "ADJUSTMENT_REQUESTED",
    );
    const revisedV2Draft = await createRevisionDraft(
      revisedPendingProject,
      revisedV1.publicationId,
      revisedV1Response.responseId,
    );
    await submitDraft(revisedPendingProject, revisedV2Draft.versionId);
    await approveVersion(revisedPendingProject, revisedV2Draft.versionId);
    const revisedV2 = await publishVersion(
      revisedPendingProject,
      revisedV2Draft.versionId,
      isoAfterDays(2),
    );
    expect(revisedV2.publicationId).not.toBe(revisedV1.publicationId);

    const latestExpiredV1 = await publishFreshQuote(
      latestExpiredOlderValidProject,
      "旧版仍有效 v1",
    );
    await ownerPrisma.userRole.create({
      data: {
        userId: helperUserId,
        projectId: latestExpiredOlderValidProject.projectId,
        roleId: customerRole.id,
        scope: "PROJECT",
      },
    });
    const helperV1Response = await respondToQuote(
      helperContext,
      latestExpiredOlderValidProject,
      latestExpiredV1.publicationId,
      "ADJUSTMENT_REQUESTED",
    );
    const latestExpiredV2Draft = await createRevisionDraft(
      latestExpiredOlderValidProject,
      latestExpiredV1.publicationId,
      helperV1Response.responseId,
    );
    await submitDraft(
      latestExpiredOlderValidProject,
      latestExpiredV2Draft.versionId,
    );
    await approveVersion(
      latestExpiredOlderValidProject,
      latestExpiredV2Draft.versionId,
    );

    const expiredSingleDraft = await createDraft(
      expiredProject,
      "单版过期",
    );
    await submitDraft(expiredProject, expiredSingleDraft.versionId);
    await approveVersion(expiredProject, expiredSingleDraft.versionId);

    const readOnlyQuote = await publishFreshQuote(
      readOnlyProject,
      "权限撤回",
    );
    expect(readOnlyQuote.publicationId).not.toBe("");

    // Publish the two latest-expired cases together, then wait until both
    // are expired while their older publications remain valid.
    const shortExpiry = new Date(Date.now() + 8_000).toISOString();
    await publishVersion(
      expiredProject,
      expiredSingleDraft.versionId,
      shortExpiry,
    );
    const latestExpiredPublication = await publishVersion(
      latestExpiredOlderValidProject,
      latestExpiredV2Draft.versionId,
      shortExpiry,
    );
    expect(latestExpiredPublication.publicationId).not.toBe(
      latestExpiredV1.publicationId,
    );
    const waitMs = new Date(shortExpiry).getTime() - Date.now() + 1_000;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const expiryPublications =
      await ownerPrisma.quotationDraftPublication.findMany({
        where: {
          projectId: latestExpiredOlderValidProject.projectId,
        },
        orderBy: [{ publishedAt: "asc" }, { id: "asc" }],
        select: { id: true, validUntil: true },
      });
    expect(expiryPublications).toHaveLength(2);
    expect(
      expiryPublications[0]!.validUntil.getTime(),
    ).toBeGreaterThan(Date.now());
    expect(
      expiryPublications[1]!.validUntil.getTime(),
    ).toBeLessThan(Date.now());

    const acl = await ownerPrisma.$queryRaw<
      Array<{
        webExec: boolean;
        workerExec: boolean;
        maintenanceExec: boolean;
        publicExec: boolean;
      }>
    >`
      WITH fn AS (
        SELECT p.oid, p.proowner, p.proacl
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'sales_command'
          AND p.proname = 'app_list_customer_quote_pending_v1'
      )
      SELECT
        has_function_privilege(
          'elevator_web_runtime_v2',
          fn.oid,
          'EXECUTE'
        ) AS "webExec",
        has_function_privilege(
          'elevator_worker_runtime_v2',
          fn.oid,
          'EXECUTE'
        ) AS "workerExec",
        has_function_privilege(
          'elevator_maintenance_runtime_v2',
          fn.oid,
          'EXECUTE'
        ) AS "maintenanceExec",
        EXISTS (
          SELECT 1
          FROM fn
          CROSS JOIN LATERAL aclexplode(
            coalesce(fn.proacl, acldefault('f', fn.proowner))
          ) AS a
          WHERE a.grantee = 0
            AND a.privilege_type = 'EXECUTE'
        ) AS "publicExec"
      FROM fn
    `;
    expect(acl[0]).toEqual({
      webExec: true,
      workerExec: false,
      maintenanceExec: false,
      publicExec: false,
    });

    const tablePrivileges = await ownerPrisma.$queryRaw<
      Array<{
        roleName: string;
        tableName: string;
        canSelect: boolean;
        canInsert: boolean;
        canUpdate: boolean;
        canDelete: boolean;
      }>
    >`
      SELECT
        denied.role_name AS "roleName",
        denied.table_name AS "tableName",
        has_table_privilege(denied.role_name, denied.table_name, 'SELECT') AS "canSelect",
        has_table_privilege(denied.role_name, denied.table_name, 'INSERT') AS "canInsert",
        has_table_privilege(denied.role_name, denied.table_name, 'UPDATE') AS "canUpdate",
        has_table_privilege(denied.role_name, denied.table_name, 'DELETE') AS "canDelete"
      FROM (VALUES
        ('elevator_web_runtime_v2', 'public."quotation_draft_publication"'),
        ('elevator_web_runtime_v2', 'public."quotation_draft_publication_response"'),
        ('elevator_worker_runtime_v2', 'public."quotation_draft_publication"'),
        ('elevator_maintenance_runtime_v2', 'public."quotation_draft_publication"')
      ) AS denied(role_name, table_name)
    `;
    expect(
      tablePrivileges.every(
        (row) =>
          !row.canSelect &&
          !row.canInsert &&
          !row.canUpdate &&
          !row.canDelete,
      ),
    ).toBe(true);

    const constraints = await ownerPrisma.$queryRaw<
      Array<{ name: string; definition: string }>
    >`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conname IN (
        'actor_claim_consumption_operation_check',
        'actor_claim_consumption_scope_check'
      )
    `;
    expect(
      constraints.filter((row) =>
        row.definition.includes("CUSTOMER_QUOTE_PENDING_LIST"),
      ),
    ).toHaveLength(2);

    const mainIdentity = await identityFor(ownerPrisma, mainUserId);
    expect(
      await executeCustomerQuotePendingListCommand({
        identity: mainIdentity,
        config,
      }),
    ).toEqual(
      [pendingProject.projectId, revisedPendingProject.projectId].sort(),
    );

    const readOnlyIdentity = await identityFor(
      ownerPrisma,
      readOnlyUserId,
    );
    const salesIdentity = await identityFor(ownerPrisma, salesUserId);
    const reviewerIdentity = await identityFor(
      ownerPrisma,
      reviewerUserId,
    );
    const otherIdentity = await identityFor(ownerPrisma, otherUserId);
    for (const identity of [
      salesIdentity,
      reviewerIdentity,
      otherIdentity,
    ]) {
      expect(
        await executeCustomerQuotePendingListCommand({
          identity,
          config,
        }),
      ).toEqual([]);
    }

    const wrongScopeIdentity = await identityFor(
      ownerPrisma,
      mainUserId,
    );
    const wrongScopeClaim = signSalesActorClaim({
      operation: "CUSTOMER_QUOTE_PENDING_LIST",
      projectId: pendingProject.projectId,
      objectId: "CUSTOMER_QUOTE_PENDING_LIST",
      identity: wrongScopeIdentity,
      payloadCanonical: canonicalPayload,
      config,
    });
    const wrongScopeRows = await webPrisma.$queryRaw<
      Array<{ outcome: string; payload: unknown }>
    >`
      SELECT outcome,payload
      FROM sales_command.app_list_customer_quote_pending_v1(
        ${JSON.stringify(wrongScopeClaim.claim)}::jsonb,
        ${wrongScopeClaim.signature}::bytea,
        ${canonicalPayload}
      )
    `;
    expect(wrongScopeRows[0]?.outcome).toBe("INVALID_CLAIM_SCOPE");

    const replayIdentity = await identityFor(ownerPrisma, mainUserId);
    const replayClaim = signSalesActorClaim({
      operation: "CUSTOMER_QUOTE_PENDING_LIST",
      projectId: null,
      objectId: "CUSTOMER_QUOTE_PENDING_LIST",
      identity: replayIdentity,
      payloadCanonical: canonicalPayload,
      config,
    });
    const invokeReplay = () =>
      webPrisma.$queryRaw<Array<{ outcome: string; payload: unknown }>>`
        SELECT outcome,payload
        FROM sales_command.app_list_customer_quote_pending_v1(
          ${JSON.stringify(replayClaim.claim)}::jsonb,
          ${replayClaim.signature}::bytea,
          ${canonicalPayload}
        )
      `;
    const firstReplayCall = await invokeReplay();
    const secondReplayCall = await invokeReplay();
    expect(firstReplayCall[0]?.outcome).toBe("OK");
    expect(secondReplayCall[0]?.outcome).toBe(
      "READ_REPLAY_REQUIRES_NEW_CLAIM",
    );
    const replayClaimCount = queryIsolatedAsPostgres(
      ownerDatabaseUrl,
      `
      SELECT count(*)::text
      FROM sales_security.actor_claim_consumption
      WHERE actor_user_id = :'actorUserId'
        AND request_id = :'requestId'
      `,
      {
        actorUserId: mainUserId,
        requestId: replayIdentity.requestId,
      },
    );
    expect(Number(replayClaimCount.split(/\r?\n/)[0] ?? "0")).toBe(1);

    const invalidSignatureIdentity = await identityFor(
      ownerPrisma,
      mainUserId,
    );
    const invalidSignatureClaim = signSalesActorClaim({
      operation: "CUSTOMER_QUOTE_PENDING_LIST",
      projectId: null,
      objectId: "CUSTOMER_QUOTE_PENDING_LIST",
      identity: invalidSignatureIdentity,
      payloadCanonical: canonicalPayload,
      config,
    });
    const corruptedSignature = Buffer.from(
      invalidSignatureClaim.signature,
    );
    corruptedSignature.writeUInt8(
      corruptedSignature.readUInt8(0) ^ 0xff,
      0,
    );
    const invalidSignatureRows = await webPrisma.$queryRaw<
      Array<{ outcome: string; payload: unknown }>
    >`
      SELECT outcome,payload
      FROM sales_command.app_list_customer_quote_pending_v1(
        ${JSON.stringify(invalidSignatureClaim.claim)}::jsonb,
        ${corruptedSignature}::bytea,
        ${canonicalPayload}
      )
    `;
    expect(invalidSignatureRows[0]).toMatchObject({
      outcome: "INVALID_CLAIM",
      payload: null,
    });
    expect(
      JSON.stringify(invalidSignatureRows[0]?.payload ?? null),
    ).not.toContain(pendingProject.projectId);
    expect(
      claimReceiptsForRequest(
        ownerDatabaseUrl,
        invalidSignatureIdentity.requestId,
      ),
    ).toEqual({ total: 0, successful: 0 });

    const expiredSession = await ownerPrisma.session.create({
      data: {
        id: randomUUID(),
        expiresAt: new Date(Date.now() - 60_000),
        token: `DEMO_MOCK_EXPIRED_${randomUUID()}`,
        userId: mainUserId,
      },
    });
    const expiredSessionIdentity: SalesCommandIdentity = {
      actorUserId: mainUserId,
      authSessionId: expiredSession.id,
      requestId: randomUUID(),
    };
    const expiredSessionClaim = signSalesActorClaim({
      operation: "CUSTOMER_QUOTE_PENDING_LIST",
      projectId: null,
      objectId: "CUSTOMER_QUOTE_PENDING_LIST",
      identity: expiredSessionIdentity,
      payloadCanonical: canonicalPayload,
      config,
    });
    const expiredSessionRows = await webPrisma.$queryRaw<
      Array<{ outcome: string; payload: unknown }>
    >`
      SELECT outcome,payload
      FROM sales_command.app_list_customer_quote_pending_v1(
        ${JSON.stringify(expiredSessionClaim.claim)}::jsonb,
        ${expiredSessionClaim.signature}::bytea,
        ${canonicalPayload}
      )
    `;
    expect(expiredSessionRows[0]).toMatchObject({
      outcome: "INVALID_CLAIM",
      payload: null,
    });
    expect(
      JSON.stringify(expiredSessionRows[0]?.payload ?? null),
    ).not.toContain(pendingProject.projectId);
    expect(
      claimReceiptsForRequest(
        ownerDatabaseUrl,
        expiredSessionIdentity.requestId,
      ),
    ).toEqual({ total: 0, successful: 0 });

    const mainPage = await mainContext.newPage();
    mainPage.setDefaultTimeout(45_000);
    const beforeListClaims = countClaims(
      ownerDatabaseUrl,
      mainUserId,
      "CUSTOMER_QUOTE_PENDING_LIST",
    );
    const beforeQuoteReadClaims = countClaims(
      ownerDatabaseUrl,
      mainUserId,
      "CUSTOMER_QUOTE_READ",
    );
    await mainPage.goto("/projects", { waitUntil: "networkidle" });
    const afterListClaims = countClaims(
      ownerDatabaseUrl,
      mainUserId,
      "CUSTOMER_QUOTE_PENDING_LIST",
    );
    const afterQuoteReadClaims = countClaims(
      ownerDatabaseUrl,
      mainUserId,
      "CUSTOMER_QUOTE_READ",
    );
    expect(afterListClaims - beforeListClaims).toBe(1);
    expect(afterQuoteReadClaims - beforeQuoteReadClaims).toBe(0);

    const latestBatchClaim = queryIsolatedAsPostgres(
      ownerDatabaseUrl,
      `
      SELECT concat_ws('|',
        coalesce(project_id, '<null>'),
        object_id,
        operation,
        state,
        coalesce(receipt_type::text, '<null>'),
        coalesce(receipt_id, '<null>'),
        coalesce(response_payload->>'recordCount', ''),
        coalesce(response_payload->>'resultDigest', ''),
        (response_payload ? 'projectIds')::text
      )
      FROM sales_security.actor_claim_consumption
      WHERE actor_user_id = :'actorUserId'
        AND operation = 'CUSTOMER_QUOTE_PENDING_LIST'
      ORDER BY completed_at DESC
      LIMIT 1
      `,
      { actorUserId: mainUserId },
    );
    const latestClaimFields = latestBatchClaim.split("|");
    expect(latestClaimFields.slice(0, 6)).toEqual([
      "<null>",
      "CUSTOMER_QUOTE_PENDING_LIST",
      "CUSTOMER_QUOTE_PENDING_LIST",
      "COMPLETED",
      "CUSTOMER_QUOTE_PENDING_LIST",
      "<null>",
    ]);
    expect(latestClaimFields[6]).toBe("2");
    expect(latestClaimFields[7]).toMatch(/^[0-9a-f]{64}$/);
    expect(latestClaimFields[8]).toBe("false");

    await expect(
      mainPage.getByRole("heading", { name: "我的项目" }),
    ).toBeVisible();
    await expect(mainPage.locator("[data-project-card]")).toHaveCount(7);
    await expect(mainPage.locator("[data-quote-pending-link]")).toHaveCount(2);
    for (const expectedVisible of [pendingProject, revisedPendingProject]) {
      const badge = mainPage.locator(
        `[data-project-card="${expectedVisible.projectId}"] [data-quote-pending-link]`,
      );
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText("报价待回应");
      await expect(badge).toHaveAttribute(
        "href",
        `/projects/${expectedVisible.projectId}#published-quote`,
      );
    }
    for (const expectedHidden of [
      answeredProject,
      expiredProject,
      closedHandoffProject,
      latestExpiredOlderValidProject,
      noQuoteProject,
    ]) {
      await expect(
        mainPage.locator(
          `[data-project-card="${expectedHidden.projectId}"] [data-quote-pending-link]`,
        ),
      ).toHaveCount(0);
    }
    await mainPage.screenshot({
      path: path.join(screenshotRoot, "01-project-list-pending-390.png"),
      fullPage: true,
    });

    await mainPage
      .getByLabel("搜索项目名称或编号")
      .fill(prefix);
    await mainPage.getByLabel("项目状态").selectOption("DRAFT");
    const pendingOnly = mainPage.getByRole("checkbox", { name: "仅看报价待回应" });
    await pendingOnly.check();
    await Promise.all([
      mainPage.waitForURL(/\/projects\?/),
      mainPage.getByRole("button", { name: "应用筛选" }).click(),
    ]);
    await mainPage.waitForLoadState("networkidle");
    const filteredUrl = mainPage.url();
    expect(new URL(filteredUrl).searchParams.get("status")).toBe("DRAFT");
    expect(new URL(filteredUrl).searchParams.get("quote")).toBe("pending");
    await expect(mainPage.locator("[data-project-card]")).toHaveCount(2);
    await expect(mainPage.locator("[data-quote-pending-link]")).toHaveCount(2);
    const filteredBadge = mainPage.locator(
      `[data-quote-pending-link="${pendingProject.projectId}"]`,
    );
    const filteredBadgeHref = await filteredBadge.getAttribute("href");
    expect(filteredBadgeHref).toContain(
      `/projects/${pendingProject.projectId}?returnTo=`,
    );
    expect(filteredBadgeHref).toMatch(/#published-quote$/);
    await mainPage.screenshot({
      path: path.join(screenshotRoot, "02-filtered-list-pending-390.png"),
      fullPage: true,
    });

    await filteredBadge.click();
    await expect(mainPage).toHaveURL(
      new RegExp(`/projects/${pendingProject.projectId}\\?returnTo=.*#published-quote$`),
    );
    const directUrl = new URL(mainPage.url());
    expect(directUrl.hash).toBe("#published-quote");
    const filteredListPath = `${new URL(filteredUrl).pathname}${
      new URL(filteredUrl).search
    }`;
    expect(directUrl.searchParams.get("returnTo")).toBe(filteredListPath);
    const currentQuote = mainPage.locator("#published-quote");
    await expect(currentQuote).toBeVisible();
    await expect(currentQuote).toContainText("报价版本 v1");
    await currentQuote.screenshot({
      path: path.join(screenshotRoot, "03-direct-current-quote-390.png"),
    });

    await mainPage.getByRole("link", { name: "← 返回项目列表" }).click();
    await expect(mainPage).toHaveURL(filteredUrl);
    await expect(
      mainPage.getByLabel("搜索项目名称或编号"),
    ).toHaveValue(prefix);
    await expect(mainPage.getByLabel("项目状态")).toHaveValue("DRAFT");
    await expect(pendingOnly).toBeChecked();
    await expect(mainPage.locator("[data-project-card]")).toHaveCount(2);
    await mainPage.screenshot({
      path: path.join(screenshotRoot, "04-return-filter-restored-390.png"),
      fullPage: true,
    });

    await pendingOnly.uncheck();
    await mainPage.getByRole("button", { name: "应用筛选" }).click();
    const unfilteredQuoteUrl = new URL(filteredUrl);
    unfilteredQuoteUrl.searchParams.delete("quote");
    await expect(mainPage).toHaveURL(unfilteredQuoteUrl.toString());
    await expect(mainPage.locator("[data-project-card]")).toHaveCount(7);

    await mainPage
      .locator(`[data-project-id="${answeredProject.projectId}"]`)
      .click();
    await expect(mainPage).toHaveURL(
      new RegExp(`/projects/${answeredProject.projectId}\\?returnTo=`),
    );
    await mainPage.getByRole("link", { name: "← 返回项目列表" }).click();
    await expect(mainPage).toHaveURL(unfilteredQuoteUrl.toString());

    const readOnlyPage = await readOnlyContext.newPage();
    readOnlyPage.setDefaultTimeout(45_000);
    await readOnlyPage.goto("/projects", { waitUntil: "networkidle" });
    await expect(readOnlyPage.locator("[data-project-card]")).toHaveCount(1);
    await expect(
      readOnlyPage.locator("[data-quote-pending-link]"),
    ).toHaveCount(1);

    await ownerPrisma.userRole.deleteMany({
      where: {
        userId: readOnlyUserId,
        projectId: readOnlyProject.projectId,
        roleId: customerRole.id,
        scope: "PROJECT",
      },
    });
    await ownerPrisma.userRole.create({
      data: {
        userId: readOnlyUserId,
        projectId: readOnlyProject.projectId,
        roleId: quoteReviewerRole.id,
        scope: "PROJECT",
      },
    });
    await readOnlyPage.goto("/projects", { waitUntil: "networkidle" });
    await expect(readOnlyPage.locator("[data-project-card]")).toHaveCount(1);
    await expect(
      readOnlyPage.locator("[data-quote-pending-link]"),
    ).toHaveCount(0);
    expect(
      await executeCustomerQuotePendingListCommand({
        identity: readOnlyIdentity,
        config,
      }),
    ).toEqual([]);
    await readOnlyPage.screenshot({
      path: path.join(screenshotRoot, "05-permission-revoked-390.png"),
      fullPage: true,
    });

    const otherPage = await otherContext.newPage();
    otherPage.setDefaultTimeout(45_000);
    await otherPage.goto("/projects", { waitUntil: "networkidle" });
    await expect(
      otherPage.locator(`[data-project-card="${pendingProject.projectId}"]`),
    ).toHaveCount(0);

    console.log(
      JSON.stringify({
        event: "project_list_quote_pending_acceptance",
        projectIds: {
          pending: pendingProject.projectId,
          answered: answeredProject.projectId,
          expired: expiredProject.projectId,
          closedHandoff: closedHandoffProject.projectId,
          revisedPending: revisedPendingProject.projectId,
          latestExpiredOlderValid: latestExpiredOlderValidProject.projectId,
          noQuote: noQuoteProject.projectId,
          readOnlyRevoked: readOnlyProject.projectId,
        },
        listReadClaimDelta: afterListClaims - beforeListClaims,
        quoteReadClaimDelta: afterQuoteReadClaims - beforeQuoteReadClaims,
        acl: acl[0],
        visiblePendingProjectIds: [
          pendingProject.projectId,
          revisedPendingProject.projectId,
        ],
      }),
    );
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
    await ownerPrisma.$disconnect();
  }
});
