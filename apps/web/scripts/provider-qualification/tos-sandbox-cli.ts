import {
  runTosSandboxAcceptance,
  type TosSandboxClients,
  type TosSandboxConfig,
} from "./tos-sandbox-acceptance";

const online = process.argv.includes("--online");
const config: TosSandboxConfig = {
  authorizationRef:
    process.env.TOS_SANDBOX_AUTHORIZATION_REF ?? "",
  authorizationTargetDigest:
    process.env.TOS_SANDBOX_AUTHORIZATION_TARGET_DIGEST ?? "",
  accountId: process.env.TOS_SANDBOX_ACCOUNT_ID ?? "",
  region: process.env.TOS_SANDBOX_REGION ?? "",
  bucket: process.env.TOS_SANDBOX_BUCKET ?? "",
  prefix: process.env.TOS_SANDBOX_PREFIX ?? "",
  mode: online ? "SANDBOX" : "OFFLINE",
  destructiveProbeAuthorized:
    process.env
      .TOS_SANDBOX_DESTRUCTIVE_PROBE_AUTHORIZED === "true",
};

if (!online) {
  process.stdout.write(
    JSON.stringify({
      provider: "VOLCENGINE_TOS",
      status: "NOT_RUN",
      mode: "OFFLINE",
      reason: "OFFLINE_TESTS_USE_INJECTED_CLIENT",
      networkCalls: 0,
    }) + "\n",
  );
} else {
  const clients =
    (globalThis as {
      __TOS_SANDBOX_CLIENTS__?: TosSandboxClients;
    }).__TOS_SANDBOX_CLIENTS__;
  if (!clients) {
    process.stdout.write(
      JSON.stringify({
        provider: "VOLCENGINE_TOS",
        status: "NOT_RUN",
        mode: "SANDBOX",
        reason: "AUTHORIZED_SDK_CLIENTS_NOT_INJECTED",
        networkCalls: 0,
      }) + "\n",
    );
    process.exitCode = 2;
  } else {
    const result = await runTosSandboxAcceptance({
      config,
      clients,
      pdf: Buffer.from(
        "%PDF-1.7\nDEMO_MOCK TOS sandbox acceptance\n%%EOF",
      ),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode =
      result.status === "PASS"
        ? 0
        : result.status === "UNKNOWN"
          ? 2
          : 1;
  }
}
