import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";

import {
  PERMISSIONS,
  PERMISSION_DESCRIPTIONS,
  SYSTEM_ADMIN_ROLE,
} from "../../src/modules/access/permissions.js";
import type { TestEnvironment } from "./env.js";

export type TestDatabaseSeedEnvironment = Pick<
  TestEnvironment,
  | "TEST_DATABASE_URL"
  | "TEST_DATABASE_MARKER"
  | "TEST_ADMIN_USERNAME"
  | "TEST_ADMIN_NAME"
  | "TEST_ADMIN_PASSWORD"
  | "TEST_CUSTOMER_USERNAME"
  | "TEST_CUSTOMER_NAME"
  | "TEST_CUSTOMER_PASSWORD"
  | "TEST_CUSTOMER_2_USERNAME"
  | "TEST_CUSTOMER_2_NAME"
  | "TEST_SALES_USERNAME"
  | "TEST_SALES_NAME"
  | "TEST_QUOTE_REVIEWER_USERNAME"
  | "TEST_QUOTE_REVIEWER_NAME"
>;

const CUSTOMER_ROLE = "CUSTOMER";
const CUSTOMER_ACCOUNT_ROLE = "CUSTOMER_ACCOUNT";
const SALES_ROLE = "SALES";
const QUOTE_REVIEWER_ROLE = "QUOTE_REVIEWER";
const TEST_CUSTOMER_ID = "phase3_test_customer";
const TEST_PROJECT_ID = "phase3_test_project";
const TEST_BUILDING_ID = "phase3_test_building";
const TEST_UNIT_ID = "phase3_test_unit";
const TEST_CUSTOMER_2_ID = "phase3_test_customer_2";
const TEST_PROJECT_2_ID = "phase3_test_project_2";
const TEST_BUILDING_2_ID = "phase3_test_building_2";
const TEST_UNIT_2_ID = "phase3_test_unit_2";

async function ensureCredentialAccount(
  prisma: PrismaClient,
  userId: string,
  password: string,
): Promise<void> {
  const passwordHash = await hashPassword(password);
  const account = await prisma.account.findFirst({
    where: {
      userId,
      providerId: "credential",
    },
  });

  if (account) {
    await prisma.account.update({
      where: { id: account.id },
      data: {
        accountId: userId,
        password: passwordHash,
      },
    });
    return;
  }

  await prisma.account.create({
    data: {
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: passwordHash,
    },
  });
}

export async function seedTestDatabase(
  env: TestDatabaseSeedEnvironment,
  options: {
    requireExistingMarker?: boolean;
  } = {},
): Promise<void> {
  const prisma = new PrismaClient({
    datasources: {
      db: {
        url: env.TEST_DATABASE_URL,
      },
    },
  });
  const adminUsername = env.TEST_ADMIN_USERNAME.toLowerCase();
  const customerUsername =
    env.TEST_CUSTOMER_USERNAME.toLowerCase();
  const customer2Username =
    env.TEST_CUSTOMER_2_USERNAME.toLowerCase();

  try {
    if (options.requireExistingMarker) {
      const markerRows = await prisma.$queryRaw<
        Array<{ value: unknown }>
      >`
        SELECT "value"
        FROM "system_metadata"
        WHERE "key" = 'test_database_marker'
        LIMIT 2
      `;

      if (
        markerRows.length !== 1 ||
        markerRows[0]?.value !== env.TEST_DATABASE_MARKER
      ) {
        throw new Error(
          "TEST_DATABASE_MARKER_MISSING_OR_INVALID",
        );
      }
    } else {
      await prisma.systemMetadata.upsert({
        where: { key: "test_database_marker" },
        create: {
          key: "test_database_marker",
          value: env.TEST_DATABASE_MARKER,
        },
        update: {
          value: env.TEST_DATABASE_MARKER,
        },
      });
    }

    await prisma.$transaction(async (tx) => {
      for (const [code, description] of Object.entries(
        PERMISSION_DESCRIPTIONS,
      )) {
        await tx.permission.upsert({
          where: { code },
          create: { code, description },
          update: { description },
        });
      }

      const adminRole = await tx.role.upsert({
        where: { code: SYSTEM_ADMIN_ROLE },
        create: {
          code: SYSTEM_ADMIN_ROLE,
          name: "测试系统管理员",
          description: "Phase 3 隔离测试环境管理员。",
          isSystem: true,
        },
        update: {
          name: "测试系统管理员",
          isSystem: true,
        },
      });

      for (const code of Object.keys(PERMISSION_DESCRIPTIONS)) {
        if (code === PERMISSIONS.QUOTE_REVIEW) {
          continue;
        }
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionCode: {
              roleId: adminRole.id,
              permissionCode: code,
            },
          },
          create: {
            roleId: adminRole.id,
            permissionCode: code,
          },
          update: {},
        });
      }
      await tx.rolePermission.deleteMany({
        where: {
          roleId: adminRole.id,
          permissionCode: PERMISSIONS.QUOTE_REVIEW,
        },
      });

      const customerAccountRole = await tx.role.upsert({
        where: { code: CUSTOMER_ACCOUNT_ROLE },
        create: {
          code: CUSTOMER_ACCOUNT_ROLE,
          name: "测试客户账户",
          description: "允许客户创建自己的 DEMO 项目。",
          isSystem: true,
        },
        update: {
          name: "测试客户账户",
          isSystem: true,
        },
      });
      await tx.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerAccountRole.id,
            permissionCode: PERMISSIONS.PROJECT_CREATE,
          },
        },
        create: {
          roleId: customerAccountRole.id,
          permissionCode: PERMISSIONS.PROJECT_CREATE,
        },
        update: {},
      });

      const customerRole = await tx.role.upsert({
        where: { code: CUSTOMER_ROLE },
        create: {
          code: CUSTOMER_ROLE,
          name: "测试客户",
          description:
            "仅能访问 Phase 3 测试项目范围的开发测试角色。",
          isSystem: true,
        },
        update: {
          name: "测试客户",
          isSystem: true,
        },
      });

      await tx.rolePermission.upsert({
        where: {
          roleId_permissionCode: {
            roleId: customerRole.id,
            permissionCode: PERMISSIONS.PROJECT_READ,
          },
        },
        create: {
          roleId: customerRole.id,
          permissionCode: PERMISSIONS.PROJECT_READ,
        },
        update: {},
      });

      for (const permissionCode of [
        PERMISSIONS.FILE_READ,
        PERMISSIONS.FILE_UPLOAD,
        PERMISSIONS.FILE_CONFIRM,
        PERMISSIONS.FILE_UNSCANNED_TEST_ACCESS,
        PERMISSIONS.ADVISOR_USE,
        PERMISSIONS.CATALOG_READ,
        PERMISSIONS.SELECTION_RUN,
        PERMISSIONS.SALES_HANDOFF_CREATE,
      ]) {
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionCode: {
              roleId: customerRole.id,
              permissionCode,
            },
          },
          create: {
            roleId: customerRole.id,
            permissionCode,
          },
          update: {},
        });
      }

      const salesRole = await tx.role.upsert({
        where: { code: SALES_ROLE },
        create: {
          code: SALES_ROLE,
          name: "测试销售",
          description: "仅能处理已分配项目的销售交接。",
          isSystem: true,
        },
        update: {
          name: "测试销售",
          isSystem: true,
        },
      });
      for (const permissionCode of [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.CATALOG_READ,
        PERMISSIONS.SELECTION_RUN,
        PERMISSIONS.SALES_MANAGE,
      ]) {
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionCode: {
              roleId: salesRole.id,
              permissionCode,
            },
          },
          create: {
            roleId: salesRole.id,
            permissionCode,
          },
          update: {},
        });
      }

      const quoteReviewerRole = await tx.role.upsert({
        where: { code: QUOTE_REVIEWER_ROLE },
        create: {
          code: QUOTE_REVIEWER_ROLE,
          name: "测试报价审核员",
          description: "仅能审核被授权项目中的内部报价草稿。",
          isSystem: true,
        },
        update: {
          name: "测试报价审核员",
          isSystem: true,
        },
      });
      for (const permissionCode of [
        PERMISSIONS.PROJECT_READ,
        PERMISSIONS.QUOTE_REVIEW,
      ]) {
        await tx.rolePermission.upsert({
          where: {
            roleId_permissionCode: {
              roleId: quoteReviewerRole.id,
              permissionCode,
            },
          },
          create: {
            roleId: quoteReviewerRole.id,
            permissionCode,
          },
          update: {},
        });
      }

      const admin = await tx.user.upsert({
        where: { email: `${adminUsername}@test.invalid` },
        create: {
          id: randomUUID(),
          name: env.TEST_ADMIN_NAME,
          email: `${adminUsername}@test.invalid`,
          emailVerified: true,
          username: adminUsername,
          displayUsername: env.TEST_ADMIN_USERNAME,
        },
        update: {
          name: env.TEST_ADMIN_NAME,
          username: adminUsername,
          displayUsername: env.TEST_ADMIN_USERNAME,
          emailVerified: true,
        },
      });

      const customerUser = await tx.user.upsert({
        where: { email: `${customerUsername}@test.invalid` },
        create: {
          id: randomUUID(),
          name: env.TEST_CUSTOMER_NAME,
          email: `${customerUsername}@test.invalid`,
          emailVerified: true,
          username: customerUsername,
          displayUsername: env.TEST_CUSTOMER_USERNAME,
        },
        update: {
          name: env.TEST_CUSTOMER_NAME,
          username: customerUsername,
          displayUsername: env.TEST_CUSTOMER_USERNAME,
          emailVerified: true,
        },
      });

      const customer2User = await tx.user.upsert({
        where: { email: `${customer2Username}@test.invalid` },
        create: {
          id: randomUUID(),
          name: env.TEST_CUSTOMER_2_NAME,
          email: `${customer2Username}@test.invalid`,
          emailVerified: true,
          username: customer2Username,
          displayUsername: env.TEST_CUSTOMER_2_USERNAME,
        },
        update: {
          name: env.TEST_CUSTOMER_2_NAME,
          username: customer2Username,
          displayUsername: env.TEST_CUSTOMER_2_USERNAME,
          emailVerified: true,
        },
      });

      const salesUsername = env.TEST_SALES_USERNAME.toLowerCase();
      const salesUser = await tx.user.upsert({
        where: { email: `${salesUsername}@test.invalid` },
        create: {
          id: randomUUID(),
          name: env.TEST_SALES_NAME,
          email: `${salesUsername}@test.invalid`,
          emailVerified: true,
          username: salesUsername,
          displayUsername: env.TEST_SALES_USERNAME,
        },
        update: {
          name: env.TEST_SALES_NAME,
          username: salesUsername,
          displayUsername: env.TEST_SALES_USERNAME,
          emailVerified: true,
        },
      });

      const reviewerUsername =
        env.TEST_QUOTE_REVIEWER_USERNAME.toLowerCase();
      const quoteReviewerUser = await tx.user.upsert({
        where: { email: `${reviewerUsername}@test.invalid` },
        create: {
          id: randomUUID(),
          name: env.TEST_QUOTE_REVIEWER_NAME,
          email: `${reviewerUsername}@test.invalid`,
          emailVerified: true,
          username: reviewerUsername,
          displayUsername: env.TEST_QUOTE_REVIEWER_USERNAME,
        },
        update: {
          name: env.TEST_QUOTE_REVIEWER_NAME,
          username: reviewerUsername,
          displayUsername: env.TEST_QUOTE_REVIEWER_USERNAME,
          emailVerified: true,
        },
      });

      await ensureCredentialAccount(
        tx as PrismaClient,
        admin.id,
        env.TEST_ADMIN_PASSWORD,
      );
      await ensureCredentialAccount(
        tx as PrismaClient,
        customerUser.id,
        env.TEST_CUSTOMER_PASSWORD,
      );
      await ensureCredentialAccount(
        tx as PrismaClient,
        customer2User.id,
        env.TEST_CUSTOMER_PASSWORD,
      );
      await ensureCredentialAccount(
        tx as PrismaClient,
        salesUser.id,
        env.TEST_CUSTOMER_PASSWORD,
      );
      await ensureCredentialAccount(
        tx as PrismaClient,
        quoteReviewerUser.id,
        env.TEST_CUSTOMER_PASSWORD,
      );

      const customer = await tx.customer.upsert({
        where: { id: TEST_CUSTOMER_ID },
        create: {
          id: TEST_CUSTOMER_ID,
          organizationName: "DEMO_PHASE3 隔离测试客户",
          contactName: env.TEST_CUSTOMER_NAME,
          contactPhone: "000-0000-DEMO",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          organizationName: "DEMO_PHASE3 隔离测试客户",
          contactName: env.TEST_CUSTOMER_NAME,
          createdById: admin.id,
        },
      });

      const project = await tx.project.upsert({
        where: { id: TEST_PROJECT_ID },
        create: {
          id: TEST_PROJECT_ID,
          projectCode: "DEMO-PHASE3-TEST-PROJECT",
          customerId: customer.id,
          name: "DEMO_PHASE3 隔离测试项目",
          address: "DEMO_PHASE3 测试地址",
          projectType: "OLD_BUILDING_ELEVATOR",
          status: "DRAFT",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          customerId: customer.id,
          name: "DEMO_PHASE3 隔离测试项目",
          address: "DEMO_PHASE3 测试地址",
          createdById: admin.id,
        },
      });

      const building = await tx.building.upsert({
        where: { id: TEST_BUILDING_ID },
        create: {
          id: TEST_BUILDING_ID,
          buildingCode: "DEMO-PHASE3-TEST-BUILDING",
          projectId: project.id,
          name: "DEMO_PHASE3 测试建筑",
          usageType: "住宅",
          status: "DRAFT",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          projectId: project.id,
          name: "DEMO_PHASE3 测试建筑",
          createdById: admin.id,
        },
      });

      await tx.installationUnit.upsert({
        where: { id: TEST_UNIT_ID },
        create: {
          id: TEST_UNIT_ID,
          unitCode: "DEMO-PHASE3-TEST-UNIT",
          buildingId: building.id,
          intendedLocation: "DEMO_PHASE3 测试位置",
          status: "PENDING_CONFIRMATION",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          buildingId: building.id,
          intendedLocation: "DEMO_PHASE3 测试位置",
          createdById: admin.id,
        },
      });

      const customer2 = await tx.customer.upsert({
        where: { id: TEST_CUSTOMER_2_ID },
        create: {
          id: TEST_CUSTOMER_2_ID,
          organizationName: "DEMO_PHASE3 第二测试客户",
          contactName: env.TEST_CUSTOMER_2_NAME,
          contactPhone: "000-0000-DEMO2",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          organizationName: "DEMO_PHASE3 第二测试客户",
          contactName: env.TEST_CUSTOMER_2_NAME,
          createdById: admin.id,
        },
      });

      const project2 = await tx.project.upsert({
        where: { id: TEST_PROJECT_2_ID },
        create: {
          id: TEST_PROJECT_2_ID,
          projectCode: "DEMO-PHASE3-TEST-PROJECT-2",
          customerId: customer2.id,
          name: "DEMO_PHASE3 第二隔离测试项目",
          address: "DEMO_PHASE3 第二测试地址",
          projectType: "OLD_BUILDING_ELEVATOR",
          status: "DRAFT",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          customerId: customer2.id,
          name: "DEMO_PHASE3 第二隔离测试项目",
          address: "DEMO_PHASE3 第二测试地址",
          createdById: admin.id,
        },
      });

      const building2 = await tx.building.upsert({
        where: { id: TEST_BUILDING_2_ID },
        create: {
          id: TEST_BUILDING_2_ID,
          buildingCode: "DEMO-PHASE3-TEST-BUILDING-2",
          projectId: project2.id,
          name: "DEMO_PHASE3 第二测试建筑",
          usageType: "住宅",
          status: "DRAFT",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          projectId: project2.id,
          name: "DEMO_PHASE3 第二测试建筑",
          createdById: admin.id,
        },
      });

      await tx.installationUnit.upsert({
        where: { id: TEST_UNIT_2_ID },
        create: {
          id: TEST_UNIT_2_ID,
          unitCode: "DEMO-PHASE3-TEST-UNIT-2",
          buildingId: building2.id,
          intendedLocation: "DEMO_PHASE3 第二测试位置",
          status: "PENDING_CONFIRMATION",
          dataClassification: "DEMO_MOCK",
          createdById: admin.id,
        },
        update: {
          buildingId: building2.id,
          intendedLocation: "DEMO_PHASE3 第二测试位置",
          createdById: admin.id,
        },
      });

      const adminAssignment = await tx.userRole.findFirst({
        where: {
          userId: admin.id,
          roleId: adminRole.id,
          scope: "GLOBAL",
          projectId: null,
        },
      });

      if (!adminAssignment) {
        await tx.userRole.create({
          data: {
            userId: admin.id,
            roleId: adminRole.id,
            scope: "GLOBAL",
          },
        });
      }

      const customerAssignment = await tx.userRole.findFirst({
        where: {
          userId: customerUser.id,
          roleId: customerRole.id,
          scope: "PROJECT",
          projectId: project.id,
        },
      });

      if (!customerAssignment) {
        await tx.userRole.create({
          data: {
            userId: customerUser.id,
            roleId: customerRole.id,
            scope: "PROJECT",
            projectId: project.id,
          },
        });
      }

      for (const customerUserId of [customerUser.id, customer2User.id]) {
        const accountAssignment = await tx.userRole.findFirst({
          where: {
            userId: customerUserId,
            roleId: customerAccountRole.id,
            scope: "GLOBAL",
            projectId: null,
          },
        });
        if (!accountAssignment) {
          await tx.userRole.create({
            data: {
              userId: customerUserId,
              roleId: customerAccountRole.id,
              scope: "GLOBAL",
            },
          });
        }
      }

      const customer2Assignment = await tx.userRole.findFirst({
        where: {
          userId: customer2User.id,
          roleId: customerRole.id,
          scope: "PROJECT",
          projectId: project2.id,
        },
      });

      if (!customer2Assignment) {
        await tx.userRole.create({
          data: {
            userId: customer2User.id,
            roleId: customerRole.id,
            scope: "PROJECT",
            projectId: project2.id,
          },
        });
      }

      const salesAssignment = await tx.userRole.findFirst({
        where: {
          userId: salesUser.id,
          roleId: salesRole.id,
          scope: "PROJECT",
          projectId: project.id,
        },
      });
      if (!salesAssignment) {
        await tx.userRole.create({
          data: {
            userId: salesUser.id,
            roleId: salesRole.id,
            scope: "PROJECT",
            projectId: project.id,
          },
        });
      }

      const quoteReviewerAssignment = await tx.userRole.findFirst({
        where: {
          userId: quoteReviewerUser.id,
          roleId: quoteReviewerRole.id,
          scope: "PROJECT",
          projectId: project.id,
        },
      });
      if (!quoteReviewerAssignment) {
        await tx.userRole.create({
          data: {
            userId: quoteReviewerUser.id,
            roleId: quoteReviewerRole.id,
            scope: "PROJECT",
            projectId: project.id,
          },
        });
      }
    });
  } finally {
    await prisma.$disconnect();
  }
}

export const TEST_FIXTURE_IDS = {
  customer: TEST_CUSTOMER_ID,
  project: TEST_PROJECT_ID,
  building: TEST_BUILDING_ID,
  installationUnit: TEST_UNIT_ID,
  customer2: TEST_CUSTOMER_2_ID,
  project2: TEST_PROJECT_2_ID,
  building2: TEST_BUILDING_2_ID,
  installationUnit2: TEST_UNIT_2_ID,
} as const;
