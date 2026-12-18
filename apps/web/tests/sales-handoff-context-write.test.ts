import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectionResult } from "../../../packages/selection-engine/src/index";

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn(),
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(),
    },
    appendAuditLog: vi.fn(async () => undefined),
  };
});

vi.mock("@/server/prisma", () => ({
  prisma: mocks.prisma,
}));

vi.mock("@/modules/audit/log", () => ({
  appendAuditLog: mocks.appendAuditLog,
}));

import {
  addSalesFollowUp,
  createSalesHandoff,
  createSelectionRun,
  listSalesHandoffs,
} from "../src/modules/mvp/store";

const currentRequirement = {
  id: "DEMO-requirement-v2",
  status: "CUSTOMER_CONFIRMED",
  version: 2,
};

const oldRequirement = {
  id: "DEMO-requirement-v1",
  status: "CUSTOMER_CONFIRMED",
  version: 1,
};

const oldSelection = {
  id: "DEMO-selection-v1",
  requirementId: "DEMO-requirement-v1",
  status: "COMPLETED",
  createdAt: new Date("2026-11-27T01:00:00.000Z"),
};

const currentSelection = {
  id: "DEMO-selection-v2",
  requirementId: currentRequirement.id,
  status: "COMPLETED",
  createdAt: new Date("2026-11-27T02:00:00.000Z"),
};

function configureDatabase(input: {
  requirement: typeof currentRequirement | null;
  selectionRuns: readonly (typeof oldSelection)[];
  handoffUpdatedAt?: Date;
  handoffStatus?: "PENDING_FOLLOW_UP" | "IN_FOLLOW_UP" | "CLOSED";
  existingHandoff?: boolean;
  exactHandoff?: {
    status: "PENDING_FOLLOW_UP" | "IN_FOLLOW_UP" | "CLOSED";
    samePayload: boolean;
  } | null;
}) {
  const hasExistingHandoff = input.existingHandoff ?? true;
  mocks.tx.$queryRaw.mockImplementation(
    async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('INSERT INTO "sales_handoff"')) {
        return [{ id: "DEMO-handoff-current" }];
      }
      if (sql.includes('FROM "project"')) {
        return [{ id: "DEMO-project-1" }];
      }
      if (sql.includes('FROM "sales_handoff"')) {
        if (sql.includes('"createPayload"')) {
          return input.exactHandoff
            ? [{
                id: "DEMO-handoff-1",
                status: input.exactHandoff.status,
                samePayload: input.exactHandoff.samePayload,
              }]
            : [];
        }
        return hasExistingHandoff
          ? [{
              id: "DEMO-handoff-1",
              projectId: "DEMO-project-1",
              status: input.handoffStatus ?? "IN_FOLLOW_UP",
              updatedAt:
                input.handoffUpdatedAt ??
                new Date("2026-11-27T03:00:00.000Z"),
            }]
          : [];
      }
      if (sql.includes('FROM "building_requirement"')) {
        return input.requirement ? [input.requirement] : [];
      }
      if (sql.includes('FROM "selection_run"')) {
        return input.selectionRuns;
      }
      return [];
    },
  );
  mocks.tx.$executeRaw.mockResolvedValue(1);
  mocks.prisma.$transaction.mockImplementation(
    async (
      callback: (tx: typeof mocks.tx) => Promise<unknown>,
    ) => callback(mocks.tx),
  );
}

function salesHandoffWriteQueryCount(): number {
  return mocks.tx.$queryRaw.mock.calls.filter(([strings]) =>
    strings.join("?").includes('INSERT INTO "sales_handoff"'),
  ).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.SALES_HANDOFF_MULTI_CONTEXT_WRITE;
});

describe("SalesHandoff application write context", () => {
  it("rejects direct handoff creation when the only selection belongs to an old requirement", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection],
    });

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK stale handoff attempt",
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CONTEXT_STALE",
      status: 409,
    });
    expect(salesHandoffWriteQueryCount()).toBe(0);
  });

  it("does not bypass the handoff gate when no completed selection exists", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [],
      existingHandoff: false,
    });

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK no-selection handoff attempt",
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_SELECTION_REQUIRED",
      status: 409,
    });
    expect(salesHandoffWriteQueryCount()).toBe(0);
  });

  it("allows first handoff creation after a selection matches the current requirement", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      existingHandoff: false,
    });

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK current handoff",
      }),
    ).resolves.toBe("DEMO-handoff-current");
    expect(salesHandoffWriteQueryCount()).toBe(1);
  });

  it("returns the existing handoff for the same exact context and payload", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffUpdatedAt: new Date("2026-11-27T03:00:00.000Z"),
      exactHandoff: {
        status: "IN_FOLLOW_UP",
        samePayload: true,
      },
    });

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK refreshed current handoff",
      }),
    ).resolves.toBe("DEMO-handoff-1");
    expect(salesHandoffWriteQueryCount()).toBe(0);
  });

  it("rejects creation updates for a closed handoff", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffStatus: "CLOSED",
      exactHandoff: {
        status: "CLOSED",
        samePayload: false,
      },
    });

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK closed handoff attempt",
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CLOSED",
      status: 409,
    });
    expect(salesHandoffWriteQueryCount()).toBe(0);
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("creates a separate handoff after a new context while keeping the old handoff read-only", async () => {
    const handoffUpdatedAt = new Date("2026-11-27T01:30:00.000Z");
    const oldHandoff = {
      id: "DEMO-handoff-1",
      projectId: "DEMO-project-1",
      status: "IN_FOLLOW_UP" as const,
      summary: "DEMO_MOCK old requirement summary",
      budgetConcern: "DEMO_MOCK old budget concern",
      createdAt: new Date("2026-11-27T01:00:00.000Z"),
      updatedAt: handoffUpdatedAt,
      notes: [{
        id: "DEMO-note-1",
        contactStatus: "已联系",
        note: "DEMO_MOCK old note",
        createdAt: new Date("2026-11-27T01:20:00.000Z"),
      }],
    };
    const before = structuredClone(oldHandoff);
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffStatus: oldHandoff.status,
      handoffUpdatedAt: oldHandoff.updatedAt,
      exactHandoff: null,
    });
    process.env.SALES_HANDOFF_MULTI_CONTEXT_WRITE = "true";

    await expect(
      createSalesHandoff({
        projectId: "DEMO-project-1",
        createdById: "DEMO-user-admin",
        summary: "DEMO_MOCK replacement summary",
        budgetConcern: "DEMO_MOCK replacement budget concern",
      }),
    ).resolves.toBe("DEMO-handoff-current");

    expect(salesHandoffWriteQueryCount()).toBe(1);
    expect(oldHandoff).toEqual(before);

    await expect(
      addSalesFollowUp({
        handoffId: oldHandoff.id,
        authorUserId: "DEMO-user-sales",
        data: {
          projectId: "DEMO-project-1",
          status: "CUSTOMER_RESPONDED",
          contactStatus: "客户已回复",
          note: "DEMO_MOCK follow-up after new selection",
        },
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CONTEXT_STALE",
      status: 409,
    });

    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    expect(oldHandoff).toEqual(before);
  });

  it("rejects direct follow-up writes for a stale selection context", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection],
    });

    await expect(
      addSalesFollowUp({
        handoffId: "DEMO-handoff-1",
        authorUserId: "DEMO-user-sales",
        data: {
          projectId: "DEMO-project-1",
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "DEMO_MOCK stale follow-up attempt",
        },
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CONTEXT_STALE",
      status: 409,
    });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects follow-up until an older handoff is refreshed for a newer current selection", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffUpdatedAt: new Date("2026-11-27T01:30:00.000Z"),
    });

    await expect(
      addSalesFollowUp({
        handoffId: "DEMO-handoff-1",
        authorUserId: "DEMO-user-sales",
        data: {
          projectId: "DEMO-project-1",
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "DEMO_MOCK old handoff attempt",
        },
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CONTEXT_STALE",
      status: 409,
    });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("allows direct follow-up writes after the current requirement has a completed selection", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffUpdatedAt: new Date("2026-11-27T03:00:00.000Z"),
    });

    await expect(
      addSalesFollowUp({
        handoffId: "DEMO-handoff-1",
        authorUserId: "DEMO-user-sales",
        data: {
          projectId: "DEMO-project-1",
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "DEMO_MOCK current follow-up",
        },
      }),
    ).resolves.toBeUndefined();
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it("rejects status and note changes for a closed handoff", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection, currentSelection],
      handoffStatus: "CLOSED",
    });

    await expect(
      addSalesFollowUp({
        handoffId: "DEMO-handoff-1",
        authorUserId: "DEMO-user-sales",
        data: {
          projectId: "DEMO-project-1",
          status: "IN_FOLLOW_UP",
          contactStatus: "已联系",
          note: "DEMO_MOCK closed handoff attempt",
        },
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_CLOSED",
      status: 409,
    });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe("selection-run application write context", () => {
  const noMatchResult: SelectionResult = {
    status: "NO_VALID_MATCH",
    rulesVersion: "DEMO_MOCK",
    recommendations: [],
    alternatives: [],
    improvementCandidates: [],
    missingInformation: [],
    riskWarnings: [],
    professionalReviewRequired: true,
    derivedTargets: {},
  };

  it("rejects selection creation when the requirement changed after the read", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection],
    });

    await expect(
      createSelectionRun({
        projectId: "DEMO-project-1",
        requirementId: "DEMO-requirement-v1",
        expectedRequirementVersion: 1,
        createdById: "DEMO-user-customer",
        inputSnapshot: {
          requirementId: "DEMO-requirement-v1",
          requirementVersion: 1,
        },
        result: noMatchResult,
      }),
    ).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
      status: 409,
    });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("allows selection creation for the latest confirmed requirement", async () => {
    configureDatabase({
      requirement: currentRequirement,
      selectionRuns: [oldSelection],
    });

    await expect(
      createSelectionRun({
        projectId: "DEMO-project-1",
        requirementId: currentRequirement.id,
        expectedRequirementVersion: currentRequirement.version,
        createdById: "DEMO-user-customer",
        inputSnapshot: {
          requirementId: currentRequirement.id,
          requirementVersion: currentRequirement.version,
        },
        result: noMatchResult,
      }),
    ).resolves.toMatchObject({
      projectId: "DEMO-project-1",
      requirementId: currentRequirement.id,
      status: "NO_VALID_MATCH",
    });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe("SalesHandoff list context", () => {
  it("returns old selection history, notes, and a stale current context", async () => {
    const note = {
      id: "DEMO-note-1",
      contactStatus: "已联系",
      note: "DEMO_MOCK historical note",
      createdAt: new Date("2026-11-27T03:00:00.000Z"),
    };
    mocks.prisma.$queryRaw.mockImplementation(
      async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        const sql = strings.join("?");
        if (sql.includes('FROM "sales_handoff" h')) {
          return [
            {
              id: "DEMO-handoff-1",
              projectId: "DEMO-project-1",
              projectName: "DEMO 旧楼加装项目",
              status: "IN_FOLLOW_UP",
              summary: "DEMO_MOCK handoff",
              budgetConcern: null,
              boundRequirementId: "DEMO-requirement-v1",
              boundSelectionRunId: "DEMO-selection-v1",
              createdAt: new Date("2026-11-27T01:30:00.000Z"),
              updatedAt: new Date("2026-11-27T01:30:00.000Z"),
            },
          ];
        }
        if (sql.includes('FROM "sales_follow_up_note"')) {
          return [note];
        }
        if (sql.includes('FROM "building_requirement"')) {
          if (
            sql.includes('WHERE "id" =') &&
            values[0] === oldRequirement.id
          ) {
            return [oldRequirement];
          }
          return [currentRequirement];
        }
        if (sql.includes('FROM "selection_run"')) {
          return [oldSelection];
        }
        return [];
      },
    );

    const [handoff] = await listSalesHandoffs();
    expect(handoff).toMatchObject({
      id: "DEMO-handoff-1",
      selectionState: "STALE",
      selectionActionable: false,
      currentSelectionStatus: null,
      selectionRun: null,
      notes: [note],
      followUpNotes: [note],
      selectionRuns: [oldSelection],
      requirement: oldRequirement,
    });
  });

  it("keeps a legacy unbound handoff readable but non-actionable", async () => {
    mocks.prisma.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray) => {
        const sql = strings.join("?");
        if (sql.includes('FROM "sales_handoff" h')) {
          return [{
            id: "DEMO-handoff-legacy",
            projectId: "DEMO-project-1",
            projectName: "DEMO 旧楼加装项目",
            status: "IN_FOLLOW_UP",
            summary: "DEMO_MOCK legacy",
            budgetConcern: null,
            boundRequirementId: null,
            boundSelectionRunId: null,
            createdAt: new Date("2026-11-27T01:00:00.000Z"),
            updatedAt: new Date("2026-11-27T01:30:00.000Z"),
          }];
        }
        if (sql.includes('FROM "sales_follow_up_note"')) {
          return [];
        }
        if (sql.includes('FROM "building_requirement"')) {
          return [currentRequirement];
        }
        if (sql.includes('FROM "selection_run"')) {
          return [oldSelection, currentSelection];
        }
        return [];
      },
    );

    const [handoff] = await listSalesHandoffs();
    expect(handoff).toMatchObject({
      selectionState: "LEGACY_UNBOUND",
      selectionActionable: false,
      handoffRequiresReview: false,
    });
  });

  it("lists old and new bound handoffs together without reviving the old context", async () => {
    mocks.prisma.$queryRaw.mockImplementation(
      async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        const sql = strings.join("?");
        if (sql.includes('FROM "sales_handoff" h')) {
          return [
            {
              id: "DEMO-handoff-new",
              projectId: "DEMO-project-1",
              projectName: "DEMO 旧楼加装项目",
              status: "PENDING_FOLLOW_UP",
              summary: "DEMO_MOCK new",
              budgetConcern: null,
              boundRequirementId: currentRequirement.id,
              boundSelectionRunId: currentSelection.id,
              createdAt: new Date("2026-11-27T03:00:00.000Z"),
              updatedAt: new Date("2026-11-27T03:00:00.000Z"),
            },
            {
              id: "DEMO-handoff-old",
              projectId: "DEMO-project-1",
              projectName: "DEMO 旧楼加装项目",
              status: "IN_FOLLOW_UP",
              summary: "DEMO_MOCK old",
              budgetConcern: null,
              boundRequirementId: oldSelection.requirementId,
              boundSelectionRunId: oldSelection.id,
              createdAt: new Date("2026-11-27T01:00:00.000Z"),
              updatedAt: new Date("2026-11-27T01:30:00.000Z"),
            },
          ];
        }
        if (sql.includes('FROM "sales_follow_up_note"')) {
          return [];
        }
        if (sql.includes('FROM "building_requirement"')) {
          if (
            sql.includes('WHERE "id" =') &&
            values[0] === oldRequirement.id
          ) {
            return [oldRequirement];
          }
          return [currentRequirement];
        }
        if (sql.includes('FROM "selection_run"')) {
          return [oldSelection, currentSelection];
        }
        return [];
      },
    );

    const handoffs = await listSalesHandoffs();
    expect(handoffs[0]).toMatchObject({
      id: "DEMO-handoff-new",
      selectionState: "CURRENT_COMPLETED",
      selectionActionable: true,
      requirement: { id: currentRequirement.id, version: 2 },
    });
    expect(handoffs[1]).toMatchObject({
      id: "DEMO-handoff-old",
      selectionState: "STALE",
      selectionActionable: false,
      handoffRequiresReview: true,
      requirement: { id: oldRequirement.id, version: 1 },
    });
  });
});
