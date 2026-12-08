import { PrismaClient } from "@prisma/client";
import { pathToFileURL } from "node:url";

import { TestDatabaseIdentityError } from "./guard.js";

export interface TriRoleTargetConfig {
  ownerDatabaseUrl: string;
  webDatabaseUrl: string;
  expectedDatabaseName: string;
  expectedMarker: string;
  forbiddenDatabaseNames: string[];
}

interface DatabaseContext {
  databaseName: string;
  databaseRole: string;
  marker: string | null;
}

function parseDatabaseTarget(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TestDatabaseIdentityError(`${field}_URL_INVALID`);
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new TestDatabaseIdentityError(`${field}_URL_INVALID`);
  }
  if (!url.hostname || !url.pathname.slice(1)) {
    throw new TestDatabaseIdentityError(`${field}_TARGET_MISSING`);
  }
  return url;
}

function targetKey(url: URL): string {
  return [
    url.hostname.toLowerCase(),
    url.port || "5432",
    decodeURIComponent(url.pathname.slice(1)),
  ].join("|");
}

export function validateTriRoleTargetConfig(
  config: TriRoleTargetConfig,
): void {
  if (config.expectedMarker.trim().length < 32) {
    throw new TestDatabaseIdentityError("ISOLATION_MARKER_TOO_SHORT");
  }
  if (
    config.forbiddenDatabaseNames.includes(
      config.expectedDatabaseName,
    )
  ) {
    throw new TestDatabaseIdentityError("FORBIDDEN_DATABASE_TARGET");
  }

  const owner = parseDatabaseTarget(
    config.ownerDatabaseUrl,
    "OWNER_DATABASE",
  );
  const web = parseDatabaseTarget(
    config.webDatabaseUrl,
    "WEB_DATABASE",
  );
  const ownerDatabaseName = decodeURIComponent(
    owner.pathname.slice(1),
  );
  const webDatabaseName = decodeURIComponent(web.pathname.slice(1));

  if (targetKey(owner) !== targetKey(web)) {
    throw new TestDatabaseIdentityError(
      "WEB_OWNER_DATABASE_MISMATCH",
    );
  }
  if (
    ownerDatabaseName !== config.expectedDatabaseName ||
    webDatabaseName !== config.expectedDatabaseName
  ) {
    throw new TestDatabaseIdentityError(
      "EXPECTED_DATABASE_NAME_MISMATCH",
    );
  }
  if (
    config.forbiddenDatabaseNames.includes(ownerDatabaseName) ||
    config.forbiddenDatabaseNames.includes(webDatabaseName)
  ) {
    throw new TestDatabaseIdentityError("FORBIDDEN_DATABASE_TARGET");
  }
}

async function readDatabaseContext(
  databaseUrl: string,
  expectedMarker: string,
  label: "owner" | "web",
): Promise<DatabaseContext> {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  try {
    const contextRows = await prisma.$queryRaw<
      Array<{ databaseName: string; databaseRole: string }>
    >`
      SELECT
        current_database() AS "databaseName",
        current_user AS "databaseRole"
    `;
    const context = contextRows[0];
    if (!context) {
      throw new TestDatabaseIdentityError(
        `${label.toUpperCase()}_DATABASE_CONTEXT_UNAVAILABLE`,
      );
    }

    let marker: string | null = null;
    try {
      const markerRows = await prisma.$queryRaw<Array<{ value: unknown }>>`
        SELECT "value"
        FROM "system_metadata"
        WHERE "key" = 'test_database_marker'
        LIMIT 1
      `;
      marker =
        typeof markerRows[0]?.value === "string"
          ? markerRows[0].value
          : null;
    } catch {
      throw new TestDatabaseIdentityError(
        `${label.toUpperCase()}_MARKER_UNREADABLE`,
      );
    }

    if (marker !== expectedMarker) {
      throw new TestDatabaseIdentityError(
        `${label.toUpperCase()}_MARKER_MISMATCH`,
      );
    }

    return {
      databaseName: context.databaseName,
      databaseRole: context.databaseRole,
      marker,
    };
  } finally {
    await prisma.$disconnect();
  }
}

export async function verifyTriRoleTarget(
  config: TriRoleTargetConfig,
): Promise<{
  owner: DatabaseContext;
  web: DatabaseContext;
  targetKey: string;
}> {
  validateTriRoleTargetConfig(config);
  const web = await readDatabaseContext(
    config.webDatabaseUrl,
    config.expectedMarker,
    "web",
  );
  const owner = await readDatabaseContext(
    config.ownerDatabaseUrl,
    config.expectedMarker,
    "owner",
  );

  if (
    owner.databaseName !== config.expectedDatabaseName ||
    web.databaseName !== config.expectedDatabaseName ||
    owner.databaseName !== web.databaseName
  ) {
    throw new TestDatabaseIdentityError(
      "RUNTIME_DATABASE_TARGET_MISMATCH",
    );
  }

  return {
    owner,
    web,
    targetKey: `${owner.databaseName}|${targetKey(
      parseDatabaseTarget(config.ownerDatabaseUrl, "OWNER_DATABASE"),
    )}`,
  };
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new TestDatabaseIdentityError(
      `MISSING_${name}`,
    );
  }
  return value;
}

async function main(): Promise<void> {
  const config: TriRoleTargetConfig = {
    ownerDatabaseUrl: requiredEnv(
      "TRI_ROLE_OWNER_DATABASE_URL",
    ),
    webDatabaseUrl: requiredEnv("TRI_ROLE_WEB_DATABASE_URL"),
    expectedDatabaseName: requiredEnv(
      "TRI_ROLE_EXPECTED_DATABASE_NAME",
    ),
    expectedMarker: requiredEnv("TRI_ROLE_ISOLATION_MARKER"),
    forbiddenDatabaseNames: requiredEnv(
      "TRI_ROLE_FORBIDDEN_DATABASES",
    )
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  };
  validateTriRoleTargetConfig(config);
  const result = await verifyTriRoleTarget(config);

  console.log(
    JSON.stringify({
      event: "tri_role_database_target_verified",
      databaseName: result.owner.databaseName,
      ownerRole: result.owner.databaseRole,
      webRole: result.web.databaseRole,
      markerVerified: true,
      targetKey: result.targetKey,
    }),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    if (error instanceof TestDatabaseIdentityError) {
      console.error(`tri_role_target_guard_failed=${error.code}`);
    } else {
      console.error(
        `tri_role_target_guard_failed=${
          error instanceof Error ? error.name : "UnknownError"
        }`,
      );
    }
    process.exitCode = 1;
  });
}
