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
    bytes: Buffer;
    sizeBytes?: bigint;
    checksumSha256?: string;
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

  const actualSizeBytes = BigInt(input.content.bytes.byteLength);
  const reportedSizeBytes =
    input.content.sizeBytes ?? actualSizeBytes;
  if (
    reportedSizeBytes !== input.expectedSizeBytes ||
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
            reportedSizeBytes.toString(),
          actualSizeBytes: actualSizeBytes.toString(),
        },
      },
    );
  }

  const actualChecksumSha256 = createHash("sha256")
    .update(input.content.bytes)
    .digest("hex");
  const reportedChecksum =
    input.content.checksumSha256?.toLowerCase() ??
    actualChecksumSha256;
  const expectedChecksum =
    input.expectedChecksumSha256.toLowerCase();
  if (
    !/^[0-9a-f]{64}$/.test(reportedChecksum) ||
    reportedChecksum !== expectedChecksum ||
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

  return {
    bytes: input.content.bytes,
    sizeBytes: actualSizeBytes,
    checksumSha256: actualChecksumSha256,
  };
}
