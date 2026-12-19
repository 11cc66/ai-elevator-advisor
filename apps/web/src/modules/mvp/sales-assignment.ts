import { prisma } from "@/server/prisma";

import {
  executeSalesAssignmentCommand,
  executeSalesQualificationCommand,
  type SalesAssignmentCommandResult,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SalesQualificationCommandResult,
} from "./sales-command-claim";
import { loadControlledSalesHandoffs } from "./sales-command-read";

export interface EligibleSalesUser {
  id: string;
  name: string;
  username: string;
}

export interface PendingSalesAssignment {
  handoffId: string;
  projectId: string;
  projectName: string;
  summary: string | null;
  status: "PENDING_FOLLOW_UP" | "IN_FOLLOW_UP" | "CUSTOMER_RESPONDED";
  requirementId: string;
  selectionRunId: string;
  updatedAt: Date;
  assignmentState:
    | "NO_SALES_OWNER"
    | "OWNER_NOT_APPLIED"
    | "MULTIPLE_SALES_MEMBERS"
    | "MULTIPLE_HISTORICAL_OWNERS"
    | "INVALID_SALES_OWNER"
    | "INVALID_ASSIGNED_OWNER";
  assignmentActionable: boolean;
}

export interface SalesAssignmentInbox {
  pending: PendingSalesAssignment[];
  candidates: EligibleSalesUser[];
}

export interface SalesQualificationInbox {
  qualified: EligibleSalesUser[];
  available: EligibleSalesUser[];
}

const SALES_QUALIFICATION_ROLE = "SALES_QUALIFIED";

export function isSalesAssignmentActionable(
  state: PendingSalesAssignment["assignmentState"],
): boolean {
  return state !== "INVALID_ASSIGNED_OWNER";
}

export function derivePendingAssignmentState(input: {
  assignedToId: string | null;
  memberships: ReadonlyArray<{
    userId: string;
    valid: boolean;
  }>;
  historicalOwners: ReadonlySet<string>;
}): PendingSalesAssignment["assignmentState"] | null {
  const validMemberships = input.memberships.filter(
    (membership) => membership.valid,
  );
  if (input.assignedToId) {
    return validMemberships.some(
      (membership) => membership.userId === input.assignedToId,
    )
      ? null
      : "INVALID_ASSIGNED_OWNER";
  }
  if (input.historicalOwners.size > 1) {
    return "MULTIPLE_HISTORICAL_OWNERS";
  }
  if (input.historicalOwners.size === 1) {
    const [historicalOwner] = [...input.historicalOwners];
    return historicalOwner !== undefined &&
      validMemberships.some(
        (membership) => membership.userId === historicalOwner,
      )
      ? "OWNER_NOT_APPLIED"
      : "INVALID_SALES_OWNER";
  }
  if (input.memberships.length === 0) {
    return "NO_SALES_OWNER";
  }
  if (validMemberships.length === 0) {
    return "INVALID_SALES_OWNER";
  }
  if (input.memberships.length > 1) {
    return "MULTIPLE_SALES_MEMBERS";
  }
  return "OWNER_NOT_APPLIED";
}

export async function listEligibleSalesUsers(): Promise<EligibleSalesUser[]> {
  const users = await prisma.user.findMany({
    where: {
      emailVerified: true,
      accounts: {
        some: {
          providerId: "credential",
        },
      },
      roleAssignments: {
        some: {
          scope: "GLOBAL",
          projectId: null,
          role: {
            code: SALES_QUALIFICATION_ROLE,
          },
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
  });

  return users.map((user) => ({
    id: user.id,
    name: user.name,
    username: user.displayUsername ?? user.username ?? user.id,
  }));
}

export async function loadSalesQualificationInbox(): Promise<SalesQualificationInbox> {
  const users = await prisma.user.findMany({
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
      roleAssignments: {
        where: {
          role: {
            code: SALES_QUALIFICATION_ROLE,
          },
        },
        select: {
          id: true,
          scope: true,
          projectId: true,
        },
      },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  const mapUser = (user: (typeof users)[number]): EligibleSalesUser => ({
    id: user.id,
    name: user.name,
    username: user.displayUsername ?? user.username ?? user.id,
  });
  return {
    qualified: users
      .filter((user) =>
        user.roleAssignments.some(
          (assignment) =>
            assignment.scope === "GLOBAL" &&
            assignment.projectId === null,
        ),
      )
      .map(mapUser),
    available: users
      .filter(
        (user) =>
          !user.roleAssignments.some(
            (assignment) =>
              assignment.scope === "GLOBAL" &&
              assignment.projectId === null,
          ),
      )
      .map(mapUser),
  };
}

export async function loadSalesAssignmentInbox(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesAssignmentInbox> {
  const [handoffs, candidates] = await Promise.all([
    loadControlledSalesHandoffs({
      ...input.identity,
      config: input.config,
    }),
    listEligibleSalesUsers(),
  ]);
  const projectIds = [...new Set(handoffs.map((handoff) => handoff.projectId))];
  const salesMemberships = projectIds.length
    ? await prisma.userRole.findMany({
        where: {
          scope: "PROJECT",
          projectId: {
            in: projectIds,
          },
          role: {
            code: "SALES",
          },
        },
        select: {
          projectId: true,
          userId: true,
          user: {
            select: {
              emailVerified: true,
              accounts: {
                where: {
                  providerId: "credential",
                },
                select: {
                  id: true,
                },
              },
            },
          },
        },
      })
    : [];
  const salesByProject = new Map<
    string,
    Array<(typeof salesMemberships)[number] & { valid: boolean }>
  >();
  for (const membership of salesMemberships) {
    if (!membership.projectId) {
      continue;
    }
    const existing = salesByProject.get(membership.projectId) ?? [];
    existing.push({
      ...membership,
      valid:
        membership.user.emailVerified &&
        membership.user.accounts.length > 0,
    });
    salesByProject.set(membership.projectId, existing);
  }
  const historicalOwnersByProject = new Map<string, Set<string>>();
  for (const handoff of handoffs) {
    if (!handoff.assignedToId) {
      continue;
    }
    const owners =
      historicalOwnersByProject.get(handoff.projectId) ?? new Set<string>();
    owners.add(handoff.assignedToId);
    historicalOwnersByProject.set(handoff.projectId, owners);
  }

  const pending = handoffs
    .flatMap((handoff): PendingSalesAssignment[] => {
      if (
        handoff.selectionState !== "CURRENT_COMPLETED" ||
        handoff.status === "CLOSED" ||
        handoff.boundRequirementId === null ||
        handoff.boundSelectionRunId === null
      ) {
        return [];
      }
      const memberships = salesByProject.get(handoff.projectId) ?? [];
      const historicalOwners =
        historicalOwnersByProject.get(handoff.projectId) ?? new Set<string>();
      const assignmentState = derivePendingAssignmentState({
        assignedToId: handoff.assignedToId,
        memberships,
        historicalOwners,
      });
      if (assignmentState === null) {
        return [];
      }
      return [
        {
          handoffId: handoff.id,
          projectId: handoff.projectId,
          projectName: handoff.projectName,
          summary: handoff.summary,
          status: handoff.status,
          requirementId: handoff.boundRequirementId,
          selectionRunId: handoff.boundSelectionRunId,
          updatedAt: handoff.requirement?.updatedAt ?? handoff.createdAt,
          assignmentState,
          assignmentActionable: isSalesAssignmentActionable(assignmentState),
        },
      ];
    });

  return {
    pending,
    candidates,
  };
}

export async function assignSalesHandoff(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesAssignmentCommandResult> {
  return executeSalesAssignmentCommand(input);
}

export async function grantSalesQualification(input: {
  identity: SalesCommandIdentity;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesQualificationCommandResult> {
  return executeSalesQualificationCommand(input);
}
