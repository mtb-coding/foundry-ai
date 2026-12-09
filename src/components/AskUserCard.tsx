import React, { useState } from 'react';
import { Check, HelpCircle, Send, SkipForward } from 'lucide-react';
import type { AskUserAnswerMap, AskUserQuestionItem } from '../types/harness';

interface AskUserCardProps {
  stepId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  answers?: AskUserAnswerMap;
  isAwaiting: boolean;
  isStreaming: boolean;
  onSubmitAnswers?: (stepId: string, answers: AskUserAnswerMap | null) => void;
}

export const AskUserCard: React.FC<AskUserCardProps> = ({
  stepId,
  title,
  questions,
  answers,
  isAwaiting,
  isStreaming,
  onSubmitAnswers,
}) => {
  const [selectedMap, setSelectedMap] = useState<Record<string, string[]>>({});
  const [customMap, setCustomMap] = useState<Record<string, string>>({});

  const toggleOption = (q: AskUserQuestionItem, opt: string) => {
    setSelectedMap((prev) => {
      const current = prev[q.id] || [];
      if (q.multiSelect) {
        const exists = current.includes(opt);
        return {
          ...prev,
          [q.id]: exists ? current.filter((v) => v !== opt) : [...current, opt],
        };
      }
      return {
        ...prev,
        [q.id]: current.includes(opt) ? [] : [opt],
      };
    });
  };

  const buildAnswerPayload = (): AskUserAnswerMap => {
    const payload: AskUserAnswerMap = {};
    for (const q of questions) {
      const picks = selectedMap[q.id] || [];
      const custom = (customMap[q.id] || '').trim();
      const parts = [...picks, ...(custom ? [custom] : [])];
      payload[q.id] = parts.join(', ');
    }
    return payload;
  };

  const hasAnyAnswer = questions.some((q) => {
    const picks = selectedMap[q.id] || [];
    const custom = (customMap[q.id] || '').trim();
    return picks.length > 0 || custom.length > 0;
  });

  if (!isAwaiting || !isStreaming || !onSubmitAnswers) {
    return (
      <div
        data-testid="ask-user-completed"
        className="mt-2 rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#111114] px-3 py-2.5 space-y-1.5"
      >
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
          <HelpCircle className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span>{title || 'Clarification'}</span>
        </div>
        <div className="space-y-1">
          {questions.map((q) => {
            const resolved = answers?.[q.id]?.trim();
            return (
              <div key={q.id} className="text-[11.5px] leading-snug">
                <div className="text-zinc-500 dark:text-zinc-400">{q.question}</div>
                <div className="text-zinc-900 dark:text-zinc-100 font-medium mt-0.5">
                  {resolved || (isAwaiting ? 'Interrupted before answering' : 'Skipped')}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="ask-user-card"
      className="mt-2 rounded-xl border border-zinc-300 dark:border-white/[0.14] bg-white dark:bg-[#16161B] p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <HelpCircle className="w-4 h-4 text-blue-500 shrink-0" />
          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {title || 'Quick clarification needed'}
          </span>
        </div>
        <span className="text-[11px] text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0">
          Waiting for your input
        </span>
      </div>

      <div className="space-y-3">
        {questions.map((q, idx) => {
          const picked = selectedMap[q.id] || [];
          const customVal = customMap[q.id] || '';
          return (
            <div key={q.id} className="space-y-1.5">
              <label
                htmlFor={`ask-user-input-${stepId}-${q.id}`}
                className="block text-xs font-medium text-zinc-800 dark:text-zinc-200 leading-snug"
              >
                {questions.length > 1 ? `${idx + 1}. ` : ''}
                {q.question}
                {q.multiSelect && (
                  <span className="ml-1.5 text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
                    (choose one or more)
                  </span>
                )}
              </label>

              {q.options && q.options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {q.options.map((opt) => {
                    const isSelected = picked.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => toggleOption(q, opt)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors text-left ${
                          isSelected
                            ? 'border-blue-500 bg-blue-500/12 text-blue-700 dark:text-blue-300 font-medium'
                            : 'border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.03] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 shrink-0" />}
                        <span>{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                id={`ask-user-input-${stepId}-${q.id}`}
                type="text"
                value={customVal}
                onChange={(e) =>
                  setCustomMap((prev) => ({
                    ...prev,
                    [q.id]: e.target.value,
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && hasAnyAnswer) {
                    e.preventDefault();
                    onSubmitAnswers(stepId, buildAnswerPayload());
                  }
                }}
                placeholder={
                  q.options && q.options.length > 0
                    ? 'Or write a custom response...'
                    : 'Type your response...'
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#101014] text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1 border-t border-zinc-200/70 dark:border-white/[0.06]">
        <button
          type="button"
          data-testid="ask-user-skip-btn"
          onClick={() => onSubmitAnswers(stepId, null)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
        >
          <SkipForward className="w-3.5 h-3.5" />
          Skip
        </button>
        <button
          type="button"
          data-testid="ask-user-submit-btn"
          disabled={!hasAnyAnswer}
          onClick={() => onSubmitAnswers(stepId, buildAnswerPayload())}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 disabled:pointer-events-none text-white dark:text-zinc-950 text-xs font-medium transition-colors whitespace-nowrap"
        >
          <Send className="w-3.5 h-3.5" />
          Continue
        </button>
      </div>
    </div>
  );
};
