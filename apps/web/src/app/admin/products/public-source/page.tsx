import Link from "next/link";

import { PERMISSIONS } from "@/modules/access/permissions";
import { requireAdminPermission } from "@/modules/auth/page-session";

import { PublicSourceCandidateForm } from "./public-source-form";

export const dynamic = "force-dynamic";

export default async function PublicSourceCandidatePage() {
  await requireAdminPermission(PERMISSIONS.CATALOG_MANAGE);
  return (
    <div className="space-y-6">
      <Link className="text-sm text-cyan-800" href="/admin/products">
        ← 返回产品目录
      </Link>
      <header>
        <p className="text-sm font-medium text-cyan-800">管理后台</p>
        <h1 className="mt-1 text-3xl font-semibold">登记公开资料候选</h1>
        <p className="mt-2 text-slate-600">
          先以“待审核”建档，保留来源链接、来源日期、型号和可核实参数。未公开参数或价格留空，系统将显示为“待核实”；审核通过前不会进入候选目录。
        </p>
      </header>
      <PublicSourceCandidateForm />
    </div>
  );
}
