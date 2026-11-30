import {
  buildFileProcessingRetryOptions,
  FILE_MAINTENANCE_QUEUE,
  FILE_RECOGNITION_QUEUE,
} from "@elevator/contracts";
import { PgBoss } from "pg-boss";

const connectionString = process.env.PGBOSS_INSTALL_DATABASE_URL;
const workerQueueName = process.env.WORKER_QUEUE_NAME ?? "system-jobs";

if (!connectionString) {
  throw new Error("PGBOSS_INSTALL_DATABASE_URL is required");
}

const boss = new PgBoss({
  connectionString,
  schema: "pgboss",
  application_name: "elevator-pgboss-bootstrap",
  max: 1,
  supervise: false,
  migrate: true,
  createSchema: false,
});

let started = false;
try {
  await boss.start({ attempts: 3 });
  started = true;
  await boss.createQueue(workerQueueName);
  await boss.createQueue(
    FILE_RECOGNITION_QUEUE,
    buildFileProcessingRetryOptions({
      maxAttempts: Number(
        process.env.FILE_PROCESSING_MAX_ATTEMPTS ?? "3",
      ),
      retryDelaySeconds: Number(
        process.env.FILE_PROCESSING_RETRY_DELAY_SECONDS ?? "5",
      ),
      retryDelayMaxSeconds: Number(
        process.env.FILE_PROCESSING_RETRY_MAX_SECONDS ?? "60",
      ),
      jobExpireSeconds: Number(
        process.env.FILE_PROCESSING_JOB_EXPIRE_SECONDS ?? "180",
      ),
    }),
  );
  await boss.createQueue(FILE_MAINTENANCE_QUEUE);
  await boss.schedule(
    FILE_MAINTENANCE_QUEUE,
    "*/15 * * * *",
    {},
    { key: "regular-file-maintenance" },
  );
} finally {
  if (started) {
    await boss
      .stop({ graceful: true, timeout: 10_000 })
      .catch(() => undefined);
  }
}
