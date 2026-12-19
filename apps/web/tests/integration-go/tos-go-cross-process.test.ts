import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import {
  computeTosGoSandboxBinarySha256,
  createTosGoReadonlySandboxClients,
  createTosGoSandboxClients,
  TosGoSandboxClient,
  TosGoProtocolError,
  type TosGoSandboxClientsHandle,
  type TosGoSandboxProcessOptions,
} from "../support/tos-go-sandbox-client";
import {
  computeTosSandboxTargetDigest,
  runTosSandboxAcceptance,
  type TosSandboxClientTarget,
} from "../../scripts/provider-qualification/tos-sandbox-acceptance";
import {
  runTosReadonlyPreflight,
  type TosReadonlyPreflightConfig,
} from "../../scripts/provider-qualification/tos-readonly-preflight";
import {
  classifyTosConditionalWriteResponse,
  mapTosGetObjectResponse,
} from "../../scripts/provider-qualification/tos-response-contract";
import { TosGoMockServer } from "../helpers/tos-go-mock-server";

const execFileAsync = promisify(execFile);
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(testDirectory, "../../../..");
const toolDirectory = path.join(
  repositoryRoot,
  "tools/tos-go-qualification",
);
const maxBytes = 20 * 1024 * 1024;
const fakeCredentials = {
  qualification: {
    accessKeyId: "FAKE_QUALIFICATION_ACCESS_KEY",
    accessKeySecret: "FAKE_QUALIFICATION_SECRET",
  },
  web: {
    accessKeyId: "FAKE_WEB_ACCESS_KEY",
    accessKeySecret: "FAKE_WEB_SECRET",
  },
  worker: {
    accessKeyId: "FAKE_WORKER_ACCESS_KEY",
    accessKeySecret: "FAKE_WORKER_SECRET",
  },
} as const;
const accountId = "offline-go-account";
const region = "cn-beijing";
const bucket = "offline-go-private-bucket";
const prefix = "tos-sandbox-r1/go-cross-process/";
const authorizationRef = "offline-go-authorization";
const offlinePdf = Buffer.from(
  "%PDF-1.7\nDEMO_MOCK TOS Go cross-process\n%%EOF",
);

let buildRoot = "";
let binaryPath = "";
let binarySha256 = "";

type Session = {
  mock: TosGoMockServer;
  handle: TosGoSandboxClientsHandle;
  options: TosGoSandboxProcessOptions;
  target: TosSandboxClientTarget;
};

type RawProtocolResponse = {
  ok?: boolean;
  requestId?: string;
  result?: unknown;
  error?: {
    code?: string;
    message?: string;
  };
};

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixedTarget(
  environment: TosGoSandboxProcessOptions["environment"],
  role: TosSandboxClientTarget["role"],
): TosSandboxClientTarget {
  return {
    providerKind: "VOLCENGINE_TOS",
    role,
    environment,
    accountId,
    region,
    bucket,
    prefix,
  };
}

function processOptions(
  endpoint: string,
  changes: Partial<TosGoSandboxProcessOptions> = {},
): TosGoSandboxProcessOptions {
  return {
    binaryPath,
    binarySha256,
    endpoint,
    environment: "OFFLINE_REPLICA",
    accountId,
    region,
    bucket,
    prefix,
    authorizationRefDigest: digest(
      Buffer.from(authorizationRef, "utf8"),
    ).slice(0, 16),
    targetDigest: computeTosSandboxTargetDigest({
      accountId,
      region,
      bucket,
      prefix,
    }),
    credentials: fakeCredentials,
    requestTimeoutMs: 5_000,
    ...changes,
  };
}

async function createSession(
  changes: Partial<TosGoSandboxProcessOptions> = {},
): Promise<Session> {
  const mock = new TosGoMockServer();
  const endpoint = await mock.start();
  try {
    const options = processOptions(endpoint, changes);
    const handle = await createTosGoSandboxClients(options);
    return {
      mock,
      handle,
      options,
      target: fixedTarget(options.environment, "qualification"),
    };
  } catch (error) {
    await mock.close();
    throw error;
  }
}

async function closeSession(session: Session): Promise<void> {
  await session.handle.process.close();
  await session.mock.close();
}

function readonlyConfig(): TosReadonlyPreflightConfig {
  return {
    authorizationRef,
    authorizationTargetDigest: computeTosSandboxTargetDigest({
      accountId,
      region,
      bucket,
      prefix,
    }),
    accountId,
    region,
    bucket,
    prefix,
    mode: "OFFLINE",
  };
}

async function runGoReadonlyPreflight(policy: string | null) {
  const mock = new TosGoMockServer();
  mock.setBucketPolicy(policy);
  const endpoint = await mock.start();
  const handle = await createTosGoReadonlySandboxClients(
    processOptions(endpoint),
  );
  try {
    const result = await runTosReadonlyPreflight({
      config: readonlyConfig(),
      clients: handle.clients,
    });
    return {
      result,
      requests: [...mock.requests],
    };
  } finally {
    await handle.process.close();
    await mock.close();
  }
}

function versionIdFrom(
  headers: Record<string, string | undefined>,
): string {
  const entry = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "x-tos-version-id",
  );
  if (!entry?.[1]) {
    throw new Error("Synthetic response omitted x-tos-version-id");
  }
  return entry[1];
}

function protocolErrorCode(error: unknown): string | null {
  if (error instanceof TosGoProtocolError) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return null;
}

function rawGoEnvironment(endpoint: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  for (const role of [
    "qualification",
    "web",
    "worker",
  ] as const) {
    const upper = role.toUpperCase();
    environment[`TOS_${upper}_ACCESS_KEY_ID`] =
      fakeCredentials[role].accessKeyId;
    environment[`TOS_${upper}_ACCESS_KEY_SECRET`] =
      fakeCredentials[role].accessKeySecret;
    environment[`TOS_${upper}_ACCOUNT_ID`] = accountId;
    environment[`TOS_${upper}_REGION`] = region;
    environment[`TOS_${upper}_BUCKET`] = bucket;
    environment[`TOS_${upper}_PREFIX`] = prefix;
    environment[`TOS_${upper}_ENDPOINT`] = endpoint;
  }
  return environment;
}

async function rawGoRequest(input: {
  environment: "OFFLINE_REPLICA" | "SANDBOX";
  endpoint: string;
  role?: TosSandboxClientTarget["role"];
  operation?: string;
  payload?: Record<string, unknown>;
}): Promise<RawProtocolResponse> {
  const role = input.role ?? "qualification";
  const child: ChildProcessWithoutNullStreams = spawn(
    binaryPath,
    [],
    {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: rawGoEnvironment(input.endpoint),
    },
  );
  const requestId = randomUUID();
  const response = await new Promise<RawProtocolResponse>(
    (resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        reject(new Error("Raw Go protocol request timed out"));
      }, 5_000);
      timer.unref();
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        const newline = stdout.indexOf("\n");
        if (newline < 0) {
          return;
        }
        clearTimeout(timer);
        resolve(
          JSON.parse(
            stdout.slice(0, newline),
          ) as RawProtocolResponse,
        );
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        if (!stdout.includes("\n")) {
          clearTimeout(timer);
          reject(
            new Error(
              `Raw Go process exited code=${code} signal=${signal} stderr=${stderr}`,
            ),
          );
        }
      });
      child.stdin.write(
        `${JSON.stringify({
          protocolVersion: 1,
          requestId,
          operation: input.operation ?? "getTarget",
          role,
          target: {
            providerKind: "VOLCENGINE_TOS",
            role,
            environment: input.environment,
            accountId,
            region,
            bucket,
            prefix,
          },
          endpoint: input.endpoint,
          input: input.payload ?? {},
          timeoutMs: 2_000,
        })}\n`,
      );
    },
  );
  child.kill();
  return response;
}

async function rawGoBatch(input: {
  endpoint: string;
  count: number;
  operation: string;
  payload: Record<string, unknown>;
}): Promise<RawProtocolResponse[]> {
  const child = spawn(binaryPath, [], {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: rawGoEnvironment(input.endpoint),
  });
  const responses = await new Promise<RawProtocolResponse[]>(
    (resolve, reject) => {
      const collected: RawProtocolResponse[] = [];
      let stdout = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Raw Go batch timed out"));
        }
      }, 10_000);
      timer.unref();
      const complete = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(collected);
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        for (;;) {
          const newline = stdout.indexOf("\n");
          if (newline < 0) {
            return;
          }
          const line = stdout.slice(0, newline);
          stdout = stdout.slice(newline + 1);
          collected.push(
            JSON.parse(line) as RawProtocolResponse,
          );
          if (collected.length === input.count) {
            complete();
            return;
          }
        }
      });
      child.once("error", (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      });
      child.once("exit", (code, signal) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(
            new Error(
              `Raw Go batch exited code=${code} signal=${signal}`,
            ),
          );
        }
      });
      const lines = Array.from(
        { length: input.count },
        () =>
          JSON.stringify({
            protocolVersion: 1,
            requestId: randomUUID(),
            operation: input.operation,
            role: "qualification",
            target: {
              providerKind: "VOLCENGINE_TOS",
              role: "qualification",
              environment: "OFFLINE_REPLICA",
              accountId,
              region,
              bucket,
              prefix,
            },
            endpoint: input.endpoint,
            input: input.payload,
            timeoutMs: 5_000,
          }),
      );
      child.stdin.write(`${lines.join("\n")}\n`);
    },
  );
  child.kill();
  return responses;
}

async function expectProtocolCode(
  operation: Promise<unknown>,
  expected: string | RegExp,
): Promise<void> {
  try {
    await operation;
    throw new Error("Expected qualification operation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    const code = protocolErrorCode(error);
    if (typeof expected === "string") {
      expect(code).toBe(expected);
      return;
    }
    expect(String(code)).toMatch(expected);
  }
}

async function protocolFault(
  session: Session,
  mode: string,
): Promise<unknown> {
  return session.handle.process.request({
    operation: "_testProtocolFault",
    role: "qualification",
    target: session.target,
    endpoint: session.options.endpoint,
    payload: { mode },
  });
}

beforeAll(async () => {
  buildRoot = await mkdtemp(
    path.join(tmpdir(), "tos-go-cross-process-"),
  );
  binaryPath = path.join(
    buildRoot,
    process.platform === "win32"
      ? "tos-go-qualification.exe"
      : "tos-go-qualification",
  );
  const goExecutable =
    process.env.TOS_GO_EXECUTABLE?.trim() || "go";
  await execFileAsync(
    goExecutable,
    [
      "build",
      "-trimpath",
      "-buildvcs=false",
      "-o",
      binaryPath,
      ".",
    ],
    {
      cwd: toolDirectory,
      env: process.env,
      timeout: 120_000,
      windowsHide: true,
    },
  );
  binarySha256 = computeTosGoSandboxBinarySha256(
    await readFile(binaryPath),
  );
  process.env.HTTP_PROXY = "http://127.0.0.1:9";
  process.env.HTTPS_PROXY = "http://127.0.0.1:9";
  process.env.ALL_PROXY = "http://127.0.0.1:9";
}, 120_000);

afterAll(async () => {
  if (buildRoot) {
    await rm(buildRoot, { recursive: true, force: true });
  }
});

describe("TOS Go SDK controlled cross-process qualification", () => {
  it(
    "runs the existing acceptance contract through the real Go SDK",
    async () => {
      const session = await createSession();
      try {
        const evidence = await runTosSandboxAcceptance({
          config: {
            authorizationRef,
            authorizationTargetDigest: computeTosSandboxTargetDigest({
              accountId,
              region,
              bucket,
              prefix,
            }),
            accountId,
            region,
            bucket,
            prefix,
            mode: "OFFLINE",
            destructiveProbeAuthorized: true,
          },
          clients: session.handle.clients,
          pdf: offlinePdf,
        });

        expect(
          evidence.preflight.status,
          JSON.stringify(evidence),
        ).toBe("PASS");
        expect(evidence.targetBindings.status).toBe("PASS");
        expect(evidence.concurrentConditionalCreate).toMatchObject({
          status: "PASS",
          successCount: 1,
          objectVersionCount: 1,
          deleteMarkerCount: 0,
          acknowledgedMatchesInventory: true,
        });
        expect(
          evidence.concurrentConditionalCreate.conflictStatuses,
        ).toEqual([412]);
        expect(evidence.sameContentTwoVersions).toMatchObject({
          status: "PASS",
          writeAcknowledged: [true, true],
          servedHeaderMatches: [true, true],
        });
        expect(evidence.responseLossRecovery).toMatchObject({
          status: "UNKNOWN",
          fieldMatch: true,
          ownershipStatus: "NOT_VERIFIED",
          objectVersionCount: 1,
          deleteMarkerCount: 0,
          inventoryComplete: true,
          associationEvidence: { matched: true },
        });
        expect(evidence.permissions).toMatchObject({
          status: "PASS",
          web: "PASS",
          worker: "PASS",
          ownedProbeObject: {
            confirmed: true,
            probesExecuted: true,
          },
        });
        expect(evidence.status).toBe("UNKNOWN");

        expect(session.mock.overlapObserved).toBe(true);
        expect(
          session.mock.requests.filter(
            (request) => request.method === "DELETE",
          ),
        ).toHaveLength(0);
        expect(
          session.mock.requests.every(
            (request) =>
              request.remoteAddress === "127.0.0.1" ||
              request.remoteAddress === undefined,
          ),
        ).toBe(true);
        expect(
          new Set(session.mock.requests.map((request) => request.role)),
        ).toEqual(
          new Set(["qualification", "web", "worker"]),
        );
        process.stdout.write(
          `${JSON.stringify({
            event: "TOS_GO_LOOPBACK_EVIDENCE",
            mode: evidence.mode,
            status: evidence.status,
            environmentProxyInjected: true,
            concurrent: {
              overlapObserved: session.mock.overlapObserved,
              successCount:
                evidence.concurrentConditionalCreate.successCount,
              conflictStatuses:
                evidence.concurrentConditionalCreate.conflictStatuses,
              objectVersionCount:
                evidence.concurrentConditionalCreate.objectVersionCount,
              deleteMarkerCount:
                evidence.concurrentConditionalCreate.deleteMarkerCount,
              acknowledgedMatchesInventory:
                evidence.concurrentConditionalCreate
                  .acknowledgedMatchesInventory,
            },
            responseLoss: {
              status: evidence.responseLossRecovery.status,
              reason: evidence.responseLossRecovery.reason,
              ownershipStatus:
                evidence.responseLossRecovery.ownershipStatus,
              fieldMatch: evidence.responseLossRecovery.fieldMatch,
              associationMatched:
                evidence.responseLossRecovery.associationEvidence
                  .matched,
            },
            sameContentTwoVersions: {
              status: evidence.sameContentTwoVersions.status,
              versionIdDigests:
                evidence.sameContentTwoVersions.versionIdDigests,
              servedHeaderMatches:
                evidence.sameContentTwoVersions.servedHeaderMatches,
            },
            requests: session.mock.requests,
            deleteCalls: session.mock.requests.filter(
              (request) => request.method === "DELETE",
            ).length,
          })}\n`,
        );
      } finally {
        await closeSession(session);
      }
    },
    120_000,
  );

  it(
    "binds same-content GETs to served versions and rejects an unknown VersionId",
    async () => {
      const session = await createSession();
      try {
        const objectKey = `${prefix}versions/same-content.pdf`;
        const first = session.mock.seedVersion({
          key: objectKey,
          body: offlinePdf,
        });
        const second = session.mock.seedVersion({
          key: objectKey,
          body: offlinePdf,
        });
        const provider = {
          providerKind: "VOLCENGINE_TOS",
          accountScopeRef: accountId,
          region,
          bucketOrContainer: bucket,
        };
        const checksumSha256 = digest(offlinePdf);
        const firstRead =
          await session.handle.clients.qualification.getObjectV2({
            objectKey,
            versionId: first.versionId,
          });
        const secondRead =
          await session.handle.clients.qualification.getObjectV2({
            objectKey,
            versionId: second.versionId,
          });
        const mappedFirst = mapTosGetObjectResponse({
          response: {
            ...firstRead,
            provider,
            objectKey,
          },
          expectedVersion: {
            ...provider,
            objectKey,
            providerVersionId: first.versionId,
            providerGeneration: null,
          },
          expectedSizeBytes: BigInt(offlinePdf.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: BigInt(maxBytes),
        });
        const mappedSecond = mapTosGetObjectResponse({
          response: {
            ...secondRead,
            provider,
            objectKey,
          },
          expectedVersion: {
            ...provider,
            objectKey,
            providerVersionId: second.versionId,
            providerGeneration: null,
          },
          expectedSizeBytes: BigInt(offlinePdf.byteLength),
          expectedChecksumSha256: checksumSha256,
          maxBytes: BigInt(maxBytes),
        });

        expect(first.versionId).not.toBe(second.versionId);
        expect(mappedFirst.servedVersion.providerVersionId).toBe(
          first.versionId,
        );
        expect(mappedSecond.servedVersion.providerVersionId).toBe(
          second.versionId,
        );
        expect(mappedFirst.checksumSha256).toBe(checksumSha256);
        expect(mappedSecond.checksumSha256).toBe(checksumSha256);
        expect(mappedFirst.requestId).not.toBe(
          mappedSecond.requestId,
        );

        const missing =
          await session.handle.clients.qualification.getObjectV2({
            objectKey,
            versionId: "GO-MOCK-VERSION-MISSING",
          });
        expect(missing.statusCode).toBe(404);
        await expectProtocolCode(
          (async () =>
            mapTosGetObjectResponse({
              response: {
                ...firstRead,
                provider,
                objectKey,
              },
              expectedVersion: {
                ...provider,
                objectKey,
                providerVersionId: second.versionId,
                providerGeneration: null,
              },
              expectedSizeBytes: BigInt(offlinePdf.byteLength),
              expectedChecksumSha256: checksumSha256,
              maxBytes: BigInt(maxBytes),
            }))(),
          "OBJECT_STORAGE_SERVED_VERSION_MISMATCH",
        );
      } finally {
        await closeSession(session);
      }
    },
    60_000,
  );

  it(
    "accepts only confirmed server-write response loss",
    async () => {
      const session = await createSession();
      try {
        const client =
          session.handle.clients.web as TosGoSandboxClient;
        const rejectedKey = `${prefix}response-loss-rejected/existing.pdf`;
        session.mock.seedVersion({
          key: rejectedKey,
          body: offlinePdf,
        });
        await expectProtocolCode(
          client.putObjectWithResponseLoss({
            objectKey: rejectedKey,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity: randomUUID(),
          }),
          "RESPONSE_LOSS_SERVER_REJECTED",
        );

        await expectProtocolCode(
          client.putObjectWithResponseLoss({
            objectKey: `${prefix}response-loss-ignore/not-lost.pdf`,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity: randomUUID(),
          }),
          "RESPONSE_LOSS_SUCCESS_RESPONSE",
        );

        await expectProtocolCode(
          client.putObjectWithResponseLoss({
            objectKey: `${prefix}response-loss-unconfirmed/unknown.pdf`,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity: randomUUID(),
          }),
          "RESPONSE_LOSS_COMMIT_UNKNOWN",
        );

        const confirmedKey =
          `${prefix}response-loss-confirmed/confirmed.pdf`;
        const operationIdentity = randomUUID();
        await expect(
          client.putObjectWithResponseLoss({
            objectKey: confirmedKey,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity,
          }),
        ).resolves.toEqual({ requestDispatched: true });
        const versions = session.mock.getVersions(confirmedKey);
        expect(versions).toHaveLength(1);
        expect(versions[0]).toMatchObject({
          key: confirmedKey,
          operationIdentity,
          responseDropExecuted: true,
        });
        const matchingRequests = session.mock.requests.filter(
          (request) =>
            request.operationIdentity === operationIdentity,
        );
        expect(matchingRequests).toHaveLength(1);
        expect(matchingRequests[0]).toMatchObject({
          method: "PUT",
          responseDropRequested: true,
        });
        process.stdout.write(
          `${JSON.stringify({
            event: "TOS_GO_RESPONSE_LOSS_EVIDENCE",
            operationIdentity,
            attemptIdentity:
              versions[0]!.attemptIdentity,
            objectKey: confirmedKey,
            requestArrived: matchingRequests.length === 1,
            versionCreated: versions.length === 1,
            writeVersionId: versions[0]!.versionId,
            writeRequestId: versions[0]!.writeRequestId,
            responseDropExecuted:
              versions[0]!.responseDropExecuted,
          })}\n`,
        );

        const staleKey =
          `${prefix}response-loss-stale/history.pdf`;
        const staleOperationIdentity = randomUUID();
        const historicalAttempt = randomUUID();
        const currentAttempt = randomUUID();
        await expect(
          client.putObjectWithResponseLoss({
            objectKey: staleKey,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity: staleOperationIdentity,
            attemptIdentity: historicalAttempt,
          }),
        ).resolves.toEqual({ requestDispatched: true });
        const historicalVersions =
          session.mock.getVersions(staleKey);
        expect(historicalVersions).toHaveLength(1);
        expect(historicalVersions[0]).toMatchObject({
          operationIdentity: staleOperationIdentity,
          attemptIdentity: historicalAttempt,
          responseDropExecuted: true,
        });

        await expectProtocolCode(
          client.putObjectWithResponseLoss({
            objectKey: staleKey,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
            operationIdentity: staleOperationIdentity,
            attemptIdentity: currentAttempt,
          }),
          "RESPONSE_LOSS_COMMIT_UNKNOWN",
        );
        expect(session.mock.getVersions(staleKey)).toEqual(
          historicalVersions,
        );
        expect(
          session.mock.requests.some(
            (request) =>
              request.attemptIdentity === currentAttempt &&
              request.responseDropRequested,
          ),
        ).toBe(true);

        const requestCountBeforePreSend =
          session.mock.requests.length;
        await expectProtocolCode(
          client.putObjectWithResponseLoss({
            objectKey: `${prefix}response-loss-pre-send/too-large.pdf`,
            body: Buffer.alloc(maxBytes + 1),
            headers: { "If-None-Match": "*" },
            operationIdentity: randomUUID(),
          }),
          "UPLOAD_TOO_LARGE",
        );
        expect(session.mock.requests).toHaveLength(
          requestCountBeforePreSend,
        );
      } finally {
        await closeSession(session);
      }
    },
    60_000,
  );

  it(
    "preserves pagination, extra versions, Delete Markers and incomplete inventory",
    async () => {
      const session = await createSession();
      try {
        const paginatedKey = `${prefix}pagination/list.pdf`;
        const first = session.mock.seedVersion({
          key: paginatedKey,
          body: offlinePdf,
        });
        const second = session.mock.seedVersion({
          key: paginatedKey,
          body: Buffer.concat([offlinePdf, Buffer.from("second")]),
        });
        const marker = session.mock.seedVersion({
          key: paginatedKey,
          body: Buffer.alloc(0),
          isDeleteMarker: true,
        });
        const complete =
          await session.handle.clients.qualification.listObjectVersions(
            { prefix: paginatedKey },
          );

        expect(complete.statusCode, JSON.stringify(complete)).toBe(
          200,
        );
        expect(complete.isComplete).toBe(true);
        expect(complete.versions).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              key: paginatedKey,
              versionId: first.versionId,
              isDeleteMarker: false,
            }),
            expect.objectContaining({
              key: paginatedKey,
              versionId: second.versionId,
              isDeleteMarker: false,
            }),
            expect.objectContaining({
              key: paginatedKey,
              versionId: marker.versionId,
              isDeleteMarker: true,
            }),
          ]),
        );

        const incompleteKey = `${prefix}incomplete/list.pdf`;
        session.mock.seedVersion({
          key: incompleteKey,
          body: offlinePdf,
        });
        session.mock.seedVersion({
          key: incompleteKey,
          body: Buffer.concat([offlinePdf, Buffer.from("extra")]),
        });
        const incomplete =
          await session.handle.clients.qualification.listObjectVersions(
            { prefix: incompleteKey },
          );
        expect(incomplete.statusCode).toBe(200);
        expect(incomplete.isComplete).toBe(false);
      } finally {
        await closeSession(session);
      }
    },
    60_000,
  );

  it(
    "rejects conflicting version and request ID response headers",
    async () => {
      const session = await createSession();
      try {
        const provider = {
          providerKind: "VOLCENGINE_TOS",
          accountScopeRef: accountId,
          region,
          bucketOrContainer: bucket,
        };
        const mapRead = (input: {
          objectKey: string;
          versionId: string;
        }) =>
          (async () => {
            const response =
              await session.handle.clients.qualification.getObjectV2(
                input,
              );
            return mapTosGetObjectResponse({
              response: {
                ...response,
                provider,
                objectKey: input.objectKey,
              },
              expectedVersion: {
                ...provider,
                objectKey: input.objectKey,
                providerVersionId: input.versionId,
                providerGeneration: null,
              },
              expectedSizeBytes: BigInt(offlinePdf.byteLength),
              expectedChecksumSha256: digest(offlinePdf),
              maxBytes: BigInt(maxBytes),
            });
          })();

        for (const mode of [
          "version-conflict-case",
          "version-conflict-multi",
          "request-conflict-case",
          "request-conflict-multi",
        ]) {
          const objectKey = `${prefix}headers/${mode}/read.pdf`;
          const version = session.mock.seedVersion({
            key: objectKey,
            body: offlinePdf,
          });
          await expectProtocolCode(
            mapRead({
              objectKey,
              versionId: version.versionId,
            }),
            "HEADER_CONFLICT",
          );
        }

        const errorKey =
          `${prefix}headers/error-request-conflict/read.pdf`;
        const errorVersion = session.mock.seedVersion({
          key: errorKey,
          body: offlinePdf,
        });
        await expectProtocolCode(
          session.handle.clients.qualification.getObjectV2({
            objectKey: errorKey,
            versionId: errorVersion.versionId,
          }),
          "HEADER_CONFLICT",
        );

        session.mock.induceHeadBucketVersionConflict();
        await expectProtocolCode(
          session.handle.process.request({
            operation: "headBucket",
            role: "qualification",
            target: fixedTarget(
              "OFFLINE_REPLICA",
              "qualification",
            ),
            endpoint: session.options.endpoint,
            payload: { bucket },
          }),
          "HEADER_CONFLICT",
        );
        expect(
          session.mock.headBucketVersionConflictServed,
        ).toBe(true);

        const putKey =
          `${prefix}headers/version-conflict-case/upload.pdf`;
        await expectProtocolCode(
          session.handle.clients.qualification.putObject({
            objectKey: putKey,
            body: offlinePdf,
            headers: { "If-None-Match": "*" },
          }),
          "HEADER_CONFLICT",
        );

        for (const mode of [
          "version-missing",
          "version-empty",
          "version-null",
        ]) {
          const objectKey = `${prefix}headers/${mode}/read.pdf`;
          const version = session.mock.seedVersion({
            key: objectKey,
            body: offlinePdf,
          });
          await expectProtocolCode(
            mapRead({
              objectKey,
              versionId: version.versionId,
            }),
            "OBJECT_STORAGE_PROTOCOL_ERROR",
          );
        }

        const legalKey = `${prefix}headers/legal/read.pdf`;
        const legalVersion = session.mock.seedVersion({
          key: legalKey,
          body: offlinePdf,
        });
        const legal = await mapRead({
          objectKey: legalKey,
          versionId: legalVersion.versionId,
        });
        expect(legal.servedVersion.providerVersionId).toBe(
          legalVersion.versionId,
        );
      } finally {
        await closeSession(session);
      }
    },
    60_000,
  );

  it(
    "enforces the 20 MiB transfer boundary and preserves exact bytes",
    async () => {
      const session = await createSession();
      try {
        const exactBody = Buffer.alloc(maxBytes, 0x61);
        exactBody.write("%PDF-1.7\nDEMO_MOCK 20 MiB\n", 0, "utf8");
        exactBody.write("%%EOF", maxBytes - 5, "utf8");
        const objectKey = `${prefix}limits/exact-20m.pdf`;
        const put =
          await session.handle.clients.qualification.putObject({
            objectKey,
            body: exactBody,
            headers: { "If-None-Match": "*" },
          });
        expect(
          classifyTosConditionalWriteResponse(put),
        ).toMatchObject({
          outcome: "ACKNOWLEDGED",
          writeAcknowledged: true,
          ownershipProven: false,
        });
        expect(versionIdFrom(put.headers)).toMatch(/^GO-MOCK-VERSION-/);
        const exactDownloadVersion = session.mock.seedVersion({
          key: `${prefix}limits/download-exact.pdf`,
          body: exactBody,
        });
        const get =
          await session.handle.clients.qualification.getObjectV2({
            objectKey: `${prefix}limits/download-exact.pdf`,
            versionId: exactDownloadVersion.versionId,
          });
        expect(get.body.equals(exactBody)).toBe(true);
        expect(get.body.byteLength).toBe(maxBytes);
        expect(digest(get.body)).toBe(digest(exactBody));
        process.stdout.write(
          `${JSON.stringify({
            event: "TOS_GO_20M_EVIDENCE",
            sizeBytes: get.body.byteLength,
            checksumSha256: digest(get.body),
            downloadVersionId:
              versionIdFrom(get.headers),
          })}\n`,
        );

        const putCount =
          session.mock.requests.filter(
            (request) => request.method === "PUT",
          ).length;
        await expectProtocolCode(
          session.handle.clients.qualification.putObject({
            objectKey: `${prefix}limits/local-over.pdf`,
            body: Buffer.alloc(maxBytes + 1),
            headers: { "If-None-Match": "*" },
          }),
          "UPLOAD_TOO_LARGE",
        );
        expect(
          session.mock.requests.filter(
            (request) => request.method === "PUT",
          ).length,
        ).toBe(putCount);

        const qualificationClient =
          session.handle.clients.qualification as TosGoSandboxClient;
        await expectProtocolCode(
          qualificationClient.putObjectWithTestFault({
            objectKey: `${prefix}limits/declared-over.pdf`,
            mode: "declared-over",
          }),
          "UPLOAD_TOO_LARGE",
        );
        await expectProtocolCode(
          qualificationClient.putObjectWithTestFault({
            objectKey: `${prefix}limits/unknown-over.pdf`,
            mode: "unknown-over",
          }),
          "UPLOAD_TOO_LARGE",
        );
        await expectProtocolCode(
          qualificationClient.putObjectWithTestFault({
            objectKey: `${prefix}limits/early-disconnect.pdf`,
            mode: "early-disconnect",
          }),
          /unexpected EOF|EARLY_DISCONNECT/i,
        );

        const client = session.handle.clients.qualification;
        for (const name of [
          "download-declared-over.pdf",
          "download-chunked-over.pdf",
          "download-early-disconnect.pdf",
        ]) {
          const version = session.mock.seedVersion({
            key: `${prefix}limits/${name}`,
            body: offlinePdf,
          });
          const expected =
            name === "download-early-disconnect.pdf"
              ? /unexpected EOF|EARLY_DISCONNECT|DOWNLOAD/i
              : "DOWNLOAD_TOO_LARGE";
          await expectProtocolCode(
            client.getObjectV2({
              objectKey: `${prefix}limits/${name}`,
              versionId: version.versionId,
            }),
            expected,
          );
        }
      } finally {
        await closeSession(session);
      }
    },
    180_000,
  );

  it(
    "blocks redirects at the transport boundary without a second request",
    async () => {
      const session = await createSession();
      try {
        const objectKey = `${prefix}redirects/redirect.pdf`;
        const version = session.mock.seedVersion({
          key: objectKey,
          body: offlinePdf,
        });
        await expectProtocolCode(
          session.handle.clients.qualification.getObjectV2({
            objectKey,
            versionId: version.versionId,
          }),
          "REDIRECT_BLOCKED",
        );
        const redirectRequests = session.mock.requests.filter(
          (request) => request.url.includes("/redirect.pdf"),
        );
        expect(redirectRequests).toHaveLength(1);
        expect(
          redirectRequests.some((request) =>
            request.url.includes("followed=1"),
          ),
        ).toBe(false);
      } finally {
        await closeSession(session);
      }
    },
    60_000,
  );

  it(
    "rejects endpoint, binary and target bindings before process execution",
    async () => {
      await expect(
        createTosGoSandboxClients(
          processOptions("http://example.com", {
            endpoint: "http://example.com",
          }),
        ),
      ).rejects.toMatchObject({
        code: "OFFLINE_ENDPOINT_NOT_LOOPBACK",
      });
      await expect(
        createTosGoSandboxClients(
          processOptions("http://127.0.0.1:1", {
            targetDigest: "wrong-target-digest",
          }),
        ),
      ).rejects.toMatchObject({
        code: "TARGET_DIGEST_MISMATCH",
      });
      await expect(
        createTosGoSandboxClients(
          processOptions("http://127.0.0.1:1", {
            binarySha256: "0".repeat(64),
          }),
        ),
      ).rejects.toMatchObject({
        code: "BINARY_HASH_MISMATCH",
      });
      await expect(
        createTosGoSandboxClients(
          processOptions("http://127.0.0.1:1", {
            maxBodyBytes: maxBytes + 1,
          }),
        ),
      ).rejects.toMatchObject({
        code: "CONFIG_LIMIT_INVALID",
      });
    },
    30_000,
  );

  it(
    "rejects SANDBOX independently in Node and Go",
    async () => {
      let started: TosGoSandboxClientsHandle | null = null;
      let nodeCode: string | null = null;
      try {
        started = await createTosGoSandboxClients(
          processOptions("https://example.com", {
            environment: "SANDBOX",
            endpoint: "https://example.com",
          }),
        );
      } catch (error) {
        nodeCode = protocolErrorCode(error);
      }
      if (started) {
        await started.process.close();
      }
      expect(nodeCode).toBe("TOS_GO_OFFLINE_ONLY");

      const response = await rawGoRequest({
        environment: "SANDBOX",
        endpoint: "https://example.com",
      });
      expect(response.ok).toBe(false);
      expect(response.error?.code).toBe(
        "OFFLINE_MODE_REQUIRED",
      );
    },
    30_000,
  );

  it(
    "rejects invalid association identity before HEAD",
    async () => {
      const session = await createSession();
      try {
        const objectKey = `${prefix}association/valid.pdf`;
        const version = session.mock.seedVersion({
          key: objectKey,
          body: offlinePdf,
        });
        const requestsBefore = session.mock.requests.length;
        await expectProtocolCode(
          session.handle.process.request({
            operation: "readServerOperationAssociation",
            role: "web",
            target: fixedTarget("OFFLINE_REPLICA", "web"),
            endpoint: session.options.endpoint,
            payload: {
              operationIdentity: "operation-invalid-key",
              objectKey: "outside-authorized-prefix.pdf",
              writeVersionId: version.versionId,
              exactReadRequestId: "read-invalid-key",
            },
          }),
          "OBJECT_KEY_REJECTED",
        );
        expect(session.mock.requests).toHaveLength(
          requestsBefore,
        );

        await expectProtocolCode(
          session.handle.process.request({
            operation: "readServerOperationAssociation",
            role: "web",
            target: fixedTarget("OFFLINE_REPLICA", "web"),
            endpoint: session.options.endpoint,
            payload: {
              operationIdentity: "operation-empty-version",
              objectKey,
              writeVersionId: "",
              exactReadRequestId: "read-empty-version",
            },
          }),
          "VERSION_ID_REJECTED",
        );
        expect(session.mock.requests).toHaveLength(
          requestsBefore,
        );

        await expectProtocolCode(
          session.handle.process.request({
            operation: "headBucket",
            role: "web",
            target: fixedTarget("OFFLINE_REPLICA", "web"),
            endpoint: session.options.endpoint,
            payload: { bucket: "wrong-bucket" },
          }),
          "BUCKET_REJECTED",
        );
        await expectProtocolCode(
          session.handle.process.request({
            operation: "getObjectV2",
            role: "worker",
            target: fixedTarget(
              "OFFLINE_REPLICA",
              "worker",
            ),
            endpoint: session.options.endpoint,
            payload: {
              objectKey,
              versionId: "",
            },
          }),
          "VERSION_ID_REJECTED",
        );
        expect(session.mock.requests).toHaveLength(
          requestsBefore,
        );
      } finally {
        await closeSession(session);
      }
    },
    30_000,
  );

  it(
    "binds qualification, web and worker identities to the fixed target",
    async () => {
      const session = await createSession();
      try {
        const targets = await Promise.all([
          session.handle.clients.qualification.getTarget(),
          session.handle.clients.web.getTarget(),
          session.handle.clients.worker.getTarget(),
        ]);
        expect(targets.map((target) => target.role)).toEqual([
          "qualification",
          "web",
          "worker",
        ]);
        expect(
          targets.every(
            (target) =>
              target.accountId === accountId &&
              target.region === region &&
              target.bucket === bucket &&
              target.prefix === prefix,
          ),
        ).toBe(true);

        await expectProtocolCode(
          session.handle.process.request({
            operation: "getTarget",
            role: "web",
            target: {
              ...fixedTarget("OFFLINE_REPLICA", "web"),
              role: "worker",
            },
            endpoint: session.options.endpoint,
            payload: {},
          }),
          "TARGET_REJECTED",
        );
        await expectProtocolCode(
          session.handle.process.request({
            operation: "getTarget",
            role: "web",
            target: {
              ...fixedTarget("OFFLINE_REPLICA", "web"),
              accountId: "wrong-account",
            },
            endpoint: session.options.endpoint,
            payload: {},
          }),
          "TARGET_REJECTED",
        );
        await expectProtocolCode(
          session.handle.process.request({
            operation: "putObject",
            role: "qualification",
            target: fixedTarget(
              "OFFLINE_REPLICA",
              "qualification",
            ),
            endpoint: session.options.endpoint,
            payload: {
              objectKey: `${prefix}invalid-base64.pdf`,
              bodyBase64: "%%%",
              headers: {},
              operationIdentity: "",
            },
          }),
          "INPUT_INVALID",
        );
        expect(session.mock.requests).toHaveLength(0);
      } finally {
        await closeSession(session);
      }
    },
    30_000,
  );

  it(
    "fails closed on malformed JSON and duplicate response frames",
    async () => {
      const malformed = await createSession();
      try {
        await expectProtocolCode(
          protocolFault(malformed, "invalid-json"),
          "GO_PROCESS_JSON_INVALID",
        );
      } finally {
        await closeSession(malformed);
      }

      const duplicate = await createSession();
      try {
        await expectProtocolCode(
          protocolFault(duplicate, "duplicate"),
          "GO_PROCESS_DUPLICATE_OR_UNKNOWN_RESPONSE",
        );
      } finally {
        await closeSession(duplicate);
      }
    },
    60_000,
  );

  it(
    "rejects null, array and invalid result protocol shapes",
    async () => {
      for (const [mode, expectedCode] of [
        ["null-json", "GO_PROCESS_PROTOCOL_INVALID"],
        ["array-json", "GO_PROCESS_PROTOCOL_INVALID"],
        ["null-result", "GO_PROCESS_PROTOCOL_INVALID"],
        ["invalid-result", "GO_PROCESS_RESULT_INVALID"],
      ] as const) {
        const session = await createSession();
        try {
          await expectProtocolCode(
            protocolFault(session, mode),
            expectedCode,
          );
        } finally {
          await closeSession(session);
        }
      }
    },
    60_000,
  );

  it(
    "rejects a whole stdout batch before resolving any invalid result",
    async () => {
      const session = await createSession();
      try {
        const settled = await Promise.allSettled([
          protocolFault(session, "pair-hold"),
          protocolFault(session, "pair-hold"),
        ]);
        expect(
          settled.map((result) =>
            result.status === "rejected"
              ? protocolErrorCode(result.reason)
              : null,
          ),
        ).toEqual([
          "GO_PROCESS_RESULT_INVALID",
          "GO_PROCESS_RESULT_INVALID",
        ]);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        expect(
          session.handle.process.getQueueStats(),
        ).toMatchObject({
          request: { active: 0, queued: 0 },
          body: { active: 0, queued: 0 },
        });
      } finally {
        await closeSession(session);
      }
    },
    30_000,
  );

  it(
    "cleans pending requests on child exit, partial frames and timeout",
    async () => {
      const exited = await createSession();
      try {
        const settled = await Promise.allSettled([
          protocolFault(exited, "exit"),
          protocolFault(exited, "exit"),
        ]);
        expect(
          settled.map((result) =>
            result.status === "rejected"
              ? protocolErrorCode(result.reason)
              : null,
          ),
        ).toEqual(["GO_PROCESS_EXITED", "GO_PROCESS_EXITED"]);
      } finally {
        await closeSession(exited);
      }

      const partial = await createSession();
      try {
        await expectProtocolCode(
          protocolFault(partial, "partial-exit"),
          "GO_PROCESS_EXITED",
        );
      } finally {
        await closeSession(partial);
      }

      const timedOut = await createSession({
        requestTimeoutMs: 100,
      });
      try {
        const settled = await Promise.allSettled([
          protocolFault(timedOut, "timeout"),
          protocolFault(timedOut, "timeout"),
        ]);
        expect(
          settled.map((result) =>
            result.status === "rejected"
              ? protocolErrorCode(result.reason)
              : null,
          ),
        ).toEqual(["GO_PROCESS_TIMEOUT", "GO_PROCESS_TIMEOUT"]);
        await expectProtocolCode(
          Promise.resolve(
            timedOut.handle.clients.qualification.getTarget(),
          ),
          "GO_PROCESS_TIMEOUT",
        );
      } finally {
        await closeSession(timedOut);
      }
    },
    60_000,
  );

  it(
    "close is idempotent after signal termination",
    async () => {
      const session = await createSession();
      const pending: Array<Promise<string | null>> = [
        protocolFault(session, "hold").then(
          () => null,
          (error: unknown) => protocolErrorCode(error),
        ),
        protocolFault(session, "hold").then(
          () => null,
          (error: unknown) => protocolErrorCode(error),
        ),
      ];
      const pid = session.handle.process.pid;
      expect(typeof pid).toBe("number");
      process.kill(pid!, "SIGTERM");
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 150);
      });
      const closeOnce =
        session.handle.process.close();
      const closeTwice =
        session.handle.process.close();
      const timeout = new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                "close did not settle after signal termination",
              ),
            ),
          2_000,
        );
        timer.unref();
      });
      await expect(
        Promise.race([
          Promise.all([closeOnce, closeTwice]),
          timeout,
        ]),
      ).resolves.toBeDefined();
      const pendingCodes = await Promise.all(pending);
      const controlledCodes: Array<string | null> = [
        "GO_PROCESS_EXITED",
        "GO_PROCESS_STDIN_ERROR",
        "GO_PROCESS_CLOSED",
        "EPIPE",
      ];
      expect(
        pendingCodes.every((code) =>
          controlledCodes.includes(code),
        ),
      ).toBe(true);
      await session.mock.close();
    },
    30_000,
  );

  it(
    "defers body encoding until a body slot and bounds the body queue",
    async () => {
      const session = await createSession({
        maxBodyConcurrency: 1,
        maxBodyQueueLength: 1,
      });
      try {
        const countingBody = Buffer.from(
          "%PDF-1.7\nDEMO_MOCK queue accounting\n%%EOF",
        );
        let encodedBodyCount = 0;
        Object.defineProperty(countingBody, "toString", {
          value: (
            encoding?: BufferEncoding,
            start?: number,
            end?: number,
          ) => {
            if (encoding === "base64") {
              encodedBodyCount += 1;
            }
            return Buffer.prototype.toString.call(
              countingBody,
              encoding,
              start,
              end,
            );
          },
        });
        const client =
          session.handle.clients.qualification as TosGoSandboxClient;
        const operations = ["one", "two", "three"].map((name) =>
          client.putObject({
            objectKey:
              `${prefix}slow-body/${name}.pdf`,
            body: countingBody,
            headers: { "If-None-Match": "*" },
          }),
        );
        const resultsPromise = Promise.allSettled(operations);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
        expect(encodedBodyCount).toBe(1);
        expect(
          session.handle.process.getQueueStats().body.queued,
        ).toBeLessThanOrEqual(1);
        const results = await resultsPromise;
        const codes = results.map((result) =>
          result.status === "rejected"
            ? protocolErrorCode(result.reason)
            : null,
        );
        expect(codes).toContain("GO_PROCESS_QUEUE_LIMIT");
        expect(encodedBodyCount).toBeLessThanOrEqual(2);
      } finally {
        await closeSession(session);
      }
    },
    30_000,
  );

  it(
    "bounds queued and pending requests at both process boundaries",
    async () => {
      const mock = new TosGoMockServer();
      const endpoint = await mock.start();
      try {
        const responses = await rawGoBatch({
          endpoint,
          count: 20,
          operation: "listObjectVersions",
          payload: { prefix: `${prefix}slow-list/` },
        });
        const errorCodes = responses
          .map((response) => response.error?.code)
          .filter(
            (code): code is string => typeof code === "string",
          );
        expect(errorCodes).toContain("SERVER_BUSY");
        expect(
          responses.filter((response) => response.ok).length,
        ).toBeGreaterThan(0);
      } finally {
        await mock.close();
      }
    },
    30_000,
  );

  it(
    "runs read-only preflight through the real Go SDK and fails closed on public access block",
    async () => {
      const { result, requests } =
        await runGoReadonlyPreflight(null);

      expect(result.mode).toBe("OFFLINE");
      expect(result.status).toBe("FAIL");
      expect(result.targetBindings.status).toBe("PASS");
      expect(result.readonlyChecks).toMatchObject({
        status: "FAIL",
        cloudOperationCount: 7,
        mutationCalls: 0,
        headBucket: {
          status: "PASS",
          httpStatus: 200,
        },
        bucketType: {
          status: "PASS",
          httpStatus: 200,
          observed: "fns",
          ordinary: true,
          regionMatches: true,
        },
        versioning: {
          status: "PASS",
          observed: "Enabled",
        },
        bucketAcl: {
          status: "PASS",
          httpStatus: 200,
          isPrivate: true,
          publicGrantCount: 0,
          unknownGrantCount: 0,
        },
        bucketPolicy: {
          status: "PASS",
          httpStatus: 404,
          policyPresent: false,
          statementCount: 0,
          publicAccess: "NONE",
        },
        publicAccessBlock: {
          status: "FAIL",
          source: null,
          allBlocked: null,
        },
        publicAccess: {
          status: "PASS",
          observed: "PRIVATE",
        },
        dedicatedPrefix: {
          status: "PASS",
          httpStatus: 200,
          inventoryComplete: true,
          objectVersionCount: 0,
          deleteMarkerCount: 0,
          empty: true,
        },
      });
      expect(result.readonlyChecks.reasons).toEqual([
        "PUBLIC_ACCESS_STATE_UNKNOWN",
      ]);
      expect(result.sandboxState).toEqual({
        realSandbox: "NOT_RUN",
        realProviderQualification: "NOT_VERIFIED",
        productionAdmission: "OBJECT_STORAGE_REQUIRED",
      });
      expect(result.secretPolicy).toEqual({
        credentialsLoaded: false,
        credentialsStored: false,
        rawIdentifiersStored: false,
      });

      expect(requests).toHaveLength(6);
      expect(
        requests.every(
          (request) => request.role === "qualification",
        ),
      ).toBe(true);
      expect(
        requests.every(
          (request) =>
            request.method === "GET" ||
            request.method === "HEAD",
        ),
      ).toBe(true);
      const urls = requests.map(
        (request) =>
          new URL(request.url, "http://127.0.0.1"),
      );
      expect(requests[0]!.method).toBe("HEAD");
      expect(urls[0]!.pathname).toBe(`/${bucket}`);
      expect(urls[1]!.searchParams.has("bucketInfo")).toBe(
        true,
      );
      expect(
        urls[2]!.searchParams.has("versioning"),
      ).toBe(true);
      expect(urls[3]!.searchParams.has("acl")).toBe(true);
      expect(urls[4]!.searchParams.has("policy")).toBe(true);
      expect(urls[5]!.searchParams.has("versions")).toBe(
        true,
      );

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(bucket);
      expect(serialized).not.toContain(prefix);
      expect(serialized).not.toContain(
        "FAKE_QUALIFICATION_ACCESS_KEY",
      );
    },
    30_000,
  );

  it(
    "maps a present private bucket policy through the Go read-only adapter",
    async () => {
      const policy = JSON.stringify({
        Version: "1.0",
        Statement: [
          {
            Effect: "Allow",
            Principal: ["210004000001/testuser"],
            Action: ["tos:GetObject"],
            Resource: [`trn:tos:::${bucket}/*`],
          },
        ],
      });
      const { result, requests } =
        await runGoReadonlyPreflight(policy);

      expect(result.status).toBe("FAIL");
      expect(result.readonlyChecks.bucketPolicy).toMatchObject(
        {
          status: "PASS",
          httpStatus: 200,
          policyPresent: true,
          statementCount: 1,
          publicAccess: "NONE",
        },
      );
      expect(result.readonlyChecks.reasons).toEqual([
        "PUBLIC_ACCESS_STATE_UNKNOWN",
      ]);
      expect(requests).toHaveLength(6);
      expect(
        requests.every(
          (request) =>
            request.method === "GET" ||
            request.method === "HEAD",
        ),
      ).toBe(true);
    },
    30_000,
  );

  it(
    "close releases active and queued requests",
    async () => {
      const session = await createSession({
        maxConcurrency: 1,
        maxBodyConcurrency: 1,
        maxQueueLength: 1,
        maxBodyQueueLength: 1,
      });
      const active =
        session.handle.clients.qualification.putObject({
          objectKey: `${prefix}slow-body/close-active.pdf`,
          body: Buffer.from(
            "%PDF-1.7\nDEMO_MOCK close active\n%%EOF",
          ),
          headers: { "If-None-Match": "*" },
        });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
      const queued =
        session.handle.clients.qualification.listObjectVersions(
          { prefix: `${prefix}close-queued/` },
        );
      const settled = Promise.allSettled([active, queued]);
      await session.handle.process.close();
      const results = await settled;
      expect(
        results.map((result) =>
          result.status === "rejected"
            ? protocolErrorCode(result.reason)
            : null,
        ),
      ).toEqual(["GO_PROCESS_CLOSED", "GO_PROCESS_CLOSED"]);
      await session.mock.close();
    },
    30_000,
  );
});
