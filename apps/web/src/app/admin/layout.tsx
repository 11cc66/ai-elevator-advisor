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
    <div className="min-h-screen bg-slate-100 text-slate-900 print:bg-white">
      <header className="border-b border-slate-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link className="font-semibold" href="/admin">
            AI 电梯选型顾问 · 开发后台
          </Link>
          <nav className="flex flex-wrap items-center gap-5 text-sm text-slate-600">
            {canManageCustomers ? <Link href="/admin/customers">客户</Link> : null}
            <Link href="/admin/projects">项目</Link>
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
            <span>{canViewSales ? getDemoAdvisorDisplayName(session.user.name) : session.user.name}</span>
            <LogoutButton />
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-6 py-8 print:max-w-none print:p-0">
        {children}
      </main>
    </div>
  );
}
