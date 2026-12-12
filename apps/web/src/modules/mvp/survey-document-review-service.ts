import type {
  SurveyDocumentReviewInput,
  SurveyDocumentReviewSubmitInput,
} from "@elevator/contracts";

import { AppError } from "@/server/http/errors";

import {
  executeCustomerSurveyDocumentReviewReadCommand,
  executeSurveyDocumentReviewDecisionCommand,
  executeSurveyDocumentReviewListCommand,
  executeSurveyDocumentReviewReadCommand,
  executeSurveyDocumentReviewSubmitCommand,
  isSurveyDocumentReviewCommandUnavailable,
  type CustomerSurveyDocumentReview,
  type PendingSurveyDocumentReview,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SurveyDocumentReviewCommandResult,
  type SurveyDocumentReviewReadState,
  type SurveyDocumentSubmitResult,
} from "./sales-command-claim";

function isUnavailableContext(error: unknown): boolean {
  return (
    isSurveyDocumentReviewCommandUnavailable(error) ||
    (error instanceof AppError &&
      (error.code === "SALES_HANDOFF_CONTEXT_STALE" ||
        error.code === "SALES_HANDOFF_NOT_FOUND" ||
        error.code === "SALES_ACCESS_DENIED"))
  );
}

export async function loadSurveyDocumentReview(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentReviewReadState> {
  try {
    return {
      state: "AVAILABLE",
      submissions: await executeSurveyDocumentReviewReadCommand(input),
    };
  } catch (error) {
    if (isUnavailableContext(error)) {
      return { state: "UNAVAILABLE", submissions: [] };
    }
    throw error;
  }
}

export async function submitSurveyDocumentReview(input: {
  identity: SalesCommandIdentity;
  data: SurveyDocumentReviewSubmitInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentSubmitResult> {
  return executeSurveyDocumentReviewSubmitCommand(input);
}

export async function reviewSurveyDocumentSubmission(input: {
  identity: SalesCommandIdentity;
  data: SurveyDocumentReviewInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentReviewCommandResult> {
  return executeSurveyDocumentReviewDecisionCommand(input);
}

export type PendingSurveyDocumentReviewState =
  | { state: "AVAILABLE"; pending: PendingSurveyDocumentReview[] }
  | { state: "UNAVAILABLE"; pending: [] };

export async function loadPendingSurveyDocumentReviews(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<PendingSurveyDocumentReviewState> {
  try {
    return {
      state: "AVAILABLE",
      pending: await executeSurveyDocumentReviewListCommand(input),
    };
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      return { state: "UNAVAILABLE", pending: [] };
    }
    throw error;
  }
}

export type CustomerSurveyDocumentReviewReadState =
  | {
      state: "AVAILABLE";
      progress: CustomerSurveyDocumentReview;
    }
  | { state: "UNAVAILABLE"; progress: null };

export async function loadCustomerSurveyDocumentReview(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerSurveyDocumentReviewReadState> {
  try {
    return {
      state: "AVAILABLE",
      progress: await executeCustomerSurveyDocumentReviewReadCommand(input),
    };
  } catch (error) {
    if (isUnavailableContext(error)) {
      return { state: "UNAVAILABLE", progress: null };
    }
    throw error;
  }
}
