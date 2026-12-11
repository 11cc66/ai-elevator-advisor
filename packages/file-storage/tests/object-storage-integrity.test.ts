import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  assertObjectBytesIntegrity,
  assertObjectStorageContentIntegrity,
  assertObjectStorageMetadataMatches,
  assertObjectStorageProviderIdentity,
  assertObjectStorageVersionIdentity,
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
        "OBJECT_STORAGE_PROVIDER_CONFIGURATION_UNAVAILABLE",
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
      "OBJECT_STORAGE_VERSION_MISMATCH",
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
});
