import type { SurveyAttendanceRecordInput } from "@elevator/contracts";

import {
  executeSurveyAttendanceReadCommand,
  executeSurveyAttendanceRecordCommand,
  isSurveyAttendanceCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
  type SurveyAttendanceCommandResult,
  type SurveyAttendanceReadState,
} from "./sales-command-claim";

export async function loadSurveyAttendance(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  appointmentId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAttendanceReadState> {
  try {
    return await executeSurveyAttendanceReadCommand(input);
  } catch (error) {
    if (isSurveyAttendanceCommandUnavailable(error)) {
      return { state: "UNAVAILABLE" };
    }
    throw error;
  }
}

export async function recordSurveyAttendance(input: {
  identity: SalesCommandIdentity;
  data: SurveyAttendanceRecordInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAttendanceCommandResult> {
  return executeSurveyAttendanceRecordCommand(input);
}
