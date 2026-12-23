export const PROJECT_LIST_STATUS_CODES = [
  "DRAFT",
  "ACTIVE",
  "ARCHIVED",
] as const;

export type ProjectListStatus =
  (typeof PROJECT_LIST_STATUS_CODES)[number];

export interface ProjectListFilters {
  query: string;
  status: ProjectListStatus | null;
  quotePendingOnly: boolean;
  active: boolean;
}

function firstValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export function normalizeProjectListFilters(input: {
  q?: string | string[];
  status?: string | string[];
  quote?: string | string[];
}): ProjectListFilters {
  const query = firstValue(input.q).slice(0, 120);
  const statusValue = firstValue(input.status);
  const status = PROJECT_LIST_STATUS_CODES.find(
    (candidate) => candidate === statusValue,
  ) ?? null;
  const quotePendingOnly = firstValue(input.quote) === "pending";
  return {
    query,
    status,
    quotePendingOnly,
    active: query.length > 0 || status !== null || quotePendingOnly,
  };
}

export function buildProjectListHref(
  filters: ProjectListFilters,
): string {
  const params = new URLSearchParams();
  if (filters.query) {
    params.set("q", filters.query);
  }
  if (filters.status) {
    params.set("status", filters.status);
  }
  if (filters.quotePendingOnly) {
    params.set("quote", "pending");
  }
  const search = params.toString();
  return search ? `/projects?${search}` : "/projects";
}

export function filterProjectList<
  T extends {
    name: string;
    projectCode: string;
    status: string;
  },
>(projects: readonly T[], filters: ProjectListFilters): T[] {
  const query = filters.query.toLowerCase();
  return projects.filter((project) => {
    const matchesQuery =
      !query ||
      project.name.toLowerCase().includes(query) ||
      project.projectCode.toLowerCase().includes(query);
    const matchesStatus =
      filters.status === null || project.status === filters.status;
    return matchesQuery && matchesStatus;
  });
}

export function getProjectListEmptyState(input: {
  allProjectCount: number;
  filteredProjectCount: number;
}): "NO_PROJECTS" | "NO_MATCHES" | null {
  if (input.allProjectCount === 0) {
    return "NO_PROJECTS";
  }
  return input.filteredProjectCount === 0 ? "NO_MATCHES" : null;
}

export function buildProjectDetailHref(
  projectId: string,
  filters: ProjectListFilters,
): string {
  const detailPath = `/projects/${encodeURIComponent(projectId)}`;
  if (!filters.active) {
    return detailPath;
  }
  return `${detailPath}?returnTo=${encodeURIComponent(
    buildProjectListHref(filters),
  )}`;
}

export function buildProjectQuotePendingHref(
  projectId: string,
  filters: ProjectListFilters,
): string {
  return `${buildProjectDetailHref(projectId, filters)}#published-quote`;
}

export function resolveProjectListReturnHref(
  returnTo: string | string[] | undefined,
): string {
  const value = Array.isArray(returnTo) ? returnTo[0] : returnTo;
  if (!value) {
    return "/projects";
  }
  try {
    const parsed = new URL(value, "http://internal.invalid");
    if (
      parsed.origin !== "http://internal.invalid" ||
      parsed.pathname !== "/projects"
    ) {
      return "/projects";
    }
    return buildProjectListHref(
      normalizeProjectListFilters({
        q: parsed.searchParams.get("q") ?? "",
        status: parsed.searchParams.get("status") ?? "",
        quote: parsed.searchParams.get("quote") ?? "",
      }),
    );
  } catch {
    return "/projects";
  }
}
