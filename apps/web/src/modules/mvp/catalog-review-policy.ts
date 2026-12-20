import type {
  ProductCreateInput,
  ProductUpdateInput,
} from "@elevator/contracts";

export type CatalogVerificationStatus =
  ProductCreateInput["verificationStatus"];

type PolicyRejected = {
  ok: false;
  code: string;
  message: string;
  status: 409;
};

type CatalogCreatePolicyResult =
  | {
      ok: true;
      verificationStatus: "DEMO_MOCK" | "UNVERIFIED";
    }
  | PolicyRejected;

type CatalogUpdatePolicyResult =
  | {
      ok: true;
      verificationStatus: CatalogVerificationStatus;
      reviewInvalidated: boolean;
    }
  | PolicyRejected;

export interface CatalogCandidateVersionParts {
  specificationVersion: number;
  priceVersion: number | null;
}

// Every generic catalog update writes a new specification version
// (including source/scenario changes) and a new price version when price
// data is supplied, so this existing-version combination covers all fields
// that must invalidate a human review.
export function buildCatalogCandidateVersion(
  input: CatalogCandidateVersionParts,
): string {
  return `spec-${input.specificationVersion}:price-${input.priceVersion ?? 0}`;
}

export function resolveCatalogCreateVerificationStatus(
  requestedStatus: CatalogVerificationStatus,
): CatalogCreatePolicyResult {
  if (
    requestedStatus === "DEMO_MOCK" ||
    requestedStatus === "UNVERIFIED"
  ) {
    return {
      ok: true,
      verificationStatus: requestedStatus,
    };
  }
  return {
    ok: false,
    code: "CATALOG_REVIEW_REQUIRED",
    message:
      "公开资料候选初次保存必须为待审核；已审核或已失效状态只能通过专用人工审核流程设置。",
    status: 409,
  };
}

export function resolveCatalogUpdateVerificationStatus(input: {
  currentStatus: CatalogVerificationStatus;
  requestedStatus: ProductUpdateInput["verificationStatus"];
}): CatalogUpdatePolicyResult {
  if (input.currentStatus === "DEMO_MOCK") {
    if (input.requestedStatus === "DEMO_MOCK") {
      return {
        ok: true,
        verificationStatus: "DEMO_MOCK",
        reviewInvalidated: false,
      };
    }
    return {
      ok: false,
      code: "DEMO_CATALOG_STATUS_IMMUTABLE",
      message:
        "DEMO_MOCK 产品保持演示状态，不能通过通用更新转为公开审核状态。",
      status: 409,
    };
  }
  if (input.requestedStatus === "DEMO_MOCK") {
    return {
      ok: false,
      code: "PUBLIC_CATALOG_STATUS_IMMUTABLE",
      message: "公开资料候选不能通过通用更新改回 DEMO_MOCK。",
      status: 409,
    };
  }
  if (input.requestedStatus === "VERIFIED") {
    return {
      ok: false,
      code: "CATALOG_REVIEW_REQUIRED",
      message: "已审核状态只能通过专用人工审核流程恢复。",
      status: 409,
    };
  }
  return {
    ok: true,
    verificationStatus: input.requestedStatus,
    reviewInvalidated: input.currentStatus === "VERIFIED",
  };
}
