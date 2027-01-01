import type {
  CloudProviderId,
  CloudProviderStatus,
  GenerationStats,
  InferenceSettings,
  OllamaModelInfo,
  StreamInterruption,
  ThinkingEffort,
} from '../types/harness';
import { isLikelyEmbeddingModel } from './embeddings';
import { foundryAuthHeaders } from './foundryAuth';
import type {
  NativeToolCall,
  OllamaHealthResult,
  OllamaWireMessage,
  StreamThinkingMeta,
} from './ollamaClient';
import { isReasoningModelName, isVisionModelName } from './ollamaClient';
import {
  applyOpenAiSseChunk,
  convertWireMessagesToOpenAi,
  createOpenAiSseState,
  finalizeOpenAiToolCalls,
} from './openaiClient';
import { estimateTurnCostUsd } from './costAndCaching';

export function mapRawCloudModel(
  raw: Record<string, unknown>,
  cloudProvider: CloudProviderId
): OllamaModelInfo {
  const id = String(raw.id || raw.name || '').trim();
  const family = String(raw.family || raw.owned_by || cloudProvider).trim();
  const contextLen =
    typeof raw.contextLength === 'number'
      ? raw.contextLength
      : typeof raw.context_length === 'number'
      ? raw.context_length
      : typeof raw.max_model_len === 'number'
      ? raw.max_model_len
      : undefined;
  const parameterSize =
    typeof raw.parameterSize === 'string' && raw.parameterSize.trim()
      ? raw.parameterSize.trim()
      : contextLen
      ? `${Math.round(contextLen / 1024)}K ctx`
      : 'Cloud API';

  const isVision =
    typeof raw.isVision === 'boolean' ? raw.isVision : isVisionModelName(id);
  const isReasoning =
    typeof raw.isReasoning === 'boolean' ? raw.isReasoning : isReasoningModelName(id);
  const isEmbedding =
    typeof raw.isEmbedding === 'boolean' ? raw.isEmbedding : isLikelyEmbeddingModel(id, family);

  return {
    name: id,
    sizeBytes: 0,
    parameterSize,
    quantization: 'Cloud',
    family,
    isVision,
    isReasoning,
    supportsThinking: isReasoning,
    isEmbedding,
    contextLength: contextLen,
    provider: 'cloud',
  };
}

export function buildCloudHeaders(
  settings: Pick<InferenceSettings, 'cloudProvider' | 'cloudCustomEndpoint'>
): Record<string, string> {
  const cloudProvider: CloudProviderId = settings.cloudProvider || 'gemini';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-cloud-provider': cloudProvider,
    ...foundryAuthHeaders(),
  };
  const customEndpoint = (settings.cloudCustomEndpoint || '').trim();
  if (cloudProvider === 'custom_cloud' && customEndpoint) {
    headers['x-cloud-endpoint'] = customEndpoint;
  }
  return headers;
}

export async function fetchCloudProviders(): Promise<CloudProviderStatus[]> {
  try {
    const res = await fetch('/api/cloud/providers', {
      method: 'GET',
      headers: foundryAuthHeaders(),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; providers?: CloudProviderStatus[] };
    return Array.isArray(data.providers) ? data.providers : [];
  } catch {
    return [];
  }
}

export async function checkCloudHealth(
  settings: Pick<InferenceSettings, 'cloudProvider' | 'cloudCustomEndpoint' | 'cloudCustomModel'>
): Promise<OllamaHealthResult> {
  const cloudProvider: CloudProviderId = settings.cloudProvider || 'gemini';
  const params = new URLSearchParams({ provider: cloudProvider });
  const customEndpoint = (settings.cloudCustomEndpoint || '').trim();
  if (cloudProvider === 'custom_cloud' && customEndpoint) {
    params.set('endpoint', customEndpoint);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`/api/cloud/models?${params.toString()}`, {
      method: 'GET',
      headers: buildCloudHeaders(settings),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return {
        ok: false,
        endpoint: `cloud:${cloudProvider}`,
        version: null,
        models: [],
        error: errText || `HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      version?: string;
      error?: string;
      models?: Record<string, unknown>[];
    };
    if (!data.ok) {
      return {
        ok: false,
        endpoint: `cloud:${cloudProvider}`,
        version: null,
        models: [],
        error: data.error || 'Cloud provider is not configured on the server.',
      };
    }

    const mapped = (Array.isArray(data.models) ? data.models : [])
      .map((item) => mapRawCloudModel(item, cloudProvider))
      .filter((m) => Boolean(m.name));

    const customModel = (settings.cloudCustomModel || '').trim();
    if (customModel && !mapped.some((m) => m.name === customModel)) {
      mapped.unshift(
        mapRawCloudModel(
          { id: customModel, parameterSize: 'Custom Model', family: cloudProvider },
          cloudProvider
        )
      );
    }

    return {
      ok: true,
      endpoint: `cloud:${cloudProvider}`,
      version: data.version || cloudProvider,
      models: mapped,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      endpoint: `cloud:${cloudProvider}`,
      version: null,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to reach cloud proxy',
    };
  }
}

export async function streamCloudWireTurn(params: {
  model: string;
  wireMessages: OllamaWireMessage[];
  settings: InferenceSettings;
  tools?: unknown[];
  signal: AbortSignal;
  onChunk: (accumulatedText: string, stats?: GenerationStats, thinking?: StreamThinkingMeta) => void;
}): Promise<{
  text: string;
  thinking: string;
  toolCalls: NativeToolCall[];
  stats: GenerationStats;
  interruption?: StreamInterruption;
}> {
  const { model, wireMessages, settings, tools, signal, onChunk } = params;
  const cloudProvider: CloudProviderId = settings.cloudProvider || 'gemini';
  const headers = buildCloudHeaders(settings);

  const body: Record<string, unknown> = {
    cloudProvider,
    model,
    stream: true,
    messages: convertWireMessagesToOpenAi(wireMessages),
    temperature: settings.temperature,
    top_p: settings.topP,
    max_tokens: settings.maxTokens,
    think: settings.thinkEnabled,
    thinking_level: settings.thinkingLevel,
    max_thinking_tokens: settings.maxThinkingTokens,
    prompt_caching: settings.promptCachingEnabled !== false,
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const startedAt = performance.now();
  let ttftMs: number | undefined;
  const state = createOpenAiSseState();

  const res = await fetch('/api/cloud/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    let errMsg = `Cloud provider returned HTTP ${res.status}`;
    try {
      const raw = await res.text();
      try {
        const parsed = JSON.parse(raw) as { error?: string | { message?: string } };
        if (typeof parsed.error === 'string' && parsed.error) errMsg = parsed.error;
        else if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
          errMsg = parsed.error.message;
        } else if (raw) {
          errMsg = raw;
        }
      } catch {
        if (raw) errMsg = raw;
      }
    } catch {
      // keep default
    }
    throw new Error(errMsg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedDone = false;

  const emitChunk = (isDone: boolean) => {
    const durationMs = Math.round(performance.now() - startedAt);
    const evalCount = state.completionTokens;
    const tokPerSec =
      evalCount && durationMs > 0 ? Number((evalCount / (durationMs / 1000)).toFixed(1)) : undefined;
    const estimatedCostUsd = estimateTurnCostUsd({
      model,
      provider: 'cloud',
      cloudProvider,
      promptTokens: state.promptTokens,
      completionTokens: evalCount,
      cachedPromptTokens: state.cachedPromptTokens,
      cacheWriteTokens: state.cacheWriteTokens,
    });
    const stats: GenerationStats = {
      promptEvalCount: state.promptTokens,
      cachedPromptTokens: state.cachedPromptTokens,
      cacheWriteTokens: state.cacheWriteTokens,
      estimatedCostUsd,
      evalCount,
      tokPerSec,
      ttftMs,
      durationMs,
    };
    const liveToolCalls = finalizeOpenAiToolCalls(state);
    const isThinkingNow =
      state.thinking.length > 0 &&
      state.content.length === 0 &&
      liveToolCalls.length === 0 &&
      !isDone;
    onChunk(state.content, stats, {
      thinking: state.thinking || undefined,
      isThinking: isThinkingNow,
      toolCalls: liveToolCalls.length > 0 ? liveToolCalls : undefined,
    });
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (line === 'data: [DONE]' || line === '[DONE]') {
      receivedDone = true;
      return;
    }
    const jsonText = line.startsWith('data:') ? line.slice(5).trim() : line;
    if (!jsonText) return;
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (parsed.error) {
      const errObj = parsed.error as Record<string, unknown> | string;
      const msg =
        typeof errObj === 'string' ? errObj : String(errObj.message || JSON.stringify(errObj));
      throw new Error(msg);
    }
    const { contentGrew, thinkingGrew, toolCallsGrew } = applyOpenAiSseChunk(state, parsed);
    if ((contentGrew || thinkingGrew || toolCallsGrew) && ttftMs === undefined) {
      ttftMs = Math.round(performance.now() - startedAt);
    }
    emitChunk(false);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      try {
        processLine(line);
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
  if (buffer.trim()) {
    try {
      processLine(buffer);
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
    }
  }

  emitChunk(true);

  const durationMs = Math.round(performance.now() - startedAt);
  const evalCount = state.completionTokens;
  const estimatedCostUsd = estimateTurnCostUsd({
    model,
    provider: 'cloud',
    cloudProvider,
    promptTokens: state.promptTokens,
    completionTokens: evalCount,
    cachedPromptTokens: state.cachedPromptTokens,
    cacheWriteTokens: state.cacheWriteTokens,
  });
  const stats: GenerationStats = {
    promptEvalCount: state.promptTokens,
    cachedPromptTokens: state.cachedPromptTokens,
    cacheWriteTokens: state.cacheWriteTokens,
    estimatedCostUsd,
    evalCount,
    tokPerSec:
      evalCount && durationMs > 0 ? Number((evalCount / (durationMs / 1000)).toFixed(1)) : undefined,
    ttftMs,
    durationMs,
  };

  let interruption: StreamInterruption | undefined;
  if (!signal.aborted && state.finishReason === 'length') {
    interruption = {
      kind: 'length',
      title: 'Response reached the max token limit',
      reason: `Generation stopped at max_tokens (${settings.maxTokens}).`,
    };
  } else if (
    !signal.aborted &&
    !receivedDone &&
    !state.finishReason &&
    !state.content &&
    state.toolCallBuilders.size === 0
  ) {
    interruption = {
      kind: 'connection_closed',
      title: 'Stream ended unexpectedly',
      reason: 'The cloud model server closed the connection before finishing.',
    };
  }

  return {
    text: state.content,
    thinking: state.thinking,
    toolCalls: finalizeOpenAiToolCalls(state),
    stats,
    interruption,
  };
}

export async function completeCloudChat(params: {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  settings: InferenceSettings;
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: ThinkingEffort;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const {
    model,
    messages,
    settings,
    temperature = 0.25,
    maxTokens = 256,
    thinkingLevel,
    signal,
    fetchImpl,
  } = params;
  const fetchFn = fetchImpl || globalThis.fetch;
  const headers = buildCloudHeaders(settings);
  const res = await fetchFn('/api/cloud/chat', {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      cloudProvider: settings.cloudProvider || 'gemini',
      model,
      stream: false,
      messages,
      temperature,
      max_tokens: maxTokens,
      think: false,
      ...(thinkingLevel ? { thinking_level: thinkingLevel } : {}),
    }),
  });
  if (!res.ok) return '';
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return String(data?.choices?.[0]?.message?.content || '').trim();
}

export async function generateCloudEmbeddings(params: {
  model: string;
  inputs: string[];
  settings: Pick<InferenceSettings, 'cloudProvider' | 'cloudCustomEndpoint'>;
  signal?: AbortSignal;
}): Promise<number[][]> {
  const { model, inputs, settings, signal } = params;
  if (inputs.length === 0) return [];
  const res = await fetch('/api/cloud/embeddings', {
    method: 'POST',
    headers: buildCloudHeaders(settings),
    body: JSON.stringify({
      cloudProvider: settings.cloudProvider || 'gemini',
      model,
      inputs,
    }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(errText || `Cloud embeddings failed (${res.status})`);
  }
  const data = (await res.json()) as { embeddings?: number[][] };
  return Array.isArray(data.embeddings) ? data.embeddings : [];
}
