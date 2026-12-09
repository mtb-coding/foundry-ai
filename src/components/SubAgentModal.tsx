import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Loader2,
  Wrench,
  X,
} from 'lucide-react';
import type { AgentToolStep, SubAgentRunSummary, SubAgentStepTrace } from '../types/harness';
import { formatSubAgentToolTarget } from '../utils/subAgents';
import { MarkdownRenderer } from './MarkdownRenderer';

interface SubAgentModalProps {
  open: boolean;
  subAgents: SubAgentRunSummary[];
  activeSubAgentId: string;
  theme?: 'dark' | 'light';
  onSelectSubAgent: (id: string) => void;
  onOpenFilePath?: (path: string) => void;
  onClose: () => void;
}

const LiveElapsedCounter: React.FC<{ startedAt?: number }> = ({ startedAt }) => {
  const [elapsedSec, setElapsedSec] = useState(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  );
  useEffect(() => {
    const id = window.setInterval(() => {
      if (startedAt) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
      } else {
        setElapsedSec((s) => s + 1);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return <span className="tabular-nums">{elapsedSec}s</span>;
};

interface NormalizedModalStep {
  id: string;
  name: string;
  target?: string;
  status: AgentToolStep['status'];
  durationMs?: number;
  output?: string;
  parallelBatchId?: string;
  parallelBatchDurationMs?: number;
}

function normalizeModalSteps(sub: SubAgentRunSummary): NormalizedModalStep[] {
  if (sub.toolSteps && sub.toolSteps.length > 0) {
    return sub.toolSteps.map((st) => ({
      id: st.id,
      name: st.name,
      target: formatSubAgentToolTarget(st.name, st.arguments),
      status: st.status,
      durationMs: st.durationMs,
      output: st.output,
      parallelBatchId: st.parallelBatchId,
      parallelBatchDurationMs: st.parallelBatchDurationMs,
    }));
  }
  if (sub.steps && sub.steps.length > 0) {
    return sub.steps.map((st: SubAgentStepTrace) => ({
      id: st.id,
      name: st.name,
      target: st.target,
      status: st.status,
      durationMs: st.durationMs,
      parallelBatchId: st.parallelBatchId,
      parallelBatchDurationMs: st.parallelBatchDurationMs,
    }));
  }
  return [];
}

export const SubAgentModal: React.FC<SubAgentModalProps> = ({
  open,
  subAgents,
  activeSubAgentId,
  theme = 'dark',
  onSelectSubAgent,
  onOpenFilePath,
  onClose,
}) => {
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);
  const [expandedOutputs, setExpandedOutputs] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const sub = subAgents.find((s) => s.id === activeSubAgentId) || subAgents[0] || null;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    setThinkingOpen(false);
    setExpandedOutputs({});
    setCopied(false);
  }, [activeSubAgentId]);

  if (!open || !sub || typeof document === 'undefined') return null;

  const modalSteps = normalizeModalSteps(sub);
  const resolvedToolCount =
    typeof sub.toolCount === 'number' ? sub.toolCount : modalSteps.length;
  const responseBody = (sub.fullText || sub.summary || '').trim();
  const hasThinking = Boolean(sub.thinking && sub.thinking.trim());

  const handleCopyReport = () => {
    const text = responseBody || sub.task;
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const modalContent = (
    <div
      data-testid="subagent-modal-backdrop"
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Sub-agent ${sub.role}`}
        data-testid="subagent-modal"
        className="w-full max-w-3xl h-[82vh] max-h-[780px] flex flex-col rounded-2xl border border-zinc-200/90 dark:border-white/[0.1] bg-white dark:bg-[#111114] text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-zinc-200/80 dark:border-white/[0.08] shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              {sub.status === 'running' ? (
                <Loader2 className="w-4 h-4 text-indigo-500 animate-spin shrink-0" />
              ) : sub.status === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
              ) : (
                <Check className="w-4 h-4 text-emerald-500 shrink-0" />
              )}
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {sub.role}
              </h2>
            </div>
            <div className="mt-0.5 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs font-mono text-zinc-500 dark:text-zinc-400">
              <span className="truncate max-w-[220px]">{sub.model || 'active model'}</span>
              <span aria-hidden="true">·</span>
              <span>{sub.mode === 'edit' ? 'Edit mode' : 'Read-only'}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {resolvedToolCount} {resolvedToolCount === 1 ? 'tool' : 'tools'}
              </span>
              <span aria-hidden="true">·</span>
              {sub.status === 'running' ? (
                <LiveElapsedCounter startedAt={sub.startedAt} />
              ) : sub.durationMs !== undefined ? (
                <span className="tabular-nums">{(sub.durationMs / 1000).toFixed(1)}s</span>
              ) : (
                <span>{sub.status}</span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close sub-agent window"
            data-testid="subagent-modal-close"
            className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Batch Switcher (only when multiple parallel sub-agents ran) */}
        {subAgents.length > 1 && (
          <div
            role="tablist"
            aria-label="Parallel sub-agents"
            className="flex items-center gap-1 px-5 py-2 border-b border-zinc-200/70 dark:border-white/[0.07] bg-zinc-50/70 dark:bg-[#141418] overflow-x-auto shrink-0"
          >
            {subAgents.map((item) => {
              const isSelected = item.id === sub.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => onSelectSubAgent(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
                    isSelected
                      ? 'bg-white dark:bg-[#222228] text-zinc-900 dark:text-zinc-100 shadow-xs border border-zinc-200/80 dark:border-white/[0.1]'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  {item.status === 'running' ? (
                    <Loader2 className="w-3 h-3 text-indigo-500 animate-spin shrink-0" />
                  ) : item.status === 'error' ? (
                    <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  )}
                  <span>{item.role}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Chat-Style Conversation Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-6">
          <div className="max-w-2xl mx-auto space-y-6">
            {/* Delegated Task (User Bubble) */}
            <div className="flex flex-col items-end gap-1.5">
              <span className="text-[11px] font-medium text-zinc-400 dark:text-zinc-500 pr-1">
                Delegated Task
              </span>
              <div className="max-w-[88%] rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100/90 dark:bg-[#1B1B20] px-4 py-3 text-sm text-zinc-800 dark:text-zinc-100 leading-relaxed whitespace-pre-wrap">
                {sub.task}
              </div>
            </div>

            {/* Sub-Agent Assistant Turn */}
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                    {sub.role}
                  </span>
                  <span className="text-zinc-400" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-zinc-500 dark:text-zinc-400">
                    {sub.model || 'active model'}
                  </span>
                </div>
                <span
                  className={`text-xs font-mono ${
                    sub.status === 'running'
                      ? 'text-indigo-600 dark:text-indigo-400'
                      : sub.status === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {sub.status === 'running'
                    ? 'Running'
                    : sub.status === 'error'
                    ? 'Failed'
                    : 'Completed'}
                </span>
              </div>

              {sub.conflictWarning && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{sub.conflictWarning}</span>
                </div>
              )}

              {/* Thinking Block (same pattern as main chat) */}
              {(hasThinking || sub.isThinking) && (
                <div className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#16161B] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setThinkingOpen((prev) => !prev)}
                    aria-expanded={thinkingOpen}
                    className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 font-medium">
                      {sub.isThinking ? (
                        <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
                      ) : (
                        <Brain className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                      <span>{sub.isThinking ? 'Thinking...' : 'Reasoning'}</span>
                    </span>
                    {thinkingOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                  </button>
                  {thinkingOpen && hasThinking && (
                    <div className="px-3.5 pb-3 pt-1 border-t border-zinc-200/70 dark:border-white/[0.06] text-xs text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto font-mono">
                      {sub.thinking}
                    </div>
                  )}
                </div>
              )}

              {/* Tool Steps Panel (same pattern as main chat) */}
              {modalSteps.length > 0 && (
                <div
                  data-testid="subagent-modal-tools"
                  className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#16161B] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setToolsOpen((prev) => !prev)}
                    aria-expanded={toolsOpen}
                    className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 font-medium min-w-0">
                      {sub.status === 'running' && sub.activeTool ? (
                        <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
                      ) : (
                        <Wrench className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                      )}
                      <span className="shrink-0">
                        Agent Tool Steps ({modalSteps.length})
                      </span>
                      {sub.status === 'running' && sub.activeTool && (
                        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          · {sub.activeTool}
                        </span>
                      )}
                    </span>
                    {toolsOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}
                  </button>

                  {toolsOpen && (
                    <div className="px-3 pb-3 pt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-1.5">
                      {modalSteps.map((st) => {
                        const hasOutput = Boolean(st.output && st.output.trim());
                        const isOutputOpen = Boolean(expandedOutputs[st.id]);
                        return (
                          <div
                            key={st.id}
                            className="rounded-lg border border-zinc-200/70 dark:border-white/[0.06] bg-white dark:bg-[#111115]"
                          >
                            <button
                              type="button"
                              disabled={!hasOutput}
                              onClick={() =>
                                hasOutput &&
                                setExpandedOutputs((prev) => ({
                                  ...prev,
                                  [st.id]: !prev[st.id],
                                }))
                              }
                              className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-mono text-left ${
                                hasOutput
                                  ? 'cursor-pointer hover:bg-zinc-50 dark:hover:bg-white/[0.03]'
                                  : 'cursor-default'
                              }`}
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                {st.status === 'running' ? (
                                  <Loader2 className="w-3 h-3 text-indigo-500 animate-spin shrink-0" />
                                ) : st.status === 'error' || st.status === 'rejected' ? (
                                  <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
                                ) : (
                                  <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                                )}
                                <span className="font-semibold text-zinc-800 dark:text-zinc-200 shrink-0">
                                  {st.name}
                                </span>
                                {st.target && (
                                  <span className="text-zinc-500 dark:text-zinc-400 truncate">
                                    {st.target}
                                  </span>
                                )}
                              </span>
                              <span className="inline-flex items-center gap-2 shrink-0 text-[11px] text-zinc-400 tabular-nums">
                                {st.durationMs !== undefined && <span>{st.durationMs}ms</span>}
                                {hasOutput &&
                                  (isOutputOpen ? (
                                    <ChevronDown className="w-3 h-3" />
                                  ) : (
                                    <ChevronRight className="w-3 h-3" />
                                  ))}
                              </span>
                            </button>
                            {hasOutput && isOutputOpen && (
                              <pre className="px-3 pb-2.5 pt-1.5 border-t border-zinc-200/60 dark:border-white/[0.05] text-[11px] font-mono text-zinc-600 dark:text-zinc-400 max-h-48 overflow-auto whitespace-pre-wrap leading-relaxed">
                                {st.output}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Modified Files Line (clean, unboxed) */}
              {sub.modifiedFiles && sub.modifiedFiles.length > 0 && (
                <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300 font-medium">
                    <FileCode2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    Edited files:
                  </span>
                  {sub.modifiedFiles.map((filePath, i) => (
                    <React.Fragment key={filePath}>
                      {i > 0 && (
                        <span className="text-zinc-400" aria-hidden="true">
                          ·
                        </span>
                      )}
                      {onOpenFilePath ? (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenFilePath(filePath);
                            onClose();
                          }}
                          className="font-mono text-zinc-800 dark:text-zinc-200 hover:underline underline-offset-2 cursor-pointer"
                        >
                          {filePath}
                        </button>
                      ) : (
                        <span className="font-mono text-zinc-800 dark:text-zinc-200">
                          {filePath}
                        </span>
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}

              {/* Assistant Response Body */}
              {responseBody ? (
                <div
                  data-testid="subagent-modal-response"
                  className="text-sm text-zinc-800 dark:text-zinc-200 leading-relaxed pt-1"
                >
                  <MarkdownRenderer text={responseBody} theme={theme} />
                </div>
              ) : sub.status === 'running' ? (
                <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 pt-1">
                  <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
                  <span>
                    {sub.activeTool
                      ? `Running ${sub.activeTool}...`
                      : sub.isThinking
                      ? 'Thinking through the task...'
                      : 'Working on delegated task...'}
                  </span>
                </div>
              ) : (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 italic">
                  No written response was emitted by this sub-agent.
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Quiet Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-2.5 border-t border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/60 dark:bg-[#141418] text-xs text-zinc-500 dark:text-zinc-400 shrink-0">
          <span>Isolated sub-agent session · Press Esc to close</span>
          <button
            type="button"
            onClick={handleCopyReport}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy response
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
