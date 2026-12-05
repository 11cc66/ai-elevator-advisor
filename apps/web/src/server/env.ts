import { z } from "zod";

import { FILE_PROCESSING_RETRY_DEFAULTS } from "@elevator/contracts";

const webEnvSchema = z.object({
  NODE_ENV: z.string().min(1).optional(),
  DATABASE_URL: z
    .string()
    .regex(
      /^postgres(?:ql)?:\/\//,
      "DATABASE_URL must use a PostgreSQL connection URL",
    ),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  BETTER_AUTH_URL: z.string().url("BETTER_AUTH_URL must be a valid URL"),
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must contain at least 32 characters")
    .refine(
      (value) => !value.startsWith("REPLACE_WITH_"),
      "BETTER_AUTH_SECRET must be replaced locally",
    ),
  PRIVATE_STORAGE_ROOT: z.string().min(1).default("storage/private"),
  UPLOAD_INTENT_TTL_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(30 * 60 * 1000)
    .default(30 * 60 * 1000),
  FILE_ACCESS_MODE: z.enum(["enforce", "test"]).default("enforce"),
  MALWARE_SCANNER_ENGINE: z
    .enum(["NONE", "WINDOWS_DEFENDER", "COMMAND"])
    .default("NONE"),
  MALWARE_SCANNER_COMMAND: z.string().min(1).optional(),
  MALWARE_SCANNER_ARGS_JSON: z.string().default("[]"),
  MALWARE_SCANNER_HIT_EXIT_CODES: z
    .string()
    .regex(/^\d+(?:,\d+)*$/, "Malware scanner hit exit codes are invalid")
    .default("1"),
  MALWARE_SCANNER_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(120_000)
    .default(15_000),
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
  FILE_DOWNLOAD_MAX_CONCURRENT: z.coerce
    .number()
    .int()
    .min(1)
    .max(32)
    .default(4),
  FILE_DOWNLOAD_BUFFER_BUDGET_BYTES: z.coerce
    .number()
    .int()
    .min(20 * 1024 * 1024)
    .max(1024 * 1024 * 1024)
    .default(64 * 1024 * 1024),
  FILE_DOWNLOAD_RESPONSE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(300_000)
    .default(30_000),
  PGBOSS_MANAGED_EXTERNALLY: z
    .enum(["true", "false"])
    .default("false"),
}).superRefine((value, context) => {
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
});

export type WebEnv = z.infer<typeof webEnvSchema>;
export type RuntimeEnvironmentSource = Record<string, unknown>;

export function readRuntimeNodeEnvironment(
  source: RuntimeEnvironmentSource = process.env,
): string | undefined {
  const value = Reflect.get(source, "NODE_ENV");
  return typeof value === "string" ? value : undefined;
}

export function readWebEnv(
  source: RuntimeEnvironmentSource = process.env,
): WebEnv {
  const result = webEnvSchema.safeParse({
    ...source,
    NODE_ENV: readRuntimeNodeEnvironment(source),
  });

  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join("."))),
    ].join(", ");
    throw new Error(`Invalid web environment fields: ${fields}`);
  }

  return result.data;
}
