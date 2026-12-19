export interface DocumentExtractionTextBlock {
  pageNumber: number | null;
  blockIndex: number;
  text: string;
  sourceRef: string | null;
  positionData: unknown;
}

export interface DocumentExtractionField {
  fieldKey: string;
  fieldLabel: string;
  valueType: "TEXT" | "NUMBER" | "BOOLEAN";
  originalRawValue: string | number | boolean;
  originalNormalizedValue: string | number | boolean;
  unit: string | null;
  pageNumber: number | null;
  sourceText: string;
  sourceRefs: Array<{
    pageNumber: number | null;
    blockIndex: number;
    sourceRef: string | null;
    positionData: unknown;
  }>;
  confidence: number;
  fieldClassification: "ORDINARY" | "PROFESSIONAL";
  initialStatus: "EXTRACTED" | "PENDING_VERIFICATION";
  customerConfirmable: boolean;
  requiresProfessionalReview: boolean;
}

function labeledValue(
  text: string,
  labels: readonly string[],
): string | undefined {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = text.match(
      new RegExp(`(?:^|\\s)${escaped}\\s*[:：]\\s*(.+)$`, "i"),
    );
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return undefined;
}

function firstNumber(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const match = value.match(/-?\d+(?:\.\d+)?/);
  if (!match) {
    return undefined;
  }
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : undefined;
}

function normalizeBuildingUse(value: string): string | undefined {
  const normalized = value.trim().toLowerCase();
  if (/住宅|residential|housing/.test(normalized)) {
    return "住宅";
  }
  if (/办公|office/.test(normalized)) {
    return "办公";
  }
  if (/商业|commercial|retail/.test(normalized)) {
    return "商业";
  }
  if (/酒店|hotel/.test(normalized)) {
    return "酒店";
  }
  if (/医院|hospital/.test(normalized)) {
    return "医院";
  }
  if (/学校|school/.test(normalized)) {
    return "学校";
  }
  return undefined;
}

function parseBoolean(value: string | undefined): boolean | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (/^(?:yes|true|allowed|allowable|可以|允许|同意)$/i.test(normalized)) {
    return true;
  }
  if (/^(?:no|false|not allowed|disallowed|不可以|不允许|不同意)$/i.test(normalized)) {
    return false;
  }
  return undefined;
}

function sourceRefsFor(block: DocumentExtractionTextBlock) {
  return [
    {
      pageNumber: block.pageNumber,
      blockIndex: block.blockIndex,
      sourceRef: block.sourceRef,
      positionData: block.positionData,
    },
  ];
}

function ordinaryField(input: {
  key: string;
  label: string;
  valueType: DocumentExtractionField["valueType"];
  value: string | number | boolean;
  unit?: string;
  block: DocumentExtractionTextBlock;
}): DocumentExtractionField {
  return {
    fieldKey: input.key,
    fieldLabel: input.label,
    valueType: input.valueType,
    originalRawValue: input.value,
    originalNormalizedValue: input.value,
    unit: input.unit ?? null,
    pageNumber: input.block.pageNumber,
    sourceText: input.block.text,
    sourceRefs: sourceRefsFor(input.block),
    confidence: 0.95,
    fieldClassification: "ORDINARY",
    initialStatus: "EXTRACTED",
    customerConfirmable: true,
    requiresProfessionalReview: false,
  };
}

function professionalField(input: {
  key: string;
  label: string;
  valueType: DocumentExtractionField["valueType"];
  value: string | number | boolean;
  unit?: string;
  block: DocumentExtractionTextBlock;
}): DocumentExtractionField {
  return {
    fieldKey: input.key,
    fieldLabel: input.label,
    valueType: input.valueType,
    originalRawValue: input.value,
    originalNormalizedValue: input.value,
    unit: input.unit ?? null,
    pageNumber: input.block.pageNumber,
    sourceText: input.block.text,
    sourceRefs: sourceRefsFor(input.block),
    confidence: 0.75,
    fieldClassification: "PROFESSIONAL",
    initialStatus: "PENDING_VERIFICATION",
    customerConfirmable: false,
    requiresProfessionalReview: true,
  };
}

export function deriveDocumentExtractionFields(
  blocks: readonly DocumentExtractionTextBlock[],
): DocumentExtractionField[] {
  const fields = new Map<string, DocumentExtractionField>();

  const add = (field: DocumentExtractionField): void => {
    if (!fields.has(field.fieldKey)) {
      fields.set(field.fieldKey, field);
    }
  };

  for (const block of blocks) {
    const text = block.text.replace(/\s+/g, " ").trim();
    if (!text) {
      continue;
    }

    const buildingUse = normalizeBuildingUse(
      labeledValue(text, [
        "building use",
        "usage",
        "建筑用途",
        "用途",
      ]) ?? "",
    );
    if (buildingUse) {
      add(
        ordinaryField({
          key: "buildingUse",
          label: "建筑用途",
          valueType: "TEXT",
          value: buildingUse,
          block,
        }),
      );
    }

    const floorCount = firstNumber(
      labeledValue(text, [
        "floors",
        "floor count",
        "楼层",
        "层数",
      ]),
    );
    if (floorCount !== undefined) {
      add(
        ordinaryField({
          key: "floorCount",
          label: "楼层数量",
          valueType: "NUMBER",
          value: floorCount,
          unit: "层",
          block,
        }),
      );
    }

    const floorHeight = firstNumber(
      labeledValue(text, [
        "floor height",
        "层高",
      ]),
    );
    if (floorHeight !== undefined) {
      add(
        ordinaryField({
          key: "floorHeight",
          label: "层高",
          valueType: "NUMBER",
          value: floorHeight,
          unit: "m",
          block,
        }),
      );
    }

    const budgetValue = labeledValue(text, [
      "budget",
      "预算",
    ]);
    if (budgetValue) {
      const numbers = [
        ...budgetValue.matchAll(/\d+(?:\.\d+)?/g),
      ]
        .map((match) => Number(match[0]))
        .filter((value) => Number.isFinite(value));
      const multiplier = /万/.test(budgetValue) ? 10_000 : 1;
      const [minimum, maximum] = numbers;
      if (minimum !== undefined && maximum !== undefined) {
        add(
          ordinaryField({
            key: "budgetMin",
            label: "预算下限",
            valueType: "NUMBER",
            value: Math.round(minimum * multiplier),
            unit: "CNY",
            block,
          }),
        );
        add(
          ordinaryField({
            key: "budgetMax",
            label: "预算上限",
            valueType: "NUMBER",
            value: Math.round(maximum * multiplier),
            unit: "CNY",
            block,
          }),
        );
      } else if (minimum !== undefined) {
        add(
          ordinaryField({
            key: "budgetMax",
            label: "预算上限",
            valueType: "NUMBER",
            value: Math.round(minimum * multiplier),
            unit: "CNY",
            block,
          }),
        );
      }
    }

    const externalInstallationAllowed = parseBoolean(
      labeledValue(text, [
        "external installation",
        "external shaft",
        "外装条件",
        "是否允许外装",
      ]),
    );
    if (externalInstallationAllowed !== undefined) {
      add(
        ordinaryField({
          key: "externalInstallationAllowed",
          label: "是否允许外装",
          valueType: "BOOLEAN",
          value: externalInstallationAllowed,
          block,
        }),
      );
    }

    const buildingDescription = labeledValue(text, [
      "building description",
      "building note",
      "建筑情况",
    ]);
    if (buildingDescription) {
      add(
        ordinaryField({
          key: "buildingDescription",
          label: "建筑情况说明",
          valueType: "TEXT",
          value: buildingDescription,
          block,
        }),
      );
    }

    const buildingType = labeledValue(text, [
      "building type",
      "structure type",
      "建筑类型",
      "结构类型",
    ]);
    if (buildingType) {
      add(
        professionalField({
          key: "buildingType",
          label: "建筑或结构类型",
          valueType: "TEXT",
          value: buildingType,
          block,
        }),
      );
    }

    const buildingHeight = firstNumber(
      labeledValue(text, [
        "building height",
        "total height",
        "建筑高度",
        "总高",
      ]),
    );
    if (buildingHeight !== undefined) {
      add(
        professionalField({
          key: "buildingHeight",
          label: "建筑总高",
          valueType: "NUMBER",
          value: buildingHeight,
          unit: "m",
          block,
        }),
      );
    }

    const professionalNumbers = [
      {
        key: "shaftWidthMm",
        label: "井道宽度",
        labels: ["shaft width", "井道宽度"],
      },
      {
        key: "shaftDepthMm",
        label: "井道深度",
        labels: ["shaft depth", "井道深度"],
      },
      {
        key: "pitDepthMm",
        label: "底坑深度",
        labels: ["pit depth", "底坑深度"],
      },
      {
        key: "overheadMm",
        label: "顶层高度",
        labels: ["overhead", "headroom", "顶层高度"],
      },
    ] as const;
    for (const definition of professionalNumbers) {
      const value = firstNumber(
        labeledValue(text, definition.labels),
      );
      if (value !== undefined) {
        add(
          professionalField({
            key: definition.key,
            label: definition.label,
            valueType: "NUMBER",
            value,
            unit: "mm",
            block,
          }),
        );
      }
    }

    const siteConditions = labeledValue(text, [
      "site condition",
      "site note",
      "现场条件",
    ]);
    if (siteConditions) {
      add(
        professionalField({
          key: "siteConditions",
          label: "现场条件",
          valueType: "TEXT",
          value: siteConditions,
          block,
        }),
      );
    }
  }

  return [...fields.values()];
}
