import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executeSalesListCommand: vi.fn(),
  executeSalesCurrentHandoffReadCommand: vi.fn(),
  executeSalesHandoffReviewSummaryCommand: vi.fn(),
  newSalesCommandRequestId: vi.fn(),
  getLatestRequirement: vi.fn(),
  getRequirementById: vi.fn(),
  listSelectionRuns: vi.fn(),
}));

vi.mock("../src/modules/mvp/sales-command-claim", () => ({
  executeSalesListCommand: mocks.executeSalesListCommand,
  executeSalesCurrentHandoffReadCommand: mocks.executeSalesCurrentHandoffReadCommand,
  executeCustomerSalesHandoffProgressReadCommand: vi.fn(),
  executeSalesHandoffReviewSummaryCommand:
    mocks.executeSalesHandoffReviewSummaryCommand,
  newSalesCommandRequestId: mocks.newSalesCommandRequestId,
}));

vi.mock("../src/modules/mvp/store", () => ({
  getLatestRequirement: mocks.getLatestRequirement,
  getRequirementById: mocks.getRequirementById,
  getLatestSalesHandoff: vi.fn(),
  hasProjectSalesAssignment: vi.fn(),
  listSelectionRuns: mocks.listSelectionRuns,
}));

import { loadControlledCurrentSalesHandoff, loadControlledSalesHandoffs } from "../src/modules/mvp/sales-command-read";
import { AppError } from "../src/server/http/errors";

const requirement = {
  id: "DEMO-requirement-current",
  status: "CUSTOMER_CONFIRMED",
  version: 2,
  installationScenario: "OLD_BUILDING_ADDITION",
  fields: {},
  missingFields: [],
};
const historicalRequirement = {
  ...requirement,
  id: "DEMO-requirement-old",
  version: 1,
};
const currentRun = {
  id: "DEMO-run-current",
  requirementId: requirement.id,
  status: "COMPLETED",
  rulesVersion: "DEMO_MOCK",
  result: {
    status: "COMPLETED",
    recommendations: [],
    alternatives: [],
    improvementCandidates: [],
  },
  createdAt: new Date("2026-11-27T01:00:00.000Z"),
};

describe("controlled SalesHandoff reads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.newSalesCommandRequestId.mockReturnValue(
      "DEMO-summary-request-0001",
    );
    mocks.executeSalesHandoffReviewSummaryCommand.mockResolvedValue({
      snapshotState: "NOT_SHARED",
      items: [],
    });
    mocks.getLatestRequirement.mockResolvedValue(requirement);
    mocks.getRequirementById.mockImplementation(
      async (input: { requirementId: string }) =>
        input.requirementId === historicalRequirement.id
          ? historicalRequirement
          : requirement,
    );
    mocks.listSelectionRuns.mockResolvedValue([currentRun]);
  });

  it("reads the authorized project handoff by real ID, preferring the current binding", async () => {
    const args = {
      actorUserId: "DEMO-user-sales",
      authSessionId: "DEMO-session-0001",
      requestId: "DEMO-request-00000001",
      projectId: "DEMO-project-1",
      projectName: "DEMO 项目",
      config: { keyId: "test-sales-v2-r1", secret: Buffer.alloc(32, 1) },
    };
    const current = { id: "current", projectId: args.projectId, contextState: "ACTIONABLE" };
    mocks.executeSalesListCommand.mockResolvedValueOnce({
      total: 3,
      handoffs: [
        { ...current, id: "unrelated", projectId: "DEMO-project-2" },
        { ...current, id: "history", contextState: "HISTORICAL" },
        current,
      ],
    });
    mocks.executeSalesCurrentHandoffReadCommand.mockResolvedValueOnce(current);

    await expect(loadControlledCurrentSalesHandoff(args)).resolves.toMatchObject({ id: "current" });
    expect(mocks.executeSalesCurrentHandoffReadCommand).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: args.projectId, handoffId: "current" }),
    );
    expect(mocks.executeSalesHandoffReviewSummaryCommand).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: args.projectId, handoffId: "current" }),
    );
  });

  it("does not read an unrelated handoff when no visible row matches", async () => {
    mocks.executeSalesListCommand.mockResolvedValueOnce({
      total: 1,
      handoffs: [{ id: "unrelated", projectId: "DEMO-project-2", contextState: "ACTIONABLE" }],
    });
    await expect(loadControlledCurrentSalesHandoff({
      actorUserId: "DEMO-sales",
      authSessionId: "DEMO-session",
      requestId: "DEMO-request",
      projectId: "DEMO-project-1",
      projectName: "DEMO 项目",
      config: { keyId: "test-sales-v2-r1", secret: Buffer.alloc(32, 1) },
    })).resolves.toBeNull();
    expect(mocks.executeSalesCurrentHandoffReadCommand).not.toHaveBeenCalled();
  });

  it("keeps an unassigned project accessible when its review summary is unavailable", async () => {
    const handoff = { id: "DEMO-unassigned", projectId: "DEMO-project-1", contextState: "ACTIONABLE" };
    mocks.executeSalesListCommand.mockResolvedValueOnce({ total: 1, handoffs: [handoff] });
    mocks.executeSalesCurrentHandoffReadCommand.mockResolvedValueOnce(handoff);
    mocks.executeSalesHandoffReviewSummaryCommand.mockRejectedValueOnce(
      new AppError("SALES_HANDOFF_NOT_FOUND", "销售交接不存在。", 404),
    );
    await expect(loadControlledCurrentSalesHandoff({
      actorUserId: "DEMO-admin",
      authSessionId: "DEMO-session",
      requestId: "DEMO-request",
      projectId: handoff.projectId,
      projectName: "DEMO 项目",
      config: { keyId: "test-sales-v2-r1", secret: Buffer.alloc(32, 1) },
    })).resolves.toEqual({ ...handoff, reviewSummary: undefined });
  });

  it("uses exact bound IDs even when a historical handoff is newer", async () => {
    mocks.executeSalesListCommand.mockResolvedValue({
      total: 2,
      handoffs: [
        {
          id: "DEMO-handoff-history",
          projectId: "DEMO-project-1",
          projectName: "DEMO 项目",
          boundRequirementId: historicalRequirement.id,
          boundSelectionRunId: "DEMO-run-old",
          status: "IN_FOLLOW_UP",
          summary: "DEMO_MOCK history",
          budgetConcern: null,
          createdAt: new Date("2026-11-27T01:00:00.000Z"),
          updatedAt: new Date("2026-11-27T05:00:00.000Z"),
          currentSelectionStatus: "COMPLETED",
          notes: [],
          contextState: "HISTORICAL",
          currentRequirementId: requirement.id,
          currentSelectionRunId: currentRun.id,
        },
        {
          id: "DEMO-handoff-current",
          projectId: "DEMO-project-1",
          projectName: "DEMO 项目",
          boundRequirementId: requirement.id,
          boundSelectionRunId: currentRun.id,
          status: "PENDING_FOLLOW_UP",
          summary: "DEMO_MOCK current",
          budgetConcern: null,
          createdAt: new Date("2026-11-27T01:30:00.000Z"),
          updatedAt: new Date("2026-11-27T02:00:00.000Z"),
          currentSelectionStatus: "COMPLETED",
          notes: [{
            id: "DEMO-note-sales",
            contactStatus: "已联系",
            note: "DEMO_MOCK authorized sales note",
            statusAfter: "IN_FOLLOW_UP",
            createdAt: new Date("2026-11-27T02:10:00.000Z"),
          }],
          contextState: "ACTIONABLE",
          currentRequirementId: requirement.id,
          currentSelectionRunId: currentRun.id,
        },
      ],
    });

    const handoffs = await loadControlledSalesHandoffs({
      actorUserId: "DEMO-user-sales",
      authSessionId: "DEMO-session-0001",
      requestId: "DEMO-request-00000001",
      config: {
        keyId: "test-sales-v2-r1",
        secret: Buffer.alloc(32, 1),
      },
    });

    expect(handoffs.find((row) => row.id === "DEMO-handoff-current"))
      .toMatchObject({
        selectionState: "CURRENT_COMPLETED",
        selectionActionable: true,
        handoffRequiresReview: false,
        reviewSummary: {
          snapshotState: "NOT_SHARED",
          items: [],
        },
        notes: [{
          id: "DEMO-note-sales",
          note: "DEMO_MOCK authorized sales note",
        }],
      });
    expect(handoffs.find((row) => row.id === "DEMO-handoff-history"))
      .toMatchObject({
        selectionState: "STALE",
        selectionActionable: false,
        handoffRequiresReview: true,
        requirement: { id: historicalRequirement.id, version: 1 },
      });
  });

  it("does not fall back to an older confirmed requirement when the latest is draft", async () => {
    mocks.getLatestRequirement.mockResolvedValue({
      ...requirement,
      id: "DEMO-requirement-draft",
      status: "DRAFT",
      version: 3,
    });
    mocks.executeSalesListCommand.mockResolvedValue({
      total: 1,
      handoffs: [{
        id: "DEMO-handoff-old",
        projectId: "DEMO-project-1",
        projectName: "DEMO 项目",
        boundRequirementId: requirement.id,
        boundSelectionRunId: currentRun.id,
        status: "IN_FOLLOW_UP",
        summary: "DEMO_MOCK old context",
        budgetConcern: null,
        createdAt: new Date("2026-11-27T01:00:00.000Z"),
        updatedAt: new Date("2026-11-27T02:00:00.000Z"),
        currentSelectionStatus: "COMPLETED",
        notes: [],
        contextState: "ACTIONABLE",
        currentRequirementId: requirement.id,
        currentSelectionRunId: currentRun.id,
      }],
    });

    const [handoff] = await loadControlledSalesHandoffs({
      actorUserId: "DEMO-user-sales",
      authSessionId: "DEMO-session-0001",
      requestId: "DEMO-request-00000002",
      config: {
        keyId: "test-sales-v2-r1",
        secret: Buffer.alloc(32, 1),
      },
    });
    expect(handoff).toMatchObject({
      selectionState: "REQUIREMENT_NOT_CONFIRMED",
      selectionActionable: false,
      handoffRequiresReview: false,
      requirement: { id: requirement.id, version: 2 },
    });
  });

  it("isolates a non-owner summary denial from the authorized list row", async () => {
    mocks.executeSalesListCommand.mockResolvedValue({
      total: 1,
      handoffs: [{
        id: "DEMO-handoff-current",
        projectId: "DEMO-project-1",
        projectName: "DEMO 项目",
        boundRequirementId: requirement.id,
        boundSelectionRunId: currentRun.id,
        status: "PENDING_FOLLOW_UP",
        summary: "DEMO_MOCK current",
        budgetConcern: null,
        createdAt: new Date("2026-11-27T01:30:00.000Z"),
        updatedAt: new Date("2026-11-27T02:00:00.000Z"),
        currentSelectionStatus: "COMPLETED",
        notes: [],
        contextState: "ACTIONABLE",
        currentRequirementId: requirement.id,
        currentSelectionRunId: currentRun.id,
      }],
    });
    mocks.executeSalesHandoffReviewSummaryCommand.mockRejectedValue(
      new AppError(
        "SALES_HANDOFF_NOT_FOUND",
        "销售交接不存在。",
        404,
      ),
    );

    const [handoff] = await loadControlledSalesHandoffs({
      actorUserId: "DEMO-user-sales",
      authSessionId: "DEMO-session-0001",
      requestId: "DEMO-request-00000003",
      config: {
        keyId: "test-sales-v2-r1",
        secret: Buffer.alloc(32, 1),
      },
    });
    expect(handoff).toBeDefined();
    expect(handoff?.id).toBe("DEMO-handoff-current");
    expect(handoff?.reviewSummary).toBeUndefined();

    mocks.executeSalesHandoffReviewSummaryCommand.mockRejectedValue(
      new AppError(
        "SALES_ACCESS_DENIED",
        "没有销售命令权限。",
        403,
      ),
    );
    const [forbiddenHandoff] = await loadControlledSalesHandoffs({
      actorUserId: "DEMO-user-admin",
      authSessionId: "DEMO-session-0002",
      requestId: "DEMO-request-00000004",
      config: {
        keyId: "test-sales-v2-r1",
        secret: Buffer.alloc(32, 1),
      },
    });
    expect(forbiddenHandoff?.id).toBe("DEMO-handoff-current");
    expect(forbiddenHandoff?.reviewSummary).toBeUndefined();
  });
});
