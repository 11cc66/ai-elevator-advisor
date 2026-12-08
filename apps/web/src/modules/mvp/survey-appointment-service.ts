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

export type SurveyAppointmentReadState =
  | {
      state: "AVAILABLE";
      appointments: SurveyAppointmentRecord[];
    }
  | {
      state: "UNAVAILABLE";
      appointments: [];
    };

export async function loadSurveyAppointmentState(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentReadState> {
  try {
    return {
      state: "AVAILABLE",
      appointments: await executeSurveyAppointmentListCommand(input),
    };
  } catch (error) {
    if (
      isSurveyAppointmentCommandUnavailable(error) ||
      (error instanceof AppError &&
        error.code === "SALES_ACCESS_DENIED")
    ) {
      return { state: "UNAVAILABLE", appointments: [] };
    }
    throw error;
  }
}

export async function loadSurveyAppointments(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentRecord[]> {
  return (await loadSurveyAppointmentState(input)).appointments;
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
