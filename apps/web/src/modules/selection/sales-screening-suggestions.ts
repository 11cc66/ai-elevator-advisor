import type { RequirementDraft } from "@elevator/contracts";

import type { SalesInitialScreeningSummary } from "./sales-screening-summary";

export type SalesScreeningSuggestionKind =
  | "SITE_DIMENSION"
  | "DRAWING"
  | "WHEELCHAIR_PATH";

export interface SalesScreeningSuggestion {
  id: string;
  kind: SalesScreeningSuggestionKind;
  label: string;
  rationale: string;
}

export const WHEELCHAIR_STEPS_SUGGESTION_LABEL =
  "楼栋入口到电梯、电梯到家门是否仍有台阶";

function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function readDrawingStatus(fields: RequirementDraft | null): string | null {
  const status = fields?.drawingStatus;
  return typeof status === "string" && status.trim()
    ? status
    : null;
}

function isCorrespondingDrawingChecklistItem(
  label: string,
): boolean {
  const normalized = normalizeLabel(label);
  if (
    normalized ===
    normalizeLabel("补充井道尺寸图或建筑剖面图")
  ) {
    return true;
  }
  return [
    "井道尺寸图",
    "建筑剖面图",
    "井道剖面图",
    "井道平面图",
    "建筑平面图",
    "井道图纸",
  ].some((term) => normalized.includes(term));
}

export function buildSalesScreeningSuggestions(input: {
  summary: SalesInitialScreeningSummary;
  requirementFields: RequirementDraft | null;
  existingChecklistLabels: readonly string[];
}): SalesScreeningSuggestion[] {
  if (input.summary.availability !== "AVAILABLE") {
    return [];
  }

  const existingLabels = new Set(
    input.existingChecklistLabels.map(normalizeLabel),
  );
  const suggestions: SalesScreeningSuggestion[] = [];
  const seenLabels = new Set<string>();
  const add = (suggestion: SalesScreeningSuggestion) => {
    const normalized = normalizeLabel(suggestion.label);
    if (
      existingLabels.has(normalized) ||
      seenLabels.has(normalized)
    ) {
      return;
    }
    seenLabels.add(normalized);
    suggestions.push(suggestion);
  };

  const drawingStatus = readDrawingStatus(
    input.requirementFields,
  );
  // Attachment type is not reliably represented here. An uploaded receipt or
  // an otherwise unrecognized file must not suppress the drawing suggestion.
  const hasExistingDrawing =
    drawingStatus === "AVAILABLE_NOT_ANALYZED" ||
    drawingStatus === "ANALYSIS_UNAVAILABLE" ||
    input.existingChecklistLabels.some(
      isCorrespondingDrawingChecklistItem,
    );
  let needsSiteMeasurement = false;

  for (const check of input.summary.siteChecks) {
    if (
      check.status === "NO_CLEAR_CONFLICT" ||
      check.status === "CANDIDATE_DATA_MISSING"
    ) {
      continue;
    }

    if (check.status === "CONFLICT") {
      add({
        id: `site-conflict-${check.key}`,
        kind: "SITE_DIMENSION",
        label: `现场复测尺寸冲突：${check.label}`,
        rationale:
          "初筛存在与候选尺寸冲突的现场记录，需复测确认并保留原始记录。",
      });
      needsSiteMeasurement = true;
      continue;
    }

    needsSiteMeasurement = true;
    if (check.recordedValueMm !== undefined) {
      add({
        id: `site-review-${check.key}`,
        kind: "SITE_DIMENSION",
        label: `现场复核${check.label}（需求记录 ${check.recordedValueMm} mm）`,
        rationale:
          "项目已有需求记录，但尚未形成可核验的现场测量证据，首次勘察需复核。",
      });
    } else {
      add({
        id: `site-measure-${check.key}`,
        kind: "SITE_DIMENSION",
        label: `现场测量${check.label}`,
        rationale:
          "初筛快照显示该尺寸尚待现场确认，建议纳入首次勘察核对。",
      });
    }
  }

  if (needsSiteMeasurement && !hasExistingDrawing) {
    add({
      id: "drawing-shaft-section",
      kind: "DRAWING",
      label: "补充井道尺寸图或建筑剖面图",
      rationale:
        "项目尚无可复用图纸资料，可用于核对井道净宽、净深、底坑深度和顶层高度。",
    });
  }

  if (input.summary.wheelchairAccessRequired === true) {
    add({
      id: "wheelchair-steps",
      kind: "WHEELCHAIR_PATH",
      label: WHEELCHAIR_STEPS_SUGGESTION_LABEL,
      rationale:
        "设备支持轮椅通行不等于全程无台阶；需现场确认楼栋入口到电梯、电梯到家门路径。",
    });
  }

  return suggestions;
}
