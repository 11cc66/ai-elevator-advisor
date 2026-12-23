import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import {
  LocalObjectStorageAdapter,
  ObjectStorageError,
  type ObjectStorageReadCapability,
  type ObjectStorageExactReadRequest,
  type ObjectStorageExactReadResult,
} from "@elevator/file-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const update = vi.fn(async () => undefined);
  const securityCreate = vi.fn(async () => undefined);
  const auditAppend = vi.fn(async () => undefined);
  const version = {
    id: "version-1",
    fileId: "file-1",
    storageKey: "objects/object-1",
    storageBackend: "OBJECT_STORE",
    sizeBytes: 32n,
    checksumSha256: "0".repeat(64),
    uploadStatus: "UPLOADED",
    validationStatus: "PASSED",
    integrityStatus: "VERIFIED",
    malwareScanStatus: "CLEAN",
    detectedMimeType: "application/pdf",
    sanitizedFilename: "demo.pdf",
    creationOperationAttemptId: "operation-1",
    storageObjectBinding: {
      state: "VERIFIED",
      operationId: "operation-1",
      objectKey: "objects/object-1",
      sizeBytes: 32n,
      checksumSha256: "0".repeat(64),
      providerKind: "FAKE_TEST",
      accountScopeRef: "TEST",
      region: "TEST",
      bucketOrContainer: "bucket",
      providerVersionId: "version",
      providerGeneration: 1n,
      writeObservedAt: new Date(),
    },
  };
  return {
    update,
    securityCreate,
    auditAppend,
    version,
    prisma: {
      file: {
        findFirst: vi.fn(async () => ({
          id: "file-1",
          currentVersionId: "version-1",
        })),
      },
      fileVersion: {
        findFirst: vi.fn(async () => version),
        update,
      },
      fileSecurityEvent: {
        create: securityCreate,
      },
      auditLog: {
        create: vi.fn(async () => undefined),
      },
      $transaction: vi.fn(
        async (
          callback: (tx: {
            fileVersion: { update: typeof update };
            fileSecurityEvent: { create: typeof securityCreate };
          }) => Promise<unknown>,
        ) =>
          callback({
            fileVersion: { update },
            fileSecurityEvent: { create: securityCreate },
          }),
      ),
    },
  };
});

vi.mock("@/server/prisma", () => ({
  prisma: mocks.prisma,
}));

vi.mock("@/modules/audit/log", () => ({
  appendAuditLog: mocks.auditAppend,
}));

vi.mock("@/server/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import type { Actor } from "../src/modules/access/actor";
import {
  downloadResourcePool,
} from "../src/modules/files/download-resource-pool";
import { prepareFileDownload } from "../src/modules/files/download-service";

const PDF_BYTES = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF",
);
const PDF_HASH = createHash("sha256").update(PDF_BYTES).digest("hex");

const actor: Actor = {
  userId: "user-1",
  globalPermissions: new Set(),
  projectPermissions: new Map(),
};

async function seedVersion(): Promise<void> {
  const version = await mocks.prisma.fileVersion.findFirst();
  version.sizeBytes = BigInt(PDF_BYTES.byteLength);
  version.checksumSha256 = PDF_HASH;
  if (version.storageObjectBinding) {
    version.storageObjectBinding.sizeBytes = BigInt(PDF_BYTES.byteLength);
    version.storageObjectBinding.checksumSha256 = PDF_HASH;
  }
}

class ReadOnlyObjectStorage implements ObjectStorageReadCapability {
  readonly provider = {
    providerKind: "FAKE_TEST",
    accountScopeRef: "TEST",
    region: "TEST",
    bucketOrContainer: "bucket",
  };

  readonly capabilities = {
    immutableWrite: "UNSUPPORTED" as const,
    exactVersionRead: "SUPPORTED" as const,
    exactVersionIdentity: "SUPPORTED" as const,
    checksumReadback: "SUPPORTED" as const,
    exactWriteDiscovery: "UNSUPPORTED" as const,
  };

  corrupt = false;
  readCount = 0;
  returnedBytes: unknown = PDF_BYTES;
  reportedSizeBytes: unknown = BigInt(PDF_BYTES.byteLength);
  reportedChecksumSha256: unknown = PDF_HASH;
  useRawOverride = false;
  rawOverride: unknown = null;
  servedVersionTransform:
    | ((version: ObjectStorageExactReadRequest["version"]) => unknown)
    | null = null;
  mutateRequestVersionOnRead = false;
  readFailureCode:
    | "OBJECT_STORAGE_VERSION_MISMATCH"
    | "OBJECT_STORAGE_CHECKSUM_MISMATCH"
    | null = null;
  operationalFailureCode:
    | "OBJECT_STORAGE_PROVIDER_TEMPORARY_FAILURE"
    | "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE"
    | null = null;

  async readExact(
    request: ObjectStorageExactReadRequest,
  ) {
    this.readCount += 1;
    if (this.useRawOverride) {
      return this.rawOverride as ObjectStorageExactReadResult;
    }
    if (this.readFailureCode) {
      throw new ObjectStorageError(
        this.readFailureCode,
        "fake exact read failure",
      );
    }
    if (this.corrupt) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_CHECKSUM_MISMATCH",
        "corrupt object",
      );
    }
    if (this.operationalFailureCode) {
      throw new ObjectStorageError(
        this.operationalFailureCode,
        "operational failure",
      );
    }
    if (this.mutateRequestVersionOnRead) {
      request.version.providerVersionId = "served-version-B";
    }
    const servedVersion =
      this.servedVersionTransform?.(request.version) ??
      request.version;
    return {
      bytes: this.returnedBytes,
      sizeBytes: this.reportedSizeBytes,
      checksumSha256: this.reportedChecksumSha256,
      servedVersion,
      requestId: "read-1",
    } as ObjectStorageExactReadResult;
  }
}

function download(
  objectStorage?: ObjectStorageReadCapability,
  nodeEnvironment = "test",
) {
  return prepareFileDownload({
    actor,
    projectId: "project-1",
    fileId: "file-1",
    versionId: "version-1",
    requestId: "request-1",
    env: {
      NODE_ENV: nodeEnvironment,
      DATABASE_URL: "postgresql://redacted",
      LOG_LEVEL: "silent",
      BETTER_AUTH_URL: "http://127.0.0.1",
      BETTER_AUTH_SECRET: "x".repeat(32),
      PRIVATE_STORAGE_ROOT: "storage/private",
      UPLOAD_INTENT_TTL_MS: 30 * 60 * 1000,
      FILE_ACCESS_MODE: "enforce",
      MALWARE_SCANNER_ENGINE: "NONE",
      MALWARE_SCANNER_ARGS_JSON: "[]",
      MALWARE_SCANNER_HIT_EXIT_CODES: "1",
      MALWARE_SCANNER_TIMEOUT_MS: 15_000,
      FILE_PROCESSING_MAX_ATTEMPTS: 3,
      FILE_PROCESSING_RETRY_DELAY_SECONDS: 5,
      FILE_PROCESSING_RETRY_MAX_SECONDS: 60,
      FILE_PROCESSING_JOB_EXPIRE_SECONDS: 180,
      FILE_DOWNLOAD_MAX_CONCURRENT: 4,
      FILE_DOWNLOAD_BUFFER_BUDGET_BYTES: 64 * 1024 * 1024,
      FILE_DOWNLOAD_RESPONSE_TIMEOUT_MS: 30_000,
      PGBOSS_MANAGED_EXTERNALLY: "false",
    },
    storage: {
      verifyObjectChecksum: vi.fn(async () => ({
        valid: true,
        actualChecksumSha256: PDF_HASH,
      })),
      readVerifiedObject: vi.fn(async () => ({
        bytes: PDF_BYTES,
        sizeBytes: BigInt(PDF_BYTES.byteLength),
        checksumSha256: PDF_HASH,
      })),
      openReadStream: vi.fn(() => Readable.from([PDF_BYTES])),
    },
    objectStorage,
  });
}

async function captureDownloadFailure(
  objectStorage: ObjectStorageReadCapability,
): Promise<unknown> {
  try {
    const prepared = await download(objectStorage);
    prepared.release();
    return null;
  } catch (error) {
    return error;
  }
}

beforeEach(async () => {
  vi.clearAllMocks();
  await seedVersion();
  expect(downloadResourcePool.snapshot().activeCount).toBe(0);
});

describe("download object storage operational failures", () => {
  it("does not mark integrity failed when Adapter is unavailable", async () => {
    await expect(download()).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.securityCreate).toHaveBeenCalledTimes(1);
  });

  it("allows exact verification after Adapter recovery", async () => {
    const prepared = await download(new ReadOnlyObjectStorage());
    expect(prepared.body).toEqual(PDF_BYTES);
    prepared.release();
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          integrityStatus: "VERIFIED",
        }),
      }),
    );
    expect(mocks.auditAppend).toHaveBeenCalledTimes(1);
  });

  it("marks a real object hash failure as integrity failure", async () => {
    const adapter = new ReadOnlyObjectStorage();
    adapter.corrupt = true;
    await expect(download(adapter)).rejects.toMatchObject({
      code: "FILE_INTEGRITY_FAILED",
      status: 409,
    });
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { integrityStatus: "FAILED" },
      }),
    );
  });

  it("does not permanently fail integrity for temporary Provider outage", async () => {
    const adapter = new ReadOnlyObjectStorage();
    adapter.operationalFailureCode =
      "OBJECT_STORAGE_PROVIDER_TEMPORARY_FAILURE";
    const failure = await captureDownloadFailure(adapter);
    expect(failure).toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects direct Local Object Adapter injection outside local environments", async () => {
    await expect(
      download(new LocalObjectStorageAdapter("storage/private"), "production"),
    ).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("fails closed instead of reading LEGACY_LOCAL bytes in production", async () => {
    const version = await mocks.prisma.fileVersion.findFirst();
    mocks.prisma.fileVersion.findFirst.mockResolvedValueOnce({
      ...version,
      storageBackend: "LEGACY_LOCAL",
    });

    await expect(download(undefined, "production")).rejects.toMatchObject({
      code: "LEGACY_LOCAL_STORAGE_DISABLED",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([
    ["providerKind", "OTHER_PROVIDER"],
    ["accountScopeRef", "OTHER_ACCOUNT"],
    ["region", "OTHER_REGION"],
    ["bucketOrContainer", "other-bucket"],
  ] as const)(
    "rejects a Provider %s mismatch before exact read and keeps integrity state",
    async (field, value) => {
      const adapter = new ReadOnlyObjectStorage();
      adapter.provider[field] = value;

      const failure = await captureDownloadFailure(adapter);
      expect(failure).toMatchObject({
        code: "STORAGE_UNAVAILABLE",
        status: 503,
      });
      expect(adapter.readCount).toBe(0);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.securityCreate).toHaveBeenCalledTimes(1);
      expect(mocks.auditAppend).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "file.download_verified" }),
      );
      expect(downloadResourcePool.snapshot().activeCount).toBe(0);
    },
  );

  it.each([
    ["null Provider", null],
    ["undefined Provider", undefined],
    [
      "wrong Provider field type",
      {
        providerKind: "FAKE_TEST",
        accountScopeRef: "TEST",
        region: 42,
        bucketOrContainer: "bucket",
      },
    ],
  ])(
    "rejects malformed Adapter %s before environment and exact read",
    async (_label, providerValue) => {
      const adapter = new ReadOnlyObjectStorage();
      Object.defineProperty(adapter, "provider", {
        configurable: true,
        value: providerValue,
      });

      const failure = await captureDownloadFailure(adapter);
      expect(failure).toMatchObject({
        code: "STORAGE_UNAVAILABLE",
        status: 503,
      });
      expect(adapter.readCount).toBe(0);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.auditAppend).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "file.download_verified" }),
      );
      expect(downloadResourcePool.snapshot().activeCount).toBe(0);
    },
  );

  it("rejects same-content served-version mismatch without damaging the FileVersion", async () => {
    const adapter = new ReadOnlyObjectStorage();
    adapter.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
      providerGeneration: 2n,
    });

    const failure = await captureDownloadFailure(adapter);
    expect(failure).toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 503,
    });
    expect(adapter.readCount).toBe(1);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.securityCreate).toHaveBeenCalledTimes(1);
    expect(mocks.securityCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: "VALIDATION_FAILED",
          details: expect.objectContaining({
            errorCode: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
          }),
        }),
      }),
    );
    expect(mocks.auditAppend).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "file.download_verified" }),
    );
    expect(downloadResourcePool.snapshot().activeCount).toBe(0);
  });

  it("isolates download expectations from Adapter in-place mutation", async () => {
    const adapter = new ReadOnlyObjectStorage();
    adapter.mutateRequestVersionOnRead = true;

    const failure = await captureDownloadFailure(adapter);
    expect(failure).toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.auditAppend).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "file.download_verified" }),
    );
    expect(downloadResourcePool.snapshot().activeCount).toBe(0);
  });

  it("rejects served-version B before handling corrupt B content", async () => {
    const adapter = new ReadOnlyObjectStorage();
    const corrupt = Buffer.from(PDF_BYTES);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    adapter.returnedBytes = corrupt;
    adapter.reportedChecksumSha256 = createHash("sha256")
      .update(corrupt)
      .digest("hex");
    adapter.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
    });

    const failure = await captureDownloadFailure(adapter);
    expect(failure).toMatchObject({
      code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      status: 503,
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.auditAppend).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "file.download_verified" }),
    );
  });

  it.each([
    {
      label: "same-length different content",
      bytes: Buffer.from(PDF_BYTES),
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: PDF_HASH,
      flipByte: true,
    },
    {
      label: "truncated content",
      bytes: PDF_BYTES.subarray(0, PDF_BYTES.byteLength - 1),
      reportedSize: BigInt(PDF_BYTES.byteLength - 1),
      reportedChecksum: createHash("sha256")
        .update(PDF_BYTES.subarray(0, PDF_BYTES.byteLength - 1))
        .digest("hex"),
      flipByte: false,
    },
    {
      label: "appended content",
      bytes: Buffer.concat([PDF_BYTES, Buffer.from("x")]),
      reportedSize: BigInt(PDF_BYTES.byteLength + 1),
      reportedChecksum: createHash("sha256")
        .update(Buffer.concat([PDF_BYTES, Buffer.from("x")]))
        .digest("hex"),
      flipByte: false,
    },
    {
      label: "false correct size",
      bytes: PDF_BYTES.subarray(0, PDF_BYTES.byteLength - 1),
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: PDF_HASH,
      flipByte: false,
    },
    {
      label: "false correct checksum",
      bytes: Buffer.from(PDF_BYTES),
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: PDF_HASH,
      flipByte: true,
    },
  ])(
    "rejects $label without success audit",
    async ({ bytes, reportedSize, reportedChecksum, flipByte }) => {
      const adapter = new ReadOnlyObjectStorage();
      adapter.returnedBytes = bytes;
      adapter.reportedSizeBytes = reportedSize;
      adapter.reportedChecksumSha256 = reportedChecksum;
      if (flipByte) {
        const corrupt = Buffer.from(bytes);
        corrupt[0] = (corrupt[0] ?? 0) ^ 1;
        adapter.returnedBytes = corrupt;
      }

      const failure = await captureDownloadFailure(adapter);
      expect(failure).toMatchObject({
        code: "FILE_INTEGRITY_FAILED",
        status: 409,
      });
      expect(adapter.readCount).toBe(1);
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { integrityStatus: "FAILED" },
        }),
      );
      expect(mocks.securityCreate).toHaveBeenCalledTimes(1);
      expect(mocks.auditAppend).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "file.download_verified" }),
      );
      expect(downloadResourcePool.snapshot().activeCount).toBe(0);
    },
  );

  it.each([
    {
      label: "wrong reported size with correct bytes",
      reportedSize: BigInt(PDF_BYTES.byteLength + 1),
      reportedChecksum: PDF_HASH,
    },
    {
      label: "wrong reported checksum with correct bytes",
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: "f".repeat(64),
    },
    {
      label: "missing reported size",
      reportedSize: undefined,
      reportedChecksum: PDF_HASH,
    },
    {
      label: "missing reported checksum",
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: undefined,
    },
    {
      label: "both reported fields missing",
      reportedSize: undefined,
      reportedChecksum: undefined,
    },
    {
      label: "null reported fields",
      reportedSize: null,
      reportedChecksum: null,
    },
    {
      label: "wrong reported field types",
      reportedSize: PDF_BYTES.byteLength,
      reportedChecksum: 42n,
    },
    {
      label: "negative reported size",
      reportedSize: -1n,
      reportedChecksum: PDF_HASH,
    },
    {
      label: "invalid reported checksum",
      reportedSize: BigInt(PDF_BYTES.byteLength),
      reportedChecksum: "not-a-sha256",
    },
  ])(
    "rejects $label as a Provider protocol error without damaging the FileVersion",
    async ({ reportedSize, reportedChecksum }) => {
      const adapter = new ReadOnlyObjectStorage();
      adapter.reportedSizeBytes = reportedSize;
      adapter.reportedChecksumSha256 = reportedChecksum;

      const failure = await captureDownloadFailure(adapter);
      expect(failure).toMatchObject({
        code: "STORAGE_UNAVAILABLE",
        status: 503,
      });
      expect(adapter.readCount).toBe(1);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.securityCreate).toHaveBeenCalledTimes(1);
      expect(mocks.auditAppend).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "file.download_verified" }),
      );
      expect(downloadResourcePool.snapshot().activeCount).toBe(0);
    },
  );

  it.each([
    null,
    undefined,
    {},
    {
      bytes: PDF_BYTES,
      sizeBytes: BigInt(PDF_BYTES.byteLength),
      checksumSha256: PDF_HASH,
      requestId: 42,
    },
  ])(
    "rejects a malformed exact-read result without damaging the FileVersion",
    async (rawResult) => {
      const adapter = new ReadOnlyObjectStorage();
      adapter.useRawOverride = true;
      adapter.rawOverride = rawResult;

      const failure = await captureDownloadFailure(adapter);
      expect(failure).toMatchObject({
        code: "STORAGE_UNAVAILABLE",
        status: 503,
      });
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.auditAppend).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "file.download_verified" }),
      );
      expect(downloadResourcePool.snapshot().activeCount).toBe(0);
    },
  );

  it("rejects a wrong Provider object version", async () => {
    const adapter = new ReadOnlyObjectStorage();
    adapter.readFailureCode = "OBJECT_STORAGE_VERSION_MISMATCH";

    const failure = await captureDownloadFailure(adapter);
    expect(failure).toMatchObject({
      code: "FILE_INTEGRITY_FAILED",
      status: 409,
    });
    expect(adapter.readCount).toBe(1);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { integrityStatus: "FAILED" },
      }),
    );
    expect(mocks.auditAppend).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "file.download_verified" }),
    );
    expect(downloadResourcePool.snapshot().activeCount).toBe(0);
  });
});
