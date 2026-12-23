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
  buildQuoteDraftSavePayload,
  canonicalFieldV2,
  canonicalJsonV3,
  executeCustomerQuotePublicationReadCommand,
  executeQuoteDraftReadCommand,
  executeQuoteDraftSaveCommand,
  executeQuoteReviewListCommand,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales-user",
  authSessionId: "DEMO-sales-session",
  requestId: "DEMO-public-note-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-quote-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-22T00:00:00.000Z"),
  createNonce: () => "DEMO-public-note-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const note = "本版报价包含设备、安装与井道配合；不含电力增容。";

const normalizedLines = [
  {
    category: "EQUIPMENT" as const,
    description: "DEMO_MOCK 设备",
    amountMinor: 41_000_000,
    sortOrder: 1 as const,
  },
  {
    category: "INSTALLATION" as const,
    description: "DEMO_MOCK 安装",
    amountMinor: 6_000_000,
    sortOrder: 2 as const,
  },
  {
    category: "CIVIL_SHAFT" as const,
    description: "DEMO_MOCK 井道",
    amountMinor: 3_000_000,
    sortOrder: 3 as const,
  },
  {
    category: "TAX" as const,
    description: "DEMO_MOCK 税费",
    amountMinor: 1_000_000,
    sortOrder: 4 as const,
  },
];

const saveInput = {
  projectId,
  handoffId,
  scope: "DEMO_MOCK 报价范围",
  lines: [
    {
      category: "EQUIPMENT" as const,
      description: "DEMO_MOCK 设备",
      amountYuan: "410000.00",
    },
    {
      category: "INSTALLATION" as const,
      description: "DEMO_MOCK 安装",
      amountYuan: "60000.00",
    },
    {
      category: "CIVIL_SHAFT" as const,
      description: "DEMO_MOCK 井道",
      amountYuan: "30000.00",
    },
    {
      category: "TAX" as const,
      description: "DEMO_MOCK 税费",
      amountYuan: "10000.00",
    },
  ],
  selectedProductId: null,
};

describe("customer-facing quote note payloads", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("keeps the legacy canonical payload when no public note is provided", () => {
    expect(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_DRAFT_SAVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(saveInput.scope),
        canonicalJsonV3(normalizedLines),
      ].join("|"),
    );
  });

  it("keeps the legacy config-only canonical encoding when no public note is provided", () => {
    expect(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
        selectedProductId: "product-a",
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_DRAFT_SAVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(saveInput.scope),
        canonicalJsonV3(normalizedLines),
        canonicalFieldV2("product-a"),
      ].join("|"),
    );
  });

  it("tags optional fields when a public note is present", () => {
    const base = [
      canonicalFieldV2("QUOTE_DRAFT_SAVE"),
      canonicalFieldV2(projectId),
      canonicalFieldV2(handoffId),
      canonicalFieldV2(saveInput.scope),
      canonicalJsonV3(normalizedLines),
    ];
    expect(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
        customerFacingNote: `  ${note}  `,
      }),
    ).toBe(
      [
        ...base,
        canonicalFieldV2("customerFacingNote"),
        canonicalFieldV2(note),
      ].join("|"),
    );
    expect(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
        selectedProductId: "product-a",
        customerFacingNote: note,
      }),
    ).toBe(
      [
        ...base,
        canonicalFieldV2("selectedProductId"),
        canonicalFieldV2("product-a"),
        canonicalFieldV2("customerFacingNote"),
        canonicalFieldV2(note),
      ].join("|"),
    );
  });

  it("distinguishes identical text used as selected configuration and public note", () => {
    const sharedText = "SAME-OPTIONAL-TEXT";
    const configOnly = buildQuoteDraftSavePayload({
      projectId,
      handoffId,
      scope: saveInput.scope,
      lines: normalizedLines,
      selectedProductId: sharedText,
    });
    const noteOnly = buildQuoteDraftSavePayload({
      projectId,
      handoffId,
      scope: saveInput.scope,
      lines: normalizedLines,
      customerFacingNote: sharedText,
    });
    expect(configOnly).not.toBe(noteOnly);
    expect(configOnly).toBe(
      [
        canonicalFieldV2("QUOTE_DRAFT_SAVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(saveInput.scope),
        canonicalJsonV3(normalizedLines),
        canonicalFieldV2(sharedText),
      ].join("|"),
    );
    expect(noteOnly).toBe(
      [
        canonicalFieldV2("QUOTE_DRAFT_SAVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(saveInput.scope),
        canonicalJsonV3(normalizedLines),
        canonicalFieldV2("customerFacingNote"),
        canonicalFieldV2(sharedText),
      ].join("|"),
    );
  });

  it("passes the normalized note to the save command and keeps omitted notes null", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        draftId: "DEMO-draft",
        versionId: "DEMO-version",
        version: 3,
        status: "DRAFT",
        replayed: false,
      },
    ]);

    await executeQuoteDraftSaveCommand({
      identity,
      projectId,
      handoffId,
      data: { ...saveInput, customerFacingNote: ` ${note} ` },
      config,
    });
    const withNoteArgs = mocks.queryRaw.mock.calls[0] as unknown[];
    expect(withNoteArgs.at(-1)).toBe(note);
    expect(withNoteArgs.at(-2)).toBe(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
        customerFacingNote: note,
      }),
    );

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        draftId: "DEMO-draft",
        versionId: "DEMO-version-3",
        version: 3,
        status: "DRAFT",
        replayed: true,
      },
    ]);
    await executeQuoteDraftSaveCommand({
      identity,
      projectId,
      handoffId,
      data: saveInput,
      config,
    });
    const withoutNoteArgs = mocks.queryRaw.mock.calls[1] as unknown[];
    expect(withoutNoteArgs.at(-1)).toBeNull();
    expect(withoutNoteArgs.at(-2)).toBe(
      buildQuoteDraftSavePayload({
        projectId,
        handoffId,
        scope: saveInput.scope,
        lines: normalizedLines,
      }),
    );
  });

  it("keeps selected configuration and public note independent in canonical and command arguments", async () => {
    const selectedProductId = "product-config-a";
    const cases = [
      { label: "neither", productId: null, publicNote: null },
      {
        label: "configuration only",
        productId: selectedProductId,
        publicNote: null,
      },
      {
        label: "public note only",
        productId: null,
        publicNote: note,
      },
      {
        label: "both",
        productId: selectedProductId,
        publicNote: note,
      },
    ] as const;

    for (const item of cases) {
      const fields = [
        canonicalFieldV2("QUOTE_DRAFT_SAVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(saveInput.scope),
        canonicalJsonV3(normalizedLines),
      ];
      if (!item.publicNote) {
        if (item.productId) {
          fields.push(canonicalFieldV2(item.productId));
        }
      } else {
        if (item.productId) {
          fields.push(
            canonicalFieldV2("selectedProductId"),
            canonicalFieldV2(item.productId),
          );
        }
        fields.push(
          canonicalFieldV2("customerFacingNote"),
          canonicalFieldV2(item.publicNote),
        );
      }
      const expectedCanonical = fields.join("|");
      expect(
        buildQuoteDraftSavePayload({
          projectId,
          handoffId,
          scope: saveInput.scope,
          lines: normalizedLines,
          selectedProductId: item.productId,
          customerFacingNote: item.publicNote,
        }),
        item.label,
      ).toBe(expectedCanonical);

      mocks.queryRaw.mockResolvedValueOnce([
        {
          outcome: "OK",
          draftId: "DEMO-draft",
          versionId: "DEMO-version",
          version: 3,
          status: "DRAFT",
          replayed: false,
        },
      ]);
      await executeQuoteDraftSaveCommand({
        identity,
        projectId,
        handoffId,
        data: {
          ...saveInput,
          selectedProductId: item.productId,
          ...(item.publicNote
            ? { customerFacingNote: item.publicNote }
            : {}),
        },
        config,
      });
      const commandArgs = mocks.queryRaw.mock.calls.at(-1) as unknown[];
      expect(commandArgs.at(-3), `${item.label} selectedProductId`).toBe(
        item.productId,
      );
      expect(commandArgs.at(-2), `${item.label} canonical`).toBe(
        expectedCanonical,
      );
      expect(commandArgs.at(-1), `${item.label} customerFacingNote`).toBe(
        item.publicNote,
      );
    }
  });
});

describe("customer-facing quote note controlled reads", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("returns the note on draft versions and defaults legacy payloads to null", async () => {
    const base = {
      id: "DEMO-draft",
      projectId,
      projectName: "DEMO 项目",
      handoffId,
      requirementId: "DEMO-requirement",
      requirementVersion: 1,
      selectionRunId: "DEMO-selection",
      selectionStatus: "COMPLETED",
      summary: "DEMO_MOCK",
      versions: [
        {
          id: "DEMO-version-3",
          version: 3,
          status: "DRAFT",
          totalAmountMinor: 51_500_000,
          createdAt: "2026-12-22T01:00:00.000Z",
          submittedAt: null,
          customerFacingNote: note,
        },
      ],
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
        customerFacingNote: note,
        lines: [],
      },
    };
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: base },
    ]);
    const draft = await executeQuoteDraftReadCommand({
      identity,
      projectId,
      handoffId,
      config,
    });
    expect(draft?.currentVersion?.customerFacingNote).toBe(note);
    expect(draft?.versions[0]?.customerFacingNote).toBe(note);

    const legacy = {
      ...base,
      currentVersion: {
        ...base.currentVersion,
        customerFacingNote: undefined,
      },
      versions: [
        {
          ...base.versions[0],
          customerFacingNote: undefined,
        },
      ],
    };
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: legacy },
    ]);
    const legacyDraft = await executeQuoteDraftReadCommand({
      identity,
      projectId,
      handoffId,
      config,
    });
    expect(legacyDraft?.currentVersion?.customerFacingNote).toBeNull();
    expect(legacyDraft?.versions[0]?.customerFacingNote).toBeNull();
  });

  it("returns the pending review note and keeps legacy rows readable", async () => {
    const review = {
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
      customerFacingNote: note,
      subtotalAmountMinor: 50_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_500_000,
      submittedAt: "2026-12-22T02:00:00.000Z",
      lines: [],
    };
    mocks.queryRaw.mockResolvedValueOnce([
      { outcome: "OK", payload: { pending: [review] } },
    ]);
    const [pending] = await executeQuoteReviewListCommand({
      identity,
      config,
    });
    expect(pending?.customerFacingNote).toBe(note);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          pending: [{ ...review, customerFacingNote: undefined }],
        },
      },
    ]);
    const [legacyPending] = await executeQuoteReviewListCommand({
      identity,
      config,
    });
    expect(legacyPending?.customerFacingNote).toBeNull();
  });

  it("returns the public note only from the current published quote payload", async () => {
    const publication = {
      publicationId: "DEMO-publication-v3",
      version: 3,
      scope: "DEMO_MOCK 修订范围",
      customerFacingNote: note,
      currency: "CNY",
      subtotalAmountMinor: 50_500_000,
      taxAmountMinor: 1_000_000,
      totalAmountMinor: 51_500_000,
      dataClassification: "DEMO_MOCK",
      validUntil: "2027-01-05T15:59:59.000Z",
      publishedAt: "2026-12-22T03:00:00.000Z",
      response: null,
      selectedConfiguration: null,
      revisionSourceVersion: null,
      lines: [],
    };
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: { projectId, publication },
      },
    ]);
    const quote = await executeCustomerQuotePublicationReadCommand({
      identity,
      projectId,
      config,
    });
    expect(quote?.customerFacingNote).toBe(note);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          projectId,
          publication: {
            ...publication,
            customerFacingNote: undefined,
          },
        },
      },
    ]);
    const legacyQuote =
      await executeCustomerQuotePublicationReadCommand({
        identity,
        projectId,
        config,
      });
    expect(legacyQuote?.customerFacingNote).toBeNull();
  });
});

describe("customer-facing quote note migration and UI boundaries", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const read = (relativePath: string) =>
    readFileSync(path.join(root, relativePath), "utf8");
  const migration = read(
    "prisma/migrations/20261222120000_quote_customer_facing_note/migration.sql",
  );
  const saveSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/47-sales-quote-customer-facing-note-save-candidate.sql",
  );
  const readSql = read(
    "docs/operations/sales-handoff-persistent-binding-r1/48-sales-quote-customer-facing-note-read-candidate.sql",
  );
  const verification = read(
    "docs/operations/sales-handoff-persistent-binding-r1/49-sales-quote-customer-facing-note-verification.sql",
  );
  const startPreview = read(
    "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
  );
  const draftForm = read(
    "apps/web/src/app/admin/sales/[handoffId]/quote/quote-draft-form.tsx",
  );
  const reviewPage = read(
    "apps/web/src/app/admin/quote-reviews/[versionId]/page.tsx",
  );
  const customerPage = read(
    "apps/web/src/app/projects/[projectId]/page.tsx",
  );
  const printPage = read(
    "apps/web/src/app/projects/[projectId]/quotes/[publicationId]/print/page.tsx",
  );

  it("adds a nullable note column and protects it with version immutability", () => {
    expect(migration).toContain(
      'ADD COLUMN "customerFacingNote" varchar(300)',
    );
    expect(migration).toContain(
      "quotation_draft_version_customer_facing_note_check",
    );
    expect(migration).toContain(
      'NEW."customerFacingNote" IS DISTINCT FROM OLD."customerFacingNote"',
    );
  });

  it("extends the controlled save/read commands and preserves legacy payloads", () => {
    expect(saveSql).toContain("p_customer_facing_note text");
    expect(saveSql).toContain("v_customer_facing_note IS NOT NULL");
    expect(saveSql).toContain("v_customer_facing_note IS NULL");
    expect(saveSql).toContain(
      "sales_security.canonical_field_v2(v_customer_facing_note)",
    );
    expect(saveSql).toContain(
      "sales_security.canonical_field_v2(v_selected_product_id)",
    );
    expect(saveSql).toContain(
      "sales_security.canonical_field_v2('selectedProductId')",
    );
    expect(saveSql).toContain(
      "sales_security.canonical_field_v2('customerFacingNote')",
    );
    expect(saveSql).toContain(
      "'customerFacingNote',v_customer_facing_note",
    );
    expect(saveSql).toContain('"customerFacingNote"');
    expect(readSql).toContain("'customerFacingNote',qv.\"customerFacingNote\"");
    expect(readSql).toContain(
      "'customerFacingNote',a.customer_facing_note",
    );
    expect(readSql).toContain(
      "'customerFacingNote',qv.\"customerFacingNote\"",
    );
    expect(verification).toContain(
      "quote customer-facing note command ACL leaked outside Web",
    );
    expect(verification).toContain(
      "canonical_field_v2(''selectedProductId'')",
    );
    expect(verification).toContain(
      "canonical_field_v2(''customerFacingNote'')",
    );
    expect(verification).toContain(
      "quote revision creation must not copy a customer-facing note automatically",
    );
  });

  it("wires migration 39 and SQL 47-49 into the isolated preview", () => {
    expect(startPreview).toContain("expected_migration_count=41");
    expect(startPreview).toContain(
      "47-sales-quote-customer-facing-note-save-candidate.sql",
    );
    expect(startPreview).toContain(
      "48-sales-quote-customer-facing-note-read-candidate.sql",
    );
    expect(startPreview).toContain(
      "49-sales-quote-customer-facing-note-verification.sql",
    );
  });

  it("renders the note in the sales form, review page and customer published quote only", () => {
    expect(draftForm).toContain("随报价发布给客户的说明（可选）");
    expect(draftForm).toContain("QUOTE_CUSTOMER_FACING_NOTE_MAX_LENGTH");
    expect(draftForm).toContain(
      "customerFacingNote.length > 0",
    );
    expect(draftForm).toContain("data-quote-customer-facing-note");
    expect(reviewPage).toContain("data-quote-review-customer-facing-note");
    expect(reviewPage).toContain("review.customerFacingNote");
    expect(customerPage).toContain(
      "data-published-quote-customer-facing-note",
    );
    expect(customerPage).toContain(
      "customerPublishedQuote.customerFacingNote",
    );
    expect(printPage).not.toContain("customerFacingNote");
  });
});
