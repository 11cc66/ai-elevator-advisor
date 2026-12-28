import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import { config as loadEnv } from "dotenv";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");
loadEnv({ path: path.join(workspaceRoot, ".env") });
loadEnv({ path: path.join(workspaceRoot, ".env.demo.local") });

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

const prisma = new PrismaClient();

async function upsertCredentialUser(input: {
  username: string;
  name: string;
  password: string;
}): Promise<string> {
  const username = input.username.toLowerCase();
  const email = `${username}@demo.invalid`;
  const passwordHash = await hashPassword(input.password);
  const existing = await prisma.user.findFirst({
    where: {
      OR: [{ username }, { email }],
    },
  });
  const user = existing
    ? await prisma.user.update({
        where: { id: existing.id },
        data: {
          name: input.name,
          email,
          emailVerified: true,
          username,
          displayUsername: input.username,
        },
      })
    : await prisma.user.create({
        data: {
          id: randomUUID(),
          name: input.name,
          email,
          emailVerified: true,
          username,
          displayUsername: input.username,
        },
      });

  const account = await prisma.account.findFirst({
    where: {
      userId: user.id,
      providerId: "credential",
    },
  });
  if (account) {
    await prisma.account.update({
      where: { id: account.id },
      data: {
        accountId: user.id,
        password: passwordHash,
      },
    });
  } else {
    await prisma.account.create({
      data: {
        id: randomUUID(),
        accountId: user.id,
        providerId: "credential",
        userId: user.id,
        password: passwordHash,
      },
    });
  }
  return user.id;
}

async function main(): Promise<void> {
  const customerUserId = await upsertCredentialUser({
    username: required("DEMO_CUSTOMER_USERNAME"),
    name: required("DEMO_CUSTOMER_NAME"),
    password: required("DEMO_CUSTOMER_PASSWORD"),
  });
  const salesUserId = await upsertCredentialUser({
    username: required("DEMO_SALES_USERNAME"),
    name: required("DEMO_SALES_NAME"),
    password: required("DEMO_SALES_PASSWORD"),
  });
  const otherSalesUserId = await upsertCredentialUser({
    username: required("DEMO_SALES_OTHER_USERNAME"),
    name: required("DEMO_SALES_OTHER_NAME"),
    password: required("DEMO_SALES_OTHER_PASSWORD"),
  });
  const surveyorUsername = process.env.DEMO_SURVEYOR_USERNAME?.trim();
  const surveyorName = process.env.DEMO_SURVEYOR_NAME?.trim();
  const surveyorPassword = process.env.DEMO_SURVEYOR_PASSWORD?.trim();
  const surveyorUserId =
    surveyorUsername && surveyorName && surveyorPassword
      ? await upsertCredentialUser({
          username: surveyorUsername,
          name: surveyorName,
          password: surveyorPassword,
        })
      : null;

  const quoteReviewerUsername =
    process.env.DEMO_QUOTE_REVIEWER_USERNAME?.trim();
  const quoteReviewerName = process.env.DEMO_QUOTE_REVIEWER_NAME?.trim();
  const quoteReviewerPassword =
    process.env.DEMO_QUOTE_REVIEWER_PASSWORD?.trim();
  const quoteReviewerUserId =
    quoteReviewerUsername && quoteReviewerName && quoteReviewerPassword
      ? await upsertCredentialUser({
          username: quoteReviewerUsername,
          name: quoteReviewerName,
          password: quoteReviewerPassword,
        })
      : null;

  const customerAccountRole = await prisma.role.findUnique({
    where: { code: "CUSTOMER_ACCOUNT" },
  });
  if (!customerAccountRole) {
    throw new Error("CUSTOMER_ACCOUNT role is missing");
  }
  const existingCustomerRole = await prisma.userRole.findFirst({
    where: {
      userId: customerUserId,
      roleId: customerAccountRole.id,
      scope: "GLOBAL",
      projectId: null,
    },
  });
  if (!existingCustomerRole) {
    await prisma.userRole.create({
      data: {
        userId: customerUserId,
        roleId: customerAccountRole.id,
        scope: "GLOBAL",
      },
    });
  }

  // The demo surveyor is a qualified field surveyor: a zero-permission global
  // qualification role makes the account visible in the dispatch candidate list.
  // Project access is still granted only when a confirmed appointment is dispatched.
  if (surveyorUserId) {
    const surveyorQualificationRole = await prisma.role.findUnique({
      where: { code: "SURVEYOR_QUALIFIED" },
    });
    if (!surveyorQualificationRole) {
      throw new Error("SURVEYOR_QUALIFIED role is missing");
    }
    const existingSurveyorQualification = await prisma.userRole.findFirst({
      where: {
        userId: surveyorUserId,
        roleId: surveyorQualificationRole.id,
        scope: "GLOBAL",
        projectId: null,
      },
    });
    if (!existingSurveyorQualification) {
      await prisma.userRole.create({
        data: {
          userId: surveyorUserId,
          roleId: surveyorQualificationRole.id,
          scope: "GLOBAL",
        },
      });
    }
  }

  console.log(
    JSON.stringify({
      event: "sales_handoff_review_demo_users_seeded",
      customerUserId,
      salesUserId,
      otherSalesUserId,
      quoteReviewerUserId,
      surveyorUserId,
    }),
  );
}

main()
  .catch((error: unknown) => {
    console.error(
      `demo user seed failed: ${error instanceof Error ? error.message : "unknown"}`,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
