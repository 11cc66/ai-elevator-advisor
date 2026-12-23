import Link from "next/link";

import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { PrintReportButton } from "@/components/print-report-button";
import { StatusBadge } from "@/components/status-badge";
import { PERMISSIONS } from "@/modules/access/permissions";
import { buildLoginReturnPath } from "@/modules/auth/login-return";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import {
  buildCustomerQuotePrintHref,
  getCustomerQuoteLineCategoryLabel,
  isCustomerQuoteExpired,
  resolveCustomerQuotePrintView,
} from "@/modules/mvp/customer-quote-print";
import { loadCustomerQuotePublicationState } from "@/modules/mvp/sales-command-read";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { getProjectDetails } from "@/modules/projects/service";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

export const dynamic = "force-dynamic";

function ProjectQuoteLink({
  projectId,
  label = "返回项目查看当前报价",
}: {
  projectId: string;
  label?: string;
}) {
  return (
    <Link
      className="admin-button-secondary report-no-print"
      href={`/projects/${encodeURIComponent(projectId)}#published-quote`}
    >
      {label}
    </Link>
  );
}

export default async function CustomerQuotePrintPage({
  params,
}: {
  params: Promise<{ projectId: string; publicationId: string }>;
}) {
  const { projectId, publicationId } = await params;
  const authNextPath = buildLoginReturnPath(
    `/projects/${encodeURIComponent(projectId)}/quotes/` +
      `${encodeURIComponent(publicationId)}/print`,
    {},
    [],
  );
  const { session } = await requireProjectPageAccess(
    projectId,
    PERMISSIONS.PROJECT_READ,
    authNextPath,
  );
  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-10">
        <section
          className="rounded-2xl border border-amber-200 bg-amber-50 p-6"
          data-quote-print-unavailable="COMMAND_NOT_CONFIGURED"
        >
          <h1 className="text-xl font-semibold text-amber-950">
            报价单暂不可打印
          </h1>
          <p className="mt-2 text-sm leading-6 text-amber-900">
            当前环境无法读取已发布报价。项目中的其他内容仍可正常查看。
          </p>
          <div className="mt-5">
            <ProjectQuoteLink projectId={projectId} label="返回项目" />
          </div>
        </section>
      </main>
    );
  }

  const publicationState = await loadCustomerQuotePublicationState({
    actorUserId: session.user.id,
    authSessionId: session.session.id,
    requestId: newSalesCommandRequestId(),
    projectId,
    config,
  });
  const resolution = resolveCustomerQuotePrintView({
    projectId,
    publicationId,
    publicationState,
  });

  if (resolution.state === "STALE_VERSION") {
    return (
      <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-10">
        <section
          className="rounded-2xl border border-amber-200 bg-amber-50 p-6"
          data-quote-print-stale="true"
        >
          <p className="text-sm font-semibold text-amber-800">报价已换版</p>
          <h1 className="mt-2 text-2xl font-semibold text-amber-950">
            该报价链接已不是当前版本
          </h1>
          <p className="mt-3 text-sm leading-6 text-amber-900">
            为避免打印已失效的版本，本页不展示历史报价内容。请返回项目查看当前已发布报价。
          </p>
          <div className="mt-6">
            <ProjectQuoteLink projectId={projectId} />
          </div>
        </section>
      </main>
    );
  }

  if (resolution.state === "UNAVAILABLE") {
    return (
      <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-10">
        <section
          className="rounded-2xl border border-amber-200 bg-amber-50 p-6"
          data-quote-print-unavailable="true"
        >
          <h1 className="text-xl font-semibold text-amber-950">
            暂无当前已发布报价
          </h1>
          <p className="mt-2 text-sm leading-6 text-amber-900">
            当前报价尚不可读取或尚未发布，因此没有可打印内容。
          </p>
          <div className="mt-5">
            <ProjectQuoteLink projectId={projectId} label="返回项目" />
          </div>
        </section>
      </main>
    );
  }

  const quote = resolution.quote;
  const expired = isCustomerQuoteExpired(quote.validUntil);
  const project = await getProjectDetails(projectId);

  return (
    <main
      className="quote-print-page mx-auto min-h-screen w-full max-w-5xl px-6 py-10"
      data-quote-print-page={buildCustomerQuotePrintHref(
        projectId,
        quote.publicationId,
      )}
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 14mm; }
          body { background: white !important; }
          .quote-print-page {
            max-width: none !important;
            min-height: auto !important;
            padding: 0 !important;
          }
          .quote-print-sheet {
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
          }
          .report-no-print { display: none !important; }
          .quote-print-row { break-inside: avoid-page; }
        }
      `}</style>

      <div className="report-no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <ProjectQuoteLink
          projectId={projectId}
          label="← 返回项目报价"
        />
        <PrintReportButton />
      </div>

      <article className="quote-print-sheet rounded-2xl border border-slate-300 bg-white p-8 shadow-sm">
        <header className="border-b-2 border-slate-900 pb-5">
          <p className="text-sm font-semibold tracking-[0.18em] text-cyan-800">
            DEMO_MOCK · 客户可见报价
          </p>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-3xl font-semibold">客户报价单</h1>
              <p className="mt-2 text-sm text-slate-600">
                {`报价版本 v${quote.version} · 币种 ${quote.currency}`}
              </p>
            </div>
            <StatusBadge
              label={expired ? "已过期" : "当前有效"}
              tone={expired ? "warning" : "success"}
            />
          </div>
        </header>

        {expired ? (
          <p
            className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-950"
            data-quote-print-expired="true"
            role="status"
          >
            已过期：该报价的有效期已经结束。本页仍保留发布时内容，仅供客户查看。
          </p>
        ) : null}

        <section
          className="mt-6 rounded-xl border border-slate-300 p-4"
          data-quote-print-identification="true"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            报价识别信息
          </h2>
          <dl className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">项目名称</dt>
              <dd
                className="mt-1 break-words font-semibold"
                data-quote-print-project-name="true"
              >
                {project.name}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">项目编号</dt>
              <dd
                className="mt-1 break-all font-mono font-semibold"
                data-quote-print-project-code="true"
              >
                {project.projectCode}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-slate-500">报价发布标识</dt>
              <dd
                className="quote-print-identifier mt-1 break-all font-mono text-xs font-semibold leading-5 text-slate-800"
                data-quote-print-publication-id="true"
              >
                {quote.publicationId}
              </dd>
            </div>
          </dl>
        </section>

        <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-slate-500">报价版本</dt>
            <dd className="mt-1 font-semibold">v{quote.version}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">发布时间</dt>
            <dd className="mt-1 font-semibold">
              {formatBusinessDateTimeLabel(quote.publishedAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">有效期至</dt>
            <dd className="mt-1 font-semibold">
              {formatBusinessDateTimeLabel(quote.validUntil)}
            </dd>
          </div>
        </dl>

        <section className="mt-6">
          <h2 className="text-lg font-semibold">公开范围</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-slate-700">
            {quote.scope}
          </p>
        </section>

        {quote.selectedConfiguration ? (
          <AdoptedConfigurationSummary
            className="mt-6 rounded-xl border border-slate-300 bg-slate-50 p-4"
            configuration={quote.selectedConfiguration}
            dataScope="PRINT"
          />
        ) : null}

        <section className="mt-6 overflow-hidden rounded-xl border border-slate-300">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100 text-slate-700">
              <tr>
                <th className="px-4 py-3 font-medium">费用分类</th>
                <th className="px-4 py-3 font-medium">说明</th>
                <th className="px-4 py-3 text-right font-medium">金额</th>
              </tr>
            </thead>
            <tbody>
              {quote.lines
                .slice()
                .sort((left, right) => left.sortOrder - right.sortOrder)
                .map((line) => (
                  <tr
                    className="quote-print-row border-t border-slate-200"
                    data-quote-print-line={line.category}
                    key={`${line.category}:${line.sortOrder}`}
                  >
                    <td className="px-4 py-3">
                      {getCustomerQuoteLineCategoryLabel(line.category)}
                    </td>
                    <td className="px-4 py-3">{line.description}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatMinorAsYuan(line.amountMinor)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>

        <dl className="mt-5 grid gap-3 rounded-xl bg-slate-100 p-5 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-slate-500">小计</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {formatMinorAsYuan(quote.subtotalAmountMinor)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">税额</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {formatMinorAsYuan(quote.taxAmountMinor)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">总计</dt>
            <dd
              className="mt-1 text-xl font-semibold tabular-nums"
              data-quote-print-total={quote.totalAmountMinor}
            >
              {formatMinorAsYuan(quote.totalAmountMinor)}
            </dd>
          </div>
        </dl>

        <footer className="mt-6 border-t border-slate-300 pt-4 text-xs leading-6 text-slate-500">
          <p>
            本页为已发布客户报价的只读打印视图，仅包含当前项目已公开的报价内容。
          </p>
          <p>
            数据分类：{quote.dataClassification}。金额、工程范围和交付条件以正式业务确认流程为准。
          </p>
        </footer>
      </article>
    </main>
  );
}
