import { createHash } from "node:crypto";

import type {
  ObjectStorageExactDiscoveryResult,
  ObjectStorageExactReadResult,
  ObjectStorageVersionIdentity,
  ObjectStorageWriteResult,
} from "./object-storage-adapter.js";
import { ObjectStorageError } from "./object-storage-errors.js";

const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;

export interface ObjectStorageProviderIdentity {
  providerKind: string;
  accountScopeRef: string;
  region: string;
  bucketOrContainer: string;
}

export interface ObjectStorageVerifiedContent {
  bytes: Buffer;
  sizeBytes: bigint;
  checksumSha256: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNonEmptyTrimmed(value: string): boolean {
  return value.length > 0 && value.trim() === value;
}

function protocolError(message: string): ObjectStorageError {
  return new ObjectStorageError(
    "OBJECT_STORAGE_PROTOCOL_ERROR",
    message,
  );
}

function configurationError(): ObjectStorageError {
  return new ObjectStorageError(
    "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
    "Current Object Storage Adapter does not match the persisted Provider identity.",
  );
}

function readProviderIdentity(
  value: unknown,
  invalid: () => ObjectStorageError,
): ObjectStorageProviderIdentity {
  if (!isRecord(value)) {
    throw invalid();
  }
  const providerKind = value.providerKind;
  const accountScopeRef = value.accountScopeRef;
  const region = value.region;
  const bucketOrContainer = value.bucketOrContainer;
  if (
    typeof providerKind !== "string" ||
    typeof accountScopeRef !== "string" ||
    typeof region !== "string" ||
    typeof bucketOrContainer !== "string" ||
    !isNonEmptyTrimmed(providerKind) ||
    !isNonEmptyTrimmed(accountScopeRef) ||
    !isNonEmptyTrimmed(region) ||
    !isNonEmptyTrimmed(bucketOrContainer)
  ) {
    throw invalid();
  }
  return {
    providerKind,
    accountScopeRef,
    region,
    bucketOrContainer,
  };
}

function assertNullableString(
  value: unknown,
  field: string,
): string | null {
  if (value !== null && typeof value !== "string") {
    throw protocolError(
      `Object Storage Provider returned an invalid ${field}.`,
    );
  }
  return value;
}

export function assertObjectStorageProviderIdentity(input: {
  actual: unknown;
  expected: unknown;
}): void {
  const expected = readProviderIdentity(
    input.expected,
    configurationError,
  );
  const actual = readProviderIdentity(
    input.actual,
    () =>
      protocolError(
        "Object Storage Adapter returned an invalid Provider identity.",
      ),
  );
  if (
    actual.providerKind !== expected.providerKind ||
    actual.accountScopeRef !== expected.accountScopeRef ||
    actual.region !== expected.region ||
    actual.bucketOrContainer !== expected.bucketOrContainer
  ) {
    throw configurationError();
  }
}

export function assertObjectStorageAdapterIdentity(
  adapter: unknown,
): ObjectStorageProviderIdentity {
  if (!isRecord(adapter)) {
    throw protocolError(
      "Object Storage Adapter is missing or invalid.",
    );
  }
  return readProviderIdentity(
    adapter.provider,
    () =>
      protocolError(
        "Object Storage Adapter returned an invalid Provider identity.",
      ),
  );
}

export function assertObjectStorageVersionIdentity(input: {
  version: unknown;
  expectedProvider: unknown;
  expectedObjectKey: unknown;
}): ObjectStorageVersionIdentity {
  const version = readObjectStorageVersionIdentity(
    input.version,
    () =>
      protocolError(
        "Object Storage Provider returned a missing or invalid version identity.",
      ),
  );
  if (typeof input.expectedObjectKey !== "string") {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_VERSION_MISMATCH",
      "Persisted object key is invalid.",
    );
  }
  assertObjectStorageProviderIdentity({
    actual: version,
    expected: input.expectedProvider,
  });
  if (
    !isNonEmptyTrimmed(input.expectedObjectKey) ||
    version.objectKey !== input.expectedObjectKey
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_VERSION_MISMATCH",
      "Provider version identity does not match the persisted object binding.",
    );
  }
  return version;
}

function readObjectStorageVersionIdentity(
  value: unknown,
  invalid: () => ObjectStorageError,
): ObjectStorageVersionIdentity {
  if (!isRecord(value)) {
    throw invalid();
  }
  const provider = readProviderIdentity(value, invalid);
  const objectKey = value.objectKey;
  const providerVersionId = value.providerVersionId;
  const providerGeneration = value.providerGeneration;
  if (
    typeof objectKey !== "string" ||
    !isNonEmptyTrimmed(objectKey) ||
    typeof providerVersionId !== "string" ||
    !isNonEmptyTrimmed(providerVersionId) ||
    providerVersionId.length > 255 ||
    (providerGeneration !== null &&
      (typeof providerGeneration !== "bigint" ||
        providerGeneration < 0n ||
        providerGeneration > MAX_POSTGRES_BIGINT))
  ) {
    throw invalid();
  }
  return {
    ...provider,
    objectKey,
    providerVersionId,
    providerGeneration,
  };
}

function assertObjectStorageServedVersion(input: {
  servedVersion: unknown;
  expectedVersion: unknown;
}): ObjectStorageVersionIdentity {
  const served = readObjectStorageVersionIdentity(
    input.servedVersion,
    () =>
      protocolError(
        "Object Storage Provider returned a missing or invalid served version.",
      ),
  );
  const expected = readObjectStorageVersionIdentity(
    input.expectedVersion,
    () =>
      protocolError(
        "Object Storage expected version identity is missing or invalid.",
      ),
  );
  const mismatchedFields: string[] = [];
  if (served.providerKind !== expected.providerKind) {
    mismatchedFields.push("providerKind");
  }
  if (served.accountScopeRef !== expected.accountScopeRef) {
    mismatchedFields.push("accountScopeRef");
  }
  if (served.region !== expected.region) {
    mismatchedFields.push("region");
  }
  if (served.bucketOrContainer !== expected.bucketOrContainer) {
    mismatchedFields.push("bucketOrContainer");
  }
  if (served.objectKey !== expected.objectKey) {
    mismatchedFields.push("objectKey");
  }
  if (served.providerVersionId !== expected.providerVersionId) {
    mismatchedFields.push("providerVersionId");
  }
  if (served.providerGeneration !== expected.providerGeneration) {
    mismatchedFields.push("providerGeneration");
  }
  if (mismatchedFields.length > 0) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      "Object Storage Provider returned content for a different version.",
      {
        details: {
          mismatchedFields,
          expectedProviderVersionId: expected.providerVersionId,
          servedProviderVersionId: served.providerVersionId,
          expectedProviderGeneration:
            expected.providerGeneration?.toString() ?? null,
          servedProviderGeneration:
            served.providerGeneration?.toString() ?? null,
        },
      },
    );
  }
  return served;
}

export function assertObjectStorageMetadataMatches(input: {
  sizeBytes: unknown;
  checksumSha256: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
}): {
  sizeBytes: bigint;
  checksumSha256: string;
} {
  if (
    typeof input.sizeBytes !== "bigint" ||
    input.sizeBytes <= 0n ||
    typeof input.checksumSha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(input.checksumSha256)
  ) {
    throw protocolError(
      "Object Storage Provider returned incomplete or invalid metadata.",
    );
  }
  if (input.sizeBytes !== input.expectedSizeBytes) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Object Storage Provider metadata size does not match the expected object.",
    );
  }
  if (
    input.checksumSha256.toLowerCase() !==
    input.expectedChecksumSha256.toLowerCase()
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_CHECKSUM_MISMATCH",
      "Object Storage Provider metadata checksum does not match the expected object.",
    );
  }
  return {
    sizeBytes: input.sizeBytes,
    checksumSha256: input.checksumSha256.toLowerCase(),
  };
}

export function assertObjectStorageContentIntegrity(input: {
  content: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
  maxBytes: bigint;
}): ObjectStorageVerifiedContent {
  if (
    input.expectedSizeBytes <= 0n ||
    input.expectedSizeBytes > input.maxBytes ||
    input.maxBytes > BigInt(Number.MAX_SAFE_INTEGER) ||
    !/^[0-9a-f]{64}$/i.test(input.expectedChecksumSha256)
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Object content integrity request is invalid.",
    );
  }
  if (!isRecord(input.content)) {
    throw protocolError(
      "Object Storage Provider returned a missing or invalid content result.",
    );
  }
  const bytes = input.content.bytes;
  const reportedSizeBytes = input.content.sizeBytes;
  const reportedChecksumSha256 = input.content.checksumSha256;
  if (
    !Buffer.isBuffer(bytes) ||
    typeof reportedSizeBytes !== "bigint" ||
    reportedSizeBytes <= 0n ||
    typeof reportedChecksumSha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(reportedChecksumSha256)
  ) {
    throw protocolError(
      "Object Storage Provider returned incomplete or invalid content metadata.",
    );
  }

  const actualSizeBytes = BigInt(bytes.byteLength);
  if (actualSizeBytes !== input.expectedSizeBytes) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Object content size does not match the persisted file version.",
      {
        details: {
          expectedSizeBytes:
            input.expectedSizeBytes.toString(),
          reportedSizeBytes: reportedSizeBytes.toString(),
          actualSizeBytes: actualSizeBytes.toString(),
        },
      },
    );
  }
  const actualChecksumSha256 = createHash("sha256")
    .update(bytes)
    .digest("hex");
  const reportedChecksum = reportedChecksumSha256.toLowerCase();
  const expectedChecksum =
    input.expectedChecksumSha256.toLowerCase();
  if (actualChecksumSha256 !== expectedChecksum) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_CHECKSUM_MISMATCH",
      "Object content checksum does not match the persisted file version.",
      {
        details: {
          expectedChecksumSha256: expectedChecksum,
          reportedChecksumSha256: reportedChecksum,
          actualChecksumSha256,
        },
      },
    );
  }
  if (
    reportedSizeBytes !== actualSizeBytes ||
    reportedChecksum !== actualChecksumSha256
  ) {
    throw protocolError(
      "Object Storage Provider metadata contradicts the returned bytes.",
    );
  }
  return {
    bytes,
    sizeBytes: actualSizeBytes,
    checksumSha256: actualChecksumSha256,
  };
}

export function assertObjectStorageExactReadResult(input: {
  result: unknown;
  expectedVersion: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
  maxBytes: bigint;
}): ObjectStorageExactReadResult {
  if (!isRecord(input.result)) {
    throw protocolError(
      "Object Storage Provider returned a missing exact-read result.",
    );
  }
  if (!("servedVersion" in input.result)) {
    throw protocolError(
      "Object Storage Provider omitted the served version identity.",
    );
  }
  const content = assertObjectStorageContentIntegrity({
    content: input.result,
    expectedSizeBytes: input.expectedSizeBytes,
    expectedChecksumSha256: input.expectedChecksumSha256,
    maxBytes: input.maxBytes,
  });
  const servedVersion = assertObjectStorageServedVersion({
    servedVersion: input.result.servedVersion,
    expectedVersion: input.expectedVersion,
  });
  return {
    bytes: content.bytes,
    sizeBytes: content.sizeBytes,
    checksumSha256: content.checksumSha256,
    servedVersion,
    requestId: assertNullableString(
      input.result.requestId,
      "requestId",
    ),
  };
}

export function assertObjectStorageWriteResult(input: {
  result: unknown;
  expectedProvider: unknown;
  expectedObjectKey: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
}): ObjectStorageWriteResult {
  if (!isRecord(input.result)) {
    throw protocolError(
      "Object Storage Provider returned a missing immutable-write result.",
    );
  }
  const version = assertObjectStorageVersionIdentity({
    version: input.result.version,
    expectedProvider: input.expectedProvider,
    expectedObjectKey: input.expectedObjectKey,
  });
  const metadata = assertObjectStorageMetadataMatches({
    sizeBytes: input.result.sizeBytes,
    checksumSha256: input.result.checksumSha256,
    expectedSizeBytes: input.expectedSizeBytes,
    expectedChecksumSha256:
      input.expectedChecksumSha256,
  });
  return {
    version,
    sizeBytes: metadata.sizeBytes,
    checksumSha256: metadata.checksumSha256,
    etag: assertNullableString(input.result.etag, "etag"),
    requestId: assertNullableString(
      input.result.requestId,
      "requestId",
    ),
  };
}

export function assertObjectStorageDiscoveryResult(input: {
  result: unknown;
  expectedProvider: unknown;
  expectedObjectKey: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
}): ObjectStorageExactDiscoveryResult {
  if (!isRecord(input.result)) {
    throw protocolError(
      "Object Storage Provider returned a missing discovery result.",
    );
  }
  if (input.result.status === "NOT_FOUND") {
    return {
      status: "NOT_FOUND",
      requestId: assertNullableString(
        input.result.requestId,
        "requestId",
      ),
    };
  }
  if (input.result.status !== "FOUND") {
    throw protocolError(
      "Object Storage Provider returned an unknown discovery status.",
    );
  }
  const version = assertObjectStorageVersionIdentity({
    version: input.result.version,
    expectedProvider: input.expectedProvider,
    expectedObjectKey: input.expectedObjectKey,
  });
  const metadata = assertObjectStorageMetadataMatches({
    sizeBytes: input.result.sizeBytes,
    checksumSha256: input.result.checksumSha256,
    expectedSizeBytes: input.expectedSizeBytes,
    expectedChecksumSha256:
      input.expectedChecksumSha256,
  });
  return {
    status: "FOUND",
    version,
    sizeBytes: metadata.sizeBytes,
    checksumSha256: metadata.checksumSha256,
    etag: assertNullableString(input.result.etag, "etag"),
    requestId: assertNullableString(
      input.result.requestId,
      "requestId",
    ),
  };
}

export function assertObjectBytesIntegrity(input: {
  bytes: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
  maxBytes: bigint;
}): ObjectStorageVerifiedContent {
  if (!Buffer.isBuffer(input.bytes)) {
    throw protocolError("Legacy storage did not return a byte buffer.");
  }
  if (
    input.expectedSizeBytes <= 0n ||
    input.expectedSizeBytes > input.maxBytes ||
    input.maxBytes > BigInt(Number.MAX_SAFE_INTEGER) ||
    !/^[0-9a-f]{64}$/i.test(input.expectedChecksumSha256)
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Legacy object content integrity request is invalid.",
    );
  }
  const actualSizeBytes = BigInt(input.bytes.byteLength);
  if (actualSizeBytes !== input.expectedSizeBytes) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Legacy object size does not match the persisted file version.",
    );
  }
  const actualChecksumSha256 = createHash("sha256")
    .update(input.bytes)
    .digest("hex");
  if (
    actualChecksumSha256 !==
    input.expectedChecksumSha256.toLowerCase()
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_CHECKSUM_MISMATCH",
      "Legacy object checksum does not match the persisted file version.",
      {
        details: {
          expectedChecksumSha256:
            input.expectedChecksumSha256.toLowerCase(),
          actualChecksumSha256,
        },
      },
    );
  }
  return {
    bytes: input.bytes,
    sizeBytes: actualSizeBytes,
    checksumSha256: actualChecksumSha256,
  };
}
