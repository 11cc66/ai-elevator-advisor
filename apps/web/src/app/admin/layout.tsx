import Link from "next/link";

import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { getDemoAdvisorDisplayName } from "@/modules/mvp/demo-survey-team";
import { requirePageSession } from "@/modules/auth/page-session";

import { LogoutButton } from "./logout-button";

export const dynamic = "force-dynamic";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requirePageSession("/admin");
  const actor = await loadActor(session.user.id);
  const canManageCustomers = actor.globalPermissions.has(
    PERMISSIONS.CUSTOMER_READ,
  );
  const canManageCatalog = actor.globalPermissions.has(
    PERMISSIONS.CATALOG_MANAGE,
  );
  const canViewSales =
    actor.globalPermissions.has(PERMISSIONS.SALES_MANAGE) ||
    [...actor.projectPermissions.values()].some((permissions) =>
      permissions.has(PERMISSIONS.SALES_MANAGE),
    );
  const canReviewQuotes =
    actor.globalPermissions.has(PERMISSIONS.QUOTE_REVIEW) ||
    [...actor.projectPermissions.values()].some((permissions) =>
      permissions.has(PERMISSIONS.QUOTE_REVIEW),
    );
  const canReviewSurveyDocuments =
    actor.globalPermissions.has(PERMISSIONS.SURVEY_REVIEW) ||
    [...actor.projectPermissions.values()].some((permissions) =>
      permissions.has(PERMISSIONS.SURVEY_REVIEW),
    );
  const canExecuteSurveys =
    actor.globalPermissions.has(PERMISSIONS.SURVEY_EXECUTE) ||
    [...actor.projectPermissions.values()].some((permissions) =>
      permissions.has(PERMISSIONS.SURVEY_EXECUTE),
    );

  return (
    <div className="staff-shell min-h-screen bg-slate-100 text-slate-900 print:bg-white">
      <header className="border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto grid max-w-6xl gap-x-6 gap-y-2 px-4 py-3 sm:px-6 lg:grid-cols-[minmax(0,1fr)_auto]">
          <Link className="w-fit self-center font-semibold" href="/admin">
            AI 电梯选型顾问 · 工作台
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm text-slate-600 lg:justify-end">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {canViewSales ? getDemoAdvisorDisplayName(session.user.name) : session.user.name}
            </span>
            <LogoutButton className="min-h-11 text-slate-600 hover:text-slate-950 disabled:opacity-50" />
          </div>
          <nav aria-label="工作台导航" className="staff-navigation flex flex-wrap items-center gap-x-1 text-sm text-slate-600 lg:col-span-2">
            {canManageCustomers ? <Link href="/admin/customers">客户</Link> : null}
            <Link href="/admin/projects">项目</Link>
            <Link href="/fulfillment">工程与维保</Link>
            {canManageCatalog ? <Link href="/admin/products">产品目录</Link> : null}
            {canViewSales ? <Link href="/admin/sales">销售跟进</Link> : null}
            {canReviewQuotes ? (
              <Link href="/admin/quote-reviews">报价审核</Link>
            ) : null}
            {canReviewQuotes ? (
              <Link href="/admin/contract-preparation-reviews">
                合同准备复核
              </Link>
            ) : null}
            {canExecuteSurveys ? (
              <Link href="/admin/survey-tasks">勘察任务</Link>
            ) : null}
            {canReviewSurveyDocuments ? (
              <>
                <Link href="/admin/survey-field-reviews">
                  现场记录审核
                </Link>
              <Link href="/admin/survey-document-reviews">
                勘察资料审核
              </Link>
              </>
            ) : null}
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 print:max-w-none print:p-0">
        {children}
      </main>
    </div>
  );
}
