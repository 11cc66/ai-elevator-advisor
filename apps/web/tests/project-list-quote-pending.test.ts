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

import type { Actor } from "../src/modules/access/actor";
import {
  PERMISSIONS,
  type PermissionCode,
} from "../src/modules/access/permissions";
import {
  buildCustomerQuotePendingListPayload,
  executeCustomerQuotePendingListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  isQuotePendingBadgeVisible,
  loadCustomerQuotePendingListState,
  readOptionalQuotePendingSigningConfig,
} from "../src/modules/projects/quote-pending";
import { AppError } from "../src/server/http/errors";
import { resolveCustomerJourney } from "../src/modules/workbench/customer-journey";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-customer-user",
  authSessionId: "DEMO-auth-session",
  requestId: "DEMO-request-0000001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-pending-key",
  secret: new Uint8Array(32).fill(9),
  now: () => new Date("2026-12-19T00:00:00.000Z"),
  createNonce: () => "DEMO-nonce-0000000001",
};

function missingPendingListCommandError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          "ERROR: function sales_command.app_list_customer_quote_pending_v1(jsonb, bytea, text) does not exist\n" +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

function actorWithProjectPermissions(
  projectPermissions: Record<string, readonly string[]>,
): Actor {
  return {
    userId: identity.actorUserId,
    globalPermissions: new Set(),
    projectPermissions: new Map(
      Object.entries(projectPermissions).map(([projectId, permissions]) => [
        projectId,
        new Set(permissions as PermissionCode[]),
      ]),
    ),
  };
}

describe("customer quote pending list command", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("uses one independent global Claim and returns sorted project ids", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          projectIds: ["project-z", "project-a", "project-a"],
        },
      },
    ]);

    const projectIds = await executeCustomerQuotePendingListCommand({
      identity,
      config,
    });

    expect(projectIds).toEqual(["project-a", "project-z"]);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    const call = mocks.queryRaw.mock.calls[0]!;
    const claim = JSON.parse(String(call[1])) as {
      operation?: string;
      projectId?: string | null;
      objectId?: string;
    };
    expect(claim).toMatchObject({
      operation: "CUSTOMER_QUOTE_PENDING_LIST",
      projectId: null,
      objectId: "CUSTOMER_QUOTE_PENDING_LIST",
    });
    expect(call[3]).toBe(buildCustomerQuotePendingListPayload());
    expect(buildCustomerQuotePendingListPayload()).toBe(
      "27:CUSTOMER_QUOTE_PENDING_LIST|-|27:CUSTOMER_QUOTE_PENDING_LIST",
    );
  });

  it("maps a missing batch command to a controlled unavailable error", async () => {
    mocks.queryRaw.mockRejectedValue(missingPendingListCommandError());

    await expect(
      executeCustomerQuotePendingListCommand({ identity, config }),
    ).rejects.toMatchObject({
      code: "CUSTOMER_QUOTE_PENDING_LIST_COMMAND_UNAVAILABLE",
      status: 503,
    } satisfies Partial<AppError>);
  });

  it("rejects replay and malformed project-id payloads", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "READ_REPLAY_REQUIRES_NEW_CLAIM", payload: null },
    ]);
    await expect(
      executeCustomerQuotePendingListCommand({ identity, config }),
    ).rejects.toMatchObject({
      code: "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: { projectIds: ["../not-a-project"] } },
    ]);
    await expect(
      executeCustomerQuotePendingListCommand({ identity, config }),
    ).rejects.toMatchObject({
      code: "CUSTOMER_QUOTE_PENDING_LIST_RECEIPT_INVALID",
      status: 503,
    });
  });

  it("degrades to unavailable when config or batch read is unavailable", async () => {
    await expect(
      loadCustomerQuotePendingListState({ identity, config: null }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      projectIds: [],
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();

    mocks.queryRaw.mockRejectedValue(missingPendingListCommandError());
    await expect(
      loadCustomerQuotePendingListState({ identity, config }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      projectIds: [],
    });

    mocks.queryRaw.mockRejectedValue(new Error("DEMO_MOCK batch outage"));
    await expect(
      loadCustomerQuotePendingListState({ identity, config }),
    ).resolves.toEqual({
      state: "UNAVAILABLE",
      projectIds: [],
    });

    expect(
      readOptionalQuotePendingSigningConfig({
        NODE_ENV: "test",
        SALES_HANDOFF_COMMAND_MODE: "invalid",
      }),
    ).toBeNull();
    expect(
      readOptionalQuotePendingSigningConfig({
        NODE_ENV: "test",
        SALES_HANDOFF_COMMAND_MODE: "disabled",
      }),
    ).toBeNull();
  });

  it("returns the batch result when available", async () => {
    mocks.queryRaw.mockResolvedValue([
      { outcome: "OK", payload: { projectIds: ["project-pending"] } },
    ]);

    await expect(
      loadCustomerQuotePendingListState({ identity, config }),
    ).resolves.toEqual({
      state: "AVAILABLE",
      projectIds: ["project-pending"],
    });
  });
});

describe("project list quote pending badge", () => {
  it("shows only for non-archived pending projects with quote.respond", () => {
    const pendingIds = new Set(["project-pending"]);
    const responder = actorWithProjectPermissions({
      "project-pending": [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.QUOTE_RESPOND,
      ],
    });
    const readOnly = actorWithProjectPermissions({
      "project-pending": [PERMISSIONS.PROJECT_READ],
    });

    expect(
      isQuotePendingBadgeVisible({
        actor: responder,
        project: { id: "project-pending", status: "ACTIVE" },
        pendingProjectIds: pendingIds,
      }),
    ).toBe(true);
    expect(
      isQuotePendingBadgeVisible({
        actor: readOnly,
        project: { id: "project-pending", status: "ACTIVE" },
        pendingProjectIds: pendingIds,
      }),
    ).toBe(false);
    expect(
      isQuotePendingBadgeVisible({
        actor: responder,
        project: { id: "project-pending", status: "ARCHIVED" },
        pendingProjectIds: pendingIds,
      }),
    ).toBe(false);
    expect(
      isQuotePendingBadgeVisible({
        actor: responder,
        project: { id: "project-other", status: "ACTIVE" },
        pendingProjectIds: pendingIds,
      }),
    ).toBe(false);
  });
});

describe("customer quote pending list SQL and page wiring", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const readSource = (relativePath: string): string =>
    readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n/g, "\n");
  const candidate = readSource(
    "docs/operations/sales-handoff-persistent-binding-r1/41-customer-quote-pending-list-candidate.sql",
  );
  const verification = readSource(
    "docs/operations/sales-handoff-persistent-binding-r1/42-customer-quote-pending-list-verification.sql",
  );
  const previewScript = readSource(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const page = readSource("apps/web/src/app/projects/page.tsx");

  it("registers the independent global Claim scope without widening table access", () => {
    expect(candidate).toContain("CUSTOMER_QUOTE_PENDING_LIST");
    expect(candidate).toContain(
      "CREATE OR REPLACE FUNCTION sales_command.app_list_customer_quote_pending_v1",
    );
    expect(candidate).toContain("sales_security.consume_sales_actor_claim_v3(");
    expect(candidate).toContain("'CUSTOMER_QUOTE_PENDING_LIST',\n    NULL,");
    expect(candidate).toContain('REVOKE ALL ON FUNCTION');
    expect(candidate).toContain('TO "elevator_web_runtime_v2";');
    expect(candidate).not.toMatch(
      /GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)[^;]*quotation_draft/i,
    );
    expect(verification).toContain("a.grantee = 0");
    expect(verification).toContain("PUBLIC can execute");
    expect(verification).toContain("quote table privileges leaked");
  });

  it("selects the latest publication before applying all eligibility checks", () => {
    const lateralIndex = candidate.indexOf(
      'ORDER BY pub."publishedAt" DESC, pub."id" DESC',
    );
    const approvalIndex = candidate.indexOf(
      'qv."status" = \'INTERNAL_REVIEW_APPROVED\'',
    );
    const validUntilIndex = candidate.indexOf(
      "latest_pub.valid_until > clock_timestamp()",
    );
    expect(lateralIndex).toBeGreaterThan(-1);
    expect(approvalIndex).toBeGreaterThan(lateralIndex);
    expect(validUntilIndex).toBeGreaterThan(lateralIndex);
    expect(candidate).toContain('p."status" <> \'ARCHIVED\'');
    expect(candidate).toContain('h."status" <> \'CLOSED\'');
    expect(candidate).toContain("'project.read'");
    expect(candidate).toContain("'quote.respond'");
    expect(candidate).toContain('resp."customerUserId" = v_actor');
    expect(candidate).toContain("jsonb_build_object('projectIds'");
    expect(candidate).not.toContain("quotation_draft_line");
    expect(candidate).not.toContain("totalAmountMinor");
    expect(candidate).not.toContain("sales_follow_up_note");
  });

  it("applies SQL 41/42 in isolated preview order and wires one SSR batch read", () => {
    expect(previewScript.indexOf("40-sales-quote-adjustment-revision-verification.sql"))
      .toBeLessThan(previewScript.indexOf("41-customer-quote-pending-list-candidate.sql"));
    expect(previewScript.indexOf("41-customer-quote-pending-list-candidate.sql"))
      .toBeLessThan(previewScript.indexOf("42-customer-quote-pending-list-verification.sql"));
    expect(page.match(/await loadCustomerQuotePendingListState\(/g)).toHaveLength(1);
    expect(page.indexOf("await loadCustomerQuotePendingListState(")).toBeLessThan(
      page.indexOf("projects.map("),
    );
    expect(page).not.toContain("loadCustomerQuotePublicationState");
    expect(page).toContain("buildProjectQuotePendingHref");
    expect(page).toContain("data-quote-pending-link");
    expect(page).toContain("报价待回应");
  });
});

describe("customer quote pending confirmation exclusion (SQL 71/72)", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const readSource = (relativePath: string): string =>
    readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n/g, "\n");
  const candidate = readSource(
    "docs/operations/sales-handoff-persistent-binding-r1/71-customer-quote-pending-confirmation-candidate.sql",
  );
  const verification = readSource(
    "docs/operations/sales-handoff-persistent-binding-r1/72-customer-quote-pending-confirmation-verification.sql",
  );
  const previewScript = readSource(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const quoteDraftForm = readSource(
    "apps/web/src/app/admin/sales/[handoffId]/quote/quote-draft-form.tsx",
  );
  const quotePage = readSource(
    "apps/web/src/app/admin/sales/[handoffId]/quote/page.tsx",
  );

  it("keeps the controlled signature and ACL while excluding confirmed publications", () => {
    expect(candidate).toContain(
      "CREATE OR REPLACE FUNCTION sales_command.app_list_customer_quote_pending_v1",
    );
    expect(candidate).toContain("quotation_draft_publication_response");
    expect(candidate).toContain("quotation_draft_publication_confirmation");
    expect(candidate).toContain('conf."publicationId" = latest_pub.publication_id');
    expect(candidate).toContain('conf."customerUserId" = v_actor');
    expect(candidate).toContain('resp."customerUserId" = v_actor');
    expect(candidate).toContain("REVOKE ALL ON FUNCTION");
    expect(candidate).toContain('TO "elevator_web_runtime_v2";');
    expect(candidate).not.toMatch(
      /GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)[^;]*quotation_draft/i,
    );
    expect(candidate).not.toContain("quotation_draft_line");
    expect(candidate).not.toContain("totalAmountMinor");
    expect(verification).toContain("quotation_draft_publication_confirmation");
    expect(verification).toContain("PUBLIC can execute");
    expect(verification).toContain("quote table privileges leaked");
    expect(verification).toContain(
      "CUSTOMER_QUOTE_PENDING_CONFIRMATION_VERIFICATION_PASS",
    );
  });

  it("applies SQL 71/72 after 69/70 in the isolated preview order", () => {
    expect(previewScript.indexOf("70-customer-quote-bound-budget-verification.sql"))
      .toBeLessThan(previewScript.indexOf("71-customer-quote-pending-confirmation-candidate.sql"));
    expect(previewScript.indexOf("71-customer-quote-pending-confirmation-candidate.sql"))
      .toBeLessThan(previewScript.indexOf("72-customer-quote-pending-confirmation-verification.sql"));
  });

  it("only asks the customer to confirm an appointment that was actually proposed", () => {
    const input: Parameters<typeof resolveCustomerJourney>[0] = {
      projectId: "demo", archived: false, hasCurrentHandoff: true, canArrangeAppointment: true,
      survey: null, postSurveySelection: false, quote: null, canConfirmQuote: false,
      currentContract: false, fulfillment: null,
      fallback: { id: "customer-confirm-appointment", label: "确认勘察预约", description: "",
        target: "project", actionLabel: "查看并回应预约", href: "#survey-appointment" },
    };
    expect(resolveCustomerJourney(input)).toMatchObject({
      owner: "销售", action: { label: "安排勘察预约", href: null },
    });
    expect(resolveCustomerJourney({ ...input, appointmentStatus: "PROPOSED" })).toMatchObject({
      owner: "客户", action: { id: "customer-confirm-appointment", href: "#survey-appointment" },
    });
    expect(resolveCustomerJourney({ ...input, appointmentStatus: "CONFIRMED" })).toMatchObject({
      owner: "销售", action: { id: "customer-survey-dispatch" },
    });
  });

  it("labels a locked approved draft as customer-visible only when published", () => {
    expect(quoteDraftForm).toContain("publishedVersionId?: string | null;");
    expect(quoteDraftForm).toContain("latest.id === publishedVersionId");
    expect(quoteDraftForm).toContain("该版本已发布，客户可见。");
    expect(quoteDraftForm).toContain("客户仍不可见。");
    expect(quotePage).toContain(
      "publishedVersionId={current && currentPublication ? current.id : null}",
    );
  });
});
