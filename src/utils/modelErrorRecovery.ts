import type { StreamInterruption } from '../types/harness';

export type ModelErrorKind =
  | 'offline'
  | 'context_limit'
  | 'model_not_found'
  | 'stall'
  | 'auth'
  | 'stopped'
  | 'generic';

export interface ClassifiedModelError {
  kind: ModelErrorKind;
  title: string;
  guidance: string;
  rawError: string;
  recommendCompact: boolean;
  recommendSettings: boolean;
  recommendRetry: boolean;
}

const CONTEXT_LIMIT_RE =
  /context\s*(?:length|window|size|limit)|maximum\s+context|too\s+many\s+tokens|token\s+limit|prompt\s+(?:is\s+)?too\s+long|exceeds?\s+(?:the\s+)?(?:available\s+)?context|out\s+of\s+memory|cuda\s+error|vram|metal.*(?:oom|out of memory)|\boom\b|status\s*413|\b413\b/i;

const MODEL_NOT_FOUND_RE =
  /model\s+['"`]?[^\s'"`]+['"`]?\s+not\s+found|no\s+such\s+model|unknown\s+model|model\s+does\s+not\s+exist|try\s+pulling\s+it\s+first|pull\s+.*model|\b404\b.*model|model.*\b404\b/i;

const AUTH_ERROR_RE =
  /unauthorized|invalid\s+api\s+key|incorrect\s+api\s+key|missing\s+api\s+key|authentication\s+failed|forbidden|\b401\b|\b403\b/i;

const STALL_ERROR_RE =
  /timed?\s*out|timeout|etimedout|stalled|socket\s+hang\s+up|econnreset|stream\s+(?:closed|terminated|interrupted)|aborted\s+due\s+to\s+timeout/i;

const OFFLINE_ERROR_RE =
  /econnrefused|connection\s+refused|failed\s+to\s+fetch|fetch\s+failed|networkerror|network\s+error|enotfound|ehostunreach|could\s+not\s+(?:connect|reach)|unable\s+to\s+connect|ollama\s+(?:is\s+not\s+running|server\s+unreachable)|\b502\b|\b503\b/i;

/**
 * Translates raw Ollama / OpenAI-compatible / local-provider error strings into
 * calm, actionable recovery metadata for the inline error card.
 */
export function classifyModelError(rawError: string): ClassifiedModelError {
  const cleaned = (rawError || '').trim();

  if (CONTEXT_LIMIT_RE.test(cleaned)) {
    return {
      kind: 'context_limit',
      title: 'Conversation exceeded model memory',
      guidance:
        'This chat is larger than the active context window or available VRAM. Compact earlier turns to free room, or switch to a smaller model.',
      rawError: cleaned,
      recommendCompact: true,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (MODEL_NOT_FOUND_RE.test(cleaned)) {
    return {
      kind: 'model_not_found',
      title: 'Selected model is not available',
      guidance:
        'That model was not found on your provider. Choose another installed model or check your connection in Settings.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (AUTH_ERROR_RE.test(cleaned)) {
    return {
      kind: 'auth',
      title: 'Provider authentication failed',
      guidance:
        'Your provider rejected the configured credentials. Verify your API key or endpoint settings and try again.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (STALL_ERROR_RE.test(cleaned)) {
    return {
      kind: 'stall',
      title: 'Model response timed out',
      guidance:
        'The model stalled or the connection dropped before finishing. Retry the turn, or compact the conversation if the prompt is long.',
      rawError: cleaned,
      recommendCompact: true,
      recommendSettings: false,
      recommendRetry: true,
    };
  }

  if (OFFLINE_ERROR_RE.test(cleaned)) {
    return {
      kind: 'offline',
      title: 'Could not reach your model server',
      guidance:
        'Make sure Ollama (or your selected local provider) is running and reachable, then retry.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  return {
    kind: 'generic',
    title: 'Response could not finish',
    guidance:
      'The model returned an error before completing the reply. Try again, or inspect the technical details below.',
    rawError: cleaned,
    recommendCompact: false,
    recommendSettings: true,
    recommendRetry: true,
  };
}

/**
 * Maps a live `StreamInterruption` (set by `classifyStreamError` / `classifyOllamaDoneReason`)
 * to structured recovery actions so live failures receive the same guided recovery UX.
 */
export function classifyStreamInterruptionRecovery(
  info: StreamInterruption
): ClassifiedModelError {
  const rawDetail =
    info.detail && info.detail.trim() && info.detail.trim() !== info.reason.trim()
      ? info.detail.trim()
      : '';

  if (info.kind === 'stopped') {
    return {
      kind: 'stopped',
      title: info.title || 'Output stopped',
      guidance: info.reason,
      rawError: rawDetail,
      recommendCompact: false,
      recommendSettings: false,
      recommendRetry: true,
    };
  }

  if (info.kind === 'length' || info.kind === 'unloaded') {
    return {
      kind: 'context_limit',
      title: info.title,
      guidance: info.reason,
      rawError: rawDetail,
      recommendCompact: true,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (info.kind === 'max_steps') {
    return {
      kind: 'generic',
      title: info.title,
      guidance: info.reason,
      rawError: rawDetail,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  const combined = [info.detail, info.reason, info.title].filter(Boolean).join(' ');
  const classified = classifyModelError(combined);

  if (info.kind === 'connection_closed' && classified.kind === 'generic') {
    return {
      kind: 'stall',
      title: info.title,
      guidance: info.reason,
      rawError: rawDetail,
      recommendCompact: true,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  return {
    ...classified,
    rawError: rawDetail || (classified.kind !== 'generic' ? info.reason : info.detail || info.reason),
  };
}
