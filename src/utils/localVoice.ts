import type {
  LocalSttPreset,
  LocalTtsPreset,
  VoiceSettings,
} from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';
import {
  isSpeechSynthesisSupported,
  speakText,
  splitSpeechIntoChunks,
  stopSpeaking,
  stripMarkdownForSpeech,
} from './speechSynthesis';
import {
  clampVadSensitivity,
  clampVadSilenceMs,
  computeFrequencyBins,
  computeRmsFromPcm,
  createSentenceStreamBuffer,
  flushSentenceStreamBuffer,
  normalizeSttLanguage,
  pushSentenceStreamText,
} from './voiceActivity';

export interface LocalTtsPresetDefinition {
  id: LocalTtsPreset;
  label: string;
  defaultEndpoint: string;
  defaultModel: string;
  defaultVoice: string;
  defaultFormat?: 'mp3' | 'wav';
  suggestedVoices: Array<{ value: string; label: string; description?: string }>;
  description: string;
}

export interface LocalSttPresetDefinition {
  id: LocalSttPreset;
  label: string;
  defaultEndpoint: string;
  defaultModel: string;
  description: string;
}

export const RECOMMENDED_OLLAMA_VOICE_MODELS = [
  'lfm3-audio',
  'phonon',
  'lfm2.5-audio',
] as const;

const OLLAMA_VOICE_MODEL_PATTERN =
  /(?:^|[:/_-])(lfm[\d.]*-?audio|phonon|kokoro|orpheus|piper|bark|parler|chatterbox|f5-?tts|xtts|cosyvoice|whisper|tts|speech|voice|audio)(?:$|[:/_-])/i;

export function isLikelyOllamaVoiceModel(modelName: string): boolean {
  const clean = (modelName || '').trim();
  if (!clean) return false;
  return OLLAMA_VOICE_MODEL_PATTERN.test(clean);
}

export function deriveOllamaVoiceEndpoint(ollamaEndpoint?: string): string {
  const base = (ollamaEndpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  if (!base) return 'http://127.0.0.1:11434/v1';
  if (/\/v1$/i.test(base)) return base;
  return `${base}/v1`;
}

export const LOCAL_TTS_PRESETS: Record<LocalTtsPreset, LocalTtsPresetDefinition> = {
  ollama: {
    id: 'ollama',
    label: 'Ollama Native (lfm3-audio, Phonon)',
    defaultEndpoint: 'http://127.0.0.1:11434/v1',
    defaultModel: 'lfm3-audio',
    defaultVoice: 'default',
    defaultFormat: 'wav',
    suggestedVoices: [
      { value: 'default', label: 'default', description: 'Model default speaker profile (lfm3-audio / Phonon)' },
      { value: 'Zoey', label: 'Zoey', description: 'Phonon expressive female voice' },
      { value: 'Easton', label: 'Easton', description: 'Phonon calm male voice' },
      { value: 'Freya', label: 'Freya', description: 'Phonon bright female voice' },
      { value: 'Hadley', label: 'Hadley', description: 'Phonon warm conversational voice' },
      { value: 'female', label: 'female', description: 'Generic female speaker preset (lfm3-audio)' },
      { value: 'male', label: 'male', description: 'Generic male speaker preset (lfm3-audio)' },
    ],
    description: 'Run Ollama native audio/TTS models (lfm3-audio, phonon, lfm2.5-audio) via /v1/audio/speech.',
  },
  kokoro: {
    id: 'kokoro',
    label: 'Kokoro-FastAPI',
    defaultEndpoint: 'http://127.0.0.1:8880/v1',
    defaultModel: 'kokoro',
    defaultVoice: 'af_heart',
    defaultFormat: 'mp3',
    suggestedVoices: [
      { value: 'af_heart', label: 'af_heart', description: 'Warm, expressive American English female' },
      { value: 'af_bella', label: 'af_bella', description: 'Clear, natural American English female' },
      { value: 'af_nova', label: 'af_nova', description: 'Bright, crisp American English female' },
      { value: 'af_sky', label: 'af_sky', description: 'Soft, conversational female' },
      { value: 'am_michael', label: 'am_michael', description: 'Steady, articulate American English male' },
      { value: 'am_adam', label: 'am_adam', description: 'Deep, calm American English male' },
      { value: 'bf_emma', label: 'bf_emma', description: 'Natural British English female' },
      { value: 'bm_george', label: 'bm_george', description: 'Warm British English male' },
    ],
    description: 'Fast local 82M neural TTS via Kokoro-FastAPI (/v1/audio/speech).',
  },
  speaches: {
    id: 'speaches',
    label: 'Speaches (Kokoro / Piper)',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
    defaultVoice: 'af_heart',
    suggestedVoices: [
      { value: 'af_heart', label: 'af_heart', description: 'Kokoro ONNX warm female' },
      { value: 'af_bella', label: 'af_bella', description: 'Kokoro ONNX clear female' },
      { value: 'am_michael', label: 'am_michael', description: 'Kokoro ONNX male' },
      { value: 'alloy', label: 'alloy', description: 'OpenAI-compatible alias' },
    ],
    description: 'Unified local OpenAI-compatible TTS + Faster-Whisper STT server.',
  },
  orpheus: {
    id: 'orpheus',
    label: 'Orpheus-FastAPI',
    defaultEndpoint: 'http://127.0.0.1:5005/v1',
    defaultModel: 'orpheus',
    defaultVoice: 'tara',
    suggestedVoices: [
      { value: 'tara', label: 'tara', description: 'Conversational, expressive female' },
      { value: 'leah', label: 'leah', description: 'Warm, steady female' },
      { value: 'jess', label: 'jess', description: 'Energetic female' },
      { value: 'leo', label: 'leo', description: 'Clear, natural male' },
      { value: 'dan', label: 'dan', description: 'Relaxed male' },
      { value: 'mia', label: 'mia', description: 'Gentle female' },
      { value: 'zac', label: 'zac', description: 'Confident male' },
      { value: 'zoe', label: 'zoe', description: 'Bright female' },
    ],
    description: 'Expressive 3B Llama-based local voice model via Orpheus-FastAPI.',
  },
  piper: {
    id: 'piper',
    label: 'OpenedAI-Speech / Piper',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'tts-1',
    defaultVoice: 'alloy',
    suggestedVoices: [
      { value: 'alloy', label: 'alloy', description: 'Default mapped Piper/XTTS voice' },
      { value: 'echo', label: 'echo', description: 'Male voice slot' },
      { value: 'fable', label: 'fable', description: 'Storyteller voice slot' },
      { value: 'onyx', label: 'onyx', description: 'Deep male voice slot' },
      { value: 'nova', label: 'nova', description: 'Bright female voice slot' },
      { value: 'shimmer', label: 'shimmer', description: 'Soft female voice slot' },
    ],
    description: 'Ultra-lightweight CPU-friendly Piper or XTTS via OpenedAI-Speech.',
  },
  mlx_audio: {
    id: 'mlx_audio',
    label: 'MLX-Audio (Apple Silicon)',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'mlx-community/Kokoro-82M-bf16',
    defaultVoice: 'af_heart',
    suggestedVoices: [
      { value: 'af_heart', label: 'af_heart', description: 'Kokoro MLX female' },
      { value: 'af_bella', label: 'af_bella', description: 'Kokoro MLX female' },
      { value: 'am_michael', label: 'am_michael', description: 'Kokoro MLX male' },
    ],
    description: 'Native Apple Silicon MLX-Audio OpenAI-compatible server.',
  },
  custom: {
    id: 'custom',
    label: 'Custom Local TTS Server',
    defaultEndpoint: 'http://127.0.0.1:8880/v1',
    defaultModel: 'tts-1',
    defaultVoice: 'alloy',
    suggestedVoices: [
      { value: 'alloy', label: 'alloy' },
      { value: 'af_heart', label: 'af_heart' },
      { value: 'tara', label: 'tara' },
    ],
    description: 'Any local OpenAI-compatible POST /v1/audio/speech endpoint (Chatterbox, F5-TTS, etc.).',
  },
};

export const LOCAL_STT_PRESETS: Record<LocalSttPreset, LocalSttPresetDefinition> = {
  ollama: {
    id: 'ollama',
    label: 'Ollama Audio (lfm3-audio)',
    defaultEndpoint: 'http://127.0.0.1:11434/v1',
    defaultModel: 'lfm3-audio',
    description: 'Local Ollama multimodal audio model via OpenAI-compatible /v1/audio/transcriptions.',
  },
  speaches: {
    id: 'speaches',
    label: 'Speaches / Faster-Whisper',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'Systran/faster-whisper-small',
    description: 'Local faster-whisper / Speaches OpenAI-compatible transcription server.',
  },
  whispercpp: {
    id: 'whispercpp',
    label: 'whisper.cpp Server',
    defaultEndpoint: 'http://127.0.0.1:8178/v1',
    defaultModel: 'whisper-1',
    description: 'Local whisper-server with OpenAI /v1/audio/transcriptions compatibility.',
  },
  mlx_audio: {
    id: 'mlx_audio',
    label: 'MLX-Audio Whisper',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'mlx-community/whisper-large-v3-turbo',
    description: 'Apple Silicon MLX Whisper transcription endpoint.',
  },
  custom: {
    id: 'custom',
    label: 'Custom Local Whisper API',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    defaultModel: 'whisper-1',
    description: 'Any local OpenAI-compatible POST /v1/audio/transcriptions server.',
  },
};

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  ttsProvider: 'local',
  ttsPreset: 'ollama',
  ttsEndpoint: LOCAL_TTS_PRESETS.ollama.defaultEndpoint,
  ttsModel: LOCAL_TTS_PRESETS.ollama.defaultModel,
  ttsVoice: LOCAL_TTS_PRESETS.ollama.defaultVoice,
  ttsSpeed: 1.0,
  browserVoiceName: '',
  fallbackToBrowserTts: true,
  sttProvider: 'browser',
  sttPreset: 'ollama',
  sttEndpoint: LOCAL_STT_PRESETS.ollama.defaultEndpoint,
  sttModel: LOCAL_STT_PRESETS.ollama.defaultModel,
  voiceChatAutoListen: true,
  voiceChatConciseReplies: true,
  voiceChatBargeIn: true,
  voiceChatVadAutoSend: true,
  voiceChatVadSilenceMs: 1250,
  voiceChatVadSensitivity: 0.55,
  voiceChatInputMode: 'vad',
  sttLanguage: 'auto',
  inputDeviceId: '',
  outputDeviceId: '',
  voiceChatSaveToHistory: true,
};

export function resolveVoiceSettings(voice?: Partial<VoiceSettings>): VoiceSettings {
  return {
    ...DEFAULT_VOICE_SETTINGS,
    ...(voice || {}),
    ttsSpeed: clampTtsSpeed(voice?.ttsSpeed ?? DEFAULT_VOICE_SETTINGS.ttsSpeed),
    voiceChatVadSilenceMs: clampVadSilenceMs(
      voice?.voiceChatVadSilenceMs ?? DEFAULT_VOICE_SETTINGS.voiceChatVadSilenceMs
    ),
    voiceChatVadSensitivity: clampVadSensitivity(
      voice?.voiceChatVadSensitivity ?? DEFAULT_VOICE_SETTINGS.voiceChatVadSensitivity
    ),
    voiceChatInputMode: voice?.voiceChatInputMode === 'ptt' ? 'ptt' : 'vad',
    sttLanguage: normalizeSttLanguage(voice?.sttLanguage),
    inputDeviceId: typeof voice?.inputDeviceId === 'string' ? voice.inputDeviceId.trim() : '',
    outputDeviceId: typeof voice?.outputDeviceId === 'string' ? voice.outputDeviceId.trim() : '',
  };
}

export function isAudioOutputSelectionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const htmlAudioProto =
      typeof HTMLAudioElement !== 'undefined'
        ? (HTMLAudioElement.prototype as HTMLAudioElement & { setSinkId?: unknown })
        : null;
    if (htmlAudioProto && typeof htmlAudioProto.setSinkId === 'function') return true;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (
      AudioCtx &&
      typeof (AudioCtx.prototype as AudioContext & { setSinkId?: unknown }).setSinkId === 'function'
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function clampTtsSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1.0;
  return Math.round(Math.max(0.5, Math.min(2.0, speed)) * 100) / 100;
}

/**
 * Normalizes a local voice server base URL (ensuring no trailing slash).
 */
export function normalizeVoiceEndpointBase(rawUrl: string | undefined, fallback: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback.replace(/\/+$/, '');
  return trimmed;
}

/**
 * Splits cleaned spoken text into natural sentence-aligned chunks (Unicode & CJK aware)
 * so the first sentence starts playing quickly over local neural TTS while subsequent chunks prefetch.
 */
export function splitTextIntoSpeechChunks(rawText: string, maxChunkChars = 280): string[] {
  return splitSpeechIntoChunks(rawText, maxChunkChars);
}

export function buildLocalTtsRequestPayload(
  input: string,
  voiceSettings: VoiceSettings
): {
  model: string;
  input: string;
  voice: string;
  response_format: 'mp3' | 'wav';
  speed: number;
} {
  const preset = LOCAL_TTS_PRESETS[voiceSettings.ttsPreset];
  const responseFormat: 'mp3' | 'wav' =
    preset?.defaultFormat || (voiceSettings.ttsPreset === 'ollama' ? 'wav' : 'mp3');
  return {
    model: (voiceSettings.ttsModel || preset?.defaultModel || 'lfm3-audio').trim() || 'lfm3-audio',
    input: input.trim(),
    voice: (voiceSettings.ttsVoice || preset?.defaultVoice || 'default').trim() || 'default',
    response_format: responseFormat,
    speed: clampTtsSpeed(voiceSettings.ttsSpeed),
  };
}

export function getActiveVoiceDisplayLabel(voice?: Partial<VoiceSettings>): string {
  const resolved = resolveVoiceSettings(voice);
  if (resolved.ttsProvider === 'browser') {
    return resolved.browserVoiceName ? `Browser · ${resolved.browserVoiceName}` : 'Browser Speech';
  }
  const presetLabel = LOCAL_TTS_PRESETS[resolved.ttsPreset]?.label || 'Local TTS';
  const voiceTag = resolved.ttsVoice || resolved.ttsModel;
  return voiceTag ? `${presetLabel} · ${voiceTag}` : presetLabel;
}

export interface LocalVoiceHealthResult {
  ok: boolean;
  endpoint: string;
  models: string[];
  voices: string[];
  hasVoiceModels?: boolean;
  warning?: string;
  error?: string;
}

export async function checkLocalVoiceServer(
  endpoint: string,
  signal?: AbortSignal
): Promise<LocalVoiceHealthResult> {
  const clean = normalizeVoiceEndpointBase(endpoint, DEFAULT_VOICE_SETTINGS.ttsEndpoint);
  try {
    const res = await fetch('/api/voice/health', {
      method: 'GET',
      headers: {
        'x-voice-url': clean,
        ...foundryAuthHeaders(),
      },
      signal,
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      models?: string[];
      voices?: string[];
      hasVoiceModels?: boolean;
      warning?: string;
      error?: string;
    } | null;
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        endpoint: clean,
        models: [],
        voices: [],
        error: data?.error || `Voice server unavailable (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      endpoint: clean,
      models: Array.isArray(data.models) ? data.models : [],
      voices: Array.isArray(data.voices) ? data.voices : [],
      hasVoiceModels: typeof data.hasVoiceModels === 'boolean' ? data.hasVoiceModels : undefined,
      warning: typeof data.warning === 'string' && data.warning.trim() ? data.warning.trim() : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      endpoint: clean,
      models: [],
      voices: [],
      error: err instanceof Error ? err.message : 'Unable to reach local voice server.',
    };
  }
}

export async function transcribeWithLocalStt(params: {
  audioBlob: Blob;
  voiceSettings: VoiceSettings;
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const { audioBlob, voiceSettings, signal } = params;
  const endpoint = normalizeVoiceEndpointBase(
    voiceSettings.sttEndpoint,
    DEFAULT_VOICE_SETTINGS.sttEndpoint
  );
  const rawMime = (audioBlob.type || 'audio/webm').trim();
  const baseMime = rawMime.split(';')[0].trim().toLowerCase() || 'audio/webm';
  const contentType = baseMime.startsWith('audio/') ? baseMime : 'application/octet-stream';
  const model = (voiceSettings.sttModel || 'whisper-1').trim() || 'whisper-1';
  const sttLanguage = normalizeSttLanguage(voiceSettings.sttLanguage);

  try {
    const reqHeaders: Record<string, string> = {
      'Content-Type': contentType,
      'x-voice-stt-url': endpoint,
      'x-voice-stt-mime': rawMime || 'audio/webm',
      'x-voice-stt-model': model,
      ...foundryAuthHeaders(),
    };
    if (sttLanguage !== 'auto') {
      reqHeaders['x-voice-stt-language'] = sttLanguage;
    }
    const res = await fetch('/api/voice/stt', {
      method: 'POST',
      headers: reqHeaders,
      body: audioBlob,
      signal,
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      text?: string;
      error?: string;
    } | null;
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        error: data?.error || `Local transcription failed (HTTP ${res.status}).`,
      };
    }
    return { ok: true, text: (data.text || '').trim() };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'Transcription cancelled.' };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach local STT server.',
    };
  }
}

export interface LocalVoicePlaybackOptions {
  voiceSettings?: Partial<VoiceSettings>;
  demoMode?: boolean;
  onStart?: (engine: 'local' | 'browser', fallbackNotice?: string) => void;
  onEnd?: () => void;
  onError?: (error: string) => void;
  onAmplitude?: (level: number) => void;
  onFrequencyBins?: (bins: number[]) => void;
  waveformBarCount?: number;
}

// Shared AudioContext reused across chunks and unlocked during user gestures so browsers
// never silence routed <audio> elements or hit per-page AudioContext instance limits.
let sharedPlaybackAudioCtx: AudioContext | null = null;

function getSharedPlaybackAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedPlaybackAudioCtx && sharedPlaybackAudioCtx.state !== 'closed') {
    return sharedPlaybackAudioCtx;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    sharedPlaybackAudioCtx = new AudioCtx();
    return sharedPlaybackAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Unlocks/resumes the shared TTS playback AudioContext during a user gesture (click/keypress)
 * so subsequent async TTS playback and live waveform metering never start suspended.
 */
export function unlockLocalVoiceAudioContext(): void {
  const ctx = getSharedPlaybackAudioContext();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

// Active singleton playback session so interrupting or starting a new reply cancels cleanly.
interface ActivePlaybackState {
  id: number;
  aborted: boolean;
  abortController: AbortController;
  audioEl: HTMLAudioElement | null;
  sourceNode: MediaElementAudioSourceNode | null;
  analyserNode: AnalyserNode | null;
  rafId: number | null;
  objectUrls: string[];
  envelopeTimer: number | null;
  settleActiveAudio: (() => void) | null;
}

let playbackSeq = 0;
let activePlayback: ActivePlaybackState | null = null;

function disconnectAudioGraph(state: ActivePlaybackState): void {
  if (state.sourceNode) {
    try {
      state.sourceNode.disconnect();
    } catch {
      // ignore
    }
    state.sourceNode = null;
  }
  if (state.analyserNode) {
    try {
      state.analyserNode.disconnect();
    } catch {
      // ignore
    }
    state.analyserNode = null;
  }
}

function revokeTrackedObjectUrl(state: ActivePlaybackState, url: string): void {
  const idx = state.objectUrls.indexOf(url);
  if (idx !== -1) state.objectUrls.splice(idx, 1);
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore
  }
}

function cleanupPlaybackState(state: ActivePlaybackState | null): void {
  if (!state) return;
  state.aborted = true;
  try {
    state.abortController.abort();
  } catch {
    // ignore
  }
  if (state.rafId !== null && typeof window !== 'undefined') {
    window.cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.envelopeTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(state.envelopeTimer);
    state.envelopeTimer = null;
  }
  disconnectAudioGraph(state);
  if (state.audioEl) {
    try {
      state.audioEl.onended = null;
      state.audioEl.onerror = null;
      state.audioEl.pause();
      state.audioEl.src = '';
    } catch {
      // ignore
    }
    state.audioEl = null;
  }
  for (const url of state.objectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  state.objectUrls = [];
  // Ensure any awaited playAudioBlobWithMeter promise settles immediately when interrupted.
  const settle = state.settleActiveAudio;
  state.settleActiveAudio = null;
  if (settle) {
    try {
      settle();
    } catch {
      // ignore
    }
  }
}

export function stopLocalVoicePlayback(): void {
  if (activePlayback) {
    const prev = activePlayback;
    activePlayback = null;
    cleanupPlaybackState(prev);
  }
  stopSpeaking();
}

export function isAnyVoiceTtsAvailable(voiceSettings?: Partial<VoiceSettings>): boolean {
  const resolved = resolveVoiceSettings(voiceSettings);
  if (resolved.ttsProvider === 'local') return true;
  return isSpeechSynthesisSupported();
}

async function fetchTtsChunkAudioBlob(
  text: string,
  settings: VoiceSettings,
  signal: AbortSignal
): Promise<Blob> {
  const endpoint = normalizeVoiceEndpointBase(
    settings.ttsEndpoint,
    DEFAULT_VOICE_SETTINGS.ttsEndpoint
  );
  const res = await fetch('/api/voice/tts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-voice-url': endpoint,
      ...foundryAuthHeaders(),
    },
    body: JSON.stringify(buildLocalTtsRequestPayload(text, settings)),
    signal,
  });

  if (!res.ok) {
    const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errJson?.error || `Local TTS server returned HTTP ${res.status}.`);
  }

  const blob = await res.blob();
  if (!blob || blob.size === 0) {
    throw new Error('Local TTS server returned empty audio.');
  }
  return blob;
}

type PrefetchResult = { ok: true; blob: Blob } | { ok: false; error: unknown };

function startTtsChunkPrefetch(
  text: string,
  settings: VoiceSettings,
  signal: AbortSignal
): Promise<PrefetchResult> {
  return fetchTtsChunkAudioBlob(text, settings, signal).then(
    (blob) => ({ ok: true as const, blob }),
    (error) => ({ ok: false as const, error })
  );
}

async function playAudioBlobWithMeter(
  blob: Blob,
  state: ActivePlaybackState,
  onAmplitude?: (level: number) => void,
  onFrequencyBins?: (bins: number[]) => void,
  waveformBarCount = 24,
  outputDeviceId?: string
): Promise<void> {
  if (state.aborted) return;

  const cleanOutputId = (outputDeviceId || '').trim();

  // Attempt to resume the shared AudioContext BEFORE wiring MediaElementSource;
  // only route <audio> through Web Audio when ctx is actually running so suspended
  // autoplay states can never silence audio playback.
  let runningCtx: AudioContext | null = null;
  if ((onAmplitude || onFrequencyBins) && typeof window !== 'undefined') {
    const ctx = getSharedPlaybackAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (state.aborted) return;
      if (ctx.state === 'running') {
        if (cleanOutputId) {
          const ctxWithSink = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
          if (typeof ctxWithSink.setSinkId === 'function') {
            try {
              await ctxWithSink.setSinkId(cleanOutputId);
              runningCtx = ctx;
            } catch {
              // Fall back to direct <audio> sink routing below if AudioContext setSinkId fails.
              runningCtx = null;
            }
          } else {
            // AudioContext lacks setSinkId — prefer honoring the user's explicit speaker choice on <audio> if supported.
            const htmlAudioHasSink =
              typeof HTMLAudioElement !== 'undefined' &&
              typeof (HTMLAudioElement.prototype as HTMLAudioElement & { setSinkId?: unknown })
                .setSinkId === 'function';
            runningCtx = htmlAudioHasSink ? null : ctx;
          }
        } else {
          runningCtx = ctx;
        }
      }
    }
  }

  await new Promise<void>((resolve, reject) => {
    if (state.aborted) {
      resolve();
      return;
    }
    const url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    const audio = new Audio(url);
    audio.crossOrigin = 'anonymous';
    state.audioEl = audio;

    let settled = false;
    const teardownChunk = () => {
      if (state.settleActiveAudio === settleOnAbort) {
        state.settleActiveAudio = null;
      }
      if (state.rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      disconnectAudioGraph(state);
      if (state.audioEl === audio) {
        audio.onended = null;
        audio.onerror = null;
        state.audioEl = null;
      }
      revokeTrackedObjectUrl(state, url);
      onAmplitude?.(0);
      onFrequencyBins?.(Array.from({ length: waveformBarCount }, () => 0));
    };

    const settleOnAbort = () => {
      if (settled) return;
      settled = true;
      teardownChunk();
      resolve();
    };
    state.settleActiveAudio = settleOnAbort;

    // Optional live amplitude & spectrum metering via running shared Web Audio API context
    if (runningCtx && (onAmplitude || onFrequencyBins)) {
      try {
        const source = runningCtx.createMediaElementSource(audio);
        const analyser = runningCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        analyser.connect(runningCtx.destination);
        state.sourceNode = source;
        state.analyserNode = analyser;
        const timeData = new Uint8Array(analyser.frequencyBinCount);
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (state.aborted || state.audioEl !== audio) {
            onAmplitude?.(0);
            onFrequencyBins?.(Array.from({ length: waveformBarCount }, () => 0));
            return;
          }
          analyser.getByteTimeDomainData(timeData);
          const rms = computeRmsFromPcm(timeData, true);
          onAmplitude?.(Math.min(1, rms * 3.4));
          if (onFrequencyBins) {
            analyser.getByteFrequencyData(freqData);
            onFrequencyBins(computeFrequencyBins(freqData, waveformBarCount));
          }
          state.rafId = window.requestAnimationFrame(tick);
        };
        state.rafId = window.requestAnimationFrame(tick);
      } catch {
        disconnectAudioGraph(state);
      }
    }

    audio.onended = () => {
      if (settled) return;
      settled = true;
      teardownChunk();
      resolve();
    };
    audio.onerror = () => {
      if (settled) return;
      settled = true;
      teardownChunk();
      if (state.aborted) {
        resolve();
      } else {
        reject(new Error('Browser could not decode audio returned by local TTS server.'));
      }
    };

    const startPlay = () => {
      if (settled || state.aborted) {
        settleOnAbort();
        return;
      }
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (settled) return;
          settled = true;
          teardownChunk();
          if (state.aborted) {
            resolve();
          } else {
            reject(err instanceof Error ? err : new Error('Audio playback failed.'));
          }
        });
      }
    };

    const audioWithSink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (cleanOutputId && !runningCtx && typeof audioWithSink.setSinkId === 'function') {
      audioWithSink
        .setSinkId(cleanOutputId)
        .catch(() => {
          // Ignore sink errors (e.g. unplugged device) and continue with default output.
        })
        .finally(startPlay);
    } else {
      startPlay();
    }
  });
}

function speakWithBrowserFallback(
  rawText: string,
  resolved: VoiceSettings,
  state: ActivePlaybackState,
  options: LocalVoicePlaybackOptions,
  fallbackNotice?: string
): boolean {
  if (!isSpeechSynthesisSupported()) {
    options.onError?.(
      fallbackNotice || 'Browser speech synthesis is not supported in this environment.'
    );
    return false;
  }

  const barCount = options.waveformBarCount ?? 24;
  let startedNotified = false;
  const startEnvelope = () => {
    if ((!options.onAmplitude && !options.onFrequencyBins) || typeof window === 'undefined') return;
    if (state.envelopeTimer !== null) {
      window.clearInterval(state.envelopeTimer);
      state.envelopeTimer = null;
    }
    let phase = 0;
    state.envelopeTimer = window.setInterval(() => {
      if (state.aborted) {
        options.onAmplitude?.(0);
        options.onFrequencyBins?.(Array.from({ length: barCount }, () => 0));
        return;
      }
      phase += 0.42;
      const level = 0.28 + Math.abs(Math.sin(phase) * Math.cos(phase * 0.55)) * 0.58;
      options.onAmplitude?.(level);
      if (options.onFrequencyBins) {
        const center = (barCount - 1) / 2;
        const bins = Array.from({ length: barCount }, (_, i) => {
          const dist = Math.abs(i - center) / Math.max(1, center);
          const env = Math.max(0.18, 1 - dist * 0.72);
          const harmonic =
            0.5 +
            0.3 * Math.sin(phase * 1.15 + i * 0.52) +
            0.2 * Math.cos(phase * 0.65 - i * 0.85);
          return Math.max(0, Math.min(1, level * env * (0.55 + 0.55 * harmonic)));
        });
        options.onFrequencyBins(bins);
      }
    }, 65);
  };

  const stopEnvelope = () => {
    if (state.envelopeTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(state.envelopeTimer);
      state.envelopeTimer = null;
    }
    options.onAmplitude?.(0);
    options.onFrequencyBins?.(Array.from({ length: barCount }, () => 0));
  };

  const notifyStartedOnce = () => {
    if (startedNotified || state.aborted) return;
    startedNotified = true;
    startEnvelope();
    options.onStart?.('browser', fallbackNotice);
  };

  const ok = speakText(rawText, {
    rate: resolved.ttsSpeed,
    voiceName: resolved.browserVoiceName,
    onStart: () => {
      notifyStartedOnce();
    },
    onEnd: () => {
      stopEnvelope();
      if (activePlayback?.id === state.id) {
        activePlayback = null;
      }
      if (!state.aborted) options.onEnd?.();
    },
    onError: () => {
      stopEnvelope();
      if (activePlayback?.id === state.id) {
        activePlayback = null;
      }
      if (!state.aborted) {
        options.onError?.(fallbackNotice || 'Browser speech playback failed.');
      }
    },
  });

  if (ok && !startedNotified) {
    // Some headless/desktop browsers delay onstart; surface speaking state immediately.
    notifyStartedOnce();
  }
  return ok;
}

/**
 * Reads assistant text aloud using the configured local neural voice model (Kokoro, Orpheus,
 * Piper, Speaches, MLX-Audio) with sentence-level prefetching, or falls back cleanly to
 * Browser SpeechSynthesis when configured or in Demo Mode.
 */
export function speakWithLocalVoice(
  rawText: string,
  options: LocalVoicePlaybackOptions = {}
): boolean {
  const clean = stripMarkdownForSpeech(rawText);
  if (!clean) return false;

  stopLocalVoicePlayback();

  const resolved = resolveVoiceSettings(options.voiceSettings);
  const state: ActivePlaybackState = {
    id: ++playbackSeq,
    aborted: false,
    abortController: new AbortController(),
    audioEl: null,
    sourceNode: null,
    analyserNode: null,
    rafId: null,
    objectUrls: [],
    envelopeTimer: null,
    settleActiveAudio: null,
  };
  activePlayback = state;

  // Browser TTS directly when chosen or when Demo Mode is active without trying unreachable localhost.
  if (resolved.ttsProvider === 'browser' || options.demoMode) {
    const notice =
      options.demoMode && resolved.ttsProvider === 'local'
        ? 'Demo Mode · using browser speech preview (connect a local TTS server in Settings → Voice for neural voices)'
        : undefined;
    const ok = speakWithBrowserFallback(clean, resolved, state, options, notice);
    if (!ok) {
      if (activePlayback?.id === state.id) activePlayback = null;
      cleanupPlaybackState(state);
    }
    return ok;
  }

  // Local OpenAI-compatible TTS server with sentence-chunk prefetch queue.
  const chunks = splitTextIntoSpeechChunks(clean, 280);
  if (chunks.length === 0) {
    if (activePlayback?.id === state.id) activePlayback = null;
    cleanupPlaybackState(state);
    return false;
  }

  void (async () => {
    let notifiedStart = false;
    try {
      let nextPrefetch: Promise<PrefetchResult> | null = startTtsChunkPrefetch(
        chunks[0],
        resolved,
        state.abortController.signal
      );

      for (let idx = 0; idx < chunks.length; idx++) {
        if (state.aborted) return;
        const fetched = await nextPrefetch!;
        if (state.aborted) return;
        if (!fetched.ok) {
          throw fetched.error;
        }
        const currentBlob = fetched.blob;

        // Prefetch next sentence while playing current sentence (settled wrapper prevents unhandled rejections).
        nextPrefetch =
          idx + 1 < chunks.length
            ? startTtsChunkPrefetch(chunks[idx + 1], resolved, state.abortController.signal)
            : null;

        if (!notifiedStart) {
          notifiedStart = true;
          options.onStart?.('local');
        }

        await playAudioBlobWithMeter(
          currentBlob,
          state,
          options.onAmplitude,
          options.onFrequencyBins,
          options.waveformBarCount ?? 24,
          resolved.outputDeviceId
        );
      }

      if (!state.aborted) {
        if (activePlayback?.id === state.id) activePlayback = null;
        cleanupPlaybackState(state);
        options.onEnd?.();
      }
    } catch (err) {
      if (state.aborted) return;
      const errMsg = err instanceof Error ? err.message : 'Local TTS server unreachable.';
      // If first chunk failed before playing and browser fallback is enabled, fall back seamlessly.
      if (!notifiedStart && resolved.fallbackToBrowserTts && isSpeechSynthesisSupported()) {
        const notice = `Local TTS unavailable (${errMsg}) · switched to browser speech`;
        const fellBack = speakWithBrowserFallback(clean, resolved, state, options, notice);
        if (fellBack) return;
      }
      if (activePlayback?.id === state.id) activePlayback = null;
      cleanupPlaybackState(state);
      options.onError?.(errMsg);
    }
  })();

  return true;
}

export interface StreamingSpeechSession {
  /** Feed the latest accumulated raw assistant text from the LLM stream. */
  pushText: (accumulatedRawText: string) => void;
  /** Flush any trailing sentence when the LLM stream completes. */
  finish: (finalRawText?: string) => void;
  /** Abort in-flight synthesis and stop playback immediately. */
  cancel: () => void;
  /** Returns true once at least one sentence has been queued or started playing. */
  hasStarted: () => boolean;
}

/**
 * Sentence-level LLM -> TTS streaming pipeline: extracts completed sentences directly
 * from the streaming assistant response, prefetches each local neural TTS chunk immediately,
 * and plays them sequentially (with automatic browser SpeechSynthesis fallback).
 */
export function createStreamingSpeechSession(
  options: LocalVoicePlaybackOptions = {}
): StreamingSpeechSession {
  stopLocalVoicePlayback();

  const resolved = resolveVoiceSettings(options.voiceSettings);
  const barCount = options.waveformBarCount ?? 24;
  const state: ActivePlaybackState = {
    id: ++playbackSeq,
    aborted: false,
    abortController: new AbortController(),
    audioEl: null,
    sourceNode: null,
    analyserNode: null,
    rafId: null,
    objectUrls: [],
    envelopeTimer: null,
    settleActiveAudio: null,
  };
  activePlayback = state;

  let sentenceBuffer = createSentenceStreamBuffer();
  let lastRawText = '';
  let inputFinished = false;
  let startedAny = false;
  let notifiedStart = false;
  let endedNotified = false;
  let useBrowserEngine = resolved.ttsProvider === 'browser' || Boolean(options.demoMode);
  let fallbackNotice: string | undefined =
    options.demoMode && resolved.ttsProvider === 'local'
      ? 'Demo Mode · using browser speech preview (connect a local TTS server in Settings → Voice for neural voices)'
      : undefined;

  type QueuedChunk = {
    text: string;
    prefetch: Promise<PrefetchResult> | null;
  };
  const queue: QueuedChunk[] = [];
  let draining = false;
  let browserSpeaking = false;

  const startSyntheticEnvelope = () => {
    if ((!options.onAmplitude && !options.onFrequencyBins) || typeof window === 'undefined') return;
    if (state.envelopeTimer !== null) return;
    let phase = 0;
    state.envelopeTimer = window.setInterval(() => {
      if (state.aborted) {
        options.onAmplitude?.(0);
        options.onFrequencyBins?.(Array.from({ length: barCount }, () => 0));
        return;
      }
      phase += 0.42;
      const level = 0.28 + Math.abs(Math.sin(phase) * Math.cos(phase * 0.55)) * 0.58;
      options.onAmplitude?.(level);
      if (options.onFrequencyBins) {
        const center = (barCount - 1) / 2;
        const bins = Array.from({ length: barCount }, (_, i) => {
          const dist = Math.abs(i - center) / Math.max(1, center);
          const env = Math.max(0.18, 1 - dist * 0.72);
          const harmonic =
            0.5 +
            0.3 * Math.sin(phase * 1.15 + i * 0.52) +
            0.2 * Math.cos(phase * 0.65 - i * 0.85);
          return Math.max(0, Math.min(1, level * env * (0.55 + 0.55 * harmonic)));
        });
        options.onFrequencyBins(bins);
      }
    }, 65);
  };

  const stopSyntheticEnvelope = () => {
    if (state.envelopeTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(state.envelopeTimer);
      state.envelopeTimer = null;
    }
    options.onAmplitude?.(0);
    options.onFrequencyBins?.(Array.from({ length: barCount }, () => 0));
  };

  const finalizeIfDone = () => {
    if (state.aborted || endedNotified) return;
    if (!inputFinished || queue.length > 0 || draining || browserSpeaking) return;
    endedNotified = true;
    stopSyntheticEnvelope();
    if (activePlayback?.id === state.id) activePlayback = null;
    cleanupPlaybackState(state);
    options.onEnd?.();
  };

  const drainBrowserQueue = () => {
    if (state.aborted || browserSpeaking) return;
    const next = queue.shift();
    if (!next) {
      finalizeIfDone();
      return;
    }
    if (!isSpeechSynthesisSupported()) {
      if (activePlayback?.id === state.id) activePlayback = null;
      cleanupPlaybackState(state);
      options.onError?.(
        fallbackNotice || 'Browser speech synthesis is not supported in this environment.'
      );
      return;
    }
    browserSpeaking = true;
    if (!notifiedStart) {
      notifiedStart = true;
      startSyntheticEnvelope();
      options.onStart?.('browser', fallbackNotice);
    }

    const ok = speakText(next.text, {
      rate: resolved.ttsSpeed,
      voiceName: resolved.browserVoiceName,
      onEnd: () => {
        browserSpeaking = false;
        if (state.aborted) return;
        drainBrowserQueue();
      },
      onError: () => {
        browserSpeaking = false;
        stopSyntheticEnvelope();
        if (state.aborted) return;
        if (activePlayback?.id === state.id) activePlayback = null;
        cleanupPlaybackState(state);
        options.onError?.(fallbackNotice || 'Browser speech playback failed.');
      },
    });

    if (!ok) {
      browserSpeaking = false;
      drainBrowserQueue();
    }
  };

  const drainLocalQueue = async () => {
    if (draining || state.aborted) return;
    draining = true;
    try {
      while (!state.aborted && queue.length > 0) {
        const item = queue.shift()!;
        const prefetchPromise =
          item.prefetch ||
          startTtsChunkPrefetch(item.text, resolved, state.abortController.signal);
        const fetched = await prefetchPromise;
        if (state.aborted) return;

        if (!fetched.ok) {
          const errMsg =
            fetched.error instanceof Error
              ? fetched.error.message
              : 'Local TTS server unreachable.';
          if (!notifiedStart && resolved.fallbackToBrowserTts && isSpeechSynthesisSupported()) {
            useBrowserEngine = true;
            fallbackNotice = `Local TTS unavailable (${errMsg}) · switched to browser speech`;
            queue.unshift({ text: item.text, prefetch: null });
            draining = false;
            drainBrowserQueue();
            return;
          }
          if (activePlayback?.id === state.id) activePlayback = null;
          cleanupPlaybackState(state);
          options.onError?.(errMsg);
          return;
        }

        if (!notifiedStart) {
          notifiedStart = true;
          options.onStart?.('local');
        }

        await playAudioBlobWithMeter(
          fetched.blob,
          state,
          options.onAmplitude,
          options.onFrequencyBins,
          barCount,
          resolved.outputDeviceId
        );
      }
    } catch (err) {
      if (state.aborted) return;
      const errMsg = err instanceof Error ? err.message : 'Local TTS playback failed.';
      if (activePlayback?.id === state.id) activePlayback = null;
      cleanupPlaybackState(state);
      options.onError?.(errMsg);
      return;
    } finally {
      draining = false;
    }

    finalizeIfDone();
  };

  const enqueueSentences = (sentences: string[]) => {
    if (state.aborted || sentences.length === 0) return;
    for (const sentence of sentences) {
      const subChunks = splitTextIntoSpeechChunks(sentence, 280);
      for (const chunk of subChunks) {
        if (!chunk) continue;
        startedAny = true;
        const prefetch = useBrowserEngine
          ? null
          : startTtsChunkPrefetch(chunk, resolved, state.abortController.signal);
        queue.push({ text: chunk, prefetch });
      }
    }
    if (useBrowserEngine) {
      drainBrowserQueue();
    } else {
      void drainLocalQueue();
    }
  };

  return {
    pushText(accumulatedRawText: string) {
      if (state.aborted || inputFinished) return;
      lastRawText = accumulatedRawText;
      const res = pushSentenceStreamText(
        sentenceBuffer,
        accumulatedRawText,
        stripMarkdownForSpeech
      );
      sentenceBuffer = res.buffer;
      if (res.sentences.length > 0) {
        enqueueSentences(res.sentences);
      }
    },
    finish(finalRawText?: string) {
      if (state.aborted || inputFinished) return;
      inputFinished = true;
      const sourceText = finalRawText !== undefined ? finalRawText : lastRawText;
      const res = flushSentenceStreamBuffer(sentenceBuffer, sourceText, stripMarkdownForSpeech);
      sentenceBuffer = res.buffer;
      if (res.sentences.length > 0) {
        enqueueSentences(res.sentences);
      } else {
        finalizeIfDone();
      }
    },
    cancel() {
      if (activePlayback?.id === state.id) activePlayback = null;
      cleanupPlaybackState(state);
      stopSpeaking();
      queue.length = 0;
    },
    hasStarted() {
      return startedAny;
    },
  };
}

