import {
  TestDatabaseIdentityError,
} from "../../../scripts/test-db/guard";
import {
  validateTriRoleTargetConfig,
  verifyTriRoleTarget,
  type TriRoleTargetConfig,
} from "../../../scripts/test-db/verify-tri-role-target";

const DEFAULT_FORBIDDEN_DATABASES = [
  "elevator_advisor",
  "elevator_advisor_test",
  "elevator_merge57_r1_20261211",
  "elevator_provider_r1_20261211",
  "elevator_provider_r2_20261211",
  "elevator_provider_r3_20261211",
];
const FIXED_WORKER_ROLE = "elevator_worker_runtime_v2";
const FIXED_EPHEMERAL_PREFIX = "elevator_provider_r4_";

export interface FaultInjectionTargetConfig
  extends TriRoleTargetConfig {
  ephemeralDatabasePrefix: string;
}

export interface FaultInjectionPreflightResult {
  ownerDatabaseName: string;
  ownerRole: string;
  workerDatabaseName: string;
  workerRole: string;
  marker: string;
  targetKey: string;
}

function requiredEnv(
  source: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = source[name]?.trim();
  if (!value) {
    throw new TestDatabaseIdentityError(`MISSING_${name}`);
  }
  return value;
}

export function readFaultInjectionTargetConfig(
  source: NodeJS.ProcessEnv = process.env,
): FaultInjectionTargetConfig {
  const attemptedWorkerRole =
    source.R3_EXPECTED_WORKER_ROLE?.trim();
  if (
    attemptedWorkerRole &&
    attemptedWorkerRole !== FIXED_WORKER_ROLE
  ) {
    throw new TestDatabaseIdentityError(
      "WORKER_ROLE_OVERRIDE_FORBIDDEN",
    );
  }
  const attemptedPrefix =
    source.R3_EPHEMERAL_DATABASE_PREFIX?.trim();
  if (
    attemptedPrefix &&
    attemptedPrefix !== FIXED_EPHEMERAL_PREFIX
  ) {
    throw new TestDatabaseIdentityError(
      "EPHEMERAL_PREFIX_OVERRIDE_FORBIDDEN",
    );
  }
  const workerDatabaseUrl = requiredEnv(
    source,
    "R3_WORKER_DATABASE_URL",
  );
  return {
    ownerDatabaseUrl: requiredEnv(
      source,
      "R3_OWNER_DATABASE_URL",
    ),
    webDatabaseUrl: workerDatabaseUrl,
    workerDatabaseUrl,
    expectedDatabaseName: requiredEnv(
      source,
      "R3_EXPECTED_DATABASE_NAME",
    ),
    expectedMarker: requiredEnv(
      source,
      "R3_ISOLATION_MARKER",
    ),
    forbiddenDatabaseNames: [
      ...DEFAULT_FORBIDDEN_DATABASES,
      ...(source.R3_FORBIDDEN_DATABASES?.split(",") ?? [])
        .map((value) => value.trim())
        .filter(Boolean),
    ],
    expectedWebRole: FIXED_WORKER_ROLE,
    expectedWorkerRole: FIXED_WORKER_ROLE,
    ephemeralDatabasePrefix: FIXED_EPHEMERAL_PREFIX,
  };
}

export function assertFaultInjectionTargetResult(
  config: FaultInjectionTargetConfig,
  result: Awaited<ReturnType<typeof verifyTriRoleTarget>>,
): FaultInjectionPreflightResult {
  if (
    !config.expectedDatabaseName.startsWith(
      FIXED_EPHEMERAL_PREFIX,
    )
  ) {
    throw new TestDatabaseIdentityError(
      "DATABASE_NAME_NOT_EPHEMERAL",
    );
  }
  if (
    result.owner.databaseName !== config.expectedDatabaseName ||
    result.worker?.databaseName !== config.expectedDatabaseName
  ) {
    throw new TestDatabaseIdentityError(
      "RUNTIME_DATABASE_TARGET_MISMATCH",
    );
  }
  if (
    result.worker.databaseRole !== FIXED_WORKER_ROLE
  ) {
    throw new TestDatabaseIdentityError(
      "WORKER_RUNTIME_ROLE_MISMATCH",
    );
  }
  return {
    ownerDatabaseName: result.owner.databaseName,
    ownerRole: result.owner.databaseRole,
    workerDatabaseName: result.worker.databaseName,
    workerRole: result.worker.databaseRole,
    marker: result.owner.marker ?? "",
    targetKey: result.targetKey,
  };
}

export async function preflightFaultInjectionTarget(
  config: FaultInjectionTargetConfig,
  verify: typeof verifyTriRoleTarget = verifyTriRoleTarget,
): Promise<FaultInjectionPreflightResult> {
  validateTriRoleTargetConfig(config);
  const result = await verify(config);
  return assertFaultInjectionTargetResult(config, result);
}

export function formatFaultInjectionPreflight(
  result: FaultInjectionPreflightResult,
): string {
  return JSON.stringify({
    event: "r3_fault_injection_target_verified",
    ownerDatabaseName: result.ownerDatabaseName,
    ownerRole: result.ownerRole,
    workerDatabaseName: result.workerDatabaseName,
    workerRole: result.workerRole,
    markerVerified: result.marker.length >= 32,
    targetKey: result.targetKey,
  });
}
