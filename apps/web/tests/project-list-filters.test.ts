import { describe, expect, it } from "vitest";

import {
  buildProjectDetailHref,
  buildProjectListHref,
  buildProjectQuotePendingHref,
  filterProjectList,
  getProjectListEmptyState,
  normalizeProjectListFilters,
  resolveProjectListReturnHref,
} from "../src/modules/projects/list-filters";

const projects = [
  {
    id: "project-new",
    name: "广州旧楼 A",
    projectCode: "DEMO-PROJECT-NEW",
    status: "ACTIVE",
  },
  {
    id: "project-draft",
    name: "广州旧楼 B",
    projectCode: "DEMO-PROJECT-DRAFT",
    status: "DRAFT",
  },
  {
    id: "project-other",
    name: "深圳新楼",
    projectCode: "DEMO-PROJECT-OTHER",
    status: "ACTIVE",
  },
] as const;

describe("project list filters", () => {
  it("trims query and accepts only supported statuses", () => {
    expect(
      normalizeProjectListFilters({
        q: "  guangzhou  ",
        status: "ACTIVE",
      }),
    ).toEqual({
      query: "guangzhou",
      status: "ACTIVE",
      quotePendingOnly: false,
      active: true,
    });
    expect(
      normalizeProjectListFilters({
        q: "",
        status: "UNKNOWN",
      }),
    ).toEqual({
      query: "",
      status: null,
      quotePendingOnly: false,
      active: false,
    });
  });

  it("filters name, project code and status while preserving order", () => {
    const filters = normalizeProjectListFilters({
      q: "旧楼",
      status: "ACTIVE",
    });
    expect(filterProjectList(projects, filters).map((item) => item.id)).toEqual([
      "project-new",
    ]);

    expect(
      filterProjectList(
        projects,
        normalizeProjectListFilters({
          q: "demo-project-draft",
        }),
      ).map((item) => item.id),
    ).toEqual(["project-draft"]);
  });

  it("writes canonical URL query and safe detail return links", () => {
    const filters = normalizeProjectListFilters({
      q: "广州 旧楼",
      status: "ACTIVE",
    });
    const listHref = buildProjectListHref(filters);
    expect(listHref).toBe(
      "/projects?q=%E5%B9%BF%E5%B7%9E+%E6%97%A7%E6%A5%BC&status=ACTIVE",
    );
    expect(buildProjectDetailHref("project-new", filters)).toBe(
      `/projects/project-new?returnTo=${encodeURIComponent(listHref)}`,
    );
    expect(buildProjectQuotePendingHref("project-new", filters)).toBe(
      `/projects/project-new?returnTo=${encodeURIComponent(
        listHref,
      )}#published-quote`,
    );
    expect(
      buildProjectQuotePendingHref(
        "project-new",
        normalizeProjectListFilters({}),
      ),
    ).toBe("/projects/project-new#published-quote");
    expect(resolveProjectListReturnHref(listHref)).toBe(
      "/projects?q=%E5%B9%BF%E5%B7%9E+%E6%97%A7%E6%A5%BC&status=ACTIVE",
    );
  });

  it("preserves the pending quote filter in safe return links", () => {
    const filters = normalizeProjectListFilters({
      q: "DEMO",
      status: "ACTIVE",
      quote: "pending",
    });
    const returnTo = "/projects?q=DEMO&status=ACTIVE&quote=pending";

    expect(filters.quotePendingOnly).toBe(true);
    expect(normalizeProjectListFilters({ quote: "pending" }).active).toBe(true);
    expect(buildProjectQuotePendingHref("project-new", filters)).toBe(
      `/projects/project-new?returnTo=${encodeURIComponent(returnTo)}#published-quote`,
    );
    expect(resolveProjectListReturnHref(returnTo)).toBe(returnTo);
    expect(resolveProjectListReturnHref("/projects?quote=invalid")).toBe("/projects");
  });

  it("distinguishes no projects from no matching projects", () => {
    expect(
      getProjectListEmptyState({
        allProjectCount: 0,
        filteredProjectCount: 0,
      }),
    ).toBe("NO_PROJECTS");
    expect(
      getProjectListEmptyState({
        allProjectCount: 3,
        filteredProjectCount: 0,
      }),
    ).toBe("NO_MATCHES");
    expect(
      getProjectListEmptyState({
        allProjectCount: 3,
        filteredProjectCount: 1,
      }),
    ).toBeNull();
  });

  it("rejects external or non-project return targets", () => {
    expect(
      resolveProjectListReturnHref("https://external.invalid/projects"),
    ).toBe("/projects");
    expect(
      resolveProjectListReturnHref("/projects/project-new"),
    ).toBe("/projects");
  });
});
