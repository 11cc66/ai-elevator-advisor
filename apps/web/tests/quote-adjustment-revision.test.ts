import { readFileSync } from "node:fs";
import path from "node:path";

import { quoteRevisionCreateSchema } from "@elevator/contracts";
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
  buildQuoteRevisionCreatePayload,
  canonicalFieldV2,
  executeQuoteDraftReadCommand,
  executeQuoteRevisionCreateCommand,
  mapQuoteRevisionCreateRow,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-revision-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-18T00:00:00.000Z"),
  createNonce: () => "DEMO-revision-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const quoteResponseId = "DEMO-response-adjustment";
const quotePublicationId = "DEMO-publication-v1";

function missingRevisionCommandError() {
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          "ERROR: function sales_command.app_sales_create_quote_revision_v1(jsonb, bytea, text, text, text, text, text) does not exist\n" +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

describe("quote adjustment revision command", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("requires exact project, handoff, response and publication identifiers", () => {
    expect(
      quoteRevisionCreateSchema.parse({
        projectId,
        handoffId,
        quoteResponseId,
        quotePublicationId,
      }),
    ).toEqual({
      projectId,
      handoffId,
      quoteResponseId,
      quotePublicationId,
    });
    expect(
      quoteRevisionCreateSchema.safeParse({
        projectId,
        handoffId,
        quoteResponseId,
        quotePublicationId,
        responseType: "ADJUSTMENT_REQUESTED",
      }).success,
    ).toBe(false);
  });

  it("binds the signed payload to the source response and publication", () => {
    expect(
      buildQuoteRevisionCreatePayload({
        projectId,
        handoffId,
        quoteResponseId,
        quotePublicationId,
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_REVISION_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(quoteResponseId),
        canonicalFieldV2(quotePublicationId),
      ].join("|"),
    );
  });

  it("maps an idempotent revision receipt without manufacturing a second draft", () => {
    expect(
      mapQuoteRevisionCreateRow({
        outcome: "OK",
        revisionId: "DEMO-revision",
        draftId: "DEMO-draft",
        versionId: "DEMO-version-2",
        version: 2,
        status: "DRAFT",
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      revisionId: "DEMO-revision",
      draftId: "DEMO-draft",
      versionId: "DEMO-version-2",
      version: 2,
      status: "DRAFT",
      replayed: true,
    });
  });

  it("rejects non-OK and malformed revision receipts", () => {
    try {
      mapQuoteRevisionCreateRow({
        outcome: "RESPONSE_TYPE_INVALID",
        revisionId: null,
        draftId: null,
        versionId: null,
        version: null,
        status: null,
        replayed: false,
      });
      throw new Error("Expected RESPONSE_TYPE_INVALID to be rejected.");
    } catch (error) {
      expect(error).toMatchObject({
        code: "QUOTE_REVISION_NOT_ADJUSTMENT",
        status: 409,
      });
    }
    try {
      mapQuoteRevisionCreateRow({
        outcome: "OK",
        revisionId: "DEMO-revision",
        draftId: "DEMO-draft",
        versionId: "DEMO-version-2",
        version: 2,
        status: "NOT_A_STATUS",
        replayed: false,
      });
      throw new Error("Expected invalid status to be rejected.");
    } catch (error) {
      expect(error).toMatchObject({
        code: "QUOTE_COMMAND_RECEIPT_INVALID",
        status: 503,
      });
    }
  });

  it("executes the revision command and maps a replayed response", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        revisionId: "DEMO-revision",
        draftId: "DEMO-draft",
        versionId: "DEMO-version-2",
        version: 2,
        status: "DRAFT",
        replayed: true,
      },
    ]);

    await expect(
      executeQuoteRevisionCreateCommand({
        identity,
        data: {
          projectId,
          handoffId,
          quoteResponseId,
          quotePublicationId,
        },
        config,
      }),
    ).resolves.toMatchObject({
      outcome: "OK",
      revisionId: "DEMO-revision",
      version: 2,
      status: "DRAFT",
      replayed: true,
    });
  });

  it("maps a missing revision command to a controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(missingRevisionCommandError());

    await expect(
      executeQuoteRevisionCreateCommand({
        identity,
        data: {
          projectId,
          handoffId,
          quoteResponseId,
          quotePublicationId,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "QUOTE_REVISION_COMMAND_UNAVAILABLE",
      status: 503,
    });
  });

  it("parses traceable revision metadata and keeps legacy draft views compatible", async () => {
    const payload = {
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
        id: "DEMO-version-2",
        version: 2,
        status: "DRAFT",
        scope: "DEMO_MOCK 修订范围",
        currency: "CNY",
        subtotalAmountMinor: 400_000_00,
        taxAmountMinor: 10_000_00,
        totalAmountMinor: 410_000_00,
        createdAt: "2026-12-18T01:00:00.000Z",
        submittedAt: null,
        publication: null,
        revision: {
          id: "DEMO-revision",
          sourcePublicationId: quotePublicationId,
          sourceVersionId: "DEMO-version-1",
          sourceResponseId: quoteResponseId,
        },
        review: null,
        lines: [],
      },
      versions: [
        {
          id: "DEMO-version-2",
          version: 2,
          status: "DRAFT",
          totalAmountMinor: 410_000_00,
          createdAt: "2026-12-18T01:00:00.000Z",
          submittedAt: null,
          publication: null,
          revision: {
            id: "DEMO-revision",
            sourcePublicationId: quotePublicationId,
            sourceVersionId: "DEMO-version-1",
            sourceResponseId: quoteResponseId,
          },
          review: null,
        },
        {
          id: "DEMO-version-1",
          version: 1,
          status: "INTERNAL_REVIEW_APPROVED",
          totalAmountMinor: 420_000_00,
          createdAt: "2026-12-17T01:00:00.000Z",
          submittedAt: "2026-12-17T02:00:00.000Z",
          publication: {
            id: quotePublicationId,
            publishedAt: "2026-12-17T03:00:00.000Z",
            validUntil: "2026-12-31T15:59:59.000Z",
          },
          review: null,
        },
      ],
    };
    mocks.queryRaw.mockResolvedValue([{ outcome: "OK", payload }]);

    const draft = await executeQuoteDraftReadCommand({
      identity,
      projectId,
      handoffId,
      config,
    });

    expect(draft?.currentVersion?.revision).toEqual({
      id: "DEMO-revision",
      sourcePublicationId: quotePublicationId,
      sourceVersionId: "DEMO-version-1",
      sourceResponseId: quoteResponseId,
    });
    expect(draft?.versions[0]?.revision?.sourceResponseId).toBe(
      quoteResponseId,
    );
    expect(draft?.versions[1]?.publication?.id).toBe(quotePublicationId);
    expect(draft?.versions[1]?.revision).toBeNull();
  });
});

describe("quote adjustment revision database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const migration = readFileSync(
    path.join(
      root,
      "prisma/migrations/20261218110000_quote_adjustment_revision/migration.sql",
    ),
    "utf8",
  );
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/39-sales-quote-adjustment-revision-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/40-sales-quote-adjustment-revision-verification.sql",
    ),
    "utf8",
  );
  const route = readFileSync(
    path.join(
      root,
      "apps/web/src/app/api/admin/sales/[handoffId]/quote/revisions/route.ts",
    ),
    "utf8",
  );
  const page = readFileSync(
    path.join(
      root,
      "apps/web/src/app/admin/sales/[handoffId]/quote/page.tsx",
    ),
    "utf8",
  );

  it("persists one traceable revision per customer response and publication", () => {
    expect(migration).toContain(
      'CREATE TABLE public."quotation_draft_revision"',
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "quotation_draft_revision_source_response_key"',
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "quotation_draft_revision_source_publication_key"',
    );
    expect(migration).toContain(
      'ADD COLUMN "revisionId" text',
    );
    expect(migration).toContain(
      'quotation_draft_version_inherit_revision',
    );
    expect(migration).toContain(
      'NEW."revisionId" IS DISTINCT FROM OLD."revisionId"',
    );
    expect(verification).toContain(
      "quotation_draft_revision_source_response_key",
    );
    expect(verification).toContain(
      "runtime role has direct quote revision table privilege",
    );
  });

  it("binds creation to the assigned salesperson, source response and current publication", () => {
    expect(sql).toContain(
      "app_sales_create_quote_revision_v1",
    );
    expect(sql).toContain(
      'v_handoff."assignedToId" IS DISTINCT FROM v_actor',
    );
    expect(sql).toContain(
      "v_response.\"responseType\"",
    );
    expect(sql).toContain("RESPONSE_TYPE_INVALID");
    expect(sql).toContain("QUOTE_REVISION_EXISTS");
    expect(sql).toContain(
      'ORDER BY latest_pub."publishedAt" DESC, latest_pub."id" DESC',
    );
    expect(sql).toContain(
      'INSERT INTO public."quotation_draft_revision"',
    );
    expect(sql).toContain(
      'v_latest."id" IS DISTINCT FROM v_source_version."id"',
    );
  });

  it("keeps customers on the latest published version and rejects stale responses", () => {
    expect(sql).toContain(
      'ORDER BY pub."publishedAt" DESC, pub."id" DESC',
    );
    expect(sql).toContain(
      "v_latest_publication_id IS DISTINCT FROM p_publication_id",
    );
    expect(sql).toContain(
      'SELECT latest_pub."id"',
    );
    expect(sql).toContain(
      'pub."id"=(',
    );
    expect(sql).toContain(
      'v_latest_publication_id IS DISTINCT FROM v_publication."id"',
    );
  });

  it("keeps runtime roles away from direct revision table access", () => {
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public."quotation_draft_revision"',
    );
    expect(sql).toContain(
      'GRANT SELECT, INSERT ON public."quotation_draft_revision"',
    );
    expect(sql).toContain(
      'RAISE EXCEPTION \'quote revision table privilege leaked to a runtime role\'',
    );
    expect(route).toContain("PERMISSIONS.SALES_MANAGE");
    expect(route).toContain("createSalesQuoteRevision");
    expect(page).toContain("QuoteRevisionCreateForm");
    expect(page).toContain("quoteResponseId");
    expect(page).toContain("selectedResponseMatchesCurrentPublication");
  });

  it("keeps the revision table append-only without requiring UPDATE for row locks", () => {
    expect(sql).not.toMatch(
      /FROM public\."quotation_draft_revision"[\s\S]{0,600}FOR UPDATE/,
    );
    expect(sql).not.toMatch(
      /GRANT[^;]*UPDATE[^;]*"quotation_draft_revision"/,
    );
  });
});
