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

  it("rejects external, protocol-relative and unknown paths", () => {
    expect(normalizeLoginNextPath("https://external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("//external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/\\external.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/projects/%2fexternal.invalid")).toBeNull();
    expect(normalizeLoginNextPath("/login?next=/projects")).toBeNull();
    expect(normalizeLoginNextPath(undefined)).toBeNull();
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
