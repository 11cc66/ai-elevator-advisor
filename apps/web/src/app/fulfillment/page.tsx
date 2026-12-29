import Link from "next/link";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { stateSchema, stages } from "@/modules/fulfillment/model";
import { prisma } from "@/server/prisma";

export const dynamic = "force-dynamic";

export default async function FulfillmentWorkbench() {
  const session = await requirePageSession("/fulfillment");
  const actor = await loadActor(session.user.id);
  const rows = await prisma.projectFulfillment.findMany({
    select: { projectId: true, state: true },
    orderBy: { createdAt: "desc" },
  });
  const work = rows.flatMap((row) => {
    const state = stateSchema.parse(row.state);
    const currentTask = state.tasks[String(state.stage)];
    const labels = [
      currentTask?.engineerId === actor.userId && !currentTask.completedOn ? stages[state.stage] : null,
      state.reviewerId === actor.userId && state.status === "待验收" ? "验收审核" : null,
      ...state.tickets.filter((ticket) => ticket.assigneeId === actor.userId && ticket.status !== "已关闭")
        .map((ticket) => ticket.type + " · " + ticket.status),
    ].filter(Boolean);
    return labels.length || canAccessProject(actor, row.projectId, PERMISSIONS.PROJECT_MANAGE)
      ? [{ projectId: row.projectId, labels }] : [];
  });
  const projects = await prisma.project.findMany({
    where: { id: { in: work.map((item) => item.projectId) } }, select: { id: true, name: true },
  });
  return (
    <main className="mx-auto max-w-4xl space-y-4 px-4 py-8">
      <h1 className="text-2xl font-semibold">工程与维保工作台</h1>
      {work.length ? <ul className="space-y-3">
        {work.map((item) => <li className="rounded-xl border bg-white p-4" key={item.projectId}>
          <Link className="font-medium text-cyan-800 underline" href={`/projects/${item.projectId}/fulfillment`}>
            {projects.find((project) => project.id === item.projectId)?.name}
          </Link>
          <p className="mt-1 text-sm">{item.labels.join("、") || "履约管理"}</p>
        </li>)}
      </ul> : <p>暂无分配给你的工程或维保任务。</p>}
    </main>
  );
}
