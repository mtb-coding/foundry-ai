import React, { useEffect } from 'react';
import { Brain, Code2, Eye, GitFork, MessageSquare, X, Zap } from 'lucide-react';
import {
  parseDecisionModelSpec,
  type RoutingContender,
  type RoutingDecisionOutcome,
  type RoutingTask,
} from '../utils/modelRouting';

export interface RoutingDisambiguationCardProps {
  outcome: RoutingDecisionOutcome;
  activeModel: string;
  onSelectContender: (contender: RoutingContender) => void;
  onUseDefault: () => void;
  onCancel: () => void;
}

const LANE_ICON: Record<RoutingTask, React.FC<{ className?: string }>> = {
  coding: Code2,
  reasoning: Brain,
  fast: Zap,
  vision: Eye,
  chat: MessageSquare,
};

const LANE_ACCENT: Record<RoutingTask, string> = {
  coding: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  reasoning: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400',
  vision: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400',
  fast: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
  chat: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
};

export const RoutingDisambiguationCard: React.FC<RoutingDisambiguationCardProps> = ({
  outcome,
  activeModel,
  onSelectContender,
  onUseDefault,
  onCancel,
}) => {
  const options =
    outcome.tiedContenders.length >= 2
      ? outcome.tiedContenders
      : outcome.contenders.slice(0, 3);
  const includesActive = options.some((c) => c.model === activeModel);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (isTyping) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        onUseDefault();
        return;
      }
      const digit = Number(e.key);
      if (Number.isInteger(digit) && digit >= 1 && digit <= options.length) {
        e.preventDefault();
        onSelectContender(options[digit - 1]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [options, onSelectContender, onUseDefault]);

  const heading =
    outcome.ambiguityKind === 'exact_tie'
      ? 'Routing tie — choose a local model'
      : outcome.ambiguityKind === 'close_margin'
      ? 'Close routing match — choose a local model'
      : 'Low routing confidence — choose a local model';

  const sourceLabel = parseDecisionModelSpec(outcome.decisionModel).displayLabel;

  return (
    <div
      role="region"
      aria-label="Model routing disambiguation"
      data-testid="routing-disambiguation-card"
      className="rounded-2xl border border-zinc-200/90 dark:border-white/[0.1] bg-white/95 dark:bg-[#18181C]/95 backdrop-blur-md shadow-xl shadow-black/10 dark:shadow-black/50 p-3.5 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5">
            <GitFork className="w-3.5 h-3.5" />
          </span>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
              {heading}
            </div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span>{outcome.reason}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[10.5px]">{sourceLabel}</span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel routed prompt"
          title="Cancel turn"
          className="p-1 rounded-lg text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {options.map((contender, idx) => {
          const Icon = LANE_ICON[contender.task] || MessageSquare;
          const pct = Math.round(contender.probability * 100);
          return (
            <button
              key={`${contender.key}-${contender.model}`}
              type="button"
              data-testid={`routing-choice-${contender.task}`}
              onClick={() => onSelectContender(contender)}
              className="group text-left rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-white/[0.03] hover:bg-zinc-100/90 dark:hover:bg-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.16] p-2.5 transition-all space-y-2 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`inline-flex items-center justify-center w-6 h-6 rounded-lg shrink-0 ${LANE_ACCENT[contender.task]}`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                      <span>{contender.label}</span>
                      {contender.parameterSize && (
                        <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                          {contender.parameterSize}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                      {contender.model}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-xs font-mono font-semibold tabular-nums text-zinc-700 dark:text-zinc-200">
                    {pct}%
                  </span>
                  <span className="inline-flex items-center justify-center w-4 h-4 rounded border border-zinc-200 dark:border-white/[0.1] text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                    {idx + 1}
                  </span>
                </div>
              </div>
              <div className="h-1 w-full rounded-full bg-zinc-200/80 dark:bg-white/[0.06] overflow-hidden">
                <div
                  style={{ width: `${Math.max(4, pct)}%` }}
                  className="h-full rounded-full bg-zinc-800 dark:bg-zinc-200 transition-all"
                />
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-zinc-400 dark:text-zinc-500">
        <span>Press 1–{options.length} to pick, or Esc to keep active model</span>
        {!includesActive && activeModel && (
          <button
            type="button"
            data-testid="routing-keep-active-btn"
            onClick={onUseDefault}
            className="font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white transition-colors cursor-pointer"
          >
            Keep {activeModel}
          </button>
        )}
      </div>
    </div>
  );
};
