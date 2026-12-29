import Link from "next/link";

import { StatusBadge } from "@/components/status-badge";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import {
  loadSalesQuoteConfirmationState,
} from "@/modules/mvp/quote-draft-service";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";
import { loadSignedContractArchives } from "@/modules/mvp/signed-contract-archive-service";
import { redirect } from "next/navigation";

import { SignedContractArchiveForm } from "./signed-contract-archive-form";

export const dynamic = "force-dynamic";

export default async function SignedContractArchivePage({
  params,
  searchParams,
}: {
  params: Promise<{ handoffId: string }>;
  searchParams: Promise<{ projectId?: string; quoteConfirmationId?: string }>;
}) {
  const { handoffId } = await params;
  const { projectId = "" } = await searchParams;
  const session = await requirePageSession(
    `/admin/sales/${handoffId}/signed-contract`,
  );
  const actor = await loadActor(session.user.id);
  if (!projectId) {
    redirect("/admin/sales");
  }
  if (!canAccessProject(actor, projectId, PERMISSIONS.SALES_MANAGE)) {
    redirect("/admin/forbidden");
  }
  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <section className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-950">
        <h1 className="text-xl font-semibold">已签合同归档暂不可用</h1>
        <p className="mt-2 text-sm">
          归档命令尚未配置，系统不会回退到直接数据库写入。
        </p>
      </section>
    );
  }
  const identity = {
    actorUserId: session.user.id,
    authSessionId: session.session.id,
    requestId: newSalesCommandRequestId(),
  };
  const confirmationState = await loadSalesQuoteConfirmationState({
    identity,
    config,
  });
  const confirmations =
    confirmationState.state === "AVAILABLE"
      ? confirmationState.confirmations.filter(
          (item) =>
            item.projectId === projectId && item.handoffId === handoffId,
        )
      : [];
  const currentConfirmation =
    confirmations.find((item) => item.contextState === "CURRENT") ?? null;
  const archives = await loadSignedContractArchives({ projectId, handoffId });

  return (
    <div className="space-y-5" data-signed-contract-page>
      <p>
        <Link
          className="text-sm text-violet-800 underline"
          href={`/admin/sales/${encodeURIComponent(handoffId)}/quote?projectId=${encodeURIComponent(projectId)}#contract-preparation`}
        >
          ← 返回报价与合同准备
        </Link>
      </p>
      <header>
        <h1 className="text-2xl font-semibold">归档已签合同</h1>
        <Link className="mt-2 inline-flex text-sm text-cyan-800 underline" href={`/projects/${projectId}/fulfillment`}>
          打开工程履约
        </Link>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
          仅当前负责销售可以归档与发布。归档精确绑定项目、客户已确认的报价版本与文件版本；
          发布后客户才可在自己的项目页查看。
        </p>
      </header>
      {currentConfirmation ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              客户已确认报价版本 v{currentConfirmation.version}
            </p>
            <StatusBadge label="当前确认" tone="success" />
          </div>
          <p className="mt-1 text-slate-600">
            总额 {formatMinorAsYuan(currentConfirmation.totalAmountMinor)} · 确认时间{" "}
            {currentConfirmation.createdAt.toLocaleString("zh-CN")}
          </p>
          <SignedContractArchiveForm
            handoffId={handoffId}
            projectId={projectId}
            quoteConfirmationId={currentConfirmation.confirmationId}
          />
        </section>
      ) : (
        <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">
          当前没有「当前确认」的客户报价确认记录，暂不能归档已签合同。
        </p>
      )}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold">归档版本历史</h2>
        {archives.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">尚未归档已签合同。</p>
        ) : (
          <ul className="mt-3 grid gap-3" data-signed-contract-history>
            {archives.map((archive) => (
              <li
                className="rounded-xl border border-slate-200 p-4 text-sm"
                data-signed-contract-archive={archive.id}
                data-signed-contract-status={archive.status}
                key={archive.id}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    v{archive.archiveVersion} · {archive.displayName}
                  </p>
                  <StatusBadge
                    label={
                      archive.status === "PUBLISHED"
                        ? "已发布给客户"
                        : archive.status === "SUPERSEDED"
                          ? "已被新版本替代"
                          : "待发布"
                    }
                    tone={
                      archive.status === "PUBLISHED"
                        ? "success"
                        : archive.status === "SUPERSEDED"
                          ? "neutral"
                          : "warning"
                    }
                  />
                </div>
                <p className="mt-1 text-slate-600">
                  上传人 {archive.uploadedByName} · 上传时间{" "}
                  {archive.uploadedAt.toLocaleString("zh-CN")}
                  {archive.publishedAt
                    ? ` · 发布人 ${archive.publishedByName ?? "销售"} · 发布时间 ${archive.publishedAt.toLocaleString("zh-CN")}`
                    : ""}
                </p>
                {archive.note ? (
                  <p className="mt-1 text-slate-600">备注：{archive.note}</p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Link
                    className="text-violet-800 underline"
                    href={`/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(archive.fileId)}/versions/${encodeURIComponent(archive.fileVersionId)}/content`}
                  >
                    查看已上传文件（销售账号如无文件权限由销售端确认）
                  </Link>
                  {archive.status === "DRAFT" ? (
                    <SignedContractArchiveForm
                      archiveId={archive.id}
                      handoffId={handoffId}
                      projectId={projectId}
                      publishOnly
                      quoteConfirmationId={archive.quoteConfirmationId}
                    />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
