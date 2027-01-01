import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  CornerDownRight,
  Crown,
  FileCode2,
  FilePenLine,
  Globe,
  HelpCircle,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Paperclip,
  Play,
  Search,
  ShieldBan,
  ShieldCheck,
  Terminal,
  Trash2,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentRound,
  AgentToolStep,
  AskUserAnswerMap,
  SubAgentRunSummary,
  ToolApprovalRule,
} from '../types/harness';
import {
  buildAgentActivityTimeline,
  summarizeAgentActivityHeader,
  type ActivityStepCategory,
  type ActivityStepEntry,
  type ActivityThinkingEntry,
  type AgentActivityEntry,
} from '../utils/agentActivityTimeline';
import { extractApprovalTarget } from '../utils/approvalRules';
import { parsePythonStepOutput } from '../utils/pythonDataHelpers';
import { highlightCodeLines, SYNTAX_TOKEN_CLASS } from '../utils/syntaxHighlight';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SubAgentModal } from './SubAgentModal';

export interface AgentActivityTimelineProps {
  entries?: AgentActivityEntry[];
  rounds?: AgentRound[];
  steps?: AgentToolStep[];
  liveThinking?: string;
  isThinkingNow?: boolean;
  isStreaming?: boolean;
  hasFinalContent?: boolean;
  theme?: 'dark' | 'light';
  onApproveCommand?: (
    stepId: string,
    approved: boolean,
    ruleToSave?: Omit<ToolApprovalRule, 'id' | 'createdAt'>
  ) => void;
  onAnswerClarification?: (stepId: string, answers: AskUserAnswerMap | null) => void;
  onOpenFilePath?: (path: string) => void;
  onOpenArtifactById?: (artifactId: string) => void;
}

const CODE_STREAM_TOOLS = new Set([
  'write_artifact',
  'write_file',
  'patch_artifact',
  'patch_file',
]);

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function getCategoryGlyph(category: ActivityStepCategory, stepName: string) {
  if (stepName === 'render_chessboard') {
    return Crown;
  }
  if (stepName === 'write_artifact' || stepName === 'patch_artifact' || stepName === 'read_artifact') {
    return Layers;
  }
  switch (category) {
    case 'command':
      return Terminal;
    case 'read':
      return FileCode2;
    case 'write':
    case 'edit':
      return FilePenLine;
    case 'delete':
      return Trash2;
    case 'search':
      return Search;
    case 'memory':
      return Bookmark;
    case 'web':
      return Globe;
    case 'attach':
      return Paperclip;
    case 'skill':
      return BookMarked;
    case 'subagent':
      return Users;
    case 'verify':
      return ShieldCheck;
    case 'question':
      return HelpCircle;
    case 'steering':
      return CornerDownRight;
    default:
      return Wrench;
  }
}

const RunningElapsedBadge: React.FC<{ startedAt?: number }> = ({ startedAt }) => {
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
  if (elapsedSec <= 0) return null;
  return <span className="text-zinc-400 dark:text-zinc-500 tabular-nums">{elapsedSec}s</span>;
};

const StreamingToolOutputBox: React.FC<{ text: string; maximized?: boolean }> = ({
  text,
  maximized = false,
}) => {
  const preRef = useRef<HTMLPreElement | null>(null);
  const pinnedRef = useRef(true);

  const handleScroll = useCallback(() => {
    const el = preRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
  }, []);

  useEffect(() => {
    const el = preRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={preRef}
      onScroll={handleScroll}
      data-testid="streaming-tool-output"
      className={`mt-2 text-[11.5px] font-mono leading-relaxed text-zinc-700 dark:text-zinc-300 bg-[var(--surface-subtle)]/80 border border-zinc-200/80 dark:border-white/[0.06] rounded-lg p-2.5 overflow-auto whitespace-pre-wrap ${
        maximized ? 'max-h-64' : 'max-h-36'
      }`}
    >
      {text}
    </pre>
  );
};

const SubAgentRunCard: React.FC<{
  sub: SubAgentRunSummary;
  onOpen: (subId: string) => void;
}> = ({ sub, onOpen }) => {
  const toolCount =
    typeof sub.toolCount === 'number'
      ? sub.toolCount
      : sub.toolSteps?.length ?? sub.steps?.length ?? 0;
  const editedCount = sub.modifiedFiles?.length ?? 0;
  const previewLine =
    sub.status === 'running'
      ? sub.activeTool || (sub.isThinking ? 'Thinking...' : sub.task)
      : sub.task;

  return (
    <button
      type="button"
      data-testid={`subagent-card-${sub.id}`}
      onClick={() => onOpen(sub.id)}
      aria-label={`Open sub-agent ${sub.role}`}
      className={`group w-full text-left rounded-lg border px-2.5 py-2 space-y-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
        sub.status === 'running'
          ? 'border-indigo-500/30 bg-indigo-500/[0.05] hover:border-indigo-500/50'
          : sub.status === 'error'
          ? 'border-red-500/30 bg-red-500/[0.04] hover:border-red-500/50'
          : sub.conflictWarning
          ? 'border-amber-500/35 bg-amber-500/[0.04] hover:border-amber-500/55'
          : 'border-zinc-200/80 dark:border-white/[0.08] bg-white/80 dark:bg-white/[0.02] hover:border-zinc-300 dark:hover:border-white/[0.16]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-900 dark:text-zinc-100 min-w-0">
          {sub.status === 'running' ? (
            <Loader2 className="w-3 h-3 text-indigo-500 animate-spin shrink-0" />
          ) : sub.status === 'error' ? (
            <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
          ) : (
            <Check className="w-3 h-3 text-emerald-500 shrink-0" />
          )}
          <span className="truncate">{sub.role}</span>
        </span>
        <ArrowUpRight className="w-3 h-3 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 transition-colors shrink-0" />
      </div>

      <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 truncate leading-snug">
        {previewLine}
      </p>

      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 pt-0.5">
        <span className="truncate">
          {[
            sub.mode === 'edit' ? 'edit' : 'read-only',
            editedCount > 0 ? `${editedCount} ${editedCount === 1 ? 'file' : 'files'}` : '',
            `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums">
          {sub.conflictWarning && (
            <span
              data-testid="subagent-conflict-badge"
              className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
              title={sub.conflictWarning}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>overlap</span>
            </span>
          )}
          {sub.status === 'running' ? (
            <RunningElapsedBadge startedAt={sub.startedAt} />
          ) : sub.durationMs !== undefined ? (
            <span>{(sub.durationMs / 1000).toFixed(1)}s</span>
          ) : null}
        </span>
      </div>
    </button>
  );
};

const PythonStepDrawer: React.FC<{
  step: AgentToolStep;
  copied: boolean;
  onCopyCode: (code: string) => void;
}> = ({ step, copied, onCopyCode }) => {
  const code = typeof step.arguments?.code === 'string' ? step.arguments.code : '';
  const highlightedLines = useMemo(
    () => (code ? highlightCodeLines(code, 'python') : []),
    [code]
  );
  const parsed = useMemo(() => parsePythonStepOutput(step.output), [step.output]);

  return (
    <div data-testid="python-step-drawer" className="space-y-2.5">
      {parsed.isTimedOut && (
        <div
          data-testid="python-step-timeout-notice"
          className="flex items-center gap-1.5 text-[11.5px] font-medium text-amber-700 dark:text-amber-300"
        >
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>Execution timed out before completion</span>
        </div>
      )}

      {parsed.isBlocked && (
        <div
          data-testid="python-step-blocked-notice"
          className="flex items-center gap-1.5 text-[11.5px] font-medium text-red-600 dark:text-red-400"
        >
          <ShieldBan className="w-3.5 h-3.5 shrink-0" />
          <span>Blocked by Python scratchpad safety policy</span>
        </div>
      )}

      {code && (
        <div className="rounded-md border border-zinc-200/70 dark:border-white/[0.06] bg-[var(--surface-canvas)]/90 overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-zinc-200/60 dark:border-white/[0.06] text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-medium text-zinc-700 dark:text-zinc-300 shrink-0">Python</span>
              {parsed.stagedFilesLine && (
                <span className="truncate">· Staged: {parsed.stagedFilesLine}</span>
              )}
            </div>
            <button
              type="button"
              data-testid="python-copy-code-btn"
              onClick={() => onCopyCode(code)}
              aria-label="Copy Python code"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-sans font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3 shrink-0" />
                  <span>Copy code</span>
                </>
              )}
            </button>
          </div>
          <pre
            data-testid="python-step-code"
            className="p-2.5 text-[11.5px] font-mono leading-relaxed overflow-auto max-h-60 text-zinc-800 dark:text-zinc-200"
          >
            <code>
              {highlightedLines.map((tokens, lineIdx) => (
                <div key={lineIdx} className="min-h-[1.25em]">
                  {tokens.length === 0 ? (
                    '\n'
                  ) : (
                    tokens.map((tok, tokIdx) =>
                      tok.kind === 'plain' ? (
                        <React.Fragment key={tokIdx}>{tok.text}</React.Fragment>
                      ) : (
                        <span key={tokIdx} className={SYNTAX_TOKEN_CLASS[tok.kind]}>
                          {tok.text}
                        </span>
                      )
                    )
                  )}
                </div>
              ))}
            </code>
          </pre>
        </div>
      )}

      {parsed.stdout && (
        <div data-testid="python-step-stdout" className="space-y-1">
          <div className="text-[10.5px] font-mono font-medium text-zinc-500 dark:text-zinc-400">
            Output
          </div>
          <pre className="rounded-md bg-[var(--surface-canvas)]/80 border border-zinc-200/60 dark:border-white/[0.06] px-2.5 py-2 text-[11.5px] font-mono leading-relaxed text-zinc-700 dark:text-zinc-300 max-h-48 overflow-auto whitespace-pre-wrap break-words">
            {parsed.stdout}
          </pre>
        </div>
      )}

      {parsed.stderr && (
        <div data-testid="python-step-stderr" className="space-y-1">
          <div className="flex items-center gap-1 text-[10.5px] font-mono font-medium text-red-600 dark:text-red-400">
            <AlertCircle className="w-3 h-3 shrink-0" />
            <span>Errors</span>
          </div>
          <pre className="rounded-md bg-red-500/[0.05] border border-red-500/20 px-2.5 py-2 text-[11.5px] font-mono leading-relaxed text-red-700 dark:text-red-300 max-h-48 overflow-auto whitespace-pre-wrap break-words">
            {parsed.stderr}
          </pre>
        </div>
      )}

      {(parsed.attachedLine || parsed.hintLine || parsed.metaLine) && (
        <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 space-y-0.5 tabular-nums">
          {parsed.attachedLine && <div>Attached: {parsed.attachedLine}</div>}
          {parsed.hintLine && (
            <div className="text-amber-700 dark:text-amber-300 font-sans">{parsed.hintLine}</div>
          )}
          {parsed.metaLine && <div className="text-zinc-400 dark:text-zinc-500">{parsed.metaLine}</div>}
        </div>
      )}
    </div>
  );
};

function getStepDisplayArgs(step: AgentToolStep): string | null {
  const args = step.arguments;
  if (!args) return null;
  if (step.name === 'run_command' && typeof args.command === 'string' && args.command.trim()) {
    return `$ ${args.command.trim()}`;
  }
  const filtered: Record<string, unknown> = {};
  let hasKeys = false;
  for (const [k, v] of Object.entries(args)) {
    if (k.startsWith('_')) continue;
    if (k === 'content' || k === 'code' || k === 'patch') {
      if (typeof v === 'string' && v.length > 160) {
        filtered[k] = `${v.slice(0, 140)}… (${v.split('\n').length} lines)`;
        hasKeys = true;
        continue;
      }
    }
    filtered[k] = v;
    hasKeys = true;
  }
  if (!hasKeys) return null;
  const keys = Object.keys(filtered);
  if (
    keys.length === 1 &&
    ['path', 'directory', 'query', 'id', 'url', 'name'].includes(keys[0]) &&
    step.output
  ) {
    return null;
  }
  try {
    return JSON.stringify(filtered, null, 2);
  } catch {
    return null;
  }
}

export const AgentActivityTimeline: React.FC<AgentActivityTimelineProps> = React.memo(({
  entries: providedEntries,
  rounds,
  steps = [],
  liveThinking,
  isThinkingNow = false,
  isStreaming = false,
  hasFinalContent = false,
  theme = 'dark',
  onApproveCommand,
  onAnswerClarification,
  onOpenFilePath,
  onOpenArtifactById,
}) => {
  // Open during active runs; collapsed by default when loading completed historical turns
  const [manualOpen, setManualOpen] = useState<boolean | null>(() =>
    !isStreaming && hasFinalContent ? false : null
  );
  const [tallMode, setTallMode] = useState(false);
  const [expandedStepIds, setExpandedStepIds] = useState<Record<string, boolean>>({});
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [maximizedStepIds, setMaximizedStepIds] = useState<Record<string, boolean>>({});
  const [copiedStepId, setCopiedStepId] = useState<string | null>(null);
  const [activeSubModal, setActiveSubModal] = useState<{
    stepId: string;
    subAgentId: string;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const autoFollowRef = useRef(true);
  const programmaticScrollRef = useRef(false);

  const entries = useMemo(
    () =>
      providedEntries ??
      buildAgentActivityTimeline({
        rounds,
        steps,
        liveThinking,
        isThinkingNow,
        isStreaming,
      }),
    [providedEntries, rounds, steps, liveThinking, isThinkingNow, isStreaming]
  );

  const hasLiveThinkingEntry = useMemo(
    () => entries.some((e) => e.kind === 'thinking' && e.isLive),
    [entries]
  );

  const header = useMemo(
    () =>
      summarizeAgentActivityHeader(entries, {
        isStreaming,
        isThinkingNow: isThinkingNow && (providedEntries ? hasLiveThinkingEntry : true),
      }),
    [entries, isStreaming, isThinkingNow, providedEntries, hasLiveThinkingEntry]
  );

  // Always force open when an inline command/patch/delete approval awaits user input;
  // auto-collapse calmly once streaming finishes cleanly with final prose unless user toggled manually.
  const hasErrorStep = useMemo(
    () => entries.some((e) => e.kind === 'step' && e.step.status === 'error'),
    [entries]
  );
  const hasInlinePendingApproval = header.hasPendingApproval && !header.hasPendingClarification;
  const autoOpen = header.isActive || hasInlinePendingApproval || hasErrorStep || !hasFinalContent;
  const isOpen = hasInlinePendingApproval
    ? true
    : manualOpen !== null
    ? manualOpen
    : autoOpen;

  const streamSignature = useMemo(() => {
    const lastEntry = entries[entries.length - 1];
    const lastEntryTextLen =
      lastEntry?.kind === 'step'
        ? (lastEntry.step.streamingOutput?.length || 0) + (lastEntry.step.output?.length || 0)
        : lastEntry?.kind === 'thinking'
        ? lastEntry.text.length
        : 0;
    return `${entries.length}:${lastEntryTextLen}:${hasLiveThinkingEntry ? 1 : 0}`;
  }, [entries, hasLiveThinkingEntry]);

  useEffect(() => {
    if (!isOpen || !header.isActive) return;
    if (!autoFollowRef.current) return;
    const rafId = requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (!el || !autoFollowRef.current) return;
      programmaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [streamSignature, isOpen, header.isActive]);

  const handleTimelineScroll = useCallback(() => {
    if (programmaticScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    autoFollowRef.current = distFromBottom <= 28;
  }, []);

  const handleCopyStepDetail = useCallback((stepId: string, text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedStepId(stepId);
    window.setTimeout(() => {
      setCopiedStepId((curr) => (curr === stepId ? null : curr));
    }, 1500);
  }, []);

  if (entries.length === 0) return null;

  const toggleStepRow = (stepId: string) => {
    setExpandedStepIds((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  const toggleThinkingRow = (entryId: string) => {
    setExpandedThinkingIds((prev) => ({ ...prev, [entryId]: !prev[entryId] }));
  };

  const renderThinkingNode = (entry: ActivityThinkingEntry, isLast: boolean) => {
    const isExpanded = Boolean(expandedThinkingIds[entry.id]);

    return (
      <div
        key={entry.id}
        data-testid={entry.isLive ? 'activity-thinking-live' : 'activity-thinking-row'}
        className="relative flex gap-3"
      >
        {/* Rail column */}
        <div className="relative flex flex-col items-center w-4 shrink-0 pt-[7px]">
          <span
            aria-hidden="true"
            className={`relative z-10 w-1.5 h-1.5 rounded-full transition-colors ${
              entry.isLive
                ? 'bg-sky-500 ring-4 ring-sky-500/20 animate-pulse'
                : 'border-[1.5px] border-zinc-400/80 dark:border-zinc-500 bg-transparent'
            }`}
          />
          {!isLast && (
            <span
              aria-hidden="true"
              className="w-px flex-1 bg-zinc-200/80 dark:bg-white/[0.07] my-1.5"
            />
          )}
        </div>

        {/* Content column */}
        <div className={`min-w-0 flex-1 ${isLast ? 'pb-0.5' : 'pb-2.5'}`}>
          {entry.isLive ? (
            <div className="min-w-0">
              {entry.text ? (
                <MarkdownRenderer text={entry.text} theme={theme} compact />
              ) : (
                <span className="text-[12.5px] text-zinc-500 dark:text-zinc-400">Thinking...</span>
              )}
            </div>
          ) : !entry.isExpandable ? (
            <div className="text-[12.5px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {entry.headline}
            </div>
          ) : (
            <div>
              <button
                type="button"
                onClick={() => toggleThinkingRow(entry.id)}
                aria-expanded={isExpanded}
                className="group flex items-center gap-1.5 max-w-full text-left text-[12.5px] leading-relaxed text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors cursor-pointer rounded-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400"
              >
                <span className="truncate">{entry.headline}</span>
                {isExpanded ? (
                  <ChevronDown className="w-3 h-3 text-zinc-400 dark:text-zinc-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-zinc-400/60 dark:text-zinc-500/70 group-hover:text-zinc-700 dark:group-hover:text-zinc-300 shrink-0 transition-colors" />
                )}
              </button>
              {isExpanded && (
                <div
                  data-testid="activity-thinking-body"
                  className="mt-1.5 pl-2.5 border-l border-zinc-200/80 dark:border-white/[0.08]"
                >
                  <MarkdownRenderer text={entry.text} theme={theme} compact />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderStepNode = (entry: ActivityStepEntry, isLast: boolean) => {
    const { step } = entry;
    const isRunning = step.status === 'running';
    const isAwaiting = step.status === 'awaiting_approval';
    const isError = step.status === 'error' || step.status === 'rejected';
    const isAutoVerify = step.name === 'auto_verify';
    const isUserSteering = step.name === 'user_steering';
    const isCodeWriteOrPatch = CODE_STREAM_TOOLS.has(step.name);
    const isStepMaximized = Boolean(maximizedStepIds[step.id]);
    const canMaximizeCodeStream =
      isCodeWriteOrPatch && isRunning && Boolean(step.streamingOutput);

    const hasSubAgents = Boolean(step.subAgents && step.subAgents.length > 0);
    const isAskUser = Boolean(
      step.name === 'ask_user' && step.askUserQuestions && step.askUserQuestions.length > 0
    );

    const isDuplicateSingleLineSteering =
      isUserSteering &&
      Boolean(step.output) &&
      step.output!.trim() === entry.detail &&
      !step.output!.includes('\n');

    const isPythonStep = step.name === 'run_python';
    const argsText = isAskUser || isPythonStep ? null : getStepDisplayArgs(step);
    const hasExpandableDetail =
      !hasSubAgents &&
      (isAskUser ||
        isPythonStep ||
        (Boolean(step.output) && !isDuplicateSingleLineSteering) ||
        Boolean(argsText));

    const isRowExpanded = Boolean(expandedStepIds[step.id]);
    const Glyph = getCategoryGlyph(entry.category, step.name);

    const showOpenArtifact =
      step.status === 'completed' &&
      (step.name === 'write_artifact' || step.name === 'patch_artifact') &&
      Boolean(entry.artifactIdTarget) &&
      Boolean(onOpenArtifactById);

    const showOpenFile =
      step.status === 'completed' &&
      (step.name === 'write_file' || step.name === 'patch_file' || step.name === 'read_file') &&
      Boolean(entry.filePathTarget) &&
      Boolean(onOpenFilePath);

    const copyPayload = isAskUser && step.askUserQuestions
      ? step.askUserQuestions
          .map((q) => {
            const ans = step.askUserAnswers?.[q.id]?.trim();
            return `Q: ${q.question}\nA: ${ans || (isAwaiting ? 'Waiting for response' : 'Skipped')}`;
          })
          .join('\n\n')
      : [argsText, !isDuplicateSingleLineSteering ? step.output : '']
          .filter(Boolean)
          .join('\n\n');

    return (
      <div
        key={entry.id}
        data-testid={
          isAutoVerify
            ? 'agent-step-auto-verify'
            : isUserSteering
            ? 'agent-step-user-steering'
            : isRunning
            ? 'agent-step-running'
            : 'activity-step-row'
        }
        className="group/row relative flex gap-2.5"
      >
        {/* Vertical rail + bare semantic glyph */}
        <div className="relative flex flex-col items-center w-4 shrink-0 pt-[5px]">
          <span
            aria-hidden="true"
            className={`relative z-10 w-3.5 h-3.5 flex items-center justify-center transition-colors ${
              isRunning
                ? 'text-sky-500 dark:text-sky-400'
                : isAwaiting
                ? 'text-amber-500 dark:text-amber-400'
                : isError
                ? 'text-red-500 dark:text-red-400'
                : isAutoVerify && step.status === 'completed'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-zinc-400 dark:text-zinc-500 group-hover/row:text-zinc-600 dark:group-hover/row:text-zinc-300'
            }`}
          >
            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : isAwaiting ? (
              <Clock className="w-3.5 h-3.5" />
            ) : isError ? (
              <AlertCircle className="w-3.5 h-3.5" />
            ) : (
              <Glyph className="w-3.5 h-3.5" />
            )}
          </span>
          {!isLast && (
            <span
              aria-hidden="true"
              className="w-px flex-1 bg-zinc-200/80 dark:bg-white/[0.07] my-1.5"
            />
          )}
        </div>

        {/* Step track row + optional inline drawer */}
        <div className={`min-w-0 flex-1 ${isLast ? 'pb-0.5' : 'pb-1.5'}`}>
          <div
            className={`flex items-center justify-between gap-2 min-w-0 rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors ${
              isAwaiting
                ? 'bg-amber-500/[0.06]'
                : isRunning
                ? 'bg-sky-500/[0.05]'
                : hasExpandableDetail
                ? 'hover:bg-zinc-200/50 dark:hover:bg-white/[0.035]'
                : ''
            }`}
          >
            {hasExpandableDetail ? (
              <button
                type="button"
                data-testid="activity-step-toggle"
                onClick={() => toggleStepRow(step.id)}
                aria-expanded={isRowExpanded}
                className="group flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400 rounded-xs"
              >
                <span
                  className={`text-[12.5px] font-medium shrink-0 transition-colors ${
                    isError
                      ? 'text-red-600 dark:text-red-400'
                      : isAwaiting
                      ? 'text-amber-600 dark:text-amber-400'
                      : isRunning
                      ? 'text-zinc-900 dark:text-zinc-100'
                      : 'text-zinc-700 dark:text-zinc-300 group-hover:text-zinc-950 dark:group-hover:text-white'
                  }`}
                >
                  {entry.label}
                </span>

                {entry.detail && (
                  <span className="font-mono text-[11.5px] text-zinc-500/90 dark:text-zinc-400/90 truncate">
                    {entry.detail}
                  </span>
                )}

                {isRowExpanded ? (
                  <ChevronDown className="w-3 h-3 text-zinc-400 dark:text-zinc-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3 h-3 text-zinc-400/50 dark:text-zinc-500/60 group-hover:text-zinc-700 dark:group-hover:text-zinc-300 shrink-0 transition-colors" />
                )}
              </button>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span
                  className={`text-[12.5px] font-medium shrink-0 ${
                    isError
                      ? 'text-red-600 dark:text-red-400'
                      : isAwaiting
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-zinc-700 dark:text-zinc-300'
                  }`}
                >
                  {entry.label}
                </span>
                {entry.detail && (
                  <span className="font-mono text-[11.5px] text-zinc-500/90 dark:text-zinc-400/90 truncate">
                    {entry.detail}
                  </span>
                )}
              </div>
            )}

            {/* Right-aligned quiet duration & hover actions */}
            <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
              {showOpenArtifact && entry.artifactIdTarget && onOpenArtifactById && (
                <button
                  type="button"
                  data-testid="open-artifact-tool-step-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenArtifactById(entry.artifactIdTarget!);
                  }}
                  aria-label={`Open artifact ${entry.artifactIdTarget} in Studio`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-sans font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                >
                  <Layers className="w-3 h-3 text-sky-500 shrink-0" />
                  <span>Studio</span>
                </button>
              )}

              {showOpenFile && entry.filePathTarget && onOpenFilePath && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenFilePath(entry.filePathTarget!);
                  }}
                  aria-label={`Open ${entry.filePathTarget}`}
                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-sans font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 cursor-pointer transition-all"
                >
                  Open
                </button>
              )}

              {entry.liveProgress ? (
                <span className="text-sky-600 dark:text-sky-400 tabular-nums">
                  {entry.liveProgress}
                </span>
              ) : isRunning && isCodeWriteOrPatch ? (
                <span className="text-sky-600 dark:text-sky-400">
                  {step.name.startsWith('patch_') ? 'patching...' : 'writing...'}
                </span>
              ) : isRunning ? (
                <RunningElapsedBadge />
              ) : step.durationMs !== undefined ? (
                <span className="text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {formatDurationMs(step.durationMs)}
                </span>
              ) : null}

              {canMaximizeCodeStream && (
                <button
                  type="button"
                  data-testid="toggle-tool-card-maximize-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMaximizedStepIds((prev) => ({
                      ...prev,
                      [step.id]: !prev[step.id],
                    }));
                  }}
                  aria-label={isStepMaximized ? 'Minimize tool card' : 'Maximize tool card'}
                  aria-expanded={isStepMaximized}
                  title={
                    isStepMaximized
                      ? 'Minimize tool card'
                      : 'Maximize tool card to stream code live'
                  }
                  className="inline-flex items-center justify-center w-5 h-5 rounded-md border border-zinc-200/80 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] text-zinc-500 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.09] cursor-pointer transition-colors"
                >
                  {isStepMaximized ? (
                    <Minimize2 className="w-3 h-3" />
                  ) : (
                    <Maximize2 className="w-3 h-3" />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Always-visible sub-agent cards */}
          {hasSubAgents && step.subAgents && (
            <div className="mt-2 space-y-2">
              {(() => {
                const subRunningCount = step.subAgents!.filter((s) => s.status === 'running').length;
                const doneCount = step.subAgents!.filter((s) => s.status === 'completed').length;
                const errCount = step.subAgents!.filter((s) => s.status === 'error').length;
                const editedTotal = new Set(
                  step.subAgents!.flatMap((s) => s.modifiedFiles || [])
                ).size;
                const hasConflict = step.subAgents!.some((s) => Boolean(s.conflictWarning));
                return (
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                    <span>
                      {[
                        subRunningCount > 0 ? `${subRunningCount} running` : '',
                        doneCount > 0 ? `${doneCount} done` : '',
                        errCount > 0 ? `${errCount} failed` : '',
                        editedTotal > 0 ? `${editedTotal} ${editedTotal === 1 ? 'file' : 'files'} edited` : '',
                        'Click to inspect',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {hasConflict && (
                      <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 shrink-0">
                        <AlertTriangle className="w-3 h-3" />
                        File overlap
                      </span>
                    )}
                  </div>
                );
              })()}
              <div
                data-testid="subagent-cards-grid"
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 items-start"
              >
                {step.subAgents.map((sub) => (
                  <SubAgentRunCard
                    key={sub.id}
                    sub={sub}
                    onOpen={(subAgentId) =>
                      setActiveSubModal({ stepId: step.id, subAgentId })
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {/* Always-visible inline approval UI for shell/patch/delete confirmations (ask_user floats above composer) */}
          {!isAskUser && isAwaiting && onApproveCommand && isStreaming ? (
            (() => {
              const approvalTarget = extractApprovalTarget(step.name, step.arguments || {});
              const onceLabel =
                step.name === 'delete_file'
                  ? 'Delete Once'
                  : step.name === 'patch_file' || step.name === 'patch_artifact'
                  ? 'Apply Once'
                  : step.name === 'inspect_browser'
                  ? 'Inspect Once'
                  : step.name.startsWith('mcp__')
                  ? 'Allow Once'
                  : 'Run Once';
              const promptCopy =
                step.name === 'delete_file'
                  ? 'Allow agent to delete this file?'
                  : step.name === 'patch_artifact'
                  ? 'Allow agent to apply this surgical artifact patch?'
                  : step.name === 'patch_file'
                  ? 'Allow agent to apply this surgical file patch?'
                  : step.name === 'inspect_browser'
                  ? 'Allow agent to inspect this browser URL?'
                  : step.name.startsWith('mcp__')
                  ? 'Allow agent to run this external MCP tool?'
                  : 'Allow agent to execute this shell command?';
              const shortPattern =
                approvalTarget && approvalTarget.suggestedPattern.length > 28
                  ? `${approvalTarget.suggestedPattern.slice(0, 26)}…`
                  : approvalTarget?.suggestedPattern;

              return (
                <div className="mt-2 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] text-amber-700 dark:text-amber-300">
                      {promptCopy}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid="reject-command-btn"
                        onClick={() => onApproveCommand(step.id, false)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                      >
                        <X className="w-3 h-3" />
                        Reject
                      </button>
                      <button
                        type="button"
                        data-testid="approve-command-btn"
                        onClick={() => onApproveCommand(step.id, true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 cursor-pointer transition-colors"
                      >
                        <Play className="w-3 h-3" />
                        {onceLabel}
                      </button>
                    </div>
                  </div>
                  {approvalTarget && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-zinc-200/50 dark:border-white/[0.04]">
                      <span className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[240px]">
                        Rule: {approvalTarget.suggestedPattern}
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          data-testid="allow-session-rule-btn"
                          title={`Allow "${approvalTarget.suggestedPattern}" for the rest of this session`}
                          onClick={() =>
                            onApproveCommand(step.id, true, {
                              tool: approvalTarget.tool,
                              pattern: approvalTarget.suggestedPattern,
                              action: 'allow',
                              scope: 'session',
                            })
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer transition-colors"
                        >
                          <ShieldCheck className="w-3 h-3 shrink-0" />
                          <span>Allow &ldquo;{shortPattern}&rdquo; (session)</span>
                        </button>
                        <button
                          type="button"
                          data-testid="allow-persistent-rule-btn"
                          title={`Always allow "${approvalTarget.suggestedPattern}" across sessions`}
                          onClick={() =>
                            onApproveCommand(step.id, true, {
                              tool: approvalTarget.tool,
                              pattern: approvalTarget.suggestedPattern,
                              action: 'allow',
                              scope: 'persistent',
                            })
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                        >
                          Always Allow
                        </button>
                        <button
                          type="button"
                          data-testid="deny-rule-btn"
                          title={`Always deny "${approvalTarget.suggestedPattern}"`}
                          onClick={() =>
                            onApproveCommand(step.id, false, {
                              tool: approvalTarget.tool,
                              pattern: approvalTarget.suggestedPattern,
                              action: 'deny',
                              scope: 'persistent',
                            })
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border border-red-500/25 bg-red-500/8 text-red-700 dark:text-red-300 hover:bg-red-500/15 cursor-pointer transition-colors"
                        >
                          <ShieldBan className="w-3 h-3 shrink-0" />
                          Always Deny
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()
          ) : !isAskUser && isAwaiting && !isStreaming ? (
            <div className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              Confirmation expired (generation is no longer active).
            </div>
          ) : null}

          {/* Live streaming output (commands stream directly; write/patch only when maximized) */}
          {isRunning && step.streamingOutput && (!isCodeWriteOrPatch || isStepMaximized) && (
            <StreamingToolOutputBox text={step.streamingOutput} maximized={isStepMaximized} />
          )}

          {/* Collapsed-by-default execution detail drawer */}
          {isRowExpanded && hasExpandableDetail && (
            <div
              data-testid="activity-step-detail"
              className="group/drawer relative mt-1.5 rounded-lg bg-zinc-100/80 dark:bg-black/30 border border-zinc-200/50 dark:border-white/[0.05] px-3 py-2 space-y-2"
            >
              {!isPythonStep && copyPayload && (
                <button
                  type="button"
                  onClick={() => handleCopyStepDetail(step.id, copyPayload)}
                  aria-label="Copy tool output"
                  title="Copy output"
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-sans text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 bg-[var(--surface-card)]/90 border border-zinc-200/80 dark:border-white/[0.08] opacity-0 group-hover/drawer:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                >
                  {copiedStepId === step.id ? (
                    <>
                      <Check className="w-2.5 h-2.5 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-2.5 h-2.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              )}
              {isPythonStep ? (
                <PythonStepDrawer
                  step={step}
                  copied={copiedStepId === step.id}
                  onCopyCode={(pyCode) => handleCopyStepDetail(step.id, pyCode)}
                />
              ) : isAskUser && step.askUserQuestions ? (
                <div data-testid="ask-user-trace-summary" className="space-y-2 pr-12">
                  {step.askUserQuestions.map((q) => {
                    const resolved = step.askUserAnswers?.[q.id]?.trim();
                    return (
                      <div key={q.id} className="text-[12px] leading-snug space-y-0.5">
                        <div className="text-zinc-500 dark:text-zinc-400">{q.question}</div>
                        <div
                          className={
                            resolved
                              ? 'text-zinc-900 dark:text-zinc-100 font-medium'
                              : 'text-zinc-400 dark:text-zinc-500 italic'
                          }
                        >
                          {resolved ||
                            (isAwaiting && isStreaming
                              ? 'Waiting for your response...'
                              : isAwaiting
                              ? 'Interrupted before answering'
                              : 'Skipped')}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  {argsText && (
                    <pre className="text-[11px] font-mono text-zinc-600 dark:text-zinc-400 overflow-x-auto whitespace-pre-wrap break-words pr-12">
                      {argsText}
                    </pre>
                  )}
                  {step.output && !isDuplicateSingleLineSteering && (
                    <pre
                      className={`text-[11.5px] font-mono leading-relaxed text-zinc-700 dark:text-zinc-300 max-h-48 overflow-auto whitespace-pre-wrap break-words ${
                        argsText ? 'pt-2 border-t border-zinc-200/70 dark:border-white/[0.06]' : 'pr-12'
                      }`}
                    >
                      {step.output}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const canExpandHeight = isOpen && entries.length >= 5;

  const durationText =
    !header.isActive && header.totalDurationMs > 0
      ? formatDurationMs(header.totalDurationMs)
      : '';

  return (
    <div data-testid="agent-activity-timeline" className="group/trace">
      {/* Seamless Inline Header — blends directly into the chat flow */}
      <div className="flex items-center justify-between gap-2 py-0.5">
        <button
          type="button"
          data-testid="agent-activity-toggle"
          onClick={() => setManualOpen((prev) => !(prev !== null ? prev : isOpen))}
          aria-expanded={isOpen}
          className="group inline-flex items-center gap-1.5 min-w-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 rounded-md py-0.5"
        >
          {header.hasPendingApproval ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          ) : header.isActive ? (
            <Loader2 className="w-3.5 h-3.5 text-sky-500 animate-spin shrink-0" />
          ) : hasErrorStep || header.verifyStatus === 'failed' ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
          )}
          <span className="text-[13px] font-medium text-zinc-600 dark:text-zinc-300 group-hover:text-zinc-950 dark:group-hover:text-white truncate transition-colors">
            {header.title}
          </span>
          {durationText && (
            <>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600 shrink-0">
                ·
              </span>
              <span className="text-[11.5px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                {durationText}
              </span>
            </>
          )}
          {header.verifyStatus && !header.isActive && (
            <>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600 shrink-0">
                ·
              </span>
              <span
                data-testid="tool-steps-verify-badge"
                className={`inline-flex items-center gap-1 text-[11.5px] font-medium shrink-0 ${
                  header.verifyStatus === 'passed'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-500 dark:text-red-400'
                }`}
              >
                <ShieldCheck className="w-3 h-3 shrink-0" />
                {header.verifyStatus === 'passed' ? 'Verified' : 'Verify failed'}
              </span>
            </>
          )}
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300 shrink-0 transition-colors" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-700 dark:group-hover:text-zinc-300 shrink-0 transition-colors" />
          )}
        </button>

        {canExpandHeight && (
          <button
            type="button"
            data-testid="agent-activity-height-toggle"
            onClick={() => setTallMode((v) => !v)}
            aria-label={tallMode ? 'Restore activity log height' : 'Expand activity log height'}
            title={tallMode ? 'Compact height' : 'Expand height'}
            className="inline-flex items-center justify-center p-1 rounded-md text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] opacity-0 group-hover/trace:opacity-100 focus-visible:opacity-100 transition-all cursor-pointer shrink-0"
          >
            {tallMode ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        )}
      </div>

      {/* Whisper-quiet Unified Trace Surface with Connected Vertical Rail */}
      {isOpen && (
        <div
          ref={scrollContainerRef}
          onScroll={handleTimelineScroll}
          data-testid="agent-activity-box"
          className={`mt-1.5 rounded-xl border border-zinc-200/75 dark:border-white/[0.06] bg-zinc-50/50 dark:bg-white/[0.015] px-3 py-2.5 overflow-y-auto transition-[max-height] duration-200 ${
            tallMode ? 'max-h-[560px]' : 'max-h-[300px]'
          }`}
        >
          {entries.map((entry, idx) => {
            const isLast = idx === entries.length - 1;
            if (entry.kind === 'thinking') {
              return renderThinkingNode(entry, isLast);
            }
            if (entry.kind === 'note') {
              return (
                <div key={entry.id} data-testid="activity-note-row" className="relative flex gap-2.5">
                  <div className="relative flex flex-col items-center w-4 shrink-0 pt-[7px]">
                    <span
                      aria-hidden="true"
                      className="relative z-10 w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500"
                    />
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="w-px flex-1 bg-zinc-200/80 dark:bg-white/[0.07] my-1.5"
                      />
                    )}
                  </div>
                  <div
                    className={`min-w-0 flex-1 text-[12.5px] leading-relaxed text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap break-words ${
                      isLast ? 'pb-0.5' : 'pb-2.5'
                    }`}
                  >
                    {entry.text}
                  </div>
                </div>
              );
            }
            return renderStepNode(entry, isLast);
          })}
        </div>
      )}

      {activeSubModal && (() => {
        const activeEntry = entries.find(
          (e): e is ActivityStepEntry => e.kind === 'step' && e.step.id === activeSubModal.stepId
        );
        const batch = activeEntry?.step.subAgents || [];
        if (batch.length === 0) return null;
        return (
          <SubAgentModal
            open
            subAgents={batch}
            activeSubAgentId={activeSubModal.subAgentId}
            theme={theme}
            onSelectSubAgent={(subAgentId) =>
              setActiveSubModal((prev) => (prev ? { ...prev, subAgentId } : null))
            }
            onOpenFilePath={onOpenFilePath}
            onClose={() => setActiveSubModal(null)}
          />
        );
      })()}
    </div>
  );
});
AgentActivityTimeline.displayName = 'AgentActivityTimeline';
