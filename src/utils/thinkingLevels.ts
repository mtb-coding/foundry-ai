import type {
  ModelThinkingCapability,
  ThinkingEffort,
} from '../types/harness';

export interface ThinkingLevelMeta {
  value: ThinkingEffort;
  label: string;
  shortLabel: string;
  /** Concise everyday framing shown inside multi-level effort menus (never shown for toggle-only models). */
  everydayHint: string;
  description: string;
  /** Visual depth bars (0–4) used for clean minimal indicator icons. */
  depth: 0 | 1 | 2 | 3 | 4;
}

export const THINKING_LEVEL_META: Record<ThinkingEffort, ThinkingLevelMeta> = {
  off: {
    value: 'off',
    label: 'Off',
    shortLabel: 'Off',
    everydayHint: 'Instant',
    description: 'Direct response without extended thinking',
    depth: 0,
  },
  minimal: {
    value: 'minimal',
    label: 'Minimal',
    shortLabel: 'Min',
    everydayHint: 'Fastest',
    description: 'Fastest replies with brief sanity checks',
    depth: 1,
  },
  low: {
    value: 'low',
    label: 'Low',
    shortLabel: 'Low',
    everydayHint: 'Fast',
    description: 'Quick everyday reasoning for straightforward tasks',
    depth: 2,
  },
  medium: {
    value: 'medium',
    label: 'Medium',
    shortLabel: 'Med',
    everydayHint: 'Balanced',
    description: 'Balanced speed and reasoning depth for daily use',
    depth: 3,
  },
  high: {
    value: 'high',
    label: 'High',
    shortLabel: 'High',
    everydayHint: 'Deep',
    description: 'Deep multi-step reasoning for hard problems',
    depth: 4,
  },
};

export const NO_THINKING_CAPABILITY: ModelThinkingCapability = {
  mode: 'none',
  levels: [],
  defaultLevel: 'off',
  canDisable: true,
};

export const TOGGLE_THINKING_CAPABILITY: ModelThinkingCapability = {
  mode: 'toggle',
  levels: [],
  defaultLevel: 'medium',
  canDisable: true,
};

const THINKING_MODE_RANK: Record<ModelThinkingCapability['mode'], number> = {
  none: 0,
  toggle: 1,
  levels: 2,
};

/**
 * Merges an incoming thinking capability with an existing one without downgrading
 * a confirmed `'levels'` or `'toggle'` capability to a weaker tier (e.g. when a
 * router `/props` probe misses template tags or finishes before a model loads).
 */
export function mergeThinkingCapabilityMonotonic(
  existing: ModelThinkingCapability | undefined,
  incoming: ModelThinkingCapability
): ModelThinkingCapability {
  if (!existing || existing.mode === 'none') {
    return incoming;
  }
  const existingRank = THINKING_MODE_RANK[existing.mode];
  const incomingRank = THINKING_MODE_RANK[incoming.mode];
  if (incomingRank < existingRank) {
    return existing;
  }
  if (incoming.mode === 'levels') {
    return incoming;
  }
  return existing;
}

/**
 * Detects whether any assistant message in the provided history attributed to
 * `activeModel` already contains non-empty thinking/reasoning text.
 */
export function hasThinkingTextInMessages(
  messages: ReadonlyArray<{ role: string; model?: string; thinking?: string }>,
  activeModel: string
): boolean {
  const target = activeModel.trim();
  if (!target) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'assistant') continue;
    if (typeof msg.model !== 'string' || msg.model.trim() !== target) continue;
    if (typeof msg.thinking === 'string' && msg.thinking.trim().length > 0) {
      return true;
    }
  }
  return false;
}

const EFFORT_RANK: Record<ThinkingEffort, number> = {
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
};

export function isThinkingEffort(value: unknown): value is ThinkingEffort {
  return (
    value === 'off' ||
    value === 'minimal' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high'
  );
}

/**
 * Detects whether an Ollama `/api/show` payload's template explicitly switches on
 * string thinking effort levels (such as custom modelfiles derived from gpt-oss).
 */
export function hasMultiLevelThinkingTemplate(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const template = (payload as { template?: unknown }).template;
  if (typeof template !== 'string' || !template) return false;
  return (
    /Reasoning:\s*\{\{\s*\.Think/i.test(template) ||
    /\.Think\s*(?:==|eq)\s*["'](?:low|medium|high)["']/i.test(template) ||
    /eq\s+\.Think\s+["'](?:low|medium|high)["']/i.test(template)
  );
}

/**
 * Resolves the exact thinking capability tier for a model:
 * - `'none'`: model does not support thinking (never show thinking UI or send think/effort params)
 * - `'toggle'`: binary on/off thinking only (e.g., DeepSeek-R1, QwQ, Qwen3, generic Ollama thinking models)
 * - `'levels'`: discrete multi-level reasoning effort (e.g., gpt-oss, OpenAI o1/o3/o4/gpt-5, Gemini 3/4, Claude 3.7/4, Grok 3 Mini)
 */
export function resolveModelThinkingCapability(params: {
  model: string;
  showSupportsThinking?: boolean | null;
  showHasMultiLevelTemplate?: boolean;
  showEffortLevels?: ThinkingEffort[];
}): ModelThinkingCapability {
  const name = (params.model || '').trim().toLowerCase();
  if (!name) return NO_THINKING_CAPABILITY;

  // Explicit non-thinking / embedding exclusions
  if (/(?:^|\/)gemini-3\.5-flash-lite\b/.test(name)) {
    return NO_THINKING_CAPABILITY;
  }

  // 1) Multi-level families (exact supported levels per model spec)

  // Ollama / open-weight gpt-oss (low / medium / high; cannot be disabled with false)
  // Matches both Ollama tags (gpt-oss:20b) and GGUF filenames (unsloth_gpt-oss-20b-Q4_K_M.gguf)
  if (/(?:^|[\/_\-])gpt[-_]oss(?:[:\-_.]|$)/.test(name)) {
    return {
      mode: 'levels',
      levels: ['low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    };
  }

  // Google Gemini 4 series (LOW / MEDIUM / HIGH via ThinkingLevel enum)
  if (/(?:^|\/)gemini-4(?:[-:]|$)/.test(name)) {
    return {
      mode: 'levels',
      levels: ['low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    };
  }

  // Google Gemini 3 reasoning series (MINIMAL / LOW / MEDIUM / HIGH)
  if (/(?:^|\/)gemini-3(?:\.0)?-(?:pro|flash(?!-lite))/.test(name)) {
    return {
      mode: 'levels',
      levels: ['minimal', 'low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    };
  }

  // OpenAI GPT-5 series (minimal / low / medium / high)
  if (/(?:^|\/)gpt-5(?:[-:]|$)/.test(name)) {
    return {
      mode: 'levels',
      levels: ['minimal', 'low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    };
  }

  // OpenAI o1 / o3 / o4 reasoning series (low / medium / high)
  if (/(?:^|\/)o[134](?:$|[-:])/.test(name)) {
    return {
      mode: 'levels',
      levels: ['low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: false,
    };
  }

  // xAI Grok 3 Mini (low / high only)
  if (/(?:^|\/)grok-3-mini(?:$|[-:])/.test(name)) {
    return {
      mode: 'levels',
      levels: ['low', 'high'],
      defaultLevel: 'high',
      canDisable: false,
    };
  }

  // Anthropic Claude 3.7 / Sonnet 4 / Opus 4 (off + low / medium / high thinking budgets)
  if (/(?:^|\/)claude-(?:3-7|sonnet-4|opus-4)/.test(name)) {
    return {
      mode: 'levels',
      levels: ['off', 'low', 'medium', 'high'],
      defaultLevel: 'medium',
      canDisable: true,
    };
  }

  // Custom Ollama Modelfile or llama-server Jinja template that inspects string effort levels
  if (params.showHasMultiLevelTemplate) {
    const validLevels = Array.isArray(params.showEffortLevels)
      ? params.showEffortLevels.filter(isThinkingEffort)
      : [];
    const levels: ThinkingEffort[] =
      validLevels.length >= 2 ? validLevels : ['low', 'medium', 'high'];
    const canDisable = levels.includes('off');
    const defaultLevel: ThinkingEffort = levels.includes('medium')
      ? 'medium'
      : levels.includes('high')
      ? 'high'
      : levels[0];
    return {
      mode: 'levels',
      levels,
      defaultLevel,
      canDisable,
    };
  }

  // 2) Explicit /api/show capability signal from Ollama
  if (params.showSupportsThinking === true) {
    return TOGGLE_THINKING_CAPABILITY;
  }
  if (params.showSupportsThinking === false) {
    return NO_THINKING_CAPABILITY;
  }

  // 3) Known binary-toggle reasoning models (DeepSeek-R1, QwQ, Qwen3/3.5, Gemma 4, GLM-4.5+, Magistral, etc.)
  if (/\br1\b|deepseek-r1|deepseek-reasoner|qwq|qvq|thinking|reason|gemini-2\.5-(?:pro|flash)|magistral|minimax-m2|cogito|seed-oss|nemotron-(?:nano|super|ultra)|glm-(?:4\.[5-9]|5)\b/.test(name)) {
    return TOGGLE_THINKING_CAPABILITY;
  }
  // Qwen3 / Qwen3.5 support thinking toggle by default unless explicitly non-thinking coder/instruct/base/embedding variants
  if (/(?:^|\/)qwen3(?:\.\d+)?\b/.test(name) && !/(?:^|[-_/:])(?:coder|instruct|base|embed|embedding)\b/.test(name)) {
    return TOGGLE_THINKING_CAPABILITY;
  }
  // Gemma 4 natively supports thinking toggle (excluding embedding variants)
  if (/(?:^|\/)gemma-?4\b/.test(name) && !/(?:^|[-_/:])(?:embed|embedding)\b/.test(name)) {
    return TOGGLE_THINKING_CAPABILITY;
  }

  return NO_THINKING_CAPABILITY;
}

/**
 * Clamps any saved thinking level to a valid option for the active model's capability.
 */
export function clampThinkingLevelForCapability(
  requested: ThinkingEffort | undefined,
  capability: ModelThinkingCapability,
  thinkEnabled = true
): ThinkingEffort {
  if (capability.mode === 'none') return 'off';

  if (capability.mode === 'toggle') {
    if (!thinkEnabled || requested === 'off') return 'off';
    return 'medium';
  }

  const levels = capability.levels;
  if (levels.length === 0) return capability.defaultLevel;

  const effectiveRequested: ThinkingEffort =
    requested && isThinkingEffort(requested)
      ? requested
      : thinkEnabled
      ? capability.defaultLevel
      : 'off';

  if (levels.includes(effectiveRequested)) {
    return effectiveRequested;
  }

  // If user requested 'off' but model cannot disable thinking, pick lowest supported level.
  if (effectiveRequested === 'off' && !capability.canDisable) {
    return levels[0];
  }

  // Pick the closest valid level by rank (preferring higher rank on a tie, e.g. 'medium' -> 'high' on ['low', 'high']).
  const targetRank = EFFORT_RANK[effectiveRequested];
  let best = levels[0];
  let bestDist = Math.abs(EFFORT_RANK[best] - targetRank);
  for (let i = 1; i < levels.length; i++) {
    const candidate = levels[i];
    const dist = Math.abs(EFFORT_RANK[candidate] - targetRank);
    if (dist < bestDist || (dist === bestDist && EFFORT_RANK[candidate] > EFFORT_RANK[best])) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

export type OllamaThinkWireValue = boolean | 'low' | 'medium' | 'high' | undefined;

/**
 * Computes the native Ollama `/api/chat` `think` field:
 * - `undefined` for models without thinking support (prevents Ollama HTTP 400 errors)
 * - `boolean` for binary-toggle thinking models
 * - `'low' | 'medium' | 'high'` for multi-level Ollama models (e.g., gpt-oss)
 */
export function resolveOllamaThinkParam(
  capability: ModelThinkingCapability,
  thinkEnabled: boolean,
  thinkingLevel?: ThinkingEffort
): OllamaThinkWireValue {
  if (capability.mode === 'none') return undefined;
  if (capability.mode === 'toggle') {
    return thinkEnabled !== false;
  }
  const clamped = clampThinkingLevelForCapability(thinkingLevel, capability, thinkEnabled);
  if (clamped === 'off') {
    return capability.canDisable ? false : 'low';
  }
  if (clamped === 'minimal') return 'low';
  return clamped;
}

export type OpenAiReasoningEffortValue = 'minimal' | 'low' | 'medium' | 'high' | undefined;

/**
 * Computes `reasoning_effort` for OpenAI / xAI / OpenAI-compatible multi-level reasoning models.
 * Returns `undefined` for non-thinking or binary-toggle models so unsupported parameters are never sent.
 */
export function resolveOpenAiReasoningEffort(
  capability: ModelThinkingCapability,
  thinkEnabled: boolean,
  thinkingLevel?: ThinkingEffort
): OpenAiReasoningEffortValue {
  if (capability.mode !== 'levels') return undefined;
  const clamped = clampThinkingLevelForCapability(thinkingLevel, capability, thinkEnabled);
  if (clamped === 'off') return undefined;
  return clamped;
}

/**
 * Computes the Anthropic extended thinking token budget for a given effort level.
 * Returns `null` when thinking is off.
 */
export function resolveAnthropicThinkingBudget(params: {
  thinkEnabled: boolean;
  thinkingLevel?: ThinkingEffort;
  maxTokens: number;
  maxThinkingTokens?: number;
}): number | null {
  const { thinkEnabled, thinkingLevel, maxTokens, maxThinkingTokens } = params;
  if (maxTokens < 1536) return null;

  const level: ThinkingEffort =
    thinkingLevel && isThinkingEffort(thinkingLevel)
      ? thinkingLevel
      : thinkEnabled
      ? 'medium'
      : 'off';

  if (level === 'off') return null;

  const levelPreset =
    level === 'minimal' || level === 'low'
      ? 1024
      : level === 'high'
      ? 8192
      : 3072;

  const explicitCap =
    typeof maxThinkingTokens === 'number' && Number.isFinite(maxThinkingTokens) && maxThinkingTokens > 0
      ? Math.round(maxThinkingTokens)
      : null;

  const target = explicitCap ? Math.min(levelPreset, explicitCap) : levelPreset;
  return Math.max(1024, Math.min(maxTokens - 512, target));
}
