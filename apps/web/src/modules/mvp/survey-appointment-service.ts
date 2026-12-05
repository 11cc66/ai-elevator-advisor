import type {
  SurveyAppointmentProposalInput,
  SurveyAppointmentResponseInput,
} from "@elevator/contracts";

import {
  executeSurveyAppointmentListCommand,
  executeSurveyAppointmentProposalCommand,
  executeSurveyAppointmentResponseCommand,
  isSurveyAppointmentCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SurveyAppointmentProposalResult,
  type SurveyAppointmentRecord,
  type SurveyAppointmentResponseResult,
} from "./sales-command-claim";
import { AppError } from "@/server/http/errors";

export async function loadSurveyAppointments(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentRecord[]> {
  try {
    return await executeSurveyAppointmentListCommand(input);
  } catch (error) {
    if (isSurveyAppointmentCommandUnavailable(error)) {
      return [];
    }
    if (
      error instanceof AppError &&
      error.code === "SALES_ACCESS_DENIED"
    ) {
      return [];
    }
    throw error;
  }
}

export async function proposeSurveyAppointment(input: {
  identity: SalesCommandIdentity;
  data: SurveyAppointmentProposalInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentProposalResult> {
  return executeSurveyAppointmentProposalCommand(input);
}

export async function respondToSurveyAppointment(input: {
  identity: SalesCommandIdentity;
  data: SurveyAppointmentResponseInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentResponseResult> {
  return executeSurveyAppointmentResponseCommand(input);
}
