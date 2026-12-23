import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readWorkerEnv } from "../src/config.js";

const productionEnvironment = {
  NODE_ENV: "production",
  DATABASE_URL:
    "postgresql://elevator_worker_login_v2:test@db.invalid/elevator",
  MAINTENANCE_DATABASE_URL:
    "postgresql://elevator_maintenance_login_v2:test@db.invalid/elevator",
  PGBOSS_MANAGED_EXTERNALLY: "true",
};

describe("formal Worker runtime identity", () => {
  it("requires distinct Worker and Maintenance production URLs", () => {
    expect(() =>
      readWorkerEnv({
        ...productionEnvironment,
        MAINTENANCE_DATABASE_URL: undefined,
      }),
    ).toThrow("MAINTENANCE_DATABASE_URL");

    expect(() =>
      readWorkerEnv({
        ...productionEnvironment,
        MAINTENANCE_DATABASE_URL:
          productionEnvironment.DATABASE_URL,
      }),
    ).toThrow("MAINTENANCE_DATABASE_URL");

    const env = readWorkerEnv(productionEnvironment);
    expect(env.MAINTENANCE_DATABASE_URL).toBe(
      productionEnvironment.MAINTENANCE_DATABASE_URL,
    );
  });

  it("requires external pg-boss management in production", () => {
    expect(() =>
      readWorkerEnv({
        ...productionEnvironment,
        PGBOSS_MANAGED_EXTERNALLY: "false",
      }),
    ).toThrow("PGBOSS_MANAGED_EXTERNALLY");
  });

  it("routes maintenance through the separate Prisma client", () => {
    const source = fs.readFileSync(
      fileURLToPath(new URL("../src/worker-entry.ts", import.meta.url)),
      "utf8",
    );
    const bootstrap = fs.readFileSync(
      fileURLToPath(
        new URL("../scripts/bootstrap-pgboss.ts", import.meta.url),
      ),
      "utf8",
    );
    const enqueue = fs.readFileSync(
      fileURLToPath(
        new URL(
          "../scripts/enqueue-maintenance-check.ts",
          import.meta.url,
        ),
      ),
      "utf8",
    );

    expect(source).toContain("maintenancePrisma");
    expect(source).toContain(
      "db: { url: env.MAINTENANCE_DATABASE_URL }",
    );
    expect(source).toContain(
      'migrate: env.PGBOSS_MANAGED_EXTERNALLY !== "true"',
    );
    expect(source).toContain("supervise: true");
    expect(bootstrap).toContain(
      "process.env.PGBOSS_INSTALL_DATABASE_URL",
    );
    expect(bootstrap).not.toContain(
      "process.env.MAINTENANCE_DATABASE_URL",
    );
    expect(bootstrap).not.toContain("process.env.DATABASE_URL");
    expect(enqueue).toContain("process.env.DATABASE_URL");
    expect(enqueue).not.toContain(
      "process.env.PGBOSS_INSTALL_DATABASE_URL",
    );
  });
});
