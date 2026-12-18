import type {
  SelectionRunPublicDto,
  SelectionRunRecord,
} from "../mvp/types";

export function toSelectionRunPublicDto(
  run: SelectionRunRecord,
): SelectionRunPublicDto {
  return {
    id: run.id,
    projectId: run.projectId,
    requirementId: run.requirementId,
    status: run.status,
    rulesVersion: run.rulesVersion,
    result: run.result,
    createdAt: run.createdAt,
  };
}
