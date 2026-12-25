import type { LlmProviderKind, StreamInterruption } from '../types/harness';

export type ModelErrorKind =
  | 'offline'
  | 'loading'
  | 'jinja_required'
  | 'context_limit'
  | 'model_not_found'
  | 'stall'
  | 'auth'
  | 'image_gen'
  | 'stopped'
  | 'generic';

export interface ModelErrorContext {
  provider?: LlmProviderKind;
  isLlamaCpp?: boolean;
  isImageGen?: boolean;
}

export interface ClassifiedModelError {
  kind: ModelErrorKind;
  title: string;
  guidance: string;
  rawError: string;
  recommendCompact: boolean;
  recommendSettings: boolean;
  recommendRetry: boolean;
  recommendStartLlamaCpp?: boolean;
}

const LLAMA_LOADING_RE =
  /loading\s+model|model\s+is\s+(?:still\s+)?loading|warming\s+up\s+model|503\s+service\s+unavailable.*loading|loading.*503/i;

const LLAMA_JINJA_RE =
  /--jinja|jinja\s+(?:template|is\s+required|flag|not\s+enabled)|tools?\s+(?:are|is)\s+not\s+supported\s+without\s+(?:--)?jinja|chat\s+template.*jinja/i;

const LLAMA_SLOT_OR_KV_RE =
  /no\s+slot\s+available|all\s+slots\s+are\s+busy|exceeds?\s+(?:the\s+)?available\s+context\s+size|n_ctx|kv\s*cache|slot\s+context/i;

const IMAGE_GEN_ERROR_RE =
  /comfyui|automatic1111|sdapi|txt2img|image\s+generation|image\s+backend|image\s+server|unsupported\s+image\s+mime|generated\s+image\s+exceeds|\/api\/images/i;

const CONTEXT_LIMIT_RE =
  /context\s*(?:length|window|size|limit)|maximum\s+context|too\s+many\s+tokens|token\s+limit|prompt\s+(?:is\s+)?too\s+long|exceeds?\s+(?:the\s+)?(?:available\s+)?context|out\s+of\s+memory|cuda\s+error|vram|metal.*(?:oom|out of memory)|\boom\b|status\s*413|\b413\b/i;

const MODEL_NOT_FOUND_RE =
  /model\s+['"`]?[^\s'"`]+['"`]?\s+not\s+found|no\s+such\s+model|unknown\s+model|model\s+does\s+not\s+exist|try\s+pulling\s+it\s+first|pull\s+.*model|\b404\b.*model|model.*\b404\b/i;

const AUTH_ERROR_RE =
  /unauthorized|invalid\s+api\s+key|incorrect\s+api\s+key|missing\s+api\s+key|authentication\s+failed|forbidden|\b401\b|\b403\b/i;

const STALL_ERROR_RE =
  /timed?\s*out|timeout|etimedout|stalled|socket\s+hang\s+up|econnreset|stream\s+(?:closed|terminated|interrupted)|aborted\s+due\s+to\s+timeout/i;

const OFFLINE_ERROR_RE =
  /econnrefused|connection\s+refused|failed\s+to\s+fetch|fetch\s+failed|networkerror|network\s+error|enotfound|ehostunreach|could\s+not\s+(?:connect|reach)|unable\s+to\s+connect|ollama\s+(?:is\s+not\s+running|server\s+unreachable)|llama-server\s+(?:is\s+not\s+running|unreachable)|\b502\b|\b503\b/i;

function isLlamaContext(cleaned: string, context?: ModelErrorContext): boolean {
  if (context?.isLlamaCpp) return true;
  return /llama-server|llama\.cpp|127\.0\.0\.1:8080|localhost:8080/i.test(cleaned);
}

/**
 * Translates raw Ollama / llama.cpp / OpenAI-compatible / cloud / image-gen error
 * strings into calm, backend-accurate recovery metadata for the inline error card.
 */
export function classifyModelError(
  rawError: string,
  context?: ModelErrorContext
): ClassifiedModelError {
  const cleaned = (rawError || '').trim();
  const provider = context?.provider;
  const llamaCpp = isLlamaContext(cleaned, context);
  const isImage = Boolean(context?.isImageGen || IMAGE_GEN_ERROR_RE.test(cleaned));

  if (isImage) {
    if (AUTH_ERROR_RE.test(cleaned)) {
      return {
        kind: 'auth',
        title: 'Image provider authentication failed',
        guidance:
          'Verify the server-side API key environment variable for your selected cloud image provider, or switch to a local image backend in Settings → Image Generation.',
        rawError: cleaned,
        recommendCompact: false,
        recommendSettings: true,
        recommendRetry: true,
      };
    }
    if (OFFLINE_ERROR_RE.test(cleaned)) {
      return {
        kind: 'image_gen',
        title: 'Image server is unreachable',
        guidance:
          'Start your configured image backend (ComfyUI, Automatic1111/Forge, or local OpenAI-compatible image server) and test the connection in Settings → Image Generation.',
        rawError: cleaned,
        recommendCompact: false,
        recommendSettings: true,
        recommendRetry: true,
      };
    }
    return {
      kind: 'image_gen',
      title: 'Image generation failed',
      guidance:
        'Check your image backend URL, model checkpoint, or workflow template in Settings → Image Generation, then try again.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (LLAMA_LOADING_RE.test(cleaned)) {
    return {
      kind: 'loading',
      title: 'Model is still loading into memory',
      guidance:
        'llama-server is loading the model weights onto your GPU or CPU. Wait a few seconds and retry once loading completes.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: false,
      recommendRetry: true,
    };
  }

  if (LLAMA_JINJA_RE.test(cleaned)) {
    return {
      kind: 'jinja_required',
      title: 'Tool calling requires Jinja chat templates',
      guidance:
        'Enable the --jinja flag in Settings → llama.cpp (or pass --jinja when starting llama-server) so structured tool calls can be parsed.',
      rawError: cleaned,
      recommendCompact: false,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (LLAMA_SLOT_OR_KV_RE.test(cleaned)) {
    return {
      kind: 'context_limit',
      title: 'llama.cpp KV cache or slot limit reached',
      guidance:
        'This turn exceeded llama-server’s active context size (-c / n_ctx) or available parallel slots. Compact earlier turns, or raise context size in Settings → llama.cpp.',
      rawError: cleaned,
      recommendCompact: true,
      recommendSettings: true,
      recommendRetry: true,
    };
  }

  if (CONTEXT_LIMIT_RE.test(cleaned)) {
    return {
      kind: 'context_limit',
      title: 'Conversation exceeded model memory',
      guidance: llamaCpp
        ? 'This chat exceeded llama-server’s context window or available VRAM. Compact earlier turns, lower parallel slots, or increase context size in Settings → llama.cpp.'
        : 'This chat is larger than the active context window or available VRAM. Compact earlier turns to free room, or switch to a smaller model.',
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
      guidance: llamaCpp
        ? 'That model alias was not found on llama-server. Pick a loaded GGUF from the model selector or check your models folder in Settings → llama.cpp.'
        : provider === 'cloud'
        ? 'That model ID was not found on your cloud provider. Pick another model from the selector or verify provider configuration in Settings.'
        : 'That model was not found on your provider. Choose another installed model or check your connection in Settings.',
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
    if (llamaCpp) {
      return {
        kind: 'offline',
        title: 'llama-server is not running',
        guidance:
          'Could not reach your local llama.cpp server. Start llama.cpp with your saved settings or inspect the host and port in Settings → llama.cpp.',
        rawError: cleaned,
        recommendCompact: false,
        recommendSettings: true,
        recommendRetry: true,
        recommendStartLlamaCpp: true,
      };
    }
    if (provider === 'openai') {
      return {
        kind: 'offline',
        title: 'Could not reach OpenAI-compatible server',
        guidance:
          'Make sure your local OpenAI-compatible server (LM Studio, llama.cpp, vLLM, or MLX) is running and reachable at the configured URL, then retry.',
        rawError: cleaned,
        recommendCompact: false,
        recommendSettings: true,
        recommendRetry: true,
      };
    }
    if (provider === 'cloud') {
      return {
        kind: 'offline',
        title: 'Cloud provider is temporarily unreachable',
        guidance:
          'Check your network connection or provider status, then retry the turn.',
        rawError: cleaned,
        recommendCompact: false,
        recommendSettings: true,
        recommendRetry: true,
      };
    }
    return {
      kind: 'offline',
      title: 'Could not reach your model server',
      guidance:
        'Make sure Ollama is running and reachable at your configured URL, then retry.',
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
  info: StreamInterruption,
  context?: ModelErrorContext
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
  const classified = classifyModelError(combined, context);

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

