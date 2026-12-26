"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import { demoSurveyTeam } from "@/modules/mvp/demo-survey-team";

export function DemoSalesAdvisorCard({
  projectId,
  canRequest,
  nextAction,
}: {
  projectId: string;
  canRequest: boolean;
  nextAction: { href: string; label: string } | null;
}) {
  const router = useRouter();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requestContact() {
    if (!canRequest || inFlight.current || submitted) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sales-handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: demoSurveyTeam.contactRequestSummary,
          reviewShareMode: "NOT_SHARED",
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "暂时无法提交联系申请，请稍后再试。");
      }
      setSubmitted(true);
      router.refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "暂时无法提交联系申请，请稍后再试。");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <aside className="min-w-0 rounded-2xl border border-cyan-100 bg-cyan-50/75 p-4 sm:p-5" aria-label="加装顾问" data-demo-sales-advisor>
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-cyan-900 font-semibold text-white">林</span>
        <div className="min-w-0">
          <h2 className="font-semibold text-slate-950">{demoSurveyTeam.advisor} · 加装顾问</h2>
          <p className="text-sm text-slate-600">演示销售</p>
        </div>
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-700">
        顾问先与你确认加装意向和基本情况，再协调专业人员勘察。井道、底坑、顶层空间和结构条件仍须专业核查。
      </p>
      {nextAction ? (
        <a className="admin-button-secondary mt-3 inline-flex min-h-11 items-center" href={nextAction.href}>
          {nextAction.label}
        </a>
      ) : canRequest && !submitted ? (
        <button className="admin-button mt-3 min-h-11" type="button" onClick={() => void requestContact()} disabled={pending}>
          {pending ? "正在提交…" : "申请顾问联系"}
        </button>
      ) : null}
      {submitted && !nextAction ? (
        <p className="mt-3 text-sm font-medium text-cyan-950" role="status">已提交联系申请，等待销售跟进。</p>
      ) : null}
      <FormFeedback kind="error" message={error} />
    </aside>
  );
}
