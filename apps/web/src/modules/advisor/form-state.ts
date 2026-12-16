import {
  clearableRequirementFieldKeys,
  type RequirementDraft,
} from "@elevator/contracts";

export const requirementFormFieldKeys = [
  "buildingUse",
  "buildingType",
  "floorCount",
  "stopCount",
  "floorHeight",
  "buildingHeight",
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "wheelchairAccessRequired",
  "buildingDescription",
  "siteConditions",
  "drawingStatus",
  "existingElevatorDescription",
  "renovationGoal",
] as const;

export type RequirementFormFieldKey =
  (typeof requirementFormFieldKeys)[number];

export type RequirementFormValues = Record<
  RequirementFormFieldKey,
  string
>;

export interface AdvisorRequirementSnapshot {
  id: string;
  installationScenario:
    | "OLD_BUILDING_ADDITION"
    | "EXISTING_ELEVATOR_RENOVATION"
    | "NEW_BUILDING_INSTALLATION";
  version: number;
  status: "DRAFT" | "CUSTOMER_CONFIRMED";
  missingFields: string[];
  fields: Partial<RequirementDraft>;
}

function formValue(
  requirement: AdvisorRequirementSnapshot | null,
  field: RequirementFormFieldKey,
): string {
  const value = requirement?.fields[field];
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

export function createRequirementFormValues(
  requirement: AdvisorRequirementSnapshot | null,
): RequirementFormValues {
  return Object.fromEntries(
    requirementFormFieldKeys.map((field) => [
      field,
      formValue(requirement, field),
    ]),
  ) as RequirementFormValues;
}

function orderedFields(
  fields: ReadonlySet<RequirementFormFieldKey>,
): RequirementFormFieldKey[] {
  return requirementFormFieldKeys.filter((field) =>
    fields.has(field),
  );
}

export function applyServerRequirementToDraft(input: {
  currentValues: RequirementFormValues;
  dirtyFields: ReadonlySet<RequirementFormFieldKey>;
  previousRequirement: AdvisorRequirementSnapshot;
  nextRequirement: AdvisorRequirementSnapshot;
}): {
  values: RequirementFormValues;
  conflictFields: RequirementFormFieldKey[];
  serverChangedFields: RequirementFormFieldKey[];
  reviewFields: RequirementFormFieldKey[];
} {
  const changedFields = new Set<RequirementFormFieldKey>();
  for (const field of requirementFormFieldKeys) {
    if (
      JSON.stringify(input.previousRequirement.fields[field]) !==
      JSON.stringify(input.nextRequirement.fields[field])
    ) {
      changedFields.add(field);
    }
  }
  const conflictFields = orderedFields(
    new Set(
      [...input.dirtyFields].filter((field) =>
        changedFields.has(field),
      ),
    ),
  );
  const serverChangedFields = orderedFields(changedFields);
  const reviewFields = orderedFields(
    new Set([...input.dirtyFields, ...changedFields]),
  );
  const values = {
    ...input.currentValues,
  };
  for (const field of requirementFormFieldKeys) {
    if (!input.dirtyFields.has(field)) {
      values[field] = formValue(input.nextRequirement, field);
    }
  }
  return {
    values,
    conflictFields,
    serverChangedFields,
    reviewFields,
  };
}

export function collectRequirementClearFields(input: {
  currentValues: RequirementFormValues;
  requirement: AdvisorRequirementSnapshot;
}): Array<(typeof clearableRequirementFieldKeys)[number]> {
  return clearableRequirementFieldKeys.filter((field) => {
    if (!requirementFormFieldKeys.includes(field)) {
      return false;
    }
    const formKey = field as RequirementFormFieldKey;
    return (
      input.requirement.fields[formKey] !== undefined &&
      input.currentValues[formKey].trim() === ""
    );
  });
}

export function hasUnsavedRequirementEdits(
  dirtyFields: ReadonlySet<RequirementFormFieldKey>,
): boolean {
  return dirtyFields.size > 0;
}
