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
  executeQuotePublishCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  loadCustomerPublishedQuoteState,
} from "../src/modules/mvp/quote-draft-service";
import { AppError } from "../src/server/http/errors";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-customer-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-request-0000001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-01T00:00:00.000Z"),
  createNonce: () => "DEMO-nonce-0000000001",
};
const projectId = "DEMO-project";

function missingCommandError(
  commandName = "app_get_customer_quote_publication_v1",
): Prisma.PrismaClientKnownRequestError {
  const functionName =
    `sales_command.${commandName}(jsonb, bytea, text, text)`;
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          `ERROR: function ${functionName} does not exist\n` +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

function publishedPayload() {
  return {
    projectId,
    publication: {
      publicationId: "DEMO-publication",
      version: 3,
      scope: "DEMO_MOCK 当前有效报价",
      currency: "CNY",
      subtotalAmountMinor: 380_000_00,
      taxAmountMinor: 38_000_00,
      totalAmountMinor: 418_000_00,
      dataClassification: "DEMO_MOCK",
      validUntil: "2026-12-31T15:59:59.000Z",
      publishedAt: "2026-12-01T01:00:00.000Z",
      lines: [
        {
          category: "EQUIPMENT",
          description: "DEMO_MOCK 设备",
          amountMinor: 380_000_00,
          sortOrder: 1,
        },
      ],
    },
  };
}

describe("quote publication command fault isolation", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("marks the publication section unavailable when its read command is missing", async () => {
    mocks.queryRaw.mockRejectedValue(missingCommandError());

    await expect(
      loadCustomerPublishedQuoteState({
        identity,
        projectId,
        config,
      }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      quote: null,
    });
  });

  it("distinguishes an installed command with no publication", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          projectId,
          publication: null,
        },
      },
    ]);

    await expect(
      loadCustomerPublishedQuoteState({
        identity,
        projectId,
        config,
      }),
    ).resolves.toEqual({
      state: "NOT_PUBLISHED",
      quote: null,
    });
  });

  it("returns the published quote when the command has a current publication", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: publishedPayload(),
      },
    ]);

    const result = await loadCustomerPublishedQuoteState({
      identity,
      projectId,
      config,
    });

    expect(result.state).toBe("PUBLISHED");
    expect(result.quote).toMatchObject({
      publicationId: "DEMO-publication",
      version: 3,
      totalAmountMinor: 418_000_00,
      dataClassification: "DEMO_MOCK",
    });
  });

  it("parses only the published quote's bound budget, not unrelated fields", async () => {
    const payload = publishedPayload();
    mocks.queryRaw.mockResolvedValue([{ outcome: "OK", payload: {
      ...payload,
      latestRequirement: { budgetMax: 600_000 },
      publication: {
        ...payload.publication,
        boundRequirement: {
          requirementId: "DEMO-original",
          requirementVersion: 2,
          budgetMinYuan: 350_000,
          budgetMaxYuan: 360_000,
        },
      },
    } }]);
    const result = await loadCustomerPublishedQuoteState({ identity, projectId, config });
    expect(result.quote?.boundRequirement).toEqual({
      requirementId: "DEMO-original", requirementVersion: 2,
      budgetMinYuan: 350_000, budgetMaxYuan: 360_000,
    });
    mocks.queryRaw.mockResolvedValue([{ outcome: "OK", payload }]);
    const oldReceipt = await loadCustomerPublishedQuoteState({ identity, projectId, config });
    expect(oldReceipt.quote?.boundRequirement).toBeNull();
  });

  it("does not hide a missing unrelated sales command", async () => {
    const unrelated = missingCommandError("app_get_sales_handoff_context_v2");
    mocks.queryRaw.mockRejectedValue(unrelated);

    await expect(
      loadCustomerPublishedQuoteState({
        identity,
        projectId,
        config,
      }),
    ).rejects.toBe(unrelated);
  });

  it("maps a missing publish command to the same controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingCommandError("app_sales_publish_quote_v1"),
    );

    await expect(
      executeQuotePublishCommand({
        identity,
        data: {
          projectId,
          handoffId: "DEMO-handoff",
          versionId: "DEMO-version",
          validUntil: "2026-12-31T15:59:59.000Z",
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "QUOTE_PUBLICATION_COMMAND_UNAVAILABLE",
      status: 503,
    } satisfies Partial<AppError>);
  });

  it("scopes the unavailable state to quote UI without a direct-table fallback", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const customerPage = readFileSync(
      path.join(
        root,
        "apps/web/src/app/projects/[projectId]/page.tsx",
      ),
      "utf8",
    );
    const salesPage = readFileSync(
      path.join(
        root,
        "apps/web/src/app/admin/sales/[handoffId]/quote/page.tsx",
      ),
      "utf8",
    );
    const publishForm = readFileSync(
      path.join(
        root,
        "apps/web/src/app/admin/sales/[handoffId]/quote/quote-publish-form.tsx",
      ),
      "utf8",
    );

    expect(customerPage).toContain("报价暂不可用");
    expect(customerPage).not.toContain("quotationDraftPublication");
    expect(salesPage).toContain(
      'commandAvailable={publicationState.state !== "UNAVAILABLE"}',
    );
    expect(publishForm).toContain(
      "disabled={pending || !commandAvailable}",
    );
  });
});
