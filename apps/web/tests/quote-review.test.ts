import { readFileSync } from "node:fs";
import path from "node:path";

import {
  quoteReviewInputSchema,
  type QuoteReviewInput,
} from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  getQuoteDraftStatusPresentation,
  isQuoteDraftEditable,
  isQuoteDraftSubmittable,
} from "../src/modules/mvp/quote-draft-presentation";
import {
  buildQuoteReviewPayload,
  canonicalFieldV2,
  mapQuoteReviewRow,
} from "../src/modules/mvp/sales-command-claim";

describe("quote internal review contracts", () => {
  it("requires a reason when returning a quote", () => {
    expect(
      quoteReviewInputSchema.safeParse({
        projectId: "DEMO-project",
        versionId: "DEMO-version",
        decision: "REJECTED",
        reason: "   ",
      }).success,
    ).toBe(false);
  });

  it("normalizes optional approval comments", () => {
    const parsed = quoteReviewInputSchema.parse({
      projectId: "DEMO-project",
      versionId: "DEMO-version",
      decision: "APPROVED",
      reason: " ",
    });
    expect(parsed.reason).toBeUndefined();
  });

  it("uses one canonical payload for both decisions", () => {
    const base: Omit<QuoteReviewInput, "decision" | "reason"> = {
      projectId: "DEMO-project",
      versionId: "DEMO-version",
    };
    expect(
      buildQuoteReviewPayload({
        ...base,
        decision: "APPROVED",
        reason: null,
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_REVIEW"),
        canonicalFieldV2("DEMO-project"),
        canonicalFieldV2("DEMO-version"),
        canonicalFieldV2("APPROVED"),
        canonicalFieldV2(null),
      ].join("|"),
    );
    expect(
      buildQuoteReviewPayload({
        ...base,
        decision: "REJECTED",
        reason: "DEMO_MOCK 费用说明需修正",
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_REVIEW"),
        canonicalFieldV2("DEMO-project"),
        canonicalFieldV2("DEMO-version"),
        canonicalFieldV2("REJECTED"),
        canonicalFieldV2("DEMO_MOCK 费用说明需修正"),
      ].join("|"),
    );
  });

  it("maps a completed review receipt without manufacturing conclusions", () => {
    expect(
      mapQuoteReviewRow({
        outcome: "OK",
        draftId: "DEMO-draft",
        versionId: "DEMO-version",
        version: 2,
        status: "INTERNAL_REVIEW_REJECTED",
        decision: "REJECTED",
        reason: "DEMO_MOCK 请补充安装范围",
        replayed: false,
      }),
    ).toEqual({
      outcome: "OK",
      draftId: "DEMO-draft",
      versionId: "DEMO-version",
      version: 2,
      status: "INTERNAL_REVIEW_REJECTED",
      decision: "REJECTED",
      reason: "DEMO_MOCK 请补充安装范围",
      replayed: false,
    });
  });

  it("only allows draft or rejected versions to create a new draft", () => {
    expect(isQuoteDraftEditable("DRAFT")).toBe(true);
    expect(isQuoteDraftEditable("INTERNAL_REVIEW_REJECTED")).toBe(true);
    expect(isQuoteDraftEditable("INTERNAL_REVIEW_PENDING")).toBe(false);
    expect(isQuoteDraftEditable("INTERNAL_REVIEW_APPROVED")).toBe(false);
    expect(isQuoteDraftEditable("SUPERSEDED")).toBe(false);
    expect(isQuoteDraftSubmittable("DRAFT")).toBe(true);
    expect(isQuoteDraftSubmittable("INTERNAL_REVIEW_REJECTED")).toBe(false);
    expect(
      getQuoteDraftStatusPresentation("INTERNAL_REVIEW_APPROVED"),
    ).toMatchObject({
      label: "内部审核通过",
      tone: "success",
    });
  });
});

describe("quote internal review database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/16-sales-quote-command-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/17-sales-quote-verification.sql",
    ),
    "utf8",
  );

  it("defines command-only review and review-list signatures", () => {
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION sales_command.app_sales_review_quote_draft_v1(",
    );
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION sales_command.app_list_quote_reviews_v1(",
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION",
    );
    expect(sql).not.toMatch(
      /GRANT\s+SELECT[^;]*quotation_draft_review[^;]*TO\s+"elevator_web_runtime_v2"/is,
    );
    expect(verification).toContain(
      "sales_command.app_sales_review_quote_draft_v1(jsonb,bytea,text,text,text,text,text)",
    );
    expect(verification).toContain(
      "sales_command.app_list_quote_reviews_v1(jsonb,bytea,text)",
    );
    expect(sql).toContain("v_legacy_quote_commands");
    expect(sql).toContain("v_legacy_present NOT IN (0, 3)");
  });

  it("keeps review records append-only and version-bound", () => {
    expect(sql).toContain(
      "v_version.\"createdById\" = v_actor",
    );
    expect(sql).toContain(
      "SELF_REVIEW_FORBIDDEN",
    );
    expect(verification).toContain(
      "quotation_draft_review_guard",
    );
    expect(verification).toContain(
      "quotation_draft_review_binding_guard",
    );
    expect(verification).toContain(
      "quotation_draft_version_review_binding_guard",
    );
  });

  it("filters the reviewer queue by exact current context", () => {
    expect(sql).toContain("qv.status = 'INTERNAL_REVIEW_PENDING'");
    expect(sql).toContain("r.outcome = 'CURRENT'");
    expect(sql).toContain(
      "h.\"boundRequirementId\" = r.requirement_id",
    );
    expect(sql).toContain(
      "h.\"boundSelectionRunId\" = r.selection_run_id",
    );
    expect(sql).toContain(
      "sales_security.actor_has_permission_v2(",
    );
    expect(sql).toContain("'quote.review'");
  });
});
