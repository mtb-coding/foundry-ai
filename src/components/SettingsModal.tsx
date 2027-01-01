import React, { useCallback, useEffect, useRef, useState } from 'react';
import { playCompletionChime } from '../utils/completionNotify';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  Database,
  Download,
  GitFork,
  KeyRound,
  Mic,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Play,
  Plus,
  PowerOff,
  RefreshCw,
  Search,
  Server,
  Shield,
  Square,
  Sun,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ApprovalRuleAction,
  ApprovalRuleTool,
  CloudProviderId,
  CloudProviderStatus,
  DecisionModelId,
  InferenceSettings,
  LocalSttPreset,
  LocalTtsPreset,
  McpToolDescriptor,
  MemoryEntry,
  ModelProfile,
  OllamaModelInfo,
  OpenAiProviderPreset,
  RoutingAmbiguityPolicy,
  RunningOllamaModel,
  SandboxMode,
  ToolApprovalRule,
  VoiceSettings,
  VoiceSttProvider,
  VoiceTtsProvider,
  WorkspaceFile,
} from '../types/harness';
import {
  formatApprovalToolLabel,
  removeApprovalRule,
  upsertApprovalRule,
} from '../utils/approvalRules';
import {
  fetchSandboxStatus,
  type SandboxCapabilitiesDto,
} from '../utils/harnessAdvancedApi';
import {
  getPythonRuntimeStatus,
  type PythonRuntimeStatus,
} from '../utils/workspaceApi';
import { buildPythonInstallCommand } from '../utils/pythonDataHelpers';
import { filterSettingsSections } from '../utils/settingsSearch';
import {
  deleteOllamaModel,
  fetchRunningModels,
  pullOllamaModel,
  unloadOllamaModel,
} from '../utils/ollamaClient';
import { fetchCloudProviders } from '../utils/cloudClient';
import { LlamaCppControlPanel } from './LlamaCppControlPanel';
import { DEFAULT_LLAMACPP_CONFIG, normalizeLlamaCppConfig } from '../utils/llamaCppManager';
import {
  isLikelyEmbeddingModel,
  RECOMMENDED_EMBEDDING_MODELS,
  resolveActiveEmbeddingModel,
} from '../utils/embeddings';
import {
  CLOUD_PROVIDER_LABELS,
  DECISION_MODEL_OPTIONS,
  DEFAULT_AMBIGUITY_POLICY,
  DEFAULT_CONFIDENCE_THRESHOLD,
  DEFAULT_TIE_MARGIN,
  LOCAL_OPENAI_PRESET_KEYS,
  OPENAI_PROVIDER_PRESETS,
  decideLocalModelRoute,
  fetchRoutingStatus,
  formatOllamaDecisionModelId,
  isLikelyLocalDecisionModel,
  isOllamaSystemOneDecisionModel,
  parseDecisionModelSpec,
  type RoutingDecisionOutcome,
  type RoutingStatusResponse,
} from '../utils/modelRouting';
import {
  SettingsSelect,
  buildLaneModelOptions,
  type SettingsSelectOption,
} from './SettingsSelect';
import { buildHarnessSystemPrompt } from '../utils/harnessParser';
import { formatBytes } from '../utils/workspaceTree';
import { McpServersSection } from './McpServersSection';
import {
  LOCAL_STT_PRESETS,
  LOCAL_TTS_PRESETS,
  RECOMMENDED_OLLAMA_VOICE_MODELS,
  checkLocalVoiceServer,
  deriveOllamaVoiceEndpoint,
  isAudioOutputSelectionSupported,
  isLikelyOllamaVoiceModel,
  resolveVoiceSettings,
  speakWithLocalVoice,
  stopLocalVoicePlayback,
  unlockLocalVoiceAudioContext,
  type LocalVoiceHealthResult,
} from '../utils/localVoice';
import {
  STT_LANGUAGE_OPTIONS,
  computeRmsFromPcm,
  computeVocalBandEnergy,
  normalizeSttLanguage,
  sensitivityToVadThreshold,
} from '../utils/voiceActivity';
import { getBrowserSpeechVoices } from '../utils/speechSynthesis';
import { ImageGenSettingsSection } from './ImageGenSettingsSection';
import {
  STUDIO_THEME_PRESETS,
  type StudioThemePresetId,
  type ThemePreference,
} from '../utils/studioTheme';
import { useModalFocusTrap } from '../utils/useModalFocusTrap';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: InferenceSettings;
  onChange: (next: InferenceSettings) => void;
  connectionStatus: {
    ok: boolean;
    version: string | null;
    error?: string;
    checking: boolean;
  };
  onTestConnection: () => void;
  activeModel?: string;
  models?: OllamaModelInfo[];
  memories?: MemoryEntry[];
  sessionId?: string;
  workspaceFiles?: Record<string, WorkspaceFile>;
  compactedSummary?: string;
  profiles?: ModelProfile[];
  activeProfileId?: string;
  onSelectProfile?: (profileId: string) => void;
  onSaveCustomProfile?: (draft: Partial<ModelProfile>) => void;
  onDeleteCustomProfile?: (profileId: string) => void;
  mcpTools?: McpToolDescriptor[];
  onRefreshMcpTools?: () => void;
  sessionApprovalRules?: ToolApprovalRule[];
  onRemoveSessionApprovalRule?: (id: string) => void;
  onClearSessionApprovalRules?: () => void;
  workspaceToolsEnabled?: boolean;
  pythonPackages?: string[];
  onPythonStatusUpdated?: (status: PythonRuntimeStatus) => void;
  initialSection?: string;
  theme?: 'dark' | 'light';
  themePreference?: ThemePreference;
  themePreset?: StudioThemePresetId;
  onChangeTheme?: (theme: 'dark' | 'light') => void;
  onChangeThemePreference?: (preference: ThemePreference) => void;
  onChangeThemePreset?: (preset: StudioThemePresetId) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  settings,
  onChange,
  connectionStatus,
  onTestConnection,
  activeModel = '',
  models = [],
  memories = [],
  sessionId = '',
  workspaceFiles = {},
  compactedSummary,
  profiles = [],
  activeProfileId = 'standard',
  onSelectProfile,
  onSaveCustomProfile,
  onDeleteCustomProfile,
  mcpTools = [],
  onRefreshMcpTools,
  sessionApprovalRules = [],
  onRemoveSessionApprovalRule,
  onClearSessionApprovalRules,
  workspaceToolsEnabled = true,
  pythonPackages,
  onPythonStatusUpdated,
  initialSection,
  theme = 'dark',
  themePreference,
  themePreset = 'warm',
  onChangeTheme,
  onChangeThemePreference,
  onChangeThemePreset,
}) => {
  const [pullName, setPullName] = useState('');
  const [pulling, setPulling] = useState(false);
  const [routingStatus, setRoutingStatus] = useState<RoutingStatusResponse | null>(null);
  const [testRoutePrompt, setTestRoutePrompt] = useState('');
  const [testRouteLoading, setTestRouteLoading] = useState(false);
  const [testRouteResult, setTestRouteResult] = useState<RoutingDecisionOutcome | null>(null);
  const [pullStatus, setPullStatus] = useState<string | null>(null);
  const [pullPercent, setPullPercent] = useState<number | null>(null);
  const [runningModels, setRunningModels] = useState<RunningOllamaModel[]>([]);
  const [loadingPs, setLoadingPs] = useState(false);
  const [confirmDeleteModel, setConfirmDeleteModel] = useState<string | null>(null);
  const [confirmDeleteProfileId, setConfirmDeleteProfileId] = useState<string | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [profileFormOpen, setProfileFormOpen] = useState(false);
  const [editingProfileId, setEditingProfileId] = useState<string | undefined>(undefined);
  const [profileName, setProfileName] = useState('');
  const [profileDesc, setProfileDesc] = useState('');
  const [profileInstructions, setProfileInstructions] = useState('');
  const [profileModel, setProfileModel] = useState('');
  const [profileTemp, setProfileTemp] = useState(0.25);
  const [profileAgent, setProfileAgent] = useState(true);
  const [profileThink, setProfileThink] = useState(true);
  const [cloudProviders, setCloudProviders] = useState<CloudProviderStatus[]>([]);
  const [loadingCloudProviders, setLoadingCloudProviders] = useState(false);
  const [sandboxCaps, setSandboxCaps] = useState<SandboxCapabilitiesDto | null>(null);
  const [pythonStatus, setPythonStatus] = useState<PythonRuntimeStatus | null>(null);
  const [recheckingPython, setRecheckingPython] = useState(false);
  const [copiedPipCmd, setCopiedPipCmd] = useState(false);
  const [ruleToolDraft, setRuleToolDraft] = useState<ApprovalRuleTool>('command');
  const [ruleActionDraft, setRuleActionDraft] = useState<ApprovalRuleAction>('allow');
  const [rulePatternDraft, setRulePatternDraft] = useState('');
  const [activeNavSection, setActiveNavSection] = useState<string>('settings-sec-provider');
  const [settingsQuery, setSettingsQuery] = useState('');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const settingsScrollRef = useRef<HTMLDivElement | null>(null);
  const [ttsHealth, setTtsHealth] = useState<LocalVoiceHealthResult | null>(null);
  const [checkingTtsHealth, setCheckingTtsHealth] = useState(false);
  const [sttHealth, setSttHealth] = useState<LocalVoiceHealthResult | null>(null);
  const [checkingSttHealth, setCheckingSttHealth] = useState(false);
  const [previewSpeaking, setPreviewSpeaking] = useState(false);
  const previewSpeakingRef = useRef(false);
  previewSpeakingRef.current = previewSpeaking;
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [loadingAudioDevices, setLoadingAudioDevices] = useState(false);
  const [audioDeviceNotice, setAudioDeviceNotice] = useState<string | null>(null);
  const [micCalibrating, setMicCalibrating] = useState(false);
  const [micCalibrationError, setMicCalibrationError] = useState<string | null>(null);
  const [micSpeechDetected, setMicSpeechDetected] = useState(false);
  const micCalStreamRef = useRef<MediaStream | null>(null);
  const micCalCtxRef = useRef<AudioContext | null>(null);
  const micCalRafRef = useRef<number | null>(null);
  const micCalTokenRef = useRef(0);
  const micCalStartingRef = useRef(false);
  const settingsOpenRef = useRef(open);
  settingsOpenRef.current = open;
  const mountedRef = useRef(true);
  const micMeterFillRef = useRef<HTMLDivElement | null>(null);
  const micMeterRmsRef = useRef<HTMLSpanElement | null>(null);
  const voiceSensitivityRef = useRef<number>(
    resolveVoiceSettings(settings.voice).voiceChatVadSensitivity
  );
  voiceSensitivityRef.current = resolveVoiceSettings(settings.voice).voiceChatVadSensitivity;
  const audioOutputSupported = isAudioOutputSelectionSupported();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stopMicCalibration = useCallback(() => {
    micCalTokenRef.current += 1;
    micCalStartingRef.current = false;
    if (micCalRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(micCalRafRef.current);
      micCalRafRef.current = null;
    }
    if (micCalCtxRef.current) {
      try {
        void micCalCtxRef.current.close();
      } catch {
        // ignore
      }
      micCalCtxRef.current = null;
    }
    if (micCalStreamRef.current) {
      for (const track of micCalStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      micCalStreamRef.current = null;
    }
    if (micMeterFillRef.current) {
      micMeterFillRef.current.style.width = '0%';
    }
    if (micMeterRmsRef.current) {
      micMeterRmsRef.current.textContent = '0.000';
    }
    setMicCalibrating(false);
    setMicSpeechDetected(false);
  }, []);

  const refreshAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      setAudioInputDevices([]);
      setAudioOutputDevices([]);
      return;
    }
    setLoadingAudioDevices(true);
    setAudioDeviceNotice(null);
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
      const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
      setAudioInputDevices(inputs);
      setAudioOutputDevices(outputs);
      const hasUnlabeled = [...inputs, ...outputs].some((d) => !d.label);
      if (hasUnlabeled && (inputs.length > 0 || outputs.length > 0)) {
        setAudioDeviceNotice(
          'Click Test Mic below or allow microphone permission to show full device names.'
        );
      }
    } catch {
      setAudioDeviceNotice('Unable to enumerate audio devices in this browser.');
    } finally {
      setLoadingAudioDevices(false);
    }
  }, []);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    onClose,
  });

  const refreshCloudProviders = useCallback(async () => {
    setLoadingCloudProviders(true);
    const list = await fetchCloudProviders();
    setCloudProviders(list);
    setLoadingCloudProviders(false);
  }, []);

  const refreshRunning = useCallback(async () => {
    if (settings.demoMode || (settings.provider || 'ollama') !== 'ollama') {
      setRunningModels([]);
      return;
    }
    setLoadingPs(true);
    const list = await fetchRunningModels(settings.endpoint, settings.transport);
    setRunningModels(list);
    setLoadingPs(false);
  }, [settings.demoMode, settings.provider, settings.endpoint, settings.transport]);

  const cloudEnabled = Boolean(settings.cloudProvidersEnabled);

  const selectedDecisionKind = parseDecisionModelSpec(settings.modelRouting?.decisionModel).kind;

  useEffect(() => {
    if (open) {
      fetchSandboxStatus().then((caps) => {
        if (caps) setSandboxCaps(caps);
      });
      getPythonRuntimeStatus().then((py) => {
        setPythonStatus(py);
        if (py.ok) onPythonStatusUpdated?.(py);
      });
      if (cloudEnabled || selectedDecisionKind === 'gemini') {
        fetchRoutingStatus().then((status) => {
          setRoutingStatus(status);
        });
      } else {
        setRoutingStatus(null);
      }
      if (cloudEnabled) {
        refreshCloudProviders();
      } else {
        setCloudProviders([]);
      }
      if (!settings.demoMode && (settings.provider || 'ollama') === 'ollama') {
        refreshRunning();
      }
    }
  }, [
    open,
    cloudEnabled,
    selectedDecisionKind,
    settings.demoMode,
    settings.provider,
    refreshRunning,
    refreshCloudProviders,
  ]);

  useEffect(() => {
    if (!open) {
      // Only stop playback if SettingsModal itself initiated a voice preview,
      // so opening/closing Settings never interrupts active chat TTS.
      if (previewSpeakingRef.current) {
        stopLocalVoicePlayback();
        previewSpeakingRef.current = false;
        setPreviewSpeaking(false);
      }
      stopMicCalibration();
      return;
    }
    setBrowserVoices(getBrowserSpeechVoices());
    void refreshAudioDevices();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const handleVoicesChanged = () => setBrowserVoices(getBrowserSpeechVoices());
      window.speechSynthesis.addEventListener?.('voiceschanged', handleVoicesChanged);
      cleanups.push(() =>
        window.speechSynthesis.removeEventListener?.('voiceschanged', handleVoicesChanged)
      );
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      const handleDeviceChange = () => {
        void refreshAudioDevices();
      };
      navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
      cleanups.push(() =>
        navigator.mediaDevices.removeEventListener?.('devicechange', handleDeviceChange)
      );
    }
    return () => {
      stopMicCalibration();
      for (const fn of cleanups) fn();
    };
  }, [open, refreshAudioDevices, stopMicCalibration]);

  useEffect(() => {
    if (!open || !initialSection) return;
    setSettingsQuery('');
    setActiveNavSection(initialSection);
    const raf = window.requestAnimationFrame(() => {
      const container = settingsScrollRef.current;
      const el = container?.querySelector(`#${initialSection}`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, initialSection]);

  // Keep active section nav pill synced while scrolling Settings
  useEffect(() => {
    if (!open || typeof IntersectionObserver === 'undefined') return;
    const container = settingsScrollRef.current;
    if (!container) return;
    const sections = Array.from(container.querySelectorAll<HTMLElement>('section[id^="settings-sec-"]'));
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0].target.id) {
          setActiveNavSection(visible[0].target.id);
        }
      },
      {
        root: container,
        rootMargin: '-8% 0px -70% 0px',
        threshold: 0,
      }
    );
    for (const sec of sections) observer.observe(sec);
    return () => observer.disconnect();
  }, [open]);

  if (!open) return null;

  const update = <K extends keyof InferenceSettings>(key: K, val: InferenceSettings[K]) => {
    onChange({ ...settings, [key]: val });
  };

  const voiceConfig = resolveVoiceSettings(settings.voice);
  const updateVoice = (patch: Partial<VoiceSettings>) => {
    onChange({
      ...settings,
      voice: {
        ...voiceConfig,
        ...patch,
      },
    });
  };

  const handleCheckTtsServer = async () => {
    setCheckingTtsHealth(true);
    setPreviewNotice(null);
    const res = await checkLocalVoiceServer(voiceConfig.ttsEndpoint);
    setTtsHealth(res);
    setCheckingTtsHealth(false);
  };

  const handleCheckSttServer = async () => {
    setCheckingSttHealth(true);
    const res = await checkLocalVoiceServer(voiceConfig.sttEndpoint);
    setSttHealth(res);
    setCheckingSttHealth(false);
  };

  const handleToggleMicCalibration = async () => {
    if (micCalibrating || micCalStartingRef.current) {
      stopMicCalibration();
      return;
    }
    setMicCalibrationError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicCalibrationError('Microphone access is unavailable in this browser.');
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      setMicCalibrationError('Web Audio API is unavailable for live mic metering.');
      return;
    }

    const token = ++micCalTokenRef.current;
    micCalStartingRef.current = true;
    const isStale = () =>
      !mountedRef.current || !settingsOpenRef.current || micCalTokenRef.current !== token;

    let acquiredStream: MediaStream | null = null;
    let createdCtx: AudioContext | null = null;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(voiceConfig.inputDeviceId ? { deviceId: { ideal: voiceConfig.inputDeviceId } } : {}),
        },
      });
      if (isStale()) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }
      acquiredStream = stream;
      micCalStreamRef.current = stream;
      const ctx = new AudioCtx();
      createdCtx = ctx;
      micCalCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (isStale()) {
        if (micCalCtxRef.current === ctx) micCalCtxRef.current = null;
        try {
          void ctx.close();
        } catch {
          // ignore
        }
        if (micCalStreamRef.current === stream) micCalStreamRef.current = null;
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.frequencyBinCount);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      micCalStartingRef.current = false;
      setMicCalibrating(true);
      void refreshAudioDevices();

      const tick = () => {
        if (!micCalCtxRef.current || micCalCtxRef.current !== ctx) return;
        analyser.getByteTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);
        const rms = computeRmsFromPcm(timeData, true);
        const vocalEnergy = computeVocalBandEnergy(freqData, ctx.sampleRate, analyser.fftSize);
        const { speechThreshold } = sensitivityToVadThreshold(voiceSensitivityRef.current);
        const pct = Math.max(0, Math.min(100, (rms / 0.16) * 100));
        if (micMeterFillRef.current) {
          micMeterFillRef.current.style.width = `${pct.toFixed(1)}%`;
        }
        if (micMeterRmsRef.current) {
          micMeterRmsRef.current.textContent = rms.toFixed(3);
        }
        const detected = rms >= speechThreshold && vocalEnergy >= 0.05;
        setMicSpeechDetected((prev) => (prev === detected ? prev : detected));
        micCalRafRef.current = window.requestAnimationFrame(tick);
      };

      micCalRafRef.current = window.requestAnimationFrame(tick);
    } catch (err) {
      if (createdCtx && micCalCtxRef.current !== createdCtx) {
        try {
          void createdCtx.close();
        } catch {
          // ignore
        }
      }
      if (acquiredStream && micCalStreamRef.current !== acquiredStream) {
        for (const track of acquiredStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
      }
      if (isStale()) return;
      stopMicCalibration();
      setMicCalibrationError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied.'
          : 'Could not open the selected microphone.'
      );
    } finally {
      if (micCalTokenRef.current === token) {
        micCalStartingRef.current = false;
      }
    }
  };

  const handleToggleVoicePreview = () => {
    unlockLocalVoiceAudioContext();
    if (previewSpeakingRef.current) {
      stopLocalVoicePlayback();
      previewSpeakingRef.current = false;
      setPreviewSpeaking(false);
      return;
    }
    setPreviewNotice(null);
    previewSpeakingRef.current = true;
    setPreviewSpeaking(true);
    const started = speakWithLocalVoice(
      'Foundry local voice is ready. You can listen to model responses or start a hands-free voice chat anytime.',
      {
        voiceSettings: voiceConfig,
        demoMode: settings.demoMode,
        onStart: (_engine, fallbackNotice) => {
          if (fallbackNotice) setPreviewNotice(fallbackNotice);
        },
        onEnd: () => {
          previewSpeakingRef.current = false;
          setPreviewSpeaking(false);
        },
        onError: (err) => {
          previewSpeakingRef.current = false;
          setPreviewSpeaking(false);
          setPreviewNotice(err);
        },
      }
    );
    if (!started) {
      previewSpeakingRef.current = false;
      setPreviewSpeaking(false);
      setPreviewNotice('No audio playback engine is available in this browser.');
    }
  };

  const runPullModel = async (targetName: string) => {
    const clean = targetName.trim();
    if (!clean || pulling) return;
    setPulling(true);
    setPullStatus(`Pulling ${clean}...`);
    setPullPercent(null);
    try {
      await pullOllamaModel({
        modelName: clean,
        endpoint: settings.endpoint,
        transport: settings.transport,
        onProgress: (status, pct) => {
          setPullStatus(status);
          setPullPercent(pct);
        },
      });
      setPullStatus(`Pulled ${clean} successfully`);
      setPullName('');
      onTestConnection();
    } catch (err) {
      setPullStatus(err instanceof Error ? err.message : 'Model pull failed');
    } finally {
      setPulling(false);
    }
  };

  const handlePullModel = async (e: React.FormEvent) => {
    e.preventDefault();
    await runPullModel(pullName);
  };

  const embeddingModels = models.filter(
    (m) => m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family)
  );
  const nonEmbeddingModels = models.filter(
    (m) => !(m.isEmbedding || isLikelyEmbeddingModel(m.name, m.family))
  );
  const resolvedEmbedding = resolveActiveEmbeddingModel(settings.embeddingModel, models);
  const activeProfile = profiles.find((p) => p.id === activeProfileId);
  const isCustomPromptMode = settings.systemPreset === 'custom';
  const effectivePromptPreview = buildHarnessSystemPrompt(
    settings.systemPreset,
    settings.customSystemPrompt,
    workspaceFiles,
    settings.agentMode,
    {
      activeEmbeddingModel: resolvedEmbedding || undefined,
      memoryEnabled: settings.memoryEnabled,
      webToolsEnabled: settings.webToolsEnabled,
      compactionToolEnabled: true,
      findFilesToolEnabled: true,
      workspaceToolsEnabled,
      subAgentsEnabled: settings.agentMode && workspaceToolsEnabled,
      askUserEnabled: settings.agentMode,
      mcpToolNames: mcpTools.map((t) => t.namespacedName),
      pythonToolEnabled: settings.pythonToolEnabled !== false,
      pythonPackages:
        pythonPackages ??
        (pythonStatus?.ok && pythonStatus.available ? pythonStatus.packages : undefined),
      visionSupported: Boolean(
        settings.modelRouting?.enabled && settings.modelRouting?.visionModel
      ),
      memories,
      sessionId,
      compactedSummary,
      profileName: activeProfile?.name,
      profileInstructions: activeProfile?.instructions,
    }
  );

  const openNewProfileForm = () => {
    setEditingProfileId(undefined);
    setProfileName('');
    setProfileDesc('');
    setProfileInstructions('');
    setProfileModel('');
    setProfileTemp(settings.temperature);
    setProfileAgent(settings.agentMode);
    setProfileThink(settings.thinkEnabled);
    setProfileFormOpen(true);
  };

  const openEditProfileForm = (p: ModelProfile) => {
    setEditingProfileId(p.id);
    setProfileName(p.name);
    setProfileDesc(p.description);
    setProfileInstructions(p.instructions);
    setProfileModel(p.defaultModel || '');
    setProfileTemp(p.temperature);
    setProfileAgent(p.agentMode);
    setProfileThink(p.thinkEnabled);
    setProfileFormOpen(true);
  };

  const handleSaveProfileForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileName.trim() || !onSaveCustomProfile) return;
    onSaveCustomProfile({
      id: editingProfileId,
      name: profileName.trim(),
      description: profileDesc.trim(),
      instructions: profileInstructions.trim(),
      defaultModel: profileModel.trim() || undefined,
      temperature: profileTemp,
      agentMode: profileAgent,
      thinkEnabled: profileThink,
    });
    setProfileFormOpen(false);
    setEditingProfileId(undefined);
  };

  const handleUnload = async (name: string) => {
    await unloadOllamaModel(name, settings.endpoint, settings.transport);
    await refreshRunning();
  };

  const handleDelete = async (name: string) => {
    const ok = await deleteOllamaModel(name, settings.endpoint, settings.transport);
    setConfirmDeleteModel(null);
    if (ok) {
      onTestConnection();
      await refreshRunning();
    }
  };

  const filteredSettings = filterSettingsSections(settingsQuery);
  const visibleNavSections = [...filteredSettings.everyday, ...filteredSettings.advanced];
  const isSectionVisible = (sectionId: string) => filteredSettings.matchedIds.has(sectionId);

  const scrollToSettingsSection = (sectionId: string) => {
    setActiveNavSection(sectionId);
    const container = settingsScrollRef.current;
    const el = container?.querySelector(`#${sectionId}`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const cardClass =
    'p-4 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)]';
  const inputClass =
    'w-full px-3 py-2 text-xs bg-[var(--surface-panel)] border border-zinc-200 dark:border-white/[0.1] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24] transition-colors';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Ollama & Harness Settings"
        className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-2xl border border-zinc-200/90 dark:border-white/[0.09] bg-[var(--surface-canvas)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-zinc-200/80 dark:border-white/[0.07]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Server className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <h2 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
              Settings
            </h2>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="relative w-48 sm:w-60">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={settingsQuery}
                onChange={(e) => setSettingsQuery(e.target.value)}
                data-testid="settings-search-input"
                aria-label="Search settings"
                placeholder="Search settings..."
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-zinc-100/90 dark:bg-white/[0.05] border border-zinc-200/80 dark:border-white/[0.08] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.22] transition-colors"
              />
              {settingsQuery && (
                <button
                  type="button"
                  data-testid="settings-search-clear-btn"
                  onClick={() => setSettingsQuery('')}
                  aria-label="Clear settings search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile horizontal section jumper */}
        <nav
          aria-label="Settings sections (mobile)"
          data-testid="settings-mobile-nav"
          className="flex sm:hidden items-center gap-1 overflow-x-auto px-4 py-2 border-b border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-sidebar)] shrink-0"
        >
          {visibleNavSections.map((sec) => {
            const active = activeNavSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToSettingsSection(sec.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                }`}
              >
                {sec.label}
              </button>
            );
          })}
        </nav>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          <nav
            aria-label="Settings sections"
            data-testid="settings-section-nav"
            className="hidden sm:flex flex-col w-48 shrink-0 border-r border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-sidebar)] p-3 space-y-4 overflow-y-auto"
          >
            {filteredSettings.everyday.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  Everyday
                </div>
                {filteredSettings.everyday.map((sec) => {
                  const active = activeNavSection === sec.id;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => scrollToSettingsSection(sec.id)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap truncate cursor-pointer ${
                        active
                          ? 'bg-[var(--surface-panel)] text-zinc-950 dark:text-zinc-50 border border-zinc-200/70 dark:border-white/[0.08] shadow-2xs dark:shadow-none'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {sec.label}
                    </button>
                  );
                })}
              </div>
            )}

            {filteredSettings.advanced.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                  Advanced
                </div>
                {filteredSettings.advanced.map((sec) => {
                  const active = activeNavSection === sec.id;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => scrollToSettingsSection(sec.id)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap truncate cursor-pointer ${
                        active
                          ? 'bg-[var(--surface-panel)] text-zinc-950 dark:text-zinc-50 border border-zinc-200/70 dark:border-white/[0.08] shadow-2xs dark:shadow-none'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-200/50 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {sec.label}
                    </button>
                  );
                })}
              </div>
            )}

            {filteredSettings.isFiltered && filteredSettings.totalMatches === 0 && (
              <div className="px-2.5 py-2 text-xs text-zinc-400 dark:text-zinc-500">
                No matching sections
              </div>
            )}
          </nav>

          <div ref={settingsScrollRef} className="flex-1 min-w-0 overflow-y-auto px-6 py-5 space-y-6">
          {filteredSettings.isFiltered && filteredSettings.totalMatches > 0 && (
            <div
              data-testid="settings-search-status"
              className="flex items-center justify-between gap-2 pb-2 border-b border-zinc-200/70 dark:border-white/[0.07] text-xs text-zinc-500 dark:text-zinc-400"
            >
              <span>
                Showing <strong className="font-medium text-zinc-800 dark:text-zinc-200 tabular-nums">{filteredSettings.totalMatches}</strong>{' '}
                matching {filteredSettings.totalMatches === 1 ? 'section' : 'sections'} for “{settingsQuery.trim()}”
              </span>
              <button
                type="button"
                onClick={() => setSettingsQuery('')}
                className="text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white font-medium whitespace-nowrap cursor-pointer"
              >
                Clear filter
              </button>
            </div>
          )}

          {filteredSettings.isFiltered && filteredSettings.totalMatches === 0 && (
            <div
              data-testid="settings-search-empty"
              className="py-16 text-center space-y-3"
            >
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                No settings match “{settingsQuery.trim()}”
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Try searching for Python, voice, memory, system prompt, temperature, or Ollama.
              </p>
              <button
                type="button"
                data-testid="settings-search-reset-btn"
                onClick={() => setSettingsQuery('')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
              >
                Clear search
              </button>
            </div>
          )}

          {/* Runtime Mode & Provider Switch */}
          <section
            id="settings-sec-provider"
            className={`space-y-3 scroll-mt-4 ${isSectionVisible('settings-sec-provider') ? '' : 'hidden'}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Runtime Provider
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Connect to local Ollama, local OpenAI-compatible servers (LM Studio, llama.cpp, vLLM, MLX), or Demo Mode{cloudEnabled ? ', or server-authenticated Cloud APIs' : ''}.
                </p>
              </div>
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-subtle)] border border-zinc-200/70 dark:border-white/[0.06] shrink-0">
                <button
                  type="button"
                  data-testid="provider-ollama-btn"
                  onClick={() => onChange({ ...settings, demoMode: false, provider: 'ollama' })}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    !settings.demoMode && (settings.provider || 'ollama') === 'ollama'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Ollama
                </button>
                {cloudEnabled && (
                  <button
                    type="button"
                    data-testid="provider-cloud-btn"
                    onClick={() =>
                      onChange({
                        ...settings,
                        demoMode: false,
                        provider: 'cloud',
                        cloudProvider: settings.cloudProvider || 'gemini',
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                      !settings.demoMode && settings.provider === 'cloud'
                        ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    Cloud
                  </button>
                )}
                <button
                  type="button"
                  data-testid="provider-openai-btn"
                  onClick={() =>
                    onChange({
                      ...settings,
                      demoMode: false,
                      provider: 'openai',
                      openaiEndpoint:
                        settings.openaiEndpoint || OPENAI_PROVIDER_PRESETS.lmstudio.defaultEndpoint,
                      openaiPreset: settings.openaiPreset || 'lmstudio',
                    })
                  }
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    !settings.demoMode && settings.provider === 'openai'
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Local OpenAI
                </button>
                <button
                  type="button"
                  data-testid="provider-demo-btn"
                  onClick={() => update('demoMode', true)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                    settings.demoMode
                      ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Demo
                </button>
              </div>
            </div>

            {/* Cloud Providers Opt-In Toggle (Off by default) */}
            <div
              className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)]"
              data-testid="cloud-opt-in-row"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  <Cloud className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
                  <span>
                    Cloud Providers <span className="font-normal text-zinc-400">(Optional)</span>
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Off by default. Enable to use server-configured cloud APIs (Gemini, OpenAI, Claude, OpenRouter, Groq, DeepSeek, Mistral, xAI).
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  data-testid="cloud-providers-toggle"
                  checked={cloudEnabled}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    if (enabled) {
                      onChange({
                        ...settings,
                        cloudProvidersEnabled: true,
                        demoMode: false,
                        provider: 'cloud',
                        cloudProvider: settings.cloudProvider || 'gemini',
                      });
                    } else {
                      onChange({
                        ...settings,
                        cloudProvidersEnabled: false,
                        ...(settings.provider === 'cloud'
                          ? { provider: 'ollama', demoMode: true }
                          : {}),
                      });
                    }
                  }}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
                Enable Cloud
              </label>
            </div>

            {cloudEnabled && !settings.demoMode && settings.provider === 'cloud' && (() => {
              const selectedCloudId: CloudProviderId = settings.cloudProvider || 'gemini';
              const activeCloudStatus = cloudProviders.find((p) => p.id === selectedCloudId);
              const fallbackMeta = CLOUD_PROVIDER_LABELS[selectedCloudId];
              const envVarName = activeCloudStatus?.envVar || fallbackMeta.envVar;
              const providerLabel = activeCloudStatus?.label || fallbackMeta.label;
              const isConfigured = Boolean(activeCloudStatus?.configured);

              return (
                <div className={`${cardClass} space-y-4`} data-testid="cloud-provider-panel">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Cloud Provider
                      </span>
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {loadingCloudProviders
                          ? 'Checking server secrets...'
                          : `${cloudProviders.filter((p) => p.configured).length} of ${cloudProviders.length || 10} configured on server`}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {(cloudProviders.length > 0
                        ? cloudProviders
                        : (Object.keys(CLOUD_PROVIDER_LABELS) as CloudProviderId[]).map((id) => ({
                            id,
                            label: CLOUD_PROVIDER_LABELS[id].label,
                            shortLabel: CLOUD_PROVIDER_LABELS[id].shortLabel,
                            envVar: CLOUD_PROVIDER_LABELS[id].envVar,
                            configured: false,
                            description: '',
                          }))
                      ).map((cp) => {
                        const active = selectedCloudId === cp.id;
                        return (
                          <button
                            key={cp.id}
                            type="button"
                            data-testid={`cloud-provider-option-${cp.id}`}
                            onClick={() =>
                              onChange({
                                ...settings,
                                provider: 'cloud',
                                demoMode: false,
                                cloudProvider: cp.id,
                              })
                            }
                            title={cp.description || `${cp.label} (${cp.envVar})`}
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left border transition-colors ${
                              active
                                ? 'border-blue-500/45 bg-blue-500/10 text-zinc-950 dark:text-white'
                                : 'border-zinc-200/90 dark:border-white/[0.08] bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-white/[0.18]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium truncate">{cp.shortLabel}</div>
                              <div className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 truncate">
                                {cp.envVar}
                              </div>
                            </div>
                            <span
                              aria-label={cp.configured ? `${cp.shortLabel} configured` : `${cp.shortLabel} not configured`}
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                cp.configured
                                  ? 'bg-emerald-500'
                                  : 'bg-zinc-300 dark:bg-zinc-700'
                              }`}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Server-side API key guidance (keys never enter browser UI) */}
                  <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-[var(--surface-panel)] border border-zinc-200/80 dark:border-white/[0.07] text-xs">
                    <KeyRound
                      className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                        isConfigured ? 'text-emerald-500' : 'text-amber-500'
                      }`}
                    />
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium text-zinc-800 dark:text-zinc-200">
                        {isConfigured
                          ? `${providerLabel} key is active on the server (${envVarName})`
                          : `Server secret required: ${envVarName}`}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                        {isConfigured
                          ? 'All requests are proxied server-side through /api/cloud so credentials stay off the browser.'
                          : `Add ${envVarName} in AI Studio Settings > Secrets or your local .env file, then click Refresh Models.`}
                      </div>
                    </div>
                  </div>

                  {selectedCloudId === 'custom_cloud' && (
                    <div>
                      <label
                        htmlFor="cloud-custom-endpoint"
                        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                      >
                        Custom Cloud HTTPS Base URL (or set CUSTOM_CLOUD_BASE_URL on server)
                      </label>
                      <input
                        id="cloud-custom-endpoint"
                        value={settings.cloudCustomEndpoint || ''}
                        onChange={(e) => update('cloudCustomEndpoint', e.target.value)}
                        placeholder={
                          activeCloudStatus?.defaultBaseUrl || 'https://api.your-provider.com/v1'
                        }
                        className={`${inputClass} font-mono`}
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="cloud-custom-model"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Custom Model ID <span className="font-normal text-zinc-400">(Optional)</span>
                    </label>
                    <input
                      id="cloud-custom-model"
                      value={settings.cloudCustomModel || ''}
                      onChange={(e) => update('cloudCustomModel', e.target.value)}
                      placeholder={
                        selectedCloudId === 'gemini'
                          ? 'e.g. gemini-4-hydrogen'
                          : selectedCloudId === 'anthropic'
                          ? 'e.g. claude-sonnet-4-5'
                          : 'Pin any exact model slug from this provider'
                      }
                      className={`${inputClass} font-mono`}
                    />
                  </div>

                  {/* Prompt Caching & Session Spend Limit */}
                  <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="cloud-caching-toggle"
                        checked={settings.promptCachingEnabled !== false}
                        onChange={(e) => update('promptCachingEnabled', e.target.checked)}
                        className="w-4 h-4 mt-0.5 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                      />
                      <div>
                        <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                          Prompt Caching
                        </div>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          Cache system prompt, tools, and history prefix on supported cloud providers.
                        </p>
                      </div>
                    </label>
                    <div>
                      <label
                        htmlFor="cloud-spend-limit"
                        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        Session Spend Cap (USD){' '}
                        <span className="font-normal text-zinc-400">(0 = off)</span>
                      </label>
                      <input
                        id="cloud-spend-limit"
                        type="number"
                        min={0}
                        step={0.1}
                        data-testid="cloud-spend-limit-input"
                        value={settings.cloudSpendLimitUsd ?? 0}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          update(
                            'cloudSpendLimitUsd',
                            Number.isFinite(parsed) && parsed > 0 ? parsed : 0
                          );
                        }}
                        className={`${inputClass} font-mono py-1.5`}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="text-xs">
                      {connectionStatus.checking ? (
                        <span className="text-zinc-500 dark:text-zinc-400">
                          Checking {providerLabel}...
                        </span>
                      ) : connectionStatus.ok ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                          <Check className="w-3.5 h-3.5" />
                          Connected · {models.length} model{models.length === 1 ? '' : 's'}
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">
                          {connectionStatus.error || `Set ${envVarName} on the server`}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid="cloud-refresh-models-btn"
                      onClick={() => {
                        refreshCloudProviders();
                        onTestConnection();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.09] bg-[var(--surface-panel)] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${connectionStatus.checking ? 'animate-spin' : ''}`}
                      />
                      Test &amp; Refresh Models
                    </button>
                  </div>
                </div>
              );
            })()}

            {!settings.demoMode && settings.provider === 'openai' && (
              <div className={`${cardClass} space-y-4`} data-testid="openai-provider-panel">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Local Server Preset
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {LOCAL_OPENAI_PRESET_KEYS.map((presetKey: OpenAiProviderPreset) => {
                      const preset = OPENAI_PROVIDER_PRESETS[presetKey];
                      const active = (settings.openaiPreset || 'lmstudio') === presetKey;
                      return (
                        <button
                          key={presetKey}
                          type="button"
                          onClick={() =>
                            onChange({
                              ...settings,
                              openaiPreset: presetKey,
                              openaiEndpoint: preset.defaultEndpoint,
                            })
                          }
                          title={preset.description}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                            active
                              ? 'border-indigo-500/40 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                              : 'border-zinc-200 dark:border-white/[0.08] bg-[var(--surface-panel)] text-zinc-600 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-white/[0.18]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="openai-endpoint"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Base URL (ending in /v1)
                    </label>
                    <input
                      id="openai-endpoint"
                      value={settings.openaiEndpoint || ''}
                      onChange={(e) => update('openaiEndpoint', e.target.value)}
                      placeholder="http://127.0.0.1:1234/v1"
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="openai-transport"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Transport
                    </label>
                    <SettingsSelect
                      id="openai-transport"
                      ariaLabel="OpenAI transport"
                      value={settings.transport}
                      onChange={(val) => update('transport', val as 'proxy' | 'direct')}
                      options={[
                        { value: 'proxy', label: 'Server Proxy (/api/openai)' },
                        { value: 'direct', label: 'Direct Browser Fetch' },
                      ]}
                    />
                  </div>
                </div>

                <div className="text-[11.5px] text-zinc-500 dark:text-zinc-400 bg-[var(--surface-panel)] border border-zinc-200/80 dark:border-white/[0.07] rounded-xl px-3 py-2">
                  Local servers usually need no key. If yours requires bearer auth, set{' '}
                  <code className="font-mono text-zinc-700 dark:text-zinc-200">
                    OPENAI_COMPAT_API_KEY
                  </code>{' '}
                  in your server <code className="font-mono">.env</code> (for cloud APIs, use the{' '}
                  <span className="font-medium text-zinc-700 dark:text-zinc-200">Cloud</span> tab).
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-xs">
                    {connectionStatus.checking ? (
                      <span className="text-zinc-500 dark:text-zinc-400">Checking OpenAI-compatible server...</span>
                    ) : connectionStatus.ok ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        Connected · {models.length} model{models.length === 1 ? '' : 's'}
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">
                        Unreachable: {connectionStatus.error || 'Verify local server endpoint'}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onTestConnection}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.09] bg-[var(--surface-panel)] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${connectionStatus.checking ? 'animate-spin' : ''}`} />
                    Test &amp; Refresh Models
                  </button>
                </div>

                {(settings.openaiPreset === 'llamacpp' ||
                  (settings.openaiEndpoint || '').includes(':8080')) && (
                  <LlamaCppControlPanel
                    settings={settings}
                    activeModel={activeModel || models[0]?.name}
                    connectionOk={connectionStatus.ok}
                    onChange={onChange}
                    onTestConnection={onTestConnection}
                  />
                )}
              </div>
            )}

            {!settings.demoMode && (settings.provider || 'ollama') === 'ollama' && (
              <div className={`${cardClass} space-y-4`}>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="ollama-endpoint"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Ollama Endpoint URL
                    </label>
                    <input
                      id="ollama-endpoint"
                      value={settings.endpoint}
                      onChange={(e) => update('endpoint', e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ollama-transport"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                    >
                      Transport
                    </label>
                    <SettingsSelect
                      id="ollama-transport"
                      ariaLabel="Ollama transport"
                      value={settings.transport}
                      onChange={(val) => update('transport', val as 'proxy' | 'direct')}
                      options={[
                        { value: 'proxy', label: 'Server Proxy (/api/ollama)' },
                        { value: 'direct', label: 'Direct Browser Fetch' },
                      ]}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-xs">
                    {connectionStatus.checking ? (
                      <span className="text-zinc-500 dark:text-zinc-400">Checking Ollama daemon...</span>
                    ) : connectionStatus.ok ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5" />
                        Connected {connectionStatus.version ? `(v${connectionStatus.version})` : ''}
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">
                        Unreachable: {connectionStatus.error || 'Start ollama serve locally'}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onTestConnection();
                      refreshRunning();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-white/[0.09] bg-[var(--surface-panel)] text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${connectionStatus.checking ? 'animate-spin' : ''}`} />
                    Test &amp; Refresh Models
                  </button>
                </div>

                {!connectionStatus.ok && (
                  <div className="text-[11.5px] text-zinc-500 dark:text-zinc-400 bg-[var(--surface-panel)] border border-zinc-200/80 dark:border-white/[0.07] rounded-xl p-3 space-y-1">
                    <div>
                      Run Ollama locally with CORS enabled when connecting directly from a browser:
                    </div>
                    <code className="block font-mono text-zinc-800 dark:text-zinc-200">
                      OLLAMA_ORIGINS=&quot;*&quot; ollama serve
                    </code>
                  </div>
                )}

                {/* VRAM & Loaded Models (/api/ps) */}
                <div className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      <Cpu className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500" />
                      Active VRAM &amp; Loaded Models (/api/ps)
                    </span>
                    <button
                      type="button"
                      onClick={refreshRunning}
                      className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
                    >
                      {loadingPs ? 'Checking...' : 'Refresh VRAM'}
                    </button>
                  </div>

                  {runningModels.length === 0 ? (
                    <div className="text-xs text-zinc-500 dark:text-zinc-400">
                      No models currently resident in VRAM.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {runningModels.map((rm) => (
                        <div
                          key={rm.name}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-panel)] text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {rm.name}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 tabular-nums">
                              VRAM {formatBytes(rm.sizeVramBytes)} · Total {formatBytes(rm.sizeBytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleUnload(rm.name)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 shrink-0 transition-colors"
                          >
                            <PowerOff className="w-3 h-3" />
                            Unload
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Installed Models Delete Manager */}
                {connectionStatus.ok && models.length > 0 && (
                  <div className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-2">
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Installed Local Models ({models.length})
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {models.map((m) => (
                        <div
                          key={m.name}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[var(--surface-panel)] border border-zinc-200/80 dark:border-white/[0.07] text-xs"
                        >
                          <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate">
                            {m.name} · {m.parameterSize} · {formatBytes(m.sizeBytes)}
                          </span>
                          {confirmDeleteModel === m.name ? (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleDelete(m.name)}
                                className="px-2 py-0.5 rounded-md bg-red-600 text-white text-[11px] font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteModel(null)}
                                className="px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteModel(m.name)}
                              aria-label={`Delete model ${m.name}`}
                              className="p-1 text-zinc-400 hover:text-red-500 shrink-0 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Model Pull */}
                <form
                  onSubmit={handlePullModel}
                  className="pt-3 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-2"
                >
                  <label
                    htmlFor="pull-model-name"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    Pull Model from Ollama Library
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="pull-model-name"
                      value={pullName}
                      onChange={(e) => setPullName(e.target.value)}
                      placeholder="e.g. qwen2.5-coder:7b or deepseek-r1:8b"
                      className="flex-1 px-3 py-1.5 text-xs font-mono bg-[var(--surface-panel)] border border-zinc-200 dark:border-white/[0.1] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24]"
                    />
                    <button
                      type="submit"
                      disabled={pulling || !pullName.trim()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {pulling ? 'Pulling...' : 'Pull'}
                    </button>
                  </div>
                  {pullStatus && (
                    <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                      {pullStatus} {pullPercent !== null ? `(${pullPercent}%)` : ''}
                    </div>
                  )}
                </form>
              </div>
            )}
          </section>

          {/* Local Voice & Voice Chat */}
          <section
            id="settings-sec-voice"
            data-testid="settings-voice-section"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-voice') ? '' : 'hidden'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Local Voice &amp; Voice Chat
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Read model replies aloud with Ollama voice models (lfm3-audio, Phonon) or local OpenAI-compatible servers (Kokoro, Speaches, Orpheus, Piper, MLX-Audio).
                </p>
              </div>
              <button
                type="button"
                data-testid="settings-voice-preview-btn"
                onClick={handleToggleVoicePreview}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors shrink-0 ${
                  previewSpeaking
                    ? 'border-zinc-900 dark:border-zinc-100 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                    : 'border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-white/[0.06]'
                }`}
              >
                {previewSpeaking ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    Stop Preview
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3 fill-current" />
                    Preview Voice
                  </>
                )}
              </button>
            </div>

            {previewNotice && (
              <p
                data-testid="settings-voice-preview-notice"
                role="status"
                aria-live="polite"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 px-3 py-2 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03]"
              >
                {previewNotice}
              </p>
            )}

            {/* Speech Output (TTS) */}
            <div className={`${cardClass} space-y-3`}>
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <Volume2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                  Speech Output (Text-to-Speech)
                </div>
                <SettingsSelect
                  ariaLabel="Speech output engine"
                  testId="settings-voice-tts-provider"
                  compact
                  value={voiceConfig.ttsProvider}
                  onChange={(val) => {
                    setTtsHealth(null);
                    setPreviewNotice(null);
                    updateVoice({ ttsProvider: val as VoiceTtsProvider });
                  }}
                  className="w-56 shrink-0"
                  options={[
                    {
                      value: 'local',
                      label: 'Local Voice Server',
                      description: 'OpenAI-compatible /v1/audio/speech',
                    },
                    {
                      value: 'browser',
                      label: 'Browser Speech (Built-in)',
                      description: 'Uses system Web Speech voices',
                    },
                  ]}
                />
              </div>

              {voiceConfig.ttsProvider === 'local' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                        Voice Server Preset
                      </label>
                      <SettingsSelect
                        ariaLabel="Local TTS server preset"
                        testId="settings-voice-tts-preset"
                        compact
                        value={voiceConfig.ttsPreset}
                        onChange={(val) => {
                          const presetKey = val as LocalTtsPreset;
                          const preset = LOCAL_TTS_PRESETS[presetKey];
                          setTtsHealth(null);
                          setPreviewNotice(null);
                          updateVoice({
                            ttsPreset: presetKey,
                            ttsEndpoint:
                              presetKey === 'ollama'
                                ? deriveOllamaVoiceEndpoint(settings.endpoint)
                                : preset.defaultEndpoint,
                            ttsModel: preset.defaultModel,
                            ttsVoice: preset.defaultVoice,
                          });
                        }}
                        options={(Object.keys(LOCAL_TTS_PRESETS) as LocalTtsPreset[]).map((key) => ({
                          value: key,
                          label: LOCAL_TTS_PRESETS[key].label,
                          description: LOCAL_TTS_PRESETS[key].description,
                        }))}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                        Server Endpoint
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          aria-label="Local TTS endpoint URL"
                          data-testid="settings-voice-tts-endpoint"
                          value={voiceConfig.ttsEndpoint}
                          onChange={(e) => {
                            setTtsHealth(null);
                            updateVoice({ ttsEndpoint: e.target.value });
                          }}
                          placeholder="http://127.0.0.1:8880/v1"
                          className={`${inputClass} font-mono`}
                        />
                        <button
                          type="button"
                          data-testid="settings-voice-check-tts-btn"
                          disabled={checkingTtsHealth}
                          onClick={handleCheckTtsServer}
                          className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-[11px] font-medium border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-white/[0.06] disabled:opacity-50 transition-colors shrink-0"
                        >
                          <RefreshCw className={`w-3 h-3 ${checkingTtsHealth ? 'animate-spin' : ''}`} />
                          Check
                        </button>
                      </div>
                    </div>
                  </div>

                  {ttsHealth && (
                    <div
                      data-testid="settings-voice-tts-health"
                      role="status"
                      aria-live="polite"
                      className={`text-[11px] px-2.5 py-1.5 rounded-lg border ${
                        ttsHealth.ok && ttsHealth.hasVoiceModels !== false
                          ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {ttsHealth.ok
                        ? ttsHealth.warning ||
                          `Connected · ${ttsHealth.voices.length} voice${ttsHealth.voices.length === 1 ? '' : 's'}, ${ttsHealth.models.length} model${ttsHealth.models.length === 1 ? '' : 's'} discovered`
                        : ttsHealth.error || 'Voice server unreachable'}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                        Voice
                      </label>
                      <SettingsSelect
                        ariaLabel="Local TTS voice"
                        testId="settings-voice-tts-voice"
                        mono
                        compact
                        searchable
                        allowCustom
                        searchPlaceholder="Filter or enter voice ID…"
                        customLabelPrefix="Use voice"
                        value={voiceConfig.ttsVoice}
                        onChange={(val) => updateVoice({ ttsVoice: val })}
                        options={(() => {
                          const presetVoices =
                            LOCAL_TTS_PRESETS[voiceConfig.ttsPreset]?.suggestedVoices || [];
                          const seen = new Set<string>();
                          const merged: SettingsSelectOption[] = [];
                          for (const v of ttsHealth?.voices || []) {
                            if (seen.has(v)) continue;
                            seen.add(v);
                            merged.push({ value: v, label: v, group: 'Server Voices' });
                          }
                          for (const pv of presetVoices) {
                            if (seen.has(pv.value)) continue;
                            seen.add(pv.value);
                            merged.push({
                              value: pv.value,
                              label: pv.label,
                              meta: pv.value,
                              description: pv.description,
                              group: 'Preset Voices',
                            });
                          }
                          if (voiceConfig.ttsVoice && !seen.has(voiceConfig.ttsVoice)) {
                            merged.unshift({
                              value: voiceConfig.ttsVoice,
                              label: voiceConfig.ttsVoice,
                              group: 'Current',
                            });
                          }
                          return merged;
                        })()}
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                          Model ID
                        </label>
                        {voiceConfig.ttsPreset === 'ollama' &&
                          !settings.demoMode &&
                          connectionStatus.ok &&
                          !models.some((m) => isLikelyOllamaVoiceModel(m.name)) && (
                            <button
                              type="button"
                              disabled={pulling}
                              onClick={() => void runPullModel('lfm3-audio')}
                              className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white underline underline-offset-2 disabled:opacity-50"
                            >
                              {pulling ? 'Pulling…' : 'Pull lfm3-audio'}
                            </button>
                          )}
                      </div>
                      <SettingsSelect
                        ariaLabel="Local TTS model"
                        testId="settings-voice-tts-model"
                        mono
                        compact
                        searchable
                        allowCustom
                        searchPlaceholder="Filter or enter model ID (e.g. lfm3-audio)…"
                        customLabelPrefix="Use model"
                        value={voiceConfig.ttsModel}
                        onChange={(val) => updateVoice({ ttsModel: val })}
                        options={(() => {
                          const seen = new Set<string>();
                          const merged: SettingsSelectOption[] = [];
                          if (voiceConfig.ttsPreset === 'ollama') {
                            for (const m of models) {
                              if (!isLikelyOllamaVoiceModel(m.name) || seen.has(m.name)) continue;
                              seen.add(m.name);
                              merged.push({
                                value: m.name,
                                label: m.name,
                                group: 'Installed Ollama Voice Models',
                              });
                            }
                            for (const rec of RECOMMENDED_OLLAMA_VOICE_MODELS) {
                              if (seen.has(rec)) continue;
                              seen.add(rec);
                              merged.push({
                                value: rec,
                                label: rec,
                                description:
                                  rec === 'lfm3-audio'
                                    ? 'Liquid AI multimodal audio/voice model in Ollama'
                                    : rec === 'phonon'
                                    ? 'Ollama native fast neural TTS model'
                                    : 'Liquid AI LFM2.5-Audio model in Ollama',
                                group: 'Recommended Ollama Voice Models',
                              });
                            }
                          }
                          for (const m of ttsHealth?.models || []) {
                            if (seen.has(m)) continue;
                            seen.add(m);
                            merged.push({ value: m, label: m, group: 'Server Models' });
                          }
                          const presetDefault =
                            LOCAL_TTS_PRESETS[voiceConfig.ttsPreset]?.defaultModel;
                          if (presetDefault && !seen.has(presetDefault)) {
                            seen.add(presetDefault);
                            merged.push({
                              value: presetDefault,
                              label: presetDefault,
                              group: 'Preset Default',
                            });
                          }
                          if (voiceConfig.ttsModel && !seen.has(voiceConfig.ttsModel)) {
                            merged.unshift({
                              value: voiceConfig.ttsModel,
                              label: voiceConfig.ttsModel,
                              group: 'Current',
                            });
                          }
                          return merged;
                        })()}
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between cursor-pointer pt-1">
                    <span className="text-xs text-zinc-700 dark:text-zinc-300">
                      Fall back to Browser Speech if the local voice server is offline
                    </span>
                    <input
                      type="checkbox"
                      data-testid="settings-voice-fallback-toggle"
                      checked={voiceConfig.fallbackToBrowserTts}
                      onChange={(e) => updateVoice({ fallbackToBrowserTts: e.target.checked })}
                      className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                    />
                  </label>
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                    Browser Voice
                  </label>
                  <SettingsSelect
                    ariaLabel="Browser speech voice"
                    testId="settings-voice-browser-voice"
                    compact
                    searchable
                    searchPlaceholder="Filter system voices…"
                    value={voiceConfig.browserVoiceName ?? ''}
                    onChange={(val) => updateVoice({ browserVoiceName: val })}
                    options={[
                      { value: '', label: 'System Default Voice' },
                      ...browserVoices.map((v) => ({
                        value: v.name,
                        label: v.name,
                        meta: v.lang,
                      })),
                    ]}
                  />
                </div>
              )}

              {/* Speaking Speed */}
              <div className="pt-1">
                <div className="flex items-center justify-between text-xs mb-1">
                  <label htmlFor="voice-tts-speed" className="text-zinc-600 dark:text-zinc-300">
                    Speaking Speed
                  </label>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                    {voiceConfig.ttsSpeed.toFixed(2)}×
                  </span>
                </div>
                <input
                  id="voice-tts-speed"
                  data-testid="settings-voice-speed"
                  type="range"
                  min="0.75"
                  max="1.5"
                  step="0.05"
                  value={voiceConfig.ttsSpeed}
                  onChange={(e) => updateVoice({ ttsSpeed: parseFloat(e.target.value) })}
                  className="w-full accent-zinc-900 dark:accent-zinc-100"
                />
              </div>
            </div>

            {/* Speech Input (STT) & Voice Chat Behavior */}
            <div className={`${cardClass} space-y-3`}>
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <Mic className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                  Voice Chat Input (Speech-to-Text)
                </div>
                <SettingsSelect
                  ariaLabel="Speech input engine"
                  testId="settings-voice-stt-provider"
                  compact
                  value={voiceConfig.sttProvider}
                  onChange={(val) => {
                    setSttHealth(null);
                    updateVoice({ sttProvider: val as VoiceSttProvider });
                  }}
                  className="w-56 shrink-0"
                  options={[
                    {
                      value: 'browser',
                      label: 'Browser Web Speech',
                      description: 'Instant built-in mic recognition',
                    },
                    {
                      value: 'local',
                      label: 'Local Whisper / STT Server',
                      description: 'OpenAI-compatible /v1/audio/transcriptions',
                    },
                  ]}
                />
              </div>

              {voiceConfig.sttProvider === 'local' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                        STT Server Preset
                      </label>
                      <SettingsSelect
                        ariaLabel="Local STT server preset"
                        testId="settings-voice-stt-preset"
                        compact
                        value={voiceConfig.sttPreset}
                        onChange={(val) => {
                          const presetKey = val as LocalSttPreset;
                          const preset = LOCAL_STT_PRESETS[presetKey];
                          setSttHealth(null);
                          updateVoice({
                            sttPreset: presetKey,
                            sttEndpoint:
                              presetKey === 'ollama'
                                ? deriveOllamaVoiceEndpoint(settings.endpoint)
                                : preset.defaultEndpoint,
                            sttModel: preset.defaultModel,
                          });
                        }}
                        options={(Object.keys(LOCAL_STT_PRESETS) as LocalSttPreset[]).map((key) => ({
                          value: key,
                          label: LOCAL_STT_PRESETS[key].label,
                          description: LOCAL_STT_PRESETS[key].description,
                        }))}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                        STT Endpoint
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          aria-label="Local STT endpoint URL"
                          data-testid="settings-voice-stt-endpoint"
                          value={voiceConfig.sttEndpoint}
                          onChange={(e) => {
                            setSttHealth(null);
                            updateVoice({ sttEndpoint: e.target.value });
                          }}
                          placeholder="http://127.0.0.1:8000/v1"
                          className={`${inputClass} font-mono`}
                        />
                        <button
                          type="button"
                          data-testid="settings-voice-check-stt-btn"
                          disabled={checkingSttHealth}
                          onClick={handleCheckSttServer}
                          className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-[11px] font-medium border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-white/[0.06] disabled:opacity-50 transition-colors shrink-0"
                        >
                          <RefreshCw className={`w-3 h-3 ${checkingSttHealth ? 'animate-spin' : ''}`} />
                          Check
                        </button>
                      </div>
                    </div>
                  </div>

                  {sttHealth && (
                    <div
                      data-testid="settings-voice-stt-health"
                      role="status"
                      aria-live="polite"
                      className={`text-[11px] px-2.5 py-1.5 rounded-lg border ${
                        sttHealth.ok && sttHealth.hasVoiceModels !== false
                          ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {sttHealth.ok
                        ? sttHealth.warning ||
                          `Connected · ${sttHealth.models.length} model${sttHealth.models.length === 1 ? '' : 's'} discovered`
                        : sttHealth.error || 'STT server unreachable'}
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                      Whisper / STT Model
                    </label>
                    <SettingsSelect
                      ariaLabel="Local STT model"
                      testId="settings-voice-stt-model"
                      mono
                      compact
                      searchable
                      allowCustom
                      searchPlaceholder="Filter or enter STT model ID (e.g. Systran/faster-whisper-small)…"
                      customLabelPrefix="Use model"
                      value={voiceConfig.sttModel}
                      onChange={(val) => updateVoice({ sttModel: val })}
                      options={(() => {
                        const seen = new Set<string>();
                        const merged: SettingsSelectOption[] = [];
                        if (voiceConfig.sttPreset === 'ollama') {
                          for (const m of models) {
                            if (!isLikelyOllamaVoiceModel(m.name) || seen.has(m.name)) continue;
                            seen.add(m.name);
                            merged.push({
                              value: m.name,
                              label: m.name,
                              group: 'Installed Ollama Audio Models',
                            });
                          }
                        }
                        for (const m of sttHealth?.models || []) {
                          if (seen.has(m)) continue;
                          seen.add(m);
                          merged.push({ value: m, label: m, group: 'Server Models' });
                        }
                        const presetDefault =
                          LOCAL_STT_PRESETS[voiceConfig.sttPreset]?.defaultModel;
                        if (presetDefault && !seen.has(presetDefault)) {
                          seen.add(presetDefault);
                          merged.push({
                            value: presetDefault,
                            label: presetDefault,
                            group: 'Preset Default',
                          });
                        }
                        if (voiceConfig.sttModel && !seen.has(voiceConfig.sttModel)) {
                          merged.unshift({
                            value: voiceConfig.sttModel,
                            label: voiceConfig.sttModel,
                            group: 'Current',
                          });
                        }
                        return merged;
                      })()}
                    />
                  </div>
                </div>
              )}

              {/* STT Language & Capture Mode (shared by Browser Web Speech & Local Whisper) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                    Speech Input Language
                  </label>
                  <SettingsSelect
                    ariaLabel="Speech input language"
                    testId="settings-voice-stt-language"
                    compact
                    searchable
                    allowCustom
                    searchPlaceholder="Filter or enter ISO language code (e.g. en, es, ja, pt-BR)…"
                    customLabelPrefix="Use language"
                    value={voiceConfig.sttLanguage}
                    onChange={(val) => updateVoice({ sttLanguage: normalizeSttLanguage(val) })}
                    options={(() => {
                      const base: SettingsSelectOption[] = STT_LANGUAGE_OPTIONS.map((opt) => ({
                        value: opt.value,
                        label: opt.label,
                        description:
                          opt.value === 'auto'
                            ? 'Uses browser locale or Whisper auto-detection'
                            : `Browser ${opt.browserLocale} · Whisper "${opt.value}"`,
                      }));
                      if (
                        voiceConfig.sttLanguage &&
                        !base.some((o) => o.value === voiceConfig.sttLanguage)
                      ) {
                        base.unshift({
                          value: voiceConfig.sttLanguage,
                          label: `Custom (${voiceConfig.sttLanguage})`,
                        });
                      }
                      return base;
                    })()}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                    Voice Chat Capture Mode
                  </label>
                  <SettingsSelect
                    ariaLabel="Voice chat capture mode"
                    testId="settings-voice-input-mode"
                    compact
                    value={voiceConfig.voiceChatInputMode}
                    onChange={(val) =>
                      updateVoice({ voiceChatInputMode: val === 'ptt' ? 'ptt' : 'vad' })
                    }
                    options={[
                      {
                        value: 'vad',
                        label: 'Hands-free (VAD)',
                        description: 'Open mic with automatic pause detection',
                      },
                      {
                        value: 'ptt',
                        label: 'Push-to-Talk (Hold Space)',
                        description: 'Hold Space or mic button to speak; ideal for noisy rooms',
                      },
                    ]}
                  />
                </div>
              </div>

              {/* Audio Input & Output Devices */}
              <div className="space-y-2.5 pt-2 border-t border-zinc-200/80 dark:border-white/[0.06]">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                    Audio Devices
                  </div>
                  <button
                    type="button"
                    data-testid="settings-voice-refresh-devices-btn"
                    disabled={loadingAudioDevices}
                    onClick={() => void refreshAudioDevices()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${loadingAudioDevices ? 'animate-spin' : ''}`}
                    />
                    Refresh
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                      Input Microphone
                    </label>
                    <SettingsSelect
                      ariaLabel="Input microphone device"
                      testId="settings-voice-input-device"
                      compact
                      value={voiceConfig.inputDeviceId || ''}
                      onChange={(val) => {
                        updateVoice({ inputDeviceId: val });
                        if (micCalibrating) {
                          stopMicCalibration();
                        }
                      }}
                      options={(() => {
                        const opts: SettingsSelectOption[] = [
                          {
                            value: '',
                            label: 'System default microphone',
                            description: 'Follow OS audio input device',
                          },
                          ...audioInputDevices.map((dev, idx) => ({
                            value: dev.deviceId,
                            label: dev.label || `Microphone ${idx + 1}`,
                          })),
                        ];
                        if (
                          voiceConfig.inputDeviceId &&
                          !opts.some((o) => o.value === voiceConfig.inputDeviceId)
                        ) {
                          opts.push({
                            value: voiceConfig.inputDeviceId,
                            label: 'Saved microphone (disconnected)',
                          });
                        }
                        return opts;
                      })()}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300 mb-1">
                      Speaker Output
                    </label>
                    <SettingsSelect
                      ariaLabel="Speaker output device"
                      testId="settings-voice-output-device"
                      compact
                      disabled={!audioOutputSupported}
                      value={voiceConfig.outputDeviceId || ''}
                      onChange={(val) => updateVoice({ outputDeviceId: val })}
                      options={(() => {
                        const opts: SettingsSelectOption[] = [
                          {
                            value: '',
                            label: audioOutputSupported
                              ? 'System default speaker'
                              : 'System default (browser controlled)',
                            description: audioOutputSupported
                              ? 'Follow OS output device (applies to local TTS audio)'
                              : 'This browser does not expose setSinkId output switching',
                          },
                          ...audioOutputDevices.map((dev, idx) => ({
                            value: dev.deviceId,
                            label: dev.label || `Speaker ${idx + 1}`,
                          })),
                        ];
                        if (
                          voiceConfig.outputDeviceId &&
                          !opts.some((o) => o.value === voiceConfig.outputDeviceId)
                        ) {
                          opts.push({
                            value: voiceConfig.outputDeviceId,
                            label: 'Saved speaker (disconnected)',
                          });
                        }
                        return opts;
                      })()}
                    />
                  </div>
                </div>

                {audioDeviceNotice && (
                  <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
                    {audioDeviceNotice}
                  </p>
                )}
              </div>

              <div className="space-y-2.5 pt-2 border-t border-zinc-200/80 dark:border-white/[0.06]">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs text-zinc-700 dark:text-zinc-300">
                      Real-time barge-in (interrupt speech when you talk)
                    </div>
                    <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                      Uses echo-cancelled mic monitoring to immediately cut TTS when you speak.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-voice-bargein-toggle"
                    checked={voiceConfig.voiceChatBargeIn}
                    onChange={(e) => updateVoice({ voiceChatBargeIn: e.target.checked })}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs text-zinc-700 dark:text-zinc-300">
                      VAD auto-send on natural pause
                    </div>
                    <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                      Automatically detects when you stop speaking and sends your turn
                      {voiceConfig.voiceChatInputMode === 'ptt'
                        ? ' (paused while Push-to-Talk is active).'
                        : '.'}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-voice-vad-toggle"
                    checked={voiceConfig.voiceChatVadAutoSend}
                    onChange={(e) => updateVoice({ voiceChatVadAutoSend: e.target.checked })}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                  />
                </label>

                {(voiceConfig.voiceChatVadAutoSend || voiceConfig.voiceChatBargeIn) && (() => {
                  const thresholds = sensitivityToVadThreshold(voiceConfig.voiceChatVadSensitivity);
                  const speechMarkerPct = Math.min(98, Math.max(2, (thresholds.speechThreshold / 0.16) * 100));
                  const bargeInMarkerPct = Math.min(98, Math.max(4, (thresholds.bargeInThreshold / 0.16) * 100));
                  return (
                    <div className="space-y-3 pl-2.5 border-l-2 border-zinc-200/80 dark:border-white/[0.08]">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {voiceConfig.voiceChatVadAutoSend && (
                          <div>
                            <div className="flex items-center justify-between text-[11px] mb-1">
                              <label
                                htmlFor="settings-voice-vad-silence"
                                className="text-zinc-600 dark:text-zinc-300"
                              >
                                Silence pause before send
                              </label>
                              <span className="font-mono text-zinc-500 tabular-nums">
                                {(voiceConfig.voiceChatVadSilenceMs / 1000).toFixed(2)}s
                              </span>
                            </div>
                            <input
                              id="settings-voice-vad-silence"
                              data-testid="settings-voice-vad-silence"
                              type="range"
                              min={600}
                              max={3000}
                              step={50}
                              value={voiceConfig.voiceChatVadSilenceMs}
                              onChange={(e) =>
                                updateVoice({ voiceChatVadSilenceMs: Number(e.target.value) })
                              }
                              className="w-full accent-zinc-900 dark:accent-zinc-100"
                            />
                          </div>
                        )}
                        <div>
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <label
                              htmlFor="settings-voice-vad-sensitivity"
                              className="text-zinc-600 dark:text-zinc-300"
                            >
                              Mic VAD sensitivity
                            </label>
                            <span className="font-mono text-zinc-500 tabular-nums">
                              {Math.round(voiceConfig.voiceChatVadSensitivity * 100)}%
                            </span>
                          </div>
                          <input
                            id="settings-voice-vad-sensitivity"
                            data-testid="settings-voice-vad-sensitivity"
                            type="range"
                            min={0.1}
                            max={1.0}
                            step={0.05}
                            value={voiceConfig.voiceChatVadSensitivity}
                            onChange={(e) =>
                              updateVoice({ voiceChatVadSensitivity: Number(e.target.value) })
                            }
                            className="w-full accent-zinc-900 dark:accent-zinc-100"
                          />
                        </div>
                      </div>

                      {/* Real-time Mic / VAD Calibration Meter */}
                      <div
                        data-testid="settings-voice-vad-calibration-meter"
                        className="rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)] p-2.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              data-testid="settings-voice-test-mic-btn"
                              onClick={() => void handleToggleMicCalibration()}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                                micCalibrating
                                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20'
                                  : 'bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950'
                              }`}
                            >
                              {micCalibrating ? (
                                <>
                                  <Square className="w-2.5 h-2.5 fill-current" />
                                  Stop Mic Test
                                </>
                              ) : (
                                <>
                                  <Mic className="w-3 h-3" />
                                  Test Mic &amp; Calibrate
                                </>
                              )}
                            </button>
                            {micCalibrating && (
                              <span
                                data-testid="settings-voice-mic-speech-status"
                                className={`text-[11px] font-medium ${
                                  micSpeechDetected
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-zinc-500 dark:text-zinc-400'
                                }`}
                              >
                                {micSpeechDetected ? 'Speech detected' : 'Ambient room level'}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[10.5px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                            <span>
                              RMS <span ref={micMeterRmsRef}>0.000</span>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>VAD {thresholds.speechThreshold.toFixed(3)}</span>
                          </div>
                        </div>

                        <div
                          className="relative h-2.5 w-full rounded-full bg-zinc-200/90 dark:bg-white/[0.08] overflow-visible"
                          aria-label="Live microphone RMS calibration level"
                        >
                          <div className="absolute inset-0 rounded-full overflow-hidden">
                            <div
                              ref={micMeterFillRef}
                              className={`h-full rounded-full transition-[background-color] duration-100 ${
                                micSpeechDetected
                                  ? 'bg-emerald-500 dark:bg-emerald-400'
                                  : 'bg-sky-500/80 dark:bg-sky-400/80'
                              }`}
                              style={{ width: '0%' }}
                            />
                          </div>
                          <div
                            data-testid="settings-voice-vad-threshold-marker"
                            title={`Speech VAD threshold (${thresholds.speechThreshold.toFixed(3)} RMS)`}
                            className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-zinc-900 dark:bg-white rounded-full"
                            style={{ left: `${speechMarkerPct}%` }}
                          />
                          <div
                            data-testid="settings-voice-bargein-threshold-marker"
                            title={`Barge-in interrupt threshold (${thresholds.bargeInThreshold.toFixed(3)} RMS)`}
                            className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-amber-500 dark:bg-amber-400 rounded-full"
                            style={{ left: `${bargeInMarkerPct}%` }}
                          />
                        </div>

                        <div className="flex items-center justify-between text-[10.5px] text-zinc-400 dark:text-zinc-500">
                          <span className="inline-flex items-center gap-3">
                            <span className="inline-flex items-center gap-1">
                              <span className="inline-block w-1.5 h-2.5 rounded-full bg-zinc-900 dark:bg-white" />
                              Speech threshold
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span className="inline-block w-1.5 h-2.5 rounded-full bg-amber-500 dark:bg-amber-400" />
                              Barge-in ({thresholds.bargeInThreshold.toFixed(3)})
                            </span>
                          </span>
                          <span>Keep room noise left of the marker</span>
                        </div>

                        {micCalibrationError && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-300">
                            {micCalibrationError}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-xs text-zinc-700 dark:text-zinc-300">
                    Hands-free auto-listen after assistant finishes speaking
                  </span>
                  <input
                    type="checkbox"
                    data-testid="settings-voice-autolisten-toggle"
                    checked={voiceConfig.voiceChatAutoListen}
                    onChange={(e) => updateVoice({ voiceChatAutoListen: e.target.checked })}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs text-zinc-700 dark:text-zinc-300">
                      Save voice conversations directly to chat history
                    </div>
                    <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                      When off, voice chats stay temporary until you click Save to chat.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-voice-save-history-toggle"
                    checked={voiceConfig.voiceChatSaveToHistory}
                    onChange={(e) => updateVoice({ voiceChatSaveToHistory: e.target.checked })}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-xs text-zinc-700 dark:text-zinc-300">
                    Keep Voice Chat replies concise and conversational
                  </span>
                  <input
                    type="checkbox"
                    data-testid="settings-voice-concise-toggle"
                    checked={voiceConfig.voiceChatConciseReplies}
                    onChange={(e) => updateVoice({ voiceChatConciseReplies: e.target.checked })}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded shrink-0"
                  />
                </label>
              </div>
            </div>
          </section>

          <ImageGenSettingsSection
            imageGen={settings.imageGen}
            visible={isSectionVisible('settings-sec-imagegen')}
            onChange={(nextImageGen) => onChange({ ...settings, imageGen: nextImageGen })}
          />

          {/* Context Compaction & Persistent Memory */}
          <section
            id="settings-sec-memory"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-memory') ? '' : 'hidden'
            }`}
          >
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Context Compaction &amp; Persistent Memory
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Keep long coding sessions within num_ctx and allow models to recall project conventions.
              </p>
            </div>

            <div className={`${cardClass} space-y-3`}>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Auto-compact older conversation turns when approaching context limit
                </span>
                <input
                  type="checkbox"
                  checked={settings.autoCompact}
                  onChange={(e) => update('autoCompact', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              {settings.autoCompact && (
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor="compact-threshold-select"
                    className="text-xs text-zinc-600 dark:text-zinc-400"
                  >
                    Auto-compaction threshold
                  </label>
                  <SettingsSelect
                    id="compact-threshold-select"
                    ariaLabel="Auto-compaction threshold"
                    mono
                    compact
                    value={String(settings.compactThresholdRatio)}
                    onChange={(val) => update('compactThresholdRatio', Number(val))}
                    className="w-52 shrink-0"
                    options={[
                      { value: '0.6', label: '60% of num_ctx' },
                      { value: '0.72', label: '72% of num_ctx (Recommended)' },
                      { value: '0.85', label: '85% of num_ctx' },
                    ]}
                  />
                </div>
              )}

              <label className="flex items-center justify-between cursor-pointer pt-2.5 border-t border-zinc-200/80 dark:border-white/[0.07]">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Enable Persistent Model Memory (inject saved memories + memory tools)
                </span>
                <input
                  type="checkbox"
                  checked={settings.memoryEnabled}
                  onChange={(e) => update('memoryEnabled', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>
            </div>
          </section>

          {/* Model Profiles & System Instructions */}
          <section
            id="settings-sec-profiles"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-profiles') ? '' : 'hidden'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Model Profiles &amp; Prompt Presets
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Switch reusable setups combining instructions, temperature, agent tools, and preferred model.
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                {onSaveCustomProfile && (
                  <button
                    type="button"
                    data-testid="settings-new-profile-btn"
                    onClick={openNewProfileForm}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    New Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPromptPreview((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
                >
                  {showPromptPreview ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  Prompt Preview
                </button>
              </div>
            </div>

            {profiles.length > 0 && onSelectProfile && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {profiles.map((prof) => {
                  const isActive = prof.id === activeProfileId;
                  return (
                    <div
                      key={prof.id}
                      data-testid={`settings-profile-card-${prof.id}`}
                      className={`p-3.5 rounded-xl border transition-colors flex flex-col justify-between gap-2 ${
                        isActive
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                          : 'border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)] hover:border-zinc-300 dark:hover:border-white/[0.14]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectProfile(prof.id)}
                        className="text-left w-full"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                            {prof.name}
                          </span>
                          <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0 tabular-nums">
                            T={prof.temperature}
                          </span>
                        </div>
                        {prof.description && (
                          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 line-clamp-2">
                            {prof.description}
                          </div>
                        )}
                      </button>

                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-200/60 dark:border-white/[0.06] text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500">
                        <span className="truncate">
                          {prof.defaultModel ? prof.defaultModel : prof.agentMode ? 'Agent On' : 'Chat Only'}
                        </span>
                        {!prof.builtIn && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Edit profile ${prof.name}`}
                              onClick={() => openEditProfileForm(prof)}
                              className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            {onDeleteCustomProfile && (
                              confirmDeleteProfileId === prof.id ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteProfileId(null);
                                      onDeleteCustomProfile(prof.id);
                                    }}
                                    className="px-1.5 py-0.5 rounded text-[10.5px] font-medium bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25 transition-colors cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteProfileId(null)}
                                    className="px-1 py-0.5 rounded text-[10.5px] text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`Delete profile ${prof.name}`}
                                  onClick={() => setConfirmDeleteProfileId(prof.id)}
                                  className="p-1 rounded text-zinc-400 hover:text-red-500 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {profileFormOpen && onSaveCustomProfile && (
              <form
                onSubmit={handleSaveProfileForm}
                data-testid="settings-profile-form"
                className={`${cardClass} space-y-3`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {editingProfileId ? 'Edit Custom Profile' : 'Create Custom Profile'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProfileFormOpen(false)}
                    aria-label="Cancel profile editor"
                    className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="profile-name-input"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Profile Name
                    </label>
                    <input
                      id="profile-name-input"
                      data-testid="profile-name-input"
                      type="text"
                      required
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      placeholder="e.g. Grant Proposal Writer"
                      className={`${inputClass} py-1.5`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="profile-model-select"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Default Model (Optional)
                    </label>
                    <SettingsSelect
                      id="profile-model-select"
                      ariaLabel="Profile default model"
                      mono
                      compact
                      searchable
                      clearable
                      clearLabel="Keep current session model"
                      placeholder="Keep current session model"
                      value={profileModel}
                      onChange={(val) => setProfileModel(val)}
                      options={nonEmbeddingModels.map((m) => ({
                        value: m.name,
                        label: m.name,
                        meta: m.parameterSize || undefined,
                        badge: m.isVision ? 'vision' : m.isReasoning ? 'reasoning' : undefined,
                      }))}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="profile-desc-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                  >
                    Short Description
                  </label>
                  <input
                    id="profile-desc-input"
                    type="text"
                    value={profileDesc}
                    onChange={(e) => setProfileDesc(e.target.value)}
                    placeholder="What this profile specializes in..."
                    className={`${inputClass} py-1.5`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-instructions-input"
                    className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                  >
                    System Instructions
                  </label>
                  <textarea
                    id="profile-instructions-input"
                    data-testid="profile-instructions-input"
                    rows={3}
                    value={profileInstructions}
                    onChange={(e) => setProfileInstructions(e.target.value)}
                    placeholder="Instructions layered on top of Foundry's workspace tools and formats..."
                    className={`${inputClass} font-mono`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-4 text-xs text-zinc-700 dark:text-zinc-300">
                    <label className="inline-flex items-center gap-1.5">
                      <span>Temp:</span>
                      <input
                        type="number"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={profileTemp}
                        onChange={(e) => setProfileTemp(Number(e.target.value))}
                        className="w-16 px-2 py-1 text-xs font-mono bg-[var(--surface-panel)] border border-zinc-200 dark:border-white/[0.1] rounded-lg"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={profileAgent}
                        onChange={(e) => setProfileAgent(e.target.checked)}
                        className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                      />
                      <span>Agent Tools</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={profileThink}
                        onChange={(e) => setProfileThink(e.target.checked)}
                        className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                      />
                      <span>Thinking</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setProfileFormOpen(false)}
                      className="px-2.5 py-1 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      data-testid="save-profile-submit"
                      className="px-3 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
                    >
                      Save Profile
                    </button>
                  </div>
                </div>
              </form>
            )}

            <label className="flex items-center justify-between cursor-pointer pt-1">
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                Append extra custom instructions on top of active profile
              </span>
              <input
                type="checkbox"
                checked={isCustomPromptMode}
                onChange={(e) => update('systemPreset', e.target.checked ? 'custom' : 'standard')}
                className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
              />
            </label>

            {isCustomPromptMode && (
              <textarea
                aria-label="Custom system prompt"
                rows={3}
                value={settings.customSystemPrompt}
                onChange={(e) => update('customSystemPrompt', e.target.value)}
                placeholder="Add custom instructions layered on top of Foundry's active profile and workspace context..."
                className={`${inputClass} font-mono bg-[var(--surface-subtle)]`}
              />
            )}

            {showPromptPreview && (
              <pre className="max-h-52 overflow-y-auto p-3.5 rounded-xl border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-subtle)] text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed">
                {effectivePromptPreview}
              </pre>
            )}
          </section>

          {/* Appearance & Studio Theme Presets */}
          <section
            id="settings-sec-appearance"
            data-testid="settings-appearance-section"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-appearance') ? '' : 'hidden'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                  <Palette className="w-4 h-4 text-zinc-400 dark:text-zinc-500" />
                  Appearance &amp; Theme
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Choose your color mode and Studio theme preset across chat, Library, and Studio.
                  {(themePreference ?? theme) === 'system' && (
                    <span className="ml-1 font-medium text-zinc-700 dark:text-zinc-300">
                      (Following system: {theme === 'dark' ? 'Dark' : 'Light'})
                    </span>
                  )}
                </p>
              </div>
              {(onChangeThemePreference || onChangeTheme) && (
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--surface-subtle)] border border-zinc-200/70 dark:border-white/[0.06] shrink-0">
                  <button
                    type="button"
                    data-testid="settings-theme-mode-system"
                    aria-pressed={(themePreference ?? theme) === 'system'}
                    onClick={() => {
                      if (onChangeThemePreference) onChangeThemePreference('system');
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      (themePreference ?? theme) === 'system'
                        ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-50 shadow-2xs dark:shadow-none'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>Auto</span>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-theme-mode-dark"
                    aria-pressed={(themePreference ?? theme) === 'dark'}
                    onClick={() => {
                      if (onChangeThemePreference) onChangeThemePreference('dark');
                      else onChangeTheme?.('dark');
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      (themePreference ?? theme) === 'dark'
                        ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-50 shadow-2xs dark:shadow-none'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Moon className="w-3.5 h-3.5" />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-theme-mode-light"
                    aria-pressed={(themePreference ?? theme) === 'light'}
                    onClick={() => {
                      if (onChangeThemePreference) onChangeThemePreference('light');
                      else onChangeTheme?.('light');
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      (themePreference ?? theme) === 'light'
                        ? 'bg-[var(--surface-elevated)] text-zinc-950 dark:text-zinc-50 shadow-2xs dark:shadow-none'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                    <span>Light</span>
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {STUDIO_THEME_PRESETS.map((item) => {
                const isSelected = themePreset === item.id;
                const swatches = theme === 'dark' ? item.darkSwatches : item.lightSwatches;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`settings-theme-preset-${item.id}`}
                    aria-pressed={isSelected}
                    onClick={() => onChangeThemePreset?.(item.id)}
                    className={`p-3 rounded-xl border text-left transition-colors flex items-center gap-3 cursor-pointer ${
                      isSelected
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                        : 'border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-card)] hover:border-zinc-300 dark:hover:border-white/[0.14]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="flex items-center shrink-0 rounded-lg overflow-hidden border border-black/10 dark:border-white/[0.14] w-11 h-7"
                    >
                      <span className="w-1/3 h-full" style={{ backgroundColor: swatches[0] }} />
                      <span className="w-1/3 h-full" style={{ backgroundColor: swatches[1] }} />
                      <span className="w-1/3 h-full" style={{ backgroundColor: swatches[2] }} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {item.name}
                      </span>
                      <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                        {item.tagline}
                      </span>
                    </span>
                    {isSelected && (
                      <Check
                        className="w-4 h-4 shrink-0"
                        style={{ color: 'var(--accent-hex)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Agent & Surgical Patching */}
          <section
            id="settings-sec-agent"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-agent') ? '' : 'hidden'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Agentic Tools &amp; Surgical Patching
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Allow models to inspect files, search code, run commands, and apply surgical diffs.
                </p>
              </div>
              <SettingsSelect
                ariaLabel="Max agent steps"
                testId="settings-max-agent-steps"
                mono
                compact
                value={String(settings.maxAgentSteps)}
                onChange={(val) => update('maxAgentSteps', Number(val))}
                className="w-52 shrink-0"
                options={[
                  { value: '3', label: 'Max 3 steps' },
                  { value: '6', label: 'Max 6 steps' },
                  { value: '10', label: 'Max 10 steps' },
                  { value: '20', label: 'Max 20 steps' },
                  { value: '0', label: 'Endless (until done)' },
                ]}
              />
            </div>

            {settings.maxAgentSteps === 0 && (
              <p
                data-testid="settings-endless-steps-note"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 px-3 py-2 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-zinc-50/80 dark:bg-white/[0.03] leading-relaxed"
              >
                Endless steps enabled — the agent keeps iterating until the task finishes cleanly or you click Stop. Loop protection remains active to break out of repetitive tool calls.
              </p>
            )}

            <div className="space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Enable Autonomous Agent Mode (files, artifacts, search, patch, commands, compaction)
                </span>
                <input
                  type="checkbox"
                  checked={settings.agentMode}
                  onChange={(e) => update('agentMode', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Enable Free Web Search &amp; Docs URL Fetch (web_search, fetch_url)
                </span>
                <input
                  type="checkbox"
                  checked={settings.webToolsEnabled}
                  onChange={(e) => update('webToolsEnabled', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              <div className="space-y-1.5">
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <span className="text-xs text-zinc-700 dark:text-zinc-300">
                      Auto-run Python scripts (computation &amp; charts)
                    </span>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Runs isolated math, data, and graphing scripts automatically via{' '}
                      <code className="font-mono">run_python</code> without shell approval prompts. Uploaded CSV and JSON files are staged automatically.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-python-tool-toggle"
                    checked={settings.pythonToolEnabled !== false}
                    onChange={(e) => update('pythonToolEnabled', e.target.checked)}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded mt-0.5 shrink-0"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 pl-0.5">
                  <span
                    data-testid="settings-python-status-line"
                    className="font-mono text-[10.5px] text-zinc-500 dark:text-zinc-400 min-w-0 break-words"
                  >
                    {recheckingPython
                      ? 'Checking Python runtime...'
                      : pythonStatus
                      ? pythonStatus.available
                        ? `Python ${pythonStatus.version}${
                            pythonStatus.packages.length > 0
                              ? ` · ${pythonStatus.packages.join(', ')}`
                              : ' · stdlib + SVG charts'
                          }`
                        : pythonStatus.error || 'Python 3 not detected on PATH'
                      : 'Detecting Python 3...'}
                  </span>
                  <button
                    type="button"
                    data-testid="settings-recheck-python-btn"
                    disabled={recheckingPython}
                    onClick={async () => {
                      setRecheckingPython(true);
                      try {
                        const refreshed = await getPythonRuntimeStatus({ refresh: true });
                        if (mountedRef.current) {
                          setPythonStatus(refreshed);
                        }
                        if (refreshed.ok) {
                          onPythonStatusUpdated?.(refreshed);
                        }
                      } finally {
                        if (mountedRef.current) {
                          setRecheckingPython(false);
                        }
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.07] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  >
                    <RefreshCw
                      className={`w-3 h-3 shrink-0 ${recheckingPython ? 'animate-spin' : ''}`}
                    />
                    <span>{recheckingPython ? 'Checking...' : 'Re-check Python'}</span>
                  </button>
                </div>

                {pythonStatus?.available &&
                  (() => {
                    const installInfo = buildPythonInstallCommand(pythonStatus.packages);
                    if (!installInfo.command) return null;
                    return (
                      <div
                        data-testid="settings-python-pip-hint"
                        className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/70 dark:border-white/[0.07] bg-zinc-50/80 dark:bg-white/[0.025] px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                            Install scientific &amp; plotting libraries, then click Re-check Python:
                          </div>
                          <code className="block font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate mt-0.5">
                            {installInfo.command}
                          </code>
                        </div>
                        <button
                          type="button"
                          data-testid="settings-copy-pip-btn"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(installInfo.command!);
                              setCopiedPipCmd(true);
                              window.setTimeout(() => {
                                if (mountedRef.current) setCopiedPipCmd(false);
                              }, 1600);
                            } catch {
                              // ignore clipboard error
                            }
                          }}
                          aria-label="Copy pip install command"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/70 dark:hover:bg-white/[0.08] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          {copiedPipCmd ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3 shrink-0" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })()}
              </div>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div className="min-w-0">
                  <span className="text-xs text-zinc-700 dark:text-zinc-300">
                    Lean Everyday Mode in general chats
                  </span>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Keeps prompts compact and faster for local models when no folder or workspace files are attached; unlocks coding and shell tools automatically once a workspace is active.
                    <span className="block mt-0.5 font-mono text-[10.5px] text-zinc-500 dark:text-zinc-400">
                      Current chat: {workspaceToolsEnabled ? 'Workspace tools active' : 'Everyday mode (lean prompt)'}
                    </span>
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-testid="settings-everyday-mode-toggle"
                  checked={settings.autoLeanEverydayMode !== false}
                  onChange={(e) => update('autoLeanEverydayMode', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded mt-0.5 shrink-0"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Require approval before executing shell commands
                </span>
                <input
                  type="checkbox"
                  checked={settings.requireCommandApproval}
                  onChange={(e) => update('requireCommandApproval', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Require approval before deleting workspace files
                </span>
                <input
                  type="checkbox"
                  checked={settings.requireDeleteApproval}
                  onChange={(e) => update('requireDeleteApproval', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <span className="text-xs text-zinc-700 dark:text-zinc-300">
                    Auto-approve surgical patches (files &amp; artifacts)
                  </span>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Apply <code className="font-mono">patch_file</code> and{' '}
                    <code className="font-mono">patch_artifact</code> diffs automatically without prompting.
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-testid="settings-auto-approve-patches"
                  checked={!settings.requirePatchApproval}
                  onChange={(e) => {
                    const autoApprove = e.target.checked;
                    onChange({
                      ...settings,
                      autoApprovePatches: autoApprove,
                      requirePatchApproval: !autoApprove,
                    });
                  }}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded mt-0.5 shrink-0"
                />
              </label>

              {/* Fine-Grained Tool Approval Rules */}
              <div className={`mt-3 ${cardClass} space-y-3`} data-testid="approval-rules-card">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      <Shield className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                      Tool Approval Rules
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                      Auto-allow or always-deny matching commands, file patches, deletes, MCP tools, or browser URLs. Deny rules always take priority, and chained shell commands never inherit allow rules.
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = rulePatternDraft.trim();
                    if (!trimmed) return;
                    const nextRules = upsertApprovalRule(settings.approvalRules || [], {
                      tool: ruleToolDraft,
                      pattern: trimmed,
                      action: ruleActionDraft,
                      scope: 'persistent',
                    });
                    onChange({ ...settings, approvalRules: nextRules });
                    setRulePatternDraft('');
                  }}
                  className="grid grid-cols-1 sm:grid-cols-[110px_92px_1fr_auto] gap-2 items-end"
                >
                  <div>
                    <label
                      htmlFor="approval-rule-tool"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Tool
                    </label>
                    <SettingsSelect
                      id="approval-rule-tool"
                      testId="approval-rule-tool-select"
                      ariaLabel="Approval rule tool"
                      value={ruleToolDraft}
                      onChange={(val) => setRuleToolDraft(val as ApprovalRuleTool)}
                      options={[
                        { value: 'command', label: 'Command' },
                        { value: 'patch', label: 'Patch' },
                        { value: 'delete', label: 'Delete' },
                        { value: 'mcp', label: 'MCP Tool' },
                        { value: 'browser', label: 'Browser' },
                      ]}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="approval-rule-action"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Action
                    </label>
                    <SettingsSelect
                      id="approval-rule-action"
                      testId="approval-rule-action-select"
                      ariaLabel="Approval rule action"
                      value={ruleActionDraft}
                      onChange={(val) => setRuleActionDraft(val as ApprovalRuleAction)}
                      options={[
                        { value: 'allow', label: 'Allow' },
                        { value: 'deny', label: 'Deny' },
                      ]}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="approval-rule-pattern"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Pattern (* wildcard)
                    </label>
                    <input
                      id="approval-rule-pattern"
                      data-testid="approval-rule-pattern-input"
                      type="text"
                      value={rulePatternDraft}
                      onChange={(e) => setRulePatternDraft(e.target.value)}
                      placeholder="e.g. npm test*, git status*, src/*"
                      className={inputClass}
                    />
                  </div>
                  <button
                    type="submit"
                    data-testid="approval-rule-add-btn"
                    disabled={!rulePatternDraft.trim()}
                    className="inline-flex items-center justify-center gap-1 h-[34px] px-3 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Rule
                  </button>
                </form>

                {(settings.approvalRules || []).length > 0 ? (
                  <div className="space-y-1.5" data-testid="persistent-approval-rules-list">
                    {(settings.approvalRules || []).map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded shrink-0 ${
                              rule.action === 'deny'
                                ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {rule.action === 'deny' ? 'Deny' : 'Allow'}
                          </span>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 shrink-0">
                            {formatApprovalToolLabel(rule.tool)}
                          </span>
                          <code className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate">
                            {rule.pattern}
                          </code>
                        </div>
                        <button
                          type="button"
                          aria-label={`Delete rule ${rule.action} ${rule.pattern}`}
                          onClick={() =>
                            onChange({
                              ...settings,
                              approvalRules: removeApprovalRule(settings.approvalRules || [], rule.id),
                            })
                          }
                          className="p-1 rounded-md text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    No saved rules yet. Add a pattern above or save one directly from any approval prompt.
                  </p>
                )}

                {sessionApprovalRules.length > 0 && (
                  <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.07] space-y-1.5" data-testid="session-approval-rules-list">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                        Active Session Rules ({sessionApprovalRules.length})
                      </span>
                      {onClearSessionApprovalRules && (
                        <button
                          type="button"
                          onClick={onClearSessionApprovalRules}
                          className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white underline"
                        >
                          Clear session rules
                        </button>
                      )}
                    </div>
                    {sessionApprovalRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-zinc-200/60 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-white/[0.02] text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded shrink-0 ${
                              rule.action === 'deny'
                                ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {rule.action === 'deny' ? 'Deny' : 'Allow'}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-white/[0.08] text-zinc-600 dark:text-zinc-300 shrink-0">
                            Session
                          </span>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400 shrink-0">
                            {formatApprovalToolLabel(rule.tool)}
                          </span>
                          <code className="font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate">
                            {rule.pattern}
                          </code>
                        </div>
                        {onRemoveSessionApprovalRule && (
                          <button
                            type="button"
                            aria-label={`Delete session rule ${rule.pattern}`}
                            onClick={() => onRemoveSessionApprovalRule(rule.id)}
                            className="p-1 rounded-md text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* OS-Level Command Sandbox */}
              <div className={`mt-3 ${cardClass} space-y-3`} data-testid="sandbox-settings-card">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      <Shield className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                      OS-Level Command Sandbox
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                      Isolate shell commands and persistent terminals with OS sandboxing when available.
                    </p>
                  </div>
                  {sandboxCaps && (
                    <span
                      data-testid="sandbox-backend-label"
                      className="text-[10px] font-mono px-2 py-0.5 rounded-md border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-600 dark:text-zinc-300 shrink-0"
                    >
                      {sandboxCaps.recommendedBackend}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
                  <div>
                    <label
                      htmlFor="sandbox-mode-select"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Sandbox Mode
                    </label>
                    <SettingsSelect
                      id="sandbox-mode-select"
                      testId="sandbox-mode-select"
                      ariaLabel="Sandbox mode"
                      compact
                      value={settings.sandboxMode || 'off'}
                      onChange={(val) => update('sandboxMode', val as SandboxMode)}
                      options={[
                        { value: 'off', label: 'Off (host workspace directory)' },
                        { value: 'workspace-write', label: 'Workspace-Write (isolated outside repo)' },
                        { value: 'read-only', label: 'Read-Only (blocks writes)' },
                      ]}
                    />
                  </div>

                  <label className="flex items-center gap-2 cursor-pointer pt-4 sm:pt-5">
                    <input
                      type="checkbox"
                      data-testid="sandbox-network-toggle"
                      disabled={(settings.sandboxMode || 'off') === 'off'}
                      checked={Boolean(settings.sandboxAllowNetwork)}
                      onChange={(e) => update('sandboxAllowNetwork', e.target.checked)}
                      className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded disabled:opacity-40"
                    />
                    <span className="text-xs text-zinc-700 dark:text-zinc-300">
                      Allow outbound network in sandbox
                    </span>
                  </label>
                </div>

                {sandboxCaps?.notes && (
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    {sandboxCaps.notes}
                  </p>
                )}
              </div>

              {/* Auto-Verify & Auto-Fix Loop */}
              <div className={`mt-3 ${cardClass} space-y-3`}>
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Auto-Verify &amp; Auto-Fix After Edits
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Automatically verify changes after code edits and feed errors back to auto-fix.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-autoverify-toggle"
                    checked={settings.autoVerifyEnabled}
                    onChange={(e) => update('autoVerifyEnabled', e.target.checked)}
                    className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded mt-0.5 shrink-0"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="auto-verify-command"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Verification Command
                    </label>
                    <input
                      id="auto-verify-command"
                      data-testid="settings-autoverify-command"
                      value={settings.autoVerifyCommand}
                      onChange={(e) => update('autoVerifyCommand', e.target.value)}
                      placeholder="auto, npm test, npx tsc --noEmit, pytest"
                      className={`${inputClass} font-mono py-1.5`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="auto-verify-retries"
                      className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                    >
                      Max Auto-Fix Retries
                    </label>
                    <SettingsSelect
                      id="auto-verify-retries"
                      testId="settings-autoverify-retries"
                      ariaLabel="Max auto-fix retries"
                      mono
                      compact
                      value={String(settings.autoVerifyMaxRetries)}
                      onChange={(val) => update('autoVerifyMaxRetries', Number(val))}
                      options={[
                        { value: '1', label: '1 retry' },
                        { value: '2', label: '2 retries' },
                        { value: '3', label: '3 retries' },
                      ]}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 mr-1">
                    Presets:
                  </span>
                  {(
                    [
                      { label: 'auto', command: 'auto' },
                      { label: 'npm test', command: 'npm test' },
                      { label: 'npx tsc --noEmit', command: 'npx tsc --noEmit' },
                      { label: 'npm run build', command: 'npm run build' },
                      { label: 'pytest', command: 'pytest' },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.command}
                      type="button"
                      onClick={() => update('autoVerifyCommand', preset.command)}
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-mono transition-colors ${
                        settings.autoVerifyCommand.trim().toLowerCase() === preset.command
                          ? 'border-zinc-400 dark:border-white/[0.24] bg-zinc-200/70 dark:bg-white/[0.1] text-zinc-950 dark:text-white'
                          : 'border-zinc-200 dark:border-white/[0.08] bg-[var(--surface-panel)] text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              {/* MCP Servers */}
              <div className="mt-3">
                <McpServersSection
                  servers={settings.mcpServers || []}
                  discoveredTools={mcpTools}
                  onChangeServers={(next) => update('mcpServers', next)}
                  onRefreshTools={onRefreshMcpTools}
                />
              </div>
            </div>
          </section>

          {/* Sampling & Context Parameters */}
          <section
            id="settings-sec-inference"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-inference') ? '' : 'hidden'
            }`}
          >
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Inference Parameters
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="param-temp" className="text-zinc-600 dark:text-zinc-300">
                    Temperature
                  </label>
                  <span className="font-mono text-zinc-500 tabular-nums">{settings.temperature}</span>
                </div>
                <input
                  id="param-temp"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={settings.temperature}
                  onChange={(e) => update('temperature', Number(e.target.value))}
                  className="w-full accent-zinc-900 dark:accent-zinc-100"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <label htmlFor="param-top-p" className="text-zinc-600 dark:text-zinc-300">
                    Top P
                  </label>
                  <span className="font-mono text-zinc-500 tabular-nums">{settings.topP}</span>
                </div>
                <input
                  id="param-top-p"
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={settings.topP}
                  onChange={(e) => update('topP', Number(e.target.value))}
                  className="w-full accent-zinc-900 dark:accent-zinc-100"
                />
              </div>

              <div>
                <label
                  htmlFor="param-ctx"
                  className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                >
                  Context Window (num_ctx)
                </label>
                <SettingsSelect
                  id="param-ctx"
                  ariaLabel="Context window"
                  mono
                  value={String(settings.numCtx)}
                  onChange={(val) => {
                    const nextCtx = Number(val);
                    onChange({
                      ...settings,
                      numCtx: nextCtx,
                      ...(settings.llamaCpp
                        ? {
                            llamaCpp: normalizeLlamaCppConfig(
                              { ...DEFAULT_LLAMACPP_CONFIG, ...settings.llamaCpp, ctxSize: nextCtx },
                              nextCtx
                            ),
                          }
                        : {}),
                    });
                  }}
                  options={(() => {
                    const base = [4096, 8192, 16384, 32768, 65536, 131072];
                    if (!base.includes(settings.numCtx) && settings.numCtx >= 512) {
                      base.push(settings.numCtx);
                      base.sort((a, b) => a - b);
                    }
                    return base.map((n) => ({
                      value: String(n),
                      label: `${n.toLocaleString()} tokens`,
                    }));
                  })()}
                />
              </div>

              <div>
                <label
                  htmlFor="param-max-tokens"
                  className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                >
                  Max Output Tokens
                </label>
                <SettingsSelect
                  id="param-max-tokens"
                  ariaLabel="Max output tokens"
                  mono
                  value={String(settings.maxTokens)}
                  onChange={(val) => update('maxTokens', Number(val))}
                  options={[
                    { value: '2048', label: '2,048 tokens' },
                    { value: '4096', label: '4,096 tokens' },
                    { value: '8192', label: '8,192 tokens' },
                    { value: '16384', label: '16,384 tokens' },
                  ]}
                />
              </div>

              <div>
                <label
                  htmlFor="param-max-thinking"
                  className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                >
                  Max Thinking Tokens
                </label>
                <SettingsSelect
                  id="param-max-thinking"
                  ariaLabel="Max thinking tokens"
                  mono
                  value={String(settings.maxThinkingTokens)}
                  onChange={(val) => update('maxThinkingTokens', Number(val))}
                  options={[
                    { value: '0', label: 'Unlimited' },
                    { value: '256', label: '256 tokens' },
                    { value: '512', label: '512 tokens' },
                    { value: '1024', label: '1,024 tokens' },
                    { value: '2048', label: '2,048 tokens' },
                  ]}
                />
              </div>

              <div>
                <label
                  htmlFor="param-thinking-level"
                  className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                >
                  Default Thinking Effort
                </label>
                <SettingsSelect
                  id="param-thinking-level"
                  testId="settings-thinking-level-select"
                  ariaLabel="Default thinking effort"
                  mono
                  value={settings.autoThink !== false ? 'auto' : settings.thinkingLevel || 'medium'}
                  onChange={(val) => {
                    if (val === 'auto') {
                      onChange({
                        ...settings,
                        autoThink: true,
                      });
                      return;
                    }
                    const level = val as 'off' | 'minimal' | 'low' | 'medium' | 'high';
                    onChange({
                      ...settings,
                      autoThink: false,
                      thinkingLevel: level,
                      thinkEnabled: level !== 'off',
                    });
                  }}
                  options={[
                    { value: 'auto', label: 'Auto (Adaptive by query)' },
                    { value: 'minimal', label: 'Minimal (where supported)' },
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'high', label: 'High' },
                    { value: 'off', label: 'Off (where supported)' },
                  ]}
                />
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                  Auto detects whether thinking helps and picks effort depth per query (clamped to valid model options).
                </p>
              </div>

              {settings.autoThink !== false && (
                <>
                  <div>
                    <label
                      htmlFor="param-autothink-classifier"
                      className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                    >
                      Auto Think Classifier
                    </label>
                    <SettingsSelect
                      id="param-autothink-classifier"
                      testId="settings-autothink-classifier-select"
                      ariaLabel="Auto Think classifier"
                      mono
                      value={settings.autoThinkClassifier || 'auto'}
                      onChange={(val) =>
                        update(
                          'autoThinkClassifier',
                          val as 'auto' | 'active_model' | 'decision_model' | 'heuristic'
                        )
                      }
                      options={[
                        { value: 'auto', label: 'Auto — Smart (Recommended)' },
                        { value: 'active_model', label: 'Active Model (think: off)' },
                        { value: 'decision_model', label: 'Decision Model' },
                        { value: 'heuristic', label: 'Local Heuristics Only' },
                      ]}
                    />
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                      Smart uses your Decision Model if configured, else a fast zero-swap probe on the loaded model with heuristic fallback.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="param-autothink-sensitivity"
                      className="block text-xs text-zinc-600 dark:text-zinc-300 mb-1.5"
                    >
                      Auto Think Sensitivity
                    </label>
                    <SettingsSelect
                      id="param-autothink-sensitivity"
                      testId="settings-autothink-sensitivity-select"
                      ariaLabel="Auto Think sensitivity"
                      mono
                      value={settings.autoThinkSensitivity || 'balanced'}
                      onChange={(val) =>
                        update(
                          'autoThinkSensitivity',
                          val as 'conservative' | 'balanced' | 'thorough'
                        )
                      }
                      options={[
                        { value: 'conservative', label: 'Conservative — Faster' },
                        { value: 'balanced', label: 'Balanced — Default' },
                        { value: 'thorough', label: 'Thorough — Deeper' },
                      ]}
                    />
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                      Shifts how readily Auto Think enables or steps up reasoning depth.
                    </p>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Local Model Routing & Decision Model */}
          <section
            id="settings-sec-routing"
            className={`space-y-3 pt-5 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${isSectionVisible('settings-sec-routing') ? '' : 'hidden'}`}
            data-testid="model-routing-section"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                  <GitFork className="w-4 h-4 text-zinc-400 dark:text-zinc-500" />
                  Local Model Routing <span className="text-xs font-normal text-zinc-400">(Optional)</span>
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Route prompts across your local specialist models using a specified decision model (if any) or local heuristics, with explicit tie &amp; ambiguity handling.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  data-testid="model-routing-toggle"
                  checked={Boolean(settings.modelRouting?.enabled)}
                  onChange={(e) =>
                    update('modelRouting', {
                      enabled: e.target.checked,
                      decisionModel: settings.modelRouting?.decisionModel ?? '',
                      fastModel: settings.modelRouting?.fastModel || '',
                      codingModel: settings.modelRouting?.codingModel || '',
                      reasoningModel: settings.modelRouting?.reasoningModel || '',
                      visionModel: settings.modelRouting?.visionModel || '',
                      confidenceThreshold:
                        settings.modelRouting?.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD,
                      tieMargin: settings.modelRouting?.tieMargin ?? DEFAULT_TIE_MARGIN,
                      ambiguityPolicy:
                        settings.modelRouting?.ambiguityPolicy ?? DEFAULT_AMBIGUITY_POLICY,
                    })
                  }
                  className="rounded border-zinc-300 dark:border-white/20"
                />
                Enable Routing
              </label>
            </div>

            {settings.modelRouting?.enabled && (() => {
              const routing = settings.modelRouting;
              const selectedDecisionModel: DecisionModelId = routing?.decisionModel ?? '';
              const decisionSpec = parseDecisionModelSpec(selectedDecisionModel);
              const isSelectedSystemOne =
                decisionSpec.kind === 'ollama' &&
                isOllamaSystemOneDecisionModel(decisionSpec.model);
              const activeTieMargin = routing?.tieMargin ?? DEFAULT_TIE_MARGIN;
              const activeConfidence = routing?.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
              const activePolicy: RoutingAmbiguityPolicy =
                routing?.ambiguityPolicy ?? DEFAULT_AMBIGUITY_POLICY;
              const effectiveActiveModel = activeModel || nonEmbeddingModels[0]?.name || '';

              const sortedOllamaDecisionModels = [...nonEmbeddingModels].sort((a, b) => {
                const rank = (m: OllamaModelInfo) => {
                  const tag = isLikelyLocalDecisionModel(m);
                  if (tag === 'systemone') return 0;
                  if (tag === 'dedicated') return 1;
                  if (tag === 'lightweight') return 2;
                  return 3;
                };
                const rDiff = rank(a) - rank(b);
                if (rDiff !== 0) return rDiff;
                return (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity);
              });

              const selectValue =
                decisionSpec.kind === 'ollama'
                  ? formatOllamaDecisionModelId(decisionSpec.model)
                  : selectedDecisionModel;
              const showCloudDecisionOptions = cloudEnabled || decisionSpec.kind === 'gemini';

              const decisionSelectOptions: SettingsSelectOption[] = [
                {
                  value: '',
                  label: 'None (Local heuristics)',
                  group: 'Local Heuristics',
                  description: 'Zero model calls · deterministic signal scoring with tie detection',
                },
                ...sortedOllamaDecisionModels.map((m): SettingsSelectOption => {
                  const hint = isLikelyLocalDecisionModel(m);
                  const group =
                    hint === 'systemone'
                      ? 'Local Ollama — System One (/v1/systemone)'
                      : hint === 'dedicated' || hint === 'lightweight'
                      ? 'Local Ollama — Decision & Lightweight'
                      : 'Local Ollama — Installed Models';
                  return {
                    value: formatOllamaDecisionModelId(m.name),
                    label: m.name,
                    group,
                    meta:
                      hint === 'systemone'
                        ? m.parameterSize || 'System One'
                        : m.parameterSize || undefined,
                    description:
                      hint === 'systemone'
                        ? 'Native single-pass /v1/systemone decision classifier'
                        : hint === 'dedicated'
                        ? 'Dedicated local router / classifier model'
                        : hint === 'lightweight'
                        ? 'Fast lightweight local classifier'
                        : undefined,
                    badge:
                      hint === 'systemone'
                        ? 'systemone'
                        : m.isVision
                        ? 'vision'
                        : m.isReasoning
                        ? 'reasoning'
                        : undefined,
                  };
                }),
                ...(showCloudDecisionOptions
                  ? DECISION_MODEL_OPTIONS.filter((opt) => opt.id !== '').map(
                      (opt): SettingsSelectOption => ({
                        value: opt.id,
                        label: opt.id,
                        group: 'Cloud Decisions API (Optional)',
                        meta: 'Cloud',
                        description: opt.description,
                      })
                    )
                  : []),
              ];

              const patchRouting = (partial: Partial<NonNullable<InferenceSettings['modelRouting']>>) => {
                update('modelRouting', {
                  ...settings.modelRouting,
                  enabled: true,
                  ...partial,
                });
              };

              const handleAutoAssignLanes = () => {
                const systemOnePick =
                  sortedOllamaDecisionModels.find(
                    (m) => isLikelyLocalDecisionModel(m) === 'systemone'
                  )?.name || '';
                const dedicatedDecisionPick =
                  systemOnePick ||
                  sortedOllamaDecisionModels.find(
                    (m) => isLikelyLocalDecisionModel(m) === 'dedicated'
                  )?.name ||
                  '';
                const codingPick =
                  nonEmbeddingModels.find((m) => /coder|code|devstral|starcoder/i.test(m.name))?.name ||
                  nonEmbeddingModels[0]?.name ||
                  '';
                const reasoningPick =
                  nonEmbeddingModels.find(
                    (m) => (m.isReasoning || /r1|qwq|gpt-oss|think/i.test(m.name)) && m.name !== codingPick
                  )?.name || '';
                const visionPick =
                  nonEmbeddingModels.find((m) => m.isVision || /llava|vl|vision|gemma3|minicpm/i.test(m.name))
                    ?.name || '';
                const fastPick =
                  [...nonEmbeddingModels]
                    .sort((a, b) => (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity))
                    .find((m) => m.name !== codingPick && m.name !== reasoningPick)?.name || '';
                patchRouting({
                  ...(!routing?.decisionModel && dedicatedDecisionPick
                    ? { decisionModel: formatOllamaDecisionModelId(dedicatedDecisionPick) }
                    : {}),
                  codingModel: routing?.codingModel || codingPick,
                  reasoningModel: routing?.reasoningModel || reasoningPick,
                  visionModel: routing?.visionModel || visionPick,
                  fastModel: routing?.fastModel || fastPick,
                });
              };

              const handleRunRouteTest = async (samplePrompt?: string) => {
                const text = (samplePrompt ?? testRoutePrompt).trim();
                if (!text || testRouteLoading) return;
                if (samplePrompt !== undefined) setTestRoutePrompt(samplePrompt);
                setTestRouteLoading(true);
                try {
                  const outcome = await decideLocalModelRoute({
                    promptText: text,
                    hasImages: false,
                    executionMode: 'agent',
                    activeModel: effectiveActiveModel,
                    settings,
                    availableModels: nonEmbeddingModels,
                  });
                  setTestRouteResult(outcome);
                } finally {
                  setTestRouteLoading(false);
                }
              };

              const codingLaneOptions = buildLaneModelOptions(nonEmbeddingModels, 'coding');
              const reasoningLaneOptions = buildLaneModelOptions(nonEmbeddingModels, 'reasoning');
              const fastLaneOptions = buildLaneModelOptions(nonEmbeddingModels, 'fast');
              const visionLaneOptions = buildLaneModelOptions(nonEmbeddingModels, 'vision');

              return (
                <div className={`${cardClass} space-y-4`}>
                  {/* Decision Model Selector */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="routing-decision-model"
                        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        Decision Model
                      </label>
                      {decisionSpec.kind === 'heuristic' ? (
                        <span
                          data-testid="routing-decision-status"
                          className="text-[11px] text-zinc-500 dark:text-zinc-400"
                        >
                          Local heuristics · zero model calls
                        </span>
                      ) : decisionSpec.kind === 'ollama' ? (
                        <span
                          data-testid="routing-decision-status"
                          className={`text-[11px] font-medium ${
                            settings.demoMode
                              ? 'text-zinc-500 dark:text-zinc-400'
                              : connectionStatus.ok
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {settings.demoMode
                            ? isSelectedSystemOne
                              ? 'Ollama System One (Demo simulation)'
                              : 'Local Ollama (Demo simulation)'
                            : connectionStatus.ok
                            ? isSelectedSystemOne
                              ? 'Local Ollama · /v1/systemone ready'
                              : 'Local Ollama ready'
                            : 'Ollama offline — check Connection'}
                        </span>
                      ) : (
                        routingStatus && (
                          <span
                            data-testid="routing-decision-status"
                            className={`text-[11px] font-medium ${
                              routingStatus.geminiDecisionAvailable
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {routingStatus.geminiDecisionAvailable
                              ? 'Cloud Decisions API ready'
                              : 'Requires GEMINI_API_KEY in server secrets'}
                          </span>
                        )
                      )}
                    </div>
                    <SettingsSelect
                      id="routing-decision-model"
                      testId="routing-decision-model-select"
                      ariaLabel="Decision model"
                      mono
                      searchable
                      allowCustom
                      customValuePrefix="ollama:"
                      customLabelPrefix="Use Ollama model"
                      searchPlaceholder="Filter installed or type e.g. d3:2b, arch-router:1.5b…"
                      value={selectValue}
                      onChange={(val) => {
                        setTestRouteResult(null);
                        patchRouting({ decisionModel: val as DecisionModelId });
                      }}
                      options={decisionSelectOptions}
                    />
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      {decisionSpec.kind === 'ollama'
                        ? isSelectedSystemOne
                          ? `Runs 100% locally via Ollama System One (/v1/systemone) using ${decisionSpec.model} for single-pass calibrated lane probabilities and tie detection.`
                          : `Runs 100% locally via Ollama (${decisionSpec.model}) to score each configured lane and surface ties before running your turn.`
                        : decisionSpec.kind === 'gemini'
                        ? DECISION_MODEL_OPTIONS.find((o) => o.id === selectedDecisionModel)
                            ?.description
                        : 'Zero model calls — deterministic local signal scoring with tie detection. Pick any installed Ollama model or type a native decision model tag like d3:2b above.'}
                    </p>
                  </div>

                  {/* Specialist Local Model Lanes */}
                  <div className="pt-3 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Local Specialist Lanes
                      </span>
                      {nonEmbeddingModels.length > 0 && (
                        <button
                          type="button"
                          data-testid="routing-auto-assign-btn"
                          onClick={handleAutoAssignLanes}
                          className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Auto-fill from installed models
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="routing-coding-model"
                          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          Coding Model
                        </label>
                        <SettingsSelect
                          id="routing-coding-model"
                          testId="routing-coding-model-input"
                          ariaLabel="Coding model"
                          mono
                          searchable
                          allowCustom
                          clearable
                          clearLabel="Use active default"
                          placeholder="Code edits, debugging, tests"
                          searchPlaceholder="Filter or enter coding model…"
                          value={routing?.codingModel || ''}
                          onChange={(val) => patchRouting({ codingModel: val })}
                          options={codingLaneOptions}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="routing-reasoning-model"
                          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          Reasoning Model
                        </label>
                        <SettingsSelect
                          id="routing-reasoning-model"
                          testId="routing-reasoning-model-input"
                          ariaLabel="Reasoning model"
                          mono
                          searchable
                          allowCustom
                          clearable
                          clearLabel="Use active default"
                          placeholder="Math, proofs, deep architecture"
                          searchPlaceholder="Filter or enter reasoning model…"
                          value={routing?.reasoningModel || ''}
                          onChange={(val) => patchRouting({ reasoningModel: val })}
                          options={reasoningLaneOptions}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="routing-fast-model"
                          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          Fast Model
                        </label>
                        <SettingsSelect
                          id="routing-fast-model"
                          testId="routing-fast-model-input"
                          ariaLabel="Fast model"
                          mono
                          searchable
                          allowCustom
                          clearable
                          clearLabel="Use active default"
                          placeholder="Quick lookups, titles, compaction"
                          searchPlaceholder="Filter or enter fast model…"
                          value={routing?.fastModel || ''}
                          onChange={(val) => patchRouting({ fastModel: val })}
                          options={fastLaneOptions}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="routing-vision-model"
                          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          Vision Model
                        </label>
                        <SettingsSelect
                          id="routing-vision-model"
                          testId="routing-vision-model-input"
                          ariaLabel="Vision model"
                          mono
                          searchable
                          allowCustom
                          clearable
                          clearLabel="Use active default"
                          placeholder="read_image & image uploads"
                          searchPlaceholder="Filter or enter vision model…"
                          value={routing?.visionModel || ''}
                          onChange={(val) => patchRouting({ visionModel: val })}
                          options={visionLaneOptions}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Ambiguity & Tie Resolution */}
                  <div className="pt-3 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-2.5">
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Ambiguity &amp; Tie Handling
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor="routing-ambiguity-policy"
                          className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          When options tie or are close
                        </label>
                        <SettingsSelect
                          id="routing-ambiguity-policy"
                          testId="routing-ambiguity-policy-select"
                          ariaLabel="Ambiguity resolution policy"
                          value={activePolicy}
                          onChange={(val) =>
                            patchRouting({ ambiguityPolicy: val as RoutingAmbiguityPolicy })
                          }
                          options={[
                            {
                              value: 'ask_user',
                              label: 'Ask me to pick',
                              description: 'Show quick tie-breaker card above composer',
                            },
                            {
                              value: 'fallback_active',
                              label: 'Keep active model',
                              description: 'Stay on your currently selected model',
                            },
                            {
                              value: 'prefer_stronger',
                              label: 'Prefer stronger',
                              description: 'Pick larger / higher-capability tied model',
                            },
                          ]}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="routing-tie-margin"
                          className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          Tie margin ({Math.round(activeTieMargin * 100)}%)
                        </label>
                        <SettingsSelect
                          id="routing-tie-margin"
                          testId="routing-tie-margin-select"
                          ariaLabel="Tie margin"
                          mono
                          value={String(activeTieMargin)}
                          onChange={(val) => patchRouting({ tieMargin: Number(val) })}
                          options={[
                            { value: '0.05', label: '5% (Strict)' },
                            { value: '0.12', label: '12% (Balanced)' },
                            { value: '0.2', label: '20% (Cautious)' },
                          ]}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="routing-min-confidence"
                          className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          Min confidence ({Math.round(activeConfidence * 100)}%)
                        </label>
                        <SettingsSelect
                          id="routing-min-confidence"
                          testId="routing-min-confidence-select"
                          ariaLabel="Minimum confidence"
                          mono
                          value={String(activeConfidence)}
                          onChange={(val) => patchRouting({ confidenceThreshold: Number(val) })}
                          options={[
                            { value: '0.45', label: '45% (Permissive)' },
                            { value: '0.55', label: '55% (Balanced)' },
                            { value: '0.7', label: '70% (High certainty)' },
                          ]}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Interactive Route Tester */}
                  <div className="pt-3 border-t border-zinc-200/70 dark:border-white/[0.06] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Test Route
                      </span>
                      <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <button
                          type="button"
                          onClick={() =>
                            handleRunRouteTest(
                              'Refactor src/App.tsx to fix the React useEffect stale closure bug and add unit tests'
                            )
                          }
                          className="hover:text-zinc-900 dark:hover:text-zinc-100 underline-offset-2 hover:underline cursor-pointer"
                        >
                          Try coding
                        </button>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          data-testid="routing-try-tie-btn"
                          onClick={() =>
                            handleRunRouteTest(
                              'Debug this TypeScript concurrency race condition in queue.ts and formally prove its asymptotic time complexity and linearizability trade-offs'
                            )
                          }
                          className="hover:text-zinc-900 dark:hover:text-zinc-100 underline-offset-2 hover:underline cursor-pointer"
                        >
                          Try ambiguous tie
                        </button>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        aria-label="Sample prompt to test routing"
                        data-testid="routing-test-prompt-input"
                        value={testRoutePrompt}
                        onChange={(e) => setTestRoutePrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleRunRouteTest();
                          }
                        }}
                        placeholder="Enter a sample prompt to preview model probabilities & tie handling..."
                        className="flex-1 px-3 py-1.5 text-xs bg-[var(--surface-panel)] border border-zinc-200 dark:border-white/[0.1] rounded-xl text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-zinc-400 dark:focus:border-white/[0.24]"
                      />
                      <button
                        type="button"
                        data-testid="routing-test-run-btn"
                        disabled={testRouteLoading || !testRoutePrompt.trim()}
                        onClick={() => void handleRunRouteTest()}
                        className="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white disabled:opacity-40 text-white dark:text-zinc-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {testRouteLoading ? 'Testing...' : 'Test Route'}
                      </button>
                    </div>

                    {testRouteResult && (
                      <div
                        data-testid="routing-test-result"
                        className="rounded-xl border border-zinc-200/80 dark:border-white/[0.08] bg-[var(--surface-panel)] p-3 space-y-2.5 text-xs"
                      >
                        {testRouteResult.decisionError ? (
                          <div className="flex items-start gap-2 text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <div className="space-y-0.5">
                              <div className="font-medium">Decision model error</div>
                              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                {testRouteResult.decisionError}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="font-medium text-zinc-900 dark:text-zinc-100">
                                {testRouteResult.status === 'needs_disambiguation'
                                  ? 'Ambiguous tie — will prompt you to pick'
                                  : `Selected: ${testRouteResult.selectedModel}`}
                              </div>
                              <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                                {parseDecisionModelSpec(testRouteResult.decisionModel).displayLabel}
                                {typeof testRouteResult.latencyMs === 'number'
                                  ? ` · ${testRouteResult.latencyMs}ms`
                                  : ''}
                              </div>
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {testRouteResult.reason}
                            </div>
                            {testRouteResult.contenders.length > 0 && (
                              <div className="space-y-1.5 pt-1">
                                {testRouteResult.contenders.map((c) => {
                                  const pct = Math.round(c.probability * 100);
                                  const isTied = testRouteResult.tiedContenders.some(
                                    (t) => t.model === c.model
                                  );
                                  const isWinner =
                                    testRouteResult.status !== 'needs_disambiguation' &&
                                    testRouteResult.selectedModel === c.model;
                                  return (
                                    <div key={`${c.key}-${c.model}`} className="space-y-0.5">
                                      <div className="flex items-center justify-between gap-2 text-[11px]">
                                        <span className="truncate text-zinc-700 dark:text-zinc-200">
                                          <span className="font-medium">{c.label}</span>
                                          <span className="text-zinc-400 dark:text-zinc-500"> · </span>
                                          <span className="font-mono">{c.model}</span>
                                          {isTied && (
                                            <span className="ml-1.5 text-amber-600 dark:text-amber-400 font-medium">
                                              (tied)
                                            </span>
                                          )}
                                        </span>
                                        <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300 shrink-0">
                                          {pct}%
                                        </span>
                                      </div>
                                      <div className="h-1 w-full rounded-full bg-zinc-200/80 dark:bg-white/[0.06] overflow-hidden">
                                        <div
                                          style={{ width: `${Math.max(2, pct)}%` }}
                                          className={`h-full rounded-full ${
                                            isTied
                                              ? 'bg-amber-500'
                                              : isWinner
                                              ? 'bg-emerald-500'
                                              : 'bg-zinc-400/70 dark:bg-zinc-500/70'
                                          }`}
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </section>

          {/* Embedding Model & Semantic Search (RAG) */}
          <section
            id="settings-sec-rag"
            className={`space-y-3 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-rag') ? '' : 'hidden'
            }`}
          >
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                <Database className="w-4 h-4 text-zinc-400 dark:text-zinc-500" />
                Embedding Model &amp; Semantic Search (RAG)
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Index workspace files with an installed embedding model for automatic RAG chunks and{' '}
                <code className="font-mono">semantic_search</code>.
              </p>
            </div>

            <div className={`${cardClass} space-y-3`}>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="embedding-model-select"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    Embedding Model
                  </label>
                  <SettingsSelect
                    id="embedding-model-select"
                    ariaLabel="Embedding model"
                    mono
                    searchable
                    value={settings.embeddingModel}
                    onChange={(val) => update('embeddingModel', val)}
                    options={[
                      {
                        value: 'auto',
                        label: `Auto (${resolvedEmbedding ? `using ${resolvedEmbedding}` : 'no embedding model'})`,
                        group: 'Mode',
                      },
                      {
                        value: 'disabled',
                        label: 'Disabled (Keyword search only)',
                        group: 'Mode',
                      },
                      ...embeddingModels.map((m) => ({
                        value: m.name,
                        label: m.name,
                        group: 'Installed Embedding Models',
                        meta: m.parameterSize || undefined,
                      })),
                      ...nonEmbeddingModels.map((m) => ({
                        value: m.name,
                        label: m.name,
                        group: 'Other Installed Models',
                        meta: m.parameterSize || undefined,
                      })),
                    ]}
                  />
                </div>

                <div>
                  <label
                    htmlFor="rag-topk-select"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    Retrieved Chunks
                  </label>
                  <SettingsSelect
                    id="rag-topk-select"
                    ariaLabel="Retrieved chunks"
                    mono
                    value={String(settings.ragTopK)}
                    onChange={(val) => update('ragTopK', Number(val))}
                    options={[
                      { value: '3', label: 'Top 3 chunks' },
                      { value: '4', label: 'Top 4 chunks' },
                      { value: '6', label: 'Top 6 chunks' },
                      { value: '8', label: 'Top 8 chunks' },
                    ]}
                  />
                </div>
              </div>

              <label className="flex items-center justify-between cursor-pointer pt-1">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Auto-inject relevant semantic workspace chunks (RAG) into chat turns
                </span>
                <input
                  type="checkbox"
                  checked={settings.ragEnabled}
                  onChange={(e) => update('ragEnabled', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </label>

              {!settings.demoMode && (settings.provider || 'ollama') === 'ollama' && connectionStatus.ok && (
                <div className="pt-2.5 border-t border-zinc-200/80 dark:border-white/[0.07] space-y-2">
                  <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    {embeddingModels.length === 0
                      ? 'No dedicated embedding model detected locally. One-click pull:'
                      : 'Install additional Ollama embedding models:'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {RECOMMENDED_EMBEDDING_MODELS.map((rec) => {
                      const alreadyInstalled = models.some((m) =>
                        m.name.toLowerCase().startsWith(rec.name)
                      );
                      return (
                        <button
                          key={rec.name}
                          type="button"
                          disabled={pulling || alreadyInstalled}
                          onClick={() => runPullModel(rec.name)}
                          title={rec.note}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono border transition-colors ${
                            alreadyInstalled
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                              : 'border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-700 dark:text-zinc-200 hover:border-zinc-400 dark:hover:border-white/[0.22]'
                          } disabled:opacity-70`}
                        >
                          {alreadyInstalled ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          {rec.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Workspace Automation */}
          <section
            id="settings-sec-workspace"
            className={`space-y-2.5 pt-4 border-t border-zinc-200/80 dark:border-white/[0.07] scroll-mt-4 ${
              isSectionVisible('settings-sec-workspace') ? '' : 'hidden'
            }`}
          >
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Workspace
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                Workspace automation, Studio auto-open, and completion notification preferences.
              </p>
            </div>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                Auto-apply generated files into workspace tree
              </span>
              <input
                type="checkbox"
                checked={settings.autoApplyFiles}
                onChange={(e) => update('autoApplyFiles', e.target.checked)}
                className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                Auto-open streaming artifacts in Studio pane
              </span>
              <input
                type="checkbox"
                checked={settings.autoOpenArtifact}
                onChange={(e) => update('autoOpenArtifact', e.target.checked)}
                className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-zinc-700 dark:text-zinc-300">
                Show browser tab ready badge when a background turn finishes
              </span>
              <input
                type="checkbox"
                data-testid="settings-notify-complete-toggle"
                checked={settings.notifyOnComplete !== false}
                onChange={(e) => update('notifyOnComplete', e.target.checked)}
                className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
              />
            </label>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 cursor-pointer flex-1">
                <span className="text-xs text-zinc-700 dark:text-zinc-300">
                  Play subtle completion chime when tab is hidden
                </span>
              </label>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="settings-test-chime-btn"
                  onClick={() => {
                    playCompletionChime();
                  }}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium border border-zinc-200 dark:border-white/[0.1] bg-[var(--surface-panel)] text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition-colors"
                >
                  Test Sound
                </button>
                <input
                  type="checkbox"
                  data-testid="settings-notify-sound-toggle"
                  checked={settings.notifySoundEnabled !== false}
                  onChange={(e) => update('notifySoundEnabled', e.target.checked)}
                  className="w-4 h-4 accent-zinc-900 dark:accent-zinc-100 rounded"
                />
              </div>
            </div>
          </section>

          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-zinc-200/80 dark:border-white/[0.07] bg-[var(--surface-sidebar)] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-medium transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

