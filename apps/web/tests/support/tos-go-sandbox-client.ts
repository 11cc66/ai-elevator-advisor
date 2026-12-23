import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";

import {
  computeTosSandboxTargetDigest,
  type TosSandboxClient,
  type TosSandboxClientRole,
  type TosSandboxClientTarget,
  type TosSandboxResponse,
  type TosSandboxVerifiedTarget,
  type TosServerOperationAssociation,
} from "../../scripts/provider-qualification/tos-sandbox-acceptance";
import {
  type TosReadonlyBucketAclResult,
  type TosReadonlyBucketInfoResult,
  type TosReadonlyBucketPolicyResult,
  type TosReadonlyPublicAccessBlockResult,
  type TosReadonlySandboxClient,
  type TosReadonlySandboxClients,
} from "../../scripts/provider-qualification/tos-readonly-preflight";

const PROTOCOL_VERSION = 1;
const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_FRAME_BYTES = 29 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_MAX_BODY_CONCURRENCY = 2;
const DEFAULT_MAX_QUEUE_LENGTH = 16;
const DEFAULT_MAX_BODY_QUEUE_LENGTH = 4;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;

type WireResponse = {
  protocolVersion: number;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
};

type WirePutResult = {
  statusCode: number;
  headers: Record<string, string>;
  errorCode?: string;
  versionId?: string;
  requestId?: string;
};

type WireGetResult = {
  statusCode: number;
  headers: Record<string, string>;
  bodyBase64?: string;
  sizeBytes?: number;
  sha256?: string;
  requestId?: string;
  errorCode?: string;
};

type WireListResult = {
  statusCode: number;
  isComplete: boolean;
  versions: Array<{
    key: string;
    versionId: string;
    isDeleteMarker: boolean;
  }>;
  errorCode?: string;
};

type WireBucketInfoResult = {
  statusCode: number;
  type: TosReadonlyBucketInfoResult["type"];
  location: string | null;
  errorCode?: string;
};

type WireBucketAclResult = {
  statusCode: number;
  isPrivate: boolean;
  grants: NonNullable<TosReadonlyBucketAclResult["grants"]>;
  errorCode?: string;
};

type WireBucketPolicyResult = {
  statusCode: number;
  policy: string | null;
  errorCode?: string;
};

type WireAssociationResult = {
  evidenceSource:
    | "SERVER_OBJECT_METADATA"
    | "DURABLE_OPERATION_STORE";
  operationIdentity: string | null;
  objectKey: string | null;
  writeRequestId: string | null;
  writeVersionId: string | null;
  exactReadRequestId: string | null;
  exactReadVersionId: string | null;
  exactReadSizeBytes: string | null;
  exactReadChecksumSha256: string | null;
};

type WireResponseLossResult = {
  requestDispatched: boolean;
  outcome: string;
  operationIdentity: string;
  attemptIdentity: string;
  objectKey: string;
  versionCreated: boolean;
  writeVersionId: string | null;
  writeRequestId: string | null;
  responseDropExecuted: boolean;
  clientResult: string;
  statusCode?: number;
  errorCode?: string;
};

type PendingRequest = {
  resolve: (response: WireResponse) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
  operation: string;
};

type SemaphoreWaiter = {
  reject: (error: Error) => void;
  resolve: () => void;
  timer: NodeJS.Timeout;
};

class Semaphore {
  private available: number;
  private readonly capacity: number;
  private readonly maxQueueLength: number;
  private readonly waiters: SemaphoreWaiter[] = [];
  private abortReason: Error | null = null;

  constructor(capacity: number, maxQueueLength: number) {
    this.available = capacity;
    this.capacity = capacity;
    this.maxQueueLength = maxQueueLength;
  }

  async acquire(
    deadline: number,
    name: string,
  ): Promise<void> {
    if (this.abortReason) {
      throw this.abortReason;
    }
    if (this.available > 0) {
      this.available -= 1;
      return;
    }
    if (this.waiters.length >= this.maxQueueLength) {
      throw new TosGoProtocolError(
        "GO_PROCESS_QUEUE_LIMIT",
        `Go qualification ${name} queue is full`,
      );
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new TosGoProtocolError(
        "GO_PROCESS_QUEUE_TIMEOUT",
        `Go qualification ${name} queue timed out`,
      );
    }
    await new Promise<void>((resolve, reject) => {
      const waiter: SemaphoreWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          reject(
            new TosGoProtocolError(
              "GO_PROCESS_QUEUE_TIMEOUT",
              `Go qualification ${name} queue timed out`,
            ),
          );
        }, remaining),
      };
      waiter.timer.unref();
      this.waiters.push(waiter);
    });
  }

  release(): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve();
      return;
    }
    this.available = Math.min(
      this.capacity,
      this.available + 1,
    );
  }

  abort(error: Error): void {
    if (this.abortReason) {
      return;
    }
    this.abortReason = error;
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  stats(): {
    active: number;
    available: number;
    queued: number;
  } {
    return {
      active: this.capacity - this.available,
      available: this.available,
      queued: this.waiters.length,
    };
  }
}

export class TosGoProtocolError extends Error {
  readonly code: string;

  constructor(
    code: string,
    message: string,
  ) {
    super(message);
    this.name = "TosGoProtocolError";
    this.code = code;
  }
}

export interface TosGoSandboxProcessOptions {
  binaryPath: string;
  binarySha256: string;
  endpoint: string;
  environment: "OFFLINE_REPLICA" | "SANDBOX";
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  authorizationRefDigest: string;
  targetDigest: string;
  credentials: Record<
    TosSandboxClientRole,
    {
      accessKeyId: string;
      accessKeySecret: string;
    }
  >;
  maxBodyBytes?: number;
  maxFrameBytes?: number;
  maxConcurrency?: number;
  maxBodyConcurrency?: number;
  maxQueueLength?: number;
  maxBodyQueueLength?: number;
  requestTimeoutMs?: number;
  maxStderrBytes?: number;
}

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function validateEndpoint(
  endpoint: string,
  environment: TosGoSandboxProcessOptions["environment"],
): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new TosGoProtocolError(
      "ENDPOINT_INVALID",
      "Go qualification endpoint is invalid",
    );
  }
  if (environment !== "OFFLINE_REPLICA") {
    throw new TosGoProtocolError(
      "TOS_GO_OFFLINE_ONLY",
      "The Go qualification bridge supports only OFFLINE_REPLICA",
    );
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/"
  ) {
    throw new TosGoProtocolError(
      "ENDPOINT_INVALID",
      "Go qualification endpoint must be an origin only",
    );
  }
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "::1"].includes(parsed.hostname) ||
    parsed.port === ""
  ) {
    throw new TosGoProtocolError(
      "OFFLINE_ENDPOINT_NOT_LOOPBACK",
      "Offline replica endpoint must be loopback HTTP with an explicit port",
    );
  }
  return parsed.origin;
}

function assertNonEmpty(value: string, name: string): void {
  if (!value.trim()) {
    throw new TosGoProtocolError(
      "CONFIG_INVALID",
      `${name} must not be empty`,
    );
  }
}

function boundedOption(input: {
  value: number | undefined;
  defaultValue: number;
  maximum: number;
  name: string;
}): number {
  const value = input.value ?? input.defaultValue;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > input.maximum
  ) {
    throw new TosGoProtocolError(
      "CONFIG_LIMIT_INVALID",
      `${input.name} must be a positive integer no greater than ${input.maximum}`,
    );
  }
  return value;
}

async function validateBinary(
  binaryPath: string,
  expectedSha256: string,
): Promise<string> {
  if (!path.isAbsolute(binaryPath)) {
    throw new TosGoProtocolError(
      "BINARY_PATH_NOT_ABSOLUTE",
      "Go qualification binary path must be absolute",
    );
  }
  const sourceMetadata = await lstat(binaryPath);
  if (!sourceMetadata.isFile() || sourceMetadata.isSymbolicLink()) {
    throw new TosGoProtocolError(
      "BINARY_PATH_UNSAFE",
      "Go qualification binary must be a regular non-link file",
    );
  }
  const resolved = await realpath(binaryPath);
  const metadata = await lstat(resolved);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new TosGoProtocolError(
      "BINARY_PATH_UNSAFE",
      "Go qualification binary must resolve to a regular non-link file",
    );
  }
  const actual = sha256(await readFile(resolved));
  if (actual !== expectedSha256.toLowerCase()) {
    throw new TosGoProtocolError(
      "BINARY_HASH_MISMATCH",
      "Go qualification binary hash does not match",
    );
  }
  return resolved;
}

function allowedEnvironment(
  options: TosGoSandboxProcessOptions,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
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
    env[`TOS_${upper}_ACCESS_KEY_ID`] =
      options.credentials[role].accessKeyId;
    env[`TOS_${upper}_ACCESS_KEY_SECRET`] =
      options.credentials[role].accessKeySecret;
    env[`TOS_${upper}_ACCOUNT_ID`] = options.accountId;
    env[`TOS_${upper}_REGION`] = options.region;
    env[`TOS_${upper}_BUCKET`] = options.bucket;
    env[`TOS_${upper}_PREFIX`] = options.prefix;
    env[`TOS_${upper}_ENDPOINT`] = options.endpoint;
  }
  return env;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function resultError(message: string): TosGoProtocolError {
  return new TosGoProtocolError(
    "GO_PROCESS_RESULT_INVALID",
    message,
  );
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  options: { nullable?: boolean; nonEmpty?: boolean } = {},
): string | null {
  const value = record[key];
  if (options.nullable && value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw resultError(`Protocol result field ${key} must be a string`);
  }
  if (options.nonEmpty && value.length === 0) {
    throw resultError(
      `Protocol result field ${key} must not be empty`,
    );
  }
  return value;
}

function requireBoolean(
  record: Record<string, unknown>,
  key: string,
): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw resultError(`Protocol result field ${key} must be a boolean`);
  }
  return value;
}

function requireFiniteInteger(
  record: Record<string, unknown>,
  key: string,
  minimum = 0,
): number {
  const value = record[key];
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw resultError(
      `Protocol result field ${key} must be an integer >= ${minimum}`,
    );
  }
  return value;
}

function requireHeaders(
  record: Record<string, unknown>,
): Record<string, string> {
  const value = record.headers;
  if (!isRecord(value)) {
    throw resultError("Protocol result headers must be an object");
  }
  const headers: Record<string, string> = {};
  for (const [key, headerValue] of Object.entries(value)) {
    if (typeof headerValue !== "string") {
      throw resultError(
        `Protocol result header ${key} must be a string`,
      );
    }
    headers[key] = headerValue;
  }
  return headers;
}

function validateOperationResult(
  operation: string,
  result: unknown,
): unknown {
  if (!isRecord(result)) {
    throw resultError("Protocol result must be a non-null object");
  }
  switch (operation) {
    case "getTarget": {
      const providerKind = requireString(
        result,
        "providerKind",
        { nonEmpty: true },
      );
      const role = requireString(result, "role", {
        nonEmpty: true,
      });
      const environment = requireString(
        result,
        "environment",
        { nonEmpty: true },
      );
      if (
        providerKind !== "VOLCENGINE_TOS" ||
        !["qualification", "web", "worker"].includes(role!) ||
        environment !== "OFFLINE_REPLICA"
      ) {
        throw resultError("Protocol target identity is invalid");
      }
      for (const key of [
        "accountId",
        "region",
        "bucket",
        "prefix",
      ]) {
        requireString(result, key, { nonEmpty: true });
      }
      return result;
    }
    case "headBucket":
      requireFiniteInteger(result, "statusCode");
      return result;
    case "getBucketInfo": {
      requireFiniteInteger(result, "statusCode");
      if (
        result.type !== null &&
        result.type !== "fns" &&
        result.type !== "hns"
      ) {
        throw resultError("Bucket info type is invalid");
      }
      if (
        result.location !== null &&
        typeof result.location !== "string"
      ) {
        throw resultError("Bucket info location is invalid");
      }
      if (
        result.errorCode !== undefined &&
        typeof result.errorCode !== "string"
      ) {
        throw resultError("Bucket info errorCode must be a string");
      }
      return result;
    }
    case "getBucketVersioning": {
      const status = requireString(result, "status", {
        nonEmpty: true,
      });
      if (!["Enabled", "Suspended", "Unversioned"].includes(status!)) {
        throw resultError("Bucket versioning status is invalid");
      }
      return result;
    }
    case "getBucketAcl": {
      requireFiniteInteger(result, "statusCode");
      requireBoolean(result, "isPrivate");
      if (!Array.isArray(result.grants)) {
        throw resultError("ACL grants must be an array");
      }
      const permissions = new Set([
        "READ",
        "READ_NON_LIST",
        "WRITE",
        "READ_ACP",
        "WRITE_ACP",
        "FULL_CONTROL",
      ]);
      result.grants.forEach((grant, index) => {
        if (!isRecord(grant)) {
          throw resultError(
            `ACL grant ${index} must be an object`,
          );
        }
        if (
          grant.granteeType !== "CanonicalUser" &&
          grant.granteeType !== "Group" &&
          grant.granteeType !== "Unknown"
        ) {
          throw resultError(
            `ACL grant ${index} granteeType is invalid`,
          );
        }
        if (
          grant.canned !== null &&
          grant.canned !== "AllUsers" &&
          grant.canned !== "AuthenticatedUsers"
        ) {
          throw resultError(
            `ACL grant ${index} canned value is invalid`,
          );
        }
        if (
          typeof grant.permission !== "string" ||
          !permissions.has(grant.permission)
        ) {
          throw resultError(
            `ACL grant ${index} permission is invalid`,
          );
        }
      });
      if (
        result.errorCode !== undefined &&
        typeof result.errorCode !== "string"
      ) {
        throw resultError("ACL errorCode must be a string");
      }
      return result;
    }
    case "getBucketPolicy": {
      requireFiniteInteger(result, "statusCode");
      if (
        result.policy !== null &&
        typeof result.policy !== "string"
      ) {
        throw resultError("Bucket policy must be a string or null");
      }
      if (
        result.errorCode !== undefined &&
        typeof result.errorCode !== "string"
      ) {
        throw resultError("Bucket policy errorCode must be a string");
      }
      return result;
    }
    case "putObject":
    case "putObjectFault":
    case "probeDestructivePermissionDenied":
      requireFiniteInteger(result, "statusCode");
      requireHeaders(result);
      if (
        result.errorCode !== undefined &&
        typeof result.errorCode !== "string"
      ) {
        throw resultError("errorCode must be a string");
      }
      return result;
    case "putObjectWithResponseLoss": {
      const outcome = requireString(result, "outcome", {
        nonEmpty: true,
      });
      if (outcome !== "RESPONSE_LOST_CONFIRMED") {
        throw resultError(
          `Response-loss outcome was ${outcome}`,
        );
      }
      requireBoolean(result, "requestDispatched");
      requireString(result, "operationIdentity", {
        nonEmpty: true,
      });
      requireString(result, "attemptIdentity", {
        nonEmpty: true,
      });
      requireString(result, "objectKey", { nonEmpty: true });
      requireBoolean(result, "versionCreated");
      requireString(result, "writeVersionId", {
        nonEmpty: true,
      });
      requireString(result, "writeRequestId", {
        nonEmpty: true,
      });
      requireBoolean(result, "responseDropExecuted");
      requireString(result, "clientResult", {
        nonEmpty: true,
      });
      return result;
    }
    case "getObjectV2": {
      const statusCode = requireFiniteInteger(
        result,
        "statusCode",
      );
      requireHeaders(result);
      if (statusCode === 200) {
        requireString(result, "bodyBase64", {
          nonEmpty: true,
        });
        requireFiniteInteger(result, "sizeBytes");
        const checksum = requireString(result, "sha256", {
          nonEmpty: true,
        });
        if (!/^[a-f0-9]{64}$/.test(checksum!)) {
          throw resultError("GET checksum is invalid");
        }
      } else if (
        result.errorCode !== undefined &&
        typeof result.errorCode !== "string"
      ) {
        throw resultError("GET errorCode must be a string");
      }
      return result;
    }
    case "listObjectVersions": {
      requireFiniteInteger(result, "statusCode");
      requireBoolean(result, "isComplete");
      if (!Array.isArray(result.versions)) {
        throw resultError("Version list must be an array");
      }
      result.versions.forEach((version, index) => {
        if (!isRecord(version)) {
          throw resultError(
            `Version entry ${index} must be an object`,
          );
        }
        requireString(version, "key", { nonEmpty: true });
        requireString(version, "versionId", {
          nonEmpty: true,
        });
        requireBoolean(version, "isDeleteMarker");
      });
      return result;
    }
    case "readServerOperationAssociation": {
      const source = requireString(result, "evidenceSource");
      if (
        source !== "" &&
        ![
          "SERVER_OBJECT_METADATA",
          "DURABLE_OPERATION_STORE",
        ].includes(source!)
      ) {
        throw resultError("Association source is invalid");
      }
      for (const key of [
        "operationIdentity",
        "objectKey",
        "writeRequestId",
        "writeVersionId",
        "exactReadRequestId",
        "exactReadVersionId",
        "exactReadSizeBytes",
        "exactReadChecksumSha256",
      ]) {
        requireString(result, key, { nullable: true });
      }
      return result;
    }
    case "_testProtocolFault":
      if (result.faultMode !== "duplicate") {
        throw resultError(
          "Protocol fault fixture result is invalid",
        );
      }
      return result;
    default:
      throw resultError(
        `No result validator is defined for ${operation}`,
      );
  }
}

export class TosGoSandboxProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly concurrency: Semaphore;
  private readonly bodyConcurrency: Semaphore;
  private readonly maxBodyBytes: number;
  private readonly maxFrameBytes: number;
  private readonly requestTimeoutMs: number;
  private readonly maxStderrBytes: number;
  private readonly terminationPromise: Promise<void>;
  private resolveTermination!: () => void;
  private stdoutBuffer = Buffer.alloc(0);
  private stderrBytes = 0;
  private writeTail: Promise<void> = Promise.resolve();
  private closed = false;
  private failure: Error | null = null;
  private exitObserved = false;
  private closePromise: Promise<void> | null = null;

  private constructor(
    child: ChildProcessWithoutNullStreams,
    options: TosGoSandboxProcessOptions,
  ) {
    this.child = child;
    this.maxBodyBytes =
      options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.maxFrameBytes =
      options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxStderrBytes =
      options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
    this.terminationPromise = new Promise<void>((resolve) => {
      this.resolveTermination = resolve;
    });
    this.concurrency = new Semaphore(
      options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
      options.maxQueueLength ?? DEFAULT_MAX_QUEUE_LENGTH,
    );
    this.bodyConcurrency = new Semaphore(
      options.maxBodyConcurrency ??
        DEFAULT_MAX_BODY_CONCURRENCY,
      options.maxBodyQueueLength ??
        DEFAULT_MAX_BODY_QUEUE_LENGTH,
    );
    child.stdout.on("data", (chunk: Buffer) =>
      this.onStdout(chunk),
    );
    child.stderr.on("data", (chunk: Buffer) =>
      this.onStderr(chunk),
    );
    child.once("error", (error) =>
      this.fail(
        new TosGoProtocolError(
          "GO_PROCESS_ERROR",
          error.message,
        ),
      ),
    );
    child.once("exit", (code, signal) => {
      if (!this.closed) {
        this.fail(
          new TosGoProtocolError(
            "GO_PROCESS_EXITED",
            `Go qualification process exited code=${code ?? "null"} signal=${signal ?? "null"}`,
          ),
        );
      }
      this.exitObserved = true;
      this.resolveTermination();
    });
    child.once("close", () => {
      this.exitObserved = true;
      this.resolveTermination();
    });
    child.stdin.once("error", (error) =>
      this.fail(
        new TosGoProtocolError(
          "GO_PROCESS_STDIN_ERROR",
          error.message,
        ),
      ),
    );
  }

  static async start(
    options: TosGoSandboxProcessOptions,
  ): Promise<TosGoSandboxProcess> {
    if (options.environment !== "OFFLINE_REPLICA") {
      throw new TosGoProtocolError(
        "TOS_GO_OFFLINE_ONLY",
        "The Go qualification bridge supports only OFFLINE_REPLICA",
      );
    }
    const binaryPath = await validateBinary(
      options.binaryPath,
      options.binarySha256,
    );
    assertNonEmpty(options.endpoint, "endpoint");
    assertNonEmpty(options.accountId, "accountId");
    assertNonEmpty(options.region, "region");
    assertNonEmpty(options.bucket, "bucket");
    assertNonEmpty(options.prefix, "prefix");
    assertNonEmpty(
      options.authorizationRefDigest,
      "authorizationRefDigest",
    );
    assertNonEmpty(options.targetDigest, "targetDigest");
    validateEndpoint(options.endpoint, options.environment);
    const expectedTargetDigest = computeTosSandboxTargetDigest({
      accountId: options.accountId,
      region: options.region,
      bucket: options.bucket,
      prefix: options.prefix,
    });
    if (options.targetDigest !== expectedTargetDigest) {
      throw new TosGoProtocolError(
        "TARGET_DIGEST_MISMATCH",
        "Configured target digest does not match the fixed target",
      );
    }
    const maxConcurrency = boundedOption({
      value: options.maxConcurrency,
      defaultValue: DEFAULT_MAX_CONCURRENCY,
      maximum: 8,
      name: "maxConcurrency",
    });
    const maxQueueLength = boundedOption({
      value: options.maxQueueLength,
      defaultValue: DEFAULT_MAX_QUEUE_LENGTH,
      maximum: 64,
      name: "maxQueueLength",
    });
    const normalizedOptions: TosGoSandboxProcessOptions = {
      ...options,
      maxBodyBytes: boundedOption({
        value: options.maxBodyBytes,
        defaultValue: DEFAULT_MAX_BODY_BYTES,
        maximum: DEFAULT_MAX_BODY_BYTES,
        name: "maxBodyBytes",
      }),
      maxFrameBytes: boundedOption({
        value: options.maxFrameBytes,
        defaultValue: DEFAULT_MAX_FRAME_BYTES,
        maximum: DEFAULT_MAX_FRAME_BYTES,
        name: "maxFrameBytes",
      }),
      maxConcurrency,
      maxBodyConcurrency: boundedOption({
        value: options.maxBodyConcurrency,
        defaultValue: DEFAULT_MAX_BODY_CONCURRENCY,
        maximum: maxConcurrency,
        name: "maxBodyConcurrency",
      }),
      maxQueueLength,
      maxBodyQueueLength: boundedOption({
        value: options.maxBodyQueueLength,
        defaultValue: DEFAULT_MAX_BODY_QUEUE_LENGTH,
        maximum: maxQueueLength,
        name: "maxBodyQueueLength",
      }),
      requestTimeoutMs: boundedOption({
        value: options.requestTimeoutMs,
        defaultValue: DEFAULT_REQUEST_TIMEOUT_MS,
        maximum: 60_000,
        name: "requestTimeoutMs",
      }),
      maxStderrBytes: boundedOption({
        value: options.maxStderrBytes,
        defaultValue: DEFAULT_MAX_STDERR_BYTES,
        maximum: DEFAULT_MAX_STDERR_BYTES,
        name: "maxStderrBytes",
      }),
    };
    const child = spawn(binaryPath, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: allowedEnvironment(normalizedOptions),
    });
    return new TosGoSandboxProcess(child, normalizedOptions);
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    const closeError = new TosGoProtocolError(
      "GO_PROCESS_CLOSED",
      "Go qualification process closed",
    );
    if (!this.closed) {
      this.closed = true;
      this.concurrency.abort(closeError);
      this.bodyConcurrency.abort(closeError);
      this.rejectAll(closeError);
      this.child.kill();
    }
    this.closePromise =
      this.exitObserved ||
      this.child.exitCode !== null ||
      this.child.signalCode !== null
        ? Promise.resolve()
        : this.terminationPromise;
    await this.closePromise;
  }

  private fail(error: Error): void {
    if (this.failure) {
      return;
    }
    this.failure = error;
    this.closed = true;
    this.concurrency.abort(error);
    this.bodyConcurrency.abort(error);
    this.rejectAll(error);
    this.child.kill();
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  getQueueStats(): {
    request: ReturnType<Semaphore["stats"]>;
    body: ReturnType<Semaphore["stats"]>;
  } {
    return {
      request: this.concurrency.stats(),
      body: this.bodyConcurrency.stats(),
    };
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private onStderr(chunk: Buffer): void {
    this.stderrBytes += chunk.byteLength;
    if (this.stderrBytes > this.maxStderrBytes) {
      this.fail(
        new TosGoProtocolError(
          "GO_PROCESS_STDERR_LIMIT",
          "Go qualification process stderr limit exceeded",
        ),
      );
    }
  }

  private onStdout(chunk: Buffer): void {
    this.stdoutBuffer = Buffer.concat([
      this.stdoutBuffer,
      chunk,
    ]);
    if (
      this.stdoutBuffer.byteLength > this.maxFrameBytes &&
      !this.stdoutBuffer.includes(0x0a)
    ) {
      this.fail(
        new TosGoProtocolError(
          "GO_PROCESS_FRAME_LIMIT",
          "Go qualification response frame limit exceeded",
        ),
      );
      return;
    }
    const frames: Buffer[] = [];
    for (;;) {
      const newline = this.stdoutBuffer.indexOf(0x0a);
      if (newline < 0) {
        break;
      }
      const line = this.stdoutBuffer.subarray(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.subarray(
        newline + 1,
      );
      if (line.byteLength === 0) {
        continue;
      }
      if (line.byteLength > this.maxFrameBytes) {
        this.fail(
          new TosGoProtocolError(
            "GO_PROCESS_FRAME_LIMIT",
            "Go qualification response frame limit exceeded",
          ),
        );
        return;
      }
      frames.push(Buffer.from(line));
    }
    if (frames.length > 0) {
      this.dispatchResponseFrames(frames);
    }
  }

  private parseResponseFrame(line: Buffer): WireResponse {
    let responseValue: unknown;
    try {
      responseValue = JSON.parse(line.toString("utf8"));
    } catch {
      throw new TosGoProtocolError(
        "GO_PROCESS_JSON_INVALID",
        "Go qualification response is not valid JSON",
      );
    }
    if (!isRecord(responseValue)) {
      throw new TosGoProtocolError(
        "GO_PROCESS_PROTOCOL_INVALID",
        "Go qualification response must be a non-null object",
      );
    }
    const response = responseValue as Record<string, unknown>;
    if (
      response.protocolVersion !== PROTOCOL_VERSION ||
      typeof response.requestId !== "string" ||
      typeof response.ok !== "boolean" ||
      (response.ok &&
        (response.result === undefined ||
          response.result === null)) ||
      (!response.ok &&
        (!isRecord(response.error) ||
          typeof response.error.code !== "string" ||
          typeof response.error.message !== "string"))
    ) {
      throw new TosGoProtocolError(
        "GO_PROCESS_PROTOCOL_INVALID",
        "Go qualification response failed protocol validation",
      );
    }
    return response as unknown as WireResponse;
  }

  private dispatchResponseFrames(frames: Buffer[]): void {
    const validated: Array<{
      pending: PendingRequest;
      response: WireResponse;
      requestId: string;
    }> = [];
    const seenRequestIds = new Set<string>();
    try {
      for (const line of frames) {
        const response = this.parseResponseFrame(line);
        const pending = this.pending.get(response.requestId);
        if (!pending) {
          throw new TosGoProtocolError(
            "GO_PROCESS_DUPLICATE_OR_UNKNOWN_RESPONSE",
            "Go qualification returned a duplicate or unknown requestId",
          );
        }
        if (seenRequestIds.has(response.requestId)) {
          throw new TosGoProtocolError(
            "GO_PROCESS_DUPLICATE_OR_UNKNOWN_RESPONSE",
            "Go qualification returned a duplicate requestId in one batch",
          );
        }
        seenRequestIds.add(response.requestId);
        if (response.ok) {
          validateOperationResult(
            pending.operation,
            response.result,
          );
        }
        validated.push({
          pending,
          response,
          requestId: response.requestId,
        });
      }
    } catch (error) {
      const protocolError =
        error instanceof TosGoProtocolError
          ? error
          : resultError("Protocol response batch validation failed");
      this.fail(
        protocolError,
      );
      return;
    }
    for (const item of validated) {
      clearTimeout(item.pending.timeout);
      this.pending.delete(item.requestId);
    }
    for (const item of validated) {
      item.pending.resolve(item.response);
    }
  }

  private async writeRequest(
    request: Record<string, unknown>,
  ): Promise<void> {
    const encoded =
      JSON.stringify(request) + "\n";
    if (Buffer.byteLength(encoded, "utf8") > this.maxFrameBytes) {
      throw new TosGoProtocolError(
        "GO_PROCESS_REQUEST_FRAME_LIMIT",
        "Go qualification request frame limit exceeded",
      );
    }
    const write = async (): Promise<void> => {
      if (this.closed || this.failure) {
        throw (
          this.failure ??
          new TosGoProtocolError(
            "GO_PROCESS_CLOSED",
            "Go qualification process closed",
          )
        );
      }
      await new Promise<void>((resolve, reject) => {
        const ok = this.child.stdin.write(
          encoded,
          "utf8",
          (error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          },
        );
        if (!ok) {
          this.child.stdin.once("drain", resolve);
        }
      });
    };
    this.writeTail = this.writeTail.then(write, write);
    await this.writeTail;
  }

  async request(input: {
    operation: string;
    role: TosSandboxClientRole;
    target: TosSandboxClientTarget;
    endpoint: string;
    payload:
      | Record<string, unknown>
      | (() => Record<string, unknown>);
    usesBodySlot?: boolean;
  }): Promise<unknown> {
    if (this.closed || this.failure) {
      throw (
        this.failure ??
        new TosGoProtocolError(
          "GO_PROCESS_CLOSED",
          "Go qualification process closed",
        )
      );
    }
    const queueDeadline = Date.now() + this.requestTimeoutMs;
    await this.concurrency.acquire(
      queueDeadline,
      "request",
    );
    let bodyAcquired = false;
    const requestId = randomUUID();
    try {
      if (input.usesBodySlot) {
        await this.bodyConcurrency.acquire(
          queueDeadline,
          "body",
        );
        bodyAcquired = true;
      }
      const payload =
        typeof input.payload === "function"
          ? input.payload()
          : input.payload;
      const responsePromise = new Promise<WireResponse>(
        (resolve, reject) => {
          const timeout = setTimeout(() => {
            const timeoutError = new TosGoProtocolError(
              "GO_PROCESS_TIMEOUT",
              `Go qualification request timed out: ${input.operation}`,
            );
            this.pending.delete(requestId);
            reject(timeoutError);
            this.fail(timeoutError);
          }, this.requestTimeoutMs);
          timeout.unref();
          this.pending.set(requestId, {
            resolve,
            reject,
            timeout,
            operation: input.operation,
          });
        },
      );
      void responsePromise.catch(() => undefined);
      try {
        await this.writeRequest({
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: input.operation,
          role: input.role,
          target: input.target,
          endpoint: input.endpoint,
          input: payload,
          timeoutMs: this.requestTimeoutMs,
        });
      } catch (error) {
        const pending = this.pending.get(requestId);
        if (pending) {
          clearTimeout(pending.timeout);
          this.pending.delete(requestId);
          pending.reject(
            error instanceof Error
              ? error
              : new TosGoProtocolError(
                  "GO_PROCESS_STDIN_ERROR",
                  "Go qualification request write failed",
                ),
          );
        }
        throw error;
      }
      const response = await responsePromise;
      if (!response.ok) {
        throw new TosGoProtocolError(
          response.error?.code ?? "GO_PROCESS_OPERATION_FAILED",
          response.error?.message ?? "Go qualification operation failed",
        );
      }
      return response.result;
    } finally {
      if (bodyAcquired) {
        this.bodyConcurrency.release();
      }
      this.concurrency.release();
    }
  }
}

export class TosGoSandboxClient implements TosSandboxClient {
  private readonly target: TosSandboxClientTarget;
  private readonly maxBodyBytes: number;

  constructor(
    private readonly process: TosGoSandboxProcess,
    private readonly options: TosGoSandboxProcessOptions,
    readonly role: TosSandboxClientRole,
  ) {
    this.target = {
      providerKind: "VOLCENGINE_TOS",
      role,
      environment: options.environment,
      accountId: options.accountId,
      region: options.region,
      bucket: options.bucket,
      prefix: options.prefix,
    };
    this.maxBodyBytes =
      options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  private assertBucket(bucket: string): void {
    if (bucket !== this.options.bucket) {
      throw new TosGoProtocolError(
        "BUCKET_REJECTED",
        "Bucket does not match the fixed qualification target",
      );
    }
  }

  private assertObjectKey(objectKey: string): void {
    if (
      objectKey.length === 0 ||
      objectKey.length > 1024 ||
      !objectKey.startsWith(this.options.prefix) ||
      objectKey.includes("..")
    ) {
      throw new TosGoProtocolError(
        "OBJECT_KEY_REJECTED",
        "Object key is outside the authorized prefix",
      );
    }
  }

  private assertVersionId(versionId: string): void {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,254}$/.test(versionId) ||
      versionId.toLowerCase() === "null"
    ) {
      throw new TosGoProtocolError(
        "VERSION_ID_REJECTED",
        "VersionId is invalid",
      );
    }
  }

  private async request(
    operation: string,
    payload:
      | Record<string, unknown>
      | (() => Record<string, unknown>),
    usesBodySlot = false,
  ): Promise<unknown> {
    return this.process.request({
      operation,
      role: this.role,
      target: this.target,
      endpoint: this.options.endpoint,
      payload,
      usesBodySlot,
    });
  }

  async getTarget(): Promise<TosSandboxClientTarget> {
    return (await this.request(
      "getTarget",
      () => ({}),
    )) as TosSandboxClientTarget;
  }

  async headBucket(input: {
    bucket: string;
  }): Promise<{ statusCode: number }> {
    this.assertBucket(input.bucket);
    const result = (await this.request(
      "headBucket",
      () => ({ bucket: input.bucket }),
    )) as WirePutResult;
    return { statusCode: result.statusCode };
  }

  async getBucketVersioning(input: {
    bucket: string;
  }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }> {
    this.assertBucket(input.bucket);
    const result = (await this.request(
      "getBucketVersioning",
      () => ({ bucket: input.bucket }),
    )) as {
      status: "Enabled" | "Suspended" | "Unversioned";
    };
    return { status: result.status };
  }

  async getBucketInfo(input: {
    bucket: string;
  }): Promise<WireBucketInfoResult> {
    this.assertBucket(input.bucket);
    return (await this.request(
      "getBucketInfo",
      () => ({ bucket: input.bucket }),
    )) as WireBucketInfoResult;
  }

  async getBucketAcl(input: {
    bucket: string;
  }): Promise<WireBucketAclResult> {
    this.assertBucket(input.bucket);
    return (await this.request(
      "getBucketAcl",
      () => ({ bucket: input.bucket }),
    )) as WireBucketAclResult;
  }

  async getBucketPolicy(input: {
    bucket: string;
  }): Promise<WireBucketPolicyResult> {
    this.assertBucket(input.bucket);
    return (await this.request(
      "getBucketPolicy",
      () => ({ bucket: input.bucket }),
    )) as WireBucketPolicyResult;
  }

  async getPublicAccessBlock(input: {
    bucket: string;
  }): Promise<TosReadonlyPublicAccessBlockResult> {
    this.assertBucket(input.bucket);
    return {
      status: "UNKNOWN",
      httpStatus: null,
      errorCode: "NO_DISCLOSED_OFFICIAL_READ_API",
    };
  }

  async putObject(input: {
    objectKey: string;
    body: Buffer;
    headers: Record<string, string | undefined>;
    operationIdentity?: string;
  }): Promise<TosSandboxResponse> {
    return this.putObjectInternal("putObject", input);
  }

  async putObjectWithResponseLoss(input: {
    objectKey: string;
    body: Buffer;
    headers: Record<string, string | undefined>;
    operationIdentity: string;
    attemptIdentity?: string;
  }): Promise<{ requestDispatched: true }> {
    this.assertObjectKey(input.objectKey);
    if (!input.operationIdentity.trim()) {
      throw new TosGoProtocolError(
        "OPERATION_IDENTITY_REQUIRED",
        "Response-loss fixture requires an operation identity",
      );
    }
    if (this.options.environment !== "OFFLINE_REPLICA") {
      throw new TosGoProtocolError(
        "RESPONSE_LOSS_FIXTURE_OFFLINE_ONLY",
        "Response-loss fixture is restricted to the offline replica",
      );
    }
    const attemptIdentity =
      input.attemptIdentity?.trim() || randomUUID();
    if (input.body.byteLength > this.maxBodyBytes) {
      throw new TosGoProtocolError(
        "UPLOAD_TOO_LARGE",
        "Upload exceeds the 20 MiB qualification limit",
      );
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.headers)) {
      if (value === undefined) {
        continue;
      }
      if (key.toLowerCase() !== "if-none-match" || value !== "*") {
        throw new TosGoProtocolError(
          "HEADER_REJECTED",
          "Only If-None-Match: * is allowed",
        );
      }
      headers["If-None-Match"] = value;
    }
    const result = (await this.request(
      "putObjectWithResponseLoss",
      () => ({
        objectKey: input.objectKey,
        bodyBase64: input.body.toString("base64"),
        headers,
        operationIdentity: input.operationIdentity,
        attemptIdentity,
      }),
      true,
    )) as WireResponseLossResult;
    if (
      !result.requestDispatched ||
      result.outcome !== "RESPONSE_LOST_CONFIRMED" ||
      result.operationIdentity !== input.operationIdentity ||
      result.attemptIdentity !== attemptIdentity ||
      result.objectKey !== input.objectKey ||
      !result.versionCreated ||
      !result.writeVersionId ||
      !result.writeRequestId ||
      !result.responseDropExecuted ||
      result.clientResult !== "TRANSPORT_ERROR"
    ) {
      throw new TosGoProtocolError(
        "RESPONSE_LOSS_EVIDENCE_INVALID",
        "Response-loss evidence is incomplete or inconsistent",
      );
    }
    return { requestDispatched: true };
  }

  async putObjectWithTestFault(input: {
    objectKey: string;
    mode: "declared-over" | "unknown-over" | "early-disconnect";
  }): Promise<{ statusCode: number; errorCode?: string }> {
    this.assertObjectKey(input.objectKey);
    if (this.options.environment !== "OFFLINE_REPLICA") {
      throw new TosGoProtocolError(
        "FAULT_INJECTION_FORBIDDEN",
        "Go write faults are restricted to the offline replica",
      );
    }
    const result = (await this.request(
      "putObjectFault",
      () => ({
        objectKey: input.objectKey,
        bodyBase64: Buffer.from("x").toString("base64"),
        headers: { "If-None-Match": "*" },
        operationIdentity: "",
        testContentMode: input.mode,
      }),
      true,
    )) as WirePutResult;
    if (result.statusCode === 0 && result.errorCode) {
      throw new TosGoProtocolError(
        result.errorCode,
        "Go qualification write failed before a server response",
      );
    }
    return {
      statusCode: result.statusCode,
      errorCode: result.errorCode,
    };
  }

  private async putObjectInternal(
    operation: "putObject" | "putObjectWithResponseLoss",
    input: {
      objectKey: string;
      body: Buffer;
      headers: Record<string, string | undefined>;
      operationIdentity?: string;
    },
  ): Promise<TosSandboxResponse> {
    this.assertObjectKey(input.objectKey);
    if (input.body.byteLength > this.maxBodyBytes) {
      throw new TosGoProtocolError(
        "UPLOAD_TOO_LARGE",
        "Upload exceeds the 20 MiB qualification limit",
      );
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.headers)) {
      if (value === undefined) {
        continue;
      }
      if (key.toLowerCase() !== "if-none-match" || value !== "*") {
        throw new TosGoProtocolError(
          "HEADER_REJECTED",
          "Only If-None-Match: * is allowed",
        );
      }
      headers["If-None-Match"] = value;
    }
    const result = (await this.request(
      operation,
      () => ({
        objectKey: input.objectKey,
        bodyBase64: input.body.toString("base64"),
        headers,
        operationIdentity: input.operationIdentity ?? "",
      }),
      true,
    )) as WirePutResult;
    return {
      statusCode: result.statusCode,
      headers: result.headers,
      errorCode: result.errorCode,
    };
  }

  async getObjectV2(input: {
    objectKey: string;
    versionId: string;
  }): Promise<{
    statusCode: number;
    headers: Record<string, string>;
    body: Buffer;
  }> {
    this.assertObjectKey(input.objectKey);
    this.assertVersionId(input.versionId);
    const result = (await this.request(
      "getObjectV2",
      () => ({
        objectKey: input.objectKey,
        versionId: input.versionId,
      }),
      true,
    )) as WireGetResult;
    if (result.statusCode === 0 && result.errorCode) {
      throw new TosGoProtocolError(
        result.errorCode,
        "Go qualification read failed before a server response",
      );
    }
    if (result.statusCode !== 200) {
      return {
        statusCode: result.statusCode,
        headers: result.headers,
        body: Buffer.alloc(0),
      };
    }
    const body = Buffer.from(
      result.bodyBase64 ?? "",
      "base64",
    );
    if (body.byteLength > this.maxBodyBytes) {
      throw new TosGoProtocolError(
        "DOWNLOAD_TOO_LARGE",
        "Download exceeds the 20 MiB qualification limit",
      );
    }
    if (result.sizeBytes !== body.byteLength) {
      throw new TosGoProtocolError(
        "DOWNLOAD_PROTOCOL_SIZE_MISMATCH",
        "Go process returned inconsistent content size",
      );
    }
    if (sha256(body) !== result.sha256) {
      throw new TosGoProtocolError(
        "DOWNLOAD_PROTOCOL_HASH_MISMATCH",
        "Go process returned inconsistent content hash",
      );
    }
    return {
      statusCode: result.statusCode,
      headers: result.headers,
      body,
    };
  }

  async listObjectVersions(input: {
    prefix: string;
  }): Promise<WireListResult> {
    if (!input.prefix.startsWith(this.options.prefix)) {
      throw new TosGoProtocolError(
        "PREFIX_REJECTED",
        "Version prefix is outside the authorized target",
      );
    }
    return (await this.request(
      "listObjectVersions",
      () => ({ prefix: input.prefix }),
    )) as WireListResult;
  }

  async readServerOperationAssociation(input: {
    operationIdentity: string;
    objectKey: string;
    providerVersionId?: string;
    writeVersionId: string;
    exactReadRequestId: string;
  }): Promise<TosServerOperationAssociation> {
    this.assertObjectKey(input.objectKey);
    this.assertVersionId(input.writeVersionId);
    if (input.providerVersionId) {
      this.assertVersionId(input.providerVersionId);
    }
    if (
      !input.operationIdentity.trim() ||
      !input.exactReadRequestId.trim()
    ) {
      throw new TosGoProtocolError(
        "ASSOCIATION_IDENTITY_REJECTED",
        "Association identity fields must not be empty",
      );
    }
    return (await this.request(
      "readServerOperationAssociation",
      () => ({
        operationIdentity: input.operationIdentity,
        objectKey: input.objectKey,
        writeVersionId: input.writeVersionId,
        exactReadRequestId: input.exactReadRequestId,
      }),
    )) as TosServerOperationAssociation;
  }

  async probeDestructivePermissionDenied(input: {
    target: TosSandboxVerifiedTarget;
    objectKey: string;
    versionId: string;
  }): Promise<TosSandboxResponse> {
    this.assertObjectKey(input.objectKey);
    this.assertVersionId(input.versionId);
    if (
      input.target.authorizationRefDigest !==
        this.options.authorizationRefDigest ||
      input.target.targetDigest !== this.options.targetDigest ||
      input.target.accountId !== this.options.accountId ||
      input.target.region !== this.options.region ||
      input.target.bucket !== this.options.bucket ||
      input.target.prefix !== this.options.prefix
    ) {
      throw new TosGoProtocolError(
        "PROBE_TARGET_MISMATCH",
        "Destructive probe target does not match the fixed binding",
      );
    }
    const result = (await this.request(
      "probeDestructivePermissionDenied",
      () => ({
        target: input.target,
        objectKey: input.objectKey,
        versionId: input.versionId,
      }),
    )) as WirePutResult;
    return {
      statusCode: result.statusCode,
      headers: result.headers,
      errorCode: result.errorCode,
    };
  }
}

export class TosGoReadonlySandboxClient
  implements TosReadonlySandboxClient
{
  constructor(private readonly client: TosGoSandboxClient) {}

  async getTarget(): Promise<TosSandboxClientTarget> {
    return this.client.getTarget();
  }

  async headBucket(input: {
    bucket: string;
  }): Promise<{ statusCode: number }> {
    return this.client.headBucket(input);
  }

  async getBucketInfo(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketInfoResult> {
    return this.client.getBucketInfo(input);
  }

  async getBucketVersioning(input: {
    bucket: string;
  }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }> {
    return this.client.getBucketVersioning(input);
  }

  async getBucketAcl(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketAclResult> {
    return this.client.getBucketAcl(input);
  }

  async getBucketPolicy(input: {
    bucket: string;
  }): Promise<TosReadonlyBucketPolicyResult> {
    return this.client.getBucketPolicy(input);
  }

  async getPublicAccessBlock(input: {
    bucket: string;
  }): Promise<TosReadonlyPublicAccessBlockResult> {
    return this.client.getPublicAccessBlock(input);
  }

  async listObjectVersions(input: {
    prefix: string;
  }): Promise<{
    statusCode: number;
    isComplete: boolean;
    versions: Array<{
      key: string;
      versionId: string;
      isDeleteMarker: boolean;
    }>;
    errorCode?: string;
  }> {
    return this.client.listObjectVersions(input);
  }
}

export interface TosGoSandboxClients {
  qualification: TosGoSandboxClient;
  web: TosGoSandboxClient;
  worker: TosGoSandboxClient;
}

export interface TosGoSandboxClientsHandle {
  process: TosGoSandboxProcess;
  clients: TosGoSandboxClients;
}

export interface TosGoReadonlySandboxClientsHandle {
  process: TosGoSandboxProcess;
  clients: TosReadonlySandboxClients;
}

export async function createTosGoSandboxClients(
  rawOptions: TosGoSandboxProcessOptions,
): Promise<TosGoSandboxClientsHandle> {
  const endpoint = validateEndpoint(
    rawOptions.endpoint,
    rawOptions.environment,
  );
  const options: TosGoSandboxProcessOptions = {
    ...rawOptions,
    endpoint,
    maxBodyBytes: rawOptions.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    maxFrameBytes:
      rawOptions.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
  };
  const process = await TosGoSandboxProcess.start(options);
  return {
    process,
    clients: {
      qualification: new TosGoSandboxClient(
        process,
        options,
        "qualification",
      ),
      web: new TosGoSandboxClient(process, options, "web"),
      worker: new TosGoSandboxClient(process, options, "worker"),
    },
  };
}

export async function createTosGoReadonlySandboxClients(
  rawOptions: TosGoSandboxProcessOptions,
): Promise<TosGoReadonlySandboxClientsHandle> {
  const handle = await createTosGoSandboxClients(rawOptions);
  return {
    process: handle.process,
    clients: {
      qualification: new TosGoReadonlySandboxClient(
        handle.clients.qualification,
      ),
      web: new TosGoReadonlySandboxClient(
        handle.clients.web,
      ),
      worker: new TosGoReadonlySandboxClient(
        handle.clients.worker,
      ),
    },
  };
}

export function computeTosGoSandboxBinarySha256(
  bytes: Buffer,
): string {
  return sha256(bytes);
}
