import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";

import type { FileRecognitionJob } from "@elevator/contracts";
import { ObjectStorageError } from "@elevator/file-storage";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { processFileRecognitionJob } from "../../../worker/src/file-processing";
import { FileProcessingLeaseLostError } from "../../../worker/src/file-processing-lease";
import { createP13TestFileVersion } from "../helpers/p13-file-version";
import { createTestPdf } from "../fixtures/test-pdf";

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

const owner = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R2_OWNER_DATABASE_URL") },
  },
});
const workerPrismaA = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R2_WORKER_DATABASE_URL") },
  },
});
const workerPrismaB = new PrismaClient({
  datasources: {
    db: { url: requiredEnv("R2_WORKER_DATABASE_URL") },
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
  const project = await owner.project.findUniqueOrThrow({
    where: { id: requiredEnv("R2_PROJECT_ID") },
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
      provider: "R2_TEST",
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
      `R2_COMPETITION_TOKENS tokenA=${tokenA} tokenB=${tokenB}`,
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

  it.each([
    {
      label: "security event",
      createStatements: [`
        CREATE OR REPLACE FUNCTION public.r2_fail_security_event()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW."policyCode" = 'PROCESSING_OBJECT_BINDING_PREFLIGHT' THEN
            RAISE EXCEPTION 'R2_SECURITY_EVENT_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$;
      `, `
        CREATE TRIGGER r2_fail_security_event_trigger
        BEFORE INSERT ON public.file_security_event
        FOR EACH ROW EXECUTE FUNCTION public.r2_fail_security_event();
      `],
      dropStatements: [`
        DROP TRIGGER r2_fail_security_event_trigger
        ON public.file_security_event;
      `, `
        DROP FUNCTION public.r2_fail_security_event();
      `],
    },
    {
      label: "audit",
      createStatements: [`
        CREATE OR REPLACE FUNCTION public.r2_fail_audit()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW."action" = 'file.extraction.failed' THEN
            RAISE EXCEPTION 'R2_AUDIT_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$;
      `, `
        CREATE TRIGGER r2_fail_audit_trigger
        BEFORE INSERT ON public.audit_log
        FOR EACH ROW EXECUTE FUNCTION public.r2_fail_audit();
      `],
      dropStatements: [`
        DROP TRIGGER r2_fail_audit_trigger ON public.audit_log;
      `, `
        DROP FUNCTION public.r2_fail_audit();
      `],
    },
  ])(
    "rolls back integrity state when the $label write fails",
    async ({ createStatements, dropStatements }) => {
      const fixture = await createQueuedExtraction(
        `r2-rollback-${randomUUID()}`,
      );
      const corrupt = Buffer.from(correctPdf);
      corrupt[0] = (corrupt[0] ?? 0) ^ 1;
      let tokenBefore: string | null = null;
      for (const statement of createStatements) {
        await owner.$executeRawUnsafe(statement);
      }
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
        ).rejects.toThrow();
      } finally {
        for (const statement of dropStatements) {
          await owner.$executeRawUnsafe(statement);
        }
      }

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
});
