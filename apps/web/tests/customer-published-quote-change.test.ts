import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CustomerPublishedQuoteChangeSummary } from "../src/components/customer-published-quote-change-summary";
import { buildCustomerPublishedQuoteChange } from "../src/modules/mvp/customer-published-quote-change";
import type {
  CustomerPublishedQuote,
  CustomerQuoteRevisionSourceVersion,
  QuoteSelectedConfiguration,
  QuoteVersionLine,
} from "../src/modules/mvp/sales-command-claim";

const configA: QuoteSelectedConfiguration = {
  productId: "product-config-a",
  specificationVersion: 1,
  brand: "DEMO_MOCK 客户报价品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-A",
};

const configB: QuoteSelectedConfiguration = {
  productId: "product-config-b",
  specificationVersion: 1,
  brand: "DEMO_MOCK 客户报价品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-B",
};

function lines(input?: {
  equipmentAmount?: number;
  installationAmount?: number;
}): QuoteVersionLine[] {
  return [
    {
      category: "EQUIPMENT",
      description: "DEMO_MOCK 设备费用",
      amountMinor: input?.equipmentAmount ?? 42_000_000,
      sortOrder: 1,
    },
    {
      category: "INSTALLATION",
      description: "DEMO_MOCK 安装费用",
      amountMinor: input?.installationAmount ?? 6_500_000,
      sortOrder: 2,
    },
    {
      category: "CIVIL_SHAFT",
      description: "DEMO_MOCK 井道配合",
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
}

const sourceVersion: CustomerQuoteRevisionSourceVersion = {
  version: 1,
  scope: "DEMO_MOCK 首版报价范围",
  totalAmountMinor: 51_000_000,
  selectedConfiguration: configA,
  lines: lines({
    equipmentAmount: 41_000_000,
    installationAmount: 6_000_000,
  }),
};

function publishedQuote(
  overrides: Partial<CustomerPublishedQuote> = {},
): CustomerPublishedQuote {
  return {
    projectId: "DEMO-project",
    publicationId: "DEMO-publication-v3",
    version: 3,
    scope: "DEMO_MOCK 修订报价范围",
    customerFacingNote: null,
    currency: "CNY",
    subtotalAmountMinor: 51_500_000,
    taxAmountMinor: 1_000_000,
    totalAmountMinor: 52_500_000,
    dataClassification: "DEMO_MOCK",
    validUntil: new Date("2027-01-05T15:59:59.000Z"),
    publishedAt: new Date("2026-12-22T01:00:00.000Z"),
    response: null,
    selectedConfiguration: configB,
    revisionSourceVersion: sourceVersion,
    lines: lines(),
    ...overrides,
  };
}

describe("customer published quote change summary", () => {
  it("omits the summary for a first version or when the source is unreadable", () => {
    expect(buildCustomerPublishedQuoteChange(null)).toBeNull();
    expect(
      buildCustomerPublishedQuoteChange(
        publishedQuote({ revisionSourceVersion: null }),
      ),
    ).toBeNull();
  });

  it("reuses the revision diff calculation for customer-visible fields", () => {
    const result = buildCustomerPublishedQuoteChange(publishedQuote());
    expect(result).not.toBeNull();
    expect(result?.sourceVersion).toBe(1);
    expect(result?.change.configuration).toEqual({
      kind: "REPLACED",
      source: configA,
      current: configB,
    });
    expect(result?.change.scope).toEqual({
      changed: true,
      source: "DEMO_MOCK 首版报价范围",
      current: "DEMO_MOCK 修订报价范围",
    });
    expect(result?.change.lineChanges).toEqual([
      expect.objectContaining({
        category: "EQUIPMENT",
        kind: "CHANGED",
        amountDeltaMinor: 1_000_000,
      }),
      expect.objectContaining({
        category: "INSTALLATION",
        kind: "CHANGED",
        amountDeltaMinor: 500_000,
      }),
    ]);
    expect(result?.change.total).toEqual({
      changed: true,
      sourceAmountMinor: 51_000_000,
      currentAmountMinor: 52_500_000,
      deltaMinor: 1_500_000,
    });
  });

  it("renders only customer-visible change fields and amount formatting", () => {
    const result = buildCustomerPublishedQuoteChange(publishedQuote());
    if (!result) {
      throw new Error("expected customer quote change");
    }
    const html = renderToStaticMarkup(
      createElement(CustomerPublishedQuoteChangeSummary, {
        change: result.change,
        sourceVersion: result.sourceVersion,
        currentVersion: 3,
      }),
    );
    expect(html).toContain("本次报价变更");
    expect(html).toContain("来源发布版本 v1 → 当前已发布版本 v3");
    expect(html).toContain(
      'data-customer-quote-change="READY"',
    );
    expect(html).toContain(
      'data-customer-quote-source-version="1"',
    );
    expect(html).toContain(
      'data-customer-quote-current-version="3"',
    );
    expect(html).toContain(
      'data-customer-quote-configuration-change="REPLACED"',
    );
    expect(html).toContain("替换配置");
    expect(html).toContain("CONFIG-A");
    expect(html).toContain("CONFIG-B");
    expect(html).toContain(
      'data-customer-quote-scope-change="CHANGED"',
    );
    expect(html).toContain("DEMO_MOCK 首版报价范围");
    expect(html).toContain("DEMO_MOCK 修订报价范围");
    expect(html).toContain(
      'data-customer-quote-line-change="EQUIPMENT"',
    );
    expect(html).toContain("¥410,000.00");
    expect(html).toContain("¥420,000.00");
    expect(html).toContain(
      'data-customer-quote-total-change="CHANGED"',
    );
    expect(html).toContain("¥510,000.00");
    expect(html).toContain("¥525,000.00");
    expect(html).toContain("+¥15,000.00");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
    for (const internalField of [
      "quotation_draft_review",
      "sales_follow_up_note",
      "inputSnapshot",
      "outputSnapshot",
      "reviewerUserId",
    ]) {
      expect(html).not.toContain(internalField);
    }
  });

  it("keeps an unchanged configuration explicit when only the installation fee changed", () => {
    const result = buildCustomerPublishedQuoteChange(
      publishedQuote({
        scope: "DEMO_MOCK 首版报价范围",
        selectedConfiguration: configA,
        revisionSourceVersion: {
          ...sourceVersion,
          selectedConfiguration: configA,
        },
        totalAmountMinor: 51_500_000,
        subtotalAmountMinor: 50_500_000,
        lines: lines({
          equipmentAmount: 41_000_000,
          installationAmount: 6_500_000,
        }),
      }),
    );
    if (!result) {
      throw new Error("expected customer quote change");
    }
    expect(result.change.configuration.kind).toBe("UNCHANGED");
    expect(result.change.scope.changed).toBe(false);
    expect(result.change.lineChanges).toEqual([
      expect.objectContaining({
        category: "INSTALLATION",
        amountDeltaMinor: 500_000,
      }),
    ]);
    const html = renderToStaticMarkup(
      createElement(CustomerPublishedQuoteChangeSummary, {
        change: result.change,
        sourceVersion: result.sourceVersion,
        currentVersion: 3,
      }),
    );
    expect(html).toContain("配置保持原样");
    expect(html).toContain("报价范围未变化");
    expect(html).toContain("安装费用");
    expect(html).toContain("¥60,000.00");
    expect(html).toContain("¥65,000.00");
    expect(html).toContain("+¥5,000.00");
    expect(html).toContain("¥515,000.00");
  });

  it("keeps customer source SQL bound to the same project and draft and free of internal fields", () => {
    const root = path.resolve(import.meta.dirname, "../../..");
    const sql = readFileSync(
      path.join(
        root,
        "docs/operations/sales-handoff-persistent-binding-r1/43-sales-quote-selected-configuration-candidate.sql",
      ),
      "utf8",
    );
    const verification = readFileSync(
      path.join(
        root,
        "docs/operations/sales-handoff-persistent-binding-r1/44-sales-quote-selected-configuration-verification.sql",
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
    const printPage = readFileSync(
      path.join(
        root,
        "apps/web/src/app/projects/[projectId]/quotes/[publicationId]/print/page.tsx",
      ),
      "utf8",
    );
    const start = sql.indexOf(
      "CREATE OR REPLACE FUNCTION sales_command.app_get_customer_quote_publication_v1(",
    );
    const end = sql.indexOf(
      "ALTER FUNCTION sales_command.app_sales_save_quote_draft_v1",
      start,
    );
    const customerFunction = sql.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(customerFunction).toContain("'revisionSourceVersion'");
    expect(customerFunction).toContain(
      'source."id" = revision."sourceVersionId"',
    );
    expect(customerFunction).toContain(
      'source."draftId" = qv."draftId"',
    );
    expect(customerFunction).toContain(
      'source_draft."projectId" = pub."projectId"',
    );
    expect(customerFunction).toContain(
      'source_pub."versionId" = source."id"',
    );
    expect(customerFunction).toContain(
      'source_pub."projectId" = pub."projectId"',
    );
    expect(customerFunction).toContain(
      'source_pub."id" <> pub."id"',
    );
    for (const forbidden of [
      "quotation_draft_review",
      "reviewerUserId",
      "inputSnapshot",
      "outputSnapshot",
      '"note"',
    ]) {
      expect(customerFunction).not.toContain(forbidden);
    }
    expect(verification).toContain(
      "customer publication read lacks a same-project/draft revision source binding",
    );
    expect(verification).toContain(
      "customer publication read exposes non-public quote data",
    );
    expect(page).toContain("buildCustomerPublishedQuoteChange");
    expect(page).toContain("CustomerPublishedQuoteChangeSummary");
    expect(printPage).not.toContain(
      "CustomerPublishedQuoteChangeSummary",
    );
    expect(printPage).not.toContain(
      "buildCustomerPublishedQuoteChange",
    );
  });
});
