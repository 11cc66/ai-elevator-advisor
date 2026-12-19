export interface SelectionRunCandidate {
  id: string;
  requirementId: string;
  status: string;
  createdAt: Date;
}

export type CurrentSelectionResolution<T extends SelectionRunCandidate> =
  | {
      kind: "CURRENT";
      run: T;
    }
  | {
      kind:
        | "NO_REQUIREMENT"
        | "NO_MATCH"
        | "AMBIGUOUS"
        | "INVALID_TIMESTAMP";
    };

export type SalesHandoffSelectionState =
  | "CURRENT_COMPLETED"
  | "CURRENT_INCOMPLETE"
  | "CURRENT_NO_MATCH"
  | "STALE"
  | "NOT_GENERATED"
  | "NO_REQUIREMENT"
  | "REQUIREMENT_NOT_CONFIRMED"
  | "LEGACY_UNBOUND"
  | "AMBIGUOUS"
  | "INVALID_TIMESTAMP";

export interface SalesHandoffBinding {
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
}

export function resolveBoundSalesHandoffSelectionRun<
  T extends SelectionRunCandidate,
>(handoff: {
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  selectionRuns: readonly T[];
}): T | null {
  if (
    !handoff.boundRequirementId ||
    !handoff.boundSelectionRunId
  ) {
    return null;
  }
  return (
    handoff.selectionRuns.find(
      (run) =>
        run.id === handoff.boundSelectionRunId &&
        run.requirementId === handoff.boundRequirementId,
    ) ?? null
  );
}

export interface SalesHandoffSelectionContext<
  T extends SelectionRunCandidate,
> {
  state: SalesHandoffSelectionState;
  run: T | null;
  hasSelectionHistory: boolean;
  handoffRequiresReview: boolean;
  isActionable: boolean;
}

export function resolveSalesHandoffSelection<
  T extends SelectionRunCandidate,
>(
  requirement: {
    id: string;
    status: string;
  } | null,
  runs: readonly T[],
  handoffContext?: Date | SalesHandoffBinding | null,
): SalesHandoffSelectionContext<T> {
  const hasSelectionHistory = runs.length > 0;
  if (!requirement) {
    return {
      state: "NO_REQUIREMENT",
      run: null,
      hasSelectionHistory,
      handoffRequiresReview: false,
      isActionable: false,
    };
  }
  if (requirement.status !== "CUSTOMER_CONFIRMED") {
    return {
      state: "REQUIREMENT_NOT_CONFIRMED",
      run: null,
      hasSelectionHistory,
      handoffRequiresReview: false,
      isActionable: false,
    };
  }

  const resolution = resolveCurrentSelectionRun(requirement.id, runs);
  if (resolution.kind === "CURRENT") {
    const state =
      resolution.run.status === "COMPLETED"
        ? "CURRENT_COMPLETED"
        : resolution.run.status === "NO_VALID_MATCH"
          ? "CURRENT_NO_MATCH"
          : "CURRENT_INCOMPLETE";
    const handoffBinding =
      handoffContext !== undefined &&
      handoffContext !== null &&
      !(handoffContext instanceof Date)
        ? handoffContext
        : null;
    if (handoffBinding) {
      if (
        handoffBinding.boundRequirementId === null &&
        handoffBinding.boundSelectionRunId === null
      ) {
        return {
          state: "LEGACY_UNBOUND",
          run: resolution.run,
          hasSelectionHistory,
          handoffRequiresReview: false,
          isActionable: false,
        };
      }
      if (
        handoffBinding.boundRequirementId === null ||
        handoffBinding.boundSelectionRunId === null
      ) {
        return {
          state: "AMBIGUOUS",
          run: null,
          hasSelectionHistory,
          handoffRequiresReview: false,
          isActionable: false,
        };
      }
      const exactBinding =
        handoffBinding.boundRequirementId === requirement.id &&
        handoffBinding.boundSelectionRunId === resolution.run.id;
      if (!exactBinding) {
        return {
          state: "STALE",
          run: resolution.run,
          hasSelectionHistory,
          handoffRequiresReview: true,
          isActionable: false,
        };
      }
      return {
        state,
        run: resolution.run,
        hasSelectionHistory,
        handoffRequiresReview: false,
        isActionable: state === "CURRENT_COMPLETED",
      };
    }
    const handoffUpdatedAt =
      handoffContext instanceof Date ? handoffContext : null;
    return {
      state,
      run: resolution.run,
      hasSelectionHistory,
      handoffRequiresReview:
        state === "CURRENT_COMPLETED" &&
        handoffUpdatedAt !== undefined &&
        handoffUpdatedAt !== null &&
        handoffUpdatedAt.getTime() <
          resolution.run.createdAt.getTime(),
      isActionable:
        state === "CURRENT_COMPLETED" &&
        !(
          handoffUpdatedAt !== undefined &&
          handoffUpdatedAt !== null &&
          handoffUpdatedAt.getTime() <
            resolution.run.createdAt.getTime()
        ),
    };
  }
  if (resolution.kind === "AMBIGUOUS") {
    return {
      state: "AMBIGUOUS",
      run: null,
      hasSelectionHistory,
      handoffRequiresReview: false,
      isActionable: false,
    };
  }
  if (resolution.kind === "INVALID_TIMESTAMP") {
    return {
      state: "INVALID_TIMESTAMP",
      run: null,
      hasSelectionHistory,
      handoffRequiresReview: false,
      isActionable: false,
    };
  }
  return {
    state: hasSelectionHistory ? "STALE" : "NOT_GENERATED",
    run: null,
    hasSelectionHistory,
    handoffRequiresReview: false,
    isActionable: false,
  };
}

export function resolveCurrentSelectionRun<T extends SelectionRunCandidate>(
  requirementId: string | null | undefined,
  runs: readonly T[],
): CurrentSelectionResolution<T> {
  if (!requirementId) {
    return { kind: "NO_REQUIREMENT" };
  }

  const uniqueById = new Map<string, T>();
  for (const run of runs) {
    if (run.requirementId === requirementId) {
      uniqueById.set(run.id, run);
    }
  }

  const matching = [...uniqueById.values()];
  if (matching.length === 0) {
    return { kind: "NO_MATCH" };
  }

  const withTimestamps = matching.map((run) => ({
    run,
    time: run.createdAt.getTime(),
  }));
  if (withTimestamps.some(({ time }) => !Number.isFinite(time))) {
    return { kind: "INVALID_TIMESTAMP" };
  }

  const latestTime = Math.max(...withTimestamps.map(({ time }) => time));
  const latest = withTimestamps.filter(({ time }) => time === latestTime);
  if (latest.length !== 1) {
    return { kind: "AMBIGUOUS" };
  }
  const latestRun = latest[0];
  if (!latestRun) {
    return { kind: "AMBIGUOUS" };
  }

  return {
    kind: "CURRENT",
    run: latestRun.run,
  };
}
