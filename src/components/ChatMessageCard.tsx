import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  AlignLeft,
  ArrowUpRight,
  BookMarked,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Code2,
  Compass,
  Copy,
  CornerDownRight,
  Database,
  ExternalLink,
  Eye,
  FileCode2,
  FileDiff,
  FileDown,
  FileText,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  Printer,
  Quote,
  RefreshCw,
  RotateCcw,
  ShieldBan,
  ShieldCheck,
  Sparkles,
  StopCircle,
  Terminal,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentToolStep,
  ArtifactVersion,
  AskUserAnswerMap,
  ChatMessage,
  OllamaModelInfo,
  ParsedArtifact,
  ParsedFileOp,
  ParsedPatchOp,
  ParsedPlan,
  SubAgentRunSummary,
  ToolApprovalRule,
} from '../types/harness';
import { extractApprovalTarget } from '../utils/approvalRules';
import { formatCostUsd } from '../utils/costAndCaching';
import { parseAssistantResponse } from '../utils/harnessParser';
import { normalizeQuotedText } from '../utils/messageQuotes';
import {
  downloadDocxDocument,
  downloadPdfDocument,
  downloadSmartPdfDocument,
  isHtmlDocumentContent,
  printDocument,
} from '../utils/documentExport';
import { isLatexDocumentContent } from '../utils/latexDocument';
import { formatBytes } from '../utils/workspaceTree';
import { diffWorkspaceSnapshots, summarizeWorkspaceDiff } from '../utils/workspaceCheckpoints';
import { getRenderableKindFromPath } from '../utils/renderableTypes';
import type { MessageVersionInfo } from '../utils/messageVersions';
import { extractSourcesFromTurn } from '../utils/messageSources';
import { SiteFavicon } from './SiteFavicon';
import {
  REGENERATE_MODIFIERS,
  type RegenerateModifierId,
} from '../utils/regenerateModifiers';
import { normalizeFollowUpList } from '../utils/followUps';
import { MarkdownRenderer } from './MarkdownRenderer';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import { SubAgentModal } from './SubAgentModal';
import { AskUserCard } from './AskUserCard';
import { DeepResearchPanel } from './DeepResearchPanel';

interface ChatMessageCardProps {
  message: ChatMessage;
  theme?: 'dark' | 'light';
  isStreaming?: boolean;
  activeArtifactId: string | null;
  appliedFiles: Record<string, { content: string; previousContent?: string }>;
  appliedArtifacts?: Record<string, ArtifactVersion[]>;
  appliedPatchStatuses?: Record<string, { status: 'applied' | 'failed'; detail?: string }>;
  requirePatchApproval?: boolean;
  availableModels?: OllamaModelInfo[];
  onOpenArtifact: (artifact: ParsedArtifact) => void;
  onOpenArtifactById?: (artifactId: string) => void;
  onOpenFile: (fileOp: ParsedFileOp) => void;
  onOpenFilePath?: (path: string) => void;
  onApplyFile: (fileOp: ParsedFileOp) => void;
  onApplyPatch?: (patch: ParsedPatchOp, patchKey: string, messageId?: string) => void;
  onFixPatchFailure?: (patch: ParsedPatchOp, errorDetail: string) => void;
  onRevertFile?: (path: string) => void;
  onRevertArtifactPatch?: (artifactId: string) => void;
  onApproveCommand?: (
    stepId: string,
    approved: boolean,
    ruleToSave?: Omit<ToolApprovalRule, 'id' | 'createdAt'>
  ) => void;
  onAnswerClarification?: (stepId: string, answers: AskUserAnswerMap | null) => void;
  onApprovePlan?: (messageId: string, planId: string, editedPlan: string, planTitle: string) => void;
  onRequestPlanChanges?: (messageId: string, planTitle: string) => void;
  onEditAndRegenerate?: (messageId: string, newContent: string) => void;
  onRegenerateMessage?: (
    messageId: string,
    overrideModel?: string,
    modifier?: RegenerateModifierId
  ) => void;
  onForkFromMessage?: (messageId: string) => void;
  onQuoteSelection?: (quote: { messageId: string; text: string; model?: string }) => void;
  onInspectTurnDiff?: (messageId: string) => void;
  onRevertTurnWorkspace?: (messageId: string) => void;
  memoryEnabled?: boolean;
  onOpenMemory?: () => void;
  versionInfo?: MessageVersionInfo | null;
  onSwitchVersion?: (groupId: string, targetIndex: number) => void;
  isLatestAssistant?: boolean;
  onSelectFollowUp?: (prompt: string) => void;
  highlighted?: boolean;
}

function isInsideInteractiveControl(node: Node | null, boundary: HTMLElement): boolean {
  let curr: Node | null = node;
  while (curr && curr !== boundary) {
    if (curr instanceof HTMLElement) {
      const tag = curr.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
      }
    }
    curr = curr.parentNode;
  }
  return false;
}

function summarizeStepArgs(step: AgentToolStep): string {
  const args = step.arguments || {};
  if (step.name === 'preparing_tool_call') {
    return '';
  }
  if (step.name === 'user_steering' && typeof args.note === 'string') {
    return args.note.replace(/\s+/g, ' ').trim().slice(0, 120);
  }
  if (step.name === 'spawn_subagents') {
    if (step.subAgents && step.subAgents.length > 0) {
      const roles = step.subAgents.map((s) => s.role).join(', ');
      return `${step.subAgents.length} parallel (${roles})`;
    }
    if (Array.isArray(args.tasks)) {
      return `${args.tasks.length} subtask${args.tasks.length === 1 ? '' : 's'}`;
    }
    if (typeof args.role === 'string' && args.role.trim()) return args.role.trim();
    return 'parallel subtasks';
  }
  if (step.name === 'get_current_time') {
    return 'local date & time';
  }
  if (step.name === 'auto_verify' && typeof args.command === 'string') {
    const attempt = typeof args.attempt === 'number' ? args.attempt : null;
    const maxAttempts = typeof args.maxAttempts === 'number' ? args.maxAttempts : null;
    return attempt && maxAttempts
      ? `${args.command} (${attempt}/${maxAttempts})`
      : args.command;
  }
  if (step.name === 'read_skill') {
    const skillName = typeof args.name === 'string' ? args.name.trim() : '';
    return skillName && skillName !== '*' ? `/${skillName}` : 'list skills';
  }
  if (step.name === 'write_skill') {
    const slug = typeof args.slug === 'string' && args.slug.trim() ? `/${args.slug.trim()}` : '';
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    return slug || name;
  }
  if (step.name === 'delete_skill') {
    const target = typeof args.target === 'string' ? args.target.trim() : '';
    return target ? `/${target.replace(/^\/+/, '')}` : '';
  }
  if (step.name === 'write_artifact') {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const artId =
      typeof args.id === 'string' && args.id.trim()
        ? args.id.trim()
        : typeof args.artifact === 'string' && args.artifact.trim()
        ? args.artifact.trim()
        : '';
    return title || (artId ? `artifact:${artId}` : 'artifact');
  }
  if (step.name === 'read_artifact' || step.name === 'patch_artifact') {
    const artId =
      typeof args.id === 'string' && args.id.trim()
        ? args.id.trim()
        : typeof args.artifact === 'string' && args.artifact.trim()
        ? args.artifact.trim()
        : '';
    return artId && artId !== '*' ? `artifact:${artId}` : 'list artifacts';
  }
  if (typeof args.path === 'string') return args.path;
  if (typeof args.source === 'string') return args.source;
  if (typeof args.url === 'string') return args.url;
  if (typeof args.command === 'string') return args.command;
  if (typeof args.query === 'string') return `"${args.query}"`;
  if (typeof args.focus === 'string' && args.focus.trim()) return `focus: "${args.focus.trim()}"`;
  if (typeof args.keep_recent === 'number') return `keep ${args.keep_recent} recent`;
  if (typeof args.directory === 'string' && args.directory) return `${args.directory}/`;
  return '';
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
  return <span className="text-zinc-400 tabular-nums">{elapsedSec}s</span>;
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
      className={`text-[11px] font-mono text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-[#0E0E11] border border-blue-500/20 rounded-lg p-2.5 overflow-auto whitespace-pre-wrap ${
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
      className={`group w-full text-left rounded-xl border px-3 py-2.5 space-y-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
        sub.status === 'running'
          ? 'border-indigo-500/30 bg-indigo-500/[0.04] hover:border-indigo-500/50 hover:bg-indigo-500/[0.07]'
          : sub.status === 'error'
          ? 'border-red-500/30 bg-red-500/[0.04] hover:border-red-500/50'
          : sub.conflictWarning
          ? 'border-amber-500/35 bg-amber-500/[0.04] hover:border-amber-500/55'
          : 'border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/70 dark:bg-[#141418] hover:border-zinc-300 dark:hover:border-white/[0.16] hover:bg-white dark:hover:bg-[#18181D]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-900 dark:text-zinc-100 min-w-0">
          {sub.status === 'running' ? (
            <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />
          ) : sub.status === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          )}
          <span className="truncate">{sub.role}</span>
        </span>
        <ArrowUpRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 transition-colors shrink-0" />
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

const ToolStepsPanel: React.FC<{
  steps: AgentToolStep[];
  theme?: 'dark' | 'light';
  isStreaming?: boolean;
  onApproveCommand?: (
    stepId: string,
    approved: boolean,
    ruleToSave?: Omit<ToolApprovalRule, 'id' | 'createdAt'>
  ) => void;
  onAnswerClarification?: (stepId: string, answers: AskUserAnswerMap | null) => void;
  onOpenFilePath?: (path: string) => void;
  onOpenArtifactById?: (artifactId: string) => void;
}> = ({
  steps,
  theme = 'dark',
  isStreaming = false,
  onApproveCommand,
  onAnswerClarification,
  onOpenFilePath,
  onOpenArtifactById,
}) => {
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
  const [maximizedStepIds, setMaximizedStepIds] = useState<Record<string, boolean>>({});
  const [activeSubModal, setActiveSubModal] = useState<{
    stepId: string;
    subAgentId: string;
  } | null>(null);
  const hasActiveStep = steps.some(
    (s) => s.status === 'running' || s.status === 'awaiting_approval'
  );
  const isStepsOpen =
    manualExpanded !== null ? manualExpanded : hasActiveStep || Boolean(isStreaming);

  const runningSteps = steps.filter((s) => s.status === 'running');
  const activeRunningStep = runningSteps[runningSteps.length - 1];
  const lastVerifyStep = [...steps].reverse().find((s) => s.name === 'auto_verify');
  const totalSubAgentsCount = steps.reduce((acc, s) => acc + (s.subAgents?.length || 0), 0);
  const activeSubAgentsRunning =
    activeRunningStep?.name === 'spawn_subagents' && activeRunningStep.subAgents
      ? activeRunningStep.subAgents.filter((s) => s.status === 'running').length
      : 0;
  const activeHeaderSummary = activeRunningStep ? summarizeStepArgs(activeRunningStep) : '';
  const hasAwaitingClarification = steps.some(
    (s) => s.status === 'awaiting_approval' && s.name === 'ask_user'
  );
  const activeHeaderLabel = hasAwaitingClarification
    ? 'Waiting for Input'
    : steps.some((s) => s.status === 'awaiting_approval')
    ? 'Awaiting Approval'
    : runningSteps.length >= 2
    ? `Running ${runningSteps.length} tools in parallel`
    : activeRunningStep
    ? activeRunningStep.name === 'auto_verify'
      ? 'Verifying...'
      : activeRunningStep.name === 'preparing_tool_call'
      ? 'Preparing tool call...'
      : activeRunningStep.name === 'spawn_subagents' && activeRunningStep.subAgents?.length
      ? `${activeSubAgentsRunning}/${activeRunningStep.subAgents.length} sub-agents active`
      : activeHeaderSummary
      ? `${activeRunningStep.name} ${activeHeaderSummary}`
      : `Running ${activeRunningStep.name}`
    : isStreaming
    ? 'In Progress'
    : '';

  const renderStepCard = (step: AgentToolStep) => {
    const summary = summarizeStepArgs(step);
    const isAutoVerify = step.name === 'auto_verify';
    const isUserSteering = step.name === 'user_steering';
    const isSkillTool =
      step.name === 'read_skill' ||
      step.name === 'write_skill' ||
      step.name === 'delete_skill';
    const isCodeWriteOrPatch =
      step.name === 'write_artifact' ||
      step.name === 'write_file' ||
      step.name === 'patch_artifact' ||
      step.name === 'patch_file';
    const isStepMaximized = Boolean(maximizedStepIds[step.id]);
    const isRunning = step.status === 'running';
    const liveProgress =
      isRunning && typeof step.arguments?._liveProgress === 'string'
        ? step.arguments._liveProgress
        : '';
    const canMaximizeCodeStream =
      isCodeWriteOrPatch && isRunning && Boolean(step.streamingOutput);
    const isDuplicateSingleLineSteering =
      isUserSteering &&
      Boolean(step.output) &&
      step.output!.trim() === summary &&
      !step.output!.includes('\n');
    const hasRegularOutput =
      Boolean(step.output) &&
      !isDuplicateSingleLineSteering &&
      !(step.subAgents && step.subAgents.length > 0) &&
      !(step.name === 'ask_user' && step.askUserQuestions?.length);

    return (
      <div
        key={step.id}
        data-testid={
          isAutoVerify
            ? 'agent-step-auto-verify'
            : isUserSteering
            ? 'agent-step-user-steering'
            : isRunning
            ? 'agent-step-running'
            : undefined
        }
        className={`rounded-xl border px-3 py-2 space-y-1.5 ${
          isAutoVerify
            ? step.status === 'completed'
              ? 'border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/8'
              : step.status === 'error'
              ? 'border-red-500/30 bg-red-500/5 dark:bg-red-500/8'
              : 'border-blue-500/30 bg-blue-500/5 dark:bg-blue-500/8'
            : isUserSteering
            ? 'border-blue-500/30 bg-blue-500/5 dark:bg-blue-500/8'
            : isRunning
            ? 'border-blue-500/35 bg-blue-500/5 dark:bg-blue-500/8'
            : 'border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#1B1B20]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0 font-mono">
            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
            ) : isAutoVerify ? (
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  step.status === 'completed'
                    ? 'text-emerald-500'
                    : step.status === 'error'
                    ? 'text-red-500'
                    : 'text-blue-500'
                }`}
              />
            ) : isUserSteering ? (
              <CornerDownRight className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            ) : isSkillTool ? (
              <BookMarked className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            ) : step.name === 'spawn_subagents' ? (
              <Users className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            ) : step.name === 'read_image' ? (
              <Eye className="w-3.5 h-3.5 text-blue-500 shrink-0" />
            ) : (
              <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            <span className="font-semibold text-zinc-800 dark:text-zinc-200 shrink-0">
              {isAutoVerify
                ? 'Auto-Verify'
                : isUserSteering
                ? 'Live Steering'
                : step.name === 'preparing_tool_call'
                ? 'Preparing tool call'
                : step.name === 'spawn_subagents'
                ? 'Parallel Sub-Agents'
                : step.name === 'ask_user'
                ? 'Ask User'
                : step.name}
            </span>
            {summary && (
              <span className="text-zinc-500 dark:text-zinc-400 truncate">
                {summary}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
            {step.status === 'completed' &&
              (step.name === 'write_artifact' || step.name === 'patch_artifact') &&
              onOpenArtifactById &&
              (() => {
                const outputId = step.output?.match(/\(id:\s*([^,)]+)/)?.[1]?.trim();
                const fallbackId =
                  typeof step.arguments?.id === 'string'
                    ? step.arguments.id.trim()
                    : typeof step.arguments?.artifact === 'string'
                    ? step.arguments.artifact.trim()
                    : typeof step.arguments?.artifact_id === 'string'
                    ? step.arguments.artifact_id.trim()
                    : typeof step.arguments?.title === 'string'
                    ? step.arguments.title.trim()
                    : '';
                const targetArtifactId = outputId || fallbackId;
                if (!targetArtifactId) return null;
                return (
                  <button
                    type="button"
                    data-testid="open-artifact-tool-step-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenArtifactById(targetArtifactId);
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.04] text-[10.5px] font-sans font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                    aria-label={`Open artifact ${targetArtifactId} in Studio`}
                  >
                    <Layers className="w-2.5 h-2.5 text-blue-500 shrink-0" />
                    Open Studio
                  </button>
                );
              })()}
            {step.durationMs !== undefined ? (
              <span className="text-zinc-400 tabular-nums">{step.durationMs}ms</span>
            ) : isRunning ? (
              <RunningElapsedBadge />
            ) : null}
            <span
              className={
                isUserSteering
                  ? 'text-blue-600 dark:text-blue-400'
                  : step.status === 'completed'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : step.status === 'error' || step.status === 'rejected'
                  ? 'text-red-500'
                  : step.status === 'awaiting_approval'
                  ? 'text-amber-500'
                  : 'text-blue-500'
              }
            >
              {step.status === 'awaiting_approval'
                ? step.name === 'ask_user'
                  ? 'Input Needed'
                  : 'Confirm'
                : liveProgress
                ? liveProgress
                : isUserSteering
                ? 'injected'
                : isAutoVerify && step.status === 'completed'
                ? 'passed'
                : isAutoVerify && step.status === 'error'
                ? 'failed'
                : isRunning && isCodeWriteOrPatch
                ? step.name.startsWith('patch_')
                  ? 'patching...'
                  : 'writing...'
                : step.status}
            </span>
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
                className="inline-flex items-center justify-center w-5 h-5 rounded-md border border-zinc-200/80 dark:border-white/[0.1] bg-zinc-50 dark:bg-white/[0.04] text-zinc-500 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.09] cursor-pointer transition-colors"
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

        {step.subAgents && step.subAgents.length > 0 && (
          <div className="space-y-2 pt-1">
            {(() => {
              const subRunningCount = step.subAgents!.filter((s) => s.status === 'running').length;
              const doneCount = step.subAgents!.filter((s) => s.status === 'completed').length;
              const errCount = step.subAgents!.filter((s) => s.status === 'error').length;
              const editedTotal = new Set(
                step.subAgents!.flatMap((s) => s.modifiedFiles || [])
              ).size;
              const hasConflict = step.subAgents!.some((s) => Boolean(s.conflictWarning));
              return (
                <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400">
                  <span>
                    {[
                      subRunningCount > 0 ? `${subRunningCount} running` : '',
                      doneCount > 0 ? `${doneCount} done` : '',
                      errCount > 0 ? `${errCount} failed` : '',
                      editedTotal > 0 ? `${editedTotal} ${editedTotal === 1 ? 'file' : 'files'} edited` : '',
                      'Click a sub-agent to inspect',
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

        {step.name === 'ask_user' &&
        step.askUserQuestions &&
        step.askUserQuestions.length > 0 ? (
          <div className="pt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06]">
            <AskUserCard
              stepId={step.id}
              title={
                typeof step.arguments?.title === 'string'
                  ? step.arguments.title
                  : undefined
              }
              questions={step.askUserQuestions}
              answers={step.askUserAnswers}
              isAwaiting={step.status === 'awaiting_approval'}
              isStreaming={isStreaming}
              onSubmitAnswers={onAnswerClarification}
            />
          </div>
        ) : step.status === 'awaiting_approval' && onApproveCommand && isStreaming ? (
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
              <div className="relative z-10 space-y-2 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-amber-600 dark:text-amber-300">
                    {promptCopy}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="reject-command-btn"
                      onClick={() => onApproveCommand(step.id, false)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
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
        ) : step.status === 'awaiting_approval' && !isStreaming ? (
          <div className="pt-1.5 border-t border-zinc-200/70 dark:border-white/[0.06] text-[11px] text-zinc-500 dark:text-zinc-400">
            Confirmation expired (generation is no longer active).
          </div>
        ) : null}

        {isRunning && step.streamingOutput && (!isCodeWriteOrPatch || isStepMaximized) && (
          <StreamingToolOutputBox
            text={step.streamingOutput}
            maximized={isStepMaximized}
          />
        )}

        {hasRegularOutput && (
          <pre className="text-[11px] font-mono text-zinc-600 dark:text-zinc-400 bg-zinc-50 dark:bg-[#0E0E11] rounded-lg p-2.5 max-h-28 overflow-auto whitespace-pre-wrap">
            {step.output}
          </pre>
        )}
      </div>
    );
  };

  return (
    <div
      data-testid="agent-tool-steps-panel"
      className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A]"
    >
      <button
        type="button"
        onClick={() => setManualExpanded((prev) => !(prev !== null ? prev : isStepsOpen))}
        aria-expanded={isStepsOpen}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition-colors"
      >
        <span className="inline-flex items-center gap-2 font-medium flex-wrap min-w-0">
          {hasActiveStep || isStreaming ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
          ) : (
            <Wrench className="w-3.5 h-3.5 text-blue-500 shrink-0" />
          )}
          <span className="shrink-0">Agent Tool Steps ({steps.length})</span>
          {activeHeaderLabel ? (
            <span className="text-[11px] font-mono text-blue-500 truncate max-w-[260px]">
              · {activeHeaderLabel}
            </span>
          ) : lastVerifyStep ? (
            <span
              data-testid="tool-steps-verify-badge"
              className={`inline-flex items-center gap-1 text-[11px] font-mono ${
                lastVerifyStep.status === 'completed'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-500 dark:text-red-400'
              }`}
            >
              · <ShieldCheck className="w-3 h-3" />
              {lastVerifyStep.status === 'completed' ? 'Verified' : 'Verify Failed'}
            </span>
          ) : totalSubAgentsCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-indigo-600 dark:text-indigo-400">
              · <Users className="w-3 h-3" />
              {totalSubAgentsCount} sub-agent{totalSubAgentsCount === 1 ? '' : 's'}
            </span>
          ) : null}
        </span>
        {isStepsOpen ? (
          <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
        )}
      </button>

      {isStepsOpen && (
        <div className="px-3.5 pb-3.5 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-2">
          {steps.map((step) => renderStepCard(step))}
        </div>
      )}

      {activeSubModal && (() => {
        const activeStep = steps.find((s) => s.id === activeSubModal.stepId);
        const batch = activeStep?.subAgents || [];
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
};

const LiveStreamStatus: React.FC<{ label: string }> = ({ label }) => {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    setElapsedSec(0);
    const id = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [label]);

  return (
    <div
      data-testid="live-agent-status"
      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100/70 dark:bg-white/[0.04] text-xs font-mono text-zinc-600 dark:text-zinc-300"
    >
      <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin shrink-0" />
      <span>{label}</span>
      {elapsedSec > 0 && (
        <span className="text-[11px] text-zinc-400 tabular-nums">{elapsedSec}s</span>
      )}
    </div>
  );
};

const ThinkingPanel: React.FC<{ text: string; live?: boolean }> = ({ text, live = false }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded || live}
        className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors"
      >
        <span className="inline-flex items-center gap-2 font-medium">
          {live ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
          ) : (
            <Brain className="w-3.5 h-3.5 text-zinc-400" />
          )}
          {live ? 'Thinking...' : 'Reasoning Trace'}
        </span>
        {expanded || live ? (
          <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5" />
        )}
      </button>
      {(expanded || live) && (
        <div className="px-3.5 pb-3.5 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] text-xs font-mono leading-relaxed text-zinc-600 dark:text-zinc-400 whitespace-pre-wrap max-h-52 overflow-y-auto">
          {text}
        </div>
      )}
    </div>
  );
};

const EditablePlanCard: React.FC<{
  plan: ParsedPlan;
  messageId: string;
  planState?: { content: string; status: 'draft' | 'approved' | 'executed' };
  isStreaming?: boolean;
  onApprovePlan?: (messageId: string, planId: string, editedPlan: string, planTitle: string) => void;
  onRequestPlanChanges?: (messageId: string, planTitle: string) => void;
}> = ({ plan, messageId, planState, isStreaming = false, onApprovePlan, onRequestPlanChanges }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(planState?.content ?? plan.content);
  const status = planState?.status || 'draft';

  useEffect(() => {
    if (!editing && !planState?.content) {
      setDraft(plan.content);
    }
  }, [plan.content, editing, planState?.content]);

  return (
    <div
      data-testid="editable-plan-card"
      className="rounded-2xl border border-indigo-500/30 bg-indigo-500/[0.04] dark:bg-[#151520] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-indigo-500/15">
        <div className="flex items-center gap-2 min-w-0">
          <ClipboardList className="w-4 h-4 text-indigo-500 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {plan.title}
            </div>
            <div className="text-[10.5px] font-mono text-indigo-600 dark:text-indigo-400">
              {plan.isStreaming
                ? 'Drafting read-only plan...'
                : status === 'approved' || status === 'executed'
                ? 'Approved · Executed'
                : 'Plan Mode · Review & Edit before Execution'}
            </div>
          </div>
        </div>

        {!plan.isStreaming && !isStreaming && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="edit-plan-btn"
              onClick={() => setEditing((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
            >
              <Pencil className="w-3 h-3" />
              {editing ? 'Preview' : 'Edit Plan'}
            </button>
            {onRequestPlanChanges && (
              <button
                type="button"
                onClick={() => onRequestPlanChanges(messageId, plan.title)}
                className="px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
              >
                Request Changes
              </button>
            )}
            {onApprovePlan && (
              <button
                type="button"
                data-testid="approve-execute-plan-btn"
                onClick={() => {
                  setEditing(false);
                  onApprovePlan(messageId, plan.id, draft.trim() || plan.content, plan.title);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  status === 'approved' || status === 'executed'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                }`}
              >
                {status === 'approved' || status === 'executed' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3 h-3 fill-current" />
                )}
                {status === 'approved' || status === 'executed' ? 'Re-Run Plan' : 'Approve & Execute'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="px-4 py-3">
        {editing ? (
          <div className="space-y-2">
            <textarea
              data-testid="plan-editor-textarea"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={12}
              className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-white dark:bg-[#0E0E13] px-3 py-2.5 text-xs font-mono leading-relaxed text-zinc-800 dark:text-zinc-100 focus:outline-none focus:border-indigo-400 resize-y"
            />
            <div className="flex items-center justify-between text-[11px] text-zinc-500">
              <span>Edits will be sent as the approved plan when you click Approve &amp; Execute.</span>
              <button
                type="button"
                onClick={() => setDraft(plan.content)}
                className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline"
              >
                Reset edits
              </button>
            </div>
          </div>
        ) : (
          <MarkdownRenderer text={draft || plan.content} />
        )}
      </div>
    </div>
  );
};

export const ChatMessageCard: React.FC<ChatMessageCardProps> = ({
  message,
  theme = 'dark',
  isStreaming = false,
  activeArtifactId,
  appliedFiles,
  appliedArtifacts = {},
  appliedPatchStatuses = {},
  requirePatchApproval = false,
  availableModels = [],
  onOpenArtifact,
  onOpenArtifactById,
  onOpenFile,
  onOpenFilePath,
  onApplyFile,
  onApplyPatch,
  onFixPatchFailure,
  onRevertFile,
  onRevertArtifactPatch,
  onApproveCommand,
  onAnswerClarification,
  onApprovePlan,
  onRequestPlanChanges,
  onEditAndRegenerate,
  onRegenerateMessage,
  onForkFromMessage,
  onQuoteSelection,
  onInspectTurnDiff,
  onRevertTurnWorkspace,
  memoryEnabled = true,
  onOpenMemory,
  versionInfo = null,
  onSwitchVersion,
  isLatestAssistant = false,
  onSelectFollowUp,
  highlighted = false,
}) => {
  const [ragExpanded, setRagExpanded] = useState(false);
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState(message.content);
  const [copiedReply, setCopiedReply] = useState(false);
  const [regenMenuOpen, setRegenMenuOpen] = useState(false);
  const regenMenuRef = useRef<HTMLDivElement | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);
  const [selectionPopover, setSelectionPopover] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const assistantBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!regenMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (regenMenuRef.current && !regenMenuRef.current.contains(e.target as Node)) {
        setRegenMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRegenMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [regenMenuOpen]);

  const inspectAssistantSelection = useCallback(() => {
    if (message.role !== 'assistant' || !onQuoteSelection) {
      setSelectionPopover(null);
      return;
    }
    const container = assistantBodyRef.current;
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopover(null);
      return;
    }

    const anchorNode = sel.anchorNode;
    const focusNode = sel.focusNode;
    if (
      !anchorNode ||
      !focusNode ||
      !container.contains(anchorNode) ||
      !container.contains(focusNode) ||
      isInsideInteractiveControl(anchorNode, container) ||
      isInsideInteractiveControl(focusNode, container)
    ) {
      setSelectionPopover(null);
      return;
    }

    const normalized = normalizeQuotedText(sel.toString());
    if (normalized.length < 2) {
      setSelectionPopover(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopover(null);
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const preferredTop = rect.top - containerRect.top - 30;
    const top = preferredTop >= -8 ? preferredTop : rect.bottom - containerRect.top + 6;
    const centerLeft = rect.left - containerRect.left + rect.width / 2;
    const minLeft = 36;
    const maxLeft = Math.max(minLeft, containerRect.width - 36);
    const left = Math.min(Math.max(centerLeft, minLeft), maxLeft);

    setSelectionPopover({ text: normalized, top, left });
  }, [message.role, onQuoteSelection]);

  useEffect(() => {
    if (!selectionPopover) return;
    const handleSelectionChange = () => {
      const sel = window.getSelection();
      const container = assistantBodyRef.current;
      if (
        !sel ||
        sel.isCollapsed ||
        !container ||
        !sel.anchorNode ||
        !container.contains(sel.anchorNode)
      ) {
        setSelectionPopover(null);
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-testid="quote-selection-btn"]')) return;
      if (assistantBodyRef.current && target && !assistantBodyRef.current.contains(target)) {
        setSelectionPopover(null);
      }
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [selectionPopover]);

  const handleConfirmQuote = () => {
    if (!selectionPopover || !onQuoteSelection) return;
    onQuoteSelection({
      messageId: message.id,
      text: selectionPopover.text,
      model: message.model,
    });
    window.getSelection()?.removeAllRanges();
    setSelectionPopover(null);
  };

  if (message.role === 'user') {
    const handleSaveEdit = (e: React.FormEvent) => {
      e.preventDefault();
      if (!draftContent.trim() || !onEditAndRegenerate) return;
      setEditing(false);
      onEditAndRegenerate(message.id, draftContent.trim());
    };

    return (
      <div
        id={`chat-msg-${message.id}`}
        className={`flex justify-end group scroll-mt-6 transition-all duration-300 ${
          highlighted ? 'rounded-2xl ring-2 ring-blue-500/60 bg-blue-500/5 p-2 -m-2' : ''
        }`}
      >
        <div className="max-w-[85%] space-y-1.5">
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {message.attachments.map((att) =>
                att.kind === 'image' && att.dataUrl ? (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => setLightboxImage({ src: att.dataUrl!, name: att.name })}
                    aria-label={`Inspect image ${att.name}`}
                    className="rounded-xl overflow-hidden border border-zinc-200/80 dark:border-white/[0.1] bg-zinc-100 dark:bg-[#16161A] hover:border-zinc-400 dark:hover:border-white/[0.2] transition-colors text-left"
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      referrerPolicy="no-referrer"
                      className="w-28 h-20 object-cover"
                    />
                    <div className="px-2 py-1 text-[11px] font-mono text-zinc-600 dark:text-zinc-400 truncate max-w-[112px]">
                      {att.name}
                    </div>
                  </button>
                ) : (
                  <div
                    key={att.id}
                    data-testid={att.documentType ? `sent-doc-attachment-${att.documentType}` : undefined}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-100 dark:bg-[#16161A] text-xs text-zinc-700 dark:text-zinc-300"
                  >
                    <FileText
                      className={`w-3.5 h-3.5 shrink-0 ${
                        att.documentType === 'pdf'
                          ? 'text-red-500'
                          : att.documentType === 'docx'
                          ? 'text-blue-500'
                          : 'text-zinc-500'
                      }`}
                    />
                    {att.documentType && (
                      <span className="text-[10px] font-mono font-semibold uppercase px-1 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-700 dark:text-zinc-200">
                        {att.documentType}
                      </span>
                    )}
                    <span className="font-mono truncate max-w-[180px]">{att.name}</span>
                    <span className="text-zinc-400 tabular-nums">
                      {att.pageCount
                        ? `${att.pageCount}p`
                        : att.wordCount
                        ? `${att.wordCount}w`
                        : formatBytes(att.size)}
                    </span>
                  </div>
                )
              )}
            </div>
          )}

          {lightboxImage && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={lightboxImage.name}
              onClick={() => setLightboxImage(null)}
              className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="relative max-w-4xl max-h-[88vh] flex flex-col items-center gap-2"
              >
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  aria-label="Close image preview"
                  className="self-end p-1.5 rounded-lg bg-zinc-900/90 text-white hover:bg-zinc-800 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
                <img
                  src={lightboxImage.src}
                  alt={lightboxImage.name}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[80vh] rounded-xl border border-white/[0.12] object-contain bg-black"
                />
                <div className="text-xs font-mono text-zinc-300">{lightboxImage.name}</div>
              </div>
            </div>
          )}

          {editing ? (
            <form
              onSubmit={handleSaveEdit}
              className="rounded-2xl border border-zinc-300 dark:border-white/[0.18] bg-white dark:bg-[#18181B] p-3.5 space-y-2.5 min-w-[280px] sm:min-w-[420px] shadow-lg"
            >
              <textarea
                aria-label="Edit prompt message"
                rows={3}
                autoFocus
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                className="w-full text-[14.5px] bg-transparent text-zinc-900 dark:text-zinc-100 focus:outline-none resize-y leading-relaxed"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setDraftContent(message.content);
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
                >
                  Save & Regenerate
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="rounded-[20px] rounded-tr-md px-4 py-3 bg-zinc-100 dark:bg-[#222227] border border-zinc-200/70 dark:border-white/[0.06] text-zinc-900 dark:text-zinc-100 text-[15px] leading-relaxed space-y-2">
                {message.quotes && message.quotes.length > 0 && (
                  <div className="space-y-1.5">
                    {message.quotes.map((q) => (
                      <div
                        key={q.id}
                        data-testid="sent-message-quote"
                        className="rounded-xl bg-white/80 dark:bg-white/[0.05] border border-zinc-200/80 dark:border-white/[0.08] px-3 py-2 text-xs text-zinc-700 dark:text-zinc-300 space-y-0.5"
                      >
                        <div className="flex items-center gap-1 text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                          <Quote className="w-3 h-3 shrink-0" />
                          <span>{q.model ? `Quoted from ${q.model}` : 'Quoted excerpt'}</span>
                        </div>
                        <div className="whitespace-pre-wrap line-clamp-3 leading-snug">
                          {q.text}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="whitespace-pre-wrap">{message.content}</div>
              </div>
              {(onEditAndRegenerate || onForkFromMessage || (versionInfo && versionInfo.total > 1 && onSwitchVersion)) && (
                <div className="flex items-center justify-end gap-2 pr-1">
                  {versionInfo && versionInfo.total > 1 && onSwitchVersion && (
                    <div
                      data-testid="message-version-switcher"
                      className="inline-flex items-center gap-0.5 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#18181B] px-1 py-0.5 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300"
                    >
                      <button
                        type="button"
                        disabled={versionInfo.index <= 0}
                        onClick={() => onSwitchVersion(versionInfo.groupId, versionInfo.index - 1)}
                        aria-label="Previous version"
                        className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:pointer-events-none"
                      >
                        <ChevronLeft className="w-3 h-3" />
                      </button>
                      <span className="px-1 select-none">
                        {versionInfo.index + 1} / {versionInfo.total}
                      </span>
                      <button
                        type="button"
                        disabled={versionInfo.index >= versionInfo.total - 1}
                        onClick={() => onSwitchVersion(versionInfo.groupId, versionInfo.index + 1)}
                        aria-label="Next version"
                        className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:pointer-events-none"
                      >
                        <ChevronRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                  {(onEditAndRegenerate || onForkFromMessage) && (
                    <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                      {onEditAndRegenerate && (
                        <button
                          type="button"
                          onClick={() => {
                            setDraftContent(message.content);
                            setEditing(true);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                      )}
                      {onForkFromMessage && (
                        <button
                          type="button"
                          onClick={() => onForkFromMessage(message.id)}
                          className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                        >
                          <GitBranch className="w-3 h-3" />
                          Branch
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const parsed = parseAssistantResponse(message.content, { isFinal: !isStreaming });
  const joinThinking = (...parts: Array<string | undefined | null>) =>
    parts.filter((part): part is string => Boolean(part && part.trim())).join('\n\n') || null;
  const thinkingText = joinThinking(message.thinking, parsed.thinking);
  const isThinkingNow = Boolean(isStreaming && (message.isThinking || parsed.isThinking));
  const allSteps = message.agentSteps || [];
  const rounds = message.agentRounds;
  const finishedStepIds = new Set((rounds || []).flatMap((round) => round.stepIds));
  const currentSteps = rounds ? allSteps.filter((step) => !finishedStepIds.has(step.id)) : [];

  const messageSources =
    message.sources && message.sources.length > 0
      ? message.sources
      : extractSourcesFromTurn(message.content, allSteps);

  return (
    <div
      id={`chat-msg-${message.id}`}
      className={`space-y-3 group scroll-mt-6 transition-all duration-300 ${
        highlighted ? 'rounded-2xl ring-2 ring-blue-500/60 bg-blue-500/5 p-2.5 -m-2.5' : ''
      }`}
    >
      <div className="flex items-center gap-2 text-xs text-zinc-400 dark:text-zinc-500">
        <span className="font-semibold text-zinc-800 dark:text-zinc-200">
          {message.model || 'Ollama Model'}
        </span>
        {isStreaming && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 text-blue-500 font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              Generating
            </span>
          </>
        )}
        {message.deepResearchMode && (
          <>
            <span aria-hidden="true">·</span>
            <span
              data-testid="deep-research-badge"
              className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-300 font-medium"
            >
              <Compass className="w-3 h-3" />
              Deep Research
            </span>
          </>
        )}
        {!isStreaming && message.stats && !message.stats.tokPerSec && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-zinc-400 dark:text-zinc-500">Demo</span>
          </>
        )}
        {!isStreaming && message.stats?.tokPerSec && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.tokPerSec} tok/s</span>
          </>
        )}
        {!isStreaming && message.stats?.tokPerSec && message.stats?.evalCount && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.evalCount} tokens</span>
          </>
        )}
        {!isStreaming && message.stats?.ttftMs !== undefined && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats.ttftMs}ms TTFT</span>
          </>
        )}
        {!isStreaming &&
          typeof message.stats?.cachedPromptTokens === 'number' &&
          message.stats.cachedPromptTokens > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400"
                title="Prompt tokens served from provider cache"
              >
                {message.stats.cachedPromptTokens >= 1000
                  ? `${(message.stats.cachedPromptTokens / 1000).toFixed(1)}K`
                  : message.stats.cachedPromptTokens}{' '}
                cached
              </span>
            </>
          )}
        {!isStreaming &&
          typeof message.stats?.estimatedCostUsd === 'number' &&
          message.stats.estimatedCostUsd > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300"
                title="Estimated turn cost based on provider pricing table"
              >
                {formatCostUsd(message.stats.estimatedCostUsd)}
              </span>
            </>
          )}
      </div>

      {/* Semantic RAG Context Disclosure */}
      {message.ragHits && message.ragHits.length > 0 && (
        <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A]">
          <button
            type="button"
            onClick={() => setRagExpanded((v) => !v)}
            aria-expanded={ragExpanded}
            className="w-full flex items-center justify-between px-3.5 py-2 text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition-colors"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Database className="w-3.5 h-3.5 text-zinc-400" />
              <span>
                Semantic Context · {message.ragHits.length} chunk{message.ragHits.length === 1 ? '' : 's'}
              </span>
              {message.ragModel && (
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
                  ({message.ragModel})
                </span>
              )}
            </span>
            {ragExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {ragExpanded && (
            <div className="px-3.5 pb-3 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-1.5">
              {message.ragHits.map((hit, idx) => (
                <button
                  key={`${hit.path}-${hit.startLine}-${idx}`}
                  type="button"
                  onClick={() => onOpenFilePath?.(hit.path)}
                  className="w-full text-left flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#1B1B20] hover:border-zinc-300 dark:hover:border-white/[0.16] text-xs transition-colors"
                >
                  <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate">
                    {hit.path}:{hit.startLine}-{hit.endLine}
                  </span>
                  <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 shrink-0 tabular-nums">
                    {Math.round(hit.score * 100)}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {(() => {
        const showDeepResearchPanel = Boolean(
          message.deepResearchMode &&
            (allSteps.length > 0 || (rounds && rounds.length > 0) || Boolean(thinkingText) || isStreaming)
        );
        const pendingApprovalSteps = allSteps.filter((s) => s.status === 'awaiting_approval');
        if (!showDeepResearchPanel) return null;
        return (
          <>
            <DeepResearchPanel
              rounds={rounds}
              steps={allSteps}
              liveThinking={thinkingText || undefined}
              isThinkingNow={isThinkingNow}
              isStreaming={isStreaming}
              hasFinalContent={Boolean(message.content.trim())}
            />
            {pendingApprovalSteps.length > 0 && (
              <ToolStepsPanel
                steps={pendingApprovalSteps}
                theme={theme}
                isStreaming={isStreaming}
                onApproveCommand={onApproveCommand}
                onAnswerClarification={onAnswerClarification}
                onOpenFilePath={onOpenFilePath}
                onOpenArtifactById={onOpenArtifactById}
              />
            )}
          </>
        );
      })()}

      {!message.deepResearchMode && !rounds && allSteps.length > 0 && (
        <ToolStepsPanel
          steps={allSteps}
          theme={theme}
          isStreaming={isStreaming}
          onApproveCommand={onApproveCommand}
          onAnswerClarification={onAnswerClarification}
          onOpenFilePath={onOpenFilePath}
          onOpenArtifactById={onOpenArtifactById}
        />
      )}

      <div
        ref={assistantBodyRef}
        onMouseUp={inspectAssistantSelection}
        onKeyUp={inspectAssistantSelection}
        className="relative space-y-3"
      >
        {selectionPopover && (
          <button
            type="button"
            data-testid="quote-selection-btn"
            aria-label="Quote selected text"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleConfirmQuote}
            style={{ top: selectionPopover.top, left: selectionPopover.left }}
            className="absolute z-30 -translate-x-1/2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-[#18181B] text-zinc-700 dark:text-zinc-200 text-[11px] leading-none font-medium shadow-lg dark:shadow-black/50 border border-zinc-200 dark:border-white/[0.12] hover:border-zinc-300 dark:hover:border-white/[0.2] hover:text-zinc-950 dark:hover:text-white dark:hover:bg-[#222227] transition-colors whitespace-nowrap"
          >
            <Quote className="w-3 h-3 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span>Quote</span>
          </button>
        )}

      {!message.deepResearchMode &&
        (rounds || []).map((round, i) => {
          const roundParsed = parseAssistantResponse(round.text, { isFinal: true });
          const roundThinking = joinThinking(round.thinking, roundParsed.thinking);
          const roundSteps = allSteps.filter((step) => round.stepIds.includes(step.id));
          return (
            <div key={i} className="space-y-3">
              {roundThinking && <ThinkingPanel text={roundThinking} />}
              {roundParsed.segments.map((seg, j) =>
                seg.kind === 'text' ? (
                  <MarkdownRenderer key={j} text={seg.text} theme={theme} sources={messageSources} />
                ) : null
              )}
              {roundSteps.length > 0 && (
                <ToolStepsPanel
                  steps={roundSteps}
                  theme={theme}
                  onApproveCommand={onApproveCommand}
                  onAnswerClarification={onAnswerClarification}
                  onOpenFilePath={onOpenFilePath}
                  onOpenArtifactById={onOpenArtifactById}
                />
              )}
            </div>
          );
        })}

      {!message.deepResearchMode && thinkingText && (
        <ThinkingPanel text={thinkingText} live={isThinkingNow} />
      )}


      {message.error && !message.interruption && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-medium">Generation failed</div>
            <div className="font-mono">{message.error}</div>
          </div>
        </div>
      )}

      <div className="space-y-3">
        {parsed.segments.map((seg, i) => {
          if (seg.kind === 'text') {
            return <MarkdownRenderer key={i} text={seg.text} theme={theme} sources={messageSources} />;
          }

          if (seg.kind === 'artifact') {
            const art = seg.artifact;
            const isActive = activeArtifactId === art.id;
            const lineCount = art.content.split('\n').length;
            const isLatexDoc =
              art.type === 'latex' ||
              (art.type === 'document' && isLatexDocumentContent(art.content));
            const isDocArtifact =
              art.type === 'latex' ||
              art.type === 'document' ||
              art.type === 'markdown' ||
              art.type === 'html';
            const showInlineArtifact =
              !art.isStreaming && (art.type === 'svg' || art.type === 'mermaid');
            const docExportInput = {
              title: art.title || 'Document',
              content: art.content,
              format: isLatexDoc
                ? ('latex' as const)
                : art.type === 'html' ||
                  (art.type === 'document' && isHtmlDocumentContent(art.content))
                ? ('html' as const)
                : ('markdown' as const),
            };

            return (
              <div
                key={`${art.id}-${i}`}
                className={`rounded-2xl border overflow-hidden transition-all ${
                  isActive
                    ? 'border-zinc-300 dark:border-white/[0.18] bg-zinc-50 dark:bg-[#1B1B20]'
                    : 'border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#16161A] hover:border-zinc-300 dark:hover:border-white/[0.15]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 p-3.5">
                  <button
                    type="button"
                    onClick={() => onOpenArtifact(art)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left"
                  >
                    <div
                      className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                        isActive
                          ? 'bg-white dark:bg-white/[0.1] border-zinc-200 dark:border-white/[0.14]'
                          : 'bg-zinc-100 dark:bg-white/[0.06] border-zinc-200/70 dark:border-white/[0.08]'
                      }`}
                    >
                      {art.isStreaming ? (
                        <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
                      ) : art.type === 'latex' || art.type === 'document' || art.type === 'markdown' ? (
                        <FileText className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
                      ) : (
                        <Layers className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {art.title}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5 font-mono tabular-nums">
                        <span>
                          {art.type === 'react'
                            ? 'React Component'
                            : isLatexDoc
                            ? 'LaTeX Document'
                            : art.type === 'document'
                            ? 'Printable Document'
                            : art.type === 'code' && art.language
                            ? art.language.toLowerCase() === 'python'
                              ? 'Python 3'
                              : `${art.language.toUpperCase()} Code`
                            : art.type.toUpperCase()}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className={art.isStreaming ? 'text-blue-400' : ''}>
                          {art.isStreaming
                            ? `Writing (${lineCount} ${lineCount === 1 ? 'line' : 'lines'})...`
                            : `${lineCount} lines`}
                        </span>
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isDocArtifact && !art.isStreaming && (
                      <>
                        <button
                          type="button"
                          onClick={() => printDocument(docExportInput)}
                          aria-label={`Print ${art.title}`}
                          title="Print document"
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void downloadSmartPdfDocument(docExportInput);
                          }}
                          aria-label={`Download ${art.title} as PDF`}
                          title="Download PDF"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-white/[0.09] bg-zinc-50 dark:bg-white/[0.04] text-zinc-700 dark:text-zinc-200 hover:border-zinc-300 dark:hover:border-white/[0.18] transition-colors"
                        >
                          <FileDown className="w-3 h-3" />
                          PDF
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenArtifact(art)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.07] whitespace-nowrap shrink-0 transition-colors"
                    >
                      {isActive ? 'Viewing' : 'Open Studio'}
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {showInlineArtifact && (
                  <div className="border-t border-zinc-200/80 dark:border-white/[0.07]">
                    <InlineRenderablePreview
                      kind={art.type === 'svg' ? 'svg' : 'mermaid'}
                      content={art.content}
                      title={art.title}
                      theme={theme}
                      compact
                    />
                  </div>
                )}
              </div>
            );
          }

          if (seg.kind === 'file') {
            const fileOp = seg.file;
            const existing = appliedFiles[fileOp.path];
            const isApplied = existing && existing.content === fileOp.content;
            const lineCount = fileOp.content.split('\n').length;
            const renderableKind = !fileOp.isStreaming
              ? getRenderableKindFromPath(fileOp.path)
              : null;
            const showInlineFile =
              renderableKind === 'svg' || renderableKind === 'mermaid' || renderableKind === 'csv';

            return (
              <div
                key={`${fileOp.path}-${i}`}
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
              >
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => onOpenFile(fileOp)}
                    className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-80 transition-opacity"
                  >
                    {fileOp.isStreaming ? (
                      <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
                    ) : (
                      <FileCode2 className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {fileOp.path}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono tabular-nums">
                        {fileOp.isStreaming
                          ? `Writing · ${lineCount} ${lineCount === 1 ? 'line' : 'lines'} · ${fileOp.language}`
                          : `${lineCount} lines · ${fileOp.language}`}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenFile(fileOp)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      Inspect
                    </button>
                    {!fileOp.isStreaming && (
                      <button
                        type="button"
                        onClick={() => onApplyFile(fileOp)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                          isApplied
                            ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                            : 'bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950'
                        }`}
                      >
                        {isApplied && <Check className="w-3 h-3" />}
                        {isApplied ? 'Synced' : 'Apply'}
                      </button>
                    )}
                  </div>
                </div>

                {showInlineFile && renderableKind && (
                  <div className="border-t border-zinc-200/80 dark:border-white/[0.07]">
                    <InlineRenderablePreview
                      kind={renderableKind}
                      content={fileOp.content}
                      title={fileOp.path}
                      theme={theme}
                      compact
                    />
                  </div>
                )}
              </div>
            );
          }

          if (seg.kind === 'patch') {
            const patch = seg.patch;
            const patchKey = `${message.id}:${patch.path}:${i}`;
            const statusInfo = appliedPatchStatuses[patchKey] || message.appliedPatches?.[patchKey];
            const targetArtifactId = patch.artifactId || patch.path;
            const matchedArtifactVersions = appliedArtifacts[targetArtifactId];
            const isArtifactPatch =
              patch.targetType === 'artifact' ||
              Boolean(patch.artifactId) ||
              (!appliedFiles[patch.path] && Boolean(matchedArtifactVersions?.length));
            const latestArtifact =
              matchedArtifactVersions && matchedArtifactVersions.length > 0
                ? matchedArtifactVersions[matchedArtifactVersions.length - 1].artifact
                : null;
            const existingFile = appliedFiles[patch.path];
            const canRevertFile = Boolean(
              !isArtifactPatch && existingFile?.previousContent !== undefined && onRevertFile
            );
            const canRevertArtifact = Boolean(
              isArtifactPatch &&
                matchedArtifactVersions &&
                matchedArtifactVersions.length > 1 &&
                onRevertArtifactPatch
            );

            return (
              <div
                key={patchKey}
                data-testid={isArtifactPatch ? 'artifact-patch-card' : 'file-patch-card'}
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
              >
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      isArtifactPatch
                        ? onOpenArtifactById?.(targetArtifactId)
                        : onOpenFilePath?.(patch.path)
                    }
                    className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-80"
                  >
                    {patch.isStreaming ? (
                      <Loader2 className="w-4 h-4 text-blue-400 animate-spin shrink-0" />
                    ) : isArtifactPatch ? (
                      <Layers className="w-4 h-4 text-zinc-400 shrink-0" />
                    ) : (
                      <FileDiff className="w-4 h-4 text-zinc-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {isArtifactPatch
                          ? `Artifact Patch: ${latestArtifact ? `${latestArtifact.title} (${targetArtifactId})` : targetArtifactId}`
                          : `Patch: ${patch.path}`}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 tabular-nums">
                        {patch.isStreaming
                          ? 'Streaming patch hunks...'
                          : `${patch.hunks.length} hunk${patch.hunks.length === 1 ? '' : 's'}${
                              statusInfo?.detail ? ` · ${statusInfo.detail}` : ''
                            }`}
                      </div>
                    </div>
                  </button>

                  {!patch.isStreaming && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isArtifactPatch
                        ? onOpenArtifactById && (
                            <button
                              type="button"
                              onClick={() => onOpenArtifactById(targetArtifactId)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]"
                            >
                              <ArrowUpRight className="w-3.5 h-3.5" />
                              Inspect
                            </button>
                          )
                        : onOpenFilePath && (
                            <button
                              type="button"
                              onClick={() => onOpenFilePath(patch.path)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]"
                            >
                              <Code2 className="w-3.5 h-3.5" />
                              Inspect
                            </button>
                          )}
                      {(canRevertFile || canRevertArtifact) && statusInfo?.status === 'applied' && (
                        <button
                          type="button"
                          onClick={() =>
                            isArtifactPatch
                              ? onRevertArtifactPatch?.(targetArtifactId)
                              : onRevertFile?.(patch.path)
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Revert
                        </button>
                      )}
                      {statusInfo?.status === 'failed' && onFixPatchFailure && (
                        <button
                          type="button"
                          onClick={() =>
                            onFixPatchFailure(
                              patch,
                              statusInfo.detail || 'Search block did not match target content'
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors"
                        >
                          <Wrench className="w-3 h-3" />
                          Fix with model
                        </button>
                      )}
                      {onApplyPatch && (
                        <button
                          type="button"
                          onClick={() => onApplyPatch(patch, patchKey, message.id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                            statusInfo?.status === 'applied'
                              ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                              : statusInfo?.status === 'failed'
                              ? 'bg-amber-600 hover:bg-amber-500 text-white'
                              : 'bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950'
                          }`}
                        >
                          {statusInfo?.status === 'applied' && <Check className="w-3 h-3" />}
                          {statusInfo?.status === 'applied'
                            ? 'Patched'
                            : statusInfo?.status === 'failed'
                            ? 'Retry Patch'
                            : requirePatchApproval
                            ? 'Approve & Apply'
                            : 'Apply Patch'}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {!patch.isStreaming && patch.hunks.length > 0 && (
                  <div className="border-t border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#0E0E11] px-3 py-2 font-mono text-[11.5px] leading-5 max-h-48 overflow-auto space-y-2">
                    {patch.hunks.map((hunk, hIdx) => (
                      <div key={hIdx} className="space-y-0.5">
                        {hunk.search.split('\n').map((line, lIdx) => (
                          <div
                            key={`s-${lIdx}`}
                            className="bg-red-500/10 text-red-700 dark:text-red-300 px-2 rounded-xs whitespace-pre-wrap break-all"
                          >
                            - {line}
                          </div>
                        ))}
                        {hunk.replace.split('\n').map((line, lIdx) => (
                          <div
                            key={`r-${lIdx}`}
                            className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 rounded-xs whitespace-pre-wrap break-all"
                          >
                            + {line}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          if (seg.kind === 'memory') {
            const mem = seg.memory;
            return (
              <div
                key={`mem-${mem.title}-${i}`}
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
              >
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Brain className="w-4 h-4 text-zinc-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
                        {mem.title}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500">
                        {mem.scope} memory
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-mono ${
                        mem.isStreaming
                          ? 'text-blue-400'
                          : memoryEnabled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {!mem.isStreaming && memoryEnabled && <Check className="w-3 h-3" />}
                      {mem.isStreaming
                        ? 'Saving...'
                        : memoryEnabled
                        ? 'Saved to Memory'
                        : 'Memory Disabled'}
                    </span>
                    {!mem.isStreaming && onOpenMemory && (
                      <button
                        type="button"
                        onClick={onOpenMemory}
                        className="px-2 py-1 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors"
                      >
                        Manage
                      </button>
                    )}
                  </div>
                </div>
                {mem.content && (
                  <div className="border-t border-zinc-200/70 dark:border-white/[0.06] px-3.5 py-2 text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap">
                    {mem.content}
                  </div>
                )}
              </div>
            );
          }

          if (seg.kind === 'plan') {
            return (
              <EditablePlanCard
                key={`plan-${seg.plan.id}-${i}`}
                plan={seg.plan}
                messageId={message.id}
                planState={message.planStates?.[seg.plan.id]}
                isStreaming={isStreaming}
                onApprovePlan={onApprovePlan}
                onRequestPlanChanges={onRequestPlanChanges}
              />
            );
          }

          return null;
        })}

        {!isStreaming &&
          message.planMode &&
          parsed.plans.length === 0 &&
          message.content.trim() &&
          onApprovePlan && (
            <EditablePlanCard
              plan={{
                id: 'plan-fallback',
                title: 'Proposed Plan',
                content: message.content.trim(),
                isStreaming: false,
              }}
              messageId={message.id}
              planState={message.planStates?.['plan-fallback']}
              isStreaming={false}
              onApprovePlan={onApprovePlan}
              onRequestPlanChanges={onRequestPlanChanges}
            />
          )}

        {isStreaming &&
          !isThinkingNow &&
          !parsed.segments.some(
            (seg) =>
              (seg.kind === 'artifact' && seg.artifact.isStreaming) ||
              (seg.kind === 'file' && seg.file.isStreaming) ||
              (seg.kind === 'patch' && seg.patch.isStreaming) ||
              (seg.kind === 'memory' && seg.memory.isStreaming) ||
              (seg.kind === 'plan' && seg.plan.isStreaming)
          ) &&
          !allSteps.some((s) => s.status === 'running' || s.status === 'awaiting_approval') && (
            <LiveStreamStatus
              label={
                allSteps.length > 0 || parsed.segments.length > 0 || Boolean(thinkingText)
                  ? 'Agent working on next step (preparing tool call or edits)...'
                  : 'Waiting for model response or tool call...'
              }
            />
          )}
      </div>
      </div>

      {!message.deepResearchMode && currentSteps.length > 0 && (
        <ToolStepsPanel
          steps={currentSteps}
          theme={theme}
          isStreaming={isStreaming}
          onApproveCommand={onApproveCommand}
          onAnswerClarification={onAnswerClarification}
          onOpenFilePath={onOpenFilePath}
          onOpenArtifactById={onOpenArtifactById}
        />
      )}

      {message.interruption && !isStreaming && (() => {
        const info = message.interruption;
        const isWarning =
          info.kind === 'stopped' || info.kind === 'length' || info.kind === 'max_steps';
        const Icon =
          info.kind === 'stopped'
            ? StopCircle
            : isWarning
            ? AlertTriangle
            : AlertCircle;
        return (
          <div
            role={isWarning ? 'status' : 'alert'}
            data-testid="stream-interruption-notice"
            className={`flex items-start gap-2.5 px-3.5 py-2.5 rounded-2xl border text-xs ${
              isWarning
                ? 'border-amber-500/25 bg-amber-500/8 text-amber-800 dark:text-amber-200'
                : 'border-red-500/25 bg-red-500/8 text-red-700 dark:text-red-300'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium">{info.title}</div>
              <div className="opacity-90 leading-relaxed">{info.reason}</div>
              {info.detail && info.detail !== info.reason && (
                <div className="font-mono text-[11px] opacity-80 break-words pt-0.5">
                  {info.detail}
                </div>
              )}
            </div>
          </div>
        );
      })()}
      {!isStreaming && message.workspaceBefore && message.workspaceAfter && (() => {
        const turnDiffs = diffWorkspaceSnapshots(message.workspaceBefore, message.workspaceAfter);
        if (turnDiffs.length === 0) return null;
        const summary = summarizeWorkspaceDiff(turnDiffs);
        return (
          <div
            data-testid="turn-checkpoint-bar"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center gap-2 font-mono text-[11.5px] text-zinc-600 dark:text-zinc-300">
              <FileDiff className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span>
                {summary.fileCount} workspace {summary.fileCount === 1 ? 'file' : 'files'} changed
              </span>
              <span className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                +{summary.addedLines}
              </span>
              <span className="text-red-500 dark:text-red-400 tabular-nums">
                -{summary.removedLines}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {onInspectTurnDiff && (
                <button
                  type="button"
                  data-testid="turn-diff-btn"
                  onClick={() => onInspectTurnDiff(message.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200/80 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:border-zinc-300 dark:hover:border-white/[0.2]"
                >
                  <FileDiff className="w-3 h-3" />
                  View Diff
                </button>
              )}
              {onRevertTurnWorkspace && (
                <button
                  type="button"
                  data-testid="turn-revert-btn"
                  onClick={() => onRevertTurnWorkspace(message.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-500/30 bg-amber-500/8 text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
                >
                  <RotateCcw className="w-3 h-3" />
                  Revert Workspace
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {!isStreaming && messageSources.length > 0 && (
        <div
          data-testid="message-sources-bar"
          className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-[#16161A] overflow-hidden"
        >
          <button
            type="button"
            onClick={() => setSourcesExpanded((v) => !v)}
            aria-expanded={sourcesExpanded}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Globe className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span className="font-medium shrink-0">
                Sources ({messageSources.length})
              </span>
              <div className="hidden sm:flex items-center gap-1.5 min-w-0 overflow-hidden">
                {messageSources.slice(0, 3).map((src) => (
                  <span
                    key={src.url}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-zinc-200/70 dark:bg-white/[0.06] text-[10.5px] text-zinc-700 dark:text-zinc-200 truncate max-w-[160px]"
                  >
                    <SiteFavicon domain={src.domain} title={src.title} className="translate-y-0" />
                    <span className="truncate">{src.title || src.domain}</span>
                  </span>
                ))}
                {messageSources.length > 3 && (
                  <span className="text-[10.5px] text-zinc-400">
                    +{messageSources.length - 3}
                  </span>
                )}
              </div>
            </div>
            {sourcesExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
          </button>

          {sourcesExpanded && (
            <div
              data-testid="message-sources-drawer"
              className="px-3.5 pb-3 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-2"
            >
              {messageSources.map((src, idx) => (
                <a
                  key={`${src.url}-${idx}`}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/src flex items-start justify-between gap-2 px-3 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-white dark:bg-[#1B1B20] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors min-w-0"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SiteFavicon domain={src.domain} title={src.title} className="translate-y-0" />
                      <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100 group-hover/src:text-blue-600 dark:group-hover/src:text-blue-400 truncate">
                        {src.title}
                      </div>
                    </div>
                    <div className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 truncate">
                      {src.domain}
                    </div>
                    {src.snippet && (
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2 leading-snug">
                        {src.snippet}
                      </div>
                    )}
                  </div>
                  <ExternalLink className="w-3 h-3 text-zinc-400 group-hover/src:text-blue-400 shrink-0 mt-0.5" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {!isStreaming && (() => {
        const plainProse = parsed.segments
          .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
          .map((s) => s.text)
          .join('\n\n')
          .trim();
        const hasVersionSwitcher = Boolean(versionInfo && versionInfo.total > 1 && onSwitchVersion);
        const hasActions = Boolean(plainProse || onRegenerateMessage || onForkFromMessage || hasVersionSwitcher);
        if (!hasActions) return null;
        const firstHeading = plainProse.match(/^#{1,3}\s+(.+)$/m)?.[1]?.trim();
        const exportTitle = firstHeading || `${message.model || 'Foundry'} Response`;
        const replyDoc = { title: exportTitle, content: plainProse, format: 'markdown' as const };
        const otherModels = availableModels.filter((m) => m.name !== message.model);
        return (
          <div className="relative flex flex-wrap items-center gap-2.5 pt-0.5">
            {hasVersionSwitcher && versionInfo && onSwitchVersion && (
              <div
                data-testid="message-version-switcher"
                className="inline-flex items-center gap-0.5 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#18181B] px-1 py-0.5 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300"
              >
                <button
                  type="button"
                  disabled={versionInfo.index <= 0}
                  onClick={() => onSwitchVersion(versionInfo.groupId, versionInfo.index - 1)}
                  aria-label="Previous version"
                  className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:pointer-events-none"
                >
                  <ChevronLeft className="w-3 h-3" />
                </button>
                <span className="px-1 select-none">
                  {versionInfo.index + 1} / {versionInfo.total}
                </span>
                <button
                  type="button"
                  disabled={versionInfo.index >= versionInfo.total - 1}
                  onClick={() => onSwitchVersion(versionInfo.groupId, versionInfo.index + 1)}
                  aria-label="Next version"
                  className="p-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:pointer-events-none"
                >
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            )}
            <div
              className={`relative flex flex-wrap items-center gap-3 transition-opacity ${
                regenMenuOpen
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
              }`}
            >
              {onRegenerateMessage && (
                <div ref={regenMenuRef} className="relative inline-flex items-center">
                  <button
                    type="button"
                    data-testid="assistant-regenerate-btn"
                    onClick={() => {
                      setRegenMenuOpen(false);
                      onRegenerateMessage(message.id);
                    }}
                    aria-label="Regenerate response"
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Regenerate
                  </button>
                  <button
                    type="button"
                    data-testid="assistant-regen-model-toggle"
                    aria-label="Regenerate options"
                    title="Modify response or try another model"
                    aria-expanded={regenMenuOpen}
                    onClick={() => setRegenMenuOpen((v) => !v)}
                    className={`ml-0.5 p-0.5 rounded transition-colors ${
                      regenMenuOpen
                        ? 'text-zinc-800 dark:text-zinc-100 bg-zinc-200/70 dark:bg-white/[0.08]'
                        : 'text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                    }`}
                  >
                    <ChevronDown className={`w-3 h-3 transition-transform duration-150 ${regenMenuOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {regenMenuOpen && (
                    <div
                      data-testid="assistant-regen-model-menu"
                      className="absolute left-0 bottom-full mb-1.5 z-30 w-60 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5"
                    >
                      <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-400">
                        Adjust response
                      </div>
                      {REGENERATE_MODIFIERS.map((mod) => {
                        const ModIcon =
                          mod.id === 'shorter'
                            ? Minimize2
                            : mod.id === 'more_detailed'
                            ? Maximize2
                            : AlignLeft;
                        return (
                          <button
                            key={mod.id}
                            type="button"
                            data-testid={`regen-modifier-${mod.id}`}
                            onClick={() => {
                              setRegenMenuOpen(false);
                              onRegenerateMessage(message.id, undefined, mod.id);
                            }}
                            className="w-full px-3 py-1.5 text-left hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2.5 transition-colors"
                          >
                            <ModIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                            <span className="min-w-0">
                              <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-100 leading-tight">
                                {mod.label}
                              </span>
                              <span className="block text-[10.5px] text-zinc-400 dark:text-zinc-500 leading-tight mt-0.5">
                                {mod.description}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                      {otherModels.length > 0 && (
                        <>
                          <div className="my-1 border-t border-zinc-200/80 dark:border-white/[0.07]" />
                          <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-400">
                            Try another model
                          </div>
                          <div className="max-h-40 overflow-y-auto">
                            {otherModels.map((m) => (
                              <button
                                key={m.name}
                                type="button"
                                onClick={() => {
                                  setRegenMenuOpen(false);
                                  onRegenerateMessage(message.id, m.name);
                                }}
                                className="w-full px-3 py-1.5 text-left text-xs font-mono text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] truncate"
                              >
                                {m.name}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              {onForkFromMessage && (
                <button
                  type="button"
                  data-testid="assistant-branch-btn"
                  onClick={() => onForkFromMessage(message.id)}
                  aria-label="Branch conversation from this response"
                  className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                >
                  <GitBranch className="w-3 h-3" />
                  Branch
                </button>
              )}
              {plainProse && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(plainProse).catch(() => {});
                      setCopiedReply(true);
                      setTimeout(() => setCopiedReply(false), 1500);
                    }}
                    aria-label="Copy response"
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                  >
                    {copiedReply ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    {copiedReply ? 'Copied' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={() => printDocument(replyDoc)}
                    aria-label="Print response"
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                  >
                    <Printer className="w-3 h-3" />
                    Print
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadPdfDocument(replyDoc)}
                    aria-label="Download response as PDF"
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                  >
                    <FileDown className="w-3 h-3" />
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadDocxDocument(replyDoc)}
                    aria-label="Download response as Word document"
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                  >
                    <FileText className="w-3 h-3" />
                    DOCX
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })()}

      {isLatestAssistant &&
        !isStreaming &&
        onSelectFollowUp &&
        (() => {
          const normalizedFollowUps = normalizeFollowUpList(message.followUps, 3);
          if (normalizedFollowUps.length === 0) return null;
          return (
            <div data-testid="suggested-followups" className="pt-2 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                <Sparkles className="w-3 h-3 text-zinc-400 dark:text-zinc-500" />
                <span>Follow-ups</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {normalizedFollowUps.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    data-testid="suggested-followup-btn"
                    onClick={() => onSelectFollowUp(suggestion)}
                    className="text-left px-3.5 py-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-white/[0.03] hover:bg-zinc-50 dark:hover:bg-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.16] text-[13px] text-zinc-700 dark:text-zinc-200 transition-all"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
    </div>
  );
};
