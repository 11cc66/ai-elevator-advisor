import { describe, expect, it } from "vitest";

import {
  applyServerRequirementToDraft,
  createRequirementFormValues,
} from "../src/modules/advisor/form-state";

function requirement(input: {
  id: string;
  floorCount?: number;
  stopCount?: number;
  budgetMax?: number;
  externalInstallationAllowed?: boolean;
  wheelchairAccessRequired?: boolean;
  shaftWidthMm?: number;
}) {
  return {
    id: input.id,
    installationScenario: "OLD_BUILDING_ADDITION" as const,
    version: Number(input.id.replace(/\D/g, "")) || 1,
    status: "DRAFT" as const,
    missingFields: [],
    fields: {
      buildingUse: "住宅",
      floorCount: input.floorCount,
      stopCount: input.stopCount,
      budgetMax: input.budgetMax,
      externalInstallationAllowed:
        input.externalInstallationAllowed,
      wheelchairAccessRequired: input.wheelchairAccessRequired,
      shaftWidthMm: input.shaftWidthMm,
    },
  };
}

describe("advisor form state", () => {
  it("preserves dirty fields while synchronising untouched chat updates", () => {
    const current = requirement({
      id: "requirement-1",
      floorCount: 7,
      budgetMax: 500_000,
    });
    const values = createRequirementFormValues(current);
    values.floorCount = "9";
    values.budgetMax = "600000";
    const next = requirement({
      id: "requirement-2",
      floorCount: 7,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
    });

    const merged = applyServerRequirementToDraft({
      currentValues: values,
      dirtyFields: new Set(["floorCount", "budgetMax"]),
      previousRequirement: current,
      nextRequirement: next,
    });

    expect(merged.values.floorCount).toBe("9");
    expect(merged.values.budgetMax).toBe("600000");
    expect(merged.values.externalInstallationAllowed).toBe("false");
    expect(merged.conflictFields).toEqual([]);
  });

  it("reports same-field chat and unsaved-edit conflicts without overwriting local input", () => {
    const current = requirement({
      id: "requirement-1",
      floorCount: 7,
    });
    const values = createRequirementFormValues(current);
    values.floorCount = "9";
    const next = requirement({
      id: "requirement-2",
      floorCount: 8,
    });

    const merged = applyServerRequirementToDraft({
      currentValues: values,
      dirtyFields: new Set(["floorCount"]),
      previousRequirement: current,
      nextRequirement: next,
    });

    expect(merged.values.floorCount).toBe("9");
    expect(merged.conflictFields).toEqual(["floorCount"]);
  });

  it("marks both local edits and server changes for review after a 409 sync", () => {
    const current = {
      ...requirement({
        id: "requirement-4",
        floorCount: 8,
      }),
      fields: {
        ...requirement({
          id: "requirement-4",
          floorCount: 8,
        }).fields,
        buildingHeight: 24,
      },
    };
    const values = createRequirementFormValues(current);
    values.floorCount = "9";
    const next = requirement({
      id: "requirement-5",
      floorCount: 8,
    });

    const merged = applyServerRequirementToDraft({
      currentValues: values,
      dirtyFields: new Set(["floorCount"]),
      previousRequirement: current,
      nextRequirement: next,
    });

    expect(merged.values.floorCount).toBe("9");
    expect(merged.values.buildingHeight).toBe("");
    expect(merged.serverChangedFields).toEqual(["buildingHeight"]);
    expect(merged.reviewFields).toEqual([
      "floorCount",
      "buildingHeight",
    ]);
  });

  it("round-trips actual stops and sourced site measurements through the form", () => {
    const current = requirement({
      id: "requirement-8",
      floorCount: 8,
      stopCount: 8,
      wheelchairAccessRequired: true,
      shaftWidthMm: 1600,
    });
    const values = createRequirementFormValues(current);

    expect(values.floorCount).toBe("8");
    expect(values.stopCount).toBe("8");
    expect(values.wheelchairAccessRequired).toBe("true");
    expect(values.shaftWidthMm).toBe("1600");

    const next = requirement({
      id: "requirement-9",
      floorCount: 8,
      stopCount: 7,
      wheelchairAccessRequired: false,
      shaftWidthMm: 1700,
    });
    const merged = applyServerRequirementToDraft({
      currentValues: values,
      dirtyFields: new Set(["shaftWidthMm"]),
      previousRequirement: current,
      nextRequirement: next,
    });

    expect(merged.values.stopCount).toBe("7");
    expect(merged.values.wheelchairAccessRequired).toBe("false");
    expect(merged.values.shaftWidthMm).toBe("1600");
    expect(merged.conflictFields).toEqual(["shaftWidthMm"]);
  });
});
