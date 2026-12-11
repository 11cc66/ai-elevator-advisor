import { describe, expect, it, vi } from "vitest";

import {
  TestDatabaseIdentityError,
} from "../scripts/test-db/guard";
import {
  readFaultInjectionTargetConfig,
  assertFaultInjectionTargetResult,
  preflightFaultInjectionTarget,
  type FaultInjectionTargetConfig,
} from "./integration-db/fault-injection/target-preflight";

const databaseName = "elevator_provider_r3_fixture_20261211";
const marker =
  "elevator_provider_r3_fixture_isolation_1234567890abcdef";

function config(
  overrides: Partial<FaultInjectionTargetConfig> = {},
): FaultInjectionTargetConfig {
  const worker =
    `postgresql://elevator_worker_login_v2@127.0.0.1:55447/` +
    `${databaseName}?schema=public`;
  return {
    ownerDatabaseUrl:
      `postgresql://temp_superuser@127.0.0.1:55447/` +
      `${databaseName}?schema=public`,
    webDatabaseUrl: worker,
    workerDatabaseUrl: worker,
    expectedDatabaseName: databaseName,
    expectedMarker: marker,
    forbiddenDatabaseNames: [
      "elevator_advisor",
      "elevator_provider_r2_20261211",
    ],
    expectedWebRole: "elevator_worker_runtime_v2",
    expectedWorkerRole: "elevator_worker_runtime_v2",
    ephemeralDatabasePrefix: "elevator_provider_r3_",
    ...overrides,
  };
}

function fakeVerification(input: {
  ownerDatabase?: string;
  workerDatabase?: string;
  workerRole?: string;
  marker?: string;
}) {
  return async () => ({
    owner: {
      databaseName: input.ownerDatabase ?? databaseName,
      databaseRole: "temp_superuser",
      marker: input.marker ?? marker,
    },
    web: {
      databaseName: input.workerDatabase ?? databaseName,
      databaseRole: input.workerRole ?? "elevator_worker_runtime_v2",
      marker: input.marker ?? marker,
    },
    worker: {
      databaseName: input.workerDatabase ?? databaseName,
      databaseRole: input.workerRole ?? "elevator_worker_runtime_v2",
      marker: input.marker ?? marker,
    },
    targetKey: `fixture|${databaseName}`,
  });
}

describe("R3 fault-injection database preflight", () => {
  it("rejects a forbidden or non-ephemeral target database", async () => {
    const verify = vi.fn();
    await expect(
      preflightFaultInjectionTarget(
        config({ expectedDatabaseName: "elevator_advisor" }),
        verify,
      ),
    ).rejects.toBeInstanceOf(TestDatabaseIdentityError);
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects owner/worker database target mismatch", async () => {
    const invalid = config();
    const workerDatabaseUrl = invalid.workerDatabaseUrl;
    if (!workerDatabaseUrl) {
      throw new Error("EXPECTED_WORKER_DATABASE_URL");
    }
    invalid.workerDatabaseUrl = workerDatabaseUrl.replace(
      databaseName,
      "elevator_provider_r3_other_20261211",
    );
    const verify = vi.fn();
    await expect(
      preflightFaultInjectionTarget(invalid, verify),
    ).rejects.toBeInstanceOf(TestDatabaseIdentityError);
    expect(verify).not.toHaveBeenCalled();
  });

  it("rejects the wrong Worker runtime role", async () => {
    const invalid = config();
    const verify = fakeVerification({
      workerRole: "elevator_web_runtime_v2",
    });
    await expect(
      preflightFaultInjectionTarget(invalid, verify),
    ).rejects.toMatchObject({
      code: "WORKER_RUNTIME_ROLE_MISMATCH",
    });
  });

  it("rejects missing marker configuration before any writer runs", () => {
    expect(() =>
      readFaultInjectionTargetConfig({
        NODE_ENV: "test",
        R3_OWNER_DATABASE_URL:
          `postgresql://temp_superuser@127.0.0.1:55447/` +
          `${databaseName}?schema=public`,
        R3_WORKER_DATABASE_URL:
          `postgresql://elevator_worker_login_v2@127.0.0.1:55447/` +
          `${databaseName}?schema=public`,
        R3_EXPECTED_DATABASE_NAME: databaseName,
      }),
    ).toThrow(TestDatabaseIdentityError);
  });

  it("propagates marker mismatch before any writer runs", async () => {
    const verify = async () => {
      throw new TestDatabaseIdentityError("OWNER_MARKER_MISMATCH");
    };
    await expect(
      preflightFaultInjectionTarget(config(), verify),
    ).rejects.toMatchObject({
      code: "OWNER_MARKER_MISMATCH",
    });
  });

  it("accepts matching read-only database contexts", () => {
    const result = assertFaultInjectionTargetResult(
      config(),
      {
        owner: {
          databaseName,
          databaseRole: "temp_superuser",
          marker,
        },
        web: {
          databaseName,
          databaseRole: "elevator_worker_runtime_v2",
          marker,
        },
        worker: {
          databaseName,
          databaseRole: "elevator_worker_runtime_v2",
          marker,
        },
        targetKey: `fixture|${databaseName}`,
      } as Awaited<ReturnType<typeof import("../scripts/test-db/verify-tri-role-target").verifyTriRoleTarget>>,
    );
    expect(result).toMatchObject({
      ownerDatabaseName: databaseName,
      workerDatabaseName: databaseName,
      workerRole: "elevator_worker_runtime_v2",
    });
  });
});
