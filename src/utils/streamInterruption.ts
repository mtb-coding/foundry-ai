import type { StreamInterruption } from '../types/harness';

/**
 * Unwraps raw JSON error payloads returned by Ollama or proxy routes (e.g. `{"error":"model not found"}`).
 */
export function extractCleanErrorMessage(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return 'An unexpected error interrupted the stream.';

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return extractCleanErrorMessage(parsed.error);
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return extractCleanErrorMessage(parsed.message);
      }
    } catch {
      // keep raw string
    }
  }

  return trimmed;
}

/**
 * Classifies how an Ollama streaming pass ended once the HTTP stream closes cleanly.
 * Returns `undefined` when the stream completed normally (`done: true` with `stop` or `tool_calls`).
 */
export function classifyOllamaDoneReason(params: {
  doneReason?: string;
  receivedDone: boolean;
  maxTokens?: number;
}): StreamInterruption | undefined {
  const { doneReason, receivedDone, maxTokens } = params;

  if (!receivedDone) {
    return {
      kind: 'connection_closed',
      title: 'Output stream interrupted',
      reason:
        'The connection closed before Ollama signaled completion. Ollama may have restarted, timed out, or run out of memory.',
    };
  }

  const normalized = (doneReason || '').trim().toLowerCase();
  if (!normalized || normalized === 'stop' || normalized === 'tool_calls') {
    return undefined;
  }

  if (normalized === 'length') {
    return {
      kind: 'length',
      title: 'Output stopped at token limit',
      reason: maxTokens
        ? `Generation reached the Max Output Tokens limit (${maxTokens.toLocaleString()} tokens) or the context window limit. Increase Max Tokens in Engine Settings or ask the model to continue.`
        : 'Generation reached the output token or context window limit. Increase Max Tokens in Engine Settings or ask the model to continue.',
    };
  }

  if (normalized === 'unload') {
    return {
      kind: 'unloaded',
      title: 'Model unloaded mid-stream',
      reason:
        'Ollama unloaded the model from memory before finishing the response. Try sending the request again or checking VRAM usage.',
    };
  }

  if (normalized === 'load') {
    return {
      kind: 'server_error',
      title: 'Stream interrupted during model reload',
      reason: 'Ollama stopped streaming while reloading the model.',
    };
  }

  return {
    kind: 'server_error',
    title: 'Output stream ended early',
    reason: `Ollama ended the response early (reason: ${doneReason}).`,
  };
}

/**
 * Classifies exceptions thrown while starting or reading a model stream.
 */
export function classifyStreamError(
  err: unknown,
  options?: { userStopped?: boolean; hadPartialOutput?: boolean }
): StreamInterruption {
  const userStopped = Boolean(options?.userStopped);
  const hadPartialOutput = Boolean(options?.hadPartialOutput);
  const errName = (err as { name?: string } | null)?.name;

  if (userStopped || errName === 'AbortError') {
    return {
      kind: 'stopped',
      title: 'Output stopped',
      reason: 'Generation was stopped manually before the model finished.',
    };
  }

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'The output stream encountered an unexpected error.';
  const cleanMessage = extractCleanErrorMessage(rawMessage);
  const lower = cleanMessage.toLowerCase();

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('504')
  ) {
    return {
      kind: 'network_error',
      title: 'Output stream timed out',
      reason: 'The request timed out before Ollama finished streaming the response.',
      detail: cleanMessage,
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('err_incomplete_chunked_encoding') ||
    lower.includes('socket') ||
    lower.includes('body stream') ||
    lower.includes('ollama stream interrupted')
  ) {
    return {
      kind: 'network_error',
      title: hadPartialOutput ? 'Output stream interrupted (connection lost)' : 'Could not reach Ollama',
      reason: hadPartialOutput
        ? 'The connection to Ollama was lost while streaming output.'
        : 'Could not connect to the Ollama server. Make sure Ollama is running and reachable.',
      detail: cleanMessage,
    };
  }

  return {
    kind: 'server_error',
    title: hadPartialOutput ? 'Output stream interrupted' : 'Generation failed',
    reason: cleanMessage,
  };
}

export function createMaxAgentStepsInterruption(maxSteps: number): StreamInterruption {
  return {
    kind: 'max_steps',
    title: 'Agent step limit reached',
    reason: `Stopped after ${maxSteps} tool-calling rounds before the model produced a final reply. Increase Max Agent Steps in Engine Settings or ask the model to continue.`,
  };
}
