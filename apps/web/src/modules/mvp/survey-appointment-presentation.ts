import type {
  SurveyAppointmentRecord,
  SurveyAppointmentStatus,
} from "./sales-command-claim";

export function getSurveyAppointmentStatusPresentation(
  status: SurveyAppointmentStatus,
): {
  label: string;
  tone: "info" | "success" | "warning" | "danger";
  description: string;
} {
  if (status === "CONFIRMED") {
    return {
      label: "已确认",
      tone: "success",
      description: "客户已确认该勘察预约时间。",
    };
  }
  if (status === "RESCHEDULE_REQUESTED") {
    return {
      label: "已请求改期",
      tone: "warning",
      description: "客户请求调整预约时间，等待销售重新安排。",
    };
  }
  if (status === "EXPIRED") {
    return {
      label: "已过期",
      tone: "danger",
      description:
        "预约时间已到且客户尚未回应，请销售重新提出时间。",
    };
  }
  return {
    label: "待确认",
    tone: "info",
    description: "销售已提出勘察预约时间，等待客户确认或请求改期。",
  };
}

export function getLatestSurveyAppointment(
  appointments: SurveyAppointmentRecord[],
): SurveyAppointmentRecord | null {
  return appointments[0] ?? null;
}
