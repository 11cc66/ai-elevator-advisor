import { describe, expect, it } from "vitest";

import {
  buildCatalogCandidateVersion,
  resolveCatalogCreateVerificationStatus,
  resolveCatalogUpdateVerificationStatus,
} from "../src/modules/mvp/catalog-review-policy";

describe("public catalog review policy", () => {
  it("builds a candidate version from specification and price versions", () => {
    expect(
      buildCatalogCandidateVersion({
        specificationVersion: 1,
        priceVersion: 1,
      }),
    ).toBe("spec-1:price-1");
    expect(
      buildCatalogCandidateVersion({
        specificationVersion: 1,
        priceVersion: null,
      }),
    ).toBe("spec-1:price-0");
    expect(
      buildCatalogCandidateVersion({
        specificationVersion: 2,
        priceVersion: 1,
      }),
    ).not.toBe("spec-1:price-1");
    expect(
      buildCatalogCandidateVersion({
        specificationVersion: 1,
        priceVersion: 2,
      }),
    ).not.toBe("spec-1:price-1");
  });

  it("allows only DEMO_MOCK or UNVERIFIED on generic creation", () => {
    expect(
      resolveCatalogCreateVerificationStatus("DEMO_MOCK"),
    ).toEqual({
      ok: true,
      verificationStatus: "DEMO_MOCK",
    });
    expect(
      resolveCatalogCreateVerificationStatus("UNVERIFIED"),
    ).toEqual({
      ok: true,
      verificationStatus: "UNVERIFIED",
    });
    for (const status of ["VERIFIED", "EXPIRED"] as const) {
      expect(
        resolveCatalogCreateVerificationStatus(status),
      ).toMatchObject({
        ok: false,
        code: "CATALOG_REVIEW_REQUIRED",
        status: 409,
      });
    }
  });

  it("keeps DEMO_MOCK products in the demo state on generic updates", () => {
    expect(
      resolveCatalogUpdateVerificationStatus({
        currentStatus: "DEMO_MOCK",
        requestedStatus: "DEMO_MOCK",
      }),
    ).toEqual({
      ok: true,
      verificationStatus: "DEMO_MOCK",
      reviewInvalidated: false,
    });
    for (const requestedStatus of [
      "UNVERIFIED",
      "VERIFIED",
      "EXPIRED",
    ] as const) {
      expect(
        resolveCatalogUpdateVerificationStatus({
          currentStatus: "DEMO_MOCK",
          requestedStatus,
        }),
      ).toMatchObject({
        ok: false,
        code: "DEMO_CATALOG_STATUS_IMMUTABLE",
        status: 409,
      });
    }
  });

  it("never lets a generic update set VERIFIED or revert public data to DEMO_MOCK", () => {
    for (const currentStatus of [
      "UNVERIFIED",
      "VERIFIED",
      "EXPIRED",
    ] as const) {
      expect(
        resolveCatalogUpdateVerificationStatus({
          currentStatus,
          requestedStatus: "VERIFIED",
        }),
      ).toMatchObject({
        ok: false,
        code: "CATALOG_REVIEW_REQUIRED",
        status: 409,
      });
      expect(
        resolveCatalogUpdateVerificationStatus({
          currentStatus,
          requestedStatus: "DEMO_MOCK",
        }),
      ).toMatchObject({
        ok: false,
        code: "PUBLIC_CATALOG_STATUS_IMMUTABLE",
        status: 409,
      });
    }
  });

  it("invalidates a prior review when generic updates move a public candidate back to pending or expired", () => {
    expect(
      resolveCatalogUpdateVerificationStatus({
        currentStatus: "VERIFIED",
        requestedStatus: "UNVERIFIED",
      }),
    ).toEqual({
      ok: true,
      verificationStatus: "UNVERIFIED",
      reviewInvalidated: true,
    });
    expect(
      resolveCatalogUpdateVerificationStatus({
        currentStatus: "VERIFIED",
        requestedStatus: "EXPIRED",
      }),
    ).toEqual({
      ok: true,
      verificationStatus: "EXPIRED",
      reviewInvalidated: true,
    });
    expect(
      resolveCatalogUpdateVerificationStatus({
        currentStatus: "UNVERIFIED",
        requestedStatus: "UNVERIFIED",
      }),
    ).toEqual({
      ok: true,
      verificationStatus: "UNVERIFIED",
      reviewInvalidated: false,
    });
  });
});
