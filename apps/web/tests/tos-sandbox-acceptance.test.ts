import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  runTosSandboxAcceptance,
  type TosSandboxClient,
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

class FakeSandboxClient implements TosSandboxClient {
  writeCount = 0;
  callCount = 0;
  readonly operationOwners = new Map<string, string>();
  conditionalBarrier?: ConditionalWriteBarrier;

  constructor(
    readonly role: "qualification" | "web" | "worker",
    readonly versions: Map<
      string,
      Array<{
        versionId: string;
        body: Buffer;
        isDeleteMarker: boolean;
      }>
    > = new Map(),
    readonly expectedBucket = config.bucket,
  ) {
    this.versions = versions;
    if (role === "web") {
      this.putObjectWithResponseLoss = async (input) => {
        const response = await this.putObject(input);
        const versionId =
          response.headers["x-tos-version-id"];
        if (versionId) {
          this.operationOwners.set(
            `${input.objectKey}\0${versionId}`,
            input.operationIdentity,
          );
        }
        return { requestDispatched: true as const };
      };
      this.confirmOperationOwnership = async (input) => {
        this.callCount += 1;
        const owner =
          this.operationOwners.get(
            `${input.objectKey}\0${input.providerVersionId}`,
          ) ?? null;
        return {
          operationIdentity: owner,
          objectKey: owner ? input.objectKey : null,
          providerVersionId: owner
            ? input.providerVersionId
            : null,
          exactReadVersionId: owner
            ? input.exactReadVersionId
            : null,
          exactReadVerified: owner !== null,
          requestId: owner ? "ownership-proof-request" : null,
        };
      };
    }
  }

  putObjectWithResponseLoss?: TosSandboxClient["putObjectWithResponseLoss"];
  confirmOperationOwnership?: TosSandboxClient["confirmOperationOwnership"];

  async headBucket(input: { bucket: string }) {
    this.callCount += 1;
    return {
      statusCode:
        input.bucket === this.expectedBucket ? 200 : 404,
    };
  }

  async getBucketVersioning(input: { bucket: string }) {
    this.callCount += 1;
    return {
      status:
        input.bucket === this.expectedBucket
          ? ("Enabled" as const)
          : ("Unversioned" as const),
    };
  }

  async getBucketAcl(input: { bucket: string }) {
    this.callCount += 1;
    return { isPrivate: input.bucket === this.expectedBucket };
  }

  async putObject(input: {
    objectKey: string;
    body: Buffer;
    headers: Record<string, string | undefined>;
  }): Promise<TosSandboxResponse> {
    this.callCount += 1;
    if (this.role === "worker") {
      return { statusCode: 403, headers: {}, errorCode: "AccessDenied" };
    }
    if (input.headers["If-None-Match"] === "*") {
      await this.conditionalBarrier?.wait();
    }
    this.writeCount += 1;
    const existing = this.versions.get(input.objectKey) ?? [];
    if (
      input.headers["If-None-Match"] === "*" &&
      existing.some((item) => !item.isDeleteMarker)
    ) {
      return {
        statusCode: 412,
        headers: {
          "x-tos-request-id": `conflict-${this.writeCount}`,
        },
        errorCode: "PreconditionFailed",
      };
    }
    const versionId = `${this.role.toUpperCase()}-${this.writeCount}`;
    this.versions.set(input.objectKey, [
      ...existing,
      { versionId, body: Buffer.from(input.body), isDeleteMarker: false },
    ]);
    return {
      statusCode: 200,
      headers: {
        "x-tos-version-id": versionId,
        "x-tos-request-id": `request-${this.writeCount}`,
      },
    };
  }

  async getObjectV2(input: { objectKey: string; versionId: string }) {
    this.callCount += 1;
    const item = (this.versions.get(input.objectKey) ?? []).find(
      (candidate) => candidate.versionId === input.versionId,
    );
    if (!item) {
      return { statusCode: 404, headers: {}, body: Buffer.alloc(0) };
    }
    return {
      statusCode: 200,
      headers: { "x-tos-version-id": item.versionId },
      body: Buffer.from(item.body),
    };
  }

  async listObjectVersions(input: { prefix: string }) {
    this.callCount += 1;
    if (this.role === "worker") {
      return {
        statusCode: 403,
        versions: [],
        errorCode: "AccessDenied",
      };
    }
    return {
      statusCode: 200,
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

  async probeDestructivePermissionDenied() {
    this.callCount += 1;
    return this.role === "web"
      ? { statusCode: 403, headers: {}, errorCode: "AccessDenied" }
      : { statusCode: 403, headers: {}, errorCode: "AccessDenied" };
  }

}

const pdf = Buffer.from(
  "%PDF-1.7\nDEMO_MOCK TOS sandbox acceptance\n%%EOF",
);
const config: TosSandboxConfig = {
  authorizationRef: "approval-2026-12-12",
  accountId: "account-123",
  region: "cn-beijing",
  bucket: "private-versioned-bucket",
  prefix: "tos-sandbox-r1/run-1/",
  mode: "OFFLINE",
};

function clients() {
  const store = new Map<
    string,
    Array<{ versionId: string; body: Buffer; isDeleteMarker: boolean }>
  >();
  return {
    qualification: new FakeSandboxClient("qualification", store),
    web: new FakeSandboxClient("web", store),
    worker: new FakeSandboxClient("worker", store),
  };
}

describe("TOS sandbox acceptance runner", () => {
  it("runs all sandbox cases with injected SDK clients", async () => {
    const fake = clients();
    fake.web.conditionalBarrier =
      new ConditionalWriteBarrier();
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.concurrentConditionalCreate).toMatchObject({
      status: "PASS",
      successCount: 1,
      objectVersionCount: 1,
      deleteMarkerCount: 0,
    });
    expect(evidence.concurrentConditionalCreate.conflictStatuses).toEqual([
      412,
    ]);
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
    expect(evidence.responseLossRecovery.status).toBe("PASS");
    expect(evidence.responseLossRecovery.ownershipStatus).toBe(
      "PROVEN_IN_SANDBOX",
    );
    expect(evidence.responseLossRecovery.fieldMatch).toBe(true);
    expect(evidence.sameContentTwoVersions.status).toBe("PASS");
    expect(evidence.sameContentTwoVersions.servedHeaderMatches).toEqual([
      true,
      true,
    ]);
    expect(evidence.permissions).toEqual({
      web: "PASS",
      worker: "PASS",
      status: "PASS",
      observations: {
        webConditionalPut: expect.objectContaining({
          expected: "ALLOW",
          actual: "ALLOW",
          statusCode: 200,
          pass: true,
        }),
        webExactRead: expect.objectContaining({
          expected: "ALLOW",
          actual: "ALLOW",
          pass: true,
        }),
        webDiscovery: expect.objectContaining({
          expected: "ALLOW",
          actual: "ALLOW",
          pass: true,
        }),
        webDelete: expect.objectContaining({
          expected: "DENY",
          actual: "DENY",
          statusCode: 403,
          pass: true,
        }),
        workerExactRead: expect.objectContaining({
          expected: "ALLOW",
          actual: "ALLOW",
          pass: true,
        }),
        workerPut: expect.objectContaining({
          expected: "DENY",
          actual: "DENY",
          statusCode: 403,
          pass: true,
        }),
        workerDelete: expect.objectContaining({
          expected: "DENY",
          actual: "DENY",
          statusCode: 403,
          pass: true,
        }),
        workerDiscovery: expect.objectContaining({
          expected: "DENY",
          actual: "DENY",
          statusCode: 403,
          pass: true,
        }),
      },
    });
    expect(evidence.secretPolicy).toEqual({
      credentialsStored: false,
      rawBodiesStored: false,
    });
  });

  it("rejects wrong bucket before any write", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config: { ...config, bucket: "wrong-bucket" },
      clients: fake,
      pdf,
    });
    expect(evidence.status).toBe("FAIL");
    expect(fake.web.writeCount).toBe(0);
    expect(fake.qualification.writeCount).toBe(0);
    expect(fake.worker.writeCount).toBe(0);
  });

  it("rejects empty configuration before any client call", async () => {
    const fake = clients();
    const evidence = await runTosSandboxAcceptance({
      config: {
        ...config,
        authorizationRef: "",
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

  it("keeps ownership UNKNOWN when no explicit association is available", async () => {
    const fake = clients();
    fake.web.confirmOperationOwnership = undefined;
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
    expect(evidence.status).toBe("UNKNOWN");
  });

  it("keeps ownership UNKNOWN when explicit association disagrees", async () => {
    const fake = clients();
    fake.web.confirmOperationOwnership = async (input) => ({
      operationIdentity: "another-operation",
      objectKey: input.objectKey,
      providerVersionId: input.providerVersionId,
      exactReadVersionId: input.exactReadVersionId,
      exactReadVerified: true,
      requestId: "mismatched-proof-request",
    });
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.responseLossRecovery.status).toBe("UNKNOWN");
    expect(evidence.responseLossRecovery.ownershipStatus).toBe(
      "NOT_VERIFIED",
    );
  });

  it("fails when Worker unexpectedly receives discovery permission", async () => {
    const fake = clients();
    fake.worker.listObjectVersions = async () => ({
      statusCode: 200,
      versions: [],
    });
    const evidence = await runTosSandboxAcceptance({
      config,
      clients: fake,
      pdf,
    });
    expect(evidence.permissions.worker).toBe("FAIL");
    expect(evidence.permissions.observations.workerDiscovery).toMatchObject({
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
