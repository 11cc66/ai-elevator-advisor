import {
  executeSalesCurrentHandoffReadCommand,
  executeCustomerSalesHandoffProgressReadCommand,
  executeSalesListCommand,
  executeSalesHandoffReviewSummaryCommand,
  newSalesCommandRequestId,
  type SalesCommandSigningConfig,
  type CustomerSalesHandoffProgress,
  type SalesHandoffCommandReadRecord,
  type SalesHandoffReviewSummary,
} from "./sales-command-claim";
import {
  loadCustomerPublishedQuoteState,
  type CustomerQuotePublicationReadState,
} from "./quote-draft-service";
import { AppError } from "@/server/http/errors";
import {
  getLatestRequirement,
  getRequirementById,
  listSelectionRuns,
} from "./store";
import type { SalesHandoffRecord } from "./types";
import { resolveSalesHandoffSelection } from "../workbench/selection-consistency";

type SalesReadInput = {
  actorUserId: string;
  authSessionId: string;
  requestId: string;
  config: SalesCommandSigningConfig;
};

async function* listControlledHandoffPages(input: SalesReadInput, search: string) {
  const pageSize = 100;
  let offset = 0;
  while (true) {
    const result = await executeSalesListCommand({
      identity: {
        actorUserId: input.actorUserId,
        authSessionId: input.authSessionId,
        requestId: offset === 0 ? input.requestId : newSalesCommandRequestId(),
      },
      search,
      offset,
      pageSize,
      config: input.config,
    });
    yield result.handoffs;
    offset += result.handoffs.length;
    if (result.handoffs.length === 0 || offset >= result.total) return;
  }
}

export async function loadControlledCurrentSalesHandoff(input: SalesReadInput & {
  projectId: string;
  projectName: string;
}): Promise<
  (SalesHandoffCommandReadRecord & {
    reviewSummary: SalesHandoffReviewSummary;
  }) | null
> {
  // The list applies the same sales visibility rules as the workbench.
  // A search match is never sufficient: only rows for the exact project qualify.
  const search = input.projectName.includes("\\") ? "" : input.projectName;
  let latest: SalesHandoffCommandReadRecord | undefined;
  let current: SalesHandoffCommandReadRecord | undefined;
  for await (const page of listControlledHandoffPages(input, search)) {
    for (const row of page) {
      if (row.projectId !== input.projectId) continue;
      latest ??= row;
      if (row.contextState === "ACTIONABLE") {
        current = row;
        break;
      }
    }
    if (current) break;
  }
  const candidate = current ?? latest;
  if (!candidate) return null;

  const handoff = await executeSalesCurrentHandoffReadCommand({
    identity: {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      requestId: newSalesCommandRequestId(),
    },
    projectId: input.projectId,
    handoffId: candidate.id,
    config: input.config,
  });
  if (!handoff) {
    return null;
  }
  const reviewSummary = await executeSalesHandoffReviewSummaryCommand({
    identity: {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      requestId: newSalesCommandRequestId(),
    },
    projectId: input.projectId,
    handoffId: handoff.id,
    config: input.config,
  });
  return {
    ...handoff,
    reviewSummary,
  };
}

export async function loadCustomerSalesHandoffProgress(input: {
  actorUserId: string;
  authSessionId: string;
  requestId: string;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerSalesHandoffProgress> {
  return executeCustomerSalesHandoffProgressReadCommand({
    identity: {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      requestId: input.requestId,
    },
    projectId: input.projectId,
    config: input.config,
  });
}

export async function loadCustomerQuotePublicationState(input: {
  actorUserId: string;
  authSessionId: string;
  requestId: string;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerQuotePublicationReadState> {
  return loadCustomerPublishedQuoteState({
    identity: {
      actorUserId: input.actorUserId,
      authSessionId: input.authSessionId,
      requestId: input.requestId,
    },
    projectId: input.projectId,
    config: input.config,
  });
}

export async function loadControlledSalesHandoffs(input: SalesReadInput): Promise<SalesHandoffRecord[]> {
  const all: SalesHandoffCommandReadRecord[] = [];
  for await (const page of listControlledHandoffPages(input, "")) {
    all.push(...page);
  }

  return Promise.all(
    all.map(async (handoff) => {
      const [
        currentRequirement,
        boundRequirement,
        selectionRuns,
      ] = await Promise.all([
        getLatestRequirement(handoff.projectId),
        handoff.boundRequirementId
          ? getRequirementById({
              projectId: handoff.projectId,
              requirementId: handoff.boundRequirementId,
            })
          : Promise.resolve(null),
        listSelectionRuns(handoff.projectId),
      ]);
      const context = resolveSalesHandoffSelection(
        currentRequirement,
        selectionRuns,
        {
          boundRequirementId: handoff.boundRequirementId,
          boundSelectionRunId: handoff.boundSelectionRunId,
        },
      );
      let reviewSummary: SalesHandoffReviewSummary | undefined;
      try {
        reviewSummary = await executeSalesHandoffReviewSummaryCommand({
          identity: {
            actorUserId: input.actorUserId,
            authSessionId: input.authSessionId,
            requestId: newSalesCommandRequestId(),
          },
          projectId: handoff.projectId,
          handoffId: handoff.id,
          config: input.config,
        });
      } catch (error) {
        if (
          !(error instanceof AppError) ||
          ![
            "SALES_HANDOFF_NOT_FOUND",
            "SALES_ACCESS_DENIED",
          ].includes(error.code)
        ) {
          throw error;
        }
      }
      return {
        id: handoff.id,
        projectId: handoff.projectId,
        projectName: handoff.projectName,
        status: handoff.status,
        summary: handoff.summary,
        budgetConcern: handoff.budgetConcern,
        boundRequirementId: handoff.boundRequirementId,
        boundSelectionRunId: handoff.boundSelectionRunId,
        assignedToId: handoff.assignedToId,
        assignmentVersion: handoff.assignmentVersion,
        createdAt: handoff.createdAt,
        updatedAt: handoff.updatedAt,
        requirement: boundRequirement,
        selectionState: context.state,
        selectionActionable: context.isActionable,
        currentSelectionStatus: context.run?.status ?? null,
        handoffRequiresReview: context.handoffRequiresReview,
        selectionRuns,
        selectionRun: context.run,
        notes: handoff.notes,
        followUpNotes: handoff.notes,
        reviewSummary,
      };
    }),
  );
}
