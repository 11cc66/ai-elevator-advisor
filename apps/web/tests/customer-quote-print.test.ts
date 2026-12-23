import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildCustomerQuotePrintHref,
  getCustomerQuoteLineCategoryLabel,
  isCustomerQuoteExpired,
  resolveCustomerQuotePrintView,
} from "../src/modules/mvp/customer-quote-print";
import type { CustomerPublishedQuote } from "../src/modules/mvp/sales-command-claim";

function quote(
  overrides: Partial<CustomerPublishedQuote> = {},
): CustomerPublishedQuote {
  return {
    projectId: "DEMO-project",
    publicationId: "DEMO-publication-v2",
    version: 2,
    scope: "DEMO_MOCK 公开报价范围",
    customerFacingNote: null,
    currency: "CNY",
    subtotalAmountMinor: 500_000_00,
    taxAmountMinor: 50_000_00,
    totalAmountMinor: 550_000_00,
    dataClassification: "DEMO_MOCK",
    validUntil: new Date("2026-12-31T15:59:59.000Z"),
    publishedAt: new Date("2026-12-01T01:00:00.000Z"),
    response: null,
    selectedConfiguration: null,
    revisionSourceVersion: null,
    lines: [
      {
        category: "EQUIPMENT",
        description: "DEMO_MOCK 电梯设备",
        amountMinor: 500_000_00,
        sortOrder: 1,
      },
    ],
    ...overrides,
  };
}

describe("customer quote print view", () => {
  it("builds a project-scoped print link for the current publication", () => {
    expect(
      buildCustomerQuotePrintHref("DEMO/project", "publication/2"),
    ).toBe(
      "/projects/DEMO%2Fproject/quotes/publication%2F2/print",
    );
  });

  it("accepts only the publication that is currently visible to the customer", () => {
    const current = quote();
    expect(
      resolveCustomerQuotePrintView({
        projectId: current.projectId,
        publicationId: current.publicationId,
        publicationState: { state: "PUBLISHED", quote: current },
      }),
    ).toEqual({ state: "PRINTABLE", quote: current });

    expect(
      resolveCustomerQuotePrintView({
        projectId: current.projectId,
        publicationId: "DEMO-publication-v1",
        publicationState: { state: "PUBLISHED", quote: current },
      }),
    ).toEqual({ state: "STALE_VERSION", quote: null });
  });

  it("does not resolve a printable quote when the current read is empty or unavailable", () => {
    expect(
      resolveCustomerQuotePrintView({
        projectId: "DEMO-project",
        publicationId: "DEMO-publication",
        publicationState: { state: "NOT_PUBLISHED", quote: null },
      }),
    ).toEqual({ state: "UNAVAILABLE", quote: null });
    expect(
      resolveCustomerQuotePrintView({
        projectId: "DEMO-project",
        publicationId: "DEMO-publication",
        publicationState: { state: "UNAVAILABLE", quote: null },
      }),
    ).toEqual({ state: "UNAVAILABLE", quote: null });
  });

  it("uses public quote line labels and the database-provided validity time", () => {
    expect(getCustomerQuoteLineCategoryLabel("CIVIL_SHAFT")).toBe(
      "土建或井道费用",
    );
    const validUntil = new Date("2026-12-09T10:00:00.000Z");
    expect(
      isCustomerQuoteExpired(
        validUntil,
        new Date("2026-12-09T10:00:00.000Z"),
      ),
    ).toBe(false);
    expect(
      isCustomerQuoteExpired(
        validUntil,
        new Date("2026-12-09T10:00:01.000Z"),
      ),
    ).toBe(true);
  });

  it("keeps the print page limited to the authorized published quote view", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const page = readFileSync(
      path.join(
        root,
        "apps/web/src/app/projects/[projectId]/quotes/[publicationId]/print/page.tsx",
      ),
      "utf8",
    );

    expect(page).toContain("PERMISSIONS.PROJECT_READ");
    expect(page).toContain("loadCustomerQuotePublicationState");
    expect(page).toContain("resolveCustomerQuotePrintView");
    expect(page).toContain("getProjectDetails(projectId)");
    expect(page).toContain("project.projectCode");
    expect(page).toContain("quote.publicationId");
    expect(page).toContain("data-quote-print-publication-id");
    expect(page).not.toContain("quote.response");
    expect(page).not.toContain("QuoteResponseForm");
    expect(page).not.toContain("quotation_draft_review");
    expect(page).not.toContain("sales_follow_up_note");
  });
});
