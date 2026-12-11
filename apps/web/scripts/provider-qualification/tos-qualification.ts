import { createHash } from "node:crypto";

import {
  mapTosGetObjectResponse,
  type TosGetObjectQualificationResponse,
} from "./tos-response-contract";
import type { ObjectStorageVersionIdentity } from "@elevator/file-storage";

const mode = process.argv.includes("--online")
  ? "online"
  : "offline";

if (mode === "online") {
  process.stdout.write(
    JSON.stringify({
      provider: "VOLCENGINE_TOS",
      status: "NOT_VERIFIED",
      reason: "AUTHORIZED_ISOLATED_SANDBOX_NOT_PROVIDED",
      networkCalls: 0,
    }) + "\n",
  );
  process.exitCode = 2;
} else {
  const provider = {
    providerKind: "VOLCENGINE_TOS",
    accountScopeRef: "trn:example:offline-account",
    region: "cn-beijing",
    bucketOrContainer: "offline-qualification-bucket",
  };
  const expectedVersion: ObjectStorageVersionIdentity = {
    ...provider,
    objectKey: "objects/offline-qualification.pdf",
    providerVersionId: "OFFLINE_VERSION_A",
    providerGeneration: null,
  };
  const response: TosGetObjectQualificationResponse = {
    statusCode: 200,
    headers: {
      "x-tos-version-id": expectedVersion.providerVersionId,
      "x-tos-request-id": "offline-request-id",
    },
    body: Buffer.from(
      "%PDF-1.7\nDEMO_MOCK TOS offline qualification\n%%EOF",
    ),
    provider,
    objectKey: expectedVersion.objectKey,
  };
  const mapped = mapTosGetObjectResponse({
    response,
    expectedVersion,
    expectedSizeBytes: BigInt(response.body.byteLength),
    expectedChecksumSha256: createHash("sha256")
      .update(response.body)
      .digest("hex"),
    maxBytes: 1024n * 1024n,
  });
  process.stdout.write(
    JSON.stringify({
      provider: "VOLCENGINE_TOS",
      status: "OFFLINE_PASS",
      servedVersionId: mapped.servedVersion.providerVersionId,
      sizeBytes: mapped.sizeBytes.toString(),
      checksumSha256: mapped.checksumSha256,
      networkCalls: 0,
    }) + "\n",
  );
}
