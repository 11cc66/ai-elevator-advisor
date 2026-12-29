import Link from "next/link";
import { redirect } from "next/navigation";
import { loadActor } from "@/modules/access/actor";
import { requirePageSession } from "@/modules/auth/page-session";
import { stages, duties } from "@/modules/fulfillment/model";
import { fulfillmentAttachmentsEnabled } from "@/modules/fulfillment/attachment-mode";
import { describeFulfillment, presentFulfillmentEvent } from "@/modules/fulfillment/presentation";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";
import { readFulfillment } from "@/modules/fulfillment/service";
import { prisma } from "@/server/prisma";
import { AppError } from "@/server/http/errors";
import { FulfillmentForm, type Field } from "./fulfillment-form";

export const dynamic = "force-dynamic";

const note: Field = { name: "note", label: "记录或说明", kind: "textarea" };
const attachments: Field = { name: "files", label: "项目附件（PDF、JPEG、PNG）", kind: "files", optional: true };
const internalAttachments: Field = { ...attachments, label: "内部附件（PDF、JPEG、PNG）" };
const labels = { ENGINEER: "工程人员", REVIEWER: "验收审核员", MAINTAINER: "维保人员" };

export default async function FulfillmentPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const session = await requirePageSession(`/projects/${projectId}/fulfillment`);
  const actor = await loadActor(session.user.id);
  const view = await readFulfillment(actor, projectId).catch((error: unknown) => {
    if (error instanceof AppError && error.status === 403) redirect("/403");
    throw error;
  });
  const state = view.state;
  const base = { projectId, version: view.version };
  const internalFields = fulfillmentAttachmentsEnabled() ? [internalAttachments] : [];
  const downloadHref = (versionId: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/fulfillment/attachments?versionId=${encodeURIComponent(versionId)}`;
  const task = state?.tasks[String(state.stage)];
  const progress = state ? describeFulfillment(state, view.tickets) : null;
  const candidates = state && (view.manager || view.admin) ? await prisma.user.findMany({
    where: { emailVerified: true, customerProfile: { is: null }, accounts: { some: { providerId: "credential" } } },
    select: { id: true, name: true }, orderBy: { name: "asc" },
  }) : [];
  const people = (duty: keyof typeof labels): Field => ({
    name: "person", label: labels[duty], options: candidates
      .filter((user) => state?.qualifications.some((entry) => entry.userId === user.id && entry.duty === duty))
      .map((user) => ({ value: user.id, label: user.name })),
  });
  const active = state?.status === "施工中";
  const ownTask = task?.engineerId === actor.userId;
  const canWork = ownTask && ((active && !task?.completedOn) || state?.status === "退回整改");
  return (
    <main className="mx-auto w-full max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <Link className="text-sm text-cyan-800 underline" href={view.customer ? `/projects/${projectId}` : "/fulfillment"}>返回项目或工程工作台</Link>
      <header>
        <h1 className="text-2xl font-semibold">{view.name} · 工程履约与维保</h1>
        <p className="mt-2 text-sm text-slate-600">DEMO_MOCK。工序与资料登记仅用于流程演示。法定检验、设备安全合格和正式交付须以外部真实凭证为依据。</p>
      </header>
      {!state ? (
        <>
          <p>履约尚未启动。合同归档发布后，由负责人明确启动。</p>
          {view.archives.length > 0 && (
            <FulfillmentForm {...base} kind="start" label="确认启动履约"
              fields={[{ name: "archiveId", label: "已发布合同", options: view.archives.map((archive) => ({
                value: archive.id, label: `v${archive.archiveVersion} · ${archive.displayName}`,
              })) }]} />
          )}
        </>
      ) : (
        <>
          <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-lg font-semibold">{progress?.stage}</h2>
            <p>工序已完成 {Object.values(state.tasks).filter((entry) => entry.completedOn).length} / {stages.length - 1} 项</p>
            <p>当前负责角色：{progress?.owner}</p>
            <p data-fulfillment-next>下一步：{progress?.next}</p>
            <p className="break-words">确认的配置：{state.basis.configuration}</p>
            {state.plan ? <p>计划 {state.plan.start} 至 {state.plan.end}</p> : null}
            {state.equipment ? <p>设备 {state.equipment.serial} · 登记交付 {state.equipment.deliveredOn}</p> : null}
            <ol aria-label="施工工序清单" className="grid gap-2 pt-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {stages.slice(1).map((name, index) => {
                const stage = index + 1;
                const completion = state.tasks[String(stage)]?.completedOn;
                return <li key={name} className="rounded-lg bg-slate-50 p-2">
                  <strong>{name}</strong><span className="block text-slate-700">
                    {completion ? `已完成 · ${completion}` : stage === state.stage ? "当前待完成" : "待完成"}
                  </span>
                </li>;
              })}
            </ol>
          </section>

          {(view.customer || view.manager) && (
            <section className="space-y-2">
              <h2 className="text-lg font-semibold">公开工程时间线</h2>
              {view.publicEvents.length ? (
                <ol className="space-y-2">
                  {view.publicEvents.map((entry) => <li className="break-words rounded-lg border bg-white p-3" key={entry.sequence}>
                    <time className="block text-xs text-slate-600">{entry.createdAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</time>
                    {entry.publicText}
                  </li>)}
                </ol>
              ) : <p>暂无已发布工程记录。</p>}
              {view.customer && view.attachments.length > 0 && (
                <ul className="space-y-2">
                  {view.attachments.map((file, index) => <li key={file.versionId}>
                    <a className="inline-flex min-h-11 items-center text-cyan-800 underline" href={downloadHref(file.versionId)}>
                      下载已发布附件 {index + 1}
                    </a>
                  </li>)}
                </ul>
              )}
            </section>
          )}

          {view.manager && !view.customer ? (
            <section className="grid gap-3 sm:grid-cols-2">
              <h2 className="text-lg font-semibold sm:col-span-2">履约管理</h2>
              {view.admin && (
                <FulfillmentForm {...base} kind="qualify" label="登记项目资格" fields={[
                  { name: "person", label: "工作人员", options: candidates.map((user) => ({ value: user.id, label: user.name })) },
                  { name: "duty", label: "资格", options: duties.map((duty) => ({ value: duty, label: labels[duty] })) },
                ]} />
              )}
              {active && state.stage === 0 && <FulfillmentForm {...base} kind="plan" label="保存施工计划" fields={[
                { name: "description", label: "施工计划", kind: "textarea" },
                { name: "start", label: "计划开工", kind: "date" }, { name: "end", label: "计划完工", kind: "date" },
              ]} />}
              {active && state.stage > 0 && !task?.completedOn && <FulfillmentForm {...base} kind="assign" label="分配当前工序" fields={[people("ENGINEER")]} />}
              {active && state.stage < stages.length - 1 && (state.stage === 0 ? state.plan : task?.completedOn) && <FulfillmentForm {...base} kind="advance" label={`进入${stages[state.stage + 1]}`} />}
              {(active || state.status === "退回整改") && <FulfillmentForm {...base} kind="reviewer" label="指定独立审核员" fields={[people("REVIEWER")]} />}
              {active && <FulfillmentForm {...base} kind="pause" label="暂停施工" fields={[note]} />}
              {state.status === "暂停" && <FulfillmentForm {...base} kind="resume" label="恢复施工" fields={[note]} />}
              {(active || state.status === "暂停") && state.plan && <FulfillmentForm {...base} kind="delay" label="登记延期" fields={[{ name: "end", label: "新完工日期", kind: "date" }, note]} />}
              {state.status === "待交付" && <FulfillmentForm {...base} kind="deliver" label="登记交付并建立设备档案"
                fields={[people("MAINTAINER"), { name: "serial", label: "设备识别号" }, { name: "date", label: "交付日", kind: "date" }, { ...note, label: "合成外部交付凭证编号及登记说明" }, ...internalFields]} />}
            </section>
          ) : null}

          {canWork && <FulfillmentForm {...base} kind="work" label="保存现场记录" fields={[note,
            { name: "completedOn", label: "实际完成日（未完成可留空）", kind: "date", optional: true }, ...internalFields]} />}
          {ownTask && task.completedOn && state.stage === stages.length - 1 && (active || state.status === "退回整改") &&
            <FulfillmentForm {...base} kind="submit" label="提交验收资料" fields={[note, ...internalFields]} />}
          {state.status === "待验收" && state.reviewerId === actor.userId && (
            <section className="grid gap-3 sm:grid-cols-2">
              <h2 className="text-lg font-semibold sm:col-span-2">验收报告 v{state.reportVersion}</h2>
              <FulfillmentForm {...base} kind="review" label="登记内部验收通过" fields={[note, ...internalFields]} fixed={{ approve: true }} />
              <FulfillmentForm {...base} kind="review" label="退回整改" fields={[note, ...internalFields]} fixed={{ approve: false }} />
            </section>
          )}

          {state.status === "已交付" && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">售后维修与维保</h2>
              {view.customer && <FulfillmentForm {...base} kind="request" label="提交服务请求" fields={[
                { name: "type", label: "请求类型", options: ["维修", "维保"].map((type) => ({ value: type, label: type })) },
                { ...note, label: "问题描述" }, attachments,
              ]} />}
              {view.tickets.map((ticket) => {
                const fixed = { ticketId: ticket.id };
                const assigned = ticket.assigneeId === actor.userId;
                return (
                  <article className="space-y-2 rounded-xl border bg-white p-4" key={ticket.id}>
                    <h3 className="font-semibold">{ticket.type} · {ticket.status}</h3>
                    <p className="break-words">{ticket.description}</p>
                    {ticket.arrivedOn && <p>到场 {ticket.arrivedOn}</p>}
                    {ticket.nextDate && <p>计划维保 {ticket.nextDate}</p>}
                    {ticket.result && <p className="break-words">处理结果：{ticket.result}</p>}
                    {view.manager && ticket.status === "待受理" && <FulfillmentForm {...base} kind="dispatch" label="分配维保人员" fields={[people("MAINTAINER")]} fixed={fixed} />}
                    {assigned && ticket.status === "已派单" && <FulfillmentForm {...base} kind="accept" label="受理工单" fixed={fixed} />}
                    {assigned && ticket.status === "处理中" && !ticket.arrivedOn && <FulfillmentForm {...base} kind="arrive" label="登记到场" fields={[{ name: "date", label: "到场日期", kind: "date" }, note]} fixed={fixed} />}
                    {assigned && ticket.status === "处理中" && ticket.arrivedOn && <FulfillmentForm {...base} kind="resolve" label="提交处理结果" fields={[{ ...note, label: "处理结果（客户可见）" }, { name: "nextDate", label: "下次维保日期", kind: "date" }, ...internalFields]} fixed={fixed} />}
                    {view.customer && ticket.status === "待客户确认" && <FulfillmentForm {...base} kind="close" label="确认结果并关闭" fixed={fixed} />}
                  </article>
                );
              })}
            </section>
          )}

          {view.internalEvents.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-lg font-semibold">内部记录与审核历史</h2>
              {view.internalEvents.map((entry) => {
                const record = presentFulfillmentEvent(entry.action, entry.detail);
                return (
                <details className="rounded-xl border bg-white p-3" data-fulfillment-event={entry.action} key={entry.sequence}>
                  <summary className="cursor-pointer">
                    {record.title} · <time className="text-sm text-slate-600">{formatBusinessDateTimeLabel(entry.createdAt)}</time>
                  </summary>
                  {[...record.notes, ...record.dates].map((item, index) => (
                    <p key={index} className="my-2 whitespace-pre-wrap break-words text-sm">{item}</p>
                  ))}
                  {view.attachments.filter((file) => file.eventSequence === entry.sequence).map((file) => (
                    <div className="my-2 space-y-2" key={file.versionId}>
                      <a className="inline-flex min-h-11 items-center break-all text-cyan-800 underline" href={downloadHref(file.versionId)}>
                        下载内部附件 {file.label}
                      </a>
                      {view.manager && (file.published ? <FulfillmentForm {...base} kind="withdrawAttachment"
                        label="撤回附件公开" fixed={{ attachmentVersionId: file.versionId }} /> :
                        <FulfillmentForm {...base} kind="publish" label="发布指定附件版本"
                          fixed={{ sequence: entry.sequence, attachmentVersionId: file.versionId }}
                          fields={[{ name: "text", label: "客户可见说明", kind: "textarea" }]} />)}
                    </div>
                  ))}
                  {view.manager && ["work", "review", "deliver", "delay", "pause", "resume"].includes(entry.action) &&
                    <FulfillmentForm {...base} kind="publish" label="发布客户可见说明"
                      fixed={{ sequence: entry.sequence }} fields={[{ name: "text", label: "公开说明（请核对内部内容）", kind: "textarea" }]} />}
                </details>
              ); })}
            </section>
          )}
        </>
      )}
      {view.customer && <Link className="text-sm text-cyan-800 underline" href={`/projects/${projectId}/files`}>打开项目资料入口</Link>}
    </main>
  );
}
