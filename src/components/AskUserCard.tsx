import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CornerDownLeft, PenLine, X } from 'lucide-react';
import type { AskUserAnswerMap, AskUserQuestionItem } from '../types/harness';

export interface AskUserCardProps {
  stepId: string;
  title?: string;
  questions: AskUserQuestionItem[];
  onSubmitAnswers: (stepId: string, answers: AskUserAnswerMap | null) => void;
}

export const AskUserCard: React.FC<AskUserCardProps> = ({
  stepId,
  title,
  questions,
  onSubmitAnswers,
}) => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedMap, setSelectedMap] = useState<Record<string, string[]>>({});
  const [customMap, setCustomMap] = useState<Record<string, string>>({});
  const [customExpandedMap, setCustomExpandedMap] = useState<Record<string, boolean>>({});
  const textInputRef = useRef<HTMLInputElement | null>(null);

  // Reset stepper state cleanly when a new clarification step appears
  useEffect(() => {
    setActiveIndex(0);
    setSelectedMap({});
    setCustomMap({});
    setCustomExpandedMap({});
  }, [stepId]);

  const total = questions.length;
  const safeIndex = Math.min(activeIndex, Math.max(0, total - 1));
  const currentQuestion = questions[safeIndex];
  const isLast = safeIndex >= total - 1;

  const hasOptions = Boolean(currentQuestion?.options && currentQuestion.options.length > 0);
  const allowFreeText = currentQuestion?.allowFreeText !== false;
  const showCustomInput =
    !hasOptions ||
    Boolean(customExpandedMap[currentQuestion?.id || '']) ||
    Boolean((customMap[currentQuestion?.id || ''] || '').trim());

  // Auto-focus text input for free-text questions or when custom input is opened
  useEffect(() => {
    if (!currentQuestion) return;
    if (!hasOptions || customExpandedMap[currentQuestion.id]) {
      const id = window.requestAnimationFrame(() => {
        textInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(id);
    }
  }, [currentQuestion, hasOptions, customExpandedMap, safeIndex]);

  const isQuestionAnswered = useCallback(
    (q: AskUserQuestionItem) => {
      const picks = selectedMap[q.id] || [];
      const custom = (customMap[q.id] || '').trim();
      return picks.length > 0 || custom.length > 0;
    },
    [selectedMap, customMap]
  );

  const buildAnswerPayload = useCallback(
    (overrides?: { selected?: Record<string, string[]>; custom?: Record<string, string> }): AskUserAnswerMap => {
      const sel = overrides?.selected ?? selectedMap;
      const cust = overrides?.custom ?? customMap;
      const payload: AskUserAnswerMap = {};
      for (const q of questions) {
        const picks = sel[q.id] || [];
        const customText = (cust[q.id] || '').trim();
        const parts = [...picks, ...(customText ? [customText] : [])];
        payload[q.id] = parts.join(', ');
      }
      return payload;
    },
    [questions, selectedMap, customMap]
  );

  const hasAnyAnswerOverall = useMemo(
    () => questions.some((q) => isQuestionAnswered(q)),
    [questions, isQuestionAnswered]
  );

  const currentAnswered = currentQuestion ? isQuestionAnswered(currentQuestion) : false;

  const toggleOption = useCallback((q: AskUserQuestionItem, opt: string) => {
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
  }, []);

  const handleAdvanceOrSubmit = useCallback(() => {
    if (!isLast) {
      setActiveIndex((i) => Math.min(total - 1, i + 1));
      return;
    }
    if (!hasAnyAnswerOverall) return;
    onSubmitAnswers(stepId, buildAnswerPayload());
  }, [isLast, total, hasAnyAnswerOverall, onSubmitAnswers, stepId, buildAnswerPayload]);

  const handleSkipStep = useCallback(() => {
    if (!isLast) {
      // Clear current answer if any and move to next question
      if (currentQuestion) {
        setSelectedMap((prev) => {
          const next = { ...prev };
          delete next[currentQuestion.id];
          return next;
        });
        setCustomMap((prev) => {
          const next = { ...prev };
          delete next[currentQuestion.id];
          return next;
        });
      }
      setActiveIndex((i) => Math.min(total - 1, i + 1));
      return;
    }
    // On final step: if earlier questions have answers, submit those; otherwise skip all
    const nextSelected = { ...selectedMap };
    const nextCustom = { ...customMap };
    if (currentQuestion) {
      delete nextSelected[currentQuestion.id];
      delete nextCustom[currentQuestion.id];
    }
    const anyOtherAnswer = questions.some((q) => {
      if (q.id === currentQuestion?.id) return false;
      const picks = nextSelected[q.id] || [];
      const customText = (nextCustom[q.id] || '').trim();
      return picks.length > 0 || customText.length > 0;
    });
    if (anyOtherAnswer) {
      onSubmitAnswers(stepId, buildAnswerPayload({ selected: nextSelected, custom: nextCustom }));
    } else {
      onSubmitAnswers(stepId, null);
    }
  }, [isLast, total, currentQuestion, selectedMap, customMap, questions, onSubmitAnswers, stepId, buildAnswerPayload]);

  // Keyboard shortcuts: 1-9 select option when not typing, Enter advances/submits, Esc dismisses
  useEffect(() => {
    if (!currentQuestion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingTarget =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        e.preventDefault();
        onSubmitAnswers(stepId, null);
        return;
      }

      if (isTypingTarget) return;

      if (hasOptions && currentQuestion.options && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < currentQuestion.options.length) {
          e.preventDefault();
          toggleOption(currentQuestion, currentQuestion.options[idx]);
        }
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        if (!isLast || hasAnyAnswerOverall) {
          e.preventDefault();
          handleAdvanceOrSubmit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentQuestion,
    hasOptions,
    isLast,
    hasAnyAnswerOverall,
    toggleOption,
    handleAdvanceOrSubmit,
    onSubmitAnswers,
    stepId,
  ]);

  if (!currentQuestion) return null;

  const picked = selectedMap[currentQuestion.id] || [];
  const customVal = customMap[currentQuestion.id] || '';
  const answeredCount = questions.filter((q) => isQuestionAnswered(q)).length;

  return (
    <div
      data-testid="ask-user-card"
      role="dialog"
      aria-label={title || 'Clarifying question'}
      className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.11] bg-white/95 dark:bg-[#17171C]/95 backdrop-blur-md shadow-[0_12px_36px_-12px_rgba(0,0,0,0.12)] dark:shadow-[0_18px_48px_-14px_rgba(0,0,0,0.6)] overflow-hidden"
    >
      {/* Top context & hairline progress bar */}
      <div className="px-4 pt-3 pb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse shrink-0"
          />
          <span className="text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
            {title || 'Clarification'}
          </span>
          {total > 1 && (
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500 shrink-0">
              {safeIndex + 1} / {total}
            </span>
          )}
        </div>

        <button
          type="button"
          data-testid="ask-user-dismiss-btn"
          onClick={() => onSubmitAnswers(stepId, null)}
          title="Skip all questions (Esc)"
          aria-label="Skip all questions"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
        >
          <span>Dismiss</span>
          <X className="w-3 h-3" />
        </button>
      </div>

      {/* Clickable segmented hairline progress rail for multi-question prompts */}
      {total > 1 && (
        <div className="px-4 pb-1 flex items-center gap-1.5" role="tablist" aria-label="Questions">
          {questions.map((q, idx) => {
            const isCurrent = idx === safeIndex;
            const isDone = isQuestionAnswered(q);
            return (
              <button
                key={q.id}
                type="button"
                role="tab"
                aria-selected={isCurrent}
                aria-label={`Question ${idx + 1} of ${total}`}
                onClick={() => setActiveIndex(idx)}
                className="group flex-1 py-1.5 cursor-pointer focus-visible:outline-none"
              >
                <span
                  className={`block h-[2.5px] w-full rounded-full transition-colors ${
                    isCurrent
                      ? 'bg-zinc-900 dark:bg-zinc-100'
                      : isDone
                      ? 'bg-sky-500/75 group-hover:bg-sky-500'
                      : 'bg-zinc-200 dark:bg-white/[0.09] group-hover:bg-zinc-300 dark:group-hover:bg-white/[0.18]'
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Focused single-question stage */}
      <div className="px-4 pt-2 pb-3.5 space-y-3">
        <div className="space-y-0.5">
          <h3 className="text-[14.5px] font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
            {currentQuestion.question}
          </h3>
          {currentQuestion.multiSelect && (
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400">
              Select all that apply
            </p>
          )}
        </div>

        {/* Option list with tactile numeric keycaps */}
        {hasOptions && currentQuestion.options && (
          <div className="space-y-1.5">
            {currentQuestion.options.map((opt, idx) => {
              const isSelected = picked.includes(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  data-testid={`ask-user-option-${idx}`}
                  aria-pressed={isSelected}
                  onClick={() => toggleOption(currentQuestion, opt)}
                  className={`group w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
                    isSelected
                      ? 'border-sky-500/60 bg-sky-500/[0.08] dark:bg-sky-500/[0.12] text-zinc-950 dark:text-white'
                      : 'border-zinc-200/80 dark:border-white/[0.07] bg-zinc-50/50 dark:bg-white/[0.02] text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-white/[0.14] hover:bg-zinc-100/70 dark:hover:bg-white/[0.045]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <kbd
                      className={`inline-flex items-center justify-center w-5 h-5 rounded-md border font-mono text-[10.5px] font-medium shrink-0 transition-colors ${
                        isSelected
                          ? 'border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : 'border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] text-zinc-500 dark:text-zinc-400 group-hover:text-zinc-800 dark:group-hover:text-zinc-200'
                      }`}
                    >
                      {idx + 1}
                    </kbd>
                    <span className="text-[13px] leading-snug break-words">{opt}</span>
                  </div>
                  <span
                    aria-hidden="true"
                    className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 transition-all ${
                      isSelected
                        ? 'bg-sky-500 text-white scale-100'
                        : 'border border-zinc-300/80 dark:border-white/[0.14] opacity-40 group-hover:opacity-80'
                    }`}
                  >
                    {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </button>
              );
            })}

            {allowFreeText && !showCustomInput && (
              <button
                type="button"
                data-testid="ask-user-custom-toggle"
                onClick={() =>
                  setCustomExpandedMap((prev) => ({
                    ...prev,
                    [currentQuestion.id]: true,
                  }))
                }
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl border border-dashed border-zinc-200/90 dark:border-white/[0.08] text-left text-[12.5px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors cursor-pointer"
              >
                <PenLine className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span>Write a custom answer...</span>
              </button>
            )}
          </div>
        )}

        {/* Free-text input (default for open questions, inline reveal for option questions) */}
        {showCustomInput && allowFreeText && (
          <input
            ref={textInputRef}
            id={`ask-user-input-${stepId}-${currentQuestion.id}`}
            data-testid="ask-user-text-input"
            type="text"
            value={customVal}
            onChange={(e) =>
              setCustomMap((prev) => ({
                ...prev,
                [currentQuestion.id]: e.target.value,
              }))
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                if (!isLast || hasAnyAnswerOverall) {
                  e.preventDefault();
                  handleAdvanceOrSubmit();
                }
              }
            }}
            placeholder={
              hasOptions ? 'Add a custom note or answer...' : 'Type your response...'
            }
            className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-zinc-50/80 dark:bg-[#101015] text-[13px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-sky-500/70 focus:ring-2 focus:ring-sky-500/15 transition-all"
          />
        )}
      </div>

      {/* Quiet bottom navigation footer */}
      <div className="px-4 py-2.5 bg-zinc-50/70 dark:bg-white/[0.02] border-t border-zinc-200/70 dark:border-white/[0.06] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {safeIndex > 0 ? (
            <button
              type="button"
              data-testid="ask-user-back-btn"
              onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>
          ) : (
            <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-zinc-400 dark:text-zinc-500">
              <CornerDownLeft className="w-3 h-3" />
              <span>{hasOptions ? '1–9 select · Enter to continue' : 'Enter to continue'}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="ask-user-skip-btn"
            onClick={handleSkipStep}
            className="px-3 py-1.5 rounded-lg text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors cursor-pointer whitespace-nowrap"
          >
            {isLast ? 'Skip' : 'Skip'}
          </button>

          {!isLast ? (
            <button
              type="button"
              data-testid="ask-user-next-btn"
              onClick={handleAdvanceOrSubmit}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                currentAnswered
                  ? 'bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950'
                  : 'bg-zinc-200/90 hover:bg-zinc-300/90 dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-zinc-800 dark:text-zinc-100'
              }`}
            >
              <span>Next</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              data-testid="ask-user-submit-btn"
              disabled={!hasAnyAnswerOverall}
              onClick={handleAdvanceOrSubmit}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-35 disabled:pointer-events-none text-white dark:text-zinc-950 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>
                {total > 1 && answeredCount > 0 ? `Send (${answeredCount}/${total})` : 'Send'}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
