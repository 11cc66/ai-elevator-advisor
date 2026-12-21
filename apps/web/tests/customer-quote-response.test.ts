import { readFileSync } from "node:fs";
import path from "node:path";

import {
  quoteResponseSchema,
} from "@elevator/contracts";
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
  buildQuoteResponsePayload,
  canonicalFieldV2,
  executeCreateQuoteResponseCommand,
  executeSalesQuoteResponseListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  loadCustomerPublishedQuote,
  loadSalesQuoteResponseState,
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

function missingResponseCommandError(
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

function publishedPayload(responseType = "CONTACT_REQUESTED") {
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
        responseType,
        createdAt: "2026-12-01T02:00:00.000Z",
        handlingState: "PENDING",
        handledAt: null,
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

  it.each(["INTERESTED", "CONTACT_REQUESTED", "ADJUSTMENT_REQUESTED"] as const)(
    "accepts %s and rejects a quote acceptance",
    (responseType) => {
      expect(
        quoteResponseSchema.parse({
          projectId,
          publicationId,
          responseType,
        }),
      ).toMatchObject({ responseType });
      expect(
        quoteResponseSchema.safeParse({
          projectId,
          publicationId,
          responseType: "ACCEPTED",
        }).success,
      ).toBe(false);
    },
  );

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
        responseType: "ADJUSTMENT_REQUESTED",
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
          responseType: "ADJUSTMENT_REQUESTED",
        },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      responseId: "DEMO-response",
      publicationId,
      version: 2,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: null,
      createdAt,
      replayed: true,
    });
  });

  it("shows the recorded response on the current customer publication", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: publishedPayload("ADJUSTMENT_REQUESTED") },
    ]);

    const quote = await loadCustomerPublishedQuote({
      identity,
      projectId,
      config,
    });

    expect(quote?.response).toEqual({
      id: "DEMO-response",
      publicationId,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote: null,
      createdAt: new Date("2026-12-01T02:00:00.000Z"),
      handlingState: "PENDING",
      handledAt: null,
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
              responseType: "ADJUSTMENT_REQUESTED",
              createdAt: "2026-12-01T02:00:00.000Z",
              contextState: "CURRENT",
              handlingState: "PENDING",
              handlingNoteId: null,
              handledAt: null,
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
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: null,
        createdAt: new Date("2026-12-01T02:00:00.000Z"),
        contextState: "CURRENT",
        handlingState: "PENDING",
        handlingNoteId: null,
        handledAt: null,
      },
    ]);
  });

  it("limits a missing response list command to the sales response state", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingResponseCommandError(
        "app_list_sales_quote_responses_v1",
      ),
    );

    await expect(
      loadSalesQuoteResponseState({ identity, config }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      responses: [],
    });
  });

  it("maps a missing customer response command to a controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(
      missingResponseCommandError(
        "app_create_customer_quote_response_v1",
      ),
    );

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
    ).rejects.toMatchObject({
      code: "QUOTE_RESPONSE_COMMAND_UNAVAILABLE",
      status: 503,
    });
  });

  it("does not hide another missing sales command", async () => {
    const unrelated = missingResponseCommandError(
      "app_get_customer_quote_publication_v1",
    );
    mocks.queryRaw.mockRejectedValue(unrelated);

    await expect(
      loadSalesQuoteResponseState({ identity, config }),
    ).rejects.toBe(unrelated);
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
  const salesPage = readFileSync(
    path.join(root, "apps/web/src/app/admin/sales/page.tsx"),
    "utf8",
  );
  const forwardFix = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/36-sales-quote-response-context-identity-fix.sql",
    ),
    "utf8",
  );
  const contextVerification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/37-sales-quote-response-context-identity-verification.sql",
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

  it("compares each response with the exact current requirement and selection", () => {
    for (const definition of [sql, forwardFix]) {
      expect(definition).toContain(
        'resolution.requirement_id=r."requirementId"',
      );
      expect(definition).toContain(
        'resolution.selection_run_id=r."selectionRunId"',
      );
      expect(definition).toContain("THEN 'CURRENT'");
      expect(definition).toContain("ELSE 'HISTORICAL'");
    }
  });

  it("fails the forward fix and verification when the exact function is missing", () => {
    const exactSignature =
      "'sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text)'";
    expect(forwardFix).toContain("to_regprocedure(");
    expect(forwardFix).toContain(exactSignature);
    expect(
      forwardFix.indexOf("to_regprocedure("),
    ).toBeLessThan(
      forwardFix.indexOf(
        "CREATE OR REPLACE FUNCTION sales_command.app_list_sales_quote_responses_v1",
      ),
    );
    expect(forwardFix).toContain("is not installed");
    expect(contextVerification).toContain(
      "v_function := to_regprocedure(",
    );
    expect(contextVerification).toContain(
      "v_function IS NULL",
    );
    expect(contextVerification).toContain(
      "pg_get_functiondef(v_function) INTO STRICT v_definition",
    );
    expect(contextVerification).toContain(
      "definition is unavailable",
    );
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

  it("isolates a missing response command in the sales workbench", () => {
    expect(salesPage).toContain("loadSalesQuoteResponseState");
    expect(salesPage).toContain("回应暂不可用");
    expect(salesPage).toContain("原有销售交接、跟进记录和报价工作台仍可使用");
    expect(salesPage).not.toContain("prisma.quotationDraftPublicationResponse");
  });
});
