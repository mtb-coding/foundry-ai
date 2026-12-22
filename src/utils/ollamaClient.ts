import type {
  ChatMessage,
  GenerationStats,
  InferenceSettings,
  MemoryEntry,
  ModelThinkingCapability,
  OllamaModelInfo,
  RunningOllamaModel,
  StreamInterruption,
  WorkspaceFile,
} from '../types/harness';
import {
  buildHarnessSystemPrompt,
  buildHarnessTurnContext,
  estimateTokens,
  type HarnessPromptOptions,
} from './harnessParser';
import {
  buildCompactionPrompt,
  buildExtractiveCompactionSummary,
  sliceActiveMessagesForModel,
} from './contextCompaction';
import { isLikelyEmbeddingModel } from './embeddings';
import { foundryAuthHeaders } from './foundryAuth';
import { formatUserMessageWithQuotes } from './messageQuotes';
import { buildAssistantAttachmentsWireSummary } from './chatAttachments';
import { classifyOllamaDoneReason } from './streamInterruption';
import {
  hasMultiLevelThinkingTemplate,
  resolveModelThinkingCapability,
  resolveOllamaThinkParam,
  type OllamaThinkWireValue,
} from './thinkingLevels';
import {
  buildChatTitlePrompt,
  buildFallbackChatTitle,
  CHAT_TITLE_SYSTEM_PROMPT,
  sanitizeGeneratedChatTitle,
} from './chatTitle';
import {
  buildFallbackFollowUps,
  buildFollowUpPrompt,
  FOLLOW_UPS_SYSTEM_PROMPT,
  parseFollowUpSuggestions,
} from './followUps';
import {
  MEMORY_EXTRACTION_SYSTEM_PROMPT,
  parseImportedMemories,
  parseModelMemoryExtractionResponse,
  type ParsedImportedMemory,
} from './memoryImport';
import {
  applyInlineEditReplacement,
  buildDemoInlineEditReplacement,
  buildInlineEditSystemPrompt,
  buildInlineEditUserPrompt,
  extractInlineEditReplacement,
  type StudioInlineEditResult,
  type StudioSelectionRange,
} from './studioInlineEdit';
import {
  checkOpenAiHealth,
  completeOpenAiChat,
  generateOpenAiEmbeddings,
  streamOpenAiWireTurn,
} from './openaiClient';
import {
  checkCloudHealth,
  completeCloudChat,
  generateCloudEmbeddings,
  streamCloudWireTurn,
} from './cloudClient';
import { resolveEffectiveProvider, resolveRoutedModel } from './modelRouting';

export interface OllamaHealthResult {
  ok: boolean;
  endpoint: string;
  version: string | null;
  models: OllamaModelInfo[];
  error?: string;
}

export interface NativeToolCall {
  index?: number;
  id?: string;
  thoughtSignature?: string;
  function: {
    name: string;
    arguments: Record<string, unknown> | string;
  };
}

function isCompleteJsonObjectString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  } catch {
    return false;
  }
}

/**
 * Merges incoming streamed `message.tool_calls` chunks into the accumulated array
 * without duplicating entries when a backend sends incremental string argument deltas.
 */
export function mergeIncomingOllamaToolCalls(
  existing: NativeToolCall[],
  incoming: NativeToolCall[]
): NativeToolCall[] {
  if (incoming.length === 0) return existing;
  const next = existing.map((call) => ({
    ...call,
    function: {
      ...call.function,
      arguments:
        call.function.arguments && typeof call.function.arguments === 'object'
          ? { ...call.function.arguments }
          : call.function.arguments,
    },
  }));

  for (const inc of incoming) {
    const incFn = inc.function || { name: '', arguments: '' };
    const incName = typeof incFn.name === 'string' ? incFn.name : '';
    const incArgs = incFn.arguments;

    let targetIdx = -1;
    if (typeof inc.index === 'number' && Number.isInteger(inc.index) && inc.index >= 0) {
      targetIdx = next.findIndex((c, idx) => (typeof c.index === 'number' ? c.index === inc.index : idx === inc.index));
    }
    if (targetIdx < 0 && typeof inc.id === 'string' && inc.id.trim()) {
      targetIdx = next.findIndex((c) => typeof c.id === 'string' && c.id === inc.id);
    }
    if (targetIdx < 0 && !incName.trim() && next.length > 0) {
      targetIdx = next.length - 1;
    }
    if (
      targetIdx < 0 &&
      next.length > 0 &&
      incName.trim() &&
      next[next.length - 1].function.name === incName &&
      typeof next[next.length - 1].function.arguments === 'string' &&
      typeof incArgs === 'string' &&
      !isCompleteJsonObjectString(next[next.length - 1].function.arguments as string)
    ) {
      targetIdx = next.length - 1;
    }

    if (targetIdx >= 0) {
      const target = next[targetIdx];
      if (typeof inc.index === 'number') target.index = inc.index;
      if (typeof inc.id === 'string' && inc.id.trim()) target.id = inc.id;
      if (typeof inc.thoughtSignature === 'string' && inc.thoughtSignature.trim()) {
        target.thoughtSignature = inc.thoughtSignature;
      }
      if (!target.function.name && incName.trim()) {
        target.function.name = incName;
      }
      if (typeof incArgs === 'string') {
        if (typeof target.function.arguments === 'string') {
          target.function.arguments += incArgs;
        } else if (
          !target.function.arguments ||
          Object.keys(target.function.arguments).length === 0
        ) {
          target.function.arguments = incArgs;
        }
      } else if (incArgs && typeof incArgs === 'object') {
        target.function.arguments = { ...incArgs };
      }
    } else {
      next.push({
        ...(typeof inc.index === 'number' ? { index: inc.index } : {}),
        ...(inc.id ? { id: inc.id } : {}),
        ...(inc.thoughtSignature ? { thoughtSignature: inc.thoughtSignature } : {}),
        function: {
          name: incName,
          arguments:
            incArgs && typeof incArgs === 'object' ? { ...incArgs } : (incArgs ?? ''),
        },
      });
    }
  }

  return next;
}

export interface OllamaWireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: NativeToolCall[];
  tool_name?: string;
  tool_call_id?: string;
}

export interface OllamaCachePrefix {
  wireMessages: OllamaWireMessage[];
  tools?: unknown[];
}

interface RawOllamaTag {
  name: string;
  size?: number;
  modified_at?: string;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
  };
}

export function mapRawOllamaModel(raw: RawOllamaTag): OllamaModelInfo {
  const family = raw.details?.family || 'llama';
  return {
    name: raw.name,
    sizeBytes: raw.size || 0,
    parameterSize: raw.details?.parameter_size || 'Unknown',
    quantization: raw.details?.quantization_level || 'Default',
    family,
    modifiedAt: raw.modified_at,
    isVision: isVisionModelName(raw.name),
    isReasoning: isReasoningModelName(raw.name),
    isEmbedding: isLikelyEmbeddingModel(raw.name, family),
  };
}

function getCleanEndpoint(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434';
}

export function isVisionModelName(name: string): boolean {
  const lower = name.toLowerCase();
  if (/^gemma-?3:1b\b/.test(lower)) return false;
  return /llava|bakllava|vision|[-_]vl\b|\bvl\b|qwen[23](?:\.\d+)?-?vl|qwen3\.5\b|qwen(?:2\.5|3)-?omni|qvq|gemma-?[34]|llama4|llama-4|mistral-small3|pixtral|minicpm-v|moondream|molmo|internvl|cogvlm|kimi-vl|kimi-k2\.5|glm-?4(?:\.\d+)?v\b|phi-?4-multimodal|smolvlm|gemini-[234]|gpt-4o|gpt-4\.1|gpt-5|o4-mini|claude-3|claude-sonnet-4|claude-opus-4/.test(
    lower
  );
}

export function isReasoningModelName(name: string): boolean {
  return resolveModelThinkingCapability({ model: name }).mode !== 'none';
}

export interface ChatDeltaState {
  content: string;
  thinking: string;
}

export interface StreamThinkingMeta {
  thinking?: string;
  isThinking: boolean;
  toolCalls?: NativeToolCall[];
  /** True when tokens stopped arriving mid-stream while Ollama buffers a native tool call. */
  bufferingToolCall?: boolean;
}

const thinkingSupportCache = new Map<string, boolean>();
const thinkingCapabilityCache = new Map<string, ModelThinkingCapability>();
const visionSupportCache = new Map<string, boolean>();
const showMissCache = new Map<string, number>();
const SHOW_MISS_CACHE_TTL_MS = 60_000;

function modelCapCacheKey(endpoint: string, transport: string, model: string): string {
  return `${transport}::${getCleanEndpoint(endpoint)}::${model}`;
}

export function clearThinkingSupportCache(): void {
  thinkingSupportCache.clear();
  thinkingCapabilityCache.clear();
  visionSupportCache.clear();
  showMissCache.clear();
}

export function peekThinkingSupport(
  model: string,
  endpoint: string,
  transport: string
): boolean | undefined {
  return thinkingSupportCache.get(modelCapCacheKey(endpoint, transport, model));
}

export function peekThinkingCapability(
  model: string,
  endpoint: string,
  transport: string
): ModelThinkingCapability | undefined {
  return thinkingCapabilityCache.get(modelCapCacheKey(endpoint, transport, model));
}

export function peekVisionSupport(
  model: string,
  endpoint: string,
  transport: string
): boolean | undefined {
  return visionSupportCache.get(modelCapCacheKey(endpoint, transport, model));
}

/** Returns true/false when `capabilities` is present, otherwise null. */
export function supportsThinkingFromShow(payload: unknown): boolean | null {
  if (!payload || typeof payload !== 'object') return null;
  const caps = (payload as { capabilities?: unknown }).capabilities;
  if (!Array.isArray(caps)) return null;
  return caps.some((cap) => String(cap).toLowerCase() === 'thinking');
}

/** Returns true/false when `capabilities` or vision metadata is present in `/api/show`, otherwise null. */
export function supportsVisionFromShow(payload: unknown): boolean | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as {
    capabilities?: unknown;
    model_info?: Record<string, unknown>;
    projector_info?: unknown;
  };
  const caps = Array.isArray(record.capabilities) ? record.capabilities : null;
  if (caps && caps.some((cap) => String(cap).toLowerCase() === 'vision')) {
    return true;
  }
  if (
    record.projector_info &&
    typeof record.projector_info === 'object' &&
    Object.keys(record.projector_info as Record<string, unknown>).length > 0
  ) {
    return true;
  }
  if (record.model_info && typeof record.model_info === 'object') {
    const keys = Object.keys(record.model_info);
    if (keys.some((k) => /\.vision\.|^clip\.|^mmproj\./i.test(k))) {
      return true;
    }
  }
  if (caps) {
    return false;
  }
  return null;
}

export function thinkRequestValue(
  model: string,
  settings: Pick<InferenceSettings, 'thinkEnabled' | 'endpoint' | 'transport'> &
    Partial<Pick<InferenceSettings, 'thinkingLevel'>>
): OllamaThinkWireValue {
  const cachedCap = peekThinkingCapability(model, settings.endpoint, settings.transport);
  const cachedBool = peekThinkingSupport(model, settings.endpoint, settings.transport);
  const capability =
    cachedCap ??
    resolveModelThinkingCapability({
      model,
      showSupportsThinking: cachedBool ?? null,
    });
  return resolveOllamaThinkParam(capability, settings.thinkEnabled !== false, settings.thinkingLevel);
}


export const THINKING_ANSWER_RESERVE_RATIO = 0.25;
export const THINKING_ANSWER_RESERVE_MIN = 256;

/** Caps thinking so it cannot consume the entire num_predict budget. 0 means unlimited up to that cap. */
export function resolveThinkingBudget(maxThinkingTokens: number, maxTokens: number): number {
  const output = Math.max(1, maxTokens || 1);
  const reserve = Math.min(
    Math.max(THINKING_ANSWER_RESERVE_MIN, Math.floor(output * THINKING_ANSWER_RESERVE_RATIO)),
    output - 1
  );
  const hardCap = Math.max(1, output - reserve);
  if (!maxThinkingTokens || maxThinkingTokens <= 0) return hardCap;
  return Math.min(maxThinkingTokens, hardCap);
}

export function shouldCutThinking(thinkingText: string, budget: number): boolean {
  return Boolean(thinkingText) && estimateTokens(thinkingText) >= budget;
}

export function buildThinkCutoffRetryMessages(
  wireMessages: OllamaWireMessage[],
  thinking: string
): OllamaWireMessage[] {
  const trimmed = thinking.trim();
  if (!trimmed) return [...wireMessages];
  return [
    ...wireMessages,
    {
      role: 'user',
      content: `<thinking_so_far>\n${trimmed}\n</thinking_so_far>`,
    },
  ];
}

export function accumulateChatDeltas(
  prev: ChatDeltaState,
  message: { content?: string; thinking?: string } | undefined
): ChatDeltaState & { isThinking: boolean } {
  const content = prev.content + (message?.content || '');
  const thinking = prev.thinking + (message?.thinking || '');
  return {
    content,
    thinking,
    isThinking: thinking.length > 0 && content.length === 0,
  };
}

export async function resolveModelCapabilities(params: {
  model: string;
  endpoint: string;
  transport: 'proxy' | 'direct';
  provider?: 'ollama' | 'cloud' | 'openai';
}): Promise<{ thinking: boolean; vision: boolean; thinkingCapability: ModelThinkingCapability }> {
  const { model, endpoint, transport, provider = 'ollama' } = params;
  if (provider === 'openai' || provider === 'cloud') {
    const thinkingCapability = resolveModelThinkingCapability({ model });
    return {
      thinking: thinkingCapability.mode !== 'none',
      vision: isVisionModelName(model),
      thinkingCapability,
    };
  }
  const key = modelCapCacheKey(endpoint, transport, model);
  const cachedThinking = thinkingSupportCache.get(key);
  const cachedCapability = thinkingCapabilityCache.get(key);
  const cachedVision = visionSupportCache.get(key);
  if (cachedThinking !== undefined && cachedCapability !== undefined && cachedVision !== undefined) {
    return {
      thinking: cachedThinking,
      vision: cachedVision,
      thinkingCapability: cachedCapability,
    };
  }

  const missedAt = showMissCache.get(key);
  if (missedAt !== undefined && Date.now() - missedAt < SHOW_MISS_CACHE_TTL_MS) {
    const fallbackCapability =
      cachedCapability ??
      resolveModelThinkingCapability({
        model,
        showSupportsThinking: cachedThinking ?? null,
      });
    return {
      thinking: fallbackCapability.mode !== 'none',
      vision: cachedVision ?? isVisionModelName(model),
      thinkingCapability: fallbackCapability,
    };
  }

  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/show' : `${cleanEndpoint}/api/show`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, name: model }),
    });
    if (res.ok) {
      showMissCache.delete(key);
      const data = await res.json();
      const thinkingFromShow = supportsThinkingFromShow(data);
      const multiLevelFromTemplate = hasMultiLevelThinkingTemplate(data);
      const visionFromShow = supportsVisionFromShow(data);
      const thinkingCapability = resolveModelThinkingCapability({
        model,
        showSupportsThinking: thinkingFromShow,
        showHasMultiLevelTemplate: multiLevelFromTemplate,
      });
      const thinking = thinkingCapability.mode !== 'none';
      const vision = visionFromShow ?? isVisionModelName(model);
      if (thinkingFromShow !== null || multiLevelFromTemplate) {
        thinkingSupportCache.set(key, thinking);
        thinkingCapabilityCache.set(key, thinkingCapability);
      }
      if (visionFromShow !== null) {
        visionSupportCache.set(key, visionFromShow);
      }
      return { thinking, vision, thinkingCapability };
    }
    showMissCache.set(key, Date.now());
  } catch {
    // Fall back to model-name heuristics when /api/show is unavailable.
    showMissCache.set(key, Date.now());
  }

  const fallbackCapability =
    cachedCapability ??
    resolveModelThinkingCapability({
      model,
      showSupportsThinking: cachedThinking ?? null,
    });
  return {
    thinking: fallbackCapability.mode !== 'none',
    vision: cachedVision ?? isVisionModelName(model),
    thinkingCapability: fallbackCapability,
  };
}

export async function resolveModelThinkingSupport(params: {
  model: string;
  endpoint: string;
  transport: 'proxy' | 'direct';
  provider?: 'ollama' | 'cloud' | 'openai';
}): Promise<boolean> {
  const caps = await resolveModelCapabilities(params);
  return caps.thinking;
}

export async function resolveModelVisionSupport(params: {
  model: string;
  endpoint: string;
  transport: 'proxy' | 'direct';
  provider?: 'ollama' | 'cloud' | 'openai';
}): Promise<boolean> {
  const caps = await resolveModelCapabilities(params);
  return caps.vision;
}

export async function checkProviderHealth(
  settings: Pick<
    InferenceSettings,
    | 'provider'
    | 'cloudProvidersEnabled'
    | 'endpoint'
    | 'transport'
    | 'openaiEndpoint'
    | 'cloudProvider'
    | 'cloudCustomEndpoint'
    | 'cloudCustomModel'
  >
): Promise<OllamaHealthResult> {
  const effective = resolveEffectiveProvider(settings);
  if (effective === 'cloud') {
    return checkCloudHealth(settings);
  }
  if (effective === 'openai') {
    return checkOpenAiHealth(
      settings.openaiEndpoint || 'http://127.0.0.1:1234/v1',
      settings.transport
    );
  }
  return checkOllamaHealth(settings.endpoint, settings.transport);
}

export async function checkOllamaHealth(
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<OllamaHealthResult> {
  const cleanEndpoint = getCleanEndpoint(endpoint);

  if (transport === 'proxy') {
    try {
      const res = await fetch('/api/ollama/health', {
        headers: { 'x-ollama-url': cleanEndpoint, ...foundryAuthHeaders() },
      });
      const data = await res.json();
      return {
        ok: Boolean(data.ok),
        endpoint: data.endpoint || cleanEndpoint,
        version: data.version || null,
        models: Array.isArray(data.models) ? data.models.map(mapRawOllamaModel) : [],
        error: data.error,
      };
    } catch (err) {
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: err instanceof Error ? err.message : 'Proxy unreachable',
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const [tagsRes, versionRes] = await Promise.all([
      fetch(`${cleanEndpoint}/api/tags`, { signal: controller.signal }),
      fetch(`${cleanEndpoint}/api/version`, { signal: controller.signal }).catch(() => null),
    ]);
    clearTimeout(timer);

    if (!tagsRes.ok) {
      return {
        ok: false,
        endpoint: cleanEndpoint,
        version: null,
        models: [],
        error: `HTTP ${tagsRes.status}`,
      };
    }
    const tagsData = await tagsRes.json();
    const versionData = versionRes && versionRes.ok ? await versionRes.json() : null;
    return {
      ok: true,
      endpoint: cleanEndpoint,
      version: versionData?.version || null,
      models: Array.isArray(tagsData.models) ? tagsData.models.map(mapRawOllamaModel) : [],
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      endpoint: cleanEndpoint,
      version: null,
      models: [],
      error:
        err instanceof Error
          ? `${err.message} (if running locally, enable OLLAMA_ORIGINS="*" or switch to Server Proxy)`
          : 'Connection refused',
    };
  }
}

export async function fetchRunningModels(
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<RunningOllamaModel[]> {
  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/ps' : `${cleanEndpoint}/api/ps`;
  const headers: Record<string, string> = {};
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data.models) ? data.models : [];
    return list.map((m: Record<string, unknown>) => ({
      name: String(m.name || m.model || ''),
      sizeBytes: Number(m.size || 0),
      sizeVramBytes: Number(m.size_vram || 0),
      expiresAt: typeof m.expires_at === 'string' ? m.expires_at : undefined,
      digest: typeof m.digest === 'string' ? m.digest : undefined,
    }));
  } catch {
    return [];
  }
}

export async function unloadOllamaModel(
  modelName: string,
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<boolean> {
  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/unload' : `${cleanEndpoint}/api/generate`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: modelName, keep_alive: 0 }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteOllamaModel(
  modelName: string,
  endpoint: string,
  transport: 'proxy' | 'direct'
): Promise<boolean> {
  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/delete' : `${cleanEndpoint}/api/delete`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  try {
    const res = await fetch(url, {
      method: transport === 'proxy' ? 'POST' : 'DELETE',
      headers,
      body: JSON.stringify({ name: modelName }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function generateProviderEmbeddings(params: {
  model: string;
  inputs: string[];
  settings: Pick<
    InferenceSettings,
    | 'provider'
    | 'cloudProvidersEnabled'
    | 'endpoint'
    | 'transport'
    | 'openaiEndpoint'
    | 'cloudProvider'
    | 'cloudCustomEndpoint'
  >;
  signal?: AbortSignal;
}): Promise<number[][]> {
  const { model, inputs, settings, signal } = params;
  const effective = resolveEffectiveProvider(settings);
  if (effective === 'cloud') {
    return generateCloudEmbeddings({ model, inputs, settings, signal });
  }
  if (effective === 'openai') {
    return generateOpenAiEmbeddings({ model, inputs, settings, signal });
  }
  return generateOllamaEmbeddings({
    model,
    inputs,
    endpoint: settings.endpoint,
    transport: settings.transport,
    signal,
  });
}

export async function generateOllamaEmbeddings(params: {
  model: string;
  inputs: string[];
  endpoint: string;
  transport: 'proxy' | 'direct';
  signal?: AbortSignal;
}): Promise<number[][]> {
  const { model, inputs, endpoint, transport, signal } = params;
  if (inputs.length === 0) return [];

  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/embed' : `${cleanEndpoint}/api/embed`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, input: inputs }),
    signal,
  });

  if (res.status === 404) {
    // Fallback to legacy /api/embeddings for older Ollama versions
    const legacyUrl =
      transport === 'proxy' ? '/api/ollama/embeddings' : `${cleanEndpoint}/api/embeddings`;
    const vectors: number[][] = [];
    for (const prompt of inputs) {
      const legacyRes = await fetch(legacyUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, prompt }),
        signal,
      });
      if (!legacyRes.ok) {
        const errText = await legacyRes.text().catch(() => `HTTP ${legacyRes.status}`);
        throw new Error(errText || `Embedding failed (${legacyRes.status})`);
      }
      const legacyData = (await legacyRes.json()) as { embedding?: number[] };
      if (!Array.isArray(legacyData.embedding)) {
        throw new Error('Ollama returned invalid embedding vector.');
      }
      vectors.push(legacyData.embedding);
    }
    return vectors;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(errText || `Embedding failed (${res.status})`);
  }

  const data = (await res.json()) as { embeddings?: number[][]; embedding?: number[] };
  if (Array.isArray(data.embeddings)) {
    return data.embeddings;
  }
  if (Array.isArray(data.embedding)) {
    return [data.embedding];
  }
  throw new Error('Ollama /api/embed response did not contain embeddings.');
}

function formatActiveChatMessagesToWire(
  messages: ChatMessage[],
  compactedMessageCount = 0
): OllamaWireMessage[] {
  const formatted: OllamaWireMessage[] = [];
  const activeMessages = sliceActiveMessagesForModel(messages, compactedMessageCount);

  for (const msg of activeMessages) {
    if (msg.role === 'system') continue;
    let content =
      msg.role === 'user' && msg.quotes && msg.quotes.length > 0
        ? formatUserMessageWithQuotes(msg.content, msg.quotes)
        : msg.content;
    const images: string[] = [];

    if (msg.attachments && msg.attachments.length > 0) {
      if (msg.role === 'assistant') {
        const summary = buildAssistantAttachmentsWireSummary(msg.attachments);
        if (summary) {
          content = content ? `${content}\n\n${summary}` : summary;
        }
      } else {
        const textAttachments = msg.attachments.filter(
          (a) => a.kind === 'text' && a.textContent !== undefined
        );
        if (textAttachments.length > 0) {
          const block = textAttachments
            .map((a) => `<attached_file name="${a.name}">\n${a.textContent}\n</attached_file>`)
            .join('\n\n');
          content = `${content}\n\n${block}`;
        }
        for (const att of msg.attachments) {
          if (att.kind === 'image' && att.base64) {
            images.push(att.base64);
          }
        }
      }
    }

    formatted.push({
      role: msg.role,
      content,
      ...(images.length > 0 ? { images } : {}),
    });
  }

  return formatted;
}

export function buildOllamaMessagesPayload(
  messages: ChatMessage[],
  settings: InferenceSettings,
  workspaceFiles: Record<string, WorkspaceFile>,
  ragContextBlock?: string,
  promptOptions?: HarnessPromptOptions,
  compactedMessageCount = 0
): OllamaWireMessage[] {
  const baseSystem = buildHarnessSystemPrompt(
    settings.systemPreset,
    settings.customSystemPrompt,
    workspaceFiles,
    settings.agentMode,
    promptOptions
  );

  // Keep `messages[0]` strictly constant for KV-cache prefix reuse across turns.
  const formatted: OllamaWireMessage[] = [
    { role: 'system', content: baseSystem },
    ...formatActiveChatMessagesToWire(messages, compactedMessageCount),
  ];

  // Attach ephemeral per-turn context (RAG hits, /slug skills, overflow memories,
  // and non-agent runtime context) to the latest user message rather than `messages[0]`.
  const lastMsg = formatted[formatted.length - 1];
  if (lastMsg && lastMsg.role === 'user') {
    const turnContext = buildHarnessTurnContext(
      workspaceFiles,
      settings.agentMode,
      promptOptions,
      ragContextBlock
    );
    if (turnContext) {
      lastMsg.content = lastMsg.content ? `${lastMsg.content}\n\n${turnContext}` : turnContext;
    }
  }

  return formatted;
}

/**
 * Builds the clean post-turn conversation prefix (`[system, ...activeHistory, assistant]`)
 * without ephemeral per-turn user context so background follow-up and title requests can
 * reuse and preserve the exact KV-cache prefix that the user's next turn will start with.
 */
export function buildPostTurnCachePrefix(params: {
  systemContent: string;
  messages: ChatMessage[];
  assistantReply: string;
  compactedMessageCount?: number;
  tools?: unknown[];
}): OllamaCachePrefix {
  const { systemContent, messages, assistantReply, compactedMessageCount = 0, tools } = params;
  const wireMessages: OllamaWireMessage[] = [
    { role: 'system', content: systemContent },
    ...formatActiveChatMessagesToWire(messages, compactedMessageCount),
    { role: 'assistant', content: assistantReply },
  ];
  return {
    wireMessages,
    ...(tools && tools.length > 0 ? { tools } : {}),
  };
}

export async function streamOllamaWireTurn(params: {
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
  const effectiveProvider = resolveEffectiveProvider(params.settings);
  if (effectiveProvider === 'cloud') {
    return streamCloudWireTurn(params);
  }
  if (effectiveProvider === 'openai') {
    return streamOpenAiWireTurn(params);
  }
  const { model, wireMessages, settings, tools, signal, onChunk } = params;
  const cleanEndpoint = getCleanEndpoint(settings.endpoint);
  const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  const startedAt = performance.now();
  let ttftMs: number | undefined;
  let deltas: ChatDeltaState = { content: '', thinking: '' };
  let toolCalls: NativeToolCall[] = [];
  let finalStats: GenerationStats = {};

  const runPass = async (pass: {
    messages: OllamaWireMessage[];
    think: OllamaThinkWireValue;
    numPredict: number;
    budget: number | null;
  }): Promise<{ outcome: 'ok' | 'budget'; receivedDone: boolean; doneReason?: string }> => {
    const body: Record<string, unknown> = {
      model,
      stream: true,
      messages: pass.messages,
      options: {
        temperature: settings.temperature,
        top_p: settings.topP,
        top_k: settings.topK,
        num_ctx: settings.numCtx,
        num_predict: pass.numPredict,
      },
    };
    if (pass.think !== undefined) {
      body.think = pass.think;
    }
    if (tools && tools.length > 0) {
      body.tools = tools;
    }

    const turnAbort = new AbortController();
    const onUserAbort = () => turnAbort.abort();
    if (signal.aborted) {
      turnAbort.abort();
    } else {
      signal.addEventListener('abort', onUserAbort, { once: true });
    }

    let cutByBudget = false;
    let receivedDone = false;
    let doneReason: string | undefined;
    const hasToolsEnabled = Boolean(tools && tools.length > 0);
    let bufferingToolCall = false;
    let bufferingTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTokenChunkAt: number | null = null;
    let avgChunkGapMs = 80;

    const clearBufferingTimer = () => {
      if (bufferingTimer !== null) {
        clearTimeout(bufferingTimer);
        bufferingTimer = null;
      }
    };

    const scheduleBufferingCheck = () => {
      clearBufferingTimer();
      if (
        !hasToolsEnabled ||
        receivedDone ||
        turnAbort.signal.aborted ||
        toolCalls.length > 0 ||
        (deltas.thinking.length === 0 && deltas.content.length === 0)
      ) {
        return;
      }
      // Ollama's server-side tool parser buffers native tool_calls silently until the closing tag.
      // Once tokens have been streaming and suddenly go silent well beyond the observed inter-token
      // cadence, surface a live tool-call-in-progress state so the UI never looks frozen.
      const thresholdMs = Math.max(850, Math.min(2500, Math.round(avgChunkGapMs * 6)));
      bufferingTimer = setTimeout(() => {
        bufferingTimer = null;
        if (receivedDone || turnAbort.signal.aborted || toolCalls.length > 0) return;
        bufferingToolCall = true;
        onChunk(deltas.content, finalStats, {
          thinking: deltas.thinking || undefined,
          isThinking: false,
          toolCalls: undefined,
          bufferingToolCall: true,
        });
      }, thresholdMs);
    };

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: turnAbort.signal,
      });

      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => `HTTP ${res.status}`);
        throw new Error(errText || `Ollama returned ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const consumeLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const parsed = JSON.parse(trimmed);
        if (parsed.error) {
          throw new Error(parsed.error);
        }
        const incomingToolCalls =
          Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length > 0
            ? (parsed.message.tool_calls as NativeToolCall[])
            : [];
        const next = accumulateChatDeltas(deltas, parsed.message);
        const contentGrew = next.content !== deltas.content;
        const thinkingGrew = next.thinking !== deltas.thinking;
        if ((contentGrew || thinkingGrew || incomingToolCalls.length > 0) && ttftMs === undefined) {
          ttftMs = Math.round(performance.now() - startedAt);
        }
        if (contentGrew || thinkingGrew) {
          const nowTs = performance.now();
          if (lastTokenChunkAt !== null) {
            const gap = nowTs - lastTokenChunkAt;
            if (gap > 0 && gap < 3000) {
              avgChunkGapMs = avgChunkGapMs * 0.7 + gap * 0.3;
            }
          }
          lastTokenChunkAt = nowTs;
          bufferingToolCall = false;
        }
        deltas = next;
        if (incomingToolCalls.length > 0) {
          toolCalls = mergeIncomingOllamaToolCalls(toolCalls, incomingToolCalls);
          bufferingToolCall = false;
          clearBufferingTimer();
        }
        if (parsed.done) {
          receivedDone = true;
          bufferingToolCall = false;
          clearBufferingTimer();
          if (typeof parsed.done_reason === 'string' && parsed.done_reason.trim()) {
            doneReason = parsed.done_reason.trim();
          }
          const evalCount = parsed.eval_count as number | undefined;
          const evalDuration = parsed.eval_duration as number | undefined;
          const promptEvalCount = parsed.prompt_eval_count as number | undefined;
          const tokPerSec =
            evalCount && evalDuration && evalDuration > 0
              ? Number((evalCount / (evalDuration / 1e9)).toFixed(1))
              : undefined;
          const prevEval = finalStats.evalCount || 0;
          const prevPrompt = finalStats.promptEvalCount || 0;
          finalStats = {
            evalCount: evalCount !== undefined || prevEval ? (evalCount || 0) + prevEval : undefined,
            promptEvalCount:
              promptEvalCount !== undefined || prevPrompt
                ? (promptEvalCount || 0) + prevPrompt
                : undefined,
            tokPerSec,
            ttftMs,
            durationMs: Math.round(performance.now() - startedAt),
          };
        } else if (
          hasToolsEnabled &&
          deltas.thinking.length > 0 &&
          deltas.content.length === 0 &&
          toolCalls.length === 0 &&
          !thinkingGrew &&
          !contentGrew
        ) {
          // Empty post-thinking boundary chunk emitted by Ollama before buffering a native tool call.
          bufferingToolCall = true;
          clearBufferingTimer();
        }

        const isThinkingNow =
          deltas.thinking.length > 0 &&
          deltas.content.length === 0 &&
          toolCalls.length === 0 &&
          !bufferingToolCall &&
          !parsed.done;

        onChunk(deltas.content, finalStats, {
          thinking: deltas.thinking || undefined,
          isThinking: isThinkingNow,
          toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined,
          ...(bufferingToolCall ? { bufferingToolCall: true } : {}),
        });

        if (!parsed.done && toolCalls.length === 0 && (contentGrew || thinkingGrew)) {
          scheduleBufferingCheck();
        }

        if (
          pass.budget !== null &&
          deltas.content.length === 0 &&
          shouldCutThinking(deltas.thinking, pass.budget)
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
              consumeLine(line);
            } catch (e) {
              if (e instanceof SyntaxError) continue;
              throw e;
            }
          }
        }
        if (buffer.trim()) {
          try {
            consumeLine(buffer);
          } catch (e) {
            if (!(e instanceof SyntaxError)) throw e;
          }
        }
      } catch (e) {
        if (cutByBudget && (e as Error)?.name === 'AbortError') {
          return { outcome: 'budget', receivedDone, doneReason };
        }
        throw e;
      }
    } catch (e) {
      if (cutByBudget && (e as Error)?.name === 'AbortError') {
        return { outcome: 'budget', receivedDone, doneReason };
      }
      throw e;
    } finally {
      clearBufferingTimer();
      signal.removeEventListener('abort', onUserAbort);
    }

    return { outcome: cutByBudget ? 'budget' : 'ok', receivedDone, doneReason };
  };

  const thinkValue = thinkRequestValue(model, settings);
  const isThinkingRequested = thinkValue === true || typeof thinkValue === 'string';
  const thinkingBudget = isThinkingRequested
    ? resolveThinkingBudget(settings.maxThinkingTokens, settings.maxTokens)
    : null;

  const first = await runPass({
    messages: wireMessages,
    think: thinkValue,
    numPredict: settings.maxTokens,
    budget: thinkingBudget,
  });

  let finalPass = first;
  if (first.outcome === 'budget' && !signal.aborted && !deltas.content) {
    const reserved = Math.max(1, settings.maxTokens - estimateTokens(deltas.thinking));
    finalPass = await runPass({
      messages: buildThinkCutoffRetryMessages(wireMessages, deltas.thinking),
      // Multi-level models like gpt-oss do not accept `think: false`; fall back to lowest effort.
      think: typeof thinkValue === 'string' ? 'low' : false,
      numPredict: reserved,
      budget: null,
    });
    onChunk(deltas.content, finalStats, {
      thinking: deltas.thinking || undefined,
      isThinking: false,
      toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined,
    });
  }

  const interruption =
    !signal.aborted && finalPass.outcome === 'ok'
      ? classifyOllamaDoneReason({
          doneReason: finalPass.doneReason,
          receivedDone: finalPass.receivedDone,
          maxTokens: settings.maxTokens,
        })
      : undefined;

  if (!finalStats.durationMs) {
    finalStats.durationMs = Math.round(performance.now() - startedAt);
  }
  return { text: deltas.content, thinking: deltas.thinking, toolCalls, stats: finalStats, interruption };
}

export async function streamOllamaChat(params: {
  model: string;
  messages: ChatMessage[];
  settings: InferenceSettings;
  workspaceFiles: Record<string, WorkspaceFile>;
  ragContextBlock?: string;
  promptOptions?: HarnessPromptOptions;
  compactedMessageCount?: number;
  signal: AbortSignal;
  onChunk: (accumulatedText: string, stats?: GenerationStats, thinking?: StreamThinkingMeta) => void;
}): Promise<{
  text: string;
  thinking: string;
  stats: GenerationStats;
  interruption?: StreamInterruption;
  postTurnCachePrefix?: OllamaCachePrefix;
}> {
  const wireMessages = buildOllamaMessagesPayload(
    params.messages,
    params.settings,
    params.workspaceFiles,
    params.ragContextBlock,
    params.promptOptions,
    params.compactedMessageCount
  );
  const res = await streamOllamaWireTurn({
    model: params.model,
    wireMessages,
    settings: params.settings,
    signal: params.signal,
    onChunk: params.onChunk,
  });
  const systemContent = wireMessages[0]?.role === 'system' ? wireMessages[0].content : '';
  const postTurnCachePrefix =
    systemContent && res.text
      ? buildPostTurnCachePrefix({
          systemContent,
          messages: params.messages,
          assistantReply: res.text,
          compactedMessageCount: params.compactedMessageCount,
        })
      : undefined;
  return {
    text: res.text,
    thinking: res.thinking,
    stats: res.stats,
    interruption: res.interruption,
    postTurnCachePrefix,
  };
}

function canReuseAuxiliaryCachePrefix(
  cachePrefix: OllamaCachePrefix | undefined,
  numCtx: number,
  reserveTokens = 512
): cachePrefix is OllamaCachePrefix {
  if (!cachePrefix || cachePrefix.wireMessages.length < 2) return false;
  let estimated = 0;
  for (const m of cachePrefix.wireMessages) {
    estimated += estimateTokens(m.content) + 12;
  }
  if (cachePrefix.tools && cachePrefix.tools.length > 0) {
    estimated += estimateTokens(JSON.stringify(cachePrefix.tools));
  }
  const effectiveCtx = Math.max(2048, numCtx || 4096);
  return estimated + reserveTokens <= effectiveCtx;
}

export async function summarizeCompactionWithOllama(params: {
  model: string;
  previousSummary?: string;
  messagesToCompact: ChatMessage[];
  settings: InferenceSettings;
  focus?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { model, previousSummary, messagesToCompact, settings, focus, signal } = params;
  if (messagesToCompact.length === 0) return previousSummary || '';

  if (settings.demoMode) {
    return buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
  }

  const routedModel = resolveRoutedModel({
    task: 'fast',
    activeModel: model,
    settings,
  }).model;

  const effectiveCompactionProvider = resolveEffectiveProvider(settings);
  if (effectiveCompactionProvider === 'cloud' || effectiveCompactionProvider === 'openai') {
    try {
      const completeFn = effectiveCompactionProvider === 'cloud' ? completeCloudChat : completeOpenAiChat;
      const summary = await completeFn({
        model: routedModel,
        settings,
        temperature: 0.1,
        maxTokens: 600,
        signal,
        messages: [
          {
            role: 'system',
            content: 'You compact conversation logs into concise, accurate state summaries.',
          },
          {
            role: 'user',
            content: buildCompactionPrompt(previousSummary, messagesToCompact, focus),
          },
        ],
      });
      return summary || buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
    } catch {
      return buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
    }
  }

  try {
    const cleanEndpoint = getCleanEndpoint(settings.endpoint);
    const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (settings.transport === 'proxy') {
      headers['x-ollama-url'] = cleanEndpoint;
      Object.assign(headers, foundryAuthHeaders());
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: routedModel,
        stream: false,
        messages: [
          {
            role: 'system',
            content: 'You compact conversation logs into concise, accurate state summaries.',
          },
          {
            role: 'user',
            content: buildCompactionPrompt(previousSummary, messagesToCompact, focus),
          },
        ],
        options: {
          temperature: 0.1,
          num_ctx: settings.numCtx,
          num_predict: 600,
        },
      }),
    });
    if (!res.ok) {
      return buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
    }
    const text = await res.text();
    // Handle either single JSON object (stream:false) or NDJSON fallback
    const lines = text.trim().split('\n').filter(Boolean);
    const last = JSON.parse(lines[lines.length - 1]);
    const summary = String(last?.message?.content || '').trim();
    return summary || buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
  } catch {
    return buildExtractiveCompactionSummary(previousSummary, messagesToCompact);
  }
}

export async function generateChatTitleWithOllama(params: {
  model: string;
  userPrompt: string;
  assistantReply: string;
  settings: InferenceSettings;
  cachePrefix?: OllamaCachePrefix;
  signal?: AbortSignal;
}): Promise<string> {
  const { model, userPrompt, assistantReply, settings, cachePrefix, signal } = params;
  const fallback = buildFallbackChatTitle(userPrompt, assistantReply);
  if (settings.demoMode || !model) {
    return fallback;
  }

  const routed = resolveRoutedModel({
    task: 'fast',
    activeModel: model,
    settings,
  });
  const targetModel = routed.model;

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 12_000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const effectiveTitleProvider = resolveEffectiveProvider(settings);
  if (effectiveTitleProvider === 'cloud' || effectiveTitleProvider === 'openai') {
    try {
      const completeFn = effectiveTitleProvider === 'cloud' ? completeCloudChat : completeOpenAiChat;
      const rawTitle = await completeFn({
        model: targetModel,
        settings,
        temperature: 0.25,
        maxTokens: 36,
        signal: timeoutController.signal,
        messages: [
          { role: 'system', content: CHAT_TITLE_SYSTEM_PROMPT },
          { role: 'user', content: buildChatTitlePrompt(userPrompt, assistantReply) },
        ],
      });
      return sanitizeGeneratedChatTitle(rawTitle) || fallback;
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  const cleanEndpoint = getCleanEndpoint(settings.endpoint);
  const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  const numCtx = settings.numCtx || 4096;
  // Only reuse the main chat KV-cache prefix when running on the same model.
  const usePrefix = !routed.routed && canReuseAuxiliaryCachePrefix(cachePrefix, numCtx, 256);
  const body: Record<string, unknown> = {
    model: targetModel,
    stream: false,
    messages: usePrefix
      ? [
          ...cachePrefix.wireMessages,
          {
            role: 'user',
            content:
              'Do not call any tools. Reply with ONLY a short 2 to 5 word title summarizing this conversation. No quotes, no markdown, no prefix like "Title:", and no trailing punctuation.',
          },
        ]
      : [
          {
            role: 'system',
            content: CHAT_TITLE_SYSTEM_PROMPT,
          },
          {
            role: 'user',
            content: buildChatTitlePrompt(userPrompt, assistantReply),
          },
        ],
    options: {
      temperature: 0.25,
      // Keep num_ctx identical to the main chat turn so Ollama does not reload the runner/KV cache.
      num_ctx: numCtx,
      num_predict: 36,
    },
  };
  if (thinkRequestValue(targetModel, settings) !== undefined) {
    body.think = false;
  }
  if (usePrefix && cachePrefix.tools && cachePrefix.tools.length > 0) {
    body.tools = cachePrefix.tools;
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: timeoutController.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      return fallback;
    }
    const text = await res.text();
    const lines = text.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return fallback;
    const last = JSON.parse(lines[lines.length - 1]);
    const rawTitle = String(last?.message?.content || '').trim();
    return sanitizeGeneratedChatTitle(rawTitle) || fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function generateFollowUpsWithOllama(params: {
  model: string;
  userPrompt: string;
  assistantReply: string;
  settings: InferenceSettings;
  artifactType?: string;
  hasFiles?: boolean;
  cachePrefix?: OllamaCachePrefix;
  signal?: AbortSignal;
}): Promise<string[]> {
  const { model, userPrompt, assistantReply, settings, artifactType, hasFiles, cachePrefix, signal } = params;
  const fallback = buildFallbackFollowUps({
    userPrompt,
    assistantReply,
    artifactType,
    hasFiles,
  });
  if (settings.demoMode || !model) {
    return fallback;
  }

  const routed = resolveRoutedModel({
    task: 'fast',
    activeModel: model,
    settings,
  });
  const targetModel = routed.model;

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 12_000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const effectiveFollowUpProvider = resolveEffectiveProvider(settings);
  if (effectiveFollowUpProvider === 'cloud' || effectiveFollowUpProvider === 'openai') {
    try {
      const completeFn = effectiveFollowUpProvider === 'cloud' ? completeCloudChat : completeOpenAiChat;
      const raw = await completeFn({
        model: targetModel,
        settings,
        temperature: 0.4,
        maxTokens: 120,
        signal: timeoutController.signal,
        messages: [
          { role: 'system', content: FOLLOW_UPS_SYSTEM_PROMPT },
          { role: 'user', content: buildFollowUpPrompt(userPrompt, assistantReply) },
        ],
      });
      const parsed = parseFollowUpSuggestions(raw, 3);
      return parsed.length > 0 ? parsed : fallback;
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  const cleanEndpoint = getCleanEndpoint(settings.endpoint);
  const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  const numCtx = settings.numCtx || 4096;
  const usePrefix = !routed.routed && canReuseAuxiliaryCachePrefix(cachePrefix, numCtx, 384);
  const body: Record<string, unknown> = {
    model: targetModel,
    stream: false,
    messages: usePrefix
      ? [
          ...cachePrefix.wireMessages,
          {
            role: 'user',
            content:
              'Do not call any tools. Suggest 3 short, high-value next prompts the user would naturally ask next. Reply ONLY with a JSON array of 3 concise strings (each 4 to 10 words). No markdown fences, no commentary.',
          },
        ]
      : [
          {
            role: 'system',
            content: FOLLOW_UPS_SYSTEM_PROMPT,
          },
          {
            role: 'user',
            content: buildFollowUpPrompt(userPrompt, assistantReply),
          },
        ],
    options: {
      temperature: 0.4,
      // Keep num_ctx identical to the main chat turn so Ollama does not reload the runner/KV cache.
      num_ctx: numCtx,
      num_predict: 120,
    },
  };
  if (thinkRequestValue(targetModel, settings) !== undefined) {
    body.think = false;
  }
  if (usePrefix && cachePrefix.tools && cachePrefix.tools.length > 0) {
    body.tools = cachePrefix.tools;
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: timeoutController.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) return fallback;
    const text = await res.text();
    const lines = text.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return fallback;
    const last = JSON.parse(lines[lines.length - 1]);
    const raw = String(last?.message?.content || '').trim();
    const parsed = parseFollowUpSuggestions(raw, 3);
    return parsed.length > 0 ? parsed : fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export interface ModelMemoryExtractionResult {
  items: ParsedImportedMemory[];
  source: 'model' | 'local_fallback';
  modelUsed: string;
  note?: string;
}

/**
 * Uses Foundry's active LLM (Ollama, OpenAI-compatible, or Cloud) to read a raw
 * pasted memory export from another AI and sort it into clean, atomic, single-topic
 * memory units for optimal embedding search. Falls back cleanly to the local
 * atomic splitter when Demo Mode is active or the model is unreachable.
 */
export async function extractMemoriesWithModel(params: {
  rawText: string;
  model: string;
  settings: InferenceSettings;
  existingMemories?: MemoryEntry[];
  signal?: AbortSignal;
}): Promise<ModelMemoryExtractionResult> {
  const { rawText, model, settings, existingMemories = [], signal } = params;
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { items: [], source: 'local_fallback', modelUsed: model || 'Local' };
  }

  const localFallback = (note?: string): ModelMemoryExtractionResult => ({
    items: parseImportedMemories(trimmed, existingMemories, { splitUnrelated: true }),
    source: 'local_fallback',
    modelUsed: 'Local atomic parser',
    note,
  });

  if (settings.demoMode || !model) {
    return localFallback(
      settings.demoMode
        ? 'Demo Mode active — used local atomic splitter. Connect a model to parse with AI.'
        : 'No active model selected — used local atomic splitter.'
    );
  }

  const routed = resolveRoutedModel({
    task: 'fast',
    activeModel: model,
    settings,
  });
  const targetModel = routed.model;

  const clippedInput = trimmed.length > 16_000 ? `${trimmed.slice(0, 16_000)}\n[truncated]` : trimmed;
  const userMessage = `Extract and split the following exported user memories into atomic, single-topic JSON memory units:\n\n${clippedInput}`;

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 45_000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const effectiveProvider = resolveEffectiveProvider(settings);
  try {
    let rawOutput = '';

    if (effectiveProvider === 'cloud' || effectiveProvider === 'openai') {
      const completeFn = effectiveProvider === 'cloud' ? completeCloudChat : completeOpenAiChat;
      rawOutput = await completeFn({
        model: targetModel,
        settings,
        temperature: 0.2,
        maxTokens: 2048,
        signal: timeoutController.signal,
        messages: [
          { role: 'system', content: MEMORY_EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: userMessage },
        ],
      });
    } else {
      const cleanEndpoint = getCleanEndpoint(settings.endpoint);
      const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (settings.transport === 'proxy') {
        headers['x-ollama-url'] = cleanEndpoint;
        Object.assign(headers, foundryAuthHeaders());
      }
      const body: Record<string, unknown> = {
        model: targetModel,
        stream: false,
        messages: [
          { role: 'system', content: MEMORY_EXTRACTION_SYSTEM_PROMPT },
          { role: 'user', content: userMessage },
        ],
        options: {
          temperature: 0.2,
          num_ctx: settings.numCtx || 4096,
          num_predict: 2048,
        },
      };
      if (thinkRequestValue(targetModel, settings) !== undefined) {
        body.think = false;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: timeoutController.signal,
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        return localFallback(`Model request failed (HTTP ${res.status}) — fell back to local atomic splitter.`);
      }
      const text = await res.text();
      const lines = text.trim().split('\n').filter(Boolean);
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]);
        rawOutput = String(last?.message?.content || '').trim();
      }
    }

    const parsed = parseModelMemoryExtractionResponse(rawOutput, existingMemories);
    if (parsed.length > 0) {
      return {
        items: parsed,
        source: 'model',
        modelUsed: targetModel,
      };
    }
    return localFallback(`Model (${targetModel}) returned no structured memories — fell back to local splitter.`);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
      throw err;
    }
    return localFallback(`Could not reach ${targetModel} — fell back to local atomic splitter.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function pullOllamaModel(params: {
  modelName: string;
  endpoint: string;
  transport: 'proxy' | 'direct';
  signal?: AbortSignal;
  onProgress: (status: string, percent: number | null) => void;
}): Promise<void> {
  const { modelName, endpoint, transport, signal, onProgress } = params;
  const cleanEndpoint = getCleanEndpoint(endpoint);
  const url = transport === 'proxy' ? '/api/ollama/pull' : `${cleanEndpoint}/api/pull`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (transport === 'proxy') {
    headers['x-ollama-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: modelName, stream: true }),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(text);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      try {
        const json = JSON.parse(t);
        if (json.error) throw new Error(json.error);
        const pct =
          json.total && json.completed
            ? Math.min(100, Math.round((json.completed / json.total) * 100))
            : null;
        onProgress(json.status || 'Downloading...', pct);
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
}

/**
 * Rewrites ONLY the highlighted selection of an artifact in place using Foundry's
 * active model (Ollama, OpenAI-compatible, or Cloud), or a deterministic Demo Mode
 * rewrite when Demo Mode is active.
 */
export async function runStudioInlineEditWithModel(params: {
  fullContent: string;
  selection: StudioSelectionRange;
  instruction: string;
  artifactTitle: string;
  artifactType: string;
  language: string;
  model: string;
  settings: InferenceSettings;
  signal?: AbortSignal;
}): Promise<StudioInlineEditResult> {
  const {
    fullContent,
    selection,
    instruction,
    artifactTitle,
    artifactType,
    language,
    model,
    settings,
    signal,
  } = params;

  const trimmedInstruction = instruction.trim();
  if (!trimmedInstruction || !selection.selectedText) {
    return {
      replacement: selection.selectedText,
      updatedContent: fullContent,
      source: 'demo',
      modelUsed: model || 'Demo',
    };
  }

  if (settings.demoMode || !model) {
    const replacement = buildDemoInlineEditReplacement({
      selectedText: selection.selectedText,
      instruction: trimmedInstruction,
      artifactType,
      language,
    });
    return {
      replacement,
      updatedContent: applyInlineEditReplacement(fullContent, selection, replacement),
      source: 'demo',
      modelUsed: settings.demoMode ? 'Demo Mode' : 'Local fallback',
      note: settings.demoMode
        ? 'Demo Mode preview rewrite — connect a model for full AI inline edits.'
        : undefined,
    };
  }

  const systemPrompt = buildInlineEditSystemPrompt(artifactType, language);
  const userPrompt = buildInlineEditUserPrompt({
    fullContent,
    selection,
    instruction: trimmedInstruction,
    artifactTitle,
  });

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 60_000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  const effectiveProvider = resolveEffectiveProvider(settings);
  try {
    let rawOutput = '';

    if (effectiveProvider === 'cloud' || effectiveProvider === 'openai') {
      const completeFn = effectiveProvider === 'cloud' ? completeCloudChat : completeOpenAiChat;
      rawOutput = await completeFn({
        model,
        settings,
        temperature: 0.25,
        maxTokens: 2048,
        signal: timeoutController.signal,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });
    } else {
      const cleanEndpoint = getCleanEndpoint(settings.endpoint);
      const url = settings.transport === 'proxy' ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (settings.transport === 'proxy') {
        headers['x-ollama-url'] = cleanEndpoint;
        Object.assign(headers, foundryAuthHeaders());
      }
      const body: Record<string, unknown> = {
        model,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        options: {
          temperature: 0.25,
          num_ctx: settings.numCtx || 4096,
          num_predict: 2048,
        },
      };
      if (thinkRequestValue(model, settings) !== undefined) {
        body.think = false;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: timeoutController.signal,
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`Model request failed (HTTP ${res.status})`);
      }
      const text = await res.text();
      const lines = text.trim().split('\n').filter(Boolean);
      if (lines.length > 0) {
        const last = JSON.parse(lines[lines.length - 1]);
        rawOutput = String(last?.message?.content || '');
      }
    }

    const replacement = extractInlineEditReplacement(rawOutput, selection.selectedText);
    return {
      replacement,
      updatedContent: applyInlineEditReplacement(fullContent, selection, replacement),
      source: 'model',
      modelUsed: model,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
