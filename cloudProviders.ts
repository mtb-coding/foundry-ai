export type CloudProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'mistral'
  | 'xai'
  | 'together'
  | 'custom_cloud';

export type CloudProtocol = 'gemini' | 'anthropic' | 'openai';

export interface CloudCuratedModel {
  id: string;
  parameterSize: string;
  family: string;
  isVision?: boolean;
  isReasoning?: boolean;
  isEmbedding?: boolean;
  contextLength?: number;
}

export interface CloudProviderDefinition {
  id: CloudProviderId;
  label: string;
  shortLabel: string;
  protocol: CloudProtocol;
  envVar: string;
  defaultBaseUrl: string;
  description: string;
  supportsEmbeddings: boolean;
  curatedModels: CloudCuratedModel[];
}

export interface CloudProviderPublicStatus {
  id: CloudProviderId;
  label: string;
  shortLabel: string;
  protocol: CloudProtocol;
  envVar: string;
  configured: boolean;
  defaultBaseUrl: string;
  description: string;
  supportsEmbeddings: boolean;
  curatedModels: CloudCuratedModel[];
}

export const CLOUD_PROVIDERS: Record<CloudProviderId, CloudProviderDefinition> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    shortLabel: 'Gemini',
    protocol: 'gemini',
    envVar: 'GEMINI_API_KEY',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    description: 'Native @google/genai SDK with streaming, tool calling, vision, thinking & embeddings',
    supportsEmbeddings: true,
    curatedModels: [
      {
        id: 'gemini-4-hydrogen',
        parameterSize: 'Cloud · 1M ctx',
        family: 'gemini',
        isVision: true,
        isReasoning: true,
        contextLength: 1_048_576,
      },
      {
        id: 'gemini-3.5-flash-lite',
        parameterSize: 'Fast · 1M ctx',
        family: 'gemini',
        isVision: true,
        isReasoning: false,
        contextLength: 1_048_576,
      },
      {
        id: 'gemini-embedding-2',
        parameterSize: 'Embedding',
        family: 'gemini',
        isEmbedding: true,
      },
    ],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    protocol: 'openai',
    envVar: 'OPENAI_API_KEY',
    defaultBaseUrl: 'https://api.openai.com/v1',
    description: 'GPT-4.1, GPT-4o, o4-mini, and OpenAI embeddings',
    supportsEmbeddings: true,
    curatedModels: [
      { id: 'gpt-4.1', parameterSize: '1M ctx', family: 'openai', isVision: true, contextLength: 1_047_576 },
      { id: 'gpt-4.1-mini', parameterSize: '1M ctx', family: 'openai', isVision: true, contextLength: 1_047_576 },
      { id: 'gpt-4o', parameterSize: '128K ctx', family: 'openai', isVision: true, contextLength: 128_000 },
      { id: 'o4-mini', parameterSize: '200K ctx', family: 'openai', isVision: true, isReasoning: true, contextLength: 200_000 },
      { id: 'o3-mini', parameterSize: '200K ctx', family: 'openai', isReasoning: true, contextLength: 200_000 },
      { id: 'text-embedding-3-small', parameterSize: 'Embedding', family: 'openai', isEmbedding: true },
    ],
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    shortLabel: 'Claude',
    protocol: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    description: 'Native Anthropic Messages API with streaming, tool use, vision & extended thinking',
    supportsEmbeddings: false,
    curatedModels: [
      { id: 'claude-sonnet-4-5', parameterSize: '200K ctx', family: 'claude', isVision: true, isReasoning: true, contextLength: 200_000 },
      { id: 'claude-opus-4-1', parameterSize: '200K ctx', family: 'claude', isVision: true, isReasoning: true, contextLength: 200_000 },
      { id: 'claude-3-7-sonnet-latest', parameterSize: '200K ctx', family: 'claude', isVision: true, isReasoning: true, contextLength: 200_000 },
      { id: 'claude-3-5-haiku-latest', parameterSize: '200K ctx', family: 'claude', isVision: true, contextLength: 200_000 },
    ],
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    protocol: 'openai',
    envVar: 'OPENROUTER_API_KEY',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    description: 'Unified multi-provider cloud gateway (Claude, GPT, Gemini, DeepSeek, Llama)',
    supportsEmbeddings: false,
    curatedModels: [
      { id: 'anthropic/claude-sonnet-4', parameterSize: '200K ctx', family: 'openrouter', isVision: true, isReasoning: true },
      { id: 'openai/gpt-4.1', parameterSize: '1M ctx', family: 'openrouter', isVision: true },
      { id: 'google/gemini-2.5-pro', parameterSize: '1M ctx', family: 'openrouter', isVision: true, isReasoning: true },
      { id: 'deepseek/deepseek-r1', parameterSize: '128K ctx', family: 'openrouter', isReasoning: true },
    ],
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    shortLabel: 'Groq',
    protocol: 'openai',
    envVar: 'GROQ_API_KEY',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    description: 'Ultra-low-latency LPU cloud inference for Llama, Qwen & Mixtral',
    supportsEmbeddings: false,
    curatedModels: [
      { id: 'llama-3.3-70b-versatile', parameterSize: '128K ctx', family: 'groq', contextLength: 128_000 },
      { id: 'meta-llama/llama-4-scout-17b-16e-instruct', parameterSize: '128K ctx', family: 'groq', isVision: true },
      { id: 'qwen-qwq-32b', parameterSize: '128K ctx', family: 'groq', isReasoning: true },
    ],
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    protocol: 'openai',
    envVar: 'DEEPSEEK_API_KEY',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    description: 'DeepSeek-V3 chat and DeepSeek-R1 reasoning API',
    supportsEmbeddings: false,
    curatedModels: [
      { id: 'deepseek-chat', parameterSize: '64K ctx', family: 'deepseek', contextLength: 64_000 },
      { id: 'deepseek-reasoner', parameterSize: '64K ctx', family: 'deepseek', isReasoning: true, contextLength: 64_000 },
    ],
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral AI',
    shortLabel: 'Mistral',
    protocol: 'openai',
    envVar: 'MISTRAL_API_KEY',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    description: 'Mistral Large, Codestral, Pixtral & Mistral Embed',
    supportsEmbeddings: true,
    curatedModels: [
      { id: 'mistral-large-latest', parameterSize: '128K ctx', family: 'mistral', contextLength: 128_000 },
      { id: 'codestral-latest', parameterSize: '256K ctx', family: 'mistral', contextLength: 256_000 },
      { id: 'mistral-small-latest', parameterSize: '128K ctx', family: 'mistral', contextLength: 128_000 },
      { id: 'mistral-embed', parameterSize: 'Embedding', family: 'mistral', isEmbedding: true },
    ],
  },
  xai: {
    id: 'xai',
    label: 'xAI Grok',
    shortLabel: 'xAI',
    protocol: 'openai',
    envVar: 'XAI_API_KEY',
    defaultBaseUrl: 'https://api.x.ai/v1',
    description: 'Grok 3 and Grok 3 Mini reasoning models',
    supportsEmbeddings: false,
    curatedModels: [
      { id: 'grok-3', parameterSize: '131K ctx', family: 'xai', contextLength: 131_072 },
      { id: 'grok-3-mini', parameterSize: '131K ctx', family: 'xai', isReasoning: true, contextLength: 131_072 },
    ],
  },
  together: {
    id: 'together',
    label: 'Together AI',
    shortLabel: 'Together',
    protocol: 'openai',
    envVar: 'TOGETHER_API_KEY',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    description: 'Serverless open-weight cloud models (Llama, Qwen, DeepSeek)',
    supportsEmbeddings: true,
    curatedModels: [
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', parameterSize: '128K ctx', family: 'together' },
      { id: 'Qwen/Qwen2.5-Coder-32B-Instruct', parameterSize: '32K ctx', family: 'together' },
      { id: 'togethercomputer/m2-bert-80M-8k-retrieval', parameterSize: 'Embedding', family: 'together', isEmbedding: true },
    ],
  },
  custom_cloud: {
    id: 'custom_cloud',
    label: 'Custom Cloud API',
    shortLabel: 'Custom Cloud',
    protocol: 'openai',
    envVar: 'CUSTOM_CLOUD_API_KEY',
    defaultBaseUrl: '',
    description: 'Any HTTPS OpenAI-compatible cloud endpoint (set CUSTOM_CLOUD_API_KEY on the server)',
    supportsEmbeddings: true,
    curatedModels: [],
  },
};

export const CLOUD_PROVIDER_ORDER: CloudProviderId[] = [
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'groq',
  'deepseek',
  'mistral',
  'xai',
  'together',
  'custom_cloud',
];

export function isCloudProviderId(value: unknown): value is CloudProviderId {
  return typeof value === 'string' && value in CLOUD_PROVIDERS;
}

export function isValidCloudModelId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (trimmed.includes('..')) return false;
  return /^[a-zA-Z0-9._:/@+-]+$/.test(trimmed);
}

export function sanitizeCloudErrorMessage(
  raw: unknown,
  apiKey?: string | null,
  maxLength = 600
): string {
  let msg = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw || '');
  if (apiKey && apiKey.length >= 6) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }
  msg = msg
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]')
    .trim();
  if (msg.length > maxLength) {
    msg = `${msg.slice(0, maxLength)}…`;
  }
  return msg || 'Cloud provider request failed.';
}

export function isEnvKeyConfigured(
  envVar: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const raw = (env[envVar] || '').trim();
  if (!raw) return false;
  if (/^MY_[A-Z0-9_]+$/i.test(raw) || raw === 'YOUR_API_KEY') return false;
  return true;
}

export function getCloudProviderApiKey(
  providerId: CloudProviderId,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const def = CLOUD_PROVIDERS[providerId];
  if (!def) return null;
  if (!isEnvKeyConfigured(def.envVar, env)) return null;
  return (env[def.envVar] || '').trim();
}

export function listCloudProviderStatuses(
  env: NodeJS.ProcessEnv = process.env
): CloudProviderPublicStatus[] {
  return CLOUD_PROVIDER_ORDER.map((id) => {
    const def = CLOUD_PROVIDERS[id];
    const baseUrl =
      id === 'custom_cloud'
        ? (env.CUSTOM_CLOUD_BASE_URL || '').trim().replace(/\/+$/, '')
        : def.defaultBaseUrl;
    return {
      id: def.id,
      label: def.label,
      shortLabel: def.shortLabel,
      protocol: def.protocol,
      envVar: def.envVar,
      configured: isEnvKeyConfigured(def.envVar, env),
      defaultBaseUrl: baseUrl,
      description: def.description,
      supportsEmbeddings: def.supportsEmbeddings,
      curatedModels: def.curatedModels,
    };
  });
}

// ---------------------------------------------------------------------------
// Data URL image helper shared by Anthropic & Gemini translators
// ---------------------------------------------------------------------------

export function parseBase64DataUrl(
  url: string
): { mimeType: string; data: string } | null {
  const match = url.match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) return null;
  const mimeType = match[1].trim() || 'image/png';
  const data = match[2].trim();
  if (!data) return null;
  return { mimeType, data };
}

function safeJsonParseObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// Anthropic Messages API translator (OpenAI request <-> Anthropic <-> OpenAI SSE)
// ---------------------------------------------------------------------------

type OpenAiIncomingMessage = {
  role: string;
  content?: string | null | Array<Record<string, unknown>>;
  tool_call_id?: string;
  tool_calls?: Array<{
    id?: string;
    thought_signature?: string;
    function?: { name?: string; arguments?: string | Record<string, unknown> };
  }>;
};

type OpenAiIncomingTool = {
  type?: string;
  function?: {
    name?: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
};

export interface AnthropicRequestPayload {
  model: string;
  max_tokens: number;
  stream: boolean;
  system?: string | Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }>;
  messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }>;
  tools?: Array<{
    name: string;
    description?: string;
    input_schema: Record<string, unknown>;
    cache_control?: { type: 'ephemeral' };
  }>;
  temperature?: number;
  thinking?: { type: 'enabled'; budget_tokens: number };
}

export function convertOpenAiRequestToAnthropic(reqBody: Record<string, unknown>): AnthropicRequestPayload {
  const model = String(reqBody.model || 'claude-sonnet-4-5').trim();
  const stream = Boolean(reqBody.stream);
  const rawMaxTokens = Number(reqBody.max_tokens);
  const maxTokens =
    Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? Math.min(32768, Math.round(rawMaxTokens)) : 4096;

  const incoming = Array.isArray(reqBody.messages)
    ? (reqBody.messages as OpenAiIncomingMessage[])
    : [];

  const systemParts: string[] = [];
  const rawAnthropicMsgs: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = [];

  for (const msg of incoming) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim()) {
        systemParts.push(msg.content.trim());
      }
      continue;
    }

    if (msg.role === 'tool') {
      const toolUseId = String(msg.tool_call_id || '').trim() || `toolu_${rawAnthropicMsgs.length + 1}`;
      const textContent = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '');
      rawAnthropicMsgs.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: textContent,
          },
        ],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (typeof msg.content === 'string' && msg.content.trim()) {
        blocks.push({ type: 'text', text: msg.content });
      }
      if (Array.isArray(msg.tool_calls)) {
        msg.tool_calls.forEach((tc, idx) => {
          const name = String(tc.function?.name || '').trim();
          if (!name) return;
          blocks.push({
            type: 'tool_use',
            id: String(tc.id || `toolu_${rawAnthropicMsgs.length}_${idx}`),
            name,
            input: safeJsonParseObject(tc.function?.arguments),
          });
        });
      }
      if (blocks.length > 0) {
        rawAnthropicMsgs.push({ role: 'assistant', content: blocks });
      }
      continue;
    }

    // user role
    const blocks: Array<Record<string, unknown>> = [];
    if (typeof msg.content === 'string') {
      if (msg.content) blocks.push({ type: 'text', text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string' && part.text) {
          blocks.push({ type: 'text', text: part.text });
        } else if (part.type === 'image_url') {
          const url = String((part.image_url as Record<string, unknown> | undefined)?.url || '');
          const parsedImg = parseBase64DataUrl(url);
          if (parsedImg) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: parsedImg.mimeType,
                data: parsedImg.data,
              },
            });
          }
        }
      }
    }
    if (blocks.length === 0) {
      blocks.push({ type: 'text', text: ' ' });
    }
    rawAnthropicMsgs.push({ role: 'user', content: blocks });
  }

  // Anthropic requires strictly alternating user/assistant messages starting with user.
  const merged: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = [];
  for (const m of rawAnthropicMsgs) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === m.role) {
      prev.content.push(...m.content);
    } else {
      merged.push({ role: m.role, content: [...m.content] });
    }
  }
  if (merged.length === 0 || merged[0].role !== 'user') {
    merged.unshift({ role: 'user', content: [{ type: 'text', text: 'Hello' }] });
  }

  const enableCaching = reqBody.prompt_caching !== false;

  if (enableCaching && merged.length >= 3) {
    // Place an ephemeral cache breakpoint on the penultimate turn so conversation prefix is reused
    const targetTurn = merged[merged.length - 2];
    const lastBlock = targetTurn.content[targetTurn.content.length - 1];
    if (lastBlock && typeof lastBlock === 'object') {
      lastBlock.cache_control = { type: 'ephemeral' };
    }
  }

  const payload: AnthropicRequestPayload = {
    model,
    max_tokens: maxTokens,
    stream,
    messages: merged,
  };

  if (systemParts.length > 0) {
    const joinedSystem = systemParts.join('\n\n');
    if (enableCaching && joinedSystem.length >= 256) {
      payload.system = [
        {
          type: 'text',
          text: joinedSystem,
          cache_control: { type: 'ephemeral' },
        },
      ];
    } else {
      payload.system = joinedSystem;
    }
  }

  const rawTools = Array.isArray(reqBody.tools) ? (reqBody.tools as OpenAiIncomingTool[]) : [];
  if (rawTools.length > 0) {
    const mappedTools: NonNullable<AnthropicRequestPayload['tools']> = rawTools
      .filter((t) => t?.function?.name)
      .map((t) => ({
        name: String(t.function!.name),
        ...(t.function!.description ? { description: String(t.function!.description) } : {}),
        input_schema:
          t.function!.parameters && typeof t.function!.parameters === 'object'
            ? t.function!.parameters
            : { type: 'object', properties: {} },
      }));
    if (mappedTools.length > 0) {
      if (enableCaching) {
        mappedTools[mappedTools.length - 1].cache_control = { type: 'ephemeral' };
      }
      payload.tools = mappedTools;
    }
  }

  const rawLevel = typeof reqBody.thinking_level === 'string' ? reqBody.thinking_level.toLowerCase() : '';
  const level =
    rawLevel === 'off' || rawLevel === 'minimal' || rawLevel === 'low' || rawLevel === 'medium' || rawLevel === 'high'
      ? rawLevel
      : reqBody.think === true
      ? 'medium'
      : 'off';
  const supportsExtendedThinking = /claude-(?:3-7|sonnet-4|opus-4)/i.test(model);
  if (level !== 'off' && supportsExtendedThinking && maxTokens >= 1536) {
    const levelPreset = level === 'minimal' || level === 'low' ? 1024 : level === 'high' ? 8192 : 3072;
    const requestedBudget = Number(reqBody.max_thinking_tokens);
    const desired =
      Number.isFinite(requestedBudget) && requestedBudget > 0
        ? Math.min(levelPreset, Math.round(requestedBudget))
        : levelPreset;
    const budget = Math.max(1024, Math.min(maxTokens - 512, desired));
    payload.thinking = { type: 'enabled', budget_tokens: budget };
    // Anthropic disallows temperature overrides other than 1 when extended thinking is enabled.
  } else if (typeof reqBody.temperature === 'number' && Number.isFinite(reqBody.temperature)) {
    payload.temperature = Math.max(0, Math.min(1, reqBody.temperature));
  }

  return payload;
}

export interface AnthropicStreamBridgeState {
  nextToolIndex: number;
  blockToToolIndex: Map<number, number>;
  promptTokens?: number;
  cachedPromptTokens?: number;
  cacheWriteTokens?: number;
  completionTokens?: number;
}

export function createAnthropicStreamBridgeState(): AnthropicStreamBridgeState {
  return {
    nextToolIndex: 0,
    blockToToolIndex: new Map(),
  };
}

export function convertAnthropicSseEventToOpenAiChunks(
  event: Record<string, unknown>,
  state: AnthropicStreamBridgeState
): Array<Record<string, unknown>> {
  const type = String(event.type || '');
  const out: Array<Record<string, unknown>> = [];

  if (type === 'message_start') {
    const msg = event.message as Record<string, unknown> | undefined;
    const usage = msg?.usage as Record<string, unknown> | undefined;
    if (usage) {
      const baseInput = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
      const cacheRead =
        typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0;
      const cacheWrite =
        typeof usage.cache_creation_input_tokens === 'number'
          ? usage.cache_creation_input_tokens
          : 0;
      if (baseInput > 0 || cacheRead > 0) {
        state.promptTokens = baseInput + cacheRead;
      }
      if (cacheRead > 0) state.cachedPromptTokens = cacheRead;
      if (cacheWrite > 0) state.cacheWriteTokens = cacheWrite;
    }
    return out;
  }

  if (type === 'content_block_start') {
    const blockIdx = typeof event.index === 'number' ? event.index : 0;
    const block = event.content_block as Record<string, unknown> | undefined;
    if (block?.type === 'tool_use') {
      const toolIdx = state.nextToolIndex++;
      state.blockToToolIndex.set(blockIdx, toolIdx);
      out.push({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: toolIdx,
                  id: String(block.id || `call_${toolIdx}`),
                  type: 'function',
                  function: {
                    name: String(block.name || ''),
                    arguments: '',
                  },
                },
              ],
            },
          },
        ],
      });
    }
    return out;
  }

  if (type === 'content_block_delta') {
    const blockIdx = typeof event.index === 'number' ? event.index : 0;
    const delta = event.delta as Record<string, unknown> | undefined;
    if (!delta) return out;

    if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
      out.push({
        choices: [{ index: 0, delta: { content: delta.text } }],
      });
    } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
      out.push({
        choices: [{ index: 0, delta: { reasoning_content: delta.thinking } }],
      });
    } else if (
      delta.type === 'input_json_delta' &&
      typeof delta.partial_json === 'string' &&
      delta.partial_json
    ) {
      const toolIdx = state.blockToToolIndex.get(blockIdx) ?? 0;
      out.push({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: toolIdx,
                  function: {
                    arguments: delta.partial_json,
                  },
                },
              ],
            },
          },
        ],
      });
    }
    return out;
  }

  if (type === 'message_delta') {
    const delta = event.delta as Record<string, unknown> | undefined;
    const usage = event.usage as Record<string, unknown> | undefined;
    if (usage && typeof usage.output_tokens === 'number') {
      state.completionTokens = usage.output_tokens;
    }
    const rawStop = String(delta?.stop_reason || '');
    const finishReason =
      rawStop === 'max_tokens'
        ? 'length'
        : rawStop === 'tool_use'
        ? 'tool_calls'
        : rawStop
        ? 'stop'
        : undefined;
    out.push({
      choices: [{ index: 0, delta: {}, ...(finishReason ? { finish_reason: finishReason } : {}) }],
      usage: {
        prompt_tokens: state.promptTokens,
        completion_tokens: state.completionTokens,
        ...(state.cachedPromptTokens
          ? { prompt_tokens_details: { cached_tokens: state.cachedPromptTokens } }
          : {}),
        ...(state.cacheWriteTokens ? { cache_creation_input_tokens: state.cacheWriteTokens } : {}),
      },
    });
    return out;
  }

  if (type === 'error') {
    const err = event.error as Record<string, unknown> | undefined;
    out.push({
      error: {
        message: String(err?.message || 'Anthropic stream error'),
      },
    });
  }

  return out;
}

export function convertAnthropicResponseToOpenAi(data: Record<string, unknown>): Record<string, unknown> {
  const blocks = Array.isArray(data.content) ? (data.content as Array<Record<string, unknown>>) : [];
  let text = '';
  let thinking = '';
  const toolCalls: Array<Record<string, unknown>> = [];

  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string') {
      text += b.text;
    } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
      thinking += b.thinking;
    } else if (b.type === 'tool_use') {
      toolCalls.push({
        id: String(b.id || `call_${toolCalls.length}`),
        type: 'function',
        function: {
          name: String(b.name || ''),
          arguments: JSON.stringify(b.input ?? {}),
        },
      });
    }
  }

  const usage = data.usage as Record<string, unknown> | undefined;
  const baseInput = typeof usage?.input_tokens === 'number' ? usage.input_tokens : 0;
  const cacheRead =
    typeof usage?.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0;
  const cacheWrite =
    typeof usage?.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0;
  return {
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text,
          ...(thinking ? { reasoning_content: thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: data.stop_reason === 'max_tokens' ? 'length' : 'stop',
      },
    ],
    usage: {
      prompt_tokens: baseInput + cacheRead > 0 ? baseInput + cacheRead : undefined,
      completion_tokens: typeof usage?.output_tokens === 'number' ? usage.output_tokens : undefined,
      ...(cacheRead > 0 ? { prompt_tokens_details: { cached_tokens: cacheRead } } : {}),
      ...(cacheWrite > 0 ? { cache_creation_input_tokens: cacheWrite } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Google Gemini (@google/genai) request & stream translators
// ---------------------------------------------------------------------------

function sanitizeSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'OBJECT', properties: {} };
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof src.type === 'string') {
    out.type = src.type.toUpperCase();
  } else if (Array.isArray(src.type)) {
    const firstConcrete = src.type.find(
      (t): t is string => typeof t === 'string' && t.toLowerCase() !== 'null'
    );
    if (firstConcrete) {
      out.type = firstConcrete.toUpperCase();
    }
  }
  if (typeof src.description === 'string') {
    out.description = src.description;
  }
  if (Array.isArray(src.enum)) {
    out.enum = src.enum.map((v) => String(v));
  }
  if (src.properties && typeof src.properties === 'object' && !Array.isArray(src.properties)) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
      props[k] = sanitizeSchemaForGemini(v);
    }
    out.properties = props;
  }
  if (Array.isArray(src.required)) {
    out.required = src.required.filter((r): r is string => typeof r === 'string');
  }
  if (src.items && typeof src.items === 'object') {
    out.items = sanitizeSchemaForGemini(src.items);
  }
  if (!out.type) {
    out.type = out.properties ? 'OBJECT' : 'STRING';
  }
  return out;
}

export interface GeminiPreparedRequest {
  model: string;
  contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }>;
  systemInstruction?: string;
  functionDeclarations?: Array<{
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  }>;
  thinkEnabled: boolean;
  thinkingLevel: 'minimal' | 'low' | 'medium' | 'high';
  isGemini4Series: boolean;
}

export function convertOpenAiRequestToGemini(reqBody: Record<string, unknown>): GeminiPreparedRequest {
  const model = String(reqBody.model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
  const incoming = Array.isArray(reqBody.messages)
    ? (reqBody.messages as OpenAiIncomingMessage[])
    : [];

  const systemParts: string[] = [];
  const rawContents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  const toolCallIdToName = new Map<string, string>();

  for (const msg of incoming) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'system') {
      if (typeof msg.content === 'string' && msg.content.trim()) {
        systemParts.push(msg.content.trim());
      }
      continue;
    }

    if (msg.role === 'tool') {
      const id = String(msg.tool_call_id || '').trim();
      const name = (id && toolCallIdToName.get(id)) || 'tool';
      const responseText =
        typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '');
      rawContents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              ...(id ? { id } : {}),
              name,
              response: { output: responseText },
            },
          },
        ],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (typeof msg.content === 'string' && msg.content) {
        parts.push({ text: msg.content });
      }
      if (Array.isArray(msg.tool_calls)) {
        msg.tool_calls.forEach((tc, idx) => {
          const name = String(tc.function?.name || '').trim();
          if (!name) return;
          const id = String(tc.id || `call_${rawContents.length}_${idx}`);
          toolCallIdToName.set(id, name);
          const fcPart: Record<string, unknown> = {
            functionCall: {
              id,
              name,
              args: safeJsonParseObject(tc.function?.arguments),
            },
          };
          if (typeof tc.thought_signature === 'string' && tc.thought_signature) {
            fcPart.thoughtSignature = tc.thought_signature;
          }
          parts.push(fcPart);
        });
      }
      if (parts.length > 0) {
        rawContents.push({ role: 'model', parts });
      }
      continue;
    }

    // user role
    const parts: Array<Record<string, unknown>> = [];
    if (typeof msg.content === 'string') {
      if (msg.content) parts.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string' && part.text) {
          parts.push({ text: part.text });
        } else if (part.type === 'image_url') {
          const url = String((part.image_url as Record<string, unknown> | undefined)?.url || '');
          const parsedImg = parseBase64DataUrl(url);
          if (parsedImg) {
            parts.push({
              inlineData: {
                mimeType: parsedImg.mimeType,
                data: parsedImg.data,
              },
            });
          }
        }
      }
    }
    if (parts.length === 0) {
      parts.push({ text: ' ' });
    }
    rawContents.push({ role: 'user', parts });
  }

  // Merge consecutive turns of the same role for clean Gemini turn alternation
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  for (const turn of rawContents) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts.push(...turn.parts);
    } else {
      contents.push({ role: turn.role, parts: [...turn.parts] });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Hello' }] });
  }

  const rawTools = Array.isArray(reqBody.tools) ? (reqBody.tools as OpenAiIncomingTool[]) : [];
  const functionDeclarations = rawTools
    .filter((t) => t?.function?.name)
    .map((t) => ({
      name: String(t.function!.name),
      ...(t.function!.description ? { description: String(t.function!.description) } : {}),
      ...(t.function!.parameters
        ? { parameters: sanitizeSchemaForGemini(t.function!.parameters) }
        : {}),
    }));

  const isGemini4Series = /^gemini-4-/i.test(model);
  const rawLevel =
    typeof reqBody.thinking_level === 'string' ? reqBody.thinking_level.toLowerCase() : '';
  const thinkEnabled = rawLevel ? rawLevel !== 'off' : reqBody.think === true;
  let thinkingLevel: 'minimal' | 'low' | 'medium' | 'high';
  if (rawLevel === 'minimal' || rawLevel === 'low' || rawLevel === 'medium' || rawLevel === 'high') {
    thinkingLevel = isGemini4Series && rawLevel === 'minimal' ? 'low' : rawLevel;
  } else if (rawLevel === 'off') {
    thinkingLevel = isGemini4Series ? 'low' : 'minimal';
  } else {
    thinkingLevel = thinkEnabled ? 'medium' : isGemini4Series ? 'low' : 'minimal';
  }

  return {
    model,
    contents,
    ...(systemParts.length > 0 ? { systemInstruction: systemParts.join('\n\n') } : {}),
    ...(functionDeclarations.length > 0 ? { functionDeclarations } : {}),
    thinkEnabled,
    thinkingLevel,
    isGemini4Series,
  };
}

export interface GeminiStreamBridgeState {
  nextToolIndex: number;
}

export function createGeminiStreamBridgeState(): GeminiStreamBridgeState {
  return { nextToolIndex: 0 };
}

export function convertGeminiChunkToOpenAiSse(
  chunk: Record<string, unknown>,
  state: GeminiStreamBridgeState
): Record<string, unknown> | null {
  const candidates = Array.isArray(chunk.candidates)
    ? (chunk.candidates as Array<Record<string, unknown>>)
    : [];
  const candidate = candidates[0];
  const content = candidate?.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts)
    ? (content.parts as Array<Record<string, unknown>>)
    : [];

  let text = '';
  let thinking = '';
  const toolCalls: Array<Record<string, unknown>> = [];

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (typeof part.text === 'string' && part.text) {
      if (part.thought === true) {
        thinking += part.text;
      } else {
        text += part.text;
      }
    }
    if (part.functionCall && typeof part.functionCall === 'object') {
      const fc = part.functionCall as Record<string, unknown>;
      const name = String(fc.name || '').trim();
      if (name) {
        const idx = state.nextToolIndex++;
        const tcPayload: Record<string, unknown> = {
          index: idx,
          id: String(fc.id || `call_${idx}`),
          type: 'function',
          function: {
            name,
            arguments: JSON.stringify(fc.args ?? {}),
          },
        };
        if (typeof part.thoughtSignature === 'string' && part.thoughtSignature) {
          tcPayload.thought_signature = part.thoughtSignature;
        }
        toolCalls.push(tcPayload);
      }
    }
  }

  const rawFinish = typeof candidate?.finishReason === 'string' ? candidate.finishReason : '';
  const finishReason =
    rawFinish === 'MAX_TOKENS'
      ? 'length'
      : rawFinish === 'STOP'
      ? toolCalls.length > 0
        ? 'tool_calls'
        : 'stop'
      : undefined;

  const usageMeta = chunk.usageMetadata as Record<string, unknown> | undefined;
  const cachedTokens =
    typeof usageMeta?.cachedContentTokenCount === 'number' && usageMeta.cachedContentTokenCount > 0
      ? usageMeta.cachedContentTokenCount
      : undefined;
  const usage =
    usageMeta &&
    (typeof usageMeta.promptTokenCount === 'number' ||
      typeof usageMeta.candidatesTokenCount === 'number')
      ? {
          prompt_tokens:
            typeof usageMeta.promptTokenCount === 'number' ? usageMeta.promptTokenCount : undefined,
          completion_tokens:
            typeof usageMeta.candidatesTokenCount === 'number'
              ? usageMeta.candidatesTokenCount
              : undefined,
          ...(cachedTokens ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}),
        }
      : undefined;

  if (!text && !thinking && toolCalls.length === 0 && !finishReason && !usage) {
    return null;
  }

  const delta: Record<string, unknown> = {};
  if (text) delta.content = text;
  if (thinking) delta.reasoning_content = thinking;
  if (toolCalls.length > 0) delta.tool_calls = toolCalls;

  return {
    choices: [
      {
        index: 0,
        delta,
        ...(finishReason ? { finish_reason: finishReason } : {}),
      },
    ],
    ...(usage ? { usage } : {}),
  };
}
