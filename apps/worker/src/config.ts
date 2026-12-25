import path from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadEnv } from "dotenv";
import { z } from "zod";

import { FILE_PROCESSING_RETRY_DEFAULTS } from "@elevator/contracts";

const packageDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const workerWorkspaceRoot = path.resolve(packageDirectory, "../..");

if (process.env.NODE_ENV !== "test") {
  loadEnv({ path: path.join(workerWorkspaceRoot, ".env") });
}

const workerEnvSchema = z.object({
  NODE_ENV: z.string().min(1).optional(),
  DATABASE_URL: z
    .string()
    .regex(
      /^postgres(?:ql)?:\/\//,
      "DATABASE_URL must use a PostgreSQL connection URL",
    ),
  MAINTENANCE_DATABASE_URL: z
    .string()
    .regex(
      /^postgres(?:ql)?:\/\//,
      "MAINTENANCE_DATABASE_URL must use a PostgreSQL connection URL",
    )
    .optional(),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  WORKER_QUEUE_NAME: z
    .string()
    .min(1)
    .max(100)
    .default("system-jobs"),
  PRIVATE_STORAGE_ROOT: z
    .string()
    .min(1)
    .default("storage/private"),
  FILE_ACCESS_MODE: z
    .enum(["enforce", "test"])
    .default("enforce"),
  PDF_MAX_PAGES: z.coerce.number().int().min(1).max(200).default(200),
  PDF_MAX_TEXT_CHARS: z.coerce
    .number()
    .int()
    .min(1)
    .max(2_000_000)
    .default(2_000_000),
  IMAGE_MAX_PIXELS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100_000_000)
    .default(40_000_000),
  IMAGE_OCR_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(120_000)
    .default(30_000),
  PDF_PARSE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(300_000)
    .default(60_000),
  FILE_PROCESSING_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .default(FILE_PROCESSING_RETRY_DEFAULTS.maxAttempts),
  FILE_PROCESSING_RETRY_DELAY_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(300)
    .default(FILE_PROCESSING_RETRY_DEFAULTS.retryDelaySeconds),
  FILE_PROCESSING_RETRY_MAX_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(3_600)
    .default(FILE_PROCESSING_RETRY_DEFAULTS.retryDelayMaxSeconds),
  FILE_PROCESSING_JOB_EXPIRE_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3_600)
    .default(FILE_PROCESSING_RETRY_DEFAULTS.jobExpireSeconds),
  FILE_PROCESSING_LEASE_MS: z.coerce
    .number()
    .int()
    .min(30_000)
    .max(600_000)
    .default(120_000),
  FILE_PROCESSING_LEASE_RENEW_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(300_000)
    .default(30_000),
  FILE_MAINTENANCE_LEASE_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(3_600_000)
    .default(300_000),
  FILE_MAINTENANCE_RENEW_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(1_800_000)
    .default(60_000),
  PGBOSS_MANAGED_EXTERNALLY: z
    .enum(["true", "false"])
    .default("false"),
  TEMP_RETENTION_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .default(3_600_000),
  TEST_DATABASE_NAME: z.string().optional(),
  TEST_DATABASE_ROLE: z.string().optional(),
  TEST_DATABASE_MARKER: z.string().optional(),
}).superRefine((value, context) => {
  if (
    value.FILE_PROCESSING_LEASE_RENEW_INTERVAL_MS >=
    value.FILE_PROCESSING_LEASE_MS
  ) {
    context.addIssue({
      code: "custom",
      path: ["FILE_PROCESSING_LEASE_RENEW_INTERVAL_MS"],
      message:
        "FILE_PROCESSING_LEASE_RENEW_INTERVAL_MS must be less than the lease",
    });
  }
  if (
    value.FILE_MAINTENANCE_RENEW_INTERVAL_MS >=
    value.FILE_MAINTENANCE_LEASE_MS
  ) {
    context.addIssue({
      code: "custom",
      path: ["FILE_MAINTENANCE_RENEW_INTERVAL_MS"],
      message:
        "FILE_MAINTENANCE_RENEW_INTERVAL_MS must be less than the lease",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    value.PGBOSS_MANAGED_EXTERNALLY !== "true"
  ) {
    context.addIssue({
      code: "custom",
      path: ["PGBOSS_MANAGED_EXTERNALLY"],
      message:
        "PGBOSS_MANAGED_EXTERNALLY must be true in production",
    });
  }
  if (
    value.NODE_ENV === "production" &&
    !value.MAINTENANCE_DATABASE_URL
  ) {
    context.addIssue({
      code: "custom",
      path: ["MAINTENANCE_DATABASE_URL"],
      message:
        "MAINTENANCE_DATABASE_URL is required in production",
    });
  }
  if (
    value.MAINTENANCE_DATABASE_URL &&
    value.MAINTENANCE_DATABASE_URL === value.DATABASE_URL
  ) {
    context.addIssue({
      code: "custom",
      path: ["MAINTENANCE_DATABASE_URL"],
      message:
        "MAINTENANCE_DATABASE_URL must use a distinct database identity",
    });
  }
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function readWorkerEnv(
  source: NodeJS.ProcessEnv = process.env,
): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);

  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join("."))),
    ].join(", ");
    throw new Error(`Invalid worker environment fields: ${fields}`);
  }

  return result.data;
}
