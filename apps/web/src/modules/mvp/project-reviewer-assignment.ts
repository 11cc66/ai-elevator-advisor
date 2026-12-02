import type { ProjectReviewerRole } from "@elevator/contracts";

import { prisma } from "@/server/prisma";

import {
  executeProjectReviewerAssignmentCommand,
  executeProjectReviewerRevocationCommand,
  type ProjectReviewerAssignmentCommandResult,
  type ProjectReviewerRevocationCommandResult,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "./sales-command-claim";

export const PROJECT_REVIEWER_ROLE_LABELS: Record<
  ProjectReviewerRole,
  string
> = {
  QUOTE_REVIEWER: "报价审核员",
  SURVEY_REVIEWER: "勘察资料审核员",
};

export interface ProjectReviewerMember {
  assignmentId: string;
  userId: string;
  name: string;
  username: string;
  assignedAt: Date;
}

export interface ProjectReviewerCandidate {
  userId: string;
  name: string;
  username: string;
}

export interface ProjectReviewerDirectory {
  quoteReviewers: ProjectReviewerMember[];
  surveyReviewers: ProjectReviewerMember[];
  candidates: ProjectReviewerCandidate[];
}

export async function loadProjectReviewerDirectory(
  projectId: string,
): Promise<ProjectReviewerDirectory> {
  const [assignments, users] = await Promise.all([
    prisma.userRole.findMany({
      where: {
        scope: "PROJECT",
        projectId,
        role: {
          code: {
            in: ["QUOTE_REVIEWER", "SURVEY_REVIEWER"],
          },
        },
      },
      select: {
        id: true,
        userId: true,
        createdAt: true,
        role: {
          select: {
            code: true,
          },
        },
        user: {
          select: {
            name: true,
            username: true,
            displayUsername: true,
          },
        },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.user.findMany({
      where: {
        emailVerified: true,
        accounts: {
          some: {
            providerId: "credential",
          },
        },
      },
      select: {
        id: true,
        name: true,
        username: true,
        displayUsername: true,
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);

  function toMember(
    assignment: (typeof assignments)[number],
  ): ProjectReviewerMember {
    return {
      assignmentId: assignment.id,
      userId: assignment.userId,
      name: assignment.user.name,
      username:
        assignment.user.displayUsername ??
        assignment.user.username ??
        assignment.userId,
      assignedAt: assignment.createdAt,
    };
  }

  return {
    quoteReviewers: assignments
      .filter((assignment) => assignment.role.code === "QUOTE_REVIEWER")
      .map(toMember),
    surveyReviewers: assignments
      .filter((assignment) => assignment.role.code === "SURVEY_REVIEWER")
      .map(toMember),
    candidates: users.map((user) => ({
      userId: user.id,
      name: user.name,
      username: user.displayUsername ?? user.username ?? user.id,
    })),
  };
}

export async function assignProjectReviewer(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectReviewerAssignmentCommandResult> {
  return executeProjectReviewerAssignmentCommand(input);
}

export async function revokeProjectReviewer(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectReviewerRevocationCommandResult> {
  return executeProjectReviewerRevocationCommand(input);
}
