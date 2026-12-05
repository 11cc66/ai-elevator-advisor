import { FILE_MAINTENANCE_QUEUE } from "@elevator/contracts";
import { PgBoss } from "pg-boss";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

const boss = new PgBoss({
  connectionString,
  schema: "pgboss",
  application_name: "elevator-maintenance-acceptance",
  max: 1,
  supervise: false,
  migrate: false,
  createSchema: false,
});

let started = false;
try {
  await boss.start({ attempts: 3 });
  started = true;
  const jobId = await boss.send(
    FILE_MAINTENANCE_QUEUE,
    { source: "R5_PGBOSS_ACCEPTANCE" },
    {
      retryLimit: 0,
      expireInSeconds: 120,
    },
  );
  if (!jobId) {
    throw new Error("Maintenance acceptance job was not enqueued");
  }
  process.stdout.write(
    `${JSON.stringify({
      queue: FILE_MAINTENANCE_QUEUE,
      jobId,
    })}\n`,
  );
} finally {
  if (started) {
    await boss
      .stop({ graceful: true, timeout: 10_000 })
      .catch(() => undefined);
  }
}
