import type {
  SurveyChecklistAddInput,
  SurveyChecklistReceiveInput,
} from "@elevator/contracts";

import {
  executeSurveyChecklistAddCommand,
  executeSurveyChecklistReadCommand,
  executeSurveyChecklistReceiveCommand,
  isSurveyChecklistCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SurveyChecklistAddResult,
  type SurveyChecklistReadState,
  type SurveyChecklistReceiveResult,
} from "./sales-command-claim";

export async function loadSurveyChecklist(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistReadState> {
  try {
    return await executeSurveyChecklistReadCommand(input);
  } catch (error) {
    if (isSurveyChecklistCommandUnavailable(error)) {
      return { state: "UNAVAILABLE" };
    }
    throw error;
  }
}

export async function addSurveyChecklistItem(input: {
  identity: SalesCommandIdentity;
  data: SurveyChecklistAddInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistAddResult> {
  return executeSurveyChecklistAddCommand(input);
}

export async function markSurveyChecklistItemReceived(input: {
  identity: SalesCommandIdentity;
  data: SurveyChecklistReceiveInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistReceiveResult> {
  return executeSurveyChecklistReceiveCommand(input);
}
