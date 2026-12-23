import Link from "next/link";

import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { StatusBadge } from "@/components/status-badge";
import { ContractPreparationSheetPrintButton } from "@/components/contract-preparation-sheet-print-button";
import { deriveContractPreparationReviewSheetStatus } from "@/modules/mvp/contract-preparation-review-sheet";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import type {
  ContractPreparationReviewSubmission,
  QuoteVersionLine,
} from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

const CATEGORY_LABELS: Record<QuoteVersionLine["category"], string> = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
};

export function ContractPreparationReviewSheet({
  submission,
  confirmedAt,
  printHref,
  statusCheckedAt,
  backHref,
  backLabel,
}: {
  submission: ContractPreparationReviewSubmission;
  confirmedAt: Date | null;
  printHref: string;
  statusCheckedAt: Date;
  backHref: string;
  backLabel: string;
}) {
  const status = deriveContractPreparationReviewSheetStatus({
    decision: submission.decision,
    checklistState: submission.checklistState,
    contextState: submission.contextState,
  });
  const reviewOutcomeLabel =
    submission.decision === "APPROVED"
      ? "复核通过"
      : submission.decision === "RETURNED"
        ? "已退回"
        : "待内部复核";

  return (
    <div
      className="min-h-screen bg-slate-100 p-3 sm:p-6 print:bg-white print:p-0"
      data-contract-preparation-review-sheet
      data-sheet-checklist-state={submission.checklistState}
      data-sheet-confirmed-at={confirmedAt?.toISOString() ?? ""}
      data-sheet-context-state={submission.contextState}
      data-sheet-quote-version={submission.quotationVersion}
      data-sheet-status={status.key}
      data-sheet-status-checked-at={statusCheckedAt.toISOString()}
      data-sheet-submission-id={submission.submissionId}
      data-sheet-total={submission.quoteSnapshot.totalAmountMinor}
      data-sheet-usable={status.usable ? "true" : "false"}
    >
      <div className="mx-auto max-w-4xl space-y-5 rounded-2xl bg-white p-4 shadow-sm sm:p-6 print:max-w-none print:rounded-none print:p-0 print:shadow-none">
        <nav className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <Link
            className="text-sm text-cyan-800 underline underline-offset-4"
            href={backHref}
          >
            ← {backLabel}
          </Link>
          <ContractPreparationSheetPrintButton href={printHref} />
        </nav>

        <header className="border-b-2 border-slate-800 pb-4">
          <p className="text-xs font-medium text-rose-700">
            仅内部可见 · 不得作为正式合同、客户交付物或付款依据
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">
            内部合同准备核对单
          </h1>
          <p className="mt-1 break-words text-sm text-slate-600">
            {submission.projectName}
          </p>
          <div
            className="mt-3 flex flex-wrap items-center gap-2"
            data-contract-preparation-sheet-status={status.key}
          >
            <StatusBadge label={status.label} tone={status.tone} />
            <span className="text-xs text-slate-500">
              报价版本 v{submission.quotationVersion} · 提交销售{" "}
              {submission.submittedByName}
            </span>
          </div>
          <p
            className="mt-2 text-xs leading-5 text-slate-600"
            data-contract-preparation-sheet-status-detail
          >
            {status.detail}
          </p>
          <p
            className="mt-2 text-xs font-medium text-slate-600"
            data-contract-preparation-sheet-status-checked-at
          >
            状态核对时间：{formatBusinessDateTimeLabel(statusCheckedAt)}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            本页状态、权限与金额来自上述核对时点的受控读取。若直接使用浏览器打印旧标签页，纸面仅代表该读取时点；如权限、清单或报价已变化，请返回本页重新点击「打印 / 保存为 PDF」。
          </p>
        </header>

        <section
          className="rounded-xl border border-slate-300 p-4 print:break-inside-avoid"
          data-contract-preparation-sheet-basis
        >
          <h2 className="text-base font-semibold">报价与确认依据</h2>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 print:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">报价版本</dt>
              <dd className="mt-0.5 font-semibold">
                报价版本 v{submission.quotationVersion}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">客户确认时间</dt>
              <dd className="mt-0.5 font-medium">
                {confirmedAt
                  ? formatBusinessDateTimeLabel(confirmedAt)
                  : "客户确认时间未登记"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">复核提交</dt>
              <dd className="mt-0.5 font-medium">
                {submission.submittedByName} ·{" "}
                {formatBusinessDateTimeLabel(submission.createdAt)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">核对单编号</dt>
              <dd className="mt-0.5 break-all font-mono text-xs text-slate-600">
                {submission.submissionId}
              </dd>
            </div>
          </dl>
          <div className="mt-4 rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">报价范围</p>
            <p
              className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800"
              data-contract-preparation-sheet-scope
            >
              {submission.quoteSnapshot.scope}
            </p>
          </div>
          {submission.quoteSnapshot.customerFacingNote ? (
            <div className="mt-3 rounded-lg border border-slate-200 p-3">
              <p className="text-xs text-slate-500">
                随报价发布给客户的说明
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
                {submission.quoteSnapshot.customerFacingNote}
              </p>
            </div>
          ) : null}
        </section>

        <AdoptedConfigurationSummary
          className="rounded-xl border border-slate-300 p-4 print:break-inside-avoid"
          configuration={submission.quoteSnapshot.selectedConfiguration}
          dataScope="PRINT"
          emptyText="本版未指定配置（按历史流程保留）。"
        />

        <section
          className="rounded-xl border border-slate-300 p-4 print:break-inside-avoid"
          data-contract-preparation-sheet-lines
        >
          <h2 className="text-base font-semibold">费用明细</h2>
          <table className="mt-3 w-full table-fixed border-collapse text-left text-xs sm:text-sm print:text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="w-16 border border-slate-200 px-2 py-2 font-medium">
                  分类
                </th>
                <th className="border border-slate-200 px-2 py-2 font-medium">
                  说明
                </th>
                <th className="w-24 border border-slate-200 px-2 py-2 text-right font-medium">
                  金额
                </th>
              </tr>
            </thead>
            <tbody>
              {submission.quoteSnapshot.lines.map((line) => (
                <tr
                  data-contract-preparation-sheet-line={line.category}
                  key={line.category}
                >
                  <td className="break-words border border-slate-200 px-2 py-2 align-top">
                    {CATEGORY_LABELS[line.category]}
                  </td>
                  <td className="break-words border border-slate-200 px-2 py-2 align-top">
                    {line.description}
                  </td>
                  <td className="whitespace-nowrap border border-slate-200 px-2 py-2 text-right align-top">
                    {formatMinorAsYuan(line.amountMinor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-slate-100 p-3 text-xs sm:text-sm print:grid-cols-3">
            <div>
              <dt className="text-slate-500">小计</dt>
              <dd className="mt-1 font-semibold">
                {formatMinorAsYuan(
                  submission.quoteSnapshot.subtotalAmountMinor,
                )}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">税费</dt>
              <dd className="mt-1 font-semibold">
                {formatMinorAsYuan(
                  submission.quoteSnapshot.taxAmountMinor,
                )}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">总额</dt>
              <dd
                className="mt-1 font-bold"
                data-contract-preparation-sheet-total
              >
                {formatMinorAsYuan(
                  submission.quoteSnapshot.totalAmountMinor,
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section
          className="rounded-xl border border-slate-300 p-4 print:break-inside-avoid"
          data-contract-preparation-sheet-review
          data-sheet-review-decision={submission.decision ?? "PENDING"}
        >
          <h2 className="text-base font-semibold">复核结论</h2>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 print:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">复核结果</dt>
              <dd className="mt-0.5 font-semibold">{reviewOutcomeLabel}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">复核员</dt>
              <dd className="mt-0.5 font-medium">
                {submission.reviewerName ?? "尚未决定"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">决定时间</dt>
              <dd className="mt-0.5 font-medium">
                {submission.decidedAt
                  ? formatBusinessDateTimeLabel(submission.decidedAt)
                  : "尚未决定"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">清单快照状态</dt>
              <dd className="mt-0.5 font-medium">
                {submission.checklistState === "MATCHED"
                  ? "与当前清单一致"
                  : "与当前清单不一致"}
              </dd>
            </div>
          </dl>
          <div className="mt-3 rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">复核说明</p>
            <p
              className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700"
              data-contract-preparation-sheet-review-reason
            >
              {submission.decisionReason ?? "未填写复核说明。"}
            </p>
          </div>
        </section>

        <section
          className="rounded-xl border border-slate-300 p-4 print:break-inside-avoid"
          data-contract-preparation-sheet-checklist
        >
          <h2 className="text-base font-semibold">提交时清单快照</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            以下为复核提交时冻结的清单项、内部说明与跟进记录绑定。
          </p>
          <ol className="mt-3 space-y-3">
            {submission.checklistSnapshot.map((item) => (
              <li
                className="rounded-lg border border-slate-200 p-3 print:break-inside-avoid"
                data-contract-preparation-sheet-checklist-item={item.itemId}
                key={item.itemId}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="break-words text-sm leading-6">
                    <span className="font-medium">{item.sortOrder}.</span>{" "}
                    {item.label}
                  </p>
                  <div className="shrink-0">
                    <StatusBadge
                      label={
                        item.status === "VERIFIED" ? "已核对" : "待补"
                      }
                      tone={
                        item.status === "VERIFIED" ? "success" : "warning"
                      }
                    />
                  </div>
                </div>
                {item.internalNote ? (
                  <p className="mt-2 whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-xs leading-5 text-slate-700">
                    内部说明：{item.internalNote}
                  </p>
                ) : null}
                <p className="mt-2 break-all text-xs text-slate-500">
                  跟进记录 {item.latestFollowupId} · {item.updatedByName} ·{" "}
                  {formatBusinessDateTimeLabel(item.updatedAt)}
                </p>
              </li>
            ))}
          </ol>
        </section>

        <footer className="border-t border-slate-300 pt-3 text-xs leading-5 text-slate-500">
          本核对单依据提交时不可变快照生成，仅供内部合同准备核对；不生成正式合同、不发给客户、不构成工程适配结论、不触发签约或支付。打印或保存为 PDF 仅用于内部留档。
        </footer>
      </div>
    </div>
  );
}
