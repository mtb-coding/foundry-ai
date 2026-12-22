import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  MessageSquareText,
  Mic,
  MicOff,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ChatMessage, OllamaModelInfo, VoiceSettings } from '../types/harness';
import {
  checkLocalVoiceServer,
  createStreamingSpeechSession,
  getActiveVoiceDisplayLabel,
  LOCAL_TTS_PRESETS,
  resolveVoiceSettings,
  speakWithLocalVoice,
  stopLocalVoicePlayback,
  transcribeWithLocalStt,
  unlockLocalVoiceAudioContext,
  type LocalVoiceHealthResult,
  type StreamingSpeechSession,
} from '../utils/localVoice';
import { stripMarkdownForSpeech } from '../utils/speechSynthesis';
import { parseAssistantResponse } from '../utils/harnessParser';
import {
  STT_LANGUAGE_OPTIONS,
  computeFrequencyBins,
  computeRmsFromPcm,
  computeVocalBandEnergy,
  createBargeInState,
  createVadState,
  normalizeSttLanguage,
  resolveBrowserSttLang,
  sensitivityToVadThreshold,
  smoothWaveformBars,
  stepBargeInState,
  stepVadState,
  type BargeInState,
  type VadState,
} from '../utils/voiceActivity';
import { ModelSelector } from './ModelSelector';

export type VoiceChatPhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export interface VoiceChatViewProps {
  models?: OllamaModelInfo[];
  activeModel: string;
  onSelectModel?: (model: string) => void;
  demoMode: boolean;
  isStreaming: boolean;
  messages: ChatMessage[];
  /** True when the current voice conversation is persisted in Foundry's chat history sidebar. */
  isSavedInHistory: boolean;
  /** Disables window-level Space/Escape shortcuts while a modal or command palette is open. */
  shortcutsDisabled?: boolean;
  /** Optional interactive overlay (routing choice, clarification, tool approval) rendered above the voice dock. */
  pendingInteractionOverlay?: React.ReactNode;
  voiceSettings?: Partial<VoiceSettings>;
  onUpdateVoiceSettings: (patch: Partial<VoiceSettings>) => void;
  onOpenVoiceSettings: () => void;
  onSendVoiceTurn: (
    text: string,
    opts?: { onStreamText?: (accumulatedText: string) => void }
  ) => Promise<{ messageId: string; text: string } | null>;
  onEditVoiceMessage?: (
    messageId: string,
    newContent: string,
    opts?: { onStreamText?: (accumulatedText: string) => void }
  ) => Promise<{ messageId: string; text: string } | null>;
  onStopGeneration: () => void;
  onNewVoiceChat: () => void;
  onSaveToHistory: () => void;
  onOpenInTextChat: () => void;
}

const STAGE_BAR_COUNT = 23;
const COMPACT_BAR_COUNT = 15;
const MINI_BAR_COUNT = 5;

function zeroBars(count: number): number[] {
  return Array.from({ length: count }, () => 0);
}

function downsampleBars(bars: readonly number[], targetCount: number): number[] {
  if (bars.length === targetCount) return [...bars];
  if (bars.length === 0) return zeroBars(targetCount);
  const out = new Array<number>(targetCount);
  for (let i = 0; i < targetCount; i += 1) {
    const pos = (i / Math.max(1, targetCount - 1)) * (bars.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(bars.length - 1, Math.ceil(pos));
    const frac = pos - lo;
    out[i] = bars[lo] * (1 - frac) + bars[hi] * frac;
  }
  return out;
}

function extractSpokenProse(rawContent: string): string {
  if (!rawContent.trim()) return '';
  const parsed = parseAssistantResponse(rawContent);
  const prose = parsed.segments
    .filter((s): s is { kind: 'text'; text: string } => s.kind === 'text')
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim();
  return stripMarkdownForSpeech(prose || rawContent);
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function isLikelyMobileOrTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  return coarse || uaMobile;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
}

interface VoiceTranscriptMessageProps {
  msg: ChatMessage;
  activeModel: string;
  isStreaming: boolean;
  isBusy: boolean;
  isReplayingThis: boolean;
  onReplay: (msg: ChatMessage) => void;
  onEditUserMessage?: (messageId: string, newContent: string) => void;
}

const VoiceTranscriptMessage = React.memo<VoiceTranscriptMessageProps>(
  ({ msg, activeModel, isStreaming, isBusy, isReplayingThis, onReplay, onEditUserMessage }) => {
    const isUser = msg.role === 'user';
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const editInputRef = useRef<HTMLTextAreaElement | null>(null);

    const displayText = useMemo(
      () => (isUser ? msg.content.trim() : extractSpokenProse(msg.content)),
      [isUser, msg.content]
    );

    useEffect(() => {
      if (editing) {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      }
    }, [editing]);

    if (isUser) {
      const handleSaveEdit = () => {
        const cleaned = draft.trim();
        if (!cleaned || !onEditUserMessage) return;
        setEditing(false);
        onEditUserMessage(msg.id, cleaned);
      };

      if (editing) {
        return (
          <div className="flex justify-end">
            <div className="w-full max-w-[86%] rounded-2xl border border-zinc-300 dark:border-white/[0.18] bg-white dark:bg-[#19191E] p-3 space-y-2 shadow-sm">
              <textarea
                ref={editInputRef}
                data-testid="voice-msg-edit-input"
                aria-label="Edit voice transcript message"
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSaveEdit();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditing(false);
                  }
                }}
                className="w-full resize-none bg-transparent text-[14px] leading-relaxed text-zinc-900 dark:text-zinc-100 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="voice-msg-edit-cancel"
                  onClick={() => setEditing(false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="voice-msg-edit-save"
                  disabled={!draft.trim() || isBusy}
                  onClick={handleSaveEdit}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Check className="w-3 h-3" />
                  Save &amp; resend
                </button>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className="flex justify-end group">
          <div className="flex items-center gap-1.5 max-w-[86%]">
            {onEditUserMessage && !isBusy && (
              <button
                type="button"
                data-testid="voice-msg-edit-btn"
                onClick={() => {
                  setDraft(displayText);
                  setEditing(true);
                }}
                aria-label="Edit transcript and resend"
                title="Edit transcript and resend"
                className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-zinc-400 dark:text-zinc-500 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            <div className="rounded-[20px] px-4 py-2.5 bg-zinc-200/70 dark:bg-white/[0.075] border border-zinc-300/40 dark:border-white/[0.06] text-zinc-900 dark:text-zinc-100 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words">
              {displayText}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-1.5 group">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
            {msg.model || activeModel}
          </span>
          {displayText && (
            <button
              type="button"
              onClick={() => onReplay(msg)}
              aria-label={isReplayingThis ? 'Stop audio' : 'Play reply aloud'}
              title={isReplayingThis ? 'Stop audio' : 'Play reply aloud'}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60 ${
                isReplayingThis
                  ? 'text-zinc-900 dark:text-white bg-zinc-200/70 dark:bg-white/[0.1]'
                  : 'text-zinc-400 dark:text-zinc-500 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus:opacity-100 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06]'
              }`}
            >
              {isReplayingThis ? (
                <VolumeX className="w-3.5 h-3.5" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
        <p className="text-[15px] leading-[1.75] text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-words">
          {displayText || (isStreaming ? 'Thinking…' : '')}
        </p>
      </div>
    );
  }
);
VoiceTranscriptMessage.displayName = 'VoiceTranscriptMessage';

function computeBarHeightPx(
  index: number,
  count: number,
  maxHeightPx: number,
  compact: boolean,
  phase: VoiceChatPhase,
  sampled: readonly number[],
  hasLiveSpectrum: boolean,
  amplitude: number,
  waveTick: number,
  reducedMotion: boolean
): number {
  const centerDist = Math.abs(index - (count - 1) / 2) / Math.max(1, (count - 1) / 2);
  const envelope = Math.max(0.22, 1 - centerDist * 0.72);
  const minPx = compact ? 4 : 5;

  if (phase === 'idle' || reducedMotion) {
    if (phase === 'listening' || phase === 'speaking') {
      const staticBoost = hasLiveSpectrum ? (sampled[index] ?? 0) * 0.45 : Math.max(0.2, amplitude) * 0.35;
      return Math.max(minPx, Math.round(maxHeightPx * (0.18 + envelope * (0.28 + staticBoost))));
    }
    return Math.round(maxHeightPx * (0.16 + envelope * 0.24));
  }

  if (phase === 'listening' || phase === 'speaking') {
    if (hasLiveSpectrum) {
      const binLevel = sampled[index] ?? 0;
      const ratio = Math.min(0.98, 0.14 + binLevel * 0.84);
      return Math.max(minPx, Math.round(maxHeightPx * ratio));
    }
    const wave =
      0.5 +
      0.5 *
        Math.sin((waveTick * 0.38 + index * 0.55) * (phase === 'speaking' ? 1.1 : 0.95));
    const energy = Math.max(0.2, amplitude);
    const ratio = Math.min(
      0.98,
      0.18 + envelope * (0.24 + energy * 0.6) * (0.4 + 0.6 * wave)
    );
    return Math.max(minPx, Math.round(maxHeightPx * ratio));
  }

  if (phase === 'thinking' || phase === 'transcribing') {
    const wave = 0.5 + 0.5 * Math.sin(waveTick * 0.28 + index * 0.42);
    return Math.max(minPx, Math.round(maxHeightPx * (0.14 + envelope * 0.34 * wave)));
  }

  return Math.round(maxHeightPx * (0.16 + envelope * 0.24));
}

export const VoiceChatView: React.FC<VoiceChatViewProps> = ({
  models,
  activeModel,
  onSelectModel,
  demoMode,
  isStreaming,
  messages,
  isSavedInHistory,
  shortcutsDisabled = false,
  pendingInteractionOverlay,
  voiceSettings,
  onUpdateVoiceSettings,
  onOpenVoiceSettings,
  onSendVoiceTurn,
  onEditVoiceMessage,
  onStopGeneration,
  onNewVoiceChat,
  onSaveToHistory,
  onOpenInTextChat,
}) => {
  const voiceConfig = useMemo(() => resolveVoiceSettings(voiceSettings), [voiceSettings]);
  const activePreset = useMemo(
    () => LOCAL_TTS_PRESETS[voiceConfig.ttsPreset] || LOCAL_TTS_PRESETS.ollama,
    [voiceConfig.ttsPreset]
  );
  const activeVoiceLabel = useMemo(
    () => getActiveVoiceDisplayLabel(voiceConfig),
    [voiceConfig]
  );
  const isPttMode = voiceConfig.voiceChatInputMode === 'ptt';

  const [phase, setPhase] = useState<VoiceChatPhase>('idle');
  const [speakingAudioStarted, setSpeakingAudioStarted] = useState(false);
  const [activeTtsEngine, setActiveTtsEngine] = useState<'local' | 'browser' | null>(null);
  const [outputMuted, setOutputMuted] = useState(false);
  const [stageOnlyMode, setStageOnlyMode] = useState(false);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [replayingMsgId, setReplayingMsgId] = useState<string | null>(null);
  const [vadSpeechActive, setVadSpeechActive] = useState(false);
  const [vadPauseLabelActive, setVadPauseLabelActive] = useState(false);
  const [vadBarVisible, setVadBarVisible] = useState(false);
  const [bargeInArmed, setBargeInArmed] = useState(false);
  const [bargeInBarVisible, setBargeInBarVisible] = useState(false);
  const [justSavedFeedback, setJustSavedFeedback] = useState(false);
  const [pttHolding, setPttHolding] = useState(false);
  const [liveTtsHealth, setLiveTtsHealth] = useState<LocalVoiceHealthResult | null>(null);
  const [liveSttHealth, setLiveSttHealth] = useState<LocalVoiceHealthResult | null>(null);
  const [checkingVoiceHealth, setCheckingVoiceHealth] = useState(false);

  const phaseRef = useRef<VoiceChatPhase>(phase);
  phaseRef.current = phase;
  const speakingAudioStartedRef = useRef(speakingAudioStarted);
  speakingAudioStartedRef.current = speakingAudioStarted;
  const activeTtsEngineRef = useRef<'local' | 'browser' | null>(activeTtsEngine);
  activeTtsEngineRef.current = activeTtsEngine;
  const mountedRef = useRef(true);
  const outputMutedRef = useRef(outputMuted);
  outputMutedRef.current = outputMuted;
  const voiceConfigRef = useRef(voiceConfig);
  voiceConfigRef.current = voiceConfig;
  const turnTokenRef = useRef(0);
  const pttHoldingRef = useRef(false);
  const pttListenTokenRef = useRef<number | null>(null);
  const activeStreamSpeechRef = useRef<StreamingSpeechSession | null>(null);

  // High-frequency acoustic meter values kept in refs and painted directly to DOM bars
  // to avoid 60 fps full-component React re-renders.
  const waveformBarsRef = useRef<number[]>(zeroBars(STAGE_BAR_COUNT));
  const amplitudeRef = useRef<number>(0);
  const hasLiveSpectrumRef = useRef<boolean>(false);
  const waveTickRef = useRef<number>(0);
  const vadSilenceProgressRef = useRef<number>(0);
  const bargeInProgressRef = useRef<number>(0);

  const stageBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const compactBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const miniBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const vadBarFillRef = useRef<HTMLDivElement | null>(null);
  const bargeInBarFillRef = useRef<HTMLDivElement | null>(null);

  const styleMenuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micRafRef = useRef<number | null>(null);
  const bargeInStreamRef = useRef<MediaStream | null>(null);
  const bargeInAudioCtxRef = useRef<AudioContext | null>(null);
  const bargeInRafRef = useRef<number | null>(null);
  const bargeInStateRef = useRef<BargeInState>(createBargeInState());
  const vadStateRef = useRef<VadState>(createVadState());
  const browserVadIntervalRef = useRef<number | null>(null);
  const browserLastSpeechAtRef = useRef<number>(0);
  const recordedChunksRef = useRef<Blob[]>([]);
  const autoListenTimerRef = useRef<number | null>(null);
  const savedFeedbackTimerRef = useRef<number | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const finalTranscriptRef = useRef('');
  const sttAbortRef = useRef<AbortController | null>(null);
  const healthProbeAbortRef = useRef<AbortController | null>(null);

  const probeVoiceHealth = useCallback(async () => {
    healthProbeAbortRef.current?.abort();
    const cfg = voiceConfigRef.current;
    if (demoMode || (cfg.ttsProvider === 'browser' && cfg.sttProvider === 'browser')) {
      setLiveTtsHealth(null);
      setLiveSttHealth(null);
      setCheckingVoiceHealth(false);
      return;
    }
    const controller = new AbortController();
    healthProbeAbortRef.current = controller;
    setCheckingVoiceHealth(true);
    try {
      const ttsPromise =
        cfg.ttsProvider === 'local'
          ? checkLocalVoiceServer(cfg.ttsEndpoint, controller.signal)
          : Promise.resolve(null);
      const sameEndpoint =
        cfg.ttsProvider === 'local' &&
        cfg.sttProvider === 'local' &&
        cfg.ttsEndpoint.trim().replace(/\/+$/, '') === cfg.sttEndpoint.trim().replace(/\/+$/, '');
      const sttPromise =
        cfg.sttProvider === 'local' && !sameEndpoint
          ? checkLocalVoiceServer(cfg.sttEndpoint, controller.signal)
          : Promise.resolve(null);

      const [ttsRes, sttRes] = await Promise.all([ttsPromise, sttPromise]);
      if (!mountedRef.current || controller.signal.aborted) return;
      setLiveTtsHealth(ttsRes);
      setLiveSttHealth(sameEndpoint ? ttsRes : sttRes);
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setCheckingVoiceHealth(false);
      }
    }
  }, [demoMode]);

  useEffect(() => {
    void probeVoiceHealth();
    return () => {
      healthProbeAbortRef.current?.abort();
    };
  }, [
    probeVoiceHealth,
    voiceConfig.ttsProvider,
    voiceConfig.ttsEndpoint,
    voiceConfig.sttProvider,
    voiceConfig.sttEndpoint,
  ]);

  const paintWaveformsToDom = useCallback(() => {
    const currPhase = phaseRef.current;
    const bins = waveformBarsRef.current;
    const hasLive = hasLiveSpectrumRef.current;
    const amp = amplitudeRef.current;
    const tick = waveTickRef.current;
    const reduced = prefersReducedMotion();

    const stageSampled = downsampleBars(bins, STAGE_BAR_COUNT);
    for (let i = 0; i < STAGE_BAR_COUNT; i += 1) {
      const el = stageBarRefs.current[i];
      if (!el) continue;
      const h = computeBarHeightPx(i, STAGE_BAR_COUNT, 46, false, currPhase, stageSampled, hasLive, amp, tick, reduced);
      el.style.height = `${h}px`;
    }

    const compactSampled = downsampleBars(bins, COMPACT_BAR_COUNT);
    for (let i = 0; i < COMPACT_BAR_COUNT; i += 1) {
      const el = compactBarRefs.current[i];
      if (!el) continue;
      const h = computeBarHeightPx(i, COMPACT_BAR_COUNT, 26, true, currPhase, compactSampled, hasLive, amp, tick, reduced);
      el.style.height = `${h}px`;
    }

    const miniSampled = downsampleBars(bins, MINI_BAR_COUNT);
    for (let i = 0; i < MINI_BAR_COUNT; i += 1) {
      const el = miniBarRefs.current[i];
      if (!el) continue;
      const level =
        currPhase === 'listening'
          ? Math.max(
              3,
              Math.round(
                3 +
                  (hasLive
                    ? (miniSampled[i] ?? 0) * 11
                    : Math.max(0.25, amp) *
                      10 *
                      (reduced ? 0.65 : 0.45 + 0.55 * Math.sin(tick * 0.5 + i * 1.1)))
              )
            )
          : 3;
      el.style.height = `${level}px`;
    }
  }, []);

  const setVadProgressImperative = useCallback((progress: number) => {
    const clamped = Math.max(0, Math.min(1, progress));
    vadSilenceProgressRef.current = clamped;
    if (vadBarFillRef.current) {
      vadBarFillRef.current.style.width = `${Math.round(clamped * 100)}%`;
    }
    const nextVisible = clamped > 0.04;
    const nextPauseLabel = clamped > 0.12;
    setVadBarVisible((prev) => (prev === nextVisible ? prev : nextVisible));
    setVadPauseLabelActive((prev) => (prev === nextPauseLabel ? prev : nextPauseLabel));
  }, []);

  const setBargeInProgressImperative = useCallback((progress: number) => {
    const clamped = Math.max(0, Math.min(1, progress));
    bargeInProgressRef.current = clamped;
    if (bargeInBarFillRef.current) {
      bargeInBarFillRef.current.style.width = `${Math.round(clamped * 100)}%`;
    }
    const nextVisible = clamped > 0.08;
    setBargeInBarVisible((prev) => (prev === nextVisible ? prev : nextVisible));
  }, []);

  const pushWaveformBins = useCallback(
    (nextBins: number[]) => {
      const smoothed = smoothWaveformBars(waveformBarsRef.current, nextBins, 0.58, 0.25);
      waveformBarsRef.current = smoothed;
      hasLiveSpectrumRef.current = smoothed.some((v) => v > 0.01);
      paintWaveformsToDom();
    },
    [paintWaveformsToDom]
  );

  const resetWaveform = useCallback(() => {
    waveformBarsRef.current = zeroBars(STAGE_BAR_COUNT);
    amplitudeRef.current = 0;
    hasLiveSpectrumRef.current = false;
    paintWaveformsToDom();
  }, [paintWaveformsToDom]);

  const stopBargeInMonitor = useCallback(() => {
    if (bargeInRafRef.current !== null) {
      window.cancelAnimationFrame(bargeInRafRef.current);
      bargeInRafRef.current = null;
    }
    if (bargeInStreamRef.current) {
      for (const track of bargeInStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      bargeInStreamRef.current = null;
    }
    if (bargeInAudioCtxRef.current) {
      try {
        void bargeInAudioCtxRef.current.close();
      } catch {
        // ignore
      }
      bargeInAudioCtxRef.current = null;
    }
    bargeInStateRef.current = createBargeInState();
    setBargeInArmed(false);
    setBargeInProgressImperative(0);
  }, [setBargeInProgressImperative]);

  const clearBrowserVadTimer = useCallback(() => {
    if (browserVadIntervalRef.current !== null) {
      window.clearInterval(browserVadIntervalRef.current);
      browserVadIntervalRef.current = null;
    }
    browserLastSpeechAtRef.current = 0;
  }, []);

  const stopMicHardware = useCallback(
    (options?: { cancel?: boolean }) => {
      const shouldCancel = options?.cancel !== false;
      clearBrowserVadTimer();
      if (micRafRef.current !== null) {
        window.cancelAnimationFrame(micRafRef.current);
        micRafRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onresult = null;
          recognitionRef.current.onerror = null;
          recognitionRef.current.onend = null;
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current) {
        const recorder = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        if (shouldCancel) {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.onerror = null;
          recordedChunksRef.current = [];
        }
        try {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          }
        } catch {
          // ignore
        }
      } else if (shouldCancel) {
        recordedChunksRef.current = [];
      }
      if (mediaStreamRef.current) {
        for (const track of mediaStreamRef.current.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        mediaStreamRef.current = null;
      }
      if (micAudioCtxRef.current) {
        try {
          void micAudioCtxRef.current.close();
        } catch {
          // ignore
        }
        micAudioCtxRef.current = null;
      }
      vadStateRef.current = createVadState();
      setVadSpeechActive(false);
      setVadProgressImperative(0);
      resetWaveform();
    },
    [clearBrowserVadTimer, resetWaveform, setVadProgressImperative]
  );

  const clearTimers = useCallback(() => {
    if (autoListenTimerRef.current !== null) {
      window.clearTimeout(autoListenTimerRef.current);
      autoListenTimerRef.current = null;
    }
    if (sttAbortRef.current) {
      try {
        sttAbortRef.current.abort();
      } catch {
        // ignore
      }
      sttAbortRef.current = null;
    }
  }, []);

  const stopAllVoiceActivity = useCallback(() => {
    turnTokenRef.current += 1;
    pttHoldingRef.current = false;
    pttListenTokenRef.current = null;
    setPttHolding(false);
    clearTimers();
    stopBargeInMonitor();
    stopMicHardware({ cancel: true });
    if (activeStreamSpeechRef.current) {
      activeStreamSpeechRef.current.cancel();
      activeStreamSpeechRef.current = null;
    }
    stopLocalVoicePlayback();
    setReplayingMsgId(null);
    setInterimTranscript('');
    setSpeakingAudioStarted(false);
    speakingAudioStartedRef.current = false;
    setActiveTtsEngine(null);
    activeTtsEngineRef.current = null;
    resetWaveform();
    phaseRef.current = 'idle';
    setPhase('idle');
  }, [clearTimers, resetWaveform, stopBargeInMonitor, stopMicHardware]);

  // Lifecycle cleanup when entering/leaving Voice Chat view
  useEffect(() => {
    mountedRef.current = true;
    stopLocalVoicePlayback();
    return () => {
      mountedRef.current = false;
      if (savedFeedbackTimerRef.current !== null) {
        window.clearTimeout(savedFeedbackTimerRef.current);
        savedFeedbackTimerRef.current = null;
      }
      stopAllVoiceActivity();
    };
  }, [stopAllVoiceActivity]);

  // Close style popover on outside click
  useEffect(() => {
    if (!styleMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (styleMenuRef.current && !styleMenuRef.current.contains(e.target as Node)) {
        setStyleMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [styleMenuOpen]);

  // Repaint DOM bars on phase/view transitions; only run fallback timer when no live FFT spectrum & motion allowed
  useEffect(() => {
    paintWaveformsToDom();
    if (phase === 'idle' || prefersReducedMotion()) return;
    const interval = window.setInterval(() => {
      if (hasLiveSpectrumRef.current && (phaseRef.current === 'listening' || phaseRef.current === 'speaking')) {
        return;
      }
      waveTickRef.current = (waveTickRef.current + 1) % 360;
      paintWaveformsToDom();
    }, 70);
    return () => window.clearInterval(interval);
  }, [phase, stageOnlyMode, messages.length, paintWaveformsToDom]);

  // Sync progress bar DOM width whenever the bar mounts
  useEffect(() => {
    if (vadBarVisible && vadBarFillRef.current) {
      vadBarFillRef.current.style.width = `${Math.round(vadSilenceProgressRef.current * 100)}%`;
    }
  }, [vadBarVisible]);

  useEffect(() => {
    if (bargeInBarVisible && bargeInBarFillRef.current) {
      bargeInBarFillRef.current.style.width = `${Math.round(bargeInProgressRef.current * 100)}%`;
    }
  }, [bargeInBarVisible]);

  // Keep transcript scrolled to bottom as messages stream
  const lastMsgLength = messages[messages.length - 1]?.content?.length || 0;
  useEffect(() => {
    if (messages.length === 0 || stageOnlyMode) return;
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, lastMsgLength, interimTranscript, stageOnlyMode]);

  const startListeningRef = useRef<() => void>(() => {});

  const triggerBargeIn = useCallback(() => {
    if (!mountedRef.current) return;
    unlockLocalVoiceAudioContext();
    turnTokenRef.current += 1;
    clearTimers();
    stopBargeInMonitor();
    if (activeStreamSpeechRef.current) {
      activeStreamSpeechRef.current.cancel();
      activeStreamSpeechRef.current = null;
    }
    stopLocalVoicePlayback();
    if (isStreaming) {
      onStopGeneration();
    }
    setReplayingMsgId(null);
    setSpeakingAudioStarted(false);
    speakingAudioStartedRef.current = false;
    setActiveTtsEngine(null);
    activeTtsEngineRef.current = null;
    resetWaveform();
    setNotice('Interrupted — listening…');
    startListeningRef.current();
  }, [clearTimers, isStreaming, onStopGeneration, resetWaveform, stopBargeInMonitor]);

  // Real-time echo-cancelled microphone barge-in monitor while local neural TTS audio is actively playing
  const startBargeInMonitor = useCallback(async () => {
    stopBargeInMonitor();
    if (
      !mountedRef.current ||
      phaseRef.current !== 'speaking' ||
      !speakingAudioStartedRef.current ||
      activeTtsEngineRef.current !== 'local' ||
      !voiceConfigRef.current.voiceChatBargeIn ||
      voiceConfigRef.current.voiceChatInputMode === 'ptt' ||
      outputMutedRef.current
    ) {
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(voiceConfigRef.current.inputDeviceId
            ? { deviceId: { ideal: voiceConfigRef.current.inputDeviceId } }
            : {}),
        },
      });
      if (
        !mountedRef.current ||
        phaseRef.current !== 'speaking' ||
        !speakingAudioStartedRef.current ||
        activeTtsEngineRef.current !== 'local' ||
        !voiceConfigRef.current.voiceChatBargeIn
      ) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      bargeInStreamRef.current = stream;
      const ctx = new AudioCtx();
      bargeInAudioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (!mountedRef.current || bargeInAudioCtxRef.current !== ctx) {
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const timeData = new Uint8Array(analyser.frequencyBinCount);
      const freqData = new Uint8Array(analyser.frequencyBinCount);

      bargeInStateRef.current = createBargeInState();
      setBargeInArmed(true);
      setBargeInProgressImperative(0);

      const monitor = () => {
        if (
          !mountedRef.current ||
          phaseRef.current !== 'speaking' ||
          !speakingAudioStartedRef.current ||
          activeTtsEngineRef.current !== 'local' ||
          !voiceConfigRef.current.voiceChatBargeIn
        ) {
          stopBargeInMonitor();
          return;
        }
        analyser.getByteTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);
        const rms = computeRmsFromPcm(timeData, true);
        const vocalEnergy = computeVocalBandEnergy(freqData, ctx.sampleRate, analyser.fftSize);
        const { bargeInThreshold } = sensitivityToVadThreshold(
          voiceConfigRef.current.voiceChatVadSensitivity
        );
        const step = stepBargeInState(
          bargeInStateRef.current,
          { rms, nowMs: Date.now(), vocalEnergy },
          { threshold: bargeInThreshold, holdMs: 220, dropoutToleranceMs: 90 }
        );
        bargeInStateRef.current = step.state;
        setBargeInProgressImperative(step.progress);

        if (step.triggered) {
          triggerBargeIn();
          return;
        }

        bargeInRafRef.current = window.requestAnimationFrame(monitor);
      };

      bargeInRafRef.current = window.requestAnimationFrame(monitor);
    } catch {
      // Silently skip automatic mic barge-in if permission is not granted (manual Space/Click still works)
      stopBargeInMonitor();
    }
  }, [setBargeInProgressImperative, stopBargeInMonitor, triggerBargeIn]);

  // Only arm open-mic barge-in once local neural TTS audio is actually playing (not during synthesis
  // and not for Browser SpeechSynthesis which bypasses WebRTC AEC and self-interrupts on speakers).
  useEffect(() => {
    if (
      phase === 'speaking' &&
      speakingAudioStarted &&
      activeTtsEngine === 'local' &&
      voiceConfig.voiceChatBargeIn &&
      !outputMuted
    ) {
      void startBargeInMonitor();
    } else {
      stopBargeInMonitor();
    }
  }, [
    phase,
    speakingAudioStarted,
    activeTtsEngine,
    voiceConfig.voiceChatBargeIn,
    outputMuted,
    startBargeInMonitor,
    stopBargeInMonitor,
  ]);

  const speakAssistantReply = useCallback(
    (replyText: string, messageId?: string) => {
      if (outputMutedRef.current) {
        phaseRef.current = 'idle';
        setPhase('idle');
        setReplayingMsgId(null);
        return;
      }
      const spoken = extractSpokenProse(replyText);
      if (!spoken || !mountedRef.current) {
        phaseRef.current = 'idle';
        setPhase('idle');
        setReplayingMsgId(null);
        return;
      }

      setSpeakingAudioStarted(false);
      speakingAudioStartedRef.current = false;
      setActiveTtsEngine(null);
      activeTtsEngineRef.current = null;
      phaseRef.current = 'speaking';
      setPhase('speaking');
      setReplayingMsgId(messageId || null);
      setErrorMsg(null);

      const started = speakWithLocalVoice(spoken, {
        voiceSettings: voiceConfigRef.current,
        demoMode,
        waveformBarCount: STAGE_BAR_COUNT,
        onStart: (engine, fallbackNotice) => {
          if (!mountedRef.current) return;
          activeTtsEngineRef.current = engine;
          setActiveTtsEngine(engine);
          speakingAudioStartedRef.current = true;
          setSpeakingAudioStarted(true);
          if (fallbackNotice) {
            setNotice(fallbackNotice);
          }
        },
        onAmplitude: (level) => {
          if (mountedRef.current && phaseRef.current === 'speaking') {
            amplitudeRef.current = level;
            if (!hasLiveSpectrumRef.current) {
              paintWaveformsToDom();
            }
          }
        },
        onFrequencyBins: (bins) => {
          if (mountedRef.current && phaseRef.current === 'speaking') {
            pushWaveformBins(bins);
          }
        },
        onEnd: () => {
          if (!mountedRef.current) return;
          stopBargeInMonitor();
          resetWaveform();
          setReplayingMsgId(null);
          setSpeakingAudioStarted(false);
          speakingAudioStartedRef.current = false;
          setActiveTtsEngine(null);
          activeTtsEngineRef.current = null;
          phaseRef.current = 'idle';
          setPhase('idle');
          if (
            !messageId &&
            voiceConfigRef.current.voiceChatAutoListen &&
            voiceConfigRef.current.voiceChatInputMode !== 'ptt'
          ) {
            autoListenTimerRef.current = window.setTimeout(() => {
              if (mountedRef.current && phaseRef.current === 'idle') {
                startListeningRef.current();
              }
            }, 340);
          }
        },
        onError: (err) => {
          if (!mountedRef.current) return;
          stopBargeInMonitor();
          resetWaveform();
          setReplayingMsgId(null);
          setSpeakingAudioStarted(false);
          speakingAudioStartedRef.current = false;
          setActiveTtsEngine(null);
          activeTtsEngineRef.current = null;
          phaseRef.current = 'idle';
          setPhase('idle');
          setErrorMsg(err);
        },
      });

      if (!started) {
        stopBargeInMonitor();
        resetWaveform();
        setReplayingMsgId(null);
        setSpeakingAudioStarted(false);
        speakingAudioStartedRef.current = false;
        setActiveTtsEngine(null);
        activeTtsEngineRef.current = null;
        phaseRef.current = 'idle';
        setPhase('idle');
        setNotice(
          'Reply synced. Connect a local Ollama / TTS voice server to hear audio playback.'
        );
      }
    },
    [demoMode, paintWaveformsToDom, pushWaveformBins, resetWaveform, stopBargeInMonitor]
  );

  const runStreamingVoiceTurn = useCallback(
    async (
      turnExecutor: (opts: {
        onStreamText: (accumulatedText: string) => void;
      }) => Promise<{ messageId: string; text: string } | null>
    ) => {
      const myTurnToken = ++turnTokenRef.current;
      pttHoldingRef.current = false;
      pttListenTokenRef.current = null;
      setPttHolding(false);
      clearTimers();
      stopBargeInMonitor();
      stopMicHardware({ cancel: true });
      if (activeStreamSpeechRef.current) {
        activeStreamSpeechRef.current.cancel();
        activeStreamSpeechRef.current = null;
      }
      stopLocalVoicePlayback();
      setReplayingMsgId(null);
      setSpeakingAudioStarted(false);
      speakingAudioStartedRef.current = false;
      setActiveTtsEngine(null);
      activeTtsEngineRef.current = null;
      setInterimTranscript('');
      setErrorMsg(null);
      setNotice(null);
      phaseRef.current = 'thinking';
      setPhase('thinking');

      let streamSession: StreamingSpeechSession | null = null;
      if (!outputMutedRef.current) {
        streamSession = createStreamingSpeechSession({
          voiceSettings: voiceConfigRef.current,
          demoMode,
          waveformBarCount: STAGE_BAR_COUNT,
          onStart: (engine, fallbackNotice) => {
            if (!mountedRef.current || turnTokenRef.current !== myTurnToken) return;
            activeTtsEngineRef.current = engine;
            setActiveTtsEngine(engine);
            speakingAudioStartedRef.current = true;
            setSpeakingAudioStarted(true);
            phaseRef.current = 'speaking';
            setPhase('speaking');
            if (fallbackNotice) {
              setNotice(fallbackNotice);
            }
          },
          onAmplitude: (level) => {
            if (
              mountedRef.current &&
              turnTokenRef.current === myTurnToken &&
              phaseRef.current === 'speaking'
            ) {
              amplitudeRef.current = level;
              if (!hasLiveSpectrumRef.current) {
                paintWaveformsToDom();
              }
            }
          },
          onFrequencyBins: (bins) => {
            if (
              mountedRef.current &&
              turnTokenRef.current === myTurnToken &&
              phaseRef.current === 'speaking'
            ) {
              pushWaveformBins(bins);
            }
          },
          onEnd: () => {
            if (!mountedRef.current || turnTokenRef.current !== myTurnToken) return;
            activeStreamSpeechRef.current = null;
            stopBargeInMonitor();
            resetWaveform();
            setReplayingMsgId(null);
            setSpeakingAudioStarted(false);
            speakingAudioStartedRef.current = false;
            setActiveTtsEngine(null);
            activeTtsEngineRef.current = null;
            phaseRef.current = 'idle';
            setPhase('idle');
            if (
              voiceConfigRef.current.voiceChatAutoListen &&
              voiceConfigRef.current.voiceChatInputMode !== 'ptt'
            ) {
              autoListenTimerRef.current = window.setTimeout(() => {
                if (mountedRef.current && phaseRef.current === 'idle') {
                  startListeningRef.current();
                }
              }, 340);
            }
          },
          onError: (err) => {
            if (!mountedRef.current || turnTokenRef.current !== myTurnToken) return;
            activeStreamSpeechRef.current = null;
            stopBargeInMonitor();
            resetWaveform();
            setReplayingMsgId(null);
            setSpeakingAudioStarted(false);
            speakingAudioStartedRef.current = false;
            setActiveTtsEngine(null);
            activeTtsEngineRef.current = null;
            phaseRef.current = 'idle';
            setPhase('idle');
            setErrorMsg(err);
          },
        });
        activeStreamSpeechRef.current = streamSession;
      }

      try {
        const result = await turnExecutor({
          onStreamText: (accumulatedText) => {
            if (!mountedRef.current || turnTokenRef.current !== myTurnToken) return;
            if (outputMutedRef.current) return;
            streamSession?.pushText(accumulatedText);
          },
        });
        if (!mountedRef.current || turnTokenRef.current !== myTurnToken) {
          streamSession?.cancel();
          return;
        }
        if (result && result.text.trim()) {
          if (outputMutedRef.current || !streamSession) {
            streamSession?.cancel();
            activeStreamSpeechRef.current = null;
            phaseRef.current = 'idle';
            setPhase('idle');
            return;
          }
          const finalSpoken = extractSpokenProse(result.text);
          if (!finalSpoken && !streamSession.hasStarted()) {
            streamSession.cancel();
            activeStreamSpeechRef.current = null;
            phaseRef.current = 'idle';
            setPhase('idle');
            return;
          }
          if (phaseRef.current === 'thinking') {
            phaseRef.current = 'speaking';
            setPhase('speaking');
          }
          streamSession.finish(result.text);
        } else {
          streamSession?.cancel();
          activeStreamSpeechRef.current = null;
          phaseRef.current = 'idle';
          setPhase('idle');
        }
      } catch (err) {
        streamSession?.cancel();
        if (activeStreamSpeechRef.current === streamSession) {
          activeStreamSpeechRef.current = null;
        }
        if (!mountedRef.current || turnTokenRef.current !== myTurnToken) return;
        phaseRef.current = 'idle';
        setPhase('idle');
        setErrorMsg(err instanceof Error ? err.message : 'Voice turn failed');
      }
    },
    [
      clearTimers,
      demoMode,
      paintWaveformsToDom,
      pushWaveformBins,
      resetWaveform,
      stopBargeInMonitor,
      stopMicHardware,
    ]
  );

  const submitVoiceUtterance = useCallback(
    async (rawUtterance: string) => {
      const trimmed = rawUtterance.trim();
      if (!trimmed || !mountedRef.current) {
        phaseRef.current = 'idle';
        setPhase('idle');
        return;
      }
      await runStreamingVoiceTurn((opts) => onSendVoiceTurn(trimmed, opts));
    },
    [onSendVoiceTurn, runStreamingVoiceTurn]
  );

  const handleEditTranscriptMessage = useCallback(
    (messageId: string, newContent: string) => {
      if (!onEditVoiceMessage || !newContent.trim()) return;
      unlockLocalVoiceAudioContext();
      void runStreamingVoiceTurn((opts) => onEditVoiceMessage(messageId, newContent, opts));
    },
    [onEditVoiceMessage, runStreamingVoiceTurn]
  );

  // Attaches a live Web Audio analyser for real-time FFT waveform (optionally driving local STT VAD)
  const attachMicWaveformAnalyser = useCallback(
    (stream: MediaStream, driveLocalVad: boolean) => {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const audioCtx = new AudioCtx();
      micAudioCtxRef.current = audioCtx;
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.frequencyBinCount);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      vadStateRef.current = createVadState(Date.now());
      setVadSpeechActive(false);
      setVadProgressImperative(0);

      const monitor = () => {
        if (!mountedRef.current || phaseRef.current !== 'listening') return;

        analyser.getByteTimeDomainData(timeData);
        analyser.getByteFrequencyData(freqData);
        const rms = computeRmsFromPcm(timeData, true);
        const vocalEnergy = computeVocalBandEnergy(freqData, audioCtx.sampleRate, analyser.fftSize);
        amplitudeRef.current = Math.min(1, rms * 4.5);
        pushWaveformBins(computeFrequencyBins(freqData, STAGE_BAR_COUNT));

        const { speechThreshold } = sensitivityToVadThreshold(
          voiceConfigRef.current.voiceChatVadSensitivity
        );

        if (driveLocalVad) {
          const vadEnabled =
            voiceConfigRef.current.voiceChatVadAutoSend &&
            voiceConfigRef.current.voiceChatInputMode !== 'ptt';
          const step = stepVadState(
            vadStateRef.current,
            { rms, nowMs: Date.now(), vocalEnergy },
            {
              speechThreshold,
              minSpeechMs: 320,
              silenceMs: voiceConfigRef.current.voiceChatVadSilenceMs,
              maxUtteranceMs: 35_000,
            }
          );
          vadStateRef.current = step.state;
          setVadSpeechActive((prev) =>
            prev === step.state.isSpeechActive ? prev : step.state.isSpeechActive
          );
          setVadProgressImperative(vadEnabled ? step.state.silenceProgress : 0);

          if ((step.action === 'auto_send' && vadEnabled) || step.action === 'max_duration') {
            if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
              mediaRecorderRef.current.stop();
              return;
            }
          }
        } else {
          const active = rms >= speechThreshold && vocalEnergy >= 0.05;
          setVadSpeechActive((prev) => (prev === active ? prev : active));
        }

        micRafRef.current = window.requestAnimationFrame(monitor);
      };

      micRafRef.current = window.requestAnimationFrame(monitor);
    },
    [pushWaveformBins, setVadProgressImperative]
  );

  const startLocalWhisperListening = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone capture is unavailable here. Type below to talk with the voice model.');
      phaseRef.current = 'idle';
      setPhase('idle');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setErrorMsg(
        'MediaRecorder is unavailable. Switch Speech Input to Browser Web Speech in Voice Settings or type below.'
      );
      phaseRef.current = 'idle';
      setPhase('idle');
      return;
    }

    const listenToken = ++turnTokenRef.current;
    setErrorMsg(null);
    setInterimTranscript('');
    recordedChunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(voiceConfigRef.current.inputDeviceId
            ? { deviceId: { ideal: voiceConfigRef.current.inputDeviceId } }
            : {}),
        },
      });
      if (
        !mountedRef.current ||
        turnTokenRef.current !== listenToken ||
        (pttListenTokenRef.current === listenToken && !pttHoldingRef.current)
      ) {
        if (pttListenTokenRef.current === listenToken) pttListenTokenRef.current = null;
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mediaStreamRef.current = stream;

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
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const chunks = [...recordedChunksRef.current];
        recordedChunksRef.current = [];
        stopMicHardware({ cancel: false });

        if (!mountedRef.current || turnTokenRef.current !== listenToken || chunks.length === 0) {
          phaseRef.current = 'idle';
          setPhase('idle');
          return;
        }

        const audioBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (audioBlob.size < 400) {
          phaseRef.current = 'idle';
          setPhase('idle');
          return;
        }

        phaseRef.current = 'transcribing';
        setPhase('transcribing');
        const controller = new AbortController();
        sttAbortRef.current = controller;

        const sttRes = await transcribeWithLocalStt({
          audioBlob,
          voiceSettings: voiceConfigRef.current,
          signal: controller.signal,
        });
        sttAbortRef.current = null;

        if (!mountedRef.current || turnTokenRef.current !== listenToken) return;
        if (!sttRes.ok) {
          phaseRef.current = 'idle';
          setPhase('idle');
          if (!controller.signal.aborted) {
            setErrorMsg(sttRes.error || 'Local speech transcription failed');
          }
          return;
        }

        if (!sttRes.text.trim()) {
          phaseRef.current = 'idle';
          setPhase('idle');
          setNotice('No speech detected. Click Start or press Space when ready.');
          return;
        }

        void submitVoiceUtterance(sttRes.text);
      };

      if (
        !mountedRef.current ||
        turnTokenRef.current !== listenToken ||
        (pttListenTokenRef.current === listenToken && !pttHoldingRef.current)
      ) {
        if (pttListenTokenRef.current === listenToken) pttListenTokenRef.current = null;
        stopMicHardware({ cancel: true });
        return;
      }
      if (pttListenTokenRef.current === listenToken) pttListenTokenRef.current = null;
      phaseRef.current = 'listening';
      setPhase('listening');
      attachMicWaveformAnalyser(stream, true);
      recorder.start(250);
    } catch (err) {
      if (pttListenTokenRef.current === listenToken) pttListenTokenRef.current = null;
      if (!mountedRef.current || turnTokenRef.current !== listenToken) return;
      stopMicHardware({ cancel: true });
      phaseRef.current = 'idle';
      setPhase('idle');
      setErrorMsg(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow mic access or type below.'
          : 'Could not access microphone. You can type below instead.'
      );
    }
  }, [attachMicWaveformAnalyser, stopMicHardware, submitVoiceUtterance]);

  const startBrowserSpeechListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setErrorMsg(
        'Browser speech recognition is unavailable here. Switch Speech Input to Local Ollama/Whisper in Voice Settings or type below.'
      );
      phaseRef.current = 'idle';
      setPhase('idle');
      return;
    }

    const listenToken = ++turnTokenRef.current;
    setErrorMsg(null);
    setInterimTranscript('');
    finalTranscriptRef.current = '';
    clearBrowserVadTimer();

    try {
      const recognition = new Ctor();
      // Always keep continuous=true so turning VAD auto-send OFF truly lets users speak
      // through pauses until they manually submit (rather than letting the browser stop early).
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = resolveBrowserSttLang(
        voiceConfigRef.current.sttLanguage,
        (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
      );
      recognitionRef.current = recognition;

      let latestCombinedText = '';

      const triggerBrowserVadSubmit = () => {
        clearBrowserVadTimer();
        setVadProgressImperative(0);
        const captured = (finalTranscriptRef.current || latestCombinedText).trim();
        if (captured) {
          finalTranscriptRef.current = captured;
        }
        if (recognitionRef.current) {
          try {
            recognitionRef.current.stop();
          } catch {
            stopMicHardware({ cancel: true });
            if (captured) {
              void submitVoiceUtterance(captured);
            } else {
              phaseRef.current = 'idle';
              setPhase('idle');
            }
          }
        }
      };

      recognition.onresult = (event) => {
        if (!event.results || turnTokenRef.current !== listenToken) return;
        let finalChunk = '';
        let interimChunk = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const res = event.results[i];
          const text = res?.[0]?.transcript || '';
          if (res?.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        if (finalChunk.trim()) {
          finalTranscriptRef.current = finalChunk.trim();
        }
        const preview = `${finalChunk} ${interimChunk}`.trim();
        latestCombinedText = preview;
        setInterimTranscript(preview);

        if (preview) {
          browserLastSpeechAtRef.current = Date.now();
          setVadSpeechActive(true);
          setVadProgressImperative(0);

          if (!micAudioCtxRef.current) {
            amplitudeRef.current = 0.5 + (preview.length % 5) * 0.08;
            paintWaveformsToDom();
          }

          // Start smooth VAD silence countdown if enabled (disabled in Push-to-Talk mode)
          if (
            voiceConfigRef.current.voiceChatVadAutoSend &&
            voiceConfigRef.current.voiceChatInputMode !== 'ptt' &&
            browserVadIntervalRef.current === null
          ) {
            browserVadIntervalRef.current = window.setInterval(() => {
              if (!mountedRef.current || phaseRef.current !== 'listening' || turnTokenRef.current !== listenToken) {
                clearBrowserVadTimer();
                return;
              }
              if (
                !voiceConfigRef.current.voiceChatVadAutoSend ||
                voiceConfigRef.current.voiceChatInputMode === 'ptt'
              ) {
                setVadProgressImperative(0);
                clearBrowserVadTimer();
                return;
              }
              const silenceMs = voiceConfigRef.current.voiceChatVadSilenceMs;
              const elapsed = Date.now() - browserLastSpeechAtRef.current;
              const progress = Math.max(0, Math.min(1, elapsed / Math.max(1, silenceMs)));
              setVadProgressImperative(progress);
              if (elapsed > 260) {
                setVadSpeechActive(false);
              }
              if (elapsed >= silenceMs && latestCombinedText.trim()) {
                triggerBrowserVadSubmit();
              }
            }, 60);
          }
        }
      };

      recognition.onerror = (event) => {
        const code = event?.error || 'unknown';
        recognitionRef.current = null;
        clearBrowserVadTimer();
        stopMicHardware({ cancel: true });
        if (code === 'aborted' || turnTokenRef.current !== listenToken) return;
        if (code === 'no-speech') {
          phaseRef.current = 'idle';
          setPhase('idle');
          setInterimTranscript('');
          setNotice(
            voiceConfigRef.current.voiceChatInputMode === 'ptt'
              ? 'No speech heard. Hold Space or the mic button while speaking.'
              : 'No speech heard. Click Start when ready.'
          );
          return;
        }
        phaseRef.current = 'idle';
        setPhase('idle');
        setInterimTranscript('');
        setErrorMsg(
          code === 'not-allowed'
            ? 'Microphone permission denied. Allow mic access or type below.'
            : `Speech recognition error (${code}). You can type below instead.`
        );
      };

      recognition.onend = () => {
        recognitionRef.current = null;
        clearBrowserVadTimer();
        if (!mountedRef.current || turnTokenRef.current !== listenToken) return;
        const captured = (finalTranscriptRef.current || latestCombinedText).trim();
        finalTranscriptRef.current = '';
        stopMicHardware({ cancel: false });
        if (captured) {
          void submitVoiceUtterance(captured);
        } else if (phaseRef.current === 'listening') {
          phaseRef.current = 'idle';
          setPhase('idle');
        }
      };

      phaseRef.current = 'listening';
      setPhase('listening');
      amplitudeRef.current = 0.22;
      paintWaveformsToDom();
      recognition.start();

      // Desktop-only optional live mic FFT stream for real waveform visualization
      // (skipped on mobile/touch where a second capture session can abort SpeechRecognition).
      if (
        !isLikelyMobileOrTouchDevice() &&
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices?.getUserMedia
      ) {
        navigator.mediaDevices
          .getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              ...(voiceConfigRef.current.inputDeviceId
                ? { deviceId: { ideal: voiceConfigRef.current.inputDeviceId } }
                : {}),
            },
          })
          .then((stream) => {
            if (!mountedRef.current || phaseRef.current !== 'listening' || turnTokenRef.current !== listenToken) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            mediaStreamRef.current = stream;
            attachMicWaveformAnalyser(stream, false);
          })
          .catch(() => {
            // Optional visual enhancement; SpeechRecognition still works without analyser stream
          });
      }
    } catch {
      recognitionRef.current = null;
      clearBrowserVadTimer();
      phaseRef.current = 'idle';
      setPhase('idle');
      setErrorMsg('Unable to start browser speech recognition. Type below or try Local STT.');
    }
  }, [
    attachMicWaveformAnalyser,
    clearBrowserVadTimer,
    paintWaveformsToDom,
    setVadProgressImperative,
    stopMicHardware,
    submitVoiceUtterance,
  ]);

  const startListening = useCallback(() => {
    if (!mountedRef.current) return;
    clearTimers();
    stopBargeInMonitor();
    if (activeStreamSpeechRef.current) {
      activeStreamSpeechRef.current.cancel();
      activeStreamSpeechRef.current = null;
    }
    stopLocalVoicePlayback();
    setReplayingMsgId(null);
    setSpeakingAudioStarted(false);
    speakingAudioStartedRef.current = false;
    setActiveTtsEngine(null);
    activeTtsEngineRef.current = null;
    stopMicHardware({ cancel: true });

    if (voiceConfigRef.current.sttProvider === 'local') {
      void startLocalWhisperListening();
    } else {
      startBrowserSpeechListening();
    }
  }, [
    clearTimers,
    startBrowserSpeechListening,
    startLocalWhisperListening,
    stopBargeInMonitor,
    stopMicHardware,
  ]);

  startListeningRef.current = startListening;

  const finishListeningAndSubmit = useCallback(() => {
    clearBrowserVadTimer();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      return;
    }
    if (recognitionRef.current) {
      const captured = (finalTranscriptRef.current || interimTranscript).trim();
      if (captured) {
        finalTranscriptRef.current = captured;
      }
      try {
        recognitionRef.current.stop();
      } catch {
        stopMicHardware({ cancel: true });
        if (captured) {
          void submitVoiceUtterance(captured);
        } else {
          phaseRef.current = 'idle';
          setPhase('idle');
        }
      }
      return;
    }
    stopMicHardware({ cancel: true });
    phaseRef.current = 'idle';
    setPhase('idle');
  }, [clearBrowserVadTimer, interimTranscript, stopMicHardware, submitVoiceUtterance]);

  const handlePttPress = useCallback(() => {
    if (pttHoldingRef.current) return;
    unlockLocalVoiceAudioContext();
    if (phaseRef.current === 'thinking' || phaseRef.current === 'transcribing') {
      turnTokenRef.current += 1;
      clearTimers();
      if (isStreaming) onStopGeneration();
    }
    pttHoldingRef.current = true;
    setPttHolding(true);
    setNotice(null);
    startListening();
    if (pttHoldingRef.current) {
      pttListenTokenRef.current = turnTokenRef.current;
    }
  }, [clearTimers, isStreaming, onStopGeneration, startListening]);

  const handlePttRelease = useCallback(() => {
    if (!pttHoldingRef.current) return;
    pttHoldingRef.current = false;
    setPttHolding(false);
    const pendingToken = pttListenTokenRef.current;
    pttListenTokenRef.current = null;
    if (phaseRef.current === 'listening') {
      finishListeningAndSubmit();
      return;
    }
    if (pendingToken !== null && turnTokenRef.current === pendingToken) {
      turnTokenRef.current += 1;
      stopMicHardware({ cancel: true });
      phaseRef.current = 'idle';
      setPhase('idle');
    }
  }, [finishListeningAndSubmit, stopMicHardware]);

  const handleMicToggle = useCallback(() => {
    unlockLocalVoiceAudioContext();
    if (phase === 'idle') {
      setNotice(null);
      startListening();
      return;
    }
    if (phase === 'listening') {
      finishListeningAndSubmit();
      return;
    }
    if (phase === 'speaking') {
      // Instant manual barge-in
      triggerBargeIn();
      return;
    }
    if (phase === 'thinking' || phase === 'transcribing') {
      turnTokenRef.current += 1;
      clearTimers();
      if (activeStreamSpeechRef.current) {
        activeStreamSpeechRef.current.cancel();
        activeStreamSpeechRef.current = null;
      }
      if (isStreaming) onStopGeneration();
      phaseRef.current = 'idle';
      setPhase('idle');
    }
  }, [
    clearTimers,
    finishListeningAndSubmit,
    isStreaming,
    onStopGeneration,
    phase,
    startListening,
    triggerBargeIn,
  ]);

  const handlePrimarySessionButton = useCallback(() => {
    unlockLocalVoiceAudioContext();
    if (phase === 'idle') {
      setNotice(null);
      startListening();
      return;
    }
    if (phase === 'listening') {
      const hasLocalSpeech =
        mediaRecorderRef.current?.state === 'recording' && vadStateRef.current.hasDetectedSpeech;
      if (hasLocalSpeech || interimTranscript.trim() || finalTranscriptRef.current.trim()) {
        finishListeningAndSubmit();
      } else {
        stopAllVoiceActivity();
      }
      return;
    }
    if (phase === 'thinking' || phase === 'transcribing') {
      turnTokenRef.current += 1;
      clearTimers();
      if (activeStreamSpeechRef.current) {
        activeStreamSpeechRef.current.cancel();
        activeStreamSpeechRef.current = null;
      }
      if (isStreaming) onStopGeneration();
      phaseRef.current = 'idle';
      setPhase('idle');
      return;
    }
    // speaking -> Stop audio cleanly
    turnTokenRef.current += 1;
    stopBargeInMonitor();
    if (activeStreamSpeechRef.current) {
      activeStreamSpeechRef.current.cancel();
      activeStreamSpeechRef.current = null;
    }
    stopLocalVoicePlayback();
    if (isStreaming) onStopGeneration();
    setReplayingMsgId(null);
    setSpeakingAudioStarted(false);
    speakingAudioStartedRef.current = false;
    setActiveTtsEngine(null);
    activeTtsEngineRef.current = null;
    resetWaveform();
    phaseRef.current = 'idle';
    setPhase('idle');
  }, [
    clearTimers,
    finishListeningAndSubmit,
    interimTranscript,
    isStreaming,
    onStopGeneration,
    phase,
    resetWaveform,
    startListening,
    stopAllVoiceActivity,
    stopBargeInMonitor,
  ]);

  // Keyboard shortcuts: Space starts/submits/interrupts (or holds-to-speak in PTT mode); Escape stops active audio/mic
  useEffect(() => {
    if (shortcutsDisabled) return;
    const isEditableTarget = (target: HTMLElement | null) => {
      const tag = target?.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'BUTTON' ||
        tag === 'SELECT' ||
        tag === 'A' ||
        Boolean(target?.isContentEditable) ||
        Boolean(target?.closest('[role="dialog"]'))
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (styleMenuOpen) {
          e.preventDefault();
          setStyleMenuOpen(false);
          return;
        }
        if (phaseRef.current !== 'idle') {
          e.preventDefault();
          if (isStreaming) onStopGeneration();
          stopAllVoiceActivity();
        }
        return;
      }
      if (e.code === 'Space') {
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        if (isEditableTarget(e.target as HTMLElement | null)) return;
        e.preventDefault();
        if (voiceConfigRef.current.voiceChatInputMode === 'ptt') {
          handlePttPress();
        } else {
          handleMicToggle();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && voiceConfigRef.current.voiceChatInputMode === 'ptt') {
        if (pttHoldingRef.current) {
          e.preventDefault();
          handlePttRelease();
        }
      }
    };
    const onWindowBlur = () => {
      if (pttHoldingRef.current) {
        handlePttRelease();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    handleMicToggle,
    handlePttPress,
    handlePttRelease,
    isStreaming,
    onStopGeneration,
    shortcutsDisabled,
    stopAllVoiceActivity,
    styleMenuOpen,
  ]);

  const handleSendTextDraft = (e: React.FormEvent) => {
    e.preventDefault();
    unlockLocalVoiceAudioContext();
    const cleaned = textDraft.trim();
    if (!cleaned || phase === 'thinking' || phase === 'transcribing') return;
    setTextDraft('');
    void submitVoiceUtterance(cleaned);
  };

  const handleReplayMessage = useCallback(
    (msg: ChatMessage) => {
      unlockLocalVoiceAudioContext();
      if (replayingMsgId === msg.id && phaseRef.current === 'speaking') {
        stopBargeInMonitor();
        stopLocalVoicePlayback();
        setReplayingMsgId(null);
        setSpeakingAudioStarted(false);
        speakingAudioStartedRef.current = false;
        setActiveTtsEngine(null);
        activeTtsEngineRef.current = null;
        resetWaveform();
        phaseRef.current = 'idle';
        setPhase('idle');
        return;
      }
      if (outputMutedRef.current) {
        setOutputMuted(false);
        outputMutedRef.current = false;
      }
      stopLocalVoicePlayback();
      speakAssistantReply(msg.content, msg.id);
    },
    [replayingMsgId, resetWaveform, speakAssistantReply, stopBargeInMonitor]
  );

  const handleSaveConversation = () => {
    onSaveToHistory();
    setJustSavedFeedback(true);
    if (savedFeedbackTimerRef.current !== null) {
      window.clearTimeout(savedFeedbackTimerRef.current);
    }
    savedFeedbackTimerRef.current = window.setTimeout(() => {
      setJustSavedFeedback(false);
      savedFeedbackTimerRef.current = null;
    }, 2200);
  };

  const handleStartFreshVoice = () => {
    if (isStreaming) onStopGeneration();
    stopAllVoiceActivity();
    setNotice(null);
    setErrorMsg(null);
    setStageOnlyMode(false);
    onNewVoiceChat();
  };

  const isActiveVoice = phase !== 'idle';
  const showCenteredStage = messages.length === 0 || stageOnlyMode;

  const stagePromptText =
    phase === 'listening'
      ? isPttMode
        ? 'Listening · release to send'
        : vadPauseLabelActive && voiceConfig.voiceChatVadAutoSend
        ? 'Pause detected · sending…'
        : vadSpeechActive
        ? 'Listening…'
        : 'Listening — speak now'
      : phase === 'transcribing'
      ? 'Transcribing…'
      : phase === 'thinking'
      ? 'Thinking…'
      : phase === 'speaking'
      ? speakingAudioStarted
        ? 'Speaking…'
        : 'Preparing voice…'
      : isPttMode
      ? 'Hold Space or press & hold mic to speak'
      : 'You may start speaking';

  const voiceShortName =
    voiceConfig.ttsProvider === 'local'
      ? voiceConfig.ttsVoice || activePreset.defaultVoice
      : 'System';
  const styleTag = isPttMode
    ? 'Push-to-Talk'
    : voiceConfig.voiceChatConciseReplies
    ? 'Concise'
    : 'Detailed';

  const connectionStatus = useMemo(() => {
    if (demoMode) {
      return {
        dotClass: 'bg-sky-500',
        label: 'Demo · Browser',
        title: 'Demo Mode active — voice replies use Browser SpeechSynthesis preview',
        tone: 'neutral' as const,
      };
    }
    if (voiceConfig.ttsProvider === 'browser' && voiceConfig.sttProvider === 'browser') {
      return {
        dotClass: 'bg-emerald-500',
        label: 'Browser Voice',
        title: 'Using built-in Browser Web Speech for input and output',
        tone: 'ok' as const,
      };
    }
    if (checkingVoiceHealth) {
      return {
        dotClass: 'bg-zinc-400 animate-pulse',
        label: 'Checking voice…',
        title: 'Probing local TTS/STT server health…',
        tone: 'neutral' as const,
      };
    }
    const ttsLocal = voiceConfig.ttsProvider === 'local';
    const sttLocal = voiceConfig.sttProvider === 'local';
    const ttsReady = !ttsLocal || (Boolean(liveTtsHealth?.ok) && liveTtsHealth?.hasVoiceModels !== false);
    const sttReady = !sttLocal || (Boolean(liveSttHealth?.ok) && liveSttHealth?.hasVoiceModels !== false);

    if (ttsReady && sttReady) {
      return {
        dotClass: 'bg-emerald-500',
        label: activeTtsEngine === 'browser' ? 'Browser Fallback' : 'Local Neural',
        title: `Local voice server connected (${voiceConfig.ttsModel || activePreset.defaultModel}${
          sttLocal ? ` · STT ${voiceConfig.sttModel}` : ''
        }). Click to re-check.`,
        tone: 'ok' as const,
      };
    }
    if (ttsLocal && !ttsReady && voiceConfig.fallbackToBrowserTts) {
      return {
        dotClass: 'bg-amber-500',
        label: 'Browser Fallback',
        title: `${liveTtsHealth?.error || liveTtsHealth?.warning || 'Local TTS unreachable'} — falling back to Browser Speech. Click to re-check.`,
        tone: 'warn' as const,
      };
    }
    return {
      dotClass: 'bg-rose-500',
      label: 'Voice Offline',
      title: `${liveTtsHealth?.error || liveSttHealth?.error || 'Local voice server unreachable'}. Click to re-check or open Voice Settings.`,
      tone: 'err' as const,
    };
  }, [
    activePreset.defaultModel,
    activeTtsEngine,
    checkingVoiceHealth,
    demoMode,
    liveSttHealth,
    liveTtsHealth,
    voiceConfig.fallbackToBrowserTts,
    voiceConfig.sttModel,
    voiceConfig.sttProvider,
    voiceConfig.ttsModel,
    voiceConfig.ttsProvider,
  ]);

  const barTone =
    phase === 'listening' && (vadSpeechActive || pttHolding)
      ? 'bg-sky-600 dark:bg-sky-400'
      : phase === 'speaking'
      ? 'bg-zinc-900 dark:bg-zinc-100'
      : phase === 'listening'
      ? 'bg-zinc-900 dark:bg-white'
      : phase === 'thinking' || phase === 'transcribing'
      ? 'bg-zinc-500 dark:bg-zinc-400'
      : 'bg-zinc-500/75 dark:bg-zinc-400/80';

  const bargeInHintText = isPttMode
    ? 'Hold Space or mic button to interrupt'
    : activeTtsEngine === 'browser'
    ? 'Browser voice · press Space or tap waveform to interrupt'
    : bargeInArmed
    ? 'Barge-in active · speak anytime to interrupt'
    : 'Press Space or tap waveform to interrupt';

  const compactBargeInHintText = isPttMode
    ? 'Hold Space or mic to interrupt'
    : activeTtsEngine === 'browser'
    ? 'Browser voice · Space or tap to interrupt'
    : bargeInArmed
    ? 'Barge-in active · speak to interrupt'
    : 'Press Space or tap to interrupt';

  const isLiveAcousticMotion =
    (phase === 'listening' && (vadSpeechActive || pttHolding)) ||
    (phase === 'speaking' && speakingAudioStarted);

  const starterVoicePrompts = [
    'Walk me through a tricky tradeoff',
    'Explain a concept in plain English',
    'Brainstorm ideas out loud with me',
  ];

  return (
    <section
      data-testid="voice-chat-view"
      aria-label="Voice chat"
      className="flex-1 min-h-0 flex flex-col bg-[var(--surface-canvas)] relative overflow-hidden"
    >
      {/* Subtle studio atmosphere radial backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          className={`absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2 w-[560px] h-[560px] rounded-full blur-3xl transition-opacity duration-700 ${
            phase === 'listening'
              ? 'opacity-100 bg-radial from-sky-500/[0.09] via-indigo-400/[0.04] to-transparent dark:from-sky-400/[0.12] dark:via-indigo-400/[0.05] dark:to-transparent'
              : phase === 'speaking'
              ? 'opacity-100 bg-radial from-zinc-400/[0.1] via-sky-400/[0.04] to-transparent dark:from-white/[0.06] dark:via-sky-400/[0.05] dark:to-transparent'
              : 'opacity-80 bg-radial from-zinc-300/[0.18] via-transparent to-transparent dark:from-white/[0.03] dark:via-transparent dark:to-transparent'
          }`}
        />
      </div>

      {/* Borderless floating studio bar: unboxed model switcher, live voice status & quiet session actions */}
      <div className="relative z-10 shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 sm:px-8 pt-3 pb-2">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {models && models.length > 0 && onSelectModel ? (
            <ModelSelector
              models={models}
              selectedModel={activeModel}
              onSelectModel={onSelectModel}
              menuPlacement="bottom"
              testId="voice-chat-model-select-btn"
              compact
            />
          ) : (
            <span className="text-xs font-mono text-zinc-600 dark:text-zinc-300 px-1.5 py-1">
              {activeModel}
            </span>
          )}

          <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700 select-none">
            ·
          </span>

          <button
            type="button"
            data-testid="voice-chat-connection-pill"
            data-connection-status={connectionStatus.label}
            title={connectionStatus.title}
            onClick={() => {
              if (
                demoMode ||
                (voiceConfig.ttsProvider === 'browser' && voiceConfig.sttProvider === 'browser')
              ) {
                stopAllVoiceActivity();
                onOpenVoiceSettings();
              } else {
                void probeVoiceHealth();
              }
            }}
            className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-md text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/50 dark:hover:bg-white/[0.05] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${connectionStatus.dotClass}`}
            />
            <span>{connectionStatus.label}</span>
            {!demoMode &&
              (voiceConfig.ttsProvider === 'local' || voiceConfig.sttProvider === 'local') && (
                <RefreshCw
                  className={`w-2.5 h-2.5 text-zinc-400 ${
                    checkingVoiceHealth ? 'animate-spin' : ''
                  }`}
                />
              )}
          </button>

          {voiceConfig.sttLanguage !== 'auto' && (
            <>
              <span aria-hidden="true" className="hidden sm:inline text-zinc-300 dark:text-zinc-700 select-none">
                ·
              </span>
              <button
                type="button"
                data-testid="voice-chat-lang-badge"
                onClick={() => setStyleMenuOpen(true)}
                title="Change speech input language"
                className="hidden sm:inline-flex items-center px-1 py-0.5 rounded text-[11.5px] font-mono uppercase text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
              >
                {voiceConfig.sttLanguage}
              </button>
            </>
          )}
        </div>

        {messages.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap">
            {!isSavedInHistory ? (
              <button
                type="button"
                data-testid="voice-chat-save-history-btn"
                onClick={handleSaveConversation}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-medium bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                <span>Save to chat</span>
              </button>
            ) : (
              <>
                <span
                  data-testid="voice-chat-saved-badge"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[12px] font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0"
                >
                  <BookmarkCheck className="w-3.5 h-3.5" />
                  <span>{justSavedFeedback ? 'Saved' : 'Saved'}</span>
                </span>
                <button
                  type="button"
                  data-testid="voice-chat-open-in-chat-btn"
                  onClick={() => {
                    stopAllVoiceActivity();
                    onOpenInTextChat();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Open in chat</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            <button
              type="button"
              data-testid="voice-chat-new-btn"
              onClick={handleStartFreshVoice}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>

            <button
              type="button"
              data-testid="voice-chat-toggle-stage-btn"
              onClick={() => setStageOnlyMode((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {stageOnlyMode ? (
                <>
                  <MessageSquareText className="w-3.5 h-3.5" />
                  <span>Transcript ({messages.length})</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Stage</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Main Canvas: Sculpted studio acoustic centerpiece OR editorial voice transcript */}
      {showCenteredStage ? (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center px-6 text-center select-none">
          <button
            type="button"
            onClick={isPttMode ? undefined : handleMicToggle}
            onPointerDown={isPttMode ? handlePttPress : undefined}
            onPointerUp={isPttMode ? handlePttRelease : undefined}
            onPointerCancel={isPttMode ? handlePttRelease : undefined}
            onPointerLeave={isPttMode ? handlePttRelease : undefined}
            aria-label={
              isPttMode
                ? phase === 'listening'
                  ? 'Release to send speech'
                  : 'Press and hold to speak'
                : phase === 'listening'
                ? 'Finish speaking'
                : phase === 'speaking'
                ? 'Interrupt and start speaking'
                : 'Start speaking'
            }
            className="group flex flex-col items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60 rounded-3xl p-2 cursor-pointer"
          >
            {/* Layered Acoustic Medallion */}
            <div className="relative w-44 h-44 sm:w-48 sm:h-48 flex items-center justify-center">
              {/* Outer breathing hairline ring */}
              <span
                aria-hidden="true"
                className={`absolute inset-0 rounded-full border transition-all duration-500 ${
                  phase === 'listening' && (vadSpeechActive || pttHolding)
                    ? 'border-sky-500/45 dark:border-sky-400/40 scale-105'
                    : phase === 'speaking'
                    ? 'border-zinc-400/50 dark:border-white/[0.16] animate-voice-halo'
                    : 'border-zinc-300/60 dark:border-white/[0.07] animate-voice-halo group-hover:border-zinc-400/70 dark:group-hover:border-white/[0.14]'
                }`}
              />

              {/* Active expansion ripple when capturing speech or speaking */}
              {isLiveAcousticMotion && (
                <span
                  aria-hidden="true"
                  className={`absolute inset-2 rounded-full border animate-voice-ripple ${
                    phase === 'listening'
                      ? 'border-sky-500/40 dark:border-sky-400/35'
                      : 'border-zinc-500/35 dark:border-white/[0.18]'
                  }`}
                />
              )}

              {/* Middle subtle ring */}
              <span
                aria-hidden="true"
                className={`absolute inset-3.5 rounded-full border transition-colors duration-300 ${
                  phase === 'listening' && (vadSpeechActive || pttHolding)
                    ? 'border-sky-500/30 dark:border-sky-400/25'
                    : 'border-zinc-200/80 dark:border-white/[0.05]'
                }`}
              />

              {/* Inner studio medallion housing live 15-bar reactive equalizer */}
              <div
                className={`relative w-32 h-32 sm:w-36 sm:h-36 rounded-full flex items-center justify-center border transition-all duration-200 group-hover:scale-[1.02] group-active:scale-[0.98] ${
                  phase === 'listening' && (vadSpeechActive || pttHolding)
                    ? 'bg-white dark:bg-[#191B22] border-sky-500/40 dark:border-sky-400/35 shadow-[0_12px_40px_-14px_rgba(14,165,233,0.3)]'
                    : phase === 'speaking'
                    ? 'bg-white dark:bg-[#19191E] border-zinc-300/90 dark:border-white/[0.14] shadow-[0_12px_40px_-14px_rgba(0,0,0,0.16)] dark:shadow-[0_16px_48px_-14px_rgba(0,0,0,0.8)]'
                    : 'bg-white/90 dark:bg-[#17171B]/95 border-zinc-200/90 dark:border-white/[0.09] shadow-[0_10px_32px_-14px_rgba(0,0,0,0.1)] dark:shadow-[0_16px_44px_-14px_rgba(0,0,0,0.7)]'
                }`}
              >
                <div
                  aria-hidden="true"
                  data-testid="voice-chat-waveform"
                  data-phase={phase}
                  data-vad-active={vadSpeechActive ? 'true' : 'false'}
                  className="h-14 flex items-center justify-center gap-[3.5px]"
                >
                  {Array.from({ length: STAGE_BAR_COUNT }).map((_, i) => (
                    <span
                      key={i}
                      ref={(el) => {
                        stageBarRefs.current[i] = el;
                      }}
                      className={`w-[3px] rounded-full transition-[height,background-color] duration-75 ${barTone}`}
                      style={{ height: '10px' }}
                    />
                  ))}
                </div>
              </div>
            </div>

            <p
              data-testid="voice-chat-phase-label"
              role="status"
              aria-live="polite"
              className="mt-6 text-[18px] sm:text-[19px] font-medium tracking-[-0.02em] text-zinc-900 dark:text-zinc-100 text-balance"
            >
              {stagePromptText}
            </p>
          </button>

          {/* Live VAD auto-send pause countdown bar */}
          {phase === 'listening' && !isPttMode && voiceConfig.voiceChatVadAutoSend && vadBarVisible && (
            <div
              data-testid="voice-chat-vad-progress"
              aria-hidden="true"
              className="mt-3 w-40 h-1 rounded-full bg-zinc-200 dark:bg-white/[0.1] overflow-hidden"
            >
              <div
                ref={vadBarFillRef}
                className="h-full rounded-full bg-sky-500 dark:bg-sky-400 transition-[width] duration-75"
                style={{ width: '0%' }}
              />
            </div>
          )}

          {/* Real-time barge-in live indicator while speaking audio is actually active */}
          {phase === 'speaking' && speakingAudioStarted && voiceConfig.voiceChatBargeIn && !outputMuted && (
            <div
              data-testid="voice-chat-bargein-indicator"
              className="mt-2.5 flex flex-col items-center gap-1.5"
            >
              <span className="text-[12px] text-zinc-500 dark:text-zinc-400">
                {bargeInHintText}
              </span>
              {bargeInBarVisible && !isPttMode && (
                <div className="w-28 h-1 rounded-full bg-zinc-200 dark:bg-white/[0.1] overflow-hidden">
                  <div
                    ref={bargeInBarFillRef}
                    className="h-full rounded-full bg-sky-500 dark:bg-sky-400 transition-[width] duration-75"
                    style={{ width: '0%' }}
                  />
                </div>
              )}
            </div>
          )}

          {interimTranscript ? (
            <p
              data-testid="voice-chat-interim"
              aria-live="polite"
              className="mt-3 max-w-md text-[14px] text-zinc-700 dark:text-zinc-200 leading-relaxed"
            >
              “{interimTranscript}”
            </p>
          ) : errorMsg ? (
            <p
              data-testid="voice-chat-error"
              role="alert"
              className="mt-3 max-w-md text-[12px] text-amber-700/90 dark:text-amber-300/85 leading-relaxed"
            >
              {errorMsg}
            </p>
          ) : notice ? (
            <p
              data-testid="voice-chat-notice"
              role="status"
              aria-live="polite"
              className="mt-3 max-w-md text-[12px] text-zinc-500 dark:text-zinc-400 leading-relaxed"
            >
              {notice}
            </p>
          ) : (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12.5px] text-zinc-500 dark:text-zinc-400">
              <span>{activeVoiceLabel}</span>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
              <span>{isPttMode ? 'Push-to-Talk' : 'Hands-free'}</span>
              <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
              <span className="font-mono text-[11.5px] text-zinc-400 dark:text-zinc-500">
                {isPttMode ? 'Hold Space' : 'Space'}
              </span>
              {!voiceConfig.voiceChatSaveToHistory && (
                <>
                  <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-700">·</span>
                  <span>Temporary</span>
                </>
              )}
            </div>
          )}

          {/* Quiet starter voice prompts on empty idle stage */}
          {messages.length === 0 && phase === 'idle' && (
            <div
              data-testid="voice-chat-starters"
              className="mt-8 flex flex-wrap items-center justify-center gap-2 max-w-xl"
            >
              {starterVoicePrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    unlockLocalVoiceAudioContext();
                    void submitVoiceUtterance(prompt);
                  }}
                  className="px-3.5 py-2 rounded-full text-[12.5px] text-zinc-600 dark:text-zinc-300 border border-zinc-200/85 dark:border-white/[0.08] bg-white/70 dark:bg-white/[0.025] hover:bg-zinc-100 dark:hover:bg-white/[0.07] hover:border-zinc-300 dark:hover:border-white/[0.15] hover:text-zinc-950 dark:hover:text-white transition-all duration-150 whitespace-nowrap cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div
          data-testid="voice-chat-transcript"
          className="relative z-10 flex-1 min-h-0 overflow-y-auto"
        >
          <div className="max-w-[720px] mx-auto w-full px-5 sm:px-8 pt-5 pb-10 space-y-7">
            {messages.map((msg) => (
              <VoiceTranscriptMessage
                key={msg.id}
                msg={msg}
                activeModel={activeModel}
                isStreaming={isStreaming}
                isBusy={isStreaming || phase === 'thinking' || phase === 'transcribing'}
                isReplayingThis={replayingMsgId === msg.id && phase === 'speaking'}
                onReplay={handleReplayMessage}
                onEditUserMessage={onEditVoiceMessage ? handleEditTranscriptMessage : undefined}
              />
            ))}

            {/* Refined live acoustic status dock inside transcript stream */}
            <div className="pt-6 pb-2 flex flex-col items-center text-center gap-2 border-t border-zinc-200/60 dark:border-white/[0.05]">
              <button
                type="button"
                onClick={isPttMode ? undefined : handleMicToggle}
                onPointerDown={isPttMode ? handlePttPress : undefined}
                onPointerUp={isPttMode ? handlePttRelease : undefined}
                onPointerCancel={isPttMode ? handlePttRelease : undefined}
                onPointerLeave={isPttMode ? handlePttRelease : undefined}
                aria-label={
                  isPttMode
                    ? phase === 'listening'
                      ? 'Release to send speech'
                      : 'Press and hold to speak'
                    : phase === 'listening'
                    ? 'Finish speaking'
                    : phase === 'speaking'
                    ? 'Interrupt and start speaking'
                    : 'Start speaking'
                }
                className="group flex flex-col items-center gap-2 rounded-2xl px-4 py-2 hover:bg-zinc-200/40 dark:hover:bg-white/[0.03] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60 cursor-pointer"
              >
                <div
                  aria-hidden="true"
                  data-testid="voice-chat-waveform"
                  data-phase={phase}
                  data-vad-active={vadSpeechActive ? 'true' : 'false'}
                  className="h-9 flex items-center justify-center gap-[3px] transition-transform duration-200 group-hover:scale-[1.03]"
                >
                  {Array.from({ length: COMPACT_BAR_COUNT }).map((_, i) => (
                    <span
                      key={i}
                      ref={(el) => {
                        compactBarRefs.current[i] = el;
                      }}
                      className={`w-[2.5px] rounded-full transition-[height,background-color] duration-75 ${barTone}`}
                      style={{ height: '6px' }}
                    />
                  ))}
                </div>
                <p
                  data-testid="voice-chat-phase-label"
                  role="status"
                  aria-live="polite"
                  className="text-[12.5px] font-medium text-zinc-600 dark:text-zinc-300 group-hover:text-zinc-950 dark:group-hover:text-white transition-colors"
                >
                  {stagePromptText}
                </p>
              </button>

              {phase === 'listening' && !isPttMode && voiceConfig.voiceChatVadAutoSend && vadBarVisible && (
                <div
                  data-testid="voice-chat-vad-progress"
                  aria-hidden="true"
                  className="w-32 h-1 rounded-full bg-zinc-200 dark:bg-white/[0.1] overflow-hidden"
                >
                  <div
                    ref={vadBarFillRef}
                    className="h-full rounded-full bg-sky-500 dark:bg-sky-400 transition-[width] duration-75"
                    style={{ width: '0%' }}
                  />
                </div>
              )}

              {phase === 'speaking' && speakingAudioStarted && voiceConfig.voiceChatBargeIn && !outputMuted && (
                <span
                  data-testid="voice-chat-bargein-indicator"
                  className="text-[11.5px] text-zinc-400 dark:text-zinc-500"
                >
                  {compactBargeInHintText}
                </span>
              )}

              {interimTranscript && (
                <p
                  data-testid="voice-chat-interim"
                  aria-live="polite"
                  className="text-xs text-zinc-600 dark:text-zinc-300 italic max-w-lg"
                >
                  “{interimTranscript}”
                </p>
              )}
              {errorMsg && (
                <p
                  data-testid="voice-chat-error"
                  role="alert"
                  className="text-[12px] text-amber-700/90 dark:text-amber-300/80 max-w-lg leading-relaxed"
                >
                  {errorMsg}
                </p>
              )}
              {!errorMsg && notice && (
                <p
                  data-testid="voice-chat-notice"
                  role="status"
                  aria-live="polite"
                  className="text-[12px] text-zinc-500 dark:text-zinc-400 max-w-lg leading-relaxed"
                >
                  {notice}
                </p>
              )}
            </div>

            <div ref={transcriptEndRef} />
          </div>
        </div>
      )}

      {/* Bottom Voice Composer Dock — Sculpted Foundry Glass Surface */}
      <div className="relative z-10 shrink-0 w-full px-4 sm:px-6 pb-5 pt-2">
        <div className="max-w-[720px] mx-auto relative space-y-2.5">
          {pendingInteractionOverlay}

          <div className="relative">
            {/* Subtle ambient aura behind the composer only while voice is actively listening/speaking */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute -inset-x-3 -inset-y-2 rounded-[28px] blur-2xl transition-opacity duration-500 ${
                phase === 'listening'
                  ? 'opacity-80 bg-gradient-to-r from-sky-500/15 via-indigo-400/15 to-cyan-500/15 dark:from-sky-400/20 dark:via-indigo-400/16 dark:to-emerald-400/16'
                  : phase === 'speaking'
                  ? 'opacity-70 bg-gradient-to-r from-zinc-400/15 via-sky-400/15 to-zinc-400/15 dark:from-white/10 dark:via-sky-400/16 dark:to-white/10'
                  : 'opacity-0'
              }`}
            />

            <form
              onSubmit={handleSendTextDraft}
              className="relative rounded-[24px] border border-zinc-200/90 dark:border-white/[0.09] bg-white/95 dark:bg-[#17171B]/95 backdrop-blur-md shadow-[0_12px_36px_-14px_rgba(0,0,0,0.08)] dark:shadow-[0_20px_50px_-18px_rgba(0,0,0,0.7)] focus-within:border-zinc-400/80 dark:focus-within:border-white/[0.2] transition-colors"
            >
              {/* Voice Style / Quick Controls Popover */}
              {styleMenuOpen && (
                <div
                  ref={styleMenuRef}
                  data-testid="voice-chat-style-menu"
                  className="absolute bottom-full left-3 mb-2.5 w-80 max-w-[92vw] rounded-2xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-[#18181C] shadow-2xl shadow-black/15 dark:shadow-black/70 p-4 z-30 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
                      Voice &amp; Live Controls
                    </span>
                    <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[140px]">
                      {voiceConfig.ttsProvider === 'local'
                        ? voiceConfig.ttsModel || activePreset.defaultModel
                        : 'Browser TTS'}
                    </span>
                  </div>

                  {/* Input Mode Switcher: Hands-free VAD vs Push-to-Talk */}
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] text-zinc-500 dark:text-zinc-400">Input capture mode</div>
                    <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-zinc-100 dark:bg-white/[0.05]">
                      <button
                        type="button"
                        data-testid="voice-chat-mode-vad-btn"
                        aria-pressed={!isPttMode}
                        onClick={() => onUpdateVoiceSettings({ voiceChatInputMode: 'vad' })}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                          !isPttMode
                            ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        Hands-free VAD
                      </button>
                      <button
                        type="button"
                        data-testid="voice-chat-mode-ptt-btn"
                        aria-pressed={isPttMode}
                        onClick={() => onUpdateVoiceSettings({ voiceChatInputMode: 'ptt' })}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                          isPttMode
                            ? 'bg-white dark:bg-[#222229] text-zinc-950 dark:text-white shadow-2xs dark:shadow-none'
                            : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                        }`}
                      >
                        Push-to-Talk
                      </button>
                    </div>
                  </div>

                  {/* Quick STT Language Select */}
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="voice-popover-stt-lang"
                      className="text-xs text-zinc-700 dark:text-zinc-200 shrink-0"
                    >
                      STT language
                    </label>
                    <select
                      id="voice-popover-stt-lang"
                      data-testid="voice-chat-language-select"
                      value={voiceConfig.sttLanguage}
                      onChange={(e) =>
                        onUpdateVoiceSettings({
                          sttLanguage: normalizeSttLanguage(e.target.value),
                        })
                      }
                      className="max-w-[165px] rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 dark:bg-[#141418] px-2 py-1 text-[11.5px] text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-sky-500/60"
                    >
                      {STT_LANGUAGE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                      {!STT_LANGUAGE_OPTIONS.some((o) => o.value === voiceConfig.sttLanguage) && (
                        <option value={voiceConfig.sttLanguage}>
                          Custom ({voiceConfig.sttLanguage})
                        </option>
                      )}
                    </select>
                  </div>

                  {voiceConfig.ttsProvider === 'local' && activePreset.suggestedVoices.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Speaker voice</div>
                      <div className="flex flex-wrap gap-1">
                        {activePreset.suggestedVoices.map((v) => {
                          const selected =
                            (voiceConfig.ttsVoice || activePreset.defaultVoice) === v.value;
                          return (
                            <button
                              key={v.value}
                              type="button"
                              title={v.description || v.label}
                              onClick={() => onUpdateVoiceSettings({ ttsVoice: v.value })}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                                  : 'bg-zinc-100 dark:bg-white/[0.06] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/80 dark:hover:bg-white/[0.1]'
                              }`}
                            >
                              {selected && <Check className="w-2.5 h-2.5" />}
                              <span>{v.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2 pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
                    {!isPttMode && (
                      <>
                        <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                          <span>Real-time barge-in</span>
                          <input
                            type="checkbox"
                            data-testid="voice-chat-bargein-toggle"
                            checked={voiceConfig.voiceChatBargeIn}
                            onChange={(e) =>
                              onUpdateVoiceSettings({ voiceChatBargeIn: e.target.checked })
                            }
                            className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                          />
                        </label>

                        <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                          <span>VAD auto-send on pause</span>
                          <input
                            type="checkbox"
                            data-testid="voice-chat-vad-toggle"
                            checked={voiceConfig.voiceChatVadAutoSend}
                            onChange={(e) =>
                              onUpdateVoiceSettings({ voiceChatVadAutoSend: e.target.checked })
                            }
                            className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                          />
                        </label>

                        {voiceConfig.voiceChatVadAutoSend && (
                          <div className="pl-2 border-l-2 border-zinc-200/80 dark:border-white/[0.08] space-y-1.5 py-0.5">
                            <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                              <label htmlFor="voice-popover-vad-silence">Pause delay</label>
                              <span className="font-mono tabular-nums">
                                {(voiceConfig.voiceChatVadSilenceMs / 1000).toFixed(2)}s
                              </span>
                            </div>
                            <input
                              id="voice-popover-vad-silence"
                              data-testid="voice-chat-vad-silence-slider"
                              type="range"
                              min={600}
                              max={3000}
                              step={50}
                              value={voiceConfig.voiceChatVadSilenceMs}
                              onChange={(e) =>
                                onUpdateVoiceSettings({ voiceChatVadSilenceMs: Number(e.target.value) })
                              }
                              className="w-full h-1.5 accent-zinc-900 dark:accent-zinc-100"
                            />
                          </div>
                        )}

                        <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                          <span>Hands-free auto-listen</span>
                          <input
                            type="checkbox"
                            data-testid="voice-chat-autolisten-toggle"
                            checked={voiceConfig.voiceChatAutoListen}
                            onChange={(e) =>
                              onUpdateVoiceSettings({ voiceChatAutoListen: e.target.checked })
                            }
                            className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                          />
                        </label>
                      </>
                    )}

                    <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                      <span>Save to chat history</span>
                      <input
                        type="checkbox"
                        data-testid="voice-chat-save-toggle"
                        checked={voiceConfig.voiceChatSaveToHistory}
                        onChange={(e) =>
                          onUpdateVoiceSettings({ voiceChatSaveToHistory: e.target.checked })
                        }
                        className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
                      <span>Concise spoken replies</span>
                      <input
                        type="checkbox"
                        data-testid="voice-chat-concise-toggle"
                        checked={voiceConfig.voiceChatConciseReplies}
                        onChange={(e) =>
                          onUpdateVoiceSettings({ voiceChatConciseReplies: e.target.checked })
                        }
                        className="w-3.5 h-3.5 accent-zinc-900 dark:accent-zinc-100 rounded"
                      />
                    </label>
                  </div>

                  <div className="pt-2 border-t border-zinc-200/70 dark:border-white/[0.07]">
                    <button
                      type="button"
                      data-testid="voice-chat-open-settings-btn"
                      onClick={() => {
                        setStyleMenuOpen(false);
                        stopAllVoiceActivity();
                        onOpenVoiceSettings();
                      }}
                      className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <span>Configure audio devices &amp; voice models…</span>
                      <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400" />
                    </button>
                  </div>
                </div>
              )}

              {/* Top Row: Text input just like normal chat */}
              <div className="px-4 pt-3.5 pb-2 flex items-center gap-2">
                <input
                  ref={inputRef}
                  type="text"
                  data-testid="voice-chat-text-input"
                  aria-label="Ask or speak to Foundry"
                  value={textDraft}
                  onChange={(e) => setTextDraft(e.target.value)}
                  disabled={phase === 'thinking' || phase === 'transcribing'}
                  placeholder={
                    isPttMode
                      ? 'Ask Foundry or hold Space to speak…'
                      : 'Ask Foundry or start speaking…'
                  }
                  className="flex-1 bg-transparent text-[14.5px] text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              {/* Bottom Row: Tailored Voice Controls + Primary Start/Stop */}
              <div className="px-3 pb-3 pt-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {/* Mic + Live Mini Level Meter (Hold-to-speak in PTT mode, tap toggle in VAD mode) */}
                  <button
                    type="button"
                    data-testid="voice-chat-mic-btn"
                    onClick={isPttMode ? undefined : handleMicToggle}
                    onPointerDown={isPttMode ? handlePttPress : undefined}
                    onPointerUp={isPttMode ? handlePttRelease : undefined}
                    onPointerCancel={isPttMode ? handlePttRelease : undefined}
                    onPointerLeave={isPttMode ? handlePttRelease : undefined}
                    aria-pressed={phase === 'listening' || pttHolding}
                    aria-label={
                      isPttMode
                        ? phase === 'listening'
                          ? 'Release to send speech'
                          : 'Hold to speak (Push-to-Talk)'
                        : phase === 'listening'
                        ? 'Finish speaking and send'
                        : phase === 'speaking'
                        ? 'Interrupt speech and listen'
                        : 'Start microphone'
                    }
                    title={
                      isPttMode
                        ? 'Push-to-Talk — press & hold or hold Space to speak'
                        : phase === 'listening'
                        ? 'Listening — click to finish speaking (Space)'
                        : phase === 'speaking'
                        ? 'Speaking — click or speak to interrupt (Space)'
                        : 'Click to speak (Space)'
                    }
                    className={`inline-flex items-center gap-2 h-8 px-3 rounded-full border text-xs font-medium transition-colors shrink-0 cursor-pointer select-none ${
                      phase === 'listening' || pttHolding
                        ? 'border-zinc-900 dark:border-white/30 bg-zinc-900/5 dark:bg-white/[0.1] text-zinc-900 dark:text-white'
                        : 'border-zinc-200/90 dark:border-white/[0.1] bg-zinc-50/70 dark:bg-white/[0.03] text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-flex items-center gap-[2.5px] h-3.5"
                    >
                      {Array.from({ length: MINI_BAR_COUNT }).map((_, i) => (
                        <span
                          key={i}
                          ref={(el) => {
                            miniBarRefs.current[i] = el;
                          }}
                          className={`w-[2.5px] rounded-full transition-[height,background-color] duration-75 ${
                            phase === 'listening' && (vadSpeechActive || pttHolding)
                              ? 'bg-sky-600 dark:bg-sky-400'
                              : phase === 'listening'
                              ? 'bg-zinc-900 dark:bg-white'
                              : 'bg-zinc-400/70 dark:bg-zinc-500/80'
                          }`}
                          style={{ height: '3px' }}
                        />
                      ))}
                    </span>
                    {phase === 'listening' ? (
                      <Mic className="w-3.5 h-3.5" />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 opacity-80" />
                    )}
                    {isPttMode && (
                      <span className="hidden sm:inline text-[11px]">
                        {pttHolding ? 'Release' : 'Hold'}
                      </span>
                    )}
                  </button>

                  {/* Speaker Output Mute / Unmute */}
                  <button
                    type="button"
                    data-testid="voice-chat-speaker-btn"
                    onClick={() => {
                      const next = !outputMuted;
                      setOutputMuted(next);
                      outputMutedRef.current = next;
                      if (next) {
                        stopBargeInMonitor();
                        if (activeStreamSpeechRef.current) {
                          activeStreamSpeechRef.current.cancel();
                          activeStreamSpeechRef.current = null;
                        }
                        stopLocalVoicePlayback();
                        setReplayingMsgId(null);
                        setSpeakingAudioStarted(false);
                        speakingAudioStartedRef.current = false;
                        setActiveTtsEngine(null);
                        activeTtsEngineRef.current = null;
                        if (phaseRef.current === 'speaking') {
                          resetWaveform();
                          phaseRef.current = 'idle';
                          setPhase('idle');
                        }
                      }
                    }}
                    aria-pressed={!outputMuted}
                    aria-label={outputMuted ? 'Unmute voice output' : 'Mute voice output'}
                    title={
                      outputMuted
                        ? 'Audio output muted — click to unmute'
                        : 'Audio output on — click to mute'
                    }
                    className={`inline-flex items-center justify-center w-8 h-8 rounded-full border transition-colors shrink-0 cursor-pointer ${
                      outputMuted
                        ? 'border-zinc-200/90 dark:border-white/[0.08] text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200'
                        : 'border-zinc-200/90 dark:border-white/[0.1] bg-zinc-50/70 dark:bg-white/[0.03] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    {outputMuted ? (
                      <VolumeX className="w-3.5 h-3.5" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>

                  {/* Voice & Live Controls Selector Pill */}
                  <button
                    type="button"
                    data-testid="voice-chat-style-btn"
                    aria-expanded={styleMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setStyleMenuOpen((v) => !v)}
                    className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs transition-colors min-w-0 cursor-pointer ${
                      styleMenuOpen
                        ? 'border-zinc-400 dark:border-white/[0.22] bg-zinc-100 dark:bg-white/[0.09] text-zinc-950 dark:text-white'
                        : 'border-zinc-200/90 dark:border-white/[0.1] bg-zinc-50/70 dark:bg-white/[0.03] text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 shrink-0" />
                    <span className="font-medium truncate max-w-[100px]">{voiceShortName}</span>
                    <span className="text-zinc-400 dark:text-zinc-500 hidden sm:inline">·</span>
                    <span className="text-zinc-500 dark:text-zinc-400 hidden sm:inline truncate">
                      {styleTag}
                    </span>
                    <ChevronDown
                      className={`w-3 h-3 text-zinc-400 shrink-0 transition-transform ${
                        styleMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </div>

                {/* Right Side: Inline Text Send (when typing) + Primary Start / Stop Pill */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {textDraft.trim().length > 0 && (
                    <button
                      type="submit"
                      data-testid="voice-chat-text-send"
                      disabled={phase === 'thinking' || phase === 'transcribing'}
                      aria-label="Send message to voice chat"
                      title="Send message (Enter)"
                      className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-zinc-200 dark:border-white/[0.14] bg-zinc-100 hover:bg-zinc-200 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-zinc-900 dark:text-white disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="voice-chat-primary-btn"
                    onClick={isPttMode && !isActiveVoice ? undefined : handlePrimarySessionButton}
                    onPointerDown={isPttMode && !isActiveVoice ? handlePttPress : undefined}
                    onPointerUp={isPttMode && pttHolding ? handlePttRelease : undefined}
                    onPointerCancel={isPttMode && pttHolding ? handlePttRelease : undefined}
                    className="inline-flex items-center justify-center h-8 px-4 rounded-full bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white text-white dark:text-zinc-950 text-xs font-semibold transition-all duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer select-none"
                  >
                    {isActiveVoice
                      ? pttHolding
                        ? 'Release'
                        : 'Stop'
                      : isPttMode
                      ? 'Hold to talk'
                      : 'Start'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    </section>
  );
};
