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
  buildContractPreparationItemFollowupPayload,
  canonicalFieldV2,
  executeContractPreparationItemFollowupCommand,
  executeSalesQuoteConfirmationListCommand,
  mapContractPreparationItemFollowupRow,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales-user",
  authSessionId: "DEMO-sales-session",
  requestId: "DEMO-followup-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(11),
  now: () => new Date("2026-12-23T02:00:00.000Z"),
  createNonce: () => "DEMO-followup-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const preparationId = "DEMO-preparation";
const itemId = "DEMO-item";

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
          `ERROR: function sales_command.${commandName}(jsonb, bytea, text, text, text, text, text, text, text, text) does not exist\n` +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

function confirmationPayload(input: {
  pendingMaterials: unknown[];
  verifiedCount?: number;
  pendingCount?: number;
  canUpdateProgress?: boolean;
}) {
  return {
    confirmations: [
      {
        confirmationId: "DEMO-confirmation",
        projectId,
        projectName: "DEMO_MOCK 合同准备项目",
        handoffId,
        publicationId: "DEMO-publication",
        versionId: "DEMO-version",
        version: 1,
        scope: "DEMO_MOCK 合同准备范围",
        currency: "CNY",
        subtotalAmountMinor: 50_500_000,
        taxAmountMinor: 1_000_000,
        totalAmountMinor: 51_500_000,
        selectedConfiguration: null,
        createdAt: "2026-12-23T01:00:00.000Z",
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
        canCreateContractPreparation: false,
        contractPreparation: {
          id: preparationId,
          createdAt: "2026-12-23T01:10:00.000Z",
          quotationVersion: 1,
          scope: "DEMO_MOCK 合同准备范围",
          currency: "CNY",
          subtotalAmountMinor: 50_500_000,
          taxAmountMinor: 1_000_000,
          totalAmountMinor: 51_500_000,
          selectedConfiguration: null,
          lines: [],
          canUpdateProgress: input.canUpdateProgress,
          verifiedCount: input.verifiedCount,
          pendingCount: input.pendingCount,
          pendingMaterials: input.pendingMaterials,
        },
      },
    ],
  };
}

describe("contract preparation item follow-up payloads", () => {
  it("tags the optional internal note and binds status to the exact checklist item", () => {
    expect(
      buildContractPreparationItemFollowupPayload({
        projectId,
        handoffId,
        preparationId,
        itemId,
        status: "VERIFIED",
        expectedLatestFollowupId: null,
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_ITEM_FOLLOWUP"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(preparationId),
        canonicalFieldV2(itemId),
        canonicalFieldV2("VERIFIED"),
        canonicalFieldV2("expectedLatestFollowupId"),
        canonicalFieldV2(null),
      ].join("|"),
    );
    expect(
      buildContractPreparationItemFollowupPayload({
        projectId,
        handoffId,
        preparationId,
        itemId,
        status: "VERIFIED",
        expectedLatestFollowupId: "DEMO-previous-followup",
        internalNote: "  已核对授权联系人。  ",
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_ITEM_FOLLOWUP"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(preparationId),
        canonicalFieldV2(itemId),
        canonicalFieldV2("VERIFIED"),
        canonicalFieldV2("expectedLatestFollowupId"),
        canonicalFieldV2("DEMO-previous-followup"),
        canonicalFieldV2("internalNote"),
        canonicalFieldV2("已核对授权联系人。"),
      ].join("|"),
    );
  });

  it("distinguishes status, expected follow-up ID, and optional internal-note changes", () => {
    const base = {
      projectId,
      handoffId,
      preparationId,
      itemId,
      expectedLatestFollowupId: null,
    };
    expect(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
      }),
    ).not.toBe(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "PENDING",
      }),
    );
    expect(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        internalNote: "说明 A",
      }),
    ).not.toBe(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        internalNote: "说明 B",
      }),
    );
    expect(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        expectedLatestFollowupId: null,
      }),
    ).not.toBe(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        expectedLatestFollowupId: "DEMO-followup-1",
      }),
    );
    expect(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        expectedLatestFollowupId: "DEMO-followup-1",
        internalNote: "说明 A",
      }),
    ).not.toBe(
      buildContractPreparationItemFollowupPayload({
        ...base,
        status: "VERIFIED",
        expectedLatestFollowupId: "DEMO-followup-2",
        internalNote: "说明 A",
      }),
    );
  });
});

describe("contract preparation item follow-up command", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("executes the exact follow-up command and maps a replayed receipt", async () => {
    const createdAt = new Date("2026-12-23T02:10:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        followupId: "DEMO-followup",
        preparationId,
        itemId,
        status: "VERIFIED",
        internalNote: "已核对授权联系人。",
        createdAt,
        replayed: true,
      },
    ]);
    const data = {
      projectId,
      handoffId,
      preparationId,
      itemId,
      status: "VERIFIED" as const,
      expectedLatestFollowupId: "DEMO-previous-followup",
      internalNote: "  已核对授权联系人。  ",
    };
    await expect(
      executeContractPreparationItemFollowupCommand({
        identity,
        data,
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      followupId: "DEMO-followup",
      preparationId,
      itemId,
      status: "VERIFIED",
      internalNote: "已核对授权联系人。",
      createdAt,
      replayed: true,
    });
    const args = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(args.at(-8)).toBe(projectId);
    expect(args.at(-7)).toBe(handoffId);
    expect(args.at(-6)).toBe(preparationId);
    expect(args.at(-5)).toBe(itemId);
    expect(args.at(-4)).toBe("DEMO-previous-followup");
    expect(args.at(-3)).toBe("VERIFIED");
    expect(args.at(-2)).toBe("已核对授权联系人。");
    expect(args.at(-1)).toBe(
      buildContractPreparationItemFollowupPayload(data),
    );
  });

  it("maps closed, stale, conflict, forbidden, and item-not-found outcomes", () => {
    expect(() =>
      mapContractPreparationItemFollowupRow({
        outcome: "CLOSED",
        followupId: null,
        preparationId: null,
        itemId: null,
        status: null,
        internalNote: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SALES_HANDOFF_CLOSED",
        status: 409,
      }),
    );
    expect(() =>
      mapContractPreparationItemFollowupRow({
        outcome: "CONTRACT_PREPARATION_PROGRESS_STALE",
        followupId: null,
        preparationId: null,
        itemId: null,
        status: null,
        internalNote: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "CONTRACT_PREPARATION_PROGRESS_STALE",
        status: 409,
      }),
    );
    expect(() =>
      mapContractPreparationItemFollowupRow({
        outcome: "CONTRACT_PREPARATION_ITEM_CONFLICT",
        followupId: null,
        preparationId: null,
        itemId: null,
        status: null,
        internalNote: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "CONTRACT_PREPARATION_ITEM_CONFLICT",
        status: 409,
      }),
    );
    expect(() =>
      mapContractPreparationItemFollowupRow({
        outcome: "CONTRACT_PREPARATION_ITEM_NOT_FOUND",
        followupId: null,
        preparationId: null,
        itemId: null,
        status: null,
        internalNote: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "CONTRACT_PREPARATION_ITEM_NOT_FOUND",
        status: 404,
      }),
    );
    expect(() =>
      mapContractPreparationItemFollowupRow({
        outcome: "FORBIDDEN",
        followupId: null,
        preparationId: null,
        itemId: null,
        status: null,
        internalNote: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SALES_ACCESS_DENIED",
        status: 403,
      }),
    );
  });

  it("maps a missing follow-up command to a controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingCommandError(
        "app_sales_record_contract_preparation_item_followup_v1",
      ),
    );
    await expect(
      executeContractPreparationItemFollowupCommand({
        identity,
        data: {
          projectId,
          handoffId,
          preparationId,
          itemId,
          status: "VERIFIED",
          expectedLatestFollowupId: null,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "CONTRACT_PREPARATION_ITEM_COMMAND_UNAVAILABLE",
      status: 503,
    });
  });
});

describe("contract preparation progress reads", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("maps latest item progress, counts, notes, and update actionability", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: confirmationPayload({
          canUpdateProgress: true,
          verifiedCount: 1,
          pendingCount: 1,
          pendingMaterials: [
            {
              id: "item-1",
              label: "合同主体、授权联系人与签署信息（系统尚未登记）",
              sortOrder: 1,
              status: "VERIFIED",
              latestFollowupId: "DEMO-followup-item-1",
              internalNote: "DEMO_MOCK 内部说明",
              updatedAt: "2026-12-23T02:10:00.000Z",
              updatedByName: "DEMO 销售",
            },
            {
              id: "item-2",
              label: "付款节点、开票信息与工期约定（系统尚未登记）",
              sortOrder: 2,
              status: "PENDING",
              latestFollowupId: null,
              internalNote: null,
              updatedAt: null,
              updatedByName: null,
            },
          ],
        }),
      },
    ]);
    const [confirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    const preparation = confirmation?.contractPreparation;
    expect(preparation).toMatchObject({
      canUpdateProgress: true,
      verifiedCount: 1,
      pendingCount: 1,
    });
    expect(preparation?.pendingMaterials).toEqual([
      {
        id: "item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        status: "VERIFIED",
        latestFollowupId: "DEMO-followup-item-1",
        internalNote: "DEMO_MOCK 内部说明",
        updatedAt: new Date("2026-12-23T02:10:00.000Z"),
        updatedByName: "DEMO 销售",
      },
      {
        id: "item-2",
        label: "付款节点、开票信息与工期约定（系统尚未登记）",
        sortOrder: 2,
        status: "PENDING",
        latestFollowupId: null,
        internalNote: null,
        updatedAt: null,
        updatedByName: null,
      },
    ]);
  });

  it("defaults legacy drafts with no follow-up records to pending and read-only", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: confirmationPayload({
          pendingMaterials: [
            {
              id: "legacy-item-1",
              label: "旧草稿待补资料一",
              sortOrder: 1,
            },
            {
              id: "legacy-item-2",
              label: "旧草稿待补资料二",
              sortOrder: 2,
            },
          ],
        }),
      },
    ]);
    const [confirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    const preparation = confirmation?.contractPreparation;
    expect(preparation).toMatchObject({
      canUpdateProgress: false,
      verifiedCount: 0,
      pendingCount: 2,
    });
    expect(preparation?.pendingMaterials).toEqual([
      {
        id: "legacy-item-1",
        label: "旧草稿待补资料一",
        sortOrder: 1,
        status: "PENDING",
        latestFollowupId: null,
        internalNote: null,
        updatedAt: null,
        updatedByName: null,
      },
      {
        id: "legacy-item-2",
        label: "旧草稿待补资料二",
        sortOrder: 2,
        status: "PENDING",
        latestFollowupId: null,
        internalNote: null,
        updatedAt: null,
        updatedByName: null,
      },
    ]);
  });
});

describe("contract preparation follow-up migration, SQL, and UI boundaries", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const read = (relativePath: string) =>
    readFileSync(path.join(root, relativePath), "utf8");
  const migration = read(
    "prisma/migrations/20261223100000_contract_preparation_item_followup/migration.sql",
  );
  const sql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/53-sales-contract-preparation-item-followup-candidate.sql",
  );
  const verification = read(
    "docs/operations/sales-handoff-persistent-binding-r1/54-sales-contract-preparation-item-followup-verification.sql",
  );
  const confirmationSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/50-customer-quote-confirmation-candidate.sql",
  );
  const startPreview = read(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const previewReadme = read(
    "docs/operations/old-building-mvp-preview-r1/README.md",
  );
  const panel = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-panel.tsx",
  );
  const form = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-item-followup-form.tsx",
  );

  it("adds an append-only follow-up table bound to the exact preparation item", () => {
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_item_followup"',
    );
    expect(migration).toContain(
      "QuotationContractPreparationItemFollowupStatus",
    );
    expect(migration).toContain(
      "quotation_contract_preparation_item_preparation_item_key",
    );
    expect(migration).toContain(
      "quotation_contract_prep_item_followup_creator_request_key",
    );
    expect(migration).toContain(
      'FOREIGN KEY ("preparationId", "itemId")',
    );
    expect(migration).toContain(
      "quotation_contract_prep_item_followup_guard",
    );
    expect(migration).toContain(
      "quotation_confirmation_preparation_append_only_guard",
    );
    expect(migration).not.toContain("ADD COLUMN");
  });

  it("keeps the write command exact, append-only, closed-aware, and replay-safe", () => {
    expect(sql).toContain(
      "app_sales_record_contract_preparation_item_followup_v1",
    );
    expect(sql).toContain("'sales.manage'");
    expect(sql).toContain(
      'v_handoff."assignedToId" IS DISTINCT FROM v_actor',
    );
    expect(sql).toContain("v_handoff.status = 'CLOSED'");
    expect(sql).toContain(
      "app_resolve_current_completed_selection_v2",
    );
    expect(sql).toContain(
      "quotation_draft_publication_confirmation",
    );
    expect(sql).toContain("quotation_draft_publication");
    expect(sql).toContain(
      'ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC',
    );
    expect(sql).toContain("CONTRACT_PREPARATION_PROGRESS_STALE");
    expect(sql).toContain("CONTRACT_PREPARATION_ITEM_NOT_FOUND");
    expect(sql).toContain("p_expected_latest_followup_id");
    expect(sql).toContain(
      'v_current."id" IS DISTINCT FROM p_expected_latest_followup_id',
    );
    expect(sql).toContain("CONTRACT_PREPARATION_ITEM_CONFLICT");
    expect(sql).toContain("DROP FUNCTION IF EXISTS");
    expect(sql).toContain(
      'INSERT INTO public."quotation_contract_preparation_item_followup"',
    );
    expect(sql).toContain("append_r2_audit_event_v3");
    const replayIndex = sql.indexOf(
      "IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY')",
    );
    const closedIndex = sql.indexOf("IF v_handoff.status = 'CLOSED'");
    const conflictIndex = sql.indexOf(
      'IF v_current."id" IS DISTINCT FROM p_expected_latest_followup_id',
    );
    const sameStateIndex = sql.indexOf(
      'IF v_current."id" IS NOT NULL',
    );
    expect(replayIndex).toBeGreaterThan(-1);
    expect(closedIndex).toBeGreaterThan(replayIndex);
    expect(conflictIndex).toBeGreaterThan(closedIndex);
    expect(sameStateIndex).toBeGreaterThan(conflictIndex);
    expect(verification).toContain(
      "legacy contract preparation item follow-up command overload is still installed",
    );
    expect(verification).toContain(
      "expected-id conflict ordering",
    );
    expect(sql).not.toContain('FROM public."product"');
    expect(sql).not.toContain(
      'UPDATE public."quotation_contract_preparation_draft"',
    );
  });

  it("aggregates latest state per item and defaults old drafts to pending", () => {
    expect(sql).toContain("coalesce(latest.status::text,'PENDING')");
    expect(sql).toContain("verified_count");
    expect(sql).toContain("pending_count");
    expect(sql).toContain("canUpdateProgress");
    expect(sql).toContain("internalNote");
    expect(sql).toContain("updatedByName");
    expect(sql).toContain("'latestFollowupId',latest.\"id\"");
    expect(sql).toContain(
      'ORDER BY f."createdAt" DESC, f."id" DESC',
    );
    expect(sql).toContain(
      'WHERE f."preparationId" = item."preparationId"',
    );
    expect(sql).toContain('AND f."itemId" = item."id"');
    expect(sql).toContain("h.status <> 'CLOSED'");
    expect(confirmationSql).not.toContain("internalNote");
    expect(confirmationSql).not.toContain(
      "quotation_contract_preparation_item_followup",
    );
    expect(verification).toContain(
      "customer quote read exposes internal contract preparation follow-up data",
    );
    expect(verification).toContain("latestFollowupId");
  });

  it("wires the 41st migration and SQL 53-54 into the isolated preview", () => {
    expect(startPreview).toContain("expected_migration_count=43");
    expect(startPreview).toContain(
      "53-sales-contract-preparation-item-followup-candidate.sql",
    );
    expect(startPreview).toContain(
      "54-sales-contract-preparation-item-followup-verification.sql",
    );
    expect(previewReadme).toContain("Prisma 迁移（42 条）");
    expect(previewReadme).toContain(
      "54-sales-contract-preparation-item-followup-verification.sql",
    );
  });

  it("renders per-item status, internal notes, counts, forms, and completion state", () => {
    expect(panel).toContain("data-contract-preparation-progress");
    expect(panel).toContain("已核对");
    expect(panel).toContain("剩余");
    expect(panel).toContain("资料核对完成");
    expect(panel).toContain("不自动签约或触发下一阶段");
    expect(panel).toContain(
      "ContractPreparationItemFollowupForm",
    );
    expect(panel).toContain(
      "preparation?.canUpdateProgress",
    );
    expect(panel).toContain('confirmation.handoffStatus !== "CLOSED"');
    expect(panel).toContain(
      'confirmation.contextState === "CURRENT"',
    );
    expect(panel).toContain("data-contract-preparation-item-note");
    expect(form).toContain("内部说明（可选，仅销售可见）");
    expect(form).toContain("标记已核对");
    expect(form).toContain("恢复待补");
    expect(form).toContain("data-contract-preparation-item-action");
    expect(form).toContain(
      "/quote/contract-preparations/${encodeURIComponent(preparationId)}/items/${encodeURIComponent(itemId)}",
    );
    expect(form).toContain("QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH");
    expect(form).toContain(
      "expectedLatestFollowupId: latestFollowupId",
    );
    expect(form).toContain("CONTRACT_PREPARATION_ITEM_CONFLICT");
    expect(form).toContain("请刷新后重新核对");
    expect(panel).toContain(
      "latestFollowupId={item.latestFollowupId}",
    );
    expect(panel).toContain("item.latestFollowupId ?? \"none\"");
  });
});
