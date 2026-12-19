import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { archiveWebSourceMaps } from "../scripts/p13-build/archive-web-source-maps";

let appDirectory = "";
let releaseId = "";
let releaseRoot = "";
let quarantineRoot = "";

beforeEach(async () => {
  appDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "elevator-source-map-archive-"),
  );
  releaseId = "release-source-map-test";
  releaseRoot = path.join(
    appDirectory,
    ".p13-releases",
    releaseId,
  );
  quarantineRoot = path.join(
    appDirectory,
    ".p13-source-map-quarantine",
    releaseId,
  );
  await fs.mkdir(releaseRoot, { recursive: true });
});

afterEach(async () => {
  await fs.rm(appDirectory, { recursive: true, force: true });
});

describe("Web source map quarantine", () => {
  it("moves maps outside the release while preserving executable files", async () => {
    await fs.mkdir(path.join(releaseRoot, "server", "nested"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(releaseRoot, "server", "app.js"),
      "console.log('release');\n",
    );
    await fs.writeFile(
      path.join(releaseRoot, "server", "app.js.map"),
      "{\"source\":\"app.ts\"}\n",
    );
    await fs.writeFile(
      path.join(releaseRoot, "server", "nested", "chunk.js.map"),
      "{\"source\":\"chunk.ts\"}\n",
    );

    const result = await archiveWebSourceMaps({
      appDirectory,
      releaseId,
      releaseRoot,
      quarantineRoot,
    });

    expect(result).toMatchObject({
      quarantineRoot,
      fileCount: 2,
    });
    await expect(
      fs.access(path.join(releaseRoot, "server", "app.js.map")),
    ).rejects.toBeDefined();
    await expect(
      fs.access(
        path.join(releaseRoot, "server", "nested", "chunk.js.map"),
      ),
    ).rejects.toBeDefined();
    await expect(
      fs.access(path.join(releaseRoot, "server", "app.js")),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(quarantineRoot, "server", "app.js.map")),
    ).resolves.toBeUndefined();
    await expect(
      fs.access(
        path.join(quarantineRoot, "server", "nested", "chunk.js.map"),
      ),
    ).resolves.toBeUndefined();

    const manifest = JSON.parse(
      await fs.readFile(
        path.join(
          quarantineRoot,
          "source-map-quarantine-manifest.json",
        ),
        "utf8",
      ),
    ) as {
      releaseId: string;
      fileCount: number;
      files: Array<{ relativePath: string; sha256: string }>;
    };
    expect(manifest.releaseId).toBe(releaseId);
    expect(manifest.fileCount).toBe(2);
    expect(manifest.files.map((file) => file.relativePath)).toEqual([
      "server/app.js.map",
      "server/nested/chunk.js.map",
    ]);
    expect(
      manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)),
    ).toBe(true);
  });

  it("does not overwrite an existing quarantine target", async () => {
    await fs.writeFile(
      path.join(releaseRoot, "app.js.map"),
      "{\"source\":\"app.ts\"}\n",
    );
    await fs.mkdir(quarantineRoot, { recursive: true });

    await expect(
      archiveWebSourceMaps({
        appDirectory,
        releaseId,
        releaseRoot,
        quarantineRoot,
      }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    await expect(
      fs.access(path.join(releaseRoot, "app.js.map")),
    ).resolves.toBeUndefined();
  });

  it("leaves release roots without source maps unchanged", async () => {
    await fs.writeFile(
      path.join(releaseRoot, "app.js"),
      "console.log('release');\n",
    );

    await expect(
      archiveWebSourceMaps({
        appDirectory,
        releaseId,
        releaseRoot,
        quarantineRoot,
      }),
    ).resolves.toBeNull();
    await expect(fs.access(quarantineRoot)).rejects.toBeDefined();
  });
});
