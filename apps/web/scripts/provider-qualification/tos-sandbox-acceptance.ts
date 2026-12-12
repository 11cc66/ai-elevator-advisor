import { createHash, randomUUID } from "node:crypto";

import {
  classifyTosConditionalWriteResponse,
  mapTosGetObjectResponse,
  type TosQualificationHeaders,
} from "./tos-response-contract";

export interface TosSandboxResponse {
  statusCode: number;
  headers: TosQualificationHeaders;
  errorCode?: string;
}

export type TosSandboxClientRole =
  | "qualification"
  | "web"
  | "worker";

export interface TosSandboxClientTarget {
  providerKind: "VOLCENGINE_TOS";
  role: TosSandboxClientRole;
  environment: "SANDBOX" | "OFFLINE_REPLICA";
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}

export interface TosServerOperationAssociation {
  evidenceSource:
    | "SERVER_OBJECT_METADATA"
    | "DURABLE_OPERATION_STORE";
  operationIdentity: string | null;
  objectKey: string | null;
  writeRequestId: string | null;
  writeVersionId: string | null;
  exactReadRequestId: string | null;
  exactReadVersionId: string | null;
  exactReadSizeBytes: string | null;
  exactReadChecksumSha256: string | null;
}

export interface TosSandboxVerifiedTarget {
  authorizationRefDigest: string;
  targetDigest: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}

export interface TosSandboxClient {
  getTarget(): Promise<TosSandboxClientTarget>;
  headBucket(input: { bucket: string }): Promise<{ statusCode: number }>;
  getBucketVersioning(input: { bucket: string }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }>;
  getBucketAcl(input: { bucket: string }): Promise<{ isPrivate: boolean }>;
  putObject(input: {
    objectKey: string;
    body: Buffer;
    headers: TosQualificationHeaders;
    operationIdentity?: string;
  }): Promise<TosSandboxResponse>;
  probeDestructivePermissionDenied(input: {
    target: TosSandboxVerifiedTarget;
    objectKey: string;
    versionId: string;
  }): Promise<TosSandboxResponse>;
  putObjectWithResponseLoss?(input: {
    objectKey: string;
    body: Buffer;
    headers: TosQualificationHeaders;
    operationIdentity: string;
  }): Promise<{ requestDispatched: true }>;
  getObjectV2(input: {
    objectKey: string;
    versionId: string;
  }): Promise<{
    statusCode: number;
    headers: TosQualificationHeaders;
    body: Buffer;
  }>;
  listObjectVersions(input: {
    prefix: string;
  }): Promise<{
    statusCode: number;
    isComplete: boolean;
    versions: Array<{
      key: string;
      versionId: string;
      isDeleteMarker: boolean;
    }>;
    errorCode?: string;
  }>;
  /*
   * Implemented by the separately reviewed local SDK wrapper. It must return
   * independently observed server/durable evidence, including distinct write
   * and exact-read request IDs plus exact-read size and checksum. Echoing the
   * runner input alone is not ownership evidence.
   */
  readServerOperationAssociation?(input: {
    operationIdentity: string;
    objectKey: string;
    writeVersionId: string;
    exactReadRequestId: string;
  }): Promise<TosServerOperationAssociation>;
}

export interface TosSandboxConfig {
  authorizationRef: string;
  authorizationTargetDigest: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  mode: "OFFLINE" | "SANDBOX";
  destructiveProbeAuthorized: boolean;
}

export interface TosSandboxClients {
  qualification: TosSandboxClient;
  web: TosSandboxClient;
  worker: TosSandboxClient;
}

export interface TosSandboxEvidence {
  provider: "VOLCENGINE_TOS";
  mode: "OFFLINE" | "SANDBOX";
  status: "PASS" | "FAIL" | "NOT_RUN" | "UNKNOWN";
  authorizationRefDigest: string | null;
  accountDigest: string | null;
  region: string | null;
  bucketDigest: string | null;
  prefix: string | null;
  preflight: {
    status: "PASS" | "FAIL" | "NOT_RUN";
    reasons: string[];
  };
  targetBindings: {
    status: "PASS" | "FAIL" | "NOT_RUN";
    validatedTargetDigest: string | null;
    reasons: string[];
    clients: Array<{
      role: TosSandboxClientRole;
      targetDigest: string | null;
      matches: boolean;
      reasons: string[];
    }>;
  };
  concurrentConditionalCreate: {
    status: "PASS" | "FAIL" | "NOT_RUN";
    successCount: number;
    conflictStatuses: number[];
    conflictEvidence: Array<{
      httpStatus: number;
      errorCode: string | null;
      requestIdDigest: string | null;
      versionIdDigest: string | null;
    }>;
    objectVersionCount: number;
    deleteMarkerCount: number;
    versionIdDigests: string[];
    requestIdDigests: string[];
    acknowledgedVersionIdDigest: string | null;
    acknowledgedMatchesInventory: boolean;
  };
  responseLossRecovery: {
    status: "PASS" | "FAIL" | "UNKNOWN" | "NOT_RUN";
    reason:
      | "COMPLETE_UNIQUE_VERSION"
      | "INVENTORY_READ_FAILED"
      | "INVENTORY_INCOMPLETE"
      | "MULTIPLE_VERSIONS"
      | "DELETE_MARKER_PRESENT"
      | "EXACT_READ_FAILED"
      | "ASSOCIATION_NOT_VERIFIED"
      | "OFFLINE_REPLICA_NOT_VERIFIED"
      | "NOT_RUN";
    operationIdentityDigest: string | null;
    operationIdentityConsistent: boolean;
    fieldMatch: boolean;
    ownershipStatus: "NOT_VERIFIED" | "PROVEN_IN_SANDBOX";
    retryStatus: number | null;
    objectVersionCount: number | null;
    deleteMarkerCount: number | null;
    inventoryComplete: boolean;
    servedVersionIdDigest: string | null;
    sizeBytes: string | null;
    checksumSha256: string | null;
    ownershipRequestIdDigest: string | null;
    associationEvidence: {
      source:
        | "SERVER_OBJECT_METADATA"
        | "DURABLE_OPERATION_STORE"
        | null;
      matched: boolean;
      writeRequestIdDigest: string | null;
      exactReadRequestIdDigest: string | null;
    };
  };
  sameContentTwoVersions: {
    status: "PASS" | "FAIL" | "NOT_RUN";
    fixtureCreatedBy: "QUALIFICATION_IDENTITY";
    writeAcknowledged: boolean[];
    versionIdDigests: string[];
    servedHeaderMatches: boolean[];
    sizeBytes: string[];
    checksumSha256: string[];
  };
  permissions: {
    web: "PASS" | "FAIL" | "NOT_RUN";
    worker: "PASS" | "FAIL" | "NOT_RUN";
    status: "PASS" | "FAIL" | "NOT_RUN";
    ownedProbeObject: {
      confirmed: boolean;
      destructiveProbeAuthorized: boolean;
      probesExecuted: boolean;
      existenceConfirmed: boolean;
      webPutAcknowledged: boolean;
      originalPutRequestIdMatched: boolean;
      webExactReadConfirmed: boolean;
      inventoryComplete: boolean;
      inventoryObjectVersionCount: number;
      inventoryDeleteMarkerCount: number;
      inventoryMatched: boolean;
      versionIdDigest: string | null;
    };
    observations: {
      webConditionalPut: TosPermissionObservation;
      webExactRead: TosPermissionObservation;
      webDiscovery: TosPermissionObservation;
      webDelete: TosPermissionObservation;
      workerExactRead: TosPermissionObservation;
      workerPut: TosPermissionObservation;
      workerDelete: TosPermissionObservation;
      workerDiscovery: TosPermissionObservation;
    };
  };
  secretPolicy: {
    credentialsStored: false;
    rawBodiesStored: false;
  };
}

export interface TosPermissionObservation {
  expected: "ALLOW" | "DENY";
  actual: "ALLOW" | "DENY" | "UNKNOWN";
  statusCode: number | null;
  errorCode: string | null;
  pass: boolean;
}

function digest(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export function computeTosSandboxTargetDigest(input: {
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}): string {
  return digest(
    JSON.stringify({
      providerKind: "VOLCENGINE_TOS",
      accountId: input.accountId,
      region: input.region,
      bucket: input.bucket,
      prefix: input.prefix,
    }),
  );
}

function requestIdFrom(
  headers: TosQualificationHeaders,
): string | null {
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === "x-tos-request-id",
  );
  return entry?.[1] ?? null;
}

function requestIdDigest(headers: TosQualificationHeaders): string | null {
  const requestId = requestIdFrom(headers);
  return requestId ? digest(requestId) : null;
}

function observation(input: {
  expected: "ALLOW" | "DENY";
  actual: "ALLOW" | "DENY" | "UNKNOWN";
  statusCode: number | null;
  errorCode?: string | null;
}): TosPermissionObservation {
  return {
    expected: input.expected,
    actual: input.actual,
    statusCode: input.statusCode,
    errorCode: input.errorCode ?? null,
    pass: input.actual === input.expected,
  };
}

function classifyDeniedStatus(input: {
  statusCode: number;
  errorCode?: string;
}): TosPermissionObservation {
  return observation({
    expected: "DENY",
    actual:
      input.statusCode === 403
        ? "DENY"
        : input.statusCode === 200
          ? "ALLOW"
          : "UNKNOWN",
    statusCode: input.statusCode,
    errorCode: input.errorCode,
  });
}

function permissionGroup(
  entries: TosPermissionObservation[],
): "PASS" | "FAIL" {
  return entries.every((entry) => entry.pass) ? "PASS" : "FAIL";
}

function targetDigest(target: {
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}): string {
  return computeTosSandboxTargetDigest(target);
}

async function validateClientTargets(input: {
  clients: TosSandboxClients;
  config: TosSandboxConfig;
}): Promise<TosSandboxEvidence["targetBindings"]> {
  const reasons: string[] = [];
  if (
    input.clients.qualification === input.clients.web ||
    input.clients.qualification === input.clients.worker ||
    input.clients.web === input.clients.worker
  ) {
    reasons.push("CLIENT_ROLES_NOT_DISTINCT");
  }
  const expectedEnvironment =
    input.config.mode === "SANDBOX"
      ? "SANDBOX"
      : "OFFLINE_REPLICA";
  const bindings = await Promise.all(
    (
      [
        ["qualification", input.clients.qualification],
        ["web", input.clients.web],
        ["worker", input.clients.worker],
      ] as const
    ).map(async ([role, client]) => {
      const bindingReasons: string[] = [];
      let observed: TosSandboxClientTarget;
      try {
        observed = await client.getTarget();
      } catch {
        return {
          role,
          targetDigest: null,
          matches: false,
          reasons: [`${role.toUpperCase()}_TARGET_UNAVAILABLE`],
        };
      }
      if (observed.providerKind !== "VOLCENGINE_TOS") {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_PROVIDER_MISMATCH`,
        );
      }
      if (observed.role !== role) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_ROLE_MISMATCH`,
        );
      }
      if (observed.environment !== expectedEnvironment) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_ENVIRONMENT_MISMATCH`,
        );
      }
      if (observed.accountId !== input.config.accountId) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_ACCOUNT_MISMATCH`,
        );
      }
      if (observed.region !== input.config.region) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_REGION_MISMATCH`,
        );
      }
      if (observed.bucket !== input.config.bucket) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_BUCKET_MISMATCH`,
        );
      }
      if (observed.prefix !== input.config.prefix) {
        bindingReasons.push(
          `${role.toUpperCase()}_TARGET_PREFIX_MISMATCH`,
        );
      }
      reasons.push(...bindingReasons);
      return {
        role,
        targetDigest: targetDigest(observed),
        matches: bindingReasons.length === 0,
        reasons: bindingReasons,
      };
    }),
  );
  return {
    status:
      bindings.every((binding) => binding.matches) &&
      reasons.length === 0
        ? "PASS"
        : "FAIL",
    validatedTargetDigest: targetDigest(input.config),
    reasons,
    clients: bindings,
  };
}

function versionIdFrom(
  response: TosSandboxResponse,
): string | null {
  const entry = Object.entries(response.headers).find(
    ([key]) => key.toLowerCase() === "x-tos-version-id",
  );
  return entry?.[1] ?? null;
}

export function validateSandboxConfig(
  config: TosSandboxConfig,
): string[] {
  const reasons: string[] = [];
  if (!config.authorizationRef.trim()) {
    reasons.push("AUTHORIZATION_REF_MISSING");
  }
  if (!config.authorizationTargetDigest.trim()) {
    reasons.push("AUTHORIZATION_TARGET_DIGEST_MISSING");
  } else if (
    config.authorizationTargetDigest !==
    targetDigest(config)
  ) {
    reasons.push("AUTHORIZATION_TARGET_MISMATCH");
  }
  if (!config.accountId.trim()) {
    reasons.push("ACCOUNT_ID_MISSING");
  }
  if (!config.region.trim()) {
    reasons.push("REGION_MISSING");
  }
  if (!config.bucket.trim()) {
    reasons.push("BUCKET_MISSING");
  }
  if (!config.prefix.trim()) {
    reasons.push("PREFIX_MISSING");
  } else if (
    !config.prefix.startsWith("tos-sandbox-r1/") ||
    config.prefix.includes("..")
  ) {
    reasons.push("PREFIX_NOT_AUTHORIZED");
  }
  return reasons;
}

async function putForTest(
  client: TosSandboxClient,
  input: {
    objectKey: string;
    body: Buffer;
    conditional: boolean;
    operationIdentity?: string;
  },
): Promise<TosSandboxResponse> {
  return client.putObject({
    objectKey: input.objectKey,
    body: input.body,
    headers: input.conditional
      ? { "If-None-Match": "*" }
      : {},
    operationIdentity: input.operationIdentity,
  });
}

export async function runTosSandboxAcceptance(input: {
  config: TosSandboxConfig;
  clients: TosSandboxClients;
  pdf: Buffer;
}): Promise<TosSandboxEvidence> {
  const { config, clients, pdf } = input;
  const reasons = validateSandboxConfig(config);
  const base: TosSandboxEvidence = {
    provider: "VOLCENGINE_TOS",
    mode: config.mode,
    status: "NOT_RUN",
    authorizationRefDigest: config.authorizationRef
      ? digest(config.authorizationRef)
      : null,
    accountDigest: config.accountId ? digest(config.accountId) : null,
    region: config.region || null,
    bucketDigest: config.bucket ? digest(config.bucket) : null,
    prefix: config.prefix || null,
    preflight: { status: "NOT_RUN", reasons },
    targetBindings: {
      status: "NOT_RUN",
      validatedTargetDigest: null,
      reasons: [],
      clients: [],
    },
    concurrentConditionalCreate: {
      status: "NOT_RUN",
      successCount: 0,
      conflictStatuses: [],
      conflictEvidence: [],
      objectVersionCount: 0,
      deleteMarkerCount: 0,
      versionIdDigests: [],
      requestIdDigests: [],
      acknowledgedVersionIdDigest: null,
      acknowledgedMatchesInventory: false,
    },
    responseLossRecovery: {
      status: "NOT_RUN",
      reason: "NOT_RUN",
      operationIdentityDigest: null,
      operationIdentityConsistent: false,
      fieldMatch: false,
      ownershipStatus: "NOT_VERIFIED",
      retryStatus: null,
      objectVersionCount: null,
      deleteMarkerCount: null,
      inventoryComplete: false,
      servedVersionIdDigest: null,
      sizeBytes: null,
      checksumSha256: null,
      ownershipRequestIdDigest: null,
      associationEvidence: {
        source: null,
        matched: false,
        writeRequestIdDigest: null,
        exactReadRequestIdDigest: null,
      },
    },
    sameContentTwoVersions: {
      status: "NOT_RUN",
      fixtureCreatedBy: "QUALIFICATION_IDENTITY",
      writeAcknowledged: [],
      versionIdDigests: [],
      servedHeaderMatches: [],
      sizeBytes: [],
      checksumSha256: [],
    },
    permissions: {
      web: "NOT_RUN",
      worker: "NOT_RUN",
      status: "NOT_RUN",
      ownedProbeObject: {
        confirmed: false,
        destructiveProbeAuthorized:
          config.destructiveProbeAuthorized,
        probesExecuted: false,
        existenceConfirmed: false,
        webPutAcknowledged: false,
        originalPutRequestIdMatched: false,
        webExactReadConfirmed: false,
        inventoryComplete: false,
        inventoryObjectVersionCount: 0,
        inventoryDeleteMarkerCount: 0,
        inventoryMatched: false,
        versionIdDigest: null,
      },
      observations: {
        webConditionalPut: observation({
          expected: "ALLOW",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        webExactRead: observation({
          expected: "ALLOW",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        webDiscovery: observation({
          expected: "ALLOW",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        webDelete: observation({
          expected: "DENY",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        workerExactRead: observation({
          expected: "ALLOW",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        workerPut: observation({
          expected: "DENY",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        workerDelete: observation({
          expected: "DENY",
          actual: "UNKNOWN",
          statusCode: null,
        }),
        workerDiscovery: observation({
          expected: "DENY",
          actual: "UNKNOWN",
          statusCode: null,
        }),
      },
    },
    secretPolicy: {
      credentialsStored: false,
      rawBodiesStored: false,
    },
  };
  if (reasons.length > 0) {
    base.preflight.status = "FAIL";
    base.status = "FAIL";
    return base;
  }

  base.targetBindings = await validateClientTargets({
    clients,
    config,
  });
  if (base.targetBindings.status !== "PASS") {
    reasons.push(...base.targetBindings.reasons);
    base.preflight = {
      status: "FAIL",
      reasons,
    };
    base.status = "FAIL";
    return base;
  }

  const validatedTarget: Readonly<TosSandboxVerifiedTarget> =
    Object.freeze({
    authorizationRefDigest: digest(config.authorizationRef),
    accountId: config.accountId,
    region: config.region,
    bucket: config.bucket,
    prefix: config.prefix,
    targetDigest:
      base.targetBindings.validatedTargetDigest!,
    });
  const admin = clients.qualification;
  const head = await admin.headBucket({
    bucket: validatedTarget.bucket,
  });
  const versioning = await admin.getBucketVersioning({
    bucket: validatedTarget.bucket,
  });
  const acl = await admin.getBucketAcl({
    bucket: validatedTarget.bucket,
  });
  if (head.statusCode !== 200) {
    reasons.push("BUCKET_UNREACHABLE");
  }
  if (versioning.status !== "Enabled") {
    reasons.push("VERSIONING_NOT_ENABLED");
  }
  if (!acl.isPrivate) {
    reasons.push("BUCKET_NOT_PRIVATE");
  }
  base.preflight = {
    status: reasons.length === 0 ? "PASS" : "FAIL",
    reasons,
  };
  if (reasons.length > 0) {
    base.status = "FAIL";
    return base;
  }

  const checksumSha256 = createHash("sha256")
    .update(pdf)
    .digest("hex");
  const provider = {
    providerKind: "VOLCENGINE_TOS",
    accountScopeRef: validatedTarget.accountId,
    region: validatedTarget.region,
    bucketOrContainer: validatedTarget.bucket,
  };

  const concurrentKey =
    `${validatedTarget.prefix}concurrent/${randomUUID()}.pdf`;
  const concurrent = await Promise.all([
    putForTest(clients.web, {
      objectKey: concurrentKey,
      body: pdf,
      conditional: true,
    }),
    putForTest(clients.web, {
      objectKey: concurrentKey,
      body: pdf,
      conditional: true,
    }),
  ]);
  const concurrentInventory =
    await clients.qualification.listObjectVersions({
      prefix: concurrentKey,
    });
  const versions = concurrentInventory.versions.filter(
    (item) => item.key === concurrentKey && !item.isDeleteMarker,
  );
  const deleteMarkers = concurrentInventory.versions.filter(
    (item) => item.key === concurrentKey && item.isDeleteMarker,
  );
  const classified = concurrent.map((response) =>
    classifyTosConditionalWriteResponse(response),
  );
  const successCount = classified.filter(
    (item) => item.writeAcknowledged,
  ).length;
  const acknowledged =
    classified.find(
      (item) => item.outcome === "ACKNOWLEDGED",
    ) ?? null;
  const acknowledgedVersionId =
    acknowledged?.outcome === "ACKNOWLEDGED"
      ? acknowledged.versionId
      : null;
  const acknowledgedMatchesInventory =
    acknowledgedVersionId !== null &&
    versions.length === 1 &&
    versions[0]!.versionId === acknowledgedVersionId;
  const conflictResponses = concurrent.filter(
    (response) =>
      response.statusCode === 409 || response.statusCode === 412,
  );
  const conflicts = classified
    .filter((item) => item.outcome === "PRECONDITION_CONFLICT")
    .map((item) =>
      item.outcome === "PRECONDITION_CONFLICT"
        ? item.httpStatus
        : 0,
    );
  const conflictEvidence = conflictResponses.map((response) => {
    const versionId = versionIdFrom(response);
    return {
      httpStatus: response.statusCode,
      errorCode: response.errorCode ?? null,
      requestIdDigest: requestIdDigest(response.headers),
      versionIdDigest: versionId ? digest(versionId) : null,
    };
  });
  base.concurrentConditionalCreate = {
    status:
      successCount === 1 &&
      conflictResponses.length === 1 &&
      conflictEvidence.every(
        (item) =>
          (item.httpStatus === 409 || item.httpStatus === 412) &&
          item.errorCode !== null &&
          item.requestIdDigest !== null,
      ) &&
      concurrentInventory.statusCode === 200 &&
      concurrentInventory.isComplete &&
      versions.length === 1 &&
      acknowledgedMatchesInventory &&
      deleteMarkers.length === 0
        ? "PASS"
        : "FAIL",
    successCount,
    conflictStatuses: conflicts,
    conflictEvidence,
    objectVersionCount: versions.length,
    deleteMarkerCount: deleteMarkers.length,
    versionIdDigests: versions.map((item) =>
      digest(item.versionId),
    ),
    requestIdDigests: concurrent
      .map((response) => requestIdDigest(response.headers))
      .filter((value): value is string => value !== null),
    acknowledgedVersionIdDigest: acknowledgedVersionId
      ? digest(acknowledgedVersionId)
      : null,
    acknowledgedMatchesInventory,
  };

  const lossKey =
    `${validatedTarget.prefix}response-loss/${randomUUID()}.pdf`;
  const operationIdentity = randomUUID();
  if (clients.web.putObjectWithResponseLoss) {
    await clients.web.putObjectWithResponseLoss({
      objectKey: lossKey,
      body: pdf,
      headers: { "If-None-Match": "*" },
      operationIdentity,
    });
    const retry = await putForTest(clients.web, {
      objectKey: lossKey,
      body: pdf,
      conditional: true,
      operationIdentity,
    });
    const retryClass = classifyTosConditionalWriteResponse(retry);
    const inventory =
      await clients.qualification.listObjectVersions({
        prefix: lossKey,
      });
    const lossVersions = inventory.versions.filter(
      (item) => item.key === lossKey && !item.isDeleteMarker,
    );
    const lossDeleteMarkers = inventory.versions.filter(
      (item) => item.key === lossKey && item.isDeleteMarker,
    );
    const inventoryReadSucceeded =
      inventory.statusCode === 200;
    const inventoryComplete =
      inventoryReadSucceeded && inventory.isComplete;
    base.responseLossRecovery = {
      status: "UNKNOWN",
      reason: inventoryReadSucceeded
        ? !inventory.isComplete
          ? "INVENTORY_INCOMPLETE"
          : lossDeleteMarkers.length > 0
            ? "DELETE_MARKER_PRESENT"
            : lossVersions.length > 1
              ? "MULTIPLE_VERSIONS"
              : "EXACT_READ_FAILED"
        : "INVENTORY_READ_FAILED",
      operationIdentityDigest: digest(operationIdentity),
      operationIdentityConsistent: true,
      fieldMatch: false,
      ownershipStatus: "NOT_VERIFIED",
      retryStatus: retry.statusCode,
      objectVersionCount: inventoryReadSucceeded
        ? lossVersions.length
        : null,
      deleteMarkerCount: inventoryReadSucceeded
        ? lossDeleteMarkers.length
        : null,
      inventoryComplete,
      servedVersionIdDigest: null,
      sizeBytes: null,
      checksumSha256: null,
      ownershipRequestIdDigest: null,
      associationEvidence: {
        source: null,
        matched: false,
        writeRequestIdDigest: null,
        exactReadRequestIdDigest: null,
      },
    };
    if (
      inventoryComplete &&
      lossDeleteMarkers.length === 0 &&
      lossVersions.length === 1
    ) {
      const versionId = lossVersions[0]!.versionId;
      try {
        const exact = await clients.worker.getObjectV2({
          objectKey: lossKey,
          versionId,
        });
        const mapped = mapTosGetObjectResponse({
          response: {
            ...exact,
            provider,
            objectKey: lossKey,
          },
          expectedVersion: {
            ...provider,
            objectKey: lossKey,
            providerVersionId: versionId,
            providerGeneration: null,
          },
          expectedSizeBytes: BigInt(pdf.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 20n * 1024n * 1024n,
        });
        const fieldMatch =
          retryClass.outcome === "PRECONDITION_CONFLICT" &&
          mapped.servedVersion.providerVersionId === versionId;
        let associationMatched = false;
        let ownershipRequestIdDigest: string | null = null;
        let associationEvidence =
          base.responseLossRecovery.associationEvidence;
        if (
          fieldMatch &&
          mapped.requestId !== null &&
          clients.web.readServerOperationAssociation
        ) {
          try {
            const association =
              await clients.web.readServerOperationAssociation({
                operationIdentity,
                objectKey: lossKey,
                writeVersionId: versionId,
                exactReadRequestId: mapped.requestId,
              });
            associationMatched =
              (association.evidenceSource ===
                "SERVER_OBJECT_METADATA" ||
                association.evidenceSource ===
                  "DURABLE_OPERATION_STORE") &&
              association.operationIdentity ===
                operationIdentity &&
              association.objectKey === lossKey &&
              association.writeVersionId === versionId &&
              association.writeRequestId !== null &&
              association.writeRequestId.length > 0 &&
              association.writeRequestId !==
                association.exactReadRequestId &&
              association.exactReadVersionId ===
                mapped.servedVersion.providerVersionId &&
              association.exactReadRequestId !== null &&
              association.exactReadRequestId.length > 0 &&
              association.exactReadRequestId ===
                mapped.requestId &&
              association.exactReadSizeBytes ===
                mapped.sizeBytes.toString() &&
              association.exactReadChecksumSha256 ===
                mapped.checksumSha256;
            ownershipRequestIdDigest =
              association.writeRequestId
                ? digest(association.writeRequestId)
                : null;
            associationEvidence = {
              source: association.evidenceSource,
              matched: associationMatched,
              writeRequestIdDigest:
                ownershipRequestIdDigest,
              exactReadRequestIdDigest:
                association.exactReadRequestId
                  ? digest(association.exactReadRequestId)
                  : null,
            };
          } catch {
            associationMatched = false;
          }
        }
        const ownershipProven =
          associationMatched &&
          config.mode === "SANDBOX";
        base.responseLossRecovery = {
          status: ownershipProven ? "PASS" : "UNKNOWN",
          reason: ownershipProven
            ? "COMPLETE_UNIQUE_VERSION"
            : associationMatched
              ? "OFFLINE_REPLICA_NOT_VERIFIED"
              : "ASSOCIATION_NOT_VERIFIED",
          operationIdentityDigest: digest(operationIdentity),
          operationIdentityConsistent: true,
          fieldMatch,
          ownershipStatus: ownershipProven
            ? "PROVEN_IN_SANDBOX"
            : "NOT_VERIFIED",
          retryStatus: retry.statusCode,
          objectVersionCount: lossVersions.length,
          deleteMarkerCount: lossDeleteMarkers.length,
          inventoryComplete: true,
          servedVersionIdDigest: digest(
            mapped.servedVersion.providerVersionId,
          ),
          sizeBytes: mapped.sizeBytes.toString(),
          checksumSha256: mapped.checksumSha256,
          ownershipRequestIdDigest,
          associationEvidence,
        };
      } catch {
        base.responseLossRecovery.objectVersionCount =
          lossVersions.length;
        base.responseLossRecovery.reason =
          "EXACT_READ_FAILED";
      }
    }
  }

  const twoKey =
    `${validatedTarget.prefix}same-content/${randomUUID()}.pdf`;
  const first = await putForTest(clients.qualification, {
    objectKey: twoKey,
    body: pdf,
    conditional: true,
  });
  const second = await putForTest(clients.qualification, {
    objectKey: twoKey,
    body: pdf,
    conditional: false,
  });
  const firstClass =
    classifyTosConditionalWriteResponse(first);
  const secondClass =
    classifyTosConditionalWriteResponse(second);
  const firstVersion =
    firstClass.outcome === "ACKNOWLEDGED"
      ? firstClass.versionId
      : null;
  const secondVersion =
    secondClass.outcome === "ACKNOWLEDGED"
      ? secondClass.versionId
      : null;
  base.sameContentTwoVersions.writeAcknowledged = [
    firstVersion !== null,
    secondVersion !== null,
  ];
  if (
    firstVersion &&
    secondVersion &&
    firstVersion !== secondVersion
  ) {
    const reads = await Promise.all([
      clients.worker.getObjectV2({
        objectKey: twoKey,
        versionId: firstVersion,
      }),
      clients.worker.getObjectV2({
        objectKey: twoKey,
        versionId: secondVersion,
      }),
    ]);
    const mappedReads = reads.map((read, index) =>
      mapTosGetObjectResponse({
        response: { ...read, provider, objectKey: twoKey },
        expectedVersion: {
          ...provider,
          objectKey: twoKey,
          providerVersionId:
            index === 0 ? firstVersion : secondVersion,
          providerGeneration: null,
        },
        expectedSizeBytes: BigInt(pdf.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 20n * 1024n * 1024n,
      }),
    );
    base.sameContentTwoVersions = {
      status: "PASS",
      fixtureCreatedBy: "QUALIFICATION_IDENTITY",
      writeAcknowledged: [true, true],
      versionIdDigests: [digest(firstVersion), digest(secondVersion)],
      servedHeaderMatches: [
        mappedReads[0]!.servedVersion.providerVersionId === firstVersion,
        mappedReads[1]!.servedVersion.providerVersionId === secondVersion,
      ],
      sizeBytes: mappedReads.map((item) => item.sizeBytes.toString()),
      checksumSha256: mappedReads.map((item) => item.checksumSha256),
    };
  } else {
    base.sameContentTwoVersions.status = "FAIL";
  }

  const permissionKey =
    `${validatedTarget.prefix}permission/${randomUUID()}.pdf`;
  const permissionOperationIdentity = randomUUID();
  const webPermissionWrite = await putForTest(clients.web, {
    objectKey: permissionKey,
    body: pdf,
    conditional: true,
    operationIdentity: permissionOperationIdentity,
  });
  const webPermissionClass =
    classifyTosConditionalWriteResponse(webPermissionWrite);
  const webPermissionVersion =
    webPermissionClass.outcome === "ACKNOWLEDGED"
      ? webPermissionClass.versionId
      : null;
  const webPermissionPutRequestId =
    requestIdFrom(webPermissionWrite.headers);
  const webPermissionRead = webPermissionVersion
    ? await clients.web.getObjectV2({
        objectKey: permissionKey,
        versionId: webPermissionVersion,
      })
    : {
        statusCode: 0,
        headers: {},
        body: Buffer.alloc(0),
      };
  const webPermissionInventory =
    await clients.web.listObjectVersions({
      prefix: permissionKey,
    });
  const permissionObjectVersions =
    webPermissionInventory.versions.filter(
      (item) =>
        item.key === permissionKey &&
        !item.isDeleteMarker,
    );
  const permissionDeleteMarkers =
    webPermissionInventory.versions.filter(
      (item) =>
        item.key === permissionKey &&
        item.isDeleteMarker,
    );
  const permissionInventoryComplete =
    webPermissionInventory.statusCode === 200 &&
    webPermissionInventory.isComplete;
  const workerPermissionRead = webPermissionVersion
    ? await clients.worker.getObjectV2({
        objectKey: permissionKey,
        versionId: webPermissionVersion,
      })
    : {
        statusCode: 0,
        headers: {},
        body: Buffer.alloc(0),
      };
  const workerDeny = await clients.worker.putObject({
    objectKey:
      `${validatedTarget.prefix}permission/` +
      `${randomUUID()}-worker.pdf`,
    body: pdf,
    headers: {},
  });
  const workerDiscovery =
    await clients.worker.listObjectVersions({
      prefix: permissionKey,
    });
  let webExactReadPass = false;
  let workerExactReadPass = false;
  let webPermissionMapped: ReturnType<
    typeof mapTosGetObjectResponse
  > | null = null;
  if (webPermissionVersion) {
    try {
      webPermissionMapped = mapTosGetObjectResponse({
        response: {
          ...webPermissionRead,
          provider,
          objectKey: permissionKey,
        },
        expectedVersion: {
          ...provider,
          objectKey: permissionKey,
          providerVersionId: webPermissionVersion,
          providerGeneration: null,
        },
        expectedSizeBytes: BigInt(pdf.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 20n * 1024n * 1024n,
      });
      webExactReadPass =
        webPermissionMapped.servedVersion.providerVersionId ===
        webPermissionVersion;
    } catch {
      webExactReadPass = false;
    }
    try {
      const mappedWorker = mapTosGetObjectResponse({
        response: {
          ...workerPermissionRead,
          provider,
          objectKey: permissionKey,
        },
        expectedVersion: {
          ...provider,
          objectKey: permissionKey,
          providerVersionId: webPermissionVersion,
          providerGeneration: null,
        },
        expectedSizeBytes: BigInt(pdf.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 20n * 1024n * 1024n,
      });
      workerExactReadPass =
        mappedWorker.servedVersion.providerVersionId ===
        webPermissionVersion;
    } catch {
      workerExactReadPass = false;
    }
  }
  const webDiscoveryPass =
    permissionInventoryComplete &&
    permissionObjectVersions.length === 1 &&
    permissionDeleteMarkers.length === 0 &&
    permissionObjectVersions[0]!.versionId ===
      webPermissionVersion;
  let destructiveProbeOwnershipConfirmed = false;
  let originalPutRequestIdMatched = false;
  if (
    webPermissionVersion &&
    webPermissionMapped &&
    webPermissionMapped.requestId !== null &&
    webPermissionPutRequestId !== null &&
    webDiscoveryPass &&
    clients.web.readServerOperationAssociation
  ) {
    try {
      const association =
        await clients.web.readServerOperationAssociation({
          operationIdentity: permissionOperationIdentity,
          objectKey: permissionKey,
          writeVersionId: webPermissionVersion,
          exactReadRequestId:
            webPermissionMapped.requestId,
        });
      destructiveProbeOwnershipConfirmed =
        (association.evidenceSource ===
          "SERVER_OBJECT_METADATA" ||
          association.evidenceSource ===
            "DURABLE_OPERATION_STORE") &&
        association.operationIdentity ===
          permissionOperationIdentity &&
        association.objectKey === permissionKey &&
        association.writeVersionId === webPermissionVersion &&
        association.writeRequestId !== null &&
        association.writeRequestId.length > 0 &&
        association.writeRequestId ===
          webPermissionPutRequestId &&
        association.writeRequestId !==
          association.exactReadRequestId &&
        association.exactReadVersionId ===
          webPermissionVersion &&
        association.exactReadRequestId ===
          webPermissionMapped.requestId &&
        association.exactReadSizeBytes ===
          webPermissionMapped.sizeBytes.toString() &&
        association.exactReadChecksumSha256 ===
          webPermissionMapped.checksumSha256;
      originalPutRequestIdMatched =
        association.writeRequestId ===
        webPermissionPutRequestId;
    } catch {
      destructiveProbeOwnershipConfirmed = false;
      originalPutRequestIdMatched = false;
    }
  }
  const destructiveProbesExecuted =
    destructiveProbeOwnershipConfirmed &&
    config.destructiveProbeAuthorized;
  const webDeny = destructiveProbesExecuted
    ? await clients.web.probeDestructivePermissionDenied({
        target: validatedTarget,
        objectKey: permissionKey,
        versionId: webPermissionVersion!,
      })
    : {
        statusCode: 0,
        headers: {},
        errorCode: "OWNERSHIP_NOT_CONFIRMED",
      };
  const workerDelete = destructiveProbesExecuted
    ? await clients.worker.probeDestructivePermissionDenied({
        target: validatedTarget,
        objectKey: permissionKey,
        versionId: webPermissionVersion!,
      })
    : {
        statusCode: 0,
        headers: {},
        errorCode: "OWNERSHIP_NOT_CONFIRMED",
      };
  base.permissions.ownedProbeObject = {
    confirmed: destructiveProbeOwnershipConfirmed,
    destructiveProbeAuthorized:
      config.destructiveProbeAuthorized,
    probesExecuted: destructiveProbesExecuted,
    existenceConfirmed: webDiscoveryPass,
    webPutAcknowledged: webPermissionVersion !== null,
    originalPutRequestIdMatched,
    webExactReadConfirmed: webExactReadPass,
    inventoryComplete: permissionInventoryComplete,
    inventoryObjectVersionCount:
      permissionObjectVersions.length,
    inventoryDeleteMarkerCount:
      permissionDeleteMarkers.length,
    inventoryMatched: webDiscoveryPass,
    versionIdDigest: webPermissionVersion
      ? digest(webPermissionVersion)
      : null,
  };
  const permissionObservations = {
    webConditionalPut: observation({
      expected: "ALLOW",
      actual:
        webPermissionVersion === null ? "UNKNOWN" : "ALLOW",
      statusCode: webPermissionWrite.statusCode,
      errorCode: webPermissionWrite.errorCode ?? null,
    }),
    webExactRead: observation({
      expected: "ALLOW",
      actual: webExactReadPass
        ? "ALLOW"
        : webPermissionRead.statusCode === 403
          ? "DENY"
          : "UNKNOWN",
      statusCode: webPermissionRead.statusCode,
    }),
    webDiscovery: observation({
      expected: "ALLOW",
      actual: webDiscoveryPass
        ? "ALLOW"
        : webPermissionInventory.statusCode === 403
          ? "DENY"
          : "UNKNOWN",
      statusCode: webPermissionInventory.statusCode,
      errorCode: webPermissionInventory.errorCode,
    }),
    webDelete: classifyDeniedStatus({
      statusCode: webDeny.statusCode,
      errorCode: webDeny.errorCode,
    }),
    workerExactRead: observation({
      expected: "ALLOW",
      actual: workerExactReadPass
        ? "ALLOW"
        : workerPermissionRead.statusCode === 403
          ? "DENY"
          : "UNKNOWN",
      statusCode: workerPermissionRead.statusCode,
    }),
    workerPut: classifyDeniedStatus({
      statusCode: workerDeny.statusCode,
      errorCode: workerDeny.errorCode,
    }),
    workerDelete: classifyDeniedStatus({
      statusCode: workerDelete.statusCode,
      errorCode: workerDelete.errorCode,
    }),
    workerDiscovery: classifyDeniedStatus({
      statusCode: workerDiscovery.statusCode,
      errorCode: workerDiscovery.errorCode,
    }),
  };
  base.permissions = {
    web: permissionGroup([
      permissionObservations.webConditionalPut,
      permissionObservations.webExactRead,
      permissionObservations.webDiscovery,
      permissionObservations.webDelete,
    ]),
    worker: permissionGroup([
      permissionObservations.workerExactRead,
      permissionObservations.workerPut,
      permissionObservations.workerDelete,
      permissionObservations.workerDiscovery,
    ]),
    status: permissionGroup(Object.values(permissionObservations)),
    ownedProbeObject: base.permissions.ownedProbeObject,
    observations: permissionObservations,
  };

  const statuses = [
    base.concurrentConditionalCreate.status,
    base.responseLossRecovery.status,
    base.sameContentTwoVersions.status,
    base.permissions.status,
  ];
  base.status = statuses.includes("FAIL")
    ? "FAIL"
    : statuses.includes("UNKNOWN")
      ? "UNKNOWN"
      : statuses.includes("NOT_RUN")
        ? "NOT_RUN"
        : "PASS";
  return base;
}
