import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { QuoteRevisionDiffSummary } from "../src/components/quote-revision-diff-summary";
import {
  buildQuoteRevisionDiff,
  type QuoteRevisionCurrentVersion,
} from "../src/modules/mvp/quote-revision-diff";
import type {
  QuoteRevisionRecord,
  QuoteRevisionVersionSnapshot,
  QuoteSelectedConfiguration,
  QuoteVersionLine,
} from "../src/modules/mvp/sales-command-claim";

const configA: QuoteSelectedConfiguration = {
  productId: "product-config-a",
  specificationVersion: 1,
  brand: "DEMO_MOCK 双配置品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-A",
};

const configB: QuoteSelectedConfiguration = {
  productId: "product-config-b",
  specificationVersion: 1,
  brand: "DEMO_MOCK 双配置品牌",
  modelCode: "MODEL-R630",
  configurationCode: "CONFIG-B",
};

function lines(input?: {
  equipmentAmount?: number;
  installationAmount?: number;
  civilAmount?: number;
  taxAmount?: number;
  equipmentDescription?: string;
}): QuoteVersionLine[] {
  return [
    {
      category: "EQUIPMENT",
      description:
        input?.equipmentDescription ?? "DEMO_MOCK 设备费用说明",
      amountMinor: input?.equipmentAmount ?? 41_000_000,
      sortOrder: 1,
    },
    {
      category: "INSTALLATION",
      description: "DEMO_MOCK 安装费用说明",
      amountMinor: input?.installationAmount ?? 6_000_000,
      sortOrder: 2,
    },
    {
      category: "CIVIL_SHAFT",
      description: "DEMO_MOCK 井道配合说明",
      amountMinor: input?.civilAmount ?? 3_000_000,
      sortOrder: 3,
    },
    {
      category: "TAX",
      description: "DEMO_MOCK 税费说明",
      amountMinor: input?.taxAmount ?? 1_000_000,
      sortOrder: 4,
    },
  ];
}

const revision: QuoteRevisionRecord = {
  id: "DEMO-revision",
  sourcePublicationId: "DEMO-publication-v1",
  sourceVersionId: "DEMO-version-1",
  sourceResponseId: "DEMO-response-adjustment",
};

function sourceVersion(
  overrides: Partial<QuoteRevisionVersionSnapshot> = {},
): QuoteRevisionVersionSnapshot {
  return {
    id: "DEMO-version-1",
    version: 1,
    scope: "DEMO_MOCK 首版报价范围",
    totalAmountMinor: 51_000_000,
    selectedConfiguration: configA,
    lines: lines(),
    ...overrides,
  };
}

function currentVersion(
  overrides: Partial<QuoteRevisionCurrentVersion> = {},
): QuoteRevisionCurrentVersion {
  return {
    id: "DEMO-version-3",
    version: 3,
    scope: "DEMO_MOCK 修订报价范围",
    totalAmountMinor: 51_000_000,
    selectedConfiguration: configA,
    lines: lines(),
    ...overrides,
  };
}

describe("quote revision diff calculation", () => {
  it("does not produce a summary for a first version without a revision source", () => {
    const diff = buildQuoteRevisionDiff({
      revision: null,
      sourceVersion: null,
      currentVersion: currentVersion(),
    });
    expect(diff).toEqual({ state: "NO_REVISION" });
    expect(
      renderToStaticMarkup(
        createElement(QuoteRevisionDiffSummary, {
          diff,
          dataScope: "SALES",
        }),
      ),
    ).toBe("");
  });

  it("reports a missing or mismatched source version instead of using another version", () => {
    const missing = buildQuoteRevisionDiff({
      revision,
      sourceVersion: null,
      currentVersion: currentVersion(),
    });
    expect(missing).toEqual({
      state: "SOURCE_MISSING",
      currentVersion: { id: "DEMO-version-3", version: 3 },
      sourceVersionId: "DEMO-version-1",
    });

    const mismatched = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion({ id: "DEMO-version-2" }),
      currentVersion: currentVersion(),
    });
    expect(mismatched).toEqual(missing);

    const html = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: missing,
        dataScope: "REVIEW",
      }),
    );
    expect(html).toContain(
      'data-quote-revision-diff-summary="SOURCE_MISSING"',
    );
    expect(html).toContain('data-revision-diff-scope="REVIEW"');
    expect(html).toContain("无法比较");
    expect(html).toContain("不会改用其他草稿版本");
  });

  it("shows only the installation fee and total changes while keeping the configuration unchanged", () => {
    const diff = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({
        totalAmountMinor: 51_500_000,
        lines: lines({ installationAmount: 6_500_000 }),
      }),
    });
    expect(diff.state).toBe("READY");
    if (diff.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(diff.configuration).toEqual({
      kind: "UNCHANGED",
      source: configA,
      current: configA,
    });
    expect(diff.scope).toEqual({
      changed: true,
      source: "DEMO_MOCK 首版报价范围",
      current: "DEMO_MOCK 修订报价范围",
    });
    expect(diff.lineChanges).toEqual([
      {
        category: "INSTALLATION",
        kind: "CHANGED",
        source: lines()[1],
        current: lines({ installationAmount: 6_500_000 })[1],
        amountDeltaMinor: 500_000,
        descriptionChanged: false,
      },
    ]);
    expect(diff.total).toEqual({
      changed: true,
      sourceAmountMinor: 51_000_000,
      currentAmountMinor: 51_500_000,
      deltaMinor: 500_000,
    });

    const sameScopeDiff = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({
        scope: "DEMO_MOCK 首版报价范围",
        totalAmountMinor: 51_500_000,
        lines: lines({ installationAmount: 6_500_000 }),
      }),
    });
    if (sameScopeDiff.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(sameScopeDiff.scope.changed).toBe(false);

    const html = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: sameScopeDiff,
        dataScope: "SALES",
      }),
    );
    expect(html).toContain(
      'data-quote-revision-diff-summary="READY"',
    );
    expect(html).toContain('data-revision-diff-scope="SALES"');
    expect(html).toContain('data-revision-diff-source-version="1"');
    expect(html).toContain('data-revision-diff-current-version="3"');
    expect(html).toContain(
      'data-quote-revision-configuration-change="UNCHANGED"',
    );
    expect(html).toContain("配置保持原样");
    expect(html).toContain("CONFIG-A");
    expect(html).toContain(
      'data-quote-revision-scope-change="UNCHANGED"',
    );
    expect(html).toContain("报价范围未变化");
    expect(html).toContain(
      'data-quote-revision-line-change="INSTALLATION"',
    );
    expect(html).toContain("安装费用");
    expect(html).toContain("¥60,000.00");
    expect(html).toContain("¥65,000.00");
    expect(html).toContain("+¥5,000.00");
    expect(html).toContain(
      'data-quote-revision-total-change="CHANGED"',
    );
    expect(html).toContain("¥510,000.00");
    expect(html).toContain("¥515,000.00");
    expect(html).not.toContain(
      'data-quote-revision-line-change="EQUIPMENT"',
    );
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("distinguishes unchanged, added, cleared and replaced configurations", () => {
    const unchanged = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({ scope: "DEMO_MOCK 首版报价范围" }),
    });
    if (unchanged.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(unchanged.configuration.kind).toBe("UNCHANGED");
    expect(unchanged.lineChanges).toEqual([]);
    expect(unchanged.total.changed).toBe(false);

    const unchangedHtml = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: unchanged,
        dataScope: "SALES",
      }),
    );
    expect(unchangedHtml).toContain("费用项未变化");
    expect(unchangedHtml).toContain("总额未变化");

    const added = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion({ selectedConfiguration: null }),
      currentVersion: currentVersion(),
    });
    if (added.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(added.configuration).toEqual({
      kind: "ADDED",
      source: null,
      current: configA,
    });

    const cleared = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({ selectedConfiguration: null }),
    });
    if (cleared.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(cleared.configuration).toEqual({
      kind: "CLEARED",
      source: configA,
      current: null,
    });
    const clearedHtml = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: cleared,
        dataScope: "REVIEW",
      }),
    );
    expect(clearedHtml).toContain("清除配置");
    expect(clearedHtml).toContain("本版已清除配置");
    expect(clearedHtml).toContain("CONFIG-A");

    const replaced = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({ selectedConfiguration: configB }),
    });
    if (replaced.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(replaced.configuration).toEqual({
      kind: "REPLACED",
      source: configA,
      current: configB,
    });
    const replacedHtml = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: replaced,
        dataScope: "REVIEW",
      }),
    );
    expect(replacedHtml).toContain("替换配置");
    expect(replacedHtml).toContain("CONFIG-A");
    expect(replacedHtml).toContain("CONFIG-B");
    expect(replacedHtml).toContain("MODEL-R630");

    const addedHtml = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff: added,
        dataScope: "SALES",
      }),
    );
    expect(addedHtml).toContain("新增配置");
  });

  it("uses integer minor units for one-cent and description-only line changes", () => {
    const diff = buildQuoteRevisionDiff({
      revision,
      sourceVersion: sourceVersion(),
      currentVersion: currentVersion({
        scope: "DEMO_MOCK 新报价范围",
        totalAmountMinor: 51_000_001,
        lines: lines({
          equipmentAmount: 41_000_001,
          equipmentDescription: "DEMO_MOCK 设备说明已调整",
        }),
      }),
    });
    if (diff.state !== "READY") {
      throw new Error("expected ready diff");
    }
    expect(diff.scope.changed).toBe(true);
    expect(diff.lineChanges).toEqual([
      {
        category: "EQUIPMENT",
        kind: "CHANGED",
        source: lines()[0],
        current: lines({
          equipmentAmount: 41_000_001,
          equipmentDescription: "DEMO_MOCK 设备说明已调整",
        })[0],
        amountDeltaMinor: 1,
        descriptionChanged: true,
      },
    ]);
    expect(diff.total.deltaMinor).toBe(1);

    const html = renderToStaticMarkup(
      createElement(QuoteRevisionDiffSummary, {
        diff,
        dataScope: "SALES",
      }),
    );
    expect(html).toContain("+¥0.01");
    expect(html).toContain(
      "DEMO_MOCK 设备费用说明 → DEMO_MOCK 设备说明已调整",
    );
  });
});
