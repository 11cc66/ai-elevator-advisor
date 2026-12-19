import { readFileSync } from "node:fs";
import path from "node:path";

import {
  quotePublishSchema,
} from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  buildQuotePublishPayload,
  canonicalFieldV2,
  mapQuotePublishRow,
} from "../src/modules/mvp/sales-command-claim";

describe("customer quote publication contracts", () => {
  it("normalizes a zoned validity timestamp", () => {
    expect(
      quotePublishSchema.parse({
        projectId: "DEMO-project",
        handoffId: "DEMO-handoff",
        versionId: "DEMO-version",
        validUntil: "2026-12-31T23:59:59+08:00",
      }).validUntil,
    ).toBe("2026-12-31T15:59:59.000Z");
  });

  it("rejects a validity timestamp without timezone", () => {
    expect(
      quotePublishSchema.safeParse({
        projectId: "DEMO-project",
        handoffId: "DEMO-handoff",
        versionId: "DEMO-version",
        validUntil: "2026-12-31T23:59:59",
      }).success,
    ).toBe(false);
  });

  it("uses the exact approved version and validity in the command payload", () => {
    expect(
      buildQuotePublishPayload({
        projectId: "DEMO-project",
        handoffId: "DEMO-handoff",
        versionId: "DEMO-version",
        validUntil: "2026-12-31T15:59:59.000Z",
      }),
    ).toBe(
      [
        canonicalFieldV2("QUOTE_PUBLISH"),
        canonicalFieldV2("DEMO-project"),
        canonicalFieldV2("DEMO-handoff"),
        canonicalFieldV2("DEMO-version"),
        canonicalFieldV2("2026-12-31T15:59:59.000Z"),
      ].join("|"),
    );
  });

  it("maps a replayed publication receipt", () => {
    const validUntil = new Date("2026-12-31T15:59:59.000Z");
    expect(
      mapQuotePublishRow({
        outcome: "OK",
        publicationId: "DEMO-publication",
        versionId: "DEMO-version",
        version: 3,
        validUntil,
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      publicationId: "DEMO-publication",
      versionId: "DEMO-version",
      version: 3,
      validUntil,
      replayed: true,
    });
  });
});

describe("customer quote publication database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/18-customer-quote-publication-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/19-customer-publication-verification.sql",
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

  it("publishes only an assigned salesperson's approved latest version", () => {
    expect(sql).toContain(
      "app_sales_publish_quote_v1",
    );
    expect(sql).toContain(
      "v_handoff.\"assignedToId\" IS DISTINCT FROM v_actor",
    );
    expect(sql).toContain(
      "v_version.status <> 'INTERNAL_REVIEW_APPROVED'",
    );
    expect(sql).toContain(
      "v_latest.\"id\" IS DISTINCT FROM v_version.\"id\"",
    );
    expect(sql).toContain(
      "WHERE pub.\"versionId\" = p_version_id",
    );
  });

  it("keeps customer reads exact and excludes internal review data", () => {
    expect(sql).toContain(
      "app_get_customer_quote_publication_v1",
    );
    expect(sql).toContain(
      "pub.\"requirementId\" = v_resolution.requirement_id",
    );
    expect(sql).toContain(
      "pub.\"selectionRunId\" = v_resolution.selection_run_id",
    );
    expect(sql).toContain(
      "'publication',NULL",
    );
    expect(verification).toContain(
      "customer publication read can expose internal review data",
    );
    expect(page).toContain("已发布报价");
    expect(page).toContain("本页不展示内部备注、审核意见或未发布版本");
  });
});
