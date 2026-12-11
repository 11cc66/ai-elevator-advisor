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
];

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
    forbiddenDatabaseNames:
      source.R3_FORBIDDEN_DATABASES?.trim()
        ? source.R3_FORBIDDEN_DATABASES.split(",")
            .map((value) => value.trim())
            .filter(Boolean)
        : DEFAULT_FORBIDDEN_DATABASES,
    expectedWebRole:
      source.R3_EXPECTED_WORKER_ROLE?.trim() ||
      "elevator_worker_runtime_v2",
    expectedWorkerRole:
      source.R3_EXPECTED_WORKER_ROLE?.trim() ||
      "elevator_worker_runtime_v2",
    ephemeralDatabasePrefix:
      source.R3_EPHEMERAL_DATABASE_PREFIX?.trim() ||
      "elevator_provider_r3_",
  };
}

export function assertFaultInjectionTargetResult(
  config: FaultInjectionTargetConfig,
  result: Awaited<ReturnType<typeof verifyTriRoleTarget>>,
): FaultInjectionPreflightResult {
  if (
    !config.expectedDatabaseName.startsWith(
      config.ephemeralDatabasePrefix,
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
    result.worker.databaseRole !== config.expectedWorkerRole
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
