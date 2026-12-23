"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import type {
  CustomerQuoteConfirmation,
  QuoteSelectedConfiguration,
} from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

const refreshRequiredCodes = new Set([
  "QUOTE_CONFIRMATION_CONTEXT_STALE",
  "QUOTE_CONFIRMATION_PUBLICATION_NOT_FOUND",
]);

function confirmationRequestId(): string {
  return crypto.randomUUID();
}

function configurationLabel(
  configuration: QuoteSelectedConfiguration | null,
): string {
  if (!configuration) {
    return "本版未指定设备配置";
  }
  const code = configuration.configurationCode
    ? `配置 ${configuration.configurationCode}`
    : "配置未登记";
  return `${configuration.brand} · ${configuration.modelCode} · ${code} · 规格版本 v${configuration.specificationVersion}`;
}

export function QuoteConfirmationForm({
  projectId,
  publicationId,
  version,
  selectedConfiguration,
  totalAmountMinor,
  currentConfirmation,
  expired,
}: {
  projectId: string;
  publicationId: string;
  version: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  totalAmountMinor: number;
  currentConfirmation: CustomerQuoteConfirmation | null;
  expired: boolean;
}) {
  const router = useRouter();
  const [optimisticConfirmation, setOptimisticConfirmation] =
    useState<CustomerQuoteConfirmation | null>(null);
  const confirmation =
    currentConfirmation ?? optimisticConfirmation;
  const [pending, setPending] = useState(false);
  const [expiredLocally, setExpiredLocally] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const disabled =
    pending || expired || expiredLocally || refreshRequired;

  useEffect(() => {
    setOptimisticConfirmation(null);
    setMessage(null);
    setExpiredLocally(false);
    setRefreshRequired(false);
  }, [publicationId]);

  async function submit() {
    if (disabled || confirmation) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/quote-confirmations`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": confirmationRequestId(),
          },
          body: JSON.stringify({
            projectId,
            publicationId,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            confirmationId?: string;
            publicationId?: string;
            versionId?: string;
            createdAt?: string;
            error?: { code?: string; message?: string };
          }
        | null;
      if (!response.ok) {
        if (body?.error?.code === "QUOTE_CONFIRMATION_EXPIRED") {
          setExpiredLocally(true);
          setMessage("当前报价已过期，不能确认此版报价。");
        } else if (
          body?.error?.code &&
          refreshRequiredCodes.has(body.error.code)
        ) {
          setRefreshRequired(true);
          setMessage(
            "当前报价版本已变化。请刷新报价，再确认最新版本。",
          );
        } else {
          setMessage(body?.error?.message ?? "报价确认失败，请重试。");
        }
        return;
      }

      const createdAt = new Date(body?.createdAt ?? "");
      if (
        !body?.confirmationId ||
        body.publicationId !== publicationId ||
        !body.versionId ||
        !Number.isFinite(createdAt.getTime())
      ) {
        setRefreshRequired(true);
        setMessage(
          "暂时无法确认是否已记录。请刷新报价，查看最新状态。",
        );
        return;
      }
      setOptimisticConfirmation({
        id: body.confirmationId,
        publicationId,
        versionId: body.versionId,
        createdAt,
      });
      router.refresh();
    } catch {
      setMessage("报价确认失败，请重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4"
      data-quote-confirmation={
        confirmation
          ? "CONFIRMED"
          : expired || expiredLocally
            ? "EXPIRED"
            : refreshRequired
              ? "REFRESH_REQUIRED"
              : "PENDING"
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-emerald-800">
            独立客户确认
          </p>
          <h3 className="mt-1 font-semibold text-emerald-950">
            确认此版报价，进入合同准备
          </h3>
        </div>
        {confirmation ? (
          <span className="rounded-full bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white">
            已确认
          </span>
        ) : null}
      </div>

      <dl
        className="mt-3 grid gap-2 rounded-lg border border-emerald-200 bg-white p-3 text-sm sm:grid-cols-3"
        data-quote-confirmation-basis
      >
        <div>
          <dt className="text-xs text-slate-500">确认的报价版本</dt>
          <dd className="font-semibold text-slate-950">报价版本 v{version}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-slate-500">本版配置</dt>
          <dd className="break-words font-medium text-slate-950">
            {configurationLabel(selectedConfiguration)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">本版总额</dt>
          <dd className="font-semibold text-slate-950">
            {formatMinorAsYuan(totalAmountMinor)}
          </dd>
        </div>
      </dl>

      {confirmation ? (
        <div className="mt-3" data-quote-confirmation-recorded>
          <p className="text-sm font-medium text-emerald-950">
            已记录：此版报价已确认
          </p>
          <p className="mt-1 text-xs leading-5 text-emerald-900">
            {`确认时间：${formatBusinessDateTimeLabel(
              confirmation.createdAt,
            )}。负责销售可在工作台基于本次确认创建内部合同准备草稿。`}
          </p>
        </div>
      ) : (
        <>
          <p className="mt-3 text-xs leading-5 text-emerald-900">
            确认仅表示客户接受此已发布报价版本并进入销售内部合同准备；
            不代表正式合同成立、下单、工程适配结论或付款。
          </p>
          <button
            className="admin-button mt-3"
            disabled={disabled}
            onClick={() => void submit()}
            type="button"
          >
            {expired || expiredLocally
              ? "报价已过期，不能确认"
              : pending
                ? "正在确认…"
                : "确认此版报价，进入合同准备"}
          </button>
          <FormFeedback
            kind="error"
            message={expired ? null : message}
          />
          {refreshRequired ? (
            <button
              className="admin-button-secondary mt-3"
              disabled={refreshing}
              onClick={() =>
                startRefresh(() => router.refresh())
              }
              type="button"
            >
              {refreshing ? "正在刷新报价…" : "刷新报价"}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
