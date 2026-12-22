import type { ChatMessage } from '../types/harness';

export interface VadConfig {
  /** Base RMS threshold (0..1) above which audio is considered speech. */
  speechThreshold: number;
  /** Minimum continuous speech duration (ms) before silence can auto-send. */
  minSpeechMs: number;
  /** Silence duration (ms) after speech that triggers auto-send. */
  silenceMs: number;
  /** Hard maximum utterance length (ms) to avoid stuck recordings. */
  maxUtteranceMs: number;
  /** Enable adaptive ambient noise floor elevation (defaults to true). */
  adaptiveNoiseFloor?: boolean;
  /** Hysteresis ratio applied while speech is active to prevent syllable-dip chatter (default 0.72). */
  hysteresisRatio?: number;
  /** Minimum vocal-band (300–3400 Hz) energy when frequency data is supplied (default 0.06). */
  minVocalEnergy?: number;
}

export interface VadState {
  startedAt: number | null;
  speechStartedAt: number | null;
  lastSpeechAt: number | null;
  isSpeechActive: boolean;
  hasDetectedSpeech: boolean;
  silenceProgress: number;
  peakRms: number;
  /** Rolling estimate of ambient non-speech RMS noise floor (0..1). */
  noiseFloor: number;
  /** Count of quiet/non-speech frames accumulated into noiseFloor. */
  noiseSamples: number;
}

export interface VadStepResult {
  state: VadState;
  action: 'none' | 'speech_started' | 'auto_send' | 'max_duration';
  silenceRemainingMs: number;
}

export interface BargeInConfig {
  /** RMS threshold (0..1) required to interrupt active TTS playback. */
  threshold: number;
  /** Consecutive milliseconds of voice energy required before triggering barge-in. */
  holdMs: number;
  /** Brief dropout grace period (ms) between frames so plosives/syllable gaps don't reset hold. */
  dropoutToleranceMs?: number;
  /** Optional minimum vocal-band (300–3400 Hz) energy when frequency data is supplied (default 0.05). */
  minVocalEnergy?: number;
}

export interface BargeInState {
  voiceDetectedSince: number | null;
  lastAboveAt: number | null;
  triggered: boolean;
}

export interface BargeInStepResult {
  state: BargeInState;
  triggered: boolean;
  progress: number;
}

export function clampVadSilenceMs(ms: number): number {
  if (!Number.isFinite(ms)) return 1250;
  return Math.round(Math.max(600, Math.min(3000, ms)));
}

export function clampVadSensitivity(sensitivity: number): number {
  if (!Number.isFinite(sensitivity)) return 0.55;
  return Math.round(Math.max(0.1, Math.min(1.0, sensitivity)) * 100) / 100;
}

/**
 * Maps a user-friendly sensitivity slider (0.1 = strict/noisy room, 1.0 = very sensitive/quiet room)
 * to concrete RMS thresholds for VAD speech detection and TTS barge-in interruption.
 */
export function sensitivityToVadThreshold(sensitivity: number): {
  speechThreshold: number;
  bargeInThreshold: number;
} {
  const s = clampVadSensitivity(sensitivity);
  // Higher sensitivity => lower RMS threshold.
  // At s=0.1 => speech 0.052, bargeIn 0.088
  // At s=0.55 => speech 0.0295, bargeIn 0.0565
  // At s=1.0 => speech 0.007, bargeIn 0.025
  const speechThreshold = Math.round((0.057 - s * 0.05) * 10000) / 10000;
  const bargeInThreshold = Math.round((0.095 - s * 0.07) * 10000) / 10000;
  return { speechThreshold, bargeInThreshold };
}

/**
 * Computes root-mean-square audio energy (0..1) from either byte-encoded Web Audio time-domain
 * samples (Uint8Array centered at 128) or normalized float samples (-1..1).
 */
export function computeRmsFromPcm(
  samples: ArrayLike<number>,
  byteEncoded = true
): number {
  const len = samples.length;
  if (len === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const raw = samples[i];
    const norm = byteEncoded ? (raw - 128) / 128 : raw;
    sumSq += norm * norm;
  }
  const rms = Math.sqrt(sumSq / len);
  if (!Number.isFinite(rms)) return 0;
  return Math.max(0, Math.min(1, rms));
}

/**
 * Computes normalized average energy (0..1) within the primary human speech band (~300 Hz–3400 Hz)
 * from Web Audio getByteFrequencyData magnitudes (0..255), rejecting low-frequency HVAC/desk rumble.
 */
export function computeVocalBandEnergy(
  freqData: ArrayLike<number>,
  sampleRate = 48_000,
  fftSize = 256
): number {
  const len = freqData.length;
  if (len === 0 || sampleRate <= 0 || fftSize <= 0) return 0;
  const binHz = sampleRate / fftSize;
  const startBin = Math.max(1, Math.floor(300 / binHz));
  const endBin = Math.min(len - 1, Math.ceil(3400 / binHz));
  if (endBin < startBin) return 0;
  let sum = 0;
  let count = 0;
  for (let i = startBin; i <= endBin; i += 1) {
    const v = Math.max(0, Math.min(255, freqData[i])) / 255;
    sum += v;
    count += 1;
  }
  return count > 0 ? Math.max(0, Math.min(1, sum / count)) : 0;
}

/**
 * Aggregates raw Web Audio FFT frequency magnitudes (0..255) into a clean, visually symmetric
 * set of normalized bar heights (0..1) focused on human vocal frequencies.
 */
export function computeFrequencyBins(
  freqData: ArrayLike<number>,
  barCount: number
): number[] {
  const count = Math.max(1, Math.round(barCount));
  if (freqData.length === 0) {
    return Array.from({ length: count }, () => 0);
  }

  // Human speech energy concentrates heavily in the lower ~55% of FFT bins (up to ~4–5kHz).
  const usableBins = Math.max(count, Math.min(freqData.length, Math.floor(freqData.length * 0.65)));
  const half = Math.ceil(count / 2);
  const halfLevels: number[] = [];

  for (let i = 0; i < half; i += 1) {
    const startIdx = Math.floor((i / half) * usableBins);
    const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / half) * usableBins));
    let sum = 0;
    let peak = 0;
    for (let j = startIdx; j < endIdx && j < freqData.length; j += 1) {
      const v = Math.max(0, Math.min(255, freqData[j])) / 255;
      sum += v;
      if (v > peak) peak = v;
    }
    const avg = sum / Math.max(1, endIdx - startIdx);
    // Blend average and peak with slight compression so quiet voices still read clearly.
    const blended = Math.pow(Math.min(1, avg * 0.6 + peak * 0.55), 0.82);
    halfLevels.push(Math.max(0, Math.min(1, blended)));
  }

  // Mirror around center so low/vocal fundamentals sit prominently in the middle of the waveform.
  const bars = new Array<number>(count);
  const center = (count - 1) / 2;
  for (let i = 0; i < count; i += 1) {
    const distIdx = Math.min(halfLevels.length - 1, Math.round(Math.abs(i - center)));
    const centerWeight = 1 - (Math.abs(i - center) / Math.max(1, center)) * 0.25;
    bars[i] = Math.max(0, Math.min(1, halfLevels[distIdx] * centerWeight));
  }
  return bars;
}

/**
 * Exponential attack/release smoothing for audio visualizer bars so peaks respond snappily
 * while decaying gracefully without jitter.
 */
export function smoothWaveformBars(
  prev: readonly number[],
  target: readonly number[],
  attack = 0.55,
  release = 0.24
): number[] {
  const len = target.length;
  const out = new Array<number>(len);
  for (let i = 0; i < len; i += 1) {
    const p = Number.isFinite(prev[i]) ? prev[i] : 0;
    const t = Number.isFinite(target[i]) ? Math.max(0, Math.min(1, target[i])) : 0;
    const coeff = t >= p ? attack : release;
    out[i] = Math.max(0, Math.min(1, p + (t - p) * coeff));
  }
  return out;
}

export function createVadState(startedAt?: number): VadState {
  return {
    startedAt: typeof startedAt === 'number' ? startedAt : null,
    speechStartedAt: null,
    lastSpeechAt: null,
    isSpeechActive: false,
    hasDetectedSpeech: false,
    silenceProgress: 0,
    peakRms: 0,
    noiseFloor: 0,
    noiseSamples: 0,
  };
}

/**
 * Advances the voice-activity detector by one frame. Pure and deterministic so it can run
 * inside requestAnimationFrame or unit tests with exact millisecond timestamps.
 * Supports adaptive ambient noise floor calibration, start/stop hysteresis, and optional vocal-band gating.
 */
export function stepVadState(
  prev: VadState,
  sample: { rms: number; nowMs: number; vocalEnergy?: number },
  config: VadConfig
): VadStepResult {
  const { rms, nowMs, vocalEnergy } = sample;
  const startedAt = prev.startedAt ?? nowMs;
  const peakRms = Math.max(prev.peakRms, rms);
  const prevFloor = Number.isFinite(prev.noiseFloor) ? prev.noiseFloor : 0;
  const prevSamples = Number.isFinite(prev.noiseSamples) ? prev.noiseSamples : 0;

  if (nowMs - startedAt >= config.maxUtteranceMs) {
    return {
      state: {
        ...prev,
        startedAt,
        peakRms,
        noiseFloor: prevFloor,
        noiseSamples: prevSamples,
        isSpeechActive: false,
        silenceProgress: 1,
      },
      action: 'max_duration',
      silenceRemainingMs: 0,
    };
  }

  const adaptive = config.adaptiveNoiseFloor !== false;
  const hysteresisRatio = Math.max(0.4, Math.min(0.98, config.hysteresisRatio ?? 0.72));
  const minVocalEnergy = config.minVocalEnergy ?? 0.06;

  // Raise start threshold above ambient room hum once enough background frames have been observed.
  const maxAdaptiveThreshold = Math.min(0.45, Math.max(config.speechThreshold * 3.5, 0.16));
  const adaptiveThreshold =
    adaptive && prevSamples >= 6
      ? Math.min(maxAdaptiveThreshold, Math.max(config.speechThreshold, prevFloor * 2.1 + 0.008))
      : config.speechThreshold;

  const activeThreshold = prev.isSpeechActive
    ? adaptiveThreshold * hysteresisRatio
    : adaptiveThreshold;

  const vocalPasses =
    vocalEnergy === undefined ||
    vocalEnergy >= (prev.isSpeechActive ? minVocalEnergy * 0.7 : minVocalEnergy) ||
    rms >= adaptiveThreshold * 1.8;

  const aboveThreshold = rms >= activeThreshold && vocalPasses;

  if (aboveThreshold) {
    const speechStartedAt = prev.speechStartedAt ?? nowMs;
    const becameActive = !prev.hasDetectedSpeech;
    return {
      state: {
        startedAt,
        speechStartedAt,
        lastSpeechAt: nowMs,
        isSpeechActive: true,
        hasDetectedSpeech: true,
        silenceProgress: 0,
        peakRms,
        noiseFloor: prevFloor,
        noiseSamples: prevSamples,
      },
      action: becameActive ? 'speech_started' : 'none',
      silenceRemainingMs: config.silenceMs,
    };
  }

  // Non-speech frame: update rolling ambient noise floor only for genuine background frames
  // (never let high-RMS impulsive transients like desk thumps that failed vocal gating inflate the noise floor).
  const isAmbientFrame = rms < activeThreshold;
  const nextSamples = isAmbientFrame ? prevSamples + 1 : prevSamples;
  const alpha = !isAmbientFrame
    ? 0
    : prevSamples === 0
    ? 1
    : prevSamples < 6
    ? 0.28
    : rms < prevFloor
    ? 0.15
    : 0.05;
  const nextFloor = alpha > 0 ? prevFloor + (rms - prevFloor) * alpha : prevFloor;

  // Below threshold
  if (!prev.hasDetectedSpeech || prev.speechStartedAt === null || prev.lastSpeechAt === null) {
    return {
      state: {
        ...prev,
        startedAt,
        peakRms,
        noiseFloor: nextFloor,
        noiseSamples: nextSamples,
        isSpeechActive: false,
        silenceProgress: 0,
      },
      action: 'none',
      silenceRemainingMs: config.silenceMs,
    };
  }

  const spokenDuration = prev.lastSpeechAt - prev.speechStartedAt;
  const silenceElapsed = Math.max(0, nowMs - prev.lastSpeechAt);

  // If the burst was too brief (e.g. a click/tap) and silence exceeded 600ms, reset without auto-sending.
  if (spokenDuration < config.minSpeechMs) {
    if (silenceElapsed >= 600) {
      return {
        state: {
          startedAt,
          speechStartedAt: null,
          lastSpeechAt: null,
          isSpeechActive: false,
          hasDetectedSpeech: false,
          silenceProgress: 0,
          peakRms,
          noiseFloor: nextFloor,
          noiseSamples: nextSamples,
        },
        action: 'none',
        silenceRemainingMs: config.silenceMs,
      };
    }
    return {
      state: {
        ...prev,
        startedAt,
        peakRms,
        noiseFloor: nextFloor,
        noiseSamples: nextSamples,
        isSpeechActive: false,
        silenceProgress: 0,
      },
      action: 'none',
      silenceRemainingMs: config.silenceMs,
    };
  }

  const silenceProgress = Math.max(0, Math.min(1, silenceElapsed / Math.max(1, config.silenceMs)));
  const silenceRemainingMs = Math.max(0, config.silenceMs - silenceElapsed);

  if (silenceElapsed >= config.silenceMs) {
    return {
      state: {
        ...prev,
        startedAt,
        peakRms,
        noiseFloor: nextFloor,
        noiseSamples: nextSamples,
        isSpeechActive: false,
        silenceProgress: 1,
      },
      action: 'auto_send',
      silenceRemainingMs: 0,
    };
  }

  return {
    state: {
      ...prev,
      startedAt,
      peakRms,
      noiseFloor: nextFloor,
      noiseSamples: nextSamples,
      isSpeechActive: false,
      silenceProgress,
    },
    action: 'none',
    silenceRemainingMs,
  };
}

export function createBargeInState(): BargeInState {
  return {
    voiceDetectedSince: null,
    lastAboveAt: null,
    triggered: false,
  };
}

/**
 * Evaluates microphone energy while assistant TTS is playing to decide if the user is
 * genuinely speaking to interrupt (barge-in), filtering out brief pops or low-frequency bumps.
 */
export function stepBargeInState(
  prev: BargeInState,
  sample: { rms: number; nowMs: number; vocalEnergy?: number },
  config: BargeInConfig
): BargeInStepResult {
  if (prev.triggered) {
    return { state: prev, triggered: true, progress: 1 };
  }

  const { rms, nowMs, vocalEnergy } = sample;
  const dropoutToleranceMs = config.dropoutToleranceMs ?? 90;
  const holdMs = Math.max(80, config.holdMs);
  const minVocalEnergy = config.minVocalEnergy ?? 0.05;
  const vocalPasses =
    vocalEnergy === undefined ||
    vocalEnergy >= minVocalEnergy ||
    rms >= config.threshold * 1.9;

  if (rms >= config.threshold && vocalPasses) {
    const voiceDetectedSince = prev.voiceDetectedSince ?? nowMs;
    const elapsed = Math.max(0, nowMs - voiceDetectedSince);
    const progress = Math.max(0, Math.min(1, elapsed / holdMs));
    const triggered = elapsed >= holdMs;
    return {
      state: {
        voiceDetectedSince,
        lastAboveAt: nowMs,
        triggered,
      },
      triggered,
      progress,
    };
  }

  // Below threshold: preserve streak across tiny inter-syllable dropouts, otherwise reset.
  if (
    prev.voiceDetectedSince !== null &&
    prev.lastAboveAt !== null &&
    nowMs - prev.lastAboveAt <= dropoutToleranceMs
  ) {
    const elapsed = Math.max(0, prev.lastAboveAt - prev.voiceDetectedSince);
    return {
      state: prev,
      triggered: false,
      progress: Math.max(0, Math.min(1, elapsed / holdMs)),
    };
  }

  return {
    state: createBargeInState(),
    triggered: false,
    progress: 0,
  };
}

/**
 * Generates a clean, concise session title from a voice conversation transcript.
 */
export function buildVoiceSessionTitle(
  messages: readonly Pick<ChatMessage, 'role' | 'content'>[],
  fallback = 'Voice Chat'
): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  if (!firstUser) return fallback;
  const cleaned = firstUser.content
    .replace(/\s+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
  if (!cleaned) return fallback;
  if (cleaned.length <= 44) return cleaned;
  return `${cleaned.slice(0, 43).trimEnd()}…`;
}

export interface SttLanguageOption {
  value: string;
  label: string;
  browserLocale: string;
}

export const STT_LANGUAGE_OPTIONS: readonly SttLanguageOption[] = [
  { value: 'auto', label: 'Auto-detect', browserLocale: '' },
  { value: 'en', label: 'English (en)', browserLocale: 'en-US' },
  { value: 'es', label: 'Spanish (es)', browserLocale: 'es-ES' },
  { value: 'fr', label: 'French (fr)', browserLocale: 'fr-FR' },
  { value: 'de', label: 'German (de)', browserLocale: 'de-DE' },
  { value: 'it', label: 'Italian (it)', browserLocale: 'it-IT' },
  { value: 'pt', label: 'Portuguese (pt)', browserLocale: 'pt-BR' },
  { value: 'ja', label: 'Japanese (ja)', browserLocale: 'ja-JP' },
  { value: 'ko', label: 'Korean (ko)', browserLocale: 'ko-KR' },
  { value: 'zh', label: 'Chinese (zh)', browserLocale: 'zh-CN' },
  { value: 'hi', label: 'Hindi (hi)', browserLocale: 'hi-IN' },
  { value: 'ar', label: 'Arabic (ar)', browserLocale: 'ar-SA' },
  { value: 'ru', label: 'Russian (ru)', browserLocale: 'ru-RU' },
  { value: 'nl', label: 'Dutch (nl)', browserLocale: 'nl-NL' },
] as const;

const VALID_STT_LANG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/;

export function normalizeSttLanguage(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/_/g, '-');
  if (!trimmed || trimmed.toLowerCase() === 'auto') return 'auto';
  if (!VALID_STT_LANG_RE.test(trimmed)) return 'auto';
  const parts = trimmed.split('-');
  if (parts.length === 1) return parts[0].toLowerCase();
  return `${parts[0].toLowerCase()}-${parts[1].length === 2 ? parts[1].toUpperCase() : parts[1]}`;
}

export function resolveBrowserSttLang(sttLanguage?: string, fallbackLocale = 'en-US'): string {
  const normalized = normalizeSttLanguage(sttLanguage);
  if (normalized === 'auto') {
    return fallbackLocale || 'en-US';
  }
  if (normalized.includes('-')) return normalized;
  const preset = STT_LANGUAGE_OPTIONS.find((opt) => opt.value === normalized);
  return preset?.browserLocale || normalized;
}

export interface SentenceStreamBuffer {
  cursor: number;
  inCodeFence: boolean;
  activeXmlTag: string | null;
  emittedCount: number;
}

export function createSentenceStreamBuffer(): SentenceStreamBuffer {
  return {
    cursor: 0,
    inCodeFence: false,
    activeXmlTag: null,
    emittedCount: 0,
  };
}

const STREAM_SKIP_XML_TAGS = ['thinking', 'artifact', 'file'] as const;
const ABBREVIATION_END_RE = /(?:^|[\s(])(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|fig|no|vol|dept|inc|ltd)\.$|(?:\b[a-zA-Z]\.)$/i;
const NUMBERED_LIST_PREFIX_RE = /(?:^|\n)\s*\d{1,3}\.$/;

function hasUnclosedInlineSyntax(segment: string): boolean {
  // Avoid splitting mid-markdown link `[label](url` or mid-inline-code `` `code ``
  const backticks = (segment.match(/`/g) || []).length;
  if (backticks % 2 === 1) return true;
  const lastOpenBracket = segment.lastIndexOf('[');
  const lastCloseBracket = segment.lastIndexOf(']');
  if (lastOpenBracket > lastCloseBracket) return true;
  if (lastCloseBracket !== -1 && segment[lastCloseBracket + 1] === '(') {
    const closeParen = segment.indexOf(')', lastCloseBracket + 2);
    if (closeParen === -1) return true;
  }
  return false;
}

function findNextBlockMarker(text: string, from: number): { index: number; kind: 'fence' | 'xml'; tag?: string } | null {
  let best: { index: number; kind: 'fence' | 'xml'; tag?: string } | null = null;
  const fenceIdx = text.indexOf('```', from);
  if (fenceIdx !== -1) {
    best = { index: fenceIdx, kind: 'fence' };
  }
  for (const tag of STREAM_SKIP_XML_TAGS) {
    const idx = text.indexOf(`<${tag}`, from);
    if (idx !== -1 && (best === null || idx < best.index)) {
      best = { index: idx, kind: 'xml', tag };
    }
  }
  return best;
}

function findSentenceBreakIndex(text: string, minChars: number): number {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // Paragraph break (\n\n) always marks a natural sentence boundary once we have some text.
    if (ch === '\n' && text[i + 1] === '\n') {
      const candidate = text.slice(0, i).trim();
      if (candidate.length >= Math.min(12, minChars) && !hasUnclosedInlineSyntax(candidate)) {
        return i + 2;
      }
      continue;
    }

    // CJK sentence-ending punctuation
    if (ch === '。' || ch === '！' || ch === '？') {
      const candidate = text.slice(0, i + 1).trim();
      if (candidate.length >= Math.min(10, minChars) && !hasUnclosedInlineSyntax(candidate)) {
        return i + 1;
      }
      continue;
    }

    // Latin sentence-ending punctuation followed by whitespace or newline
    if (ch === '.' || ch === '!' || ch === '?') {
      // Collapse ellipsis `...` or `?!` to the end of the punctuation run
      let endIdx = i;
      while (endIdx + 1 < text.length && (text[endIdx + 1] === '.' || text[endIdx + 1] === '!' || text[endIdx + 1] === '?')) {
        endIdx++;
      }
      // Allow closing quote or parenthesis right after punctuation
      let afterPunct = endIdx + 1;
      while (afterPunct < text.length && (text[afterPunct] === '"' || text[afterPunct] === "'" || text[afterPunct] === ')' || text[afterPunct] === ']')) {
        afterPunct++;
      }
      const nextChar = text[afterPunct];
      if (nextChar !== ' ' && nextChar !== '\n' && nextChar !== '\r' && nextChar !== '\t') {
        i = endIdx;
        continue;
      }

      const prefix = text.slice(0, endIdx + 1);
      // Skip decimal numbers (e.g. "3.14") and version numbers ("v2.0")
      if (ch === '.' && i > 0 && /\d/.test(text[i - 1]) && afterPunct < text.length && /\d/.test(text[afterPunct])) {
        i = endIdx;
        continue;
      }
      // Skip common abbreviations and numbered list markers ("1. ")
      if (ch === '.' && endIdx === i && (ABBREVIATION_END_RE.test(prefix) || NUMBERED_LIST_PREFIX_RE.test(prefix))) {
        i = endIdx;
        continue;
      }

      const candidate = text.slice(0, afterPunct).trim();
      if (candidate.length >= minChars && !hasUnclosedInlineSyntax(candidate)) {
        return afterPunct + 1;
      }
      i = endIdx;
    }
  }
  return -1;
}

/**
 * Incrementally extracts completed spoken sentences from an accumulated streaming
 * assistant response while skipping fenced code blocks and <thinking>/<artifact>/<file> tags.
 */
export function pushSentenceStreamText(
  prev: SentenceStreamBuffer,
  accumulatedRaw: string,
  cleanFn: (raw: string) => string,
  options?: { minFirstSentenceChars?: number; minSentenceChars?: number }
): { buffer: SentenceStreamBuffer; sentences: string[] } {
  const minFirst = options?.minFirstSentenceChars ?? 16;
  const minSubsequent = options?.minSentenceChars ?? 28;
  let { cursor, inCodeFence, activeXmlTag, emittedCount } = prev;
  const sentences: string[] = [];

  // Guard against caller resetting/replacing accumulatedRaw with a shorter string
  if (accumulatedRaw.length < cursor) {
    cursor = 0;
    inCodeFence = false;
    activeXmlTag = null;
  }

  let safetyLoops = 0;
  while (cursor < accumulatedRaw.length && safetyLoops < 128) {
    safetyLoops++;

    if (inCodeFence) {
      const closeIdx = accumulatedRaw.indexOf('```', cursor);
      if (closeIdx === -1) break;
      cursor = closeIdx + 3;
      inCodeFence = false;
      continue;
    }

    if (activeXmlTag) {
      const closeTag = `</${activeXmlTag}>`;
      const closeIdx = accumulatedRaw.indexOf(closeTag, cursor);
      if (closeIdx === -1) break;
      cursor = closeIdx + closeTag.length;
      activeXmlTag = null;
      continue;
    }

    const marker = findNextBlockMarker(accumulatedRaw, cursor);
    const proseEnd = marker ? marker.index : accumulatedRaw.length;
    const proseSlice = accumulatedRaw.slice(cursor, proseEnd);

    // Check for a completed sentence inside proseSlice
    const minChars = emittedCount === 0 ? minFirst : minSubsequent;
    const breakOffset = findSentenceBreakIndex(proseSlice, minChars);
    if (breakOffset !== -1) {
      const rawSentence = proseSlice.slice(0, breakOffset);
      cursor += breakOffset;
      const cleaned = cleanFn(rawSentence);
      if (cleaned) {
        sentences.push(cleaned);
        emittedCount++;
      }
      continue;
    }

    // If a code fence or XML tag follows, emit any pending prose before entering it
    if (marker) {
      if (proseSlice.trim().length > 0 && !hasUnclosedInlineSyntax(proseSlice)) {
        const cleaned = cleanFn(proseSlice);
        if (cleaned) {
          sentences.push(cleaned);
          emittedCount++;
        }
      }
      if (marker.kind === 'fence') {
        cursor = marker.index + 3;
        inCodeFence = true;
      } else {
        cursor = marker.index + 1 + (marker.tag?.length || 0);
        activeXmlTag = marker.tag || null;
      }
      continue;
    }

    // No completed sentence yet in the trailing prose slice
    break;
  }

  return {
    buffer: { cursor, inCodeFence, activeXmlTag, emittedCount },
    sentences,
  };
}

/**
 * Flushes any trailing un-emitted spoken prose once the LLM response finishes streaming.
 */
export function flushSentenceStreamBuffer(
  prev: SentenceStreamBuffer,
  finalRaw: string,
  cleanFn: (raw: string) => string
): { buffer: SentenceStreamBuffer; sentences: string[] } {
  const { buffer, sentences } = pushSentenceStreamText(prev, finalRaw, cleanFn, {
    minFirstSentenceChars: 1,
    minSentenceChars: 1,
  });

  if (buffer.inCodeFence || buffer.activeXmlTag) {
    return {
      buffer: { ...buffer, cursor: finalRaw.length },
      sentences,
    };
  }

  const remainder = finalRaw.slice(buffer.cursor);
  const cleaned = cleanFn(remainder);
  const nextSentences = cleaned ? [...sentences, cleaned] : sentences;
  return {
    buffer: {
      cursor: finalRaw.length,
      inCodeFence: false,
      activeXmlTag: null,
      emittedCount: buffer.emittedCount + (cleaned ? 1 : 0),
    },
    sentences: nextSentences,
  };
}

