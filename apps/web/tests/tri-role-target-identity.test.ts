import { describe, expect, it } from "vitest";

import { TestDatabaseIdentityError } from "../scripts/test-db/guard";
import {
  validateTriRoleTargetConfig,
  type TriRoleTargetConfig,
} from "../scripts/test-db/verify-tri-role-target";

const marker = "a".repeat(64);

function config(
  overrides: Partial<TriRoleTargetConfig> = {},
): TriRoleTargetConfig {
  return {
    ownerDatabaseUrl:
      "postgresql://postgres@127.0.0.1:55440/elevator_tri_role_pass?schema=public",
    webDatabaseUrl:
      "postgresql://elevator_web@127.0.0.1:55440/elevator_tri_role_pass?schema=public",
    expectedDatabaseName: "elevator_tri_role_pass",
    expectedMarker: marker,
    forbiddenDatabaseNames: [
      "elevator_advisor",
      "elevator_advisor_test",
    ],
    ...overrides,
  };
}

function expectGuardCode(
  action: () => void,
  code: string,
): void {
  try {
    action();
    throw new Error("GUARD_DID_NOT_THROW");
  } catch (error) {
    expect(error).toBeInstanceOf(TestDatabaseIdentityError);
    expect((error as TestDatabaseIdentityError).code).toBe(code);
  }
}

describe("tri-role target identity preflight", () => {
  it("accepts owner and web roles targeting the same isolated database", () => {
    expect(() => validateTriRoleTargetConfig(config())).not.toThrow();
  });

  it("rejects web and owner pointing to different databases", () => {
    expectGuardCode(
      () =>
        validateTriRoleTargetConfig(
          config({
            webDatabaseUrl:
              "postgresql://elevator_web@127.0.0.1:55440/elevator_tri_role_other?schema=public",
          }),
        ),
      "WEB_OWNER_DATABASE_MISMATCH",
    );
  });

  it("rejects a synthetic shared database configuration", () => {
    expectGuardCode(
      () =>
        validateTriRoleTargetConfig(
          config({
            ownerDatabaseUrl:
              "postgresql://postgres@127.0.0.1:55440/elevator_advisor?schema=public",
            webDatabaseUrl:
              "postgresql://elevator_web@127.0.0.1:55440/elevator_advisor?schema=public",
            expectedDatabaseName: "elevator_advisor",
          }),
        ),
      "FORBIDDEN_DATABASE_TARGET",
    );
  });

  it("rejects a missing or weak isolation marker", () => {
    expectGuardCode(
      () =>
        validateTriRoleTargetConfig(
          config({ expectedMarker: "short" }),
        ),
      "ISOLATION_MARKER_TOO_SHORT",
    );
  });
});
