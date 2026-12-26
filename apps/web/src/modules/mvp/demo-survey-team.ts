// The old-building demo has one surveyor on duty. Its existing appointment
// record drives dispatch and confirmation; there is no live staff directory.
export const demoSurveyTeam = {
  advisor: "林嘉",
  surveyor: "周工",
  surveyorLabel: "周工 · 现场勘察（演示）",
  contactRequestSummary: "客户主动申请顾问联系，希望了解加装条件和勘察安排，具体意向待销售确认。",
} as const;

export function getDemoAdvisorDisplayName(name: string): string {
  return name === "DEMO_MOCK Preview Sales" ? demoSurveyTeam.advisor : name;
}

export function getProjectCustomerDisplayName(name: string, isDemo: boolean): string {
  if (!isDemo) return name;
  const label = name
    .replace(/^DEMO_MOCK\s+/u, "")
    .replace(/\s*[（(]DEMO\s*账户[）)]$/u, "")
    .trim();
  return !label || label === "Preview Customer" ? "演示客户" : label;
}
