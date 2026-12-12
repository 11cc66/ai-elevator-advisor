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

/*
 * This deliberately exposes only read operations. The existing reviewed
 * TosSandboxClient is structurally compatible, while this preflight cannot
 * invoke write, discovery-by-key, association, or destructive methods.
 */
export interface TosReadonlySandboxClient {
  getTarget(): Promise<TosSandboxClientTarget>;
  headBucket(input: { bucket: string }): Promise<{
    statusCode: number;
  }>;
  getBucketVersioning(input: { bucket: string }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }>;
  getBucketAcl(input: { bucket: string }): Promise<{
    isPrivate: boolean;
  }>;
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
      isPrivate: boolean | null;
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

function validatePrefix(prefix: string): string[] {
  const reasons: string[] = [];
  if (!prefix.startsWith("tos-sandbox-r1/")) {
    reasons.push("PREFIX_NOT_AUTHORIZED");
  }
  if (!prefix.endsWith("/")) {
    reasons.push("PREFIX_NOT_DIRECTORY_LIKE");
  }
  if (prefix.length > 256) {
    reasons.push("PREFIX_TOO_LONG");
  }
  if (
    prefix.includes("..") ||
    prefix.includes("//") ||
    /[\\\u0000-\u001f\u007f]/.test(prefix)
  ) {
    reasons.push("PREFIX_UNSAFE");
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
    versioning: {
      status: "NOT_RUN",
      observed: null,
    },
    bucketAcl: {
      status: "NOT_RUN",
      isPrivate: null,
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
    if (
      !isRecord(raw) ||
      typeof raw.isPrivate !== "boolean"
    ) {
      throw protocolError("ACL result is invalid");
    }
    evidence.bucketAcl.isPrivate = raw.isPrivate;
    evidence.bucketAcl.status =
      raw.isPrivate ? "PASS" : "FAIL";
    if (!raw.isPrivate) {
      reasons.push("BUCKET_NOT_PRIVATE");
    }
  } catch {
    reasons.push("BUCKET_ACL_PROTOCOL_ERROR");
    evidence.bucketAcl.status = "FAIL";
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

  evidence.status =
    reasons.length === 0 ? "PASS" : "FAIL";
  return evidence;
}

export async function runTosReadonlyPreflight(input: {
  config: TosReadonlyPreflightConfig;
  clients: TosReadonlySandboxClients;
}): Promise<TosReadonlyPreflightEvidence> {
  const configReasons =
    validateTosReadonlyPreflightConfig(input.config);
  const authorizationTargetMismatch =
    configReasons.length === 0 &&
    input.config.authorizationTargetDigest !==
      targetDigest(input.config);
  if (authorizationTargetMismatch) {
    configReasons.push("AUTHORIZATION_TARGET_MISMATCH");
  }

  const base: TosReadonlyPreflightEvidence = {
    provider: "VOLCENGINE_TOS",
    mode: input.config.mode,
    status: "NOT_RUN",
    authorizationRefDigest: input.config.authorizationRef
      ? digest(
          "authorization-ref",
          input.config.authorizationRef,
        )
      : null,
    targetDigest:
      input.config.accountId &&
      input.config.region &&
      input.config.bucket &&
      input.config.prefix
        ? targetDigest(input.config)
        : null,
    accountDigest: input.config.accountId
      ? digest("account", input.config.accountId)
      : null,
    region: input.config.region || null,
    bucketDigest: input.config.bucket
      ? digest("bucket", input.config.bucket)
      : null,
    prefixDigest: input.config.prefix
      ? digest("prefix", input.config.prefix)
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
      versioning: {
        status: "NOT_RUN",
        observed: null,
      },
      bucketAcl: {
        status: "NOT_RUN",
        isPrivate: null,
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
    clients: input.clients,
    config: input.config,
  });
  if (base.targetBindings.status !== "PASS") {
    base.status = "FAIL";
    return base;
  }

  base.readonlyChecks = await runReadonlyChecks({
    client: input.clients.qualification,
    config: input.config,
  });
  base.status =
    base.readonlyChecks.status === "PASS"
      ? "PASS"
      : "FAIL";
  return base;
}
