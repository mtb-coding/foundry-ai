import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  AlignLeft,
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Code2,
  Compass,
  Copy,
  Database,
  ExternalLink,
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
  Settings,
  Shrink,
  Sparkles,
  StopCircle,
  Volume2,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ArtifactVersion,
  AskUserAnswerMap,
  ChatMessage,
  OllamaModelInfo,
  ParsedArtifact,
  ParsedFileOp,
  ParsedPatchOp,
  ParsedPlan,
  ToolApprovalRule,
  UploadedAttachment,
} from '../types/harness';
import { formatCostUsd } from '../utils/costAndCaching';
import { getModelFamilyMeta } from '../utils/studioTheme';
import { ArtifactPreviewThumbnail } from './ArtifactPreviewThumbnail';
import { ChessboardCard } from './ChessboardCard';
import { parseAssistantResponse } from '../utils/harnessParser';
import { stripStepTags } from '../utils/deepResearchTimeline';
import { normalizeQuotedText } from '../utils/messageQuotes';
import { formatThinkingDecisionLabel } from '../utils/autoThinking';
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
import { ErrorBoundary } from './ErrorBoundary';
import { SiteFavicon } from './SiteFavicon';
import {
  REGENERATE_MODIFIERS,
  type RegenerateModifierId,
} from '../utils/regenerateModifiers';
import { normalizeFollowUpList } from '../utils/followUps';
import { InlineMarkdownText } from './InlineMarkdownText';
import { MarkdownRenderer } from './MarkdownRenderer';
import { InlineRenderablePreview } from './InlineRenderablePreview';
import { DeepResearchPanel } from './DeepResearchPanel';
import { AssistantAttachmentList } from './AssistantAttachmentList';
import { AgentActivityTimeline } from './AgentActivityTimeline';
import { buildAgentTurnBlocks } from '../utils/agentActivityTimeline';
import {
  classifyModelError,
  classifyStreamInterruptionRecovery,
  type ClassifiedModelError,
  type ModelErrorContext,
} from '../utils/modelErrorRecovery';
import type { PythonRunResponse } from '../utils/workspaceApi';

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
  onOpenCodeInStudio?: (snippet: { language: string; code: string; filename: string }) => void;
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
  speakingMessageId?: string | null;
  onToggleSpeakMessage?: (messageId: string, text: string) => void;
  onRunPythonCode?: (code: string) => Promise<PythonRunResponse>;
  onOpenSettings?: () => void;
  onCompactAndRetry?: (messageId: string) => void;
  canCompactContext?: boolean;
  errorProviderContext?: ModelErrorContext;
  onStartLlamaCpp?: () => Promise<void> | void;
  startingLlamaCpp?: boolean;
  choosingThinking?: boolean;
  onEditImage?: (attachment: UploadedAttachment) => void;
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

const ModelErrorRecoveryCard: React.FC<{
  errorText?: string;
  classified?: ClassifiedModelError;
  errorContext?: ModelErrorContext;
  messageId: string;
  testId?: string;
  roleOverride?: 'alert' | 'status';
  isWarningOverride?: boolean;
  canCompactContext?: boolean;
  onCompactAndRetry?: (messageId: string) => void;
  onRegenerateMessage?: (messageId: string) => void;
  onOpenSettings?: () => void;
  onStartLlamaCpp?: () => Promise<void> | void;
  startingLlamaCpp?: boolean;
}> = ({
  errorText = '',
  classified: classifiedProp,
  errorContext,
  messageId,
  testId = 'model-error-recovery-card',
  roleOverride,
  isWarningOverride,
  canCompactContext = false,
  onCompactAndRetry,
  onRegenerateMessage,
  onOpenSettings,
  onStartLlamaCpp,
  startingLlamaCpp = false,
}) => {
  const [showDetails, setShowDetails] = useState(false);
  const classified = useMemo(
    () => classifiedProp ?? classifyModelError(errorText, errorContext),
    [classifiedProp, errorText, errorContext]
  );
  const isRecoverableWarning =
    isWarningOverride ??
    (classified.kind === 'context_limit' ||
      classified.kind === 'stall' ||
      classified.kind === 'offline' ||
      classified.kind === 'loading' ||
      classified.kind === 'stopped');
  const showStartLlamaAction = Boolean(
    classified.recommendStartLlamaCpp && onStartLlamaCpp
  );
  const showCompactAction = Boolean(
    classified.recommendCompact && canCompactContext && onCompactAndRetry
  );
  const showRetryAction = Boolean(classified.recommendRetry && onRegenerateMessage);
  const showSettingsAction = Boolean(classified.recommendSettings && onOpenSettings);
  const hasActionsOrDetails = Boolean(
    showStartLlamaAction || showCompactAction || showRetryAction || showSettingsAction || classified.rawError
  );

  return (
    <div
      role={roleOverride ?? 'alert'}
      data-testid={testId}
      data-error-kind={classified.kind}
      className={`rounded-2xl border px-4 py-3.5 space-y-2.5 text-xs ${
        isRecoverableWarning
          ? 'border-amber-500/25 bg-amber-500/[0.06] dark:bg-amber-500/[0.07] text-amber-950 dark:text-amber-100'
          : 'border-red-500/25 bg-red-500/[0.06] dark:bg-red-500/[0.07] text-red-950 dark:text-red-100'
      }`}
    >
      <div className="flex items-start gap-2.5">
        {classified.kind === 'stopped' ? (
          <StopCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        ) : classified.kind === 'loading' ? (
          <Loader2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 animate-spin" />
        ) : isRecoverableWarning ? (
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        ) : (
          <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
        )}
        <div className="space-y-1 min-w-0 flex-1">
          <div className="text-[13px] font-semibold leading-snug">{classified.title}</div>
          <p className="text-xs leading-relaxed opacity-85">{classified.guidance}</p>
        </div>
      </div>

      {hasActionsOrDetails && (
        <div className="flex flex-wrap items-center justify-between gap-2 pl-6">
          <div className="flex flex-wrap items-center gap-1.5">
            {showStartLlamaAction && onStartLlamaCpp && (
              <button
                type="button"
                data-testid="error-card-start-llamacpp-btn"
                disabled={startingLlamaCpp}
                onClick={() => void onStartLlamaCpp()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 transition-colors"
              >
                {startingLlamaCpp ? (
                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{startingLlamaCpp ? 'Starting llama.cpp…' : 'Start llama.cpp'}</span>
              </button>
            )}
            {showCompactAction && onCompactAndRetry && (
            <button
              type="button"
              data-testid="error-compact-retry-btn"
              onClick={() => onCompactAndRetry(messageId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Shrink className="w-3.5 h-3.5 shrink-0" />
              <span>Compact &amp; Retry</span>
            </button>
          )}
          {showRetryAction && onRegenerateMessage && (
            <button
              type="button"
              data-testid="error-retry-btn"
              onClick={() => onRegenerateMessage(messageId)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                showCompactAction || showStartLlamaAction
                  ? 'border border-zinc-300/80 dark:border-white/[0.12] bg-white/80 dark:bg-white/[0.06] text-zinc-800 dark:text-zinc-100 hover:bg-white dark:hover:bg-white/[0.12]'
                  : 'bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>Retry</span>
            </button>
          )}
          {showSettingsAction && onOpenSettings && (
            <button
              type="button"
              data-testid="error-open-settings-btn"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-300/80 dark:border-white/[0.12] bg-white/80 dark:bg-white/[0.06] text-zinc-800 dark:text-zinc-100 hover:bg-white dark:hover:bg-white/[0.12] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Settings className="w-3.5 h-3.5 shrink-0" />
              <span>Open Settings</span>
            </button>
          )}
        </div>

          {classified.rawError && (
            <button
              type="button"
              data-testid="error-details-toggle"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium opacity-75 hover:opacity-100 whitespace-nowrap shrink-0 cursor-pointer transition-opacity"
            >
              {showDetails ? (
                <ChevronDown className="w-3 h-3 shrink-0" />
              ) : (
                <ChevronRight className="w-3 h-3 shrink-0" />
              )}
              <span>{showDetails ? 'Hide technical details' : 'Technical details'}</span>
            </button>
          )}
        </div>
      )}

      {showDetails && classified.rawError && (
        <pre
          data-testid="error-raw-details"
          className="ml-6 rounded-xl border border-current/15 bg-black/[0.04] dark:bg-black/30 px-3 py-2 text-[11px] leading-relaxed font-mono whitespace-pre-wrap break-words overflow-auto max-h-40"
        >
          {classified.rawError}
        </pre>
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
      className="rounded-2xl border border-indigo-500/30 bg-indigo-500/[0.04] bg-[var(--surface-card)] overflow-hidden"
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
              className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-[var(--surface-canvas)] px-3 py-2.5 text-xs font-mono leading-relaxed text-zinc-800 dark:text-zinc-100 focus:outline-none focus:border-indigo-400 resize-y"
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

const MessageCardContent: React.FC<ChatMessageCardProps> = ({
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
  onOpenCodeInStudio,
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
  speakingMessageId = null,
  onToggleSpeakMessage,
  onRunPythonCode,
  onOpenSettings,
  onCompactAndRetry,
  canCompactContext = false,
  errorProviderContext,
  onStartLlamaCpp,
  startingLlamaCpp = false,
  choosingThinking = false,
  onEditImage,
}) => {
  const [ragExpanded, setRagExpanded] = useState(false);
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState(message.content);
  const [copiedReply, setCopiedReply] = useState(false);
  const [regenMenuOpen, setRegenMenuOpen] = useState(false);
  const regenMenuRef = useRef<HTMLDivElement | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    name: string;
    attachment?: UploadedAttachment;
  } | null>(null);
  const isLightboxOpen = lightboxImage !== null;
  useEffect(() => {
    if (!isLightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLightboxOpen]);
  const [selectionPopover, setSelectionPopover] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const assistantBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!regenMenuOpen && !exportMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (regenMenuOpen && regenMenuRef.current && !regenMenuRef.current.contains(e.target as Node)) {
        setRegenMenuOpen(false);
      }
      if (exportMenuOpen && exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRegenMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [regenMenuOpen, exportMenuOpen]);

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

  const memoizedParsed = useMemo(
    () =>
      message.role === 'assistant'
        ? parseAssistantResponse(message.content, { isFinal: !isStreaming })
        : null,
    [message.role, message.content, isStreaming]
  );

  const memoizedRoundSegments = useMemo(() => {
    if (message.role !== 'assistant' || !message.agentRounds?.length) return null;
    const map = new Map<string, ReturnType<typeof parseAssistantResponse>['segments']>();
    for (const round of message.agentRounds) {
      const txt = round.text?.trim();
      if (txt && !map.has(round.text!)) {
        map.set(round.text!, parseAssistantResponse(round.text!, { isFinal: true }).segments);
      }
    }
    return map;
  }, [message.role, message.agentRounds]);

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
        <div className="max-w-[85%] flex flex-col items-end space-y-1.5">
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {message.attachments.map((att) =>
                att.kind === 'image' && att.dataUrl ? (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => setLightboxImage({ src: att.dataUrl!, name: att.name, attachment: att })}
                    aria-label={`Inspect image ${att.name}`}
                    className="rounded-xl overflow-hidden border border-zinc-200/80 dark:border-white/[0.1] bg-[var(--surface-subtle)] hover:border-zinc-400 dark:hover:border-white/[0.2] transition-colors text-left"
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
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-subtle)] text-xs text-zinc-700 dark:text-zinc-300"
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
                    <span className="font-mono truncate max-w-[180px]">{att.name}</span>
                    {att.documentType && (
                      <>
                        <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
                        <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          {att.documentType.toUpperCase()}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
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
                <div className="self-end flex items-center gap-1.5">
                  {onEditImage &&
                    lightboxImage.attachment &&
                    lightboxImage.attachment.kind === 'image' &&
                    lightboxImage.attachment.mimeType !== 'image/svg+xml' && (
                      <button
                        type="button"
                        onClick={() => {
                          const att = lightboxImage.attachment!;
                          setLightboxImage(null);
                          onEditImage(att);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                        <span>Edit Image</span>
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setLightboxImage(null)}
                    aria-label="Close image preview"
                    className="p-1.5 rounded-lg bg-zinc-900/90 text-white hover:bg-zinc-800 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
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
              className="rounded-2xl border border-zinc-300 dark:border-white/[0.18] bg-[var(--surface-panel)] p-3.5 space-y-2.5 min-w-[280px] sm:min-w-[420px] shadow-lg"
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
              <div className="rounded-[20px] rounded-tr-md px-4 py-3 bg-[var(--surface-subtle)] dark:bg-[var(--surface-elevated)] border border-zinc-200/80 dark:border-white/[0.07] text-zinc-900 dark:text-zinc-100 text-[15px] leading-relaxed space-y-2">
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
                <div className="flex items-center justify-end gap-2">
                  {(onEditAndRegenerate || onForkFromMessage) && (
                    <div className="flex items-center gap-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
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
                  {versionInfo && versionInfo.total > 1 && onSwitchVersion && (
                    <div
                      data-testid="message-version-switcher"
                      className="inline-flex items-center gap-0.5 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] px-1 py-0.5 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300"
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
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const parsed = memoizedParsed ?? parseAssistantResponse(message.content, { isFinal: !isStreaming });
  const joinThinking = (...parts: Array<string | undefined | null>) =>
    parts.filter((part): part is string => Boolean(part && part.trim())).join('\n\n') || null;
  const thinkingText = joinThinking(message.thinking, parsed.thinking);
  const isThinkingNow = Boolean(isStreaming && (message.isThinking || parsed.isThinking));
  const allSteps = message.agentSteps || [];
  const rounds = message.agentRounds;
  const turnBlocks = message.deepResearchMode
    ? []
    : buildAgentTurnBlocks({
        rounds,
        steps: allSteps,
        currentContent: message.content,
        liveThinking: thinkingText || undefined,
        isThinkingNow,
        isStreaming,
      });
  const hasUnifiedActivity = turnBlocks.some((b) => b.kind === 'activity');

  const messageSources =
    message.sources && message.sources.length > 0
      ? message.sources
      : extractSourcesFromTurn(message.content, allSteps);

  return (
    <div
      id={`chat-msg-${message.id}`}
      className={`space-y-3 group scroll-mt-6 animate-msg-enter transition-all duration-300 ${
        highlighted ? 'rounded-2xl ring-2 ring-blue-500/60 bg-blue-500/5 p-2.5 -m-2.5' : ''
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-400 dark:text-zinc-500">
        {(() => {
          const familyMeta = getModelFamilyMeta(message.model);
          return (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                data-testid="message-model-monogram"
                title={familyMeta.family}
                className={`w-5 h-5 rounded-md border text-[9.5px] font-semibold tracking-tight inline-flex items-center justify-center shrink-0 ${familyMeta.badgeClass}`}
              >
                {familyMeta.monogram}
              </span>
              <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                {message.model || 'Ollama Model'}
              </span>
            </span>
          );
        })()}
        {message.routingMeta &&
          (message.routingMeta.targetModel !== message.routingMeta.activeModel ||
            message.routingMeta.wasAmbiguous) && (
            <>
              <span aria-hidden="true">·</span>
              <span
                data-testid="message-routing-meta"
                title={message.routingMeta.reason || undefined}
                className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums"
              >
                {message.routingMeta.resolution === 'user_selected'
                  ? `Tie resolved · ${message.routingMeta.task}`
                  : message.routingMeta.resolution === 'prefer_stronger'
                  ? `Tie → stronger (${message.routingMeta.task})`
                  : message.routingMeta.resolution === 'fallback_active'
                  ? 'Tie → kept active'
                  : `Routed (${message.routingMeta.task}${
                      typeof message.routingMeta.confidence === 'number'
                        ? ` · ${Math.round(message.routingMeta.confidence * 100)}%`
                        : ''
                    })`}
              </span>
            </>
          )}
        {message.thinkingDecision?.mode === 'auto' &&
          message.thinkingDecision.capabilityMode !== 'none' && (
            <>
              <span aria-hidden="true">·</span>
              <span
                data-testid="message-thinking-decision"
                title={[
                  message.thinkingDecision.reason,
                  message.thinkingDecision.source
                    ? `(${message.thinkingDecision.source.replace(/_/g, ' ')})`
                    : '',
                  typeof message.thinkingDecision.latencyMs === 'number' &&
                  message.thinkingDecision.latencyMs > 0
                    ? `${message.thinkingDecision.latencyMs}ms`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums bg-[var(--accent-soft)]/70 text-zinc-700 dark:text-zinc-200 border border-[var(--accent-border)]/50"
              >
                <Sparkles className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--accent-hex)' }} />
                <span>{formatThinkingDecisionLabel(message.thinkingDecision)}</span>
              </span>
            </>
          )}
        {isStreaming && (
          <>
            <span aria-hidden="true">·</span>
            <span
              className="inline-flex items-center gap-1.5 font-medium"
              style={{ color: 'var(--accent-hex)' }}
            >
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full animate-studio-breathe shrink-0"
                style={{ backgroundColor: 'var(--accent-hex)' }}
              />
              <span>{choosingThinking ? 'Choosing thinking depth…' : 'Generating'}</span>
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
        {!isStreaming && message.stats?.isDemo && (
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
        {!isStreaming && !message.stats?.isDemo && Boolean(message.stats?.evalCount) && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{message.stats?.evalCount} tokens</span>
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
        <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80">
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
                  className="w-full text-left flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-elevated)] hover:border-zinc-300 dark:hover:border-white/[0.16] text-xs transition-colors"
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
        const hasActiveDeepResearchTool = allSteps.some(
          (s) => s.status === 'running' || s.status === 'awaiting_approval'
        );
        const hasVisibleDeepResearchProse = Boolean(
          stripStepTags(message.content, { stripIncomplete: isStreaming }).trim()
        );
        return (
          <>
            <DeepResearchPanel
              rounds={rounds}
              steps={allSteps}
              liveThinking={thinkingText || undefined}
              liveContent={message.content}
              isThinkingNow={isThinkingNow}
              isStreaming={isStreaming}
              hasFinalContent={
                hasVisibleDeepResearchProse && !(isStreaming && hasActiveDeepResearchTool)
              }
            />
            {pendingApprovalSteps.length > 0 && (
              <AgentActivityTimeline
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
            className="absolute z-30 -translate-x-1/2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-200 text-[11px] leading-none font-medium shadow-lg dark:shadow-black/50 border border-zinc-200 dark:border-white/[0.12] hover:border-zinc-300 dark:hover:border-white/[0.2] hover:text-zinc-950 dark:hover:text-white hover:bg-[var(--surface-elevated)] transition-colors whitespace-nowrap"
          >
            <Quote className="w-3 h-3 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span>Quote</span>
          </button>
        )}

      {message.error && !message.interruption && (
        <ModelErrorRecoveryCard
          errorText={message.error}
          errorContext={errorProviderContext}
          messageId={message.id}
          canCompactContext={canCompactContext}
          onCompactAndRetry={onCompactAndRetry}
          onRegenerateMessage={onRegenerateMessage ? (id) => onRegenerateMessage(id) : undefined}
          onOpenSettings={onOpenSettings}
          onStartLlamaCpp={onStartLlamaCpp}
          startingLlamaCpp={startingLlamaCpp}
        />
      )}

      <div className="space-y-3">
        {(() => {
          const renderSegment = (
            seg: (typeof parsed.segments)[number],
            i: number,
            keyPrefix: string
          ) => {
          if (seg.kind === 'text') {
            return (
              <MarkdownRenderer
                key={`${keyPrefix}-text-${i}`}
                text={seg.text}
                theme={theme}
                sources={messageSources}
                isStreaming={isStreaming}
                onRunPythonCode={onRunPythonCode}
                onPreviewImage={(img) => setLightboxImage(img)}
                onOpenCodeInStudio={onOpenCodeInStudio}
              />
            );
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
                className={`group/art rounded-2xl border overflow-hidden transition-all duration-150 ${
                  isActive
                    ? 'border-[var(--accent-border)] bg-[var(--surface-panel)]'
                    : 'border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] hover:border-zinc-300 dark:hover:border-white/[0.16]'
                }`}
              >
                <div className="flex items-center justify-between gap-2.5 p-3">
                  <button
                    type="button"
                    onClick={() => onOpenArtifact(art)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {!art.isStreaming && art.content ? (
                      <div className="w-[76px] h-[50px] rounded-xl border border-zinc-200/80 dark:border-white/[0.08] overflow-hidden shrink-0">
                        <ArtifactPreviewThumbnail
                          compact
                          item={{
                            id: art.id,
                            title: art.title,
                            type: art.type,
                            language: art.language,
                            version: 1,
                            versionCount: 1,
                            updatedAt: message.createdAt || 0,
                            lineCount,
                            description: '',
                            sessionId: '',
                            sessionTitle: '',
                            pinned: false,
                            artifact: art,
                          }}
                        />
                      </div>
                    ) : (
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
                    )}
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
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80 overflow-hidden"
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
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80 overflow-hidden"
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
                  <div className="border-t border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-canvas)] px-3 py-2 font-mono text-[11.5px] leading-5 max-h-48 overflow-auto space-y-2">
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
                className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80 overflow-hidden"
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
          };

          if (message.deepResearchMode) {
            if (
              isStreaming &&
              allSteps.some((s) => s.status === 'running' || s.status === 'awaiting_approval')
            ) {
              return null;
            }
            return parsed.segments.map((seg, i) => renderSegment(seg, i, 'dr'));
          }

          return turnBlocks.map((block) => {
            if (block.kind === 'activity') {
              return (
                <AgentActivityTimeline
                  key={block.id}
                  entries={block.entries}
                  isThinkingNow={Boolean(isThinkingNow && block.isActiveGroup)}
                  isStreaming={Boolean(isStreaming && block.isActiveGroup)}
                  hasFinalContent={Boolean(message.content.trim())}
                  theme={theme}
                  onApproveCommand={onApproveCommand}
                  onAnswerClarification={onAnswerClarification}
                  onOpenFilePath={onOpenFilePath}
                  onOpenArtifactById={onOpenArtifactById}
                />
              );
            }
            const blockSegments = block.isCurrent
              ? parsed.segments
              : memoizedRoundSegments?.get(block.text) ??
                parseAssistantResponse(block.text, { isFinal: true }).segments;
            return (
              <div key={block.id} data-testid={`turn-content-${block.id}`} className="space-y-3">
                {blockSegments.map((seg, i) => renderSegment(seg, i, block.id))}
              </div>
            );
          });
        })()}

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
          !message.deepResearchMode &&
          !hasUnifiedActivity &&
          !isThinkingNow &&
          !parsed.segments.some(
            (seg) =>
              (seg.kind === 'text' && Boolean(seg.text.trim())) ||
              (seg.kind === 'artifact' && seg.artifact.isStreaming) ||
              (seg.kind === 'file' && seg.file.isStreaming) ||
              (seg.kind === 'patch' && seg.patch.isStreaming) ||
              (seg.kind === 'memory' && seg.memory.isStreaming) ||
              (seg.kind === 'plan' && seg.plan.isStreaming)
          ) &&
          !allSteps.some((s) => s.status === 'running' || s.status === 'awaiting_approval') && (
            <LiveStreamStatus label="Waiting for model response or tool call..." />
          )}
      </div>
      </div>

      {message.interruption && !isStreaming && (() => {
        const info = message.interruption;
        const isWarning =
          info.kind === 'stopped' || info.kind === 'length' || info.kind === 'max_steps';
        const classified = classifyStreamInterruptionRecovery(info, errorProviderContext);
        return (
          <ModelErrorRecoveryCard
            classified={classified}
            errorContext={errorProviderContext}
            messageId={message.id}
            testId="stream-interruption-notice"
            roleOverride={isWarning ? 'status' : 'alert'}
            isWarningOverride={
              isWarning ||
              classified.kind === 'context_limit' ||
              classified.kind === 'stall' ||
              classified.kind === 'loading' ||
              classified.kind === 'offline'
            }
            canCompactContext={canCompactContext}
            onCompactAndRetry={onCompactAndRetry}
            onRegenerateMessage={onRegenerateMessage ? (id) => onRegenerateMessage(id) : undefined}
            onOpenSettings={onOpenSettings}
            onStartLlamaCpp={onStartLlamaCpp}
            startingLlamaCpp={startingLlamaCpp}
          />
        );
      })()}
      {(() => {
        const chessboards = (message.agentSteps || [])
          .filter((step) => step.status === 'completed' && step.chessboard)
          .map((step) => ({ id: step.id, data: step.chessboard! }));
        if (chessboards.length === 0) return null;
        return (
          <div
            data-testid="message-chessboards"
            className={
              chessboards.length === 1
                ? 'space-y-3'
                : 'grid grid-cols-1 lg:grid-cols-2 gap-3'
            }
          >
            {chessboards.map(({ id, data }) => (
              <ChessboardCard key={id} data={data} compact={chessboards.length > 1} />
            ))}
          </div>
        );
      })()}
      {(() => {
        // Collect artifacts created/updated/patched by this assistant turn (explicit artifactRefs + tool steps)
        // excluding any already rendered inline as <artifact> segments inside the message body.
        const inlineIds = new Set(parsed.artifacts.map((a) => a.id));
        const seen = new Set<string>();
        const cards: Array<{
          id: string;
          title: string;
          type: ParsedArtifact['type'];
          language?: string;
          version?: number;
          lineCount?: number;
          actionLabel?: string;
          resolvedArtifact?: ParsedArtifact;
        }> = [];

        const pushRef = (
          rawId: string,
          fallbackTitle: string,
          fallbackType: ParsedArtifact['type'],
          fallbackLang?: string,
          version?: number,
          action?: 'created' | 'updated' | 'patched'
        ) => {
          const cleanId = rawId.trim();
          if (!cleanId || inlineIds.has(cleanId) || seen.has(cleanId)) return;
          seen.add(cleanId);
          const versions = appliedArtifacts[cleanId];
          const latest = versions && versions.length > 0 ? versions[versions.length - 1] : null;
          const art = latest?.artifact;
          cards.push({
            id: art?.id || cleanId,
            title: art?.title || fallbackTitle || cleanId,
            type: art?.type || fallbackType,
            language: art?.language || fallbackLang,
            version: latest?.version ?? version,
            lineCount: art?.content ? art.content.split('\n').length : undefined,
            actionLabel:
              action === 'patched' ? 'Patched' : action === 'updated' ? 'Updated' : 'Created',
            resolvedArtifact: art,
          });
        };

        for (const ref of message.artifactRefs || []) {
          pushRef(ref.id, ref.title, ref.type, ref.language, ref.version, ref.action);
        }

        // Fallback for older history turns or tool-driven turns before artifactRefs were persisted
        for (const step of message.agentSteps || []) {
          if (step.status !== 'completed') continue;
          if (step.name !== 'write_artifact' && step.name !== 'patch_artifact') continue;
          const outMatch = (step.output || '').match(/\(id:\s*([^,)]+)/i);
          const argId = String(
            outMatch?.[1] || step.arguments.id || step.arguments.artifact || step.arguments.artifact_id || ''
          ).trim();
          const titleArg = String(step.arguments.title || '').trim();
          // Resolve by id or title against appliedArtifacts if available
          let resolvedKey = argId;
          if (!resolvedKey && titleArg) {
            const matchEntry = Object.entries(appliedArtifacts).find(([, list]) => {
              const latest = list[list.length - 1];
              return latest?.artifact?.title?.trim().toLowerCase() === titleArg.toLowerCase();
            });
            if (matchEntry) resolvedKey = matchEntry[0];
          }
          if (!resolvedKey) continue;
          const rawType = String(step.arguments.type || 'code').toLowerCase() as ParsedArtifact['type'];
          pushRef(
            resolvedKey,
            titleArg || resolvedKey,
            rawType,
            typeof step.arguments.language === 'string' ? step.arguments.language : undefined,
            undefined,
            step.name === 'patch_artifact' ? 'patched' : 'created'
          );
        }

        if (cards.length === 0) return null;

        return (
          <div
            data-testid="message-attached-artifacts"
            className="space-y-2"
          >
            {cards.map((card) => {
              const isActive = activeArtifactId === card.id;
              const isDoc =
                card.type === 'latex' || card.type === 'document' || card.type === 'markdown';
              const typeLabel =
                card.type === 'react'
                  ? 'React Component'
                  : card.type === 'latex'
                  ? 'LaTeX Document'
                  : card.type === 'document'
                  ? 'Printable Document'
                  : card.type === 'code' && card.language
                  ? `${card.language.toUpperCase()} Code`
                  : card.type.toUpperCase();

              return (
                <button
                  key={card.id}
                  type="button"
                  data-testid={`message-artifact-card-${card.id}`}
                  onClick={() => {
                    if (card.resolvedArtifact) {
                      onOpenArtifact(card.resolvedArtifact);
                    } else {
                      onOpenArtifactById?.(card.id);
                    }
                  }}
                  className={`group/art w-full flex items-center justify-between gap-3 p-2.5 pr-3.5 rounded-2xl border text-left transition-all duration-150 hover:-translate-y-0.5 cursor-pointer ${
                    isActive
                      ? 'border-[var(--accent-border)] bg-[var(--surface-panel)]'
                      : 'border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] hover:border-zinc-300 dark:hover:border-white/[0.16]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {card.resolvedArtifact ? (
                      <div className="w-[82px] h-[54px] rounded-xl border border-zinc-200/80 dark:border-white/[0.08] overflow-hidden shrink-0">
                        <ArtifactPreviewThumbnail
                          compact
                          item={{
                            id: card.id,
                            title: card.title,
                            type: card.type,
                            language: card.language || card.resolvedArtifact.language,
                            version: card.version || 1,
                            versionCount: 1,
                            updatedAt: message.createdAt || 0,
                            lineCount: card.lineCount || 0,
                            description: '',
                            sessionId: '',
                            sessionTitle: '',
                            pinned: false,
                            artifact: card.resolvedArtifact,
                          }}
                        />
                      </div>
                    ) : (
                      <div
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                          isActive
                            ? 'bg-white dark:bg-white/[0.1] border-zinc-200 dark:border-white/[0.14]'
                            : 'bg-zinc-100 dark:bg-white/[0.06] border-zinc-200/70 dark:border-white/[0.08]'
                        }`}
                      >
                        {isDoc ? (
                          <FileText className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
                        ) : (
                          <Layers className="w-4 h-4 text-zinc-600 dark:text-zinc-300" />
                        )}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {card.title}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400 font-mono tabular-nums truncate">
                        <span>{typeLabel}</span>
                        {card.version ? (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>v{card.version}</span>
                          </>
                        ) : null}
                        {card.lineCount ? (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>
                              {card.lineCount} {card.lineCount === 1 ? 'line' : 'lines'}
                            </span>
                          </>
                        ) : null}
                        {card.actionLabel && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{card.actionLabel}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 whitespace-nowrap shrink-0">
                    {isActive ? 'Viewing' : 'Open Studio'}
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </span>
                </button>
              );
            })}
          </div>
        );
      })()}

      {message.attachments && message.attachments.length > 0 && (
        <AssistantAttachmentList
          attachments={message.attachments}
          appliedFiles={appliedFiles}
          onOpenFilePath={onOpenFilePath}
          onPreviewImage={(img) => setLightboxImage(img)}
          onEditImage={onEditImage}
        />
      )}
      {!isStreaming && message.workspaceBefore && message.workspaceAfter && (() => {
        const turnDiffs = diffWorkspaceSnapshots(message.workspaceBefore, message.workspaceAfter);
        if (turnDiffs.length === 0) return null;
        const summary = summarizeWorkspaceDiff(turnDiffs);
        return (
          <div
            data-testid="turn-checkpoint-bar"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80 px-3.5 py-2.5 text-xs"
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
          className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)]/80 overflow-hidden"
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
                  className="group/src flex items-start justify-between gap-2 px-3 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-elevated)] hover:border-zinc-300 dark:hover:border-white/[0.16] transition-colors min-w-0"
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
                className="inline-flex items-center gap-0.5 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] px-1 py-0.5 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300"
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
                regenMenuOpen || exportMenuOpen
                  ? 'opacity-100'
                  : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-within:opacity-100'
              }`}
            >
              {plainProse && (
                <button
                  type="button"
                  data-testid="assistant-copy-btn"
                  onClick={() => {
                    navigator.clipboard.writeText(plainProse).catch(() => {});
                    setCopiedReply(true);
                    setTimeout(() => setCopiedReply(false), 1500);
                  }}
                  aria-label="Copy response"
                  className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedReply ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                  {copiedReply ? 'Copied' : 'Copy'}
                </button>
              )}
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
                    className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
                    onClick={() => {
                      setExportMenuOpen(false);
                      setRegenMenuOpen((v) => !v);
                    }}
                    className={`ml-0.5 p-0.5 rounded transition-colors cursor-pointer ${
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
                      className="absolute left-0 bottom-full mb-1.5 z-30 w-60 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5"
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
                            className="w-full px-3 py-1.5 text-left hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2.5 transition-colors cursor-pointer"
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
                                className="w-full px-3 py-1.5 text-left text-xs font-mono text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] truncate cursor-pointer"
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
                  className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <GitBranch className="w-3 h-3" />
                  Branch
                </button>
              )}
              {plainProse && (
                <>
                  {onToggleSpeakMessage && (
                    <button
                      type="button"
                      data-testid="assistant-tts-btn"
                      onClick={() => onToggleSpeakMessage(message.id, plainProse)}
                      aria-pressed={speakingMessageId === message.id}
                      aria-label={
                        speakingMessageId === message.id
                          ? 'Stop reading response'
                          : 'Read response aloud'
                      }
                      className={`inline-flex items-center gap-1 text-[11.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        speakingMessageId === message.id
                          ? 'text-sky-600 dark:text-sky-400 font-medium'
                          : 'text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                      }`}
                    >
                      {speakingMessageId === message.id ? (
                        <StopCircle className="w-3 h-3" />
                      ) : (
                        <Volume2 className="w-3 h-3" />
                      )}
                      {speakingMessageId === message.id ? 'Stop' : 'Listen'}
                    </button>
                  )}

                  <div ref={exportMenuRef} className="relative inline-flex items-center">
                    <button
                      type="button"
                      data-testid="message-export-menu-btn"
                      aria-haspopup="menu"
                      aria-expanded={exportMenuOpen}
                      aria-label="Export response"
                      onClick={() => {
                        setRegenMenuOpen(false);
                        setExportMenuOpen((v) => !v);
                      }}
                      className={`inline-flex items-center gap-1 text-[11.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        exportMenuOpen
                          ? 'text-zinc-800 dark:text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                      }`}
                    >
                      <FileDown className="w-3 h-3" />
                      Export
                      <ChevronDown
                        className={`w-3 h-3 transition-transform duration-150 ${
                          exportMenuOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    {exportMenuOpen && (
                      <div
                        role="menu"
                        aria-label="Export response"
                        data-testid="message-export-menu"
                        className="absolute left-0 bottom-full mb-1.5 z-30 w-44 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="message-export-pdf-btn"
                          onClick={() => {
                            setExportMenuOpen(false);
                            void downloadPdfDocument(replyDoc);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <FileDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          Download PDF
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="message-export-docx-btn"
                          onClick={() => {
                            setExportMenuOpen(false);
                            downloadDocxDocument(replyDoc);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          Word (.docx)
                        </button>
                        <div className="my-1 border-t border-zinc-200/80 dark:border-white/[0.07]" />
                        <button
                          type="button"
                          role="menuitem"
                          data-testid="message-export-print-btn"
                          onClick={() => {
                            setExportMenuOpen(false);
                            printDocument(replyDoc);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          Print
                        </button>
                      </div>
                    )}
                  </div>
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
                    className="text-left px-3.5 py-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-white/[0.03] hover:bg-zinc-50 dark:hover:bg-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.16] text-[13px] leading-snug text-zinc-700 dark:text-zinc-200 transition-all"
                  >
                    <InlineMarkdownText text={suggestion} />
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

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
            <div className="self-end flex items-center gap-1.5">
              {onEditImage &&
                lightboxImage.attachment &&
                lightboxImage.attachment.kind === 'image' &&
                lightboxImage.attachment.mimeType !== 'image/svg+xml' && (
                  <button
                    type="button"
                    onClick={() => {
                      const att = lightboxImage.attachment!;
                      setLightboxImage(null);
                      onEditImage(att);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white text-zinc-950 text-xs font-medium hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Edit Image</span>
                  </button>
                )}
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close image preview"
                className="p-1.5 rounded-lg bg-zinc-900/90 text-white hover:bg-zinc-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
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
    </div>
  );
};

export const ChatMessageCard: React.FC<ChatMessageCardProps> = React.memo((props) => (
  <ErrorBoundary name="This message" resetKey={props.message}>
    <MessageCardContent {...props} />
  </ErrorBoundary>
));
ChatMessageCard.displayName = 'ChatMessageCard';
