import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  classifyTosConditionalWriteResponse,
  mapTosGetObjectResponse,
} from "../scripts/provider-qualification/tos-response-contract";

const body = Buffer.from(
  "%PDF-1.7\nDEMO_MOCK TOS qualification\n%%EOF",
);
const checksumSha256 = createHash("sha256")
  .update(body)
  .digest("hex");
const provider = {
  providerKind: "VOLCENGINE_TOS",
  accountScopeRef: "trn:example:account",
  region: "cn-beijing",
  bucketOrContainer: "private-versioned-bucket",
};
const expectedVersion = {
  ...provider,
  objectKey: "objects/qualification.pdf",
  providerVersionId: "VERSION-A",
  providerGeneration: null,
};

function simulatedFieldMatch(input: {
  request: { operationIdentity: string; objectKey: string };
  exactRead:
    | {
        operationIdentity: string;
        objectKey: string;
        servedVersionId: string;
      }
    | null;
  acknowledgedVersionId: string;
}): boolean {
  if (
    input.exactRead === null ||
    !input.request.operationIdentity ||
    !input.exactRead.operationIdentity
  ) {
    return false;
  }
  return (
    input.request.operationIdentity ===
      input.exactRead.operationIdentity &&
    input.request.objectKey === input.exactRead.objectKey &&
    input.acknowledgedVersionId === input.exactRead.servedVersionId
  );
}

function getResponse(overrides: {
  versionId?: string | null;
  bytes?: Buffer;
  provider?: typeof provider;
  objectKey?: string;
  statusCode?: number;
}) {
  const headers: Record<string, string | undefined> = {
    "x-tos-request-id": "request-id-1",
  };
  if (overrides.versionId !== null) {
    headers["x-tos-version-id"] =
      overrides.versionId ?? "VERSION-A";
  }
  return {
    statusCode: overrides.statusCode ?? 200,
    headers,
    body: overrides.bytes ?? body,
    provider: overrides.provider ?? provider,
    objectKey:
      overrides.objectKey ?? expectedVersion.objectKey,
  };
}

describe("Volcengine TOS offline qualification", () => {
  it("maps the raw GetObject response version header to servedVersion", () => {
    const result = mapTosGetObjectResponse({
      response: getResponse({ versionId: "Raw-Mixed-Case-Version-ID" }),
      expectedVersion: {
        ...expectedVersion,
        providerVersionId: "Raw-Mixed-Case-Version-ID",
      },
      expectedSizeBytes: BigInt(body.byteLength),
      expectedChecksumSha256: checksumSha256,
      maxBytes: 1024n,
    });
    expect(result.servedVersion.providerVersionId).toBe(
      "Raw-Mixed-Case-Version-ID",
    );
    expect(result.sizeBytes).toBe(BigInt(body.byteLength));
    expect(result.checksumSha256).toBe(checksumSha256);
  });

  it("rejects a missing version response header", () => {
    expect(() =>
      mapTosGetObjectResponse({
        response: getResponse({ versionId: null }),
        expectedVersion,
        expectedSizeBytes: BigInt(body.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      }),
    );
  });

  it("rejects same bytes returned under a different version", () => {
    expect(() =>
      mapTosGetObjectResponse({
        response: getResponse({ versionId: "VERSION-B" }),
        expectedVersion,
        expectedSizeBytes: BigInt(body.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      }),
    );
  });

  it("rejects provider scope and object-key mismatch", () => {
    for (const response of [
      getResponse({
        provider: {
          ...provider,
          region: "cn-shanghai",
        },
      }),
      getResponse({ objectKey: "objects/other.pdf" }),
    ]) {
      expect(() =>
        mapTosGetObjectResponse({
          response,
          expectedVersion,
          expectedSizeBytes: BigInt(body.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      ).toThrow(
        expect.objectContaining({
          code: "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
        }),
      );
    }
  });

  it("keeps byte integrity independent when version A is served", () => {
    const corrupt = Buffer.from(body);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    expect(() =>
      mapTosGetObjectResponse({
        response: getResponse({ bytes: corrupt }),
        expectedVersion,
        expectedSizeBytes: BigInt(body.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_CHECKSUM_MISMATCH",
      }),
    );
  });

  it("classifies 412 and 409 as conflict without ownership proof", () => {
    for (const status of [409, 412]) {
      expect(
        classifyTosConditionalWriteResponse({
          statusCode: status,
          headers: {},
        }),
      ).toEqual({
        outcome: "PRECONDITION_CONFLICT",
        writeAcknowledged: false,
        ownershipProven: false,
        httpStatus: status,
        versionId: null,
      });
    }
  });

  it("requires a version header on success and marks other failures unknown", () => {
    expect(() =>
      classifyTosConditionalWriteResponse({
        statusCode: 200,
        headers: {},
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      }),
    );
    expect(
      classifyTosConditionalWriteResponse({
        statusCode: 500,
        headers: {},
      }),
    ).toEqual({
      outcome: "UNKNOWN",
      writeAcknowledged: false,
      ownershipProven: false,
      httpStatus: 500,
      versionId: null,
    });
  });

  it("accepts only PutObject 200 as write completion", () => {
    expect(
      classifyTosConditionalWriteResponse({
        statusCode: 200,
        headers: {
          "x-tos-version-id": "57AF1A32CECB56721267",
        },
      }),
    ).toEqual({
      outcome: "ACKNOWLEDGED",
      writeAcknowledged: true,
      ownershipProven: false,
      httpStatus: 200,
      versionId: "57AF1A32CECB56721267",
    });
    expect(
      classifyTosConditionalWriteResponse({
        statusCode: 202,
        headers: {
          "x-tos-version-id": "57AF1A32CECB56721267",
        },
      }),
    ).toEqual({
      outcome: "UNKNOWN",
      writeAcknowledged: false,
      ownershipProven: false,
      httpStatus: 202,
      versionId: null,
    });
  });

  it.each(["", "   ", "null", "NULL", "bad version"])(
    "rejects invalid acknowledged version %j",
    (versionId) => {
      expect(() =>
        classifyTosConditionalWriteResponse({
          statusCode: 200,
          headers: { "x-tos-version-id": versionId },
        }),
      ).toThrow(
        expect.objectContaining({
          code: "OBJECT_STORAGE_PROTOCOL_ERROR",
        }),
      );
    },
  );

  it("rejects conflicting case-insensitive version headers", () => {
    expect(() =>
      classifyTosConditionalWriteResponse({
        statusCode: 200,
        headers: {
          "x-tos-version-id": "VERSION-A",
          "X-Tos-Version-Id": "VERSION-B",
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      }),
    );
    expect(() =>
      mapTosGetObjectResponse({
        response: {
          ...getResponse({}),
          headers: {
            "x-tos-version-id": "VERSION-A",
            "X-TOS-VERSION-ID": "VERSION-B",
          },
        },
        expectedVersion,
        expectedSizeBytes: BigInt(body.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      }),
    );
  });

  it("rejects non-full GetObject status 206", () => {
    expect(() =>
      mapTosGetObjectResponse({
        response: getResponse({ statusCode: 206 }),
        expectedVersion,
        expectedSizeBytes: BigInt(body.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "OBJECT_STORAGE_PROTOCOL_ERROR",
      }),
    );
  });

  it("keeps real ownership NOT VERIFIED and only simulates field matching", () => {
    const ack = classifyTosConditionalWriteResponse({
      statusCode: 200,
      headers: { "x-tos-version-id": "VERSION-A" },
    });
    expect(ack.ownershipProven).toBe(false);
    if (ack.outcome !== "ACKNOWLEDGED") {
      throw new Error("EXPECTED_ACKNOWLEDGED_WRITE");
    }
    expect(
      simulatedFieldMatch({
        request: {
          operationIdentity: "attempt-1",
          objectKey: expectedVersion.objectKey,
        },
        exactRead: {
          operationIdentity: "attempt-1",
          objectKey: expectedVersion.objectKey,
          servedVersionId: "VERSION-A",
        },
        acknowledgedVersionId: ack.versionId,
      }),
    ).toBe(true);
  });

  it.each([
    {
      label: "no GET evidence",
      request: {
        operationIdentity: "attempt-1",
        objectKey: expectedVersion.objectKey,
      },
      exactRead: null,
    },
    {
      label: "other operation confirmation",
      request: {
        operationIdentity: "attempt-1",
        objectKey: expectedVersion.objectKey,
      },
      exactRead: {
        operationIdentity: "attempt-2",
        objectKey: expectedVersion.objectKey,
        servedVersionId: "VERSION-A",
      },
    },
    {
      label: "empty operation identity",
      request: {
        operationIdentity: "",
        objectKey: expectedVersion.objectKey,
      },
      exactRead: {
        operationIdentity: "",
        objectKey: expectedVersion.objectKey,
        servedVersionId: "VERSION-A",
      },
    },
  ])("rejects simulated field match: $label", (fixture) => {
    expect(
      simulatedFieldMatch({
        request: fixture.request,
        exactRead: fixture.exactRead,
        acknowledgedVersionId: "VERSION-A",
      }),
    ).toBe(false);
  });
});
