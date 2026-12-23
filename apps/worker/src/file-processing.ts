import {
  isVerifiedTestRuntime,
  type FileRecognitionJob,
} from "@elevator/contracts";
import {
  assertObjectBytesIntegrity,
  assertObjectStorageAdapterIdentity,
  assertObjectStorageExactReadResult,
  assertObjectStorageProviderIdentity,
  assertObjectStorageVersionIdentity,
  classifyObjectStorageFailure,
  detectAllowedFileType,
  isExplicitLocalObjectStorageEnvironment,
  isObjectStorageAdapterAllowed,
  ObjectStorageError,
  PrivateStorageError,
  type ObjectStorageReadCapability,
  type StorageReadCapability,
} from "@elevator/file-storage";
import { Prisma, PrismaClient } from "@prisma/client";

import { readWorkerEnv, type WorkerEnv } from "./config.js";
import {
  blockedProcessingError,
  ClassifiedProcessingError,
  computeRetryAt,
  FileProcessingRetryError,
  getSafeErrorCode,
  permanentProcessingError,
  SimulatedWorkerCrashError,
  type ProcessingFailureClass,
} from "./file-processing-errors.js";
import { evaluateFileProcessingPolicy } from "./file-processing-policy.js";
import {
  FileProcessingLeaseController,
  FileProcessingLeaseLostError,
} from "./file-processing-lease.js";
import {
  claimFileExtraction,
  completeFileExtraction,
  failExhaustedFileExtraction,
  failExhaustedUnclaimedFileExtraction,
  failFileExtraction,
  scheduleFileExtractionRetry,
  type CompletionBlock,
  type ProcessingClaim,
  type ProcessingSecurityEventEvidence,
} from "./file-processing-state.js";
import { extractImageMetadata } from "./image-metadata.js";
import {
  buildImageOcrBlocks,
  isWindowsLocalDemoImageOcrEnabled,
  recognizeImageText,
} from "./image-ocr.js";
import { logger } from "./logger.js";
import { PdfParserError, parsePdfInWorker } from "./pdf-parser-client.js";
import {
  createWorkerObjectStorage,
  createWorkerStorage,
} from "./storage.js";

const MAX_FILE_BYTES = 20n * 1024n * 1024n;
const PDF_PROVIDER_VERSION = "pdfjs-dist@6.5.438";
const IMAGE_PROVIDER_VERSION = "image-size@2.1.0";

export type ProcessingCheckpoint =
  | "AFTER_CLAIM"
  | "AFTER_READ"
  | "BEFORE_PARSE"
  | "AFTER_PARSE"
  | "BEFORE_COMMIT"
  | "AFTER_COMMIT";

export interface FileProcessingDependencies {
  prisma?: PrismaClient;
  storage?: StorageReadCapability;
  objectStorage?: ObjectStorageReadCapability;
  parsePdf?: typeof parsePdfInWorker;
  recognizeImage?: typeof recognizeImageText;
  readObject?: (
    storage: StorageReadCapability,
    storageKey: string,
    expectedSizeBytes: bigint,
    expectedChecksumSha256: string,
  ) => Promise<Buffer>;
  now?: () => Date;
  jobId?: string;
  checkpoint?: (
    checkpoint: ProcessingCheckpoint,
  ) => void | Promise<void>;
  leaseMs?: number;
  leaseRenewIntervalMs?: number;
}

interface WorkerRuntime {
  env: WorkerEnv;
  prisma: PrismaClient;
  storage: StorageReadCapability;
  objectStorage?: ObjectStorageReadCapability;
  objectStorageProvider?: {
    providerKind: string;
    accountScopeRef: string;
    region: string;
    bucketOrContainer: string;
  };
}

function createRuntime(
  prisma: PrismaClient,
  storage?: StorageReadCapability,
  objectStorage?: ObjectStorageReadCapability,
): WorkerRuntime {
  const env = readWorkerEnv();
  const resolvedObjectStorage =
    objectStorage ?? createWorkerObjectStorage(env);
  return {
    env,
    prisma,
    storage: storage ?? createWorkerStorage(env),
    objectStorage: resolvedObjectStorage,
    objectStorageProvider: resolvedObjectStorage
      ? assertObjectStorageAdapterIdentity(resolvedObjectStorage)
      : undefined,
  };
}

async function loadProjectPermissions(
  prisma: PrismaClient,
  userId: string,
  projectId: string,
): Promise<{
  global: Set<string>;
  project: Set<string>;
}> {
  const assignments = await prisma.userRole.findMany({
    where: {
      userId,
      OR: [
        { scope: "GLOBAL" },
        {
          scope: "PROJECT",
          projectId,
        },
      ],
    },
    include: {
      role: {
        include: {
          permissions: true,
        },
      },
    },
  });
  const global = new Set<string>();
  const project = new Set<string>();

  for (const assignment of assignments) {
    const target = assignment.scope === "GLOBAL" ? global : project;
    for (const permission of assignment.role.permissions) {
      target.add(permission.permissionCode);
    }
  }

  return { global, project };
}

async function verifyTestIdentity(runtime: WorkerRuntime): Promise<boolean> {
  if (
    process.env.NODE_ENV !== "test" ||
    runtime.env.FILE_ACCESS_MODE !== "test"
  ) {
    return false;
  }

  const expectedMarker = runtime.env.TEST_DATABASE_MARKER;

  if (!expectedMarker) {
    return false;
  }

  const context = await runtime.prisma.$queryRaw<
    Array<{ databaseName: string; databaseRole: string }>
  >`
    SELECT
      current_database() AS "databaseName",
      current_user AS "databaseRole"
  `;
  if (!context[0]) {
    return false;
  }

  const marker = await runtime.prisma.$queryRaw<Array<{ value: unknown }>>`
    SELECT "value"
    FROM "system_metadata"
    WHERE "key" = 'test_database_marker'
    LIMIT 1
  `;
  return isVerifiedTestRuntime({
    nodeEnvironment: process.env.NODE_ENV,
    fileAccessMode: runtime.env.FILE_ACCESS_MODE,
    databaseName: context[0].databaseName,
    databaseRole: context[0].databaseRole,
    databaseMarker: marker[0]?.value,
    expectedDatabaseMarker: expectedMarker,
  });
}

async function readObjectBytes(
  storage: StorageReadCapability,
  storageKey: string,
  expectedSizeBytes: bigint,
  expectedChecksumSha256: string,
): Promise<Buffer> {
  const verified = await storage.readVerifiedObject({
    objectKey: storageKey,
    expectedSizeBytes,
    expectedChecksumSha256: expectedChecksumSha256.toLowerCase(),
    maxBytes: MAX_FILE_BYTES,
  });
  if (verified.sizeBytes > MAX_FILE_BYTES) {
    throw new PdfParserError("FILE_TOO_LARGE");
  }
  return verified.bytes;
}

async function runCheckpoint(
  dependencies: FileProcessingDependencies,
  checkpoint: ProcessingCheckpoint,
): Promise<void> {
  await dependencies.checkpoint?.(checkpoint);
}

export function classifyFileProcessingError(
  error: unknown,
): {
  code: string;
  safeMessage: string;
  failureClass: ProcessingFailureClass;
} {
  if (error instanceof ClassifiedProcessingError) {
    return {
      code: error.code,
      safeMessage: error.safeMessage,
      failureClass: error.failureClass,
    };
  }

  if (error instanceof PdfParserError) {
    if (
      error.code === "PDF_WORKER_TIMEOUT" ||
      error.code === "PDF_WORKER_CRASHED" ||
      error.code === "PDF_WORKER_ERROR" ||
      error.code === "PDF_WORKER_EXITED"
    ) {
      return {
        code: error.code,
        safeMessage: "PDF 解析暂时中断，将按策略重试。",
        failureClass: "TRANSIENT",
      };
    }

    return {
      code: error.code,
      safeMessage:
        error.code === "PDF_PAGE_LIMIT_EXCEEDED"
          ? "PDF 页数超过允许上限。"
          : error.code === "PDF_TEXT_LIMIT_EXCEEDED"
            ? "PDF 提取文字超过允许上限。"
            : "PDF 内容无法解析或已经损坏。",
      failureClass: "PERMANENT",
    };
  }

  if (error instanceof ObjectStorageError) {
    const disposition = classifyObjectStorageFailure(error.code);
    const transient = disposition.transient;
    return {
      code: error.code,
      safeMessage: transient
        ? "对象存储暂时不可用，将按策略重试。"
        : "对象存储读取结果不可用，已停止处理。",
      failureClass: transient ? "TRANSIENT" : "BLOCKED",
    };
  }

  if (error instanceof PrivateStorageError) {
    return {
      code: error.code,
      safeMessage: "文件类型或私有存储对象不符合处理要求。",
      failureClass: "PERMANENT",
    };
  }

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    ["P1001", "P1002", "P1008", "P1017", "P2024"].includes(error.code)
  ) {
    return {
      code: "DATABASE_TEMPORARILY_UNAVAILABLE",
      safeMessage: "数据库暂时不可用，将按策略重试。",
      failureClass: "TRANSIENT",
    };
  }

  const errorCode = getSafeErrorCode(error);
  if (errorCode === "ENOENT") {
    return {
      code: "STORAGE_OBJECT_MISSING",
      safeMessage: "原始文件对象不存在。",
      failureClass: "PERMANENT",
    };
  }
  if (errorCode === "EACCES" || errorCode === "EPERM") {
    return {
      code: "STORAGE_ACCESS_DENIED",
      safeMessage: "私有存储拒绝访问。",
      failureClass: "PERMANENT",
    };
  }
  if (
    error instanceof Error &&
    (error.message === "IMAGE_DIMENSIONS_UNAVAILABLE" ||
      error.message === "IMAGE_PIXEL_LIMIT_EXCEEDED")
  ) {
    return {
      code: error.message,
      safeMessage:
        error.message === "IMAGE_DIMENSIONS_UNAVAILABLE"
          ? "无法读取图片尺寸。"
          : "图片像素数量超过允许上限。",
      failureClass: "PERMANENT",
    };
  }

  return {
    code: "FILE_PROCESSING_TRANSIENT_ERROR",
    safeMessage: "文件处理暂时失败，将按策略重试。",
    failureClass: "TRANSIENT",
  };
}

export async function processFileRecognitionJob(
  job: FileRecognitionJob,
  dependencies: FileProcessingDependencies = {},
): Promise<"COMPLETED" | "IGNORED" | "FAILED" | "BLOCKED"> {
  const ownsPrisma = !dependencies.prisma;
  const prisma = dependencies.prisma ?? new PrismaClient();
  const runtime = createRuntime(
    prisma,
    dependencies.storage,
    dependencies.objectStorage,
  );
  const currentTime = (): Date => dependencies.now?.() ?? new Date();
  let claim: ProcessingClaim | null = null;
  let lease: FileProcessingLeaseController | null = null;
  let actorUserId: string | null = null;
  let securityEvent: ProcessingSecurityEventEvidence | null = null;

  try {
    const extraction = await prisma.fileExtraction.findUnique({
      where: { id: job.extractionId },
      include: {
        fileVersion: {
          include: {
            storageObjectBinding: true,
            file: {
              select: {
                id: true,
                customerId: true,
                projectId: true,
                buildingId: true,
                installationUnitId: true,
                dataClassification: true,
              },
            },
          },
        },
      },
    });

    if (
      !extraction ||
      extraction.fileVersionId !== job.fileVersionId
    ) {
      return "IGNORED";
    }

    if (
      extraction.status === "COMPLETED" ||
      extraction.status === "FAILED" ||
      extraction.status === "UNSUPPORTED"
    ) {
      return "IGNORED";
    }

    const now = currentTime();
    const exhausted =
      extraction.attempt >= runtime.env.FILE_PROCESSING_MAX_ATTEMPTS &&
      (extraction.status === "QUEUED" ||
        (extraction.status === "PROCESSING" &&
          extraction.leaseExpiresAt !== null &&
          extraction.leaseExpiresAt.getTime() < now.getTime()));
    if (exhausted) {
      const failed = await failExhaustedUnclaimedFileExtraction(prisma, {
        extractionId: extraction.id,
        fileVersionId: extraction.fileVersionId,
        expectedToken: extraction.processingToken,
        actorUserId: extraction.fileVersion.uploadedById,
        attempt: extraction.attempt,
        failedAt: now,
      });
      return failed ? "FAILED" : "IGNORED";
    }

    claim = await claimFileExtraction(prisma, {
      extractionId: extraction.id,
      fileVersionId: extraction.fileVersionId,
      maxAttempts: runtime.env.FILE_PROCESSING_MAX_ATTEMPTS,
      leaseMs:
        dependencies.leaseMs ?? runtime.env.FILE_PROCESSING_LEASE_MS,
      now,
    });
    if (!claim) {
      return "IGNORED";
    }

    lease = new FileProcessingLeaseController({
      prisma,
      claim,
      leaseMs:
        dependencies.leaseMs ?? runtime.env.FILE_PROCESSING_LEASE_MS,
      renewIntervalMs:
        dependencies.leaseRenewIntervalMs ??
        runtime.env.FILE_PROCESSING_LEASE_RENEW_INTERVAL_MS,
    });
    lease.start();
    await lease.assertHeld();
    await runCheckpoint(dependencies, "AFTER_CLAIM");

    const user = await prisma.user.findUnique({
      where: { id: job.requestedByUserId },
      select: { id: true },
    });
    if (!user) {
      throw permanentProcessingError(
        "PROCESSING_USER_NOT_FOUND",
        "处理请求账号不存在。",
      );
    }
    actorUserId = user.id;

    const permissions = await loadProjectPermissions(
      prisma,
      job.requestedByUserId,
      extraction.fileVersion.file.projectId,
    );
    const hasUploadPermission =
      permissions.global.has("file.upload") ||
      permissions.project.has("file.upload");
    if (!hasUploadPermission) {
      throw blockedProcessingError(
        "PROCESSING_PERMISSION_DENIED",
        "请求账号没有该项目的文件上传权限。",
      );
    }

    const testIdentityVerified = await verifyTestIdentity(runtime);
    const policy = evaluateFileProcessingPolicy({
      nodeEnvironment: process.env.NODE_ENV,
      fileAccessMode: runtime.env.FILE_ACCESS_MODE,
      testIdentityVerified,
      hasUnscannedTestAccess:
        permissions.global.has("file.unscanned.test_access") ||
        permissions.project.has("file.unscanned.test_access"),
      uploadStatus: extraction.fileVersion.uploadStatus,
      validationStatus: extraction.fileVersion.validationStatus,
      integrityStatus: extraction.fileVersion.integrityStatus,
      malwareScanStatus: extraction.fileVersion.malwareScanStatus,
    });

    if (!policy.allowed) {
      securityEvent = {
        markFileVersionIntegrityFailed: false,
        eventType:
          policy.reason === "MALWARE_SCAN_REQUIRED"
            ? "SCAN_UNAVAILABLE_BLOCK"
            : "POLICY_BLOCKED",
        severity: "HIGH",
        jobId: dependencies.jobId,
        policyCode: policy.reason,
      };
      throw blockedProcessingError(
        policy.reason,
        "当前环境不允许处理该文件。",
      );
    }

    let objectBytes: Buffer;
    try {
      await lease.assertHeld();
      if (extraction.fileVersion.storageBackend === "OBJECT_STORE") {
        if (!runtime.objectStorage) {
          throw new ObjectStorageError(
            "OBJECT_STORAGE_ADAPTER_UNAVAILABLE",
            "Worker object storage adapter is unavailable.",
          );
        }
        if (
          !isObjectStorageAdapterAllowed(
            runtime.objectStorageProvider?.providerKind ?? "",
            process.env.NODE_ENV,
          )
        ) {
          throw new ObjectStorageError(
            "OBJECT_STORAGE_ADAPTER_UNAVAILABLE",
            "Worker object storage adapter is not allowed in this environment.",
          );
        }
        const binding = extraction.fileVersion.storageObjectBinding;
        if (
          !binding ||
          binding.state !== "VERIFIED" ||
          binding.operationId !==
            extraction.fileVersion.creationOperationAttemptId ||
          binding.objectKey !== extraction.fileVersion.storageKey ||
          binding.sizeBytes !== extraction.fileVersion.sizeBytes ||
          binding.checksumSha256?.toLowerCase() !==
            extraction.fileVersion.checksumSha256.toLowerCase() ||
          !binding.providerVersionId ||
          !binding.writeObservedAt
        ) {
          throw new ObjectStorageError(
            "OBJECT_STORAGE_BINDING_INVALID",
            "Worker cannot resolve an exact verified object binding.",
          );
        }

        const persistedProvider = {
          providerKind: binding.providerKind,
          accountScopeRef: binding.accountScopeRef,
          region: binding.region,
          bucketOrContainer: binding.bucketOrContainer,
        };
        assertObjectStorageProviderIdentity({
          actual: runtime.objectStorageProvider,
          expected: persistedProvider,
        });
        const expectedVersion = {
          ...persistedProvider,
          objectKey: binding.objectKey,
          providerVersionId: binding.providerVersionId,
          providerGeneration: binding.providerGeneration,
        };
        const expectedVersionSnapshot =
          assertObjectStorageVersionIdentity({
          version: expectedVersion,
          expectedProvider: persistedProvider,
          expectedObjectKey:
            extraction.fileVersion.storageKey,
        });
        const adapterVersion = { ...expectedVersionSnapshot };
        const exact = assertObjectStorageExactReadResult({
          result: await runtime.objectStorage.readExact({
            version: adapterVersion,
            expectedSizeBytes: extraction.fileVersion.sizeBytes,
            expectedChecksumSha256:
              extraction.fileVersion.checksumSha256.toLowerCase(),
            maxBytes: MAX_FILE_BYTES,
          }),
          expectedVersion: expectedVersionSnapshot,
          expectedSizeBytes: extraction.fileVersion.sizeBytes,
          expectedChecksumSha256:
            extraction.fileVersion.checksumSha256.toLowerCase(),
          maxBytes: MAX_FILE_BYTES,
        });
        objectBytes = exact.bytes;
      } else {
        if (
          !isExplicitLocalObjectStorageEnvironment(process.env.NODE_ENV)
        ) {
          securityEvent = {
            markFileVersionIntegrityFailed: false,
            eventType: "VALIDATION_FAILED",
            severity: "HIGH",
            jobId: dependencies.jobId,
            policyCode: "PROCESSING_LEGACY_LOCAL_STORAGE_DISABLED",
          };
          throw blockedProcessingError(
            "LEGACY_LOCAL_STORAGE_DISABLED",
            "当前环境禁止通过 Legacy 本地路径读取对象。",
          );
        }
        objectBytes = await (dependencies.readObject ?? readObjectBytes)(
          runtime.storage,
          extraction.fileVersion.storageKey,
          extraction.fileVersion.sizeBytes,
          extraction.fileVersion.checksumSha256,
        );
        objectBytes = assertObjectBytesIntegrity({
          bytes: objectBytes,
          expectedSizeBytes: extraction.fileVersion.sizeBytes,
          expectedChecksumSha256:
            extraction.fileVersion.checksumSha256.toLowerCase(),
          maxBytes: MAX_FILE_BYTES,
        }).bytes;
      }
    } catch (error) {
      if (error instanceof SimulatedWorkerCrashError) {
        throw error;
      }

      if (error instanceof ObjectStorageError) {
        const disposition = classifyObjectStorageFailure(error.code);
        if (disposition.integrityFailure) {
          securityEvent = {
            markFileVersionIntegrityFailed: true,
            eventType:
              error.code === "OBJECT_STORAGE_NOT_FOUND"
                ? "STORAGE_OBJECT_MISSING"
                : error.code ===
                    "OBJECT_STORAGE_CHECKSUM_MISMATCH"
                  ? "CHECKSUM_MISMATCH"
                  : "VALIDATION_FAILED",
            severity: "CRITICAL",
            expectedChecksum: extraction.fileVersion.checksumSha256,
            actualChecksum:
              typeof error.details?.actualChecksumSha256 === "string"
                ? error.details.actualChecksumSha256
                : undefined,
            jobId: dependencies.jobId,
            policyCode: "PROCESSING_OBJECT_BINDING_PREFLIGHT",
            details: {
              errorCode: error.code,
              actualChecksumSha256:
                typeof error.details?.actualChecksumSha256 === "string"
                  ? error.details.actualChecksumSha256
                  : null,
            },
          };
          throw permanentProcessingError(
            error.code,
            "对象存储版本与已存文件版本不一致。",
          );
        }
        if (disposition.transient) {
          throw error;
        }
        securityEvent = {
          markFileVersionIntegrityFailed: false,
          eventType: "VALIDATION_FAILED",
          severity: "HIGH",
          jobId: dependencies.jobId,
          policyCode: "PROCESSING_OBJECT_STORAGE_OPERATIONAL_FAILURE",
          details: {
            errorCode: error.code,
            failureKind: disposition.kind,
          },
        };
        throw blockedProcessingError(
          error.code,
          "对象存储配置不可用，已停止处理。",
        );
      }

      const code = getSafeErrorCode(error);
      if (code === "ENOENT" || code === "FILE_TOO_LARGE") {
        securityEvent = {
          markFileVersionIntegrityFailed: true,
          eventType:
            code === "ENOENT"
              ? "STORAGE_OBJECT_MISSING"
              : "VALIDATION_FAILED",
          severity: "CRITICAL",
          expectedChecksum: extraction.fileVersion.checksumSha256,
          jobId: dependencies.jobId,
          policyCode: "PROCESSING_INTEGRITY_PREFLIGHT",
        };
        throw permanentProcessingError(
          code === "ENOENT"
            ? "STORAGE_OBJECT_MISSING"
            : "FILE_TOO_LARGE",
          code === "ENOENT"
            ? "原始文件对象不存在。"
            : "原始文件大小超过处理上限。",
        );
      }

      throw error;
    }

    await lease.assertHeld();
    await runCheckpoint(dependencies, "AFTER_READ");

    let detected;
    try {
      detected = await detectAllowedFileType(
        objectBytes.subarray(0, 4100),
      );
    } catch (error) {
      const code =
        error instanceof PrivateStorageError
          ? error.code
          : "FILE_TYPE_UNKNOWN";
      securityEvent = {
        markFileVersionIntegrityFailed: false,
        eventType: "VALIDATION_FAILED",
        severity: "HIGH",
        jobId: dependencies.jobId,
        policyCode: "PROCESSING_TYPE_PREFLIGHT",
      };
      throw permanentProcessingError(
        code,
        "文件类型无法确认或不受支持。",
      );
    }

    if (detected.mimeType !== extraction.fileVersion.detectedMimeType) {
      securityEvent = {
        markFileVersionIntegrityFailed: false,
        eventType: "MIME_MISMATCH",
        severity: "HIGH",
        jobId: dependencies.jobId,
        policyCode: "PROCESSING_TYPE_PREFLIGHT",
        details: {
          expectedMimeType:
            extraction.fileVersion.detectedMimeType ?? "UNKNOWN",
          actualMimeType: detected.mimeType,
        },
      };
      throw permanentProcessingError(
        "MIME_MISMATCH",
        "文件实际类型与已存版本不一致。",
      );
    }

    let providerMetadata: object;
    let extractedText = "";
    let outputCharacterCount = 0;
    let pageCount: number | null = null;
    let parserVersion: string;
    let blocks: CompletionBlock[] = [];
    let safetyNotes: string | null = null;

    await runCheckpoint(dependencies, "BEFORE_PARSE");
    await lease.assertHeld();
    if (detected.mimeType === "application/pdf") {
      const parsed = await (dependencies.parsePdf ?? parsePdfInWorker)(
        objectBytes,
        {
          maxPages: runtime.env.PDF_MAX_PAGES,
          maxCharacters: runtime.env.PDF_MAX_TEXT_CHARS,
          timeoutMs: runtime.env.PDF_PARSE_TIMEOUT_MS,
          signal: lease.signal,
        },
      );
      providerMetadata = {
        pageCount: parsed.pageCount,
        textLayerEmpty: parsed.textLayerEmpty,
      };
      extractedText = parsed.extractedText;
      outputCharacterCount = parsed.outputCharacterCount;
      pageCount = parsed.pageCount;
      parserVersion = PDF_PROVIDER_VERSION;
      blocks = parsed.blocks;
      if (parsed.textLayerEmpty) {
        safetyNotes = "PDF 未包含可提取文字层；当前版本不执行 OCR。";
      }
    } else {
      providerMetadata = extractImageMetadata(
        objectBytes,
        runtime.env.IMAGE_MAX_PIXELS,
      );
      parserVersion = IMAGE_PROVIDER_VERSION;
      const ocrEnabled = isWindowsLocalDemoImageOcrEnabled({
        nodeEnv: runtime.env.NODE_ENV,
        fileAccessMode: runtime.env.FILE_ACCESS_MODE,
        testDatabaseName: runtime.env.TEST_DATABASE_NAME,
        testDatabaseMarker: runtime.env.TEST_DATABASE_MARKER,
      });
      if (!ocrEnabled) {
        // 普通 Worker 模式（生产式配置 / 非隔离演示库）不启动 OCR，
        // 保留原有“仅元数据、不自动编造字段”的行为。
        safetyNotes =
          "当前版本尚未进行图片文字提取或 AI 图像识别。图片仅完成基础文件校验和元数据读取，不构成现场情况、结构、尺寸或工程可行性判断。";
      } else {
        const ocr = await (dependencies.recognizeImage ??
          recognizeImageText)({
          bytes: objectBytes,
          mimeType: detected.mimeType,
          timeoutMs: runtime.env.IMAGE_OCR_TIMEOUT_MS,
        });
        if (ocr.status === "RECOGNIZED") {
          blocks = buildImageOcrBlocks(ocr.lines);
          extractedText = blocks.map((block) => block.text).join("\n");
          outputCharacterCount = extractedText.length;
          pageCount = blocks.length > 0 ? 1 : null;
          providerMetadata = {
            ...(providerMetadata as Record<string, unknown>),
            ocr: {
              engine: "WINRT_OCR",
              language: ocr.language,
              lineCount: blocks.length,
            },
          };
          safetyNotes =
            blocks.length > 0
              ? "图片文字来自本机 OCR 识别，仅作资料字段提取与人工确认依据，需客户确认或修正；不构成现场尺寸、结构或工程可行性结论。"
              : "图片中未识别到可读文字；仅完成基础文件校验和元数据读取，不构成现场情况、结构、尺寸或工程可行性判断。";
        } else {
          safetyNotes =
            "当前环境未启用或无法执行本机图片文字识别；图片仅完成基础文件校验和元数据读取，不构成现场情况、结构、尺寸或工程可行性判断。";
        }
      }
    }
    await lease.assertHeld();
    await runCheckpoint(dependencies, "AFTER_PARSE");
    await runCheckpoint(dependencies, "BEFORE_COMMIT");
    await lease.assertHeld();
    const completedAt = currentTime();
    await lease.stop();

    const completed = await completeFileExtraction(prisma, {
      claim,
      actorUserId,
      extractedText,
      providerMetadata,
      pageCount,
      outputCharacterCount,
      parserVersion,
      safetyNotes,
      blocks,
      completedAt,
    });
    if (!completed) {
      return "IGNORED";
    }

    await runCheckpoint(dependencies, "AFTER_COMMIT");

    logger.info(
      {
        event: "file.processing.completed",
        extractionId: extraction.id,
        fileVersionId: extraction.fileVersion.id,
        mimeType: detected.mimeType,
        attempt: claim.attempt,
      },
      "File processing completed",
    );
    return "COMPLETED";
  } catch (error) {
    if (error instanceof SimulatedWorkerCrashError) {
      throw error;
    }
    if (
      error instanceof FileProcessingLeaseLostError ||
      lease?.lost
    ) {
      throw new FileProcessingLeaseLostError();
    }

    const failure = classifyFileProcessingError(error);
    if (!claim) {
      logger.error(
        {
          event: "file.processing.pre_claim_failed",
          code: failure.code,
          extractionId: job.extractionId,
        },
        "File processing failed before claim",
      );
      throw error;
    }

    await lease?.stop();

    if (failure.failureClass === "TRANSIENT") {
      if (claim.attempt >= runtime.env.FILE_PROCESSING_MAX_ATTEMPTS) {
        const failed = await failExhaustedFileExtraction(prisma, {
          extractionId: claim.extractionId,
          fileVersionId: claim.fileVersionId,
          expectedToken: claim.token,
          actorUserId: actorUserId ?? job.requestedByUserId,
          attempt: claim.attempt,
          code: failure.code,
          failedAt: currentTime(),
        });
        logger.error(
          {
            event: "file.processing.retry_exhausted",
            extractionId: claim.extractionId,
            attempt: claim.attempt,
            code: failure.code,
          },
          "File processing retry exhausted",
        );
        return failed ? "FAILED" : "IGNORED";
      }

      const retryAt = computeRetryAt({
        now: currentTime(),
        attempt: claim.attempt,
        baseDelaySeconds:
          runtime.env.FILE_PROCESSING_RETRY_DELAY_SECONDS,
        maxDelaySeconds:
          runtime.env.FILE_PROCESSING_RETRY_MAX_SECONDS,
      });
      const released = await scheduleFileExtractionRetry(prisma, {
        claim,
        actorUserId,
        code: failure.code,
        safeMessage: failure.safeMessage,
        nextAttemptAt: retryAt,
        transitionAt: currentTime(),
      });
      if (!released) {
        return "IGNORED";
      }

      logger.warn(
        {
          event: "file.processing.retry_scheduled",
          extractionId: claim.extractionId,
          attempt: claim.attempt,
          code: failure.code,
          retryAt: retryAt.toISOString(),
        },
        "File processing retry scheduled",
      );
      throw new FileProcessingRetryError(
        failure.code,
        claim.attempt,
        retryAt,
      );
    }

    const isBlocked = failure.failureClass === "BLOCKED";
    const failed = await failFileExtraction(prisma, {
      claim,
      actorUserId,
      code: failure.code,
      safeMessage: failure.safeMessage,
      recognitionStatus: isBlocked ? "BLOCKED" : "FAILED",
      auditAction: isBlocked
        ? "file.extraction.blocked"
        : "file.extraction.failed",
      failedAt: currentTime(),
      details: {
        ...(dependencies.jobId
          ? { jobId: dependencies.jobId }
          : {}),
      },
      securityEvent: securityEvent ?? undefined,
    });
    if (!failed) {
      throw new FileProcessingLeaseLostError();
    }
    logger.error(
      {
        event: isBlocked
          ? "file.processing.blocked"
          : "file.processing.failed",
        extractionId: claim.extractionId,
        attempt: claim.attempt,
        code: failure.code,
      },
      "File processing stopped",
    );
    return isBlocked ? "BLOCKED" : "FAILED";
  } finally {
    await lease?.stop();
    if (ownsPrisma) {
      await prisma.$disconnect();
    }
  }
}
