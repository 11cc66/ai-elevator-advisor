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

function findUniqueHeader(
  headers: TosQualificationHeaders,
  name: string,
): string | undefined {
  const expected = name.toLowerCase();
  const values: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected && value !== undefined) {
      values.push(value);
    }
  }
  if (new Set(values).size > 1) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_PROTOCOL_ERROR",
      `TOS returned conflicting ${name} headers.`,
    );
  }
  return values[0];
}

function readValidVersionHeader(
  headers: TosQualificationHeaders,
): string | null {
  const versionId = findUniqueHeader(
    headers,
    "x-tos-version-id",
  );
  if (versionId === undefined) {
    return null;
  }
  if (
    versionId.trim().toLowerCase() === "null" ||
    !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,254}$/.test(versionId)
  ) {
    throw new ObjectStorageError(
      "OBJECT_STORAGE_PROTOCOL_ERROR",
      "TOS returned an invalid x-tos-version-id.",
    );
  }
  return versionId;
}

function classifyReadStatus(statusCode: number): ObjectStorageError | null {
  if (statusCode === 200) {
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
  const versionId = readValidVersionHeader(
    input.response.headers,
  );
  if (versionId === null) {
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
        findUniqueHeader(
          input.response.headers,
          "x-tos-request-id",
        ) ??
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
      outcome: "ACKNOWLEDGED";
      writeAcknowledged: true;
      ownershipProven: false;
      httpStatus: 200;
      versionId: string;
    }
  | {
      outcome: "PRECONDITION_CONFLICT";
      writeAcknowledged: false;
      ownershipProven: false;
      httpStatus: 409 | 412;
      versionId: null;
    }
  | {
      outcome: "UNKNOWN";
      writeAcknowledged: false;
      ownershipProven: false;
      httpStatus: number;
      versionId: null;
    };

export function classifyTosConditionalWriteResponse(input: {
  statusCode: number;
  headers: TosQualificationHeaders;
}): TosConditionalWriteClassification {
  if (input.statusCode === 200) {
    const versionId = readValidVersionHeader(input.headers);
    if (versionId === null) {
      throw new ObjectStorageError(
        "OBJECT_STORAGE_PROTOCOL_ERROR",
        "TOS conditional write success omitted x-tos-version-id.",
      );
    }
    return {
      outcome: "ACKNOWLEDGED",
      writeAcknowledged: true,
      ownershipProven: false,
      httpStatus: 200,
      versionId,
    };
  }
  if (input.statusCode === 409 || input.statusCode === 412) {
    return {
      outcome: "PRECONDITION_CONFLICT",
      writeAcknowledged: false,
      ownershipProven: false,
      httpStatus: input.statusCode,
      versionId: null,
    };
  }
  return {
    outcome: "UNKNOWN",
    writeAcknowledged: false,
    ownershipProven: false,
    httpStatus: input.statusCode,
    versionId: null,
  };
}

export function proveTosWriteOwnership(input: {
  acknowledgement: TosConditionalWriteClassification;
  request: {
    operationIdentity: string;
    objectKey: string;
  };
  exactRead: {
    operationIdentity: string;
    objectKey: string;
    servedVersionId: string;
  };
}): {
  ownershipProven: boolean;
  versionId: string | null;
} {
  if (
    input.acknowledgement.outcome !== "ACKNOWLEDGED" ||
    !input.acknowledgement.writeAcknowledged
  ) {
    return { ownershipProven: false, versionId: null };
  }
  const matches =
    input.request.operationIdentity ===
      input.exactRead.operationIdentity &&
    input.request.objectKey === input.exactRead.objectKey &&
    input.acknowledgement.versionId ===
      input.exactRead.servedVersionId;
  return matches
    ? {
        ownershipProven: true,
        versionId: input.acknowledgement.versionId,
      }
    : { ownershipProven: false, versionId: null };
}
