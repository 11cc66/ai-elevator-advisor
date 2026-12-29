import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import {
  LocalObjectStorageAdapter,
  ObjectStorageError,
  type ObjectStorageAdapter,
  type ObjectStorageExactDiscoveryRequest,
  type ObjectStorageExactDiscoveryResult,
  type ObjectStorageExactReadRequest,
  type ObjectStorageExactReadResult,
  type ObjectStorageVersionIdentity,
  type ObjectStorageWriteRequest,
  type ObjectStorageWriteResult,
} from "@elevator/file-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/prisma", async () => {
  const { sharedObjectUploadPrismaHarness } = await import(
    "./helpers/object-upload-prisma-harness"
  );
  return {
    prisma: sharedObjectUploadPrismaHarness,
  };
});

vi.mock("@/modules/audit/log", () => ({
  appendAuditLog: vi.fn(async () => undefined),
}));

import type { Actor } from "../src/modules/access/actor";
import {
  completeFulfillmentObjectUpload,
  completeObjectUpload,
  type CompleteObjectUploadInput,
} from "../src/modules/files/object-upload-service";
import {
  MalwareScannerError,
  type MalwareScanner,
} from "../src/modules/files/malware-scanner";
import { sharedObjectUploadPrismaHarness as harness } from "./helpers/object-upload-prisma-harness";

const PDF_BYTES = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF",
);
const PDF_SIZE = BigInt(PDF_BYTES.byteLength);
const PDF_HASH = createHash("sha256").update(PDF_BYTES).digest("hex");

const actor: Actor = {
  userId: "user-1",
  globalPermissions: new Set(),
  projectPermissions: new Map(),
};

interface StoredObject {
  bytes: Buffer;
  checksumSha256: string;
  idempotencyKey: string;
}

function versionIdFor(bytes: Buffer): string {
  return `${createHash("sha256").update(bytes).digest("hex")}:${bytes.byteLength}`;
}

class StrictObjectStorageAdapter implements ObjectStorageAdapter {
  readonly provider = {
    providerKind: "FAKE_TEST",
    accountScopeRef: "TEST_ACCOUNT",
    region: "TEST_REGION",
    bucketOrContainer: "test-bucket",
  };

  readonly capabilities = {
    immutableWrite: "SUPPORTED" as const,
    exactVersionRead: "SUPPORTED" as const,
    exactVersionIdentity: "SUPPORTED" as const,
    checksumReadback: "SUPPORTED" as const,
    exactWriteDiscovery: "SUPPORTED" as const,
  };

  readonly objects = new Map<string, StoredObject>();
  readonly writeKeys: string[] = [];
  readonly discoveryKeys: string[] = [];
  writeCount = 0;
  discoveryCount = 0;
  readCount = 0;
  dropWriteResponseOnce = false;
  temporaryUnavailableOnce = false;
  wrongVersionOnce = false;
  discoveryMetadataOverride:
    | { sizeBytes: unknown; checksumSha256: unknown }
    | null = null;
  readMetadataOverride:
    | { sizeBytes: unknown; checksumSha256: unknown }
    | null = null;
  writeMetadataOverride:
    | { sizeBytes: unknown; checksumSha256: unknown }
    | null = null;
  useDiscoveryRawOverride = false;
  discoveryRawOverride: unknown = null;
  useReadRawOverride = false;
  readRawOverride: unknown = null;
  servedVersionTransform:
    | ((version: ObjectStorageVersionIdentity) => unknown)
    | null = null;
  mutateRequestVersionOnRead = false;
  useWriteRawOverride = false;
  writeRawOverride: unknown = null;
  useWriteRequestIdOverride = false;
  writeRequestIdOverride: unknown = null;
  writeResultTransform:
    | ((result: ObjectStorageWriteResult) => unknown)
    | null = null;
  delayMs = 0;
  onWrite?: () => void;

  async writeImmutable(
    request: ObjectStorageWriteRequest,
  ): Promise<ObjectStorageWriteResult> {
    this.writeCount += 1;
    if (this.useWriteRawOverride) {
      return this.writeRawOverride as ObjectStorageWriteResult;
    }
    this.writeKeys.push(request.idempotencyKey);
    if (this.temporaryUnavailableOnce) {
      this.temporaryUnavailableOnce = false;
      throw new ObjectStorageError(
        "OBJECT_STORAGE_PROVIDER_TEMPORARY_FAILURE",
        "temporary provider failure",
        { retryable: true },
      );
    }
    this.onWrite?.();
    if (this.delayMs > 0) {
      await waitForDelay(this.delayMs, request.signal);
    }
    const chunks: Buffer[] = [];
    for await (const rawChunk of request.source) {
      const chunk = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk);
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const checksumSha256 = createHash("sha256")
      .update(bytes)
      .digest("hex");
    if (
      BigInt(bytes.byteLength) !== request.expectedSizeBytes ||
      checksumSha256 !== request.expectedChecksumSha256
    ) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_CHECKSUM_MISMATCH",
        "fake checksum mismatch",
      );
    }
    this.objects.set(request.objectKey, {
      bytes,
      checksumSha256,
      idempotencyKey: request.idempotencyKey,
    });
    if (this.dropWriteResponseOnce) {
      this.dropWriteResponseOnce = false;
      throw new ObjectStorageError(
        "OBJECT_STORAGE_WRITE_UNCERTAIN",
        "response lost after immutable write",
      );
    }
    const providerVersionId = this.wrongVersionOnce
      ? "wrong-provider-version"
      : versionIdFor(bytes);
    this.wrongVersionOnce = false;
    return this.writeResult(request, bytes, providerVersionId);
  }

  async discoverExact(
    request: ObjectStorageExactDiscoveryRequest,
  ): Promise<ObjectStorageExactDiscoveryResult> {
    this.discoveryCount += 1;
    this.discoveryKeys.push(request.idempotencyKey);
    const object = this.objects.get(request.objectKey);
    if (!object) {
      return { status: "NOT_FOUND", requestId: request.idempotencyKey };
    }
    if (this.useDiscoveryRawOverride) {
      return this.discoveryRawOverride as ObjectStorageExactDiscoveryResult;
    }
    if (object.idempotencyKey !== request.idempotencyKey) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_BINDING_INVALID",
        "discovery idempotency identity does not match write result",
      );
    }
    if (
      BigInt(object.bytes.byteLength) !== request.expectedSizeBytes ||
      object.checksumSha256 !== request.expectedChecksumSha256
    ) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_CHECKSUM_MISMATCH",
        "discovered object does not match snapshot",
      );
    }
    const result = {
      status: "FOUND" as const,
      version: {
        ...this.provider,
        objectKey: request.objectKey,
        providerVersionId: versionIdFor(object.bytes),
        providerGeneration: 1n,
      },
      sizeBytes: BigInt(object.bytes.byteLength),
      checksumSha256: object.checksumSha256,
      etag: null,
      requestId: request.idempotencyKey,
    };
    if (this.discoveryMetadataOverride) {
      return {
        ...result,
        sizeBytes:
          this.discoveryMetadataOverride.sizeBytes,
        checksumSha256:
          this.discoveryMetadataOverride.checksumSha256,
      } as ObjectStorageExactDiscoveryResult;
    }
    return result;
  }

  async readExact(
    request: ObjectStorageExactReadRequest,
  ): Promise<ObjectStorageExactReadResult> {
    this.readCount += 1;
    if (this.useReadRawOverride) {
      return this.readRawOverride as ObjectStorageExactReadResult;
    }
    const object = this.objects.get(request.version.objectKey);
    if (!object) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_NOT_FOUND",
        "fake object missing",
      );
    }
    if (this.mutateRequestVersionOnRead) {
      request.version.providerVersionId = "served-version-B";
    }
    if (
      (this.servedVersionTransform === null &&
        !this.mutateRequestVersionOnRead &&
        (request.version.providerVersionId !== versionIdFor(object.bytes) ||
          request.version.providerGeneration !== 1n)) ||
      object.checksumSha256 !== request.expectedChecksumSha256 ||
      BigInt(object.bytes.byteLength) !== request.expectedSizeBytes
    ) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_VERSION_MISMATCH",
        "fake exact read mismatch",
      );
    }
    const servedVersion = {
      ...this.provider,
      objectKey: request.version.objectKey,
      providerVersionId: request.version.providerVersionId,
      providerGeneration: request.version.providerGeneration,
    };
    const result = {
      bytes: object.bytes,
      sizeBytes: BigInt(object.bytes.byteLength),
      checksumSha256: object.checksumSha256,
      servedVersion:
        (this.servedVersionTransform?.(servedVersion) ??
          servedVersion) as ObjectStorageVersionIdentity,
      requestId: request.version.providerVersionId,
    };
    if (this.readMetadataOverride) {
      return {
        ...result,
        sizeBytes: this.readMetadataOverride.sizeBytes,
        checksumSha256:
          this.readMetadataOverride.checksumSha256,
      } as ObjectStorageExactReadResult;
    }
    return result;
  }

  private writeResult(
    request: ObjectStorageWriteRequest,
    bytes: Buffer,
    providerVersionId: string,
  ): ObjectStorageWriteResult {
    const result = {
      version: {
        ...this.provider,
        objectKey: request.objectKey,
        providerVersionId,
        providerGeneration: 1n,
      },
      sizeBytes: BigInt(bytes.byteLength),
      checksumSha256: createHash("sha256")
        .update(bytes)
        .digest("hex"),
      etag: null,
      requestId: request.idempotencyKey,
    };
    if (this.writeMetadataOverride) {
      return {
        ...result,
        sizeBytes: this.writeMetadataOverride.sizeBytes,
        checksumSha256:
          this.writeMetadataOverride.checksumSha256,
      } as ObjectStorageWriteResult;
    }
    if (this.useWriteRequestIdOverride) {
      return {
        ...result,
        requestId: this.writeRequestIdOverride,
      } as ObjectStorageWriteResult;
    }
    if (this.writeResultTransform) {
      return this.writeResultTransform(result) as ObjectStorageWriteResult;
    }
    return result;
  }
}

function cloneAdapterWithProvider(
  source: StrictObjectStorageAdapter,
  overrides: Partial<StrictObjectStorageAdapter["provider"]>,
): StrictObjectStorageAdapter {
  const clone = new StrictObjectStorageAdapter();
  for (const [key, value] of source.objects) {
    clone.objects.set(key, value);
  }
  Object.assign(clone.provider, overrides);
  return clone;
}

async function waitForDelay(
  delayMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal?.aborted) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_WRITE_UNCERTAIN",
      "write aborted",
    );
  }
  await new Promise<void>((resolve, reject) => {
    const finish = (): void => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const abort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(
        new ObjectStorageError(
          "OBJECT_STORAGE_WRITE_UNCERTAIN",
          "write aborted",
        ),
      );
    };
    const timer = setTimeout(finish, delayMs);
    signal?.addEventListener(
      "abort",
      abort,
      { once: true },
    );
  });
}

function upload(
  adapter: ObjectStorageAdapter,
  overrides: Partial<
    Pick<
      CompleteObjectUploadInput,
      | "nodeEnvironment"
      | "leaseMs"
      | "leaseRenewIntervalMs"
      | "malwareScanner"
    >
  > = {},
): ReturnType<typeof completeObjectUpload> {
  const input: CompleteObjectUploadInput = {
    actor,
    projectId: "project-1",
    intentId: "intent-1",
    requestContentLength: PDF_BYTES.byteLength,
    requestMimeType: "application/pdf",
    source: Readable.from([PDF_BYTES]),
    requestId: "request-1",
    objectStorage: adapter,
    nodeEnvironment: overrides.nodeEnvironment ?? "test",
    leaseMs: overrides.leaseMs ?? 120_000,
    leaseRenewIntervalMs:
      overrides.leaseRenewIntervalMs ?? 60_000,
    malwareScanner: overrides.malwareScanner,
  };
  return completeObjectUpload(input);
}

beforeEach(() => {
  harness.reset();
  harness.seedProject("project-1", "customer-1");
  harness.seedPendingIntent({
    id: "intent-1",
    projectId: "project-1",
    uploadedById: actor.userId,
  });
});

describe("completeObjectUpload service fault injection", () => {
  function cleanScanner(
    checksumSha256 = PDF_HASH,
    sizeBytes = PDF_SIZE,
  ): MalwareScanner {
    return {
      engine: "COMMAND",
      scan: vi.fn(async () => ({
        verdict: "CLEAN" as const,
        engine: "COMMAND" as const,
        detectionName: null,
        scannedSizeBytes: sizeBytes,
        scannedChecksumSha256: checksumSha256,
        scannedAt: "2026-12-03T00:00:00.000Z",
        durationMs: 12,
      })),
    };
  }

  it("binds a clean scan result to the uploaded version checksum", async () => {
    const adapter = new StrictObjectStorageAdapter();
    const result = await upload(adapter, {
      malwareScanner: cleanScanner(),
      nodeEnvironment: "production",
    });
    const replay = await upload(adapter, {
      nodeEnvironment: "production",
    });
    const state = harness.currentState();

    expect(result.completionDisposition).toBe("FIRST_COMMIT");
    expect(replay.completionDisposition).toBe("REPLAY");
    expect(replay.version.id).toBe(result.version.id);
    expect(replay.extractionId).toBe(result.extractionId);
    expect(adapter.writeCount).toBe(1);
    expect(result.version.malwareScanStatus).toBe("CLEAN");
    expect(result.version.malwareScanDetail).toEqual(
      expect.objectContaining({
        scannerConfigured: true,
        engine: "COMMAND",
        scannedChecksumSha256: PDF_HASH,
        scannedSizeBytes: String(PDF_SIZE),
      }),
    );
    expect(state.fileVersions).toHaveLength(1);
    expect(adapter.writeCount).toBe(1);
  });

  it("rejects an infected scanner result before Provider write or FileVersion creation", async () => {
    const adapter = new StrictObjectStorageAdapter();
    const scanner: MalwareScanner = {
      engine: "COMMAND",
      scan: vi.fn(async () => ({
        verdict: "INFECTED" as const,
        engine: "COMMAND" as const,
        detectionName: "Test.EICAR",
        scannedSizeBytes: PDF_SIZE,
        scannedChecksumSha256: PDF_HASH,
        scannedAt: "2026-12-03T00:00:00.000Z",
        durationMs: 8,
      })),
    };

    await expect(
      upload(adapter, {
        malwareScanner: scanner,
        nodeEnvironment: "production",
      }),
    ).rejects.toMatchObject({ code: "MALWARE_DETECTED", status: 422 });
    expect(adapter.writeCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);
    expect(harness.files.size).toBe(0);
  });

  it("rejects an unavailable or timed-out scanner before Provider write", async () => {
    for (const [failure, code] of [
      ["UNAVAILABLE", "MALWARE_SCANNER_UNAVAILABLE"],
      ["TIMEOUT", "MALWARE_SCANNER_TIMEOUT"],
      ["PROTOCOL_ERROR", "MALWARE_SCANNER_PROTOCOL_ERROR"],
    ] as const) {
      harness.reset();
      harness.seedProject("project-1", "customer-1");
      harness.seedPendingIntent({
        id: "intent-1",
        projectId: "project-1",
        uploadedById: actor.userId,
      });
      const adapter = new StrictObjectStorageAdapter();
      const scanner: MalwareScanner = {
        engine: "COMMAND",
        scan: vi.fn(async () => {
          throw new MalwareScannerError(failure, failure);
        }),
      };

      await expect(
        upload(adapter, {
          malwareScanner: scanner,
          nodeEnvironment: "production",
        }),
      ).rejects.toMatchObject({ code, status: 503 });
      expect(adapter.writeCount).toBe(0);
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.files.size).toBe(0);
    }
  });

  it("rejects a missing production scanner before Provider write", async () => {
    const adapter = new StrictObjectStorageAdapter();

    await expect(
      upload(adapter, {
        nodeEnvironment: "production",
        malwareScanner: undefined,
      }),
    ).rejects.toMatchObject({
      code: "MALWARE_SCANNER_NOT_CONFIGURED",
      status: 503,
    });
    expect(adapter.writeCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("rejects a scan result that is not bound to the upload digest", async () => {
    const adapter = new StrictObjectStorageAdapter();

    await expect(
      upload(adapter, {
        malwareScanner: cleanScanner("f".repeat(64)),
        nodeEnvironment: "production",
      }),
    ).rejects.toMatchObject({
      code: "MALWARE_SCANNER_CONTENT_CHANGED",
      status: 409,
    });
    expect(adapter.writeCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("publishes one exact object and persists the same write identity", async () => {
    const adapter = new StrictObjectStorageAdapter();
    const result = await upload(adapter);
    const state = harness.currentState();

    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(0);
    expect(result.version.id).toBe(state.fileVersions[0]?.id);
    expect(state.intent?.status).toBe("COMPLETED");
    expect(state.attempt?.status).toBe("COMPLETED");
    expect(state.operation?.state).toBe("APPLIED");
    expect(state.operation?.writeIdempotencyKey).toBe(
      adapter.writeKeys[0],
    );
    expect(String(state.operation?.id)).toHaveLength(32);
    expect(String(state.attempt?.id)).toHaveLength(32);
    expect(state.binding?.state).toBe("VERIFIED");
    expect(state.fileVersions).toHaveLength(1);
    expect(harness.transactionOptions.length).toBeGreaterThan(0);
    for (const options of harness.transactionOptions) {
      expect(options).toEqual(
        expect.objectContaining({
          isolationLevel: "ReadCommitted",
        }),
      );
    }
    expect([...harness.files.values()]).toEqual([
      expect.objectContaining({
        createdByUploadIntentId: "intent-1",
        currentVersionId: state.fileVersions[0]?.id,
      }),
    ]);
  });

  it("uses the persisted write key after a Provider response loss", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.dropWriteResponseOnce = true;
    const result = await upload(adapter);
    const state = harness.currentState();

    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(1);
    expect(adapter.readCount).toBe(2);
    expect(adapter.discoveryKeys[0]).toBe(adapter.writeKeys[0]);
    expect(result.version.id).toBe(state.fileVersions[0]?.id);
    expect(state.fileVersions).toHaveLength(1);
    expect(harness.extractions.size).toBe(1);
    expect(state.binding).toMatchObject({
      state: "VERIFIED",
    });
  });

  it("recovers an internal upload after provider response loss without scheduling recognition", async () => {
    const intent = harness.intents.get("intent-1");
    if (!intent) throw new Error("Expected the seeded upload intent");
    intent.fulfillmentPurpose = "ACCEPTANCE_SUBMISSION";
    const adapter = new StrictObjectStorageAdapter();
    adapter.dropWriteResponseOnce = true;
    const complete = () => completeFulfillmentObjectUpload({
      actor, projectId: "project-1", intentId: "intent-1", requestId: "internal-recovery",
      requestContentLength: PDF_BYTES.byteLength, requestMimeType: "application/pdf",
      source: Readable.from([PDF_BYTES]), objectStorage: adapter, nodeEnvironment: "test",
      malwareScanner: cleanScanner(),
    });
    await expect(upload(adapter)).rejects.toMatchObject({ code: "UPLOAD_INTENT_NOT_FOUND" });
    const result = await complete();
    const replay = await complete();
    expect(result.version.fulfillmentInternal).toBe(true);
    expect(result.extractionId).toBeNull();
    expect(replay).toMatchObject({ version: { id: result.version.id }, extractionId: null, completionDisposition: "REPLAY" });
    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(1);
    expect(harness.extractions.size).toBe(0);
  });

  it("rejects a served-version mismatch during first-write readback", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
    });

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 409,
    });

    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(0);
    expect(adapter.readCount).toBe(1);
    const state = harness.currentState();
    expect(state.binding?.writeObservedAt).toBeNull();
    expect(state.fileVersions).toHaveLength(0);
    expect(harness.extractions.size).toBe(0);
  });

  it("isolates the expected version from Adapter in-place mutation", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.mutateRequestVersionOnRead = true;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 409,
    });

    expect(adapter.writeCount).toBe(1);
    expect(adapter.readCount).toBe(1);
    const state = harness.currentState();
    expect(state.binding?.writeObservedAt).toBeNull();
    expect(state.fileVersions).toHaveLength(0);
    expect(harness.extractions.size).toBe(0);
  });

  it("rejects a served-version mismatch during response-loss discovery readback", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.dropWriteResponseOnce = true;
    adapter.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
    });

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 409,
    });

    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(1);
    expect(adapter.readCount).toBe(1);
    expect(adapter.discoveryKeys[0]).toBe(adapter.writeKeys[0]);
    const state = harness.currentState();
    expect(state.binding?.writeObservedAt).toBeNull();
    expect(state.fileVersions).toHaveLength(0);
    expect(harness.extractions.size).toBe(0);
  });

  it("recovers an Observation DB failure by exact discovery on reentry", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.failNextOperationLock = true;

    await expect(upload(adapter)).rejects.toBeDefined();
    let state = harness.currentState();
    expect(state.intent?.status).toBe("UPLOADING");
    expect(state.attempt?.status).toBe("RECOVERY_REQUIRED");
    expect(state.operation?.state).toBe("UNKNOWN");
    expect(state.binding?.writeObservedAt).toBeNull();
    expect(state.fileVersions).toHaveLength(0);

    harness.expireCurrentLease("intent-1");
    await upload(adapter);
    state = harness.currentState();
    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(1);
    expect(adapter.discoveryKeys[0]).toBe(adapter.writeKeys[0]);
    expect(state.fileVersions).toHaveLength(1);
    expect(state.intent?.status).toBe("COMPLETED");
  });

  it.each([
    ["providerKind", { providerKind: "FAKE_OTHER" }],
    ["accountScopeRef", { accountScopeRef: "OTHER_ACCOUNT" }],
    ["region", { region: "OTHER_REGION" }],
    ["bucketOrContainer", { bucketOrContainer: "other-bucket" }],
  ] as const)(
    "rejects a persisted binding %s mismatch before Adapter calls",
    async (_field, overrides) => {
      const adapter = new StrictObjectStorageAdapter();
      harness.failNextOperationLock = true;
      await expect(upload(adapter)).rejects.toBeDefined();
      harness.expireCurrentLease("intent-1");

      const replacement = cloneAdapterWithProvider(
        adapter,
        overrides,
      );
      await expect(upload(replacement)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
        status: 503,
      });

      let state = harness.currentState();
      expect(replacement.writeCount).toBe(0);
      expect(replacement.discoveryCount).toBe(0);
      expect(replacement.readCount).toBe(0);
      expect(state.fileVersions).toHaveLength(0);
      expect(state.binding).toMatchObject({
        providerKind: adapter.provider.providerKind,
        accountScopeRef: adapter.provider.accountScopeRef,
        region: adapter.provider.region,
        bucketOrContainer: adapter.provider.bucketOrContainer,
        writeObservedAt: null,
      });

      await expect(upload(adapter)).resolves.toMatchObject({
        completionDisposition: "FIRST_COMMIT",
      });
      state = harness.currentState();
      expect(state.fileVersions).toHaveLength(1);
      expect(adapter.writeCount).toBe(1);
      expect(adapter.discoveryCount).toBe(1);
    },
  );

  it.each([
    {
      label: "wrong discovery size",
      override: {
        sizeBytes: PDF_SIZE + 1n,
        checksumSha256: PDF_HASH,
      },
      code: "OBJECT_STORAGE_SIZE_MISMATCH",
    },
    {
      label: "wrong discovery checksum",
      override: {
        sizeBytes: PDF_SIZE,
        checksumSha256: "f".repeat(64),
      },
      code: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
    },
    {
      label: "malformed discovery metadata",
      override: {
        sizeBytes: undefined,
        checksumSha256: PDF_HASH,
      },
      code: "OBJECT_STORAGE_PROTOCOL_ERROR",
    },
  ])(
    "rejects $label before exact read and never records Observation",
    async ({ override, code }) => {
      const adapter = new StrictObjectStorageAdapter();
      adapter.dropWriteResponseOnce = true;
      adapter.discoveryMetadataOverride = override;

      await expect(upload(adapter)).rejects.toMatchObject({ code });

      expect(adapter.writeCount).toBe(1);
      expect(adapter.discoveryCount).toBe(1);
      expect(adapter.readCount).toBe(0);
      expect(harness.currentState().binding?.writeObservedAt)
        .toBeNull();
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it.each([
    {
      label: "write result",
      configure(adapter: StrictObjectStorageAdapter) {
        adapter.writeMetadataOverride = {
          sizeBytes: undefined,
          checksumSha256: PDF_HASH,
        };
      },
    },
    {
      label: "exact read result",
      configure(adapter: StrictObjectStorageAdapter) {
        adapter.readMetadataOverride = {
          sizeBytes: PDF_SIZE,
          checksumSha256: undefined,
        };
      },
    },
  ])(
    "rejects malformed $label metadata as a protocol error",
    async ({ configure }) => {
      const adapter = new StrictObjectStorageAdapter();
      configure(adapter);

      await expect(upload(adapter)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        status: 503,
      });

      expect(adapter.writeCount).toBe(1);
      expect(harness.currentState().binding?.writeObservedAt)
        .toBeNull();
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it.each([
    ["null result", null],
    ["missing status", {}],
    ["unknown status", { status: "UNKNOWN", requestId: null }],
    [
      "null version",
      {
        status: "FOUND",
        version: null,
        sizeBytes: PDF_SIZE,
        checksumSha256: PDF_HASH,
        etag: null,
        requestId: "r3",
      },
    ],
    [
      "undefined generation",
      {
        status: "FOUND",
        version: {
          providerKind: "FAKE_TEST",
          accountScopeRef: "TEST_ACCOUNT",
          region: "TEST_REGION",
          bucketOrContainer: "test-bucket",
          objectKey: "objects/recovery",
          providerVersionId: "version-1",
          providerGeneration: undefined,
        },
        sizeBytes: PDF_SIZE,
        checksumSha256: PDF_HASH,
        etag: null,
        requestId: "r3",
      },
    ],
  ])(
    "rejects malformed discovery result without publishing: %s",
    async (_label, rawResult) => {
      const adapter = new StrictObjectStorageAdapter();
      adapter.dropWriteResponseOnce = true;
      adapter.useDiscoveryRawOverride = true;
      adapter.discoveryRawOverride = rawResult;

      await expect(upload(adapter)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        status: 503,
      });

      expect(adapter.readCount).toBe(0);
      expect(harness.currentState().binding?.writeObservedAt)
        .toBeNull();
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it.each([
    ["null write result", null],
    ["undefined write result", undefined],
  ])(
    "rejects malformed immutable-write result: %s",
    async (_label, rawResult) => {
      const adapter = new StrictObjectStorageAdapter();
      adapter.useWriteRawOverride = true;
      adapter.writeRawOverride = rawResult;

      await expect(upload(adapter)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        status: 503,
      });
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it("rejects an invalid immutable-write requestId", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.useWriteRequestIdOverride = true;
    adapter.writeRequestIdOverride = 42;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      status: 503,
    });
    expect(harness.currentState().fileVersions).toHaveLength(0);
    expect(harness.extractions.size).toBe(0);
  });

  it.each([
    {
      label: "Provider account",
      expectedCode:
        "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      mutate(result: ObjectStorageWriteResult) {
        return {
          ...result,
          version: {
            ...result.version,
            accountScopeRef: "OTHER_ACCOUNT",
          },
        };
      },
    },
    {
      label: "object key",
      expectedCode: "OBJECT_STORAGE_VERSION_MISMATCH",
      mutate(result: ObjectStorageWriteResult) {
        return {
          ...result,
          version: {
            ...result.version,
            objectKey: "objects/wrong",
          },
        };
      },
    },
    {
      label: "size",
      expectedCode: "OBJECT_STORAGE_SIZE_MISMATCH",
      mutate(result: ObjectStorageWriteResult) {
        return {
          ...result,
          sizeBytes: result.sizeBytes + 1n,
        };
      },
    },
    {
      label: "checksum",
      expectedCode: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
      mutate(result: ObjectStorageWriteResult) {
        return {
          ...result,
          checksumSha256: "f".repeat(64),
        };
      },
    },
  ])(
    "rejects a successful write response with conflicting $label before discovery",
    async ({ expectedCode, mutate }) => {
      const adapter = new StrictObjectStorageAdapter();
      adapter.writeResultTransform = mutate;

      await expect(upload(adapter)).rejects.toMatchObject({
        code: expectedCode,
      });

      expect(adapter.writeCount).toBe(1);
      expect(adapter.discoveryCount).toBe(0);
      expect(adapter.readCount).toBe(0);
      const state = harness.currentState();
      expect(state.intent?.status).toBe("UPLOADING");
      expect(state.attempt?.status).toBe("RECOVERY_REQUIRED");
      expect(state.operation?.state).toBe("UNKNOWN");
      expect(state.binding?.writeObservedAt).toBeNull();
      expect(state.fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it.each([
    null,
    undefined,
    {},
    {
      bytes: PDF_BYTES,
      sizeBytes: PDF_SIZE,
      checksumSha256: PDF_HASH,
      requestId: 42,
    },
  ])(
    "rejects malformed exact-read result without publication",
    async (rawResult) => {
      const adapter = new StrictObjectStorageAdapter();
      adapter.useReadRawOverride = true;
      adapter.readRawOverride = rawResult;

      await expect(upload(adapter)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        status: 503,
      });
      expect(harness.currentState().binding?.writeObservedAt)
        .toBeNull();
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it.each([
    ["null Provider", null],
    ["undefined Provider", undefined],
    [
      "wrong Provider field type",
      {
        providerKind: "FAKE_TEST",
        accountScopeRef: 42,
        region: "TEST_REGION",
        bucketOrContainer: "test-bucket",
      },
    ],
  ])(
    "rejects malformed Adapter %s before environment and external calls",
    async (_label, providerValue) => {
      const adapter = new StrictObjectStorageAdapter();
      Object.defineProperty(adapter, "provider", {
        configurable: true,
        value: providerValue,
      });

      await expect(upload(adapter)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        status: 503,
      });

      expect(adapter.writeCount).toBe(0);
      expect(adapter.discoveryCount).toBe(0);
      expect(adapter.readCount).toBe(0);
      expect(harness.currentState().fileVersions).toHaveLength(0);
      expect(harness.extractions.size).toBe(0);
    },
  );

  it("rejects a replacement Adapter after an Observation was persisted", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";
    await expect(upload(adapter)).rejects.toBeDefined();
    expect(harness.currentState().binding?.writeObservedAt)
      .toBeInstanceOf(Date);
    harness.expireCurrentLease("intent-1");

    const replacement = cloneAdapterWithProvider(adapter, {
      accountScopeRef: "OTHER_ACCOUNT",
    });
    await expect(upload(replacement)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      status: 503,
    });
    expect(replacement.discoveryCount).toBe(0);
    expect(replacement.readCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);

    await expect(upload(adapter)).resolves.toMatchObject({
      completionDisposition: "FIRST_COMMIT",
    });
    expect(adapter.discoveryCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("rejects a replacement Adapter after a Provider write response was lost", async () => {
    const original = new StrictObjectStorageAdapter();
    original.dropWriteResponseOnce = true;
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";

    await expect(upload(original)).rejects.toBeDefined();
    expect(original.writeCount).toBe(1);
    expect(original.discoveryCount).toBe(1);
    expect(harness.currentState().binding?.writeObservedAt)
      .toBeInstanceOf(Date);

    const replacement = cloneAdapterWithProvider(original, {
      accountScopeRef: "OTHER_ACCOUNT",
    });
    harness.expireCurrentLease("intent-1");
    await expect(upload(replacement)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      status: 503,
    });
    expect(replacement.writeCount).toBe(0);
    expect(replacement.discoveryCount).toBe(0);
    expect(replacement.readCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("rejects a replacement Adapter after lease reclamation", async () => {
    const original = new StrictObjectStorageAdapter();
    harness.failNextOperationLock = true;
    await expect(upload(original)).rejects.toBeDefined();
    harness.expireCurrentLease("intent-1");

    const replacement = cloneAdapterWithProvider(original, {
      region: "OTHER_REGION",
    });
    await expect(upload(replacement)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      status: 503,
    });
    expect(replacement.writeCount).toBe(0);
    expect(replacement.discoveryCount).toBe(0);
    expect(replacement.readCount).toBe(0);
  });

  it("rejects a persisted objectKey mismatch before exact discovery", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.failNextOperationLock = true;
    await expect(upload(adapter)).rejects.toBeDefined();
    harness.expireCurrentLease("intent-1");
    const binding = harness.currentState().binding;
    if (!binding) {
      throw new Error("EXPECTED_BINDING");
    }
    const stored = harness.bindings.get(String(binding.id));
    if (!stored) {
      throw new Error("EXPECTED_STORED_BINDING");
    }
    const originalObjectKey = String(stored.objectKey);
    stored.objectKey = "objects/wrong-object";
    adapter.readCount = 0;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "UPLOAD_RECOVERY_CHAIN_INVALID",
      status: 409,
    });
    expect(adapter.discoveryCount).toBe(0);
    expect(adapter.readCount).toBe(0);

    stored.objectKey = originalObjectKey;
    await expect(upload(adapter)).resolves.toMatchObject({
      completionDisposition: "FIRST_COMMIT",
    });
  });

  it("rejects a persisted Provider version mismatch without publishing", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";
    await expect(upload(adapter)).rejects.toBeDefined();
    harness.expireCurrentLease("intent-1");
    const binding = harness.currentState().binding;
    if (!binding) {
      throw new Error("EXPECTED_BINDING");
    }
    const stored = harness.bindings.get(String(binding.id));
    if (!stored) {
      throw new Error("EXPECTED_STORED_BINDING");
    }
    const originalVersion = String(stored.providerVersionId);
    stored.providerVersionId = "wrong-provider-version";

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_VERSION_MISMATCH",
      status: 409,
    });
    expect(harness.currentState().fileVersions).toHaveLength(0);

    stored.providerVersionId = originalVersion;
    harness.expireCurrentLease("intent-1");
    await expect(upload(adapter)).resolves.toMatchObject({
      completionDisposition: "FIRST_COMMIT",
    });
  });

  it("rejects a persisted Provider generation mismatch without publishing", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";
    await expect(upload(adapter)).rejects.toBeDefined();
    harness.expireCurrentLease("intent-1");
    const binding = harness.currentState().binding;
    if (!binding) {
      throw new Error("EXPECTED_BINDING");
    }
    const stored = harness.bindings.get(String(binding.id));
    if (!stored) {
      throw new Error("EXPECTED_STORED_BINDING");
    }
    const originalGeneration = stored.providerGeneration;
    stored.providerGeneration = 99n;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_VERSION_MISMATCH",
      status: 409,
    });
    expect(harness.currentState().fileVersions).toHaveLength(0);

    stored.providerGeneration = originalGeneration;
    harness.expireCurrentLease("intent-1");
    await expect(upload(adapter)).resolves.toMatchObject({
      completionDisposition: "FIRST_COMMIT",
    });
  });

  it("confirms a Finalization COMMIT response loss without publishing twice", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "FINALIZATION";

    await expect(upload(adapter)).resolves.toMatchObject({
      version: { id: expect.any(String) },
    });
    expect(adapter.writeCount).toBe(1);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("recovers a reservation COMMIT response loss before dispatch", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "RESERVATION";

    await expect(upload(adapter)).rejects.toBeDefined();
    expect(adapter.writeCount).toBe(0);
    harness.expireCurrentLease("intent-1");
    await upload(adapter);

    expect(adapter.writeCount).toBe(1);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("does not overwrite the current version when expected-current changed", async () => {
    harness.reset();
    harness.seedProject("project-1", "customer-1");
    harness.seedFile({
      id: "file-1",
      projectId: "project-1",
      customerId: "customer-1",
      currentVersionId: "version-current",
    });
    harness.seedPendingIntent({
      id: "intent-1",
      projectId: "project-1",
      uploadedById: actor.userId,
      existingFileId: "file-1",
      expectedCurrentFileVersionId: "version-old",
    });
    const adapter = new StrictObjectStorageAdapter();

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "UPLOAD_TARGET_CHANGED",
    });
    expect(adapter.writeCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("retains recovery state on Provider temporary failure without a FileVersion", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.temporaryUnavailableOnce = true;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_UNAVAILABLE",
    });
    const state = harness.currentState();
    expect(state.fileVersions).toHaveLength(0);
    expect(state.operation?.state).toBe("UNKNOWN");
    expect(state.attempt?.status).toBe("RECOVERY_REQUIRED");
  });

  it("fails closed on an invalid Provider version without publishing", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.wrongVersionOnce = true;

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_VERSION_MISMATCH",
    });
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("runs two recovery entrants concurrently and publishes once", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.failNextOperationLock = true;
    await expect(upload(adapter)).rejects.toBeDefined();
    harness.expireCurrentLease("intent-1");

    const results = await Promise.allSettled([
      upload(adapter),
      upload(adapter),
    ]);
    const fulfilled = results.filter(
      (result) => result.status === "fulfilled",
    );
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(adapter.writeCount).toBe(1);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("rejects a late old-generation update after recovery takeover", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.failNextOperationLock = true;
    await expect(upload(adapter)).rejects.toBeDefined();
    const staleOperation = harness.currentState().operation;
    if (!staleOperation) {
      throw new Error("EXPECTED_STALE_OPERATION");
    }
    const staleOwner = staleOperation.ownerToken;
    const staleGeneration = staleOperation.fencingGeneration;
    harness.expireCurrentLease("intent-1");
    await upload(adapter);

    const staleWrite = await harness.storageObjectOperation.updateMany({
      where: {
        id: String(staleOperation.id),
        ownerToken: staleOwner,
        fencingGeneration: staleGeneration,
        state: "UNKNOWN",
      },
      data: {
        state: "APPLIED",
        completedAt: new Date(),
      },
    });

    expect(staleWrite.count).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("recovers a Finalization pre-commit failure from durable observation", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.failFinalizationBeforeCommit = true;

    await expect(upload(adapter)).rejects.toBeDefined();
    let state = harness.currentState();
    expect(state.fileVersions).toHaveLength(0);
    expect(state.binding?.writeObservedAt).toBeInstanceOf(Date);

    harness.expireCurrentLease("intent-1");
    await upload(adapter);
    state = harness.currentState();
    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(0);
    expect(state.fileVersions).toHaveLength(1);
  });

  it("recovers an Observation COMMIT response loss from the committed row", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";

    await expect(upload(adapter)).rejects.toBeDefined();
    expect(harness.currentState().binding?.writeObservedAt)
      .toBeInstanceOf(Date);
    harness.expireCurrentLease("intent-1");
    await upload(adapter);

    expect(adapter.writeCount).toBe(1);
    expect(adapter.discoveryCount).toBe(0);
    expect(harness.currentState().fileVersions).toHaveLength(1);
  });

  it("rejects served-version mismatch when re-reading a persisted Observation", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "BINDING_OBSERVATION";

    await expect(upload(adapter)).rejects.toBeDefined();
    const observedBinding = harness.currentState().binding;
    expect(observedBinding?.writeObservedAt).toBeInstanceOf(Date);
    const originalVersionId = observedBinding?.providerVersionId;
    adapter.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
    });
    harness.expireCurrentLease("intent-1");

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 409,
    });

    expect(adapter.discoveryCount).toBe(0);
    expect(harness.currentState().binding?.providerVersionId).toBe(
      originalVersionId,
    );
    expect(harness.currentState().fileVersions).toHaveLength(0);
    expect(harness.extractions.size).toBe(0);
  });

  it("fails closed when the durable write identity is missing", async () => {
    const adapter = new StrictObjectStorageAdapter();
    harness.nextCommitResponseLoss = "RESERVATION";
    await expect(upload(adapter)).rejects.toBeDefined();

    const operation = harness.currentState().operation;
    if (!operation) {
      throw new Error("EXPECTED_OPERATION");
    }
    const storedOperation = harness.operations.get(operation.id);
    if (!storedOperation) {
      throw new Error("EXPECTED_STORED_OPERATION");
    }
    storedOperation.writeIdempotencyKey = null;
    harness.expireCurrentLease("intent-1");

    await expect(upload(adapter)).rejects.toMatchObject({
      code: "UPLOAD_RECOVERY_WRITE_IDENTITY_MISSING",
    });
    expect(adapter.writeCount).toBe(0);
  });

  it("aborts the old executor when heartbeat identity is lost", async () => {
    const adapter = new StrictObjectStorageAdapter();
    adapter.delayMs = 80;
    adapter.onWrite = () => {
      harness.failNextLeaseLookup = true;
    };

    await expect(
      upload(adapter, {
        leaseMs: 200,
        leaseRenewIntervalMs: 10,
      }),
    ).rejects.toMatchObject({
      code: "OBJECT_STORAGE_WRITE_UNCERTAIN",
    });
    expect(harness.currentState().fileVersions).toHaveLength(0);
  });

  it("rejects direct Local Adapter injection outside development/test", async () => {
    const adapter = new LocalObjectStorageAdapter("storage/private");

    await expect(
      upload(adapter, { nodeEnvironment: "production" }),
    ).rejects.toMatchObject({
      code: "OBJECT_STORAGE_ADAPTER_NOT_ALLOWED",
    });
    expect(harness.currentState().intent?.status).toBe("PENDING");
  });
});
