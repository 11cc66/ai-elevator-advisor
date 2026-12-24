import Link from "next/link";

import { requirePageSession } from "@/modules/auth/page-session";

import { ProjectCreateForm } from "./project-create-form";

export const dynamic = "force-dynamic";

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ guided?: string }>;
}) {
  const guided = (await searchParams).guided === "1";
  await requirePageSession(guided ? "/projects/new?guided=1" : "/projects/new");
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-6 py-10">
      <Link className="text-sm text-cyan-800" href="/projects">← 返回项目列表</Link>
      <header className="mt-4">
        <p className="text-sm font-medium text-cyan-800">{guided ? "第 1 步 · 建立项目" : "DEMO 项目"}</p>
        <h1 className="mt-2 text-3xl font-semibold">{guided ? "你想给哪栋楼加装电梯？" : "新建安装需求"}</h1>
        <p className="mt-2 text-slate-600">
          {guided ? "填楼栋名称和所在地址，接下来顾问会逐项问你楼栋情况。演示请使用合成信息。" : "创建后进入顾问对话。所有记录标记为 DEMO_MOCK。"}
        </p>
      </header>
      <div className="mt-7"><ProjectCreateForm guided={guided} /></div>
    </main>
  );
}
