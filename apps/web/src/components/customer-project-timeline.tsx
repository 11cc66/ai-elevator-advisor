import Link from "next/link";

import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";
import type { ProjectTimelineView } from "@/modules/workbench/customer-project-timeline";

export function CustomerProjectTimeline({
  timeline,
}: {
  timeline: ProjectTimelineView;
}) {
  return (
    <section
      aria-label="项目进展"
      className="mt-6 rounded-2xl border border-slate-200 bg-white p-6"
      data-project-timeline
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold">项目进展</h2>
          <p className="mt-1 text-sm text-slate-500">
            按业务事件发生时间倒序展示，时间均为北京时间。
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">
          只读
        </span>
      </div>

      {timeline.unavailableSources.length > 0 ? (
        <div
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950"
          data-project-timeline-unavailable
        >
          <p className="font-medium">部分进展暂不可用</p>
          <p className="mt-1 text-xs">
            暂无法确认：{timeline.unavailableSources.join("、")}。
          </p>
        </div>
      ) : null}

      {timeline.emptyState ? (
        <p
          className="mt-4 rounded-xl border border-dashed border-slate-300 p-5 text-sm text-slate-500"
          data-project-timeline-empty={timeline.emptyState}
        >
          {timeline.emptyState === "NO_EVENTS"
            ? "暂无进展记录。新的报价、预约、到场或资料收件进展会显示在这里。"
            : "当前没有可确认的进展记录；上方数据源恢复后会自动补充。"}
        </p>
      ) : (
        <ol className="mt-5 space-y-4" data-project-timeline-events>
          {timeline.events.map((event) => (
            <li
              className="relative rounded-xl border border-slate-200 bg-slate-50 p-4 pl-11"
              data-event-at={event.eventAt.toISOString()}
              data-event-kind={event.kind}
              data-project-timeline-event
              key={event.id}
            >
              <span
                aria-hidden="true"
                className="absolute left-4 top-5 h-3 w-3 rounded-full border-2 border-white bg-cyan-600 shadow"
              />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-900">
                    {event.title}
                  </p>
                  <time
                    className="mt-1 block text-xs text-slate-500"
                    dateTime={event.eventAt.toISOString()}
                  >
                    {formatBusinessDateTimeLabel(event.eventAt)}
                  </time>
                </div>
                <Link
                  className="text-xs font-medium text-cyan-800 underline underline-offset-4"
                  href={event.href}
                >
                  查看原记录
                </Link>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {event.description}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
