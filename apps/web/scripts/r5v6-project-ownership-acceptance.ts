import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";

import { executeProjectCreateCommand } from "../src/modules/mvp/sales-command-claim";
import { prisma as commandPrisma } from "../src/server/prisma";

interface DatabaseContext {
  databaseName: string;
  currentUser: string;
  marker: string | null;
}

interface CountRow {
  count: number;
}

const ownerUrl = process.env.R5V6_OWNER_DATABASE_URL;
const webUrl = process.env.R5V6_WEB_DATABASE_URL;
const databaseUrl = process.env.DATABASE_URL;
const expectedMarker = process.env.R5V6_ISOLATED_MARKER;
const claimKeyId = process.env.R5V6_CLAIM_KEY_ID;
const claimSecretHex = process.env.R5V6_CLAIM_SECRET_HEX;

if (
  !ownerUrl ||
  !webUrl ||
  !databaseUrl ||
  databaseUrl !== webUrl ||
  !expectedMarker ||
  !claimKeyId ||
  !claimSecretHex ||
  !/^(?:[0-9a-fA-F]{2}){32,}$/.test(claimSecretHex)
) {
  throw new Error("R5V6_PROJECT_OWNERSHIP_CONFIGURATION_MISSING");
}

const resolvedOwnerUrl: string = ownerUrl;
const resolvedMarker: string = expectedMarker;
const resolvedClaimKeyId: string = claimKeyId;
const resolvedClaimSecretHex: string = claimSecretHex;

const owner = new PrismaClient({
  datasources: { db: { url: resolvedOwnerUrl } },
});
const suffix = randomUUID().replaceAll("-", "").slice(0, 16);
const actorIds = {
  noBinding: `r5v6_${suffix}_no_binding`,
  ownCustomer: `r5v6_${suffix}_own_customer`,
  collaborator: `r5v6_${suffix}_collaborator`,
} as const;
const sessionIds = {
  noBinding: `r5v6_${suffix}_session_no_binding`,
  ownCustomer: `r5v6_${suffix}_session_own_customer`,
  collaborator: `r5v6_${suffix}_session_collaborator`,
} as const;
const globalRoleId = `r5v6_${suffix}_project_create_role`;
const globalRoleCode = `R5V6_PROJECT_CREATE_${suffix.toUpperCase()}`;
const existingCustomerId = `r5v6_${suffix}_existing_customer`;
const oldCustomerId = `r5v6_${suffix}_old_customer`;
const oldProjectId = `r5v6_${suffix}_old_project`;

async function insertUser(actorId: string, label: string): Promise<void> {
  await owner.$executeRawUnsafe(
    `INSERT INTO public."user"
       ("id","name","email","emailVerified","username","displayUsername",
        "createdAt","updatedAt")
     VALUES ($1,$2,$3,true,$4,$4,clock_timestamp(),clock_timestamp())`,
    actorId,
    `DEMO_MOCK R5V6 ${label}`,
    `${actorId}@r5v6.invalid`,
    actorId,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."session"
       ("id","expiresAt","token","createdAt","updatedAt","userId")
     VALUES ($1,clock_timestamp()+interval '1 hour',$2,
             clock_timestamp(),clock_timestamp(),$3)`,
    sessionIds[label as keyof typeof sessionIds],
    `token_${actorId}`,
    actorId,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."user_role"
       ("id","userId","roleId","scope","projectId","createdAt")
     VALUES ($1,$2,$3,'GLOBAL',NULL,clock_timestamp())`,
    randomUUID(),
    actorId,
    globalRoleId,
  );
}

async function countForProject(
  table: string,
  where: string,
  value: string,
): Promise<number> {
  const rows = await owner.$queryRawUnsafe<CountRow[]>(
    `SELECT count(*)::int AS count FROM ${table} WHERE ${where} = $1`,
    value,
  );
  return rows[0]?.count ?? 0;
}

async function countCustomerMembership(
  projectId: string,
  actorUserId: string,
): Promise<number> {
  const rows = await owner.$queryRawUnsafe<CountRow[]>(
    `SELECT count(*)::int AS count
     FROM public."user_role" AS ur
     JOIN public."role" AS r ON r."id" = ur."roleId"
     WHERE ur."projectId" = $1
       AND ur."userId" = $2
       AND ur."scope" = 'PROJECT'
       AND r."code" = 'CUSTOMER'`,
    projectId,
    actorUserId,
  );
  return rows[0]?.count ?? 0;
}

async function main(): Promise<void> {
  const contexts = await owner.$queryRawUnsafe<DatabaseContext[]>(
    `SELECT current_database() AS "databaseName",
            current_user AS "currentUser",
            (
              SELECT "value" #>> '{}'
              FROM public."system_metadata"
              WHERE "key" = 'r5_v6_isolated_marker'
            ) AS marker`,
  );
  const context = contexts[0];
  if (
    !context ||
    !context.databaseName.startsWith("elevator_r5v6_isolated_") ||
    context.marker !== resolvedMarker
  ) {
    throw new Error("R5V6_PROJECT_OWNERSHIP_DATABASE_GUARD_FAILED");
  }

  await owner.$executeRawUnsafe(
    `INSERT INTO public."permission" ("code","description")
     VALUES ('project.create','R5V6 isolated acceptance')
     ON CONFLICT ("code") DO NOTHING`,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."role"
       ("id","code","name","isSystem","createdAt","updatedAt")
     VALUES ($1,$2,'R5V6 isolated project creator',false,
             clock_timestamp(),clock_timestamp())`,
    globalRoleId,
    globalRoleCode,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."role_permission" ("roleId","permissionCode")
     VALUES ($1,'project.create')`,
    globalRoleId,
  );

  await insertUser(actorIds.noBinding, "noBinding");
  await insertUser(actorIds.ownCustomer, "ownCustomer");
  await insertUser(actorIds.collaborator, "collaborator");

  await owner.$executeRawUnsafe(
    `INSERT INTO public."customer"
       ("id","userId","organizationName","contactName","dataClassification",
        "createdById","createdAt","updatedAt")
     VALUES ($1,$2,'DEMO_MOCK R5V6 existing customer',
             'DEMO_MOCK R5V6 existing customer','DEMO_MOCK',$2,
             clock_timestamp(),clock_timestamp())`,
    existingCustomerId,
    actorIds.ownCustomer,
  );

  const customerRoleRows = await owner.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM public."role" WHERE "code" = 'CUSTOMER' LIMIT 1`,
  );
  const customerRoleId = customerRoleRows[0]?.id;
  if (!customerRoleId) {
    throw new Error("R5V6_CUSTOMER_ROLE_MISSING");
  }

  await owner.$executeRawUnsafe(
    `INSERT INTO public."customer"
       ("id","userId","organizationName","contactName","dataClassification",
        "createdById","createdAt","updatedAt")
     VALUES ($1,NULL,'DEMO_MOCK R5V6 old collaborator customer',
             'DEMO_MOCK R5V6 old collaborator customer','DEMO_MOCK',$2,
             clock_timestamp(),clock_timestamp())`,
    oldCustomerId,
    actorIds.collaborator,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."project"
       ("id","projectCode","customerId","name","address","projectType",
        "status","dataClassification","createdById","createdAt","updatedAt")
     VALUES ($1,$2,$3,'DEMO_MOCK R5V6 old project',
             'DEMO_MOCK R5V6 isolated address','OLD_BUILDING_ADDITION',
             'DRAFT','DEMO_MOCK',$4,clock_timestamp(),clock_timestamp())`,
    oldProjectId,
    `DEMO-R5V6-${suffix}`,
    oldCustomerId,
    actorIds.collaborator,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO public."user_role"
       ("id","userId","roleId","scope","projectId","createdAt")
     VALUES ($1,$2,$3,'PROJECT',$4,clock_timestamp())`,
    randomUUID(),
    actorIds.collaborator,
    customerRoleId,
    oldProjectId,
  );

  await owner.$executeRawUnsafe(
    `INSERT INTO sales_security.actor_hmac_key
       ("key_id","secret","not_before","not_after","revoked_at")
     VALUES ($1,decode($2,'hex'),clock_timestamp()-interval '1 minute',
             clock_timestamp()+interval '1 hour',NULL)
     ON CONFLICT ("key_id") DO UPDATE
     SET "secret"=EXCLUDED."secret",
         "not_before"=EXCLUDED."not_before",
         "not_after"=EXCLUDED."not_after",
         "revoked_at"=NULL`,
    resolvedClaimKeyId,
    resolvedClaimSecretHex,
  );

  const config = {
    keyId: resolvedClaimKeyId,
    secret: Buffer.from(resolvedClaimSecretHex, "hex"),
  };

  const cases = [
    {
      id: "OWN-01-NO-BINDING",
      actorUserId: actorIds.noBinding,
      authSessionId: sessionIds.noBinding,
    },
    {
      id: "OWN-02-OWN-CUSTOMER",
      actorUserId: actorIds.ownCustomer,
      authSessionId: sessionIds.ownCustomer,
    },
    {
      id: "OWN-03-COLLABORATOR",
      actorUserId: actorIds.collaborator,
      authSessionId: sessionIds.collaborator,
    },
  ] as const;

  for (const [index, testCase] of cases.entries()) {
    const requestId = `r5v6_${suffix}_project_${index}`;
    const input = {
      identity: {
        actorUserId: testCase.actorUserId,
        authSessionId: testCase.authSessionId,
        requestId,
      },
      name: `DEMO_MOCK R5V6 ${testCase.id}`,
      address: "DEMO_MOCK R5V6 isolated address",
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      config,
    };
    const first = await executeProjectCreateCommand(input);
    const replay = await executeProjectCreateCommand(input);

    if (
      first.replayed ||
      !replay.replayed ||
      replay.projectId !== first.projectId
    ) {
      throw new Error(`R5V6_PROJECT_REPLAY_MISMATCH:${testCase.id}`);
    }
    if (
      (await countForProject("public.project", "id", first.projectId)) !== 1 ||
      (await countCustomerMembership(
        first.projectId,
        testCase.actorUserId,
      )) !== 1 ||
      (await countForProject(
        "public.audit_log",
        '"objectId"',
        first.projectId,
      )) !== 1 ||
      (await countForProject(
        "sales_security.actor_claim_consumption",
        "request_id",
        requestId,
      )) !== 1 ||
      (await countForProject(
        "public.customer",
        '"userId"',
        testCase.actorUserId,
      )) !== 1
    ) {
      throw new Error(`R5V6_ATOMIC_WRITE_MISMATCH:${testCase.id}`);
    }

    if (
      testCase.id === "OWN-02-OWN-CUSTOMER" &&
      first.customerId !== existingCustomerId
    ) {
      throw new Error("R5V6_EXACT_CUSTOMER_NOT_REUSED");
    }

    if (testCase.id === "OWN-03-COLLABORATOR") {
      if (first.customerId === oldCustomerId) {
        throw new Error("R5V6_COLLABORATOR_CUSTOMER_WAS_ADOPTED");
      }
      const rows = await owner.$queryRawUnsafe<
        Array<{ userId: string | null; projectCustomerId: string }>
      >(
        `SELECT c."userId", p."customerId" AS "projectCustomerId"
         FROM public."customer" c
         JOIN public."project" p ON p."customerId" = c."id"
         WHERE c."id" = $1 AND p."id" = $2`,
        oldCustomerId,
        oldProjectId,
      );
      if (
        rows[0]?.userId !== null ||
        rows[0]?.projectCustomerId !== oldCustomerId
      ) {
        throw new Error("R5V6_OLD_CUSTOMER_OWNER_CHANGED");
      }
    }

    process.stdout.write(
      `${JSON.stringify({
        case: testCase.id,
        outcome: first.outcome,
        projectId: first.projectId,
        customerId: first.customerId,
        replayProjectId: replay.projectId,
        replayVerified: true,
      })}\n`,
    );
  }
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "R5V6_PROJECT_OWNERSHIP_FAILED"}\n`,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await commandPrisma.$disconnect();
    await owner.$disconnect().catch(() => undefined);
  });
