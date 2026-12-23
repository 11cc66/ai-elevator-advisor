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
  buildContractPreparationReviewDecisionPayload,
  buildContractPreparationReviewListPayload,
  buildContractPreparationReviewSubmitPayload,
  canonicalFieldV2,
  executeContractPreparationReviewDecisionCommand,
  executeContractPreparationReviewListCommand,
  executeContractPreparationReviewSubmitCommand,
  executeSalesQuoteConfirmationListCommand,
  mapContractPreparationReviewDecisionRow,
  mapContractPreparationReviewSubmitRow,
  summarizeContractPreparationReview,
  type ContractPreparationDraftSnapshot,
  type ContractPreparationReviewSubmission,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-reviewer-user",
  authSessionId: "DEMO-reviewer-session",
  requestId: "DEMO-review-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-review-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-23T03:00:00.000Z"),
  createNonce: () => "DEMO-review-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const preparationId = "DEMO-preparation";
const submissionId = "DEMO-submission";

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
          `ERROR: function sales_command.${commandName}(jsonb, bytea, text, text, text, text) does not exist\n` +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

function reviewSubmission(overrides: Record<string, unknown> = {}) {
  return {
    submissionId,
    projectId,
    projectName: "DEMO_MOCK 合同准备复核项目",
    handoffId,
    preparationId,
    confirmationId: "DEMO-confirmation",
    publicationId: "DEMO-publication",
    versionId: "DEMO-version",
    requirementId: "DEMO-requirement",
    selectionRunId: "DEMO-selection",
    submittedById: "DEMO-sales-user",
    submittedByName: "DEMO 销售",
    quotationVersion: 1,
    quoteSnapshot: {
      confirmationId: "DEMO-confirmation",
      publicationId: "DEMO-publication",
      versionId: "DEMO-version",
      quotationVersion: 1,
      scope: "DEMO_MOCK 合同准备范围",
      currency: "CNY",
      subtotalAmountMinor: 50_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_500_000,
      customerFacingNote: null,
      selectedConfiguration: null,
      lines: [
        {
          category: "EQUIPMENT",
          description: "DEMO_MOCK 设备",
          amountMinor: 41_000_000,
          sortOrder: 1,
        },
      ],
    },
    checklistSnapshot: [
      {
        itemId: "DEMO-item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        latestFollowupId: "DEMO-followup-1",
        status: "VERIFIED",
        internalNote: "DEMO_MOCK 已核对",
        updatedAt: "2026-12-23T02:00:00.000Z",
        updatedByName: "DEMO 销售",
      },
    ],
    createdAt: "2026-12-23T02:30:00.000Z",
    confirmedAt: "2026-12-23T01:00:00.000Z",
    decision: null,
    decisionReason: null,
    decidedAt: null,
    reviewerUserId: null,
    reviewerName: null,
    contextState: "CURRENT",
    checklistState: "MATCHED",
    selfReview: false,
    ...overrides,
  };
}

function confirmationPayload(input: {
  reviewSubmissions?: unknown;
  includeReviewSubmissions?: boolean;
}) {
  const preparation: Record<string, unknown> = {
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
    canUpdateProgress: true,
    verifiedCount: 1,
    pendingCount: 0,
    pendingMaterials: [
      {
        id: "DEMO-item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        status: "VERIFIED",
        latestFollowupId: "DEMO-followup-1",
        internalNote: "DEMO_MOCK 已核对",
        updatedAt: "2026-12-23T02:00:00.000Z",
        updatedByName: "DEMO 销售",
      },
    ],
  };
  if (input.includeReviewSubmissions !== false) {
    preparation.reviewSubmissions =
      input.reviewSubmissions ?? [reviewSubmission()];
  }
  return {
    confirmations: [
      {
        confirmationId: "DEMO-confirmation",
        projectId,
        projectName: "DEMO_MOCK 合同准备复核项目",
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
        contractPreparation: preparation,
      },
    ],
  };
}

function basePreparation(
  overrides: Partial<ContractPreparationDraftSnapshot> = {},
): ContractPreparationDraftSnapshot {
  return {
    id: preparationId,
    createdAt: new Date("2026-12-23T01:10:00.000Z"),
    quotationVersion: 1,
    scope: "DEMO_MOCK 合同准备范围",
    currency: "CNY",
    subtotalAmountMinor: 50_500_000,
    taxAmountMinor: 1_000_000,
    totalAmountMinor: 51_500_000,
    selectedConfiguration: null,
    lines: [],
    canUpdateProgress: true,
    verifiedCount: 1,
    pendingCount: 0,
    pendingMaterials: [
      {
        id: "DEMO-item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        status: "VERIFIED",
        latestFollowupId: "DEMO-followup-1",
        internalNote: "DEMO_MOCK 已核对",
        updatedAt: new Date("2026-12-23T02:00:00.000Z"),
        updatedByName: "DEMO 销售",
      },
    ],
    reviewSubmissions: [],
    ...overrides,
  };
}

function parsedReviewSubmission(
  overrides: Partial<ContractPreparationReviewSubmission> = {},
): ContractPreparationReviewSubmission {
  return {
    submissionId,
    projectId,
    projectName: "DEMO_MOCK 合同准备复核项目",
    handoffId,
    preparationId,
    confirmationId: "DEMO-confirmation",
    publicationId: "DEMO-publication",
    versionId: "DEMO-version",
    requirementId: "DEMO-requirement",
    selectionRunId: "DEMO-selection",
    submittedById: "DEMO-sales-user",
    submittedByName: "DEMO 销售",
    quotationVersion: 1,
    quoteSnapshot: {
      confirmationId: "DEMO-confirmation",
      publicationId: "DEMO-publication",
      versionId: "DEMO-version",
      quotationVersion: 1,
      scope: "DEMO_MOCK 合同准备范围",
      currency: "CNY",
      subtotalAmountMinor: 50_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_500_000,
      customerFacingNote: null,
      selectedConfiguration: null,
      lines: [],
    },
    checklistSnapshot: [
      {
        itemId: "DEMO-item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        latestFollowupId: "DEMO-followup-1",
        status: "VERIFIED",
        internalNote: "DEMO_MOCK 已核对",
        updatedAt: new Date("2026-12-23T02:00:00.000Z"),
        updatedByName: "DEMO 销售",
      },
    ],
    createdAt: new Date("2026-12-23T02:30:00.000Z"),
    confirmedAt: new Date("2026-12-23T01:00:00.000Z"),
    decision: null,
    decisionReason: null,
    decidedAt: null,
    reviewerUserId: null,
    reviewerName: null,
    contextState: "CURRENT",
    checklistState: "MATCHED",
    selfReview: false,
    ...overrides,
  };
}

describe("contract preparation internal review payloads", () => {
  it("builds canonical payloads for submit, decision, and reviewer list", () => {
    expect(
      buildContractPreparationReviewSubmitPayload({
        projectId,
        handoffId,
        preparationId,
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_SUBMIT"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(preparationId),
      ].join("|"),
    );
    expect(
      buildContractPreparationReviewDecisionPayload({
        projectId,
        submissionId,
        decision: "RETURNED",
        reason: "  请补充授权联系人。  ",
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_DECIDE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(submissionId),
        canonicalFieldV2("RETURNED"),
        canonicalFieldV2("请补充授权联系人。"),
      ].join("|"),
    );
    expect(
      buildContractPreparationReviewDecisionPayload({
        projectId,
        submissionId,
        decision: "APPROVED",
        reason: undefined,
      }),
    ).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_DECIDE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(submissionId),
        canonicalFieldV2("APPROVED"),
        canonicalFieldV2(null),
      ].join("|"),
    );
    expect(buildContractPreparationReviewListPayload()).toBe(
      [
        canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_LIST"),
        canonicalFieldV2(null),
        canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_LIST"),
      ].join("|"),
    );
  });
});

describe("contract preparation internal review commands", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("executes the submit command and maps a replayed receipt", async () => {
    const createdAt = new Date("2026-12-23T03:10:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        submissionId,
        preparationId,
        publicationId: "DEMO-publication",
        versionId: "DEMO-version",
        quotationVersion: 1,
        createdAt,
        replayed: true,
      },
    ]);
    const data = { projectId, handoffId, preparationId };
    await expect(
      executeContractPreparationReviewSubmitCommand({
        identity,
        data,
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      submissionId,
      preparationId,
      publicationId: "DEMO-publication",
      versionId: "DEMO-version",
      quotationVersion: 1,
      createdAt,
      replayed: true,
    });
    const args = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(args.at(-4)).toBe(projectId);
    expect(args.at(-3)).toBe(handoffId);
    expect(args.at(-2)).toBe(preparationId);
    expect(args.at(-1)).toBe(
      buildContractPreparationReviewSubmitPayload(data),
    );
  });

  it("executes the reviewer decision command and normalizes the optional reason", async () => {
    const createdAt = new Date("2026-12-23T03:20:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        decisionId: "DEMO-decision",
        submissionId,
        preparationId,
        decision: "APPROVED",
        reason: null,
        createdAt,
        replayed: false,
      },
    ]);
    const data = {
      projectId,
      submissionId,
      decision: "APPROVED" as const,
      reason: "   ",
    };
    await expect(
      executeContractPreparationReviewDecisionCommand({
        identity,
        data,
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      decisionId: "DEMO-decision",
      submissionId,
      preparationId,
      decision: "APPROVED",
      reason: null,
      createdAt,
      replayed: false,
    });
    const args = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(args.at(-5)).toBe(projectId);
    expect(args.at(-4)).toBe(submissionId);
    expect(args.at(-3)).toBe("APPROVED");
    expect(args.at(-2)).toBeNull();
    expect(args.at(-1)).toBe(
      buildContractPreparationReviewDecisionPayload(data),
    );
  });

  it("maps missing review commands to a controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingCommandError(
        "app_sales_submit_contract_preparation_review_v1",
      ),
    );
    await expect(
      executeContractPreparationReviewSubmitCommand({
        identity,
        data: { projectId, handoffId, preparationId },
        config,
      }),
    ).rejects.toMatchObject({
      code: "CONTRACT_PREPARATION_REVIEW_COMMAND_UNAVAILABLE",
      status: 503,
    });
  });

  it("maps rejected review outcomes to controlled statuses", () => {
    const cases = [
      ["CONTRACT_PREPARATION_REVIEW_NOT_READY", 409],
      ["CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE", 409],
      ["CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED", 409],
      ["CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED", 409],
      ["CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN", 403],
      ["CONTRACT_PREPARATION_REVIEW_NOT_FOUND", 404],
      ["CLOSED", 409],
    ] as const;
    for (const [outcome, status] of cases) {
      expect(() =>
        mapContractPreparationReviewDecisionRow({
          outcome,
          decisionId: null,
          submissionId: null,
          preparationId: null,
          decision: null,
          reason: null,
          createdAt: null,
          replayed: false,
        }),
      ).toThrowError(
        expect.objectContaining({
          status,
        }),
      );
    }
    expect(() =>
      mapContractPreparationReviewSubmitRow({
        outcome: "CONTRACT_PREPARATION_REVIEW_NOT_READY",
        submissionId: null,
        preparationId: null,
        publicationId: null,
        versionId: null,
        quotationVersion: null,
        createdAt: null,
        replayed: false,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "CONTRACT_PREPARATION_REVIEW_NOT_READY",
        status: 409,
      }),
    );
  });
});

describe("contract preparation review reads and summaries", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("parses the reviewer worklist snapshots and rejects read replay", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          submissions: [reviewSubmission()],
        },
      },
    ]);
    const [submission] =
      await executeContractPreparationReviewListCommand({
        identity,
        config,
      });
    expect(submission).toMatchObject({
      submissionId,
      projectId,
      preparationId,
      quotationVersion: 1,
      decision: null,
      contextState: "CURRENT",
      checklistState: "MATCHED",
      selfReview: false,
    });
    expect(submission?.createdAt).toEqual(
      new Date("2026-12-23T02:30:00.000Z"),
    );
    expect(submission?.confirmedAt).toEqual(
      new Date("2026-12-23T01:00:00.000Z"),
    );
    expect(submission?.quoteSnapshot.lines).toHaveLength(1);
    expect(submission?.checklistSnapshot).toEqual([
      {
        itemId: "DEMO-item-1",
        label: "合同主体、授权联系人与签署信息（系统尚未登记）",
        sortOrder: 1,
        latestFollowupId: "DEMO-followup-1",
        status: "VERIFIED",
        internalNote: "DEMO_MOCK 已核对",
        updatedAt: new Date("2026-12-23T02:00:00.000Z"),
        updatedByName: "DEMO 销售",
      },
    ]);

    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          submissions: [
            reviewSubmission({
              submittedById: "DEMO-other-sales",
              selfReview: true,
            }),
          ],
        },
      },
    ]);
    const [selfSubmission] =
      await executeContractPreparationReviewListCommand({
        identity,
        config,
      });
    expect(selfSubmission?.selfReview).toBe(true);

    mocks.queryRaw.mockResolvedValue([
      { outcome: "READ_REPLAY_REQUIRES_NEW_CLAIM", payload: null },
    ]);
    await expect(
      executeContractPreparationReviewListCommand({
        identity,
        config,
      }),
    ).rejects.toMatchObject({
      code: "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      status: 409,
    });
  });

  it("extends the sales confirmation read with review history and legacy defaults", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: confirmationPayload({
          reviewSubmissions: [
            reviewSubmission({
              decision: "RETURNED",
              decisionReason: "请补充付款节点。",
              decidedAt: "2026-12-23T02:45:00.000Z",
              reviewerUserId: "DEMO-reviewer-user",
              reviewerName: "DEMO 复核员",
              checklistState: "CHANGED",
              selfReview: true,
            }),
          ],
        }),
      },
    ]);
    const [confirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(confirmation?.contractPreparation?.reviewSubmissions).toHaveLength(
      1,
    );
    expect(
      confirmation?.contractPreparation?.reviewSubmissions[0],
    ).toMatchObject({
      submissionId,
      decision: "RETURNED",
      decisionReason: "请补充付款节点。",
      reviewerName: "DEMO 复核员",
      checklistState: "CHANGED",
      selfReview: true,
    });

    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: confirmationPayload({
          includeReviewSubmissions: false,
        }),
      },
    ]);
    const [legacyConfirmation] =
      await executeSalesQuoteConfirmationListCommand({
        identity,
        config,
      });
    expect(
      legacyConfirmation?.contractPreparation?.reviewSubmissions,
    ).toEqual([]);
  });

  it("derives submit/read-only states from checklist and review context", () => {
    const pendingMatched = {
      submissionId,
      decision: null,
      checklistState: "MATCHED",
      contextState: "CURRENT",
    } as const;
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation(),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "NONE",
      canSubmitReview: true,
      blockedReason: null,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation({ pendingCount: 1 }),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "NONE",
      canSubmitReview: false,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation({
          reviewSubmissions: [
            parsedReviewSubmission(pendingMatched),
          ],
        }),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "PENDING",
      canSubmitReview: false,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation({
          reviewSubmissions: [
            parsedReviewSubmission({
              ...pendingMatched,
              checklistState: "CHANGED",
            }),
          ],
        }),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "STALE",
      canSubmitReview: true,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation({
          reviewSubmissions: [
            parsedReviewSubmission({
              decision: "APPROVED",
              decidedAt: new Date("2026-12-23T02:50:00.000Z"),
              reviewerUserId: "DEMO-reviewer-user",
              reviewerName: "DEMO 复核员",
            }),
          ],
        }),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "APPROVED",
      canSubmitReview: false,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation({
          reviewSubmissions: [
            parsedReviewSubmission({
              decision: "APPROVED",
              decidedAt: new Date("2026-12-23T02:50:00.000Z"),
              reviewerUserId: "DEMO-reviewer-user",
              reviewerName: "DEMO 复核员",
              checklistState: "CHANGED",
            }),
          ],
        }),
        contextState: "CURRENT",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "STALE",
      canSubmitReview: true,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation(),
        contextState: "CURRENT",
        handoffStatus: "CLOSED",
      }),
    ).toMatchObject({
      state: "CLOSED",
      canSubmitReview: false,
    });
    expect(
      summarizeContractPreparationReview({
        preparation: basePreparation(),
        contextState: "HISTORICAL",
        handoffStatus: "IN_FOLLOW_UP",
      }),
    ).toMatchObject({
      state: "HISTORICAL",
      canSubmitReview: false,
    });
  });
});

describe("contract preparation internal review migration, SQL, and UI boundaries", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const read = (relativePath: string) =>
    readFileSync(path.join(root, relativePath), "utf8");
  const migration = read(
    "prisma/migrations/20261223110000_contract_preparation_internal_review/migration.sql",
  );
  const sql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/55-contract-preparation-internal-review-candidate.sql",
  );
  const verification = read(
    "docs/operations/sales-handoff-persistent-binding-r1/56-contract-preparation-internal-review-verification.sql",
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
  const submitForm = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/contract-preparation-review-submit-form.tsx",
  );
  const reviewerList = read(
    "apps/web/src/app/admin/contract-preparation-reviews/page.tsx",
  );
  const reviewerDetail = read(
    "apps/web/src/app/admin/contract-preparation-reviews/[submissionId]/page.tsx",
  );
  const decisionForm = read(
    "apps/web/src/app/admin/contract-preparation-reviews/contract-preparation-review-decision-form.tsx",
  );
  const adminLayout = read("apps/web/src/app/admin/layout.tsx");

  it("adds immutable submission, snapshot item, and decision tables bound to the old draft and follow-up ids", () => {
    expect(migration).toContain(
      'CREATE TYPE "QuotationContractPreparationReviewOutcome"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_review_submission"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_review_submission_item"',
    );
    expect(migration).toContain(
      'CREATE TABLE public."quotation_contract_preparation_review_decision"',
    );
    expect(migration).toContain(
      'FOREIGN KEY ("preparationId", "itemId", "latestFollowupId")',
    );
    expect(migration).toContain(
      '"quotation_contract_preparation_draft_review_binding_key"',
    );
    expect(migration).toContain(
      '"quotation_contract_preparation_item_followup_binding_key"',
    );
    expect(migration).toContain(
      "quotation_confirmation_preparation_append_only_guard",
    );
    expect(migration).not.toContain("ADD COLUMN");
    expect(migration).not.toContain("UPDATE public.");
  });

  it("keeps submit, decide, and reviewer reads claim-bound, locked, and role-separated", () => {
    expect(sql).toContain(
      "app_sales_submit_contract_preparation_review_v1",
    );
    expect(sql).toContain(
      "app_sales_decide_contract_preparation_review_v1",
    );
    expect(sql).toContain("app_list_contract_preparation_reviews_v1");
    expect(sql).toContain("'sales.manage'");
    expect(sql).toContain("'quote.review'");
    expect(sql).toContain('v_submission."submittedById" = v_actor');
    expect(sql).toContain('v_draft."createdById" = v_actor');
    expect(sql).toContain('OR draft."createdById" = v_actor');
    expect(sql).toContain('OR draft."createdById"=v_actor');
    expect(sql).toContain(
      'v_handoff."assignedToId" IS DISTINCT FROM v_actor',
    );
    expect(sql).toContain('v_submission."submittedById" = v_actor');
    expect(sql).toContain("v_handoff.status = 'CLOSED'");
    expect(sql).toContain(
      "CONTRACT_PREPARATION_REVIEW_NOT_READY",
    );
    expect(sql).toContain(
      "CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE",
    );
    expect(sql).toContain(
      "CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED",
    );
    expect(sql).toContain(
      "CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED",
    );
    expect(sql).toContain(
      "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN",
    );
    expect(sql).toContain("v_latest_matches");
    expect(sql).toContain(
      'ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC',
    );
    expect(sql).toContain(
      'INSERT INTO public."quotation_contract_preparation_review_submission"',
    );
    expect(sql).toContain(
      'INSERT INTO public."quotation_contract_preparation_review_submission_item"',
    );
    expect(sql).toContain(
      'INSERT INTO public."quotation_contract_preparation_review_decision"',
    );
    expect(sql).toContain("quoteSnapshot");
    expect(sql).toContain("checklistSnapshot");
    expect(sql).toContain("reviewSubmissions");
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION sales_security.consume_sales_actor_claim_v3",
    );
    expect(sql).toContain("'CONTRACT_PREPARATION_REVIEW_LIST'");
    expect(sql).toContain("append_r2_audit_event_v3");
    expect(sql).not.toContain('FROM public."product"');
    expect(sql).not.toContain(
      'UPDATE public."quotation_contract_preparation',
    );
    expect(sql).not.toContain("app_get_customer_quote_publication_v1");
    const replayIndex = sql.indexOf(
      "IF v_claim.outcome IN ('REPLAY','REQUEST_REPLAY')",
    );
    const closedIndex = sql.indexOf("IF v_handoff.status = 'CLOSED'");
    expect(replayIndex).toBeGreaterThan(-1);
    expect(closedIndex).toBeGreaterThan(replayIndex);
    expect(verification).toContain(
      "customer quote read exposes internal contract preparation review data",
    );
    expect(verification).toContain(
      'v_draft."createdById" = v_actor',
    );
    expect(verification).toContain(
      'draft."createdById" = v_actor',
    );
    expect(verification).toContain(
      'draft."createdById"=v_actor',
    );
    expect(verification).toContain(
      "claim consumer allowlist lost existing read scopes or contract preparation review list",
    );
    expect(verification).toContain(
      "claim scope constraint lost existing global read scopes or contract preparation review list",
    );
    expect(verification).toContain(
      "contract preparation review table definer privilege drifted",
    );
  });

  it("wires migration 42 and SQL 55/56 into the isolated preview", () => {
    expect(startPreview).toContain("expected_migration_count=42");
    expect(startPreview).toContain(
      "55-contract-preparation-internal-review-candidate.sql",
    );
    expect(startPreview).toContain(
      "56-contract-preparation-internal-review-verification.sql",
    );
    expect(previewReadme).toContain("Prisma 迁移（42 条）");
    expect(previewReadme).toContain(
      "55-contract-preparation-internal-review-candidate.sql",
    );
    expect(previewReadme).toContain(
      "56-contract-preparation-internal-review-verification.sql",
    );
  });

  it("renders internal-only submit, reviewer workbench, and read-only decision surfaces", () => {
    expect(panel).toContain("summarizeContractPreparationReview");
    expect(panel).toContain("ContractPreparationReviewSubmitForm");
    expect(panel).toContain("data-contract-preparation-review");
    expect(panel).toContain("仅内部工作台可见");
    expect(submitForm).toContain(
      "/review-submissions",
    );
    expect(reviewerList).toContain("loadContractPreparationReviews");
    expect(reviewerList).toContain("PERMISSIONS.QUOTE_REVIEW");
    expect(reviewerList).toContain("负责销售不能复核自己的提交");
    expect(reviewerList).toContain("data-review-card-self");
    expect(reviewerList).toContain("本人创建或提交，不可复核");
    expect(reviewerList).toContain("查看快照（只读）");
    expect(reviewerDetail).toContain("AdoptedConfigurationSummary");
    expect(reviewerDetail).toContain("ContractPreparationReviewDecisionForm");
    expect(reviewerDetail).toContain("data-contract-preparation-review-checklist-changed");
    expect(reviewerDetail).toContain("data-review-self");
    expect(reviewerDetail).toContain("创建人或复核提交人");
    expect(decisionForm).toContain("复核通过");
    expect(decisionForm).toContain("填写原因并退回");
    expect(decisionForm).toContain("/api/admin/contract-preparation-reviews/");
    expect(adminLayout).toContain("/admin/contract-preparation-reviews");
    expect(panel).toContain("data-review-self={");
    expect(panel).toContain("submission.selfReview");
  });
});
