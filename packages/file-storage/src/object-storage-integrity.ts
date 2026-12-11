import { createHash } from "node:crypto";

import type {
  ObjectStorageVersionIdentity,
} from "./object-storage-adapter.js";
import { ObjectStorageError } from "./object-storage-errors.js";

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

function isNonEmptyTrimmed(value: string): boolean {
  return value.length > 0 && value.trim() === value;
}

function protocolError(message: string): ObjectStorageError {
  return new ObjectStorageError(
    "OBJECT_STORAGE_PROTOCOL_ERROR",
    message,
  );
}

export function assertObjectStorageProviderIdentity(input: {
  actual: ObjectStorageProviderIdentity;
  expected: ObjectStorageProviderIdentity;
}): void {
  if (
    !isNonEmptyTrimmed(input.actual.providerKind) ||
    !isNonEmptyTrimmed(input.actual.accountScopeRef) ||
    !isNonEmptyTrimmed(input.actual.region) ||
    !isNonEmptyTrimmed(input.actual.bucketOrContainer) ||
    !isNonEmptyTrimmed(input.expected.providerKind) ||
    !isNonEmptyTrimmed(input.expected.accountScopeRef) ||
    !isNonEmptyTrimmed(input.expected.region) ||
    !isNonEmptyTrimmed(input.expected.bucketOrContainer) ||
    input.actual.providerKind !== input.expected.providerKind ||
    input.actual.accountScopeRef !== input.expected.accountScopeRef ||
    input.actual.region !== input.expected.region ||
    input.actual.bucketOrContainer !==
      input.expected.bucketOrContainer
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      "Current Object Storage Adapter does not match the persisted Provider identity.",
    );
  }
}

export function assertObjectStorageVersionIdentity(input: {
  version: ObjectStorageVersionIdentity;
  expectedProvider: ObjectStorageProviderIdentity;
  expectedObjectKey: string;
}): void {
  assertObjectStorageProviderIdentity({
    actual: input.version,
    expected: input.expectedProvider,
  });
  if (
    !isNonEmptyTrimmed(input.expectedObjectKey) ||
    input.version.objectKey !== input.expectedObjectKey ||
    !isNonEmptyTrimmed(input.version.providerVersionId) ||
    input.version.providerVersionId.length > 255 ||
    (input.version.providerGeneration !== null &&
      input.version.providerGeneration < 0n)
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_VERSION_MISMATCH",
      "Provider version identity does not match the persisted object binding.",
    );
  }
}

export function assertObjectStorageContentIntegrity(input: {
  content: {
    bytes: unknown;
    sizeBytes: unknown;
    checksumSha256: unknown;
  };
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

  if (
    !Buffer.isBuffer(input.content.bytes) ||
    typeof input.content.sizeBytes !== "bigint" ||
    input.content.sizeBytes <= 0n ||
    typeof input.content.checksumSha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(input.content.checksumSha256)
  ) {
    throw protocolError(
      "Object Storage Provider returned incomplete or invalid content metadata.",
    );
  }

  const actualSizeBytes = BigInt(input.content.bytes.byteLength);
  if (
    actualSizeBytes !== input.expectedSizeBytes
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_SIZE_MISMATCH",
      "Object content size does not match the persisted file version.",
      {
        details: {
          expectedSizeBytes:
            input.expectedSizeBytes.toString(),
          reportedSizeBytes:
            input.content.sizeBytes.toString(),
          actualSizeBytes: actualSizeBytes.toString(),
        },
      },
    );
  }

  const actualChecksumSha256 = createHash("sha256")
    .update(input.content.bytes)
    .digest("hex");
  const reportedChecksum =
    input.content.checksumSha256.toLowerCase();
  const expectedChecksum =
    input.expectedChecksumSha256.toLowerCase();
  if (
    actualChecksumSha256 !== expectedChecksum
  ) {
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
    input.content.sizeBytes !== actualSizeBytes ||
    reportedChecksum !== actualChecksumSha256
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_PROTOCOL_ERROR",
      "Object Storage Provider metadata contradicts the returned bytes.",
      {
        details: {
          reportedSizeBytes:
            input.content.sizeBytes.toString(),
          actualSizeBytes: actualSizeBytes.toString(),
          reportedChecksumSha256: reportedChecksum,
          actualChecksumSha256,
        },
      },
    );
  }

  return {
    bytes: input.content.bytes,
    sizeBytes: actualSizeBytes,
    checksumSha256: actualChecksumSha256,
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

export function assertObjectStorageMetadataMatches(input: {
  sizeBytes: unknown;
  checksumSha256: unknown;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
}): void {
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
}
