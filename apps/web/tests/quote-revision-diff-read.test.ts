import { readFileSync } from "node:fs";
import path from "node:path";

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
  executeQuoteDraftReadCommand,
  executeQuoteReviewListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-diff-read-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-22T00:00:00.000Z"),
  createNonce: () => "DEMO-diff-read-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";

const revision = {
  id: "DEMO-revision",
  sourcePublicationId: "DEMO-publication-v1",
  sourceVersionId: "DEMO-version-1",
  sourceResponseId: "DEMO-response-adjustment",
};

const sourceConfiguration = {
  productId: "product-config-a",
  specificationVersion: 1,
  brand: "DEMO_MOCK 双配置品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-A",
};

const sourceLines = [
  {
    category: "EQUIPMENT",
    description: "DEMO_MOCK 设备",
    amountMinor: 41_000_000,
    sortOrder: 1,
  },
  {
    category: "INSTALLATION",
    description: "DEMO_MOCK 安装",
    amountMinor: 6_000_000,
    sortOrder: 2,
  },
  {
    category: "CIVIL_SHAFT",
    description: "DEMO_MOCK 井道",
    amountMinor: 3_000_000,
    sortOrder: 3,
  },
  {
    category: "TAX",
    description: "DEMO_MOCK 税费",
    amountMinor: 1_000_000,
    sortOrder: 4,
  },
];

const revisionSourceVersion = {
  id: "DEMO-version-1",
  version: 1,
  scope: "DEMO_MOCK 首版范围",
  totalAmountMinor: 51_000_000,
  selectedConfiguration: sourceConfiguration,
  lines: sourceLines,
};

function draftPayload(input?: {
  revisionSourceVersionOverride?: unknown;
}) {
  return {
    id: "DEMO-draft",
    projectId,
    projectName: "DEMO 项目",
    handoffId,
    requirementId: "DEMO-requirement",
    requirementVersion: 1,
    selectionRunId: "DEMO-selection",
    selectionStatus: "COMPLETED",
    summary: "DEMO_MOCK",
    currentVersion: {
      id: "DEMO-version-3",
      version: 3,
      status: "DRAFT",
      scope: "DEMO_MOCK 修订范围",
      currency: "CNY",
      subtotalAmountMinor: 50_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_500_000,
      createdAt: "2026-12-22T01:00:00.000Z",
      submittedAt: null,
      selectedConfiguration: sourceConfiguration,
      publication: null,
      revision,
      revisionSourceVersion:
        input?.revisionSourceVersionOverride === undefined
          ? revisionSourceVersion
          : input.revisionSourceVersionOverride,
      review: null,
      lines: [
        ...sourceLines.slice(0, 1),
        {
          ...sourceLines[1],
          amountMinor: 6_500_000,
        },
        ...sourceLines.slice(2),
      ],
    },
    versions: [
      {
        id: "DEMO-version-3",
        version: 3,
        status: "DRAFT",
        totalAmountMinor: 51_500_000,
        createdAt: "2026-12-22T01:00:00.000Z",
        submittedAt: null,
        selectedConfiguration: sourceConfiguration,
        publication: null,
        revision,
        review: null,
      },
      {
        id: "DEMO-version-1",
        version: 1,
        status: "INTERNAL_REVIEW_APPROVED",
        totalAmountMinor: 51_000_000,
        createdAt: "2026-12-20T01:00:00.000Z",
        submittedAt: "2026-12-20T02:00:00.000Z",
        selectedConfiguration: sourceConfiguration,
        publication: {
          id: "DEMO-publication-v1",
          publishedAt: "2026-12-20T03:00:00.000Z",
          validUntil: "2027-01-03T15:59:59.000Z",
        },
        revision: null,
        review: null,
      },
    ],
  };
}

function pendingReview(input?: {
  revisionValue?: unknown;
  revisionSourceVersionValue?: unknown;
  withoutRevision?: boolean;
}) {
  const base = {
    draftId: "DEMO-draft",
    versionId: "DEMO-version-3",
    version: 3,
    projectId,
    projectName: "DEMO 项目",
    handoffId,
    requirementId: "DEMO-requirement",
    requirementVersion: 1,
    selectionRunId: "DEMO-selection",
    salesUserId: "DEMO-sales-user",
    salesName: "DEMO 销售",
    scope: "DEMO_MOCK 修订范围",
    subtotalAmountMinor: 50_500_000,
    taxAmountMinor: 1_000_000,
    totalAmountMinor: 51_500_000,
    selectedConfiguration: sourceConfiguration,
    submittedAt: "2026-12-22T02:00:00.000Z",
    lines: [
      ...sourceLines.slice(0, 1),
      {
        ...sourceLines[1],
        amountMinor: 6_500_000,
      },
      ...sourceLines.slice(2),
    ],
  };
  if (input?.withoutRevision) {
    return base;
  }
  return {
    ...base,
    revision:
      input?.revisionValue === undefined
        ? revision
        : input.revisionValue,
    revisionSourceVersion:
      input?.revisionSourceVersionValue === undefined
        ? revisionSourceVersion
        : input.revisionSourceVersionValue,
  };
}

describe("quote revision source controlled reads", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("parses the revision source snapshot bound to revision.sourceVersionId on the sales read", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: draftPayload() },
    ]);
    const draft = await executeQuoteDraftReadCommand({
      identity,
      projectId,
      handoffId,
      config,
    });
    expect(draft?.currentVersion?.revision).toEqual(revision);
    expect(draft?.currentVersion?.revisionSourceVersion).toEqual(
      revisionSourceVersion,
    );
    expect(draft?.currentVersion?.revisionSourceVersion?.id).toBe(
      draft?.currentVersion?.revision?.sourceVersionId,
    );
    expect(draft?.currentVersion?.scope).toBe("DEMO_MOCK 修订范围");
    expect(draft?.currentVersion?.lines[1]?.amountMinor).toBe(6_500_000);
  });

  it("drops an unrelated source snapshot instead of using the wrong version", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: draftPayload({
          revisionSourceVersionOverride: {
            ...revisionSourceVersion,
            id: "DEMO-version-2",
            version: 2,
          },
        }),
      },
    ]);
    const draft = await executeQuoteDraftReadCommand({
      identity,
      projectId,
      handoffId,
      config,
    });
    expect(draft?.currentVersion?.revision?.sourceVersionId).toBe(
      "DEMO-version-1",
    );
    expect(draft?.currentVersion?.revisionSourceVersion).toBeNull();
  });

  it("parses pending review revision metadata and source snapshot for that pending version", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: { pending: [pendingReview()] } },
    ]);
    const pending = await executeQuoteReviewListCommand({
      identity,
      config,
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      versionId: "DEMO-version-3",
      version: 3,
      scope: "DEMO_MOCK 修订范围",
      totalAmountMinor: 51_500_000,
      revision,
      revisionSourceVersion,
    });
    expect(pending[0]?.revisionSourceVersion?.id).toBe(
      pending[0]?.revision?.sourceVersionId,
    );
    expect(pending[0]?.revisionSourceVersion?.version).toBe(1);
    expect(pending[0]?.lines[1]?.amountMinor).toBe(6_500_000);
  });

  it("keeps legacy pending rows readable and rejects unrelated source snapshots", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          pending: [
            pendingReview({ withoutRevision: true }),
            pendingReview({
              revisionSourceVersionValue: {
                ...revisionSourceVersion,
                id: "DEMO-version-2",
                version: 2,
              },
            }),
          ],
        },
      },
    ]);
    const pending = await executeQuoteReviewListCommand({
      identity,
      config,
    });
    expect(pending).toHaveLength(2);
    expect(pending[0]?.revision).toBeNull();
    expect(pending[0]?.revisionSourceVersion).toBeNull();
    expect(pending[1]?.revision).toEqual(revision);
    expect(pending[1]?.revisionSourceVersion).toBeNull();
  });

  it("keeps the controlled SQL reads scoped to the revision source and verified", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const sql = readFileSync(
      path.join(
        root,
        "docs/operations/sales-handoff-persistent-binding-r1/43-sales-quote-selected-configuration-candidate.sql",
      ),
      "utf8",
    );
    const verification = readFileSync(
      path.join(
        root,
        "docs/operations/sales-handoff-persistent-binding-r1/44-sales-quote-selected-configuration-verification.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("'revisionSourceVersion'");
    expect(sql).toContain(
      'source."id" = revision."sourceVersionId"',
    );
    expect(sql).toContain(
      'LEFT JOIN public."quotation_draft_revision" AS revision',
    );
    expect(verification).toContain(
      "quote draft read does not return revision source snapshot",
    );
    expect(verification).toContain(
      "quote review list does not return revision source snapshot",
    );
  });
});
