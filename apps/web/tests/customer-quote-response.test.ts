import { readFileSync } from "node:fs";
import path from "node:path";

import {
  quoteResponseSchema,
} from "@elevator/contracts";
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
  buildQuoteResponsePayload,
  canonicalFieldV2,
  executeCreateQuoteResponseCommand,
  executeSalesQuoteResponseListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  loadCustomerPublishedQuote,
} from "../src/modules/mvp/quote-draft-service";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-customer-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-response-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-01T00:00:00.000Z"),
  createNonce: () => "DEMO-nonce-response-0001",
};
const projectId = "DEMO-project";
const publicationId = "DEMO-publication";

function publishedPayload() {
  return {
    projectId,
    publication: {
      publicationId,
      version: 2,
      scope: "DEMO_MOCK 当前报价",
      currency: "CNY",
      subtotalAmountMinor: 400_000_00,
      taxAmountMinor: 40_000_00,
      totalAmountMinor: 440_000_00,
      dataClassification: "DEMO_MOCK",
      validUntil: "2026-12-31T15:59:59.000Z",
      publishedAt: "2026-12-01T01:00:00.000Z",
      response: {
        id: "DEMO-response",
        publicationId,
        responseType: "CONTACT_REQUESTED",
        createdAt: "2026-12-01T02:00:00.000Z",
      },
      lines: [
        {
          category: "EQUIPMENT",
          description: "DEMO_MOCK 设备",
          amountMinor: 400_000_00,
          sortOrder: 1,
        },
      ],
    },
  };
}

describe("customer quote response contracts and receipts", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("accepts only the two reviewed customer response types", () => {
    expect(
      quoteResponseSchema.parse({
        projectId,
        publicationId,
        responseType: "INTERESTED",
      }),
    ).toMatchObject({ responseType: "INTERESTED" });
    expect(
      quoteResponseSchema.safeParse({
        projectId,
        publicationId,
        responseType: "ACCEPTED",
      }).success,
    ).toBe(false);
  });

  it("binds the canonical payload to publication and response type", () => {
    expect(
      buildQuoteResponsePayload({
        projectId,
        publicationId,
        responseType: "CONTACT_REQUESTED",
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_RESPONSE_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(publicationId),
        canonicalFieldV2("CONTACT_REQUESTED"),
      ].join("|"),
    );
  });

  it("returns a replayed response receipt", async () => {
    const createdAt = new Date("2026-12-01T02:00:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        responseId: "DEMO-response",
        publicationId,
        version: 2,
        responseType: "INTERESTED",
        createdAt,
        replayed: true,
      },
    ]);

    await expect(
      executeCreateQuoteResponseCommand({
        identity,
        data: {
          projectId,
          publicationId,
          responseType: "INTERESTED",
        },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      responseId: "DEMO-response",
      publicationId,
      version: 2,
      responseType: "INTERESTED",
      createdAt,
      replayed: true,
    });
  });

  it("shows the recorded response on the current customer publication", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: publishedPayload() },
    ]);

    const quote = await loadCustomerPublishedQuote({
      identity,
      projectId,
      config,
    });

    expect(quote?.response).toEqual({
      id: "DEMO-response",
      publicationId,
      responseType: "CONTACT_REQUESTED",
      createdAt: new Date("2026-12-01T02:00:00.000Z"),
    });
  });

  it("maps the assigned salesperson's response list", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          responses: [
            {
              responseId: "DEMO-response",
              projectId,
              projectName: "DEMO 项目",
              handoffId: "DEMO-handoff",
              publicationId,
              versionId: "DEMO-version",
              version: 2,
              responseType: "CONTACT_REQUESTED",
              createdAt: "2026-12-01T02:00:00.000Z",
              contextState: "CURRENT",
            },
          ],
        },
      },
    ]);

    await expect(
      executeSalesQuoteResponseListCommand({
        identity,
        config,
      }),
    ).resolves.toEqual([
      {
        responseId: "DEMO-response",
        projectId,
        projectName: "DEMO 项目",
        handoffId: "DEMO-handoff",
        publicationId,
        versionId: "DEMO-version",
        version: 2,
        responseType: "CONTACT_REQUESTED",
        createdAt: new Date("2026-12-01T02:00:00.000Z"),
        contextState: "CURRENT",
      },
    ]);
  });
});

describe("customer quote response database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/20-customer-quote-response-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/21-customer-quote-response-verification.sql",
    ),
    "utf8",
  );
  const migration = readFileSync(
    path.join(
      root,
      "prisma/migrations/20261201160000_customer_quote_response/migration.sql",
    ),
    "utf8",
  );
  const page = readFileSync(
    path.join(
      root,
      "apps/web/src/app/projects/[projectId]/page.tsx",
    ),
    "utf8",
  );

  it("requires exact current context and an unexpired publication", () => {
    expect(sql).toContain("'quote.respond'");
    expect(sql).toContain("app_resolve_current_completed_selection_v2");
    expect(sql).toContain('"validUntil" <= clock_timestamp()');
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("QUOTE_CONTEXT_STALE");
    expect(sql).toContain("QUOTE_EXPIRED");
  });

  it("keeps responses immutable and prevents duplicate rows", () => {
    expect(sql).toContain(
      "INSERT INTO public.\"quotation_draft_publication_response\"",
    );
    expect(migration).toContain(
      "quotation_draft_publication_response_publication_customer_key",
    );
    expect(migration).toContain(
      "quotation_draft_publication_response_customer_request_key",
    );
    expect(verification).toContain(
      "quote response append-only trigger is missing",
    );
  });

  it("renders customer actions without exposing internal review data", () => {
    expect(page).toContain("QuoteResponseForm");
    expect(page).toContain("本页不展示内部备注、审核意见或未发布版本");
    expect(page).not.toContain("quotationDraftPublicationResponse");
  });
});
