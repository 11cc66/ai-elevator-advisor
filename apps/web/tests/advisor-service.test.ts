import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appendMessage: vi.fn(),
  conversationBelongsToProject: vi.fn(),
  createConversation: vi.fn(),
  createRequirementVersion: vi.fn(),
  getLatestRequirement: vi.fn(),
  listConversations: vi.fn(),
  listMessages: vi.fn(),
}));

vi.mock("../src/modules/mvp/store", () => mocks);

import { startAdvisorConversation } from "../src/modules/advisor/service";

describe("startAdvisorConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLatestRequirement.mockResolvedValue(null);
    mocks.createConversation.mockResolvedValue({
      id: "conversation-1",
    });
    mocks.createRequirementVersion.mockImplementation(
      async (input: unknown) => input,
    );
    mocks.appendMessage.mockImplementation(
      async (input: unknown) => input,
    );
  });

  it.each([
    {
      scenario: "OLD_BUILDING_ADDITION" as const,
      specificField: null,
    },
    {
      scenario: "EXISTING_ELEVATOR_RENOVATION" as const,
      specificField: "existingElevatorDescription",
    },
    {
      scenario: "NEW_BUILDING_INSTALLATION" as const,
      specificField: "drawingStatus",
    },
  ])(
    "uses the shared missing-field rules for $scenario",
    async ({ scenario, specificField }) => {
      await startAdvisorConversation({
        projectId: "project-1",
        userId: "customer-1",
        installationScenario: scenario,
      });

      const creation = mocks.createRequirementVersion.mock.calls[0]?.[0] as {
        fields: { missingFields: string[] };
        missingFields: string[];
      };
      expect(creation.fields.missingFields).toEqual([
        "buildingUse",
        "floorCount",
        "buildingHeightOrFloorHeight",
        "budgetMax",
        "externalInstallationAllowed",
        ...(specificField ? [specificField] : []),
      ]);
      expect(creation.missingFields).toEqual(
        creation.fields.missingFields,
      );
      if (specificField) {
        const questionFragment =
          specificField === "drawingStatus"
            ? "图纸"
            : "现有电梯";
        expect(mocks.appendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining(questionFragment),
          }),
        );
      }
    },
  );
});
