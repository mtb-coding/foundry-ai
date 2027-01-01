import type {
  GenerationStats,
  InferenceSettings,
  OllamaModelInfo,
  StreamInterruption,
} from '../types/harness';
import { isLikelyEmbeddingModel } from './embeddings';
import { foundryAuthHeaders } from './foundryAuth';
import type {
  NativeToolCall,
  OllamaHealthResult,
  OllamaWireMessage,
  StreamThinkingMeta,
} from './ollamaClient';
import {
  buildThinkCutoffRetryMessages,
  isReasoningModelName,
  isVisionModelName,
  resolveThinkingBudget,
  shouldCutThinking,
} from './ollamaClient';
import { estimateTokens } from './harnessParser';
import type { ModelThinkingCapability } from '../types/harness';
import {
  TOGGLE_THINKING_CAPABILITY,
  mergeThinkingCapabilityMonotonic,
  resolveModelThinkingCapability,
  resolveOpenAiReasoningEffort,
} from './thinkingLevels';

const LEARNED_OPENAI_THINKING_KEY = 'foundry_learned_thinking_models_v1';
const LEARNED_OPENAI_VISION_KEY = 'foundry_learned_vision_models_v1';
const openAiThinkingCapCache = new Map<string, ModelThinkingCapability>();
const openAiVisionCapCache = new Map<string, boolean>();
let openAiLearnedCacheHydrated = false;

function hydrateLearnedThinkingCache(): void {
  if (openAiLearnedCacheHydrated) return;
  openAiLearnedCacheHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(LEARNED_OPENAI_THINKING_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ModelThinkingCapability>;
      if (parsed && typeof parsed === 'object') {
        for (const [key, cap] of Object.entries(parsed)) {
          if (cap && (cap.mode === 'toggle' || cap.mode === 'levels' || cap.mode === 'none')) {
            openAiThinkingCapCache.set(key, cap);
          }
        }
      }
    }
    const rawVision = localStorage.getItem(LEARNED_OPENAI_VISION_KEY);
    if (rawVision) {
      const parsedVision = JSON.parse(rawVision) as Record<string, boolean>;
      if (parsedVision && typeof parsedVision === 'object') {
        for (const [key, isVis] of Object.entries(parsedVision)) {
          if (typeof isVis === 'boolean') {
            openAiVisionCapCache.set(key, isVis);
          }
        }
      }
    }
  } catch {
    // Ignore corrupt localStorage entries
  }
}

function persistLearnedThinkingCache(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, ModelThinkingCapability> = {};
    for (const [k, v] of openAiThinkingCapCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(LEARNED_OPENAI_THINKING_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors
  }
}

function persistLearnedVisionCache(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, boolean> = {};
    for (const [k, v] of openAiVisionCapCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(LEARNED_OPENAI_VISION_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors
  }
}

function openAiCapCacheKey(endpoint: string | undefined, model: string): string {
  return `${normalizeOpenAiEndpoint(endpoint)}::${model.trim()}`;
}

export function cacheOpenAiThinkingCapability(
  endpoint: string | undefined,
  model: string,
  capability: ModelThinkingCapability
): ModelThinkingCapability {
  if (!model.trim()) return capability;
  hydrateLearnedThinkingCache();
  const key = openAiCapCacheKey(endpoint, model);
  const merged = mergeThinkingCapabilityMonotonic(openAiThinkingCapCache.get(key), capability);
  const prev = openAiThinkingCapCache.get(key);
  if (
    prev?.mode !== merged.mode ||
    prev?.levels.join(',') !== merged.levels.join(',') ||
    prev?.canDisable !== merged.canDisable
  ) {
    openAiThinkingCapCache.set(key, merged);
    persistLearnedThinkingCache();
  }
  return merged;
}

export function getCachedOpenAiThinkingCapability(
  endpoint: string | undefined,
  model: string
): ModelThinkingCapability | undefined {
  hydrateLearnedThinkingCache();
  return openAiThinkingCapCache.get(openAiCapCacheKey(endpoint, model));
}

/**
 * Persists detected vision support for OpenAI/llama.cpp models monotonically
 * (a confirmed `true` from `/props`, `/models`, or GGUF/`mmproj` inspection is
 * never downgraded back to `false` by heuristic name checks or unloaded responses).
 */
export function cacheOpenAiVisionCapability(
  endpoint: string | undefined,
  model: string,
  isVision: boolean
): boolean {
  if (!model.trim()) return isVision;
  hydrateLearnedThinkingCache();
  const key = openAiCapCacheKey(endpoint, model);
  const existing = openAiVisionCapCache.get(key);
  const merged = existing === true ? true : isVision;
  if (existing !== merged) {
    openAiVisionCapCache.set(key, merged);
    persistLearnedVisionCache();
  }
  return merged;
}

export function getCachedOpenAiVisionCapability(
  endpoint: string | undefined,
  model: string
): boolean | undefined {
  hydrateLearnedThinkingCache();
  return openAiVisionCapCache.get(openAiCapCacheKey(endpoint, model));
}

/**
 * Applies cached learned thinking & vision capabilities onto freshly fetched
 * OpenAI/llama.cpp model rows so icons appear immediately before probing finishes.
 */
export function applyCachedOpenAiCapabilities(
  endpoint: string | undefined,
  models: OllamaModelInfo[]
): OllamaModelInfo[] {
  return models.map((m) => {
    const cachedCap = getCachedOpenAiThinkingCapability(endpoint, m.name);
    const cachedVis = getCachedOpenAiVisionCapability(endpoint, m.name);
    const mergedCap = cachedCap
      ? mergeThinkingCapabilityMonotonic(m.thinkingCapability, cachedCap)
      : m.thinkingCapability;
    const nextVision = Boolean(m.isVision || cachedVis === true);
    const nextThinking = mergedCap ? mergedCap.mode !== 'none' : m.supportsThinking;
    if (
      nextVision === m.isVision &&
      nextThinking === m.supportsThinking &&
      mergedCap?.mode === m.thinkingCapability?.mode &&
      mergedCap?.levels.join(',') === m.thinkingCapability?.levels.join(',')
    ) {
      return m;
    }
    return {
      ...m,
      isVision: nextVision,
      ...(mergedCap ? { supportsThinking: nextThinking, thinkingCapability: mergedCap } : {}),
    };
  });
}

export function normalizeOpenAiEndpoint(endpoint: string | undefined): string {
  const raw = (endpoint || '').trim().replace(/\/+$/, '');
  if (!raw) return 'http://127.0.0.1:1234/v1';
  if (/\/v1$/i.test(raw)) return raw;
  // Allow providers like OpenRouter or custom paths already containing /v1/... or /api/v1
  if (/\/v\d+(?:\/|$)/i.test(raw)) return raw;
  return `${raw}/v1`;
}

export function mapRawOpenAiModel(raw: Record<string, unknown>): OllamaModelInfo {
  const id = String(raw.id || raw.name || '').trim();
  const ownedBy = String(raw.owned_by || raw.object || 'openai').trim();
  const meta = raw.meta && typeof raw.meta === 'object' ? (raw.meta as Record<string, unknown>) : null;
  const contextLen =
    typeof raw.context_length === 'number'
      ? raw.context_length
      : typeof raw.max_model_len === 'number'
      ? raw.max_model_len
      : typeof raw.n_ctx === 'number'
      ? raw.n_ctx
      : meta && typeof meta.n_ctx_train === 'number'
      ? meta.n_ctx_train
      : undefined;
  const modalities =
    raw.modalities && typeof raw.modalities === 'object'
      ? (raw.modalities as Record<string, unknown>)
      : null;
  const capabilities = Array.isArray(raw.capabilities)
    ? raw.capabilities.map((c) => String(c).trim().toLowerCase())
    : [];
  const statusObj =
    raw.status && typeof raw.status === 'object' ? (raw.status as Record<string, unknown>) : null;
  const statusArgs = statusObj && Array.isArray(statusObj.args) ? statusObj.args.map(String) : [];
  const hasMmprojArg = statusArgs.some(
    (tok, idx) =>
      ((tok === '--mmproj' || tok === '-mm' || tok === '--mmproj-url') && Boolean(statusArgs[idx + 1])) ||
      /^(?:--mmproj|--mmproj-url|-mm)=.+/.test(tok)
  );
  const rawVision =
    hasMmprojArg ||
    modalities?.vision === true ||
    modalities?.image === true ||
    capabilities.includes('vision') ||
    capabilities.includes('multimodal') ||
    (typeof raw.mmproj === 'string' && raw.mmproj.trim().length > 0);
  const rawThinking =
    capabilities.includes('thinking') || capabilities.includes('reasoning');

  return {
    name: id,
    sizeBytes: 0,
    parameterSize: contextLen ? `${Math.round(contextLen / 1024)}K ctx` : ownedBy || 'OpenAI',
    ...(contextLen && contextLen >= 512 ? { contextLength: Math.round(contextLen) } : {}),
    quantization: 'API',
    family: ownedBy || 'openai',
    isVision: rawVision || isVisionModelName(id),
    isReasoning: rawThinking || isReasoningModelName(id),
    ...(rawThinking ? { supportsThinking: true, thinkingCapability: TOGGLE_THINKING_CAPABILITY } : {}),
    isEmbedding: isLikelyEmbeddingModel(id, ownedBy),
    provider: 'openai',
  };
}

function buildOpenAiHeaders(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>
): { urlBase: string; headers: Record<string, string>; endpoint: string } {
  const cleanEndpoint = normalizeOpenAiEndpoint(settings.openaiEndpoint);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.transport === 'proxy') {
    headers['x-openai-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
    return { urlBase: '/api/openai', headers, endpoint: cleanEndpoint };
  }
  return { urlBase: cleanEndpoint, headers, endpoint: cleanEndpoint };
}

/**
 * Converts Foundry's internal wire messages (Ollama format) to OpenAI Chat Completions messages,
 * including multimodal `image_url` parts and assistant/tool call history.
 */
export function convertWireMessagesToOpenAi(
  wireMessages: OllamaWireMessage[]
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let syntheticToolCallSeq = 0;
  let pendingToolCallIds: string[] = [];

  for (const msg of wireMessages) {
    if (msg.role === 'tool') {
      const toolCallId = pendingToolCallIds.shift();
      if (!toolCallId) {
        // Preceding assistant turn used XML <tool_call> text instead of native tool_calls;
        // OpenAI-compatible servers reject orphan role:"tool" messages without a matching tool_call_id.
        out.push({
          role: 'user',
          content: `<tool_result>\n${msg.content || ''}\n</tool_result>`,
        });
        continue;
      }
      out.push({
        role: 'tool',
        tool_call_id: toolCallId,
        content: msg.content || '',
      });
      continue;
    }

    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      pendingToolCallIds = [];
      const mappedCalls = msg.tool_calls.map((tc) => {
        const id =
          typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : `call_${++syntheticToolCallSeq}`;
        pendingToolCallIds.push(id);
        const rawArgs =
          typeof tc.function.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc.function.arguments || {});
        return {
          id,
          type: 'function',
          ...(tc.thoughtSignature ? { thought_signature: tc.thoughtSignature } : {}),
          function: {
            name: tc.function.name,
            arguments: rawArgs,
          },
        };
      });
      out.push({
        role: 'assistant',
        content: msg.content || null,
        tool_calls: mappedCalls,
      });
      continue;
    }

    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) {
        parts.push({ type: 'text', text: msg.content });
      }
      for (const b64 of msg.images) {
        const dataUrl = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
        parts.push({
          type: 'image_url',
          image_url: { url: dataUrl },
        });
      }
      out.push({ role: 'user', content: parts });
      continue;
    }

    out.push({
      role: msg.role,
      content: msg.content || '',
    });
  }

  return out;
}

export async function checkOpenAiHealth(
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<OllamaHealthResult> {
  const cleanEndpoint = normalizeOpenAiEndpoint(endpoint);
  const { urlBase, headers } = buildOpenAiHeaders({
    transport,
    openaiEndpoint: cleanEndpoint,
  });
  const url = `${urlBase}/models`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: errText || `HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      data?: Record<string, unknown>[];
      models?: Record<string, unknown>[];
    };
    if (data.ok === false) {
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: data.error || 'OpenAI-compatible endpoint unavailable',
      };
    }
    const rawList = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.models)
      ? data.models
      : [];
    const models = rawList
      .map(mapRawOpenAiModel)
      .filter((m) => Boolean(m.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      ok: true,
      endpoint: cleanEndpoint,
      version: 'OpenAI-compatible',
      models,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      endpoint: cleanEndpoint,
      version: null,
      models: [],
      error: err instanceof Error ? err.message : 'OpenAI-compatible endpoint unreachable',
    };
  }
}

export interface OpenAiSseAccumulatedState {
  content: string;
  thinking: string;
  toolCallBuilders: Map<
    number,
    { id?: string; thoughtSignature?: string; name: string; arguments: string }
  >;
  finishReason?: string;
  promptTokens?: number;
  cachedPromptTokens?: number;
  cacheWriteTokens?: number;
  completionTokens?: number;
  predictedPerSecond?: number;
}

export function createOpenAiSseState(): OpenAiSseAccumulatedState {
  return {
    content: '',
    thinking: '',
    toolCallBuilders: new Map(),
  };
}

/**
 * Applies a single parsed OpenAI SSE JSON chunk (`data: {...}`) to the accumulator,
 * handling `delta.content`, `delta.reasoning_content` / `delta.reasoning`, incremental
 * `delta.tool_calls`, `usage`, and `finish_reason`.
 */
export function applyOpenAiSseChunk(
  state: OpenAiSseAccumulatedState,
  parsed: Record<string, unknown>
): { contentGrew: boolean; thinkingGrew: boolean; toolCallsGrew: boolean } {
  let contentGrew = false;
  let thinkingGrew = false;
  let toolCallsGrew = false;

  const usage = parsed.usage as Record<string, unknown> | undefined;
  if (usage && typeof usage === 'object') {
    if (typeof usage.prompt_tokens === 'number') state.promptTokens = usage.prompt_tokens;
    if (typeof usage.completion_tokens === 'number') {
      state.completionTokens = usage.completion_tokens;
    }
    const promptDetails = usage.prompt_tokens_details as Record<string, unknown> | undefined;
    if (typeof promptDetails?.cached_tokens === 'number' && promptDetails.cached_tokens > 0) {
      state.cachedPromptTokens = promptDetails.cached_tokens;
    } else if (
      typeof usage.cache_read_input_tokens === 'number' &&
      usage.cache_read_input_tokens > 0
    ) {
      state.cachedPromptTokens = usage.cache_read_input_tokens;
    }
    if (
      typeof usage.cache_creation_input_tokens === 'number' &&
      usage.cache_creation_input_tokens > 0
    ) {
      state.cacheWriteTokens = usage.cache_creation_input_tokens;
    }
  }

  // llama-server emits a `timings` object on final SSE chunks (with or without OpenAI `usage`)
  const timings = parsed.timings as Record<string, unknown> | undefined;
  if (timings && typeof timings === 'object') {
    if (typeof timings.prompt_n === 'number' && timings.prompt_n > 0 && state.promptTokens === undefined) {
      state.promptTokens = timings.prompt_n;
    }
    if (
      typeof timings.predicted_n === 'number' &&
      timings.predicted_n > 0 &&
      state.completionTokens === undefined
    ) {
      state.completionTokens = timings.predicted_n;
    }
    if (
      typeof timings.predicted_per_second === 'number' &&
      Number.isFinite(timings.predicted_per_second) &&
      timings.predicted_per_second > 0
    ) {
      state.predictedPerSecond = Number(timings.predicted_per_second.toFixed(1));
    }
    if (
      typeof timings.cache_n === 'number' &&
      timings.cache_n > 0 &&
      state.cachedPromptTokens === undefined
    ) {
      state.cachedPromptTokens = timings.cache_n;
    }
  }

  const choices = Array.isArray(parsed.choices)
    ? (parsed.choices as Array<Record<string, unknown>>)
    : [];
  const choice = choices[0];
  if (!choice) return { contentGrew, thinkingGrew, toolCallsGrew };

  if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
    state.finishReason = choice.finish_reason;
  }

  const delta = (choice.delta || choice.message) as Record<string, unknown> | undefined;
  if (!delta || typeof delta !== 'object') {
    return { contentGrew, thinkingGrew, toolCallsGrew };
  }

  const reasoningChunk =
    typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string'
      ? delta.reasoning
      : '';
  if (reasoningChunk) {
    state.thinking += reasoningChunk;
    thinkingGrew = true;
  }

  if (typeof delta.content === 'string' && delta.content) {
    state.content += delta.content;
    contentGrew = true;
  }

  if (Array.isArray(delta.tool_calls)) {
    for (let i = 0; i < delta.tool_calls.length; i++) {
      const tc = delta.tool_calls[i] as Record<string, unknown>;
      const index = typeof tc.index === 'number' ? tc.index : i;
      const fn = (tc.function || {}) as Record<string, unknown>;
      const existing = state.toolCallBuilders.get(index) || { name: '', arguments: '' };
      if (typeof tc.id === 'string' && tc.id.trim() && !existing.id) {
        existing.id = tc.id.trim();
      }
      if (typeof tc.thought_signature === 'string' && tc.thought_signature && !existing.thoughtSignature) {
        existing.thoughtSignature = tc.thought_signature;
      }
      if (typeof fn.name === 'string' && fn.name) {
        existing.name += fn.name;
        toolCallsGrew = true;
      }
      if (typeof fn.arguments === 'string' && fn.arguments) {
        existing.arguments += fn.arguments;
        toolCallsGrew = true;
      } else if (fn.arguments && typeof fn.arguments === 'object') {
        existing.arguments = JSON.stringify(fn.arguments);
        toolCallsGrew = true;
      }
      state.toolCallBuilders.set(index, existing);
    }
  }

  return { contentGrew, thinkingGrew, toolCallsGrew };
}

export function finalizeOpenAiToolCalls(state: OpenAiSseAccumulatedState): NativeToolCall[] {
  const sorted = Array.from(state.toolCallBuilders.entries()).sort((a, b) => a[0] - b[0]);
  return sorted
    .filter(([, b]) => b.name.trim().length > 0)
    .map(([, b]) => ({
      ...(b.id ? { id: b.id } : {}),
      ...(b.thoughtSignature ? { thoughtSignature: b.thoughtSignature } : {}),
      function: {
        name: b.name.trim(),
        arguments: b.arguments,
      },
    }));
}

export function isLlamaOrVllmSettings(
  settings: Pick<InferenceSettings, 'openaiPreset' | 'openaiEndpoint' | 'llamaCpp'>
): boolean {
  const llamaPort = settings.llamaCpp?.port;
  const endpointStr = settings.openaiEndpoint || '';
  return (
    settings.openaiPreset === 'llamacpp' ||
    settings.openaiPreset === 'vllm' ||
    endpointStr.includes(':8080') ||
    (typeof llamaPort === 'number' && llamaPort > 0 && endpointStr.includes(`:${llamaPort}`))
  );
}

/**
 * Computes optional OpenAI / llama.cpp / vLLM thinking request fields.
 * When `forceDisable` is true (e.g., thinking-budget cutoff retry or lightweight
 * background helpers like titles/follow-ups/compaction), suppresses thinking so
 * small token budgets are not consumed by hidden reasoning.
 */
export function buildOpenAiThinkingOverrides(params: {
  capability: ModelThinkingCapability;
  thinkEnabled: boolean;
  thinkingLevel?: InferenceSettings['thinkingLevel'];
  isLlamaOrVllm: boolean;
  forceDisable?: boolean;
}): Record<string, unknown> {
  const { capability, thinkEnabled, thinkingLevel, isLlamaOrVllm, forceDisable = false } = params;
  if (forceDisable) {
    if (capability.mode === 'levels') {
      const lowest = capability.levels[0] || 'low';
      return { reasoning_effort: lowest };
    }
    if (isLlamaOrVllm) {
      return { chat_template_kwargs: { enable_thinking: false } };
    }
    return {};
  }

  const reasoningEffort = resolveOpenAiReasoningEffort(capability, thinkEnabled, thinkingLevel);
  if (reasoningEffort) {
    return { reasoning_effort: reasoningEffort };
  }
  if (capability.mode === 'toggle' && isLlamaOrVllm) {
    return { chat_template_kwargs: { enable_thinking: thinkEnabled } };
  }
  return {};
}

export async function streamOpenAiWireTurn(params: {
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
  const { urlBase, headers } = buildOpenAiHeaders(settings);
  const url = settings.transport === 'proxy' ? `${urlBase}/chat` : `${urlBase}/chat/completions`;

  const thinkingCapability =
    getCachedOpenAiThinkingCapability(settings.openaiEndpoint, model) ??
    resolveModelThinkingCapability({ model });
  const isLlamaOrVllm = isLlamaOrVllmSettings(settings);

  const startedAt = performance.now();
  let ttftMs: number | undefined;
  const state = createOpenAiSseState();
  let learnedThinkingThisTurn = false;

  const buildStats = (): GenerationStats => {
    const durationMs = Math.round(performance.now() - startedAt);
    const evalCount = state.completionTokens;
    return {
      promptEvalCount: state.promptTokens,
      evalCount,
      ...(state.cachedPromptTokens ? { cachedPromptTokens: state.cachedPromptTokens } : {}),
      ...(state.cacheWriteTokens ? { cacheWriteTokens: state.cacheWriteTokens } : {}),
      tokPerSec:
        state.predictedPerSecond ??
        (evalCount && durationMs > 0 ? Number((evalCount / (durationMs / 1000)).toFixed(1)) : undefined),
      ttftMs,
      durationMs,
    };
  };

  const emitChunk = (isDone: boolean) => {
    if (!learnedThinkingThisTurn && state.thinking.length > 0) {
      learnedThinkingThisTurn = true;
      const existing = getCachedOpenAiThinkingCapability(settings.openaiEndpoint, model);
      if (!existing || existing.mode === 'none') {
        cacheOpenAiThinkingCapability(settings.openaiEndpoint, model, TOGGLE_THINKING_CAPABILITY);
      }
    }
    const stats = buildStats();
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

  const runPass = async (pass: {
    messages: OllamaWireMessage[];
    maxTokens: number;
    forceDisableThinking: boolean;
    budget: number | null;
  }): Promise<{ outcome: 'ok' | 'budget'; receivedDone: boolean }> => {
    const turnAbort = new AbortController();
    const onUserAbort = () => turnAbort.abort();
    if (signal.aborted) turnAbort.abort();
    else signal.addEventListener('abort', onUserAbort, { once: true });

    let cutByBudget = false;
    let receivedDone = false;

    const currentCapability =
      getCachedOpenAiThinkingCapability(settings.openaiEndpoint, model) ?? thinkingCapability;
    const thinkingOverrides = buildOpenAiThinkingOverrides({
      capability: currentCapability,
      thinkEnabled: settings.thinkEnabled !== false,
      thinkingLevel: settings.thinkingLevel,
      isLlamaOrVllm,
      forceDisable: pass.forceDisableThinking,
    });

    const body: Record<string, unknown> = {
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: convertWireMessagesToOpenAi(pass.messages),
      temperature: settings.temperature,
      top_p: settings.topP,
      max_tokens: pass.maxTokens,
      ...thinkingOverrides,
    };
    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    try {
      let res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: turnAbort.signal,
      });

      if (!res.ok && res.status === 400 && (body.stream_options || body.chat_template_kwargs || body.reasoning_effort)) {
        const errText = await res.text().catch(() => '');
        if (/stream_options|include_usage|chat_template_kwargs|reasoning_effort|unknown field|extra inputs/i.test(errText)) {
          const retryBody = { ...body };
          if (/stream_options|include_usage|unknown field|extra inputs/i.test(errText)) {
            delete retryBody.stream_options;
          }
          if (/chat_template_kwargs|unknown field|extra inputs/i.test(errText)) {
            delete retryBody.chat_template_kwargs;
          }
          if (/reasoning_effort|unknown field|extra inputs/i.test(errText)) {
            delete retryBody.reasoning_effort;
          }
          res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(retryBody),
            signal: turnAbort.signal,
          });
        } else {
          throw new Error(errText || `OpenAI-compatible endpoint returned ${res.status}`);
        }
      }

      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        throw new Error(errText || `OpenAI-compatible endpoint returned ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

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
            typeof errObj === 'string'
              ? errObj
              : String(errObj.message || JSON.stringify(errObj));
          throw new Error(msg);
        }
        const { contentGrew, thinkingGrew, toolCallsGrew } = applyOpenAiSseChunk(state, parsed);
        if ((contentGrew || thinkingGrew || toolCallsGrew) && ttftMs === undefined) {
          ttftMs = Math.round(performance.now() - startedAt);
        }
        emitChunk(false);

        if (
          pass.budget !== null &&
          state.content.length === 0 &&
          state.toolCallBuilders.size === 0 &&
          shouldCutThinking(state.thinking, pass.budget)
        ) {
          cutByBudget = true;
          turnAbort.abort();
        }
      };

      try {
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
      } catch (e) {
        if (cutByBudget && (e as Error)?.name === 'AbortError') {
          return { outcome: 'budget', receivedDone };
        }
        throw e;
      }
    } catch (e) {
      if (cutByBudget && (e as Error)?.name === 'AbortError') {
        return { outcome: 'budget', receivedDone };
      }
      throw e;
    } finally {
      signal.removeEventListener('abort', onUserAbort);
    }

    return { outcome: cutByBudget ? 'budget' : 'ok', receivedDone };
  };

  const thinkingBudget =
    settings.thinkEnabled !== false
      ? resolveThinkingBudget(settings.maxThinkingTokens, settings.maxTokens)
      : null;

  const first = await runPass({
    messages: wireMessages,
    maxTokens: settings.maxTokens,
    forceDisableThinking: false,
    budget: thinkingBudget,
  });

  let finalPass = first;
  if (
    first.outcome === 'budget' &&
    !signal.aborted &&
    !state.content &&
    state.toolCallBuilders.size === 0
  ) {
    const reserved = Math.max(1, settings.maxTokens - estimateTokens(state.thinking));
    finalPass = await runPass({
      messages: buildThinkCutoffRetryMessages(wireMessages, state.thinking),
      maxTokens: reserved,
      forceDisableThinking: true,
      budget: null,
    });
  }

  emitChunk(true);

  const stats = buildStats();
  let interruption: StreamInterruption | undefined;
  if (!signal.aborted && state.finishReason === 'length') {
    interruption = {
      kind: 'length',
      title: 'Response reached the max token limit',
      reason: `Generation stopped at max_tokens (${settings.maxTokens}).`,
    };
  } else if (
    !signal.aborted &&
    !finalPass.receivedDone &&
    !state.finishReason &&
    !state.content &&
    state.toolCallBuilders.size === 0
  ) {
    interruption = {
      kind: 'connection_closed',
      title: 'Stream ended unexpectedly',
      reason: 'The OpenAI-compatible server closed the connection before finishing.',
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

/**
 * Non-streaming OpenAI-compatible chat completion for lightweight tasks (titles, follow-ups, compaction).
 * Suppresses hidden thinking by default so small token limits are not exhausted on reasoning tokens.
 */
export async function completeOpenAiChat(params: {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  settings: InferenceSettings;
  temperature?: number;
  maxTokens?: number;
  disableThinking?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const {
    model,
    messages,
    settings,
    temperature = 0.25,
    maxTokens = 256,
    disableThinking = true,
    signal,
    fetchImpl,
  } = params;
  const fetchFn = fetchImpl || globalThis.fetch;
  const { urlBase, headers } = buildOpenAiHeaders(settings);
  const url = settings.transport === 'proxy' ? `${urlBase}/chat` : `${urlBase}/chat/completions`;

  const thinkingCapability =
    getCachedOpenAiThinkingCapability(settings.openaiEndpoint, model) ??
    resolveModelThinkingCapability({ model });
  const isLlamaOrVllm = isLlamaOrVllmSettings(settings);
  const thinkingOverrides = disableThinking
    ? buildOpenAiThinkingOverrides({
        capability: thinkingCapability,
        thinkEnabled: false,
        thinkingLevel: settings.thinkingLevel,
        isLlamaOrVllm,
        forceDisable: true,
      })
    : {};

  const body: Record<string, unknown> = {
    model,
    stream: false,
    messages,
    temperature,
    max_tokens: maxTokens,
    ...thinkingOverrides,
  };

  let res = await fetchFn(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(body),
  });

  if (!res.ok && res.status === 400 && (body.chat_template_kwargs || body.reasoning_effort)) {
    const retryBody = { ...body };
    delete retryBody.chat_template_kwargs;
    delete retryBody.reasoning_effort;
    res = await fetchFn(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify(retryBody),
    });
  }

  if (!res.ok) return '';
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return String(data?.choices?.[0]?.message?.content || '').trim();
}

export async function generateOpenAiEmbeddings(params: {
  model: string;
  inputs: string[];
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>;
  signal?: AbortSignal;
}): Promise<number[][]> {
  const { model, inputs, settings, signal } = params;
  if (inputs.length === 0) return [];
  const { urlBase, headers } = buildOpenAiHeaders(settings);
  const url = `${urlBase}/embeddings`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(
      settings.transport === 'proxy' ? { model, inputs } : { model, input: inputs }
    ),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(errText || `OpenAI-compatible embeddings failed (${res.status})`);
  }
  const data = (await res.json()) as {
    embeddings?: number[][];
    data?: Array<{ embedding?: number[] }>;
  };
  if (Array.isArray(data.embeddings)) return data.embeddings;
  if (Array.isArray(data.data)) {
    return data.data
      .map((item) => item.embedding)
      .filter((vec): vec is number[] => Array.isArray(vec));
  }
  return [];
}
