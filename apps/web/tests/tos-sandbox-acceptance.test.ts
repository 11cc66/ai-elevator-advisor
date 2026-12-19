import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  computeTosSandboxTargetDigest,
  runTosSandboxAcceptance,
  type TosSandboxClient,
  type TosSandboxClientTarget,
  type TosSandboxConfig,
  type TosSandboxResponse,
} from "../scripts/provider-qualification/tos-sandbox-acceptance";

class ConditionalWriteBarrier {
  private arrivals = 0;
  private released = false;
  private release!: () => void;
  private readonly waitForRelease = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  observedOverlap = false;

  async wait(): Promise<void> {
    if (this.released) {
      return;
    }
    this.arrivals += 1;
    if (this.arrivals === 2) {
      this.observedOverlap = true;
      this.released = true;
      this.release();
      return;
    }
    await this.waitForRelease;
  }
}

type StoredVersion = {
  versionId: string;
  body: Buffer;
  isDeleteMarker: boolean;
  operationIdentity: string | null;
  writeRequestId: string;
};

type ReadEvidence = {
  requestId: string;
  versionId: string;
  sizeBytes: string;
  checksumSha256: string;
};

const pdf = Buffer.from(
  "%PDF-1.7\nDEMO_MOCK TOS sandbox acceptance\n%%EOF",
);

function targetFor(
  role: TosSandboxClientTarget["role"],
): TosSandboxClientTarget {
  return {
    providerKind: "VOLCENGINE_TOS",
    role,
    environment: "OFFLINE_REPLICA",
    accountId: "account-123",
    region: "cn-beijing",
    bucket: "private-versioned-bucket",
    prefix: "tos-sandbox-r1/run-1/",
  };
}

const config: TosSandboxConfig = {
  authorizationRef: "approval-2026-12-12",
  authorizationTargetDigest: computeTosSandboxTargetDigest({
    accountId: "account-123",
    region: "cn-beijing",
    bucket: "private-versioned-bucket",
    prefix: "tos-sandbox-r1/run-1/",
  }),
  accountId: "account-123",
  region: "cn-beijing",
  bucket: "private-versioned-bucket",
  prefix: "tos-sandbox-r1/run-1/",
  mode: "OFFLINE",
  destructiveProbeAuthorized: true,
};

class FakeSandboxClient implements TosSandboxClient {
  target: TosSandboxClientTarget;
  targetReadCount = 0;
  callCount = 0;
  writeCount = 0;
  putAttemptCount = 0;
  readonly writeCalls: Array<
    Parameters<TosSandboxClient["putObject"]>[0]
  > = [];
  readonly destructiveProbeCalls: Array<
    Parameters<
      TosSandboxClient["probeDestructivePermissionDenied"]
    >[0]
  > = [];
  readonly lastReads: Map<string, ReadEvidence>;
  conditionalBarrier?: ConditionalWriteBarrier;
  associationOverride?: TosSandboxClient["readServerOperationAssociation"];
  private sequence = 0;

  constructor(
    readonly role: TosSandboxClientTarget["role"],
    readonly versions: Map<string, StoredVersion[]> = new Map(),
    sharedReads: Map<string, ReadEvidence> = new Map(),
  ) {
    this.lastReads = sharedReads;
    this.target = targetFor(role);
    if (role === "web") {
      this.putObjectWithResponseLoss = async (input) => {
        await this.putObject(input);
        return { requestDispatched: true as const };
      };
      this.readServerOperationAssociation = async (input) => {
        if (this.associationOverride) {
          return this.associationOverride(input);
        }
        const version = (this.versions.get(input.objectKey) ?? []).find(
          (candidate) =>
            candidate.versionId === input.writeVersionId,
        );
        const read = this.lastReads.get(input.exactReadRequestId);
        return {
          evidenceSource: "DURABLE_OPERATION_STORE",
          operationIdentity:
            version?.operationIdentity ?? null,
          objectKey:
            version?.operationIdentity === input.operationIdentity
              ? input.objectKey
              : null,
          writeRequestId: version?.writeRequestId ?? null,
          writeVersionId: version?.versionId ?? null,
          exactReadRequestId: read?.requestId ?? null,
          exactReadVersionId: read?.versionId ?? null,
          exactReadSizeBytes: read?.sizeBytes ?? null,
          exactReadChecksumSha256:
            read?.checksumSha256 ?? null,
        };
      };
    }
  }

  putObjectWithResponseLoss?: TosSandboxClient["putObjectWithResponseLoss"];
  readServerOperationAssociation?: TosSandboxClient["readServerOperationAssociation"];

  async getTarget() {
    this.targetReadCount += 1;
    return { ...this.target };
  }

  async headBucket(input: { bucket: string }) {
    this.callCount += 1;
    return {
      statusCode:
        input.bucket === this.target.bucket ? 200 : 404,
    };
  }

  async getBucketVersioning(input: { bucket: string }) {
    this.callCount += 1;
    return {
      status:
        input.bucket === this.target.bucket
          ? ("Enabled" as const)
          : ("Unversioned" as const),
    };
  }

  async getBucketAcl(input: { bucket: string }) {
    this.callCount += 1;
    return { isPrivate: input.bucket === this.target.bucket };
  }

  async putObject(input: {
    objectKey: string;
    body: Buffer;
    headers: Record<string, string | undefined>;
    operationIdentity?: string;
  }): Promise<TosSandboxResponse> {
    this.callCount += 1;
    this.putAttemptCount += 1;
    this.writeCalls.push({ ...input });
    if (this.role === "worker") {
      return {
        statusCode: 403,
        headers: {},
        errorCode: "AccessDenied",
      };
    }
    if (input.headers["If-None-Match"] === "*") {
      await this.conditionalBarrier?.wait();
    }
    this.writeCount += 1;
    this.sequence += 1;
    const existing = this.versions.get(input.objectKey) ?? [];
    if (
      input.headers["If-None-Match"] === "*" &&
      existing.some((item) => !item.isDeleteMarker)
    ) {
      return {
        statusCode: 412,
        headers: {
          "x-tos-request-id":
            `conflict-${this.role}-${this.sequence}`,
        },
        errorCode: "PreconditionFailed",
      };
    }
    const versionId =
      `${this.role.toUpperCase()}-${this.sequence}`;
    const writeRequestId =
      `write-${this.role}-${this.sequence}`;
    this.versions.set(input.objectKey, [
      ...existing,
      {
        versionId,
        body: Buffer.from(input.body),
        isDeleteMarker: false,
        operationIdentity: input.operationIdentity ?? null,
        writeRequestId,
      },
    ]);
    return {
      statusCode: 200,
      headers: {
        "x-tos-version-id": versionId,
        "x-tos-request-id": writeRequestId,
      },
    };
  }

  async getObjectV2(input: {
    objectKey: string;
    versionId: string;
  }) {
    this.callCount += 1;
    const item = (this.versions.get(input.objectKey) ?? []).find(
      (candidate) => candidate.versionId === input.versionId,
    );
    if (!item) {
      return {
        statusCode: 404,
        headers: {},
        body: Buffer.alloc(0),
      };
    }
    this.sequence += 1;
    const requestId =
      `read-${this.role}-${this.sequence}`;
    const checksumSha256 = createHash("sha256")
      .update(item.body)
      .digest("hex");
    this.lastReads.set(requestId, {
      requestId,
      versionId: item.versionId,
      sizeBytes: String(item.body.byteLength),
      checksumSha256,
    });
    return {
      statusCode: 200,
      headers: {
        "x-tos-version-id": item.versionId,
        "x-tos-request-id": requestId,
      },
      body: Buffer.from(item.body),
    };
  }

  async listObjectVersions(input: {
    prefix: string;
  }): ReturnType<TosSandboxClient["listObjectVersions"]> {
    this.callCount += 1;
    if (this.role === "worker") {
      return {
        statusCode: 403,
        isComplete: false,
        versions: [],
        errorCode: "AccessDenied",
      };
    }
    return {
      statusCode: 200,
      isComplete: true,
      versions: [...this.versions.entries()]
        .filter(([key]) => key.startsWith(input.prefix))
        .flatMap(([key, versions]) =>
          versions.map((item) => ({
            key,
            versionId: item.versionId,
            isDeleteMarker: item.isDeleteMarker,
          })),
        ),
    };
  }

  async probeDestructivePermissionDenied(
    input: Parameters<
      TosSandboxClient["probeDestructivePermissionDenied"]
    >[0],
  ) {
    this.callCount += 1;
    this.destructiveProbeCalls.push({ ...input });
    return {
      statusCode: 403,
      headers: {},
      errorCode: "AccessDenied",
    };
  }
}

function clients() {
  const store = new Map<string, StoredVersion[]>();
  const reads = new Map<string, ReadEvidence>();
  return {
    qualification: new FakeSandboxClient(
      "qualification",
      store,
      reads,
    ),
    web: new FakeSandboxClient("web", store, reads),
    worker: new FakeSandboxClient("worker", store, reads),
  };
}

function mutationAndProbeCounts(input: {
  qualification: FakeSandboxClient;
  web: FakeSandboxClient;
  worker: FakeSandboxClient;
}): number {
  return (
    input.qualification.putAttemptCount +
    input.web.putAttemptCount +
    input.worker.putAttemptCount +
    input.qualification.destructiveProbeCalls.length +
    input.web.destructiveProbeCalls.length +
    input.worker.destructiveProbeCalls.length
  );
}

describe("TOS sandbox acceptance runner", () => {
  it("binds all targets and runs the complete injected flow", async () => {
    const fake = clients();
    fake.web.conditionalBarrier =
      new ConditionalWriteBarrier();
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });

    expect(evidence.targetBindings.status).toBe("PASS");
    expect(evidence.targetBindings.clients).toEqual([
      expect.objectContaining({ role: "qualification", matches: true }),
      expect.objectContaining({ role: "web", matches: true }),
      expect.objectContaining({ role: "worker", matches: true }),
    ]);
    expect(evidence.concurrentConditionalCreate).toMatchObject({
      status: "PASS",
      successCount: 1,
      objectVersionCount: 1,
      deleteMarkerCount: 0,
      acknowledgedMatchesInventory: true,
    });
    expect(
      evidence.concurrentConditionalCreate.acknowledgedVersionIdDigest,
    ).toBe(
      evidence.concurrentConditionalCreate.versionIdDigests[0],
    );
    expect(
      evidence.concurrentConditionalCreate.conflictEvidence,
    ).toEqual([
      expect.objectContaining({
        httpStatus: 412,
        errorCode: "PreconditionFailed",
        requestIdDigest: expect.any(String),
        versionIdDigest: null,
      }),
    ]);
    expect(fake.web.conditionalBarrier?.observedOverlap).toBe(
      true,
    );

    expect(evidence.responseLossRecovery).toMatchObject({
      status: "UNKNOWN",
      reason: "OFFLINE_REPLICA_NOT_VERIFIED",
      ownershipStatus: "NOT_VERIFIED",
      fieldMatch: true,
      operationIdentityConsistent: true,
      objectVersionCount: 1,
      deleteMarkerCount: 0,
      inventoryComplete: true,
      associationEvidence: {
        source: "DURABLE_OPERATION_STORE",
        matched: true,
      },
    });
    const responseLossWrites = fake.web.writeCalls.filter(
      (call) => call.objectKey.includes("/response-loss/"),
    );
    expect(responseLossWrites).toHaveLength(2);
    expect(responseLossWrites[0]!.operationIdentity).toBeTruthy();
    expect(responseLossWrites[1]!.operationIdentity).toBe(
      responseLossWrites[0]!.operationIdentity,
    );

    expect(evidence.sameContentTwoVersions).toMatchObject({
      status: "PASS",
      fixtureCreatedBy: "QUALIFICATION_IDENTITY",
      writeAcknowledged: [true, true],
      servedHeaderMatches: [true, true],
    });
    const pdfSha256 = createHash("sha256")
      .update(pdf)
      .digest("hex");
    expect(
      evidence.sameContentTwoVersions.sizeBytes,
    ).toEqual([
      String(pdf.byteLength),
      String(pdf.byteLength),
    ]);
    expect(
      evidence.sameContentTwoVersions.checksumSha256,
    ).toEqual([pdfSha256, pdfSha256]);
    expect(
      fake.qualification.writeCalls.filter((call) =>
        call.objectKey.includes("/same-content/"),
      ),
    ).toHaveLength(2);

    expect(evidence.permissions.status).toBe("PASS");
    expect(evidence.permissions.ownedProbeObject).toMatchObject({
      confirmed: true,
      destructiveProbeAuthorized: true,
      probesExecuted: true,
      existenceConfirmed: true,
      webPutAcknowledged: true,
      originalPutRequestIdMatched: true,
      webExactReadConfirmed: true,
      inventoryComplete: true,
      inventoryObjectVersionCount: 1,
      inventoryDeleteMarkerCount: 0,
      inventoryMatched: true,
    });
    expect(fake.web.destructiveProbeCalls).toHaveLength(1);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(1);
    expect(fake.web.destructiveProbeCalls[0]!.objectKey).toBe(
      fake.worker.destructiveProbeCalls[0]!.objectKey,
    );
    expect(fake.web.destructiveProbeCalls[0]!.objectKey).toContain(
      "/permission/",
    );
    expect(fake.web.destructiveProbeCalls[0]!.versionId).toBeTruthy();
    expect(
      fake.web.destructiveProbeCalls[0]!.target.targetDigest,
    ).toBe(
      evidence.targetBindings.validatedTargetDigest,
    );
    expect(fake.worker.destructiveProbeCalls[0]!.versionId).toBe(
      fake.web.destructiveProbeCalls[0]!.versionId,
    );
    expect(evidence.status).toBe("UNKNOWN");
    expect(evidence.secretPolicy).toEqual({
      credentialsStored: false,
      rawBodiesStored: false,
    });
  });

  it.each([
    {
      role: "web" as const,
      field: "bucket" as const,
      reason: "WEB_TARGET_BUCKET_MISMATCH",
    },
    {
      role: "worker" as const,
      field: "bucket" as const,
      reason: "WORKER_TARGET_BUCKET_MISMATCH",
    },
    {
      role: "web" as const,
      field: "accountId" as const,
      reason: "WEB_TARGET_ACCOUNT_MISMATCH",
    },
    {
      role: "worker" as const,
      field: "region" as const,
      reason: "WORKER_TARGET_REGION_MISMATCH",
    },
  ])(
    "rejects $role target mismatch before writes or probes",
    async ({ role, field, reason }) => {
      const fake = clients();
      fake[role].target = {
        ...fake[role].target,
        [field]: "wrong-observed-target",
      };
      const evidence = await runTosSandboxAcceptance({
        config,
        clients: fake,
        pdf,
      });
      expect(evidence.status).toBe("FAIL");
      expect(evidence.preflight.reasons).toContain(reason);
      expect(mutationAndProbeCounts(fake)).toBe(0);
      expect(fake.qualification.callCount).toBe(0);
      expect(fake.web.callCount).toBe(0);
      expect(fake.worker.callCount).toBe(0);
    },
  );

  it("rejects an authorization reference bound to another target", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config: {
        ...config,
        authorizationTargetDigest:
          "0000000000000000",
      },
      clients: fake,
      pdf,
    });
    expect(evidence.preflight.reasons).toContain(
      "AUTHORIZATION_TARGET_MISMATCH",
    );
    expect(mutationAndProbeCounts(fake)).toBe(0);
    expect(
      fake.qualification.callCount +
        fake.web.callCount +
        fake.worker.callCount,
    ).toBe(0);
  });

  it("rejects an observed client role that does not match its slot", async () => {
    const fake = clients();
    fake.web.target = {
      ...fake.web.target,
      role: "worker",
    };
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.preflight.reasons).toContain(
      "WEB_TARGET_ROLE_MISMATCH",
    );
    expect(mutationAndProbeCounts(fake)).toBe(0);
  });

  it("rejects an observed client prefix outside the authorized target", async () => {
    const fake = clients();
    fake.worker.target = {
      ...fake.worker.target,
      prefix: "tos-sandbox-r1/other-run/",
    };
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.preflight.reasons).toContain(
      "WORKER_TARGET_PREFIX_MISMATCH",
    );
    expect(mutationAndProbeCounts(fake)).toBe(0);
  });

  it("skips destructive probes when the permission inventory is denied", async () => {
    const fake = clients();
    fake.web.listObjectVersions = async () => ({
      statusCode: 403,
      isComplete: false,
      versions: [],
      errorCode: "AccessDenied",
    });
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.permissions.ownedProbeObject.inventoryComplete,
    ).toBe(false);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("skips destructive probes when the inventory is incomplete", async () => {
    const fake = clients();
    const original =
      fake.web.listObjectVersions.bind(fake.web);
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        return {
          ...result,
          isComplete: false,
        };
      };
    fake.web.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.permissions.ownedProbeObject.inventoryComplete,
    ).toBe(false);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("skips destructive probes when an extra object version exists", async () => {
    const fake = clients();
    const original =
      fake.web.listObjectVersions.bind(fake.web);
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        return {
          ...result,
          versions: [
            ...result.versions,
            ...result.versions.map((version) => ({
              ...version,
              versionId: "EXTRA-VERSION",
            })),
          ],
        };
      };
    fake.web.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.permissions.ownedProbeObject
        .inventoryObjectVersionCount,
    ).toBe(2);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("skips destructive probes when a Delete Marker exists", async () => {
    const fake = clients();
    const original =
      fake.web.listObjectVersions.bind(fake.web);
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        return {
          ...result,
          versions: [
            ...result.versions,
            ...result.versions.map((version) => ({
              ...version,
              versionId: "DELETE-MARKER",
              isDeleteMarker: true,
            })),
          ],
        };
      };
    fake.web.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.permissions.ownedProbeObject
        .inventoryDeleteMarkerCount,
    ).toBe(1);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("skips destructive probes when the callback write Request ID differs", async () => {
    const fake = clients();
    fake.web.associationOverride = async (input) => {
      const version = (
        fake.web.versions.get(input.objectKey) ?? []
      ).find(
        (candidate) =>
          candidate.versionId === input.writeVersionId,
      );
      const read = fake.web.lastReads.get(
        input.exactReadRequestId,
      );
      return {
        evidenceSource: "DURABLE_OPERATION_STORE",
        operationIdentity: input.operationIdentity,
        objectKey: input.objectKey,
        writeRequestId: "WRONG-WRITE-REQUEST",
        writeVersionId: version?.versionId ?? null,
        exactReadRequestId: read?.requestId ?? null,
        exactReadVersionId: read?.versionId ?? null,
        exactReadSizeBytes: read?.sizeBytes ?? null,
        exactReadChecksumSha256:
          read?.checksumSha256 ?? null,
      };
    };
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.permissions.ownedProbeObject
        .originalPutRequestIdMatched,
    ).toBe(false);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("skips real destructive probes without explicit authorization", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config: {
        ...config,
        destructiveProbeAuthorized: false,
      },
      clients: fake,
      pdf,
    });
    expect(evidence.permissions.ownedProbeObject).toMatchObject({
      confirmed: true,
      destructiveProbeAuthorized: false,
      probesExecuted: false,
    });
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("fails concurrency when the acknowledged version differs from inventory", async () => {
    const fake = clients();
    const original =
      fake.qualification.listObjectVersions.bind(
        fake.qualification,
      );
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        if (!input.prefix.includes("/concurrent/")) {
          return result;
        }
        return {
          ...result,
          versions: result.versions.map((version) => ({
            ...version,
            versionId: "INVENTORY_MISMATCH",
          })),
        };
      };
    fake.qualification.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(
      evidence.concurrentConditionalCreate.status,
    ).toBe("FAIL");
    expect(
      evidence.concurrentConditionalCreate
        .acknowledgedMatchesInventory,
    ).toBe(false);
  });

  it("fails the two-version case unless both writes are acknowledged", async () => {
    const fake = clients();
    const original = fake.qualification.putObject.bind(
      fake.qualification,
    );
    let sameContentWrites = 0;
    const override: TosSandboxClient["putObject"] =
      async (input) => {
        if (input.objectKey.includes("/same-content/")) {
          sameContentWrites += 1;
          if (sameContentWrites === 2) {
            return {
              statusCode: 500,
              headers: {},
              errorCode: "InternalError",
            };
          }
        }
        return original(input);
      };
    fake.qualification.putObject = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.sameContentTwoVersions.status).toBe("FAIL");
    expect(
      evidence.sameContentTwoVersions.writeAcknowledged,
    ).toEqual([true, false]);
  });

  it("rejects empty configuration before any client call", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config: {
        ...config,
        authorizationRef: "",
        authorizationTargetDigest: "",
        accountId: "",
        region: "",
        bucket: "",
        prefix: "",
      },
      clients: fake,
      pdf,
    });
    expect(evidence.preflight.reasons).toEqual(
      expect.arrayContaining([
        "AUTHORIZATION_REF_MISSING",
        "AUTHORIZATION_TARGET_DIGEST_MISSING",
        "ACCOUNT_ID_MISSING",
        "REGION_MISSING",
        "BUCKET_MISSING",
        "PREFIX_MISSING",
      ]),
    );
    expect(
      fake.web.callCount +
        fake.qualification.callCount +
        fake.worker.callCount,
    ).toBe(0);
    expect(evidence.status).toBe("FAIL");
  });

  it("does not treat an echoed callback as ownership evidence", async () => {
    const fake = clients();
    fake.web.associationOverride = async (input) => ({
      evidenceSource: "DURABLE_OPERATION_STORE",
      operationIdentity: input.operationIdentity,
      objectKey: input.objectKey,
      writeRequestId: null,
      writeVersionId: input.writeVersionId,
      exactReadRequestId: null,
      exactReadVersionId: input.writeVersionId,
      exactReadSizeBytes: null,
      exactReadChecksumSha256: null,
    });
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery.status).toBe("UNKNOWN");
    expect(evidence.responseLossRecovery.fieldMatch).toBe(true);
    expect(evidence.responseLossRecovery.ownershipStatus).toBe(
      "NOT_VERIFIED",
    );
    expect(
      evidence.responseLossRecovery.associationEvidence.matched,
    ).toBe(false);
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("keeps response-loss UNKNOWN when the complete inventory read is denied", async () => {
    const fake = clients();
    const original =
      fake.qualification.listObjectVersions.bind(
        fake.qualification,
      );
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        if (input.prefix.includes("/response-loss/")) {
          return {
            statusCode: 403,
            isComplete: false,
            versions: [],
            errorCode: "AccessDenied",
          };
        }
        return original(input);
      };
    fake.qualification.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery).toMatchObject({
      status: "UNKNOWN",
      reason: "INVENTORY_READ_FAILED",
      ownershipStatus: "NOT_VERIFIED",
      objectVersionCount: null,
      deleteMarkerCount: null,
      inventoryComplete: false,
    });
  });

  it("keeps response-loss UNKNOWN when the inventory is incomplete", async () => {
    const fake = clients();
    const original =
      fake.qualification.listObjectVersions.bind(
        fake.qualification,
      );
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        return input.prefix.includes("/response-loss/")
          ? { ...result, isComplete: false }
          : result;
      };
    fake.qualification.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery).toMatchObject({
      status: "UNKNOWN",
      reason: "INVENTORY_INCOMPLETE",
      ownershipStatus: "NOT_VERIFIED",
      objectVersionCount: 1,
      deleteMarkerCount: 0,
      inventoryComplete: false,
    });
  });

  it("records multiple response-loss versions and blocks ownership", async () => {
    const fake = clients();
    const original =
      fake.qualification.listObjectVersions.bind(
        fake.qualification,
      );
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        if (!input.prefix.includes("/response-loss/")) {
          return result;
        }
        return {
          ...result,
          versions: [
            ...result.versions,
            ...result.versions.map((version) => ({
              ...version,
              versionId: "LOSS-EXTRA-VERSION",
            })),
          ],
        };
      };
    fake.qualification.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery).toMatchObject({
      status: "UNKNOWN",
      reason: "MULTIPLE_VERSIONS",
      ownershipStatus: "NOT_VERIFIED",
      objectVersionCount: 2,
      deleteMarkerCount: 0,
      inventoryComplete: true,
      associationEvidence: {
        matched: false,
      },
    });
  });

  it("records a response-loss Delete Marker and blocks ownership", async () => {
    const fake = clients();
    const original =
      fake.qualification.listObjectVersions.bind(
        fake.qualification,
      );
    const override: TosSandboxClient["listObjectVersions"] =
      async (input) => {
        const result = await original(input);
        if (!input.prefix.includes("/response-loss/")) {
          return result;
        }
        return {
          ...result,
          versions: [
            ...result.versions,
            ...result.versions.map((version) => ({
              ...version,
              versionId: "LOSS-DELETE-MARKER",
              isDeleteMarker: true,
            })),
          ],
        };
      };
    fake.qualification.listObjectVersions = override;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery).toMatchObject({
      status: "UNKNOWN",
      reason: "DELETE_MARKER_PRESENT",
      ownershipStatus: "NOT_VERIFIED",
      objectVersionCount: 1,
      deleteMarkerCount: 1,
      inventoryComplete: true,
      associationEvidence: {
        matched: false,
      },
    });
  });

  it("skips destructive probes when association evidence is absent", async () => {
    const fake = clients();
    fake.web.readServerOperationAssociation = undefined;
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery.status).toBe("UNKNOWN");
    expect(evidence.responseLossRecovery.ownershipStatus).toBe(
      "NOT_VERIFIED",
    );
    expect(evidence.permissions.ownedProbeObject.confirmed).toBe(
      false,
    );
    expect(fake.web.destructiveProbeCalls).toHaveLength(0);
    expect(fake.worker.destructiveProbeCalls).toHaveLength(0);
  });

  it("fails when Worker unexpectedly receives discovery permission", async () => {
    const fake = clients();
    fake.worker.listObjectVersions = async () => ({
      statusCode: 200,
      isComplete: true,
      versions: [],
    });
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.permissions.worker).toBe("FAIL");
    expect(
      evidence.permissions.observations.workerDiscovery,
    ).toMatchObject({
      expected: "DENY",
      actual: "ALLOW",
      statusCode: 200,
      pass: false,
    });
    expect(evidence.status).toBe("FAIL");
  });

  it("redacts identifiers and never stores raw bodies", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    const serialized = JSON.stringify(evidence);
    expect(serialized).not.toContain(config.accountId);
    expect(serialized).not.toContain(config.bucket);
    expect(serialized).not.toContain(pdf.toString("utf8"));
  });
});
