import { PrismaClient } from "@prisma/client";

import { seedDemoCatalog } from "../src/modules/mvp/store.js";

const confirmation = process.env.DEMO_CATALOG_INIT_CONFIRM;
const adminUsername = process.env.DEMO_CATALOG_ADMIN_USERNAME?.toLowerCase();

if (confirmation !== "INITIALIZE_DEMO_CATALOG") {
  throw new Error("DEMO_CATALOG_INITIALIZATION_CONFIRMATION_REQUIRED");
}
if (!adminUsername) {
  throw new Error("DEMO_CATALOG_ADMIN_USERNAME_REQUIRED");
}

const prisma = new PrismaClient();
try {
  const context = await prisma.$queryRaw<
    Array<{ databaseName: string; currentUser: string }>
  >`
    SELECT
      current_database() AS "databaseName",
      current_user AS "currentUser"
  `;
  if (context[0]?.currentUser !== "elevator_owner") {
    throw new Error("DEMO_CATALOG_INITIALIZER_ROLE_MISMATCH");
  }

  const admin = await prisma.user.findUnique({
    where: { username: adminUsername },
    select: { id: true },
  });
  if (!admin) {
    throw new Error("DEMO_CATALOG_ADMIN_USER_NOT_FOUND");
  }
  const permission = await prisma.$queryRaw<Array<{ allowed: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM "user_role" AS ur
      JOIN "role_permission" AS rp ON rp."roleId" = ur."roleId"
      WHERE ur."userId" = ${admin.id}
        AND ur.scope = 'GLOBAL'
        AND rp."permissionCode" = 'catalog.manage'
    ) AS allowed
  `;
  if (!permission[0]?.allowed) {
    throw new Error("DEMO_CATALOG_ADMIN_PERMISSION_REQUIRED");
  }

  const count = await seedDemoCatalog({
    actorUserId: admin.id,
    requestId: `demo-catalog-init-${Date.now()}`,
  });
  process.stdout.write(
    `${JSON.stringify({
      result: "DEMO_CATALOG_INITIALIZED",
      databaseName: context[0].databaseName,
      seededProducts: count,
    })}\n`,
  );
} finally {
  await prisma.$disconnect();
}
