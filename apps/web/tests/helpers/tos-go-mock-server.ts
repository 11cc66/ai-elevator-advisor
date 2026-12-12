import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

type Role = "qualification" | "web" | "worker" | "unknown";

type StoredVersion = {
  key: string;
  versionId: string;
  body: Buffer;
  isDeleteMarker: boolean;
  operationIdentity: string | null;
  writeRequestId: string;
  reads: Array<{
    requestId: string;
    versionId: string;
    sizeBytes: string;
    checksumSha256: string;
  }>;
};

type RequestRecord = {
  role: Role;
  method: string;
  url: string;
  remoteAddress: string | undefined;
  ifNoneMatch: string | undefined;
  contentLength: string | undefined;
};

type BarrierState = {
  arrivals: number;
  release: (() => void) | null;
};

const ACCESS_KEYS: Record<Exclude<Role, "unknown">, string> = {
  qualification: "FAKE_QUALIFICATION_ACCESS_KEY",
  web: "FAKE_WEB_ACCESS_KEY",
  worker: "FAKE_WORKER_ACCESS_KEY",
};

function digest(body: Buffer): string {
  return createHash("sha256").update(body).digest("hex");
}

export class TosGoMockServer {
  private server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private readonly versions = new Map<string, StoredVersion[]>();
  private readonly barriers = new Map<string, BarrierState>();
  private readonly requestsValue: RequestRecord[] = [];
  private sequence = 0;
  private overlap = false;

  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  async close(): Promise<void> {
    for (const barrier of this.barriers.values()) {
      barrier.release?.();
    }
    this.barriers.clear();
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  get requests(): readonly RequestRecord[] {
    return this.requestsValue;
  }

  get overlapObserved(): boolean {
    return this.overlap;
  }

  seedVersion(input: {
    key: string;
    body: Buffer;
    operationIdentity?: string | null;
    isDeleteMarker?: boolean;
  }): StoredVersion {
    this.sequence += 1;
    const version: StoredVersion = {
      key: input.key,
      versionId: `GO-MOCK-VERSION-${this.sequence}`,
      body: Buffer.from(input.body),
      isDeleteMarker: input.isDeleteMarker ?? false,
      operationIdentity: input.operationIdentity ?? null,
      writeRequestId: `go-mock-write-${this.sequence}`,
      reads: [],
    };
    const existing = this.versions.get(input.key) ?? [];
    this.versions.set(input.key, [...existing, version]);
    return version;
  }

  private roleFor(request: IncomingMessage): Role {
    const authorization = request.headers.authorization ?? "";
    for (const [role, key] of Object.entries(ACCESS_KEYS)) {
      if (authorization.includes(`Credential=${key}/`)) {
        return role as Role;
      }
    }
    return "unknown";
  }

  private record(
    request: IncomingMessage,
    role: Role,
  ): void {
    this.requestsValue.push({
      role,
      method: request.method ?? "",
      url: request.url ?? "",
      remoteAddress: request.socket.remoteAddress,
      ifNoneMatch:
        typeof request.headers["if-none-match"] === "string"
          ? request.headers["if-none-match"]
          : undefined,
      contentLength:
        typeof request.headers["content-length"] === "string"
          ? request.headers["content-length"]
          : undefined,
    });
  }

  private async barrier(key: string): Promise<void> {
    const current = this.barriers.get(key);
    if (!current) {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.barriers.set(key, {
        arrivals: 1,
        release,
      });
      await Promise.race([
        wait,
        new Promise<void>((resolve) => {
          setTimeout(resolve, 2_000).unref();
        }),
      ]);
      return;
    }
    current.arrivals += 1;
    if (current.arrivals === 2) {
      this.overlap = true;
      current.release?.();
      this.barriers.delete(key);
    }
  }

  private async readBody(request: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  private error(
    response: ServerResponse,
    status: number,
    code: string,
  ): void {
    const requestId = `go-mock-error-${status}-${++this.sequence}`;
    const body = Buffer.from(
      JSON.stringify({
        Code: code,
        Message: "synthetic",
        RequestId: requestId,
      }),
    );
    response.writeHead(status, {
      "content-type": "application/json",
      "content-length": String(body.byteLength),
      "x-tos-request-id": requestId,
    });
    response.end(body);
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const role = this.roleFor(request);
    this.record(request, role);
    if (role === "unknown") {
      this.error(response, 403, "AccessDenied");
      return;
    }
    const parsed = new URL(
      request.url ?? "/",
      "http://127.0.0.1",
    );
    const decodedPath = decodeURIComponent(parsed.pathname);
    const parts = decodedPath.replace(/^\/+/, "").split("/");
    const bucket = parts[0] ?? "";
    const key = parts.slice(1).join("/");

    if (request.method === "HEAD" && key === "") {
      response.writeHead(200, {
        "x-tos-request-id": `go-mock-head-bucket-${++this.sequence}`,
      });
      response.end();
      return;
    }
    if (
      request.method === "GET" &&
      key === "" &&
      parsed.searchParams.has("versioning")
    ) {
      const body = Buffer.from(
        JSON.stringify({ Status: "Enabled" }),
      );
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(body.byteLength),
        "x-tos-request-id": `go-mock-versioning-${++this.sequence}`,
      });
      response.end(body);
      return;
    }
    if (
      request.method === "GET" &&
      key === "" &&
      parsed.searchParams.has("acl")
    ) {
      const body = Buffer.from(
        JSON.stringify({
          Owner: {
            ID: "mock-owner",
            DisplayName: "mock-owner",
          },
          Grants: [],
        }),
      );
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(body.byteLength),
        "x-tos-request-id": `go-mock-acl-${++this.sequence}`,
      });
      response.end(body);
      return;
    }
    if (
      request.method === "GET" &&
      key === "" &&
      parsed.searchParams.has("versions")
    ) {
      if (role === "worker") {
        this.error(response, 403, "AccessDenied");
        return;
      }
      this.listVersions(parsed, response, bucket);
      return;
    }
    if (request.method === "DELETE") {
      this.error(response, 403, "AccessDenied");
      return;
    }

    if (request.method === "PUT") {
      if (role === "worker") {
        this.error(response, 403, "AccessDenied");
        return;
      }
      const body = await this.readBody(request);
      if (key.includes("/concurrent/")) {
        await this.barrier(`${bucket}/${key}`);
      }
      const existing = this.versions.get(key) ?? [];
      if (
        request.headers["if-none-match"] === "*" &&
        existing.some((version) => !version.isDeleteMarker)
      ) {
        this.error(response, 412, "PreconditionFailed");
        return;
      }
      const operationIdentity =
        typeof request.headers[
          "x-tos-meta-sandbox-operation-id"
        ] === "string"
          ? String(
              request.headers[
                "x-tos-meta-sandbox-operation-id"
              ],
            )
          : null;
      const version = this.seedVersion({
        key,
        body,
        operationIdentity,
      });
      if (
        request.headers["x-tos-meta-sandbox-drop-response"] ===
        "true"
      ) {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, {
        "x-tos-version-id": version.versionId,
        "x-tos-request-id": version.writeRequestId,
        "x-tos-hash-crc64ecma": "0",
        "content-length": "0",
      });
      response.end();
      return;
    }

    if (request.method === "HEAD") {
      const versionId = parsed.searchParams.get("versionId");
      const version = (this.versions.get(key) ?? []).find(
        (item) => item.versionId === versionId,
      );
      if (!version) {
        this.error(response, 404, "NoSuchKey");
        return;
      }
      const headers: Record<string, string> = {
        "content-length": "0",
        "x-tos-version-id": version.versionId,
        "x-tos-request-id": `go-mock-head-object-${++this.sequence}`,
      };
      if (version.operationIdentity) {
        headers["x-tos-meta-sandbox-operation-id"] =
          version.operationIdentity;
        headers["x-tos-meta-sandbox-object-key"] = key;
        headers["x-tos-meta-sandbox-write-request-id"] =
          version.writeRequestId;
        headers["x-tos-meta-sandbox-write-version-id"] =
          version.versionId;
      }
      const exactReadRequestId =
        typeof request.headers[
          "x-sandbox-exact-read-request-id"
        ] === "string"
          ? String(
              request.headers[
                "x-sandbox-exact-read-request-id"
              ],
            )
          : "";
      const exactRead =
        version.reads.find(
          (read) => read.requestId === exactReadRequestId,
        ) ?? version.reads.at(-1);
      if (exactRead) {
        headers["x-tos-meta-sandbox-exact-read-request-id"] =
          exactRead.requestId;
        headers["x-tos-meta-sandbox-exact-read-version-id"] =
          exactRead.versionId;
        headers["x-tos-meta-sandbox-exact-read-size-bytes"] =
          exactRead.sizeBytes;
        headers["x-tos-meta-sandbox-exact-read-checksum-sha256"] =
          exactRead.checksumSha256;
      }
      response.writeHead(200, headers);
      response.end();
      return;
    }

    if (request.method === "GET") {
      const versionId = parsed.searchParams.get("versionId");
      const version = (this.versions.get(key) ?? []).find(
        (item) => item.versionId === versionId,
      );
      if (!version) {
        this.error(response, 404, "NoSuchKey");
        return;
      }
      if (key.endsWith("redirect.pdf")) {
        response.writeHead(302, {
          location: `/${bucket}/${key}?versionId=${encodeURIComponent(version.versionId)}&followed=1`,
          "x-tos-version-id": version.versionId,
          "x-tos-request-id": `go-mock-redirect-${++this.sequence}`,
        });
        response.end();
        return;
      }
      if (key.endsWith("download-declared-over.pdf")) {
        response.writeHead(200, {
          "content-length": String(20 * 1024 * 1024 + 1),
          "x-tos-version-id": version.versionId,
          "x-tos-request-id": `go-mock-get-${++this.sequence}`,
        });
        response.end();
        return;
      }
      if (key.endsWith("download-chunked-over.pdf")) {
        response.writeHead(200, {
          "x-tos-version-id": version.versionId,
          "x-tos-request-id": `go-mock-get-${++this.sequence}`,
        });
        response.flushHeaders();
        const chunk = Buffer.alloc(1024 * 1024, 7);
        for (let i = 0; i < 21; i += 1) {
          response.write(chunk);
        }
        response.end();
        return;
      }
      if (key.endsWith("download-early-disconnect.pdf")) {
        response.writeHead(200, {
          "content-length": String(10 * 1024 * 1024),
          "x-tos-version-id": version.versionId,
          "x-tos-request-id": `go-mock-get-${++this.sequence}`,
        });
        response.write(Buffer.alloc(1024 * 1024, 9));
        response.flushHeaders();
        setTimeout(() => request.socket.destroy(), 10).unref();
        return;
      }
      const requestId = `go-mock-read-${++this.sequence}`;
      version.reads.push({
        requestId,
        versionId: version.versionId,
        sizeBytes: String(version.body.byteLength),
        checksumSha256: digest(version.body),
      });
      response.writeHead(200, {
        "content-type": "application/pdf",
        "content-length": String(version.body.byteLength),
        "x-tos-version-id": version.versionId,
        "x-tos-request-id": requestId,
      });
      response.end(version.body);
      return;
    }

    this.error(response, 405, "MethodNotAllowed");
  }

  private listVersions(
    parsed: URL,
    response: ServerResponse,
    bucket: string,
  ): void {
    const prefix = parsed.searchParams.get("prefix") ?? "";
    const keyMarker = parsed.searchParams.get("key-marker") ?? "";
    const versionMarker =
      parsed.searchParams.get("version-id-marker") ?? "";
    const all = [...this.versions.values()]
      .flat()
      .filter((version) => version.key.startsWith(prefix))
      .sort((left, right) =>
        left.key === right.key
          ? left.versionId.localeCompare(right.versionId)
          : left.key.localeCompare(right.key),
      );
    let start = 0;
    if (keyMarker || versionMarker) {
      const markerIndex = all.findIndex(
        (version) =>
          version.key === keyMarker &&
          version.versionId === versionMarker,
      );
      start = markerIndex >= 0 ? markerIndex + 1 : 0;
    }
    const paginated =
      prefix.includes("/pagination/") ||
      prefix.includes("/incomplete/");
    const pageSize = paginated ? 1 : Math.max(all.length, 1);
    const page = all.slice(start, start + pageSize);
    const hasMore = start + page.length < all.length;
    const incomplete = prefix.includes("/incomplete/");
    const last = page.at(-1);
    const truncated = hasMore;
    const versions = page
      .filter((version) => !version.isDeleteMarker)
      .map((version) => ({
        Key: version.key,
        VersionId: version.versionId,
        IsLatest: true,
        Size: version.body.byteLength,
        ETag: `"${digest(version.body).slice(0, 16)}"`,
        StorageClass: "STANDARD",
      }));
    const deleteMarkers = page
      .filter((version) => version.isDeleteMarker)
      .map((version) => ({
        Key: version.key,
        VersionId: version.versionId,
        IsLatest: false,
      }));
    const nextMarkers =
      truncated && !incomplete && last
        ? {
            NextKeyMarker: last.key,
            NextVersionIdMarker: last.versionId,
          }
        : {};
    const body = Buffer.from(
      JSON.stringify({
        Name: bucket,
        Prefix: prefix,
        KeyMarker: keyMarker,
        VersionIdMarker: versionMarker,
        MaxKeys: pageSize,
        IsTruncated: truncated,
        ...nextMarkers,
        Versions: versions,
        DeleteMarkers: deleteMarkers,
      }),
    );
    response.writeHead(200, {
      "content-type": "application/json",
      "content-length": String(body.byteLength),
      "x-tos-request-id": `go-mock-list-${++this.sequence}`,
    });
    response.end(body);
  }
}
