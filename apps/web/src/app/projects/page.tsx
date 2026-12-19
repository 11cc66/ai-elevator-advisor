import Link from "next/link";

import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { hasPermissionInAnyScope } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { newSalesCommandRequestId } from "@/modules/mvp/sales-command-claim";
import {
  PROJECT_LIST_STATUS_CODES,
  buildProjectDetailHref,
  buildProjectQuotePendingHref,
  filterProjectList,
  getProjectListEmptyState,
  normalizeProjectListFilters,
} from "@/modules/projects/list-filters";
import {
  isQuotePendingBadgeVisible,
  loadCustomerQuotePendingListState,
  readOptionalQuotePendingSigningConfig,
} from "@/modules/projects/quote-pending";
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
    quote?: string | string[];
  }>;
}) {
  const session = await requirePageSession("/projects");
  const actor = await loadActor(session.user.id);
  const query = searchParams ? await searchParams : {};
  const filters = normalizeProjectListFilters(query);
  const allProjects = await listProjects(actor);
  const matchingProjects = filterProjectList(allProjects, filters);
  const canRespondToQuoteAnywhere = hasPermissionInAnyScope(
    actor,
    PERMISSIONS.QUOTE_RESPOND,
  );
  const quotePendingState =
    canRespondToQuoteAnywhere && matchingProjects.length > 0
      ? await loadCustomerQuotePendingListState({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          config: readOptionalQuotePendingSigningConfig(),
        })
      : { state: "AVAILABLE" as const, projectIds: [] as const };
  const pendingQuoteProjectIds = new Set(quotePendingState.projectIds);

  const quoteFilterUnavailable =
    filters.quotePendingOnly && quotePendingState.state === "UNAVAILABLE";
  const pendingProjects = new Set(
    matchingProjects
      .filter((project) =>
        isQuotePendingBadgeVisible({
          actor,
          project,
          pendingProjectIds: pendingQuoteProjectIds,
        }),
      )
      .map((project) => project.id),
  );
  const projects =
    filters.quotePendingOnly && !quoteFilterUnavailable
      ? matchingProjects.filter((project) => pendingProjects.has(project.id))
      : matchingProjects;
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
          {canRespondToQuoteAnywhere || filters.quotePendingOnly ? (
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-slate-700 md:col-start-1 md:row-start-2">
              <input
                defaultChecked={filters.quotePendingOnly}
                name="quote"
                type="checkbox"
                value="pending"
              />
              仅看报价待回应
            </label>
          ) : null}
          <button className="admin-button md:col-start-3 md:row-start-1" type="submit">
            应用筛选
          </button>
          {filters.active ? (
            <Link
              className="admin-button-secondary text-center md:col-start-4 md:row-start-1"
              href="/projects"
            >
              清除筛选
            </Link>
          ) : null}
        </form>
      </section>

      {quoteFilterUnavailable ? (
        <p
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
          data-quote-filter-unavailable
          role="status"
        >
          暂时无法筛选待回应报价，以下显示符合其他筛选条件的项目。
        </p>
      ) : null}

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
            <p className="font-medium">
              {filters.quotePendingOnly && matchingProjects.length > 0
                ? "没有符合筛选的待回应报价。"
                : "没有符合筛选的项目。"}
            </p>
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
            const showQuotePending = pendingProjects.has(project.id);

            return (
              <article
                className="rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-cyan-300"
                data-project-card={project.id}
                key={project.id}
              >
                <Link
                  className="block p-6"
                  data-project-id={project.id}
                  href={buildProjectDetailHref(project.id, filters)}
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
                {showQuotePending ? (
                  <div className="border-t border-slate-100 px-6 py-4">
                    <Link
                      aria-label={`报价待回应：查看 ${project.name} 的当前报价`}
                      className="inline-flex min-h-11 items-center rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950 hover:bg-amber-200 focus:outline-none focus:ring-2 focus:ring-amber-500"
                      data-quote-pending-link={project.id}
                      href={buildProjectQuotePendingHref(project.id, filters)}
                    >
                      报价待回应
                    </Link>
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </section>
    </main>
  );
}
