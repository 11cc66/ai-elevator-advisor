import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";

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
import { hashPassword } from "better-auth/crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import type { Actor } from "../../src/modules/access/actor";
import { completeObjectUpload } from "../../src/modules/files/object-upload-service";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} must be configured for this isolated E2E run.`);
  }
  return value;
}

function escapePdfText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function createSyntheticPdf(label: string): Buffer {
  const lines = [
    "DEMO_MOCK object storage provider integrity",
    "Building use: Residential",
    "Floors: 8",
    "Budget: 400000-500000 CNY",
    `Document: ${label}`,
  ];
  const commands = ["BT /F1 10 Tf"];
  let y = 720;
  for (const line of lines) {
    commands.push(
      `1 0 0 1 72 ${y} Tm (${escapePdfText(line)}) Tj`,
    );
    y -= 36;
  }
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function signIn(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<void> {
  const response = await request.post("/api/auth/sign-in/username", {
    data: { username, password },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function signOut(request: APIRequestContext): Promise<void> {
  const response = await request.post("/api/auth/sign-out", {
    data: {},
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function createSyntheticUser(
  ownerPrisma: PrismaClient,
  input: {
    name: string;
    password: string;
    username: string;
  },
): Promise<string> {
  const userId = randomUUID();
  await ownerPrisma.user.create({
    data: {
      id: userId,
      name: input.name,
      email: `${input.username}@dev.invalid`,
      emailVerified: true,
      username: input.username,
      displayUsername: input.username,
    },
  });
  await ownerPrisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      password: await hashPassword(input.password),
      userId,
    },
  });
  return userId;
}

async function createProject(
  request: APIRequestContext,
  name: string,
): Promise<{ id: string; projectCode: string }> {
  const response = await request.post("/api/projects", {
    data: {
      name,
      address: "中国广东省广州市 DEMO_MOCK 对象存储完整性地址",
      installationScenario: "OLD_BUILDING_ADDITION",
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (
    (await response.json()) as {
      project: { id: string; projectCode: string };
    }
  ).project;
}

async function uploadPdf(input: {
  page: Page;
  filename: string;
  label: string;
}): Promise<{
  extractionId: string;
  fileVersion: {
    fileId: string;
    id: string;
    recognitionStatus: string;
  };
}> {
  await input.page.waitForLoadState("networkidle");
  const uploadButton = input.page.getByRole("button", {
    name: "上传并识别",
  });
  const fileInput = input.page.getByLabel("选择文件");
  const pdf = createSyntheticPdf(input.label);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await fileInput.setInputFiles({
      name: input.filename,
      mimeType: "application/pdf",
      buffer: pdf,
    });
    try {
      await expect(uploadButton).toBeEnabled({ timeout: 5_000 });
      break;
    } catch (error) {
      if (attempt === 2) {
        throw error;
      }
    }
  }
  const uploadResponse = input.page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/files/upload-intents/") &&
      response.url().endsWith("/content"),
  );
  await uploadButton.click();
  const response = await uploadResponse;
  expect(response.status(), await response.text()).toBe(201);
  await expect(
    input.page.getByText(/上传成功/).first(),
  ).toBeVisible();
  return (await response.json()) as {
    extractionId: string;
    fileVersion: {
      fileId: string;
      id: string;
      recognitionStatus: string;
    };
  };
}

async function waitForRecognition(
  ownerPrisma: PrismaClient,
  receipt: {
    extractionId: string;
    fileVersion: { id: string };
  },
): Promise<void> {
  await expect
    .poll(
      async () =>
        ownerPrisma.fileExtraction.findUnique({
          where: { id: receipt.extractionId },
          select: {
            status: true,
            fileVersion: {
              select: {
                integrityStatus: true,
                recognitionStatus: true,
              },
            },
          },
        }),
      { timeout: 120_000 },
    )
    .toMatchObject({
      status: "COMPLETED",
      fileVersion: {
        integrityStatus: "VERIFIED",
        recognitionStatus: "COMPLETED",
      },
    });
}

class RecoveryObjectStorage implements ObjectStorageAdapter {
  readonly capabilities = {
    immutableWrite: "SUPPORTED" as const,
    exactVersionRead: "SUPPORTED" as const,
    exactVersionIdentity: "SUPPORTED" as const,
    checksumReadback: "SUPPORTED" as const,
    exactWriteDiscovery: "SUPPORTED" as const,
  };

  provider: ObjectStorageAdapter["provider"];
  bytes: Buffer | null = null;
  idempotencyKey: string | null = null;
  writeCount = 0;
  discoveryCount = 0;
  readCount = 0;
  dropWriteResponse = true;
  discoveryFailure = false;

  constructor(provider: ObjectStorageAdapter["provider"]) {
    this.provider = { ...provider };
  }

  async writeImmutable(
    request: ObjectStorageWriteRequest,
  ): Promise<ObjectStorageWriteResult> {
    this.writeCount += 1;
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
        "fake write checksum mismatch",
      );
    }
    this.bytes = bytes;
    this.idempotencyKey = request.idempotencyKey;
    if (this.dropWriteResponse) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_WRITE_UNCERTAIN",
        "fake Provider response loss",
      );
    }
    return this.writeResult(request.objectKey);
  }

  async discoverExact(
    request: ObjectStorageExactDiscoveryRequest,
  ): Promise<ObjectStorageExactDiscoveryResult> {
    this.discoveryCount += 1;
    if (this.discoveryFailure) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_PROVIDER_TEMPORARY_FAILURE",
        "fake discovery unavailable",
        { retryable: true },
      );
    }
    if (!this.bytes || !this.idempotencyKey) {
      return { status: "NOT_FOUND", requestId: null };
    }
    return {
      status: "FOUND",
      version: this.versionIdentity(request.objectKey),
      sizeBytes: BigInt(this.bytes.byteLength),
      checksumSha256: createHash("sha256")
        .update(this.bytes)
        .digest("hex"),
      etag: null,
      requestId: this.idempotencyKey,
    };
  }

  async readExact(
    request: ObjectStorageExactReadRequest,
  ): Promise<ObjectStorageExactReadResult> {
    this.readCount += 1;
    if (
      !this.bytes ||
      request.version.providerKind !== this.provider.providerKind ||
      request.version.accountScopeRef !==
        this.provider.accountScopeRef ||
      request.version.region !== this.provider.region ||
      request.version.bucketOrContainer !==
        this.provider.bucketOrContainer
    ) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_VERSION_MISMATCH",
        "fake exact version mismatch",
      );
    }
    const checksumSha256 = createHash("sha256")
      .update(this.bytes)
      .digest("hex");
    return {
      bytes: this.bytes,
      sizeBytes: BigInt(this.bytes.byteLength),
      checksumSha256,
      servedVersion: request.version,
      requestId: this.idempotencyKey,
    };
  }

  private versionIdentity(objectKey: string) {
    if (!this.bytes) {
      throw new Error("FAKE_OBJECT_MISSING");
    }
    return {
      ...this.provider,
      objectKey,
      providerVersionId:
        `${createHash("sha256").update(this.bytes).digest("hex")}:` +
        `${this.bytes.byteLength}`,
      providerGeneration: 1n,
    };
  }

  private writeResult(objectKey: string): ObjectStorageWriteResult {
    if (!this.bytes) {
      throw new Error("FAKE_OBJECT_MISSING");
    }
    return {
      version: this.versionIdentity(objectKey),
      sizeBytes: BigInt(this.bytes.byteLength),
      checksumSha256: createHash("sha256")
        .update(this.bytes)
        .digest("hex"),
      etag: null,
      requestId: this.idempotencyKey,
    };
  }
}

test("Provider identity binding and download integrity stay isolated", async ({
  page,
}) => {
  test.setTimeout(900_000);
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(30_000);

  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const privateStorageRoot = requiredEnv(
    "E2E_PRIVATE_STORAGE_ROOT",
  );
  const screenshotRoot = path.resolve(
    process.env.E2E_SCREENSHOT_DIR ??
      "test-results/object-storage-provider-integrity",
  );
  fs.mkdirSync(screenshotRoot, { recursive: true });

  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const suffix = Date.now().toString(36).toUpperCase();
  const otherUsername =
    `storage_other_${suffix.toLowerCase()}`;
  let mainProjectId = "";
  let mainProjectCode = "";
  let faultProjectId = "";
  let restoreFaultObject:
    | { path: string; bytes: Buffer; checksumSha256: string }
    | null = null;

  try {
    const otherCustomerId = await createSyntheticUser(ownerPrisma, {
      name: "DEMO_MOCK 其他客户",
      password: customerPassword,
      username: otherUsername,
    });
    expect(otherCustomerId).toBeTruthy();

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page.request, customerUsername, customerPassword);
    const mainProject = await createProject(
      page.request,
      `DEMO_MOCK 对象存储完整性 ${suffix}`,
    );
    mainProjectId = mainProject.id;
    mainProjectCode = mainProject.projectCode;

    await page.goto(`/projects/${mainProjectId}/files`);
    await expect(
      page.getByRole("heading", { name: "项目资料" }),
    ).toBeVisible();
    const mainReceipt = await uploadPdf({
      page,
      filename: `DEMO_MOCK_对象存储下载完整性_${suffix}.pdf`,
      label: `DEMO_MOCK object storage ${suffix}`,
    });
    await waitForRecognition(ownerPrisma, mainReceipt);

    await page.reload();
    const mainFileCard = page.locator(
      `[data-mobile-file-card][data-file-id="${mainReceipt.fileVersion.fileId}"]`,
    );
    await expect(mainFileCard).toBeVisible();
    await expect(
      mainFileCard.locator("[data-file-recognition-status]"),
    ).toHaveText("已识别");
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-upload-completed-and-recognized.png",
      ),
      fullPage: true,
    });

    const contentPath =
      `/api/projects/${mainProjectId}/files/` +
      `${mainReceipt.fileVersion.fileId}/versions/` +
      `${mainReceipt.fileVersion.id}/content`;
    const download = await page.request.get(contentPath);
    expect(download.status(), await download.text()).toBe(200);
    const downloaded = await download.body();
    const sourceVersion = await ownerPrisma.fileVersion.findUniqueOrThrow({
      where: { id: mainReceipt.fileVersion.id },
      select: {
        checksumSha256: true,
        sizeBytes: true,
        integrityStatus: true,
        storageKey: true,
        storageObjectBinding: {
          select: {
            providerKind: true,
            accountScopeRef: true,
            region: true,
            bucketOrContainer: true,
            objectKey: true,
            providerVersionId: true,
            providerGeneration: true,
            sizeBytes: true,
            checksumSha256: true,
            state: true,
          },
        },
        _count: {
          select: {
            extractions: true,
          },
        },
      },
    });
    expect(createHash("sha256").update(downloaded).digest("hex")).toBe(
      sourceVersion.checksumSha256,
    );
    expect(BigInt(downloaded.byteLength)).toBe(sourceVersion.sizeBytes);
    expect(sourceVersion.integrityStatus).toBe("VERIFIED");
    expect(sourceVersion._count.extractions).toBe(1);
    expect(sourceVersion.storageObjectBinding).toMatchObject({
      providerKind: "LOCAL_DEVELOPMENT",
      accountScopeRef: "LOCAL_DEVELOPMENT",
      region: "LOCAL",
      bucketOrContainer: "LOCAL_DEVELOPMENT",
      objectKey: sourceVersion.storageKey,
      providerGeneration: null,
      sizeBytes: sourceVersion.sizeBytes,
      checksumSha256: sourceVersion.checksumSha256,
      state: "VERIFIED",
    });
    expect(
      sourceVersion.storageObjectBinding?.providerVersionId,
    ).toBeTruthy();

    const verifiedAuditCount =
      await ownerPrisma.auditLog.count({
        where: {
          action: "file.download_verified",
          objectType: "FileVersion",
          objectId: mainReceipt.fileVersion.id,
        },
      });
    expect(verifiedAuditCount).toBeGreaterThanOrEqual(1);

    await signOut(page.request);
    await signIn(page.request, otherUsername, customerPassword);
    const otherCustomerDownload = await page.request.get(contentPath);
    expect(
      otherCustomerDownload.status(),
      await otherCustomerDownload.text(),
    ).toBe(403);
    await signOut(page.request);
    await signIn(page.request, customerUsername, customerPassword);

    const faultProject = await createProject(
      page.request,
      `DEMO_MOCK 对象存储篡改拒绝 ${suffix}`,
    );
    faultProjectId = faultProject.id;
    await page.goto(`/projects/${faultProjectId}/files`);
    const faultReceipt = await uploadPdf({
      page,
      filename: `DEMO_MOCK_对象存储篡改拒绝_${suffix}.pdf`,
      label: `DEMO_MOCK corruption ${suffix}`,
    });
    await waitForRecognition(ownerPrisma, faultReceipt);
    const faultVersion = await ownerPrisma.fileVersion.findUniqueOrThrow({
      where: { id: faultReceipt.fileVersion.id },
      select: {
        id: true,
        storageKey: true,
        checksumSha256: true,
      },
    });
    const objectPath = path.join(
      privateStorageRoot,
      faultVersion.storageKey,
    );
    const originalBytes = fs.readFileSync(objectPath);
    restoreFaultObject = {
      path: objectPath,
      bytes: originalBytes,
      checksumSha256: faultVersion.checksumSha256,
    };
    const corruptBytes = Buffer.from(originalBytes);
    corruptBytes[0] = (corruptBytes[0] ?? 0) ^ 1;
    fs.writeFileSync(objectPath, corruptBytes);

    const faultContentPath =
      `/api/projects/${faultProjectId}/files/` +
      `${faultReceipt.fileVersion.fileId}/versions/` +
      `${faultReceipt.fileVersion.id}/content`;
    const blockedDownload = await page.request.get(faultContentPath);
    expect(blockedDownload.status()).toBe(409);
    const faultState = await ownerPrisma.fileVersion.findUniqueOrThrow({
      where: { id: faultReceipt.fileVersion.id },
      select: {
        integrityStatus: true,
        _count: { select: { extractions: true } },
        securityEvents: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { eventType: true, policyCode: true },
        },
      },
    });
    expect(faultState.integrityStatus).toBe("FAILED");
    expect(faultState._count.extractions).toBe(1);
    expect(faultState.securityEvents[0]).toMatchObject({
      eventType: "CHECKSUM_MISMATCH",
      policyCode: "DOWNLOAD_OBJECT_STORAGE_CHECKSUM_MISMATCH",
    });
    expect(
      await ownerPrisma.auditLog.count({
        where: {
          action: "file.download_verified",
          objectType: "FileVersion",
          objectId: faultReceipt.fileVersion.id,
        },
      }),
    ).toBe(0);
    expect(
      await ownerPrisma.auditLog.count({
        where: {
          action: "file.download_blocked",
          objectType: "FileVersion",
          objectId: faultReceipt.fileVersion.id,
        },
      }),
    ).toBe(1);

    fs.writeFileSync(objectPath, originalBytes);
    expect(
      createHash("sha256")
        .update(fs.readFileSync(objectPath))
        .digest("hex"),
    ).toBe(faultVersion.checksumSha256);
    await expect(
      ownerPrisma.fileVersion.findUniqueOrThrow({
        where: { id: faultReceipt.fileVersion.id },
        select: { integrityStatus: true },
      }),
    ).resolves.toEqual({ integrityStatus: "FAILED" });
    restoreFaultObject = null;

    await page.goto(`/projects/${mainProjectId}#project-files`);
    await page.screenshot({
      path: path.join(
        screenshotRoot,
        "390-main-project-return.png",
      ),
      fullPage: true,
    });
    console.log(`OBJECT_STORAGE_PROJECT_ID=${mainProjectId}`);
    console.log(`OBJECT_STORAGE_PROJECT_CODE=${mainProjectCode}`);
    console.log(`OBJECT_STORAGE_FILE_ID=${mainReceipt.fileVersion.fileId}`);
    console.log(`OBJECT_STORAGE_VERSION_ID=${mainReceipt.fileVersion.id}`);
    console.log(`OBJECT_STORAGE_FAULT_PROJECT_ID=${faultProjectId}`);
  } finally {
    if (restoreFaultObject) {
      fs.writeFileSync(
        restoreFaultObject.path,
        restoreFaultObject.bytes,
      );
      const restoredChecksum = createHash("sha256")
        .update(
          fs.readFileSync(restoreFaultObject.path),
        )
        .digest("hex");
      if (restoredChecksum !== restoreFaultObject.checksumSha256) {
        throw new Error("FAULT_OBJECT_RESTORE_CHECKSUM_MISMATCH");
      }
    }
    await ownerPrisma.$disconnect();
  }
});

test("real PostgreSQL recovery rejects a replacement Provider before completion", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const customerUsername = requiredEnv("E2E_CUSTOMER_USERNAME");
  const customerPassword = requiredEnv("E2E_CUSTOMER_PASSWORD");
  const ownerDatabaseUrl = requiredEnv("E2E_DATABASE_OWNER_URL");
  const ownerPrisma = new PrismaClient({
    datasources: { db: { url: ownerDatabaseUrl } },
  });
  const projectName =
    `DEMO_MOCK Provider recovery ${Date.now().toString(36).toUpperCase()}`;
  const bytes = createSyntheticPdf("DEMO_MOCK Provider recovery");
  const checksumSha256 = createHash("sha256")
    .update(bytes)
    .digest("hex");
  try {
    const customer = await ownerPrisma.user.findUniqueOrThrow({
      where: { username: customerUsername.toLowerCase() },
      select: { id: true },
    });
    await signIn(page.request, customerUsername, customerPassword);
    const project = await createProject(page.request, projectName);
    const intent = await ownerPrisma.fileUploadIntent.create({
      data: {
        requestKey: randomUUID(),
        requestFingerprint: checksumSha256,
        uploadedById: customer.id,
        projectId: project.id,
        buildingId: null,
        installationUnitId: null,
        existingFileId: null,
        expectedCurrentFileVersionId: null,
        displayName: "DEMO_MOCK provider-recovery.pdf",
        originalFilename: "provider-recovery.pdf",
        sanitizedFilename: "provider-recovery.pdf",
        declaredMimeType: "application/pdf",
        declaredSizeBytes: BigInt(bytes.byteLength),
        stagingKey: `staging/${randomUUID()}.part`,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
    const actor: Actor = {
      userId: customer.id,
      globalPermissions: new Set(),
      projectPermissions: new Map(),
    };
    const originalAdapter = new RecoveryObjectStorage({
      providerKind: "FAKE_TEST",
      accountScopeRef: "ACCOUNT_A",
      region: "REGION_A",
      bucketOrContainer: "bucket-a",
    });
    originalAdapter.discoveryFailure = true;

    await expect(
      completeObjectUpload({
        actor,
        projectId: project.id,
        intentId: intent.id,
        requestContentLength: bytes.byteLength,
        requestMimeType: "application/pdf",
        source: Readable.from([bytes]),
        requestId: "provider-recovery-r1",
        objectStorage: originalAdapter,
        database: ownerPrisma,
        nodeEnvironment: "test",
        leaseMs: 1_500,
        leaseRenewIntervalMs: 1_000,
        malwareScanner: {
          engine: "COMMAND",
          scan: async () => ({
            verdict: "CLEAN",
            engine: "COMMAND",
            detectionName: null,
            scannedSizeBytes: BigInt(bytes.byteLength),
            scannedChecksumSha256: checksumSha256,
            scannedAt: new Date().toISOString(),
            durationMs: 1,
          }),
        },
      }),
    ).rejects.toMatchObject({
      code: "OBJECT_STORAGE_UNAVAILABLE",
      status: 503,
    });

    const recoveryIntent =
      await ownerPrisma.fileUploadIntent.findUniqueOrThrow({
        where: { id: intent.id },
        select: {
          status: true,
          currentAttemptId: true,
          completedFileVersionId: true,
        },
      });
    expect(recoveryIntent).toMatchObject({
      status: "UPLOADING",
      completedFileVersionId: null,
    });
    if (!recoveryIntent.currentAttemptId) {
      throw new Error("EXPECTED_CURRENT_ATTEMPT");
    }
    const operation =
      await ownerPrisma.storageObjectOperation.findFirstOrThrow({
        where: { sourceAttemptId: recoveryIntent.currentAttemptId },
        select: {
          id: true,
          state: true,
          objectLifecycleId: true,
        },
      });
    expect(operation.state).toBe("UNKNOWN");
    const expiredAt = new Date(Date.now() - 1_000);
    await ownerPrisma.$transaction(async (tx) => {
      await tx.storageObjectOperation.update({
        where: { id: operation.id },
        data: { leaseExpiresAt: expiredAt },
      });
      await tx.storageObjectLifecycle.updateMany({
        where: {
          OR: [
            { currentOperationId: operation.id },
            {
              reservedAttemptId: recoveryIntent.currentAttemptId,
            },
          ],
        },
        data: { leaseExpiresAt: expiredAt },
      });
    });
    const bindingBefore =
      await ownerPrisma.storageObjectBinding.findFirstOrThrow({
        where: { operationId: operation.id },
      });

    const replacementAdapter = new RecoveryObjectStorage({
      providerKind: "FAKE_TEST",
      accountScopeRef: "ACCOUNT_B",
      region: "REGION_A",
      bucketOrContainer: "bucket-a",
    });
    await expect(
      completeObjectUpload({
        actor,
        projectId: project.id,
        intentId: intent.id,
        requestContentLength: bytes.byteLength,
        requestMimeType: "application/pdf",
        source: Readable.from([bytes]),
        requestId: "provider-recovery-r1-mismatch",
        objectStorage: replacementAdapter,
        database: ownerPrisma,
        nodeEnvironment: "test",
        leaseMs: 120_000,
        leaseRenewIntervalMs: 60_000,
      }),
    ).rejects.toMatchObject({
      code: "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      status: 503,
    });
    expect(replacementAdapter.writeCount).toBe(0);
    expect(replacementAdapter.discoveryCount).toBe(0);
    expect(replacementAdapter.readCount).toBe(0);
    expect(
      await ownerPrisma.storageObjectBinding.findUniqueOrThrow({
        where: { id: bindingBefore.id },
      }),
    ).toEqual(bindingBefore);
    expect(
      await ownerPrisma.fileVersion.count({
        where: { uploadIntentId: intent.id },
      }),
    ).toBe(0);

    originalAdapter.discoveryFailure = false;
    const completed = await completeObjectUpload({
      actor,
      projectId: project.id,
      intentId: intent.id,
      requestContentLength: bytes.byteLength,
      requestMimeType: "application/pdf",
      source: Readable.from([bytes]),
      requestId: "provider-recovery-r1-resume",
      objectStorage: originalAdapter,
      database: ownerPrisma,
      nodeEnvironment: "test",
      leaseMs: 120_000,
      leaseRenewIntervalMs: 60_000,
    });
    expect(completed.completionDisposition).toBe("FIRST_COMMIT");
    expect(
      await ownerPrisma.fileVersion.count({
        where: { uploadIntentId: intent.id },
      }),
    ).toBe(1);
    const extraction =
      await ownerPrisma.fileExtraction.findFirstOrThrow({
        where: { fileVersionId: completed.version.id },
        select: { id: true },
      });
    expect(extraction.id).toBe(completed.extractionId);
    const bindingAfter =
      await ownerPrisma.storageObjectBinding.findUniqueOrThrow({
        where: { id: bindingBefore.id },
      });
    expect(bindingAfter).toMatchObject({
      providerKind: "FAKE_TEST",
      accountScopeRef: "ACCOUNT_A",
      region: "REGION_A",
      bucketOrContainer: "bucket-a",
      state: "VERIFIED",
    });
    console.log(`PROVIDER_RECOVERY_PROJECT_ID=${project.id}`);
    console.log(`PROVIDER_RECOVERY_VERSION_ID=${completed.version.id}`);
  } finally {
    await ownerPrisma.$disconnect();
  }
});
