import Link from "next/link";

import type {
  ProjectWorkbench,
  WorkbenchNextAction,
  WorkbenchStepState,
} from "@/modules/workbench/presentation";

import { StatusBadge } from "./status-badge";

const STEP_CLASSES: Record<WorkbenchStepState, string> = {
  COMPLETE: "border-emerald-200 bg-emerald-50 text-emerald-900",
  CURRENT: "border-cyan-300 bg-cyan-50 text-cyan-950",
  PENDING: "border-slate-200 bg-slate-50 text-slate-600",
  ATTENTION: "border-amber-300 bg-amber-50 text-amber-950",
  RESTRICTED: "border-slate-300 bg-slate-100 text-slate-700",
};

const SALES_STEP_CLASSES: Record<WorkbenchStepState, string> = {
  COMPLETE: "border-violet-200 bg-white text-slate-900",
  CURRENT: "border-violet-300 bg-violet-50 text-violet-950",
  PENDING: "border-slate-200 bg-slate-50 text-slate-600",
  ATTENTION: "border-violet-300 bg-violet-50 text-violet-950",
  RESTRICTED: "border-slate-200 bg-slate-50 text-slate-600",
};

const STEP_LABELS: Record<WorkbenchStepState, string> = {
  COMPLETE: "已完成",
  CURRENT: "当前",
  PENDING: "待开始",
  ATTENTION: "需处理",
  RESTRICTED: "权限受限",
};

export function ProjectWorkbenchSummary({
  workbench,
  actionHref,
  nextAction = workbench.nextAction,
  currentOwner,
  mobileTouchTarget = false,
  appearance = "default",
}: {
  workbench: ProjectWorkbench;
  actionHref: string | null;
  nextAction?: WorkbenchNextAction;
  currentOwner?: string;
  mobileTouchTarget?: boolean;
  appearance?: "default" | "sales";
}) {
  const salesAppearance = appearance === "sales";
  const showProgress = mobileTouchTarget || salesAppearance;
  const displayedAction = nextAction ?? workbench.nextAction;

  return (
    <section
      className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
      data-workbench-appearance={appearance}
      data-customer-next-action={displayedAction.id}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className={`text-sm font-medium ${salesAppearance ? "text-violet-800" : "text-cyan-800"}`}>项目进展</p>
          <h2 className="mt-1 text-xl font-semibold">当前处理路径</h2>
        </div>
        <StatusBadge
          label={`已记录 ${workbench.completedCount}/4 个阶段`}
          tone={salesAppearance ? "neutral" : "info"}
        />
      </div>

      {showProgress ? (
        <div
          className="mt-5 grid gap-1"
          style={{ gridTemplateColumns: `repeat(${workbench.steps.length}, minmax(0, 1fr))` }}
          aria-hidden="true"
        >
          {workbench.steps.map((step) => (
            <span key={step.id} className={`h-1.5 rounded-full ${step.state === "COMPLETE" ? (salesAppearance ? "bg-violet-700" : "bg-cyan-800") : step.state === "CURRENT" ? (salesAppearance ? "bg-violet-300" : "bg-cyan-300") : "bg-slate-200"}`} />
          ))}
        </div>
      ) : null}
      <ol className={`grid gap-3 sm:grid-cols-2 xl:grid-cols-4 ${showProgress ? "mt-3" : "mt-5"}`}>
        {workbench.steps.map((step, index) => (
          <li
            className={`rounded-xl border p-4 ${(salesAppearance ? SALES_STEP_CLASSES : STEP_CLASSES)[step.state]}`}
            key={step.id}
            data-workbench-step-state={step.state}
            data-customer-workbench-step={mobileTouchTarget ? "true" : undefined}
            aria-current={step.state === "CURRENT" ? "step" : undefined}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide opacity-70">
                步骤 {index + 1}
              </span>
              <span className="rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-medium">
                {showProgress && step.state === "COMPLETE" ? "✓ " : ""}
                {STEP_LABELS[step.state]}
              </span>
            </div>
            <p className="mt-3 font-semibold">{step.title}</p>
            <p className="mt-1 text-sm leading-6 opacity-80">{step.detail}</p>
          </li>
        ))}
      </ol>

      <div className={showProgress ? "mt-5" : "mt-5 grid gap-4 lg:grid-cols-[1.1fr_1fr]"}>
        <div className={`rounded-xl border p-4 ${salesAppearance ? "border-violet-200 bg-violet-50 text-violet-950" : "border-cyan-200 bg-cyan-50"}`}>
          <p className={`text-xs font-semibold uppercase tracking-wide ${salesAppearance ? "text-violet-800" : "text-cyan-800"}`}>
            下一步
          </p>
          <p
            className={`mt-2 font-semibold ${salesAppearance ? "text-violet-950" : "text-cyan-950"}`}
            data-customer-next-action-label
          >
            {displayedAction.label}
          </p>
          <p className={`mt-2 text-sm leading-6 ${salesAppearance ? "text-violet-900" : "text-cyan-900"}`}>
            {displayedAction.description}
          </p>
          {currentOwner && <p className="mt-2 text-sm text-cyan-900">当前负责方：{currentOwner}</p>}
          {actionHref && displayedAction.actionLabel ? (
            <Link
              className={`admin-button mt-4 inline-block ${salesAppearance ? "!bg-violet-800 hover:!bg-violet-900" : ""} ${
                mobileTouchTarget
                  ? "max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
                  : ""
              }`}
              href={actionHref}
            >
              {displayedAction.actionLabel}
            </Link>
          ) : null}
        </div>

        {mobileTouchTarget ? null : (
          <div className={`grid gap-3 sm:grid-cols-2 ${salesAppearance ? "mt-3" : ""}`}>
            <div className="rounded-xl bg-slate-50 p-4">
              <h3 className="font-semibold">已完成</h3>
              {workbench.completedItems.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500">暂无已记录事项。</p>
              ) : (
                <ul className="mt-2 space-y-1 text-sm text-slate-700">
                  {workbench.completedItems.map((item) => (
                    <li key={item}>✓ {item}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className={`rounded-xl p-4 ${salesAppearance ? "bg-slate-50" : "bg-amber-50"}`}>
              <h3 className="font-semibold">待处理</h3>
              {workbench.pendingItems.length === 0 ? (
                <p className={`mt-2 text-sm ${salesAppearance ? "text-slate-700" : "text-amber-900"}`}>
                  当前记录中没有待处理事项。
                </p>
              ) : (
                <ul className={`mt-2 space-y-1 text-sm ${salesAppearance ? "text-slate-700" : "text-amber-950"}`}>
                  {workbench.pendingItems.map((item) => (
                    <li key={item}>• {item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      <p className={`mt-4 rounded-lg border p-3 text-xs leading-6 ${salesAppearance ? "border-slate-200 bg-slate-50 text-slate-700" : "border-amber-200 bg-amber-50 text-amber-950"}`}>
        {workbench.professionalReviewNote}
      </p>
    </section>
  );
}
