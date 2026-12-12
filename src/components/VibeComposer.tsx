import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  BookMarked,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Command,
  Compass,
  CornerDownRight,
  FileText,
  FolderUp,
  Gauge,
  Globe,
  Image as ImageIcon,
  ListPlus,
  Mic,
  MicOff,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Quote,
  ShieldCheck,
  Sliders,
  Square,
  X,
} from 'lucide-react';
import type {
  ModelProfile,
  OllamaModelInfo,
  QuotedExcerpt,
  SkillEntry,
  UploadedAttachment,
  WorkspaceFile,
} from '../types/harness';
import type { QueuedPrompt } from '../utils/promptQueue';
import type { ContextBudgetSnapshot } from '../utils/contextBudget';
import { estimateTokens } from '../utils/harnessParser';
import { formatBytes } from '../utils/workspaceTree';

interface VibeComposerProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  attachments: UploadedAttachment[];
  onRemoveAttachment: (id: string) => void;
  quotes?: QuotedExcerpt[];
  onRemoveQuote?: (id: string) => void;
  quoteFocusNonce?: number;
  onUploadFiles: (files: FileList) => void;
  workspaceFiles: Record<string, WorkspaceFile>;
  onAttachWorkspaceFile: (file: WorkspaceFile) => void;
  models: OllamaModelInfo[];
  selectedModel: string;
  onSelectModel: (model: string) => void;
  isStreaming: boolean;
  onSubmit: (overridePrompt?: string) => void;
  onStop: () => void;
  numCtx: number;
  hasActiveArtifact: boolean;
  hideRefinements?: boolean;
  demoMode: boolean;
  agentMode: boolean;
  onToggleAgentMode: () => void;
  planMode?: boolean;
  onTogglePlanMode?: () => void;
  deepResearchMode?: boolean;
  onToggleDeepResearchMode?: () => void;
  contextBudget?: ContextBudgetSnapshot | null;
  thinkingSupported: boolean;
  visionSupported?: boolean;
  thinkEnabled: boolean;
  onToggleThinkEnabled: () => void;
  onOpenCommandPalette?: () => void;
  onFetchUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  profiles?: ModelProfile[];
  activeProfileId?: string;
  onSelectProfile?: (profileId: string) => void;
  uploadFeedback?: { status: 'extracting' | 'error'; message: string } | null;
  skills?: SkillEntry[];
  onOpenSkills?: () => void;
  autoVerifyEnabled?: boolean;
  autoVerifyCommand?: string;
  onToggleAutoVerify?: () => void;
  queuedPrompts?: QueuedPrompt[];
  queuePaused?: boolean;
  onQueuePrompt?: () => void;
  onSteerPrompt?: () => void;
  onToggleQueuedPromptMode?: (id: string) => void;
  onRemoveQueuedPrompt?: (id: string) => void;
  onEditQueuedPrompt?: (id: string) => void;
  onMoveQueuedPromptUp?: (id: string) => void;
  onMoveQueuedPromptDown?: (id: string) => void;
  onToggleQueuePause?: () => void;
  onClearQueue?: () => void;
  onRunNextQueued?: () => void;
}

const VIBE_REFINEMENTS = [
  'Add filters & theme',
  'Refine spacing',
  'Keyboard shortcuts',
  'Mobile layout',
];

export const VibeComposer: React.FC<VibeComposerProps> = ({
  prompt,
  onPromptChange,
  attachments,
  onRemoveAttachment,
  quotes = [],
  onRemoveQuote,
  quoteFocusNonce = 0,
  onUploadFiles,
  workspaceFiles,
  onAttachWorkspaceFile,
  models,
  selectedModel,
  onSelectModel,
  isStreaming,
  onSubmit,
  onStop,
  numCtx,
  hasActiveArtifact,
  hideRefinements = false,
  demoMode,
  agentMode,
  onToggleAgentMode,
  planMode = false,
  onTogglePlanMode,
  deepResearchMode = false,
  onToggleDeepResearchMode,
  contextBudget = null,
  thinkingSupported,
  visionSupported,
  thinkEnabled,
  onToggleThinkEnabled,
  onOpenCommandPalette,
  onFetchUrl,
  profiles = [],
  activeProfileId = 'standard',
  onSelectProfile,
  uploadFeedback = null,
  skills = [],
  onOpenSkills,
  autoVerifyEnabled = false,
  autoVerifyCommand = '',
  onToggleAutoVerify,
  queuedPrompts = [],
  queuePaused = false,
  onQueuePrompt,
  onSteerPrompt,
  onToggleQueuedPromptMode,
  onRemoveQueuedPrompt,
  onEditQueuedPrompt,
  onMoveQueuedPromptUp,
  onMoveQueuedPromptDown,
  onToggleQueuePause,
  onClearQueue,
  onRunNextQueued,
}) => {
  const [dragging, setDragging] = useState(false);
  const [urlBarOpen, setUrlBarOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [budgetMenuOpen, setBudgetMenuOpen] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [dictationInterim, setDictationInterim] = useState('');
  const [dictationError, setDictationError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const budgetMenuRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{
    stop: () => void;
    abort?: () => void;
  } | null>(null);
  const promptLatestRef = useRef(prompt);
  promptLatestRef.current = prompt;

  const stopDictation = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    setDictating(false);
    setDictationInterim('');
  };

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
        } catch {
          // ignore cleanup errors
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  const handleToggleDictation = () => {
    setDictationError(null);
    if (dictating) {
      stopDictation();
      return;
    }

    type SpeechRecognitionLike = {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult: ((event: {
        resultIndex: number;
        results: ArrayLike<{
          isFinal: boolean;
          0: { transcript: string };
        }>;
      }) => void) | null;
      onerror: ((event: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
      abort: () => void;
    };

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) {
      setDictationError('Voice dictation is not supported in this browser.');
      return;
    }

    try {
      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';

      recognition.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res?.[0]?.transcript || '';
          if (res.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        setDictationInterim(interimChunk.trim());
        if (finalChunk.trim()) {
          const current = promptLatestRef.current;
          const spacer = current && !/\s$/.test(current) ? ' ' : '';
          onPromptChange(`${current}${spacer}${finalChunk.trim()}`);
        }
      };

      recognition.onerror = (event) => {
        const code = event?.error || 'error';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setDictationError('Microphone access was denied.');
        } else if (code !== 'aborted' && code !== 'no-speech') {
          setDictationError(`Voice dictation error (${code}).`);
        }
        setDictating(false);
        setDictationInterim('');
        recognitionRef.current = null;
      };

      recognition.onend = () => {
        setDictating(false);
        setDictationInterim('');
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      setDictating(true);
      recognition.start();
      textareaRef.current?.focus();
    } catch {
      setDictationError('Could not start voice dictation.');
      setDictating(false);
      recognitionRef.current = null;
    }
  };

  const activeProfileObj = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0],
    [profiles, activeProfileId]
  );

  useEffect(() => {
    if (!profileMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProfileMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!budgetMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (budgetMenuRef.current && !budgetMenuRef.current.contains(e.target as Node)) {
        setBudgetMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBudgetMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [budgetMenuOpen]);

  // @file or @url mention autocomplete detection
  const rawMention = useMemo(() => {
    const match = prompt.match(/(?:^|\s)@([^\s]*)$/);
    return match ? match[1] : null;
  }, [prompt]);

  const mentionQuery = rawMention !== null ? rawMention.toLowerCase() : null;
  const mentionUrlCandidate =
    rawMention && /^https?:\/\/[^\s]+$/i.test(rawMention) ? rawMention : null;

  const mentionMatches = useMemo(() => {
    if (mentionQuery === null || mentionUrlCandidate) return [];
    return Object.values(workspaceFiles)
      .filter((f) => f.path.toLowerCase().includes(mentionQuery))
      .slice(0, 6);
  }, [mentionQuery, mentionUrlCandidate, workspaceFiles]);

  // /skill slash autocomplete detection
  const rawSlashSkill = useMemo(() => {
    const match = prompt.match(/(?:^|\s)\/([a-z0-9-]*)$/i);
    return match ? match[1].toLowerCase() : null;
  }, [prompt]);

  const slashSkillMatches = useMemo(() => {
    if (rawSlashSkill === null) return [];
    const enabled = skills.filter((s) => s.enabled);
    return enabled
      .filter(
        (s) =>
          !rawSlashSkill ||
          s.slug.toLowerCase().includes(rawSlashSkill) ||
          s.name.toLowerCase().includes(rawSlashSkill)
      )
      .slice(0, 6);
  }, [rawSlashSkill, skills]);

  const hasImageAttachment = attachments.some((a) => a.kind === 'image');
  const selectedModelInfo = models.find((m) => m.name === selectedModel);
  const visionModels = useMemo(
    () => models.filter((m) => m.isVision && m.name !== selectedModel),
    [models, selectedModel]
  );
  const selectedSupportsVision =
    typeof visionSupported === 'boolean' ? visionSupported : Boolean(selectedModelInfo?.isVision);
  const showVisionWarning =
    hasImageAttachment && Boolean(selectedModelInfo) && !selectedSupportsVision;

  const promptTokenCount = useMemo(() => {
    let total = estimateTokens(prompt);
    for (const q of quotes) {
      total += estimateTokens(q.text);
    }
    for (const att of attachments) {
      if (att.kind === 'text' && att.textContent) {
        total += estimateTokens(att.textContent);
      } else if (att.kind === 'image') {
        total += 512;
      }
    }
    return total;
  }, [prompt, quotes, attachments]);

  useEffect(() => {
    if (quoteFocusNonce > 0) {
      textareaRef.current?.focus();
    }
  }, [quoteFocusNonce]);

  const handleSelectMention = (file: WorkspaceFile) => {
    onAttachWorkspaceFile(file);
    const cleaned = prompt.replace(/(?:^|\s)@[^\s]*$/, (m) => (m.startsWith(' ') ? ' ' : ''));
    onPromptChange(cleaned);
    textareaRef.current?.focus();
  };

  const handleSelectSlashSkill = (skill: SkillEntry) => {
    const replaced = prompt.replace(/(?:^|\s)\/[a-z0-9-]*$/i, (m) =>
      m.startsWith(' ') ? ` /${skill.slug} ` : `/${skill.slug} `
    );
    onPromptChange(replaced);
    textareaRef.current?.focus();
  };

  const handleSubmitFetchUrl = async (targetUrl?: string) => {
    if (!onFetchUrl || fetchingUrl) return;
    const candidate = (targetUrl ?? urlDraft).trim();
    if (!candidate) return;
    setFetchingUrl(true);
    setUrlError(null);
    const res = await onFetchUrl(candidate);
    setFetchingUrl(false);
    if (res.ok) {
      setUrlDraft('');
      setUrlBarOpen(false);
      if (targetUrl) {
        const cleaned = prompt.replace(/(?:^|\s)@[^\s]*$/, (m) => (m.startsWith(' ') ? ' ' : ''));
        onPromptChange(cleaned);
      }
      textareaRef.current?.focus();
    } else {
      setUrlError(res.error || 'Failed to fetch URL');
      setUrlBarOpen(true);
      if (targetUrl) setUrlDraft(targetUrl);
    }
  };

  const hasDraftInput = Boolean(prompt.trim() || attachments.length > 0 || quotes.length > 0);
  const canLiveSteer = !demoMode && agentMode;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!hasDraftInput) return;
      if (dictating) stopDictation();
      if (isStreaming) {
        if ((e.metaKey || e.ctrlKey) && canLiveSteer && onSteerPrompt) {
          onSteerPrompt();
        } else {
          onQueuePrompt?.();
        }
      } else {
        onSubmit();
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      onUploadFiles(items);
    }
  };

  const showRefinements = hasActiveArtifact && !hideRefinements && !isStreaming;

  return (
    <div className="space-y-2">
      {queuedPrompts.length > 0 && (
        <div
          data-testid="prompt-queue-tray"
          className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-[#16161A] overflow-hidden"
        >
          <div className="px-3.5 py-2 flex items-center justify-between gap-2 border-b border-zinc-200/70 dark:border-white/[0.06]">
            <div className="flex items-center gap-2 min-w-0">
              <ListPlus className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
              <span className="text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200 whitespace-nowrap">
                Queued ({queuedPrompts.length})
              </span>
              <span className="text-[11px] text-zinc-400 dark:text-zinc-500 truncate">
                {queuePaused
                  ? 'Paused'
                  : isStreaming
                  ? canLiveSteer && queuedPrompts.some((q) => q.mode === 'steer')
                    ? 'Steers next step · queues remaining'
                    : 'Runs automatically next'
                  : 'Ready to run'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {onToggleQueuePause && (
                <button
                  type="button"
                  data-testid="queue-toggle-pause-btn"
                  onClick={onToggleQueuePause}
                  aria-label={queuePaused ? 'Resume queued prompts' : 'Pause queued prompts'}
                  title={queuePaused ? 'Resume auto-drain' : 'Pause auto-drain'}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                    queuePaused
                      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300 hover:bg-amber-500/25'
                      : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {queuePaused ? (
                    <>
                      <Play className="w-2.5 h-2.5 fill-current" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="w-2.5 h-2.5" />
                      Pause
                    </>
                  )}
                </button>
              )}
              {!isStreaming && onRunNextQueued && (
                <button
                  type="button"
                  data-testid="queue-run-next-btn"
                  onClick={onRunNextQueued}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-[11px] font-medium transition-colors whitespace-nowrap"
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                  Run next
                </button>
              )}
              {onClearQueue && (
                <button
                  type="button"
                  data-testid="queue-clear-btn"
                  onClick={onClearQueue}
                  className="px-1.5 py-0.5 rounded-lg text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="max-h-36 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-white/[0.05]">
            {queuedPrompts.map((item, idx) => {
              const label =
                item.text ||
                (item.quotes.length > 0
                  ? `Quoted excerpt (${item.quotes.length})`
                  : `${item.attachments.length} attachment${item.attachments.length === 1 ? '' : 's'}`);
              const isSteer = item.mode === 'steer';
              return (
                <div
                  key={item.id}
                  data-testid="queued-prompt-item"
                  data-queue-mode={isSteer ? 'steer' : 'queue'}
                  className="px-3.5 py-2 flex items-center gap-2 text-xs hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors"
                >
                  <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums w-4 shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="flex-1 min-w-0 truncate text-zinc-700 dark:text-zinc-200">
                    {label}
                  </span>
                  {canLiveSteer && onToggleQueuedPromptMode ? (
                    <button
                      type="button"
                      data-testid="queue-toggle-mode-btn"
                      onClick={() => onToggleQueuedPromptMode(item.id)}
                      aria-label={
                        isSteer
                          ? 'Switch to run after current response'
                          : 'Switch to steer running agent on next step'
                      }
                      title={
                        isSteer
                          ? 'Injects on next agent step (click to run after finish instead)'
                          : 'Runs after finish (click to steer active agent on next step)'
                      }
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors shrink-0 ${
                        isSteer
                          ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:bg-blue-500/20'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      {isSteer && <CornerDownRight className="w-2.5 h-2.5 shrink-0" />}
                      {isSteer ? 'next step' : 'after run'}
                    </button>
                  ) : canLiveSteer && isSteer ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono text-blue-600 dark:text-blue-400 shrink-0">
                      <CornerDownRight className="w-2.5 h-2.5 shrink-0" />
                      next step
                    </span>
                  ) : null}
                  {(item.attachments.length > 0 || item.quotes.length > 0) && (
                    <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0">
                      {[
                        item.attachments.length > 0 ? `${item.attachments.length}f` : '',
                        item.quotes.length > 0 ? `${item.quotes.length}q` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                  <div className="flex items-center gap-0.5 shrink-0">
                    {idx > 0 && onMoveQueuedPromptUp && (
                      <button
                        type="button"
                        onClick={() => onMoveQueuedPromptUp(item.id)}
                        aria-label="Move queued prompt up"
                        title="Move up"
                        className="p-1 rounded text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                      >
                        <ChevronUp className="w-3 h-3" />
                      </button>
                    )}
                    {idx < queuedPrompts.length - 1 && onMoveQueuedPromptDown && (
                      <button
                        type="button"
                        onClick={() => onMoveQueuedPromptDown(item.id)}
                        aria-label="Move queued prompt down"
                        title="Move down"
                        className="p-1 rounded text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                      >
                        <ChevronDown className="w-3 h-3" />
                      </button>
                    )}
                    {onEditQueuedPrompt && (
                      <button
                        type="button"
                        onClick={() => onEditQueuedPrompt(item.id)}
                        aria-label="Edit queued prompt"
                        title="Move back to input to edit"
                        className="p-1 rounded text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                    {onRemoveQueuedPrompt && (
                      <button
                        type="button"
                        onClick={() => onRemoveQueuedPrompt(item.id)}
                        aria-label="Remove queued prompt"
                        title="Remove from queue"
                        className="p-1 rounded text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showRefinements && (
        <div className="flex flex-wrap items-center gap-1.5">
          {VIBE_REFINEMENTS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => onSubmit(chip)}
              className="px-3 py-1 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-white dark:bg-white/[0.03] hover:bg-zinc-50 dark:hover:bg-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.15] text-xs text-zinc-600 dark:text-zinc-300 transition-colors whitespace-nowrap shrink-0"
            >
              {chip}
            </button>
          ))}
        </div>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onUploadFiles(e.dataTransfer.files);
          }
        }}
        className={`relative rounded-[22px] border transition-all bg-white dark:bg-[#18181B] shadow-lg shadow-black/[0.04] dark:shadow-2xl dark:shadow-black/40 ${
          dragging
            ? 'border-blue-500 ring-2 ring-blue-500/20'
            : 'border-zinc-200/90 dark:border-white/[0.1] focus-within:border-zinc-400/80 dark:focus-within:border-white/[0.2]'
        }`}
      >
        {/* @ Mention Autocomplete Menu (files or @url) */}
        {(mentionMatches.length > 0 || (mentionUrlCandidate && onFetchUrl)) && (
          <div className="absolute bottom-full left-3 mb-2 w-80 max-w-[90vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5 z-30">
            {mentionUrlCandidate && onFetchUrl ? (
              <button
                type="button"
                disabled={fetchingUrl}
                onClick={() => handleSubmitFetchUrl(mentionUrlCandidate)}
                className="w-full px-3 py-2 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center gap-2"
              >
                <Globe className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                <span className="truncate font-mono">
                  {fetchingUrl ? 'Fetching...' : `Fetch & attach ${mentionUrlCandidate}`}
                </span>
              </button>
            ) : (
              <>
                <div className="px-3 py-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  Attach workspace file
                </div>
                {mentionMatches.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => handleSelectMention(f)}
                    className="w-full px-3 py-1.5 text-left text-xs font-mono text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2"
                  >
                    <span className="truncate">{f.path}</span>
                    <span className="text-[11px] text-zinc-400 shrink-0">
                      {f.content.split('\n').length}L
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {/* / Skill Slash Command Autocomplete Menu */}
        {slashSkillMatches.length > 0 && mentionMatches.length === 0 && !mentionUrlCandidate && (
          <div
            data-testid="composer-skill-menu"
            className="absolute bottom-full left-3 mb-2 w-96 max-w-[90vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5 z-30"
          >
            <div className="px-3.5 py-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
              <span>Invoke Skill</span>
              {onOpenSkills && (
                <button
                  type="button"
                  onClick={onOpenSkills}
                  className="text-blue-500 hover:underline"
                >
                  Manage
                </button>
              )}
            </div>
            {slashSkillMatches.map((skill) => (
              <button
                key={skill.id}
                type="button"
                data-testid={`composer-skill-option-${skill.slug}`}
                onClick={() => handleSelectSlashSkill(skill)}
                className="w-full px-3.5 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-start gap-2"
              >
                <BookMarked className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                      /{skill.slug}
                    </span>
                    <span className="text-zinc-600 dark:text-zinc-300 truncate">
                      {skill.name}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {skill.description}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Inline Fetch URL Bar */}
        {urlBarOpen && onFetchUrl && (
          <div className="px-4 pt-3 pb-2 border-b border-zinc-200/70 dark:border-white/[0.06] space-y-1.5">
            <div className="flex items-center gap-2">
              <Globe className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <input
                type="url"
                aria-label="Documentation URL to fetch"
                value={urlDraft}
                onChange={(e) => {
                  setUrlDraft(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmitFetchUrl();
                  } else if (e.key === 'Escape') {
                    setUrlBarOpen(false);
                    setUrlError(null);
                  }
                }}
                placeholder="https://docs.example.com/api (converted to Markdown)"
                className="flex-1 px-2.5 py-1 text-xs font-mono bg-zinc-50 dark:bg-[#111113] border border-zinc-200 dark:border-white/[0.1] rounded-lg text-zinc-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={fetchingUrl || !urlDraft.trim()}
                onClick={() => handleSubmitFetchUrl()}
                className="px-3 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 whitespace-nowrap shrink-0"
              >
                {fetchingUrl ? 'Fetching...' : 'Fetch'}
              </button>
              <button
                type="button"
                aria-label="Close URL fetcher"
                onClick={() => {
                  setUrlBarOpen(false);
                  setUrlError(null);
                }}
                className="p-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-white rounded-lg"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {urlError && (
              <div className="text-[11px] text-red-500 dark:text-red-400 pl-5">{urlError}</div>
            )}
          </div>
        )}

        {/* Quoted Excerpts Bar */}
        {quotes.length > 0 && (
          <div className="px-4 pt-3 space-y-1.5">
            {quotes.map((q) => (
              <div
                key={q.id}
                data-testid="composer-quote-card"
                className="flex items-start justify-between gap-2.5 px-3 py-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    <Quote className="w-3 h-3 text-blue-400 shrink-0" />
                    <span className="truncate">
                      {q.model ? `Quoted from ${q.model}` : 'Quoted excerpt'}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-700 dark:text-zinc-300 line-clamp-2 whitespace-pre-wrap leading-relaxed">
                    {q.text}
                  </div>
                </div>
                {onRemoveQuote && (
                  <button
                    type="button"
                    onClick={() => onRemoveQuote(q.id)}
                    aria-label="Remove quoted excerpt"
                    className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white rounded shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Uploaded Attachments Bar */}
        {(attachments.length > 0 || uploadFeedback) && (
          <div className="px-4 pt-3 space-y-2">
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    data-testid={
                      att.documentType
                        ? `composer-doc-attachment-${att.documentType}`
                        : att.kind === 'image'
                        ? 'composer-image-attachment'
                        : 'composer-file-attachment'
                    }
                    className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1 rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.04] text-xs"
                  >
                    {att.kind === 'image' && att.dataUrl ? (
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        referrerPolicy="no-referrer"
                        className="w-5 h-5 rounded object-cover"
                      />
                    ) : att.kind === 'image' ? (
                      <ImageIcon className="w-3.5 h-3.5 text-blue-400" />
                    ) : (
                      <FileText
                        className={`w-3.5 h-3.5 ${
                          att.documentType === 'pdf'
                            ? 'text-red-400'
                            : att.documentType === 'docx'
                            ? 'text-blue-400'
                            : 'text-zinc-400'
                        }`}
                      />
                    )}
                    {att.documentType && (
                      <span className="text-[10px] font-mono font-semibold uppercase px-1 py-0.5 rounded bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-700 dark:text-zinc-200">
                        {att.documentType}
                      </span>
                    )}
                    <span className="font-mono text-zinc-800 dark:text-zinc-200 max-w-[140px] truncate">
                      {att.name}
                    </span>
                    <span className="text-[11px] text-zinc-400 tabular-nums">
                      {att.pageCount
                        ? `${att.pageCount}p`
                        : att.wordCount
                        ? `${att.wordCount}w`
                        : formatBytes(att.size)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.id)}
                      aria-label={`Remove ${att.name}`}
                      className="p-0.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-white rounded"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {uploadFeedback && (
              <div
                className={`text-[11px] font-mono ${
                  uploadFeedback.status === 'error'
                    ? 'text-red-500 dark:text-red-400'
                    : 'text-blue-600 dark:text-blue-400'
                }`}
              >
                {uploadFeedback.message}
              </div>
            )}

            {showVisionWarning && (
              <div
                data-testid="vision-model-warning"
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-amber-500/25 bg-amber-500/8 text-[11px] text-amber-800 dark:text-amber-200"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>
                    <strong className="font-mono">{selectedModel}</strong> may not support vision inputs.
                  </span>
                </span>
                {visionModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onSelectModel(visionModels[0].name)}
                    className="font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                  >
                    Switch to {visionModels[0].name}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {(dictating || dictationError) && (
          <div
            data-testid="composer-dictation-status"
            className={`px-4 pt-3 flex items-center justify-between gap-2 text-xs ${
              dictationError
                ? 'text-red-500 dark:text-red-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {dictating && <Mic className="w-3.5 h-3.5 text-rose-500 shrink-0" />}
              <span className="truncate">
                {dictationError
                  ? dictationError
                  : dictationInterim
                  ? `Listening: ${dictationInterim}`
                  : 'Listening — speak to dictate...'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (dictating) stopDictation();
                setDictationError(null);
              }}
              className="text-[11px] font-medium hover:underline shrink-0"
            >
              {dictating ? 'Stop' : 'Dismiss'}
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          aria-label="Prompt input"
          rows={2}
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={
            isStreaming
              ? 'Type a follow-up to queue it while Foundry responds...'
              : deepResearchMode
              ? 'Deep Research: ask a complex question for multi-source search & cited synthesis...'
              : 'Message Foundry... (@ files, / skills, or drop images & docs)'
          }
          className="w-full min-h-[56px] max-h-[200px] px-4 pt-3.5 pb-2 bg-transparent text-[15px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 resize-none focus:outline-none leading-relaxed"
        />

        {/* Hidden file & folder inputs */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onUploadFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onUploadFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-y-2 gap-x-2 px-3 pb-2.5 pt-1 min-w-0">
          <div className="flex flex-wrap items-center gap-0.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Upload files"
              title="Upload images, PDFs, Word (.docx), or code files"
              className="inline-flex items-center justify-center w-8 h-8 rounded-xl text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors shrink-0"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              aria-label="Upload folder"
              title="Import local folder"
              className="inline-flex items-center justify-center w-8 h-8 rounded-xl text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors shrink-0"
            >
              <FolderUp className="w-4 h-4" />
            </button>

            {onFetchUrl && (
              <button
                type="button"
                onClick={() => {
                  setUrlBarOpen((v) => !v);
                  setUrlError(null);
                }}
                aria-pressed={urlBarOpen}
                aria-label="Fetch URL"
                title="Fetch public docs URL as Markdown"
                className={`inline-flex items-center justify-center w-8 h-8 rounded-xl transition-colors shrink-0 ${
                  urlBarOpen
                    ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
                }`}
              >
                <Globe className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              data-testid="composer-dictation-btn"
              onClick={handleToggleDictation}
              aria-pressed={dictating}
              aria-label={dictating ? 'Stop voice dictation' : 'Start voice dictation'}
              title={dictating ? 'Stop voice dictation' : 'Voice dictation'}
              className={`inline-flex items-center justify-center w-8 h-8 rounded-xl transition-colors shrink-0 ${
                dictating
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
              }`}
            >
              {dictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            <div className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-1 shrink-0" />

            <button
              type="button"
              onClick={onToggleAgentMode}
              aria-pressed={agentMode}
              title="Toggle autonomous agent tools & surgical patching"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors shrink-0 ${
                agentMode
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Agent</span>
            </button>

            {onTogglePlanMode && (
              <button
                type="button"
                data-testid="composer-plan-mode-toggle"
                onClick={onTogglePlanMode}
                aria-pressed={planMode}
                title={
                  planMode
                    ? 'Plan Mode ON — read-only exploration producing an editable plan for approval'
                    : 'Plan Mode OFF — click to explore read-only and review a plan before executing'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors shrink-0 ${
                  planMode
                    ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <ClipboardList className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Plan</span>
              </button>
            )}

            {onToggleDeepResearchMode && (
              <button
                type="button"
                data-testid="composer-deep-research-toggle"
                onClick={onToggleDeepResearchMode}
                aria-pressed={deepResearchMode}
                title={
                  deepResearchMode
                    ? 'Deep Research ON — runs multi-step parallel web searches, reads primary sources, and synthesizes a cited report'
                    : 'Deep Research OFF — click to enable multi-source web research with citations'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors shrink-0 ${
                  deepResearchMode
                    ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <Compass className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Research</span>
              </button>
            )}

            {agentMode && onToggleAutoVerify && (
              <button
                type="button"
                data-testid="composer-autoverify-toggle"
                onClick={onToggleAutoVerify}
                aria-pressed={autoVerifyEnabled}
                aria-label="Toggle auto-verify after edits"
                title={
                  autoVerifyEnabled
                    ? `Auto-verify ON (${autoVerifyCommand === 'auto' || !autoVerifyCommand ? 'auto-detect' : autoVerifyCommand}) — verifies changes automatically after code is written`
                    : `Auto-verify OFF (${autoVerifyCommand === 'auto' || !autoVerifyCommand ? 'auto-detect' : autoVerifyCommand}) — click to auto-verify changes after code is written`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors shrink-0 ${
                  autoVerifyEnabled
                    ? 'bg-blue-500/12 text-blue-600 dark:text-blue-400'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Verify</span>
              </button>
            )}

            {thinkingSupported && (
              <button
                type="button"
                onClick={onToggleThinkEnabled}
                aria-pressed={thinkEnabled}
                aria-label="Thinking"
                title="Thinking"
                className={`inline-flex items-center justify-center w-8 h-8 rounded-xl transition-colors shrink-0 ${
                  thinkEnabled
                    ? 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <Brain className="w-4 h-4" />
              </button>
            )}

            <select
              aria-label="Active model"
              value={selectedModel}
              onChange={(e) => onSelectModel(e.target.value)}
              className="text-xs font-mono bg-transparent hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-xl px-2 py-1.5 text-zinc-700 dark:text-zinc-300 min-w-[90px] max-w-[165px] truncate focus:outline-none focus:bg-zinc-100 dark:focus:bg-white/[0.08] cursor-pointer transition-colors"
            >
              {models.map((m) => (
                <option
                  key={m.name}
                  value={m.name}
                  className="bg-white dark:bg-[#18181B] text-zinc-900 dark:text-zinc-100"
                >
                  {m.name}
                </option>
              ))}
            </select>

            {profiles.length > 0 && onSelectProfile && (
              <div ref={profileMenuRef} className="relative">
                <button
                  type="button"
                  aria-label="Model profile"
                  aria-haspopup="listbox"
                  aria-expanded={profileMenuOpen}
                  data-testid="composer-profile-select"
                  onClick={() => setProfileMenuOpen((open) => !open)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-xs text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white transition-colors max-w-[148px] ${
                    profileMenuOpen
                      ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-white'
                      : 'hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <Sliders className="w-3 h-3 text-zinc-400 shrink-0" />
                  <span className="truncate">{activeProfileObj?.name || 'Profile'}</span>
                  <ChevronDown
                    className={`w-3 h-3 text-zinc-400 shrink-0 transition-transform ${
                      profileMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {profileMenuOpen && (
                  <div
                    role="listbox"
                    aria-label="Model profiles"
                    data-testid="composer-profile-menu"
                    className="absolute bottom-full left-0 mb-2 w-64 max-w-[85vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5 z-40"
                  >
                    <div className="px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                      Persona / Profile
                    </div>
                    <div className="max-h-64 overflow-y-auto px-1.5 space-y-0.5">
                      {profiles.map((p) => {
                        const selected = p.id === activeProfileId;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              onSelectProfile(p.id);
                              setProfileMenuOpen(false);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 ${
                              selected
                                ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-white'
                                : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium leading-tight truncate">
                                {p.name}
                              </div>
                              {p.description && (
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5 line-clamp-2">
                                  {p.description}
                                </div>
                              )}
                            </div>
                            {selected && (
                              <Check className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-auto">
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label="Open command palette"
                title="Command Palette (Ctrl+K)"
                className="hidden md:inline-flex items-center gap-0.5 px-2 py-1 rounded-lg text-[11px] font-mono text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] shrink-0 transition-colors"
              >
                <Command className="w-3 h-3" />K
              </button>
            )}

            {contextBudget ? (
              <div ref={budgetMenuRef} className="relative hidden sm:block">
                <button
                  type="button"
                  data-testid="context-budget-btn"
                  onClick={() => setBudgetMenuOpen((v) => !v)}
                  aria-expanded={budgetMenuOpen}
                  title="Inspect per-category context window budget"
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono tabular-nums transition-colors ${
                    contextBudget.status === 'critical'
                      ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                      : contextBudget.status === 'warning'
                      ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                      : 'text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <Gauge className="w-3 h-3 shrink-0" />
                  <span>{contextBudget.percentUsed}%</span>
                </button>
                {budgetMenuOpen && (
                  <div
                    data-testid="context-budget-popover"
                    className="absolute bottom-full right-0 mb-2 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181B] shadow-2xl shadow-black/25 dark:shadow-black/60 p-3.5 z-40 space-y-2.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        Context Budget
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {contextBudget.totalUsed.toLocaleString()} / {contextBudget.numCtx.toLocaleString()} tok
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-white/[0.08] overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          contextBudget.status === 'critical'
                            ? 'bg-red-500'
                            : contextBudget.status === 'warning'
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.min(100, contextBudget.percentUsed)}%` }}
                      />
                    </div>
                    <div className="space-y-1 text-[11px] font-mono">
                      {[
                        ['System Prompt', contextBudget.categories.system],
                        ['Tool Schemas', contextBudget.categories.tools],
                        ['Memory & Skills', contextBudget.categories.memoryAndSkills],
                        ['Chat History', contextBudget.categories.history],
                        ['Attachments', contextBudget.categories.attachments],
                        ['Tool Outputs', contextBudget.categories.toolOutputs],
                        ...(promptTokenCount > 0 ? [['Draft Input', promptTokenCount]] : []),
                      ].map(([label, val]) => (
                        <div key={String(label)} className="flex items-center justify-between text-zinc-600 dark:text-zinc-300">
                          <span className="text-zinc-500 dark:text-zinc-400">{label}</span>
                          <span className="tabular-nums">{Number(val).toLocaleString()} tok</span>
                        </div>
                      ))}
                      <div className="pt-1.5 mt-1 border-t border-zinc-200/70 dark:border-white/[0.06] flex items-center justify-between text-zinc-700 dark:text-zinc-200 font-semibold">
                        <span>Remaining</span>
                        <span className="tabular-nums">{contextBudget.remaining.toLocaleString()} tok</span>
                      </div>
                      {contextBudget.calibrated && contextBudget.lastPromptEvalCount ? (
                        <div
                          data-testid="context-budget-calibrated"
                          className="pt-1 flex items-center justify-between text-[10px] text-zinc-500 dark:text-zinc-400"
                        >
                          <span>Calibrated from model</span>
                          <span className="tabular-nums">
                            {contextBudget.lastPromptEvalCount.toLocaleString()} tok last turn
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            ) : promptTokenCount > 0 ? (
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums hidden 2xl:inline whitespace-nowrap">
                {demoMode ? 'Demo · ' : ''}{promptTokenCount}/{Math.round(numCtx / 1024)}K
              </span>
            ) : null}

            {isStreaming ? (
              <div className="flex items-center gap-1.5 shrink-0">
                {canLiveSteer && onSteerPrompt && (
                  <button
                    type="button"
                    data-testid="composer-steer-btn"
                    onClick={onSteerPrompt}
                    disabled={!hasDraftInput}
                    aria-label="Steer running agent on next step"
                    title="Inject into active agent on next step (Cmd/Ctrl+Enter)"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-blue-600/12 hover:bg-blue-600/20 dark:bg-blue-500/20 dark:hover:bg-blue-500/30 disabled:opacity-35 disabled:pointer-events-none text-blue-700 dark:text-blue-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" />
                    Steer
                  </button>
                )}
                {onQueuePrompt && (
                  <button
                    type="button"
                    data-testid="composer-queue-btn"
                    onClick={onQueuePrompt}
                    disabled={!hasDraftInput}
                    aria-label="Queue follow-up prompt"
                    title="Queue follow-up prompt after run (Enter)"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-200 hover:bg-zinc-300 dark:bg-white/[0.1] dark:hover:bg-white/[0.16] disabled:opacity-35 disabled:pointer-events-none text-zinc-900 dark:text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    Queue
                  </button>
                )}
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop generation"
                  title="Stop generation"
                  className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors shrink-0"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (dictating) stopDictation();
                  onSubmit();
                }}
                disabled={!hasDraftInput}
                aria-label="Send prompt"
                title="Send prompt (Enter)"
                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-25 disabled:pointer-events-none text-white dark:text-zinc-950 transition-all shrink-0"
              >
                <ArrowUp className="w-4 h-4 stroke-[2.25]" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
