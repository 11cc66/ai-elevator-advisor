import type { RequirementDraft } from "@elevator/contracts";

interface GuidedChoice {
  id: string;
  label: string;
  fields: Partial<RequirementDraft>;
}

interface GuidedQuestion {
  id: string;
  title: string;
  choices: GuidedChoice[];
  optional?: boolean;
}

const positionPrefix = "客户安装位置意向：";

export function getGuidedQuestions(
  fields: Partial<RequirementDraft>,
  missingFields: readonly string[],
): GuidedQuestion[] {
  const questions: GuidedQuestion[] = [
    {
      id: "buildingUse",
      title: "这栋楼主要用来做什么？",
      choices: ["住宅", "办公", "商业", "酒店", "医院", "学校"].map((label, index) => ({
        id: `use-${index}`, label, fields: { buildingUse: label },
      })),
    },
    {
      id: "floorCount",
      title: "这栋楼有多少层？",
      choices: [4, 5, 6, 7, 8, 9, 10].map((floorCount) => ({
        id: `floors-${floorCount}`, label: `${floorCount} 层`, fields: { floorCount },
      })),
    },
    {
      id: "buildingHeightOrFloorHeight",
      title: "每层大约有多高？",
      choices: [2.8, 3, 3.2, 3.5].map((floorHeight) => ({
        id: `height-${floorHeight}`, label: `约 ${floorHeight} 米`, fields: { floorHeight },
      })),
    },
    {
      id: "budgetMax",
      title: "设备和安装的预算大概是多少？",
      choices: [30, 35, 36, 40, 50, 60].filter((amount) => amount * 10_000 >= (fields.budgetMin ?? 0)).map((amount) => ({
        id: `budget-${amount}`, label: `上限 ${amount} 万元`, fields: { budgetMax: amount * 10_000 },
      })),
    },
    {
      id: "externalInstallationAllowed",
      title: "目前是否允许在楼外加装？",
      choices: [
        { id: "external-yes", label: "可以考虑外装", fields: { externalInstallationAllowed: true } },
        { id: "external-no", label: "不允许外装", fields: { externalInstallationAllowed: false } },
      ],
    },
  ];
  const active = questions.filter((question) => missingFields.includes(question.id));

  if (fields.floorCount && fields.stopCount === undefined) {
    const floorCount = fields.floorCount;
    const stopCounts = [floorCount - 2, floorCount - 1, floorCount].filter((value) => value >= 1);
    active.push({
      id: "stopCount",
      title: "电梯预计实际停靠多少站？",
      optional: true,
      choices: stopCounts.map((stopCount) => ({
        id: `stops-${stopCount}`, label: `${stopCount} 站`, fields: { stopCount },
      })),
    });
  }

  const siteConditions = fields.siteConditions?.trim() ?? "";
  if (
    fields.externalInstallationAllowed === true &&
    !siteConditions.includes(positionPrefix) &&
    siteConditions.length <= 3_950
  ) {
    active.push({
      id: "installationPosition",
      title: "你比较倾向把电梯装在哪里？",
      optional: true,
      choices: ["建筑正面（主要入口一侧）", "建筑背面", "建筑侧面", "楼栋旁边的空地"].map((label, index) => ({
        id: `position-${index}`,
        label,
        fields: { siteConditions: [siteConditions, `${positionPrefix}${label}`].filter(Boolean).join("\n") },
      })),
    });
  }
  return active;
}

const budgetInTenThousands = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 6,
  useGrouping: false,
});

function describeBudget({ budgetMin, budgetMax }: Partial<RequirementDraft>): string | undefined {
  if (budgetMin !== undefined && budgetMax !== undefined) {
    return `预算 ${budgetInTenThousands.format(budgetMin / 10_000)}–${budgetInTenThousands.format(budgetMax / 10_000)} 万元`;
  }
  if (budgetMax !== undefined) {
    return `预算上限 ${budgetInTenThousands.format(budgetMax / 10_000)} 万元`;
  }
  if (budgetMin !== undefined) {
    return `预算下限 ${budgetInTenThousands.format(budgetMin / 10_000)} 万元`;
  }
}

export function describeAdvisorFacts(fields: Partial<RequirementDraft>): string[] {
  return [
    fields.buildingUse && `用途为${fields.buildingUse}`,
    fields.floorCount !== undefined && `建筑共 ${fields.floorCount} 层`,
    fields.stopCount !== undefined && `预计停 ${fields.stopCount} 站`,
    fields.floorHeight !== undefined
      ? `层高约 ${fields.floorHeight} 米`
      : fields.buildingHeight !== undefined && `建筑总高约 ${fields.buildingHeight} 米`,
    describeBudget(fields),
    fields.externalInstallationAllowed === undefined
      ? undefined
      : fields.externalInstallationAllowed ? "可考虑外装" : "不允许外装",
  ].filter((fact): fact is string => Boolean(fact));
}

export function buildAdvisorReviewReply(fields: Partial<RequirementDraft>): string {
  return `我整理好了目前的需求：${describeAdvisorFacts(fields).join("、")}。你可以先核对，确认后就能查看初步方案。具体安装条件还需要现场勘察。`;
}

export function buildGuidedChoiceReply(
  choice: GuidedChoice,
  fields: Partial<RequirementDraft>,
  missingFields: readonly string[],
): string {
  const picked = choice.fields;
  const location = picked.siteConditions !== undefined
    ? `先记下你倾向的位置：${choice.label}。`
    : "";
  if (missingFields.length === 0) {
    return location
      ? `${location}\n${buildAdvisorReviewReply(fields)}`
      : buildAdvisorReviewReply(fields);
  }
  if (location) return `${location}具体能否装在这里，还要现场核实。`;
  if (picked.buildingUse) return `明白，这栋楼主要用作${picked.buildingUse}。`;
  if (picked.floorCount !== undefined) return `楼栋层数记为 ${picked.floorCount} 层。`;
  if (picked.floorHeight !== undefined) return `层高先按约 ${picked.floorHeight} 米记录。`;
  if (picked.budgetMax !== undefined) return `我会按${describeBudget(picked)}来做初步比较。`;
  if (picked.stopCount !== undefined) return `电梯预计停 ${picked.stopCount} 站，我单独记下了。`;
  return `了解，我先记下「${choice.label}」。`;
}
