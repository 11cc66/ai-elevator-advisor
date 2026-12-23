import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface ArchivedSourceMap {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export interface SourceMapArchive {
  quarantineRoot: string;
  fileCount: number;
  totalBytes: number;
  files: readonly ArchivedSourceMap[];
}

interface ArchiveWebSourceMapsInput {
  appDirectory: string;
  releaseId: string;
  releaseRoot: string;
  quarantineRoot: string;
}

function normalizeRelativePath(root: string, filePath: string): string {
  return path.relative(root, filePath).replaceAll("\\", "/");
}

async function collectMapFiles(
  root: string,
  currentDirectory = root,
): Promise<string[]> {
  const entries = await fs.readdir(currentDirectory, {
    withFileTypes: true,
  });
  const files: string[] = [];

  for (const entry of entries) {
    const absolutePath = path.join(currentDirectory, entry.name);
    const stats = await fs.lstat(absolutePath);
    if (stats.isSymbolicLink()) {
      // Runtime dependency links remain in place for the full release gate.
      continue;
    }
    if (stats.isDirectory()) {
      files.push(...(await collectMapFiles(root, absolutePath)));
      continue;
    }
    if (!stats.isFile()) {
      throw new Error("SOURCE_MAP_ARCHIVE_SPECIAL_FILE_FORBIDDEN");
    }
    if (path.extname(entry.name).toLowerCase() === ".map") {
      files.push(absolutePath);
    }
  }

  return files.sort((left, right) => left.localeCompare(right));
}

export async function archiveWebSourceMaps(
  input: ArchiveWebSourceMapsInput,
): Promise<SourceMapArchive | null> {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(input.releaseId)) {
    throw new Error("SOURCE_MAP_ARCHIVE_RELEASE_ID_INVALID");
  }

  const appDirectory = path.resolve(input.appDirectory);
  const releaseRoot = path.resolve(input.releaseRoot);
  const quarantineRoot = path.resolve(input.quarantineRoot);
  const expectedReleaseRoot = path.join(
    appDirectory,
    ".p13-releases",
    input.releaseId,
  );
  const expectedQuarantineRoot = path.join(
    appDirectory,
    ".p13-source-map-quarantine",
    input.releaseId,
  );

  if (releaseRoot !== expectedReleaseRoot) {
    throw new Error("SOURCE_MAP_ARCHIVE_RELEASE_ROOT_INVALID");
  }
  if (quarantineRoot !== expectedQuarantineRoot) {
    throw new Error("SOURCE_MAP_ARCHIVE_QUARANTINE_ROOT_INVALID");
  }

  const releaseStats = await fs.lstat(releaseRoot);
  if (releaseStats.isSymbolicLink() || !releaseStats.isDirectory()) {
    throw new Error("SOURCE_MAP_ARCHIVE_RELEASE_ROOT_INVALID");
  }

  const maps = await collectMapFiles(releaseRoot);
  if (maps.length === 0) {
    return null;
  }

  await fs.mkdir(path.dirname(quarantineRoot), { recursive: true });
  await fs.mkdir(quarantineRoot);

  const archived: ArchivedSourceMap[] = [];
  for (const sourcePath of maps) {
    const relativePath = normalizeRelativePath(releaseRoot, sourcePath);
    const contents = await fs.readFile(sourcePath);
    const targetPath = path.join(quarantineRoot, relativePath);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.rename(sourcePath, targetPath);
    archived.push({
      relativePath,
      sizeBytes: contents.byteLength,
      sha256: createHash("sha256").update(contents).digest("hex"),
    });
  }

  const archive = {
    version: 1,
    releaseId: input.releaseId,
    fileCount: archived.length,
    totalBytes: archived.reduce(
      (total, file) => total + file.sizeBytes,
      0,
    ),
    files: archived,
  } as const;
  await fs.writeFile(
    path.join(quarantineRoot, "source-map-quarantine-manifest.json"),
    `${JSON.stringify(archive, null, 2)}\n`,
    {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    },
  );

  return {
    quarantineRoot,
    fileCount: archive.fileCount,
    totalBytes: archive.totalBytes,
    files: archived,
  };
}
