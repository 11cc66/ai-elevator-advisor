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

export interface TosSandboxClient {
  headBucket(input: { bucket: string }): Promise<{ statusCode: number }>;
  getBucketVersioning(input: { bucket: string }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }>;
  getBucketAcl(input: { bucket: string }): Promise<{ isPrivate: boolean }>;
  putObject(input: {
    objectKey: string;
    body: Buffer;
    headers: TosQualificationHeaders;
  }): Promise<TosSandboxResponse>;
  probeDestructivePermissionDenied(input: {
    objectKey: string;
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
    versions: Array<{
      key: string;
      versionId: string;
      isDeleteMarker: boolean;
    }>;
    errorCode?: string;
  }>;
  /*
   * Implemented by the separately reviewed local SDK wrapper. It must
   * resolve ownership from durable operation metadata on the server or a
   * durable operation store. It must not infer ownership from a 409/412 or
   * echo values supplied by this runner.
   */
  confirmOperationOwnership?(input: {
    operationIdentity: string;
    objectKey: string;
    providerVersionId: string;
    exactReadVersionId: string;
  }): Promise<{
    operationIdentity: string | null;
    objectKey: string | null;
    providerVersionId: string | null;
    exactReadVersionId: string | null;
    exactReadVerified: boolean;
    requestId: string | null;
  }>;
}

export interface TosSandboxConfig {
  authorizationRef: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  mode: "OFFLINE" | "SANDBOX";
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
  };
  responseLossRecovery: {
    status: "PASS" | "FAIL" | "UNKNOWN" | "NOT_RUN";
    operationIdentityDigest: string | null;
    fieldMatch: boolean;
    ownershipStatus: "NOT_VERIFIED" | "PROVEN_IN_SANDBOX";
    retryStatus: number | null;
    objectVersionCount: number | null;
    servedVersionIdDigest: string | null;
    sizeBytes: string | null;
    checksumSha256: string | null;
    ownershipRequestIdDigest: string | null;
  };
  sameContentTwoVersions: {
    status: "PASS" | "FAIL" | "NOT_RUN";
    versionIdDigests: string[];
    servedHeaderMatches: boolean[];
    sizeBytes: string[];
    checksumSha256: string[];
  };
  permissions: {
    web: "PASS" | "FAIL" | "NOT_RUN";
    worker: "PASS" | "FAIL" | "NOT_RUN";
    status: "PASS" | "FAIL" | "NOT_RUN";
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

function requestIdDigest(headers: TosQualificationHeaders): string | null {
  const entry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === "x-tos-request-id",
  );
  return entry?.[1] ? digest(entry[1]) : null;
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
  },
): Promise<TosSandboxResponse> {
  return client.putObject({
    objectKey: input.objectKey,
    body: input.body,
    headers: input.conditional
      ? { "If-None-Match": "*" }
      : {},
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
    concurrentConditionalCreate: {
      status: "NOT_RUN",
      successCount: 0,
      conflictStatuses: [],
      conflictEvidence: [],
      objectVersionCount: 0,
      deleteMarkerCount: 0,
      versionIdDigests: [],
      requestIdDigests: [],
    },
    responseLossRecovery: {
      status: "NOT_RUN",
      operationIdentityDigest: null,
      fieldMatch: false,
      ownershipStatus: "NOT_VERIFIED",
      retryStatus: null,
      objectVersionCount: null,
      servedVersionIdDigest: null,
      sizeBytes: null,
      checksumSha256: null,
      ownershipRequestIdDigest: null,
    },
    sameContentTwoVersions: {
      status: "NOT_RUN",
      versionIdDigests: [],
      servedHeaderMatches: [],
      sizeBytes: [],
      checksumSha256: [],
    },
    permissions: {
      web: "NOT_RUN",
      worker: "NOT_RUN",
      status: "NOT_RUN",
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

  const admin = clients.qualification;
  const head = await admin.headBucket({ bucket: config.bucket });
  const versioning = await admin.getBucketVersioning({
    bucket: config.bucket,
  });
  const acl = await admin.getBucketAcl({ bucket: config.bucket });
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
    accountScopeRef: config.accountId,
    region: config.region,
    bucketOrContainer: config.bucket,
  };

  const concurrentKey =
    `${config.prefix}concurrent/${randomUUID()}.pdf`;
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
      versions.length === 1 &&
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
  };

  const lossKey = `${config.prefix}response-loss/${randomUUID()}.pdf`;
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
    });
    const retryClass = classifyTosConditionalWriteResponse(retry);
    const inventory =
      await clients.qualification.listObjectVersions({
        prefix: lossKey,
      });
    base.responseLossRecovery = {
      status: "UNKNOWN",
      operationIdentityDigest: digest(operationIdentity),
      fieldMatch: false,
      ownershipStatus: "NOT_VERIFIED",
      retryStatus: retry.statusCode,
      objectVersionCount: null,
      servedVersionIdDigest: null,
      sizeBytes: null,
      checksumSha256: null,
      ownershipRequestIdDigest: null,
    };
    const lossVersions = inventory.versions.filter(
      (item) => item.key === lossKey && !item.isDeleteMarker,
    );
    if (inventory.statusCode === 200 && lossVersions.length === 1) {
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
        let ownershipProven = false;
        let ownershipRequestIdDigest: string | null = null;
        if (
          fieldMatch &&
          clients.web.confirmOperationOwnership
        ) {
          try {
            const ownership =
              await clients.web.confirmOperationOwnership({
                operationIdentity,
                objectKey: lossKey,
                providerVersionId: versionId,
                exactReadVersionId:
                  mapped.servedVersion.providerVersionId,
              });
            ownershipProven =
              ownership.exactReadVerified &&
              ownership.operationIdentity === operationIdentity &&
              ownership.objectKey === lossKey &&
              ownership.providerVersionId === versionId &&
              ownership.exactReadVersionId === versionId;
            ownershipRequestIdDigest = ownership.requestId
              ? digest(ownership.requestId)
              : null;
          } catch {
            ownershipProven = false;
          }
        }
        base.responseLossRecovery = {
          status: ownershipProven ? "PASS" : "UNKNOWN",
          operationIdentityDigest: digest(operationIdentity),
          fieldMatch,
          ownershipStatus: ownershipProven
            ? "PROVEN_IN_SANDBOX"
            : "NOT_VERIFIED",
          retryStatus: retry.statusCode,
          objectVersionCount: lossVersions.length,
          servedVersionIdDigest: digest(
            mapped.servedVersion.providerVersionId,
          ),
          sizeBytes: mapped.sizeBytes.toString(),
          checksumSha256: mapped.checksumSha256,
          ownershipRequestIdDigest,
        };
      } catch {
        base.responseLossRecovery.objectVersionCount =
          lossVersions.length;
      }
    }
  }

  const twoKey = `${config.prefix}same-content/${randomUUID()}.pdf`;
  const first = await putForTest(clients.web, {
    objectKey: twoKey,
    body: pdf,
    conditional: true,
  });
  const second = await putForTest(clients.web, {
    objectKey: twoKey,
    body: pdf,
    conditional: false,
  });
  const firstVersion = versionIdFrom(first);
  const secondVersion = versionIdFrom(second);
  if (firstVersion && secondVersion && firstVersion !== secondVersion) {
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
    `${config.prefix}permission/${randomUUID()}.pdf`;
  const webPermissionWrite = await putForTest(clients.web, {
    objectKey: permissionKey,
    body: pdf,
    conditional: true,
  });
  const webPermissionClass =
    classifyTosConditionalWriteResponse(webPermissionWrite);
  const webPermissionVersion =
    webPermissionClass.outcome === "ACKNOWLEDGED"
      ? webPermissionClass.versionId
      : null;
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
  const webDeny =
    await clients.web.probeDestructivePermissionDenied({
      objectKey: permissionKey,
    });
  const workerDeny = await clients.worker.putObject({
    objectKey: `${config.prefix}permission/${randomUUID()}-worker.pdf`,
    body: pdf,
    headers: {},
  });
  const workerDelete =
    await clients.worker.probeDestructivePermissionDenied({
      objectKey: permissionKey,
    });
  const workerDiscovery =
    await clients.worker.listObjectVersions({
      prefix: permissionKey,
    });
  let webExactReadPass = false;
  let workerExactReadPass = false;
  if (webPermissionVersion) {
    try {
      const mappedWeb = mapTosGetObjectResponse({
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
        mappedWeb.servedVersion.providerVersionId ===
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
    webPermissionInventory.statusCode === 200 &&
    webPermissionInventory.versions.some(
      (item) =>
        item.key === permissionKey &&
        item.versionId === webPermissionVersion &&
        !item.isDeleteMarker,
    );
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
