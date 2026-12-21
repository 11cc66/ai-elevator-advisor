import type {
  QuoteRevisionRecord,
  QuoteRevisionVersionSnapshot,
  QuoteSelectedConfiguration,
  QuoteVersionLine,
} from "./sales-command-claim";

const LINE_ORDER: readonly QuoteVersionLine["category"][] = [
  "EQUIPMENT",
  "INSTALLATION",
  "CIVIL_SHAFT",
  "TAX",
];

export interface QuoteComparableVersion {
  version: number;
  scope: string;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  lines: QuoteVersionLine[];
}

export interface QuoteRevisionCurrentVersion
  extends QuoteComparableVersion {
  id: string;
}

export type QuoteRevisionConfigurationChangeKind =
  | "UNCHANGED"
  | "ADDED"
  | "CLEARED"
  | "REPLACED";

export interface QuoteRevisionConfigurationChange {
  kind: QuoteRevisionConfigurationChangeKind;
  source: QuoteSelectedConfiguration | null;
  current: QuoteSelectedConfiguration | null;
}

export type QuoteRevisionLineChangeKind =
  | "ADDED"
  | "REMOVED"
  | "CHANGED";

export interface QuoteRevisionLineChange {
  category: QuoteVersionLine["category"];
  kind: QuoteRevisionLineChangeKind;
  source: QuoteVersionLine | null;
  current: QuoteVersionLine | null;
  amountDeltaMinor: number | null;
  descriptionChanged: boolean;
}

export interface QuoteRevisionScopeChange {
  changed: boolean;
  source: string;
  current: string;
}

export interface QuoteRevisionTotalChange {
  changed: boolean;
  sourceAmountMinor: number;
  currentAmountMinor: number;
  deltaMinor: number;
}

export interface QuoteVersionChanges {
  configuration: QuoteRevisionConfigurationChange;
  scope: QuoteRevisionScopeChange;
  lineChanges: QuoteRevisionLineChange[];
  total: QuoteRevisionTotalChange;
}

export interface QuoteRevisionDiffReady
  extends QuoteVersionChanges {
  state: "READY";
  sourceVersion: QuoteRevisionVersionSnapshot;
  currentVersion: QuoteRevisionCurrentVersion;
}

export interface QuoteRevisionDiffSourceMissing {
  state: "SOURCE_MISSING";
  currentVersion: {
    id: string;
    version: number;
  };
  sourceVersionId: string;
}

export type QuoteRevisionDiffResult =
  | { state: "NO_REVISION" }
  | QuoteRevisionDiffSourceMissing
  | QuoteRevisionDiffReady;

function sameConfiguration(
  source: QuoteSelectedConfiguration,
  current: QuoteSelectedConfiguration,
): boolean {
  return (
    source.productId === current.productId &&
    source.specificationVersion === current.specificationVersion &&
    source.brand === current.brand &&
    source.modelCode === current.modelCode &&
    source.configurationCode === current.configurationCode
  );
}

function configurationChange(input: {
  source: QuoteSelectedConfiguration | null;
  current: QuoteSelectedConfiguration | null;
}): QuoteRevisionConfigurationChange {
  if (input.source === null && input.current === null) {
    return {
      kind: "UNCHANGED",
      source: null,
      current: null,
    };
  }
  if (input.source === null && input.current !== null) {
    return {
      kind: "ADDED",
      source: null,
      current: input.current,
    };
  }
  if (input.source !== null && input.current === null) {
    return {
      kind: "CLEARED",
      source: input.source,
      current: null,
    };
  }
  if (
    input.source !== null &&
    input.current !== null &&
    sameConfiguration(input.source, input.current)
  ) {
    return {
      kind: "UNCHANGED",
      source: input.source,
      current: input.current,
    };
  }
  return {
    kind: "REPLACED",
    source: input.source,
    current: input.current,
  };
}

function buildLineChanges(input: {
  sourceLines: QuoteVersionLine[];
  currentLines: QuoteVersionLine[];
}): QuoteRevisionLineChange[] {
  const sourceByCategory = new Map(
    input.sourceLines.map((line) => [line.category, line] as const),
  );
  const currentByCategory = new Map(
    input.currentLines.map((line) => [line.category, line] as const),
  );
  const changes: QuoteRevisionLineChange[] = [];
  for (const category of LINE_ORDER) {
    const source = sourceByCategory.get(category) ?? null;
    const current = currentByCategory.get(category) ?? null;
    if (source === null && current === null) {
      continue;
    }
    if (source === null && current !== null) {
      changes.push({
        category,
        kind: "ADDED",
        source: null,
        current,
        amountDeltaMinor: null,
        descriptionChanged: false,
      });
      continue;
    }
    if (source !== null && current === null) {
      changes.push({
        category,
        kind: "REMOVED",
        source,
        current: null,
        amountDeltaMinor: null,
        descriptionChanged: false,
      });
      continue;
    }
    if (source !== null && current !== null) {
      const descriptionChanged =
        source.description !== current.description;
      const amountChanged =
        source.amountMinor !== current.amountMinor;
      if (!descriptionChanged && !amountChanged) {
        continue;
      }
      changes.push({
        category,
        kind: "CHANGED",
        source,
        current,
        amountDeltaMinor:
          current.amountMinor - source.amountMinor,
        descriptionChanged,
      });
    }
  }
  return changes;
}

export function buildQuoteVersionChanges(input: {
  sourceVersion: QuoteComparableVersion;
  currentVersion: QuoteComparableVersion;
}): QuoteVersionChanges {
  const totalDeltaMinor =
    input.currentVersion.totalAmountMinor -
    input.sourceVersion.totalAmountMinor;
  return {
    configuration: configurationChange({
      source: input.sourceVersion.selectedConfiguration,
      current: input.currentVersion.selectedConfiguration,
    }),
    scope: {
      changed:
        input.sourceVersion.scope !== input.currentVersion.scope,
      source: input.sourceVersion.scope,
      current: input.currentVersion.scope,
    },
    lineChanges: buildLineChanges({
      sourceLines: input.sourceVersion.lines,
      currentLines: input.currentVersion.lines,
    }),
    total: {
      changed: totalDeltaMinor !== 0,
      sourceAmountMinor: input.sourceVersion.totalAmountMinor,
      currentAmountMinor: input.currentVersion.totalAmountMinor,
      deltaMinor: totalDeltaMinor,
    },
  };
}

export function buildQuoteRevisionDiff(input: {
  revision: QuoteRevisionRecord | null;
  sourceVersion: QuoteRevisionVersionSnapshot | null;
  currentVersion: QuoteRevisionCurrentVersion;
}): QuoteRevisionDiffResult {
  if (input.revision === null) {
    return { state: "NO_REVISION" };
  }
  if (
    input.sourceVersion === null ||
    input.sourceVersion.id !== input.revision.sourceVersionId
  ) {
    return {
      state: "SOURCE_MISSING",
      currentVersion: {
        id: input.currentVersion.id,
        version: input.currentVersion.version,
      },
      sourceVersionId: input.revision.sourceVersionId,
    };
  }
  return {
    state: "READY",
    sourceVersion: input.sourceVersion,
    currentVersion: input.currentVersion,
    ...buildQuoteVersionChanges({
      sourceVersion: input.sourceVersion,
      currentVersion: input.currentVersion,
    }),
  };
}
