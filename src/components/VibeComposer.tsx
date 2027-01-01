import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  AudioLines,
  BookMarked,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Code2,
  Command,
  Compass,
  CornerDownRight,
  FileText,
  FolderUp,
  Gauge,
  Globe,
  Image as ImageIcon,
  ListPlus,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Quote,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  AutoThinkSensitivity,
  ModelProfile,
  ModelThinkingCapability,
  OllamaModelInfo,
  QuotedExcerpt,
  SkillEntry,
  ThinkingEffort,
  UploadedAttachment,
  VoiceSettings,
  WorkspaceFile,
} from '../types/harness';
import type { QueuedPrompt } from '../utils/promptQueue';
import type { ContextBudgetSnapshot } from '../utils/contextBudget';
import { estimateTokens } from '../utils/harnessParser';
import { formatBytes } from '../utils/workspaceTree';
import {
  evaluateAutoThinkPreGate,
  evaluateHeuristicAutoThinking,
  formatThinkingDecisionLabel,
} from '../utils/autoThinking';
import {
  clampThinkingLevelForCapability,
  NO_THINKING_CAPABILITY,
  THINKING_LEVEL_META,
  TOGGLE_THINKING_CAPABILITY,
} from '../utils/thinkingLevels';
import {
  ACTION_SLASH_COMMANDS,
  MODE_SLASH_COMMANDS,
  WORKSPACE_TIER_SLASH_COMMANDS,
  rankSlashSuggestions,
  resolveActiveExecutionMode,
  stripTrailingSlashToken,
  type ActionSlashCommand,
  type ExecutionMode,
  type ModeSlashCommand,
  type WorkspaceTierSlashCommand,
  type WorkspaceToolTier,
} from '../utils/modeSlashCommands';
import { resolveVoiceSettings, transcribeWithLocalStt } from '../utils/localVoice';
import { resolveBrowserSttLang } from '../utils/voiceActivity';
import {
  beginPendingDictation,
  cancelDictationGate,
  completeDictationTranscription,
  createDictationGateState,
  finishRecordingForTranscription,
  isDictationActiveOrPending,
  resolvePendingDictation,
} from '../utils/voiceStateMachine';
import { ModelSelector, type LoadedModelEntry } from './ModelSelector';

const ThinkingDepthBars: React.FC<{ level: ThinkingEffort; className?: string }> = ({
  level,
  className = '',
}) => {
  const depth = THINKING_LEVEL_META[level].depth;
  const filledBars = depth === 0 ? 0 : depth === 1 ? 1 : depth === 2 ? 1 : depth === 3 ? 2 : 3;
  const mutedFirst = depth === 1;
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-end gap-[2px] h-3 shrink-0 ${className}`}
    >
      {[0, 1, 2].map((idx) => {
        const heights = ['h-[5px]', 'h-[8px]', 'h-[11px]'];
        const active = idx < filledBars;
        return (
          <span
            key={idx}
            className={`w-[2.5px] rounded-full transition-colors ${heights[idx]} ${
              active
                ? mutedFirst
                  ? 'bg-current opacity-65'
                  : 'bg-current'
                : 'bg-current opacity-20'
            }`}
          />
        );
      })}
    </span>
  );
};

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
  onSelectMode?: (mode: ExecutionMode) => void;
  workspaceToolsEnabled?: boolean;
  onSelectWorkspaceTier?: (tier: WorkspaceToolTier) => void;
  contextBudget?: ContextBudgetSnapshot | null;
  thinkingSupported: boolean;
  thinkingCapability?: ModelThinkingCapability;
  visionSupported?: boolean;
  thinkEnabled: boolean;
  onToggleThinkEnabled: () => void;
  thinkingLevel?: ThinkingEffort;
  onChangeThinkingLevel?: (level: ThinkingEffort) => void;
  autoThink?: boolean;
  autoThinkSensitivity?: AutoThinkSensitivity;
  onSetAutoThink?: (enabled: boolean) => void;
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
  ttsEnabled?: boolean;
  isSpeaking?: boolean;
  ttsSupported?: boolean;
  onToggleTts?: () => void;
  voiceSettings?: Partial<VoiceSettings>;
  onOpenVoiceChat?: () => void;
  canSynthesizeNow?: boolean;
  synthesizeNowPending?: boolean;
  onSynthesizeNow?: () => void;
  loadedModels?: Record<string, LoadedModelEntry>;
  onRefreshLoadedModels?: () => void;
  onUnloadModel?: (model: string) => Promise<void>;
  isLlamaOffline?: boolean;
  onStartLlamaCpp?: () => Promise<void>;
  startingLlamaCpp?: boolean;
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
  onSelectMode,
  workspaceToolsEnabled,
  onSelectWorkspaceTier,
  contextBudget = null,
  thinkingSupported,
  thinkingCapability,
  visionSupported,
  thinkEnabled,
  onToggleThinkEnabled,
  thinkingLevel,
  onChangeThinkingLevel,
  autoThink = true,
  autoThinkSensitivity = 'balanced',
  onSetAutoThink,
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
  ttsEnabled = false,
  isSpeaking = false,
  ttsSupported = true,
  onToggleTts,
  voiceSettings,
  onOpenVoiceChat,
  canSynthesizeNow = false,
  synthesizeNowPending = false,
  onSynthesizeNow,
  loadedModels,
  onRefreshLoadedModels,
  onUnloadModel,
  isLlamaOffline = false,
  onStartLlamaCpp,
  startingLlamaCpp = false,
}) => {
  const [dragging, setDragging] = useState(false);
  const [urlBarOpen, setUrlBarOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [toolsProfilesExpanded, setToolsProfilesExpanded] = useState(false);
  const [toolsBudgetExpanded, setToolsBudgetExpanded] = useState(false);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const [budgetMenuOpen, setBudgetMenuOpen] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [dictationPending, setDictationPending] = useState(false);
  const [dictationTranscribing, setDictationTranscribing] = useState(false);
  const [dictationInterim, setDictationInterim] = useState('');
  const [dictationError, setDictationError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const thinkingMenuRef = useRef<HTMLDivElement | null>(null);
  const budgetMenuRef = useRef<HTMLDivElement | null>(null);
  const modeStripRef = useRef<HTMLDivElement | null>(null);
  const modeBtnRefs = useRef<Record<'agent' | 'plan' | 'research', HTMLButtonElement | null>>({
    agent: null,
    plan: null,
    research: null,
  });
  const [modeCapsule, setModeCapsule] = useState<{
    left: number;
    width: number;
    visible: boolean;
  }>({ left: 0, width: 0, visible: false });
  const [modeCapsuleAnimated, setModeCapsuleAnimated] = useState(false);

  const effectiveThinkingCapability: ModelThinkingCapability = useMemo(() => {
    if (thinkingCapability) return thinkingCapability;
    return thinkingSupported ? TOGGLE_THINKING_CAPABILITY : NO_THINKING_CAPABILITY;
  }, [thinkingCapability, thinkingSupported]);

  const activeThinkingLevel: ThinkingEffort = useMemo(
    () =>
      clampThinkingLevelForCapability(
        thinkingLevel,
        effectiveThinkingCapability,
        thinkEnabled
      ),
    [thinkingLevel, effectiveThinkingCapability, thinkEnabled]
  );

  const liveAutoPreview = useMemo(() => {
    if (!autoThink || effectiveThinkingCapability.mode === 'none') return null;
    if (!prompt.trim() && attachments.length === 0) return null;
    const hasCodeOrDocAttachments = attachments.some(
      (att) =>
        att.kind === 'text' ||
        att.documentType === 'pdf' ||
        att.documentType === 'docx'
    );
    const inputPayload = {
      promptText: prompt,
      capability: effectiveThinkingCapability,
      planMode,
      deepResearchMode,
      attachmentsCount: attachments.length,
      hasCodeOrDocAttachments,
      quotesCount: quotes?.length || 0,
      sensitivity: autoThinkSensitivity,
    };
    const resolved =
      evaluateAutoThinkPreGate(inputPayload) ||
      evaluateHeuristicAutoThinking(inputPayload);
    return resolved.decision || null;
  }, [
    autoThink,
    autoThinkSensitivity,
    effectiveThinkingCapability,
    prompt,
    attachments,
    quotes,
    planMode,
    deepResearchMode,
  ]);

  useEffect(() => {
    if (effectiveThinkingCapability.mode === 'none' && thinkingMenuOpen) {
      setThinkingMenuOpen(false);
    }
  }, [effectiveThinkingCapability.mode, thinkingMenuOpen]);
  const recognitionRef = useRef<{
    stop: () => void;
    abort?: () => void;
  } | null>(null);
  const dictationRecorderRef = useRef<MediaRecorder | null>(null);
  const dictationStreamRef = useRef<MediaStream | null>(null);
  const dictationChunksRef = useRef<Blob[]>([]);
  const dictationAbortRef = useRef<AbortController | null>(null);
  const dictationGateRef = useRef(createDictationGateState());
  const mountedRef = useRef(true);
  const promptLatestRef = useRef(prompt);
  promptLatestRef.current = prompt;

  const cleanupDictationStream = () => {
    if (dictationStreamRef.current) {
      for (const track of dictationStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      dictationStreamRef.current = null;
    }
  };

  const cancelLocalDictation = () => {
    dictationGateRef.current = cancelDictationGate(dictationGateRef.current);
    if (dictationAbortRef.current) {
      try {
        dictationAbortRef.current.abort();
      } catch {
        // ignore
      }
      dictationAbortRef.current = null;
    }
    if (dictationRecorderRef.current) {
      const rec = dictationRecorderRef.current;
      dictationRecorderRef.current = null;
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.onerror = null;
      dictationChunksRef.current = [];
      try {
        if (rec.state !== 'inactive') rec.stop();
      } catch {
        // ignore
      }
    } else {
      dictationChunksRef.current = [];
    }
    cleanupDictationStream();
    setDictationPending(false);
    setDictating(false);
    setDictationTranscribing(false);
  };

  const stopDictation = (cancel = false) => {
    if (recognitionRef.current) {
      try {
        if (cancel) {
          recognitionRef.current.abort?.();
        } else {
          recognitionRef.current.stop();
        }
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (dictationRecorderRef.current) {
      if (cancel) {
        cancelLocalDictation();
      } else {
        try {
          if (dictationRecorderRef.current.state === 'recording') {
            dictationRecorderRef.current.stop();
          } else {
            cancelLocalDictation();
          }
        } catch {
          cancelLocalDictation();
        }
      }
    } else if (cancel || isDictationActiveOrPending(dictationGateRef.current)) {
      cancelLocalDictation();
    }
    setDictationPending(false);
    setDictating(false);
    setDictationInterim('');
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
        } catch {
          // ignore cleanup errors
        }
        recognitionRef.current = null;
      }
      cancelLocalDictation();
    };
  }, []);

  const startLocalSttDictation = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setDictationError('Microphone capture is unavailable in this browser.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setDictationError('MediaRecorder is unavailable. Switch Speech Input to Browser Web Speech in Settings → Voice.');
      return;
    }

    const begun = beginPendingDictation(dictationGateRef.current);
    if (!begun.started) return;
    dictationGateRef.current = begun.state;
    const gateToken = begun.token;
    setDictationPending(true);

    const resolvedVoice = resolveVoiceSettings(voiceSettings);
    dictationChunksRef.current = [];
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(resolvedVoice.inputDeviceId
            ? { deviceId: { ideal: resolvedVoice.inputDeviceId } }
            : {}),
        },
      });
      const resolvedGate = resolvePendingDictation(dictationGateRef.current, gateToken);
      if (!mountedRef.current || resolvedGate.shouldReleaseStream) {
        stream.getTracks().forEach((t) => t.stop());
        if (mountedRef.current) setDictationPending(false);
        return;
      }
      dictationGateRef.current = resolvedGate.state;
      setDictationPending(false);
      dictationStreamRef.current = stream;

      const mimeCandidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ];
      const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);
      dictationRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (dictationGateRef.current.token !== gateToken) return;
        if (ev.data && ev.data.size > 0) {
          dictationChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const chunks = [...dictationChunksRef.current];
        dictationChunksRef.current = [];
        dictationRecorderRef.current = null;
        cleanupDictationStream();

        const txGate = finishRecordingForTranscription(dictationGateRef.current, gateToken);
        if (!mountedRef.current || !txGate.accepted || chunks.length === 0) {
          if (txGate.accepted) {
            dictationGateRef.current = completeDictationTranscription(txGate.state, gateToken).state;
          }
          if (mountedRef.current) {
            setDictating(false);
            setDictationPending(false);
            setDictationTranscribing(false);
          }
          return;
        }

        const audioBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (audioBlob.size < 400) {
          dictationGateRef.current = completeDictationTranscription(txGate.state, gateToken).state;
          setDictating(false);
          setDictationPending(false);
          setDictationTranscribing(false);
          return;
        }

        dictationGateRef.current = txGate.state;
        setDictating(false);
        setDictationTranscribing(true);
        const controller = new AbortController();
        dictationAbortRef.current = controller;

        const sttRes = await transcribeWithLocalStt({
          audioBlob,
          voiceSettings: resolvedVoice,
          signal: controller.signal,
        });
        if (dictationAbortRef.current === controller) {
          dictationAbortRef.current = null;
        }

        const completed = completeDictationTranscription(dictationGateRef.current, gateToken);
        if (!mountedRef.current || !completed.accepted) return;
        dictationGateRef.current = completed.state;
        setDictationTranscribing(false);

        if (!sttRes.ok) {
          if (!controller.signal.aborted) {
            setDictationError(sttRes.error || 'Local speech transcription failed.');
          }
          return;
        }
        if (sttRes.text.trim()) {
          const current = promptLatestRef.current;
          const spacer = current && !/\s$/.test(current) ? ' ' : '';
          onPromptChange(`${current}${spacer}${sttRes.text.trim()}`);
          textareaRef.current?.focus();
        }
      };

      setDictating(true);
      recorder.start(250);
      textareaRef.current?.focus();
    } catch (err) {
      if (dictationGateRef.current.token !== gateToken) return;
      cancelLocalDictation();
      if (mountedRef.current) {
        setDictationError(
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Microphone access was denied.'
            : 'Could not start local voice dictation.'
        );
      }
    }
  };

  const handleToggleDictation = () => {
    setDictationError(null);
    if (dictationPending || dictationTranscribing) {
      cancelLocalDictation();
      return;
    }
    if (dictating) {
      stopDictation(false);
      return;
    }
    if (isDictationActiveOrPending(dictationGateRef.current)) {
      cancelLocalDictation();
      return;
    }

    const resolvedVoice = resolveVoiceSettings(voiceSettings);
    if (resolvedVoice.sttProvider === 'local') {
      void startLocalSttDictation();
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
      setDictationError(
        'Browser voice dictation is not supported here. Configure a Local Whisper/STT server in Settings → Voice.'
      );
      return;
    }

    try {
      const recognition = new SpeechCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = resolveBrowserSttLang(
        resolvedVoice.sttLanguage,
        navigator.language || 'en-US'
      );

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
    if (!toolsMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [toolsMenuOpen]);

  useEffect(() => {
    if (!thinkingMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (thinkingMenuRef.current && !thinkingMenuRef.current.contains(e.target as Node)) {
        setThinkingMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThinkingMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [thinkingMenuOpen]);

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

  // /mode & /skill slash autocomplete detection
  const rawSlashQuery = useMemo(() => {
    const match = prompt.match(/(?:^|\s)\/([a-z0-9-]*)$/i);
    return match ? match[1].toLowerCase() : null;
  }, [prompt]);

  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);

  const activeExecutionMode = resolveActiveExecutionMode({
    agentMode,
    planMode,
    deepResearchMode,
  });

  // Measure active mode button inside the segmented strip so the sliding capsule glides accurately
  useLayoutEffect(() => {
    const strip = modeStripRef.current;
    if (!strip) return;

    const updateCapsule = () => {
      if (activeExecutionMode === 'chat') {
        setModeCapsule((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const btn = modeBtnRefs.current[activeExecutionMode];
      if (!btn) {
        setModeCapsule((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      setModeCapsule((prev) =>
        prev.left === nextLeft && prev.width === nextWidth && prev.visible
          ? prev
          : { left: nextLeft, width: nextWidth, visible: true }
      );
    };

    updateCapsule();
    let rafId: number | null = null;
    if (!modeCapsuleAnimated) {
      rafId = window.requestAnimationFrame(() => setModeCapsuleAnimated(true));
    }

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateCapsule) : null;
    observer?.observe(strip);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [activeExecutionMode, Boolean(onTogglePlanMode), Boolean(onToggleDeepResearchMode)]);

  const availableSlashModes = useMemo(
    () =>
      MODE_SLASH_COMMANDS.filter((entry) => {
        if (entry.mode === 'plan' && !onTogglePlanMode && !onSelectMode) return false;
        if (entry.mode === 'research' && !onToggleDeepResearchMode && !onSelectMode) return false;
        return true;
      }),
    [onTogglePlanMode, onToggleDeepResearchMode, onSelectMode]
  );

  const availableTierCommands = useMemo(
    () => (onSelectWorkspaceTier ? WORKSPACE_TIER_SLASH_COMMANDS : []),
    [onSelectWorkspaceTier]
  );

  const rankedSlash = useMemo(() => {
    if (rawSlashQuery === null || slashDismissedFor === prompt) {
      return { items: [], totalMatches: 0, remainingCount: 0 };
    }
    return rankSlashSuggestions(
      rawSlashQuery,
      availableSlashModes,
      skills,
      6,
      availableTierCommands,
      ACTION_SLASH_COMMANDS
    );
  }, [rawSlashQuery, slashDismissedFor, prompt, availableSlashModes, skills, availableTierCommands]);

  const slashMenuOpen =
    rankedSlash.items.length > 0 &&
    mentionMatches.length === 0 &&
    !mentionUrlCandidate;

  const slashTotalItems = rankedSlash.items.length;

  useEffect(() => {
    setSlashActiveIndex(0);
  }, [rawSlashQuery, slashTotalItems]);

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

  const applyExecutionMode = (mode: ExecutionMode) => {
    if (onSelectMode) {
      onSelectMode(mode);
      return;
    }
    if (mode === 'agent') {
      if (!agentMode) onToggleAgentMode();
      if (planMode && onTogglePlanMode) onTogglePlanMode();
      if (deepResearchMode && onToggleDeepResearchMode) onToggleDeepResearchMode();
    } else if (mode === 'plan') {
      if (!planMode && onTogglePlanMode) onTogglePlanMode();
    } else if (mode === 'research') {
      if (!deepResearchMode && onToggleDeepResearchMode) onToggleDeepResearchMode();
    } else {
      if (agentMode) onToggleAgentMode();
      if (planMode && onTogglePlanMode) onTogglePlanMode();
      if (deepResearchMode && onToggleDeepResearchMode) onToggleDeepResearchMode();
    }
  };

  const handleSelectMention = (file: WorkspaceFile) => {
    onAttachWorkspaceFile(file);
    const cleaned = prompt.replace(/(?:^|\s)@[^\s]*$/, (m) => (m.startsWith(' ') ? ' ' : ''));
    onPromptChange(cleaned);
    textareaRef.current?.focus();
  };

  const handleSelectSlashMode = (cmd: ModeSlashCommand) => {
    applyExecutionMode(cmd.mode);
    const cleaned = stripTrailingSlashToken(prompt);
    onPromptChange(cleaned);
    setSlashDismissedFor(null);
    textareaRef.current?.focus();
  };

  const handleSelectSlashTier = (cmd: WorkspaceTierSlashCommand) => {
    onSelectWorkspaceTier?.(cmd.tier);
    const cleaned = stripTrailingSlashToken(prompt);
    onPromptChange(cleaned);
    setSlashDismissedFor(null);
    textareaRef.current?.focus();
  };

  const handleSelectSlashAction = (cmd: ActionSlashCommand) => {
    const replaced = prompt.replace(/(?:^|\s)\/[a-z0-9-]*$/i, (m) =>
      m.startsWith(' ') ? ` /${cmd.command} ` : `/${cmd.command} `
    );
    onPromptChange(replaced);
    setSlashDismissedFor(null);
    textareaRef.current?.focus();
  };

  const handleSelectSlashSkill = (skill: SkillEntry) => {
    const replaced = prompt.replace(/(?:^|\s)\/[a-z0-9-]*$/i, (m) =>
      m.startsWith(' ') ? ` /${skill.slug} ` : `/${skill.slug} `
    );
    onPromptChange(replaced);
    setSlashDismissedFor(null);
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
    if (slashMenuOpen && slashTotalItems > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashActiveIndex((idx) => (idx + 1) % slashTotalItems);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashActiveIndex((idx) => (idx - 1 + slashTotalItems) % slashTotalItems);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissedFor(prompt);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const clamped = Math.max(0, Math.min(slashActiveIndex, slashTotalItems - 1));
        const selected = rankedSlash.items[clamped];
        if (selected?.kind === 'mode') {
          handleSelectSlashMode(selected.command);
        } else if (selected?.kind === 'tier') {
          handleSelectSlashTier(selected.command);
        } else if (selected?.kind === 'action') {
          handleSelectSlashAction(selected.command);
        } else if (selected?.kind === 'skill') {
          handleSelectSlashSkill(selected.skill);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!hasDraftInput) return;
      if (
        dictating ||
        dictationPending ||
        dictationTranscribing ||
        isDictationActiveOrPending(dictationGateRef.current)
      ) {
        stopDictation(true);
      }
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
          className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] overflow-hidden"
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
        className={`@container relative rounded-[22px] border transition-all duration-200 bg-[var(--surface-panel)] shadow-lg shadow-black/[0.04] dark:shadow-2xl dark:shadow-black/40 ${
          dragging
            ? 'border-blue-500 ring-2 ring-blue-500/20'
            : activeExecutionMode === 'research'
            ? 'border-zinc-200/90 dark:border-white/[0.1] focus-within:border-cyan-500/45 focus-within:ring-2 focus-within:ring-cyan-500/12'
            : activeExecutionMode === 'plan'
            ? 'border-zinc-200/90 dark:border-white/[0.1] focus-within:border-amber-500/45 focus-within:ring-2 focus-within:ring-amber-500/12'
            : activeExecutionMode === 'agent'
            ? 'border-zinc-200/90 dark:border-white/[0.1] focus-within:border-[var(--accent-border)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]'
            : 'border-zinc-200/90 dark:border-white/[0.1] focus-within:border-zinc-400/80 dark:focus-within:border-white/[0.2]'
        }`}
      >
        {/* @ Mention Autocomplete Menu (files or @url) */}
        {(mentionMatches.length > 0 || (mentionUrlCandidate && onFetchUrl)) && (
          <div className="absolute bottom-full left-3 mb-2 w-80 max-w-[90vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 py-1.5 z-30">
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

        {/* / Mode & Skill Slash Command Autocomplete Menu (strictly top 3 results) */}
        {slashMenuOpen && (
          <div
            role="listbox"
            aria-label="Slash commands"
            data-testid="composer-skill-menu"
            className="absolute bottom-full left-3 mb-2 w-[340px] max-w-[calc(100%-24px)] rounded-2xl border border-zinc-200/90 dark:border-white/[0.09] bg-[var(--surface-panel)]/95 backdrop-blur-md shadow-xl shadow-black/15 dark:shadow-black/60 p-1.5 z-30"
          >
            <div className="space-y-0.5">
              {rankedSlash.items.map((item, idx) => {
                const isHighlighted = idx === slashActiveIndex;

                if (item.kind === 'mode') {
                  const cmd = item.command;
                  const isCurrent = activeExecutionMode === cmd.mode;
                  const iconWellClass =
                    cmd.mode === 'agent'
                      ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                      : cmd.mode === 'plan'
                      ? 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400'
                      : cmd.mode === 'research'
                      ? 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400'
                      : 'bg-zinc-500/10 text-zinc-500 dark:text-zinc-400';
                  const iconEl =
                    cmd.mode === 'agent' ? (
                      <Bot className="w-3.5 h-3.5" />
                    ) : cmd.mode === 'plan' ? (
                      <ClipboardList className="w-3.5 h-3.5" />
                    ) : cmd.mode === 'research' ? (
                      <Compass className="w-3.5 h-3.5" />
                    ) : (
                      <MessageSquare className="w-3.5 h-3.5" />
                    );

                  return (
                    <button
                      key={`mode-${cmd.mode}`}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-testid={`composer-slash-mode-${cmd.command}`}
                      onMouseEnter={() => setSlashActiveIndex(idx)}
                      onClick={() => handleSelectSlashMode(cmd)}
                      className={`w-full px-2 py-1.5 rounded-xl text-left transition-colors duration-150 flex items-center gap-2.5 cursor-pointer ${
                        isHighlighted
                          ? 'bg-zinc-100 dark:bg-white/[0.08]'
                          : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-lg shrink-0 ${iconWellClass}`}
                      >
                        {iconEl}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">
                            /{cmd.command}
                          </span>
                          <span className="text-[11px] text-zinc-400 dark:text-zinc-500 truncate">
                            {cmd.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate leading-snug">
                          {cmd.description}
                        </div>
                      </div>
                      <div className="shrink-0 pl-1 flex items-center">
                        {isCurrent ? (
                          <Check
                            className={`w-3.5 h-3.5 ${
                              cmd.mode === 'plan'
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : cmd.mode === 'research'
                                ? 'text-cyan-600 dark:text-cyan-400'
                                : cmd.mode === 'agent'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          />
                        ) : isHighlighted ? (
                          <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                            ↵
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                }

                if (item.kind === 'tier') {
                  const cmd = item.command;
                  const isCurrent =
                    typeof workspaceToolsEnabled === 'boolean' &&
                    (cmd.tier === 'developer' ? workspaceToolsEnabled : !workspaceToolsEnabled);
                  const iconWellClass =
                    cmd.tier === 'everyday'
                      ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                      : 'bg-violet-500/12 text-violet-600 dark:text-violet-400';
                  const iconEl =
                    cmd.tier === 'everyday' ? (
                      <Sparkles className="w-3.5 h-3.5" />
                    ) : (
                      <Code2 className="w-3.5 h-3.5" />
                    );

                  return (
                    <button
                      key={`tier-${cmd.tier}`}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-testid={`composer-slash-tier-${cmd.command}`}
                      onMouseEnter={() => setSlashActiveIndex(idx)}
                      onClick={() => handleSelectSlashTier(cmd)}
                      className={`w-full px-2 py-1.5 rounded-xl text-left transition-colors duration-150 flex items-center gap-2.5 cursor-pointer ${
                        isHighlighted
                          ? 'bg-zinc-100 dark:bg-white/[0.08]'
                          : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-lg shrink-0 ${iconWellClass}`}
                      >
                        {iconEl}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">
                            /{cmd.command}
                          </span>
                          <span className="text-[11px] text-zinc-400 dark:text-zinc-500 truncate">
                            {cmd.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate leading-snug">
                          {cmd.description}
                        </div>
                      </div>
                      <div className="shrink-0 pl-1 flex items-center">
                        {isCurrent ? (
                          <Check
                            className={`w-3.5 h-3.5 ${
                              cmd.tier === 'everyday'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-violet-600 dark:text-violet-400'
                            }`}
                          />
                        ) : isHighlighted ? (
                          <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                            ↵
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                }

                if (item.kind === 'action') {
                  const cmd = item.command;
                  return (
                    <button
                      key={`action-${cmd.action}`}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-testid={`composer-slash-action-${cmd.command}`}
                      onMouseEnter={() => setSlashActiveIndex(idx)}
                      onClick={() => handleSelectSlashAction(cmd)}
                      className={`w-full px-2 py-1.5 rounded-xl text-left transition-colors duration-150 flex items-center gap-2.5 cursor-pointer ${
                        isHighlighted
                          ? 'bg-zinc-100 dark:bg-white/[0.08]'
                          : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg shrink-0 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                        <ImageIcon className="w-3.5 h-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100 shrink-0">
                            /{cmd.command}
                          </span>
                          <span className="text-[11px] text-zinc-400 dark:text-zinc-500 truncate">
                            {cmd.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate leading-snug">
                          {cmd.description}
                        </div>
                      </div>
                      <div className="shrink-0 pl-1 flex items-center">
                        {isHighlighted && (
                          <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                            ↵
                          </span>
                        )}
                      </div>
                    </button>
                  );
                }

                const skill = item.skill;
                return (
                  <button
                    key={`skill-${skill.id}`}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    data-testid={`composer-skill-option-${skill.slug}`}
                    onMouseEnter={() => setSlashActiveIndex(idx)}
                    onClick={() => handleSelectSlashSkill(skill)}
                    className={`w-full px-2 py-1.5 rounded-xl text-left transition-colors duration-150 flex items-center gap-2.5 cursor-pointer ${
                      isHighlighted
                        ? 'bg-zinc-100 dark:bg-white/[0.08]'
                        : 'hover:bg-zinc-100/70 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 shrink-0">
                      <BookMarked className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          /{skill.slug}
                        </span>
                        <span className="text-[11px] text-zinc-400 dark:text-zinc-500 shrink-0">
                          Skill
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate leading-snug">
                        {skill.description || skill.name}
                      </div>
                    </div>
                    {isHighlighted && (
                      <span className="shrink-0 pl-1 text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                        ↵
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {(rankedSlash.remainingCount > 0 || onOpenSkills) && (
              <div className="mt-1 pt-1 px-2 border-t border-zinc-200/60 dark:border-white/[0.05] flex items-center justify-between gap-2 text-[10.5px] text-zinc-400 dark:text-zinc-500">
                <span className="truncate">
                  {rankedSlash.remainingCount > 0
                    ? `${rankedSlash.remainingCount} more · type to filter`
                    : 'Tab or Enter to select'}
                </span>
                {onOpenSkills && (
                  <button
                    type="button"
                    onClick={onOpenSkills}
                    className="text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors shrink-0 cursor-pointer"
                  >
                    Manage skills
                  </button>
                )}
              </div>
            )}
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
                className="flex-1 px-2.5 py-1 text-xs font-mono bg-[var(--surface-canvas)] border border-zinc-200 dark:border-white/[0.1] rounded-lg text-zinc-900 dark:text-white focus:outline-none focus:border-blue-500"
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

        {(dictating || dictationTranscribing || dictationError) && (
          <div
            data-testid="composer-dictation-status"
            role={dictationError ? 'alert' : 'status'}
            aria-live={dictationError ? 'assertive' : 'polite'}
            className={`px-4 pt-3 flex items-center justify-between gap-2 text-xs ${
              dictationError
                ? 'text-red-500 dark:text-red-400'
                : dictationTranscribing
                ? 'text-sky-600 dark:text-sky-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {dictationTranscribing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : dictating ? (
                <Mic className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              ) : null}
              <span className="truncate">
                {dictationError
                  ? dictationError
                  : dictationTranscribing
                  ? 'Transcribing recording with local STT…'
                  : dictationInterim
                  ? `Listening: ${dictationInterim}`
                  : 'Listening — speak to dictate...'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (dictating) stopDictation(false);
                else if (dictationTranscribing) cancelLocalDictation();
                setDictationError(null);
              }}
              className="text-[11px] font-medium hover:underline shrink-0 cursor-pointer"
            >
              {dictating ? 'Stop' : dictationTranscribing ? 'Cancel' : 'Dismiss'}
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
              : planMode
              ? 'Plan Mode: describe a task to explore read-only and draft an implementation plan...'
              : 'Message Foundry... (/ modes & skills, @ files, or drop docs)'
          }
          className="w-full min-h-[52px] max-h-[200px] px-4 pt-3.5 pb-1.5 bg-transparent text-[15px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 resize-none focus:outline-none leading-relaxed"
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

        {/* Streamlined Single-Row Everyday Composer Bar */}
        <div
          data-testid="composer-bottom-row"
          className="flex items-center justify-between gap-1 @[460px]:gap-1.5 px-2.5 @[460px]:px-3 pt-1.5 pb-2.5 border-t border-zinc-200/60 dark:border-white/[0.05] min-w-0"
        >
          <div className="flex items-center gap-0.5 @[460px]:gap-1 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Upload files"
              title="Attach files (CSV, JSON, images, PDFs, Word, or code)"
              className="inline-flex items-center justify-center w-7 h-7 @[460px]:w-8 @[460px]:h-8 rounded-xl text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors shrink-0 cursor-pointer"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <div
              ref={modeStripRef}
              role="group"
              aria-label="Execution modes"
              data-testid="composer-mode-strip"
              className="relative inline-flex items-center p-0.5 rounded-xl bg-zinc-100/90 dark:bg-white/[0.04] border border-zinc-200/70 dark:border-white/[0.06] shrink-0"
            >
              {/* Sliding active mode capsule */}
              <span
                aria-hidden="true"
                data-testid="composer-mode-capsule"
                data-active-mode={activeExecutionMode}
                style={{
                  width: `${modeCapsule.width}px`,
                  transform: `translate3d(${modeCapsule.left}px, 0, 0)${
                    modeCapsule.visible ? '' : ' scale(0.95)'
                  }`,
                }}
                className={`pointer-events-none absolute top-0.5 bottom-0.5 left-0 z-0 rounded-[9px] will-change-transform ${
                  modeCapsuleAnimated
                    ? 'transition-[transform,width,opacity,background-color,box-shadow] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none'
                    : ''
                } ${modeCapsule.visible && modeCapsule.width > 0 ? 'opacity-100' : 'opacity-0'} ${
                  activeExecutionMode === 'research'
                    ? 'bg-white dark:bg-cyan-500/18 shadow-xs ring-1 ring-cyan-500/20 dark:ring-cyan-400/30 dark:shadow-[0_1px_8px_-2px_rgba(6,182,212,0.32)]'
                    : activeExecutionMode === 'plan'
                    ? 'bg-white dark:bg-amber-500/18 shadow-xs ring-1 ring-amber-500/25 dark:ring-amber-400/30 dark:shadow-[0_1px_8px_-2px_rgba(245,158,11,0.28)]'
                    : 'bg-white dark:bg-emerald-500/18 shadow-xs ring-1 ring-emerald-500/20 dark:ring-emerald-400/30 dark:shadow-[0_1px_8px_-2px_rgba(16,185,129,0.28)]'
                }`}
              />

              {(() => {
                const isAgentActive = agentMode && !planMode && !deepResearchMode;
                return (
                  <button
                    ref={(el) => {
                      modeBtnRefs.current.agent = el;
                    }}
                    type="button"
                    data-testid="composer-agent-mode-toggle"
                    aria-pressed={isAgentActive}
                    title={
                      isAgentActive
                        ? 'Agent Mode active — click to switch to Direct Chat'
                        : 'Agent Mode: autonomous tools, Python & web search'
                    }
                    onClick={() => {
                      if (isAgentActive) {
                        onToggleAgentMode();
                      } else {
                        if (!agentMode) onToggleAgentMode();
                        if (planMode && onTogglePlanMode) onTogglePlanMode();
                        if (deepResearchMode && onToggleDeepResearchMode) {
                          onToggleDeepResearchMode();
                        }
                      }
                    }}
                    className={`relative z-10 inline-flex items-center gap-1 px-2 py-1 rounded-[9px] text-xs font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
                      isAgentActive
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                    }`}
                  >
                    <Bot className="w-3.5 h-3.5 shrink-0" />
                    <span className={isStreaming ? 'hidden @[740px]:inline' : 'hidden @[560px]:inline'}>
                      Agent
                    </span>
                  </button>
                );
              })()}

              {onTogglePlanMode && (
                <button
                  ref={(el) => {
                    modeBtnRefs.current.plan = el;
                  }}
                  type="button"
                  data-testid="composer-plan-mode-toggle"
                  aria-pressed={planMode}
                  title={
                    planMode
                      ? 'Plan Mode active — click to turn off'
                      : 'Plan Mode: read-only exploration & editable plan for approval'
                  }
                  onClick={onTogglePlanMode}
                  className={`relative z-10 inline-flex items-center gap-1 px-2 py-1 rounded-[9px] text-xs font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
                    planMode
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                  }`}
                >
                  <ClipboardList className="w-3.5 h-3.5 shrink-0" />
                  <span className={isStreaming ? 'hidden @[740px]:inline' : 'hidden @[560px]:inline'}>
                    Plan
                  </span>
                </button>
              )}

              {onToggleDeepResearchMode && (
                <button
                  ref={(el) => {
                    modeBtnRefs.current.research = el;
                  }}
                  type="button"
                  data-testid="composer-deep-research-toggle"
                  aria-pressed={deepResearchMode}
                  title={
                    deepResearchMode
                      ? 'Deep Research active — click to turn off'
                      : 'Deep Research: multi-source search & cited synthesis report'
                  }
                  onClick={onToggleDeepResearchMode}
                  className={`relative z-10 inline-flex items-center gap-1 px-2 py-1 rounded-[9px] text-xs font-medium transition-colors duration-200 whitespace-nowrap shrink-0 cursor-pointer ${
                    deepResearchMode
                      ? 'text-cyan-700 dark:text-cyan-300'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5 shrink-0" />
                  <span className={isStreaming ? 'hidden @[740px]:inline' : 'hidden @[560px]:inline'}>
                    Research
                  </span>
                </button>
              )}
            </div>

            {/* Consolidated Tools popover (Workspace scope, folder/URL, Auto-Verify, TTS, Profile, Skills, Budget) */}
            {(() => {
              const activeToolsCount =
                (workspaceToolsEnabled ? 1 : 0) +
                (ttsEnabled || isSpeaking ? 1 : 0) +
                (activeProfileId && activeProfileId !== 'standard' ? 1 : 0);
              return (
                <div ref={toolsMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    data-testid="composer-tools-btn"
                    aria-haspopup="dialog"
                    aria-expanded={toolsMenuOpen}
                    aria-label="Composer tools and options"
                    title="Tools: workspace scope, folder/URL import, profile, auto-verify, TTS & context budget"
                    onClick={() => {
                      setThinkingMenuOpen(false);
                      setBudgetMenuOpen(false);
                      setToolsMenuOpen((v) => !v);
                    }}
                    className={`inline-flex items-center gap-1.5 px-1.5 @[460px]:px-2 py-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      toolsMenuOpen
                        ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-950 dark:text-white'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <Sliders className="w-3.5 h-3.5 shrink-0" />
                    <span className={isStreaming ? 'hidden @[800px]:inline' : 'hidden @[620px]:inline'}>
                      Tools
                    </span>
                    {activeToolsCount > 0 && (
                      <span
                        className={`${
                          isStreaming ? 'hidden @[800px]:inline' : 'hidden @[620px]:inline'
                        } text-[11px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500`}
                      >
                        · {activeToolsCount}
                      </span>
                    )}
                  </button>

                  {toolsMenuOpen && (
                    <div
                      role="dialog"
                      aria-label="Composer tools"
                      data-testid="composer-tools-popover"
                      className="absolute bottom-full left-0 mb-2 w-72 max-w-[88vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 p-2 z-40 space-y-1.5"
                    >
                      {/* Everyday vs Developer session scope */}
                      {onSelectWorkspaceTier && (
                        <div className="px-2 py-1.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                              Session scope
                            </span>
                            <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                              {workspaceToolsEnabled ? '/developer' : '/everyday'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-zinc-100 dark:bg-white/[0.05]">
                            <button
                              type="button"
                              data-testid="tools-tier-everyday"
                              aria-pressed={!workspaceToolsEnabled}
                              onClick={() => onSelectWorkspaceTier('everyday')}
                              className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                                !workspaceToolsEnabled
                                  ? 'bg-white dark:bg-white/[0.12] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                              }`}
                            >
                              <Sparkles className="w-3 h-3 shrink-0" />
                              Everyday
                            </button>
                            <button
                              type="button"
                              data-testid="tools-tier-developer"
                              aria-pressed={Boolean(workspaceToolsEnabled)}
                              onClick={() => onSelectWorkspaceTier('developer')}
                              className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                                workspaceToolsEnabled
                                  ? 'bg-white dark:bg-white/[0.12] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                              }`}
                            >
                              <Code2 className="w-3 h-3 shrink-0" />
                              Developer
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="border-t border-zinc-200/70 dark:border-white/[0.06]" />

                      {/* Secondary attach & navigation actions */}
                      <div className="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setToolsMenuOpen(false);
                            folderInputRef.current?.click();
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2">
                            <FolderUp className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                            Import local folder
                          </span>
                        </button>

                        {onFetchUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              setToolsMenuOpen(false);
                              setUrlBarOpen(true);
                              setUrlError(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Globe className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              Fetch web URL
                            </span>
                          </button>
                        )}

                        {agentMode && !planMode && !deepResearchMode && onToggleAutoVerify && (
                          <button
                            type="button"
                            data-testid="composer-autoverify-toggle"
                            aria-pressed={autoVerifyEnabled}
                            onClick={onToggleAutoVerify}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <ShieldCheck className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              <span className="truncate">Auto-Verify edits</span>
                            </span>
                            <span
                              className={`text-[11px] font-medium shrink-0 ${
                                autoVerifyEnabled
                                  ? 'text-blue-600 dark:text-blue-400'
                                  : 'text-zinc-400 dark:text-zinc-500'
                              }`}
                            >
                              {autoVerifyEnabled ? 'On' : 'Off'}
                            </span>
                          </button>
                        )}

                        {onToggleTts && (
                          <button
                            type="button"
                            data-testid="composer-tts-btn"
                            disabled={!ttsSupported}
                            aria-pressed={isSpeaking || ttsEnabled}
                            onClick={onToggleTts}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-40 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              {isSpeaking ? (
                                <VolumeX className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              )}
                              <span className="truncate">
                                {isSpeaking ? 'Stop reading aloud' : 'Auto-read replies (TTS)'}
                              </span>
                            </span>
                            <span
                              className={`text-[11px] font-medium shrink-0 ${
                                ttsEnabled || isSpeaking
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : 'text-zinc-400 dark:text-zinc-500'
                              }`}
                            >
                              {isSpeaking ? 'Playing' : ttsEnabled ? 'On' : 'Off'}
                            </span>
                          </button>
                        )}

                        {profiles.length > 0 && onSelectProfile && (
                          <div>
                            <button
                              type="button"
                              data-testid="composer-profile-select"
                              aria-expanded={toolsProfilesExpanded}
                              onClick={() => setToolsProfilesExpanded((v) => !v)}
                              className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                <Bot className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                                <span className="truncate">Persona</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 shrink-0 max-w-[130px]">
                                <span className="truncate">{activeProfileObj?.name || 'Standard'}</span>
                                <ChevronDown
                                  className={`w-3 h-3 shrink-0 transition-transform ${
                                    toolsProfilesExpanded ? 'rotate-180' : ''
                                  }`}
                                />
                              </span>
                            </button>
                            {toolsProfilesExpanded && (
                              <div
                                role="listbox"
                                aria-label="Model profiles"
                                data-testid="composer-profile-menu"
                                className="mt-1 ml-2 pl-2 border-l border-zinc-200/80 dark:border-white/[0.08] max-h-40 overflow-y-auto space-y-0.5"
                              >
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
                                        setToolsProfilesExpanded(false);
                                      }}
                                      className={`w-full text-left px-2 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                                        selected
                                          ? 'bg-zinc-100 dark:bg-white/[0.08] text-zinc-950 dark:text-white font-medium'
                                          : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                                      }`}
                                    >
                                      <span className="truncate">{p.name}</span>
                                      {selected && <Check className="w-3 h-3 text-blue-500 shrink-0" />}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}

                        {onOpenSkills && (
                          <button
                            type="button"
                            onClick={() => {
                              setToolsMenuOpen(false);
                              onOpenSkills();
                            }}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <BookMarked className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              Skills library
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500">
                              {skills.length}
                            </span>
                          </button>
                        )}

                        {onOpenCommandPalette && (
                          <button
                            type="button"
                            onClick={() => {
                              setToolsMenuOpen(false);
                              onOpenCommandPalette();
                            }}
                            className="w-full px-2.5 py-1.5 rounded-xl text-left text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Command className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              Command palette
                            </span>
                            <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
                              ⌘K
                            </span>
                          </button>
                        )}
                      </div>

                      {contextBudget && (
                        <>
                          <div className="border-t border-zinc-200/70 dark:border-white/[0.06]" />
                          <div className="px-2 py-1 space-y-1.5">
                            <button
                              type="button"
                              onClick={() => setToolsBudgetExpanded((v) => !v)}
                              className="w-full flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <Gauge className="w-3 h-3 shrink-0" />
                                Context window
                              </span>
                              <span className="font-mono tabular-nums">
                                {contextBudget.percentUsed}% · {Math.round(contextBudget.numCtx / 1024)}K
                              </span>
                            </button>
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
                            {toolsBudgetExpanded && (
                              <div className="pt-1 space-y-1 text-[10.5px] font-mono">
                                {[
                                  ['System Prompt', contextBudget.categories.system],
                                  ['Tool Schemas', contextBudget.categories.tools],
                                  ['Memory & Skills', contextBudget.categories.memoryAndSkills],
                                  ['Chat History', contextBudget.categories.history],
                                  ['Attachments', contextBudget.categories.attachments],
                                  ['Tool Outputs', contextBudget.categories.toolOutputs],
                                  ...(promptTokenCount > 0 ? [['Draft Input', promptTokenCount]] : []),
                                ].map(([label, val]) => (
                                  <div
                                    key={String(label)}
                                    className="flex items-center justify-between text-zinc-500 dark:text-zinc-400"
                                  >
                                    <span>{label}</span>
                                    <span className="tabular-nums">{Number(val).toLocaleString()}</span>
                                  </div>
                                ))}
                                <div className="pt-1 border-t border-zinc-200/70 dark:border-white/[0.06] flex items-center justify-between text-zinc-700 dark:text-zinc-200 font-semibold">
                                  <span>Remaining</span>
                                  <span className="tabular-nums">
                                    {contextBudget.remaining.toLocaleString()} tok
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="hidden @[460px]:block h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5 shrink-0" />

            <ModelSelector
              models={models}
              selectedModel={selectedModel}
              onSelectModel={onSelectModel}
              loadedModels={loadedModels}
              onRefreshLoadedModels={onRefreshLoadedModels}
              onUnloadModel={onUnloadModel}
              isStreaming={isStreaming}
              isLlamaOffline={isLlamaOffline}
              onStartLlamaCpp={onStartLlamaCpp}
              startingLlamaCpp={startingLlamaCpp}
            />

            {/* Model-aware inline Thinking control: hidden when unsupported, Auto/On/Off menu for toggle models, Auto + effort selector for multi-level models */}
            {effectiveThinkingCapability.mode === 'toggle' && (
              <div ref={thinkingMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  data-testid="composer-thinking-quick-btn"
                  data-thinking-mode="toggle"
                  data-thinking-auto={autoThink ? 'true' : 'false'}
                  aria-haspopup="menu"
                  aria-expanded={thinkingMenuOpen}
                  aria-label={
                    autoThink
                      ? liveAutoPreview
                        ? `Thinking: ${formatThinkingDecisionLabel(liveAutoPreview)}`
                        : 'Thinking: Auto'
                      : thinkEnabled
                      ? 'Extended thinking: On'
                      : 'Extended thinking: Off'
                  }
                  title={
                    autoThink
                      ? liveAutoPreview
                        ? `Auto Think (${formatThinkingDecisionLabel(liveAutoPreview)}) — ${liveAutoPreview.reason || 'adapts per query'}`
                        : 'Auto Think ON — chooses thinking automatically per query'
                      : thinkEnabled
                      ? 'Extended Thinking ON — click to change'
                      : 'Extended Thinking OFF — click to change'
                  }
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setThinkingMenuOpen((open) => !open);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-1.5 @[440px]:px-2 py-1 text-xs font-medium transition-colors shrink-0 whitespace-nowrap cursor-pointer ${
                    autoThink
                      ? 'bg-[var(--accent-soft)] text-zinc-900 dark:text-zinc-100 ring-1 ring-[var(--accent-border)]/60 hover:bg-[var(--accent-soft)]'
                      : thinkEnabled
                      ? 'bg-blue-500/12 text-blue-700 dark:text-blue-300 hover:bg-blue-500/18'
                      : 'text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {autoThink ? (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hex)' }} />
                  ) : (
                    <Brain className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className={isStreaming ? 'hidden @[680px]:inline' : 'hidden @[500px]:inline'}>
                    {autoThink
                      ? liveAutoPreview
                        ? formatThinkingDecisionLabel(liveAutoPreview)
                        : 'Auto'
                      : thinkEnabled
                      ? 'Think'
                      : 'Off'}
                  </span>
                  <ChevronDown
                    className={`w-3 h-3 opacity-65 shrink-0 transition-transform ${
                      thinkingMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {thinkingMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Thinking mode"
                    data-testid="composer-thinking-menu"
                    className="absolute bottom-full left-0 mb-2 w-60 max-w-[85vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 p-1.5 z-40"
                  >
                    <div className="px-2.5 py-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        Thinking
                      </span>
                      <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                        Auto / On / Off
                      </span>
                    </div>
                    <div className="space-y-0.5 mt-0.5">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={autoThink}
                        data-testid="thinking-mode-auto"
                        onClick={() => {
                          onSetAutoThink?.(true);
                          setThinkingMenuOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          autoThink
                            ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Sparkles
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={autoThink ? { color: 'var(--accent-hex)' } : undefined}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium leading-tight">
                              <span>Auto</span>
                              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
                              <span className="font-normal text-[11px] text-zinc-500 dark:text-zinc-400">
                                Adaptive
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                              Think only when the query benefits from it
                            </div>
                          </div>
                        </div>
                        {autoThink && (
                          <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--accent-hex)' }} />
                        )}
                      </button>

                      <div className="my-1 border-t border-zinc-200/70 dark:border-white/[0.06]" />

                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!autoThink && thinkEnabled}
                        data-testid="thinking-toggle-on"
                        onClick={() => {
                          if (onChangeThinkingLevel) {
                            onChangeThinkingLevel('medium');
                          } else if (!thinkEnabled || autoThink) {
                            onSetAutoThink?.(false);
                            if (!thinkEnabled) onToggleThinkEnabled();
                          }
                          setThinkingMenuOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          !autoThink && thinkEnabled
                            ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Brain className="w-3.5 h-3.5 shrink-0 mt-0.5 text-zinc-400 dark:text-zinc-500" />
                          <div className="min-w-0">
                            <div className="text-xs font-medium leading-tight">On</div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                              Always enable extended thinking
                            </div>
                          </div>
                        </div>
                        {!autoThink && thinkEnabled && (
                          <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!autoThink && !thinkEnabled}
                        data-testid="thinking-toggle-off"
                        onClick={() => {
                          if (onChangeThinkingLevel) {
                            onChangeThinkingLevel('off');
                          } else if (thinkEnabled || autoThink) {
                            onSetAutoThink?.(false);
                            if (thinkEnabled) onToggleThinkEnabled();
                          }
                          setThinkingMenuOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          !autoThink && !thinkEnabled
                            ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Brain className="w-3.5 h-3.5 shrink-0 mt-0.5 text-zinc-400/60 dark:text-zinc-600" />
                          <div className="min-w-0">
                            <div className="text-xs font-medium leading-tight">Off</div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                              Always answer directly without thinking
                            </div>
                          </div>
                        </div>
                        {!autoThink && !thinkEnabled && (
                          <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {effectiveThinkingCapability.mode === 'levels' && (
              <div ref={thinkingMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  data-testid="composer-thinking-quick-btn"
                  data-thinking-mode="levels"
                  data-thinking-auto={autoThink ? 'true' : 'false'}
                  data-thinking-level={activeThinkingLevel}
                  aria-haspopup="menu"
                  aria-expanded={thinkingMenuOpen}
                  aria-label={
                    autoThink
                      ? liveAutoPreview
                        ? `Thinking effort: ${formatThinkingDecisionLabel(liveAutoPreview)}`
                        : 'Thinking effort: Auto'
                      : `Thinking effort: ${THINKING_LEVEL_META[activeThinkingLevel].label}`
                  }
                  title={
                    autoThink
                      ? liveAutoPreview
                        ? `Auto Think (${formatThinkingDecisionLabel(liveAutoPreview)}) — ${liveAutoPreview.reason || 'adapts effort per query'}`
                        : 'Auto Think ON — chooses effort depth automatically per query'
                      : `Thinking effort: ${THINKING_LEVEL_META[activeThinkingLevel].label} (${THINKING_LEVEL_META[activeThinkingLevel].description})`
                  }
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setThinkingMenuOpen((open) => !open);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-1.5 @[420px]:px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    autoThink
                      ? 'bg-[var(--accent-soft)] text-zinc-900 dark:text-zinc-100 ring-1 ring-[var(--accent-border)]/60 hover:bg-[var(--accent-soft)]'
                      : activeThinkingLevel !== 'off'
                      ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/16'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {autoThink ? (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hex)' }} />
                  ) : (
                    <ThinkingDepthBars level={activeThinkingLevel} />
                  )}
                  <span className={isStreaming ? 'hidden @[680px]:inline' : 'hidden @[500px]:inline'}>
                    {autoThink
                      ? liveAutoPreview
                        ? formatThinkingDecisionLabel(liveAutoPreview)
                        : 'Auto'
                      : THINKING_LEVEL_META[activeThinkingLevel].shortLabel}
                  </span>
                  <ChevronDown
                    className={`w-3 h-3 opacity-65 shrink-0 transition-transform ${
                      thinkingMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {thinkingMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Thinking effort levels"
                    data-testid="composer-thinking-menu"
                    className="absolute bottom-full left-0 mb-2 w-60 max-w-[85vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 p-1.5 z-40"
                  >
                    <div className="px-2.5 py-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        Thinking effort
                      </span>
                      <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                        {effectiveThinkingCapability.levels.length} levels
                      </span>
                    </div>
                    <div className="space-y-0.5 mt-0.5">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={autoThink}
                        data-testid="thinking-mode-auto"
                        onClick={() => {
                          onSetAutoThink?.(true);
                          setThinkingMenuOpen(false);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                          autoThink
                            ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50'
                            : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <Sparkles
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={autoThink ? { color: 'var(--accent-hex)' } : undefined}
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-medium leading-tight">
                              <span>Auto</span>
                              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">·</span>
                              <span className="font-normal text-[11px] text-zinc-500 dark:text-zinc-400">
                                Adaptive
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                              Picks thinking depth per query
                            </div>
                          </div>
                        </div>
                        {autoThink && (
                          <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--accent-hex)' }} />
                        )}
                      </button>

                      <div className="my-1 border-t border-zinc-200/70 dark:border-white/[0.06]" />

                      {effectiveThinkingCapability.levels.map((level) => {
                        const meta = THINKING_LEVEL_META[level];
                        const selected = !autoThink && activeThinkingLevel === level;
                        return (
                          <button
                            key={level}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            data-testid={`thinking-level-option-${level}`}
                            onClick={() => {
                              onChangeThinkingLevel?.(level);
                              setThinkingMenuOpen(false);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-xl transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                              selected
                                ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.05]'
                            }`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <ThinkingDepthBars
                                level={level}
                                className={`mt-0.5 ${
                                  selected
                                    ? 'text-blue-600 dark:text-blue-400'
                                    : 'text-zinc-400 dark:text-zinc-500'
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-xs font-medium leading-tight">
                                  <span>{meta.label}</span>
                                  <span
                                    aria-hidden="true"
                                    className="text-zinc-300 dark:text-zinc-600"
                                  >
                                    ·
                                  </span>
                                  <span className="font-normal text-[11px] text-zinc-500 dark:text-zinc-400">
                                    {meta.everydayHint}
                                  </span>
                                </div>
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug mt-0.5">
                                  {meta.description}
                                </div>
                              </div>
                            </div>
                            {selected && (
                              <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {!effectiveThinkingCapability.canDisable && (
                      <div className="mt-1.5 pt-1.5 px-2.5 pb-1 border-t border-zinc-200/70 dark:border-white/[0.06] text-[10.5px] text-zinc-400 dark:text-zinc-500 leading-snug">
                        Always enabled on this model; choose reasoning depth.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Only surface context budget inline when approaching or hitting capacity */}
            {contextBudget && (contextBudget.status === 'warning' || contextBudget.status === 'critical') && (
              <div ref={budgetMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  data-testid="context-budget-btn"
                  onClick={() => setBudgetMenuOpen((v) => !v)}
                  aria-expanded={budgetMenuOpen}
                  title="Context window nearly full — click to inspect"
                  className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[11px] font-mono tabular-nums transition-colors cursor-pointer ${
                    contextBudget.status === 'critical'
                      ? 'bg-red-500/12 text-red-600 dark:text-red-400'
                      : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                  }`}
                >
                  <Gauge className="w-3 h-3 shrink-0" />
                  <span>{contextBudget.percentUsed}%</span>
                </button>
                {budgetMenuOpen && (
                  <div
                    data-testid="context-budget-popover"
                    className="absolute bottom-full right-0 mb-2 w-72 rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/25 dark:shadow-black/60 p-3.5 z-40 space-y-2.5"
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
                        className={contextBudget.status === 'critical' ? 'h-full bg-red-500' : 'h-full bg-amber-500'}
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
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              data-testid="composer-dictation-btn"
              onClick={handleToggleDictation}
              aria-pressed={dictating || dictationTranscribing}
              aria-label={
                dictationPending
                  ? 'Cancel microphone permission request'
                  : dictationTranscribing
                  ? 'Cancel local transcription'
                  : dictating
                  ? 'Stop voice dictation'
                  : 'Start voice dictation'
              }
              title={
                dictationPending
                  ? 'Waiting for microphone permission — click to cancel'
                  : dictationTranscribing
                  ? 'Transcribing — click to cancel'
                  : dictating
                  ? 'Stop voice dictation'
                  : 'Voice dictation'
              }
              className={`inline-flex items-center justify-center w-7 h-7 @[460px]:w-8 @[460px]:h-8 rounded-xl transition-colors shrink-0 cursor-pointer ${
                dictationPending || dictationTranscribing
                  ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                  : dictating
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
              }`}
            >
              {dictationPending || dictationTranscribing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : dictating ? (
                <MicOff className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
            </button>

            {onOpenVoiceChat && (
              <button
                type="button"
                data-testid="composer-voice-chat-btn"
                onClick={() => {
                  if (
                    dictating ||
                    dictationPending ||
                    dictationTranscribing ||
                    isDictationActiveOrPending(dictationGateRef.current)
                  ) {
                    stopDictation(true);
                  }
                  onOpenVoiceChat();
                }}
                aria-label="Open live voice chat"
                title="Open live hands-free Voice Chat"
                className={`${
                  isStreaming ? 'hidden @[460px]:inline-flex' : 'inline-flex'
                } items-center justify-center w-7 h-7 @[460px]:w-8 @[460px]:h-8 rounded-xl text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.07] transition-colors shrink-0 cursor-pointer`}
              >
                <AudioLines className="w-4 h-4" />
              </button>
            )}

            {isStreaming ? (
              <div className="flex items-center gap-1 shrink-0">
                {canLiveSteer && onSteerPrompt && (
                  <button
                    type="button"
                    data-testid="composer-steer-btn"
                    onClick={onSteerPrompt}
                    disabled={!hasDraftInput}
                    aria-label="Steer running agent on next step"
                    title="Inject into active agent on next step (Cmd/Ctrl+Enter)"
                    className="inline-flex items-center gap-1 px-2 @[660px]:px-2.5 py-1.5 rounded-full bg-blue-600/12 hover:bg-blue-600/20 dark:bg-blue-500/20 dark:hover:bg-blue-500/30 disabled:opacity-35 disabled:pointer-events-none text-blue-700 dark:text-blue-300 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" />
                    <span className="hidden @[660px]:inline">Steer</span>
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
                    className="inline-flex items-center gap-1 px-2 @[660px]:px-2.5 py-1.5 rounded-full bg-zinc-200 hover:bg-zinc-300 dark:bg-white/[0.1] dark:hover:bg-white/[0.16] disabled:opacity-35 disabled:pointer-events-none text-zinc-900 dark:text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    <span className="hidden @[660px]:inline">Queue</span>
                  </button>
                )}
                {canSynthesizeNow && onSynthesizeNow && (
                  <button
                    type="button"
                    data-testid="composer-synthesize-now-btn"
                    onClick={onSynthesizeNow}
                    disabled={synthesizeNowPending}
                    aria-label="Stop researching and synthesize final answer now"
                    title="Stop searching where it is and write the final answer from everything gathered so far"
                    className={`inline-flex items-center gap-1 px-2 @[720px]:px-2.5 py-1.5 rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      synthesizeNowPending
                        ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 opacity-80 cursor-default'
                        : 'bg-cyan-600/12 hover:bg-cyan-600/20 dark:bg-cyan-500/18 dark:hover:bg-cyan-500/28 text-cyan-700 dark:text-cyan-300'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden @[720px]:inline">
                      {synthesizeNowPending ? 'Synthesizing…' : 'Synthesize now'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop generation"
                  title="Stop generation"
                  className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors shrink-0 cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (
                    dictating ||
                    dictationPending ||
                    dictationTranscribing ||
                    isDictationActiveOrPending(dictationGateRef.current)
                  ) {
                    stopDictation(true);
                  }
                  onSubmit();
                }}
                disabled={!hasDraftInput}
                aria-label="Send prompt"
                title="Send prompt (Enter)"
                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-[var(--accent-hex)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] active:scale-95 disabled:opacity-25 disabled:pointer-events-none shadow-xs transition-all duration-150 shrink-0 cursor-pointer"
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
