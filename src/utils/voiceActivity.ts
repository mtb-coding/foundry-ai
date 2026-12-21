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
