import { readFileSync } from "node:fs";
import path from "node:path";

import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
}));

vi.mock("@/server/prisma", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
  },
}));

import {
  buildContractPreparationDraftCreatePayload,
  buildQuoteConfirmationPayload,
  buildSalesQuoteConfirmationListPayload,
  canonicalFieldV2,
  executeContractPreparationDraftCreateCommand,
  executeCreateQuoteConfirmationCommand,
  executeCustomerQuotePublicationReadCommand,
  executeSalesQuoteConfirmationListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import { loadSalesQuoteConfirmationState } from "../src/modules/mvp/quote-draft-service";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-confirmation-user",
  authSessionId: "DEMO-confirmation-session",
  requestId: "DEMO-confirmation-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(9),
  now: () => new Date("2026-12-22T08:00:00.000Z"),
  createNonce: () => "DEMO-confirmation-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const publicationId = "DEMO-publication";
const confirmationId = "DEMO-confirmation";
const versionId = "DEMO-version";
const selectedConfiguration = {
  productId: "DEMO-product-a",
  specificationVersion: 1,
  brand: "DEMO 品牌",
  modelCode: "DEMO-MODEL-A",
  configurationCode: "A-630KG",
};
const lines = [
  {
    category: "EQUIPMENT" as const,
    description: "DEMO_MOCK 设备",
    amountMinor: 48_000_000,
    sortOrder: 1,
  },
  {
    category: "INSTALLATION" as const,
    description: "DEMO_MOCK 安装",
    amountMinor: 6_000_000,
    sortOrder: 2,
  },
  {
    category: "CIVIL_SHAFT" as const,
    description: "DEMO_MOCK 井道",
    amountMinor: 3_000_000,
    sortOrder: 3,
  },
  {
    category: "TAX" as const,
    description: "DEMO_MOCK 税费",
    amountMinor: 1_000_000,
    sortOrder: 4,
  },
];

function missingCommandError(
  commandName: string,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          `ERROR: function sales_command.${commandName}(jsonb, bytea, text) does not exist\n` +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

function publishedPayload() {
  return {
    projectId,
    publication: {
      publicationId,
      version: 1,
      scope: "DEMO_MOCK 已发布报价范围",
      customerFacingNote: "DEMO_MOCK 公开说明",
      currency: "CNY",
      subtotalAmountMinor: 57_000_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 58_000_000,
      dataClassification: "DEMO_MOCK",
      validUntil: "2027-01-05T15:59:59.000Z",
      publishedAt: "2026-12-22T01:00:00.000Z",
      response: {
        id: "DEMO-response",
        publicationId,
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: "DEMO_MOCK 客户调整说明",
        createdAt: "2026-12-22T02:00:00.000Z",
        handlingState: "PENDING",
        handledAt: null,
      },
      confirmation: {
        id: confirmationId,
        publicationId,
        versionId,
        createdAt: "2026-12-22T03:00:00.000Z",
      },
      selectedConfiguration,
      revisionSourceVersion: null,
      lines,
    },
  };
}

function salesConfirmationPayload(
  overrides: Record<string, unknown> = {},
): { confirmations: Array<Record<string, unknown>> } {
  return {
    confirmations: [
      {
        confirmationId,
        projectId,
        projectName: "DEMO_MOCK 确认项目",
        handoffId,
        publicationId,
        versionId,
        version: 1,
        scope: "DEMO_MOCK 已发布报价范围",
        currency: "CNY",
        subtotalAmountMinor: 57_000_000,
        taxAmountMinor: 1_000_000,
        totalAmountMinor: 58_000_000,
        selectedConfiguration,
        createdAt: "2026-12-22T03:00:00.000Z",
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
        canCreateContractPreparation: false,
        contractPreparation: {
          id: "DEMO-preparation",
          createdAt: "2026-12-22T04:00:00.000Z",
          quotationVersion: 1,
          scope: "DEMO_MOCK 已发布报价范围",
          currency: "CNY",
          subtotalAmountMinor: 57_000_000,
          taxAmountMinor: 1_000_000,
          totalAmountMinor: 58_000_000,
          selectedConfiguration,
          lines,
          canUpdateProgress: true,
          verifiedCount: 0,
          pendingCount: 2,
          pendingMaterials: [
            {
              id: "DEMO-item-1",
              label: "合同主体、授权联系人与签署信息（系统尚未登记）",
              sortOrder: 1,
              status: "PENDING",
              internalNote: null,
              updatedAt: null,
              updatedByName: null,
            },
            {
              id: "DEMO-item-2",
              label: "付款节点、开票信息与工期约定（系统尚未登记）",
              sortOrder: 2,
              status: "PENDING",
              internalNote: null,
              updatedAt: null,
              updatedByName: null,
            },
          ],
        },
        ...overrides,
      },
    ],
  };
}

describe("quote confirmation canonical payloads", () => {
  it("binds confirmation, list, and contract preparation payloads to exact identifiers", () => {
    expect(
      buildQuoteConfirmationPayload({
        projectId,
        publicationId,
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_CONFIRMATION_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(publicationId),
      ].join("|"),
    );
    expect(buildSalesQuoteConfirmationListPayload()).toBe(
      [
        canonicalFieldV2("SALES_QUOTE_CONFIRMATION_LIST"),
        canonicalFieldV2(null),
        canonicalFieldV2("SALES_QUOTE_CONFIRMATION_LIST"),
      ].join("|"),
    );
    expect(
      buildContractPreparationDraftCreatePayload({
        projectId,
        handoffId,
        quoteConfirmationId: confirmationId,
        quotePublicationId: publicationId,
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(confirmationId),
        canonicalFieldV2(publicationId),
      ].join("|"),
    );
  });
});

describe("quote confirmation commands and reads", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("creates a confirmation with the exact claim and canonical payload", async () => {
    const createdAt = new Date("2026-12-22T03:00:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        confirmationId,
        publicationId,
        versionId,
        version: 1,
        createdAt,
        replayed: false,
      },
    ]);
    await expect(
      executeCreateQuoteConfirmationCommand({
        identity,
        data: { projectId, publicationId },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      confirmationId,
      publicationId,
      versionId,
      version: 1,
      createdAt,
      replayed: false,
    });
    const args = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(args.at(-3)).toBe(projectId);
    expect(args.at(-2)).toBe(publicationId);
    expect(args.at(-1)).toBe(
      buildQuoteConfirmationPayload({ projectId, publicationId }),
    );
  });

  it("keeps old responses separate from confirmation and defaults legacy reads to null", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: publishedPayload() },
    ]);
    const quote = await executeCustomerQuotePublicationReadCommand({
      identity,
      projectId,
      config,
    });
    expect(quote?.response?.responseType).toBe("ADJUSTMENT_REQUESTED");
    expect(quote?.confirmation).toEqual({
      id: confirmationId,
      publicationId,
      versionId,
      createdAt: new Date("2026-12-22T03:00:00.000Z"),
    });

    const legacyPayload = publishedPayload();
    delete (
      legacyPayload.publication as {
        confirmation?: unknown;
      }
    ).confirmation;
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: legacyPayload },
    ]);
    const legacyQuote =
      await executeCustomerQuotePublicationReadCommand({
        identity,
        projectId,
        config,
      });
    expect(legacyQuote?.confirmation).toBeNull();
    expect(legacyQuote?.response?.responseType).toBe(
      "ADJUSTMENT_REQUESTED",
    );
  });

  it("maps the assigned salesperson's immutable confirmation and snapshot", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: salesConfirmationPayload() },
    ]);
    const [confirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(confirmation).toMatchObject({
      confirmationId,
      projectId,
      handoffId,
      publicationId,
      versionId,
      version: 1,
      totalAmountMinor: 58_000_000,
      contextState: "CURRENT",
      handoffStatus: "IN_FOLLOW_UP",
      canCreateContractPreparation: false,
      selectedConfiguration,
      contractPreparation: {
        id: "DEMO-preparation",
        quotationVersion: 1,
        totalAmountMinor: 58_000_000,
        canUpdateProgress: true,
        verifiedCount: 0,
        pendingCount: 2,
        selectedConfiguration,
        lines,
        pendingMaterials: [
          {
            id: "DEMO-item-1",
            sortOrder: 1,
          },
          {
            id: "DEMO-item-2",
            sortOrder: 2,
          },
        ],
      },
    });
    expect(confirmation?.contractPreparation?.createdAt).toEqual(
      new Date("2026-12-22T04:00:00.000Z"),
    );
  });

  it("maps unconfirmed and historical confirmations without inventing draft data", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: salesConfirmationPayload({
          contextState: "HISTORICAL",
          contractPreparation: null,
        }),
      },
    ]);
    const [confirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(confirmation?.contextState).toBe("HISTORICAL");
    expect(confirmation?.contractPreparation).toBeNull();
  });

  it("aligns create actionability with handoff closure and keeps unsafe combinations read-only", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: salesConfirmationPayload({
          contextState: "CURRENT",
          handoffStatus: "IN_FOLLOW_UP",
          canCreateContractPreparation: true,
          contractPreparation: null,
        }),
      },
    ]);
    const [current] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(current?.canCreateContractPreparation).toBe(true);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: salesConfirmationPayload({
          contextState: "CURRENT",
          handoffStatus: "CLOSED",
          canCreateContractPreparation: true,
          contractPreparation: null,
        }),
      },
    ]);
    const [closed] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(closed?.handoffStatus).toBe("CLOSED");
    expect(closed?.canCreateContractPreparation).toBe(false);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: salesConfirmationPayload({
          contextState: "HISTORICAL",
          handoffStatus: "IN_FOLLOW_UP",
          canCreateContractPreparation: true,
          contractPreparation: null,
        }),
      },
    ]);
    const [historical] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(historical?.canCreateContractPreparation).toBe(false);

    const legacy = salesConfirmationPayload({
      contractPreparation: null,
    });
    const legacyEntry = legacy.confirmations[0];
    if (!legacyEntry) {
      throw new Error("legacy confirmation fixture is missing");
    }
    delete legacyEntry.handoffStatus;
    delete legacyEntry.canCreateContractPreparation;
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: legacy },
    ]);
    const [legacyConfirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(legacyConfirmation?.handoffStatus).toBeNull();
    expect(legacyConfirmation?.canCreateContractPreparation).toBe(false);
  });

  it("creates an idempotent contract preparation draft from one confirmation", async () => {
    const createdAt = new Date("2026-12-22T04:00:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        preparationId: "DEMO-preparation",
        confirmationId,
        publicationId,
        versionId,
        version: 1,
        createdAt,
        replayed: true,
      },
    ]);
    const input = {
      projectId,
      handoffId,
      quoteConfirmationId: confirmationId,
      quotePublicationId: publicationId,
    };
    await expect(
      executeContractPreparationDraftCreateCommand({
        identity,
        data: input,
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      preparationId: "DEMO-preparation",
      confirmationId,
      publicationId,
      versionId,
      version: 1,
      createdAt,
      replayed: true,
    });
    const args = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(args.at(-5)).toBe(projectId);
    expect(args.at(-4)).toBe(handoffId);
    expect(args.at(-3)).toBe(confirmationId);
    expect(args.at(-2)).toBe(publicationId);
    expect(args.at(-1)).toBe(
      buildContractPreparationDraftCreatePayload(input),
    );
  });

  it("isolates missing confirmation commands without breaking existing sales views", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingCommandError(
        "app_create_customer_quote_confirmation_v1",
      ),
    );
    await expect(
      executeCreateQuoteConfirmationCommand({
        identity,
        data: { projectId, publicationId },
        config,
      }),
    ).rejects.toMatchObject({
      code: "QUOTE_CONFIRMATION_COMMAND_UNAVAILABLE",
      status: 503,
    });

    mocks.queryRaw.mockRejectedValueOnce(
      missingCommandError(
        "app_list_sales_quote_confirmations_v1",
      ),
    );
    await expect(
      loadSalesQuoteConfirmationState({ identity, config }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      confirmations: [],
    });

    mocks.queryRaw.mockRejectedValueOnce(
      missingCommandError(
        "app_sales_create_contract_preparation_draft_v1",
      ),
    );
    await expect(
      executeContractPreparationDraftCreateCommand({
        identity,
        data: {
          projectId,
          handoffId,
          quoteConfirmationId: confirmationId,
          quotePublicationId: publicationId,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "CONTRACT_PREPARATION_COMMAND_UNAVAILABLE",
      status: 503,
    });
  });
});

describe("quote confirmation migration, SQL, and UI boundaries", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const read = (relativePath: string) =>
    readFileSync(path.join(root, relativePath), "utf8");
  const migration = read(
    "prisma/migrations/20261222130000_quote_confirmation_contract_preparation/migration.sql",
  );
  const confirmationSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/50-customer-quote-confirmation-candidate.sql",
  );
  const preparationSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/51-sales-contract-preparation-draft-candidate.sql",
  );
  const verificationSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/52-quote-confirmation-contract-preparation-verification.sql",
  );
  const startPreview = read(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const previewReadme = read(
    "docs/operations/old-building-mvp-preview-r1/README.md",
  );
  const customerPage = read(
    "apps/web/src/app/projects/[projectId]/page.tsx",
  );
  const customerForm = read(
    "apps/web/src/app/projects/[projectId]/quote-confirmation-form.tsx",
  );
  const salesPage = read("apps/web/src/app/admin/sales/page.tsx");
  const salesQuotePage = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/page.tsx",
  );
  const preparationPanel = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-panel.tsx",
  );
  const preparationForm = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-draft-create-form.tsx",
  );
  const printPage = read(
    "apps/web/src/app/projects/[projectId]/quotes/[publicationId]/print/page.tsx",
  );

  it("adds an additive confirmation and immutable snapshot schema", () => {
    expect(migration).toContain(
      'CREATE TABLE public."quotation_draft_publication_confirmation"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_draft"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_line"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_item"',
    );
    expect(migration).toContain(
      "quotation_publication_confirmation_customer_key",
    );
    expect(migration).toContain(
      "quotation_contract_preparation_draft_confirmation_key",
    );
    expect(migration).toContain(
      "quotation_contract_preparation_configuration_check",
    );
    expect(migration).toContain(
      "quotation confirmation and contract preparation records are append-only",
    );
    expect(migration).toContain(
      "contract preparation fee snapshot does not match its draft totals",
    );
    expect(migration).not.toMatch(
      /ALTER TABLE public\."quotation_draft_publication_response"\s+ADD COLUMN/i,
    );
  });

  it("keeps confirmation separate from responses and validates current access and validity", () => {
    expect(confirmationSql).toContain(
      "app_create_customer_quote_confirmation_v1",
    );
    expect(confirmationSql).toContain("'project.read'");
    expect(confirmationSql).toContain("'quote.respond'");
    expect(confirmationSql).toContain("FOR UPDATE");
    expect(confirmationSql).toContain(
      'v_publication."validUntil" <= clock_timestamp()',
    );
    expect(confirmationSql).toContain("QUOTE_CONFIRMATION_EXPIRED");
    expect(confirmationSql).toContain(
      "QUOTE_CONFIRMATION_CONTEXT_STALE",
    );
    expect(confirmationSql).toContain("QUOTE_CONFIRMATION_PUBLICATION_NOT_FOUND");
    expect(confirmationSql).toContain(
      'INSERT INTO public."quotation_draft_publication_confirmation"',
    );
    expect(confirmationSql).toContain("append_r2_audit_event_v3");
    expect(confirmationSql).toContain(
      "h.\"assignedToId\" = v_actor",
    );
    expect(confirmationSql).toContain("'sales.manage'");
    const normalizedConfirmationSql = confirmationSql.replace(
      /\r\n/g,
      "\n",
    );
    const confirmationDefinitionStart = normalizedConfirmationSql.indexOf(
      "CREATE OR REPLACE FUNCTION\n  sales_command.app_create_customer_quote_confirmation_v1",
    );
    const confirmationDefinitionEnd = normalizedConfirmationSql.indexOf(
      "CREATE OR REPLACE FUNCTION\n  sales_command.app_list_sales_quote_confirmations_v1",
      confirmationDefinitionStart,
    );
    expect(confirmationDefinitionStart).toBeGreaterThan(-1);
    expect(confirmationDefinitionEnd).toBeGreaterThan(
      confirmationDefinitionStart,
    );
    expect(
      normalizedConfirmationSql.slice(
        confirmationDefinitionStart,
        confirmationDefinitionEnd,
      ),
    ).not.toContain(
      "quotation_draft_publication_response",
    );
    expect(verificationSql).toContain(
      "'legacy quote response choices changed during confirmation rollout'",
    );
  });

  it("snapshots published quote fields without re-reading the live catalog", () => {
    expect(preparationSql).toContain(
      "app_sales_create_contract_preparation_draft_v1",
    );
    expect(preparationSql).toContain('v_handoff."assignedToId" IS DISTINCT FROM v_actor');
    expect(preparationSql).toContain("'sales.manage'");
    expect(preparationSql).toContain("app_resolve_current_completed_selection_v2");
    expect(preparationSql).toContain("QUOTE_CONFIRMATION_NOT_FOUND");
    expect(preparationSql).toContain("CONTRACT_PREPARATION_CONTEXT_STALE");
    expect(preparationSql).toContain(
      'INSERT INTO public."quotation_contract_preparation_draft"',
    );
    expect(preparationSql).toContain(
      'FROM public."quotation_draft_line"',
    );
    expect(preparationSql).toContain(
      'INSERT INTO public."quotation_contract_preparation_item"',
    );
    expect(preparationSql).not.toContain('FROM public."product"');
    expect(preparationSql).not.toContain(
      'UPDATE public."quotation_draft_version"',
    );
    expect(verificationSql).toContain(
      "'contract preparation command lost ownership, snapshot, or non-catalog binding'",
    );
  });

  it("aligns closed-handoff actionability while preserving write guards and replay receipts", () => {
    expect(confirmationSql).toContain("'handoffStatus',h.status::text");
    expect(confirmationSql).toContain(
      "'canCreateContractPreparation'",
    );
    expect(confirmationSql).toContain("h.status <> 'CLOSED'");
    expect(preparationSql).toContain(
      "v_handoff.status = 'CLOSED'",
    );
    const replayIndex = preparationSql.indexOf(
      "IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY')",
    );
    const closedIndex = preparationSql.indexOf(
      "IF v_handoff.status = 'CLOSED'",
    );
    expect(replayIndex).toBeGreaterThan(-1);
    expect(closedIndex).toBeGreaterThan(replayIndex);
    expect(salesPage).toContain("查看确认（只读）");
    expect(salesPage).toContain(
      "confirmation.canCreateContractPreparation",
    );
    expect(salesQuotePage).toContain("closedHandoffReadOnly");
    expect(salesQuotePage).toContain(
      "data-closed-handoff-readonly",
    );
    const closedReadOnlyIndex = salesQuotePage.indexOf(
      "if (closedHandoffReadOnly)",
    );
    const draftReadIndex = salesQuotePage.indexOf(
      "const draft = await loadSalesQuoteDraft",
    );
    expect(closedReadOnlyIndex).toBeGreaterThan(-1);
    expect(draftReadIndex).toBeGreaterThan(closedReadOnlyIndex);
    expect(preparationPanel).toContain(
      "confirmation.canCreateContractPreparation",
    );
    expect(preparationPanel).toContain(
      "data-contract-preparation-closed-readonly",
    );
    expect(preparationPanel).toContain(
      'confirmation.handoffStatus !== "CLOSED"',
    );
    expect(verificationSql).toContain(
      "'contract preparation command lost closed guard or replay receipt ordering'",
    );
  });

  it("keeps customer reads free of internal preparation data", () => {
    expect(confirmationSql).toContain("'confirmation'");
    expect(confirmationSql).toContain(
      'confirm."customerUserId" = v_actor',
    );
    expect(verificationSql).toContain(
      "'customer quote read lost exact confirmation ownership or leaked internal preparation data'",
    );
    expect(verificationSql).toContain("pendingMaterials");
  });

  it("wires the 41st migration and SQL 50-52 into the isolated preview", () => {
    expect(startPreview).toContain("expected_migration_count=43");
    expect(startPreview).toContain(
      "50-customer-quote-confirmation-candidate.sql",
    );
    expect(startPreview).toContain(
      "51-sales-contract-preparation-draft-candidate.sql",
    );
    expect(startPreview).toContain(
      "52-quote-confirmation-contract-preparation-verification.sql",
    );
    expect(startPreview).toContain(
      "tests/e2e-external/quote-confirmation-contract-preparation-r1.spec.ts",
    );
    expect(previewReadme).toContain("Prisma 迁移（42 条）");
    expect(previewReadme).toContain(
      "50-customer-quote-confirmation-candidate.sql",
    );
  });

  it("renders separate customer confirmation and sales preparation actions", () => {
    expect(customerPage).toContain("QuoteResponseForm");
    expect(customerPage).toContain("QuoteConfirmationForm");
    expect(customerPage).toContain(
      "customerPublishedQuote.confirmation",
    );
    expect(customerForm).toContain(
      "确认此版报价，进入合同准备",
    );
    expect(customerForm).toContain("报价版本 v{version}");
    expect(customerForm).toContain("本版配置");
    expect(customerForm).toContain("本版总额");
    expect(customerForm).toContain("刷新报价");
    expect(customerForm).toContain(
      "/quote-confirmations",
    );
    expect(salesPage).toContain("loadSalesQuoteConfirmationState");
    expect(salesPage).toContain("合同准备待办与历史确认");
    expect(salesQuotePage).toContain("ContractPreparationPanel");
    expect(preparationPanel).toContain("待补资料");
    expect(preparationPanel).toContain("不是正式合同");
    expect(preparationPanel).toContain(
      "data-contract-preparation-draft",
    );
    expect(preparationForm).toContain(
      "/quote/contract-preparations",
    );
    expect(preparationForm).toContain("重复点击不会生成第二份草稿");
    expect(printPage).not.toContain("QuoteConfirmationForm");
    expect(printPage).not.toContain("ContractPreparationPanel");
  });
});
