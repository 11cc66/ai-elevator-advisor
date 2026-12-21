import Link from "next/link";

import type { SalesWorkbenchTodoResult } from "@/modules/workbench/sales-workbench-todos";

import { StatusBadge } from "@/components/status-badge";

export function SalesWorkbenchTodosPanel({
  result,
}: {
  result: SalesWorkbenchTodoResult;
}) {
  const hasUnavailableData =
    result.quoteResponsesUnavailable ||
    result.appointmentUnavailableHandoffIds.length > 0;
  const summaryBadgeLabel =
    result.todos.length > 0
      ? `${result.todos.length} 项待处理`
      : hasUnavailableData
        ? "部分数据暂不可用"
        : "当前无待办";
  const summaryBadgeTone =
    result.todos.length > 0 || hasUnavailableData
      ? "warning"
      : "success";

  return (
    <section
      className="rounded-2xl border border-cyan-200 bg-cyan-50 p-6"
      data-sales-workbench-todos
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-cyan-900">个人队列</p>
          <h2 className="mt-1 text-xl font-semibold">我的待办</h2>
          <p className="mt-1 text-sm leading-6 text-cyan-900">
            仅显示当前由您负责且仍可推进的交接。
          </p>
        </div>
        <StatusBadge
          label={summaryBadgeLabel}
          tone={summaryBadgeTone}
        />
      </div>

      {hasUnavailableData ? (
        <div className="mt-4 space-y-2">
          {result.quoteResponsesUnavailable ? (
            <p
              className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
              data-sales-todo-data-unavailable="QUOTE_RESPONSE"
            >
              客户报价回应读取暂不可用；其他已确认待办仍可处理。
            </p>
          ) : null}
          {result.appointmentUnavailableHandoffIds.length > 0 ? (
            <p
              className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
              data-sales-todo-data-unavailable="APPOINTMENT_RESCHEDULE"
            >
              部分勘察预约读取暂不可用；其他已确认待办仍可处理。
            </p>
          ) : null}
        </div>
      ) : null}

      {result.todos.length === 0 ? (
        <p
          className="mt-4 rounded-xl border border-dashed border-cyan-300 bg-white p-4 text-sm text-cyan-950"
          data-sales-todos-empty={
            hasUnavailableData ? "PARTIAL" : "CONFIRMED"
          }
        >
          {hasUnavailableData
            ? "当前可读取的数据中没有需要您处理的待办；部分数据暂不可用。"
            : "当前没有需要您处理的待办。"}
        </p>
      ) : (
        <ol className="mt-4 grid gap-3 lg:grid-cols-3">
          {result.todos.map((todo, index) => (
            <li
              className="rounded-xl border border-cyan-200 bg-white p-4"
              data-sales-workbench-todo={todo.type}
              data-sales-workbench-todo-handoff={todo.handoffId}
              key={todo.id}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-cyan-800">
                  待办 {index + 1}
                </p>
                <StatusBadge
                  label={
                    {
                      APPOINTMENT_RESCHEDULE: "改期",
                      QUOTE_RESPONSE: "报价回应",
                      NEW_HANDOFF_FOLLOW_UP: "新交接",
                    }[todo.type]
                  }
                  tone={index === 0 ? "warning" : "info"}
                />
              </div>
              <h3 className="mt-3 font-semibold text-slate-950">
                {todo.title}
              </h3>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                {todo.description}
              </p>
              {todo.adjustmentNote ? (
                <p
                  className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-amber-50 p-2 text-sm leading-6 text-amber-950"
                  data-sales-todo-adjustment-note
                >
                  客户调整说明：{todo.adjustmentNote}
                </p>
              ) : null}
              <Link
                className="admin-button-secondary mt-3 inline-flex"
                href={todo.href}
              >
                {todo.actionLabel}
              </Link>
            </li>
          ))}
        </ol>
      )}

      <p className="mt-4 text-xs leading-5 text-cyan-900">
        待核对事项仅作为交接背景，不会单独生成待办。
      </p>
    </section>
  );
}
