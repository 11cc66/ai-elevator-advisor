import { describe, expect, it } from "vitest";

import type { Actor } from "../src/modules/access/actor";
import { PERMISSIONS } from "../src/modules/access/permissions";
import {
  buildLoginReturnPath,
  normalizeLoginNextPath,
  resolveLoginLandingPath,
} from "../src/modules/auth/login-return";

function actor(input?: {
  global?: Array<(typeof PERMISSIONS)[keyof typeof PERMISSIONS]>;
  project?: Array<(typeof PERMISSIONS)[keyof typeof PERMISSIONS]>;
}): Actor {
  return {
    userId: "DEMO-user",
    globalPermissions: new Set(input?.global),
    projectPermissions: new Map([
      ["DEMO-project", new Set(input?.project)],
    ]),
  };
}

describe("login return paths", () => {
  it("keeps allowed internal paths, queries and fragments", () => {
    const next =
      "/projects/DEMO-project/files?returnTo=checklist" +
      "&returnQ=DEMO-001&returnStatus=ACTIVE#file-upload";

    expect(normalizeLoginNextPath(next)).toBe(next);
    expect(
      normalizeLoginNextPath([
        "/projects/DEMO-project/quotes/DEMO-publication/print",
      ]),
    ).toBe("/projects/DEMO-project/quotes/DEMO-publication/print");
  });

  it("preserves encoded pathname, query and hash across repeated normalization", () => {
    const encoded =
      "/%70rojects/%E6%A1%88%E4%BB%B6/files" +
      "?returnTo=checklist%20view&returnQ=DEMO%2D001" +
      "#%E6%96%87%E4%BB%B6%E4%B8%8A%E4%BC%A0";
    const normalized = normalizeLoginNextPath(encoded);

    expect(normalized).toBe(encoded);
    expect(normalizeLoginNextPath(normalized ?? undefined)).toBe(normalized);
  });

  it("rejects external, protocol-relative and unknown paths", () => {
    expect(normalizeLoginNextPath("https://external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("//external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/\\external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/projects/%2fexternal.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/login?next=/projects")).toBeNull();
    expect(normalizeLoginNextPath(undefined)).toBeNull();
  });

  it("rejects raw control characters before URL parsing", () => {
    for (const control of ["\u0000", "\n", "\r", "\t", "\u007f"]) {
      expect(
        normalizeLoginNextPath(`/projects/DEMO-project${control}`),
      ).toBeNull();
    }
  });

  it("normalizes only supported query parameters", () => {
    expect(
      buildLoginReturnPath(
        "/projects/DEMO-project/files",
        {
          returnTo: ["checklist"],
          returnQ: "DEMO-001",
          returnStatus: "ACTIVE",
          projectListReturnTo: "/projects?q=DEMO&status=ACTIVE",
          ignored: "value",
        },
        [
          "returnTo",
          "returnQ",
          "returnStatus",
          "projectListReturnTo",
        ],
      ),
    ).toBe(
      "/projects/DEMO-project/files?returnTo=checklist" +
        "&returnQ=DEMO-001&returnStatus=ACTIVE" +
        "&projectListReturnTo=%2Fprojects%3Fq%3DDEMO%26status%3DACTIVE",
    );
  });

  it("builds file subpage returns from their supported contexts", () => {
    const checklistQuery = {
      returnTo: "checklist",
      returnQ: "DEMO-001",
      returnStatus: "ACTIVE",
      projectListReturnTo: "/projects?q=DEMO&status=ACTIVE",
    };
    expect(
      buildLoginReturnPath(
        "/projects/DEMO-project/files/DEMO-file",
        checklistQuery,
        [
          "returnTo",
          "returnQ",
          "returnStatus",
          "projectListReturnTo",
        ],
      ),
    ).toBe(
      "/projects/DEMO-project/files/DEMO-file" +
        "?returnTo=checklist&returnQ=DEMO-001&returnStatus=ACTIVE" +
        "&projectListReturnTo=%2Fprojects%3Fq%3DDEMO%26status%3DACTIVE",
    );
    expect(
      buildLoginReturnPath(
        "/projects/DEMO-project/files/DEMO-file/versions/DEMO-version" +
          "/extractions/DEMO-extraction",
        {
          field: "DEMO-field-id",
          returnBaseline: "DEMO-base",
          returnComparison: "DEMO-compare",
          returnView: "ALL",
          returnQuery: "budgetMax",
          returnReview: "UNREVIEWED",
          returnField: "budgetMax",
          ...checklistQuery,
        },
        [
          "field",
          "returnBaseline",
          "returnComparison",
          "returnView",
          "returnQuery",
          "returnReview",
          "returnField",
          "returnTo",
          "returnQ",
          "returnStatus",
          "projectListReturnTo",
        ],
      ),
    ).toBe(
      "/projects/DEMO-project/files/DEMO-file/versions/DEMO-version" +
        "/extractions/DEMO-extraction?field=DEMO-field-id" +
        "&returnBaseline=DEMO-base&returnComparison=DEMO-compare" +
        "&returnView=ALL&returnQuery=budgetMax" +
        "&returnReview=UNREVIEWED&returnField=budgetMax" +
        "&returnTo=checklist&returnQ=DEMO-001&returnStatus=ACTIVE" +
        "&projectListReturnTo=%2Fprojects%3Fq%3DDEMO%26status%3DACTIVE",
    );
    expect(
      buildLoginReturnPath(
        "/projects/DEMO-project/files/diff",
        {
          baseline: "DEMO-base",
          comparison: "DEMO-compare",
          view: "ALL",
          q: "budgetMax",
          review: "UNREVIEWED",
          field: "budgetMax",
        },
        ["baseline", "comparison", "view", "q", "review", "field"],
      ),
    ).toBe(
      "/projects/DEMO-project/files/diff?baseline=DEMO-base" +
        "&comparison=DEMO-compare&view=ALL&q=budgetMax" +
        "&review=UNREVIEWED&field=budgetMax",
    );
  });

  it("uses role permissions for fallback and honors valid next", () => {
    const customer = actor({
      project: [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.ADVISOR_USE,
        PERMISSIONS.FILE_READ,
      ],
    });
    const sales = actor({
      project: [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.SALES_MANAGE,
      ],
    });
    const reviewer = actor({
      project: [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.SURVEY_REVIEW,
      ],
    });

    expect(resolveLoginLandingPath(customer, undefined)).toBe("/projects");
    expect(resolveLoginLandingPath(sales, undefined)).toBe("/admin");
    expect(resolveLoginLandingPath(reviewer, undefined)).toBe("/admin");
    expect(
      resolveLoginLandingPath(
        customer,
        "/projects/DEMO-project/files?returnTo=checklist",
      ),
    ).toBe("/projects/DEMO-project/files?returnTo=checklist");
    expect(
      resolveLoginLandingPath(
        sales,
        "https://external.invalid",
      ),
    ).toBe("/admin");
  });
});
