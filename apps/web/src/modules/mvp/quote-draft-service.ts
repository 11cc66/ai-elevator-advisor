import type {
  ContractPreparationDraftCreateInput,
  ContractPreparationReviewDecisionInput,
  ContractPreparationReviewSubmitInput,
  QuoteContractPreparationItemUpdateInput,
  QuoteConfirmationCreateInput,
  QuotePublishInput,
  QuoteDraftSaveInput,
  QuoteReviewInput,
  QuoteResponseInput,
  QuoteRevisionCreateInput,
} from "@elevator/contracts";

import { AppError } from "@/server/http/errors";

import {
  executeQuoteDraftReadCommand,
  executeQuoteDraftSaveCommand,
  executeQuoteDraftSubmitCommand,
  executeQuotePublishCommand,
  executeQuoteReviewCommand,
  executeQuoteReviewListCommand,
  executeQuoteRevisionCreateCommand,
  executeCustomerQuotePublicationReadCommand,
  executeCreateQuoteResponseCommand,
  executeCreateQuoteConfirmationCommand,
  executeContractPreparationDraftCreateCommand,
  executeContractPreparationItemFollowupCommand,
  executeContractPreparationReviewSubmitCommand,
  executeContractPreparationReviewDecisionCommand,
  executeContractPreparationReviewListCommand,
  executeSalesQuoteResponseListCommand,
  executeSalesQuoteConfirmationListCommand,
  isContractPreparationCommandUnavailable,
  isQuoteConfirmationCommandUnavailable,
  isQuotePublicationCommandUnavailable,
  isQuoteResponseCommandUnavailable,
  type CustomerPublishedQuote,
  type QuoteDraftSaveCommandResult,
  type QuoteDraftSubmitCommandResult,
  type QuoteDraftView,
  type PendingQuoteReview,
  type QuoteReviewCommandResult,
  type QuoteRevisionCreateCommandResult,
  type QuoteResponseCommandResult,
  type QuoteConfirmationCommandResult,
  type ContractPreparationDraftCreateCommandResult,
  type ContractPreparationItemFollowupCommandResult,
  type ContractPreparationReviewSubmission,
  type ContractPreparationReviewSubmitCommandResult,
  type ContractPreparationReviewDecisionCommandResult,
  type SalesQuoteResponseRecord,
  type SalesQuoteConfirmationRecord,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "./sales-command-claim";
import { QuoteDraftValidationError } from "./quote-draft";

function mapQuoteValidationError(error: unknown): never {
  if (error instanceof QuoteDraftValidationError) {
    throw new AppError("QUOTE_DRAFT_INVALID", error.message, 400);
  }
  throw error;
}

export async function loadSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftView | null> {
  return executeQuoteDraftReadCommand(input);
}

export async function saveSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  data: QuoteDraftSaveInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSaveCommandResult> {
  try {
    return await executeQuoteDraftSaveCommand({
      ...input,
      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
    });
  } catch (error) {
    mapQuoteValidationError(error);
  }
}

export async function submitSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  versionId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSubmitCommandResult> {
  return executeQuoteDraftSubmitCommand(input);
}

export async function reviewSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  data: QuoteReviewInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteReviewCommandResult> {
  return executeQuoteReviewCommand(input);
}

export async function loadPendingQuoteReviews(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<PendingQuoteReview[]> {
  return executeQuoteReviewListCommand(input);
}

export async function publishSalesQuote(input: {
  identity: SalesCommandIdentity;
  data: QuotePublishInput;
  config: SalesCommandSigningConfig;
}) {
  return executeQuotePublishCommand(input);
}

export async function createSalesQuoteRevision(input: {
  identity: SalesCommandIdentity;
  data: QuoteRevisionCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteRevisionCreateCommandResult> {
  return executeQuoteRevisionCreateCommand(input);
}

export async function createCustomerQuoteResponse(input: {
  identity: SalesCommandIdentity;
  data: QuoteResponseInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteResponseCommandResult> {
  return executeCreateQuoteResponseCommand(input);
}

export async function createCustomerQuoteConfirmation(input: {
  identity: SalesCommandIdentity;
  data: QuoteConfirmationCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteConfirmationCommandResult> {
  return executeCreateQuoteConfirmationCommand(input);
}

export async function loadSalesQuoteResponses(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteResponseRecord[]> {
  return executeSalesQuoteResponseListCommand(input);
}

export async function loadSalesQuoteConfirmations(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteConfirmationRecord[]> {
  return executeSalesQuoteConfirmationListCommand(input);
}

export type SalesQuoteConfirmationReadState =
  | {
      state: "AVAILABLE";
      confirmations: SalesQuoteConfirmationRecord[];
    }
  | {
      state: "UNAVAILABLE";
      confirmations: [];
    };

export async function loadSalesQuoteConfirmationState(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteConfirmationReadState> {
  try {
    return {
      state: "AVAILABLE",
      confirmations: await loadSalesQuoteConfirmations(input),
    };
  } catch (error) {
    if (
      isQuoteConfirmationCommandUnavailable(error) ||
      isContractPreparationCommandUnavailable(error)
    ) {
      return { state: "UNAVAILABLE", confirmations: [] };
    }
    throw error;
  }
}

export async function createContractPreparationDraft(input: {
  identity: SalesCommandIdentity;
  data: ContractPreparationDraftCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationDraftCreateCommandResult> {
  return executeContractPreparationDraftCreateCommand(input);
}

export async function updateContractPreparationItem(input: {
  identity: SalesCommandIdentity;
  data: QuoteContractPreparationItemUpdateInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationItemFollowupCommandResult> {
  return executeContractPreparationItemFollowupCommand(input);
}

export async function submitContractPreparationReview(input: {
  identity: SalesCommandIdentity;
  data: ContractPreparationReviewSubmitInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationReviewSubmitCommandResult> {
  return executeContractPreparationReviewSubmitCommand(input);
}

export async function decideContractPreparationReview(input: {
  identity: SalesCommandIdentity;
  data: ContractPreparationReviewDecisionInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationReviewDecisionCommandResult> {
  return executeContractPreparationReviewDecisionCommand(input);
}

export async function loadContractPreparationReviews(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationReviewSubmission[]> {
  return executeContractPreparationReviewListCommand(input);
}

export type SalesQuoteResponseReadState =
  | {
      state: "AVAILABLE";
      responses: SalesQuoteResponseRecord[];
    }
  | {
      state: "UNAVAILABLE";
      responses: [];
    };

export async function loadSalesQuoteResponseState(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteResponseReadState> {
  try {
    return {
      state: "AVAILABLE",
      responses: await loadSalesQuoteResponses(input),
    };
  } catch (error) {
    if (isQuoteResponseCommandUnavailable(error)) {
      return { state: "UNAVAILABLE", responses: [] };
    }
    throw error;
  }
}

export async function loadCustomerPublishedQuote(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerPublishedQuote | null> {
  return executeCustomerQuotePublicationReadCommand(input);
}

export type CustomerQuotePublicationReadState =
  | {
      state: "PUBLISHED";
      quote: CustomerPublishedQuote;
    }
  | {
      state: "NOT_PUBLISHED";
      quote: null;
    }
  | {
      state: "UNAVAILABLE";
      quote: null;
    };

export async function loadCustomerPublishedQuoteState(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerQuotePublicationReadState> {
  try {
    const quote = await loadCustomerPublishedQuote(input);
    return quote
      ? { state: "PUBLISHED", quote }
      : { state: "NOT_PUBLISHED", quote: null };
  } catch (error) {
    if (isQuotePublicationCommandUnavailable(error)) {
      return { state: "UNAVAILABLE", quote: null };
    }
    throw error;
  }
}

export {
  formatMinorAsYuan,
  formatMinorAsYuanInput,
  getQuoteDraftStatusPresentation,
  isQuoteDraftEditable,
  isQuoteDraftSubmittable,
} from "./quote-draft-presentation";

