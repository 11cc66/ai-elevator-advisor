import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  assertObjectBytesIntegrity,
  assertObjectStorageAdapterIdentity,
  assertObjectStorageDiscoveryResult,
  assertObjectStorageExactReadResult,
  assertObjectStorageContentIntegrity,
  assertObjectStorageMetadataMatches,
  assertObjectStorageProviderIdentity,
  assertObjectStorageVersionIdentity,
  assertObjectStorageWriteResult,
  ObjectStorageError,
} from "../src/index.js";

const bytes = Buffer.from("%PDF-1.7\nDEMO_MOCK\n%%EOF");
const checksumSha256 = createHash("sha256")
  .update(bytes)
  .digest("hex");
const provider = {
  providerKind: "FAKE_TEST",
  accountScopeRef: "ACCOUNT_A",
  region: "REGION_A",
  bucketOrContainer: "bucket-a",
};
const expectedVersion = {
  ...provider,
  objectKey: "objects/expected",
  providerVersionId: "version-A",
  providerGeneration: 1n,
};
const servedVersion = {
  ...expectedVersion,
};

function expectCode(
  callback: () => unknown,
  code: string,
): void {
  try {
    callback();
    throw new Error("EXPECTED_OBJECT_STORAGE_ERROR");
  } catch (error) {
    expect(error).toBeInstanceOf(ObjectStorageError);
    expect(error).toMatchObject({ code });
  }
}

describe("shared object storage integrity", () => {
  it("accepts exact content and returns the independently computed digest", () => {
    expect(
      assertObjectStorageContentIntegrity({
        content: {
          bytes,
          sizeBytes: BigInt(bytes.byteLength),
          checksumSha256,
        },
        expectedSizeBytes: BigInt(bytes.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toEqual({
      bytes,
      sizeBytes: BigInt(bytes.byteLength),
      checksumSha256,
    });
  });

  it("detects same-length content corruption despite a correct reported digest", () => {
    const corrupt = Buffer.from(bytes);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    expectCode(
      () =>
        assertObjectStorageContentIntegrity({
          content: {
            bytes: corrupt,
            sizeBytes: BigInt(bytes.byteLength),
            checksumSha256,
          },
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_CHECKSUM_MISMATCH",
    );
  });

  it("detects size truncation and append", () => {
    for (const content of [
      bytes.subarray(0, bytes.byteLength - 1),
      Buffer.concat([bytes, Buffer.from("x")]),
    ]) {
      expectCode(
        () =>
          assertObjectStorageContentIntegrity({
            content: {
              bytes: content,
              sizeBytes: BigInt(content.byteLength),
              checksumSha256: createHash("sha256")
                .update(content)
                .digest("hex"),
            },
            expectedSizeBytes: BigInt(bytes.byteLength),
            expectedChecksumSha256: checksumSha256,
            maxBytes: 1024n,
          }),
        "OBJECT_STORAGE_SIZE_MISMATCH",
      );
    }
  });

  it.each([
    ["providerKind", "OTHER_PROVIDER"],
    ["accountScopeRef", "ACCOUNT_B"],
    ["region", "REGION_B"],
    ["bucketOrContainer", "bucket-b"],
  ] as const)(
    "rejects Provider %s mismatch as configuration",
    (field, value) => {
      expectCode(
        () =>
          assertObjectStorageProviderIdentity({
            actual: { ...provider, [field]: value },
            expected: provider,
          }),
        "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
      );
    },
  );

  it.each([
    ["providerKind", ""],
    ["accountScopeRef", " ACCOUNT_A"],
    ["region", "REGION_A "],
    ["bucketOrContainer", "\t"],
  ] as const)(
    "rejects an invalid Provider %s identity",
    (field, value) => {
      expectCode(
        () =>
          assertObjectStorageProviderIdentity({
            actual: { ...provider, [field]: value },
            expected: provider,
          }),
        "OBJECT_STORAGE_PROTOCOL_ERROR",
      );
    },
  );

  it("rejects an inexact persisted version identity", () => {
    expectCode(
      () =>
        assertObjectStorageVersionIdentity({
          version: {
            ...provider,
            objectKey: "objects/wrong",
            providerVersionId: "version-1",
            providerGeneration: 1n,
          },
          expectedProvider: provider,
          expectedObjectKey: "objects/expected",
        }),
      "OBJECT_STORAGE_VERSION_MISMATCH",
    );
  });

  it.each([
    ["empty Provider version", { providerVersionId: "" }],
    ["untrimmed Provider version", { providerVersionId: " version-1" }],
    ["negative Provider generation", { providerGeneration: -1n }],
  ] as const)("rejects an invalid %s", (_label, override) => {
    expectCode(
      () =>
        assertObjectStorageVersionIdentity({
          version: {
            ...provider,
            objectKey: "objects/expected",
            providerVersionId: "version-1",
            providerGeneration: 1n,
            ...override,
          },
          expectedProvider: provider,
          expectedObjectKey: "objects/expected",
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it("independently verifies raw bytes without Adapter-reported metadata", () => {
    expect(
      assertObjectBytesIntegrity({
        bytes,
        expectedSizeBytes: BigInt(bytes.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }),
    ).toEqual({
      bytes,
      sizeBytes: BigInt(bytes.byteLength),
      checksumSha256,
    });
  });

  it("classifies Provider metadata inconsistency as a protocol error", () => {
    for (const content of [
      {
        bytes,
        sizeBytes: BigInt(bytes.byteLength + 1),
        checksumSha256,
      },
      {
        bytes,
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256: "f".repeat(64),
      },
    ]) {
      expectCode(
        () =>
          assertObjectStorageContentIntegrity({
            content,
            expectedSizeBytes: BigInt(bytes.byteLength),
            expectedChecksumSha256: checksumSha256,
            maxBytes: 1024n,
          }),
        "OBJECT_STORAGE_PROTOCOL_ERROR",
      );
    }
  });

  it.each([
    ["missing size", { bytes, checksumSha256 }],
    [
      "missing checksum",
      { bytes, sizeBytes: BigInt(bytes.byteLength) },
    ],
    [
      "both missing",
      { bytes, sizeBytes: undefined, checksumSha256: undefined },
    ],
    [
      "null fields",
      { bytes, sizeBytes: null, checksumSha256: null },
    ],
    [
      "wrong field types",
      {
        bytes,
        sizeBytes: bytes.byteLength,
        checksumSha256: 42n,
      },
    ],
    [
      "negative size",
      {
        bytes,
        sizeBytes: -1n,
        checksumSha256,
      },
    ],
    [
      "invalid checksum",
      {
        bytes,
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256: "not-a-sha256",
      },
    ],
    [
      "non-buffer bytes",
      {
        bytes: bytes.toString("utf8"),
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
      },
    ],
  ])("rejects malformed Provider metadata: %s", (_label, content) => {
    expectCode(
      () =>
        assertObjectStorageContentIntegrity({
          content: content as {
            bytes: unknown;
            sizeBytes: unknown;
            checksumSha256: unknown;
          },
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it("validates discovery metadata independently", () => {
    expect(() =>
      assertObjectStorageMetadataMatches({
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        expectedSizeBytes: BigInt(bytes.byteLength),
        expectedChecksumSha256: checksumSha256,
      }),
    ).not.toThrow();
    expectCode(
      () =>
        assertObjectStorageMetadataMatches({
          sizeBytes: BigInt(bytes.byteLength + 1),
          checksumSha256,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
        }),
      "OBJECT_STORAGE_SIZE_MISMATCH",
    );
    expectCode(
      () =>
        assertObjectStorageMetadataMatches({
          sizeBytes: undefined,
          checksumSha256,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it.each([
    ["null discovery", null],
    ["missing status", {}],
    ["unknown status", { status: "UNKNOWN", requestId: null }],
    [
      "null version",
      {
        status: "FOUND",
        version: null,
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        etag: null,
        requestId: null,
      },
    ],
    [
      "undefined generation",
      {
        status: "FOUND",
        version: {
          ...provider,
          objectKey: "objects/expected",
          providerVersionId: "version-1",
          providerGeneration: undefined,
        },
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        etag: null,
        requestId: null,
      },
    ],
    [
      "string generation",
      {
        status: "FOUND",
        version: {
          ...provider,
          objectKey: "objects/expected",
          providerVersionId: "version-1",
          providerGeneration: "1",
        },
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        etag: null,
        requestId: null,
      },
    ],
    [
      "out-of-range generation",
      {
        status: "FOUND",
        version: {
          ...provider,
          objectKey: "objects/expected",
          providerVersionId: "version-1",
          providerGeneration: 9_223_372_036_854_775_808n,
        },
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        etag: null,
        requestId: null,
      },
    ],
  ])("rejects malformed discovery result: %s", (_label, result) => {
    expectCode(
      () =>
        assertObjectStorageDiscoveryResult({
          result,
          expectedProvider: provider,
          expectedObjectKey: "objects/expected",
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it.each([
    ["null exact read", null],
    ["undefined exact read", undefined],
    [
      "exact read wrong metadata type",
      {
        bytes,
        sizeBytes: String(bytes.byteLength),
        checksumSha256,
        requestId: null,
      },
    ],
  ])("rejects malformed exact-read result: %s", (_label, result) => {
    expectCode(
      () =>
        assertObjectStorageExactReadResult({
          result,
          expectedVersion,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it.each([
    {
      label: "version id",
      served: { ...servedVersion, providerVersionId: "version-B" },
    },
    {
      label: "generation",
      served: { ...servedVersion, providerGeneration: 2n },
    },
    {
      label: "null versus bigint generation",
      served: { ...servedVersion, providerGeneration: null },
    },
    {
      label: "object key",
      served: { ...servedVersion, objectKey: "objects/other" },
    },
    {
      label: "provider kind",
      served: { ...servedVersion, providerKind: "OTHER_PROVIDER" },
    },
    {
      label: "account",
      served: { ...servedVersion, accountScopeRef: "ACCOUNT_B" },
    },
    {
      label: "region",
      served: { ...servedVersion, region: "REGION_B" },
    },
    {
      label: "bucket",
      served: { ...servedVersion, bucketOrContainer: "bucket-b" },
    },
  ])(
    "rejects same-content served version mismatch: $label",
    ({ served }) => {
      expectCode(
        () =>
          assertObjectStorageExactReadResult({
            result: {
              bytes,
              sizeBytes: BigInt(bytes.byteLength),
              checksumSha256,
              servedVersion: served,
              requestId: "read-1",
            },
            expectedVersion,
            expectedSizeBytes: BigInt(bytes.byteLength),
            expectedChecksumSha256: checksumSha256,
            maxBytes: 1024n,
          }),
        "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      );
    },
  );

  it("accepts a matching served version and returns it", () => {
    expect(
      assertObjectStorageExactReadResult({
        result: {
          bytes,
          sizeBytes: BigInt(bytes.byteLength),
          checksumSha256,
          servedVersion,
          requestId: "read-1",
        },
        expectedVersion,
        expectedSizeBytes: BigInt(bytes.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }).servedVersion,
    ).toEqual(servedVersion);
  });

  it("keeps null and bigint generations distinct in both directions", () => {
    const nullVersion = {
      ...expectedVersion,
      providerGeneration: null,
    };
    expectCode(
      () =>
        assertObjectStorageExactReadResult({
          result: {
            bytes,
            sizeBytes: BigInt(bytes.byteLength),
            checksumSha256,
            servedVersion: {
              ...nullVersion,
              providerGeneration: 0n,
            },
            requestId: "read-1",
          },
          expectedVersion: nullVersion,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
    );
    expect(
      assertObjectStorageExactReadResult({
        result: {
          bytes,
          sizeBytes: BigInt(bytes.byteLength),
          checksumSha256,
          servedVersion: nullVersion,
          requestId: "read-1",
        },
        expectedVersion: nullVersion,
        expectedSizeBytes: BigInt(bytes.byteLength),
        expectedChecksumSha256: checksumSha256,
        maxBytes: 1024n,
      }).servedVersion.providerGeneration,
    ).toBeNull();
  });

  it.each([
    ["missing served version", undefined],
    ["null served version", null],
    [
      "invalid served provider",
      { ...servedVersion, region: 42 },
    ],
    [
      "invalid served generation",
      { ...servedVersion, providerGeneration: "1" },
    ],
  ])("rejects malformed served version: %s", (_label, value) => {
    expectCode(
      () =>
        assertObjectStorageExactReadResult({
          result: {
            bytes,
            sizeBytes: BigInt(bytes.byteLength),
            checksumSha256,
            ...(value === undefined ? {} : { servedVersion: value }),
            requestId: "read-1",
          },
          expectedVersion,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it.each([
    {
      label: "different digest",
      returned: Buffer.from(
        bytes.map((value, index) =>
          index === 0 ? value ^ 1 : value,
        ),
      ),
    },
    {
      label: "different length",
      returned: bytes.subarray(0, bytes.byteLength - 1),
    },
  ])(
    "prioritizes served-version mismatch over $label",
    ({ returned }) => {
      expectCode(
        () =>
          assertObjectStorageExactReadResult({
            result: {
              bytes: returned,
              sizeBytes: BigInt(returned.byteLength),
              checksumSha256: createHash("sha256")
                .update(returned)
                .digest("hex"),
              servedVersion: {
                ...servedVersion,
                providerVersionId: "version-B",
              },
              requestId: "read-1",
            },
            expectedVersion,
            expectedSizeBytes: BigInt(bytes.byteLength),
            expectedChecksumSha256: checksumSha256,
            maxBytes: 1024n,
          }),
        "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
      );
    },
  );

  it("reports byte integrity failure when the served version is A", () => {
    const corrupt = Buffer.from(bytes);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    expectCode(
      () =>
        assertObjectStorageExactReadResult({
          result: {
            bytes: corrupt,
            sizeBytes: BigInt(corrupt.byteLength),
            checksumSha256: createHash("sha256")
              .update(corrupt)
              .digest("hex"),
            servedVersion,
            requestId: "read-1",
          },
          expectedVersion,
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: 1024n,
        }),
      "OBJECT_STORAGE_CHECKSUM_MISMATCH",
    );
  });

  it.each([
    ["null write", null],
    ["missing version write", { sizeBytes: BigInt(bytes.byteLength), checksumSha256 }],
    [
      "null Provider identity",
      {
        version: null,
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256,
        etag: null,
        requestId: null,
      },
    ],
  ])("rejects malformed immutable-write result: %s", (_label, result) => {
    expectCode(
      () =>
        assertObjectStorageWriteResult({
          result,
          expectedProvider: provider,
          expectedObjectKey: "objects/expected",
          expectedSizeBytes: BigInt(bytes.byteLength),
          expectedChecksumSha256: checksumSha256,
        }),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });

  it.each([null, undefined, {}, "provider"])(
    "rejects malformed actual Provider identity %s",
    (actual) => {
      expectCode(
        () =>
          assertObjectStorageProviderIdentity({
            actual,
            expected: provider,
          }),
        "OBJECT_STORAGE_PROTOCOL_ERROR",
      );
    },
  );

  it.each([
    null,
    undefined,
    {},
    { provider: null },
    { provider: { providerKind: 1 } },
  ])("rejects malformed Adapter identity %s", (adapter) => {
    expectCode(
      () => assertObjectStorageAdapterIdentity(adapter),
      "OBJECT_STORAGE_PROTOCOL_ERROR",
    );
  });
});
