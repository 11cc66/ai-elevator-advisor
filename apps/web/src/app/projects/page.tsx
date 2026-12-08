import Link from "next/link";

import { loadActor } from "@/modules/access/actor";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  PROJECT_LIST_STATUS_CODES,
  buildProjectDetailHref,
  filterProjectList,
  getProjectListEmptyState,
  normalizeProjectListFilters,
} from "@/modules/projects/list-filters";
import { listProjects } from "@/modules/projects/service";
import {
  getDataClassificationPresentation,
  getProjectRecordStatusLabel,
  getProjectStatusPresentation,
  getScenarioPresentation,
} from "@/modules/workbench/presentation";

import { StatusBadge } from "@/components/status-badge";

export const dynamic = "force-dynamic";

export default async function CustomerProjectsPage({
  searchParams,
}: {
  searchParams?: Promise<{
    q?: string | string[];
    status?: string | string[];
  }>;
}) {
  const session = await requirePageSession("/projects");
  const actor = await loadActor(session.user.id);
  const query = searchParams ? await searchParams : {};
  const filters = normalizeProjectListFilters(query);
  const allProjects = await listProjects(actor);
  const projects = filterProjectList(allProjects, filters);
  const emptyState = getProjectListEmptyState({
    allProjectCount: allProjects.length,
    filteredProjectCount: projects.length,
  });

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-6 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-cyan-800">客户工作台</p>
          <h1 className="mt-2 text-3xl font-semibold">我的项目</h1>
          <p className="mt-2 text-slate-600">
            仅显示当前账号拥有项目范围权限的记录。
          </p>
        </div>
        <div className="flex gap-3">
          <Link className="admin-button" href="/projects/new">新建项目</Link>
          <Link className="admin-button-secondary" href="/">返回首页</Link>
        </div>
      </header>

      <section
        className="mt-8 rounded-2xl border border-slate-200 bg-white p-5"
        aria-label="项目筛选"
      >
        <form
          action="/projects"
          className="grid gap-3 md:grid-cols-[minmax(0,1fr)_14rem_auto_auto] md:items-end"
          data-project-filter-form
          method="get"
        >
          <label className="text-sm font-medium text-slate-700">
            搜索项目名称或编号
            <input
              className="admin-input mt-1"
              defaultValue={filters.query}
              maxLength={120}
              name="q"
              placeholder="输入项目名称或项目编号"
              type="search"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            项目状态
            <select
              className="admin-input mt-1"
              defaultValue={filters.status ?? ""}
              name="status"
            >
              <option value="">全部状态</option>
              {PROJECT_LIST_STATUS_CODES.map((status) => (
                <option key={status} value={status}>
                  {getProjectStatusPresentation(status).label}
                </option>
              ))}
            </select>
          </label>
          <button className="admin-button" type="submit">
            应用筛选
          </button>
          {filters.active ? (
            <Link
              className="admin-button-secondary text-center"
              href="/projects"
            >
              清除筛选
            </Link>
          ) : null}
        </form>
      </section>

      <section className="mt-8 grid gap-4 md:grid-cols-2">
        {emptyState === "NO_PROJECTS" ? (
          <p
            className="rounded-2xl border border-dashed border-slate-300 p-8 text-slate-500"
            data-project-list-empty="NO_PROJECTS"
          >
            还没有项目。请先新建一个 DEMO 需求项目。
          </p>
        ) : emptyState === "NO_MATCHES" ? (
          <div
            className="rounded-2xl border border-dashed border-amber-300 bg-amber-50 p-8 text-amber-950"
            data-project-list-empty="NO_MATCHES"
          >
            <p className="font-medium">没有符合筛选的项目。</p>
            <Link
              className="mt-3 inline-block text-sm text-cyan-800 underline underline-offset-4"
              href="/projects"
            >
              清除筛选，查看全部项目
            </Link>
          </div>
        ) : (
          projects.map((project) => {
            const scenario = getScenarioPresentation(project.projectType);
            const status = getProjectRecordStatusLabel(project.status);
            const classification = getDataClassificationPresentation(
              project.dataClassification,
            );

            return (
              <Link
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition hover:border-cyan-300"
                data-project-id={project.id}
                href={buildProjectDetailHref(project.id, filters)}
                key={project.id}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <h2 className="text-lg font-semibold">{project.name}</h2>
                  <StatusBadge label={status} tone="neutral" />
                </div>
                <p className="mt-2 text-sm text-slate-500">
                  {project.projectCode}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <StatusBadge label={scenario.label} tone={scenario.tone} />
                  <StatusBadge
                    label={classification.label}
                    tone={classification.tone}
                  />
                </div>
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  {scenario.description}
                </p>
                <p className="mt-2 text-sm text-slate-500">
                  {project.address}
                </p>
                <p className="mt-4 text-sm font-medium text-cyan-800">
                  进入项目查看需求、方案和销售进展
                </p>
              </Link>
            );
          })
        )}
      </section>
    </main>
  );
}
