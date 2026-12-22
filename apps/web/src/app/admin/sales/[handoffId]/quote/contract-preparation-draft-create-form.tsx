"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

function requestId(): string {
  return crypto.randomUUID();
}

export function ContractPreparationDraftCreateForm({
  projectId,
  handoffId,
  confirmationId,
  publicationId,
  sourceVersion,
}: {
  projectId: string;
  handoffId: string;
  confirmationId: string;
  publicationId: string;
  sourceVersion: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");

  async function createDraft() {
    if (pending) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/contract-preparations`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": requestId(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            quoteConfirmationId: confirmationId,
            quotePublicationId: publicationId,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            error?: { message?: string };
            version?: number;
            replayed?: boolean;
          }
        | null;
      if (!response.ok) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "合同准备草稿暂未创建，原报价确认和发布记录保持不变。",
        );
        return;
      }
      setKind("success");
      setMessage(
        body?.replayed
          ? `该客户确认已关联合同准备草稿，未重复创建。`
          : `已基于客户确认的报价 v${body?.version ?? sourceVersion} 创建内部合同准备草稿。`,
      );
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "合同准备草稿创建请求失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4"
      data-contract-preparation-create
    >
      <h3 className="font-semibold text-cyan-950">
        创建内部合同准备草稿
      </h3>
      <p className="mt-1 text-xs leading-5 text-cyan-900">
        草稿将固定引用客户确认的报价版本 v{sourceVersion}、发布记录、
        配置、范围、费用明细与总额。重复点击不会生成第二份草稿；
        本流程不生成正式合同、不签约、不触发支付。
      </p>
      <button
        className="admin-button mt-3"
        disabled={pending}
        onClick={() => void createDraft()}
        type="button"
      >
        {pending ? "正在创建合同准备草稿…" : "创建合同准备草稿"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
