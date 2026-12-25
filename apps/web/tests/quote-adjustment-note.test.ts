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
  buildQuoteResponsePayload,
  canonicalFieldV2,
  executeCreateQuoteResponseCommand,
  executeSalesQuoteResponseListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import { loadCustomerPublishedQuote } from "../src/modules/mvp/quote-draft-service";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-customer-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-note-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-22T00:00:00.000Z"),
  createNonce: () => "DEMO-note-nonce-0001",
};
const projectId = "DEMO-project";
const publicationId = "DEMO-publication";
const adjustmentNote = "请调整安装范围和夜间施工费用。";

function publishedPayload(response: Record<string, unknown> | null) {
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
      publishedAt: "2026-12-22T01:00:00.000Z",
      response,
      selectedConfiguration: null,
      revisionSourceVersion: null,
      lines: [],
    },
  };
}

describe("customer quote adjustment note", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("keeps the legacy canonical payload when no note is provided", () => {
    expect(
      buildQuoteResponsePayload({
        projectId,
        publicationId,
        responseType: "ADJUSTMENT_REQUESTED",
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_RESPONSE_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(publicationId),
        canonicalFieldV2("ADJUSTMENT_REQUESTED"),
      ].join("|"),
    );
  });

  it("binds an adjustment note into the canonical payload", () => {
    expect(
      buildQuoteResponsePayload({
        projectId,
        publicationId,
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: `  ${adjustmentNote}  `,
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_RESPONSE_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(publicationId),
        canonicalFieldV2("ADJUSTMENT_REQUESTED"),
        canonicalFieldV2(adjustmentNote),
      ].join("|"),
    );
  });

  it("returns the stored adjustment note and rejects reused request IDs", async () => {
    const createdAt = new Date("2026-12-22T02:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        responseId: "DEMO-response",
        publicationId,
        version: 2,
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote,
        createdAt,
        replayed: false,
      },
    ]);

    await expect(
      executeCreateQuoteResponseCommand({
        identity,
        data: {
          projectId,
          publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote,
        },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      responseId: "DEMO-response",
      publicationId,
      version: 2,
      responseType: "ADJUSTMENT_REQUESTED",
      adjustmentNote,
      createdAt,
      replayed: false,
    });
    const queryArguments = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(queryArguments).toContain(adjustmentNote);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "REQUEST_ID_REUSED",
        responseId: null,
        publicationId: null,
        version: null,
        responseType: null,
        adjustmentNote: null,
        createdAt: null,
        replayed: false,
      },
    ]);

    await expect(
      executeCreateQuoteResponseCommand({
        identity,
        data: {
          projectId,
          publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: "更换后的说明",
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SALES_COMMAND_REQUEST_CONFLICT",
      status: 409,
    });
  });

  it("maps a different adjustment note to the existing 409 response conflict", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "RESPONSE_ALREADY_RECORDED",
        responseId: "DEMO-response",
        publicationId,
        version: 2,
        responseType: "ADJUSTMENT_REQUESTED",
        adjustmentNote: null,
        createdAt: new Date("2026-12-22T02:00:00.000Z"),
        replayed: false,
      },
    ]);

    await expect(
      executeCreateQuoteResponseCommand({
        identity,
        data: {
          projectId,
          publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: "与原说明不同的内容",
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "QUOTE_RESPONSE_ALREADY_RECORDED",
      message: "当前报价已经记录过回应，请刷新查看已提交内容。",
      status: 409,
    });
  });

  it("returns only the customer's own note without internal handling content", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: publishedPayload({
          id: "DEMO-response",
          publicationId,
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote,
          handlingNote: "DEMO_MOCK 销售内部备注不应外露",
          createdAt: "2026-12-22T02:00:00.000Z",
          handlingState: "PENDING",
          handledAt: null,
        }),
      },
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
      adjustmentNote,
      createdAt: new Date("2026-12-22T02:00:00.000Z"),
      handlingState: "PENDING",
      handledAt: null,
    });
    expect(JSON.stringify(quote?.response)).not.toContain(
      "DEMO_MOCK 销售内部备注不应外露",
    );
  });

  it("keeps the customer note separate from sales handling data", async () => {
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
              adjustmentNote,
              createdAt: "2026-12-22T02:00:00.000Z",
              contextState: "CURRENT",
              handlingState: "HANDLED",
              handlingNoteId: "DEMO-sales-note",
              handlingNote: "DEMO_MOCK 销售内部备注不应外露",
              handledAt: "2026-12-22T03:00:00.000Z",
            },
          ],
        },
      },
    ]);

    const responses = await executeSalesQuoteResponseListCommand({
      identity,
      config,
    });
    expect(responses).toEqual([
      expect.objectContaining({
        adjustmentNote,
        handlingNoteId: "DEMO-sales-note",
      }),
    ]);
    expect(JSON.stringify(responses)).not.toContain(
      "DEMO_MOCK 销售内部备注不应外露",
    );
  });
});

describe("quote adjustment note database and UI boundaries", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const read = (relativePath: string) =>
    readFileSync(path.join(root, relativePath), "utf8").replace(
      /\r\n/g,
      "\n",
    );

  const migration = read(
    "prisma/migrations/20261222110000_quote_response_adjustment_note/migration.sql",
  );
  const candidate = read(
    "docs/operations/sales-handoff-persistent-binding-r1/45-customer-quote-adjustment-note-candidate.sql",
  );
  const verification = read(
    "docs/operations/sales-handoff-persistent-binding-r1/46-customer-quote-adjustment-note-verification.sql",
  );
  const startPreview = read(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const form = read(
    "apps/web/src/app/projects/[projectId]/quote-response-form.tsx",
  );
  const salesPage = read("apps/web/src/app/admin/sales/page.tsx");
  const salesQuotePage = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/page.tsx",
  );
  const todoPanel = read(
    "apps/web/src/app/admin/sales/sales-workbench-todos-panel.tsx",
  );
  const followUpForm = read(
    "apps/web/src/app/admin/sales/follow-up-form.tsx",
  );

  it("adds a nullable append-only note column with a narrow check", () => {
    expect(migration).toContain(
      'ADD COLUMN "adjustmentNote" varchar(300)',
    );
    expect(migration).toContain(
      "quotation_draft_publication_response_adjustment_note_check",
    );
    expect(migration).toContain("'ADJUSTMENT_REQUESTED'");
    expect(migration).toContain(
      'char_length("adjustmentNote") BETWEEN 1 AND 300',
    );
  });

  it("replaces only the quote response commands and keeps ACLs scoped to Web", () => {
    expect(candidate).toContain(
      "DROP FUNCTION IF EXISTS\n  sales_command.app_create_customer_quote_response_v1(",
    );
    expect(candidate).toContain("p_adjustment_note text");
    expect(candidate).toContain(
      "v_existing.\"adjustmentNote\"",
    );
    expect(candidate).toContain(
      "v_existing.\"adjustmentNote\"::text",
    );
    expect(candidate).toContain(
      'v_existing."adjustmentNote" IS NOT DISTINCT FROM p_adjustment_note',
    );
    expect(candidate).toContain(
      "jsonb_build_object('adjustmentNote',p_adjustment_note)",
    );
    expect(candidate).toContain(
      "GRANT EXECUTE ON FUNCTION",
    );
    expect(candidate).not.toContain(
      'GRANT EXECUTE ON FUNCTION\n  sales_command.app_create_customer_quote_response_v1(\n    jsonb, bytea, text, text, text, text, text\n  )\nTO "elevator_worker_runtime_v2"',
    );
    expect(verification).toContain(
      "quote response note command ACL leaked outside Web",
    );
    expect(verification).toContain(
      'v_existing."adjustmentNote" IS NOT DISTINCT FROM p_adjustment_note',
    );
    expect(verification).toContain(
      "customer quote read leaks sales internal note fields",
    );
  });

  it("wires the migration and SQL verification into the isolated preview", () => {
    expect(startPreview).toContain("expected_migration_count=43");
    expect(startPreview).toContain(
      "45-customer-quote-adjustment-note-candidate.sql",
    );
    expect(startPreview).toContain(
      "46-customer-quote-adjustment-note-verification.sql",
    );
    expect(startPreview).toContain(
      "tests/e2e-external/quote-adjustment-note-r1.spec.ts",
    );
  });

  it("renders the optional note only for adjustment and resets stale tabs", () => {
    expect(form).toContain(
      'selected === "ADJUSTMENT_REQUESTED"',
    );
    expect(form).toContain("maxLength={QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH}");
    expect(form).toContain("}, [publicationId]);");
    expect(form).toContain("data-quote-response-adjustment-note");
    expect(form).toContain("我提交的调整说明");
  });

  it("shows the customer note separately in sales queues and detail views", () => {
    expect(salesPage).toContain(
      "data-sales-quote-response-adjustment-note",
    );
    expect(salesQuotePage).toContain(
      "data-sales-response-adjustment-note",
    );
    expect(todoPanel).toContain("data-sales-todo-adjustment-note");
    expect(salesPage).not.toContain("handlingNote");
    expect(salesQuotePage).toContain("<FollowUpForm");
    expect(followUpForm).toContain('name="note"');
  });
});
