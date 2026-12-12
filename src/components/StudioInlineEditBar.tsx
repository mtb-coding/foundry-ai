import React, { useEffect, useMemo, useRef } from 'react';
import { Check, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import { computeLineDiff } from '../utils/workspaceTree';
import {
  getInlineEditQuickActions,
  type StudioInlineEditResult,
  type StudioSelectionRange,
} from '../utils/studioInlineEdit';

interface StudioInlineEditBarProps {
  selection: StudioSelectionRange;
  artifactType: string;
  language: string;
  modelShortName: string;
  instruction: string;
  onInstructionChange: (value: string) => void;
  isApplying: boolean;
  error: string | null;
  proposal: StudioInlineEditResult | null;
  focusNonce: number;
  onSubmit: (instructionOverride?: string) => void;
  onCancel: () => void;
  onAccept: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

export const StudioInlineEditBar: React.FC<StudioInlineEditBarProps> = ({
  selection,
  artifactType,
  language,
  modelShortName,
  instruction,
  onInstructionChange,
  isApplying,
  error,
  proposal,
  focusNonce,
  onSubmit,
  onCancel,
  onAccept,
  onRetry,
  onDismiss,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (focusNonce > 0 && !proposal) {
      inputRef.current?.focus();
    }
  }, [focusNonce, proposal]);

  const quickActions = useMemo(
    () => getInlineEditQuickActions(artifactType, language),
    [artifactType, language]
  );

  const lineCount = Math.max(1, selection.endLine - selection.startLine + 1);
  const rangeLabel =
    selection.startLine === selection.endLine
      ? `Line ${selection.startLine}`
      : `Lines ${selection.startLine}–${selection.endLine} · ${lineCount} lines`;

  const proposalDiff = useMemo(() => {
    if (!proposal) return null;
    const lines = computeLineDiff(selection.selectedText, proposal.replacement);
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.type === 'add') added += 1;
      else if (line.type === 'remove') removed += 1;
    }
    return { lines, added, removed };
  }, [proposal, selection.selectedText]);

  return (
    <div
      data-testid="studio-inline-edit-bar"
      className="border-t border-zinc-200/90 dark:border-white/[0.09] bg-white/95 dark:bg-[#141419]/95 backdrop-blur-md px-4 py-3 shadow-lg"
    >
      {!proposal ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-zinc-900 dark:text-zinc-100 shrink-0" />
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Inline Edit
              </span>
              <span
                data-testid="studio-inline-edit-range"
                className="text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300"
              >
                {rangeLabel}
              </span>
              {selection.source === 'preview' && (
                <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                  matched in source
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {quickActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  disabled={isApplying}
                  onClick={() => {
                    onInstructionChange(action.instruction);
                    onSubmit(action.instruction);
                  }}
                  className="px-2 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.09] bg-zinc-50 hover:bg-zinc-100 dark:bg-white/[0.03] dark:hover:bg-white/[0.08] text-[11px] font-medium text-zinc-700 dark:text-zinc-300 disabled:opacity-45 transition-colors"
                >
                  {action.label}
                </button>
              ))}
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Close inline edit"
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSubmit();
            }}
            className="flex items-center gap-2"
          >
            <input
              ref={inputRef}
              type="text"
              data-testid="studio-inline-edit-input"
              aria-label="Inline edit instruction"
              value={instruction}
              onChange={(e) => onInstructionChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onDismiss();
                }
              }}
              disabled={isApplying}
              placeholder={`Tell ${modelShortName} how to rewrite this selection... (Enter to apply)`}
              className="flex-1 min-w-0 bg-zinc-50 dark:bg-[#0E0E12] border border-zinc-200 dark:border-white/[0.1] rounded-lg px-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-500 dark:focus:border-zinc-400 disabled:opacity-60"
            />
            {isApplying ? (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 transition-colors"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Cancel
              </button>
            ) : (
              <button
                type="submit"
                data-testid="studio-inline-edit-submit"
                disabled={!instruction.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 text-xs font-semibold shrink-0 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Apply Edit
              </button>
            )}
          </form>

          {error && (
            <p className="text-[11px] text-red-600 dark:text-red-400" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div data-testid="studio-inline-edit-review" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Review Inline Edit
              </span>
              <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {rangeLabel}
              </span>
              <span
                data-testid="studio-inline-edit-source-badge"
                className={`text-[10.5px] font-mono px-1.5 py-0.5 rounded border ${
                  proposal.source === 'model'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-zinc-300/70 dark:border-white/[0.1] bg-zinc-100 dark:bg-white/[0.04] text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {proposal.source === 'model' ? `Rewritten by ${proposal.modelUsed}` : proposal.modelUsed}
              </span>
              {proposalDiff && (
                <span className="text-[11px] font-mono tabular-nums">
                  <span className="text-emerald-600 dark:text-emerald-400">+{proposalDiff.added}</span>{' '}
                  <span className="text-red-500 dark:text-red-400">-{proposalDiff.removed}</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Refine
              </button>
              <button
                type="button"
                data-testid="studio-inline-edit-discard"
                onClick={onDismiss}
                className="px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-white/[0.1] text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
              >
                Discard
              </button>
              <button
                type="button"
                data-testid="studio-inline-edit-accept"
                onClick={onAccept}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-semibold transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                Accept & Save
              </button>
            </div>
          </div>

          {proposal.note && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{proposal.note}</p>
          )}

          {proposalDiff && (
            <div className="max-h-36 overflow-auto rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#0C0C0F] font-mono text-[11.5px] leading-5">
              {proposalDiff.lines.map((line, idx) => (
                <div
                  key={idx}
                  className={`flex px-2.5 ${
                    line.type === 'add'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : line.type === 'remove'
                      ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  <span className="w-4 shrink-0 select-none opacity-65">
                    {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{line.text || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
