import {
  runTosReadonlyPreflight,
  type TosReadonlyPreflightConfig,
  type TosReadonlySandboxClients,
} from "./tos-readonly-preflight";

const online = process.argv.includes("--online");
const config: TosReadonlyPreflightConfig = {
  authorizationRef:
    process.env.TOS_READONLY_AUTHORIZATION_REF ?? "",
  authorizationTargetDigest:
    process.env.TOS_READONLY_AUTHORIZATION_TARGET_DIGEST ?? "",
  accountId: process.env.TOS_READONLY_ACCOUNT_ID ?? "",
  region: process.env.TOS_READONLY_REGION ?? "",
  bucket: process.env.TOS_READONLY_BUCKET ?? "",
  prefix: process.env.TOS_READONLY_PREFIX ?? "",
  mode: online ? "SANDBOX" : "OFFLINE",
};

function write(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

if (!online) {
  write({
    provider: "VOLCENGINE_TOS",
    status: "NOT_RUN",
    mode: "OFFLINE",
    reason: "OFFLINE_TESTS_USE_INJECTED_CLIENT",
    networkCalls: 0,
    realSandbox: "NOT_RUN",
    productionAdmission: "OBJECT_STORAGE_REQUIRED",
  });
} else {
  const clients =
    (
      globalThis as {
        __TOS_READONLY_PREFLIGHT_CLIENTS__?: TosReadonlySandboxClients;
      }
    ).__TOS_READONLY_PREFLIGHT_CLIENTS__;
  if (!clients) {
    write({
      provider: "VOLCENGINE_TOS",
      status: "NOT_RUN",
      mode: "SANDBOX",
      reason: "READONLY_CLIENTS_NOT_INJECTED",
      networkCalls: 0,
      realSandbox: "NOT_RUN",
      productionAdmission: "OBJECT_STORAGE_REQUIRED",
    });
    process.exitCode = 2;
  } else {
    const result = await runTosReadonlyPreflight({
      config,
      clients,
    });
    write(result);
    process.exitCode =
      result.status === "PASS"
        ? 0
        : result.status === "FAIL"
          ? 1
          : 2;
  }
}
