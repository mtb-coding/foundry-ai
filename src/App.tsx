import React, { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDown,
  AudioLines,
  BookMarked,
  Bot,
  Brain,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Code2,
  Columns2,
  Compass,
  EyeOff,
  FileCode2,
  FileDown,
  FileText,
  FolderKanban,
  GitBranch,
  HardDriveDownload,
  History,
  Keyboard,
  Layers,
  ListTree,
  Loader2,
  MessageSquare,
  Moon,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AgentRound,
  AgentToolStep,
  ArtifactType,
  ArtifactVersion,
  AskUserAnswerMap,
  AskUserRequest,
  ChatMessage,
  GenerationStats,
  InferenceSettings,
  McpToolDescriptor,
  MemoryEntry,
  MessageArtifactRef,
  ModelProfile,
  ModelThinkingCapability,
  OllamaModelInfo,
  ParsedArtifact,
  ParsedFileOp,
  ParsedPatchOp,
  QuotedExcerpt,
  RagChunkHit,
  Routine,
  RoutineRun,
  SkillEntry,
  StudioProject,
  StudioSession,
  ThinkingEffort,
  ToolApprovalRule,
  UploadedAttachment,
  WorkspaceFile,
} from './types/harness';
import {
  NO_THINKING_CAPABILITY,
  TOGGLE_THINKING_CAPABILITY,
  hasThinkingTextInMessages,
  mergeThinkingCapabilityMonotonic,
  resolveModelThinkingCapability,
} from './utils/thinkingLevels';
import { resolveAutoThinkingAsync } from './utils/autoThinking';
import {
  parseLeadingModeSlashCommand,
  parseLeadingWorkspaceTierSlashCommand,
  type ExecutionMode,
  type WorkspaceToolTier,
} from './utils/modeSlashCommands';
import { getEmptyStateContent } from './utils/emptyStateContent';
import {
  resolveEffectiveTheme,
  resolveStudioThemePreset,
  resolveThemePreference,
  STORAGE_THEME_PRESET_KEY,
  type StudioThemePresetId,
  type ThemePreference,
} from './utils/studioTheme';
import { matchGlobalShortcut } from './utils/keyboardShortcuts';
import { buildStudioFilePathForCodeBlock } from './utils/codeBlockUtils';
import {
  buildConversationOutline,
  STORAGE_OUTLINE_PINNED_KEY,
} from './utils/conversationOutline';
import { ThemePresetPopover } from './components/ThemePresetPopover';
import { EmptyChatWelcome } from './components/EmptyChatWelcome';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { ConversationOutlineRail } from './components/ConversationOutlineRail';
import { removeApprovalRule, upsertApprovalRule } from './utils/approvalRules';
import {
  buildHarnessSystemPrompt,
  getExtensionForArtifact,
  inferLanguageFromPath,
  parseAssistantResponse,
  shouldApplyInlineWorkspaceMutation,
} from './utils/harnessParser';
import { normalizeFilePath } from './utils/workspaceTree';
import { mergeMessageAttachments } from './utils/chatAttachments';
import {
  checkProviderHealth,
  clearThinkingSupportCache,
  extractMemoriesWithModel,
  fetchRunningModels,
  generateChatTitleWithOllama,
  generateFollowUpsWithOllama,
  generateProviderEmbeddings,
  resolveModelCapabilities,
  runStudioInlineEditWithModel,
  streamOllamaChat,
  summarizeCompactionWithOllama,
  unloadOllamaModel,
  type OllamaCachePrefix,
} from './utils/ollamaClient';
import {
  fetchLlamaCppProps,
  fetchLlamaCppRouterModels,
  scanLlamaCppCapabilities,
  startLlamaCppServer,
  unloadLlamaCppModel,
} from './utils/llamaCppApi';
import {
  DEFAULT_LLAMACPP_CONFIG,
  detectThinkingFromLlamaProps,
  matchLlamaScannedCapability,
  normalizeLlamaCppConfig,
  type LlamaCppScannedCapability,
} from './utils/llamaCppManager';
import {
  applyCachedOpenAiCapabilities,
  cacheOpenAiThinkingCapability,
  cacheOpenAiVisionCapability,
  getCachedOpenAiThinkingCapability,
  getCachedOpenAiVisionCapability,
} from './utils/openaiClient';
import {
  buildDemoRoutineOutput,
  DEMO_LOCAL_MODELS,
  streamDemoResponse,
} from './utils/demoResponder';
import {
  collectUnlockedDeferredToolsFromMessages,
  extractStreamingArtifactsFromSteps,
  filterActiveAgentTools,
  resolveArtifactVersionEntry,
  runLiveOllamaAgentLoop,
} from './utils/agentRunner';
import { computeContextBudget } from './utils/contextBudget';
import {
  CLOUD_PROVIDER_LABELS,
  decideLocalModelRoute,
  parseDecisionModelSpec,
  type RoutingContender,
  type RoutingDecisionOutcome,
} from './utils/modelRouting';
import { discoverMcpTools } from './utils/mcpClient';
import {
  fetchServerRoutinesState,
  hydratePersistenceState,
  markSessionsSaved,
  onSessionSaveProblem,
  PERSISTENCE_KEYS,
  persistKv,
  persistRoutines,
  persistSessions,
  searchHistoryFullText,
  type HistorySearchHit,
} from './utils/persistence';
import { applySurgicalPatch } from './utils/surgicalPatch';
import { planContextCompaction } from './utils/contextCompaction';
import {
  filterActiveMemories,
  memoriesExceedPromptBudget,
  upsertMemoryEntry,
} from './utils/memoryStore';
import {
  buildMemoryQueryText,
  prepareTurnEmbeddings,
  resolveMemoryRanking,
  searchMemoriesRanked,
} from './utils/memoryRanking';
import {
  formatRagContextBlock,
  generateLocalDemoEmbedding,
  indexWorkspaceFilesIncremental,
  isLikelyEmbeddingModel,
  isWorkspaceIndexFresh,
  removeFileFromWorkspaceIndex,
  resolveActiveEmbeddingModel,
  searchVectorIndex,
  updateWorkspaceIndexForFile,
  type SemanticSearchHit,
  type WorkspaceVectorIndex,
} from './utils/embeddings';
import {
  bindLocalDirectory,
  deleteDiskFile,
  execWorkspaceCommand,
  getPythonRuntimeStatus,
  readDiskText,
  runPythonCode,
  syncDiskWorkspace,
  writeDiskFile,
} from './utils/workspaceApi';
import { resolveSessionWorkspaceToolsEnabled } from './utils/everydayMode';
import { collectPythonStagedFiles } from './utils/pythonDataHelpers';
import { groupSessionsByLastUsed } from './utils/chatDateGroups';
import {
  applyDiskChanges,
  hasDiskChanges,
  withoutPaths,
  type DiskChanges,
  type WorkspaceDiskAccess,
} from './utils/workspaceDisk';
import {
  fetchProxiedWebImageForModel,
  fetchUrlAsMarkdown,
  searchWeb,
  searchWebImages,
} from './utils/webApi';
import { appendUniqueQuote } from './utils/messageQuotes';
import { isHtmlDocumentContent } from './utils/documentExport';
import {
  exportConversation,
  type ConversationExportFormat,
} from './utils/conversationExport';
import { classifyStreamError } from './utils/streamInterruption';
import {
  extractTextFromDocxBytes,
  extractTextFromPdfViaBackend,
  isDocxFile,
  isImageFile,
  isPdfFile,
} from './utils/documentExtract';
import {
  createEditedVersion,
  createFormatChangedVersion,
  createPatchedVersion,
  createRestoredVersion,
  renameArtifactInVersions,
  togglePinnedArtifactId,
} from './utils/artifactVersions';
import {
  collectLibraryImages,
  findLatestSessionImage,
  normalizeImageGenSettings,
  parseImageSlashCommand,
} from './utils/imageGen';
import { generateImageViaFoundry } from './utils/imageGenApi';
import type { LoadedModelEntry } from './components/ModelSelector';
import {
  deleteCustomProfile,
  getAllProfiles,
  loadCustomProfiles,
  resolveActiveProfile,
  saveCustomProfiles,
  upsertCustomProfile,
} from './utils/modelProfiles';
import {
  appendRoutineRun,
  computeLatestSeenTimestamp,
  computeNextRunAt,
  countUnreadRoutineRuns,
  deleteRoutineEntry,
  evaluateDueRoutines,
  findRoutineByTarget,
  formatRoutineWorkspaceScope,
  loadRoutineLastSeenAt,
  loadRoutineNotificationsEnabled,
  loadRoutineRuns,
  loadRoutines,
  patchRoutineEntry,
  resolveRoutineWorkspace,
  saveRoutineLastSeenAt,
  saveRoutineNotificationsEnabled,
  saveRoutineRuns,
  saveRoutines,
  updateRoutineRun,
  upsertRoutineEntry,
  type RoutineInput,
} from './utils/routineStore';
import {
  cloneWorkspaceSnapshot,
  diffWorkspaceSnapshots,
  keepChangedFiles,
  planTurnRevert,
  trimSessionSnapshots,
} from './utils/workspaceCheckpoints';
import {
  createFoundryBackup,
  mergeFoundryBackup,
  sanitizeImportedSettings,
  sortAndFilterSessions,
  type FoundryBackupBundle,
} from './utils/sessionBackup';
import {
  clearSessionQueue,
  consumeSteeringPrompts,
  dequeuePrompt,
  enqueuePrompt,
  formatSteeringPromptText,
  getSessionQueue,
  loadPromptQueues,
  moveQueuedPromptDown,
  moveQueuedPromptUp,
  removeQueuedPrompt,
  savePromptQueues,
  toggleQueuedPromptMode,
  type QueuedPrompt,
  type SessionPromptQueues,
} from './utils/promptQueue';
import {
  extractInvokedSkills,
  findSkillByTarget,
  getDefaultSkills,
  loadSkills,
  saveSkills,
  upsertSkillEntry,
  type UpsertSkillInput,
} from './utils/skillStore';
import {
  applyDemoRegenerateModifier,
  buildRegenerateModifierInstruction,
  type RegenerateModifierId,
} from './utils/regenerateModifiers';
import { toggleIncognitoSession } from './utils/incognitoState';
import { ChatMessageCard } from './components/ChatMessageCard';
import { LazyPanel } from './components/ErrorBoundary';
import { VibeComposer } from './components/VibeComposer';
import { AskUserCard } from './components/AskUserCard';
import { RoutingDisambiguationCard } from './components/RoutingDisambiguationCard';
import { findActiveClarificationStep } from './utils/agentActivityTimeline';
import { CommandPalette } from './components/CommandPalette';
import { ProjectModal } from './components/ProjectModal';
import { SaveProblemNotice } from './components/SaveProblemNotice';
import { createDiskMirror, type DiskMirrorFailure } from './utils/diskMirror';
import type { SessionSaveProblem } from './utils/sessionSaver';
import {
  APP_VERSION,
  createInitialReleasesState,
  fetchAppReleases,
  formatVersionTag,
  type AppReleasesState,
} from './utils/appVersion';
import type { CodeIntelSubTab } from './components/CodeIntelPanel';
import { collectRepoRules } from './utils/repoRules';
import { fetchDiskRepoRulesApi } from './utils/harnessAdvancedApi';
import {
  clearDraftForSession,
  computeScrollFollowState,
  findInChatMatches,
  loadDraftMap,
  saveDraftForSession,
} from './utils/chatUX';
import {
  DEFAULT_VOICE_SETTINGS,
  isAnyVoiceTtsAvailable,
  resolveVoiceSettings,
  speakWithLocalVoice,
  stopLocalVoicePlayback,
  unlockLocalVoiceAudioContext,
} from './utils/localVoice';
import { buildVoiceSessionTitle } from './utils/voiceActivity';
import { playCompletionChime, setTabCompletionBadge } from './utils/completionNotify';
import {
  aggregateSessionCost,
  checkSessionSpendCap,
  formatCostUsd,
} from './utils/costAndCaching';
import {
  createVersionBranch,
  getVersionInfoByGroup,
  switchMessageVersion,
} from './utils/messageVersions';
import {
  PROJECT_COLOR_DOT_CLASSES,
  buildProjectContextBlock,
  deleteProject as deleteProjectFromList,
  loadProjects,
  mergeProjectAndSessionFiles,
  saveProjects,
  upsertProject,
} from './utils/projectStore';
import { extractSourcesFromTurn } from './utils/messageSources';
import {
  DEFAULT_SPLIT_PERCENT,
  MAX_SPLIT_PERCENT,
  MIN_SPLIT_PERCENT,
  computeSplitPercentFromPointer,
  getWorkspacePaneClasses,
  sanitizeInterruptedAgentSteps,
  stepSplitPercent,
} from './utils/workspaceSplit';
import { useShallowStable } from './utils/useShallowStable';
import { useStableCallbacks } from './utils/useStableCallbacks';

const ArtifactStudio = lazy(() =>
  import('./components/ArtifactStudio').then((m) => ({ default: m.ArtifactStudio }))
);
const ArtifactsLibraryView = lazy(() =>
  import('./components/ArtifactsLibraryView').then((m) => ({ default: m.ArtifactsLibraryView }))
);
const BackupModal = lazy(() =>
  import('./components/BackupModal').then((m) => ({ default: m.BackupModal }))
);
const ChangelogModal = lazy(() =>
  import('./components/ChangelogModal').then((m) => ({ default: m.ChangelogModal }))
);
const CodeIntelPanel = lazy(() =>
  import('./components/CodeIntelPanel').then((m) => ({ default: m.CodeIntelPanel }))
);
const DiffViewerModal = lazy(() =>
  import('./components/DiffViewerModal').then((m) => ({ default: m.DiffViewerModal }))
);
const GitPanel = lazy(() =>
  import('./components/GitPanel').then((m) => ({ default: m.GitPanel }))
);
const MemoryModal = lazy(() =>
  import('./components/MemoryModal').then((m) => ({ default: m.MemoryModal }))
);
const RoutinesView = lazy(() =>
  import('./components/RoutinesView').then((m) => ({ default: m.RoutinesView }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const SkillsModal = lazy(() =>
  import('./components/SkillsModal').then((m) => ({ default: m.SkillsModal }))
);
const TerminalPanel = lazy(() =>
  import('./components/TerminalPanel').then((m) => ({ default: m.TerminalPanel }))
);
const VoiceChatView = lazy(() =>
  import('./components/VoiceChatView').then((m) => ({ default: m.VoiceChatView }))
);
const WorkspaceExplorer = lazy(() =>
  import('./components/WorkspaceExplorer').then((m) => ({ default: m.WorkspaceExplorer }))
);

const STORAGE_SESSIONS_KEY = 'foundry_sessions_v1';
const STORAGE_ACTIVE_ID_KEY = 'foundry_active_session_v1';
const STORAGE_SETTINGS_KEY = 'foundry_settings_v1';
const STORAGE_THEME_KEY = 'foundry_theme_v1';
const STORAGE_MEMORIES_KEY = 'foundry_memories_v1';

const DEFAULT_SETTINGS: InferenceSettings = {
  endpoint: 'http://127.0.0.1:11434',
  transport: 'proxy',
  demoMode: true,
  agentMode: true,
  maxAgentSteps: 6,
  requirePatchApproval: false,
  autoApprovePatches: true,
  requireCommandApproval: true,
  requireDeleteApproval: true,
  approvalRules: [],
  autoVerifyEnabled: true,
  autoVerifyCommand: 'auto',
  autoVerifyMaxRetries: 2,
  temperature: 0.4,
  topP: 0.9,
  topK: 40,
  numCtx: 32768,
  maxTokens: 4096,
  systemPreset: 'standard',
  customSystemPrompt: '',
  autoApplyFiles: true,
  autoOpenArtifact: true,
  embeddingModel: 'auto',
  ragEnabled: true,
  ragTopK: 4,
  autoCompact: true,
  compactThresholdRatio: 0.72,
  memoryEnabled: true,
  webToolsEnabled: true,
  pythonToolEnabled: true,
  autoLeanEverydayMode: true,
  thinkEnabled: true,
  thinkingLevel: 'medium',
  autoThink: true,
  autoThinkClassifier: 'auto',
  autoThinkSensitivity: 'balanced',
  maxThinkingTokens: 1024,
  activeProfileId: 'standard',
  provider: 'ollama',
  cloudProvidersEnabled: false,
  cloudProvider: 'gemini',
  cloudCustomEndpoint: '',
  cloudCustomModel: '',
  promptCachingEnabled: true,
  cloudSpendLimitUsd: 0,
  sandboxMode: 'off',
  sandboxAllowNetwork: false,
  openaiEndpoint: 'http://127.0.0.1:1234/v1',
  openaiPreset: 'lmstudio',
  modelRouting: {
    enabled: false,
    decisionModel: '',
    fastModel: '',
    codingModel: '',
    reasoningModel: '',
    visionModel: '',
    confidenceThreshold: 0.55,
    tieMargin: 0.12,
    ambiguityPolicy: 'ask_user',
  },
  voice: DEFAULT_VOICE_SETTINGS,
};

interface StarterCardItem {
  title: string;
  subtitle: string;
  prompt: string;
}

function getStarterCardsForMode(opts: {
  agentMode: boolean;
  planMode: boolean;
  deepResearchMode: boolean;
  workspaceToolsEnabled: boolean;
}) {
  return getEmptyStateContent(opts);
}

function createEmptySession(model: string): StudioSession {
  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New Session',
    updatedAt: Date.now(),
    model,
    messages: [],
    files: {},
    artifactVersions: {},
  };
}

function loadInitialSettings(): InferenceSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      delete parsed.openaiApiKey;
      const cloudProvidersEnabled = parsed.cloudProvidersEnabled === true;
      const autoApprovePatches =
        typeof parsed.autoApprovePatches === 'boolean' ? parsed.autoApprovePatches : true;
      const autoThink =
        typeof parsed.autoThink === 'boolean'
          ? parsed.autoThink
          : parsed.thinkEnabled === false
          ? false
          : true;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        autoThink,
        autoThinkClassifier: parsed.autoThinkClassifier || 'auto',
        autoThinkSensitivity: parsed.autoThinkSensitivity || 'balanced',
        cloudProvidersEnabled,
        provider:
          parsed.provider === 'cloud' && !cloudProvidersEnabled
            ? 'ollama'
            : parsed.provider || 'ollama',
        autoApprovePatches,
        requirePatchApproval: !autoApprovePatches,
        approvalRules: Array.isArray(parsed.approvalRules) ? parsed.approvalRules : [],
        systemPreset: parsed.systemPreset === 'custom' ? 'custom' : 'standard',
        voice: resolveVoiceSettings(parsed.voice),
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS;
}

function loadInitialMemories(): MemoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_MEMORIES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

function loadInitialSessions(fallbackModel: string): StudioSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return sanitizeInterruptedAgentSteps(parsed);
      }
    }
  } catch {
    // ignore
  }
  return [createEmptySession(fallbackModel)];
}

export default function App() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    try {
      return resolveThemePreference(localStorage.getItem(STORAGE_THEME_KEY));
    } catch {
      return 'dark';
    }
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return true;
    }
  });

  const theme: 'dark' | 'light' = resolveEffectiveTheme(themePreference, systemPrefersDark);

  const [themePreset, setThemePreset] = useState<StudioThemePresetId>(() => {
    try {
      return resolveStudioThemePreset(localStorage.getItem(STORAGE_THEME_PRESET_KEY));
    } catch {
      return 'warm';
    }
  });

  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [outlinePinned, setOutlinePinned] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_OUTLINE_PINNED_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [settings, setSettings] = useState<InferenceSettings>(loadInitialSettings);
  const settingsRef = useRef<InferenceSettings>(settings);
  settingsRef.current = settings;
  const [liveModels, setLiveModels] = useState<OllamaModelInfo[]>([]);
  const [liveModelsVersion, setLiveModelsVersion] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState<{
    ok: boolean;
    version: string | null;
    error?: string;
    checking: boolean;
  }>({ ok: false, version: null, checking: false });

  const availableModels = useMemo(
    () => (settings.demoMode || liveModels.length === 0 ? DEMO_LOCAL_MODELS : liveModels),
    [settings.demoMode, liveModels]
  );

  const chatModels = useMemo(() => {
    const filtered = availableModels.filter(
      (m) => !(m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family))
    );
    return filtered.length > 0 ? filtered : availableModels;
  }, [availableModels]);

  const activeEmbeddingModel = useMemo(
    () => resolveActiveEmbeddingModel(settings.embeddingModel, availableModels),
    [settings.embeddingModel, availableModels]
  );

  const [sessions, setSessions] = useState<StudioSession[]>(() =>
    loadInitialSessions(DEMO_LOCAL_MODELS[0].name)
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ACTIVE_ID_KEY);
      return saved || sessions[0]?.id || '';
    } catch {
      return sessions[0]?.id || '';
    }
  });

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );
  const sessionCostSummary = useMemo(
    () => aggregateSessionCost(activeSession.messages),
    [activeSession.messages]
  );
  const sessionSpendCap = useMemo(
    () => checkSessionSpendCap(sessionCostSummary.totalCostUsd, settings.cloudSpendLimitUsd),
    [sessionCostSummary.totalCostUsd, settings.cloudSpendLimitUsd]
  );
  const sessionsRef = useRef<StudioSession[]>(sessions);
  sessionsRef.current = sessions;

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [studioTab, setStudioTab] = useState<'artifact' | 'files' | 'terminal' | 'git' | 'intel'>('artifact');
  const [intelSubTab, setIntelSubTab] = useState<CodeIntelSubTab>('symbols');
  const [layoutMode, setLayoutMode] = useState<'split' | 'chat' | 'studio'>('chat');
  const [mobileTab, setMobileTab] = useState<'chat' | 'studio'>('chat');
  const [splitPercent, setSplitPercent] = useState(DEFAULT_SPLIT_PERCENT);
  const [isResizing, setIsResizing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<string | undefined>(undefined);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryInitialTab, setMemoryInitialTab] = useState<'saved' | 'import'>('saved');
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [releasesState, setReleasesState] = useState<AppReleasesState>(() =>
    createInitialReleasesState(APP_VERSION)
  );
  const releasesAbortRef = useRef<AbortController | null>(null);

  const refreshAppReleases = useCallback(async (force = false) => {
    releasesAbortRef.current?.abort();
    const controller = new AbortController();
    releasesAbortRef.current = controller;
    setReleasesState((prev) => ({ ...prev, loading: true }));
    try {
      const result = await fetchAppReleases({ force, signal: controller.signal });
      if (controller.signal.aborted) return;
      setReleasesState((prev) => ({
        ...result,
        // Keep previously loaded releases visible if a manual refresh fails offline
        releases: result.releases.length > 0 ? result.releases : prev.releases,
        latestVersion: result.latestVersion ?? prev.latestVersion,
        latestReleaseUrl:
          result.releases.length > 0 ? result.latestReleaseUrl : prev.latestReleaseUrl,
        updateAvailable:
          result.releases.length > 0 ? result.updateAvailable : prev.updateAvailable,
        loading: false,
      }));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setReleasesState((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    void refreshAppReleases(false);
    return () => {
      releasesAbortRef.current?.abort();
    };
  }, [refreshAppReleases]);
  const [diffModalMessageId, setDiffModalMessageId] = useState<string | null>(null);
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  const [historySearchHits, setHistorySearchHits] = useState<HistorySearchHit[]>([]);
  const [planMode, setPlanMode] = useState(false);
  const planModeRef = useRef(planMode);
  planModeRef.current = planMode;
  const [deepResearchMode, setDeepResearchMode] = useState(false);
  const deepResearchModeRef = useRef(deepResearchMode);
  deepResearchModeRef.current = deepResearchMode;
  const [activeTurnDeepResearch, setActiveTurnDeepResearch] = useState(false);
  const [synthesizeNowRequested, setSynthesizeNowRequested] = useState(false);
  const synthesizeNowRequestedRef = useRef(false);
  const [sessionApprovalRules, setSessionApprovalRules] = useState<ToolApprovalRule[]>([]);
  const sessionApprovalRulesRef = useRef<ToolApprovalRule[]>(sessionApprovalRules);
  sessionApprovalRulesRef.current = sessionApprovalRules;

  const handleSelectExecutionMode = useCallback((mode: ExecutionMode) => {
    if (mode === 'agent') {
      setPlanMode(false);
      setDeepResearchMode(false);
      setSettings((curr) => (curr.agentMode ? curr : { ...curr, agentMode: true }));
    } else if (mode === 'plan') {
      setDeepResearchMode(false);
      setPlanMode(true);
      setSettings((curr) => (curr.agentMode ? curr : { ...curr, agentMode: true }));
      setSessions((prevList) =>
        prevList.map((s) =>
          s.id === activeSession.id && s.workspaceToolsOverride === 'everyday'
            ? { ...s, workspaceToolsOverride: undefined }
            : s
        )
      );
    } else if (mode === 'research') {
      setPlanMode(false);
      setDeepResearchMode(true);
      setSettings((curr) =>
        curr.agentMode && curr.webToolsEnabled
          ? curr
          : { ...curr, agentMode: true, webToolsEnabled: true }
      );
    } else {
      setPlanMode(false);
      setDeepResearchMode(false);
      setSettings((curr) => (curr.agentMode ? { ...curr, agentMode: false } : curr));
    }
  }, [activeSession.id]);

  const handleTogglePlanMode = useCallback(() => {
    setPlanMode((prev) => {
      const next = !prev;
      if (next) {
        setDeepResearchMode(false);
      }
      return next;
    });
  }, []);

  const handleToggleDeepResearchMode = useCallback(() => {
    setDeepResearchMode((prev) => {
      const next = !prev;
      if (next) {
        setPlanMode(false);
        setSettings((curr) =>
          curr.agentMode && curr.webToolsEnabled
            ? curr
            : { ...curr, agentMode: true, webToolsEnabled: true }
        );
      }
      return next;
    });
  }, []);
  const storageHydratedRef = useRef(false);
  const [sessionSaveProblem, setSessionSaveProblem] = useState<SessionSaveProblem | null>(null);
  useEffect(() => onSessionSaveProblem(setSessionSaveProblem), []);
  const [diskFailures, setDiskFailures] = useState<DiskMirrorFailure[]>([]);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [diskMirror] = useState(() =>
    createDiskMirror({
      write: writeDiskFile,
      remove: deleteDiskFile,
      onFailuresChange: setDiskFailures,
    })
  );
  const [activeView, setActiveView] = useState<'chat' | 'routines' | 'voice' | 'artifacts'>('chat');
  const activeViewRef = useRef<'chat' | 'routines' | 'voice' | 'artifacts'>(activeView);
  activeViewRef.current = activeView;
  const activeAssistantMsgIdRef = useRef<string | null>(null);
  const [loadedModels, setLoadedModels] = useState<Record<string, LoadedModelEntry>>({});
  const [startingLlamaCpp, setStartingLlamaCpp] = useState(false);
  const [historyIndexRevision, setHistoryIndexRevision] = useState(0);
  const [compacting, setCompacting] = useState(false);
  const [compactedBannerExpanded, setCompactedBannerExpanded] = useState(false);
  const [confirmCompactReset, setConfirmCompactReset] = useState(false);
  const [deletedSessionUndo, setDeletedSessionUndo] = useState<{
    session: StudioSession;
    index: number;
    queue: QueuedPrompt[];
    queuePaused: boolean;
  } | null>(null);
  const deletedSessionUndoTimerRef = useRef<number | null>(null);
  const [pendingRoutingChoice, setPendingRoutingChoice] = useState<{
    outcome: RoutingDecisionOutcome;
    activeModel: string;
  } | null>(null);
  const routingResolverRef = useRef<
    ((choice: RoutingContender | 'default' | 'cancel') => void) | null
  >(null);

  const resolvePendingRoutingChoice = useCallback(
    (choice: RoutingContender | 'default' | 'cancel') => {
      const resolver = routingResolverRef.current;
      routingResolverRef.current = null;
      setPendingRoutingChoice(null);
      resolver?.(choice);
    },
    []
  );

  const [memories, setMemories] = useState<MemoryEntry[]>(loadInitialMemories);
  const memoriesRef = useRef<MemoryEntry[]>(memories);
  memoriesRef.current = memories;

  const [skills, setSkills] = useState<SkillEntry[]>(() => loadSkills());
  const skillsRef = useRef<SkillEntry[]>(skills);
  skillsRef.current = skills;

  const [routines, setRoutines] = useState<Routine[]>(() => loadRoutines());
  const routinesRef = useRef<Routine[]>(routines);
  routinesRef.current = routines;
  const [routineRuns, setRoutineRuns] = useState<RoutineRun[]>(() => loadRoutineRuns());
  const routineRunsRef = useRef<RoutineRun[]>(routineRuns);
  routineRunsRef.current = routineRuns;
  const [runningRoutineIds, setRunningRoutineIds] = useState<string[]>([]);
  const runningRoutineIdsRef = useRef<Set<string>>(new Set());
  const [routineLastSeenAt, setRoutineLastSeenAt] = useState<number>(() =>
    loadRoutineLastSeenAt()
  );
  const [routineNotificationsEnabled, setRoutineNotificationsEnabled] = useState<boolean>(() =>
    loadRoutineNotificationsEnabled()
  );
  const routineNotificationsEnabledRef = useRef<boolean>(routineNotificationsEnabled);
  routineNotificationsEnabledRef.current = routineNotificationsEnabled;
  const unreadRoutineCount = useMemo(
    () => countUnreadRoutineRuns(routineRuns, routineLastSeenAt),
    [routineRuns, routineLastSeenAt]
  );
  const [projects, setProjects] = useState<StudioProject[]>(() => loadProjects());
  const projectsRef = useRef<StudioProject[]>(projects);
  projectsRef.current = projects;
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectModalState, setProjectModalState] = useState<{
    open: boolean;
    project: StudioProject | null;
  }>({ open: false, project: null });

  const [turnJumpOpen, setTurnJumpOpen] = useState(false);
  const [turnJumpQuery, setTurnJumpQuery] = useState('');
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const turnJumpRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [exportChatMenuOpen, setExportChatMenuOpen] = useState(false);
  const [exportingChatFormat, setExportingChatFormat] = useState<ConversationExportFormat | null>(null);
  const [exportedChatToast, setExportedChatToast] = useState<ConversationExportFormat | null>(null);
  const exportChatMenuRef = useRef<HTMLDivElement | null>(null);
  const exportedChatTimerRef = useRef<number | null>(null);

  const activeSessionProject = useMemo(
    () => projects.find((p) => p.id === activeSession.projectId),
    [projects, activeSession.projectId]
  );

  const userTurns = useMemo(
    () => activeSession.messages.filter((m) => m.role === 'user'),
    [activeSession.messages]
  );

  const preIncognitoSessionIdRef = useRef<string | null>(null);

  const filteredSessions = useMemo(() => {
    const visible = sessions.filter((s) => !s.incognito);
    const scoped = activeProjectId
      ? visible.filter((s) => s.projectId === activeProjectId)
      : visible;
    return sortAndFilterSessions(scoped, sessionSearchQuery);
  }, [sessions, activeProjectId, sessionSearchQuery]);

  const groupedSessions = useMemo(
    () => groupSessionsByLastUsed(filteredSessions),
    [filteredSessions]
  );

  const [customProfiles, setCustomProfiles] = useState<ModelProfile[]>(() => loadCustomProfiles());
  const allProfiles = useMemo(() => getAllProfiles(customProfiles), [customProfiles]);
  const activeProfile = useMemo(
    () => resolveActiveProfile(settings.activeProfileId, customProfiles),
    [settings.activeProfileId, customProfiles]
  );

  const [prompt, setPrompt] = useState(() => loadDraftMap()[activeSession.id] || '');
  const draftSessionIdRef = useRef<string>(activeSession.id);
  const [diskRepoRuleFiles, setDiskRepoRuleFiles] = useState<Record<string, string>>({});
  const activeRepoRules = useMemo(
    () =>
      collectRepoRules(
        activeSession.files,
        Object.entries(diskRepoRuleFiles).map(([path, content]) => ({ path, content }))
      ),
    [activeSession.files, diskRepoRuleFiles]
  );
  const activeRepoRulesRef = useRef(activeRepoRules);
  activeRepoRulesRef.current = activeRepoRules;

  const [inChatSearchOpen, setInChatSearchOpen] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState('');
  const [inChatSearchIdx, setInChatSearchIdx] = useState(0);
  const inChatSearchInputRef = useRef<HTMLInputElement | null>(null);
  const inChatMatches = useMemo(
    () => findInChatMatches(activeSession.messages, inChatSearchQuery),
    [activeSession.messages, inChatSearchQuery]
  );

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const autoFollowRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);

  const ttsSupported = useMemo(
    () => isAnyVoiceTtsAvailable(settings.voice),
    [settings.voice]
  );
  const [ttsAutoRead, setTtsAutoRead] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('foundry_tts_auto_read') === 'true';
    } catch {
      return false;
    }
  });
  const ttsAutoReadRef = useRef(ttsAutoRead);
  ttsAutoReadRef.current = ttsAutoRead;
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);
  const ttsNoticeTimerRef = useRef<number | null>(null);
  const lastAutoSpokenIdRef = useRef<string | null>(null);

  const [memoryToast, setMemoryToast] = useState<{
    id: string;
    title: string;
    scope: 'global' | 'session';
    previousEntry: MemoryEntry | null;
  } | null>(null);
  const memoryToastTimerRef = useRef<number | null>(null);

  const dismissMemoryToast = useCallback(() => {
    if (memoryToastTimerRef.current !== null) {
      window.clearTimeout(memoryToastTimerRef.current);
      memoryToastTimerRef.current = null;
    }
    setMemoryToast(null);
  }, []);

  const showMemorySavedToast = useCallback(
    (entry: {
      id: string;
      title: string;
      scope: 'global' | 'session';
      previousEntry: MemoryEntry | null;
    }) => {
      if (memoryToastTimerRef.current !== null) {
        window.clearTimeout(memoryToastTimerRef.current);
        memoryToastTimerRef.current = null;
      }
      setMemoryToast(entry);
      memoryToastTimerRef.current = window.setTimeout(() => {
        setMemoryToast(null);
        memoryToastTimerRef.current = null;
      }, 7500);
    },
    []
  );

  const handleUndoMemoryToast = useCallback(() => {
    if (!memoryToast) return;
    if (memoryToastTimerRef.current !== null) {
      window.clearTimeout(memoryToastTimerRef.current);
      memoryToastTimerRef.current = null;
    }
    const { id, previousEntry } = memoryToast;
    const next = previousEntry
      ? memoriesRef.current.map((m) => (m.id === id ? previousEntry : m))
      : memoriesRef.current.filter((m) => m.id !== id);
    memoriesRef.current = next;
    setMemories(next);
    setMemoryToast(null);
  }, [memoryToast]);

  const showTtsNotice = useCallback((message: string) => {
    if (ttsNoticeTimerRef.current !== null) {
      window.clearTimeout(ttsNoticeTimerRef.current);
      ttsNoticeTimerRef.current = null;
    }
    setTtsNotice(message);
    ttsNoticeTimerRef.current = window.setTimeout(() => {
      setTtsNotice(null);
      ttsNoticeTimerRef.current = null;
    }, 7000);
  }, []);

  const scrollChatToBottom = useCallback((smooth = false) => {
    const el = chatScrollRef.current;
    autoFollowRef.current = true;
    setUserScrolledUp(false);
    if (!el) return;
    programmaticScrollRef.current = true;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      window.setTimeout(() => {
        if (chatScrollRef.current) {
          lastScrollTopRef.current = chatScrollRef.current.scrollTop;
        }
        programmaticScrollRef.current = false;
      }, 380);
    } else {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        if (chatScrollRef.current) {
          lastScrollTopRef.current = chatScrollRef.current.scrollTop;
        }
        programmaticScrollRef.current = false;
      });
    }
  }, []);

  const handleToggleSpeakMessage = useCallback(
    (messageId: string, text: string) => {
      unlockLocalVoiceAudioContext();
      if (speakingMessageId === messageId) {
        stopLocalVoicePlayback();
        setSpeakingMessageId(null);
        return;
      }
      if (!ttsSupported) return;
      setTtsNotice(null);
      setSpeakingMessageId(messageId);
      const started = speakWithLocalVoice(text, {
        voiceSettings: settings.voice,
        demoMode: settings.demoMode,
        onStart: (_source, notice) => {
          if (notice) showTtsNotice(notice);
        },
        onEnd: () => {
          setSpeakingMessageId((curr) => (curr === messageId ? null : curr));
        },
        onError: (errMsg) => {
          setSpeakingMessageId((curr) => (curr === messageId ? null : curr));
          if (errMsg) showTtsNotice(errMsg);
        },
      });
      if (!started) {
        setSpeakingMessageId(null);
      }
    },
    [speakingMessageId, ttsSupported, settings.voice, settings.demoMode, showTtsNotice]
  );

  const handleComposerTtsToggle = useCallback(() => {
    unlockLocalVoiceAudioContext();
    if (speakingMessageId) {
      stopLocalVoicePlayback();
      setSpeakingMessageId(null);
      return;
    }
    if (!ttsSupported) return;
    const next = !ttsAutoReadRef.current;
    ttsAutoReadRef.current = next;
    setTtsAutoRead(next);
    try {
      window.localStorage.setItem('foundry_tts_auto_read', next ? 'true' : 'false');
    } catch {
      // ignore storage quota errors
    }

    if (next) {
      const latestAssistant = [...activeSessionRef.current.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.content.trim());
      if (latestAssistant) {
        const parsed = parseAssistantResponse(latestAssistant.content);
        const prose = parsed.segments
          .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join('\n\n')
          .trim();
        const speechSource = prose || latestAssistant.content;
        if (speechSource) {
          lastAutoSpokenIdRef.current = latestAssistant.id;
          setTtsNotice(null);
          setSpeakingMessageId(latestAssistant.id);
          const started = speakWithLocalVoice(speechSource, {
            voiceSettings: settings.voice,
            demoMode: settings.demoMode,
            onStart: (_source, notice) => {
              if (notice) showTtsNotice(notice);
            },
            onEnd: () => {
              setSpeakingMessageId((curr) => (curr === latestAssistant.id ? null : curr));
            },
            onError: (errMsg) => {
              setSpeakingMessageId((curr) => (curr === latestAssistant.id ? null : curr));
              if (errMsg) showTtsNotice(errMsg);
            },
          });
          if (!started) {
            setSpeakingMessageId(null);
          }
        }
      }
    } else {
      stopLocalVoicePlayback();
      setSpeakingMessageId(null);
    }
  }, [speakingMessageId, ttsSupported, settings.voice, settings.demoMode, showTtsNotice]);

  const [promptQueues, setPromptQueues] = useState<SessionPromptQueues>(() => loadPromptQueues());
  const promptQueuesRef = useRef<SessionPromptQueues>(promptQueues);
  promptQueuesRef.current = promptQueues;
  const [queuePausedSessions, setQueuePausedSessions] = useState<Record<string, boolean>>({});
  const queuePausedSessionsRef = useRef<Record<string, boolean>>(queuePausedSessions);
  queuePausedSessionsRef.current = queuePausedSessions;
  const autoDrainSessionRef = useRef<string | null>(null);
  const activeQueuedPrompts = useMemo(
    () => getSessionQueue(promptQueues, activeSession.id),
    [promptQueues, activeSession.id]
  );
  const [editingTitleSessionId, setEditingTitleSessionId] = useState<string | null>(null);
  const [editingTitleTarget, setEditingTitleTarget] = useState<'header' | 'sidebar' | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [regeneratingTitleSessionId, setRegeneratingTitleSessionId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploadFeedback, setUploadFeedback] = useState<{
    status: 'extracting' | 'error';
    message: string;
  } | null>(null);
  const [quotes, setQuotes] = useState<QuotedExcerpt[]>([]);
  const [quoteFocusNonce, setQuoteFocusNonce] = useState(0);
  const [isStreaming, setIsStreaming] = useState(false);
  const [thinkingSupported, setThinkingSupported] = useState(false);
  const [thinkingCapability, setThinkingCapability] = useState<ModelThinkingCapability>(
    NO_THINKING_CAPABILITY
  );
  const thinkingCapabilityRef = useRef<ModelThinkingCapability>(NO_THINKING_CAPABILITY);
  thinkingCapabilityRef.current = thinkingCapability;
  const [choosingThinkingMsgId, setChoosingThinkingMsgId] = useState<string | null>(null);
  const lastCachePrefixRef = useRef<{
    sessionId: string;
    model: string;
    prefix: OllamaCachePrefix;
  } | null>(null);
  const [llamaPropsProbeNonce, setLlamaPropsProbeNonce] = useState(0);
  const [visionSupported, setVisionSupported] = useState(false);

  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [selectedVersionMap, setSelectedVersionMap] = useState<Record<string, number>>({});
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [appliedPatchStatuses, setAppliedPatchStatuses] = useState<
    Record<string, { status: 'applied' | 'failed'; detail?: string }>
  >({});

  const [vectorIndexMap, setVectorIndexMap] = useState<Record<string, WorkspaceVectorIndex>>({});
  const vectorIndexMapRef = useRef<Record<string, WorkspaceVectorIndex>>({});
  vectorIndexMapRef.current = vectorIndexMap;
  const [isIndexing, setIsIndexing] = useState(false);
  const [indexProgress, setIndexProgress] = useState<{ done: number; total: number } | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const userStoppedRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const autoOpenedKeyRef = useRef<string | null>(null);
  const appliedMemoryOpsRef = useRef<Set<string>>(new Set());
  const appliedPatchKeysRef = useRef<Set<string>>(new Set());
  // Content already written for each <file> tag, so a later edit to that file isn't undone.
  const appliedFileTagsRef = useRef<Map<string, string>>(new Map());
  const turnWrittenPathsRef = useRef<Set<string>>(new Set());
  const diskStampsRef = useRef<Map<string, { root: string; stamps: Record<string, string> }>>(
    new Map()
  );
  const pendingCommandApprovalsRef = useRef<Record<string, (approved: boolean) => void>>({});
  const pendingClarificationsRef = useRef<
    Record<string, (answers: AskUserAnswerMap | null) => void>
  >({});
  const [mcpTools, setMcpTools] = useState<McpToolDescriptor[]>([]);
  const mcpToolsRef = useRef<McpToolDescriptor[]>([]);
  mcpToolsRef.current = mcpTools;
  const [pythonPackages, setPythonPackages] = useState<string[] | undefined>(undefined);
  const pythonPackagesRef = useRef<string[] | undefined>(undefined);
  pythonPackagesRef.current = pythonPackages;
  const activeContextOverheadRef = useRef<number>(0);

  // Probe detected Python libraries once per session (server caches result, keeping KV cache stable).
  useEffect(() => {
    let cancelled = false;
    void getPythonRuntimeStatus().then((status) => {
      if (cancelled) return;
      if (status.ok && status.available && Array.isArray(status.packages)) {
        setPythonPackages(status.packages);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Track OS color scheme when themePreference is 'system'
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    setSystemPrefersDark(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  // Sync theme class & Studio Theme Preset attribute on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.dataset.themePreset = themePreset;
    try {
      localStorage.setItem(STORAGE_THEME_KEY, themePreference);
      localStorage.setItem(STORAGE_THEME_PRESET_KEY, themePreset);
    } catch {
      // ignore
    }
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.theme, themePreference);
      void persistKv(PERSISTENCE_KEYS.themePreset, themePreset);
    }
  }, [theme, themePreference, themePreset]);

  // Persist Conversation Outline pin state across reloads
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_OUTLINE_PINNED_KEY, outlinePinned ? 'true' : 'false');
    } catch {
      // ignore
    }
  }, [outlinePinned]);

  // Seed lastAutoSpokenIdRef on initial mount & every session switch so persisted ttsAutoRead
  // never spontaneously reads historical replies aloud upon reload or switching sessions.
  const seededAutoSpokenSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (seededAutoSpokenSessionRef.current !== activeSession.id) {
      seededAutoSpokenSessionRef.current = activeSession.id;
      const lastAssistant = [...activeSessionRef.current.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      lastAutoSpokenIdRef.current = lastAssistant?.id ?? null;
      setConfirmCompactReset(false);
    }
  }, [activeSession.id]);

  // Auto-save per-session composer drafts across session switches & reloads
  useEffect(() => {
    if (draftSessionIdRef.current !== activeSession.id) {
      draftSessionIdRef.current = activeSession.id;
      const saved = loadDraftMap()[activeSession.id] || '';
      setPrompt(saved);
      setInChatSearchOpen(false);
      setInChatSearchQuery('');
      setInChatSearchIdx(0);
      autoFollowRef.current = true;
      lastScrollTopRef.current = 0;
      setUserScrolledUp(false);
      stopLocalVoicePlayback();
      setSpeakingMessageId(null);
      return;
    }
    saveDraftForSession(activeSession.id, prompt);
  }, [activeSession.id, prompt]);

  // Auto-load repo instruction files (FOUNDRY.md, AGENTS.md, CLAUDE.md, .cursorrules) from linked diskRoot
  useEffect(() => {
    const root = activeSession.diskRoot;
    if (!root) {
      setDiskRepoRuleFiles({});
      return;
    }
    let cancelled = false;
    void fetchDiskRepoRulesApi(root).then((res) => {
      if (!cancelled && res.ok && res.files) {
        setDiskRepoRuleFiles(res.files);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSession.diskRoot]);

  // Clear browser tab ready badge when user returns to Foundry
  useEffect(() => {
    const clearBadge = () => {
      if (!document.hidden) {
        setTabCompletionBadge(false);
      }
    };
    document.addEventListener('visibilitychange', clearBadge);
    window.addEventListener('focus', clearBadge);
    return () => {
      document.removeEventListener('visibilitychange', clearBadge);
      window.removeEventListener('focus', clearBadge);
    };
  }, []);

  // Smart auto-scroll during streaming: follow only while autoFollowRef stays latched
  const lastSessionMsg = activeSession.messages[activeSession.messages.length - 1];
  const lastStepTail =
    lastSessionMsg?.agentSteps?.[lastSessionMsg.agentSteps.length - 1];
  const lastMsgScrollSig = lastSessionMsg
    ? `${lastSessionMsg.id}:${lastSessionMsg.content.length}:${lastSessionMsg.thinking?.length || 0}:${lastSessionMsg.agentSteps?.length || 0}:${lastSessionMsg.agentRounds?.length || 0}:${lastStepTail?.status || ''}:${(lastStepTail?.output?.length || 0) + (lastStepTail?.streamingOutput?.length || 0)}`
    : '';
  useEffect(() => {
    if (isStreaming && autoFollowRef.current && chatScrollRef.current) {
      const el = chatScrollRef.current;
      programmaticScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        if (chatScrollRef.current) {
          lastScrollTopRef.current = chatScrollRef.current.scrollTop;
        }
        programmaticScrollRef.current = false;
      });
    }
  }, [isStreaming, lastMsgScrollSig]);

  // Auto-read newly completed assistant replies when TTS auto-read is enabled
  useEffect(() => {
    if (isStreaming || !ttsAutoRead || !ttsSupported || activeView === 'voice') return;
    const last = activeSession.messages[activeSession.messages.length - 1];
    if (!last || last.role !== 'assistant' || !last.content.trim()) return;
    if (lastAutoSpokenIdRef.current === last.id) return;
    lastAutoSpokenIdRef.current = last.id;
    const parsed = parseAssistantResponse(last.content);
    const prose = parsed.segments
      .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join('\n\n')
      .trim();
    handleToggleSpeakMessage(last.id, prose || last.content);
  }, [
    isStreaming,
    ttsAutoRead,
    ttsSupported,
    activeView,
    activeSession.messages,
    handleToggleSpeakMessage,
  ]);

  useEffect(() => {
    return () => {
      stopLocalVoicePlayback();
      if (ttsNoticeTimerRef.current !== null) {
        window.clearTimeout(ttsNoticeTimerRef.current);
        ttsNoticeTimerRef.current = null;
      }
      if (deletedSessionUndoTimerRef.current !== null) {
        window.clearTimeout(deletedSessionUndoTimerRef.current);
        deletedSessionUndoTimerRef.current = null;
      }
      if (memoryToastTimerRef.current !== null) {
        window.clearTimeout(memoryToastTimerRef.current);
        memoryToastTimerRef.current = null;
      }
    };
  }, []);

  // Hydrate persisted state from SQLite (or IndexedDB fallback) on mount with automatic localStorage migration
  useEffect(() => {
    let cancelled = false;
    void hydratePersistenceState().then((hydrated) => {
      if (cancelled) return;
      if (hydrated.sessions && hydrated.sessions.length > 0) {
        const sanitized = trimSessionSnapshots(sanitizeInterruptedAgentSteps(hydrated.sessions));
        if (hydrated.engine === 'sqlite') {
          const unsaved = new Set(hydrated.unsavedSessionIds || []);
          markSessionsSaved(sanitized.filter((s) => !unsaved.has(s.id)));
        }
        const targetId =
          hydrated.activeSessionId && sanitized.some((s) => s.id === hydrated.activeSessionId)
            ? hydrated.activeSessionId
            : sanitized[0].id;
        const targetSess = sanitized.find((s) => s.id === targetId) || sanitized[0];
        const lastAssistant = [...targetSess.messages].reverse().find((m) => m.role === 'assistant');
        lastAutoSpokenIdRef.current = lastAssistant?.id ?? null;
        seededAutoSpokenSessionRef.current = targetSess.id;
        setSessions(sanitized);
        if (hydrated.activeSessionId && sanitized.some((s) => s.id === hydrated.activeSessionId)) {
          setActiveSessionId(hydrated.activeSessionId);
        }
      }
      if (hydrated.settings) {
        const cleanHydrated = { ...hydrated.settings } as Record<string, unknown>;
        delete cleanHydrated.openaiApiKey;
        const hydratedCloudEnabled = cleanHydrated.cloudProvidersEnabled === true;
        if (cleanHydrated.provider === 'cloud' && !hydratedCloudEnabled) {
          cleanHydrated.provider = 'ollama';
        }
        const hydratedAutoThink =
          typeof cleanHydrated.autoThink === 'boolean'
            ? cleanHydrated.autoThink
            : cleanHydrated.thinkEnabled === false
            ? false
            : undefined;
        setSettings((prev) => ({
          ...DEFAULT_SETTINGS,
          ...prev,
          ...(cleanHydrated as Partial<InferenceSettings>),
          ...(hydratedAutoThink !== undefined ? { autoThink: hydratedAutoThink } : {}),
          autoThinkClassifier:
            (cleanHydrated.autoThinkClassifier as InferenceSettings['autoThinkClassifier']) ||
            prev.autoThinkClassifier ||
            'auto',
          autoThinkSensitivity:
            (cleanHydrated.autoThinkSensitivity as InferenceSettings['autoThinkSensitivity']) ||
            prev.autoThinkSensitivity ||
            'balanced',
          cloudProvidersEnabled: hydratedCloudEnabled,
          voice: resolveVoiceSettings(
            (cleanHydrated.voice as Partial<InferenceSettings['voice']> | undefined) ?? prev.voice
          ),
        }));
      }
      if (hydrated.memories) setMemories(hydrated.memories);
      if (hydrated.projects) setProjects(hydrated.projects);
      if (hydrated.skills && hydrated.skills.length > 0) setSkills(hydrated.skills);
      if (hydrated.profiles) setCustomProfiles(hydrated.profiles);
      if (hydrated.routines) setRoutines(hydrated.routines);
      if (hydrated.routineRuns) setRoutineRuns(hydrated.routineRuns);
      if (hydrated.theme) setThemePreference(resolveThemePreference(hydrated.theme));
      if (hydrated.themePreset) {
        setThemePreset(resolveStudioThemePreset(hydrated.themePreset));
      }
      storageHydratedRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Discover MCP tools from enabled MCP servers
  const refreshMcpTools = useCallback(async (servers = settings.mcpServers || []) => {
    const enabled = servers.filter((s) => s.enabled);
    if (enabled.length === 0) {
      setMcpTools([]);
      return;
    }
    try {
      const { tools } = await discoverMcpTools(enabled);
      setMcpTools(tools);
    } catch {
      // Keep previous tool catalog if discovery fails transiently
    }
  }, [settings.mcpServers]);

  useEffect(() => {
    void refreshMcpTools(settings.mcpServers || []);
  }, [settings.mcpServers, refreshMcpTools]);

  // Sync background server-executed routine updates & run logs whenever the window regains focus
  useEffect(() => {
    const syncRoutinesFromServer = () => {
      void fetchServerRoutinesState().then((state) => {
        if (!state) return;
        if (state.routines && state.routines.length > 0) {
          setRoutines((prev) => {
            const byId = new Map(prev.map((r) => [r.id, r]));
            let changed = false;
            const next = state.routines.map((sr) => {
              const local = byId.get(sr.id);
              if (!local || (sr.lastRunAt || 0) > (local.lastRunAt || 0)) {
                changed = true;
                return sr;
              }
              return local;
            });
            return changed ? next : prev;
          });
        }
        if (state.routineRuns && state.routineRuns.length > 0) {
          setRoutineRuns((prev) => {
            const byId = new Map<string, RoutineRun>();
            for (const run of prev) {
              byId.set(run.id, run);
            }
            let changed = false;
            for (const sr of state.routineRuns) {
              const existing = byId.get(sr.id);
              if (
                !existing ||
                (sr.completedAt || 0) > (existing.completedAt || 0) ||
                sr.status !== existing.status
              ) {
                byId.set(sr.id, sr);
                changed = true;
              }
            }
            if (!changed) return prev;
            return Array.from(byId.values())
              .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
              .slice(0, 100);
          });
        }
      });
    };
    window.addEventListener('focus', syncRoutinesFromServer);
    return () => window.removeEventListener('focus', syncRoutinesFromServer);
  }, []);

  // Clear FTS hits when the search box is emptied
  useEffect(() => {
    if (!sessionSearchQuery.trim()) {
      setHistorySearchHits((prev) => (prev.length === 0 ? prev : []));
    }
  }, [sessionSearchQuery]);

  // Stable primitive search key so token-by-token streaming never retriggers SQLite FTS5 queries
  const historySearchKey = useMemo(() => {
    const metaSig = sessions.map((s) => `${s.id}:${s.title}:${s.messages.length}`).join('|');
    return `${historyIndexRevision}:${metaSig}`;
  }, [sessions, historyIndexRevision]);

  // Full-text history search (SQLite FTS5 with local fallback)
  useEffect(() => {
    const q = sessionSearchQuery.trim();
    if (!q) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchHistoryFullText(q, sessionsRef.current, 18).then((hits) => {
        if (!cancelled) setHistorySearchHits(hits);
      });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionSearchQuery, historySearchKey]);

  // Persist settings & sessions (SQLite + IndexedDB, with best-effort localStorage fallback for small metadata)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.settings, settings);
    }
  }, [settings]);

  useEffect(() => {
    const persistable = sessions.filter((s) => !s.incognito);
    const activeToSave = activeSession.incognito
      ? persistable[0]?.id || ''
      : activeSession.id;
    try {
      localStorage.setItem(STORAGE_ACTIVE_ID_KEY, activeToSave);
    } catch {
      // ignore
    }
    // Debounce serialization & storage writes (especially during high-frequency token streaming)
    const delayMs = isStreaming ? 1200 : 350;
    const timer = window.setTimeout(() => {
      try {
        // Keep localStorage best-effort only for small payloads; SQLite/IndexedDB hold full history without 5 MB cap
        const serialized = JSON.stringify(persistable);
        if (serialized.length < 3_500_000) {
          localStorage.setItem(STORAGE_SESSIONS_KEY, serialized);
        }
      } catch {
        // ignore localStorage quota errors — SQLite & IndexedDB persist full state
      }
      if (storageHydratedRef.current) {
        void persistSessions(persistable);
        void persistKv(PERSISTENCE_KEYS.activeSessionId, activeToSave);
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [sessions, activeSession.id, activeSession.incognito, isStreaming]);

  useEffect(() => {
    saveProjects(projects);
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.projects, projects);
    }
  }, [projects]);

  useEffect(() => {
    if (!turnJumpOpen && !exportChatMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (turnJumpOpen && turnJumpRef.current && !turnJumpRef.current.contains(e.target as Node)) {
        setTurnJumpOpen(false);
      }
      if (
        exportChatMenuOpen &&
        exportChatMenuRef.current &&
        !exportChatMenuRef.current.contains(e.target as Node)
      ) {
        setExportChatMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTurnJumpOpen(false);
        setExportChatMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [turnJumpOpen, exportChatMenuOpen]);

  useEffect(() => {
    return () => {
      if (exportedChatTimerRef.current !== null) {
        window.clearTimeout(exportedChatTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setTurnJumpOpen(false);
    setTurnJumpQuery('');
    setExportChatMenuOpen(false);
  }, [activeSession.id]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MEMORIES_KEY, JSON.stringify(memories));
    } catch {
      // ignore
    }
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.memories, memories);
    }
  }, [memories]);

  useEffect(() => {
    saveSkills(skills);
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.skills, skills);
    }
  }, [skills]);

  useEffect(() => {
    saveCustomProfiles(customProfiles);
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.profiles, customProfiles);
    }
  }, [customProfiles]);

  useEffect(() => {
    const incognitoIds = new Set(sessions.filter((s) => s.incognito).map((s) => s.id));
    if (incognitoIds.size === 0) {
      savePromptQueues(promptQueues);
      return;
    }
    const filtered: SessionPromptQueues = {};
    for (const [sid, list] of Object.entries(promptQueues)) {
      if (!incognitoIds.has(sid)) {
        filtered[sid] = list;
      }
    }
    savePromptQueues(filtered);
  }, [promptQueues, sessions]);

  useEffect(() => {
    saveRoutines(routines);
    if (storageHydratedRef.current) {
      void persistRoutines(routines);
    }
  }, [routines]);

  useEffect(() => {
    saveRoutineRuns(routineRuns);
    if (storageHydratedRef.current) {
      void persistKv(PERSISTENCE_KEYS.routineRuns, routineRuns);
    }
  }, [routineRuns]);

  useEffect(() => {
    saveRoutineLastSeenAt(routineLastSeenAt);
  }, [routineLastSeenAt]);

  useEffect(() => {
    saveRoutineNotificationsEnabled(routineNotificationsEnabled);
  }, [routineNotificationsEnabled]);

  // Check active LLM provider health (Ollama, Cloud, or Local OpenAI-compatible)
  const testOllamaConnection = useCallback(
    async (autoSwitchToLive = false, settingsOverride?: InferenceSettings) => {
      const effectiveSettings = settingsOverride || settings;
      setConnectionStatus((prev) => ({ ...prev, checking: true }));
      const result = await checkProviderHealth(effectiveSettings);
      setConnectionStatus({
        ok: result.ok,
        version: result.version,
        error: result.error,
        checking: false,
      });
      if (result.ok && result.models.length > 0) {
        clearThinkingSupportCache();
        setLiveModels(
          effectiveSettings.provider === 'openai'
            ? applyCachedOpenAiCapabilities(effectiveSettings.openaiEndpoint, result.models)
            : result.models
        );
        setLiveModelsVersion((v) => v + 1);
        if (autoSwitchToLive) {
          setSettings((prev) => ({ ...prev, demoMode: false }));
        }
      } else if (!autoSwitchToLive) {
        clearThinkingSupportCache();
        setLiveModels([]);
        setLiveModelsVersion((v) => v + 1);
      }
    },
    [
      settings.provider,
      settings.cloudProvidersEnabled,
      settings.endpoint,
      settings.transport,
      settings.openaiEndpoint,
      settings.cloudProvider,
      settings.cloudCustomEndpoint,
      settings.cloudCustomModel,
    ]
  );

  useEffect(() => {
    testOllamaConnection(true);
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const configuredLlamaPort = settings.llamaCpp?.port;
  const isLlamaCppBackend =
    settings.provider === 'openai' &&
    (settings.openaiPreset === 'llamacpp' ||
      /:8080\b/.test(settings.openaiEndpoint || '') ||
      (Boolean(configuredLlamaPort) &&
        new RegExp(`:${configuredLlamaPort}\\b`).test(settings.openaiEndpoint || '')) ||
      /llama/i.test(settings.openaiPreset || ''));

  const refreshLoadedModels = useCallback(async () => {
    if (settings.demoMode) {
      setLoadedModels({});
      return;
    }
    const provider = settings.provider || 'ollama';
    try {
      if (provider === 'ollama') {
        const running = await fetchRunningModels(settings.endpoint, settings.transport);
        const map: Record<string, LoadedModelEntry> = {};
        for (const m of running) {
          map[m.name] = {
            status: 'loaded',
            sizeBytes: m.sizeVramBytes || m.sizeBytes || undefined,
          };
        }
        setLoadedModels(map);
        return;
      }
      if (provider === 'openai' && isLlamaCppBackend) {
        const res = await fetchLlamaCppRouterModels(settings);
        if (res.ok) {
          const map: Record<string, LoadedModelEntry> = {};
          for (const m of res.models) {
            if (m.status === 'loaded' || m.status === 'loading') {
              map[m.id] = {
                status: m.status === 'loading' ? 'loading' : 'loaded',
              };
            }
          }
          setLoadedModels(map);
          return;
        }
      }
      setLoadedModels({});
    } catch {
      setLoadedModels({});
    }
  }, [
    settings.demoMode,
    settings.provider,
    settings.endpoint,
    settings.transport,
    settings.openaiEndpoint,
    settings.openaiPreset,
    isLlamaCppBackend,
  ]);

  const handleUnloadModel = useCallback(
    async (modelName: string) => {
      if (!modelName) return;
      const provider = settings.provider || 'ollama';
      try {
        if (provider === 'ollama') {
          await unloadOllamaModel(modelName, settings.endpoint, settings.transport);
        } else if (provider === 'openai' && isLlamaCppBackend) {
          await unloadLlamaCppModel(settings, modelName);
        }
      } finally {
        await refreshLoadedModels();
      }
    },
    [settings, isLlamaCppBackend, refreshLoadedModels]
  );

  const handleQuickStartLlamaCpp = useCallback(async () => {
    if (startingLlamaCpp) return;
    setStartingLlamaCpp(true);
    try {
      const res = await startLlamaCppServer(settings.llamaCpp);
      if (res.ok) {
        const nextEndpoint = res.status?.endpoint;
        const nextSettings =
          nextEndpoint && nextEndpoint !== settings.openaiEndpoint
            ? { ...settings, openaiEndpoint: nextEndpoint }
            : settings;
        if (nextEndpoint && nextEndpoint !== settings.openaiEndpoint) {
          setSettings((prev) => ({ ...prev, openaiEndpoint: nextEndpoint }));
        }
        await testOllamaConnection(true, nextSettings);
        await refreshLoadedModels();
      } else {
        setWorkspaceNotice(res.error || 'Could not start llama.cpp with saved settings.');
      }
    } catch (err) {
      setWorkspaceNotice(err instanceof Error ? err.message : 'Could not start llama.cpp.');
    } finally {
      setStartingLlamaCpp(false);
    }
  }, [startingLlamaCpp, settings, testOllamaConnection, refreshLoadedModels]);

  // Re-test provider whenever user switches provider, cloud provider, or leaves Demo Mode
  useEffect(() => {
    if (!settings.demoMode) {
      testOllamaConnection(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.demoMode, settings.provider, settings.cloudProvidersEnabled, settings.cloudProvider]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Resizable split drag handlers (Pointer Events + blur/cancel safety so iframes cannot trap drag)
  useEffect(() => {
    if (!isResizing) return;

    const updateFromClientX = (clientX: number) => {
      const container = workspaceRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const next = computeSplitPercentFromPointer(clientX, rect.left, rect.width);
      if (next !== null) {
        setSplitPercent(next);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      updateFromClientX(e.clientX);
    };
    const stopResize = () => {
      setIsResizing(false);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
    window.addEventListener('blur', stopResize);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      window.removeEventListener('blur', stopResize);
    };
  }, [isResizing]);

  const updateActiveSession = useCallback(
    (updater: (prev: StudioSession) => StudioSession) => {
      setSessions((prevList) =>
        prevList.map((s) => (s.id === activeSession.id ? updater(s) : s))
      );
    },
    [activeSession.id]
  );

  const handleSelectWorkspaceTier = useCallback(
    (tier: WorkspaceToolTier) => {
      updateActiveSession((sess) => ({
        ...sess,
        workspaceToolsOverride: tier,
        workspaceToolsForced: tier === 'developer',
      }));
      if (tier === 'everyday') {
        setPlanMode(false);
        setDeepResearchMode(false);
      } else {
        setDeepResearchMode(false);
      }
      setSettings((curr) => (curr.agentMode ? curr : { ...curr, agentMode: true }));
    },
    [updateActiveSession]
  );

  // Derive all artifacts from session artifactVersions
  const allArtifacts = useMemo(() => {
    const map = new Map<string, ParsedArtifact>();
    for (const [id, list] of Object.entries(activeSession.artifactVersions)) {
      if (list.length > 0) {
        map.set(id, list[list.length - 1].artifact);
      }
    }
    return Array.from(map.values());
  }, [activeSession.artifactVersions]);

  const currentArtifact = useMemo(() => {
    if (allArtifacts.length === 0) return null;
    const targetId =
      activeArtifactId && activeSession.artifactVersions[activeArtifactId]
        ? activeArtifactId
        : allArtifacts[allArtifacts.length - 1].id;
    const versions = activeSession.artifactVersions[targetId] || [];
    if (versions.length === 0) return null;
    const idx = selectedVersionMap[targetId] ?? versions.length - 1;
    return versions[Math.min(idx, versions.length - 1)]?.artifact || null;
  }, [allArtifacts, activeArtifactId, activeSession.artifactVersions, selectedVersionMap]);

  const currentArtifactVersions: ArtifactVersion[] = useMemo(() => {
    if (!currentArtifact) return [];
    return activeSession.artifactVersions[currentArtifact.id] || [];
  }, [currentArtifact, activeSession.artifactVersions]);

  const currentVersionIdx = currentArtifact
    ? selectedVersionMap[currentArtifact.id] ?? Math.max(0, currentArtifactVersions.length - 1)
    : 0;

  // Ensure selected model is valid for chatModels
  const activeModel = useMemo(() => {
    if (chatModels.some((m) => m.name === activeSession.model)) {
      return activeSession.model;
    }
    return chatModels[0]?.name || availableModels[0]?.name || DEMO_LOCAL_MODELS[0].name;
  }, [chatModels, availableModels, activeSession.model]);

  const activeModelRef = useRef(activeModel);
  activeModelRef.current = activeModel;

  const isVerifiedLiveModel = useMemo(
    () => liveModels.some((m) => m.name === activeModel),
    [liveModels, activeModel]
  );

  const recordLearnedOpenAiThinking = useCallback(
    (modelName: string) => {
      const target = modelName.trim();
      if (!target) return;
      const endpoint = settingsRef.current.openaiEndpoint;
      const learnedCap = cacheOpenAiThinkingCapability(endpoint, target, TOGGLE_THINKING_CAPABILITY);
      if (target === activeModelRef.current) {
        setThinkingCapability((prev) => mergeThinkingCapabilityMonotonic(prev, learnedCap));
        setThinkingSupported(true);
      }
      setLiveModels((prev) => {
        const idx = prev.findIndex((m) => m.name === target);
        if (idx === -1) return prev;
        const current = prev[idx];
        const nextCap = mergeThinkingCapabilityMonotonic(current.thinkingCapability, learnedCap);
        const nextBool = nextCap.mode !== 'none';
        if (
          current.supportsThinking === nextBool &&
          current.thinkingCapability?.mode === nextCap.mode &&
          current.thinkingCapability?.levels.join(',') === nextCap.levels.join(',')
        ) {
          return prev;
        }
        const next = [...prev];
        next[idx] = {
          ...current,
          supportsThinking: nextBool,
          thinkingCapability: nextCap,
        };
        return next;
      });
    },
    []
  );

  // Always inspect llama-server /props for thinking capabilities (toggle vs multi-level effort)
  // & vision support when connected; only overwrite Foundry's Context Window when auto-sync is enabled.
  const llamaAutoSyncEnabled = settings.llamaCpp?.autoSyncContext !== false;
  const llamaConfiguredPort = settings.llamaCpp?.port;
  const llamaModelsDir = settings.llamaCpp?.modelsDir || '';

  const applyScannedLlamaCapabilities = useCallback(
    (entries: LlamaCppScannedCapability[], explicitModelId?: string) => {
      if (entries.length === 0) return;
      const endpoint = settingsRef.current.openaiEndpoint;
      setLiveModels((prev) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((m) => {
          const matched =
            explicitModelId && m.name === explicitModelId
              ? entries[0]
              : matchLlamaScannedCapability(m.name, entries);
          if (!matched) return m;

          const detectedThinking = matched.chatTemplate
            ? detectThinkingFromLlamaProps({ chatTemplate: matched.chatTemplate })
            : {};
          const hasThinkingSignal =
            detectedThinking.supportsThinking !== undefined ||
            Boolean(detectedThinking.hasMultiLevelTemplate);
          const scannedCap = hasThinkingSignal
            ? resolveModelThinkingCapability({
                model: m.name,
                showSupportsThinking: detectedThinking.supportsThinking ?? null,
                showHasMultiLevelTemplate: detectedThinking.hasMultiLevelTemplate,
                showEffortLevels: detectedThinking.effortLevels,
              })
            : undefined;
          const mergedCap = scannedCap
            ? mergeThinkingCapabilityMonotonic(
                m.thinkingCapability,
                cacheOpenAiThinkingCapability(endpoint, m.name, scannedCap)
              )
            : m.thinkingCapability;
          const nextVision = matched.isVision
            ? cacheOpenAiVisionCapability(endpoint, m.name, true)
            : m.isVision;
          const nextThinkingBool = mergedCap ? mergedCap.mode !== 'none' : m.supportsThinking;
          const nextSizeBytes =
            !m.sizeBytes && matched.sizeBytes ? matched.sizeBytes : m.sizeBytes;
          const nextCtx =
            !m.contextLength && matched.nCtxTrain ? matched.nCtxTrain : m.contextLength;
          const nextParam =
            (!m.parameterSize || /openai|llamacpp|llama/i.test(m.parameterSize)) && matched.parameterSize
              ? matched.parameterSize
              : m.parameterSize;

          if (m.name === activeModelRef.current) {
            if (nextVision) setVisionSupported(true);
            if (mergedCap && mergedCap.mode !== 'none') {
              setThinkingCapability((curr) => mergeThinkingCapabilityMonotonic(curr, mergedCap));
              setThinkingSupported(true);
            }
          }

          const capChanged =
            Boolean(mergedCap) &&
            (m.supportsThinking !== nextThinkingBool ||
              m.thinkingCapability?.mode !== mergedCap?.mode ||
              m.thinkingCapability?.levels.join(',') !== mergedCap?.levels.join(','));
          if (
            nextVision === m.isVision &&
            nextSizeBytes === m.sizeBytes &&
            nextCtx === m.contextLength &&
            nextParam === m.parameterSize &&
            !capChanged
          ) {
            return m;
          }
          changed = true;
          return {
            ...m,
            isVision: nextVision,
            sizeBytes: nextSizeBytes,
            contextLength: nextCtx,
            parameterSize: nextParam,
            ...(mergedCap
              ? {
                  supportsThinking: nextThinkingBool,
                  thinkingCapability: mergedCap,
                }
              : {}),
          };
        });
        return changed ? next : prev;
      });
    },
    []
  );

  // Upfront zero-VRAM capability enrichment for ALL llama.cpp models in the selector:
  // 1) router GET /models (modalities, capabilities, --mmproj args, context length)
  // 2) direct GGUF header + sibling mmproj*.gguf scan when modelsDir is configured
  useEffect(() => {
    if (
      settings.demoMode ||
      settings.provider !== 'openai' ||
      !connectionStatus.ok ||
      liveModelsVersion === 0
    ) {
      return;
    }
    const endpointStr = settings.openaiEndpoint || '';
    const looksLikeLlamaCpp =
      settings.openaiPreset === 'llamacpp' ||
      endpointStr.includes(':8080') ||
      (typeof llamaConfiguredPort === 'number' &&
        llamaConfiguredPort > 0 &&
        endpointStr.includes(`:${llamaConfiguredPort}`));
    if (!looksLikeLlamaCpp) return;

    let cancelled = false;
    void fetchLlamaCppRouterModels({
      transport: settings.transport,
      openaiEndpoint: settings.openaiEndpoint,
    }).then((res) => {
      if (cancelled || !res.ok || res.models.length === 0) return;
      const routerById = new Map(res.models.map((rm) => [rm.id, rm]));
      setLiveModels((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          const rm = routerById.get(m.name);
          if (!rm) return m;
          const nextVision =
            rm.isVision === true
              ? cacheOpenAiVisionCapability(settings.openaiEndpoint, m.name, true)
              : m.isVision;
          const routerThinkCap = rm.supportsThinking
            ? cacheOpenAiThinkingCapability(
                settings.openaiEndpoint,
                m.name,
                TOGGLE_THINKING_CAPABILITY
              )
            : undefined;
          const mergedCap = routerThinkCap
            ? mergeThinkingCapabilityMonotonic(m.thinkingCapability, routerThinkCap)
            : m.thinkingCapability;
          const nextThinkingBool = mergedCap ? mergedCap.mode !== 'none' : m.supportsThinking;
          const nextCtx = !m.contextLength && rm.nCtx ? rm.nCtx : m.contextLength;

          if (m.name === activeModelRef.current) {
            if (nextVision) setVisionSupported(true);
            if (mergedCap && mergedCap.mode !== 'none') {
              setThinkingCapability((curr) => mergeThinkingCapabilityMonotonic(curr, mergedCap));
              setThinkingSupported(true);
            }
          }

          const capChanged =
            Boolean(mergedCap) &&
            (m.supportsThinking !== nextThinkingBool ||
              m.thinkingCapability?.mode !== mergedCap?.mode ||
              m.thinkingCapability?.levels.join(',') !== mergedCap?.levels.join(','));
          if (nextVision === m.isVision && nextCtx === m.contextLength && !capChanged) {
            return m;
          }
          changed = true;
          return {
            ...m,
            isVision: nextVision,
            contextLength: nextCtx,
            ...(mergedCap
              ? {
                  supportsThinking: nextThinkingBool,
                  thinkingCapability: mergedCap,
                }
              : {}),
          };
        });
        return changed ? next : prev;
      });
    });

    if (settings.transport === 'proxy' && llamaModelsDir.trim()) {
      void scanLlamaCppCapabilities({ modelsDir: llamaModelsDir.trim() }).then((scan) => {
        if (cancelled || !scan.ok || scan.entries.length === 0) return;
        applyScannedLlamaCapabilities(scan.entries);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [
    settings.demoMode,
    settings.provider,
    settings.openaiPreset,
    settings.openaiEndpoint,
    settings.transport,
    llamaConfiguredPort,
    llamaModelsDir,
    connectionStatus.ok,
    liveModelsVersion,
    applyScannedLlamaCapabilities,
  ]);

  useEffect(() => {
    if (settings.demoMode || settings.provider !== 'openai' || !connectionStatus.ok) {
      return;
    }
    const endpointStr = settings.openaiEndpoint || '';
    const looksLikeLlamaCpp =
      settings.openaiPreset === 'llamacpp' ||
      endpointStr.includes(':8080') ||
      (typeof llamaConfiguredPort === 'number' &&
        llamaConfiguredPort > 0 &&
        endpointStr.includes(`:${llamaConfiguredPort}`));
    if (!looksLikeLlamaCpp) return;

    let cancelled = false;
    void fetchLlamaCppProps(
      { transport: settings.transport, openaiEndpoint: settings.openaiEndpoint },
      activeModel
    ).then((res) => {
      if (cancelled || !res.ok) return;
      const syncedCtx = res.props.nCtx;
      if (llamaAutoSyncEnabled && syncedCtx && syncedCtx >= 512) {
        setSettings((prev) => {
          if (prev.numCtx === syncedCtx) return prev;
          return {
            ...prev,
            numCtx: syncedCtx,
            ...(prev.llamaCpp
              ? {
                  llamaCpp: normalizeLlamaCppConfig(
                    { ...DEFAULT_LLAMACPP_CONFIG, ...prev.llamaCpp, ctxSize: syncedCtx },
                    syncedCtx
                  ),
                }
              : {}),
          };
        });
      }
      const detectedThinking = detectThinkingFromLlamaProps(res.props);
      const hasPropsThinkingSignal =
        detectedThinking.supportsThinking !== undefined ||
        Boolean(detectedThinking.hasMultiLevelTemplate);
      const detectedCapability =
        activeModel && hasPropsThinkingSignal
          ? resolveModelThinkingCapability({
              model: activeModel,
              showSupportsThinking: detectedThinking.supportsThinking ?? null,
              showHasMultiLevelTemplate: detectedThinking.hasMultiLevelTemplate,
              showEffortLevels: detectedThinking.effortLevels,
            })
          : undefined;
      if (activeModel && detectedCapability) {
        const mergedCap = cacheOpenAiThinkingCapability(
          settings.openaiEndpoint,
          activeModel,
          detectedCapability
        );
        setThinkingCapability((prev) => mergeThinkingCapabilityMonotonic(prev, mergedCap));
        setThinkingSupported(mergedCap.mode !== 'none');
      }
      if (activeModel && res.props.isVision === true) {
        cacheOpenAiVisionCapability(settings.openaiEndpoint, activeModel, true);
        setVisionSupported(true);
      }
      if (activeModel && (syncedCtx || res.props.isVision !== undefined || detectedCapability)) {
        setLiveModels((prev) => {
          let changed = false;
          const next = prev.map((m) => {
            if (m.name !== activeModel) return m;
            const nextCtx = syncedCtx ?? m.contextLength;
            const cachedVis = getCachedOpenAiVisionCapability(settings.openaiEndpoint, activeModel);
            const nextVision =
              res.props.isVision === true
                ? true
                : Boolean(m.isVision || cachedVis === true);
            const nextCap = detectedCapability
              ? mergeThinkingCapabilityMonotonic(m.thinkingCapability, detectedCapability)
              : m.thinkingCapability;
            const nextThinkingBool = nextCap
              ? nextCap.mode !== 'none'
              : m.supportsThinking;
            const capChanged =
              Boolean(detectedCapability) &&
              (m.supportsThinking !== nextThinkingBool ||
                m.thinkingCapability?.mode !== nextCap?.mode ||
                m.thinkingCapability?.levels.join(',') !== nextCap?.levels.join(','));
            if (nextCtx === m.contextLength && nextVision === m.isVision && !capChanged) {
              return m;
            }
            changed = true;
            return {
              ...m,
              contextLength: nextCtx,
              isVision: nextVision,
              ...(nextCtx ? { parameterSize: `${Math.round(nextCtx / 1024)}K ctx` } : {}),
              ...(detectedCapability
                ? {
                    supportsThinking: nextThinkingBool,
                    thinkingCapability: nextCap,
                  }
                : {}),
            };
          });
          return changed ? next : prev;
        });
      }
      // Fallback for externally started llama-server (no modelsDir set): inspect the reported GGUF path + sibling mmproj on disk
      if (
        activeModel &&
        settings.transport === 'proxy' &&
        res.props.modelPath &&
        (res.props.isVision !== true || !detectedCapability)
      ) {
        void scanLlamaCppCapabilities({
          modelPaths: { [activeModel]: res.props.modelPath },
        }).then((scan) => {
          if (cancelled || !scan.ok || scan.entries.length === 0) return;
          applyScannedLlamaCapabilities(scan.entries, activeModel);
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    settings.demoMode,
    settings.provider,
    settings.openaiPreset,
    settings.openaiEndpoint,
    settings.transport,
    llamaAutoSyncEnabled,
    llamaConfiguredPort,
    connectionStatus.ok,
    activeModel,
    llamaPropsProbeNonce,
    applyScannedLlamaCapabilities,
  ]);

  // Learn thinking capability from previously saved assistant messages for the active OpenAI/llama.cpp model
  useEffect(() => {
    if (settings.demoMode || settings.provider !== 'openai' || !activeModel) return;
    if (hasThinkingTextInMessages(activeSession.messages, activeModel)) {
      recordLearnedOpenAiThinking(activeModel);
    }
  }, [
    settings.demoMode,
    settings.provider,
    settings.openaiEndpoint,
    activeModel,
    activeSession.messages,
    recordLearnedOpenAiThinking,
  ]);

  useEffect(() => {
    let cancelled = false;
    const currentInfo = availableModels.find((m) => m.name === activeModel);
    if (settings.demoMode) {
      const demoCap =
        currentInfo?.thinkingCapability ??
        resolveModelThinkingCapability({
          model: activeModel,
          showSupportsThinking:
            typeof currentInfo?.supportsThinking === 'boolean'
              ? currentInfo.supportsThinking
              : null,
        });
      setThinkingCapability(demoCap);
      setThinkingSupported(demoCap.mode !== 'none');
      setVisionSupported(Boolean(currentInfo?.isVision));
      return;
    }
    if (currentInfo) {
      const optimisticCap =
        currentInfo.thinkingCapability ??
        resolveModelThinkingCapability({
          model: activeModel,
          showSupportsThinking:
            typeof currentInfo.supportsThinking === 'boolean'
              ? currentInfo.supportsThinking
              : null,
        });
      setThinkingCapability(optimisticCap);
      setThinkingSupported(optimisticCap.mode !== 'none');
      setVisionSupported(Boolean(currentInfo.isVision));
    }
    const isOllamaProvider = !settings.provider || settings.provider === 'ollama';
    if (isOllamaProvider && !isVerifiedLiveModel) {
      // Avoid calling /api/ollama/show with DEMO_LOCAL_MODELS before liveModels loads
      return;
    }
    if (settings.provider === 'openai') {
      const cachedVis = getCachedOpenAiVisionCapability(settings.openaiEndpoint, activeModel);
      const effectiveVis = Boolean(currentInfo?.isVision || cachedVis === true);
      if (effectiveVis) {
        setVisionSupported(true);
      }
      const learned = getCachedOpenAiThinkingCapability(settings.openaiEndpoint, activeModel);
      const mergedExisting = learned
        ? mergeThinkingCapabilityMonotonic(currentInfo?.thinkingCapability, learned)
        : currentInfo?.thinkingCapability;
      if (mergedExisting && mergedExisting.mode !== 'none') {
        setThinkingCapability(mergedExisting);
        setThinkingSupported(true);
        if (
          currentInfo &&
          (currentInfo.thinkingCapability?.mode !== mergedExisting.mode ||
            currentInfo.thinkingCapability?.levels.join(',') !== mergedExisting.levels.join(',') ||
            !currentInfo.supportsThinking ||
            currentInfo.isVision !== effectiveVis)
        ) {
          setLiveModels((prev) => {
            const idx = prev.findIndex((m) => m.name === activeModel);
            if (idx === -1) return prev;
            const target = prev[idx];
            const nextCap = mergeThinkingCapabilityMonotonic(
              target.thinkingCapability,
              mergedExisting
            );
            const next = [...prev];
            next[idx] = {
              ...target,
              isVision: Boolean(target.isVision || effectiveVis),
              supportsThinking: nextCap.mode !== 'none',
              thinkingCapability: nextCap,
            };
            return next;
          });
        }
        return;
      }
    }
    resolveModelCapabilities({
      model: activeModel,
      endpoint: settings.endpoint,
      transport: settings.transport,
      provider: settings.provider,
    }).then((caps) => {
      if (cancelled) return;
      const isOpenAi = settings.provider === 'openai';
      const learned = isOpenAi
        ? getCachedOpenAiThinkingCapability(settings.openaiEndpoint, activeModel)
        : undefined;
      const cachedVis = isOpenAi
        ? getCachedOpenAiVisionCapability(settings.openaiEndpoint, activeModel)
        : undefined;
      const resolvedCap = isOpenAi
        ? mergeThinkingCapabilityMonotonic(
            mergeThinkingCapabilityMonotonic(currentInfo?.thinkingCapability, learned ?? NO_THINKING_CAPABILITY),
            caps.thinkingCapability
          )
        : caps.thinkingCapability;
      const resolvedThinking = resolvedCap.mode !== 'none';
      const resolvedVision = isOpenAi
        ? Boolean(currentInfo?.isVision || cachedVis === true || caps.vision)
        : caps.vision;
      setThinkingCapability(resolvedCap);
      setThinkingSupported(resolvedThinking);
      setVisionSupported(resolvedVision);
      setLiveModels((prev) => {
        const idx = prev.findIndex((m) => m.name === activeModel);
        if (idx === -1) return prev;
        const target = prev[idx];
        const nextCap = isOpenAi
          ? mergeThinkingCapabilityMonotonic(target.thinkingCapability, resolvedCap)
          : resolvedCap;
        const nextThinking = nextCap.mode !== 'none';
        const nextVision = isOpenAi
          ? Boolean(target.isVision || cachedVis === true || resolvedVision)
          : caps.vision;
        const sameCap =
          target.thinkingCapability?.mode === nextCap.mode &&
          target.thinkingCapability?.levels.join(',') === nextCap.levels.join(',');
        if (
          target.isVision === nextVision &&
          target.supportsThinking === nextThinking &&
          sameCap
        ) {
          return prev;
        }
        const next = [...prev];
        next[idx] = {
          ...target,
          isVision: nextVision,
          supportsThinking: nextThinking,
          thinkingCapability: nextCap,
        };
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeModel,
    availableModels,
    isVerifiedLiveModel,
    liveModelsVersion,
    connectionStatus.ok,
    settings.demoMode,
    settings.endpoint,
    settings.openaiEndpoint,
    settings.transport,
    settings.provider,
  ]);

  const currentVectorIndex = vectorIndexMap[activeSession.id] || null;
  const isCurrentIndexFresh = useMemo(
    () =>
      activeEmbeddingModel
        ? isWorkspaceIndexFresh(currentVectorIndex, activeSession.files, activeEmbeddingModel)
        : false,
    [activeEmbeddingModel, currentVectorIndex, activeSession.files]
  );

  const embedTexts = useCallback(
    async (inputs: string[], signal?: AbortSignal): Promise<number[][]> => {
      if (inputs.length === 0) return [];
      if (settings.demoMode) {
        return inputs.map((text) => generateLocalDemoEmbedding(text));
      }
      if (!activeEmbeddingModel) {
        throw new Error('No embedding model selected.');
      }
      return generateProviderEmbeddings({
        model: activeEmbeddingModel,
        inputs,
        settings,
        signal,
      });
    },
    [
      activeEmbeddingModel,
      settings.demoMode,
      settings.provider,
      settings.cloudProvidersEnabled,
      settings.endpoint,
      settings.transport,
      settings.openaiEndpoint,
      settings.cloudProvider,
      settings.cloudCustomEndpoint,
    ]
  );

  const reindexTimersRef = useRef<Map<string, number>>(new Map());
  const pendingReindexFilesRef = useRef<
    Map<string, { sessionId: string; path: string; content: string }>
  >(new Map());
  const inflightReindexRef = useRef<Map<string, Promise<void>>>(new Map());
  const reindexSeqRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = reindexTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const runSingleFileReindex = useCallback(
    (sessionId: string, path: string, content: string): Promise<void> => {
      if (!activeEmbeddingModel) return Promise.resolve();
      const key = `${sessionId}::${path}`;
      const seq = (reindexSeqRef.current.get(key) || 0) + 1;
      reindexSeqRef.current.set(key, seq);

      const task = (async () => {
        try {
          const baseIndex = vectorIndexMapRef.current[sessionId] || null;
          const result = await updateWorkspaceIndexForFile({
            existingIndex: baseIndex,
            path,
            content,
            embeddingModel: activeEmbeddingModel,
            embedBatch: (batch) => embedTexts(batch),
          });
          if (reindexSeqRef.current.get(key) !== seq) return;
          if (result.index === baseIndex) return;

          const latest = vectorIndexMapRef.current[sessionId] || null;
          const nextFileEntries = result.index.entries.filter((e) => e.path === path);
          const mergedEntries =
            latest && latest.model === activeEmbeddingModel
              ? [...latest.entries.filter((e) => e.path !== path), ...nextFileEntries]
              : result.index.entries;
          const nextIndex: WorkspaceVectorIndex = {
            model: activeEmbeddingModel,
            dimensions:
              nextFileEntries[0]?.vector.length ||
              latest?.dimensions ||
              result.index.dimensions,
            updatedAt: Date.now(),
            entries: mergedEntries,
          };
          vectorIndexMapRef.current = {
            ...vectorIndexMapRef.current,
            [sessionId]: nextIndex,
          };
          setVectorIndexMap((prev) => ({ ...prev, [sessionId]: nextIndex }));
        } catch {
          // Background re-index errors are non-fatal; ensureWorkspaceIndex will retry on demand
        }
      })().finally(() => {
        if (inflightReindexRef.current.get(key) === task) {
          inflightReindexRef.current.delete(key);
        }
      });

      inflightReindexRef.current.set(key, task);
      return task;
    },
    [activeEmbeddingModel, embedTexts]
  );

  const scheduleIncrementalFileReindex = useCallback(
    (sessionId: string, path: string, content: string, immediate = false) => {
      if (!activeEmbeddingModel) return;
      const hasExistingIndex = Boolean(vectorIndexMapRef.current[sessionId]);
      if (!hasExistingIndex && !settings.ragEnabled) return;

      const key = `${sessionId}::${path}`;
      pendingReindexFilesRef.current.set(key, { sessionId, path, content });
      const prevTimer = reindexTimersRef.current.get(key);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
      }
      const delayMs = immediate ? 25 : 250;
      const timerId = window.setTimeout(() => {
        reindexTimersRef.current.delete(key);
        const pending = pendingReindexFilesRef.current.get(key);
        if (!pending) return;
        pendingReindexFilesRef.current.delete(key);
        void runSingleFileReindex(pending.sessionId, pending.path, pending.content);
      }, delayMs);
      reindexTimersRef.current.set(key, timerId);
    },
    [activeEmbeddingModel, runSingleFileReindex, settings.ragEnabled]
  );

  const flushPendingFileReindexes = useCallback(
    async (sessionId: string): Promise<void> => {
      const prefix = `${sessionId}::`;
      const pendingKeys: string[] = [];
      for (const key of pendingReindexFilesRef.current.keys()) {
        if (key.startsWith(prefix)) pendingKeys.push(key);
      }
      for (const key of pendingKeys) {
        const timerId = reindexTimersRef.current.get(key);
        if (timerId !== undefined) {
          window.clearTimeout(timerId);
          reindexTimersRef.current.delete(key);
        }
        const pending = pendingReindexFilesRef.current.get(key);
        pendingReindexFilesRef.current.delete(key);
        if (pending) {
          void runSingleFileReindex(pending.sessionId, pending.path, pending.content);
        }
      }
      const inflight: Promise<void>[] = [];
      for (const [key, promise] of inflightReindexRef.current.entries()) {
        if (key.startsWith(prefix)) inflight.push(promise);
      }
      if (inflight.length > 0) {
        await Promise.allSettled(inflight);
      }
    },
    [runSingleFileReindex]
  );

  const removeDeletedFileFromIndex = useCallback((sessionId: string, path: string) => {
    const key = `${sessionId}::${path}`;
    const timerId = reindexTimersRef.current.get(key);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      reindexTimersRef.current.delete(key);
    }
    pendingReindexFilesRef.current.delete(key);
    reindexSeqRef.current.set(key, (reindexSeqRef.current.get(key) || 0) + 1);

    const existing = vectorIndexMapRef.current[sessionId] || null;
    if (!existing) return;
    const pruned = removeFileFromWorkspaceIndex(existing, path);
    if (!pruned || pruned === existing) return;
    vectorIndexMapRef.current = {
      ...vectorIndexMapRef.current,
      [sessionId]: pruned,
    };
    setVectorIndexMap((prev) => ({ ...prev, [sessionId]: pruned }));
  }, []);

  const ensureWorkspaceIndex = useCallback(
    async (
      sessionId: string,
      filesSnapshot: Record<string, WorkspaceFile>,
      signal?: AbortSignal
    ): Promise<WorkspaceVectorIndex | null> => {
      if (!activeEmbeddingModel || Object.keys(filesSnapshot).length === 0) {
        return null;
      }
      await flushPendingFileReindexes(sessionId);
      const existing = vectorIndexMapRef.current[sessionId] || null;
      if (isWorkspaceIndexFresh(existing, filesSnapshot, activeEmbeddingModel)) {
        return existing;
      }

      setIsIndexing(true);
      setIndexError(null);
      setIndexProgress(null);
      try {
        const nextIndex = await indexWorkspaceFilesIncremental({
          files: filesSnapshot,
          embeddingModel: activeEmbeddingModel,
          existingIndex: existing,
          embedBatch: (batch) => embedTexts(batch, signal),
          onProgress: (done, total) => setIndexProgress({ done, total }),
        });
        vectorIndexMapRef.current = {
          ...vectorIndexMapRef.current,
          [sessionId]: nextIndex,
        };
        setVectorIndexMap((prev) => ({ ...prev, [sessionId]: nextIndex }));
        return nextIndex;
      } catch (err) {
        setIndexError(err instanceof Error ? err.message : 'Indexing failed');
        throw err;
      } finally {
        setIsIndexing(false);
        setIndexProgress(null);
      }
    },
    [activeEmbeddingModel, embedTexts, flushPendingFileReindexes]
  );

  const runSemanticQuery = useCallback(
    async (
      query: string,
      filesSnapshot: Record<string, WorkspaceFile>,
      sessionId: string,
      topK = 5,
      signal?: AbortSignal,
      queryVector?: number[]
    ): Promise<SemanticSearchHit[]> => {
      const idx = await ensureWorkspaceIndex(sessionId, filesSnapshot, signal);
      if (!idx || idx.entries.length === 0) return [];
      const queryVec =
        queryVector && queryVector.length > 0 ? queryVector : (await embedTexts([query], signal))[0];
      if (!queryVec || queryVec.length === 0) return [];
      const minScore = settings.demoMode ? 0.04 : 0.15;
      return searchVectorIndex(queryVec, idx.entries, topK, minScore);
    },
    [embedTexts, ensureWorkspaceIndex, settings.demoMode]
  );

  const activeSessionMemories = useMemo(
    () => filterActiveMemories(memories, activeSession.id),
    [memories, activeSession.id]
  );

  const memoryActions = useMemo(
    () => ({
      read: (query?: string) =>
        searchMemoriesRanked({
          memories: memoriesRef.current,
          sessionId: activeSessionRef.current.id,
          query,
          embeddingModel: activeEmbeddingModel || undefined,
          embed: activeEmbeddingModel ? (texts, signal) => embedTexts(texts, signal) : undefined,
        }),
      write: (title: string, content: string, scope: 'global' | 'session') => {
        const activeSid = activeSessionRef.current.id;
        const cleanTitleLower = (title.trim() || 'Untitled Note').toLowerCase();
        const existingBefore =
          memoriesRef.current.find(
            (m) =>
              m.scope === scope &&
              (scope === 'global' || m.sessionId === activeSid) &&
              m.title.trim().toLowerCase() === cleanTitleLower
          ) ?? null;
        const res = upsertMemoryEntry(memoriesRef.current, {
          title,
          content,
          scope,
          sessionId: scope === 'session' ? activeSid : undefined,
          source: 'model',
        });
        memoriesRef.current = res.memories;
        setMemories(res.memories);
        if (res.saved) {
          showMemorySavedToast({
            id: res.saved.id,
            title: res.saved.title,
            scope: res.saved.scope,
            previousEntry: existingBefore,
          });
        }
        return res.saved;
      },
      remove: (target: string) => {
        const clean = target.trim().toLowerCase();
        const activeSid = activeSessionRef.current.id;
        const next = memoriesRef.current.filter((m) => {
          if (m.id.toLowerCase() === clean) return false;
          const visibleInSession = m.scope === 'global' || m.sessionId === activeSid;
          if (visibleInSession && m.title.toLowerCase() === clean) return false;
          return true;
        });
        if (next.length === memoriesRef.current.length) return false;
        memoriesRef.current = next;
        setMemories(next);
        return true;
      },
    }),
    [activeEmbeddingModel, embedTexts, showMemorySavedToast]
  );

  const skillActions = useMemo(
    () => ({
      list: () => skillsRef.current,
      write: (input: UpsertSkillInput) => {
        const res = upsertSkillEntry(skillsRef.current, input);
        skillsRef.current = res.skills;
        setSkills(res.skills);
        return { saved: res.saved, updatedExisting: res.updatedExisting };
      },
      remove: (target: string) => {
        const found = findSkillByTarget(skillsRef.current, target);
        if (!found) return { deleted: null };
        const next = skillsRef.current.filter((s) => s.id !== found.id);
        skillsRef.current = next;
        setSkills(next);
        return { deleted: found };
      },
    }),
    []
  );

  const handleSaveMemoryFromModal = useCallback(
    (input: { id?: string; title: string; content: string; scope: 'global' | 'session' }) => {
      const res = upsertMemoryEntry(memoriesRef.current, {
        ...input,
        sessionId: input.scope === 'session' ? activeSession.id : undefined,
        source: 'user',
      });
      memoriesRef.current = res.memories;
      setMemories(res.memories);
    },
    [activeSession.id]
  );

  const handleDeleteMemoryById = useCallback((id: string) => {
    const next = memoriesRef.current.filter((m) => m.id !== id);
    memoriesRef.current = next;
    setMemories(next);
  }, []);

  const handleSelectProfile = useCallback(
    (profileId: string) => {
      const target = allProfiles.find((p) => p.id === profileId);
      if (!target) return;
      setSettings((prev) => ({
        ...prev,
        activeProfileId: target.id,
        temperature: target.temperature,
        agentMode: target.agentMode,
        thinkEnabled: target.thinkEnabled,
        ...(typeof target.autoThink === 'boolean' ? { autoThink: target.autoThink } : {}),
      }));
      if (target.defaultModel && chatModels.some((m) => m.name === target.defaultModel)) {
        updateActiveSession((sess) => ({ ...sess, model: target.defaultModel! }));
      }
    },
    [allProfiles, chatModels, updateActiveSession]
  );

  const handleSaveCustomProfile = useCallback(
    (draft: Partial<ModelProfile>) => {
      const res = upsertCustomProfile(customProfiles, draft);
      if (!res.saved) return;
      setCustomProfiles(res.profiles);
      const saved = res.saved;
      setSettings((prev) => ({
        ...prev,
        activeProfileId: saved.id,
        temperature: saved.temperature,
        agentMode: saved.agentMode,
        thinkEnabled: saved.thinkEnabled,
        ...(typeof saved.autoThink === 'boolean' ? { autoThink: saved.autoThink } : {}),
      }));
      if (saved.defaultModel && chatModels.some((m) => m.name === saved.defaultModel)) {
        updateActiveSession((sess) => ({ ...sess, model: saved.defaultModel! }));
      }
    },
    [chatModels, customProfiles, updateActiveSession]
  );

  const handleDeleteCustomProfile = useCallback((profileId: string) => {
    setCustomProfiles((prev) => deleteCustomProfile(prev, profileId));
    setSettings((prev) =>
      prev.activeProfileId === profileId ? { ...prev, activeProfileId: 'standard' } : prev
    );
  }, []);

  const resolveRoutineSessionTarget = useCallback((rawSessionId?: string): string | undefined => {
    const clean = rawSessionId?.trim();
    if (!clean) return undefined;
    if (clean.toLowerCase() === 'current' || clean.toLowerCase() === 'active') {
      return activeSessionRef.current.id;
    }
    const exactId = sessionsRef.current.find((s) => s.id === clean);
    if (exactId) return exactId.id;
    const byTitle =
      sessionsRef.current.find((s) => s.title.toLowerCase() === clean.toLowerCase()) ||
      sessionsRef.current.find((s) => s.title.toLowerCase().includes(clean.toLowerCase()));
    return byTitle ? byTitle.id : clean;
  }, []);

  const routineActions = useMemo(
    () => ({
      list: () => routinesRef.current,
      create: (input: RoutineInput) => {
        const normalizedInput: RoutineInput = {
          ...input,
          workspaceSessionId:
            input.workspaceScope === 'session'
              ? resolveRoutineSessionTarget(input.workspaceSessionId) || activeSessionRef.current.id
              : undefined,
        };
        const res = upsertRoutineEntry(routinesRef.current, normalizedInput);
        if (res.saved) {
          routinesRef.current = res.routines;
          setRoutines(res.routines);
        }
        return { saved: res.saved, error: res.error };
      },
      update: (target: string, patch: Partial<Omit<RoutineInput, 'id'>>) => {
        const existingRoutine = findRoutineByTarget(routinesRef.current, target);
        const resolvedSessionId =
          patch.workspaceSessionId !== undefined
            ? resolveRoutineSessionTarget(patch.workspaceSessionId)
            : patch.workspaceScope === 'session' && !existingRoutine?.workspaceSessionId
            ? activeSessionRef.current.id
            : undefined;
        const normalizedPatch: Partial<Omit<RoutineInput, 'id'>> = {
          ...patch,
          ...(resolvedSessionId !== undefined ? { workspaceSessionId: resolvedSessionId } : {}),
        };
        const res = patchRoutineEntry(routinesRef.current, target, normalizedPatch);
        if (res.updated) {
          routinesRef.current = res.routines;
          setRoutines(res.routines);
        }
        return { updated: res.updated, error: res.error };
      },
      remove: (target: string) => {
        const res = deleteRoutineEntry(routinesRef.current, target);
        if (res.deleted) {
          routinesRef.current = res.routines;
          setRoutines(res.routines);
        }
        return { deleted: res.deleted };
      },
    }),
    [resolveRoutineSessionTarget]
  );

  const handleSaveRoutineFromView = useCallback((input: RoutineInput): Routine | null => {
    const res = upsertRoutineEntry(routinesRef.current, input);
    if (!res.saved) return null;
    routinesRef.current = res.routines;
    setRoutines(res.routines);
    return res.saved;
  }, []);

  const handleToggleRoutine = useCallback((routineId: string, enabled: boolean) => {
    const res = patchRoutineEntry(routinesRef.current, routineId, { enabled });
    if (!res.updated) return;
    routinesRef.current = res.routines;
    setRoutines(res.routines);
  }, []);

  const handleDeleteRoutine = useCallback((routineId: string) => {
    const res = deleteRoutineEntry(routinesRef.current, routineId);
    if (!res.deleted) return;
    routinesRef.current = res.routines;
    setRoutines(res.routines);
  }, []);

  const handleCancelQueuedRoutine = useCallback((routineId: string) => {
    const target = routinesRef.current.find((r) => r.id === routineId);
    if (!target) return;
    const now = Date.now();
    const nextList = routinesRef.current.map((r) =>
      r.id === routineId
        ? { ...r, queuedAt: undefined, nextRunAt: computeNextRunAt(r, now), updatedAt: now }
        : r
    );
    routinesRef.current = nextList;
    setRoutines(nextList);
    setRoutineRuns((prev) =>
      appendRoutineRun(prev, {
        id: `rrun-${now}-${Math.random().toString(36).slice(2, 6)}`,
        routineId: target.id,
        routineName: target.name,
        model: target.model || activeModel,
        prompt: target.prompt,
        trigger: 'queued_retry',
        status: 'skipped',
        startedAt: now,
        completedAt: now,
        reason: 'Queued run cancelled by user.',
      })
    );
  }, [activeModel]);

  const executeRoutine = useCallback(
    async (
      routine: Routine,
      trigger: 'scheduled' | 'manual' | 'queued_retry'
    ) => {
      if (runningRoutineIdsRef.current.has(routine.id)) return;
      const now = Date.now();
      const targetModel = routine.model || activeModel;

      // Verify live provider availability when not in Demo Mode
      let liveOnline = connectionStatus.ok;
      if (!settings.demoMode && !liveOnline) {
        const probe = await checkProviderHealth(settings);
        liveOnline = probe.ok;
        setConnectionStatus({
          ok: probe.ok,
          version: probe.version,
          error: probe.error,
          checking: false,
        });
        if (probe.ok && probe.models.length > 0) {
          clearThinkingSupportCache();
          setLiveModels(
            settings.provider === 'openai'
              ? applyCachedOpenAiCapabilities(settings.openaiEndpoint, probe.models)
              : probe.models
          );
          setLiveModelsVersion((v) => v + 1);
        }
      }

      if (!settings.demoMode && !liveOnline) {
        const nextAt = computeNextRunAt(routine, now);
        if (routine.offlinePolicy === 'queue') {
          const nextList = routinesRef.current.map((r) =>
            r.id === routine.id
              ? {
                  ...r,
                  queuedAt: r.queuedAt ?? now,
                  nextRunAt: r.nextRunAt <= now ? nextAt : r.nextRunAt,
                  updatedAt: now,
                }
              : r
          );
          routinesRef.current = nextList;
          setRoutines(nextList);
          setRoutineRuns((prev) =>
            appendRoutineRun(prev, {
              id: `rrun-${now}-${Math.random().toString(36).slice(2, 6)}`,
              routineId: routine.id,
              routineName: routine.name,
              model: targetModel,
              prompt: routine.prompt,
              trigger,
              status: 'queued',
              startedAt: now,
              completedAt: now,
              reason:
                'Ollama is currently offline. This routine is queued and will run automatically as soon as Ollama reconnects.',
            })
          );
        } else {
          const nextList = routinesRef.current.map((r) =>
            r.id === routine.id
              ? {
                  ...r,
                  queuedAt: undefined,
                  nextRunAt: nextAt,
                  updatedAt: now,
                }
              : r
          );
          routinesRef.current = nextList;
          setRoutines(nextList);
          setRoutineRuns((prev) =>
            appendRoutineRun(prev, {
              id: `rrun-${now}-${Math.random().toString(36).slice(2, 6)}`,
              routineId: routine.id,
              routineName: routine.name,
              model: targetModel,
              prompt: routine.prompt,
              trigger,
              status: 'skipped',
              startedAt: now,
              completedAt: now,
              reason: 'Cancelled because Ollama was offline at execution time.',
            })
          );
        }
        return;
      }

      // Mark routine as running & advance next scheduled occurrence
      runningRoutineIdsRef.current.add(routine.id);
      setRunningRoutineIds(Array.from(runningRoutineIdsRef.current));

      const runId = `rrun-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const initialRun: RoutineRun = {
        id: runId,
        routineId: routine.id,
        routineName: routine.name,
        model: targetModel,
        prompt: routine.prompt,
        trigger,
        status: 'running',
        startedAt: now,
      };
      setRoutineRuns((prev) => appendRoutineRun(prev, initialRun));

      const nextList = routinesRef.current.map((r) =>
        r.id === routine.id
          ? {
              ...r,
              lastRunAt: now,
              queuedAt: undefined,
              nextRunAt: computeNextRunAt(r, now),
              updatedAt: now,
            }
          : r
      );
      routinesRef.current = nextList;
      setRoutines(nextList);

      try {
        const resolvedWs = resolveRoutineWorkspace(routine, sessionsRef.current);
        const scopeLabel = formatRoutineWorkspaceScope(routine, sessionsRef.current);

        if (settings.demoMode) {
          await new Promise((r) => setTimeout(r, 240));
          const output = buildDemoRoutineOutput(routine, targetModel, {
            scopeLabel,
            filePaths: Object.keys(resolvedWs.files).sort(),
            readOnly: resolvedWs.readOnly,
            accessDisabled: resolvedWs.accessDisabled,
          });
          const completedAt = Date.now();
          setRoutineRuns((prev) =>
            updateRoutineRun(prev, runId, {
              status: 'completed',
              completedAt,
              output,
            })
          );
          if (
            routineNotificationsEnabledRef.current &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(`Routine completed: ${routine.name}`, {
                body: output.replace(/[#*_`]/g, '').slice(0, 140),
              });
            } catch {
              // ignore blocked iframe notifications
            }
          }
        } else {
          const controller = new AbortController();
          const routineMsg: ChatMessage = {
            id: `routine-msg-${now}`,
            role: 'user',
            content: routine.prompt,
            createdAt: now,
          };
          const linkedRoutineSession = resolvedWs.linkedSessionId
            ? sessionsRef.current.find((s) => s.id === resolvedWs.linkedSessionId)
            : undefined;
          const routineInvokedSkills = extractInvokedSkills(routine.prompt, skillsRef.current);
          const routinePromptOptions = {
            memories: memoriesRef.current,
            sessionId: resolvedWs.linkedSessionId || activeSessionRef.current.id,
            memoryEnabled: settings.memoryEnabled,
            webToolsEnabled: settings.webToolsEnabled,
            compactionToolEnabled: false,
            routinesToolEnabled: false,
            workspaceReadOnly: resolvedWs.readOnly,
            workspaceAccessDisabled: resolvedWs.accessDisabled,
            findFilesToolEnabled: !resolvedWs.accessDisabled,
            runCommandEnabled: false,
            pythonToolEnabled: settings.pythonToolEnabled !== false,
            pythonPackages: pythonPackagesRef.current,
            workspaceScopeNote: resolvedWs.scopeNote,
            artifactVersions: linkedRoutineSession?.artifactVersions,
            profileName: activeProfile.name,
            profileInstructions: activeProfile.instructions,
            skills: skillsRef.current,
            invokedSkillIds: routineInvokedSkills.map((s) => s.id),
          };

          const shouldUseAgentLoop =
            settings.agentMode &&
            (!resolvedWs.accessDisabled || settings.webToolsEnabled || settings.memoryEnabled);

          if (shouldUseAgentLoop) {
            const linkedSessionId = resolvedWs.linkedSessionId;
            const handleRoutineUpsertFile = (
              filePath: string,
              content: string,
              previousContent?: string
            ) => {
              if (resolvedWs.readOnly || !linkedSessionId) return;
              const clean = normalizeFilePath(filePath);
              if (!clean) return;
              setSessions((prev) =>
                prev.map((sess) => {
                  if (sess.id !== linkedSessionId) return sess;
                  const existing = sess.files[clean];
                  const nextFile: WorkspaceFile = {
                    path: clean,
                    content,
                    language: inferLanguageFromPath(clean),
                    updatedAt: Date.now(),
                    createdBy: 'model',
                    previousContent:
                      previousContent !== undefined ? previousContent : existing?.content,
                  };
                  return {
                    ...sess,
                    updatedAt: Date.now(),
                    files: { ...sess.files, [clean]: nextFile },
                  };
                })
              );
            };

            const handleRoutineDeleteFile = (filePath: string) => {
              if (resolvedWs.readOnly || !linkedSessionId) return;
              const clean = normalizeFilePath(filePath);
              if (!clean) return;
              setSessions((prev) =>
                prev.map((sess) => {
                  if (sess.id !== linkedSessionId || !sess.files[clean]) return sess;
                  const nextFiles = { ...sess.files };
                  delete nextFiles[clean];
                  return {
                    ...sess,
                    updatedAt: Date.now(),
                    files: nextFiles,
                  };
                })
              );
            };

            const routineCaps = await resolveModelCapabilities({
              model: targetModel,
              endpoint: settings.endpoint,
              transport: settings.transport,
              provider: settings.provider,
            });
            const res = await runLiveOllamaAgentLoop({
              model: targetModel,
              messages: [routineMsg],
              settings,
              workspaceFiles: resolvedWs.files,
              workspaceReadOnly: resolvedWs.readOnly,
              workspaceAccessDisabled: resolvedWs.accessDisabled,
              enableFindFiles: !resolvedWs.accessDisabled,
              disableRunCommand: true,
              promptOptions: routinePromptOptions,
              visionSupported:
                settings.provider === 'openai'
                  ? Boolean(
                      getCachedOpenAiVisionCapability(settings.openaiEndpoint, targetModel) ||
                        liveModels.find((m) => m.name === targetModel)?.isVision ||
                        routineCaps.vision
                    )
                  : routineCaps.vision,
              getApprovalRules: () => [
                ...sessionApprovalRulesRef.current,
                ...(settingsRef.current.approvalRules || []),
              ],
              signal: controller.signal,
              onUpdate: (accumulated) => {
                if (accumulated) {
                  setRoutineRuns((prev) =>
                    updateRoutineRun(prev, runId, { output: accumulated })
                  );
                }
              },
              onUpsertFile: handleRoutineUpsertFile,
              onDeleteFile: handleRoutineDeleteFile,
              execCommand: async () => ({
                exitCode: 1,
                stdout: '',
                stderr: 'Shell commands are disabled during background routines.',
              }),
              memoryActions: settings.memoryEnabled ? memoryActions : undefined,
              skills: skillsRef.current,
              skillActions,
              webActions: settings.webToolsEnabled
                ? {
                    search: (q, maxResults, options) =>
                      searchWeb(q, maxResults, controller.signal, options),
                    fetchUrl: (u, maxChars) => fetchUrlAsMarkdown(u, maxChars, controller.signal),
                    searchImages: (q, maxResults) =>
                      searchWebImages(q, maxResults, controller.signal),
                    readImage: (u) => fetchProxiedWebImageForModel(u, controller.signal),
                  }
                : undefined,
            });
            const finalText = res.text || '(No text output returned.)';
            setRoutineRuns((prev) =>
              updateRoutineRun(prev, runId, {
                status: 'completed',
                completedAt: Date.now(),
                output: finalText,
              })
            );
            if (
              routineNotificationsEnabledRef.current &&
              typeof Notification !== 'undefined' &&
              Notification.permission === 'granted'
            ) {
              try {
                new Notification(`Routine completed: ${routine.name}`, {
                  body: finalText.replace(/[#*_`]/g, '').slice(0, 140),
                });
              } catch {
                // ignore
              }
            }
          } else {
            const res = await streamOllamaChat({
              model: targetModel,
              messages: [routineMsg],
              settings,
              workspaceFiles: resolvedWs.files,
              promptOptions: routinePromptOptions,
              signal: controller.signal,
              onChunk: (accumulated) => {
                if (accumulated) {
                  setRoutineRuns((prev) =>
                    updateRoutineRun(prev, runId, { output: accumulated })
                  );
                }
              },
            });
            const finalText = res.text || '(No text output returned.)';
            setRoutineRuns((prev) =>
              updateRoutineRun(prev, runId, {
                status: 'completed',
                completedAt: Date.now(),
                output: finalText,
              })
            );
            if (
              routineNotificationsEnabledRef.current &&
              typeof Notification !== 'undefined' &&
              Notification.permission === 'granted'
            ) {
              try {
                new Notification(`Routine completed: ${routine.name}`, {
                  body: finalText.replace(/[#*_`]/g, '').slice(0, 140),
                });
              } catch {
                // ignore
              }
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Routine execution failed';
        const looksOffline = /fetch|network|refused|offline|unreachable|ECONNREFUSED|502|503/i.test(
          msg
        );
        if (!settings.demoMode && looksOffline) {
          setConnectionStatus((prev) => ({ ...prev, ok: false, error: msg }));
          if (routine.offlinePolicy === 'queue') {
            const queuedAt = Date.now();
            const updatedRoutines = routinesRef.current.map((r) =>
              r.id === routine.id ? { ...r, queuedAt, updatedAt: queuedAt } : r
            );
            routinesRef.current = updatedRoutines;
            setRoutines(updatedRoutines);
            setRoutineRuns((prev) =>
              updateRoutineRun(prev, runId, {
                status: 'queued',
                completedAt: queuedAt,
                reason: `Ollama went offline (${msg}). Queued to retry automatically when Ollama reconnects.`,
              })
            );
          } else {
            setRoutineRuns((prev) =>
              updateRoutineRun(prev, runId, {
                status: 'skipped',
                completedAt: Date.now(),
                reason: `Cancelled because Ollama was unreachable (${msg}).`,
              })
            );
          }
        } else {
          setRoutineRuns((prev) =>
            updateRoutineRun(prev, runId, {
              status: 'error',
              completedAt: Date.now(),
              reason: msg,
            })
          );
          if (
            routineNotificationsEnabledRef.current &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(`Routine failed: ${routine.name}`, {
                body: msg.slice(0, 140),
              });
            } catch {
              // ignore
            }
          }
        }
      } finally {
        runningRoutineIdsRef.current.delete(routine.id);
        setRunningRoutineIds(Array.from(runningRoutineIdsRef.current));
      }
    },
    [
      activeModel,
      activeProfile.instructions,
      activeProfile.name,
      connectionStatus.ok,
      memoryActions,
      settings,
    ]
  );

  const executeRoutineRef = useRef(executeRoutine);
  executeRoutineRef.current = executeRoutine;

  // Periodic background scheduler for due routines & auto-draining queued routines when Ollama comes online
  useEffect(() => {
    const tick = () => {
      const canRunModel = !settings.demoMode && connectionStatus.ok;
      // In Demo Mode, skip background auto-queueing/skipping so we don't spam run logs unexpectedly
      if (settings.demoMode) return;

      const plan = evaluateDueRoutines({
        routines: routinesRef.current,
        now: Date.now(),
        canRunModel,
        runningRoutineIds: runningRoutineIdsRef.current,
      });

      for (const item of plan.toRun) {
        void executeRoutineRef.current(item.routine, item.trigger);
      }
      for (const r of plan.toQueue) {
        void executeRoutineRef.current(r, 'scheduled');
      }
      for (const r of plan.toSkip) {
        void executeRoutineRef.current(r, 'scheduled');
      }
    };

    tick();
    const interval = window.setInterval(tick, 15_000);
    return () => window.clearInterval(interval);
  }, [settings.demoMode, connectionStatus.ok]);

  // Gentle reconnect poll while live mode is offline and routines are queued
  useEffect(() => {
    if (settings.demoMode || connectionStatus.ok) return;
    const hasQueued = routines.some((r) => r.enabled && typeof r.queuedAt === 'number');
    if (!hasQueued) return;
    const poll = window.setInterval(() => {
      void testOllamaConnection(false);
    }, 30_000);
    return () => window.clearInterval(poll);
  }, [settings.demoMode, connectionStatus.ok, routines, testOllamaConnection]);

  const handleRunRoutineNow = useCallback(
    (routineId: string) => {
      const target = routinesRef.current.find((r) => r.id === routineId);
      if (!target) return;
      void executeRoutine(target, 'manual');
    },
    [executeRoutine]
  );

  const handleClearRoutineRuns = useCallback((routineId?: string) => {
    setRoutineRuns((prev) =>
      routineId ? prev.filter((r) => r.routineId !== routineId) : []
    );
  }, []);

  const handleToggleRoutineNotifications = useCallback(async () => {
    if (routineNotificationsEnabled) {
      setRoutineNotificationsEnabled(false);
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        const permission = await Notification.requestPermission();
        setRoutineNotificationsEnabled(permission === 'granted');
        return;
      } catch {
        // Fallback to enabling in-app alert preference cleanly
      }
    }
    setRoutineNotificationsEnabled(true);
  }, [routineNotificationsEnabled]);

  const handleMarkRoutinesRead = useCallback(() => {
    const watermark = computeLatestSeenTimestamp(routineRunsRef.current, Date.now());
    setRoutineLastSeenAt((prev) => Math.max(prev, watermark));
  }, []);

  // Automatically clear unread routine notifications while the user is viewing Routines
  useEffect(() => {
    if (activeView === 'routines' && unreadRoutineCount > 0) {
      handleMarkRoutinesRead();
    }
  }, [activeView, unreadRoutineCount, handleMarkRoutinesRead]);

  const handleContinueRoutineInChat = useCallback(
    (run: RoutineRun) => {
      const now = Date.now();
      const parentRoutine = routinesRef.current.find((r) => r.id === run.routineId);
      const linkedSession =
        parentRoutine?.workspaceScope === 'session' && parentRoutine.workspaceSessionId
          ? sessionsRef.current.find((s) => s.id === parentRoutine.workspaceSessionId)
          : undefined;
      const fresh: StudioSession = {
        id: `sess-${now}-${Math.random().toString(36).slice(2, 6)}`,
        title: `${run.routineName.slice(0, 32)}`,
        updatedAt: now,
        model: run.model || activeModel,
        messages: [
          {
            id: `msg-u-${now}`,
            role: 'user',
            content: run.prompt,
            createdAt: run.startedAt,
          },
          {
            id: `msg-a-${now + 1}`,
            role: 'assistant',
            content: run.output || '',
            createdAt: run.completedAt || now,
            model: run.model || activeModel,
          },
        ],
        files: linkedSession ? cloneWorkspaceSnapshot(linkedSession.files) : {},
        artifactVersions: {},
      };
      const watermark = computeLatestSeenTimestamp(routineRunsRef.current, now);
      setRoutineLastSeenAt((prev) => Math.max(prev, watermark));
      setSessions((prev) => [fresh, ...prev]);
      setActiveSessionId(fresh.id);
      setActiveArtifactId(null);
      setSelectedFilePath(null);
      setActiveView('chat');
    },
    [activeModel]
  );

  const handleTogglePinSession = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, pinned: !s.pinned } : s))
    );
  }, []);

  const handleExportBackup = useCallback(() => {
    const bundle = createFoundryBackup({
      sessions: sessionsRef.current.filter((s) => !s.incognito),
      memories: memoriesRef.current,
      routines: routinesRef.current,
      routineRuns,
      skills: skillsRef.current,
      settings,
    });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `foundry-backup-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [routineRuns, settings]);

  const handleImportBackup = useCallback(
    (bundle: FoundryBackupBundle, mode: 'merge' | 'replace') => {
      const next = mergeFoundryBackup(
        {
          sessions: sessionsRef.current,
          memories: memoriesRef.current,
          routines: routinesRef.current,
          routineRuns,
          skills: skillsRef.current,
        },
        bundle,
        mode
      );
      sessionsRef.current = next.sessions;
      setSessions(next.sessions);
      memoriesRef.current = next.memories;
      setMemories(next.memories);
      routinesRef.current = next.routines;
      setRoutines(next.routines);
      setRoutineRuns(next.routineRuns);
      if (next.skills) {
        skillsRef.current = next.skills;
        setSkills(next.skills);
      }
      if (bundle.settings && mode === 'replace') {
        setSettings((prev) => sanitizeImportedSettings(bundle.settings, prev));
      }
      if (next.sessions.length > 0 && !next.sessions.some((s) => s.id === activeSessionRef.current.id)) {
        setActiveSessionId(next.sessions[0].id);
      }
    },
    [routineRuns]
  );

  const handleSaveSkill = useCallback((input: UpsertSkillInput) => {
    setSkills((prev) => upsertSkillEntry(prev, input).skills);
  }, []);

  const handleToggleSkill = useCallback((id: string, enabled: boolean) => {
    setSkills((prev) =>
      prev.map((s) => (s.id === id ? { ...s, enabled, updatedAt: Date.now() } : s))
    );
  }, []);

  const handleToggleAlwaysActiveSkill = useCallback((id: string, alwaysActive: boolean) => {
    setSkills((prev) =>
      prev.map((s) => (s.id === id ? { ...s, alwaysActive, updatedAt: Date.now() } : s))
    );
  }, []);

  const handleDeleteSkill = useCallback((id: string) => {
    setSkills((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const handleResetBuiltInSkills = useCallback(() => {
    const defaults = getDefaultSkills();
    setSkills((prev) => {
      const custom = prev.filter((s) => !s.builtIn);
      return [...defaults, ...custom];
    });
  }, []);

  const handleInvokeSkillInComposer = useCallback((slug: string) => {
    setActiveView('chat');
    setPrompt((prev) => {
      const token = `/${slug}`;
      if (prev.toLowerCase().includes(token.toLowerCase())) return prev;
      return prev.trim() ? `${token} ${prev}` : `${token} `;
    });
    setQuoteFocusNonce((n) => n + 1);
  }, []);

  const handleCompactContext = useCallback(async (): Promise<boolean> => {
    if (isStreaming || compacting) return false;
    const plan = planContextCompaction({
      messages: activeSessionRef.current.messages,
      compactedMessageCount: activeSessionRef.current.compactedMessageCount,
      compactedSummary: activeSessionRef.current.compactedSummary,
      numCtx: settings.numCtx,
      thresholdRatio: settings.compactThresholdRatio,
      keepRecentCount: 2,
      overheadTokens: activeContextOverheadRef.current,
    });
    if (plan.messagesToCompact.length === 0) return true;

    setCompacting(true);
    try {
      const summary = await summarizeCompactionWithOllama({
        model: activeModel,
        previousSummary: activeSessionRef.current.compactedSummary,
        messagesToCompact: plan.messagesToCompact,
        settings,
      });
      const nextCompactedCount =
        (activeSessionRef.current.compactedMessageCount || 0) + plan.messagesToCompact.length;
      const compactedAt = Date.now();
      activeSessionRef.current = {
        ...activeSessionRef.current,
        compactedSummary: summary,
        compactedMessageCount: nextCompactedCount,
        compactedAt,
      };
      lastCachePrefixRef.current = null;
      updateActiveSession((sess) => ({
        ...sess,
        compactedSummary: summary,
        compactedMessageCount: nextCompactedCount,
        compactedAt,
      }));
      return true;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unable to compact conversation.';
      setWorkspaceNotice(`Could not compact conversation: ${detail}`);
      return false;
    } finally {
      setCompacting(false);
    }
  }, [activeModel, compacting, isStreaming, settings, updateActiveSession]);

  const handleUpsertFile = useCallback(
    (rawPath: string, content: string, createdBy: WorkspaceFile['createdBy'] = 'user') => {
      const path = normalizeFilePath(rawPath);
      if (!path) return;
      const { id: targetSessionId, diskRoot } = activeSessionRef.current;
      updateActiveSession((sess) => {
        const prev = sess.files[path];
        const nextFile: WorkspaceFile = {
          path,
          content,
          language: inferLanguageFromPath(path),
          updatedAt: Date.now(),
          createdBy,
          previousContent:
            prev && prev.content !== content && createdBy === 'model'
              ? prev.content
              : prev?.previousContent,
        };
        return {
          ...sess,
          updatedAt: Date.now(),
          files: { ...sess.files, [path]: nextFile },
        };
      });
      scheduleIncrementalFileReindex(targetSessionId, path, content, createdBy === 'model');
      return diskRoot && createdBy !== 'disk'
        ? diskMirror.write(diskRoot, path, content)
        : undefined;
    },
    [diskMirror, scheduleIncrementalFileReindex, updateActiveSession]
  );

  const handleDeleteFile = useCallback(
    (path: string) => {
      const { id: targetSessionId, diskRoot } = activeSessionRef.current;
      const cleanPath = normalizeFilePath(path) || path;
      updateActiveSession((sess) => {
        const nextFiles = { ...sess.files };
        delete nextFiles[path];
        if (cleanPath !== path) {
          delete nextFiles[cleanPath];
        }
        return { ...sess, updatedAt: Date.now(), files: nextFiles };
      });
      removeDeletedFileFromIndex(targetSessionId, cleanPath);
      if (selectedFilePath === path) {
        setSelectedFilePath(null);
      }
      return diskRoot ? diskMirror.remove(diskRoot, path) : undefined;
    },
    [diskMirror, removeDeletedFileFromIndex, updateActiveSession, selectedFilePath]
  );

  const handleRevertFile = useCallback(
    (path: string) => {
      const clean = normalizeFilePath(path);
      const targetSessionId = activeSessionRef.current.id;
      const revertedSnapshot = activeSessionRef.current.files[clean]?.previousContent;
      updateActiveSession((sess) => {
        const existing = sess.files[clean];
        if (!existing || existing.previousContent === undefined) return sess;
        const revertedContent = existing.previousContent;
        if (sess.diskRoot) {
          void diskMirror.write(sess.diskRoot, clean, revertedContent);
        }
        return {
          ...sess,
          updatedAt: Date.now(),
          files: {
            ...sess.files,
            [clean]: {
              ...existing,
              content: revertedContent,
              previousContent: undefined,
              updatedAt: Date.now(),
            },
          },
        };
      });
      if (revertedSnapshot !== undefined) {
        scheduleIncrementalFileReindex(targetSessionId, clean, revertedSnapshot, true);
      }
    },
    [scheduleIncrementalFileReindex, updateActiveSession]
  );

  const attachArtifactRefToMessage = (
    messages: ChatMessage[],
    messageId: string | null,
    ref: MessageArtifactRef
  ): ChatMessage[] => {
    if (!messageId) return messages;
    let changed = false;
    const next = messages.map((m) => {
      if (m.id !== messageId) return m;
      changed = true;
      const existing = m.artifactRefs || [];
      const idx = existing.findIndex((r) => r.id === ref.id);
      const nextRefs =
        idx >= 0
          ? existing.map((r, i) => (i === idx ? { ...r, ...ref } : r))
          : [...existing, ref];
      return { ...m, artifactRefs: nextRefs };
    });
    return changed ? next : messages;
  };

  const handlePatchArtifactTool = useCallback(
    (
      artifactId: string,
      patchedContent: string,
      meta?: { title?: string; type?: ArtifactType; language?: string; lineStart?: number; matchType?: string }
    ) => {
      const preResolved = resolveArtifactVersionEntry(
        activeSessionRef.current.artifactVersions,
        artifactId
      );
      const targetId = preResolved ? preResolved.id : artifactId;
      updateActiveSession((sess) => {
        const resolved = resolveArtifactVersionEntry(sess.artifactVersions, artifactId);
        if (!resolved) return sess;
        const nextList = createPatchedVersion(resolved.versions, patchedContent, {
          title: meta?.title,
          type: meta?.type,
          language: meta?.language,
          label: meta?.type
            ? `Patched & switched format to ${meta.type}`
            : `Surgical patch · line ${meta?.lineStart || 1}`,
        });
        const latestVer = nextList[nextList.length - 1];
        const nextMessages = latestVer
          ? attachArtifactRefToMessage(sess.messages, activeAssistantMsgIdRef.current, {
              id: resolved.id,
              title: latestVer.artifact.title,
              type: latestVer.artifact.type,
              language: latestVer.artifact.language,
              version: latestVer.version,
              action: 'patched',
            })
          : sess.messages;
        return {
          ...sess,
          updatedAt: Date.now(),
          messages: nextMessages,
          artifactVersions: {
            ...sess.artifactVersions,
            [resolved.id]: nextList,
          },
        };
      });
      if (settings.autoOpenArtifact) {
        setActiveArtifactId(targetId);
        setStudioTab('artifact');
        setLayoutMode((m) => (m === 'chat' ? 'split' : m));
        setSelectedVersionMap((prev) => {
          const copy = { ...prev };
          delete copy[targetId];
          return copy;
        });
      }
    },
    [settings.autoOpenArtifact, updateActiveSession]
  );

  const handleWriteArtifactTool = useCallback(
    (artifact: ParsedArtifact) => {
      updateActiveSession((sess) => {
        const prevList = sess.artifactVersions[artifact.id] || [];
        const streamingDraftIdx = prevList.findIndex(
          (v) => v.artifact.isStreaming && v.messageId.startsWith('stream-tool-art:')
        );
        const now = Date.now();
        const nextList = [...prevList];
        let finalVersion = prevList.length + 1;
        let wasUpdate = prevList.length > 0;
        if (streamingDraftIdx >= 0) {
          const draftVersion = nextList[streamingDraftIdx].version;
          const hadPriorFinal = nextList.some((v, idx) => idx !== streamingDraftIdx);
          finalVersion = draftVersion;
          wasUpdate = hadPriorFinal;
          nextList[streamingDraftIdx] = {
            version: draftVersion,
            timestamp: now,
            messageId: `tool-artifact-${artifact.id}-v${draftVersion}-${now}`,
            label: hadPriorFinal ? 'Updated via write_artifact' : 'Created via write_artifact',
            source: 'model',
            artifact: {
              ...artifact,
              isStreaming: false,
            },
          };
        } else {
          const nextVersionNumber = (prevList[prevList.length - 1]?.version ?? prevList.length) + 1;
          finalVersion = nextVersionNumber;
          nextList.push({
            version: nextVersionNumber,
            timestamp: now,
            messageId: `tool-artifact-${artifact.id}-v${nextVersionNumber}-${now}`,
            label: prevList.length > 0 ? 'Updated via write_artifact' : 'Created via write_artifact',
            source: 'model',
            artifact: {
              ...artifact,
              isStreaming: false,
            },
          });
        }
        const nextMessages = attachArtifactRefToMessage(
          sess.messages,
          activeAssistantMsgIdRef.current,
          {
            id: artifact.id,
            title: artifact.title,
            type: artifact.type,
            language: artifact.language,
            version: finalVersion,
            action: wasUpdate ? 'updated' : 'created',
          }
        );
        return {
          ...sess,
          updatedAt: now,
          messages: nextMessages,
          artifactVersions: {
            ...sess.artifactVersions,
            [artifact.id]: nextList,
          },
        };
      });
      if (settings.autoOpenArtifact) {
        setActiveArtifactId(artifact.id);
        setStudioTab('artifact');
        setLayoutMode((m) => (m === 'chat' ? 'split' : m));
        setSelectedVersionMap((prev) => {
          const copy = { ...prev };
          delete copy[artifact.id];
          return copy;
        });
      }
    },
    [settings.autoOpenArtifact, updateActiveSession]
  );

  const handleChangeArtifactType = useCallback(
    (artifactId: string, nextType: ArtifactType) => {
      updateActiveSession((sess) => {
        const versions = sess.artifactVersions[artifactId];
        if (!versions || versions.length === 0) return sess;
        const nextList = createFormatChangedVersion(versions, versions.length - 1, nextType);
        return {
          ...sess,
          updatedAt: Date.now(),
          artifactVersions: {
            ...sess.artifactVersions,
            [artifactId]: nextList,
          },
        };
      });
      setSelectedVersionMap((prev) => {
        const copy = { ...prev };
        delete copy[artifactId];
        return copy;
      });
    },
    [updateActiveSession]
  );

  const handleOpenArtifactFromLibrary = useCallback((sessionId: string, artifactId: string) => {
    setActiveSessionId(sessionId);
    setActiveView('chat');
    setActiveArtifactId(artifactId);
    setStudioTab('artifact');
    setLayoutMode((m) => (m === 'chat' ? 'split' : m));
    setMobileTab('studio');
    setSelectedVersionMap((prev) => {
      const copy = { ...prev };
      delete copy[artifactId];
      return copy;
    });
  }, []);

  const handleDeleteLibraryArtifact = useCallback((sessionId: string, artifactId: string) => {
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== sessionId) return sess;
        if (!sess.artifactVersions[artifactId]) return sess;
        const nextArtifactVersions = { ...sess.artifactVersions };
        delete nextArtifactVersions[artifactId];
        const nextPinned = (sess.pinnedArtifactIds || []).filter((id) => id !== artifactId);
        return {
          ...sess,
          updatedAt: Date.now(),
          artifactVersions: nextArtifactVersions,
          pinnedArtifactIds: nextPinned.length > 0 ? nextPinned : undefined,
        };
      })
    );
    setActiveArtifactId((prev) => (prev === artifactId ? null : prev));
  }, []);

  const handleTogglePinLibraryArtifact = useCallback((sessionId: string, artifactId: string) => {
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== sessionId) return sess;
        if (!sess.artifactVersions[artifactId]) return sess;
        return {
          ...sess,
          pinnedArtifactIds: togglePinnedArtifactId(sess.pinnedArtifactIds, artifactId),
        };
      })
    );
  }, []);

  const handleRenameLibraryArtifact = useCallback(
    (sessionId: string, artifactId: string, nextTitle: string) => {
      const cleaned = nextTitle.trim();
      if (!cleaned) return;
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== sessionId) return sess;
          const existingVersions = sess.artifactVersions[artifactId];
          if (!existingVersions || existingVersions.length === 0) return sess;
          const updatedVersions = renameArtifactInVersions(existingVersions, cleaned);
          const updatedMessages = sess.messages.map((m) =>
            m.artifactRefs && m.artifactRefs.some((r) => r.id === artifactId)
              ? {
                  ...m,
                  artifactRefs: m.artifactRefs.map((r) =>
                    r.id === artifactId ? { ...r, title: cleaned } : r
                  ),
                }
              : m
          );
          return {
            ...sess,
            updatedAt: Date.now(),
            artifactVersions: {
              ...sess.artifactVersions,
              [artifactId]: updatedVersions,
            },
            messages: updatedMessages,
          };
        })
      );
    },
    []
  );

  const handleOpenImageMessageFromLibrary = useCallback(
    (sessionId: string, messageId: string) => {
      setActiveView('chat');
      setActiveSessionId(sessionId);
      setHighlightedMessageId(messageId);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedMessageId(null);
      }, 2800);
      window.setTimeout(() => {
        document
          .getElementById(`chat-msg-${messageId}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    },
    []
  );

  const handleEditImageInComposer = useCallback((att: UploadedAttachment) => {
    setActiveView('chat');
    setAttachments((prev) => {
      if (prev.some((existing) => existing.id === att.id)) return prev;
      return [
        ...prev,
        {
          ...att,
          id: `edit-ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        },
      ];
    });
    setPrompt((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return '/image ';
      if (/^\/image\b/i.test(trimmed)) return prev;
      return `/image ${trimmed}`;
    });
    setQuoteFocusNonce((n) => n + 1);
  }, []);

  const handleApplyPatch = useCallback(
    (patch: ParsedPatchOp, patchKey: string, messageId?: string) => {
      const clean = normalizeFilePath(patch.path);
      const explicitArtifact = patch.targetType === 'artifact' || Boolean(patch.artifactId);
      const targetFile = !explicitArtifact ? activeSessionRef.current.files[clean] : undefined;
      const resolvedArt = !targetFile
        ? resolveArtifactVersionEntry(
            activeSessionRef.current.artifactVersions,
            patch.artifactId || patch.path
          )
        : null;

      const persistPatchStatus = (outcome: { status: 'applied' | 'failed'; detail?: string }) => {
        setAppliedPatchStatuses((prev) => ({ ...prev, [patchKey]: outcome }));
        if (messageId) {
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    appliedPatches: {
                      ...(m.appliedPatches || {}),
                      [patchKey]: outcome,
                    },
                  }
                : m
            ),
          }));
        }
      };

      if (explicitArtifact || resolvedArt) {
        if (!resolvedArt) {
          persistPatchStatus({
            status: 'failed',
            detail: `Missing artifact "${patch.artifactId || patch.path}"`,
          });
          return;
        }
        const res = applySurgicalPatch(resolvedArt.latest.artifact.content, patch.hunks);
        if (!res.success) {
          persistPatchStatus({
            status: 'failed',
            detail: res.hunkResults.find((h) => !h.applied)?.error || 'Match failed',
          });
          return;
        }
        const lineStart = res.hunkResults[0]?.lineStart || 1;
        const nextList = createPatchedVersion(resolvedArt.versions, res.patchedContent, {
          messageId: messageId ? `${messageId}:patch:${patchKey}` : undefined,
          label: `Surgical patch · line ${lineStart}`,
        });
        const latestVer = nextList[nextList.length - 1];
        const newVer = latestVer?.version || nextList.length;
        const outcome = { status: 'applied' as const, detail: `v${newVer} · line ${lineStart}` };
        appliedPatchKeysRef.current.add(patchKey);
        updateActiveSession((sess) => {
          let nextMessages = messageId
            ? sess.messages.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      appliedPatches: {
                        ...(m.appliedPatches || {}),
                        [patchKey]: outcome,
                      },
                    }
                  : m
              )
            : sess.messages;
          if (messageId && latestVer) {
            nextMessages = attachArtifactRefToMessage(nextMessages, messageId, {
              id: resolvedArt.id,
              title: latestVer.artifact.title,
              type: latestVer.artifact.type,
              language: latestVer.artifact.language,
              version: latestVer.version,
              action: 'patched',
            });
          }
          return {
            ...sess,
            updatedAt: Date.now(),
            artifactVersions: {
              ...sess.artifactVersions,
              [resolvedArt.id]: nextList,
            },
            messages: nextMessages,
          };
        });
        setAppliedPatchStatuses((prev) => ({ ...prev, [patchKey]: outcome }));
        setActiveArtifactId(resolvedArt.id);
        setStudioTab('artifact');
        setSelectedVersionMap((prev) => {
          const copy = { ...prev };
          delete copy[resolvedArt.id];
          return copy;
        });
        return;
      }

      if (!targetFile) {
        persistPatchStatus({ status: 'failed', detail: `Missing ${clean}` });
        return;
      }
      const res = applySurgicalPatch(targetFile.content, patch.hunks);
      if (!res.success) {
        persistPatchStatus({
          status: 'failed',
          detail: res.hunkResults.find((h) => !h.applied)?.error || 'Match failed',
        });
        return;
      }
      const outcome = {
        status: 'applied' as const,
        detail: `line ${res.hunkResults[0]?.lineStart || 1}`,
      };
      appliedPatchKeysRef.current.add(patchKey);
      handleUpsertFile(clean, res.patchedContent, 'model');
      setSelectedFilePath(clean);
      persistPatchStatus(outcome);
    },
    [handleUpsertFile, updateActiveSession]
  );

  const handleBindDiskDirectory = useCallback(
    async (directory: string) => {
      const res = await bindLocalDirectory(directory);
      if (!res.ok || !res.directory || !res.files) {
        return { ok: false, error: res.error || 'Failed to bind directory' };
      }
      const syncedFiles: Record<string, WorkspaceFile> = {};
      for (const [p, content] of Object.entries(res.files)) {
        const clean = normalizeFilePath(p);
        syncedFiles[clean] = {
          path: clean,
          content,
          language: inferLanguageFromPath(clean),
          updatedAt: Date.now(),
          createdBy: 'disk',
        };
      }
      const targetSessionId = activeSessionRef.current.id;
      const prevFiles = activeSessionRef.current.files;
      diskStampsRef.current.set(targetSessionId, {
        root: res.directory,
        stamps: res.stamps || {},
      });
      const keys = Object.keys(syncedFiles).sort();
      updateActiveSession((sess) => ({
        ...sess,
        diskRoot: res.directory,
        diskOmittedCount: res.omitted || undefined,
        updatedAt: Date.now(),
        files: syncedFiles,
      }));
      for (const oldPath of Object.keys(prevFiles)) {
        if (!syncedFiles[oldPath]) {
          removeDeletedFileFromIndex(targetSessionId, normalizeFilePath(oldPath) || oldPath);
        }
      }
      for (const [newPath, file] of Object.entries(syncedFiles)) {
        if (prevFiles[newPath] && prevFiles[newPath].content !== file.content) {
          removeDeletedFileFromIndex(targetSessionId, newPath);
        }
      }
      if (keys.length > 0) {
        setSelectedFilePath(keys[0]);
      }
      return { ok: true, count: keys.length };
    },
    [removeDeletedFileFromIndex, updateActiveSession]
  );

  const handleUnbindDisk = useCallback(() => {
    updateActiveSession((sess) => ({
      ...sess,
      diskRoot: undefined,
      diskOmittedCount: undefined,
    }));
  }, [updateActiveSession]);

  /** Copies disk changes into the session, except to files that no longer match `baseline`. */
  const applyExternalDiskChanges = useCallback(
    (changes: DiskChanges, baseline?: Record<string, WorkspaceFile>) => {
      if (!hasDiskChanges(changes)) return;
      const targetSessionId = activeSessionRef.current.id;
      updateActiveSession((sess) => {
        const isCurrent = (path: string) => !baseline || sess.files[path] === baseline[path];
        const files = { ...sess.files };
        const applied = applyDiskChanges(files, {
          changed: Object.fromEntries(
            Object.entries(changes.changed).filter(([path]) => isCurrent(path))
          ),
          removed: changes.removed.filter(isCurrent),
        });
        return hasDiskChanges(applied) ? { ...sess, files } : sess;
      });
      const changed = Object.entries(changes.changed);
      for (const [path, content] of changed) {
        // A branch switch can touch hundreds of files; the next search re-embeds those.
        if (changed.length <= 20) scheduleIncrementalFileReindex(targetSessionId, path, content);
        else removeDeletedFileFromIndex(targetSessionId, path);
      }
      for (const path of changes.removed) removeDeletedFileFromIndex(targetSessionId, path);
    },
    [removeDeletedFileFromIndex, scheduleIncrementalFileReindex, updateActiveSession]
  );

  /** Picks up edits made to the linked folder outside Foundry. */
  const syncLinkedFolder = useCallback(async (): Promise<DiskChanges> => {
    const none: DiskChanges = { changed: {}, removed: [] };
    const { id, diskRoot } = activeSessionRef.current;
    if (!diskRoot || !storageHydratedRef.current) return none;
    await diskMirror.settled();
    if (activeSessionRef.current.id !== id) return none;

    const baseline = activeSessionRef.current.files;
    const previous = diskStampsRef.current.get(id);
    const stamps = previous?.root === diskRoot ? previous.stamps : {};
    const res = await syncDiskWorkspace(
      diskRoot,
      Object.fromEntries(Object.keys(baseline).map((path) => [path, stamps[path] ?? '']))
    );
    const current = activeSessionRef.current;
    if (!res || current.id !== id || current.diskRoot !== diskRoot) return none;
    diskStampsRef.current.set(id, { root: diskRoot, stamps: res.stamps });

    const isSaved = (path: string) => !diskMirror.hasFailure(diskRoot, path);
    const changes: DiskChanges = {
      changed: Object.fromEntries(
        Object.entries(res.changed).filter(
          ([path, content]) => isSaved(path) && baseline[path]?.content !== content
        )
      ),
      // A file never seen on disk may exist only in this chat, so it isn't treated as deleted.
      removed: res.removed.filter(
        (path) => isSaved(path) && (stamps[path] || baseline[path]?.createdBy === 'disk')
      ),
    };
    applyExternalDiskChanges(changes, baseline);
    if ((current.diskOmittedCount || 0) !== res.omitted) {
      updateActiveSession((sess) => ({ ...sess, diskOmittedCount: res.omitted || undefined }));
    }
    return changes;
  }, [applyExternalDiskChanges, diskMirror, updateActiveSession]);

  useEffect(() => {
    // During a turn the agent's tools read the disk themselves.
    if (!activeSession.diskRoot || isStreaming) return;
    let lastSync = 0;
    const sync = () => {
      if (document.visibilityState === 'hidden' || Date.now() - lastSync < 1500) return;
      lastSync = Date.now();
      void syncLinkedFolder();
    };
    sync();
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [activeSession.id, activeSession.diskRoot, isStreaming, syncLinkedFolder]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList) => {
      const items = Array.from(fileList);
      const newAttachments: UploadedAttachment[] = [];
      let lastError: string | null = null;
      setUploadFeedback(null);

      for (const file of items) {
        if (isImageFile(file.name, file.type)) {
          const dataUrl = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.readAsDataURL(file);
          });
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            size: file.size,
            mimeType: file.type || 'image/png',
            kind: 'image',
            dataUrl,
            base64,
          });
        } else if (isPdfFile(file.name, file.type)) {
          setUploadFeedback({
            status: 'extracting',
            message: `Extracting PDF text from ${file.name}...`,
          });
          const extracted = await extractTextFromPdfViaBackend(file.name, await file.arrayBuffer());
          if (!extracted.ok) {
            lastError = extracted.error || `Could not extract text from ${file.name}`;
            continue;
          }
          const body = extracted.text || '(No selectable text found in PDF.)';
          const header = `[PDF Document: ${file.name}${
            extracted.pageCount ? ` | ${extracted.pageCount} page${extracted.pageCount === 1 ? '' : 's'}` : ''
          } | ${extracted.wordCount} words]`;
          const textContent = `${header}\n\n${body}`;
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            size: file.size,
            mimeType: 'application/pdf',
            kind: 'text',
            documentType: 'pdf',
            pageCount: extracted.pageCount,
            wordCount: extracted.wordCount,
            textContent,
            lineCount: textContent.split('\n').length,
          });
        } else if (isDocxFile(file.name, file.type)) {
          setUploadFeedback({
            status: 'extracting',
            message: `Extracting DOCX text from ${file.name}...`,
          });
          const extracted = await extractTextFromDocxBytes(await file.arrayBuffer());
          if (!extracted.ok) {
            lastError = extracted.error || `Could not extract text from ${file.name}`;
            continue;
          }
          const body = extracted.text || '(Document contains no extractable text.)';
          const header = `[Word Document: ${file.name} | ${extracted.wordCount} words]`;
          const textContent = `${header}\n\n${body}`;
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            size: file.size,
            mimeType:
              file.type ||
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            kind: 'text',
            documentType: 'docx',
            wordCount: extracted.wordCount,
            textContent,
            lineCount: textContent.split('\n').length,
          });
        } else {
          const textContent = await file.text();
          const relativePath =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const cleanPath = normalizeFilePath(relativePath);
          newAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: cleanPath,
            size: file.size,
            mimeType: file.type || 'text/plain',
            kind: 'text',
            textContent,
            lineCount: textContent.split('\n').length,
          });
          handleUpsertFile(cleanPath, textContent, 'upload');
          setSelectedFilePath(cleanPath);
        }
      }

      if (newAttachments.length > 0) {
        setAttachments((prev) => [...prev, ...newAttachments]);
      }

      if (lastError) {
        setUploadFeedback({ status: 'error', message: lastError });
      } else {
        setUploadFeedback(null);
      }
    },
    [handleUpsertFile]
  );

  const handleAttachWorkspaceFile = useCallback((file: WorkspaceFile) => {
    setAttachments((prev) => {
      if (prev.some((a) => a.name === file.path && a.kind === 'text')) return prev;
      return [
        ...prev,
        {
          id: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.path,
          size: new Blob([file.content]).size,
          mimeType: 'text/plain',
          kind: 'text',
          textContent: file.content,
          lineCount: file.content.split('\n').length,
        },
      ];
    });
  }, []);

  const handleFetchUrlAttachment = useCallback(
    async (rawUrl: string): Promise<{ ok: boolean; error?: string }> => {
      const res = await fetchUrlAsMarkdown(rawUrl, 16000);
      if (!res.ok || !res.markdown) {
        return { ok: false, error: res.error || 'Could not fetch URL.' };
      }
      const sourceUrl = res.finalUrl || rawUrl;
      let label = res.title || sourceUrl;
      try {
        const parsed = new URL(sourceUrl);
        label = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`.slice(0, 48);
      } catch {
        // keep title
      }
      const wrapped = `Source URL: ${sourceUrl}\n\n${res.markdown}`;
      setAttachments((prev) => [
        ...prev,
        {
          id: `url-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: `${label}.md`,
          size: new Blob([wrapped]).size,
          mimeType: 'text/markdown',
          kind: 'text',
          textContent: wrapped,
          lineCount: wrapped.split('\n').length,
        },
      ]);
      return { ok: true };
    },
    []
  );

  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;

  const syncParsedOutputToSession = useCallback(
    (assistantMsgId: string, content: string, isFinal: boolean, readOnly = false) => {
      const parsed = parseAssistantResponse(content, { isFinal });
      const patchUpdates: Record<string, { status: 'applied' | 'failed'; detail?: string }> = {};
      const patchedArtifactIds: string[] = [];
      const mutationPolicy = shouldApplyInlineWorkspaceMutation({
        readOnly,
        autoApplyFiles: settings.autoApplyFiles,
        isFinal,
      });

      const newFileTags = mutationPolicy.allowFileWrites
        ? parsed.files.filter((f, idx) => {
            const p = normalizeFilePath(f.path);
            if (!p || (f.isStreaming && !isFinal)) return false;
            const key = `${assistantMsgId}:${idx}:${p}`;
            if (appliedFileTagsRef.current.get(key) === f.content) return false;
            appliedFileTagsRef.current.set(key, f.content);
            turnWrittenPathsRef.current.add(p);
            return true;
          })
        : [];

      // Compute file writes & surgical patch results synchronously against latest session files & artifacts
      const baseFiles = { ...activeSessionRef.current.files };
      const baseArtifacts: Record<string, ArtifactVersion[]> = {};
      for (const [artId, list] of Object.entries(activeSessionRef.current.artifactVersions)) {
        baseArtifacts[artId] = [...list];
      }
      const diskRoot = activeSessionRef.current.diskRoot;

      if (mutationPolicy.allowFileWrites) {
        for (const f of parsed.files) {
          if (!f.isStreaming || isFinal) {
            const p = normalizeFilePath(f.path);
            const existing = baseFiles[p];
            if (existing && !newFileTags.includes(f)) continue;
            baseFiles[p] = {
              path: p,
              content: f.content,
              language: f.language || inferLanguageFromPath(p),
              updatedAt: Date.now(),
              createdBy: 'model',
              previousContent:
                existing && existing.content !== f.content
                  ? existing.content
                  : existing?.previousContent,
            };
          }
        }
      }

      // Apply full <artifact> tags first into baseArtifacts so any patch in the same message sees them
      for (const art of parsed.artifacts) {
        const list = [...(baseArtifacts[art.id] || [])];
        const existingIdx = list.findIndex((v) => v.messageId === assistantMsgId);
        if (existingIdx >= 0) {
          list[existingIdx] = {
            ...list[existingIdx],
            timestamp: Date.now(),
            artifact: art,
          };
        } else {
          list.push({
            version: list.length + 1,
            timestamp: Date.now(),
            messageId: assistantMsgId,
            artifact: art,
          });
        }
        baseArtifacts[art.id] = list;
      }

      const newlyAppliedFilePatches = new Map<string, WorkspaceFile>();
      const newlyAppliedArtifactPatches = new Map<string, ArtifactVersion[]>();

      if (!mutationPolicy.allowPatches) {
        if (isFinal) {
          parsed.segments.forEach((seg, segIdx) => {
            if (seg.kind !== 'patch' || seg.patch.isStreaming) return;
            const patchKey = `${assistantMsgId}:${seg.patch.path}:${segIdx}`;
            patchUpdates[patchKey] = {
              status: 'failed',
              detail: 'Blocked in Plan Mode (read-only)',
            };
          });
        }
      } else if (!settings.requirePatchApproval) {
        parsed.segments.forEach((seg, segIdx) => {
          if (seg.kind !== 'patch' || seg.patch.isStreaming) return;
          const patchKey = `${assistantMsgId}:${seg.patch.path}:${segIdx}`;
          if (appliedPatchKeysRef.current.has(patchKey)) return;
          if (seg.patch.hunks.length === 0) {
            if (isFinal) {
              patchUpdates[patchKey] = { status: 'failed', detail: 'No valid SEARCH/REPLACE hunks' };
            }
            return;
          }

          const explicitArtifact = seg.patch.targetType === 'artifact' || Boolean(seg.patch.artifactId);
          const p = normalizeFilePath(seg.patch.path);
          const targetFile = !explicitArtifact ? baseFiles[p] : undefined;
          const resolvedArt = !targetFile
            ? resolveArtifactVersionEntry(baseArtifacts, seg.patch.artifactId || seg.patch.path)
            : null;

          if (explicitArtifact || resolvedArt) {
            if (!resolvedArt) {
              if (isFinal) {
                patchUpdates[patchKey] = {
                  status: 'failed',
                  detail: `Missing artifact "${seg.patch.artifactId || seg.patch.path}"`,
                };
              }
              return;
            }
            const res = applySurgicalPatch(resolvedArt.latest.artifact.content, seg.patch.hunks);
            if (res.success) {
              const lineStart = res.hunkResults[0]?.lineStart || 1;
              const nextList = createPatchedVersion(resolvedArt.versions, res.patchedContent, {
                messageId: `${assistantMsgId}:patch:${segIdx}`,
                label: `Surgical patch · line ${lineStart}`,
              });
              baseArtifacts[resolvedArt.id] = nextList;
              newlyAppliedArtifactPatches.set(resolvedArt.id, nextList);
              patchedArtifactIds.push(resolvedArt.id);
              appliedPatchKeysRef.current.add(patchKey);
              const newVer = nextList[nextList.length - 1]?.version || nextList.length;
              patchUpdates[patchKey] = {
                status: 'applied',
                detail: `v${newVer} · line ${lineStart}`,
              };
            } else if (isFinal) {
              patchUpdates[patchKey] = {
                status: 'failed',
                detail: res.hunkResults.find((h) => !h.applied)?.error || 'Match failed',
              };
            }
            return;
          }

          if (!targetFile) {
            if (isFinal) {
              patchUpdates[patchKey] = { status: 'failed', detail: `Missing ${p}` };
            }
            return;
          }
          const res = applySurgicalPatch(targetFile.content, seg.patch.hunks);
          if (res.success) {
            const updatedFile: WorkspaceFile = {
              ...targetFile,
              content: res.patchedContent,
              updatedAt: Date.now(),
              createdBy: 'model',
              previousContent: targetFile.content,
            };
            baseFiles[p] = updatedFile;
            newlyAppliedFilePatches.set(p, updatedFile);
            turnWrittenPathsRef.current.add(p);
            appliedPatchKeysRef.current.add(patchKey);
            patchUpdates[patchKey] = {
              status: 'applied',
              detail: `line ${res.hunkResults[0]?.lineStart || 1}`,
            };
          } else if (isFinal) {
            patchUpdates[patchKey] = {
              status: 'failed',
              detail: res.hunkResults.find((h) => !h.applied)?.error || 'Match failed',
            };
          }
        });
      }

      const targetSessionId = activeSessionRef.current.id;
      const prevSessionFiles = activeSessionRef.current.files;
      const filesToReindex = new Map<string, string>();

      for (const f of newFileTags) {
        const p = normalizeFilePath(f.path);
        if (prevSessionFiles[p]?.content !== f.content) filesToReindex.set(p, f.content);
      }
      if (mutationPolicy.allowPatches) {
        for (const [p, patchedFile] of newlyAppliedFilePatches.entries()) {
          filesToReindex.set(p, patchedFile.content);
        }
      }

      updateActiveSession((sess) => {
        const nextFiles = { ...sess.files };

        for (const f of newFileTags) {
          const p = normalizeFilePath(f.path);
          const existing = nextFiles[p];
          nextFiles[p] = {
            path: p,
            content: f.content,
            language: f.language || inferLanguageFromPath(p),
            updatedAt: Date.now(),
            createdBy: 'model',
            previousContent:
              existing && existing.content !== f.content
                ? existing.content
                : existing?.previousContent,
          };
        }

        if (mutationPolicy.allowPatches) {
          for (const [p, patchedFile] of newlyAppliedFilePatches.entries()) {
            nextFiles[p] = patchedFile;
          }
        }

        const nextArtifactVersions = { ...sess.artifactVersions };
        for (const art of parsed.artifacts) {
          const list = [...(nextArtifactVersions[art.id] || [])];
          const existingIdx = list.findIndex((v) => v.messageId === assistantMsgId);
          if (existingIdx >= 0) {
            list[existingIdx] = {
              ...list[existingIdx],
              timestamp: Date.now(),
              artifact: art,
            };
          } else {
            list.push({
              version: list.length + 1,
              timestamp: Date.now(),
              messageId: assistantMsgId,
              artifact: art,
            });
          }
          nextArtifactVersions[art.id] = list;
        }

        for (const [artId, nextList] of newlyAppliedArtifactPatches.entries()) {
          nextArtifactVersions[artId] = nextList;
        }

        const hasPatchUpdates = Object.keys(patchUpdates).length > 0;
        let nextMessages = hasPatchUpdates
          ? sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    appliedPatches: {
                      ...(m.appliedPatches || {}),
                      ...patchUpdates,
                    },
                  }
                : m
            )
          : sess.messages;

        for (const [artId, nextList] of newlyAppliedArtifactPatches.entries()) {
          const latestVer = nextList[nextList.length - 1];
          if (latestVer) {
            nextMessages = attachArtifactRefToMessage(nextMessages, assistantMsgId, {
              id: artId,
              title: latestVer.artifact.title,
              type: latestVer.artifact.type,
              language: latestVer.artifact.language,
              version: latestVer.version,
              action: 'patched',
            });
          }
        }

        return {
          ...sess,
          updatedAt: Date.now(),
          files: nextFiles,
          artifactVersions: nextArtifactVersions,
          messages: nextMessages,
        };
      });

      if (diskRoot) {
        for (const f of newFileTags) {
          const p = normalizeFilePath(f.path);
          if (prevSessionFiles[p]?.content !== f.content) void diskMirror.write(diskRoot, p, f.content);
        }
        for (const [p, file] of newlyAppliedFilePatches) void diskMirror.write(diskRoot, p, file.content);
      }

      for (const [p, content] of filesToReindex.entries()) {
        scheduleIncrementalFileReindex(targetSessionId, p, content, true);
      }

      if (
        isFinal &&
        settings.memoryEnabled &&
        !activeSessionRef.current.incognito &&
        parsed.memories.length > 0
      ) {
        parsed.memories.forEach((mem, idx) => {
          if (!mem.content.trim()) return;
          const memKey = `${assistantMsgId}:${idx}:${mem.scope}:${mem.title}:${mem.content}`;
          if (appliedMemoryOpsRef.current.has(memKey)) return;
          appliedMemoryOpsRef.current.add(memKey);
          memoryActions.write(mem.title, mem.content, mem.scope);
        });
      }

      if (Object.keys(patchUpdates).length > 0) {
        setAppliedPatchStatuses((prev) => ({ ...prev, ...patchUpdates }));
      }

      if (parsed.artifacts.length > 0 && settings.autoOpenArtifact) {
        const latest = parsed.artifacts[parsed.artifacts.length - 1];
        const autoKey = `${assistantMsgId}:${latest.id}`;
        if (autoOpenedKeyRef.current !== autoKey) {
          autoOpenedKeyRef.current = autoKey;
          setActiveArtifactId(latest.id);
          setStudioTab('artifact');
          setLayoutMode((m) => (m === 'chat' ? 'split' : m));
          setSelectedVersionMap((prev) => {
            const copy = { ...prev };
            delete copy[latest.id];
            return copy;
          });
        }
      } else if (patchedArtifactIds.length > 0 && settings.autoOpenArtifact) {
        const latestArtId = patchedArtifactIds[patchedArtifactIds.length - 1];
        setActiveArtifactId(latestArtId);
        setStudioTab('artifact');
        setLayoutMode((m) => (m === 'chat' ? 'split' : m));
        setSelectedVersionMap((prev) => {
          const copy = { ...prev };
          delete copy[latestArtId];
          return copy;
        });
      } else if (
        isFinal &&
        parsed.artifacts.length === 0 &&
        patchedArtifactIds.length === 0 &&
        (parsed.files.length > 0 || parsed.patches.some((p) => p.targetType !== 'artifact' && !p.artifactId))
      ) {
        const firstFilePatch = parsed.patches.find((p) => p.targetType !== 'artifact' && !p.artifactId);
        const firstPath = parsed.files[0]?.path || firstFilePatch?.path;
        if (firstPath) {
          setSelectedFilePath(normalizeFilePath(firstPath));
        }
        setStudioTab('files');
      }
    },
    [
      memoryActions,
      scheduleIncrementalFileReindex,
      settings.autoApplyFiles,
      settings.autoOpenArtifact,
      settings.memoryEnabled,
      settings.requirePatchApproval,
      updateActiveSession,
    ]
  );

  const syncStreamingToolArtifactsToSession = useCallback(
    (assistantMsgId: string, steps: AgentToolStep[], readOnly = false) => {
      if (readOnly || steps.length === 0) return;
      const streamingArtifacts = extractStreamingArtifactsFromSteps(
        steps,
        activeSessionRef.current.artifactVersions
      );
      if (streamingArtifacts.length === 0) return;

      const now = Date.now();
      updateActiveSession((sess) => {
        const nextArtifactVersions = { ...sess.artifactVersions };
        for (const art of streamingArtifacts) {
          if (art.id !== 'untitled-artifact' && nextArtifactVersions['untitled-artifact']) {
            const cleaned = nextArtifactVersions['untitled-artifact'].filter(
              (v) => v.messageId !== `stream-tool-art:${assistantMsgId}:untitled-artifact`
            );
            if (cleaned.length === 0) {
              delete nextArtifactVersions['untitled-artifact'];
            } else {
              nextArtifactVersions['untitled-artifact'] = cleaned;
            }
          }
          const streamMsgId = `stream-tool-art:${assistantMsgId}:${art.id}`;
          const list = [...(nextArtifactVersions[art.id] || [])];
          const existingIdx = list.findIndex((v) => v.messageId === streamMsgId);
          if (existingIdx >= 0) {
            list[existingIdx] = {
              ...list[existingIdx],
              timestamp: now,
              artifact: art,
            };
          } else {
            const nextVersionNumber = (list[list.length - 1]?.version ?? list.length) + 1;
            list.push({
              version: nextVersionNumber,
              timestamp: now,
              messageId: streamMsgId,
              label: 'Streaming via write_artifact',
              source: 'model',
              artifact: art,
            });
          }
          nextArtifactVersions[art.id] = list;
        }
        return {
          ...sess,
          updatedAt: now,
          artifactVersions: nextArtifactVersions,
        };
      });

      if (settings.autoOpenArtifact) {
        const latest = streamingArtifacts[streamingArtifacts.length - 1];
        const autoKey = `${assistantMsgId}:${latest.id}`;
        if (autoOpenedKeyRef.current !== autoKey) {
          autoOpenedKeyRef.current = autoKey;
          setActiveArtifactId(latest.id);
          setStudioTab('artifact');
          setLayoutMode((m) => (m === 'chat' ? 'split' : m));
          setSelectedVersionMap((prev) => {
            const copy = { ...prev };
            delete copy[latest.id];
            return copy;
          });
        }
      }
    },
    [settings.autoOpenArtifact, updateActiveSession]
  );

  const finalizeStreamingToolArtifactsForMessage = useCallback(
    (assistantMsgId: string) => {
      const prefix = `stream-tool-art:${assistantMsgId}:`;
      updateActiveSession((sess) => {
        let changed = false;
        const nextArtifactVersions: Record<string, ArtifactVersion[]> = {};
        for (const [artId, list] of Object.entries(sess.artifactVersions)) {
          let listChanged = false;
          const nextList = list.map((v) => {
            if (v.artifact.isStreaming && v.messageId.startsWith(prefix)) {
              changed = true;
              listChanged = true;
              return {
                ...v,
                artifact: { ...v.artifact, isStreaming: false },
              };
            }
            return v;
          });
          nextArtifactVersions[artId] = listChanged ? nextList : list;
        }
        if (!changed) return sess;
        return {
          ...sess,
          updatedAt: Date.now(),
          artifactVersions: nextArtifactVersions,
        };
      });
    },
    [updateActiveSession]
  );

  const executeAssistantTurn = useCallback(
    async (
      historyForModel: ChatMessage[],
      assistantMsgId: string,
      workspaceSnapshot: Record<string, WorkspaceFile>,
      diskRoot?: string,
      overrideModel?: string,
      regenerateModifier?: RegenerateModifierId,
      planModeOverride?: boolean,
      deepResearchModeOverride?: boolean,
      agentModeOverride?: boolean,
      extraTurnDirective?: string,
      onStreamText?: (accumulatedText: string) => void,
      workspaceToolsOverrideArg?: WorkspaceToolTier
    ): Promise<string> => {
      const effectivePlanMode = planModeOverride !== undefined ? planModeOverride : planModeRef.current;
      const effectiveDeepResearchMode =
        !effectivePlanMode &&
        (deepResearchModeOverride !== undefined
          ? deepResearchModeOverride
          : deepResearchModeRef.current);
      const effectiveAgentMode =
        agentModeOverride !== undefined
          ? agentModeOverride
          : settings.agentMode || effectiveDeepResearchMode;
      const effectiveWebToolsEnabled = effectiveDeepResearchMode ? true : settings.webToolsEnabled;

      if (!settings.demoMode && settings.provider === 'cloud' && settings.cloudProvidersEnabled) {
        const currentSpend = aggregateSessionCost(activeSessionRef.current.messages).totalCostUsd;
        const capStatus = checkSessionSpendCap(currentSpend, settings.cloudSpendLimitUsd);
        if (capStatus.exceeded) {
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: `Session spend cap reached (${formatCostUsd(currentSpend)} / ${formatCostUsd(
                      settings.cloudSpendLimitUsd || 0
                    )}). Raise or clear the Session Spend Cap in Settings, or switch to a local model to continue.`,
                  }
                : m
            ),
          }));
          return '';
        }
      }

      const latestUserMsg = [...historyForModel].reverse().find((m) => m.role === 'user');
      const latestUserImageAtts = (latestUserMsg?.attachments || []).filter(
        (a) => a.kind === 'image'
      );
      const latestUserHasImages = latestUserImageAtts.length > 0;
      const turnExecutionMode: 'agent' | 'plan' | 'research' | 'chat' = effectiveDeepResearchMode
        ? 'research'
        : effectivePlanMode
        ? 'plan'
        : effectiveAgentMode
        ? 'agent'
        : 'chat';

      let turnModel = overrideModel || activeModel;
      let turnRoutingMeta: ChatMessage['routingMeta'] | undefined;
      let routingThinkingProbabilities:
        | Record<'off' | 'low' | 'medium' | 'high', number>
        | undefined;

      if (!overrideModel && settings.modelRouting?.enabled) {
        const routingOutcome = await decideLocalModelRoute({
          promptText: latestUserMsg?.content || '',
          hasImages: latestUserHasImages,
          imagePreviews: latestUserImageAtts
            .filter((a) => Boolean(a.base64 || a.dataUrl))
            .slice(0, 2)
            .map((a) => ({
              base64: a.base64 || a.dataUrl || '',
              mimeType: a.mimeType || 'image/png',
            })),
          executionMode: turnExecutionMode,
          activeModel,
          settings,
          availableModels: chatModels,
          includeThinkingDepth: settings.autoThink !== false,
        });
        routingThinkingProbabilities = routingOutcome.thinkingDepthProbabilities;

        if (routingOutcome.status === 'needs_disambiguation') {
          const picked = await new Promise<RoutingContender | 'default' | 'cancel'>((resolve) => {
            routingResolverRef.current = resolve;
            setPendingRoutingChoice({ outcome: routingOutcome, activeModel });
          });

          if (picked === 'cancel') {
            updateActiveSession((sess) => ({
              ...sess,
              messages: sess.messages.filter((m) => m.id !== assistantMsgId),
            }));
            return '';
          }

          if (picked === 'default') {
            turnModel = activeModel;
            turnRoutingMeta = {
              task: 'chat',
              targetModel: activeModel,
              activeModel,
              decisionModel: routingOutcome.decisionModel,
              confidence: routingOutcome.confidence,
              margin: routingOutcome.margin,
              wasAmbiguous: true,
              resolution: 'fallback_active',
              reason: routingOutcome.reason,
            };
          } else {
            turnModel = picked.model;
            turnRoutingMeta = {
              task: picked.task,
              targetModel: picked.model,
              activeModel,
              decisionModel: routingOutcome.decisionModel,
              confidence: picked.probability,
              margin: routingOutcome.margin,
              wasAmbiguous: true,
              resolution: 'user_selected',
              reason: routingOutcome.reason,
            };
          }
        } else if (routingOutcome.routed || routingOutcome.isAmbiguous) {
          turnModel = routingOutcome.selectedModel;
          turnRoutingMeta = {
            task: routingOutcome.selectedTask,
            targetModel: routingOutcome.selectedModel,
            activeModel,
            decisionModel: routingOutcome.decisionModel,
            confidence: routingOutcome.confidence,
            margin: routingOutcome.margin,
            wasAmbiguous: routingOutcome.isAmbiguous,
            resolution: routingOutcome.isAmbiguous
              ? settings.modelRouting.ambiguityPolicy === 'prefer_stronger'
                ? 'prefer_stronger'
                : 'fallback_active'
              : 'confident',
            reason: routingOutcome.reason,
          };
        }
      }

      if (turnModel !== activeModel || turnRoutingMeta) {
        updateActiveSession((sess) => ({
          ...sess,
          messages: sess.messages.map((m) =>
            m.id === assistantMsgId
              ? { ...m, model: turnModel, ...(turnRoutingMeta ? { routingMeta: turnRoutingMeta } : {}) }
              : m
          ),
        }));
      }
      if (storageHydratedRef.current) {
        void persistKv(PERSISTENCE_KEYS.activeModel, activeModel);
      }
      setIsStreaming(true);
      setActiveTurnDeepResearch(effectiveDeepResearchMode);
      synthesizeNowRequestedRef.current = false;
      setSynthesizeNowRequested(false);
      userStoppedRef.current = false;
      const controller = new AbortController();
      abortRef.current = controller;

      requestAnimationFrame(() => {
        scrollChatToBottom(false);
      });

      const turnDiskRoot = activeSessionRef.current.diskRoot || null;
      const turnWorkspace = { ...workspaceSnapshot };
      if (turnDiskRoot) applyDiskChanges(turnWorkspace, await syncLinkedFolder());
      const turnWorkspaceBefore = cloneWorkspaceSnapshot(turnWorkspace);
      turnWrittenPathsRef.current = new Set();
      for (const key of appliedFileTagsRef.current.keys()) {
        if (key.startsWith(`${assistantMsgId}:`)) appliedFileTagsRef.current.delete(key);
      }

      let effectiveCompactedSummary = activeSessionRef.current.compactedSummary;
      let effectiveCompactedCount = activeSessionRef.current.compactedMessageCount || 0;

      if (settings.autoCompact) {
        const autoPlan = planContextCompaction({
          messages: historyForModel,
          compactedMessageCount: effectiveCompactedCount,
          compactedSummary: effectiveCompactedSummary,
          numCtx: settings.numCtx,
          thresholdRatio: settings.compactThresholdRatio,
          keepRecentCount: 4,
          overheadTokens: activeContextOverheadRef.current,
        });
        if (autoPlan.needsCompaction && autoPlan.messagesToCompact.length > 0) {
          setCompacting(true);
          try {
            effectiveCompactedSummary = await summarizeCompactionWithOllama({
              model: turnModel,
              previousSummary: effectiveCompactedSummary,
              messagesToCompact: autoPlan.messagesToCompact,
              settings,
              signal: controller.signal,
            });
            effectiveCompactedCount += autoPlan.messagesToCompact.length;
            lastCachePrefixRef.current = null;
            updateActiveSession((sess) => ({
              ...sess,
              compactedSummary: effectiveCompactedSummary,
              compactedMessageCount: effectiveCompactedCount,
              compactedAt: Date.now(),
            }));
          } catch {
            // Proceed even if compaction summary failed
          } finally {
            setCompacting(false);
          }
        }
      }

      const isIncognitoTurn = Boolean(activeSessionRef.current.incognito);
      const effectiveMemoryEnabled = settings.memoryEnabled && !isIncognitoTurn;
      const turnProject = projectsRef.current.find(
        (p) => p.id === activeSessionRef.current.projectId
      );
      const effectiveWorkspaceFiles = mergeProjectAndSessionFiles(
        turnProject,
        turnWorkspace
      );
      const projectContextBlock = buildProjectContextBlock(turnProject);
      const regenerateDirective = buildRegenerateModifierInstruction(regenerateModifier);
      const combinedProfileInstructions = [
        activeProfile.instructions?.trim(),
        projectContextBlock,
      ]
        .filter(Boolean)
        .join('\n\n');

      const latestUserText = latestUserMsg?.content || '';
      const memoryQuery = buildMemoryQueryText(historyForModel) || latestUserText;
      const willRankMemories =
        effectiveMemoryEnabled &&
        Boolean(memoryQuery.trim()) &&
        memoriesExceedPromptBudget(memoriesRef.current, activeSessionRef.current.id);
      const willAutoRag =
        settings.ragEnabled &&
        Boolean(activeEmbeddingModel) &&
        Object.keys(effectiveWorkspaceFiles).length > 0 &&
        Boolean(memoryQuery.trim());

      const turnSessionId = activeSessionRef.current.id;
      const turnCapsPromise = settings.demoMode
        ? Promise.resolve({
            thinking: thinkingCapabilityRef.current.mode !== 'none',
            vision: visionSupported,
            thinkingCapability: thinkingCapabilityRef.current,
          })
        : resolveModelCapabilities({
            model: turnModel,
            endpoint: settings.endpoint,
            transport: settings.transport,
            provider: settings.provider,
          });
      const resolveTurnCapability = (
        caps: Awaited<typeof turnCapsPromise>
      ): ModelThinkingCapability => {
        const cachedOpenAiCap =
          settings.provider === 'openai'
            ? getCachedOpenAiThinkingCapability(settings.openaiEndpoint, turnModel)
            : undefined;
        const listedModelCap = liveModels.find((m) => m.name === turnModel)?.thinkingCapability;
        return settings.provider === 'openai'
          ? mergeThinkingCapabilityMonotonic(
              mergeThinkingCapabilityMonotonic(
                resolveModelThinkingCapability({ model: turnModel }),
                listedModelCap ?? NO_THINKING_CAPABILITY
              ),
              cachedOpenAiCap ?? NO_THINKING_CAPABILITY
            )
          : settings.provider === 'cloud'
          ? resolveModelThinkingCapability({ model: turnModel })
          : caps.thinkingCapability ??
            mergeThinkingCapabilityMonotonic(
              listedModelCap,
              resolveModelThinkingCapability({
                model: turnModel,
                showSupportsThinking: caps.thinking,
              })
            );
      };
      const startAutoThink = (capability: ModelThinkingCapability) => {
        const priorTurnSlice = historyForModel.slice(0, -1);
        const previousAssistantMsg = [...priorTurnSlice]
          .reverse()
          .find((m) => m.role === 'assistant');
        const previousUserMsg = [...priorTurnSlice]
          .reverse()
          .find((m) => m.role === 'user');
        const latestAttachments = latestUserMsg?.attachments || [];
        const hasCodeOrDocAttachments = latestAttachments.some(
          (att) =>
            att.kind === 'text' ||
            att.documentType === 'pdf' ||
            att.documentType === 'docx'
        );
        const isVoiceTurn = Boolean(
          extraTurnDirective && /Live Voice Chat turn/i.test(extraTurnDirective)
        );
        const matchingCachePrefix =
          lastCachePrefixRef.current &&
          lastCachePrefixRef.current.sessionId === turnSessionId &&
          lastCachePrefixRef.current.model === turnModel
            ? lastCachePrefixRef.current.prefix
            : undefined;
        return resolveAutoThinkingAsync({
          promptText: latestUserText,
          capability,
          model: turnModel,
          settings,
          planMode: effectivePlanMode,
          deepResearchMode: effectiveDeepResearchMode,
          voiceMode: isVoiceTurn,
          attachmentsCount: latestAttachments.length,
          hasCodeOrDocAttachments,
          quotesCount: latestUserMsg?.quotes?.length || 0,
          previousAssistantText: previousAssistantMsg?.content,
          previousUserText: previousUserMsg?.content,
          regenerateModifier,
          cachePrefix: matchingCachePrefix,
          precomputedThinkingProbabilities: routingThinkingProbabilities,
          signal: controller.signal,
        });
      };

      const decisionSpecForOverlap = parseDecisionModelSpec(settings.modelRouting?.decisionModel);
      const hasLocalGpuContention =
        Boolean(activeEmbeddingModel) &&
        (willRankMemories || willAutoRag) &&
        (settings.provider || 'ollama') === 'ollama' &&
        decisionSpecForOverlap.kind !== 'gemini';
      let earlyAutoThinkSettled = false;
      const earlyAutoThinkPromise =
        !hasLocalGpuContention && settings.autoThink !== false
          ? turnCapsPromise
              .then((caps) => {
                const cap = resolveTurnCapability(caps);
                if (cap.mode === 'none') return null;
                return startAutoThink(cap);
              })
              .catch(() => null)
              .finally(() => {
                earlyAutoThinkSettled = true;
              })
          : null;

      let sharedQueryVector: number[] | undefined;
      if (activeEmbeddingModel && (willRankMemories || willAutoRag)) {
        const prepared = await prepareTurnEmbeddings({
          query: memoryQuery,
          memories: effectiveMemoryEnabled ? memoriesRef.current : [],
          sessionId: activeSessionRef.current.id,
          embeddingModel: activeEmbeddingModel,
          embed: (texts, signal) => embedTexts(texts, signal),
          includeMemories: willRankMemories,
          signal: controller.signal,
        });
        sharedQueryVector = prepared?.queryVector;
      }

      const memoryRankingPromise = willRankMemories
        ? resolveMemoryRanking({
            memories: memoriesRef.current,
            sessionId: activeSessionRef.current.id,
            query: memoryQuery,
            embeddingModel: activeEmbeddingModel || undefined,
            embed: (texts, signal) => embedTexts(texts, signal),
            queryVector: sharedQueryVector,
            signal: controller.signal,
          })
        : Promise.resolve(undefined);

      let ragHits: RagChunkHit[] = [];
      let ragContextBlock = '';

      if (willAutoRag) {
        try {
          const hits = await runSemanticQuery(
            memoryQuery,
            effectiveWorkspaceFiles,
            activeSessionRef.current.id,
            settings.ragTopK,
            controller.signal,
            sharedQueryVector
          );
          if (hits.length > 0) {
            ragContextBlock = formatRagContextBlock(hits);
            ragHits = hits.map(({ path, startLine, endLine, score, snippet }) => ({
              path,
              startLine,
              endLine,
              score,
              snippet,
            }));
            updateActiveSession((sess) => ({
              ...sess,
              messages: sess.messages.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, ragHits, ragModel: activeEmbeddingModel }
                  : m
              ),
            }));
          }
        } catch {
          // Gracefully fall back without RAG if embedding model fails or aborts
        }
      }

      const memoryRanking = await memoryRankingPromise;
      const invokedSkills = extractInvokedSkills(memoryQuery, skillsRef.current);
      const turnWorkspaceToolsEnabled = resolveSessionWorkspaceToolsEnabled({
        autoLeanEverydayMode: settings.autoLeanEverydayMode,
        diskRoot: activeSessionRef.current.diskRoot,
        sessionFiles: effectiveWorkspaceFiles,
        projectFiles: turnProject?.files,
        workspaceToolsForced: activeSessionRef.current.workspaceToolsForced,
        workspaceToolsOverride:
          workspaceToolsOverrideArg ?? activeSessionRef.current.workspaceToolsOverride,
        systemPreset: settings.systemPreset,
        planMode: effectivePlanMode,
      });

      const promptOptions = {
        activeEmbeddingModel: activeEmbeddingModel || undefined,
        memories: effectiveMemoryEnabled ? memoriesRef.current : [],
        sessionId: activeSessionRef.current.id,
        compactedSummary: effectiveCompactedSummary,
        memoryEnabled: effectiveMemoryEnabled,
        webToolsEnabled: effectiveWebToolsEnabled,
        compactionToolEnabled: true,
        routinesToolEnabled: true,
        findFilesToolEnabled: true,
        rankedMemories: memoryRanking?.ranked,
        relevantMemoryIds: memoryRanking?.relevantIds,
        artifactVersions: activeSessionRef.current.artifactVersions,
        profileName: turnProject
          ? `${activeProfile.name} · ${turnProject.name}`
          : activeProfile.name,
        profileInstructions: combinedProfileInstructions,
        skills: skillsRef.current,
        invokedSkillIds: invokedSkills.map((s) => s.id),
        turnDirective:
          [regenerateDirective, extraTurnDirective].filter(Boolean).join('\n\n') || undefined,
        planMode: effectivePlanMode,
        deepResearchMode: effectiveDeepResearchMode,
        workspaceToolsEnabled: turnWorkspaceToolsEnabled,
        workspaceReadOnly: effectivePlanMode,
        runCommandEnabled: !effectivePlanMode && turnWorkspaceToolsEnabled,
        pythonToolEnabled: settings.pythonToolEnabled !== false,
        pythonPackages: pythonPackagesRef.current,
        autoVerifyEnabled:
          settings.autoVerifyEnabled && !effectivePlanMode && turnWorkspaceToolsEnabled,
        repoRules: activeRepoRulesRef.current,
      };

      let finalAssistantText = '';
      let finalAgentSteps: AgentToolStep[] | undefined;
      let postTurnCachePrefix: OllamaCachePrefix | undefined;
      let turnSucceeded = false;
      // A revert must return to the version the agent built on, not to one from before the user's
      // own mid-turn edits.
      const rebaseTurnSnapshot = (changes: DiskChanges) => {
        applyDiskChanges(turnWorkspaceBefore, withoutPaths(changes, turnWrittenPathsRef.current));
      };
      const diskAccess: WorkspaceDiskAccess | undefined = turnDiskRoot
        ? {
            read: async (path) => {
              await diskMirror.settledFile(turnDiskRoot, path);
              if (diskMirror.hasFailure(turnDiskRoot, path)) return { status: 'not_on_disk' };
              const res = await readDiskText(turnDiskRoot, path);
              if (res.status !== 'missing') return res;
              const wasOnDisk =
                Boolean(diskStampsRef.current.get(turnSessionId)?.stamps[path]) ||
                activeSessionRef.current.files[path]?.createdBy === 'disk';
              return wasOnDisk ? res : { status: 'not_on_disk' };
            },
            sync: async () => {
              const changes = await syncLinkedFolder();
              rebaseTurnSnapshot(changes);
              return changes;
            },
            onExternalChange: (path, content) => {
              const changes: DiskChanges =
                content === null
                  ? { changed: {}, removed: [path] }
                  : { changed: { [path]: content }, removed: [] };
              rebaseTurnSnapshot(changes);
              applyExternalDiskChanges(changes);
            },
            omittedCount: () => activeSessionRef.current.diskOmittedCount || 0,
          }
        : undefined;

      activeAssistantMsgIdRef.current = assistantMsgId;
      try {
        const turnCaps = await turnCapsPromise;
        const turnCapability = resolveTurnCapability(turnCaps);

        let liveTurnSettings: InferenceSettings = {
          ...settings,
          agentMode: effectiveAgentMode,
          webToolsEnabled: effectiveWebToolsEnabled,
          ...(effectiveDeepResearchMode && turnCapability.mode !== 'none'
            ? {
                thinkEnabled: true,
                ...(settings.thinkingLevel === 'off' ? { thinkingLevel: 'medium' as const } : {}),
              }
            : {}),
        };

        if (settings.autoThink !== false && turnCapability.mode !== 'none') {
          const pendingAutoThink = earlyAutoThinkPromise ?? startAutoThink(turnCapability);
          if (!earlyAutoThinkSettled) {
            setChoosingThinkingMsgId(assistantMsgId);
          }
          try {
            const autoResult = await pendingAutoThink;
            if (autoResult?.applied) {
              liveTurnSettings = {
                ...liveTurnSettings,
                thinkEnabled: autoResult.thinkEnabled,
                thinkingLevel: autoResult.level,
              };
              if (autoResult.decision) {
                const stampedDecision = autoResult.decision;
                updateActiveSession((sess) => ({
                  ...sess,
                  messages: sess.messages.map((m) =>
                    m.id === assistantMsgId
                      ? { ...m, thinkingDecision: stampedDecision }
                      : m
                  ),
                }));
              }
            }
          } finally {
            setChoosingThinkingMsgId((curr) => (curr === assistantMsgId ? null : curr));
          }
        }

        if (settings.demoMode) {
          const result = await streamDemoResponse({
            messages: historyForModel,
            workspaceFiles: effectiveWorkspaceFiles,
            artifactVersions: activeSessionRef.current.artifactVersions,
            agentMode: effectiveAgentMode,
            ragHits,
            ragModel: activeEmbeddingModel,
            routineActions,
            skills: skillsRef.current,
            skillActions,
            autoVerifyEnabled: settings.autoVerifyEnabled && !effectivePlanMode,
            autoVerifyCommand: settings.autoVerifyCommand,
            deepResearchMode: effectiveDeepResearchMode,
            shouldSynthesizeNow: () => synthesizeNowRequestedRef.current,
            signal: controller.signal,
            requestUserClarification: (req: AskUserRequest) =>
              new Promise<AskUserAnswerMap | null>((resolve) => {
                pendingClarificationsRef.current[req.stepId] = resolve;
              }),
            onAttachFile: (att) => {
              updateActiveSession((sess) => ({
                ...sess,
                messages: sess.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, attachments: mergeMessageAttachments(m.attachments, att) }
                    : m
                ),
              }));
            },
            onChunk: (accumulated, stats, steps, demoRounds, thinkingMeta) => {
              updateActiveSession((sess) => ({
                ...sess,
                messages: sess.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        content: accumulated,
                        stats,
                        agentSteps: steps,
                        ...(demoRounds ? { agentRounds: demoRounds } : {}),
                        ...(thinkingMeta
                          ? {
                              thinking: thinkingMeta.thinking,
                              isThinking: thinkingMeta.isThinking,
                            }
                          : {}),
                      }
                    : m
                ),
              }));
              syncParsedOutputToSession(assistantMsgId, accumulated, false, effectivePlanMode);
              onStreamText?.(accumulated);
            },
          });

          const finalDemoText = applyDemoRegenerateModifier(result.text, regenerateModifier);
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: finalDemoText,
                    stats: result.stats,
                    agentSteps: result.steps,
                    ...(result.rounds ? { agentRounds: result.rounds } : {}),
                    ...(result.attachments && result.attachments.length > 0
                      ? { attachments: result.attachments }
                      : {}),
                    isThinking: false,
                  }
                : m
            ),
          }));
          syncParsedOutputToSession(assistantMsgId, finalDemoText, true, effectivePlanMode);
          finalAssistantText = finalDemoText;
          finalAgentSteps = result.steps;
          turnSucceeded = !controller.signal.aborted && !userStoppedRef.current;
        } else if (effectiveAgentMode) {
          const runSessionId = activeSessionRef.current.id;
          const result = await runLiveOllamaAgentLoop({
            model: turnModel,
            messages: historyForModel,
            settings: liveTurnSettings,
            workspaceFiles: effectiveWorkspaceFiles,
            artifactVersions: activeSessionRef.current.artifactVersions,
            diskRoot,
            disk: diskAccess,
            workspaceToolsEnabled: turnWorkspaceToolsEnabled,
            workspaceReadOnly: effectivePlanMode,
            disableRunCommand: effectivePlanMode || !turnWorkspaceToolsEnabled,
            enableFindFiles: turnWorkspaceToolsEnabled,
            planMode: effectivePlanMode,
            deepResearchMode: effectiveDeepResearchMode,
            allowSubAgents: turnWorkspaceToolsEnabled,
            ragContextBlock,
            promptOptions,
            compactedMessageCount: effectiveCompactedCount,
            skills: skillsRef.current,
            skillActions,
            visionSupported:
              settings.provider === 'openai'
                ? Boolean(
                    getCachedOpenAiVisionCapability(settings.openaiEndpoint, turnModel) ||
                      liveModels.find((m) => m.name === turnModel)?.isVision ||
                      turnCaps.vision
                  )
                : turnCaps.vision,
            getApprovalRules: () => [
              ...sessionApprovalRulesRef.current,
              ...(settingsRef.current.approvalRules || []),
            ],
            consumeSteeringNotes: () => {
              const { queues: nextQueues, items } = consumeSteeringPrompts(
                promptQueuesRef.current,
                runSessionId
              );
              if (items.length === 0) return [];
              promptQueuesRef.current = nextQueues;
              setPromptQueues(nextQueues);
              return items.map(formatSteeringPromptText).filter(Boolean);
            },
            shouldSynthesizeNow: () => synthesizeNowRequestedRef.current,
            signal: controller.signal,
            onUpdate: (accumulated: string, steps: AgentToolStep[], stats?: GenerationStats, thinkingMeta?, rounds?: AgentRound[]) => {
              if (
                settings.provider === 'openai' &&
                thinkingMeta?.thinking &&
                thinkingMeta.thinking.trim().length > 0
              ) {
                recordLearnedOpenAiThinking(turnModel);
              }
              updateActiveSession((sess) => ({
                ...sess,
                messages: sess.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        content: accumulated,
                        stats,
                        agentSteps: steps,
                        agentRounds: rounds,
                        thinking: thinkingMeta?.thinking,
                        isThinking: thinkingMeta?.isThinking,
                      }
                    : m
                ),
              }));
              syncParsedOutputToSession(assistantMsgId, accumulated, false, effectivePlanMode);
              syncStreamingToolArtifactsToSession(assistantMsgId, steps, effectivePlanMode);
              onStreamText?.(accumulated);
            },
            onUpsertFile: (path, content) => {
              turnWrittenPathsRef.current.add(path);
              return handleUpsertFile(path, content, 'model');
            },
            onWriteArtifact: handleWriteArtifactTool,
            onPatchArtifact: handlePatchArtifactTool,
            execCommand: async (command, wsFiles, diskRoot, opts) => {
              await diskMirror.settled();
              return execWorkspaceCommand(command, wsFiles, diskRoot, {
                timeoutSec: opts?.timeoutSec,
                onChunk: opts?.onChunk,
                signal: opts?.signal ?? controller.signal,
                sandboxMode: settings.sandboxMode || 'off',
                sandboxAllowNetwork: Boolean(settings.sandboxAllowNetwork),
              });
            },
            execPython: (code, opts) =>
              runPythonCode(code, {
                timeoutSec: opts?.timeoutSec,
                files: opts?.files,
                signal: opts?.signal ?? controller.signal,
              }),
            requestPatchApproval: (_targetLabel, stepId) =>
              new Promise<boolean>((resolve) => {
                pendingCommandApprovalsRef.current[stepId] = resolve;
              }),
            requestCommandApproval: (_command, stepId) =>
              new Promise<boolean>((resolve) => {
                pendingCommandApprovalsRef.current[stepId] = resolve;
              }),
            requestDeleteApproval: (_path, stepId) =>
              new Promise<boolean>((resolve) => {
                pendingCommandApprovalsRef.current[stepId] = resolve;
              }),
            requestUserClarification: (req: AskUserRequest) =>
              new Promise<AskUserAnswerMap | null>((resolve) => {
                pendingClarificationsRef.current[req.stepId] = resolve;
              }),
            mcpServers: settings.mcpServers || [],
            mcpTools: mcpToolsRef.current,
            onDeleteFile: (path) => {
              turnWrittenPathsRef.current.add(path);
              return handleDeleteFile(path);
            },
            onAttachFile: (att) => {
              updateActiveSession((sess) => ({
                ...sess,
                messages: sess.messages.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, attachments: mergeMessageAttachments(m.attachments, att) }
                    : m
                ),
              }));
            },
            semanticSearch: activeEmbeddingModel
              ? (q, k) =>
                  runSemanticQuery(
                    q,
                    activeSessionRef.current.files,
                    activeSessionRef.current.id,
                    k,
                    controller.signal
                  )
              : undefined,
            memoryActions: effectiveMemoryEnabled ? memoryActions : undefined,
            webActions: effectiveWebToolsEnabled
              ? {
                  search: (q, maxResults, options) =>
                    searchWeb(q, maxResults, controller.signal, options),
                  fetchUrl: (u, maxChars) => fetchUrlAsMarkdown(u, maxChars, controller.signal),
                  searchImages: (q, maxResults) =>
                    searchWebImages(q, maxResults, controller.signal),
                  readImage: (u) => fetchProxiedWebImageForModel(u, controller.signal),
                }
              : undefined,
            generateImage: settings.imageGen?.enabled
              ? (opts) =>
                  generateImageViaFoundry(
                    {
                      prompt: opts.prompt,
                      negativePrompt: opts.negativePrompt,
                      aspectRatio: opts.aspectRatio,
                      steps: opts.steps,
                      seed: opts.seed,
                      referenceImage: opts.referenceImage,
                      strength: opts.strength,
                      settings: normalizeImageGenSettings(settings.imageGen),
                    },
                    opts.signal ?? controller.signal
                  )
              : undefined,
            compactContext: async (opts) => {
              const keepRecent = opts?.keepRecent ?? 4;
              const plan = planContextCompaction({
                messages: historyForModel,
                compactedMessageCount: effectiveCompactedCount,
                compactedSummary: effectiveCompactedSummary,
                numCtx: settings.numCtx,
                thresholdRatio: settings.compactThresholdRatio,
                keepRecentCount: keepRecent,
                overheadTokens: activeContextOverheadRef.current,
              });
              if (plan.messagesToCompact.length === 0) {
                return {
                  compacted: false,
                  compactedMessageCount: effectiveCompactedCount,
                  compactedSummary: effectiveCompactedSummary || '',
                  messagesCompacted: 0,
                  estimatedTokensAfter: plan.estimatedTokens,
                  message: `Nothing to compact yet (${plan.recentMessages.length} active messages in context).`,
                };
              }
              setCompacting(true);
              try {
                const nextSummary = await summarizeCompactionWithOllama({
                  model: turnModel,
                  previousSummary: effectiveCompactedSummary,
                  messagesToCompact: plan.messagesToCompact,
                  settings,
                  focus: opts?.focus,
                  signal: controller.signal,
                });
                effectiveCompactedSummary = nextSummary;
                effectiveCompactedCount += plan.messagesToCompact.length;
                lastCachePrefixRef.current = null;
                updateActiveSession((sess) => ({
                  ...sess,
                  compactedSummary: effectiveCompactedSummary,
                  compactedMessageCount: effectiveCompactedCount,
                  compactedAt: Date.now(),
                }));
                const afterPlan = planContextCompaction({
                  messages: historyForModel,
                  compactedMessageCount: effectiveCompactedCount,
                  compactedSummary: effectiveCompactedSummary,
                  numCtx: settings.numCtx,
                  thresholdRatio: settings.compactThresholdRatio,
                  keepRecentCount: keepRecent,
                  overheadTokens: activeContextOverheadRef.current,
                });
                return {
                  compacted: true,
                  compactedMessageCount: effectiveCompactedCount,
                  compactedSummary: effectiveCompactedSummary,
                  messagesCompacted: plan.messagesToCompact.length,
                  estimatedTokensAfter: afterPlan.estimatedTokens,
                  message: `Compacted ${plan.messagesToCompact.length} older messages into <compacted_history_summary> (kept ${plan.recentMessages.length} recent messages; ~${afterPlan.estimatedTokens} tokens remaining).`,
                };
              } finally {
                setCompacting(false);
              }
            },
            routineActions,
          });

          if (
            settings.provider === 'openai' &&
            result.thinking &&
            result.thinking.trim().length > 0
          ) {
            recordLearnedOpenAiThinking(turnModel);
          }
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: result.text,
                    stats: result.stats,
                    agentSteps: result.steps,
                    agentRounds: result.rounds,
                    thinking: result.thinking,
                    isThinking: false,
                    ...(result.attachments && result.attachments.length > 0
                      ? { attachments: result.attachments }
                      : {}),
                    interruption: result.interruption,
                  }
                : m
            ),
          }));
          syncParsedOutputToSession(assistantMsgId, result.text, true, effectivePlanMode);
          finalizeStreamingToolArtifactsForMessage(assistantMsgId);
          finalAssistantText = result.text;
          finalAgentSteps = result.steps;
          postTurnCachePrefix = result.postTurnCachePrefix;
          if (postTurnCachePrefix) {
            lastCachePrefixRef.current = {
              sessionId: turnSessionId,
              model: turnModel,
              prefix: postTurnCachePrefix,
            };
          }
          turnSucceeded = !controller.signal.aborted && !userStoppedRef.current;
        } else {
          const result = await streamOllamaChat({
            model: turnModel,
            messages: historyForModel,
            settings: liveTurnSettings,
            workspaceFiles: effectiveWorkspaceFiles,
            ragContextBlock,
            promptOptions,
            compactedMessageCount: effectiveCompactedCount,
            signal: controller.signal,
            onChunk: (accumulated, stats, thinkingMeta) => {
              if (
                settings.provider === 'openai' &&
                thinkingMeta?.thinking &&
                thinkingMeta.thinking.trim().length > 0
              ) {
                recordLearnedOpenAiThinking(turnModel);
              }
              updateActiveSession((sess) => ({
                ...sess,
                messages: sess.messages.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        content: accumulated,
                        stats,
                        thinking: thinkingMeta?.thinking,
                        isThinking: thinkingMeta?.isThinking,
                      }
                    : m
                ),
              }));
              syncParsedOutputToSession(assistantMsgId, accumulated, false, effectivePlanMode);
              onStreamText?.(accumulated);
            },
          });

          if (
            settings.provider === 'openai' &&
            result.thinking &&
            result.thinking.trim().length > 0
          ) {
            recordLearnedOpenAiThinking(turnModel);
          }
          updateActiveSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: result.text,
                    stats: result.stats,
                    thinking: result.thinking,
                    isThinking: false,
                    interruption: result.interruption,
                  }
                : m
            ),
          }));
          syncParsedOutputToSession(assistantMsgId, result.text, true, effectivePlanMode);
          finalAssistantText = result.text;
          postTurnCachePrefix = result.postTurnCachePrefix;
          if (postTurnCachePrefix) {
            lastCachePrefixRef.current = {
              sessionId: turnSessionId,
              model: turnModel,
              prefix: postTurnCachePrefix,
            };
          }
          turnSucceeded = !controller.signal.aborted && !userStoppedRef.current;
        }

        // In llama.cpp router mode, /props?model=<id> may omit chat_template metadata until the model loads;
        // re-probe once after a turn finishes if thinking capability is still unresolved ('none').
        if (
          settings.provider === 'openai' &&
          turnModel === activeModelRef.current &&
          thinkingCapabilityRef.current.mode === 'none'
        ) {
          setLlamaPropsProbeNonce((n) => n + 1);
        }

        // Extract deduplicated public web sources & generate suggested follow-ups
        if (turnSucceeded) {
          const extractedSources = extractSourcesFromTurn(finalAssistantText, finalAgentSteps);
          if (extractedSources.length > 0) {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === turnSessionId
                  ? {
                      ...s,
                      messages: s.messages.map((m) =>
                        m.id === assistantMsgId ? { ...m, sources: extractedSources } : m
                      ),
                    }
                  : s
              )
            );
          }

          if (finalAssistantText.trim().length > 0) {
            const parsedFinal = parseAssistantResponse(finalAssistantText, { isFinal: true });
            const latestArtifactType =
              parsedFinal.artifacts[parsedFinal.artifacts.length - 1]?.type;
            const hasFilesNow = Object.keys(activeSessionRef.current.files || {}).length > 0;
            void generateFollowUpsWithOllama({
              model: turnModel,
              userPrompt: latestUserText,
              assistantReply: finalAssistantText,
              settings,
              artifactType: latestArtifactType,
              hasFiles: hasFilesNow,
              cachePrefix: postTurnCachePrefix,
            }).then((followUps) => {
              if (!followUps || followUps.length === 0) return;
              setSessions((prev) =>
                prev.map((s) =>
                  s.id === turnSessionId
                    ? {
                        ...s,
                        messages: s.messages.map((m) =>
                          m.id === assistantMsgId ? { ...m, followUps } : m
                        ),
                      }
                    : s
                )
              );
            });
          }
        }

        // Automatically name the session after its first completed conversation turn
        const isFirstConversationTurn =
          historyForModel.filter((m) => m.role === 'user').length === 1;
        const targetSess = sessionsRef.current.find((s) => s.id === turnSessionId);
        if (
          turnSucceeded &&
          isFirstConversationTurn &&
          targetSess &&
          !targetSess.incognito &&
          !targetSess.autoTitled &&
          !targetSess.manuallyRenamed &&
          !targetSess.parentSessionId &&
          (finalAssistantText.trim().length > 0 ||
            Object.keys(targetSess.files || {}).length > 0 ||
            Object.keys(targetSess.artifactVersions || {}).length > 0)
        ) {
          setSessions((prev) =>
            prev.map((s) => (s.id === turnSessionId ? { ...s, autoTitled: true } : s))
          );
          void generateChatTitleWithOllama({
            model: turnModel,
            userPrompt: latestUserText,
            assistantReply: finalAssistantText,
            settings,
            cachePrefix: postTurnCachePrefix,
          }).then((generatedTitle) => {
            if (!generatedTitle) return;
            setSessions((prev) =>
              prev.map((s) =>
                s.id === turnSessionId && !s.manuallyRenamed
                  ? { ...s, title: generatedTitle, autoTitled: true }
                  : s
              )
            );
          });
        }
      } catch (err) {
        const currentMsg = activeSessionRef.current.messages.find((m) => m.id === assistantMsgId);
        const hadPartialOutput = Boolean(
          currentMsg &&
            (currentMsg.content.trim().length > 0 ||
              (currentMsg.thinking && currentMsg.thinking.trim().length > 0) ||
              (currentMsg.agentSteps && currentMsg.agentSteps.length > 0))
        );
        const interruption = classifyStreamError(err, {
          userStopped: userStoppedRef.current,
          hadPartialOutput,
        });
        finalizeStreamingToolArtifactsForMessage(assistantMsgId);
        updateActiveSession((sess) => ({
          ...sess,
          messages: sess.messages.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  isThinking: false,
                  interruption,
                  agentSteps: m.agentSteps?.map((s) =>
                    s.status === 'awaiting_approval'
                      ? {
                          ...s,
                          status: 'rejected',
                          output:
                            s.output ||
                            (userStoppedRef.current
                              ? 'Stopped by user.'
                              : 'Interrupted before confirmation.'),
                        }
                      : s.status === 'running'
                      ? {
                          ...s,
                          status: 'error',
                          output:
                            s.output ||
                            (userStoppedRef.current
                              ? 'Stopped by user.'
                              : 'Interrupted before completion.'),
                        }
                      : s
                  ),
                }
              : m
          ),
        }));
      } finally {
        updateActiveSession((sess) => {
          // Linking another folder mid-turn replaces every file, which is not the turn's own work.
          if ((sess.diskRoot || null) !== turnDiskRoot) return sess;
          const changed = keepChangedFiles(
            turnWorkspaceBefore,
            sess.files,
            turnWrittenPathsRef.current
          );
          if (Object.keys(changed.before).length + Object.keys(changed.after).length === 0) {
            return sess;
          }
          return {
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    workspaceBefore: changed.before,
                    workspaceAfter: cloneWorkspaceSnapshot(changed.after),
                    workspaceDiskRoot: turnDiskRoot,
                  }
                : m
            ),
          };
        });
        const wasUserStopped = userStoppedRef.current;
        if (turnSucceeded && !wasUserStopped && typeof document !== 'undefined' && document.hidden) {
          if (settings.notifyOnComplete !== false) {
            setTabCompletionBadge(true);
          }
          if (settings.notifySoundEnabled !== false) {
            playCompletionChime();
          }
        }
        if (
          turnSucceeded &&
          !wasUserStopped &&
          getSessionQueue(promptQueuesRef.current, turnSessionId).length > 0 &&
          !queuePausedSessionsRef.current[turnSessionId]
        ) {
          autoDrainSessionRef.current = turnSessionId;
        }
        activeAssistantMsgIdRef.current = null;
        setHistoryIndexRevision((r) => r + 1);
        setIsStreaming(false);
        setActiveTurnDeepResearch(false);
        synthesizeNowRequestedRef.current = false;
        setSynthesizeNowRequested(false);
        abortRef.current = null;
        userStoppedRef.current = false;
      }
      return finalAssistantText;
    },
    [
      activeEmbeddingModel,
      activeModel,
      activeProfile.instructions,
      activeProfile.name,
      applyExternalDiskChanges,
      diskMirror,
      handleDeleteFile,
      handlePatchArtifactTool,
      handleUpsertFile,
      memoryActions,
      routineActions,
      runSemanticQuery,
      settings,
      syncLinkedFolder,
      syncParsedOutputToSession,
      updateActiveSession,
    ]
  );

  const handleRevertTurnWorkspace = useCallback(
    (messageId: string) => {
      const targetMsg = activeSessionRef.current.messages.find((m) => m.id === messageId);
      if (!targetMsg?.workspaceBefore) return;
      const targetSessionId = activeSessionRef.current.id;
      const diskRoot = activeSessionRef.current.diskRoot;
      const turnRoot = targetMsg.workspaceDiskRoot;
      if (diskRoot && turnRoot !== undefined && turnRoot !== diskRoot) {
        setWorkspaceNotice(
          turnRoot
            ? `Nothing was reverted. This turn changed files in ${turnRoot}, which is no longer the linked folder.`
            : 'Nothing was reverted. This turn ran before the current folder was linked.'
        );
        return;
      }

      const plan = planTurnRevert(
        targetMsg.workspaceBefore,
        targetMsg.workspaceAfter,
        activeSessionRef.current.files
      );
      setWorkspaceNotice(
        plan.skipped.length > 0
          ? `${plan.skipped.join(', ')} changed after this turn, so ${
              plan.skipped.length === 1 ? 'it was' : 'they were'
            } left as is. Revert the later turns first.`
          : null
      );

      updateActiveSession((sess) => {
        const files = { ...sess.files, ...plan.restore };
        for (const path of plan.remove) delete files[path];
        return { ...sess, updatedAt: Date.now(), files };
      });
      setSelectedFilePath((prev) => (prev && plan.remove.includes(prev) ? null : prev));

      for (const path of plan.remove) {
        removeDeletedFileFromIndex(targetSessionId, normalizeFilePath(path) || path);
        if (diskRoot) void diskMirror.remove(diskRoot, path);
      }
      for (const [path, file] of Object.entries(plan.restore)) {
        scheduleIncrementalFileReindex(
          targetSessionId,
          normalizeFilePath(path) || path,
          file.content,
          true
        );
        if (diskRoot) void diskMirror.write(diskRoot, path, file.content);
      }
    },
    [diskMirror, removeDeletedFileFromIndex, scheduleIncrementalFileReindex, updateActiveSession]
  );

  const activeDiffModalMessage = useMemo(
    () =>
      diffModalMessageId
        ? activeSession.messages.find((m) => m.id === diffModalMessageId) || null
        : null,
    [activeSession.messages, diffModalMessageId]
  );

  const activeDiffModalEntries = useMemo(
    () =>
      activeDiffModalMessage?.workspaceBefore && activeDiffModalMessage?.workspaceAfter
        ? diffWorkspaceSnapshots(
            activeDiffModalMessage.workspaceBefore,
            activeDiffModalMessage.workspaceAfter
          )
        : [],
    [activeDiffModalMessage]
  );

  const handleQuoteSelection = useCallback(
    (incoming: { messageId: string; text: string; model?: string }) => {
      setQuotes((prev) => appendUniqueQuote(prev, incoming));
      setQuoteFocusNonce((n) => n + 1);
    },
    []
  );

  const handleSubmit = useCallback(
    async (
      overridePrompt?: string,
      queuedPayload?: {
        attachments?: UploadedAttachment[];
        quotes?: QuotedExcerpt[];
        planModeOverride?: boolean;
        deepResearchModeOverride?: boolean;
      }
    ) => {
      const isFromComposer = overridePrompt === undefined && !queuedPayload;
      const rawText = (overridePrompt ?? prompt).trim();
      const pendingAttachments = queuedPayload
        ? [...(queuedPayload.attachments || [])]
        : isFromComposer
        ? [...attachments]
        : [];
      const pendingQuotes = queuedPayload
        ? [...(queuedPayload.quotes || [])]
        : isFromComposer && quotes.length > 0
        ? [...quotes]
        : [];
      if ((!rawText && pendingAttachments.length === 0 && pendingQuotes.length === 0) || isStreaming) {
        return;
      }

      const leadingImageCommand = parseImageSlashCommand(rawText);
      if (leadingImageCommand) {
        const imgCfg = normalizeImageGenSettings(settings.imageGen);
        if (!leadingImageCommand.prompt) {
          setWorkspaceNotice(
            'Usage: /image <prompt> (optional: --ar 16:9, --edit, --ref last|<file>, --strength 0.65)'
          );
          return;
        }
        const currentSess = activeSessionRef.current;
        const targetSessionId = currentSess.id;
        const updateTargetSession = (updater: (sess: StudioSession) => StudioSession) => {
          setSessions((prev) =>
            prev.map((sess) => (sess.id === targetSessionId ? updater(sess) : sess))
          );
        };

        // Resolve optional reference image for image-to-image editing:
        // 1) attached raster image in composer, or 2) --edit / --ref targeting an earlier chat image
        const attachedRasterImage = pendingAttachments.find(
          (a) => a.kind === 'image' && a.mimeType !== 'image/svg+xml' && (a.base64 || a.dataUrl)
        );
        const explicitRefRequested = Boolean(
          leadingImageCommand.editLatest || leadingImageCommand.refTarget
        );
        let referenceImage: { base64: string; mimeType: string; name?: string } | undefined;
        if (attachedRasterImage) {
          const refBase64 =
            attachedRasterImage.base64 ||
            attachedRasterImage.dataUrl?.match(/^data:[^;]+;base64,(.+)$/i)?.[1] ||
            '';
          if (refBase64) {
            referenceImage = {
              base64: refBase64,
              mimeType: attachedRasterImage.mimeType || 'image/png',
              name: attachedRasterImage.name,
            };
          }
        } else if (explicitRefRequested) {
          const found = findLatestSessionImage(currentSess.messages, leadingImageCommand.refTarget);
          if (found) {
            referenceImage = found;
          }
        }

        const userMsg: ChatMessage = {
          id: `msg-u-${Date.now()}`,
          role: 'user',
          content: rawText,
          createdAt: Date.now(),
          ...(pendingAttachments.length > 0 ? { attachments: pendingAttachments } : {}),
        };
        const assistantMsgId = `msg-a-${Date.now() + 1}`;
        const assistantPlaceholder: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          model: imgCfg.model || `${imgCfg.backend} image`,
        };
        updateTargetSession((sess) => ({
          ...sess,
          title:
            sess.messages.length === 0
              ? `Image: ${leadingImageCommand.prompt.slice(0, 30)}`
              : sess.title,
          updatedAt: Date.now(),
          messages: [...sess.messages, userMsg, assistantPlaceholder],
        }));
        if (isFromComposer) {
          setPrompt('');
          clearDraftForSession(targetSessionId);
          setQuotes([]);
          setAttachments([]);
        }
        if (!imgCfg.enabled) {
          updateTargetSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    error:
                      'Image generation is currently disabled. Enable it and choose a local or cloud backend in Settings → Image Generation.',
                  }
                : m
            ),
          }));
          return;
        }
        if (explicitRefRequested && !referenceImage) {
          updateTargetSession((sess) => ({
            ...sess,
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    error: leadingImageCommand.refTarget
                      ? `Could not find an image matching "${leadingImageCommand.refTarget}" in this chat. Attach an image or generate one first.`
                      : 'No previous image found in this chat to edit. Attach an image or generate one first.',
                  }
                : m
            ),
          }));
          return;
        }

        const controller = new AbortController();
        abortRef.current = controller;
        setIsStreaming(true);
        try {
          const result = await generateImageViaFoundry(
            {
              prompt: leadingImageCommand.prompt,
              aspectRatio: leadingImageCommand.aspectRatio || imgCfg.aspectRatio,
              referenceImage,
              strength: leadingImageCommand.strength,
              settings: imgCfg,
            },
            controller.signal
          );
          if (result.ok && result.dataUrl && result.base64) {
            const filename = result.filename || 'generated-image.png';
            const mimeType = result.mimeType || 'image/png';
            const dims =
              result.width && result.height ? `${result.width}×${result.height}` : '';
            const dur =
              typeof result.durationMs === 'number'
                ? `${(result.durationMs / 1000).toFixed(1)}s`
                : '';
            const att: UploadedAttachment = {
              id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              name: filename,
              mimeType,
              size: Math.round((result.base64.length * 3) / 4),
              kind: 'image',
              base64: result.base64,
              dataUrl: result.dataUrl,
              source: 'model',
              caption: leadingImageCommand.prompt.slice(0, 140),
            };
            const summaryMeta = [result.model || result.backend, dims, dur]
              .filter(Boolean)
              .join(' · ');
            const verb = referenceImage ? 'Edited image' : 'Generated image';
            updateTargetSession((sess) => ({
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: `${verb} for **${leadingImageCommand.prompt}**${
                        summaryMeta ? ` (${summaryMeta})` : ''
                      }.`,
                      attachments: [att],
                    }
                  : m
              ),
            }));
          } else {
            updateTargetSession((sess) => ({
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      error: `Image generation error: ${result.error || 'Unknown image backend error.'}`,
                    }
                  : m
              ),
            }));
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Image generation failed.';
          updateTargetSession((sess) => ({
            ...sess,
            updatedAt: Date.now(),
            messages: sess.messages.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    error: `Image generation error: ${errMsg}`,
                  }
                : m
            ),
          }));
        } finally {
          setHistoryIndexRevision((r) => r + 1);
          setIsStreaming(false);
          abortRef.current = null;
        }
        return;
      }

      const leadingModeCommand = parseLeadingModeSlashCommand(rawText);
      const leadingTierCommand = !leadingModeCommand
        ? parseLeadingWorkspaceTierSlashCommand(rawText)
        : null;
      let text = rawText;
      let effectivePlanMode =
        queuedPayload?.planModeOverride !== undefined
          ? queuedPayload.planModeOverride
          : planModeRef.current;
      let effectiveDeepResearchMode =
        !effectivePlanMode &&
        (queuedPayload?.deepResearchModeOverride !== undefined
          ? queuedPayload.deepResearchModeOverride
          : deepResearchModeRef.current);
      let effectiveAgentModeOverride: boolean | undefined;
      let effectiveWorkspaceTierOverride: WorkspaceToolTier | undefined;

      if (leadingModeCommand) {
        handleSelectExecutionMode(leadingModeCommand.mode);
        text = leadingModeCommand.remainder;
        effectivePlanMode = leadingModeCommand.mode === 'plan';
        effectiveDeepResearchMode = leadingModeCommand.mode === 'research';
        effectiveAgentModeOverride = leadingModeCommand.mode !== 'chat';

        if (!text && pendingAttachments.length === 0 && pendingQuotes.length === 0) {
          if (isFromComposer) {
            setPrompt('');
            clearDraftForSession(activeSessionRef.current.id);
          }
          return;
        }
      } else if (leadingTierCommand) {
        handleSelectWorkspaceTier(leadingTierCommand.tier);
        text = leadingTierCommand.remainder;
        effectiveWorkspaceTierOverride = leadingTierCommand.tier;
        effectiveAgentModeOverride = true;
        effectiveDeepResearchMode = false;
        if (leadingTierCommand.tier === 'everyday') {
          effectivePlanMode = false;
        }

        if (!text && pendingAttachments.length === 0 && pendingQuotes.length === 0) {
          if (isFromComposer) {
            setPrompt('');
            clearDraftForSession(activeSessionRef.current.id);
          }
          return;
        }
      }

      const currentSess = activeSessionRef.current;
      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        content:
          text ||
          (pendingQuotes.length > 0
            ? 'Please explain or expand on the quoted excerpt above.'
            : 'Please review the attached files.'),
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        quotes: pendingQuotes.length > 0 ? pendingQuotes : undefined,
        createdAt: Date.now(),
      };

      const assistantMsgId = `msg-a-${Date.now() + 1}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        model: activeModel,
        ...(effectivePlanMode ? { planMode: true } : {}),
        ...(effectiveDeepResearchMode ? { deepResearchMode: true } : {}),
      };

      const nextTitle =
        currentSess.messages.length === 0
          ? text.slice(0, 36) ||
            pendingQuotes[0]?.text.slice(0, 36) ||
            pendingAttachments[0]?.name ||
            'New Session'
          : currentSess.title;

      const historyForModel = [...currentSess.messages, userMsg];

      updateActiveSession((sess) => ({
        ...sess,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: [...sess.messages, userMsg, assistantPlaceholder],
      }));

      if (isFromComposer) {
        setPrompt('');
        clearDraftForSession(currentSess.id);
        setQuotes([]);
        setAttachments([]);
      }

      await executeAssistantTurn(
        historyForModel,
        assistantMsgId,
        currentSess.files,
        currentSess.diskRoot,
        undefined,
        undefined,
        effectivePlanMode,
        effectiveDeepResearchMode,
        effectiveAgentModeOverride,
        undefined,
        undefined,
        effectiveWorkspaceTierOverride
      );
    },
    [
      prompt,
      attachments,
      quotes,
      isStreaming,
      activeModel,
      handleSelectExecutionMode,
      handleSelectWorkspaceTier,
      updateActiveSession,
      executeAssistantTurn,
    ]
  );

  const handleVoiceChatTurn = useCallback(
    async (
      spokenText: string,
      opts?: { onStreamText?: (accumulatedText: string) => void }
    ): Promise<{ messageId: string; text: string } | null> => {
      const trimmed = spokenText.trim();
      if (!trimmed || isStreaming) return null;

      const currentSess = activeSessionRef.current;
      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        content: trimmed,
        createdAt: Date.now(),
      };
      const assistantMsgId = `msg-a-${Date.now() + 1}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        model: activeModel,
      };
      const resolvedVoice = resolveVoiceSettings(settings.voice);
      const nextTitle =
        currentSess.messages.length === 0
          ? buildVoiceSessionTitle([userMsg])
          : currentSess.title;
      const shouldBeEphemeral =
        currentSess.messages.length === 0 && !resolvedVoice.voiceChatSaveToHistory;
      const historyForModel = [...currentSess.messages, userMsg];

      updateActiveSession((sess) => ({
        ...sess,
        title: nextTitle,
        origin: sess.origin || (sess.messages.length === 0 ? 'voice' : undefined),
        incognito: shouldBeEphemeral ? true : sess.incognito,
        updatedAt: Date.now(),
        messages: [...sess.messages, userMsg, assistantPlaceholder],
      }));

      const voiceDirective = resolvedVoice.voiceChatConciseReplies
        ? 'Live Voice Chat turn: respond naturally in clear, concise spoken prose (2–4 sentences unless more detail is explicitly requested). Avoid raw markdown tables or boilerplate.'
        : 'Live Voice Chat turn: respond in clear spoken prose suitable for reading aloud.';

      const replyText = await executeAssistantTurn(
        historyForModel,
        assistantMsgId,
        currentSess.files,
        currentSess.diskRoot,
        undefined,
        undefined,
        false,
        false,
        undefined,
        voiceDirective,
        opts?.onStreamText
      );

      if (!replyText.trim()) return null;
      return { messageId: assistantMsgId, text: replyText };
    },
    [activeModel, executeAssistantTurn, isStreaming, settings.voice, updateActiveSession]
  );

  const handleEditVoiceMessage = useCallback(
    async (
      messageId: string,
      newContent: string,
      opts?: { onStreamText?: (accumulatedText: string) => void }
    ): Promise<{ messageId: string; text: string } | null> => {
      const trimmed = newContent.trim();
      if (!trimmed || isStreaming) return null;

      const currentSess = activeSessionRef.current;
      const idx = currentSess.messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return null;

      const now = Date.now();
      const editedUserMsg: ChatMessage = {
        ...currentSess.messages[idx],
        id: `msg-u-${now}-${Math.random().toString(36).slice(2, 5)}`,
        content: trimmed,
        createdAt: now,
      };
      const assistantMsgId = `msg-a-${now + 1}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: now + 1,
        model: activeModel,
      };
      const historyPrefix = [...currentSess.messages.slice(0, idx), editedUserMsg];
      const resolvedVoice = resolveVoiceSettings(settings.voice);
      const voiceDirective = resolvedVoice.voiceChatConciseReplies
        ? 'Live Voice Chat turn: respond naturally in clear, concise spoken prose (2–4 sentences unless more detail is explicitly requested). Avoid raw markdown tables or boilerplate.'
        : 'Live Voice Chat turn: respond in clear spoken prose suitable for reading aloud.';

      updateActiveSession((sess) => {
        const branched = createVersionBranch({
          messages: sess.messages,
          versionGroups: sess.versionGroups,
          startIndex: idx,
          newTail: [editedUserMsg, assistantPlaceholder],
        });
        return {
          ...sess,
          updatedAt: now,
          messages: branched.messages,
          versionGroups: branched.versionGroups,
        };
      });

      const replyText = await executeAssistantTurn(
        historyPrefix,
        assistantMsgId,
        currentSess.files,
        currentSess.diskRoot,
        undefined,
        undefined,
        false,
        false,
        undefined,
        voiceDirective,
        opts?.onStreamText
      );

      if (!replyText.trim()) return null;
      return { messageId: assistantMsgId, text: replyText };
    },
    [activeModel, executeAssistantTurn, isStreaming, settings.voice, updateActiveSession]
  );

  const handleApprovePlan = useCallback(
    (messageId: string, planId: string, editedPlan: string, planTitle: string) => {
      if (isStreaming) return;
      updateActiveSession((sess) => ({
        ...sess,
        messages: sess.messages.map((m) =>
          m.id === messageId
            ? {
                ...m,
                planStates: {
                  ...(m.planStates || {}),
                  [planId]: { content: editedPlan, status: 'executed' as const },
                },
              }
            : m
        ),
      }));
      setPlanMode(false);
      planModeRef.current = false;
      const execPrompt = `Execute the approved plan "${planTitle}":\n\n${editedPlan}`;
      void handleSubmit(execPrompt, { planModeOverride: false, deepResearchModeOverride: false });
    },
    [isStreaming, updateActiveSession, handleSubmit]
  );

  const handleRequestPlanChanges = useCallback((_messageId: string, planTitle: string) => {
    setPlanMode(true);
    setPrompt(`Please revise the plan "${planTitle}": `);
    setQuoteFocusNonce((n) => n + 1);
  }, []);

  const activeSessionWorkspaceToolsEnabled = useMemo(
    () =>
      resolveSessionWorkspaceToolsEnabled({
        autoLeanEverydayMode: settings.autoLeanEverydayMode,
        diskRoot: activeSession.diskRoot,
        sessionFiles: activeSession.files,
        projectFiles: activeSessionProject?.files,
        workspaceToolsForced: activeSession.workspaceToolsForced,
        workspaceToolsOverride: activeSession.workspaceToolsOverride,
        systemPreset: settings.systemPreset,
        planMode,
      }),
    [
      settings.autoLeanEverydayMode,
      activeSession.diskRoot,
      activeSession.files,
      activeSessionProject?.files,
      activeSession.workspaceToolsForced,
      activeSession.workspaceToolsOverride,
      settings.systemPreset,
      planMode,
    ]
  );

  const activeContextBudget = useMemo(() => {
    const effectiveMemory = settings.memoryEnabled && !activeSession.incognito;
    const hasEnabledSkills = skills.some((s) => s.enabled);
    const sysPrompt = buildHarnessSystemPrompt(
      settings.systemPreset,
      settings.customSystemPrompt,
      activeSession.files,
      settings.agentMode,
      {
        activeEmbeddingModel: activeEmbeddingModel || undefined,
        memories: effectiveMemory ? memories : [],
        sessionId: activeSession.id,
        compactedSummary: activeSession.compactedSummary,
        memoryEnabled: effectiveMemory,
        webToolsEnabled: settings.webToolsEnabled,
        compactionToolEnabled: true,
        routinesToolEnabled: true,
        workspaceToolsEnabled: activeSessionWorkspaceToolsEnabled,
        workspaceReadOnly: planMode,
        runCommandEnabled: !planMode && activeSessionWorkspaceToolsEnabled,
        autoVerifyEnabled:
          settings.autoVerifyEnabled && !planMode && activeSessionWorkspaceToolsEnabled,
        findFilesToolEnabled: activeSessionWorkspaceToolsEnabled,
        subAgentsEnabled: settings.agentMode && activeSessionWorkspaceToolsEnabled,
        askUserEnabled: settings.agentMode,
        visionSupported: Boolean(
          visionSupported || (settings.modelRouting?.enabled && settings.modelRouting?.visionModel)
        ),
        readImageToolEnabled: Boolean(
          (visionSupported || (settings.modelRouting?.enabled && settings.modelRouting?.visionModel)) &&
            settings.webToolsEnabled
        ),
        mcpToolNames: mcpTools.map((t) => t.namespacedName),
        pythonToolEnabled: settings.pythonToolEnabled !== false,
        pythonPackages,
        skills,
      }
    );
    const activeTools = settings.agentMode
      ? filterActiveAgentTools({
          allowSubAgents: activeSessionWorkspaceToolsEnabled,
          allowAskUser: true,
          workspaceToolsEnabled: activeSessionWorkspaceToolsEnabled,
          workspaceReadOnly: planMode,
          disableRunCommand: planMode || !activeSessionWorkspaceToolsEnabled,
          pythonToolEnabled: settings.pythonToolEnabled !== false,
          enableFindFiles: activeSessionWorkspaceToolsEnabled,
          semanticSearchEnabled:
            Boolean(activeEmbeddingModel) && activeSessionWorkspaceToolsEnabled,
          webToolsEnabled: settings.webToolsEnabled,
          searchImagesEnabled: settings.webToolsEnabled,
          readImageEnabled: Boolean(
            (visionSupported || (settings.modelRouting?.enabled && settings.modelRouting?.visionModel)) &&
              settings.webToolsEnabled
          ),
          compactContextEnabled: true,
          memoryEnabled: effectiveMemory,
          routinesEnabled: true,
          hasEnabledSkills,
          skillsWriteEnabled: true,
          unlockedDeferredTools: collectUnlockedDeferredToolsFromMessages(
            activeSession.messages
          ),
          mcpTools,
        })
      : undefined;
    return computeContextBudget({
      systemPrompt: sysPrompt,
      tools: activeTools,
      messages: activeSession.messages,
      compactedMessageCount: activeSession.compactedMessageCount,
      compactedSummary: activeSession.compactedSummary,
      numCtx: settings.numCtx,
    });
  }, [
    settings.systemPreset,
    settings.customSystemPrompt,
    settings.agentMode,
    settings.memoryEnabled,
    settings.webToolsEnabled,
    settings.pythonToolEnabled,
    settings.autoVerifyEnabled,
    settings.numCtx,
    settings.modelRouting?.enabled,
    settings.modelRouting?.visionModel,
    activeSessionWorkspaceToolsEnabled,
    visionSupported,
    planMode,
    activeSession.files,
    activeSession.incognito,
    activeSession.id,
    activeSession.compactedSummary,
    activeSession.compactedMessageCount,
    activeSession.messages,
    activeEmbeddingModel,
    memories,
    skills,
    mcpTools,
    pythonPackages,
  ]);

  activeContextOverheadRef.current =
    activeContextBudget.categories.system +
    activeContextBudget.categories.tools +
    activeContextBudget.categories.memoryAndSkills;

  const contextPlan = useMemo(
    () =>
      planContextCompaction({
        messages: activeSession.messages,
        compactedMessageCount: activeSession.compactedMessageCount,
        compactedSummary: activeSession.compactedSummary,
        numCtx: settings.numCtx,
        thresholdRatio: settings.compactThresholdRatio,
        keepRecentCount: 2,
        overheadTokens:
          activeContextBudget.categories.system +
          activeContextBudget.categories.tools +
          activeContextBudget.categories.memoryAndSkills,
      }),
    [
      activeSession.messages,
      activeSession.compactedMessageCount,
      activeSession.compactedSummary,
      settings.numCtx,
      settings.compactThresholdRatio,
      activeContextBudget.categories.system,
      activeContextBudget.categories.tools,
      activeContextBudget.categories.memoryAndSkills,
    ]
  );

  const handleQueuePrompt = useCallback(() => {
    const sid = activeSessionRef.current.id;
    const { queues: nextQueues, item } = enqueuePrompt(promptQueuesRef.current, sid, {
      text: prompt,
      attachments,
      quotes,
      mode: 'queue',
    });
    if (!item) return;
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    if (queuePausedSessionsRef.current[sid]) {
      queuePausedSessionsRef.current = { ...queuePausedSessionsRef.current, [sid]: false };
      setQueuePausedSessions(queuePausedSessionsRef.current);
    }
    setPrompt('');
    setAttachments([]);
    setQuotes([]);
  }, [prompt, attachments, quotes]);

  const handleSteerPrompt = useCallback(() => {
    const sid = activeSessionRef.current.id;
    const { queues: nextQueues, item } = enqueuePrompt(promptQueuesRef.current, sid, {
      text: prompt,
      attachments,
      quotes,
      mode: 'steer',
    });
    if (!item) return;
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    setPrompt('');
    setAttachments([]);
    setQuotes([]);
  }, [prompt, attachments, quotes]);

  const handleToggleQueuedPromptMode = useCallback((itemId: string) => {
    const sid = activeSessionRef.current.id;
    const nextQueues = toggleQueuedPromptMode(promptQueuesRef.current, sid, itemId);
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
  }, []);

  const handleRemoveQueuedPrompt = useCallback((itemId: string) => {
    const sid = activeSessionRef.current.id;
    const { queues: nextQueues } = removeQueuedPrompt(promptQueuesRef.current, sid, itemId);
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
  }, []);

  const handleEditQueuedPrompt = useCallback((itemId: string) => {
    const sid = activeSessionRef.current.id;
    const { queues: nextQueues, removed } = removeQueuedPrompt(promptQueuesRef.current, sid, itemId);
    if (!removed) return;
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    setPrompt((prev) => (prev.trim() ? `${removed.text}\n${prev}` : removed.text));
    if (removed.attachments.length > 0) {
      setAttachments((prev) => [...prev, ...removed.attachments]);
    }
    if (removed.quotes.length > 0) {
      setQuotes((prev) => [...prev, ...removed.quotes]);
    }
    setQuoteFocusNonce((n) => n + 1);
  }, []);

  const handleMoveQueuedPromptUp = useCallback((itemId: string) => {
    const sid = activeSessionRef.current.id;
    const nextQueues = moveQueuedPromptUp(promptQueuesRef.current, sid, itemId);
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
  }, []);

  const handleMoveQueuedPromptDown = useCallback((itemId: string) => {
    const sid = activeSessionRef.current.id;
    const nextQueues = moveQueuedPromptDown(promptQueuesRef.current, sid, itemId);
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
  }, []);

  const handleToggleQueuePause = useCallback(() => {
    const sid = activeSessionRef.current.id;
    const nextPaused = !queuePausedSessionsRef.current[sid];
    const nextMap = { ...queuePausedSessionsRef.current, [sid]: nextPaused };
    queuePausedSessionsRef.current = nextMap;
    setQueuePausedSessions(nextMap);
    if (nextPaused && autoDrainSessionRef.current === sid) {
      autoDrainSessionRef.current = null;
    }
  }, []);

  const handleClearQueue = useCallback(() => {
    const sid = activeSessionRef.current.id;
    const nextQueues = clearSessionQueue(promptQueuesRef.current, sid);
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    if (queuePausedSessionsRef.current[sid]) {
      const copy = { ...queuePausedSessionsRef.current };
      delete copy[sid];
      queuePausedSessionsRef.current = copy;
      setQueuePausedSessions(copy);
    }
  }, []);

  const handleRunNextQueued = useCallback(() => {
    if (isStreaming) return;
    const sid = activeSessionRef.current.id;
    const { queues: nextQueues, item } = dequeuePrompt(promptQueuesRef.current, sid);
    if (!item) return;
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    if (queuePausedSessionsRef.current[sid]) {
      queuePausedSessionsRef.current = { ...queuePausedSessionsRef.current, [sid]: false };
      setQueuePausedSessions(queuePausedSessionsRef.current);
    }
    void handleSubmit(item.text, {
      attachments: item.attachments,
      quotes: item.quotes,
    });
  }, [isStreaming, handleSubmit]);

  useEffect(() => {
    if (isStreaming) return;
    const sid = autoDrainSessionRef.current;
    if (!sid) return;
    autoDrainSessionRef.current = null;
    if (sid !== activeSessionRef.current.id) return;
    if (queuePausedSessionsRef.current[sid]) return;
    const { queues: nextQueues, item } = dequeuePrompt(promptQueuesRef.current, sid);
    if (!item) return;
    promptQueuesRef.current = nextQueues;
    setPromptQueues(nextQueues);
    void handleSubmit(item.text, {
      attachments: item.attachments,
      quotes: item.quotes,
    });
  }, [isStreaming, handleSubmit]);

  const handleEditAndRegenerate = useCallback(
    async (messageId: string, newContent: string) => {
      if (isStreaming) return;
      const idx = activeSession.messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return;

      const now = Date.now();
      const editedUserMsg: ChatMessage = {
        ...activeSession.messages[idx],
        id: `msg-u-${now}-${Math.random().toString(36).slice(2, 5)}`,
        content: newContent,
        createdAt: now,
      };
      const nextAssistant = activeSession.messages[idx + 1];
      const targetPlanMode =
        nextAssistant?.role === 'assistant' && nextAssistant.planMode
          ? true
          : nextAssistant?.role === 'assistant' && nextAssistant.deepResearchMode
          ? false
          : planModeRef.current;
      const targetDeepResearchMode =
        !targetPlanMode &&
        (nextAssistant?.role === 'assistant' && nextAssistant.deepResearchMode
          ? true
          : deepResearchModeRef.current);

      const historyPrefix = [...activeSession.messages.slice(0, idx), editedUserMsg];
      const assistantMsgId = `msg-a-${now + 1}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: now + 1,
        model: activeModel,
        ...(targetPlanMode ? { planMode: true } : {}),
        ...(targetDeepResearchMode ? { deepResearchMode: true } : {}),
      };

      lastCachePrefixRef.current = null;
      updateActiveSession((sess) => {
        const branched = createVersionBranch({
          messages: sess.messages,
          versionGroups: sess.versionGroups,
          startIndex: idx,
          newTail: [editedUserMsg, assistantPlaceholder],
        });
        return {
          ...sess,
          updatedAt: now,
          messages: branched.messages,
          versionGroups: branched.versionGroups,
        };
      });

      await executeAssistantTurn(
        historyPrefix,
        assistantMsgId,
        activeSession.files,
        activeSession.diskRoot,
        undefined,
        undefined,
        targetPlanMode,
        targetDeepResearchMode
      );
    },
    [
      activeModel,
      activeSession.diskRoot,
      activeSession.files,
      activeSession.messages,
      executeAssistantTurn,
      isStreaming,
      updateActiveSession,
    ]
  );

  const handleRegenerateAssistant = useCallback(
    async (
      assistantMessageId: string,
      overrideModel?: string,
      modifier?: RegenerateModifierId
    ) => {
      if (isStreaming) return;
      const idx = activeSession.messages.findIndex((m) => m.id === assistantMessageId);
      if (idx <= 0) return;
      if (activeSession.messages[idx].role !== 'assistant') return;

      const originalAssistant = activeSession.messages[idx];
      const targetPlanMode = originalAssistant.planMode
        ? true
        : originalAssistant.deepResearchMode
        ? false
        : planModeRef.current;
      const targetDeepResearchMode =
        !targetPlanMode &&
        (originalAssistant.deepResearchMode ? true : deepResearchModeRef.current);

      const now = Date.now();
      const historyPrefix = activeSession.messages.slice(0, idx);
      const targetModel = overrideModel || activeModel;
      const assistantMsgId = `msg-a-${now + 1}-${Math.random().toString(36).slice(2, 5)}`;
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        createdAt: now + 1,
        model: targetModel,
        ...(targetPlanMode ? { planMode: true } : {}),
        ...(targetDeepResearchMode ? { deepResearchMode: true } : {}),
      };

      lastCachePrefixRef.current = null;
      updateActiveSession((sess) => {
        const branched = createVersionBranch({
          messages: sess.messages,
          versionGroups: sess.versionGroups,
          startIndex: idx,
          newTail: [assistantPlaceholder],
        });
        return {
          ...sess,
          model: overrideModel ? targetModel : sess.model,
          updatedAt: now,
          messages: branched.messages,
          versionGroups: branched.versionGroups,
        };
      });

      await executeAssistantTurn(
        historyPrefix,
        assistantMsgId,
        activeSession.files,
        activeSession.diskRoot,
        targetModel,
        modifier,
        targetPlanMode,
        targetDeepResearchMode
      );
    },
    [
      activeModel,
      activeSession.diskRoot,
      activeSession.files,
      activeSession.messages,
      executeAssistantTurn,
      isStreaming,
      updateActiveSession,
    ]
  );

  const handleSwitchMessageVersion = useCallback(
    (groupId: string, targetIndex: number) => {
      if (isStreaming) return;
      updateActiveSession((sess) => {
        const switched = switchMessageVersion({
          messages: sess.messages,
          versionGroups: sess.versionGroups,
          groupId,
          targetIndex,
        });
        if (!switched.changed) return sess;
        lastCachePrefixRef.current = null;
        return {
          ...sess,
          messages: switched.messages,
          versionGroups: switched.versionGroups,
          updatedAt: Date.now(),
        };
      });
    },
    [isStreaming, updateActiveSession]
  );

  const handleForkFromMessage = useCallback(
    (messageId: string) => {
      const idx = activeSession.messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return;
      const forked: StudioSession = {
        ...activeSession,
        id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: `${activeSession.title.slice(0, 24)} (Branch)`,
        updatedAt: Date.now(),
        parentSessionId: activeSession.id,
        messages: activeSession.messages.slice(0, idx + 1).map((m) => ({ ...m })),
        files: { ...activeSession.files },
        artifactVersions: { ...activeSession.artifactVersions },
      };
      setSessions((prev) => [forked, ...prev]);
      setActiveSessionId(forked.id);
    },
    [activeSession]
  );

  const handleApproveCommand = useCallback(
    (
      stepId: string,
      approved: boolean,
      ruleToSave?: Omit<ToolApprovalRule, 'id' | 'createdAt'>
    ) => {
      if (ruleToSave) {
        if (ruleToSave.scope === 'session') {
          const next = upsertApprovalRule(sessionApprovalRulesRef.current, ruleToSave);
          sessionApprovalRulesRef.current = next;
          setSessionApprovalRules(next);
        } else {
          const nextRules = upsertApprovalRule(
            settingsRef.current.approvalRules || [],
            ruleToSave
          );
          settingsRef.current = { ...settingsRef.current, approvalRules: nextRules };
          setSettings((prev) => ({
            ...prev,
            approvalRules: upsertApprovalRule(prev.approvalRules || [], ruleToSave),
          }));
        }
      }
      const resolver = pendingCommandApprovalsRef.current[stepId];
      if (resolver) {
        delete pendingCommandApprovalsRef.current[stepId];
        resolver(approved);
        return;
      }
      // Fallback if resolver is missing (e.g., stale or interrupted step) so buttons never hang
      updateActiveSession((sess) => ({
        ...sess,
        messages: sess.messages.map((m) =>
          m.agentSteps?.some((s) => s.id === stepId && s.status === 'awaiting_approval')
            ? {
                ...m,
                agentSteps: m.agentSteps.map((s) =>
                  s.id === stepId
                    ? {
                        ...s,
                        status: approved ? 'error' : 'rejected',
                        output:
                          s.output ||
                          (approved
                            ? 'Confirmation expired before execution.'
                            : 'Command rejected by user.'),
                      }
                    : s
                ),
              }
            : m
        ),
      }));
    },
    [updateActiveSession]
  );

  const handleAnswerClarification = useCallback(
    (stepId: string, answers: AskUserAnswerMap | null) => {
      const resolver = pendingClarificationsRef.current[stepId];
      if (resolver) {
        delete pendingClarificationsRef.current[stepId];
        resolver(answers);
        return;
      }
      // Fallback if resolver is missing (e.g., stale or interrupted step)
      updateActiveSession((sess) => ({
        ...sess,
        messages: sess.messages.map((m) =>
          m.agentSteps?.some((s) => s.id === stepId && s.status === 'awaiting_approval')
            ? {
                ...m,
                agentSteps: m.agentSteps.map((s) =>
                  s.id === stepId
                    ? {
                        ...s,
                        status: answers ? 'completed' : 'rejected',
                        askUserAnswers: answers || undefined,
                        output:
                          s.output ||
                          (answers
                            ? 'Clarification recorded after stream ended.'
                            : 'Clarification skipped.'),
                      }
                    : s
                ),
              }
            : m
        ),
      }));
    },
    [updateActiveSession]
  );

  const handleStop = () => {
    userStoppedRef.current = true;
    synthesizeNowRequestedRef.current = false;
    setSynthesizeNowRequested(false);
    setActiveTurnDeepResearch(false);
    autoDrainSessionRef.current = null;
    const sid = activeSessionRef.current.id;
    if (getSessionQueue(promptQueuesRef.current, sid).length > 0) {
      queuePausedSessionsRef.current = { ...queuePausedSessionsRef.current, [sid]: true };
      setQueuePausedSessions(queuePausedSessionsRef.current);
    }
    if (routingResolverRef.current) {
      const resolveRoute = routingResolverRef.current;
      routingResolverRef.current = null;
      setPendingRoutingChoice(null);
      resolveRoute('cancel');
    } else {
      setPendingRoutingChoice(null);
    }
    for (const [id, resolver] of Object.entries(pendingCommandApprovalsRef.current)) {
      delete pendingCommandApprovalsRef.current[id];
      resolver(false);
    }
    for (const [id, resolver] of Object.entries(pendingClarificationsRef.current)) {
      delete pendingClarificationsRef.current[id];
      resolver(null);
    }
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleSynthesizeNow = useCallback(() => {
    if (!isStreaming || !activeTurnDeepResearch) return;
    synthesizeNowRequestedRef.current = true;
    setSynthesizeNowRequested(true);
  }, [activeTurnDeepResearch, isStreaming]);

  const handleToggleVoiceChat = useCallback(() => {
    unlockLocalVoiceAudioContext();
    stopLocalVoicePlayback();
    setSpeakingMessageId(null);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
    if (activeViewRef.current === 'voice') {
      // If leaving an empty temporary voice chat, restore a normal session cleanly.
      const curr = activeSessionRef.current;
      if (curr.incognito && curr.origin === 'voice' && curr.messages.length === 0) {
        const fallback = sessionsRef.current.find((s) => !s.incognito);
        if (fallback) {
          setSessions((list) => list.filter((s) => s.id !== curr.id));
          setActiveSessionId(fallback.id);
        } else {
          const fresh = createEmptySession(activeModel);
          setSessions([fresh]);
          setActiveSessionId(fresh.id);
        }
      }
      setActiveView('chat');
      return;
    }
    setActiveView('voice');
  }, [activeModel]);

  const handleNewVoiceSession = useCallback(() => {
    unlockLocalVoiceAudioContext();
    stopLocalVoicePlayback();
    setSpeakingMessageId(null);
    const resolvedVoice = resolveVoiceSettings(settings.voice);
    const saveToHistory = resolvedVoice.voiceChatSaveToHistory;
    const fresh: StudioSession = {
      ...createEmptySession(activeModel),
      title: saveToHistory ? 'Voice Chat' : 'Temporary Voice Chat',
      origin: 'voice',
      incognito: !saveToHistory,
      projectId: saveToHistory ? activeProjectId || undefined : undefined,
    };
    setSessions((prev) => [fresh, ...prev.filter((s) => !s.incognito)]);
    preIncognitoSessionIdRef.current = null;
    setActiveSessionId(fresh.id);
    setActiveArtifactId(null);
    setSelectedFilePath(null);
    setPrompt('');
    setAttachments([]);
    setQuotes([]);
    setActiveView('voice');
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }, [activeModel, activeProjectId, settings.voice]);

  const handleSaveVoiceToHistory = useCallback(() => {
    updateActiveSession((sess) => {
      const isGenericTitle =
        !sess.title ||
        sess.title === 'New Session' ||
        sess.title === 'Incognito' ||
        sess.title === 'Voice Chat' ||
        sess.title === 'Temporary Voice Chat';
      return {
        ...sess,
        incognito: false,
        origin: sess.origin || 'voice',
        projectId: sess.projectId || activeProjectId || undefined,
        title: isGenericTitle ? buildVoiceSessionTitle(sess.messages) : sess.title,
        updatedAt: Date.now(),
      };
    });
    preIncognitoSessionIdRef.current = null;
  }, [activeProjectId, updateActiveSession]);

  const handleNewSession = () => {
    const fresh: StudioSession = {
      ...createEmptySession(activeModel),
      projectId: activeProjectId || undefined,
    };
    setSessions((prev) => [fresh, ...prev.filter((s) => !s.incognito)]);
    preIncognitoSessionIdRef.current = null;
    setActiveSessionId(fresh.id);
    setActiveArtifactId(null);
    setSelectedFilePath(null);
    setPrompt('');
    setAttachments([]);
    setQuotes([]);
    setActiveView('chat');
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  };

  const handleToggleIncognito = () => {
    if (activeSessionRef.current.incognito && isStreaming) {
      handleStop();
    }
    const transition = toggleIncognitoSession({
      sessions: sessionsRef.current,
      activeSessionId: activeSessionRef.current.id,
      returnSessionId: preIncognitoSessionIdRef.current,
      createIncognitoSession: () => ({
        ...createEmptySession(activeModel),
        title: 'Incognito',
        incognito: true,
      }),
      createFallbackSession: () => createEmptySession(activeModel),
    });

    if (transition.removedSessionIds.length > 0) {
      let nextQueues = promptQueuesRef.current;
      let nextPaused = queuePausedSessionsRef.current;
      let pausedChanged = false;
      for (const removedId of transition.removedSessionIds) {
        nextQueues = clearSessionQueue(nextQueues, removedId);
        if (nextPaused[removedId]) {
          if (!pausedChanged) nextPaused = { ...nextPaused };
          delete nextPaused[removedId];
          pausedChanged = true;
        }
      }
      if (nextQueues !== promptQueuesRef.current) {
        promptQueuesRef.current = nextQueues;
        setPromptQueues(nextQueues);
      }
      if (pausedChanged) {
        queuePausedSessionsRef.current = nextPaused;
        setQueuePausedSessions(nextPaused);
      }
    }

    preIncognitoSessionIdRef.current = transition.returnSessionId;
    setSessions(transition.sessions);
    setActiveSessionId(transition.activeSessionId);
    if (transition.enteringIncognito) {
      setActiveProjectId(null);
    }
    setActiveArtifactId(null);
    setSelectedFilePath(null);
    setPrompt('');
    setAttachments([]);
    setQuotes([]);
    setActiveView('chat');
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  };

  const handleSaveProject = useCallback((project: StudioProject) => {
    setProjects((prev) => upsertProject(prev, project));
  }, []);

  const handleDeleteProject = useCallback((projectId: string) => {
    setProjects((prev) => deleteProjectFromList(prev, projectId));
    setSessions((prev) =>
      prev.map((s) => (s.projectId === projectId ? { ...s, projectId: undefined } : s))
    );
    setActiveProjectId((curr) => (curr === projectId ? null : curr));
  }, []);

  const handleAssignSessionProject = useCallback(
    (sessionId: string, projectId: string | undefined) => {
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, projectId } : s))
      );
    },
    []
  );

  const handleJumpToTurn = useCallback((messageId: string) => {
    const el = document.getElementById(`chat-msg-${messageId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMessageId(messageId);
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMessageId((curr) => (curr === messageId ? null : curr));
    }, 1800);
    setTurnJumpOpen(false);
  }, []);

  const handleStartRenameSession = useCallback(
    (sessionId: string, currentTitle: string, target: 'header' | 'sidebar') => {
      setEditingTitleSessionId(sessionId);
      setEditingTitleTarget(target);
      setTitleDraft(currentTitle);
    },
    []
  );

  const handleCancelRenameSession = useCallback(() => {
    setEditingTitleSessionId(null);
    setEditingTitleTarget(null);
    setTitleDraft('');
  }, []);

  const handleCommitRenameSession = useCallback(() => {
    const targetId = editingTitleSessionId;
    if (!targetId) return;
    const cleaned = titleDraft.replace(/\s+/g, ' ').trim().slice(0, 64);
    setEditingTitleSessionId(null);
    setEditingTitleTarget(null);
    setTitleDraft('');
    if (!cleaned) return;
    setSessions((prev) =>
      prev.map((s) =>
        s.id === targetId
          ? { ...s, title: cleaned, manuallyRenamed: true, updatedAt: Date.now() }
          : s
      )
    );
  }, [editingTitleSessionId, titleDraft]);

  const handleRegenerateSessionTitle = useCallback(
    async (sessionId: string) => {
      if (regeneratingTitleSessionId) return;
      const target = sessions.find((s) => s.id === sessionId);
      if (!target) return;
      const firstUser = target.messages.find((m) => m.role === 'user');
      const firstAssistant = target.messages.find((m) => m.role === 'assistant');
      if (!firstUser) return;
      setRegeneratingTitleSessionId(sessionId);
      try {
        const nextTitle = await generateChatTitleWithOllama({
          model: target.model || activeModel,
          userPrompt: firstUser.content,
          assistantReply: firstAssistant?.content || '',
          settings,
        });
        if (nextTitle) {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    title: nextTitle,
                    autoTitled: true,
                    manuallyRenamed: false,
                    updatedAt: Date.now(),
                  }
                : s
            )
          );
        }
      } finally {
        setRegeneratingTitleSessionId((cur) => (cur === sessionId ? null : cur));
      }
    },
    [regeneratingTitleSessionId, sessions, activeModel, settings]
  );

  const handleDeleteSession = (id: string) => {
    const currentList = sessionsRef.current;
    const deletedIndex = currentList.findIndex((s) => s.id === id);
    const deletedSession = deletedIndex >= 0 ? currentList[deletedIndex] : null;
    const deletedQueue = getSessionQueue(promptQueuesRef.current, id);
    const deletedQueuePaused = Boolean(queuePausedSessionsRef.current[id]);

    const nextQueues = clearSessionQueue(promptQueuesRef.current, id);
    if (nextQueues !== promptQueuesRef.current) {
      promptQueuesRef.current = nextQueues;
      setPromptQueues(nextQueues);
    }
    if (queuePausedSessionsRef.current[id]) {
      const copy = { ...queuePausedSessionsRef.current };
      delete copy[id];
      queuePausedSessionsRef.current = copy;
      setQueuePausedSessions(copy);
    }
    if (editingTitleSessionId === id) {
      handleCancelRenameSession();
    }

    const remaining = currentList.filter((s) => s.id !== id);
    if (remaining.length === 0) {
      const fresh = createEmptySession(activeModel);
      setSessions([fresh]);
      setActiveSessionId(fresh.id);
    } else {
      setSessions(remaining);
      if (activeSessionRef.current.id === id) {
        setActiveSessionId(remaining[0].id);
      }
    }

    if (
      deletedSession &&
      !deletedSession.incognito &&
      (deletedSession.messages.length > 0 || Object.keys(deletedSession.files).length > 0)
    ) {
      if (deletedSessionUndoTimerRef.current !== null) {
        window.clearTimeout(deletedSessionUndoTimerRef.current);
      }
      setDeletedSessionUndo({
        session: deletedSession,
        index: deletedIndex,
        queue: deletedQueue,
        queuePaused: deletedQueuePaused,
      });
      deletedSessionUndoTimerRef.current = window.setTimeout(() => {
        setDeletedSessionUndo(null);
        deletedSessionUndoTimerRef.current = null;
      }, 6000);
    }
  };

  const handleUndoDeleteSession = useCallback(() => {
    if (!deletedSessionUndo) return;
    if (deletedSessionUndoTimerRef.current !== null) {
      window.clearTimeout(deletedSessionUndoTimerRef.current);
      deletedSessionUndoTimerRef.current = null;
    }
    const { session, index, queue, queuePaused } = deletedSessionUndo;
    setDeletedSessionUndo(null);
    setSessions((prev) => {
      if (prev.some((s) => s.id === session.id)) return prev;
      const copy = [...prev];
      const targetIdx = Math.max(0, Math.min(copy.length, index));
      copy.splice(targetIdx, 0, session);
      return copy;
    });
    if (queue.length > 0) {
      const nextQueues: SessionPromptQueues = {
        ...promptQueuesRef.current,
        [session.id]: queue,
      };
      promptQueuesRef.current = nextQueues;
      setPromptQueues(nextQueues);
    }
    if (queuePaused) {
      const nextPaused = { ...queuePausedSessionsRef.current, [session.id]: true };
      queuePausedSessionsRef.current = nextPaused;
      setQueuePausedSessions(nextPaused);
    }
    setActiveSessionId(session.id);
  }, [deletedSessionUndo]);

  const handleOpenArtifact = (art: ParsedArtifact) => {
    setActiveArtifactId(art.id);
    setStudioTab('artifact');
    setMobileTab('studio');
    if (layoutMode === 'chat') setLayoutMode('split');
  };

  const handleOpenFilePath = (rawPath: string) => {
    const clean = normalizeFilePath(rawPath);
    setSelectedFilePath(clean);
    setStudioTab('files');
    setMobileTab('studio');
    if (layoutMode === 'chat') setLayoutMode('split');
  };

  const handleOpenFileOp = (fileOp: ParsedFileOp) => {
    const clean = normalizeFilePath(fileOp.path);
    if (!activeSession.files[clean]) {
      handleUpsertFile(clean, fileOp.content, 'model');
    }
    handleOpenFilePath(clean);
  };

  const handleSaveArtifactToWorkspace = (art: ParsedArtifact) => {
    const ext = getExtensionForArtifact(art, {
      isHtmlDoc: art.type === 'document' && isHtmlDocumentContent(art.content),
    });
    const path = `src/artifacts/${art.id}.${ext}`;
    handleUpsertFile(path, art.content, 'model');
    setSelectedFilePath(path);
  };

  const handleOpenArtifactById = useCallback(
    (artifactId: string) => {
      const resolved = resolveArtifactVersionEntry(activeSessionRef.current.artifactVersions, artifactId);
      setActiveArtifactId(resolved ? resolved.id : artifactId);
      setStudioTab('artifact');
      setMobileTab('studio');
      if (layoutMode === 'chat') setLayoutMode('split');
    },
    [layoutMode]
  );

  const handleRevertArtifactPatch = useCallback(
    (artifactId: string) => {
      const resolved = resolveArtifactVersionEntry(activeSessionRef.current.artifactVersions, artifactId);
      if (!resolved || resolved.versions.length < 2) return;
      const nextList = createRestoredVersion(resolved.versions, resolved.versions.length - 2);
      if (nextList === resolved.versions) return;
      updateActiveSession((sess) => ({
        ...sess,
        updatedAt: Date.now(),
        artifactVersions: {
          ...sess.artifactVersions,
          [resolved.id]: nextList,
        },
      }));
      setActiveArtifactId(resolved.id);
      setStudioTab('artifact');
      setSelectedVersionMap((prev) => ({
        ...prev,
        [resolved.id]: nextList.length - 1,
      }));
    },
    [updateActiveSession]
  );

  const handleFixErrorInChat = (art: ParsedArtifact, errorMessage: string) => {
    const contextLabel =
      art.type === 'latex'
        ? 'has a LaTeX syntax or compiler error'
        : art.type === 'mermaid'
        ? 'failed to render in Mermaid'
        : 'threw a runtime error in preview';
    const repairPrompt = `The artifact "${art.title}" (${art.id}) ${contextLabel}:\n\n\`\`\`\n${errorMessage}\n\`\`\`\n\nPlease fix this issue using a surgical \`patch_artifact\` tool call or \`<foundry_patch artifact="${art.id}">\` block (or emit a complete updated \`<artifact id="${art.id}" ...>\` if a full rewrite is needed).`;
    handleSubmit(repairPrompt);
  };

  const handleFixPatchFailure = useCallback(
    (patch: ParsedPatchOp, errorDetail: string) => {
      const isArtifactPatch = patch.targetType === 'artifact' || Boolean(patch.artifactId);
      if (isArtifactPatch) {
        const targetId = patch.artifactId || patch.path;
        const repairPrompt = `The surgical patch for artifact \`${targetId}\` failed to apply (${errorDetail}). Please inspect the current artifact with \`read_artifact\` and emit a corrected \`<foundry_patch artifact="${targetId}">\` block (or \`patch_artifact\` call) whose SEARCH lines match the artifact exactly.`;
        handleSubmit(repairPrompt);
        return;
      }
      const cleanPath = normalizeFilePath(patch.path);
      const repairPrompt = `The surgical patch for \`${cleanPath}\` failed to apply (${errorDetail}). Please inspect the current contents of \`${cleanPath}\` and emit a corrected \`<foundry_patch path="${cleanPath}">\` block whose SEARCH lines match the file exactly.`;
      handleSubmit(repairPrompt);
    },
    [handleSubmit]
  );

  const handleRestoreArtifactVersion = useCallback(
    (sourceIndex: number) => {
      if (!currentArtifact) return;
      const artId = currentArtifact.id;
      const existing = activeSessionRef.current.artifactVersions[artId] || [];
      const nextList = createRestoredVersion(existing, sourceIndex);
      if (nextList === existing) return;
      updateActiveSession((sess) => ({
        ...sess,
        updatedAt: Date.now(),
        artifactVersions: {
          ...sess.artifactVersions,
          [artId]: nextList,
        },
      }));
      setSelectedVersionMap((prev) => ({
        ...prev,
        [artId]: nextList.length - 1,
      }));
    },
    [currentArtifact, updateActiveSession]
  );

  const handleSaveArtifactEdit = useCallback(
    (nextContent: string) => {
      if (!currentArtifact) return;
      const artId = currentArtifact.id;
      const existing = activeSessionRef.current.artifactVersions[artId] || [];
      const nextList = createEditedVersion(existing, currentVersionIdx, nextContent);
      if (nextList === existing) return;
      updateActiveSession((sess) => ({
        ...sess,
        updatedAt: Date.now(),
        artifactVersions: {
          ...sess.artifactVersions,
          [artId]: nextList,
        },
      }));
      setSelectedVersionMap((prev) => ({
        ...prev,
        [artId]: nextList.length - 1,
      }));
    },
    [currentArtifact, currentVersionIdx, updateActiveSession]
  );

  const versionInfoByGroup = useMemo(
    () => getVersionInfoByGroup(activeSession.versionGroups),
    [activeSession.versionGroups]
  );
  const hasActiveBranchedTurns = useMemo(
    () =>
      activeSession.messages.some(
        (m) => Boolean(m.versionGroupId && versionInfoByGroup[m.versionGroupId])
      ),
    [activeSession.messages, versionInfoByGroup]
  );
  const handleExportConversation = useCallback(async (format: ConversationExportFormat) => {
    const sess = activeSessionRef.current;
    if (sess.messages.length === 0) return;
    setExportChatMenuOpen(false);
    setExportingChatFormat(format);
    try {
      await exportConversation(sess, format);
      setExportedChatToast(format);
      if (exportedChatTimerRef.current !== null) {
        window.clearTimeout(exportedChatTimerRef.current);
      }
      exportedChatTimerRef.current = window.setTimeout(() => {
        setExportedChatToast(null);
      }, 1800);
    } catch (err) {
      console.error('Failed to export conversation:', err);
    } finally {
      setExportingChatFormat(null);
    }
  }, []);
  // Streaming copies both objects on every chunk, even when nothing in them changed.
  const messageFiles = useShallowStable(activeSession.files);
  const messageArtifacts = useShallowStable(activeSession.artifactVersions);
  const handleRunPythonCodeBlock = useCallback(async (code: string) => {
    const sess = activeSessionRef.current;
    const staged = collectPythonStagedFiles({
      messages: sess.messages,
      workspaceFiles: sess.files,
    });
    return runPythonCode(code, {
      timeoutSec: 15,
      ...(staged.stagedNames.length > 0 ? { files: staged.files } : {}),
    });
  }, []);

  const handleCompactAndRetry = useCallback(
    async (messageId: string) => {
      const compacted = await handleCompactContext();
      if (!compacted) return;
      void handleRegenerateAssistant(messageId);
    },
    [handleCompactContext, handleRegenerateAssistant]
  );

  const handleOpenCodeInStudio = (snippet: {
    language: string;
    code: string;
    filename: string;
  }) => {
    const targetPath = buildStudioFilePathForCodeBlock(
      snippet.language,
      Object.keys(activeSessionRef.current.files)
    );
    handleUpsertFile(targetPath, snippet.code, 'user');
    handleOpenFilePath(targetPath);
  };

  const handleToggleStudioPane = useCallback(() => {
    setActiveView('chat');
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileTab((curr) => (curr === 'studio' ? 'chat' : 'studio'));
      setLayoutMode((curr) => (curr === 'chat' ? 'split' : curr));
    } else {
      setLayoutMode((curr) => (curr === 'chat' ? 'split' : 'chat'));
    }
  }, []);

  const conversationOutline = useMemo(
    () => buildConversationOutline(activeSession.messages),
    [activeSession.messages]
  );

  const handleNewSessionRef = useRef(handleNewSession);
  handleNewSessionRef.current = handleNewSession;

  // Global keyboard shortcuts (Command Palette, Search, Sidebar, Studio, Outline, New Chat, Settings, Cheatsheet)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = (e.target instanceof HTMLElement ? e.target : document.activeElement) as HTMLElement | null;
      const isEditableTarget = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            target.closest('.cm-content'))
      );
      const otherModalOpen =
        settingsOpen ||
        paletteOpen ||
        memoryOpen ||
        skillsOpen ||
        backupOpen ||
        changelogOpen ||
        projectModalState.open ||
        Boolean(activeDiffModalMessage);

      const action = matchGlobalShortcut(e, {
        isEditableTarget,
        modalOpen: otherModalOpen,
        shortcutsOpen,
        isVoiceView: activeView === 'voice',
      });
      if (!action) return;

      e.preventDefault();
      switch (action) {
        case 'command_palette':
          setPaletteOpen((v) => !v);
          break;
        case 'in_chat_search':
          setActiveView('chat');
          setInChatSearchOpen(true);
          window.setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
          break;
        case 'shortcuts_help':
          setShortcutsOpen((v) => !v);
          break;
        case 'toggle_sidebar':
          setSidebarOpen((v) => !v);
          break;
        case 'open_settings':
          setSettingsInitialSection(undefined);
          setSettingsOpen(true);
          break;
        case 'toggle_studio':
          handleToggleStudioPane();
          break;
        case 'toggle_outline':
          setActiveView('chat');
          setOutlinePinned((v) => !v);
          break;
        case 'new_session':
          handleNewSessionRef.current();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    settingsOpen,
    paletteOpen,
    memoryOpen,
    skillsOpen,
    backupOpen,
    changelogOpen,
    projectModalState.open,
    activeDiffModalMessage,
    shortcutsOpen,
    activeView,
    handleToggleStudioPane,
  ]);

  const messageCallbacks = useStableCallbacks({
    onOpenArtifact: handleOpenArtifact,
    onOpenArtifactById: handleOpenArtifactById,
    onOpenFile: handleOpenFileOp,
    onOpenFilePath: handleOpenFilePath,
    onOpenCodeInStudio: handleOpenCodeInStudio,
    onApplyFile: (fileOp: ParsedFileOp) => {
      handleUpsertFile(fileOp.path, fileOp.content, 'model');
      setSelectedFilePath(normalizeFilePath(fileOp.path));
    },
    onApplyPatch: handleApplyPatch,
    onFixPatchFailure: handleFixPatchFailure,
    onRevertFile: handleRevertFile,
    onRevertArtifactPatch: handleRevertArtifactPatch,
    onApproveCommand: handleApproveCommand,
    onAnswerClarification: handleAnswerClarification,
    onApprovePlan: handleApprovePlan,
    onRequestPlanChanges: handleRequestPlanChanges,
    onEditAndRegenerate: handleEditAndRegenerate,
    onRegenerateMessage: handleRegenerateAssistant,
    onForkFromMessage: handleForkFromMessage,
    onQuoteSelection: handleQuoteSelection,
    onInspectTurnDiff: (messageId: string) => setDiffModalMessageId(messageId),
    onRevertTurnWorkspace: handleRevertTurnWorkspace,
    onOpenMemory: () => setMemoryOpen(true),
    onSwitchVersion: handleSwitchMessageVersion,
    onSelectFollowUp: (question: string) => void handleSubmit(question),
    onToggleSpeakMessage: ttsSupported ? handleToggleSpeakMessage : undefined,
    onRunPythonCode: handleRunPythonCodeBlock,
    onOpenSettings: () => setSettingsOpen(true),
    onCompactAndRetry: handleCompactAndRetry,
    onEditImage: handleEditImageInComposer,
  });

  const totalLibraryCount = useMemo(() => {
    const artifactTotal = sessions.reduce(
      (sum, s) => sum + Object.keys(s.artifactVersions || {}).length,
      0
    );
    const imageTotal = collectLibraryImages(sessions).length;
    return artifactTotal + imageTotal;
  }, [sessions]);

  const workspaceFileCount = Object.keys(activeSession.files).length;
  const lastSessionMessage = activeSession.messages[activeSession.messages.length - 1];
  const latestAssistantHasFollowUps = Boolean(
    lastSessionMessage &&
      lastSessionMessage.role === 'assistant' &&
      !isStreaming &&
      lastSessionMessage.followUps &&
      lastSessionMessage.followUps.length > 0
  );
  const activeClarification = useMemo(
    () => findActiveClarificationStep(activeSession.messages, isStreaming),
    [activeSession.messages, isStreaming]
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[var(--surface-canvas)] text-[var(--ink-primary)] transition-colors duration-200">
      {/* Mobile backdrop when sidebar drawer is open */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:hidden"
        />
      )}

      {/* Left Collapsible Sessions Sidebar */}
      {sidebarOpen && (
        <aside className="fixed inset-y-0 left-0 z-40 lg:static w-[264px] shrink-0 border-r border-zinc-200/80 dark:border-white/[0.06] bg-[var(--surface-sidebar)] flex flex-col transition-colors duration-200">
          <div className="h-14 px-3.5 flex items-center justify-between gap-2 shrink-0">
            <span className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0 pl-1">
              Foundry
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                data-testid="sidebar-voice-chat-btn"
                onClick={handleToggleVoiceChat}
                aria-pressed={activeView === 'voice'}
                aria-label={activeView === 'voice' ? 'Exit voice chat' : 'Open voice chat'}
                title={activeView === 'voice' ? 'Return to text chat' : 'Voice chat'}
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg transition-all duration-200 shrink-0 cursor-pointer ${
                  activeView === 'voice'
                    ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                    : 'text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]'
                }`}
              >
                <AudioLines className="w-4 h-4" />
              </button>
              <button
                type="button"
                data-testid="new-incognito-btn"
                onClick={handleToggleIncognito}
                aria-pressed={Boolean(activeSession.incognito)}
                aria-label={activeSession.incognito ? 'Exit incognito chat' : 'Toggle incognito chat'}
                title={
                  activeSession.incognito
                    ? 'Exit incognito chat'
                    : 'Incognito chat (not saved to history or memory)'
                }
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg transition-all duration-200 shrink-0 ${
                  activeSession.incognito
                    ? 'bg-violet-500/20 text-violet-600 dark:text-violet-400 ring-1 ring-violet-500/40 animate-incognito-pop'
                    : 'text-zinc-500 hover:text-violet-600 dark:text-zinc-400 dark:hover:text-violet-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.07]'
                }`}
              >
                <EyeOff className="w-4 h-4 transition-transform duration-200" />
              </button>
              <button
                type="button"
                onClick={handleNewSession}
                aria-label="New session"
                title="New chat"
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] transition-colors shrink-0"
              >
                <SquarePen className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Sidebar Session Search */}
          <div className="px-3 pb-2 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={sessionSearchQuery}
                onChange={(e) => setSessionSearchQuery(e.target.value)}
                data-testid="sidebar-session-search"
                aria-label="Search sessions, files, and artifacts"
                placeholder="Search chats..."
                className="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl border border-transparent bg-zinc-200/60 dark:bg-white/[0.04] hover:bg-zinc-200/80 dark:hover:bg-white/[0.06] text-zinc-800 dark:text-zinc-200 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:bg-[var(--surface-card)] focus:border-zinc-300 dark:focus:border-white/[0.12] transition-colors"
              />
              {sessionSearchQuery && (
                <button
                  type="button"
                  onClick={() => setSessionSearchQuery('')}
                  aria-label="Clear session search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-100"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4">
            {/* Projects Section */}
            <div data-testid="sidebar-projects-section" className="space-y-0.5">
              <div className="px-2 py-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <FolderKanban className="w-3 h-3" />
                  Projects
                </span>
                <button
                  type="button"
                  data-testid="sidebar-new-project-btn"
                  onClick={() => setProjectModalState({ open: true, project: null })}
                  aria-label="Create new project"
                  title="New project"
                  className="p-0.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              {projects.length > 0 ? (
                <>
                  <button
                    type="button"
                    data-testid="sidebar-project-all"
                    onClick={() => setActiveProjectId(null)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors ${
                      activeProjectId === null
                        ? 'bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-medium'
                        : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <span className="truncate">All Chats</span>
                    <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                      {sessions.length}
                    </span>
                  </button>
                  {projects.map((proj) => {
                    const projSelected = activeProjectId === proj.id;
                    const count = sessions.filter((s) => s.projectId === proj.id).length;
                    return (
                      <div
                        key={proj.id}
                        data-testid={`sidebar-project-${proj.id}`}
                        className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
                          projSelected
                            ? 'bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-900 dark:text-zinc-100 font-medium'
                            : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveProjectId(projSelected ? null : proj.id)}
                          className="flex-1 min-w-0 flex items-center gap-2 text-left text-[12.5px]"
                        >
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              PROJECT_COLOR_DOT_CLASSES[proj.color]
                            }`}
                          />
                          <span className="truncate">{proj.name}</span>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                            {count}
                          </span>
                          <button
                            type="button"
                            data-testid={`sidebar-project-edit-${proj.id}`}
                            onClick={() => setProjectModalState({ open: true, project: proj })}
                            aria-label={`Edit project ${proj.name}`}
                            title="Edit project instructions & files"
                            className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-opacity"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setProjectModalState({ open: true, project: null })}
                  className="w-full px-2.5 py-1.5 rounded-lg text-left text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] transition-colors flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <span className="truncate">New project</span>
                </button>
              )}
            </div>

            {/* Chats List grouped by last-used date */}
            <div className="space-y-3" data-testid="sidebar-chats-list">
              {(sessionSearchQuery.trim() || activeProjectId) && (
                <div className="px-2 pt-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  <span className="truncate">
                    {sessionSearchQuery.trim()
                      ? 'Matching Chats'
                      : projects.find((p) => p.id === activeProjectId)?.name || 'Project Chats'}
                  </span>
                  <span className="font-mono tabular-nums">{filteredSessions.length}</span>
                </div>
              )}
              {filteredSessions.length === 0 ? (
                <div className="px-2.5 py-6 text-center text-xs text-zinc-400 dark:text-zinc-500 space-y-2">
                  <div>
                    {sessionSearchQuery.trim()
                      ? `No chats match "${sessionSearchQuery.trim()}".`
                      : 'No chats in this project yet.'}
                  </div>
                  {sessionSearchQuery.trim() && (
                    <button
                      type="button"
                      data-testid="sidebar-clear-search-btn"
                      onClick={() => setSessionSearchQuery('')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 dark:border-white/[0.1] text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                    >
                      Clear search
                    </button>
                  )}
                </div>
              ) : (
                groupedSessions.map((group) => (
                  <div
                    key={group.key}
                    data-testid={`sidebar-date-group-${group.key}`}
                    className="space-y-0.5"
                  >
                    <div
                      data-testid="sidebar-date-group-label"
                      className="px-2 py-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500"
                    >
                      <span className="truncate">{group.label}</span>
                    </div>
                    {group.items.map(({ session: sess, matchLabel }) => {
                      const isSelected =
                        (activeView === 'chat' || activeView === 'voice') &&
                        sess.id === activeSession.id;
                      const fCount = Object.keys(sess.files).length;
                      const queuedCount = getSessionQueue(promptQueues, sess.id).length;
                      const isEditingSidebar =
                        editingTitleSessionId === sess.id && editingTitleTarget === 'sidebar';
                      const hasMetaSubtitle = Boolean(matchLabel || fCount > 0 || queuedCount > 0);
                      return (
                        <div
                          key={sess.id}
                          data-testid={`sidebar-session-${sess.id}`}
                          className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 transition-colors ${
                            isSelected
                              ? 'bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-950 dark:text-zinc-100'
                              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {isEditingSidebar ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                handleCommitRenameSession();
                              }}
                              className="flex-1 min-w-0 flex items-center gap-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={titleDraft}
                                onChange={(e) => setTitleDraft(e.target.value)}
                                onBlur={handleCommitRenameSession}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    handleCancelRenameSession();
                                  }
                                }}
                                aria-label="Rename session"
                                data-testid="sidebar-rename-input"
                                className="w-full min-w-0 px-1.5 py-0.5 rounded border border-blue-500 bg-[var(--surface-card)] text-xs font-medium text-zinc-900 dark:text-white focus:outline-none"
                              />
                            </form>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (activeSessionRef.current.incognito) {
                                  setSessions((prev) => prev.filter((s) => !s.incognito));
                                  preIncognitoSessionIdRef.current = null;
                                }
                                setActiveSessionId(sess.id);
                                setActiveArtifactId(null);
                                setSelectedFilePath(null);
                                setQuotes([]);
                                setActiveView(
                                  activeViewRef.current === 'voice' && sess.origin === 'voice'
                                    ? 'voice'
                                    : 'chat'
                                );
                                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                                  setSidebarOpen(false);
                                }
                              }}
                              onDoubleClick={() => handleStartRenameSession(sess.id, sess.title, 'sidebar')}
                              className="flex-1 min-w-0 text-left"
                            >
                              <div className="text-[13px] font-medium truncate flex items-center gap-1.5">
                                {sess.incognito && (
                                  <EyeOff
                                    data-testid="session-incognito-icon"
                                    className="w-3.5 h-3.5 text-violet-400 shrink-0"
                                  />
                                )}
                                {!sess.incognito && !activeProjectId && sess.projectId && (() => {
                                  const proj = projects.find((p) => p.id === sess.projectId);
                                  return proj ? (
                                    <span
                                      title={`Project: ${proj.name}`}
                                      className={`w-2 h-2 rounded-full shrink-0 ${
                                        PROJECT_COLOR_DOT_CLASSES[proj.color]
                                      }`}
                                    />
                                  ) : null;
                                })()}
                                {sess.pinned && (
                                  <Pin
                                    data-testid="session-pinned-icon"
                                    className="w-3 h-3 text-blue-400 shrink-0"
                                  />
                                )}
                                {sess.parentSessionId && (
                                  <GitBranch className="w-3 h-3 text-zinc-400 shrink-0" />
                                )}
                                {sess.origin === 'voice' && (
                                  <AudioLines
                                    data-testid="session-voice-icon"
                                    aria-label="Voice chat"
                                    className="w-3 h-3 text-sky-500/80 dark:text-sky-400/80 shrink-0"
                                  />
                                )}
                                <span className="truncate">{sess.title}</span>
                              </div>
                              {hasMetaSubtitle && (
                                <div className="text-[11px] text-zinc-400 dark:text-zinc-500 font-mono tabular-nums mt-0.5 truncate flex items-center gap-1.5">
                                  {matchLabel ? (
                                    <span className="truncate">{matchLabel}</span>
                                  ) : fCount > 0 ? (
                                    <span className="truncate">{fCount} {fCount === 1 ? 'file' : 'files'}</span>
                                  ) : null}
                                  {queuedCount > 0 && (
                                    <span
                                      data-testid="sidebar-session-queued-badge"
                                      className="px-1 py-0 rounded bg-blue-500/15 text-blue-600 dark:text-blue-400 text-[10px] font-medium shrink-0"
                                    >
                                      {queuedCount} queued
                                    </span>
                                  )}
                                </div>
                              )}
                            </button>
                          )}
                          {!isEditingSidebar && (
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                data-testid="session-rename-btn"
                                onClick={() => handleStartRenameSession(sess.id, sess.title, 'sidebar')}
                                aria-label={`Rename ${sess.title}`}
                                title="Rename session"
                                className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 p-1 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 rounded transition-opacity"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                data-testid="session-pin-btn"
                                onClick={() => handleTogglePinSession(sess.id)}
                                aria-label={sess.pinned ? `Unpin ${sess.title}` : `Pin ${sess.title}`}
                                title={sess.pinned ? 'Unpin session' : 'Pin session to top'}
                                className={`p-1 rounded transition-opacity ${
                                  sess.pinned
                                    ? 'text-blue-400 hover:text-zinc-500 opacity-100'
                                    : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 text-zinc-400 hover:text-blue-400'
                                }`}
                              >
                                {sess.pinned ? (
                                  <PinOff className="w-3 h-3" />
                                ) : (
                                  <Pin className="w-3 h-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSession(sess.id)}
                                aria-label={`Delete ${sess.title}`}
                                className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 p-1 text-zinc-400 hover:text-red-400 rounded transition-opacity"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {sessionSearchQuery.trim() && historySearchHits.length > 0 && (
              <div className="space-y-1 pt-2 border-t border-zinc-200/70 dark:border-white/[0.06]" data-testid="sidebar-fts-results">
                <div className="px-2 py-1 flex items-center justify-between text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  <span>Full-Text Matches</span>
                  <span className="font-mono tabular-nums">{historySearchHits.length}</span>
                </div>
                {historySearchHits.map((hit) => (
                  <button
                    key={`${hit.sessionId}-${hit.messageId}`}
                    type="button"
                    onClick={() => {
                      setActiveView('chat');
                      setActiveSessionId(hit.sessionId);
                      setHighlightedMessageId(hit.messageId);
                      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
                      highlightTimerRef.current = window.setTimeout(() => {
                        setHighlightedMessageId(null);
                      }, 2800);
                      window.setTimeout(() => {
                        document
                          .getElementById(`chat-msg-${hit.messageId}`)
                          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }, 120);
                      if (window.innerWidth < 1024) setSidebarOpen(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-zinc-200/50 dark:hover:bg-white/[0.05] transition-colors space-y-0.5"
                  >
                    <div className="text-[11.5px] font-medium text-zinc-700 dark:text-zinc-200 truncate">
                      {hit.sessionTitle}
                    </div>
                    <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400 line-clamp-2 leading-snug">
                      {hit.snippet}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Compact Workspace Nav & Bottom Utility Dock */}
          <div className="p-2.5 border-t border-zinc-200/80 dark:border-white/[0.06] space-y-1 shrink-0">
            <button
              type="button"
              data-testid="sidebar-artifacts-btn"
              onClick={() => {
                setActiveView((v) => (v === 'artifacts' ? 'chat' : 'artifacts'));
                if (window.innerWidth < 1024) setSidebarOpen(false);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeView === 'artifacts'
                  ? 'bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-950 dark:text-white'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
                Library
              </span>
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                {totalLibraryCount}
              </span>
            </button>

            <button
              type="button"
              data-testid="sidebar-routines-btn"
              onClick={() => {
                if (activeView !== 'routines') {
                  handleMarkRoutinesRead();
                  setActiveView('routines');
                } else {
                  setActiveView('chat');
                }
                if (window.innerWidth < 1024) setSidebarOpen(false);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                activeView === 'routines'
                  ? 'bg-zinc-200/80 dark:bg-white/[0.08] text-zinc-950 dark:text-white'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <CalendarClock className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
                Routines
              </span>
              {unreadRoutineCount > 0 ? (
                <span
                  data-testid="sidebar-routines-unread"
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-blue-600 dark:text-blue-400 tabular-nums"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                  {unreadRoutineCount} new
                </span>
              ) : (
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                  {routines.some((r) => typeof r.queuedAt === 'number')
                    ? `${routines.filter((r) => typeof r.queuedAt === 'number').length} queued`
                    : routines.filter((r) => r.enabled).length}
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="sidebar-skills-btn"
              onClick={() => setSkillsOpen(true)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <BookMarked className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
                Skills
              </span>
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                {skills.filter((s) => s.enabled).length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMemoryOpen(true)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <Brain className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
                Memory
              </span>
              <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                {activeSessionMemories.length}
              </span>
            </button>

            <div className="pt-1.5 mt-1 border-t border-zinc-200/70 dark:border-white/[0.06] flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="flex-1 min-w-0 inline-flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.05] transition-colors text-left"
              >
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    settings.demoMode
                      ? 'bg-amber-400'
                      : connectionStatus.ok
                      ? 'bg-emerald-400'
                      : 'bg-zinc-500'
                  }`}
                />
                <span className="truncate" data-testid="sidebar-provider-status">
                  {settings.demoMode
                    ? 'Demo Mode'
                    : settings.provider === 'cloud' && settings.cloudProvidersEnabled
                    ? `${CLOUD_PROVIDER_LABELS[settings.cloudProvider || 'gemini'].shortLabel} ${
                        connectionStatus.ok ? 'Online' : 'Offline'
                      }`
                    : settings.provider === 'openai'
                    ? connectionStatus.ok
                      ? 'OpenAI Online'
                      : 'OpenAI Offline'
                    : connectionStatus.ok
                    ? 'Ollama Online'
                    : 'Ollama Offline'}
                </span>
              </button>

              <button
                type="button"
                data-testid="sidebar-backup-btn"
                onClick={() => setBackupOpen(true)}
                aria-label="Backup and restore"
                title="Backup & Restore"
                className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0"
              >
                <HardDriveDownload className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="sidebar-shortcuts-btn"
                onClick={() => setShortcutsOpen(true)}
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts (Cmd/Ctrl+/ or ?)"
                className="p-1.5 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0"
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>

              <ThemePresetPopover
                theme={theme}
                themePreference={themePreference}
                preset={themePreset}
                onChangeTheme={(next) => setThemePreference(next)}
                onChangeThemePreference={setThemePreference}
                onChangePreset={setThemePreset}
              />
            </div>

            <button
              type="button"
              data-testid="sidebar-version-btn"
              onClick={() => setChangelogOpen(true)}
              aria-label={
                releasesState.updateAvailable && releasesState.latestVersion
                  ? `Foundry ${formatVersionTag(releasesState.currentVersion)} — Update available: ${formatVersionTag(releasesState.latestVersion)}`
                  : `Foundry ${formatVersionTag(releasesState.currentVersion)} — Open changelog and releases`
              }
              title={
                releasesState.updateAvailable && releasesState.latestVersion
                  ? `Update available (${formatVersionTag(releasesState.latestVersion)}) · Click for changelog`
                  : `Foundry ${formatVersionTag(releasesState.currentVersion)} · View mtb-coding/foundry-ai releases`
              }
              className="group w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04] transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <History className="w-3 h-3 text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-600 dark:group-hover:text-zinc-300 shrink-0 transition-colors" />
                <span className="font-mono tabular-nums truncate">
                  {formatVersionTag(releasesState.currentVersion)}
                </span>
              </span>
              {releasesState.updateAvailable && releasesState.latestVersion ? (
                <span
                  data-testid="sidebar-update-badge"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400 shrink-0 tabular-nums"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                  <span>{formatVersionTag(releasesState.latestVersion)}</span>
                </span>
              ) : (
                <span className="text-[10.5px] text-zinc-400 dark:text-zinc-500 group-hover:text-zinc-600 dark:group-hover:text-zinc-300 shrink-0 transition-colors">
                  Changelog
                </span>
              )}
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (airy 3-zone header) */}
        <header
          className={`relative z-30 h-14 shrink-0 px-4 sm:px-5 bg-[var(--surface-canvas)]/85 backdrop-blur-md flex items-center justify-between gap-4 border-b transition-colors ${
            (layoutMode === 'chat' && activeView === 'chat' && activeSession.messages.length === 0) ||
            (activeView === 'voice' && activeSession.messages.length === 0)
              ? 'border-transparent'
              : 'border-zinc-200/70 dark:border-white/[0.06]'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle sessions sidebar"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] transition-colors"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            {!sidebarOpen && (
              <>
                <span className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0">
                  Foundry
                </span>
                <button
                  type="button"
                  data-testid="header-voice-chat-toggle"
                  onClick={handleToggleVoiceChat}
                  aria-pressed={activeView === 'voice'}
                  aria-label={activeView === 'voice' ? 'Exit voice chat' : 'Open voice chat'}
                  title={activeView === 'voice' ? 'Return to text chat' : 'Voice chat'}
                  className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-all duration-200 shrink-0 cursor-pointer ${
                    activeView === 'voice'
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                      : 'text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <AudioLines className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="header-incognito-toggle"
                  onClick={handleToggleIncognito}
                  aria-pressed={Boolean(activeSession.incognito)}
                  aria-label={activeSession.incognito ? 'Exit incognito chat' : 'Toggle incognito chat'}
                  title={
                    activeSession.incognito
                      ? 'Exit incognito chat'
                      : 'Incognito chat (not saved to history or memory)'
                  }
                  className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-all duration-200 shrink-0 ${
                    activeSession.incognito
                      ? 'bg-violet-500/20 text-violet-600 dark:text-violet-400 ring-1 ring-violet-500/40 animate-incognito-pop'
                      : 'text-zinc-500 hover:text-violet-600 dark:text-zinc-400 dark:hover:text-violet-300 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {activeView === 'routines' ? (
              <span className="text-sm font-medium text-zinc-700 dark:text-zinc-200 truncate max-w-[140px] sm:max-w-[260px]">
                Scheduled Routines
              </span>
            ) : activeView === 'artifacts' ? (
              <span className="text-sm font-medium text-zinc-700 dark:text-zinc-200 truncate">
                Library
              </span>
            ) : activeView === 'voice' ? (
              <span className="text-sm font-medium text-zinc-700 dark:text-zinc-200 truncate">
                Voice Chat
              </span>
            ) : activeSession.incognito ? (
              <span
                data-testid="header-incognito-label"
                className="text-[14.5px] font-medium tracking-[-0.01em] text-violet-600 dark:text-violet-400 select-none"
              >
                Incognito
              </span>
            ) : editingTitleSessionId === activeSession.id && editingTitleTarget === 'header' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleCommitRenameSession();
                }}
                className="flex items-center gap-1 min-w-0"
              >
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      handleCancelRenameSession();
                    }
                  }}
                  aria-label="Edit session title"
                  data-testid="header-rename-input"
                  className="w-44 sm:w-64 px-2 py-0.5 rounded-md border border-blue-500 bg-[var(--surface-panel)] text-sm font-medium text-zinc-900 dark:text-white focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Save session title"
                  data-testid="header-rename-save"
                  className="p-1 rounded-md text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCancelRenameSession}
                  aria-label="Cancel renaming"
                  className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <div className="group flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  data-testid="header-session-title"
                  onClick={() =>
                    handleStartRenameSession(activeSession.id, activeSession.title, 'header')
                  }
                  title="Click to rename session"
                  className="text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:text-zinc-950 dark:hover:text-white truncate max-w-[160px] sm:max-w-[260px] text-left transition-colors"
                >
                  {activeSession.title}
                </button>
                <button
                  type="button"
                  data-testid="header-rename-btn"
                  onClick={() =>
                    handleStartRenameSession(activeSession.id, activeSession.title, 'header')
                  }
                  aria-label="Rename active session"
                  title="Rename session"
                  className="p-1 rounded-md text-zinc-400 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-all shrink-0"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                {activeSession.messages.some((m) => m.role === 'user') && (
                  <button
                    type="button"
                    data-testid="regenerate-title-btn"
                    disabled={regeneratingTitleSessionId === activeSession.id}
                    onClick={() => void handleRegenerateSessionTitle(activeSession.id)}
                    aria-label="Regenerate session title"
                    title="Auto-generate title from conversation"
                    className={`p-1 rounded-md text-zinc-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-all shrink-0 ${
                      regeneratingTitleSessionId === activeSession.id
                        ? 'opacity-100 text-blue-500'
                        : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100'
                    }`}
                  >
                    {regeneratingTitleSessionId === activeSession.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                  </button>
                )}
                {!activeSession.incognito && projects.length > 0 && (
                  <select
                    aria-label="Assign session to project"
                    data-testid="header-project-select"
                    value={activeSession.projectId || ''}
                    onChange={(e) =>
                      handleAssignSessionProject(activeSession.id, e.target.value || undefined)
                    }
                    className="hidden xl:block text-[11px] bg-zinc-200/60 dark:bg-white/[0.05] border border-transparent hover:border-zinc-300 dark:hover:border-white/[0.1] rounded-lg px-2 py-1 text-zinc-600 dark:text-zinc-300 max-w-[130px] truncate focus:outline-none focus:border-blue-500"
                  >
                    <option value="" className="bg-[var(--surface-panel)]">
                      No Project
                    </option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id} className="bg-[var(--surface-panel)]">
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>

          {/* Center: Layout Mode Switcher (Desktop) & Mobile View Switcher (Chat view only) */}
          {activeView === 'chat' ? (
            <div className="flex items-center gap-2 shrink-0">
              <div className="hidden lg:inline-flex items-center p-0.5 rounded-xl bg-zinc-200/60 dark:bg-white/[0.04] border border-zinc-200/60 dark:border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => {
                    setLayoutMode('chat');
                    setMobileTab('chat');
                  }}
                  aria-pressed={layoutMode === 'chat'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    layoutMode === 'chat'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode('split')}
                  aria-pressed={layoutMode === 'split'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    layoutMode === 'split'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  Split
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLayoutMode('studio');
                    setMobileTab('studio');
                  }}
                  aria-pressed={layoutMode === 'studio'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    layoutMode === 'studio'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  Studio
                </button>
              </div>

              <div className="inline-flex lg:hidden items-center p-0.5 rounded-xl bg-zinc-200/60 dark:bg-white/[0.04] border border-zinc-200/60 dark:border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => setMobileTab('chat')}
                  className={`px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 ${
                    mobileTab === 'chat'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => setMobileTab('studio')}
                  className={`px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 ${
                    mobileTab === 'studio'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  Studio
                </button>
              </div>
            </div>
          ) : (
            <div />
          )}

          {/* Right: Repo Rules Badge, In-Chat Search, Turn Jump List & Engine Settings */}
          <div className="flex items-center gap-1.5 shrink-0">
            {activeView === 'chat' && activeRepoRules.length > 0 && (
              <button
                type="button"
                data-testid="repo-rules-badge"
                onClick={() => {
                  const first = activeRepoRules[0];
                  if (first && activeSession.files[first.path]) {
                    setSelectedFilePath(first.path);
                  }
                  setStudioTab('files');
                  if (layoutMode === 'chat') setLayoutMode('split');
                  setMobileTab('studio');
                }}
                title={`Auto-loaded repo instructions: ${activeRepoRules.map((r) => r.path).join(', ')}`}
                className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-mono text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/15 transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3 h-3 shrink-0" />
                <span>
                  {activeRepoRules.length === 1
                    ? activeRepoRules[0].path
                    : `${activeRepoRules.length} repo rules`}
                </span>
              </button>
            )}

            {activeView === 'chat' && activeSession.messages.length > 0 && (
              <button
                type="button"
                data-testid="in-chat-search-btn"
                onClick={() => {
                  setInChatSearchOpen((prev) => {
                    const next = !prev;
                    if (next) {
                      window.setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
                    }
                    return next;
                  });
                }}
                aria-label="Search messages in this chat"
                title="Search in chat (Cmd+Shift+F)"
                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  inChatSearchOpen
                    ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-950 dark:text-white'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
              </button>
            )}

            {activeView === 'chat' && conversationOutline.length >= 2 && (
              <button
                type="button"
                data-testid="header-outline-toggle"
                aria-pressed={outlinePinned}
                aria-label={outlinePinned ? 'Unpin conversation outline' : 'Pin conversation outline'}
                title="Toggle Conversation Outline (Cmd/Ctrl+Shift+O)"
                onClick={() => setOutlinePinned((v) => !v)}
                className={`inline-flex items-center justify-center p-1.5 rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  outlinePinned
                    ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50 ring-1 ring-[var(--accent-border)]'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
              </button>
            )}

            {activeView === 'chat' && userTurns.length > 0 && (
              <div ref={turnJumpRef} className="relative">
                <button
                  type="button"
                  data-testid="turn-jump-btn"
                  aria-expanded={turnJumpOpen}
                  aria-haspopup="menu"
                  onClick={() => setTurnJumpOpen((v) => !v)}
                  title="Quick jump to any conversation turn"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    turnJumpOpen
                      ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-950 dark:text-white'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <ListTree className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Turns</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-75">
                    ({userTurns.length})
                  </span>
                </button>

                {turnJumpOpen && (
                  <div
                    role="menu"
                    data-testid="turn-jump-menu"
                    className="absolute right-0 top-full mt-2 w-80 max-w-[88vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/20 dark:shadow-black/60 py-1.5 z-40"
                  >
                    <div className="px-3.5 py-2 flex items-center justify-between border-b border-zinc-200/70 dark:border-white/[0.07]">
                      <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
                        Conversation Turns
                      </span>
                      <span className="text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums">
                        {userTurns.length} {userTurns.length === 1 ? 'prompt' : 'prompts'}
                      </span>
                    </div>
                    {userTurns.length >= 5 && (
                      <div className="px-2.5 pt-2 pb-1">
                        <input
                          type="text"
                          value={turnJumpQuery}
                          onChange={(e) => setTurnJumpQuery(e.target.value)}
                          placeholder="Filter turns..."
                          aria-label="Filter conversation turns"
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-canvas)] text-zinc-800 dark:text-zinc-200 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    )}
                    <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                      {userTurns
                        .map((turn, turnIdx) => ({ turn, turnIdx }))
                        .filter(({ turn }) =>
                          turnJumpQuery.trim()
                            ? turn.content
                                .toLowerCase()
                                .includes(turnJumpQuery.trim().toLowerCase())
                            : true
                        )
                        .map(({ turn, turnIdx }) => {
                          const preview =
                            turn.content.replace(/\s+/g, ' ').trim() || '(Attachment prompt)';
                          return (
                            <button
                              key={turn.id}
                              type="button"
                              role="menuitem"
                              data-testid="turn-jump-item"
                              onClick={() => handleJumpToTurn(turn.id)}
                              className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.06] text-xs text-zinc-700 dark:text-zinc-200 hover:text-zinc-950 dark:hover:text-white flex items-start gap-2 transition-colors"
                            >
                              <span className="font-mono text-[10.5px] text-zinc-400 dark:text-zinc-500 tabular-nums mt-0.5 shrink-0 w-5">
                                {turnIdx + 1}.
                              </span>
                              <span className="line-clamp-2 leading-snug min-w-0 flex-1">
                                {preview}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeView === 'chat' && activeSession.messages.length > 0 && (
              <div ref={exportChatMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="header-export-chat-btn"
                  aria-expanded={exportChatMenuOpen}
                  aria-haspopup="menu"
                  aria-label="Export conversation"
                  title="Export conversation (Markdown, Plain Text, or PDF)"
                  disabled={exportingChatFormat !== null}
                  onClick={() => {
                    setTurnJumpOpen(false);
                    setExportChatMenuOpen((v) => !v);
                  }}
                  className={`inline-flex items-center justify-center p-1.5 rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                    exportChatMenuOpen
                      ? 'bg-[var(--accent-soft)] text-zinc-950 dark:text-zinc-50 ring-1 ring-[var(--accent-border)]'
                      : exportedChatToast
                      ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {exportingChatFormat !== null ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : exportedChatToast !== null ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <FileDown className="w-3.5 h-3.5" />
                  )}
                </button>

                {exportChatMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Export conversation"
                    data-testid="conversation-export-menu"
                    className="absolute right-0 top-full mt-2 w-60 max-w-[88vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] shadow-2xl shadow-black/20 dark:shadow-black/60 py-1.5 z-40"
                  >
                    <div className="px-3.5 py-2 flex items-center justify-between gap-2 border-b border-zinc-200/70 dark:border-white/[0.07]">
                      <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
                        Export Conversation
                      </span>
                      <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                        {hasActiveBranchedTurns
                          ? 'active branch'
                          : `${userTurns.length} ${userTurns.length === 1 ? 'turn' : 'turns'}`}
                      </span>
                    </div>
                    <div className="p-1.5 space-y-0.5">
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="export-chat-md-btn"
                        onClick={() => void handleExportConversation('md')}
                        className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-start gap-2.5 transition-colors cursor-pointer"
                      >
                        <FileCode2 className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100">
                            Markdown (.md)
                          </div>
                          <div className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                            Formatted prose, code &amp; sources
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="export-chat-txt-btn"
                        onClick={() => void handleExportConversation('txt')}
                        className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-start gap-2.5 transition-colors cursor-pointer"
                      >
                        <FileText className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100">
                            Plain Text (.txt)
                          </div>
                          <div className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                            Clean unformatted transcript
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="export-chat-pdf-btn"
                        onClick={() => void handleExportConversation('pdf')}
                        className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-zinc-100 dark:hover:bg-white/[0.06] flex items-start gap-2.5 transition-colors cursor-pointer"
                      >
                        <FileDown className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100">
                            PDF Document (.pdf)
                          </div>
                          <div className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                            Paginated printable layout
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Engine Settings"
              title="Engine Settings"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] whitespace-nowrap shrink-0 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Settings</span>
            </button>
          </div>
        </header>

        {activeView === 'routines' ? (
          <LazyPanel key="routines" name="Routines" open>
            <RoutinesView
              routines={routines}
              runs={routineRuns}
              runningRoutineIds={runningRoutineIds}
              models={chatModels}
              activeModel={activeModel}
              sessions={sessions.map((s) => ({
                id: s.id,
                title: s.title,
                fileCount: Object.keys(s.files).length,
              }))}
              activeSessionId={activeSession.id}
              demoMode={settings.demoMode}
              ollamaOnline={connectionStatus.ok}
              checkingConnection={connectionStatus.checking}
              onCheckConnection={() => testOllamaConnection(false)}
              onOpenSettings={() => setSettingsOpen(true)}
              onBackToChat={() => setActiveView('chat')}
              onSaveRoutine={handleSaveRoutineFromView}
              onToggleRoutine={handleToggleRoutine}
              onDeleteRoutine={handleDeleteRoutine}
              onRunNow={handleRunRoutineNow}
              onCancelQueued={handleCancelQueuedRoutine}
              onClearRuns={handleClearRoutineRuns}
              onContinueInChat={handleContinueRoutineInChat}
              unreadRunCount={unreadRoutineCount}
              lastSeenAt={routineLastSeenAt}
              notificationsEnabled={routineNotificationsEnabled}
              onToggleNotifications={handleToggleRoutineNotifications}
              onMarkAllRead={handleMarkRoutinesRead}
            />
          </LazyPanel>
        ) : activeView === 'artifacts' ? (
          <LazyPanel key="artifacts" name="Library" open>
            <ArtifactsLibraryView
              sessions={sessions}
              activeSessionId={activeSession.id}
              onOpenArtifact={handleOpenArtifactFromLibrary}
              onDeleteArtifact={handleDeleteLibraryArtifact}
              onPinArtifact={handleTogglePinLibraryArtifact}
              onRenameArtifact={handleRenameLibraryArtifact}
              onOpenImageMessage={handleOpenImageMessageFromLibrary}
              onEditImage={handleEditImageInComposer}
              onBackToChat={() => setActiveView('chat')}
            />
          </LazyPanel>
        ) : activeView === 'voice' ? (
          <LazyPanel key="voice" name="Voice chat" open>
            <VoiceChatView
              models={chatModels}
              activeModel={activeModel}
              onSelectModel={(model) =>
                updateActiveSession((sess) => ({ ...sess, model }))
              }
              demoMode={settings.demoMode}
              isStreaming={isStreaming}
              messages={activeSession.messages}
              isSavedInHistory={!activeSession.incognito}
              shortcutsDisabled={
                settingsOpen ||
                paletteOpen ||
                shortcutsOpen ||
                memoryOpen ||
                skillsOpen ||
                backupOpen ||
                changelogOpen ||
                projectModalState.open ||
                Boolean(activeDiffModalMessage) ||
                Boolean(pendingRoutingChoice) ||
                Boolean(activeClarification)
              }
              pendingInteractionOverlay={(() => {
                const pendingToolApprovals = activeSession.messages
                  .flatMap((m) => m.agentSteps || [])
                  .filter((s) => s.status === 'awaiting_approval');
                if (
                  !pendingRoutingChoice &&
                  !activeClarification &&
                  pendingToolApprovals.length === 0
                ) {
                  return null;
                }
                return (
                  <div className="space-y-2" data-testid="voice-pending-interaction">
                    {pendingRoutingChoice && (
                      <RoutingDisambiguationCard
                        outcome={pendingRoutingChoice.outcome}
                        activeModel={pendingRoutingChoice.activeModel}
                        onSelectContender={(contender) => resolvePendingRoutingChoice(contender)}
                        onUseDefault={() => resolvePendingRoutingChoice('default')}
                        onCancel={() => resolvePendingRoutingChoice('cancel')}
                      />
                    )}
                    {activeClarification && (
                      <AskUserCard
                        stepId={activeClarification.stepId}
                        title={activeClarification.title}
                        questions={activeClarification.questions}
                        onSubmitAnswers={handleAnswerClarification}
                      />
                    )}
                    {pendingToolApprovals.map((step) => (
                      <div
                        key={step.id}
                        role="alert"
                        data-testid="voice-tool-approval-card"
                        className="rounded-2xl border border-amber-500/35 bg-[var(--surface-panel)]/95 backdrop-blur-md shadow-xl p-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                            Approval required · {step.name}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300 truncate">
                            {typeof step.arguments?.command === 'string'
                              ? step.arguments.command
                              : typeof step.arguments?.path === 'string'
                              ? step.arguments.path
                              : typeof step.arguments?.url === 'string'
                              ? step.arguments.url
                              : typeof step.arguments?.query === 'string'
                              ? step.arguments.query
                              : Object.keys(step.arguments || {}).length > 0
                              ? JSON.stringify(step.arguments)
                              : 'Confirm tool execution to continue voice turn'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleApproveCommand(step.id, true)}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveCommand(step.id, false)}
                            className="px-2.5 py-1 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.12] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            Deny
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveView('chat')}
                            className="px-2 py-1 rounded-lg text-[11px] text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                          >
                            Open in chat
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
              voiceSettings={settings.voice}
              onUpdateVoiceSettings={(patch) =>
                setSettings((prev) => ({
                  ...prev,
                  voice: {
                    ...resolveVoiceSettings(prev.voice),
                    ...patch,
                  },
                }))
              }
              onOpenVoiceSettings={() => {
                setSettingsInitialSection('settings-sec-voice');
                setSettingsOpen(true);
              }}
              onSendVoiceTurn={handleVoiceChatTurn}
              onEditVoiceMessage={handleEditVoiceMessage}
              onStopGeneration={handleStop}
              onNewVoiceChat={handleNewVoiceSession}
              onSaveToHistory={handleSaveVoiceToHistory}
              onOpenInTextChat={handleToggleVoiceChat}
            />
          </LazyPanel>
        ) : (
          /* Split Workbench Body */
          <div ref={workspaceRef} className="flex-1 min-h-0 flex relative">
          {isResizing && (
            <div
              aria-hidden="true"
              data-testid="split-resize-overlay"
              className="fixed inset-0 z-40 cursor-col-resize select-none bg-transparent"
            />
          )}
          {/* Chat Pane */}
          <main
            style={
              layoutMode === 'split'
                ? ({ '--split-pct': `${splitPercent}%` } as React.CSSProperties)
                : undefined
            }
            className={`relative h-full flex-col min-w-0 ${
              getWorkspacePaneClasses(layoutMode, mobileTab).chatClass
            } ${isResizing ? 'pointer-events-none select-none' : ''}`}
          >
            {/* Floating In-Chat Search Bar */}
            {inChatSearchOpen && (
              <div
                data-testid="in-chat-search-bar"
                className="shrink-0 px-4 sm:px-8 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)]/95 backdrop-blur-sm z-20"
              >
                <div className="max-w-[780px] mx-auto flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <input
                    ref={inChatSearchInputRef}
                    type="text"
                    data-testid="in-chat-search-input"
                    value={inChatSearchQuery}
                    onChange={(e) => {
                      const nextQ = e.target.value;
                      setInChatSearchQuery(nextQ);
                      setInChatSearchIdx(0);
                      const hits = findInChatMatches(activeSession.messages, nextQ);
                      if (hits.length > 0) {
                        handleJumpToTurn(hits[0].messageId);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setInChatSearchOpen(false);
                      } else if (e.key === 'Enter' && inChatMatches.length > 0) {
                        e.preventDefault();
                        const delta = e.shiftKey ? -1 : 1;
                        const nextIdx =
                          (inChatSearchIdx + delta + inChatMatches.length) % inChatMatches.length;
                        setInChatSearchIdx(nextIdx);
                        handleJumpToTurn(inChatMatches[nextIdx].messageId);
                      }
                    }}
                    placeholder="Find in this conversation..."
                    aria-label="Find in this conversation"
                    className="flex-1 min-w-0 bg-transparent text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none"
                  />
                  <span
                    data-testid="in-chat-search-count"
                    className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0"
                  >
                    {inChatSearchQuery.trim()
                      ? inChatMatches.length > 0
                        ? `${Math.min(inChatSearchIdx + 1, inChatMatches.length)} / ${inChatMatches.length}`
                        : '0 / 0'
                      : ''}
                  </span>
                  <button
                    type="button"
                    data-testid="in-chat-search-prev"
                    disabled={inChatMatches.length === 0}
                    onClick={() => {
                      if (inChatMatches.length === 0) return;
                      const nextIdx =
                        (inChatSearchIdx - 1 + inChatMatches.length) % inChatMatches.length;
                      setInChatSearchIdx(nextIdx);
                      handleJumpToTurn(inChatMatches[nextIdx].messageId);
                    }}
                    aria-label="Previous match"
                    className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-30"
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-testid="in-chat-search-next"
                    disabled={inChatMatches.length === 0}
                    onClick={() => {
                      if (inChatMatches.length === 0) return;
                      const nextIdx = (inChatSearchIdx + 1) % inChatMatches.length;
                      setInChatSearchIdx(nextIdx);
                      handleJumpToTurn(inChatMatches[nextIdx].messageId);
                    }}
                    aria-label="Next match"
                    className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-30"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setInChatSearchOpen(false)}
                    aria-label="Close search"
                    className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 flex min-w-0 relative">
              <div className="flex-1 min-w-0 flex flex-col relative">
                <div
                  aria-hidden="true"
                  data-testid="studio-ambient-bg"
                  className="studio-ambient-bg"
                />
                <div
                  ref={chatScrollRef}
              onWheel={(e) => {
                if (e.deltaY < 0) {
                  autoFollowRef.current = false;
                  programmaticScrollRef.current = false;
                }
              }}
              onTouchStart={(e) => {
                touchStartYRef.current = e.touches[0]?.clientY ?? null;
              }}
              onTouchMove={(e) => {
                const startY = touchStartYRef.current;
                const currY = e.touches[0]?.clientY;
                if (startY !== null && typeof currY === 'number' && currY > startY + 6) {
                  autoFollowRef.current = false;
                  programmaticScrollRef.current = false;
                }
              }}
              onTouchEnd={() => {
                touchStartYRef.current = null;
              }}
              onScroll={(e) => {
                const el = e.currentTarget;
                const next = computeScrollFollowState({
                  scrollTop: el.scrollTop,
                  prevScrollTop: lastScrollTopRef.current,
                  clientHeight: el.clientHeight,
                  scrollHeight: el.scrollHeight,
                  wasAutoFollowing: autoFollowRef.current,
                  isProgrammaticScroll: programmaticScrollRef.current,
                });
                lastScrollTopRef.current = el.scrollTop;
                autoFollowRef.current = next.autoFollow;
                setUserScrolledUp(next.showJumpButton);
              }}
              className="relative flex-1 overflow-y-auto px-4 sm:px-8 py-6"
            >
              {activeSession.messages.length === 0 ? (
                <EmptyChatWelcome
                  incognito={Boolean(activeSession.incognito)}
                  activeProject={activeSessionProject}
                  projectDotClass={
                    activeSessionProject
                      ? PROJECT_COLOR_DOT_CLASSES[activeSessionProject.color]
                      : undefined
                  }
                  agentMode={settings.agentMode}
                  planMode={planMode}
                  deepResearchMode={deepResearchMode}
                  workspaceToolsEnabled={activeSessionWorkspaceToolsEnabled}
                  sessions={sessions}
                  onSelectPrompt={(promptText) => handleSubmit(promptText)}
                  onOpenArtifact={handleOpenArtifactFromLibrary}
                  onOpenLibrary={() => setActiveView('artifacts')}
                />
              ) : (
                <div className="max-w-[780px] mx-auto space-y-8 pb-16">
                  {activeSession.compactedSummary && (
                    <div className="rounded-2xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-card)] px-4 py-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setCompactedBannerExpanded((v) => !v)}
                          className="inline-flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200 hover:text-blue-500"
                        >
                          {compactedBannerExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
                          )}
                          <Archive className="w-3.5 h-3.5 text-zinc-400" />
                          <span>
                            Compacted {activeSession.compactedMessageCount || 0} earlier messages into context summary
                          </span>
                        </button>
                        {confirmCompactReset ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmCompactReset(false);
                                updateActiveSession((sess) => ({
                                  ...sess,
                                  compactedSummary: undefined,
                                  compactedMessageCount: 0,
                                  compactedAt: undefined,
                                }));
                              }}
                              className="px-2 py-0.5 rounded text-[11px] font-medium bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25 transition-colors cursor-pointer"
                            >
                              Confirm reset
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCompactReset(false)}
                              className="text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCompactReset(true)}
                            className="text-[11px] text-zinc-400 hover:text-red-400 shrink-0 cursor-pointer"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      {compactedBannerExpanded && (
                        <pre className="mt-2.5 pt-2.5 border-t border-zinc-200/70 dark:border-white/[0.07] text-[11px] font-mono text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto">
                          {activeSession.compactedSummary}
                        </pre>
                      )}
                    </div>
                  )}

                  {activeSession.messages.map((msg, idx) => {
                    const isLastStreaming =
                      isStreaming && idx === activeSession.messages.length - 1;
                    const isLatestAssistant =
                      msg.role === 'assistant' && idx === activeSession.messages.length - 1;
                    if (
                      pendingRoutingChoice &&
                      isLatestAssistant &&
                      !msg.content &&
                      !(msg.agentSteps && msg.agentSteps.length > 0)
                    ) {
                      return null;
                    }
                    return (
                      <ChatMessageCard
                        key={msg.id}
                        message={msg}
                        theme={theme}
                        isStreaming={isLastStreaming}
                        activeArtifactId={layoutMode !== 'chat' ? currentArtifact?.id || null : null}
                        appliedFiles={messageFiles}
                        appliedArtifacts={messageArtifacts}
                        appliedPatchStatuses={appliedPatchStatuses}
                        requirePatchApproval={settings.requirePatchApproval}
                        availableModels={chatModels}
                        {...messageCallbacks}
                        memoryEnabled={settings.memoryEnabled && !activeSession.incognito}
                        versionInfo={
                          (msg.versionGroupId && versionInfoByGroup[msg.versionGroupId]) || null
                        }
                        isLatestAssistant={isLatestAssistant}
                        highlighted={highlightedMessageId === msg.id}
                        speakingMessageId={speakingMessageId}
                        canCompactContext={contextPlan.messagesToCompact.length > 0}
                        errorProviderContext={{
                          provider: settings.provider || 'ollama',
                          isLlamaCpp: isLlamaCppBackend,
                        }}
                        onStartLlamaCpp={isLlamaCppBackend ? handleQuickStartLlamaCpp : undefined}
                        startingLlamaCpp={startingLlamaCpp}
                        choosingThinking={choosingThinkingMsgId === msg.id}
                      />
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>
              )}
            </div>

            <div className="relative shrink-0 px-4 sm:px-8 pb-3.5 pt-1 transition-colors duration-200">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-[var(--surface-canvas)]/90 backdrop-blur-xs"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-full h-10 bg-gradient-to-t from-[var(--surface-canvas)]/90 to-transparent"
              />
              {userScrolledUp && activeSession.messages.length > 0 && (
                <div className="pointer-events-none absolute right-4 sm:right-6 bottom-full mb-3 z-20">
                  <button
                    type="button"
                    data-testid="scroll-to-bottom-btn"
                    onClick={() => scrollChatToBottom(true)}
                    aria-label="Jump to latest message"
                    className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-elevated)]/95 backdrop-blur-md border border-zinc-200 dark:border-white/[0.14] text-xs font-medium text-zinc-700 dark:text-zinc-200 shadow-lg shadow-black/10 dark:shadow-black/50 hover:bg-[var(--surface-elevated)] transition-all"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>Jump to latest</span>
                  </button>
                </div>
              )}
              <div className="relative max-w-[780px] mx-auto space-y-2.5">
                {pendingRoutingChoice && (
                  <RoutingDisambiguationCard
                    outcome={pendingRoutingChoice.outcome}
                    activeModel={pendingRoutingChoice.activeModel}
                    onSelectContender={(contender) => resolvePendingRoutingChoice(contender)}
                    onUseDefault={() => resolvePendingRoutingChoice('default')}
                    onCancel={() => resolvePendingRoutingChoice('cancel')}
                  />
                )}
                {activeClarification && (
                  <AskUserCard
                    stepId={activeClarification.stepId}
                    title={activeClarification.title}
                    questions={activeClarification.questions}
                    onSubmitAnswers={handleAnswerClarification}
                  />
                )}
                <VibeComposer
                  prompt={prompt}
                  onPromptChange={setPrompt}
                  attachments={attachments}
                  onRemoveAttachment={(id) =>
                    setAttachments((prev) => prev.filter((a) => a.id !== id))
                  }
                  quotes={quotes}
                  onRemoveQuote={(id) =>
                    setQuotes((prev) => prev.filter((q) => q.id !== id))
                  }
                  quoteFocusNonce={quoteFocusNonce}
                  onUploadFiles={handleUploadFiles}
                  workspaceFiles={activeSession.files}
                  onAttachWorkspaceFile={handleAttachWorkspaceFile}
                  models={chatModels}
                  selectedModel={activeModel}
                  onSelectModel={(model) =>
                    updateActiveSession((sess) => ({ ...sess, model }))
                  }
                  isStreaming={isStreaming}
                  onSubmit={handleSubmit}
                  onStop={handleStop}
                  numCtx={settings.numCtx}
                  hasActiveArtifact={Boolean(currentArtifact)}
                  hideRefinements={latestAssistantHasFollowUps}
                  demoMode={settings.demoMode}
                  agentMode={settings.agentMode}
                  onToggleAgentMode={() =>
                    setSettings((prev) => ({ ...prev, agentMode: !prev.agentMode }))
                  }
                  planMode={planMode}
                  onTogglePlanMode={handleTogglePlanMode}
                  deepResearchMode={deepResearchMode}
                  onToggleDeepResearchMode={handleToggleDeepResearchMode}
                  onSelectMode={handleSelectExecutionMode}
                  workspaceToolsEnabled={activeSessionWorkspaceToolsEnabled}
                  onSelectWorkspaceTier={handleSelectWorkspaceTier}
                  contextBudget={activeContextBudget}
                  thinkingSupported={thinkingSupported}
                  thinkingCapability={thinkingCapability}
                  visionSupported={visionSupported}
                  thinkEnabled={settings.thinkEnabled}
                  onToggleThinkEnabled={() =>
                    setSettings((prev) => ({
                      ...prev,
                      autoThink: false,
                      thinkEnabled: !prev.thinkEnabled,
                    }))
                  }
                  thinkingLevel={settings.thinkingLevel ?? 'medium'}
                  onChangeThinkingLevel={(level: ThinkingEffort) =>
                    setSettings((prev) => ({
                      ...prev,
                      autoThink: false,
                      thinkingLevel: level,
                      thinkEnabled: level !== 'off',
                    }))
                  }
                  autoThink={settings.autoThink !== false}
                  onSetAutoThink={(enabled: boolean) =>
                    setSettings((prev) => ({
                      ...prev,
                      autoThink: enabled,
                    }))
                  }
                  onOpenCommandPalette={() => setPaletteOpen(true)}
                  onFetchUrl={handleFetchUrlAttachment}
                  profiles={allProfiles}
                  activeProfileId={activeProfile.id}
                  onSelectProfile={handleSelectProfile}
                  uploadFeedback={uploadFeedback}
                  skills={skills}
                  onOpenSkills={() => setSkillsOpen(true)}
                  autoVerifyEnabled={settings.autoVerifyEnabled}
                  autoVerifyCommand={settings.autoVerifyCommand}
                  onToggleAutoVerify={() => {
                    if (!settings.autoVerifyEnabled && !settings.autoVerifyCommand.trim()) {
                      setSettingsOpen(true);
                      return;
                    }
                    setSettings((prev) => ({
                      ...prev,
                      autoVerifyEnabled: !prev.autoVerifyEnabled,
                    }));
                  }}
                  queuedPrompts={activeQueuedPrompts}
                  queuePaused={Boolean(queuePausedSessions[activeSession.id])}
                  onQueuePrompt={handleQueuePrompt}
                  onSteerPrompt={handleSteerPrompt}
                  onToggleQueuedPromptMode={handleToggleQueuedPromptMode}
                  onRemoveQueuedPrompt={handleRemoveQueuedPrompt}
                  onEditQueuedPrompt={handleEditQueuedPrompt}
                  onMoveQueuedPromptUp={handleMoveQueuedPromptUp}
                  onMoveQueuedPromptDown={handleMoveQueuedPromptDown}
                  onToggleQueuePause={handleToggleQueuePause}
                  onClearQueue={handleClearQueue}
                  onRunNextQueued={handleRunNextQueued}
                  ttsEnabled={ttsAutoRead}
                  isSpeaking={Boolean(speakingMessageId)}
                  ttsSupported={ttsSupported}
                  onToggleTts={handleComposerTtsToggle}
                  voiceSettings={settings.voice}
                  onOpenVoiceChat={handleToggleVoiceChat}
                  canSynthesizeNow={isStreaming && activeTurnDeepResearch}
                  synthesizeNowPending={synthesizeNowRequested}
                  onSynthesizeNow={handleSynthesizeNow}
                  loadedModels={loadedModels}
                  onRefreshLoadedModels={refreshLoadedModels}
                  onUnloadModel={
                    !settings.demoMode && ((settings.provider || 'ollama') === 'ollama' || isLlamaCppBackend)
                      ? handleUnloadModel
                      : undefined
                  }
                  isLlamaOffline={Boolean(
                    isLlamaCppBackend && !connectionStatus.ok && !settings.demoMode
                  )}
                  onStartLlamaCpp={isLlamaCppBackend ? handleQuickStartLlamaCpp : undefined}
                  startingLlamaCpp={startingLlamaCpp}
                />

                {ttsNotice && (
                  <div
                    role="status"
                    aria-live="polite"
                    data-testid="read-aloud-notice"
                    className="mx-2 flex items-center justify-center gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-200"
                  >
                    <span className="truncate">{ttsNotice}</span>
                    <button
                      type="button"
                      onClick={() => setTtsNotice(null)}
                      aria-label="Dismiss voice notice"
                      className="shrink-0 text-amber-700/80 hover:text-amber-950 dark:text-amber-300/80 dark:hover:text-white underline underline-offset-2"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Quiet single-line status micro-footer below composer */}
                <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 px-2 text-[11px] text-zinc-400 dark:text-zinc-500">
                  {settings.demoMode && (
                    <>
                      <span>Simulated demo mode</span>
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(true)}
                        className="text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white underline underline-offset-2 transition-colors"
                      >
                        Connect Ollama
                      </button>
                    </>
                  )}
                  {activeSession.messages.length > 0 && (
                    <>
                      {settings.demoMode && <span aria-hidden="true">·</span>}
                      <span className="font-mono tabular-nums">
                        ~{contextPlan.estimatedTokens.toLocaleString()} / {Math.round(settings.numCtx / 1024)}K tokens
                      </span>
                      {contextPlan.messagesToCompact.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            data-testid="composer-compact-btn"
                            disabled={isStreaming || compacting}
                            onClick={handleCompactContext}
                            className="inline-flex items-center gap-1 hover:text-zinc-800 dark:hover:text-zinc-200 disabled:opacity-40 transition-colors"
                          >
                            <Archive className="w-3 h-3" />
                            {compacting ? 'Compacting...' : 'Compact Context'}
                          </button>
                        </>
                      )}
                      {settings.memoryEnabled &&
                        !activeSession.incognito &&
                        activeSessionMemories.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={() => setMemoryOpen(true)}
                              className="inline-flex items-center gap-1 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
                            >
                              <Brain className="w-3 h-3" />
                              {activeSessionMemories.length}{' '}
                              {activeSessionMemories.length === 1 ? 'memory' : 'memories'}
                            </button>
                          </>
                        )}
                      {(sessionCostSummary.totalCostUsd > 0 ||
                        sessionCostSummary.totalCachedTokens > 0) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            data-testid="session-cost-summary"
                            className={`font-mono tabular-nums ${
                              sessionSpendCap.exceeded
                                ? 'text-red-500 font-medium'
                                : sessionSpendCap.nearLimit
                                ? 'text-amber-500'
                                : ''
                            }`}
                          >
                            {sessionCostSummary.totalCostUsd > 0 &&
                              formatCostUsd(sessionCostSummary.totalCostUsd)}
                            {sessionSpendCap.enabled &&
                              ` / ${formatCostUsd(settings.cloudSpendLimitUsd || 0)}`}
                            {sessionCostSummary.totalCachedTokens > 0 &&
                              `${sessionCostSummary.totalCostUsd > 0 ? ' · ' : ''}${
                                sessionCostSummary.totalCachedTokens >= 1000
                                  ? `${(sessionCostSummary.totalCachedTokens / 1000).toFixed(1)}K`
                                  : sessionCostSummary.totalCachedTokens
                              } cached`}
                          </span>
                        </>
                      )}
                    </>
                  )}
                  {!settings.demoMode && activeSession.messages.length === 0 && (
                    <span>Enter to send · Shift+Enter for new line · @ files · / skills</span>
                  )}
                </div>
              </div>
            </div>
              </div>

              {conversationOutline.length >= 2 && (
                <ConversationOutlineRail
                  entries={conversationOutline}
                  scrollContainerRef={chatScrollRef}
                  pinned={outlinePinned}
                  docked={layoutMode === 'chat'}
                  onTogglePinned={() => setOutlinePinned((v) => !v)}
                  onJumpToTurn={handleJumpToTurn}
                />
              )}
            </div>
          </main>

          {/* Draggable Splitter (Desktop Split Mode) */}
          {layoutMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize studio pane"
              aria-valuemin={MIN_SPLIT_PERCENT}
              aria-valuemax={MAX_SPLIT_PERCENT}
              aria-valuenow={Math.round(splitPercent)}
              tabIndex={0}
              data-testid="split-resizer"
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                e.preventDefault();
                setIsResizing(true);
              }}
              onDoubleClick={() => setSplitPercent(DEFAULT_SPLIT_PERCENT)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setSplitPercent((prev) => stepSplitPercent(prev, -2));
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setSplitPercent((prev) => stepSplitPercent(prev, 2));
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  setSplitPercent(MIN_SPLIT_PERCENT);
                } else if (e.key === 'End') {
                  e.preventDefault();
                  setSplitPercent(MAX_SPLIT_PERCENT);
                }
              }}
              className={`hidden lg:flex items-center justify-center relative w-px shrink-0 cursor-col-resize touch-none select-none transition-colors focus:outline-none focus-visible:bg-blue-500 before:content-[''] before:absolute before:-inset-x-2 before:inset-y-0 before:cursor-col-resize ${
                isResizing
                  ? 'z-[45] bg-blue-500'
                  : 'z-10 bg-zinc-200/80 dark:bg-white/[0.08] hover:bg-blue-500/80'
              }`}
            />
          )}

          {/* Right Studio Pane (Artifact Preview + Workspace Files) */}
          <section
            data-testid="studio-pane"
            className={`h-full flex-col min-w-0 bg-[var(--surface-canvas)] border-zinc-200/80 dark:border-white/[0.06] ${
              getWorkspacePaneClasses(layoutMode, mobileTab).studioClass
            } ${isResizing ? 'pointer-events-none select-none' : ''}`}
          >
            {/* Studio Tab Switcher */}
            <div className="shrink-0 h-12 px-4 border-b border-zinc-200/80 dark:border-white/[0.06] bg-[var(--surface-canvas)] flex items-center justify-between gap-2">
              <div className="inline-flex items-center p-0.5 rounded-xl bg-zinc-200/60 dark:bg-white/[0.04] border border-zinc-200/60 dark:border-white/[0.06] overflow-x-auto max-w-full">
                <button
                  type="button"
                  data-testid="studio-tab-artifact"
                  onClick={() => setStudioTab('artifact')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    studioTab === 'artifact'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  Artifact
                </button>
                <button
                  type="button"
                  data-testid="studio-tab-files"
                  onClick={() => setStudioTab('files')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    studioTab === 'files'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  Files ({workspaceFileCount})
                </button>
                <button
                  type="button"
                  data-testid="studio-tab-terminal"
                  onClick={() => setStudioTab('terminal')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    studioTab === 'terminal'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Terminal className="w-3.5 h-3.5" />
                  Terminal
                </button>
                <button
                  type="button"
                  data-testid="studio-tab-git"
                  onClick={() => setStudioTab('git')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    studioTab === 'git'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  Git
                </button>
                <button
                  type="button"
                  data-testid="studio-tab-intel"
                  onClick={() => setStudioTab('intel')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-xs font-medium whitespace-nowrap shrink-0 transition-all ${
                    studioTab === 'intel'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  Intel
                </button>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500 tabular-nums hidden sm:inline truncate max-w-[160px]">
                  {activeModel}
                </span>
                <button
                  type="button"
                  data-testid="close-studio-btn"
                  onClick={() => {
                    setLayoutMode('chat');
                    setMobileTab('chat');
                  }}
                  aria-label="Close studio pane"
                  title="Close Studio"
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <LazyPanel
              name="This panel"
              className="flex-1 min-h-0"
              open={layoutMode !== 'chat' || mobileTab === 'studio'}
              resetKey={`${activeSession.id}:${studioTab}:${currentArtifact?.id}:${selectedFilePath}`}
            >
              {studioTab === 'artifact' ? (
                <ArtifactStudio
                  artifact={currentArtifact}
                  versions={currentArtifactVersions}
                  selectedVersionIndex={currentVersionIdx}
                  onSelectVersion={(idx) => {
                    if (!currentArtifact) return;
                    setSelectedVersionMap((prev) => ({
                      ...prev,
                      [currentArtifact.id]: idx,
                    }));
                  }}
                  onRestoreVersion={handleRestoreArtifactVersion}
                  onSaveArtifactEdit={handleSaveArtifactEdit}
                  onChangeArtifactType={handleChangeArtifactType}
                  onRunInlineEdit={({ fullContent, selection, instruction, artifact: art, signal }) =>
                    runStudioInlineEditWithModel({
                      fullContent,
                      selection,
                      instruction,
                      artifactTitle: art.title,
                      artifactType: art.type,
                      language: art.language,
                      model: activeModel,
                      settings,
                      signal,
                    })
                  }
                  allArtifacts={allArtifacts}
                  onSelectArtifact={(id) => setActiveArtifactId(id)}
                  onSaveToWorkspace={handleSaveArtifactToWorkspace}
                  onFixErrorInChat={handleFixErrorInChat}
                  activeModel={activeModel}
                  workspaceFiles={activeSession.files}
                  theme={theme}
                  isStreamActive={isStreaming}
                />
              ) : studioTab === 'files' ? (
                <WorkspaceExplorer
                  files={activeSession.files}
                  selectedPath={
                    selectedFilePath || Object.keys(activeSession.files)[0] || null
                  }
                  onSelectPath={(p) => setSelectedFilePath(p)}
                  onUpsertFile={handleUpsertFile}
                  onDeleteFile={handleDeleteFile}
                  onAttachFileToChat={handleAttachWorkspaceFile}
                  onUploadFiles={handleUploadFiles}
                  theme={theme}
                  diskRoot={activeSession.diskRoot}
                  diskOmittedCount={activeSession.diskOmittedCount}
                  onBindDiskDirectory={handleBindDiskDirectory}
                  onUnbindDisk={handleUnbindDisk}
                  models={availableModels}
                  configuredEmbeddingModel={settings.embeddingModel}
                  activeEmbeddingModel={activeEmbeddingModel}
                  onSelectEmbeddingModel={(embeddingModel) =>
                    setSettings((prev) => ({ ...prev, embeddingModel }))
                  }
                  vectorIndex={currentVectorIndex}
                  indexFresh={isCurrentIndexFresh}
                  isIndexing={isIndexing}
                  indexProgress={indexProgress}
                  indexError={indexError}
                  onReindexWorkspace={() =>
                    ensureWorkspaceIndex(activeSession.id, activeSession.files)
                  }
                  onSemanticSearch={(query, topK) =>
                    runSemanticQuery(query, activeSession.files, activeSession.id, topK)
                  }
                  workspaceToolsEnabled={activeSessionWorkspaceToolsEnabled}
                  onEnableWorkspaceTools={() =>
                    updateActiveSession((sess) => ({
                      ...sess,
                      workspaceToolsOverride: 'developer',
                      workspaceToolsForced: true,
                    }))
                  }
                />
              ) : studioTab === 'terminal' ? (
                <TerminalPanel
                  workspaceFiles={activeSession.files}
                  diskRoot={activeSession.diskRoot}
                  sandboxMode={settings.sandboxMode || 'off'}
                  sandboxAllowNetwork={Boolean(settings.sandboxAllowNetwork)}
                  onOpenSandboxSettings={() => setSettingsOpen(true)}
                />
              ) : studioTab === 'git' ? (
                <GitPanel
                  diskRoot={activeSession.diskRoot}
                  onRequestBindDisk={() => setStudioTab('files')}
                  onSyncFromDisk={() => {
                    if (activeSession.diskRoot) {
                      void handleBindDiskDirectory(activeSession.diskRoot);
                    }
                  }}
                />
              ) : (
                <CodeIntelPanel
                  workspaceFiles={activeSession.files}
                  diskRoot={activeSession.diskRoot}
                  initialSubTab={intelSubTab}
                  onOpenFilePath={(filePath) => {
                    setSelectedFilePath(filePath);
                    setStudioTab('files');
                  }}
                  onOpenFilesTab={() => setStudioTab('files')}
                  onFixDiagnosticsInChat={(summary) => handleSubmit(summary)}
                />
              )}
            </LazyPanel>
          </section>
        </div>
        )}
      </div>

      <LazyPanel modal name="Settings" open={settingsOpen} onClose={() => setSettingsOpen(false)}>
        <SettingsModal
          open={settingsOpen}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsInitialSection(undefined);
          }}
          initialSection={settingsInitialSection}
          settings={settings}
          onChange={setSettings}
          connectionStatus={connectionStatus}
          onTestConnection={() => testOllamaConnection(false)}
          activeModel={activeModel}
          models={availableModels}
          memories={memories}
          sessionId={activeSession.id}
          workspaceFiles={activeSession.files}
          compactedSummary={activeSession.compactedSummary}
          profiles={allProfiles}
          activeProfileId={activeProfile.id}
          onSelectProfile={handleSelectProfile}
          onSaveCustomProfile={handleSaveCustomProfile}
          onDeleteCustomProfile={handleDeleteCustomProfile}
          mcpTools={mcpTools}
          onRefreshMcpTools={() => void refreshMcpTools(settings.mcpServers || [])}
          sessionApprovalRules={sessionApprovalRules}
          onRemoveSessionApprovalRule={(id) => {
            const next = removeApprovalRule(sessionApprovalRulesRef.current, id);
            sessionApprovalRulesRef.current = next;
            setSessionApprovalRules(next);
          }}
          onClearSessionApprovalRules={() => {
            sessionApprovalRulesRef.current = [];
            setSessionApprovalRules([]);
          }}
          workspaceToolsEnabled={activeSessionWorkspaceToolsEnabled}
          pythonPackages={pythonPackages}
          onPythonStatusUpdated={(py) => {
            if (py.ok) {
              setPythonPackages(py.available ? py.packages : []);
            }
          }}
          theme={theme}
          themePreference={themePreference}
          themePreset={themePreset}
          onChangeTheme={(next) => setThemePreference(next)}
          onChangeThemePreference={setThemePreference}
          onChangeThemePreset={setThemePreset}
        />
      </LazyPanel>

      <LazyPanel modal name="Memory" open={memoryOpen} onClose={() => setMemoryOpen(false)}>
        <MemoryModal
          open={memoryOpen}
          onClose={() => {
            setMemoryOpen(false);
            setMemoryInitialTab('saved');
          }}
          memories={memories}
          activeSessionId={activeSession.id}
          activeSessionTitle={activeSession.title}
          memoryEnabled={settings.memoryEnabled}
          onToggleMemoryEnabled={(enabled) =>
            setSettings((prev) => ({ ...prev, memoryEnabled: enabled }))
          }
          onSaveMemory={handleSaveMemoryFromModal}
          onDeleteMemory={handleDeleteMemoryById}
          initialTab={memoryInitialTab}
          activeModel={activeModel}
          demoMode={settings.demoMode}
          onExtractMemoriesWithModel={(rawText, existingMemories, signal) =>
            extractMemoriesWithModel({
              rawText,
              model: activeModel,
              settings,
              existingMemories,
              signal,
            })
          }
        />
      </LazyPanel>

      <LazyPanel modal name="Skills" open={skillsOpen} onClose={() => setSkillsOpen(false)}>
        <SkillsModal
          open={skillsOpen}
          onClose={() => setSkillsOpen(false)}
          skills={skills}
          onSaveSkill={handleSaveSkill}
          onToggleSkill={handleToggleSkill}
          onToggleAlwaysActive={handleToggleAlwaysActiveSkill}
          onDeleteSkill={handleDeleteSkill}
          onResetBuiltInSkills={handleResetBuiltInSkills}
          onInvokeSkillInComposer={handleInvokeSkillInComposer}
        />
      </LazyPanel>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        models={chatModels}
        activeModel={activeModel}
        files={activeSession.files}
        artifacts={allArtifacts}
        sessions={sessions}
        activeSessionId={activeSession.id}
        agentMode={settings.agentMode}
        deepResearchMode={deepResearchMode}
        activeView={activeView}
        ttsAutoRead={ttsAutoRead}
        theme={theme}
        themePreference={themePreference}
        themePreset={themePreset}
        onNewSession={handleNewSession}
        onSelectSession={(id) => {
          setActiveSessionId(id);
          setActiveArtifactId(null);
          setSelectedFilePath(null);
          setActiveView('chat');
        }}
        onSelectModel={(model) =>
          updateActiveSession((sess) => ({ ...sess, model }))
        }
        onOpenFile={handleOpenFilePath}
        onOpenArtifact={handleOpenArtifact}
        onToggleAgentMode={() =>
          setSettings((prev) => ({ ...prev, agentMode: !prev.agentMode }))
        }
        onToggleDeepResearchMode={handleToggleDeepResearchMode}
        onToggleVoiceChat={handleToggleVoiceChat}
        onNewVoiceChat={handleNewVoiceSession}
        onToggleTtsAutoRead={ttsSupported ? handleComposerTtsToggle : undefined}
        onOpenVoiceSettings={() => {
          setSettingsInitialSection('settings-sec-voice');
          setSettingsOpen(true);
        }}
        onToggleTheme={() => setThemePreference(theme === 'dark' ? 'light' : 'dark')}
        onChangeThemePreference={setThemePreference}
        onChangeThemePreset={setThemePreset}
        onOpenSettings={() => {
          setSettingsInitialSection(undefined);
          setSettingsOpen(true);
        }}
        onOpenMemory={() => {
          setMemoryInitialTab('saved');
          setMemoryOpen(true);
        }}
        onImportMemory={() => {
          setMemoryInitialTab('import');
          setMemoryOpen(true);
        }}
        onOpenSkills={() => setSkillsOpen(true)}
        onCompactContext={
          contextPlan.messagesToCompact.length > 0 ? handleCompactContext : undefined
        }
        onOpenTerminal={() => {
          setStudioTab('terminal');
          if (layoutMode === 'chat') setLayoutMode('split');
          setMobileTab('studio');
        }}
        onOpenGit={() => {
          setStudioTab('git');
          if (layoutMode === 'chat') setLayoutMode('split');
          setMobileTab('studio');
        }}
        onOpenCodeIntel={() => {
          setIntelSubTab('diagnostics');
          setStudioTab('intel');
          if (layoutMode === 'chat') setLayoutMode('split');
          setMobileTab('studio');
        }}
        onOpenBrowserInspector={() => {
          setIntelSubTab('inspect');
          setStudioTab('intel');
          if (layoutMode === 'chat') setLayoutMode('split');
          setMobileTab('studio');
        }}
        onOpenLibrary={() => setActiveView('artifacts')}
        onOpenRoutines={() => {
          handleMarkRoutinesRead();
          setActiveView('routines');
        }}
        onToggleIncognito={handleToggleIncognito}
        isIncognito={Boolean(activeSession.incognito)}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleStudio={handleToggleStudioPane}
        onToggleOutline={() => {
          setActiveView('chat');
          setOutlinePinned((v) => !v);
        }}
        outlinePinned={outlinePinned}
        onOpenInChatSearch={() => {
          setActiveView('chat');
          setInChatSearchOpen(true);
          window.setTimeout(() => inChatSearchInputRef.current?.focus(), 20);
        }}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onExportConversation={
          activeSession.messages.length > 0 ? handleExportConversation : undefined
        }
        autoThink={settings.autoThink !== false}
        onToggleAutoThink={
          thinkingCapability.mode !== 'none'
            ? () =>
                setSettings((prev) => ({
                  ...prev,
                  autoThink: prev.autoThink === false,
                }))
            : undefined
        }
        onOpenChangelog={() => setChangelogOpen(true)}
        appVersion={formatVersionTag(releasesState.currentVersion)}
        updateAvailable={releasesState.updateAvailable}
      />

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <LazyPanel modal name="The diff" open={Boolean(activeDiffModalMessage)} onClose={() => setDiffModalMessageId(null)}>
        <DiffViewerModal
          open={Boolean(activeDiffModalMessage)}
          title="Workspace Checkpoint Diff"
          subtitle={
            activeDiffModalMessage
              ? `Changes made by ${activeDiffModalMessage.model || activeModel} at ${new Date(
                  activeDiffModalMessage.createdAt
                ).toLocaleTimeString()}`
              : undefined
          }
          entries={activeDiffModalEntries}
          onClose={() => setDiffModalMessageId(null)}
          onRevert={
            activeDiffModalMessage
              ? () => handleRevertTurnWorkspace(activeDiffModalMessage.id)
              : undefined
          }
        />
      </LazyPanel>

      <LazyPanel modal name="Backup" open={backupOpen} onClose={() => setBackupOpen(false)}>
        <BackupModal
          open={backupOpen}
          sessionCount={sessions.filter((s) => !s.incognito).length}
          memoryCount={memories.length}
          routineCount={routines.length}
          skillCount={skills.length}
          onClose={() => setBackupOpen(false)}
          onExportBackup={handleExportBackup}
          onImportBackup={handleImportBackup}
        />
      </LazyPanel>

      <LazyPanel modal name="The changelog" open={changelogOpen} onClose={() => setChangelogOpen(false)}>
        <ChangelogModal
          open={changelogOpen}
          onClose={() => setChangelogOpen(false)}
          releasesState={releasesState}
          onRefresh={() => void refreshAppReleases(true)}
          theme={theme}
        />
      </LazyPanel>

      <LazyPanel modal name="The project" open={projectModalState.open} onClose={() => setProjectModalState({ open: false, project: null })}>
        <ProjectModal
          open={projectModalState.open}
          project={projectModalState.project}
          onClose={() => setProjectModalState({ open: false, project: null })}
          onSave={handleSaveProject}
          onDelete={handleDeleteProject}
        />
      </LazyPanel>

      <SaveProblemNotice
        sessionProblem={sessionSaveProblem}
        diskFailures={diskFailures}
        message={workspaceNotice}
        onDismissDiskFailures={diskMirror.clearFailures}
        onDismissMessage={() => setWorkspaceNotice(null)}
      />

      {deletedSessionUndo && (
        <div
          role="status"
          aria-live="polite"
          data-testid="session-delete-undo-toast"
          className="fixed bottom-4 left-4 z-50 flex items-center gap-3 px-3.5 py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-[var(--surface-panel)] shadow-2xl shadow-black/20 dark:shadow-black/60 text-xs text-zinc-800 dark:text-zinc-100 max-w-sm"
        >
          <span className="truncate">
            Deleted &ldquo;{deletedSessionUndo.session.title}&rdquo;
          </span>
          <button
            type="button"
            data-testid="session-delete-undo-btn"
            onClick={handleUndoDeleteSession}
            className="px-2 py-0.5 rounded-md font-semibold bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors shrink-0 cursor-pointer"
          >
            Undo
          </button>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => {
              if (deletedSessionUndoTimerRef.current !== null) {
                window.clearTimeout(deletedSessionUndoTimerRef.current);
                deletedSessionUndoTimerRef.current = null;
              }
              setDeletedSessionUndo(null);
            }}
            className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {memoryToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="memory-saved-toast"
          className="fixed bottom-4 right-4 z-50 flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-[var(--surface-panel)] shadow-2xl shadow-black/20 dark:shadow-black/60 text-xs text-zinc-800 dark:text-zinc-100 max-w-md"
        >
          <Brain className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <div className="min-w-0 flex-1 truncate">
            <span className="font-medium">Saved to memory</span>
            <span aria-hidden="true" className="mx-1.5 text-zinc-400">·</span>
            <span className="text-zinc-600 dark:text-zinc-300">{memoryToast.title}</span>
          </div>
          <button
            type="button"
            data-testid="memory-toast-undo-btn"
            onClick={handleUndoMemoryToast}
            className="px-2 py-0.5 rounded-md font-semibold bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Undo
          </button>
          <button
            type="button"
            data-testid="memory-toast-manage-btn"
            onClick={() => {
              dismissMemoryToast();
              setMemoryInitialTab('saved');
              setMemoryOpen(true);
            }}
            className="px-2 py-0.5 rounded-md font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.08] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            Manage
          </button>
          <button
            type="button"
            aria-label="Dismiss memory notice"
            onClick={dismissMemoryToast}
            className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
