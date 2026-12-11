import { createHash } from "node:crypto";

import {
  assertObjectStorageExactReadResult,
  ObjectStorageError,
  type ObjectStorageExactReadResult,
  type ObjectStorageProviderIdentity,
  type ObjectStorageVersionIdentity,
} from "@elevator/file-storage";

export type TosQualificationHeaders = Record<
  string,
  string | undefined
>;

export interface TosGetObjectQualificationResponse {
  statusCode: number;
  headers: TosQualificationHeaders;
  body: Buffer;
  provider: ObjectStorageProviderIdentity;
  objectKey: string;
}

function findHeader(
  headers: TosQualificationHeaders,
  name: string,
): string | undefined {
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected) {
      return value;
    }
  }
  return undefined;
}

function classifyReadStatus(statusCode: number): ObjectStorageError | null {
  if (statusCode >= 200 && statusCode < 300) {
    return null;
  }
  if (statusCode === 404) {
    return new ObjectStorageError(
      "OBJECT_STORAGE_NOT_FOUND",
      "TOS GET or HEAD could not find the requested exact version.",
    );
  }
  if (statusCode === 403) {
    return new ObjectStorageError(
      "OBJECT_STORAGE_PERMISSION_DENIED",
      "TOS denied the qualification read.",
    );
  }
  if (statusCode === 412) {
    return new ObjectStorageError(
      "OBJECT_STORAGE_VERSION_MISMATCH",
      "TOS rejected a conditional qualification read.",
    );
  }
  return new ObjectStorageError(
    "OBJECT_STORAGE_PROTOCOL_ERROR",
    "TOS returned an unsupported qualification read status.",
  );
}

export function mapTosGetObjectResponse(input: {
  response: TosGetObjectQualificationResponse;
  expectedVersion: ObjectStorageVersionIdentity;
  expectedSizeBytes: bigint;
  expectedChecksumSha256: string;
  maxBytes: bigint;
}): ObjectStorageExactReadResult {
  const statusError = classifyReadStatus(
    input.response.statusCode,
  );
  if (statusError) {
    throw statusError;
  }
  const versionId = findHeader(
    input.response.headers,
    "x-tos-version-id",
  );
  if (versionId === undefined) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_PROTOCOL_ERROR",
      "TOS exact read omitted x-tos-version-id.",
    );
  }
  const bytes = input.response.body;
  const sizeBytes = BigInt(bytes.byteLength);
  const checksumSha256 = createHash("sha256")
    .update(bytes)
    .digest("hex");
  const servedVersion: ObjectStorageVersionIdentity = {
    ...input.response.provider,
    objectKey: input.response.objectKey,
    providerVersionId: versionId,
    providerGeneration: null,
  };
  return assertObjectStorageExactReadResult({
    result: {
      bytes,
      sizeBytes,
      checksumSha256,
      servedVersion,
      requestId:
        findHeader(input.response.headers, "x-tos-request-id") ??
        null,
    },
    expectedVersion: input.expectedVersion,
    expectedSizeBytes: input.expectedSizeBytes,
    expectedChecksumSha256: input.expectedChecksumSha256,
    maxBytes: input.maxBytes,
  });
}

export type TosConditionalWriteClassification =
  | {
      outcome: "SUCCESS";
      ownershipProven: true;
      versionId: string;
    }
  | {
      outcome: "PRECONDITION_CONFLICT";
      ownershipProven: false;
      httpStatus: 409 | 412;
      versionId: null;
    }
  | {
      outcome: "UNKNOWN";
      ownershipProven: false;
      httpStatus: number;
      versionId: null;
    };

export function classifyTosConditionalWriteResponse(input: {
  statusCode: number;
  headers: TosQualificationHeaders;
}): TosConditionalWriteClassification {
  const versionId = findHeader(
    input.headers,
    "x-tos-version-id",
  );
  if (input.statusCode >= 200 && input.statusCode < 300) {
    if (versionId === undefined) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_PROTOCOL_ERROR",
        "TOS conditional write success omitted x-tos-version-id.",
      );
    }
    return {
      outcome: "SUCCESS",
      ownershipProven: true,
      versionId,
    };
  }
  if (input.statusCode === 409 || input.statusCode === 412) {
    return {
      outcome: "PRECONDITION_CONFLICT",
      ownershipProven: false,
      httpStatus: input.statusCode,
      versionId: null,
    };
  }
  return {
    outcome: "UNKNOWN",
    ownershipProven: false,
    httpStatus: input.statusCode,
    versionId: null,
  };
}
