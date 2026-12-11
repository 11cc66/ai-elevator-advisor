import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import type { FileRecognitionJob } from "@elevator/contracts";
import {
  ObjectStorageError,
  type ObjectStorageAdapter,
  type ObjectStorageExactDiscoveryRequest,
  type ObjectStorageExactDiscoveryResult,
  type ObjectStorageExactReadRequest,
  type ObjectStorageExactReadResult,
  type ObjectStorageWriteRequest,
  type ObjectStorageWriteResult,
} from "@elevator/file-storage";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { processFileRecognitionJob } from "../../../../worker/src/file-processing";
import { FileProcessingLeaseLostError } from "../../../../worker/src/file-processing-lease";
import type { Actor } from "../../../src/modules/access/actor";
import { completeObjectUpload } from "../../../src/modules/files/object-upload-service";
import { createP13TestFileVersion } from "../../helpers/p13-file-version";
import { createTestPdf } from "../../fixtures/test-pdf";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured`);
  }
  return value;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

class ControlledObjectStorage implements ObjectStorageAdapter {
  readonly provider = {
    providerKind: "FAKE_R3",
    accountScopeRef: "ACCOUNT_R3",
    region: "REGION_R3",
    bucketOrContainer: "bucket-r3",
  };

  readonly capabilities = {
    immutableWrite: "SUPPORTED" as const,
    exactVersionRead: "SUPPORTED" as const,
    exactVersionIdentity: "SUPPORTED" as const,
    checksumReadback: "SUPPORTED" as const,
    exactWriteDiscovery: "SUPPORTED" as const,
  };

  bytes: Buffer | null = null;
  idempotencyKey: string | null = null;
  objectKey: string | null = null;
  pauseRead: (() => Promise<void>) | null = null;
  readReturnsCorruption = false;
  readCount = 0;

  async writeImmutable(
    request: ObjectStorageWriteRequest,
  ): Promise<ObjectStorageWriteResult> {
    const chunks: Buffer[] = [];
    for await (const rawChunk of request.source) {
      chunks.push(
        Buffer.isBuffer(rawChunk)
          ? rawChunk
          : Buffer.from(rawChunk),
      );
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
        "controlled write mismatch",
      );
    }
    this.bytes = bytes;
    this.idempotencyKey = request.idempotencyKey;
    this.objectKey = request.objectKey;
    return this.writeResult();
  }

  async discoverExact(
    request: ObjectStorageExactDiscoveryRequest,
  ): Promise<ObjectStorageExactDiscoveryResult> {
    const sourceBytes = this.bytes;
    if (!sourceBytes) {
      return { status: "NOT_FOUND", requestId: null };
    }
    return {
      status: "FOUND",
      version: this.versionIdentity(request.objectKey),
      sizeBytes: BigInt(sourceBytes.byteLength),
      checksumSha256: createHash("sha256")
        .update(sourceBytes)
        .digest("hex"),
      etag: null,
      requestId: this.idempotencyKey,
    };
  }

  async readExact(
    request: ObjectStorageExactReadRequest,
  ): Promise<ObjectStorageExactReadResult> {
    this.readCount += 1;
    if (this.pauseRead) {
      await this.pauseRead();
    }
    const sourceBytes = this.bytes;
    if (!sourceBytes) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_NOT_FOUND",
        "controlled object is missing",
      );
    }
    let actual = sourceBytes;
    if (this.readReturnsCorruption) {
      actual = Buffer.from(sourceBytes);
      actual[0] = (actual[0] ?? 0) ^ 1;
    }
    if (request.version.providerVersionId !== this.versionId()) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_VERSION_MISMATCH",
        "controlled version mismatch",
      );
    }
    return {
      bytes: actual,
      sizeBytes: BigInt(actual.byteLength),
      checksumSha256: createHash("sha256")
        .update(actual)
        .digest("hex"),
      servedVersion: this.versionIdentity(
        request.version.objectKey,
        actual,
      ),
      requestId: request.version.providerVersionId,
    };
  }

  clone(): ControlledObjectStorage {
    const clone = new ControlledObjectStorage();
    clone.bytes = this.bytes;
    clone.idempotencyKey = this.idempotencyKey;
    clone.objectKey = this.objectKey;
    return clone;
  }

  private versionId(): string {
    if (!this.bytes) {
      throw new Error("CONTROLLED_OBJECT_MISSING");
    }
    return `${createHash("sha256").update(this.bytes).digest("hex")}:` +
      `${this.bytes.byteLength}`;
  }

  private versionIdentity(
    objectKey = this.objectKey,
    bytes = this.bytes,
  ) {
    if (!objectKey) {
      throw new Error("CONTROLLED_OBJECT_KEY_MISSING");
    }
    if (!bytes) {
      throw new Error("CONTROLLED_OBJECT_MISSING");
    }
    return {
      ...this.provider,
      objectKey,
      providerVersionId:
        `${createHash("sha256").update(bytes).digest("hex")}:` +
        `${bytes.byteLength}`,
      providerGeneration: 1n,
    };
  }

  private writeResult(): ObjectStorageWriteResult {
    if (!this.bytes) {
      throw new Error("CONTROLLED_OBJECT_MISSING");
    }
    return {
      version: this.versionIdentity(),
      sizeBytes: BigInt(this.bytes.byteLength),
      checksumSha256: createHash("sha256")
        .update(this.bytes)
        .digest("hex"),
      etag: null,
      requestId: this.idempotencyKey,
    };
  }
}

const owner = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R3_OWNER_DATABASE_URL") },
  },
});
const workerPrismaA = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R3_WORKER_DATABASE_URL") },
  },
});
const workerPrismaB = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R3_WORKER_DATABASE_URL") },
  },
});
const correctPdf = createTestPdf([
  "R2 lease competition",
  "Worker B owns the final result",
]);
const correctChecksum = createHash("sha256")
  .update(correctPdf)
  .digest("hex");
let projectContext: {
  projectId: string;
  buildingId: string | null;
  installationUnitId: string | null;
  userId: string;
};

beforeAll(async () => {
  if (process.env.R3_PREFLIGHT_APPROVED !== "true") {
    throw new Error("R3_PREFLIGHT_NOT_APPROVED");
  }
  const project = await owner.project.findUniqueOrThrow({
    where: { id: requiredEnv("R3_PROJECT_ID") },
    select: {
      id: true,
      customer: {
        select: {
          userId: true,
        },
      },
      buildings: {
        orderBy: { createdAt: "asc" },
        take: 1,
        select: {
          id: true,
          installationUnits: {
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  });
  if (!project.customer.userId) {
    throw new Error("R2 project customer user is required");
  }
  projectContext = {
    projectId: project.id,
    buildingId: project.buildings[0]?.id ?? null,
    installationUnitId:
      project.buildings[0]?.installationUnits[0]?.id ?? null,
    userId: project.customer.userId,
  };
});

afterAll(async () => {
  await Promise.all([
    owner.$disconnect(),
    workerPrismaA.$disconnect(),
    workerPrismaB.$disconnect(),
  ]);
});

async function createQueuedExtraction(
  marker: string,
): Promise<{
  extractionId: string;
  fileVersionId: string;
  job: FileRecognitionJob;
}> {
  const version = await createP13TestFileVersion(owner, {
    uploadedById: projectContext.userId,
    projectId: projectContext.projectId,
    buildingId: projectContext.buildingId,
    installationUnitId: projectContext.installationUnitId,
    versionNumber: Math.floor(Date.now() / 1000) % 1_000_000,
    originalFilename: `${marker}.pdf`,
    sanitizedFilename: `${marker}.pdf`,
    declaredMimeType: "application/pdf",
    detectedMimeType: "application/pdf",
    sizeBytes: BigInt(correctPdf.byteLength),
    checksumSha256: correctChecksum,
    recognitionStatus: "QUEUED",
  });
  await owner.fileVersion.update({
    where: { id: version.id },
    data: { malwareScanStatus: "CLEAN" },
  });
  const extraction = await owner.fileExtraction.create({
    data: {
      fileVersionId: version.id,
      extractionVersion: 1,
      provider: "R3_TEST",
      providerVersion: "1",
      dataClassification: "DEMO_MOCK",
      status: "QUEUED",
      queuedAt: new Date(),
    },
  });
  return {
    extractionId: extraction.id,
    fileVersionId: version.id,
    job: {
      extractionId: extraction.id,
      fileVersionId: version.id,
      requestedByUserId: projectContext.userId,
      trigger: "UPLOAD",
    },
  };
}

async function createObjectStoreQueuedExtraction(
  marker: string,
): Promise<{
  adapter: ControlledObjectStorage;
  extractionId: string;
  fileVersionId: string;
  job: FileRecognitionJob;
}> {
  const adapter = new ControlledObjectStorage();
  const intent = await owner.fileUploadIntent.create({
    data: {
      requestKey: randomUUID(),
      requestFingerprint: correctChecksum,
      uploadedById: projectContext.userId,
      projectId: projectContext.projectId,
      buildingId: projectContext.buildingId,
      installationUnitId: projectContext.installationUnitId,
      existingFileId: null,
      expectedCurrentFileVersionId: null,
      displayName: `${marker}.pdf`,
      originalFilename: `${marker}.pdf`,
      sanitizedFilename: `${marker}.pdf`,
      declaredMimeType: "application/pdf",
      declaredSizeBytes: BigInt(correctPdf.byteLength),
      stagingKey: `staging/${randomUUID()}.part`,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    },
  });
  const actor: Actor = {
    userId: projectContext.userId,
    globalPermissions: new Set(),
    projectPermissions: new Map(),
  };
  const completed = await completeObjectUpload({
    actor,
    projectId: projectContext.projectId,
    intentId: intent.id,
    requestContentLength: correctPdf.byteLength,
    requestMimeType: "application/pdf",
    source: Readable.from([correctPdf]),
    requestId: `r3-object-store-${randomUUID()}`,
    objectStorage: adapter,
    database: owner,
    nodeEnvironment: "test",
    leaseMs: 120_000,
    leaseRenewIntervalMs: 60_000,
    malwareScanner: {
      engine: "COMMAND",
      scan: async () => ({
        verdict: "CLEAN",
        engine: "COMMAND",
        detectionName: null,
        scannedSizeBytes: BigInt(correctPdf.byteLength),
        scannedChecksumSha256: correctChecksum,
        scannedAt: new Date().toISOString(),
        durationMs: 1,
      }),
    },
  });
  return {
    adapter,
    extractionId: completed.extractionId,
    fileVersionId: completed.version.id,
    job: {
      extractionId: completed.extractionId,
      fileVersionId: completed.version.id,
      requestedByUserId: projectContext.userId,
      trigger: "UPLOAD",
    },
  };
}

type FailureTriggerKind = "security" | "audit";

interface FailureTriggerFixture {
  functionName: string;
  triggerName: string;
  drop: () => Promise<void>;
}

function safeFixtureName(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

async function functionExists(functionName: string): Promise<boolean> {
  const rows = await owner.$queryRawUnsafe<Array<{ exists: boolean }>>(
    'SELECT to_regprocedure($1) IS NOT NULL AS "exists"',
    `public."${functionName}"()`,
  );
  return rows[0]?.exists === true;
}

async function triggerExists(triggerName: string): Promise<boolean> {
  const rows = await owner.$queryRawUnsafe<Array<{ exists: boolean }>>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_trigger
       WHERE tgname = $1
         AND NOT tgisinternal
     ) AS "exists"`,
    triggerName,
  );
  return rows[0]?.exists === true;
}

async function createFailureTriggerFixture(input: {
  kind: FailureTriggerKind;
  objectId: string;
  functionName?: string;
  triggerName?: string;
  failSecondStatement?: boolean;
}): Promise<FailureTriggerFixture> {
  const functionName =
    input.functionName ??
    safeFixtureName(`r3_fail_${input.kind}`);
  const triggerName =
    input.triggerName ??
    safeFixtureName(`r3_fail_${input.kind}_trigger`);
  if (
    (await functionExists(functionName)) ||
    (await triggerExists(triggerName))
  ) {
    throw new Error("TEST_OBJECT_ALREADY_EXISTS");
  }

  const condition =
    input.kind === "security"
      ? `NEW."fileVersionId" = '${input.objectId}' AND
         NEW."policyCode" = 'PROCESSING_OBJECT_BINDING_PREFLIGHT'`
      : `NEW."objectId" = '${input.objectId}' AND
         NEW."action" = 'file.extraction.failed'`;
  const errorText =
    input.kind === "security"
      ? "R2_SECURITY_EVENT_FAILURE"
      : "R2_AUDIT_FAILURE";
  const tableName =
    input.kind === "security"
      ? "file_security_event"
      : "audit_log";
  let functionCreated = false;
  try {
    await owner.$executeRawUnsafe(`
      CREATE FUNCTION public."${functionName}"()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF ${condition} THEN
          RAISE EXCEPTION '${errorText}';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    functionCreated = true;
    if (input.failSecondStatement) {
      await owner.$executeRawUnsafe(
        "THIS IS AN INTENTIONAL R3 DDL FAILURE",
      );
    } else {
      await owner.$executeRawUnsafe(`
        CREATE TRIGGER "${triggerName}"
        BEFORE INSERT ON public."${tableName}"
        FOR EACH ROW EXECUTE FUNCTION public."${functionName}"();
      `);
    }
  } catch (error) {
    if (functionCreated && (await functionExists(functionName))) {
      await owner.$executeRawUnsafe(
        `DROP FUNCTION public."${functionName}"();`,
      );
    }
    throw error;
  }

  return {
    functionName,
    triggerName,
    drop: async () => {
      if (await triggerExists(triggerName)) {
        await owner.$executeRawUnsafe(
          `DROP TRIGGER "${triggerName}" ON public."${tableName}";`,
        );
      }
      if (await functionExists(functionName)) {
        await owner.$executeRawUnsafe(
          `DROP FUNCTION public."${functionName}"();`,
        );
      }
    },
  };
}

describe.sequential("Worker integrity writes under lease competition", () => {
  it("does not let stale Worker A overwrite Worker B's completed result", async () => {
    const fixture = await createQueuedExtraction(
      `r2-stale-${randomUUID()}`,
    );
    const aReadStarted = deferred();
    const releaseA = deferred();
    let tokenA: string | null = null;
    let tokenB: string | null = null;

    const processingA = processFileRecognitionJob(fixture.job, {
      prisma: workerPrismaA,
      leaseMs: 500,
      leaseRenewIntervalMs: 60_000,
      readObject: async () => {
        const claimed =
          await owner.fileExtraction.findUniqueOrThrow({
            where: { id: fixture.extractionId },
            select: { processingToken: true },
          });
        tokenA = claimed.processingToken;
        aReadStarted.resolve();
        await releaseA.promise;
        const corrupt = Buffer.from(correctPdf);
        corrupt[0] = (corrupt[0] ?? 0) ^ 1;
        return corrupt;
      },
    });
    await aReadStarted.promise;
    expect(tokenA).toBeTruthy();
    await owner.fileExtraction.update({
      where: { id: fixture.extractionId },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });

    try {
      await expect(
        processFileRecognitionJob(fixture.job, {
          prisma: workerPrismaB,
          leaseMs: 120_000,
          leaseRenewIntervalMs: 60_000,
          readObject: async () => {
            const claimed =
              await owner.fileExtraction.findUniqueOrThrow({
                where: { id: fixture.extractionId },
                select: { processingToken: true },
              });
            tokenB = claimed.processingToken;
            return correctPdf;
          },
        }),
      ).resolves.toBe("COMPLETED");

      releaseA.resolve();
      await expect(processingA).rejects.toBeInstanceOf(
        FileProcessingLeaseLostError,
      );

      const final = await owner.fileExtraction.findUniqueOrThrow({
      where: { id: fixture.extractionId },
      select: {
        status: true,
        attempt: true,
        processingToken: true,
        fileVersion: {
          select: {
            integrityStatus: true,
            recognitionStatus: true,
          },
        },
        _count: {
          select: {
            textBlocks: true,
          },
        },
      },
    });
      expect(final).toMatchObject({
      status: "COMPLETED",
      attempt: 2,
      processingToken: null,
      fileVersion: {
        integrityStatus: "VERIFIED",
        recognitionStatus: "COMPLETED",
      },
    });
      expect(tokenA).not.toBeNull();
      expect(tokenB).not.toBeNull();
      expect(tokenB).not.toBe(tokenA);
      console.log(
        `R3_COMPETITION_TOKENS tokenA=${tokenA} tokenB=${tokenB}`,
      );
      expect(
        await owner.fileSecurityEvent.count({
          where: { fileVersionId: fixture.fileVersionId },
        }),
      ).toBe(0);
      expect(
        await owner.auditLog.count({
          where: {
            objectId: fixture.fileVersionId,
            action: {
              in: [
                "file.extraction.failed",
                "file.extraction.blocked",
              ],
            },
          },
        }),
      ).toBe(0);
    } finally {
      releaseA.resolve();
      await Promise.allSettled([processingA]);
    }
  });

  it("does not write when A's lease expired without takeover", async () => {
    const fixture = await createQueuedExtraction(
      `r2-expired-${randomUUID()}`,
    );
    const readStarted = deferred();
    const releaseRead = deferred();
    const processing = processFileRecognitionJob(fixture.job, {
      prisma: workerPrismaA,
      leaseMs: 500,
      leaseRenewIntervalMs: 60_000,
      readObject: async () => {
        readStarted.resolve();
        await releaseRead.promise;
        throw new ObjectStorageError(
          "OBJECT_STORAGE_CHECKSUM_MISMATCH",
          "Worker A integrity failure after lease expiry",
        );
      },
    });
    await readStarted.promise;
    await owner.fileExtraction.update({
      where: { id: fixture.extractionId },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    releaseRead.resolve();

    await expect(processing).rejects.toBeInstanceOf(
      FileProcessingLeaseLostError,
    );
    const retained = await owner.fileExtraction.findUniqueOrThrow({
      where: { id: fixture.extractionId },
      select: {
        status: true,
        processingToken: true,
        fileVersion: {
          select: { integrityStatus: true },
        },
      },
    });
    expect(retained.status).toBe("PROCESSING");
    expect(retained.processingToken).toBeTruthy();
    expect(retained.fileVersion.integrityStatus).toBe("VERIFIED");
    expect(
      await owner.fileSecurityEvent.count({
        where: { fileVersionId: fixture.fileVersionId },
      }),
    ).toBe(0);
    expect(
      await owner.auditLog.count({
        where: {
          objectId: fixture.fileVersionId,
          action: {
            in: [
              "file.extraction.failed",
              "file.extraction.blocked",
            ],
          },
        },
      }),
    ).toBe(0);
  });

  it("fences a stale OBJECT_STORE read after B completes", async () => {
    const fixture = await createObjectStoreQueuedExtraction(
      `r3-object-store-${randomUUID()}`,
    );
    const readStarted = deferred();
    const releaseRead = deferred();
    const adapterA = fixture.adapter.clone();
    adapterA.pauseRead = async () => {
      readStarted.resolve();
      await releaseRead.promise;
    };
    adapterA.readReturnsCorruption = true;
    const adapterB = fixture.adapter.clone();

    const processingA = processFileRecognitionJob(fixture.job, {
      prisma: workerPrismaA,
      objectStorage: adapterA,
      leaseMs: 500,
      leaseRenewIntervalMs: 60_000,
    });
    await readStarted.promise;
    await owner.fileExtraction.update({
      where: { id: fixture.extractionId },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });

    try {
      await expect(
        processFileRecognitionJob(fixture.job, {
          prisma: workerPrismaB,
          objectStorage: adapterB,
          leaseMs: 120_000,
          leaseRenewIntervalMs: 60_000,
        }),
      ).resolves.toBe("COMPLETED");
      releaseRead.resolve();
      await expect(processingA).rejects.toBeInstanceOf(
        FileProcessingLeaseLostError,
      );

      const state = await owner.fileVersion.findUniqueOrThrow({
        where: { id: fixture.fileVersionId },
        select: {
          integrityStatus: true,
          recognitionStatus: true,
          extractions: {
            select: { status: true },
          },
          securityEvents: {
            select: { id: true },
          },
        },
      });
      expect(state).toMatchObject({
        integrityStatus: "VERIFIED",
        recognitionStatus: "COMPLETED",
        extractions: [{ status: "COMPLETED" }],
        securityEvents: [],
      });
      expect(
        await owner.auditLog.count({
          where: {
            objectId: fixture.fileVersionId,
            action: {
              in: [
                "file.extraction.failed",
                "file.extraction.blocked",
              ],
            },
          },
        }),
      ).toBe(0);
    } finally {
      releaseRead.resolve();
      await Promise.allSettled([processingA]);
    }
  });

  it("commits the complete failure evidence when A still owns the claim", async () => {
    const fixture = await createQueuedExtraction(
      `r2-active-${randomUUID()}`,
    );
    const corrupt = Buffer.from(correctPdf);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;

    await expect(
      processFileRecognitionJob(fixture.job, {
      prisma: workerPrismaA,
        leaseMs: 120_000,
        leaseRenewIntervalMs: 60_000,
        readObject: async () => corrupt,
      }),
    ).resolves.toBe("FAILED");

    const failed = await owner.fileExtraction.findUniqueOrThrow({
      where: { id: fixture.extractionId },
      select: {
        status: true,
        fileVersion: {
          select: {
            integrityStatus: true,
            recognitionStatus: true,
            securityEvents: {
              select: { eventType: true },
            },
          },
        },
      },
    });
    expect(failed).toMatchObject({
      status: "FAILED",
      fileVersion: {
        integrityStatus: "FAILED",
        recognitionStatus: "FAILED",
        securityEvents: [{ eventType: "CHECKSUM_MISMATCH" }],
      },
    });
    expect(
      await owner.auditLog.count({
        where: {
          objectId: fixture.fileVersionId,
          action: "file.extraction.failed",
        },
      }),
    ).toBe(1);
  });

  it("processes a real OBJECT_STORE corruption with INSERT-only event ACL", async () => {
    const fixture = await createObjectStoreQueuedExtraction(
      `r3-object-corrupt-${randomUUID()}`,
    );
    fixture.adapter.readReturnsCorruption = true;

    await expect(
      processFileRecognitionJob(fixture.job, {
        prisma: workerPrismaA,
        objectStorage: fixture.adapter,
        leaseMs: 120_000,
        leaseRenewIntervalMs: 60_000,
      }),
    ).resolves.toBe("FAILED");

    const state = await owner.fileVersion.findUniqueOrThrow({
      where: { id: fixture.fileVersionId },
      select: {
        integrityStatus: true,
        recognitionStatus: true,
        extractions: {
          select: { status: true, safeErrorCode: true },
        },
        securityEvents: {
          select: { eventType: true },
        },
      },
    });
    expect(state).toMatchObject({
      integrityStatus: "FAILED",
      recognitionStatus: "FAILED",
      extractions: [
        {
          status: "FAILED",
          safeErrorCode: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
        },
      ],
      securityEvents: [{ eventType: "CHECKSUM_MISMATCH" }],
    });
    expect(
      await owner.auditLog.count({
        where: {
          objectId: fixture.fileVersionId,
          action: "file.extraction.failed",
        },
      }),
    ).toBe(1);
  });

  it.each([
    {
      label: "security event",
      kind: "security" as const,
      expectedError: "R2_SECURITY_EVENT_FAILURE",
    },
    {
      label: "audit",
      kind: "audit" as const,
      expectedError: "R2_AUDIT_FAILURE",
    },
  ])(
    "rolls back integrity state when the $label write fails",
    async ({ kind, expectedError }) => {
      const fixture = await createQueuedExtraction(
        `r2-rollback-${randomUUID()}`,
      );
      const injection = await createFailureTriggerFixture({
        kind,
        objectId:
          kind === "security"
            ? fixture.fileVersionId
            : fixture.fileVersionId,
      });
      const corrupt = Buffer.from(correctPdf);
      corrupt[0] = (corrupt[0] ?? 0) ^ 1;
      let tokenBefore: string | null = null;
      try {
        await expect(
          processFileRecognitionJob(fixture.job, {
            prisma: workerPrismaA,
            leaseMs: 120_000,
            leaseRenewIntervalMs: 60_000,
            readObject: async () => {
              const current =
                await owner.fileExtraction.findUniqueOrThrow({
                  where: { id: fixture.extractionId },
                  select: { processingToken: true },
                });
              tokenBefore = current.processingToken;
              return corrupt;
            },
          }),
        ).rejects.toThrow(expectedError);
      } finally {
        await injection.drop();
      }
      expect(
        await functionExists(injection.functionName),
      ).toBe(false);
      expect(
        await triggerExists(injection.triggerName),
      ).toBe(false);

      const rolledBack = await owner.fileExtraction.findUniqueOrThrow({
        where: { id: fixture.extractionId },
        select: {
          status: true,
          processingToken: true,
          fileVersion: {
            select: {
              integrityStatus: true,
              recognitionStatus: true,
              securityEvents: {
                select: { id: true },
              },
            },
          },
        },
      });
      expect(rolledBack).toMatchObject({
        status: "PROCESSING",
        processingToken: tokenBefore,
        fileVersion: {
          integrityStatus: "VERIFIED",
          recognitionStatus: "QUEUED",
          securityEvents: [],
        },
      });
      expect(
        await owner.auditLog.count({
          where: {
            objectId: fixture.fileVersionId,
            action: "file.extraction.failed",
          },
        }),
      ).toBe(0);
    },
  );

  it("does not overwrite or remove a pre-existing same-name test object", async () => {
    const functionName = safeFixtureName("r3_preexisting");
    const triggerName = safeFixtureName("r3_preexisting_trigger");
    await owner.$executeRawUnsafe(`
      CREATE FUNCTION public."${functionName}"()
      RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 1';
    `);
    try {
      await expect(
        createFailureTriggerFixture({
          kind: "security",
          objectId: randomUUID(),
          functionName,
          triggerName,
        }),
      ).rejects.toThrow("TEST_OBJECT_ALREADY_EXISTS");
      expect(await functionExists(functionName)).toBe(true);
      expect(await triggerExists(triggerName)).toBe(false);
    } finally {
      if (await functionExists(functionName)) {
        await owner.$executeRawUnsafe(
          `DROP FUNCTION public."${functionName}"();`,
        );
      }
    }
  });

  it("cleans up a partially created fault-injection object", async () => {
    const functionName = safeFixtureName("r3_partial");
    const triggerName = safeFixtureName("r3_partial_trigger");
    await expect(
      createFailureTriggerFixture({
        kind: "audit",
        objectId: randomUUID(),
        functionName,
        triggerName,
        failSecondStatement: true,
      }),
    ).rejects.toThrow();
    expect(await functionExists(functionName)).toBe(false);
    expect(await triggerExists(triggerName)).toBe(false);
  });
});
