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
  executeCustomerQuotePublicationReadCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-customer-user",
  authSessionId: "DEMO-customer-session",
  requestId: "DEMO-customer-quote-read-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-22T00:00:00.000Z"),
  createNonce: () => "DEMO-customer-read-nonce-0001",
};
const projectId = "DEMO-project";

const configA = {
  productId: "product-config-a",
  specificationVersion: 1,
  brand: "DEMO_MOCK 客户报价品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-A",
};

const configB = {
  ...configA,
  productId: "product-config-b",
  configurationCode: "CONFIG-B",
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

function payload(input?: {
  revisionSourceVersion?: unknown;
  includeRevisionSourceVersion?: boolean;
}) {
  const includeSource = input?.includeRevisionSourceVersion !== false;
  return {
    projectId,
    publication: {
      publicationId: "DEMO-publication-v3",
      version: 3,
      scope: "DEMO_MOCK 修订报价范围",
      currency: "CNY",
      subtotalAmountMinor: 51_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 52_500_000,
      dataClassification: "DEMO_MOCK",
      validUntil: "2027-01-05T15:59:59.000Z",
      publishedAt: "2026-12-22T01:00:00.000Z",
      selectedConfiguration: configB,
      ...(includeSource
        ? {
            revisionSourceVersion:
              input?.revisionSourceVersion === undefined
                ? {
                    version: 1,
                    scope: "DEMO_MOCK 首版报价范围",
                    totalAmountMinor: 51_000_000,
                    selectedConfiguration: configA,
                    lines: sourceLines,
                  }
                : input.revisionSourceVersion,
          }
        : {}),
      response: null,
      lines: [
        ...sourceLines.slice(0, 1).map((line) => ({
          ...line,
          amountMinor: 42_000_000,
        })),
        {
          ...sourceLines[1],
          amountMinor: 6_500_000,
        },
        ...sourceLines.slice(2),
      ],
    },
  };
}

describe("customer published quote controlled read", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("parses only the customer-safe source version snapshot", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: payload() },
    ]);
    const quote = await executeCustomerQuotePublicationReadCommand({
      identity,
      projectId,
      config,
    });
    expect(quote).toMatchObject({
      projectId,
      publicationId: "DEMO-publication-v3",
      version: 3,
      subtotalAmountMinor: 51_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 52_500_000,
      selectedConfiguration: configB,
      revisionSourceVersion: {
        version: 1,
        scope: "DEMO_MOCK 首版报价范围",
        totalAmountMinor: 51_000_000,
        selectedConfiguration: configA,
        lines: sourceLines,
      },
    });
    expect(
      quote?.revisionSourceVersion &&
        Object.prototype.hasOwnProperty.call(
          quote.revisionSourceVersion,
          "id",
        ),
    ).toBe(false);
    expect(quote?.lines[0]?.amountMinor).toBe(42_000_000);
    expect(quote?.lines[1]?.amountMinor).toBe(6_500_000);
  });

  it("keeps first-version and unreadable-source responses working without a summary source", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: payload({ includeRevisionSourceVersion: false }),
      },
    ]);
    const quote = await executeCustomerQuotePublicationReadCommand({
      identity,
      projectId,
      config,
    });
    expect(quote?.revisionSourceVersion).toBeNull();
    expect(quote?.version).toBe(3);
    expect(quote?.selectedConfiguration).toEqual(configB);
    expect(quote?.lines[0]?.amountMinor).toBe(42_000_000);
  });

  it("rejects malformed source snapshots with a customer publication receipt error", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: payload({
          revisionSourceVersion: {
            version: 1,
            scope: "DEMO_MOCK 来源",
          },
        }),
      },
    ]);
    await expect(
      executeCustomerQuotePublicationReadCommand({
        identity,
        projectId,
        config,
      }),
    ).rejects.toMatchObject({
      code: "QUOTE_PUBLICATION_RECEIPT_INVALID",
      status: 503,
    });
  });
});
