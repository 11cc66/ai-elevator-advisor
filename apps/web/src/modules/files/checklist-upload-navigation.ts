import {
  buildProjectListHref,
  normalizeProjectListFilters,
  resolveProjectListReturnHref,
  type ProjectListFilters,
} from "@/modules/projects/list-filters";

type ChecklistReadState =
  | {
      state: "AVAILABLE";
      items: readonly { status: string }[];
    }
  | {
      state: "UNAVAILABLE";
    }
  | null;

export interface ChecklistNavigationContext {
  projectListFilters: ProjectListFilters;
  projectListHref: string;
}

function projectListFiltersFromReturnHref(
  value: string | undefined,
): ProjectListFilters {
  if (!value) {
    return normalizeProjectListFilters({});
  }
  const resolved = resolveProjectListReturnHref(value);
  if (resolved === "/projects") {
    return normalizeProjectListFilters({});
  }
  const url = new URL(resolved, "http://internal.invalid");
  return normalizeProjectListFilters({
    q: url.searchParams.get("q") ?? "",
    status: url.searchParams.get("status") ?? "",
    quote: url.searchParams.get("quote") ?? "",
  });
}

export function parseChecklistNavigationContext(input: {
  returnTo?: string | string[];
  returnQ?: string | string[];
  returnStatus?: string | string[];
  projectListReturnTo?: string | string[];
}): ChecklistNavigationContext | null {
  const returnTo = Array.isArray(input.returnTo)
    ? input.returnTo[0]
    : input.returnTo;
  if (returnTo !== "checklist") {
    return null;
  }
  const compactQuery = Array.isArray(input.returnQ)
    ? input.returnQ[0]
    : input.returnQ;
  const compactStatus = Array.isArray(input.returnStatus)
    ? input.returnStatus[0]
    : input.returnStatus;
  const legacyReturnTo = Array.isArray(input.projectListReturnTo)
    ? input.projectListReturnTo[0]
    : input.projectListReturnTo;
  const projectListFilters =
    compactQuery !== undefined || compactStatus !== undefined
      ? normalizeProjectListFilters({
          q: compactQuery ?? "",
          status: compactStatus ?? "",
        })
      : projectListFiltersFromReturnHref(legacyReturnTo);
  return {
    projectListFilters,
    projectListHref: buildProjectListHref(projectListFilters),
  };
}

function appendChecklistContext(
  path: string,
  context: ChecklistNavigationContext,
): string {
  const params = new URLSearchParams({ returnTo: "checklist" });
  if (context.projectListFilters.quotePendingOnly) {
    params.set("projectListReturnTo", context.projectListHref);
    return `${path}?${params.toString()}`;
  }
  if (context.projectListFilters.query) {
    params.set("returnQ", context.projectListFilters.query);
  }
  if (context.projectListFilters.status) {
    params.set("returnStatus", context.projectListFilters.status);
  }
  return `${path}?${params.toString()}`;
}

export function getChecklistFileListHref(
  projectId: string,
  context: ChecklistNavigationContext,
): string {
  return appendChecklistContext(
    `/projects/${encodeURIComponent(projectId)}/files`,
    context,
  );
}

export function getChecklistFileDetailHref(
  projectId: string,
  fileId: string,
  context: ChecklistNavigationContext,
): string {
  return appendChecklistContext(
    `/projects/${encodeURIComponent(projectId)}/files/` +
      encodeURIComponent(fileId),
    context,
  );
}

export function getChecklistExtractionHref(
  projectId: string,
  fileId: string,
  versionId: string,
  extractionId: string,
  context: ChecklistNavigationContext,
): string {
  return appendChecklistContext(
    `/projects/${encodeURIComponent(projectId)}/files/` +
      `${encodeURIComponent(fileId)}/versions/` +
      `${encodeURIComponent(versionId)}/extractions/` +
      encodeURIComponent(extractionId),
    context,
  );
}

export function getChecklistUploadHref(input: {
  projectId: string;
  projectStatus: string;
  canReadFiles: boolean;
  canUploadFiles: boolean;
  checklist: ChecklistReadState;
  projectListReturnTo?: string;
}): string | null {
  const hasPendingItem =
    input.checklist?.state === "AVAILABLE" &&
    input.checklist.items.some((item) => item.status === "PENDING");
  if (
    input.projectStatus === "ARCHIVED" ||
    !input.canReadFiles ||
    !input.canUploadFiles ||
    !hasPendingItem
  ) {
    return null;
  }
  const projectListHref = resolveProjectListReturnHref(
    input.projectListReturnTo,
  );
  const context = parseChecklistNavigationContext({
    returnTo: "checklist",
    projectListReturnTo: projectListHref,
  });
  if (!context) {
    return null;
  }
  return `${getChecklistFileListHref(
    input.projectId,
    context,
  )}#file-upload`;
}

export function getChecklistReturnHref(input: {
  projectId: string;
  returnTo?: string | string[];
  returnQ?: string | string[];
  returnStatus?: string | string[];
  projectListReturnTo?: string | string[];
}): string | null {
  const context = parseChecklistNavigationContext(input);
  if (!context) {
    return null;
  }
  const projectDetailHref =
    `/projects/${encodeURIComponent(input.projectId)}`;
  const detailWithListReturn =
    context.projectListHref === "/projects"
      ? projectDetailHref
      : `${projectDetailHref}?returnTo=${encodeURIComponent(
          context.projectListHref,
        )}`;
  return `${detailWithListReturn}#survey-checklist`;
}
