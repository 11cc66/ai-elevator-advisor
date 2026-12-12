import { createHash } from "node:crypto";

import type { FileRecognitionJob } from "@elevator/contracts";
import {
  ObjectStorageError,
  type ObjectStorageExactReadRequest,
  type ObjectStorageReadCapability,
  type ObjectStorageVersionIdentity,
} from "@elevator/file-storage";
import type { PrismaClient } from "@prisma/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { processFileRecognitionJob } from "../src/file-processing.js";
import { FileProcessingLeaseLostError } from "../src/file-processing-lease.js";
import { PdfParserError } from "../src/pdf-parser-client.js";

const PDF_BYTES = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF",
);

type ExtractionRow = {
  id: string;
  fileVersionId: string;
  extractionVersion: number;
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
  attempt: number;
  processingToken: string | null;
  leaseExpiresAt: Date | null;
  nextAttemptAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  safeErrorCode: string | null;
  safeErrorMessage: string | null;
};

type FileVersionRow = {
  id: string;
  storageKey: string;
  storageBackend: "OBJECT_STORE" | "LEGACY_LOCAL";
  sizeBytes: bigint;
  checksumSha256: string;
  detectedMimeType: string;
  uploadStatus: "UPLOADED";
  validationStatus: "PASSED";
  integrityStatus: "VERIFIED" | "FAILED";
  malwareScanStatus: "SCAN_UNAVAILABLE";
  recognitionStatus: string;
  creationOperationAttemptId: string;
  uploadedById: string;
};

type SecurityEventRow = {
  eventType: string;
  severity: string;
  policyCode: string;
  safeErrorCode?: string;
};

type AuditRow = {
  action: string;
  reason?: string;
};

type BindingRow = {
  state: string;
  operationId: string;
  objectKey: string;
  providerKind: string;
  accountScopeRef: string;
  region: string;
  bucketOrContainer: string;
  providerVersionId: string;
  providerGeneration: bigint | null;
  sizeBytes: bigint;
  checksumSha256: string;
  writeObservedAt: Date | null;
};

type HarnessSnapshot = {
  extraction: ExtractionRow;
  version: FileVersionRow;
  binding: BindingRow;
};

function cloneDate(value: Date | null): Date | null {
  return value ? new Date(value.getTime()) : null;
}

class WorkerIntegrityPrismaHarness {
  extraction: ExtractionRow = {
    id: "extraction-1",
    fileVersionId: "version-1",
    extractionVersion: 1,
    status: "QUEUED",
    attempt: 0,
    processingToken: null,
    leaseExpiresAt: null,
    nextAttemptAt: null,
    startedAt: null,
    completedAt: null,
    safeErrorCode: null,
    safeErrorMessage: null,
  };

  version: FileVersionRow = {
    id: "version-1",
    storageKey: "objects/object-1",
    storageBackend: "OBJECT_STORE",
    sizeBytes: BigInt(PDF_BYTES.byteLength),
    checksumSha256: createHash("sha256")
      .update(PDF_BYTES)
      .digest("hex"),
    detectedMimeType: "application/pdf",
    uploadStatus: "UPLOADED",
    validationStatus: "PASSED",
    integrityStatus: "VERIFIED",
    malwareScanStatus: "SCAN_UNAVAILABLE",
    recognitionStatus: "QUEUED",
    creationOperationAttemptId: "operation-1",
    uploadedById: "user-1",
  };

  binding: BindingRow = {
    state: "VERIFIED",
    operationId: "operation-1",
    objectKey: "objects/object-1",
    providerKind: "FAKE_TEST",
    accountScopeRef: "ACCOUNT_A",
    region: "REGION_A",
    bucketOrContainer: "bucket-a",
    providerVersionId: "version-1",
    providerGeneration: 1n,
    sizeBytes: BigInt(PDF_BYTES.byteLength),
    checksumSha256: createHash("sha256")
      .update(PDF_BYTES)
      .digest("hex"),
    writeObservedAt: new Date(),
  };

  readonly securityEvents: SecurityEventRow[] = [];
  readonly auditLogs: AuditRow[] = [];
  failNextSecurityEvent = false;
  failNextAudit = false;

  reset(): void {
    this.extraction = {
      id: "extraction-1",
      fileVersionId: "version-1",
      extractionVersion: 1,
      status: "QUEUED",
      attempt: 0,
      processingToken: null,
      leaseExpiresAt: null,
      nextAttemptAt: null,
      startedAt: null,
      completedAt: null,
      safeErrorCode: null,
      safeErrorMessage: null,
    };
    this.version = {
      id: "version-1",
      storageKey: "objects/object-1",
      storageBackend: "OBJECT_STORE",
      sizeBytes: BigInt(PDF_BYTES.byteLength),
      checksumSha256: createHash("sha256")
        .update(PDF_BYTES)
        .digest("hex"),
      detectedMimeType: "application/pdf",
      uploadStatus: "UPLOADED",
      validationStatus: "PASSED",
      integrityStatus: "VERIFIED",
      malwareScanStatus: "SCAN_UNAVAILABLE",
      recognitionStatus: "QUEUED",
      creationOperationAttemptId: "operation-1",
      uploadedById: "user-1",
    };
    this.binding = {
      state: "VERIFIED",
      operationId: "operation-1",
      objectKey: "objects/object-1",
      providerKind: "FAKE_TEST",
      accountScopeRef: "ACCOUNT_A",
      region: "REGION_A",
      bucketOrContainer: "bucket-a",
      providerVersionId: "version-1",
      providerGeneration: 1n,
      sizeBytes: BigInt(PDF_BYTES.byteLength),
      checksumSha256: createHash("sha256")
        .update(PDF_BYTES)
        .digest("hex"),
      writeObservedAt: new Date(),
    };
    this.securityEvents.length = 0;
    this.auditLogs.length = 0;
    this.failNextSecurityEvent = false;
    this.failNextAudit = false;
  }

  readonly fileExtraction = {
    findUnique: async (args: {
      where: { id: string };
      include?: unknown;
    }) => {
      if (args.where.id !== this.extraction.id) {
        return null;
      }
      return {
        ...this.extraction,
        fileVersion: {
          ...this.version,
          storageObjectBinding: { ...this.binding },
          file: {
            id: "file-1",
            customerId: "customer-1",
            projectId: "project-1",
            buildingId: null,
            installationUnitId: null,
            dataClassification: "DEMO_MOCK",
          },
        },
      };
    },
    findUniqueOrThrow: async (args: {
      where: { id: string };
      select?: unknown;
    }) => {
      if (args.where.id !== this.extraction.id) {
        throw new Error("EXTRACTION_NOT_FOUND");
      }
      return { attempt: this.extraction.attempt };
    },
    findFirst: async () => ({
      id: this.extraction.id,
      extractionVersion: this.extraction.extractionVersion,
    }),
    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      if (args.where.id !== this.extraction.id) {
        return { count: 0 };
      }
      const or = Array.isArray(args.where.OR)
        ? args.where.OR
        : [];
      const queued = or.some(
        (candidate) =>
          typeof candidate === "object" &&
          candidate !== null &&
          "status" in candidate &&
          candidate.status === "QUEUED",
      );
      const expiredProcessing = or.some((candidate) => {
        if (
          typeof candidate !== "object" ||
          candidate === null ||
          !("status" in candidate) ||
          candidate.status !== "PROCESSING" ||
          !("leaseExpiresAt" in candidate) ||
          typeof candidate.leaseExpiresAt !== "object" ||
          candidate.leaseExpiresAt === null ||
          !("lt" in candidate.leaseExpiresAt) ||
          !(candidate.leaseExpiresAt.lt instanceof Date)
        ) {
          return false;
        }
        return (
          this.extraction.leaseExpiresAt !== null &&
          this.extraction.leaseExpiresAt.getTime() <
            candidate.leaseExpiresAt.lt.getTime()
        );
      });
      const claimable =
        args.where.status === undefined
          ? queued || expiredProcessing
          : args.where.status === this.extraction.status;
      const tokenMatches =
        args.where.processingToken === undefined ||
        args.where.processingToken === this.extraction.processingToken;
      const leaseGreater = args.where.leaseExpiresAt as
        | { gt?: Date }
        | undefined;
      const leaseStillValid =
        !leaseGreater?.gt ||
        (this.extraction.leaseExpiresAt !== null &&
          this.extraction.leaseExpiresAt.getTime() >
            leaseGreater.gt.getTime());
      if (!claimable || !tokenMatches || !leaseStillValid) {
        return { count: 0 };
      }

      const data = args.data;
      if (
        data.status === undefined &&
        data.leaseExpiresAt instanceof Date
      ) {
        this.extraction.leaseExpiresAt =
          cloneDate(data.leaseExpiresAt);
      } else if (data.status === "PROCESSING") {
        this.extraction.status = "PROCESSING";
        this.extraction.processingToken =
          typeof data.processingToken === "string"
            ? data.processingToken
            : null;
        this.extraction.leaseExpiresAt =
          data.leaseExpiresAt instanceof Date
            ? cloneDate(data.leaseExpiresAt)
            : null;
        this.extraction.nextAttemptAt = null;
        this.extraction.startedAt =
          data.startedAt instanceof Date
            ? cloneDate(data.startedAt)
            : null;
        this.extraction.completedAt = null;
        this.extraction.attempt += 1;
      } else {
        this.extraction.status =
          data.status === "FAILED" ? "FAILED" : this.extraction.status;
        this.extraction.processingToken = null;
        this.extraction.leaseExpiresAt = null;
        this.extraction.nextAttemptAt = null;
        this.extraction.safeErrorCode =
          typeof data.safeErrorCode === "string"
            ? data.safeErrorCode
            : null;
        this.extraction.safeErrorMessage =
          typeof data.safeErrorMessage === "string"
            ? data.safeErrorMessage
            : null;
        this.extraction.completedAt =
          data.completedAt instanceof Date
            ? cloneDate(data.completedAt)
            : null;
      }
      return { count: 1 };
    },
  };

  readonly fileVersion = {
    updateMany: async (args: {
      where: { id: string };
      data: {
        integrityStatus?: "VERIFIED" | "FAILED";
      };
    }) => {
      if (args.where.id !== this.version.id) {
        return { count: 0 };
      }
      if (args.data.integrityStatus) {
        this.version.integrityStatus =
          args.data.integrityStatus;
      }
      return { count: 1 };
    },
    update: async (args: {
      where: { id: string };
      data: {
        integrityStatus?: "VERIFIED" | "FAILED";
        recognitionStatus?: string;
      };
    }) => {
      if (args.where.id !== this.version.id) {
        throw new Error("FILE_VERSION_NOT_FOUND");
      }
      if (args.data.integrityStatus) {
        this.version.integrityStatus =
          args.data.integrityStatus;
      }
      if (args.data.recognitionStatus) {
        this.version.recognitionStatus =
          args.data.recognitionStatus;
      }
      return { ...this.version };
    },
  };

  readonly user = {
    findUnique: async () => ({ id: "user-1" }),
  };

  readonly userRole = {
    findMany: async () => [
      {
        scope: "GLOBAL",
        role: {
          permissions: [
            { permissionCode: "file.upload" },
            { permissionCode: "file.unscanned.test_access" },
          ],
        },
      },
    ],
  };

  readonly fileSecurityEvent = {
    createMany: async (args: {
      data: SecurityEventRow[];
    }) => {
      if (this.failNextSecurityEvent) {
        this.failNextSecurityEvent = false;
        throw new Error("SIMULATED_SECURITY_EVENT_FAILURE");
      }
      this.securityEvents.push(
        ...args.data.map((event) => ({ ...event })),
      );
      return { count: args.data.length };
    },
  };

  readonly auditLog = {
    create: async (args: { data: AuditRow }) => {
      if (this.failNextAudit) {
        this.failNextAudit = false;
        throw new Error("SIMULATED_AUDIT_FAILURE");
      }
      this.auditLogs.push({ ...args.data });
      return { id: `audit-${this.auditLogs.length}` };
    },
  };

  async $queryRaw(
    strings: TemplateStringsArray,
  ): Promise<unknown> {
    const query = strings.join("?");
    if (query.includes("current_database()")) {
      return [
        {
          databaseName: "elevator_advisor_test",
          databaseRole: "elevator_test_app",
        },
      ];
    }
    if (query.includes('FROM "system_metadata"')) {
      return [{ value: "worker-integrity-marker" }];
    }
    throw new Error(`UNSUPPORTED_RAW_QUERY:${query}`);
  }

  async $transaction<T>(
    callback: (tx: this) => Promise<T>,
  ): Promise<T> {
    const before = this.#snapshot();
    const events = structuredClone(this.securityEvents);
    const audit = structuredClone(this.auditLogs);
    try {
      return await callback(this);
    } catch (error) {
      this.#restore(before);
      this.securityEvents.splice(
        0,
        this.securityEvents.length,
        ...events,
      );
      this.auditLogs.splice(0, this.auditLogs.length, ...audit);
      throw error;
    }
  }

  stealClaim(token = "worker-b-token"): void {
    this.extraction.processingToken = token;
    this.extraction.leaseExpiresAt = new Date(
      Date.now() + 120_000,
    );
    this.extraction.attempt += 1;
  }

  expireClaim(): void {
    this.extraction.leaseExpiresAt = new Date(
      Date.now() - 1_000,
    );
  }

  #snapshot(): HarnessSnapshot {
    return structuredClone({
      extraction: this.extraction,
      version: this.version,
      binding: this.binding,
    });
  }

  #restore(
    snapshot: HarnessSnapshot,
  ): void {
    this.extraction = snapshot.extraction;
    this.version = snapshot.version;
    this.binding = snapshot.binding;
  }
}

class FaultInjectingObjectStorage
  implements ObjectStorageReadCapability
{
  readonly provider = {
    providerKind: "FAKE_TEST",
    accountScopeRef: "ACCOUNT_A",
    region: "REGION_A",
    bucketOrContainer: "bucket-a",
  };

  readonly capabilities = {
    immutableWrite: "UNSUPPORTED" as const,
    exactVersionRead: "SUPPORTED" as const,
    exactVersionIdentity: "SUPPORTED" as const,
    checksumReadback: "SUPPORTED" as const,
    exactWriteDiscovery: "UNSUPPORTED" as const,
  };

  bytes = PDF_BYTES;
  reportedSizeBytes = BigInt(PDF_BYTES.byteLength);
  reportedChecksumSha256 = createHash("sha256")
    .update(PDF_BYTES)
    .digest("hex");
  failureCode: ObjectStorageError["code"] | null = null;
  readCount = 0;
  onRead?: () => void;
  useRawRead = false;
  rawRead: unknown = null;
  servedVersionTransform:
    | ((version: ObjectStorageExactReadRequest["version"]) => unknown)
    | null = null;
  mutateRequestVersionOnRead = false;

  async readExact(
    request: ObjectStorageExactReadRequest,
  ) {
    this.readCount += 1;
    this.onRead?.();
    if (this.failureCode) {
      throw new ObjectStorageError(
        this.failureCode,
        "injected Provider failure",
      );
    }
    if (this.useRawRead) {
      return this.rawRead as Awaited<
        ReturnType<ObjectStorageReadCapability["readExact"]>
      >;
    }
    if (this.mutateRequestVersionOnRead) {
      request.version.providerVersionId = "served-version-B";
    }
    const servedVersion =
      this.servedVersionTransform?.(request.version) ??
      request.version;
    return {
      bytes: this.bytes,
      sizeBytes: this.reportedSizeBytes,
      checksumSha256: this.reportedChecksumSha256,
      servedVersion:
        servedVersion as ObjectStorageVersionIdentity,
      requestId: "request-1",
    };
  }
}

const harness = new WorkerIntegrityPrismaHarness();

function job(): FileRecognitionJob {
  return {
    extractionId: "extraction-1",
    fileVersionId: "version-1",
    requestedByUserId: "user-1",
    trigger: "UPLOAD",
  };
}

function processWith(
  objectStorage: FaultInjectingObjectStorage | undefined,
  readObject?: (
    storage: {
      verifyObjectChecksum: (
        objectKey: string,
        expectedChecksumSha256: string,
      ) => Promise<{
        valid: boolean;
        actualChecksumSha256: string;
      }>;
      readVerifiedObject: (input: {
        objectKey: string;
        expectedSizeBytes: bigint;
        expectedChecksumSha256: string;
        maxBytes: bigint;
      }) => Promise<{
        bytes: Buffer;
        sizeBytes: bigint;
        checksumSha256: string;
      }>;
      openReadStream: (objectKey: string) => NodeJS.ReadableStream;
    },
    storageKey: string,
    expectedSizeBytes: bigint,
    expectedChecksumSha256: string,
  ) => Promise<Buffer>,
) {
  return processFileRecognitionJob(job(), {
    prisma: harness as unknown as PrismaClient,
    objectStorage,
    storage: {
      verifyObjectChecksum: vi.fn(async () => ({
        valid: true,
        actualChecksumSha256: harness.version.checksumSha256,
      })),
      readVerifiedObject: vi.fn(async () => ({
        bytes: PDF_BYTES,
        sizeBytes: BigInt(PDF_BYTES.byteLength),
        checksumSha256: harness.version.checksumSha256,
      })),
      openReadStream: vi.fn(() => {
        throw new Error("OPEN_READ_STREAM_UNUSED");
      }),
    },
    readObject,
    parsePdf: vi.fn(async () => {
      throw new Error("PDF_PARSE_SHOULD_NOT_RUN");
    }),
  });
}

beforeEach(() => {
  harness.reset();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("DATABASE_URL", "postgresql://redacted");
  vi.stubEnv("FILE_ACCESS_MODE", "test");
  vi.stubEnv("TEST_DATABASE_MARKER", "worker-integrity-marker");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Worker object storage Provider and content integrity", () => {
  it.each([
    ["providerKind", "OTHER_PROVIDER"],
    ["accountScopeRef", "ACCOUNT_B"],
    ["region", "REGION_B"],
    ["bucketOrContainer", "bucket-b"],
  ] as const)(
    "rejects a persisted Provider %s mismatch before Adapter read",
    async (field, value) => {
      const storage = new FaultInjectingObjectStorage();
      storage.provider[field] = value;

      await expect(processWith(storage)).resolves.toBe("BLOCKED");

      expect(storage.readCount).toBe(0);
      expect(harness.version.integrityStatus).toBe("VERIFIED");
      expect(harness.extraction).toMatchObject({
        status: "FAILED",
        safeErrorCode:
          "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      });
      expect(harness.version.recognitionStatus).toBe("BLOCKED");
      expect(harness.securityEvents).toEqual([
        expect.objectContaining({
          eventType: "VALIDATION_FAILED",
          policyCode:
            "PROCESSING_OBJECT_STORAGE_OPERATIONAL_FAILURE",
        }),
      ]);
      expect(harness.auditLogs).toEqual([
        expect.objectContaining({
          action: "file.extraction.blocked",
        }),
      ]);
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
        region: "REGION_A",
        bucketOrContainer: "bucket-a",
      },
    ],
  ])(
    "rejects malformed Adapter %s before claim or external read",
    async (_label, providerValue) => {
      const storage = new FaultInjectingObjectStorage();
      Object.defineProperty(storage, "provider", {
        configurable: true,
        value: providerValue,
      });

      await expect(processWith(storage)).rejects.toMatchObject({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      });

      expect(storage.readCount).toBe(0);
      expect(harness.version.integrityStatus).toBe("VERIFIED");
      expect(harness.extraction).toMatchObject({
        status: "QUEUED",
        processingToken: null,
      });
      expect(harness.securityEvents).toHaveLength(0);
      expect(harness.auditLogs).toHaveLength(0);
    },
  );

  it("blocks same-content served-version mismatch without damaging the FileVersion", async () => {
    const storage = new FaultInjectingObjectStorage();
    storage.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
      providerGeneration: 2n,
    });

    await expect(processWith(storage)).resolves.toBe("BLOCKED");

    expect(storage.readCount).toBe(1);
    expect(harness.version.integrityStatus).toBe("VERIFIED");
    expect(harness.extraction).toMatchObject({
      status: "FAILED",
      safeErrorCode: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
    });
    expect(harness.version.recognitionStatus).toBe("BLOCKED");
    expect(harness.securityEvents).toEqual([
      expect.objectContaining({
        eventType: "VALIDATION_FAILED",
        policyCode:
          "PROCESSING_OBJECT_STORAGE_OPERATIONAL_FAILURE",
        details: expect.objectContaining({
          failureKind: "SERVED_VERSION_MISMATCH",
        }),
      }),
    ]);
    expect(harness.auditLogs).toEqual([
      expect.objectContaining({
        action: "file.extraction.blocked",
      }),
    ]);
    expect(harness.auditLogs).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "file.extraction.completed",
        }),
      ]),
    );
  });

  it("isolates Worker expectations from Adapter in-place mutation", async () => {
    const storage = new FaultInjectingObjectStorage();
    storage.mutateRequestVersionOnRead = true;

    await expect(processWith(storage)).resolves.toBe("BLOCKED");

    expect(harness.version.integrityStatus).toBe("VERIFIED");
    expect(harness.extraction).toMatchObject({
      status: "FAILED",
      safeErrorCode: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
    });
    expect(harness.version.recognitionStatus).toBe("BLOCKED");
    expect(harness.auditLogs).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "file.extraction.completed",
        }),
      ]),
    );
  });

  it("rejects served-version B before handling corrupt B content", async () => {
    const storage = new FaultInjectingObjectStorage();
    const corrupt = Buffer.from(PDF_BYTES);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    storage.bytes = corrupt;
    storage.reportedChecksumSha256 = createHash("sha256")
      .update(corrupt)
      .digest("hex");
    storage.servedVersionTransform = (version) => ({
      ...version,
      providerVersionId: "served-version-B",
    });

    await expect(processWith(storage)).resolves.toBe("BLOCKED");

    expect(harness.version.integrityStatus).toBe("VERIFIED");
    expect(harness.extraction).toMatchObject({
      status: "FAILED",
      safeErrorCode: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
    });
    expect(harness.version.recognitionStatus).toBe("BLOCKED");
    expect(harness.auditLogs).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "file.extraction.completed",
        }),
      ]),
    );
  });

  it.each([
    {
      label: "same-length different content",
      bytes: Buffer.concat([
        Buffer.from(PDF_BYTES.subarray(0, 1)),
        Buffer.from([PDF_BYTES[1]! ^ 1]),
        PDF_BYTES.subarray(2),
      ]),
      reportedSizeBytes: BigInt(PDF_BYTES.byteLength),
      reportedChecksumSha256: createHash("sha256")
        .update(PDF_BYTES)
        .digest("hex"),
      expectedCode: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
    },
    {
      label: "truncated content",
      bytes: PDF_BYTES.subarray(0, PDF_BYTES.byteLength - 1),
      reportedSizeBytes: BigInt(PDF_BYTES.byteLength - 1),
      reportedChecksumSha256: createHash("sha256")
        .update(PDF_BYTES.subarray(0, PDF_BYTES.byteLength - 1))
        .digest("hex"),
      expectedCode: "OBJECT_STORAGE_SIZE_MISMATCH",
    },
    {
      label: "appended content",
      bytes: Buffer.concat([PDF_BYTES, Buffer.from("x")]),
      reportedSizeBytes: BigInt(PDF_BYTES.byteLength + 1),
      reportedChecksumSha256: createHash("sha256")
        .update(Buffer.concat([PDF_BYTES, Buffer.from("x")]))
        .digest("hex"),
      expectedCode: "OBJECT_STORAGE_SIZE_MISMATCH",
    },
    {
      label: "wrong Provider object version",
      bytes: PDF_BYTES,
      reportedSizeBytes: BigInt(PDF_BYTES.byteLength),
      reportedChecksumSha256: createHash("sha256")
        .update(PDF_BYTES)
        .digest("hex"),
      adapterFailureCode:
        "OBJECT_STORAGE_VERSION_MISMATCH" as const,
      expectedCode: "OBJECT_STORAGE_VERSION_MISMATCH",
    },
  ])(
    "blocks $label and marks the FileVersion failed",
    async ({
      bytes,
      reportedSizeBytes,
      reportedChecksumSha256,
      adapterFailureCode,
      expectedCode,
    }) => {
      const storage = new FaultInjectingObjectStorage();
      storage.bytes = bytes;
      storage.reportedSizeBytes = reportedSizeBytes;
      storage.reportedChecksumSha256 = reportedChecksumSha256;
      storage.failureCode = adapterFailureCode ?? null;

      await expect(processWith(storage)).resolves.toBe("FAILED");

      expect(storage.readCount).toBe(1);
      expect(harness.version.integrityStatus).toBe("FAILED");
      expect(harness.extraction).toMatchObject({
        status: "FAILED",
        safeErrorCode: expectedCode,
      });
      expect(harness.version.recognitionStatus).toBe("FAILED");
      expect(harness.securityEvents).toHaveLength(1);
      expect(
        harness.securityEvents[0]?.eventType,
      ).toMatch(
        expectedCode === "OBJECT_STORAGE_CHECKSUM_MISMATCH"
          ? "CHECKSUM_MISMATCH"
          : "VALIDATION_FAILED",
      );
      expect(harness.auditLogs).toEqual([
        expect.objectContaining({
          action: "file.extraction.failed",
        }),
      ]);
      expect(harness.auditLogs).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "file.extraction.completed",
          }),
        ]),
      );
    },
  );

  it.each([
    ["wrong size", BigInt(PDF_BYTES.byteLength + 1), PDF_BYTES],
    [
      "wrong checksum",
      BigInt(PDF_BYTES.byteLength),
      "f".repeat(64),
    ],
    ["missing size", undefined, PDF_BYTES],
    ["missing checksum", BigInt(PDF_BYTES.byteLength), null],
    ["wrong types", PDF_BYTES.byteLength, 42n],
    ["negative size", -1n, PDF_BYTES],
    [
      "invalid checksum",
      BigInt(PDF_BYTES.byteLength),
      "not-a-sha256",
    ],
  ] as const)(
    "blocks Provider protocol metadata error: %s without damaging the FileVersion",
    async (_label, reportedSizeBytes, reportedChecksumSha256) => {
      const storage = new FaultInjectingObjectStorage();
      storage.reportedSizeBytes =
        reportedSizeBytes as unknown as bigint;
      storage.reportedChecksumSha256 =
        reportedChecksumSha256 as unknown as string;

      await expect(processWith(storage)).resolves.toBe("BLOCKED");

      expect(storage.readCount).toBe(1);
      expect(harness.version.integrityStatus).toBe("VERIFIED");
      expect(harness.extraction).toMatchObject({
        status: "FAILED",
        safeErrorCode: "OBJECT_STORAGE_PROTOCOL_ERROR",
      });
      expect(harness.version.recognitionStatus).toBe("BLOCKED");
      expect(harness.securityEvents).toEqual([
        expect.objectContaining({
          eventType: "VALIDATION_FAILED",
          policyCode:
            "PROCESSING_OBJECT_STORAGE_OPERATIONAL_FAILURE",
        }),
      ]);
      expect(harness.auditLogs).toEqual([
        expect.objectContaining({
          action: "file.extraction.blocked",
        }),
      ]);
    },
  );

  it.each([
    ["null result", null],
    ["undefined result", undefined],
    ["empty object", {}],
    [
      "invalid requestId",
      {
        bytes: PDF_BYTES,
        sizeBytes: BigInt(PDF_BYTES.byteLength),
        checksumSha256: createHash("sha256")
          .update(PDF_BYTES)
          .digest("hex"),
        requestId: 42,
      },
    ],
  ])(
    "rejects malformed exact-read result: %s",
    async (_label, rawRead) => {
      const storage = new FaultInjectingObjectStorage();
      storage.useRawRead = true;
      storage.rawRead = rawRead;

      await expect(processWith(storage)).resolves.toBe("BLOCKED");
      expect(harness.version.integrityStatus).toBe("VERIFIED");
      expect(harness.extraction).toMatchObject({
        status: "FAILED",
        safeErrorCode: "OBJECT_STORAGE_PROTOCOL_ERROR",
      });
      expect(harness.securityEvents).toHaveLength(1);
    },
  );

  it("does not write integrity evidence after another worker owns the claim", async () => {
    const storage = new FaultInjectingObjectStorage();
    storage.bytes = Buffer.from(PDF_BYTES);
    storage.bytes[0] = (storage.bytes[0] ?? 0) ^ 1;
    storage.onRead = () => harness.stealClaim();

    await expect(processWith(storage)).rejects.toBeInstanceOf(
      FileProcessingLeaseLostError,
    );

    expect(harness.version.integrityStatus).toBe("VERIFIED");
    expect(harness.version.recognitionStatus).toBe("QUEUED");
    expect(harness.extraction).toMatchObject({
      status: "PROCESSING",
      processingToken: "worker-b-token",
    });
    expect(harness.securityEvents).toHaveLength(0);
    expect(harness.auditLogs).toHaveLength(0);
  });

  it("does not write integrity evidence after an expired claim", async () => {
    const storage = new FaultInjectingObjectStorage();
    storage.bytes = Buffer.from(PDF_BYTES);
    storage.bytes[0] = (storage.bytes[0] ?? 0) ^ 1;
    storage.onRead = () => harness.expireClaim();

    await expect(processWith(storage)).rejects.toBeInstanceOf(
      FileProcessingLeaseLostError,
    );

    expect(harness.version.integrityStatus).toBe("VERIFIED");
    expect(harness.version.recognitionStatus).toBe("QUEUED");
    expect(harness.extraction.status).toBe("PROCESSING");
    expect(harness.securityEvents).toHaveLength(0);
    expect(harness.auditLogs).toHaveLength(0);
  });

  it.each([
    ["security event", "failNextSecurityEvent"],
    ["audit", "failNextAudit"],
  ] as const)(
    "rolls back all integrity writes when the %s write fails",
    async (_label, failureField) => {
      const storage = new FaultInjectingObjectStorage();
      storage.bytes = Buffer.from(PDF_BYTES);
      storage.bytes[0] = (storage.bytes[0] ?? 0) ^ 1;
      let tokenBefore: string | null = null;
      storage.onRead = () => {
        tokenBefore = harness.extraction.processingToken;
      };
      harness[failureField] = true;

      await expect(processWith(storage)).rejects.toThrow(
        failureField === "failNextSecurityEvent"
          ? "SIMULATED_SECURITY_EVENT_FAILURE"
          : "SIMULATED_AUDIT_FAILURE",
      );

      expect(harness.version.integrityStatus).toBe("VERIFIED");
      expect(harness.version.recognitionStatus).toBe("QUEUED");
      expect(harness.extraction).toMatchObject({
        status: "PROCESSING",
        processingToken: tokenBefore,
      });
      expect(harness.securityEvents).toHaveLength(0);
      expect(harness.auditLogs).toHaveLength(0);
    },
  );

  it("blocks active ENOENT and FILE_TOO_LARGE reads as integrity failures", async () => {
    harness.version.storageBackend = "LEGACY_LOCAL";
    for (const error of [
      Object.assign(new Error("missing"), { code: "ENOENT" }),
      new PdfParserError("FILE_TOO_LARGE"),
    ]) {
      harness.reset();
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("DATABASE_URL", "postgresql://redacted");
      vi.stubEnv("FILE_ACCESS_MODE", "test");
      vi.stubEnv(
        "TEST_DATABASE_MARKER",
        "worker-integrity-marker",
      );
      harness.version.storageBackend = "LEGACY_LOCAL";

      await expect(
        processWith(undefined, async () => {
          throw error;
        }),
      ).resolves.toBe("FAILED");

      expect(harness.version.integrityStatus).toBe("FAILED");
      expect(harness.securityEvents).toHaveLength(1);
      expect(harness.auditLogs).toEqual([
        expect.objectContaining({
          action: "file.extraction.failed",
        }),
      ]);
    }
  });

  it("re-verifies Legacy or injected bytes before parsing", async () => {
    harness.version.storageBackend = "LEGACY_LOCAL";
    const corrupt = Buffer.from(PDF_BYTES);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;

    await expect(
      processWith(undefined, async () => corrupt),
    ).resolves.toBe("FAILED");

    expect(harness.version.integrityStatus).toBe("FAILED");
    expect(harness.extraction).toMatchObject({
      status: "FAILED",
      safeErrorCode: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
    });
    expect(harness.securityEvents).toHaveLength(1);
    expect(harness.auditLogs).toEqual([
      expect.objectContaining({
        action: "file.extraction.failed",
      }),
    ]);
  });
});
