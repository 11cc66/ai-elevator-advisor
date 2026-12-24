"use client";

import { useState } from "react";

import type { getGuidedQuestions } from "@/modules/advisor/guided-questions";

export function GuidedQuestionCard({
  question,
  pending,
  onAnswer,
  onDefer,
  onCustom,
}: {
  question: ReturnType<typeof getGuidedQuestions>[number];
  pending: boolean;
  onAnswer: (id: string, label: string) => void;
  onDefer: () => void;
  onCustom: () => void;
}) {
  const [selectedId, setSelectedId] = useState("");
  const selected = question.choices.find((choice) => choice.id === selectedId);

  return (
    <fieldset
      disabled={pending}
      className="onboarding-step-fade mt-4 min-w-0 rounded-2xl border border-cyan-200 bg-cyan-50 p-4"
      data-guided-question={question.id}
    >
      <legend className="px-2 font-semibold text-slate-950">{question.title}</legend>
      {question.id === "installationPosition" ? (
        <p className="mb-3 text-sm text-slate-700">
          这里只记录你的意向，位置仍需现场勘察后确认。
        </p>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        {question.choices.map((choice) => (
          <label
            key={choice.id}
            className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm text-slate-900 ${selectedId === choice.id ? "border-cyan-700 bg-white" : "border-cyan-100 bg-white/70"}`}
          >
            <input
              type="radio"
              name={`guided-${question.id}`}
              value={choice.id}
              checked={selectedId === choice.id}
              onChange={() => setSelectedId(choice.id)}
            />
            {choice.label}
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <button
          className="admin-button"
          type="button"
          disabled={!selected || pending}
          onClick={() => { if (selected) onAnswer(selected.id, selected.label); }}
        >
          提交选择
        </button>
        <button className="min-h-11 text-sm text-cyan-900 underline" type="button" onClick={onCustom}>
          自己填写
        </button>
        <button className="min-h-11 text-sm text-cyan-900 underline" type="button" onClick={onDefer}>
          {question.optional ? "暂不确定，先跳过" : "不确定，稍后补充"}
        </button>
      </div>
    </fieldset>
  );
}
