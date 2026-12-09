import { readFileSync } from "node:fs";
import path from "node:path";

import { Prisma } from "@prisma/client";
import { salesFollowUpSchema } from "@elevator/contracts";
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
  buildSalesQuoteResponseFollowUpPayload,
  canonicalFieldV2,
  executeSalesFollowUpCommand,
  executeSalesQuoteResponseListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  loadCustomerPublishedQuote,
} from "../src/modules/mvp/quote-draft-service";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-handle-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-02T00:00:00.000Z"),
  createNonce: () => "DEMO-handle-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const responseId = "DEMO-response";
const publicationId = "DEMO-publication";

function missingFollowUpCommandError() {
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          "ERROR: function sales_command.app_append_sales_quote_response_followup_v1(jsonb, bytea, text, text, text, text, public.\"SalesHandoffStatus\", character varying, text, text) does not exist\n" +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

describe("sales quote response follow-up", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("requires response and publication identifiers together", () => {
    expect(
      salesFollowUpSchema.safeParse({
        projectId,
        status: "IN_FOLLOW_UP",
        contactStatus: "已联系",
        note: "客户希望下周继续沟通",
        quoteResponseId: responseId,
      }).success,
    ).toBe(false);
    expect(
      salesFollowUpSchema.safeParse({
        projectId,
        status: "IN_FOLLOW_UP",
        contactStatus: "已联系",
        note: "客户希望下周继续沟通",
        quoteResponseId: responseId,
        quotePublicationId: publicationId,
      }).success,
    ).toBe(true);
  });

  it("binds the signed payload to the original response and publication", () => {
    expect(
      buildSalesQuoteResponseFollowUpPayload({
        projectId,
        handoffId,
        data: {
          projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "客户希望下周继续沟通",
          quoteResponseId: responseId,
          quotePublicationId: publicationId,
        },
      }),
    ).toBe(
      [
        canonicalFieldV2("SALES_QUOTE_RESPONSE_FOLLOW_UP"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(responseId),
        canonicalFieldV2(publicationId),
        canonicalFieldV2("IN_FOLLOW_UP"),
        canonicalFieldV2("已联系"),
        canonicalFieldV2("客户希望下周继续沟通"),
      ].join("|"),
    );
  });

  it("records a bound follow-up and returns the handled timestamp", async () => {
    const handledAt = new Date("2026-12-02T02:00:00.000Z");
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        noteId: "DEMO-note",
        statusAfter: "IN_FOLLOW_UP",
        handledAt,
        replayed: false,
      },
    ]);

    await expect(
      executeSalesFollowUpCommand({
        identity,
        projectId,
        handoffId,
        data: {
          projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "客户希望下周继续沟通",
          quoteResponseId: responseId,
          quotePublicationId: publicationId,
        },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      noteId: "DEMO-note",
      statusAfter: "IN_FOLLOW_UP",
      handledAt,
      replayed: false,
      quoteResponseId: responseId,
      quotePublicationId: publicationId,
    });
  });

  it("maps the missing bound follow-up command to a controlled 503", async () => {
    mocks.queryRaw.mockRejectedValue(missingFollowUpCommandError());

    await expect(
      executeSalesFollowUpCommand({
        identity,
        projectId,
        handoffId,
        data: {
          projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "客户希望下周继续沟通",
          quoteResponseId: responseId,
          quotePublicationId: publicationId,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE",
      status: 503,
    });
  });

  it("does not hide another missing database command", async () => {
    const unrelated = new Prisma.PrismaClientKnownRequestError(
      "Raw query failed. Code: `42883`.",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "ERROR: function sales_command.app_append_sales_followup_v2(jsonb, bytea, text, text, public.\"SalesHandoffStatus\", character varying, text) does not exist",
        },
      },
    );
    mocks.queryRaw.mockRejectedValue(unrelated);

    await expect(
      executeSalesFollowUpCommand({
        identity,
        projectId,
        handoffId,
        data: {
          projectId,
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "客户希望下周继续沟通",
          quoteResponseId: responseId,
          quotePublicationId: publicationId,
        },
        config,
      }),
    ).rejects.toBe(unrelated);
  });

  it("shows public handling state without internal follow-up content", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          projectId,
          publication: {
            publicationId,
            version: 1,
            scope: "DEMO_MOCK 当前报价",
            currency: "CNY",
            subtotalAmountMinor: 400_000_00,
            taxAmountMinor: 40_000_00,
            totalAmountMinor: 440_000_00,
            dataClassification: "DEMO_MOCK",
            validUntil: "2026-12-31T15:59:59.000Z",
            publishedAt: "2026-12-02T01:00:00.000Z",
            response: {
              id: responseId,
              publicationId,
              responseType: "CONTACT_REQUESTED",
              createdAt: "2026-12-02T01:30:00.000Z",
              handlingState: "HANDLED",
              handledAt: "2026-12-02T02:00:00.000Z",
            },
            lines: [],
          },
        },
      },
    ]);

    const quote = await loadCustomerPublishedQuote({
      identity,
      projectId,
      config,
    });

    expect(quote?.response).toMatchObject({
      responseType: "CONTACT_REQUESTED",
      handlingState: "HANDLED",
      handledAt: new Date("2026-12-02T02:00:00.000Z"),
    });
    expect(JSON.stringify(quote?.response)).not.toContain("客户希望下周继续沟通");
  });

  it("maps sales handling state and note binding", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          responses: [
            {
              responseId,
              projectId,
              projectName: "DEMO 项目",
              handoffId,
              publicationId,
              versionId: "DEMO-version",
              version: 1,
              responseType: "CONTACT_REQUESTED",
              createdAt: "2026-12-02T01:30:00.000Z",
              contextState: "CURRENT",
              handlingState: "HANDLED",
              handlingNoteId: "DEMO-note",
              handledAt: "2026-12-02T02:00:00.000Z",
            },
          ],
        },
      },
    ]);

    await expect(
      executeSalesQuoteResponseListCommand({ identity, config }),
    ).resolves.toMatchObject([
      {
        handlingState: "HANDLED",
        handlingNoteId: "DEMO-note",
        handledAt: new Date("2026-12-02T02:00:00.000Z"),
      },
    ]);
  });
});

describe("sales quote response follow-up candidate SQL", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/22-sales-quote-response-followup-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/23-sales-quote-response-followup-verification.sql",
    ),
    "utf8",
  );

  it("binds the note to response and publication with one handling row", () => {
    expect(sql).toContain('"quoteResponseId"=p_response_id');
    expect(sql).toContain('"quotePublicationId"=p_publication_id');
    expect(sql).toContain("v_handoff.\"assignedToId\" IS DISTINCT FROM v_actor");
    expect(sql).toContain("RESPONSE_CONTEXT_STALE");
    expect(verification).toContain(
      "sales_follow_up_note_quote_response_publication_key",
    );
  });

  it("marks responses outside the current ordered context as historical", () => {
    expect(sql).toContain(
      'resolution.requirement_id=r."requirementId"',
    );
    expect(sql).toContain(
      'resolution.selection_run_id=r."selectionRunId"',
    );
    expect(sql).toContain("THEN 'CURRENT'");
    expect(sql).toContain("ELSE 'HISTORICAL'");
  });

  it("checks exact identity before returning an existing closed-handoff receipt", () => {
    const consumed = sql.slice(
      sql.indexOf("IF v_claim.outcome IS DISTINCT FROM 'CONSUMED'"),
    );
    const assigned = consumed.indexOf(
      'v_handoff."assignedToId" IS DISTINCT FROM v_actor',
    );
    const responseBinding = consumed.indexOf(
      '"quoteResponseId"=p_response_id',
    );
    const existingPayload = consumed.indexOf(
      'v_existing."requestPayload" IS NOT DISTINCT FROM v_payload',
    );
    const closed = consumed.indexOf("IF v_handoff.status='CLOSED'");
    const currentContext = consumed.indexOf(
      "FROM sales_command.app_resolve_current_completed_selection_v2(p_project_id)",
    );
    expect(assigned).toBeGreaterThan(0);
    expect(responseBinding).toBeGreaterThan(assigned);
    expect(existingPayload).toBeGreaterThan(responseBinding);
    expect(closed).toBeGreaterThan(existingPayload);
    expect(currentContext).toBeGreaterThan(closed);
  });

  it("exposes only public handling state to customers", () => {
    expect(sql).toContain("'handlingState'");
    expect(sql).toContain("'handledAt'");
    expect(verification).toContain("customer handling state leaks internal follow-up fields");
  });
});
