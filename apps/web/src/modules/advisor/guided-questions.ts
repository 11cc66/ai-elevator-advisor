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
