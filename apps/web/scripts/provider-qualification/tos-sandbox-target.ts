import { createHash } from "node:crypto";

export type TosSandboxClientRole =
  | "qualification"
  | "web"
  | "worker";

export interface TosSandboxClientTarget {
  providerKind: "VOLCENGINE_TOS";
  role: TosSandboxClientRole;
  environment: "SANDBOX" | "OFFLINE_REPLICA";
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}

export function computeTosSandboxTargetDigest(input: {
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        providerKind: "VOLCENGINE_TOS",
        accountId: input.accountId,
        region: input.region,
        bucket: input.bucket,
        prefix: input.prefix,
      }),
      "utf8",
    )
    .digest("hex")
    .slice(0, 16);
}
