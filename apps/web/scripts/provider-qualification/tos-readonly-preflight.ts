import { createHash } from "node:crypto";

import {
  computeTosSandboxTargetDigest,
  type TosSandboxClientRole,
  type TosSandboxClientTarget,
} from "./tos-sandbox-target";

export interface TosReadonlyPreflightConfig {
  authorizationRef: string;
  authorizationTargetDigest: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  mode: "OFFLINE" | "SANDBOX";
}

export interface TosReadonlyPrefixVersion {
  key: string;
  versionId: string;
  isDeleteMarker: boolean;
}

export type TosReadonlyBucketType = "fns" | "hns";

export interface TosReadonlyBucketInfoResult {
  statusCode: number;
  type: TosReadonlyBucketType | null;
  location: string | null;
  errorCode?: string;
}

export type TosReadonlyAclPermission =
  | "READ"
  | "READ_NON_LIST"
  | "WRITE"
  | "READ_ACP"
  | "WRITE_ACP"
  | "FULL_CONTROL";

export interface TosReadonlyAclGrant {
  granteeType: "CanonicalUser" | "Group" | "Unknown";
  canned: "AllUsers" | "AuthenticatedUsers" | null;
  permission: TosReadonlyAclPermission;
}

export interface TosReadonlyBucketAclResult {
  statusCode: number;
  grants?: TosReadonlyAclGrant[];
  errorCode?: string;
}

export interface TosReadonlyBucketPolicyResult {
  statusCode: number;
  policy: unknown | null;
  errorCode?: string;
}

export type TosReadonlyPublicAccessBlockResult =
  | {
      status: "AVAILABLE";
      httpStatus: number;
      source: "OFFICIAL_READ_API";
      settings: {
        blockPublicAcls: boolean;
        ignorePublicAcls: boolean;
        blockPublicPolicy: boolean;
        restrictPublicBuckets: boolean;
      };
    }
  | {
      status: "DENIED" | "UNKNOWN";
      httpStatus: number | null;
      errorCode?: string;
    };

/*
 * This deliberately exposes only read operations. The qualification adapter
 * may wrap the existing reviewed client, but this interface cannot invoke
 * write, discovery-by-key, association, or destructive methods.
 */
export interface TosReadonlySandboxClient {
  getTarget(): Promise<TosSandboxClientTarget>;
  headBucket(input: { bucket: string }): Promise<{
    statusCode: number;
  }>;
  getBucketInfo(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketInfoResult>;
  getBucketVersioning(input: { bucket: string }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }>;
  getBucketAcl(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketAclResult>;
  getBucketPolicy(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketPolicyResult>;
  getPublicAccessBlock(input: {
    bucket: string;
  }): Promise<TosReadonlyPublicAccessBlockResult>;
  listObjectVersions(input: { prefix: string }): Promise<{
    statusCode: number;
    isComplete: boolean;
    versions: TosReadonlyPrefixVersion[];
    errorCode?: string;
  }>;
}

export interface TosReadonlySandboxClients {
  qualification: TosReadonlySandboxClient;
  web: TosReadonlySandboxClient;
  worker: TosReadonlySandboxClient;
}

type CheckStatus = "PASS" | "FAIL" | "NOT_RUN";

export interface TosReadonlyPreflightEvidence {
  provider: "VOLCENGINE_TOS";
  mode: TosReadonlyPreflightConfig["mode"];
  status: CheckStatus;
  authorizationRefDigest: string | null;
  targetDigest: string | null;
  accountDigest: string | null;
  region: string | null;
  bucketDigest: string | null;
  prefixDigest: string | null;
  configValidation: {
    status: CheckStatus;
    reasons: string[];
  };
  targetBindings: {
    status: CheckStatus;
    validatedTargetDigest: string | null;
    reasons: string[];
    clients: Array<{
      role: TosSandboxClientRole;
      targetDigest: string | null;
      matches: boolean;
      reasons: string[];
    }>;
  };
  readonlyChecks: {
    status: CheckStatus;
    reasons: string[];
    cloudOperationsAttempted: string[];
    cloudOperationCount: number;
    mutationCalls: 0;
    headBucket: {
      status: CheckStatus;
      httpStatus: number | null;
    };
    bucketType: {
      status: CheckStatus;
      httpStatus: number | null;
      observed: TosReadonlyBucketType | null;
      ordinary: boolean | null;
      regionMatches: boolean | null;
    };
    versioning: {
      status: CheckStatus;
      observed:
        | "Enabled"
        | "Suspended"
        | "Unversioned"
        | null;
    };
    bucketAcl: {
      status: CheckStatus;
      httpStatus: number | null;
      isPrivate: boolean | null;
      publicGrantCount: number | null;
      unknownGrantCount: number | null;
    };
    bucketPolicy: {
      status: CheckStatus;
      httpStatus: number | null;
      policyPresent: boolean | null;
      statementCount: number | null;
      publicAccess:
        | "NONE"
        | "PRESENT"
        | "UNKNOWN"
        | null;
    };
    publicAccessBlock: {
      status: CheckStatus;
      source: "OFFICIAL_READ_API" | null;
      allBlocked: boolean | null;
      settings: {
        blockPublicAcls: boolean | null;
        ignorePublicAcls: boolean | null;
        blockPublicPolicy: boolean | null;
        restrictPublicBuckets: boolean | null;
      };
    };
    publicAccess: {
      status: CheckStatus;
      observed: "PRIVATE" | "PUBLIC" | "UNKNOWN" | null;
    };
    dedicatedPrefix: {
      status: CheckStatus;
      httpStatus: number | null;
      inventoryComplete: boolean | null;
      objectVersionCount: number | null;
      deleteMarkerCount: number | null;
      empty: boolean | null;
    };
  };
  sandboxState: {
    realSandbox: "NOT_RUN";
    realProviderQualification: "NOT_VERIFIED";
    productionAdmission: "OBJECT_STORAGE_REQUIRED";
  };
  secretPolicy: {
    credentialsLoaded: false;
    credentialsStored: false;
    rawIdentifiersStored: false;
  };
}

const ROLES = [
  "qualification",
  "web",
  "worker",
] as const satisfies readonly TosSandboxClientRole[];

function digest(domain: string, value: string): string {
  return createHash("sha256")
    .update(`${domain}\0${value}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isSafeScalar(value: string): boolean {
  return !/[\u0000-\u001f\u007f\s/\\]/.test(value);
}

function targetDigest(input: {
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}): string {
  return computeTosSandboxTargetDigest(input);
}

interface TosReadonlyPreflightSnapshot {
  config: Readonly<TosReadonlyPreflightConfig>;
  clients: Readonly<TosReadonlySandboxClients>;
}

function snapshotInput(input: {
  config: TosReadonlyPreflightConfig;
  clients: TosReadonlySandboxClients;
}): TosReadonlyPreflightSnapshot {
  return Object.freeze({
    config: Object.freeze({
      authorizationRef: input.config.authorizationRef,
      authorizationTargetDigest:
        input.config.authorizationTargetDigest,
      accountId: input.config.accountId,
      region: input.config.region,
      bucket: input.config.bucket,
      prefix: input.config.prefix,
      mode: input.config.mode,
    }),
    clients: Object.freeze({
      qualification: input.clients.qualification,
      web: input.clients.web,
      worker: input.clients.worker,
    }),
  });
}

function validatePrefix(prefix: string): string[] {
  const reasons: string[] = [];
  if (!prefix.startsWith("tos-sandbox-r1/")) {
    reasons.push("PREFIX_NOT_AUTHORIZED");
  }
  if (
    prefix.includes("..") ||
    prefix.includes("//") ||
    /[\\\u0000-\u001f\u007f]/.test(prefix)
  ) {
    reasons.push("PREFIX_UNSAFE");
  }
  if (
    prefix === "tos-sandbox-r1/" ||
    prefix === "tos-sandbox-r1//"
  ) {
    reasons.push("PREFIX_RUN_ID_MISSING");
  } else if (
    prefix.startsWith("tos-sandbox-r1/") &&
    !/^tos-sandbox-r1\/[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?\/$/.test(
      prefix,
    )
  ) {
    reasons.push("PREFIX_SHAPE_INVALID");
  }
  return reasons;
}

export function validateTosReadonlyPreflightConfig(
  config: TosReadonlyPreflightConfig,
): string[] {
  const reasons: string[] = [];
  if (!config.authorizationRef.trim()) {
    reasons.push("AUTHORIZATION_REF_MISSING");
  }
  if (!config.authorizationTargetDigest.trim()) {
    reasons.push("AUTHORIZATION_TARGET_DIGEST_MISSING");
  } else if (
    !/^[a-f0-9]{16}$/.test(config.authorizationTargetDigest)
  ) {
    reasons.push("AUTHORIZATION_TARGET_DIGEST_INVALID");
  }
  if (!config.accountId.trim()) {
    reasons.push("ACCOUNT_ID_MISSING");
  } else if (!isSafeScalar(config.accountId)) {
    reasons.push("ACCOUNT_ID_INVALID");
  }
  if (!config.region.trim()) {
    reasons.push("REGION_MISSING");
  } else if (!isSafeScalar(config.region)) {
    reasons.push("REGION_INVALID");
  }
  if (!config.bucket.trim()) {
    reasons.push("BUCKET_MISSING");
  } else if (!isSafeScalar(config.bucket)) {
    reasons.push("BUCKET_INVALID");
  }
  if (!config.prefix.trim()) {
    reasons.push("PREFIX_MISSING");
  } else {
    reasons.push(...validatePrefix(config.prefix));
  }
  if (
    config.mode !== "OFFLINE" &&
    config.mode !== "SANDBOX"
  ) {
    reasons.push("MODE_INVALID");
  }
  return [...new Set(reasons)];
}

function targetFromUnknown(
  value: unknown,
): {
  target: TosSandboxClientTarget | null;
  reasons: string[];
} {
  if (!isRecord(value)) {
    return {
      target: null,
      reasons: ["TARGET_STRUCTURE_INVALID"],
    };
  }
  const fields = [
    "providerKind",
    "role",
    "environment",
    "accountId",
    "region",
    "bucket",
    "prefix",
  ] as const;
  const reasons: string[] = [];
  for (const field of fields) {
    if (
      typeof value[field] !== "string" ||
      value[field].length === 0
    ) {
      reasons.push(`TARGET_${field.toUpperCase()}_INVALID`);
    }
  }
  if (reasons.length > 0) {
    return { target: null, reasons };
  }
  return {
    target: {
      providerKind:
        value.providerKind as TosSandboxClientTarget["providerKind"],
      role: value.role as TosSandboxClientTarget["role"],
      environment:
        value.environment as TosSandboxClientTarget["environment"],
      accountId: value.accountId as string,
      region: value.region as string,
      bucket: value.bucket as string,
      prefix: value.prefix as string,
    },
    reasons,
  };
}

function expectedEnvironment(
  mode: TosReadonlyPreflightConfig["mode"],
): TosSandboxClientTarget["environment"] {
  return mode === "SANDBOX" ? "SANDBOX" : "OFFLINE_REPLICA";
}

async function bindClients(input: {
  clients: TosReadonlySandboxClients;
  config: TosReadonlyPreflightConfig;
}): Promise<TosReadonlyPreflightEvidence["targetBindings"]> {
  const reasons: string[] = [];
  if (
    input.clients.qualification === input.clients.web ||
    input.clients.qualification === input.clients.worker ||
    input.clients.web === input.clients.worker
  ) {
    reasons.push("CLIENT_ROLES_NOT_DISTINCT");
    return {
      status: "FAIL",
      validatedTargetDigest: null,
      reasons,
      clients: [],
    };
  }

  const environment = expectedEnvironment(input.config.mode);
  const clients = await Promise.all(
    ROLES.map(async (role) => {
      const prefix = role.toUpperCase();
      const bindingReasons: string[] = [];
      let rawTarget: unknown;
      try {
        rawTarget = await input.clients[role].getTarget();
      } catch {
        return {
          role,
          targetDigest: null,
          matches: false,
          reasons: [`${prefix}_TARGET_UNAVAILABLE`],
        };
      }
      const parsed = targetFromUnknown(rawTarget);
      bindingReasons.push(
        ...parsed.reasons.map(
          (reason) => `${prefix}_${reason}`,
        ),
      );
      const target = parsed.target;
      if (!target) {
        return {
          role,
          targetDigest: null,
          matches: false,
          reasons: bindingReasons,
        };
      }
      if (target.providerKind !== "VOLCENGINE_TOS") {
        bindingReasons.push(
          `${prefix}_TARGET_PROVIDER_MISMATCH`,
        );
      }
      if (target.role !== role) {
        bindingReasons.push(`${prefix}_TARGET_ROLE_MISMATCH`);
      }
      if (target.environment !== environment) {
        bindingReasons.push(
          `${prefix}_TARGET_ENVIRONMENT_MISMATCH`,
        );
      }
      if (target.accountId !== input.config.accountId) {
        bindingReasons.push(
          `${prefix}_TARGET_ACCOUNT_MISMATCH`,
        );
      }
      if (target.region !== input.config.region) {
        bindingReasons.push(
          `${prefix}_TARGET_REGION_MISMATCH`,
        );
      }
      if (target.bucket !== input.config.bucket) {
        bindingReasons.push(
          `${prefix}_TARGET_BUCKET_MISMATCH`,
        );
      }
      if (target.prefix !== input.config.prefix) {
        bindingReasons.push(
          `${prefix}_TARGET_PREFIX_MISMATCH`,
        );
      }
      return {
        role,
        targetDigest: targetDigest(target),
        matches: bindingReasons.length === 0,
        reasons: bindingReasons,
      };
    }),
  );
  for (const binding of clients) {
    reasons.push(...binding.reasons);
  }
  return {
    status:
      reasons.length === 0 &&
      clients.every((binding) => binding.matches)
        ? "PASS"
        : "FAIL",
    validatedTargetDigest: targetDigest(input.config),
    reasons,
    clients,
  };
}

function protocolError(reason: string): Error {
  return new Error(reason);
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

const FIXED_POLICY_PRINCIPAL =
  /^[0-9]{6,32}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
const ACL_PERMISSIONS = new Set<TosReadonlyAclPermission>([
  "READ",
  "READ_NON_LIST",
  "WRITE",
  "READ_ACP",
  "WRITE_ACP",
  "FULL_CONTROL",
]);

function analyzeAllowPrincipal(
  value: unknown,
): "PUBLIC" | "FIXED" | "UNKNOWN" {
  if (!Array.isArray(value) || value.length === 0) {
    return "UNKNOWN";
  }
  let hasPublic = false;
  let hasUnknown = false;
  for (const principal of value) {
    if (principal === "*") {
      hasPublic = true;
    } else if (
      typeof principal !== "string" ||
      !FIXED_POLICY_PRINCIPAL.test(principal)
    ) {
      hasUnknown = true;
    }
  }
  if (hasPublic) {
    return "PUBLIC";
  }
  return hasUnknown ? "UNKNOWN" : "FIXED";
}

function analyzeBucketPolicy(policy: unknown): {
  publicAccess: "NONE" | "PRESENT" | "UNKNOWN";
  statementCount: number | null;
  publicStatementCount: number;
} {
  let parsed = policy;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {
        publicAccess: "UNKNOWN",
        statementCount: null,
        publicStatementCount: 0,
      };
    }
  }
  if (!isRecord(parsed)) {
    return {
      publicAccess: "UNKNOWN",
      statementCount: null,
      publicStatementCount: 0,
    };
  }
  const statements = parsed.Statement;
  if (!Array.isArray(statements)) {
    return {
      publicAccess: "UNKNOWN",
      statementCount: null,
      publicStatementCount: 0,
    };
  }
  let publicStatementCount = 0;
  let unknown = false;
  for (const statement of statements) {
    if (!isRecord(statement)) {
      unknown = true;
      continue;
    }
    if (statement.Effect === "Deny") {
      continue;
    }
    if (statement.Effect !== "Allow") {
      unknown = true;
      continue;
    }
    if (!("Principal" in statement)) {
      unknown = true;
      continue;
    }
    const principal = analyzeAllowPrincipal(
      statement.Principal,
    );
    if (principal === "FIXED") {
      continue;
    }
    if (principal === "UNKNOWN") {
      unknown = true;
      continue;
    }
    if (
      statement.Condition === undefined ||
      (isRecord(statement.Condition) &&
        Object.keys(statement.Condition).length === 0)
    ) {
      publicStatementCount += 1;
    } else {
      /*
       * A wildcard principal with a condition might be bounded by VPC, IP, or
       * access point. The preflight does not claim that arbitrary conditions
       * prove that boundary; missing a reviewed evaluator remains UNKNOWN.
       */
      unknown = true;
    }
  }
  return {
    publicAccess:
      publicStatementCount > 0
        ? "PRESENT"
        : unknown
          ? "UNKNOWN"
          : "NONE",
    statementCount: statements.length,
    publicStatementCount,
  };
}

async function runReadonlyChecks(input: {
  client: TosReadonlySandboxClient;
  config: TosReadonlyPreflightConfig;
}): Promise<TosReadonlyPreflightEvidence["readonlyChecks"]> {
  const reasons: string[] = [];
  const cloudOperationsAttempted: string[] = [];
  const evidence: TosReadonlyPreflightEvidence["readonlyChecks"] = {
    status: "NOT_RUN",
    reasons,
    cloudOperationsAttempted,
    cloudOperationCount: 0,
    mutationCalls: 0,
    headBucket: {
      status: "NOT_RUN",
      httpStatus: null,
    },
    bucketType: {
      status: "NOT_RUN",
      httpStatus: null,
      observed: null,
      ordinary: null,
      regionMatches: null,
    },
    versioning: {
      status: "NOT_RUN",
      observed: null,
    },
    bucketAcl: {
      status: "NOT_RUN",
      httpStatus: null,
      isPrivate: null,
      publicGrantCount: null,
      unknownGrantCount: null,
    },
    bucketPolicy: {
      status: "NOT_RUN",
      httpStatus: null,
      policyPresent: null,
      statementCount: null,
      publicAccess: null,
    },
    publicAccessBlock: {
      status: "NOT_RUN",
      source: null,
      allBlocked: null,
      settings: {
        blockPublicAcls: null,
        ignorePublicAcls: null,
        blockPublicPolicy: null,
        restrictPublicBuckets: null,
      },
    },
    publicAccess: {
      status: "NOT_RUN",
      observed: null,
    },
    dedicatedPrefix: {
      status: "NOT_RUN",
      httpStatus: null,
      inventoryComplete: null,
      objectVersionCount: null,
      deleteMarkerCount: null,
      empty: null,
    },
  };

  cloudOperationsAttempted.push("headBucket");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.headBucket({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError("HEAD result is not an object");
    }
    const statusCode = nonNegativeInteger(raw.statusCode);
    if (statusCode === null) {
      throw protocolError("HEAD status is invalid");
    }
    evidence.headBucket.httpStatus = statusCode;
    evidence.headBucket.status =
      statusCode === 200 ? "PASS" : "FAIL";
    if (statusCode !== 200) {
      reasons.push("BUCKET_UNREACHABLE");
    }
  } catch {
    reasons.push("HEAD_BUCKET_PROTOCOL_ERROR");
    evidence.headBucket.status = "FAIL";
  }

  cloudOperationsAttempted.push("getBucketInfo");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.getBucketInfo({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError("bucket info result is invalid");
    }
    const statusCode = nonNegativeInteger(raw.statusCode);
    if (statusCode === null) {
      throw protocolError("bucket info status is invalid");
    }
    evidence.bucketType.httpStatus = statusCode;
    if (statusCode !== 200) {
      evidence.bucketType.status = "FAIL";
      reasons.push(
        statusCode === 403
          ? "BUCKET_INFO_ACCESS_DENIED"
          : "BUCKET_INFO_UNAVAILABLE",
      );
    } else {
      if (raw.type !== "fns" && raw.type !== "hns") {
        throw protocolError("bucket type is invalid");
      }
      if (
        typeof raw.location !== "string" ||
        raw.location.length === 0
      ) {
        throw protocolError("bucket location is invalid");
      }
      evidence.bucketType.observed = raw.type;
      evidence.bucketType.ordinary = raw.type === "fns";
      evidence.bucketType.regionMatches =
        raw.location === input.config.region;
      if (raw.type !== "fns") {
        reasons.push("BUCKET_TYPE_NOT_FLAT");
      }
      if (raw.location !== input.config.region) {
        reasons.push("BUCKET_INFO_REGION_MISMATCH");
      }
      evidence.bucketType.status =
        raw.type === "fns" &&
        raw.location === input.config.region
          ? "PASS"
          : "FAIL";
    }
  } catch {
    evidence.bucketType.status = "FAIL";
    reasons.push("BUCKET_TYPE_UNKNOWN");
  }

  cloudOperationsAttempted.push("getBucketVersioning");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.getBucketVersioning({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError("versioning result is not an object");
    }
    const status = raw.status;
    if (
      status !== "Enabled" &&
      status !== "Suspended" &&
      status !== "Unversioned"
    ) {
      throw protocolError("versioning status is invalid");
    }
    evidence.versioning.observed = status;
    evidence.versioning.status =
      status === "Enabled" ? "PASS" : "FAIL";
    if (status !== "Enabled") {
      reasons.push("VERSIONING_NOT_ENABLED");
    }
  } catch {
    reasons.push("VERSIONING_PROTOCOL_ERROR");
    evidence.versioning.status = "FAIL";
  }

  cloudOperationsAttempted.push("getBucketAcl");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.getBucketAcl({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError("ACL result is invalid");
    }
    const statusCode = nonNegativeInteger(raw.statusCode);
    if (statusCode === null) {
      throw protocolError("ACL status is invalid");
    }
    evidence.bucketAcl.httpStatus = statusCode;
    if (statusCode !== 200) {
      evidence.bucketAcl.status = "FAIL";
      reasons.push(
        statusCode === 403
          ? "BUCKET_ACL_ACCESS_DENIED"
          : "BUCKET_ACL_UNAVAILABLE",
      );
    } else {
      if (!Array.isArray(raw.grants)) {
        throw protocolError("ACL grants are missing");
      }
      let validGrantCount = 0;
      let publicGrantCount = 0;
      let unknownGrantCount = 0;
      for (const item of raw.grants) {
        if (!isRecord(item)) {
          unknownGrantCount += 1;
          continue;
        }
        const validPermission =
          typeof item.permission === "string" &&
          ACL_PERMISSIONS.has(
            item.permission as TosReadonlyAclPermission,
          );
        const canonicalGrant =
          item.granteeType === "CanonicalUser" &&
          item.canned === null;
        const publicGroupGrant =
          item.granteeType === "Group" &&
          (item.canned === "AllUsers" ||
            item.canned === "AuthenticatedUsers");
        if (
          !validPermission ||
          (!canonicalGrant && !publicGroupGrant)
        ) {
          unknownGrantCount += 1;
          continue;
        }
        validGrantCount += 1;
        if (publicGroupGrant) {
          publicGrantCount += 1;
        }
      }
      evidence.bucketAcl.publicGrantCount =
        publicGrantCount;
      evidence.bucketAcl.unknownGrantCount =
        unknownGrantCount;
      if (raw.grants.length === 0) {
        evidence.bucketAcl.isPrivate = null;
        evidence.bucketAcl.status = "FAIL";
        reasons.push("BUCKET_ACL_EVIDENCE_MISSING");
      } else if (publicGrantCount > 0) {
        evidence.bucketAcl.isPrivate = false;
        evidence.bucketAcl.status = "FAIL";
        reasons.push("BUCKET_ACL_PUBLIC_ACCESS");
      } else if (
        unknownGrantCount > 0 ||
        validGrantCount === 0
      ) {
        evidence.bucketAcl.isPrivate = null;
        evidence.bucketAcl.status = "FAIL";
        reasons.push("BUCKET_ACL_PUBLIC_ACCESS_UNKNOWN");
      } else {
        evidence.bucketAcl.isPrivate = true;
        evidence.bucketAcl.status = "PASS";
      }
    }
  } catch {
    reasons.push("BUCKET_ACL_PROTOCOL_ERROR");
    evidence.bucketAcl.status = "FAIL";
  }

  cloudOperationsAttempted.push("getBucketPolicy");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.getBucketPolicy({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError("bucket policy result is invalid");
    }
    const statusCode = nonNegativeInteger(raw.statusCode);
    if (statusCode === null) {
      throw protocolError("bucket policy status is invalid");
    }
    evidence.bucketPolicy.httpStatus = statusCode;
    if (statusCode === 404) {
      if (
        raw.errorCode === "NoSuchBucketPolicy" &&
        raw.policy === null
      ) {
        evidence.bucketPolicy.policyPresent = false;
        evidence.bucketPolicy.statementCount = 0;
        evidence.bucketPolicy.publicAccess = "NONE";
        evidence.bucketPolicy.status = "PASS";
      } else {
        evidence.bucketPolicy.policyPresent = null;
        evidence.bucketPolicy.statementCount = null;
        evidence.bucketPolicy.publicAccess = "UNKNOWN";
        evidence.bucketPolicy.status = "FAIL";
        reasons.push(
          "BUCKET_POLICY_MISSING_EVIDENCE_UNKNOWN",
        );
      }
    } else if (statusCode === 200) {
      const analysis = analyzeBucketPolicy(raw.policy);
      evidence.bucketPolicy.policyPresent = true;
      evidence.bucketPolicy.statementCount =
        analysis.statementCount;
      evidence.bucketPolicy.publicAccess =
        analysis.publicAccess;
      if (analysis.publicAccess === "PRESENT") {
        evidence.bucketPolicy.status = "FAIL";
        reasons.push("BUCKET_POLICY_PUBLIC_ACCESS");
      } else if (analysis.publicAccess === "UNKNOWN") {
        evidence.bucketPolicy.status = "FAIL";
        reasons.push("BUCKET_POLICY_PUBLIC_ACCESS_UNKNOWN");
      } else {
        evidence.bucketPolicy.status = "PASS";
      }
    } else {
      evidence.bucketPolicy.status = "FAIL";
      evidence.bucketPolicy.publicAccess = "UNKNOWN";
      reasons.push(
        statusCode === 403
          ? "BUCKET_POLICY_ACCESS_DENIED"
          : "BUCKET_POLICY_UNAVAILABLE",
      );
    }
  } catch {
    evidence.bucketPolicy.status = "FAIL";
    reasons.push("BUCKET_POLICY_PROTOCOL_ERROR");
  }

  cloudOperationsAttempted.push("getPublicAccessBlock");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.getPublicAccessBlock({
      bucket: input.config.bucket,
    });
    if (!isRecord(raw)) {
      throw protocolError(
        "public access block result is invalid",
      );
    }
    if (raw.status !== "AVAILABLE") {
      evidence.publicAccessBlock.status = "FAIL";
      reasons.push(
        raw.status === "DENIED"
          ? "PUBLIC_ACCESS_BLOCK_ACCESS_DENIED"
          : "PUBLIC_ACCESS_STATE_UNKNOWN",
      );
    } else {
      if (
        raw.source !== "OFFICIAL_READ_API" ||
        raw.httpStatus !== 200 ||
        !isRecord(raw.settings)
      ) {
        throw protocolError(
          "public access block evidence is invalid",
        );
      }
      const settingNames = [
        "blockPublicAcls",
        "ignorePublicAcls",
        "blockPublicPolicy",
        "restrictPublicBuckets",
      ] as const;
      const settings = {
        blockPublicAcls: false,
        ignorePublicAcls: false,
        blockPublicPolicy: false,
        restrictPublicBuckets: false,
      };
      for (const settingName of settingNames) {
        const value = raw.settings[settingName];
        if (typeof value !== "boolean") {
          throw protocolError(
            `public access setting ${settingName} is invalid`,
          );
        }
        settings[settingName] = value;
      }
      evidence.publicAccessBlock.source =
        "OFFICIAL_READ_API";
      evidence.publicAccessBlock.settings = settings;
      evidence.publicAccessBlock.allBlocked =
        settingNames.every((name) => settings[name]);
      evidence.publicAccessBlock.status =
        evidence.publicAccessBlock.allBlocked
          ? "PASS"
          : "FAIL";
      if (!evidence.publicAccessBlock.allBlocked) {
        reasons.push(
          "PUBLIC_ACCESS_PROTECTION_INCOMPLETE",
        );
      }
    }
  } catch {
    evidence.publicAccessBlock.status = "FAIL";
    reasons.push("PUBLIC_ACCESS_STATE_UNKNOWN");
  }

  cloudOperationsAttempted.push("listObjectVersions");
  evidence.cloudOperationCount += 1;
  try {
    const raw = await input.client.listObjectVersions({
      prefix: input.config.prefix,
    });
    if (
      !isRecord(raw) ||
      typeof raw.isComplete !== "boolean" ||
      !Array.isArray(raw.versions)
    ) {
      throw protocolError("inventory result is invalid");
    }
    const statusCode = nonNegativeInteger(raw.statusCode);
    if (statusCode === null) {
      throw protocolError("inventory status is invalid");
    }
    const versions: TosReadonlyPrefixVersion[] = [];
    for (const item of raw.versions) {
      if (
        !isRecord(item) ||
        typeof item.key !== "string" ||
        typeof item.versionId !== "string" ||
        typeof item.isDeleteMarker !== "boolean"
      ) {
        throw protocolError("inventory entry is invalid");
      }
      versions.push({
        key: item.key,
        versionId: item.versionId,
        isDeleteMarker: item.isDeleteMarker,
      });
    }
    const deleteMarkerCount = versions.filter(
      (version) => version.isDeleteMarker,
    ).length;
    const objectVersionCount =
      versions.length - deleteMarkerCount;
    evidence.dedicatedPrefix.httpStatus = statusCode;
    evidence.dedicatedPrefix.inventoryComplete =
      raw.isComplete;
    evidence.dedicatedPrefix.objectVersionCount =
      objectVersionCount;
    evidence.dedicatedPrefix.deleteMarkerCount =
      deleteMarkerCount;
    evidence.dedicatedPrefix.empty =
      versions.length === 0;
    if (statusCode !== 200) {
      evidence.dedicatedPrefix.status = "FAIL";
      reasons.push("PREFIX_INVENTORY_UNAVAILABLE");
    } else if (!raw.isComplete) {
      evidence.dedicatedPrefix.status = "FAIL";
      reasons.push("PREFIX_INVENTORY_INCOMPLETE");
    } else if (
      versions.some(
        (version) =>
          !version.key.startsWith(input.config.prefix),
      )
    ) {
      evidence.dedicatedPrefix.status = "FAIL";
      reasons.push("PREFIX_INVENTORY_OUT_OF_SCOPE");
    } else if (versions.length > 0) {
      evidence.dedicatedPrefix.status = "FAIL";
      reasons.push("PREFIX_NOT_EMPTY");
    } else {
      evidence.dedicatedPrefix.status = "PASS";
    }
  } catch {
    reasons.push("PREFIX_INVENTORY_PROTOCOL_ERROR");
    evidence.dedicatedPrefix.status = "FAIL";
  }

  if (
    (evidence.bucketAcl.publicGrantCount ?? 0) > 0 ||
    evidence.bucketPolicy.publicAccess === "PRESENT"
  ) {
    evidence.publicAccess = {
      status: "FAIL",
      observed: "PUBLIC",
    };
  } else if (
    evidence.bucketAcl.status === "PASS" &&
    evidence.bucketPolicy.status === "PASS"
  ) {
    evidence.publicAccess = {
      status: "PASS",
      observed: "PRIVATE",
    };
  } else {
    evidence.publicAccess = {
      status: "FAIL",
      observed: "UNKNOWN",
    };
  }

  evidence.status =
    reasons.length === 0 ? "PASS" : "FAIL";
  return evidence;
}

export async function runTosReadonlyPreflight(input: {
  config: TosReadonlyPreflightConfig;
  clients: TosReadonlySandboxClients;
}): Promise<TosReadonlyPreflightEvidence> {
  const snapshot = snapshotInput(input);
  const config = snapshot.config;
  const configReasons =
    validateTosReadonlyPreflightConfig(config);
  const authorizationTargetMismatch =
    configReasons.length === 0 &&
    config.authorizationTargetDigest !==
      targetDigest(config);
  if (authorizationTargetMismatch) {
    configReasons.push("AUTHORIZATION_TARGET_MISMATCH");
  }

  const base: TosReadonlyPreflightEvidence = {
    provider: "VOLCENGINE_TOS",
    mode: config.mode,
    status: "NOT_RUN",
    authorizationRefDigest: config.authorizationRef
      ? digest(
          "authorization-ref",
          config.authorizationRef,
        )
      : null,
    targetDigest:
      config.accountId &&
      config.region &&
      config.bucket &&
      config.prefix
        ? targetDigest(config)
        : null,
    accountDigest: config.accountId
      ? digest("account", config.accountId)
      : null,
    region: config.region || null,
    bucketDigest: config.bucket
      ? digest("bucket", config.bucket)
      : null,
    prefixDigest: config.prefix
      ? digest("prefix", config.prefix)
      : null,
    configValidation: {
      status:
        configReasons.length === 0 ? "PASS" : "FAIL",
      reasons: configReasons,
    },
    targetBindings: {
      status: "NOT_RUN",
      validatedTargetDigest: null,
      reasons: [],
      clients: [],
    },
    readonlyChecks: {
      status: "NOT_RUN",
      reasons: [],
      cloudOperationsAttempted: [],
      cloudOperationCount: 0,
      mutationCalls: 0,
      headBucket: {
        status: "NOT_RUN",
        httpStatus: null,
      },
      bucketType: {
        status: "NOT_RUN",
        httpStatus: null,
        observed: null,
        ordinary: null,
        regionMatches: null,
      },
      versioning: {
        status: "NOT_RUN",
        observed: null,
      },
      bucketAcl: {
        status: "NOT_RUN",
        httpStatus: null,
        isPrivate: null,
        publicGrantCount: null,
        unknownGrantCount: null,
      },
      bucketPolicy: {
        status: "NOT_RUN",
        httpStatus: null,
        policyPresent: null,
        statementCount: null,
        publicAccess: null,
      },
      publicAccessBlock: {
        status: "NOT_RUN",
        source: null,
        allBlocked: null,
        settings: {
          blockPublicAcls: null,
          ignorePublicAcls: null,
          blockPublicPolicy: null,
          restrictPublicBuckets: null,
        },
      },
      publicAccess: {
        status: "NOT_RUN",
        observed: null,
      },
      dedicatedPrefix: {
        status: "NOT_RUN",
        httpStatus: null,
        inventoryComplete: null,
        objectVersionCount: null,
        deleteMarkerCount: null,
        empty: null,
      },
    },
    sandboxState: {
      realSandbox: "NOT_RUN",
      realProviderQualification: "NOT_VERIFIED",
      productionAdmission: "OBJECT_STORAGE_REQUIRED",
    },
    secretPolicy: {
      credentialsLoaded: false,
      credentialsStored: false,
      rawIdentifiersStored: false,
    },
  };
  if (configReasons.length > 0) {
    base.status = "FAIL";
    return base;
  }

  base.targetBindings = await bindClients({
    clients: snapshot.clients,
    config,
  });
  if (base.targetBindings.status !== "PASS") {
    base.status = "FAIL";
    return base;
  }

  base.readonlyChecks = await runReadonlyChecks({
    client: snapshot.clients.qualification,
    config,
  });
  base.status =
    base.readonlyChecks.status === "PASS"
      ? "PASS"
      : "FAIL";
  return base;
}
