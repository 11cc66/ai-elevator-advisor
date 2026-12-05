import { describe, expect, it } from "vitest";

import {
  resolveCurrentSelectionRun,
  resolveSalesHandoffSelection,
} from "../src/modules/workbench/selection-consistency";

const currentRequirementId = "requirement-current";

function run(input: {
  id: string;
  requirementId?: string;
  status?: string;
  createdAt: string;
}) {
  return {
    id: input.id,
    requirementId: input.requirementId ?? currentRequirementId,
    status: input.status ?? "COMPLETED",
    createdAt: new Date(input.createdAt),
  };
}

describe("resolveCurrentSelectionRun", () => {
  it("A: returns a completed run linked to the current requirement", () => {
    const current = run({
      id: "run-current",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const resolution = resolveCurrentSelectionRun(
      currentRequirementId,
      [current],
    );

    expect(resolution).toEqual({ kind: "CURRENT", run: current });
  });

  it("B: does not use an old completed run when the current requirement has no run", () => {
    const old = run({
      id: "run-old",
      requirementId: "requirement-old",
      createdAt: "2026-11-27T05:00:00.000Z",
    });

    expect(
      resolveCurrentSelectionRun(currentRequirementId, [old]),
    ).toEqual({ kind: "NO_MATCH" });
  });

  it("C: finds the current requirement run even when an old run is newer", () => {
    const current = run({
      id: "run-current",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const newerOld = run({
      id: "run-old",
      requirementId: "requirement-old",
      createdAt: "2026-11-27T05:00:00.000Z",
    });

    expect(
      resolveCurrentSelectionRun(currentRequirementId, [
        newerOld,
        current,
      ]),
    ).toEqual({ kind: "CURRENT", run: current });
  });

  it("D: uses timestamp rather than array position for multiple current runs", () => {
    const older = run({
      id: "run-current-older",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const newer = run({
      id: "run-current-newer",
      createdAt: "2026-11-27T02:00:00.000Z",
    });

    expect(
      resolveCurrentSelectionRun(currentRequirementId, [newer, older]),
    ).toEqual({ kind: "CURRENT", run: newer });
  });

  it("E: returns the current non-completed run instead of an old completed run", () => {
    const old = run({
      id: "run-old-completed",
      requirementId: "requirement-old",
      createdAt: "2026-11-27T05:00:00.000Z",
    });
    const currentPending = run({
      id: "run-current-pending",
      status: "PROCESSING",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const resolution = resolveCurrentSelectionRun(
      currentRequirementId,
      [old, currentPending],
    );

    expect(resolution).toEqual({
      kind: "CURRENT",
      run: currentPending,
    });
    expect(
      resolution.kind === "CURRENT" &&
        resolution.run.status === "COMPLETED",
    ).toBe(false);
  });

  it("F: returns NO_REQUIREMENT when no current requirement exists", () => {
    const old = run({
      id: "run-old",
      requirementId: "requirement-old",
      createdAt: "2026-11-27T05:00:00.000Z",
    });

    expect(resolveCurrentSelectionRun(null, [old])).toEqual({
      kind: "NO_REQUIREMENT",
    });
  });

  it("is conservative when the newest matching runs have equal timestamps", () => {
    const first = run({
      id: "run-a",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const second = run({
      id: "run-b",
      createdAt: "2026-11-27T01:00:00.000Z",
    });

    expect(
      resolveCurrentSelectionRun(currentRequirementId, [first, second]),
    ).toEqual({ kind: "AMBIGUOUS" });
  });

  it("is conservative when a matching timestamp is invalid", () => {
    const invalid = {
      ...run({
        id: "run-invalid",
        createdAt: "2026-11-27T01:00:00.000Z",
      }),
      createdAt: new Date(Number.NaN),
    };

    expect(
      resolveCurrentSelectionRun(currentRequirementId, [invalid]),
    ).toEqual({ kind: "INVALID_TIMESTAMP" });
  });
});

describe("resolveSalesHandoffSelection", () => {
  it("keeps handoff actionable only for a completed selection of the confirmed current requirement", () => {
    const currentRun = run({
      id: "run-current",
      createdAt: "2026-11-27T01:00:00.000Z",
    });

    expect(
      resolveSalesHandoffSelection(
        {
          id: currentRequirementId,
          status: "CUSTOMER_CONFIRMED",
        },
        [currentRun],
      ),
    ).toEqual({
      state: "CURRENT_COMPLETED",
      run: currentRun,
      hasSelectionHistory: true,
      handoffRequiresReview: false,
      isActionable: true,
    });
  });

  it("rejects the old selection after a requirement update and reopens after a new matching selection", () => {
    const oldRun = run({
      id: "run-old",
      requirementId: "requirement-v1",
      createdAt: "2026-11-27T01:00:00.000Z",
    });
    const updatedRequirement = {
      id: "requirement-v2",
      status: "CUSTOMER_CONFIRMED",
    };

    expect(
      resolveSalesHandoffSelection(updatedRequirement, [oldRun]),
    ).toMatchObject({
      state: "STALE",
      run: null,
      isActionable: false,
    });

    const newRun = run({
      id: "run-v2",
      requirementId: updatedRequirement.id,
      createdAt: "2026-11-27T02:00:00.000Z",
    });
    expect(
      resolveSalesHandoffSelection(updatedRequirement, [
        oldRun,
        newRun,
      ]),
    ).toMatchObject({
      state: "CURRENT_COMPLETED",
      run: newRun,
      isActionable: true,
    });
  });

  it("marks an older handoff as requiring review even when the current selection is completed", () => {
    const currentRun = run({
      id: "run-current",
      createdAt: "2026-11-27T02:00:00.000Z",
    });

    expect(
      resolveSalesHandoffSelection(
        {
          id: currentRequirementId,
          status: "CUSTOMER_CONFIRMED",
        },
        [currentRun],
        new Date("2026-11-27T01:00:00.000Z"),
      ),
    ).toMatchObject({
      state: "CURRENT_COMPLETED",
      handoffRequiresReview: true,
      isActionable: false,
    });
  });

  it("uses exact bound IDs rather than timestamp ordering for actionability", () => {
    const currentRun = run({
      id: "run-current",
      createdAt: "2026-11-27T02:00:00.000Z",
    });
    const requirement = {
      id: currentRequirementId,
      status: "CUSTOMER_CONFIRMED",
    };

    expect(
      resolveSalesHandoffSelection(requirement, [currentRun], {
        boundRequirementId: currentRequirementId,
        boundSelectionRunId: currentRun.id,
      }),
    ).toMatchObject({
      state: "CURRENT_COMPLETED",
      isActionable: true,
      handoffRequiresReview: false,
    });
    expect(
      resolveSalesHandoffSelection(requirement, [currentRun], {
        boundRequirementId: "requirement-old",
        boundSelectionRunId: "run-old",
      }),
    ).toMatchObject({
      state: "STALE",
      isActionable: false,
      handoffRequiresReview: true,
    });
  });

  it("keeps legacy unbound handoffs readable but non-actionable", () => {
    const currentRun = run({
      id: "run-current",
      createdAt: "2026-11-27T02:00:00.000Z",
    });

    expect(
      resolveSalesHandoffSelection(
        {
          id: currentRequirementId,
          status: "CUSTOMER_CONFIRMED",
        },
        [currentRun],
        {
          boundRequirementId: null,
          boundSelectionRunId: null,
        },
      ),
    ).toMatchObject({
      state: "LEGACY_UNBOUND",
      isActionable: false,
      handoffRequiresReview: false,
    });
  });

  it("distinguishes unconfirmed, missing, and non-completed selections", () => {
    expect(
      resolveSalesHandoffSelection(
        { id: currentRequirementId, status: "DRAFT" },
        [],
      ).state,
    ).toBe("REQUIREMENT_NOT_CONFIRMED");
    expect(
      resolveSalesHandoffSelection(
        { id: currentRequirementId, status: "CUSTOMER_CONFIRMED" },
        [],
      ).state,
    ).toBe("NOT_GENERATED");
    expect(
      resolveSalesHandoffSelection(
        { id: currentRequirementId, status: "CUSTOMER_CONFIRMED" },
        [
          run({
            id: "run-pending",
            status: "PROCESSING",
            createdAt: "2026-11-27T01:00:00.000Z",
          }),
        ],
      ).state,
    ).toBe("CURRENT_INCOMPLETE");
    expect(
      resolveSalesHandoffSelection(
        { id: currentRequirementId, status: "CUSTOMER_CONFIRMED" },
        [
          run({
            id: "run-no-match",
            status: "NO_VALID_MATCH",
            createdAt: "2026-11-27T01:00:00.000Z",
          }),
        ],
      ).state,
    ).toBe("CURRENT_NO_MATCH");
  });
});
