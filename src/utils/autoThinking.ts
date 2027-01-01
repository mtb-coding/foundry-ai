import type {
  AutoThinkClassifierMode,
  AutoThinkSensitivity,
  CloudProviderId,
  InferenceSettings,
  MessageThinkingDecision,
  ModelThinkingCapability,
  ThinkingEffort,
} from '../types/harness';
import { completeCloudChat } from './cloudClient';
import { foundryAuthHeaders } from './foundryAuth';
import {
  isOllamaSystemOneDecisionModel,
  parseDecisionModelSpec,
  parseOllamaSystemOneResponse,
} from './modelRouting';
import {
  canReuseAuxiliaryCachePrefix,
  type OllamaCachePrefix,
} from './ollamaClient';
import { completeOpenAiChat } from './openaiClient';
import type { RegenerateModifierId } from './regenerateModifiers';
import {
  THINKING_LEVEL_META,
  clampThinkingLevelForCapability,
  isThinkingEffort,
} from './thinkingLevels';

export interface AutoThinkInput {
  promptText: string;
  capability: ModelThinkingCapability;
  planMode?: boolean;
  deepResearchMode?: boolean;
  voiceMode?: boolean;
  attachmentsCount?: number;
  hasCodeOrDocAttachments?: boolean;
  quotesCount?: number;
  previousAssistantText?: string;
  previousUserText?: string;
  regenerateModifier?: RegenerateModifierId;
  sensitivity?: AutoThinkSensitivity;
}

export interface AutoThinkResolution {
  applied: boolean;
  thinkEnabled: boolean;
  level: ThinkingEffort;
  decision?: MessageThinkingDecision;
}

export interface ResolveAutoThinkingAsyncParams extends AutoThinkInput {
  model: string;
  settings: InferenceSettings;
  cachePrefix?: OllamaCachePrefix;
  classifierMode?: AutoThinkClassifierMode;
  precomputedThinkingProbabilities?: Record<string, number>;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_AI_TIMEOUT_MS = 2500;
const DECISION_CACHE_MAX_ENTRIES = 64;
const DECISION_CACHE_TTL_MS = 300_000;
const probeIgnoresDisableModels = new Set<string>();
const unavailableCloudProbeModels = new Set<string>();
const decisionResultCache = new Map<
  string,
  { resolution: AutoThinkResolution; expiresAt: number }
>();

const CLOUD_FAST_PROBE_SIBLING: Partial<Record<CloudProviderId, string>> = {
  gemini: 'gemini-3.5-flash-lite',
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-3-5-haiku-latest',
  deepseek: 'deepseek-chat',
  mistral: 'mistral-small-latest',
  xai: 'grok-3',
};

/** Clears learned probe guards and the decision LRU cache (for tests). */
export function resetAutoThinkProbeCacheForTests(): void {
  probeIgnoresDisableModels.clear();
  unavailableCloudProbeModels.clear();
  decisionResultCache.clear();
}

function getProbeCacheKey(settings: Pick<InferenceSettings, 'provider' | 'endpoint' | 'openaiEndpoint' | 'cloudProvider'>, model: string): string {
  const provider = settings.provider || 'ollama';
  const base =
    provider === 'openai'
      ? settings.openaiEndpoint || ''
      : provider === 'cloud'
      ? settings.cloudProvider || 'cloud'
      : settings.endpoint || '';
  return `${provider}::${base.trim().replace(/\/+$/, '').toLowerCase()}::${model.trim().toLowerCase()}`;
}

/**
 * Returns a fast, low-cost non-reasoning sibling model for cloud Auto Think probes
 * when running in `'auto'` classifier mode (or `null` if unavailable / disabled).
 */
export function resolveFastCloudProbeModel(
  settings: Pick<InferenceSettings, 'provider' | 'endpoint' | 'openaiEndpoint' | 'cloudProvider'>,
  activeModel: string,
  classifierMode: AutoThinkClassifierMode = 'auto'
): string | null {
  if (settings.provider !== 'cloud' || classifierMode !== 'auto') return null;
  const cloudProvider = settings.cloudProvider || 'gemini';
  const sibling = CLOUD_FAST_PROBE_SIBLING[cloudProvider];
  if (!sibling) return null;
  if (sibling.trim().toLowerCase() === activeModel.trim().toLowerCase()) return null;
  const key = getProbeCacheKey(settings, sibling);
  if (unavailableCloudProbeModels.has(key)) return null;
  return sibling;
}

const EFFORT_ORDER: readonly ThinkingEffort[] = ['off', 'minimal', 'low', 'medium', 'high'];

const SENSITIVITY_BIAS: Record<AutoThinkSensitivity, number> = {
  conservative: -12,
  balanced: 0,
  thorough: 12,
};

function getLowestSupported(capability: ModelThinkingCapability): {
  thinkEnabled: boolean;
  level: ThinkingEffort;
} {
  if (capability.mode === 'none') {
    return { thinkEnabled: false, level: 'off' };
  }
  if (capability.mode === 'toggle') {
    return { thinkEnabled: false, level: 'off' };
  }
  if (capability.canDisable && capability.levels.includes('off')) {
    return { thinkEnabled: false, level: 'off' };
  }
  const first = capability.levels[0] || 'low';
  return { thinkEnabled: first !== 'off', level: first };
}

function getHighestSupported(capability: ModelThinkingCapability): {
  thinkEnabled: boolean;
  level: ThinkingEffort;
} {
  if (capability.mode === 'none') {
    return { thinkEnabled: false, level: 'off' };
  }
  if (capability.mode === 'toggle') {
    return { thinkEnabled: true, level: 'medium' };
  }
  const last = capability.levels[capability.levels.length - 1] || 'high';
  return { thinkEnabled: last !== 'off', level: last };
}

function stepCapabilityLevel(
  current: ThinkingEffort,
  delta: number,
  capability: ModelThinkingCapability
): { thinkEnabled: boolean; level: ThinkingEffort } {
  if (capability.mode === 'none') {
    return { thinkEnabled: false, level: 'off' };
  }
  if (capability.mode === 'toggle') {
    const nextEnabled = delta > 0 ? true : delta < 0 ? false : current !== 'off';
    return { thinkEnabled: nextEnabled, level: nextEnabled ? 'medium' : 'off' };
  }
  const levels = capability.levels;
  if (levels.length === 0) {
    return { thinkEnabled: current !== 'off', level: current };
  }
  const currentIdx = levels.indexOf(current);
  const baseIdx = currentIdx >= 0 ? currentIdx : 0;
  const nextIdx = Math.max(0, Math.min(levels.length - 1, baseIdx + delta));
  const next = levels[nextIdx];
  return { thinkEnabled: next !== 'off', level: next };
}

function mapScoreToCapability(
  score: number,
  capability: ModelThinkingCapability
): { thinkEnabled: boolean; level: ThinkingEffort } {
  if (capability.mode === 'none') {
    return { thinkEnabled: false, level: 'off' };
  }
  if (capability.mode === 'toggle') {
    const thinkEnabled = score >= 38;
    return { thinkEnabled, level: thinkEnabled ? 'medium' : 'off' };
  }

  const levels = capability.levels;
  const hasOff = levels.includes('off');
  const hasMinimal = levels.includes('minimal');
  const hasLow = levels.includes('low');
  const hasMedium = levels.includes('medium');
  const hasHigh = levels.includes('high');

  // 2-level models (e.g. Grok 3 Mini: low / high)
  if (levels.length === 2 && hasLow && hasHigh) {
    const level: ThinkingEffort = score >= 55 ? 'high' : 'low';
    return { thinkEnabled: true, level };
  }

  // 4-level with off (e.g. Claude 3.7 / Sonnet 4 / Opus 4)
  if (hasOff && hasLow && hasMedium && hasHigh) {
    const level: ThinkingEffort =
      score < 20 ? 'off' : score < 42 ? 'low' : score < 68 ? 'medium' : 'high';
    return { thinkEnabled: level !== 'off', level };
  }

  // 4-level with minimal (e.g. Gemini 3 / GPT-5)
  if (hasMinimal && hasLow && hasMedium && hasHigh) {
    const level: ThinkingEffort =
      score < 20 ? 'minimal' : score < 42 ? 'low' : score < 68 ? 'medium' : 'high';
    return { thinkEnabled: true, level };
  }

  // 3-level (e.g. gpt-oss / Gemini 4 / o1 / o3 / o4)
  if (hasLow && hasMedium && hasHigh) {
    const level: ThinkingEffort = score < 38 ? 'low' : score < 68 ? 'medium' : 'high';
    return { thinkEnabled: true, level };
  }

  // Generic fallback for custom template level lists
  const target: ThinkingEffort =
    score < 20 ? (capability.canDisable ? 'off' : 'minimal') : score < 42 ? 'low' : score < 68 ? 'medium' : 'high';
  const clamped = clampThinkingLevelForCapability(target, capability, target !== 'off');
  return { thinkEnabled: clamped !== 'off', level: clamped };
}

function applyContextualConstraints(params: {
  base: { thinkEnabled: boolean; level: ThinkingEffort };
  capability: ModelThinkingCapability;
  planMode?: boolean;
  deepResearchMode?: boolean;
  voiceMode?: boolean;
  regenerateModifier?: RegenerateModifierId;
  heuristicScore?: number;
  baseSource: NonNullable<MessageThinkingDecision['source']>;
  baseReason: string;
}): {
  thinkEnabled: boolean;
  level: ThinkingEffort;
  source: NonNullable<MessageThinkingDecision['source']>;
  reason: string;
} {
  let { thinkEnabled, level } = params.base;
  let source = params.baseSource;
  let reason = params.baseReason;
  const { capability } = params;

  if (params.regenerateModifier === 'more_detailed') {
    const bumped = stepCapabilityLevel(level, 1, capability);
    thinkEnabled = bumped.thinkEnabled;
    level = bumped.level;
    source = 'modifier';
    reason = 'Boosted for detailed regeneration';
  } else if (params.regenerateModifier === 'shorter' || params.regenerateModifier === 'simpler') {
    const lowered = stepCapabilityLevel(level, -1, capability);
    thinkEnabled = lowered.thinkEnabled;
    level = lowered.level;
    source = 'modifier';
    reason = 'Reduced for concise regeneration';
  }

  if (params.deepResearchMode) {
    const high = getHighestSupported(capability);
    thinkEnabled = high.thinkEnabled;
    level = high.level;
    source = 'mode_floor';
    reason = 'Deep Research mode';
  } else if (params.planMode) {
    if (capability.mode === 'toggle' && !thinkEnabled) {
      thinkEnabled = true;
      level = 'medium';
      source = 'mode_floor';
      reason = 'Plan mode';
    } else if (capability.mode === 'levels') {
      const targetFloor = clampThinkingLevelForCapability('medium', capability, true);
      if (EFFORT_ORDER.indexOf(level) < EFFORT_ORDER.indexOf(targetFloor)) {
        level = targetFloor;
        thinkEnabled = level !== 'off';
        source = 'mode_floor';
        reason = 'Plan mode floor';
      }
    }
  }

  if (params.voiceMode && !params.deepResearchMode && !params.planMode) {
    const maxVoiceEffort: ThinkingEffort =
      typeof params.heuristicScore === 'number' && params.heuristicScore >= 70 ? 'medium' : 'low';
    if (capability.mode === 'toggle') {
      if (thinkEnabled && typeof params.heuristicScore === 'number' && params.heuristicScore < 58) {
        thinkEnabled = false;
        level = 'off';
        source = 'voice_cap';
        reason = 'Fast voice reply';
      }
    } else if (capability.mode === 'levels') {
      const capped = clampThinkingLevelForCapability(maxVoiceEffort, capability, true);
      if (EFFORT_ORDER.indexOf(level) > EFFORT_ORDER.indexOf(capped)) {
        level = capped;
        thinkEnabled = level !== 'off';
        source = 'voice_cap';
        reason = 'Latency cap for Voice Mode';
      }
    }
  }

  return { thinkEnabled, level, source, reason };
}

const EXPLICIT_DEEP_RE =
  /\b(think\s+(?:carefully|deeply|harder|through\s+this)|step[\s-]+by[\s-]+step|reason\s+through|double[\s-]check|prove\s+(?:that|it|this)|rigorous(?:ly)?|first\s+principles|deep\s+dive|ultrathink|edge\s+cases?)\b/i;

const EXPLICIT_FAST_RE =
  /\b(quick\s+answer|don['’]?t\s+overthink|no\s+need\s+to\s+overthink|just\s+(?:give|tell)\s+me\s+(?:the|a)\s+answer|one[\s-]liner|tl;?dr|briefly|in\s+one\s+sentence)\b/i;

const TRIVIAL_PLEASANTRY_RE =
  /^\s*(?:hi|hello|hey|yo|hiya|thanks|thank\s+you|ty|thx|ok|okay|k|cool|nice|great|awesome|got\s+it|sounds\s+good|makes\s+sense|perfect|bye|goodbye|see\s+ya|good\s+(?:morning|afternoon|evening|night))[\s!.✨👍🙏]*$/i;

const MATH_PROOF_RE =
  /\b(prove|proof|theorem|lemma|derive|derivation|formal(?:ly)?|invariant|linearizab\w*|integral|differential|eigen\w*|matrix|bayesian|probability|combinatoric\w*|modular\s+arithmetic|prime\s+number|bijection|induction|contradiction|equation|calculus|algebra|solve\s+for|riddle|puzzle)\b|\$\$|\\(?:frac|sum|int|sqrt|forall|exists|implies)\b/i;

const HARD_SYSTEMS_RE =
  /\b(concurrency|deadlock|race\s+condition|distributed\s+system|consensus|raft|paxos|big[\s-]?o|time\s+complexity|space\s+complexity|asymptotic|security\s+audit|vulnerabilit\w*|exploit|threat\s+model|architect(?:ure|ural)?|root\s+cause|memory\s+leak|profiling|bottleneck|lock[\s-]?free|atomicity|idempoten\w*)\b/i;

const CODING_DEBUG_RE =
  /\b(debug|traceback|stack\s*trace|exception|typeerror|referenceerror|segfault|refactor|implement|algorithm|migration|schema|sql|regex|unit\s+test|integration\s+test|compile|typescript|javascript|python|rust|golang|react|hook|component|endpoint|api|patch|diff|bug|fix|optimize|crash|hangs?|timeout)\b|```|(?:^|[\s(`"'/])[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cpp|c|h|cs|rb|php|swift|sql|html|css|json|yaml|yml|toml)\b/i;

const ANALYSIS_MULTI_RE =
  /\b(trade[\s-]?offs?|compare|comparison|evaluate|pros\s+and\s+cons|strategy|design\s+doc|implications|analyze|analysis|why\s+does|explain\s+why|how\s+does\s+.+\s+work|without\s+breaking|must\s+handle|constraints?|edge\s+case)\b/i;

const SIMPLE_LOOKUP_RE =
  /^\s*(?:what\s+(?:is|are|was|were)\s+(?:the\s+)?(?:capital|meaning|definition|date|year|syntax)|define|translate|spell|how\s+do\s+you\s+spell|convert\s+\d+|who\s+(?:is|was|wrote|invented)|when\s+(?:is|was|did))\b/i;

const SHORT_FOLLOWUP_REASON_RE =
  /\b(why|how\s+come|prove|still\s+(?:failing|broken|wrong|error)|error|bug|crash|optimize|faster|o\(n|big[\s-]?o|fix|edge\s+case|instead|better\s+way|double[\s-]check|verify|are\s+you\s+sure)\b/i;

/**
 * Stage 0 instant pre-gate (< 1ms, zero network/model calls).
 * Handles unsupported models, explicit user depth cues, Deep Research, and trivial pleasantries.
 */
export function evaluateAutoThinkPreGate(input: AutoThinkInput): AutoThinkResolution | null {
  const { capability, planMode, deepResearchMode, voiceMode, regenerateModifier } = input;
  if (capability.mode === 'none') {
    return { applied: false, thinkEnabled: false, level: 'off' };
  }

  const text = (input.promptText || '').trim();
  const hasAttachments = (input.attachmentsCount || 0) > 0;
  const hasQuotes = (input.quotesCount || 0) > 0;

  // Explicit user deep-reasoning request (highest priority unless fast cue contradicts)
  if (EXPLICIT_DEEP_RE.test(text) && !EXPLICIT_FAST_RE.test(text)) {
    const high = getHighestSupported(capability);
    const constrained = applyContextualConstraints({
      base: high,
      capability,
      planMode,
      deepResearchMode,
      voiceMode,
      regenerateModifier,
      heuristicScore: 90,
      baseSource: 'explicit_override',
      baseReason: 'Requested careful reasoning',
    });
    return {
      applied: true,
      thinkEnabled: constrained.thinkEnabled,
      level: constrained.level,
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: constrained.thinkEnabled,
        level: constrained.level,
        score: 90,
        reason: constrained.reason,
        source: constrained.source,
        latencyMs: 0,
      },
    };
  }

  // Deep Research always floors at highest effort
  if (deepResearchMode) {
    const high = getHighestSupported(capability);
    return {
      applied: true,
      thinkEnabled: high.thinkEnabled,
      level: high.level,
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: high.thinkEnabled,
        level: high.level,
        score: 92,
        reason: 'Deep Research mode',
        source: 'mode_floor',
        latencyMs: 0,
      },
    };
  }

  // Explicit quick/no-overthink request
  if (EXPLICIT_FAST_RE.test(text)) {
    const low = getLowestSupported(capability);
    const constrained = applyContextualConstraints({
      base: low,
      capability,
      planMode,
      deepResearchMode: false,
      voiceMode,
      regenerateModifier,
      heuristicScore: 10,
      baseSource: 'explicit_override',
      baseReason: 'Requested concise direct answer',
    });
    return {
      applied: true,
      thinkEnabled: constrained.thinkEnabled,
      level: constrained.level,
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: constrained.thinkEnabled,
        level: constrained.level,
        score: 10,
        reason: constrained.reason,
        source: constrained.source,
        latencyMs: 0,
      },
    };
  }

  // Toggle models in Plan Mode always think
  if (planMode && capability.mode === 'toggle') {
    const loweredByMod =
      regenerateModifier === 'shorter' || regenerateModifier === 'simpler';
    return {
      applied: true,
      thinkEnabled: true,
      level: 'medium',
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: true,
        level: 'medium',
        score: loweredByMod ? 55 : 70,
        reason: 'Plan mode',
        source: 'mode_floor',
        latencyMs: 0,
      },
    };
  }

  // Trivial 1-4 word pleasantries with zero attachments, quotes, or questions
  if (
    !hasAttachments &&
    !hasQuotes &&
    !planMode &&
    text.length > 0 &&
    !text.includes('?') &&
    !text.includes('```') &&
    TRIVIAL_PLEASANTRY_RE.test(text)
  ) {
    const low = getLowestSupported(capability);
    const constrained = applyContextualConstraints({
      base: low,
      capability,
      planMode: false,
      deepResearchMode: false,
      voiceMode,
      regenerateModifier,
      heuristicScore: 5,
      baseSource: 'fast_path',
      baseReason: 'Simple greeting or acknowledgment',
    });
    return {
      applied: true,
      thinkEnabled: constrained.thinkEnabled,
      level: constrained.level,
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: constrained.thinkEnabled,
        level: constrained.level,
        score: 5,
        reason: constrained.reason,
        source: constrained.source,
        latencyMs: 0,
      },
    };
  }

  return null;
}

/**
 * Deterministic multi-signal heuristic scorer (0..100).
 * Used for instant live composer previews, Demo Mode, heuristic-only settings, and AI fallback.
 */
export function evaluateHeuristicAutoThinking(input: AutoThinkInput): AutoThinkResolution {
  const { capability } = input;
  if (capability.mode === 'none') {
    return { applied: false, thinkEnabled: false, level: 'off' };
  }

  const preGate = evaluateAutoThinkPreGate(input);
  if (preGate) return preGate;

  const text = (input.promptText || '').trim();
  const words = text ? text.split(/\s+/).length : 0;
  const questionMarks = (text.match(/\?/g) || []).length;
  const hasListOrSteps = /(?:^|\n)\s*(?:[-*+]|\d+[.)])\s+/m.test(text);
  const hasPriorContext = Boolean(
    (input.previousAssistantText && input.previousAssistantText.trim()) ||
      (input.previousUserText && input.previousUserText.trim())
  );

  let score = 20;
  const reasons: string[] = [];

  if (MATH_PROOF_RE.test(text)) {
    score += 46;
    reasons.push('math/logic reasoning');
  }
  if (HARD_SYSTEMS_RE.test(text)) {
    score += 40;
    reasons.push('systems/architecture analysis');
  }
  if (CODING_DEBUG_RE.test(text)) {
    score += 28;
    reasons.push('coding/debugging');
  }
  if (ANALYSIS_MULTI_RE.test(text)) {
    score += 18;
    reasons.push('analytical trade-offs');
  }

  // Structural complexity signals
  if (questionMarks >= 2) {
    score += 12;
    if (reasons.length === 0) reasons.push('multi-part question');
  }
  if (hasListOrSteps) {
    score += 10;
  }
  if (words > 150) {
    score += 18;
    if (reasons.length === 0) reasons.push('detailed prompt');
  } else if (words > 80) {
    score += 10;
  }

  // Attachments & quoted follow-ups
  if (input.hasCodeOrDocAttachments) {
    score += 20;
    reasons.push('attached code/docs');
  } else if ((input.attachmentsCount || 0) > 0) {
    score += 14;
    reasons.push('attached files');
  }
  if ((input.quotesCount || 0) > 0) {
    score += 10;
  }

  // Protect short technical follow-ups from being treated as trivial
  const shortFollowupMatched =
    words > 0 && words < 14 && hasPriorContext && SHORT_FOLLOWUP_REASON_RE.test(text);
  if (shortFollowupMatched) {
    score += 28;
    if (reasons.length === 0) reasons.push('technical follow-up');
  }

  // Light factual lookup / translation discount when no technical signals fired
  const hasTechnical =
    MATH_PROOF_RE.test(text) ||
    HARD_SYSTEMS_RE.test(text) ||
    CODING_DEBUG_RE.test(text) ||
    ANALYSIS_MULTI_RE.test(text) ||
    shortFollowupMatched ||
    Boolean(input.hasCodeOrDocAttachments) ||
    (input.attachmentsCount || 0) > 0;

  if (!hasTechnical && SIMPLE_LOOKUP_RE.test(text) && words <= 18) {
    score -= 18;
    reasons.push('simple lookup');
  } else if (!hasTechnical && words > 0 && words <= 10 && !text.includes('?')) {
    score -= 12;
  }

  // Apply regenerate modifier score shift before bucket mapping
  if (input.regenerateModifier === 'more_detailed') {
    score += 18;
  } else if (input.regenerateModifier === 'shorter' || input.regenerateModifier === 'simpler') {
    score -= 16;
  }

  // Apply user sensitivity bias
  const sensitivity: AutoThinkSensitivity = input.sensitivity || 'balanced';
  score += SENSITIVITY_BIAS[sensitivity];
  score = Math.max(0, Math.min(100, Math.round(score)));

  const mapped = mapScoreToCapability(score, capability);
  const baseReason =
    reasons.length > 0
      ? `Local heuristic: ${reasons.slice(0, 2).join(', ')}`
      : score < 25
      ? 'Straightforward query'
      : score < 55
      ? 'Moderate complexity'
      : 'Multi-step reasoning';

  // Note: regenerateModifier already adjusted score above; don't double-step it here.
  const constrained = applyContextualConstraints({
    base: mapped,
    capability,
    planMode: input.planMode,
    deepResearchMode: input.deepResearchMode,
    voiceMode: input.voiceMode,
    heuristicScore: score,
    baseSource: 'heuristic',
    baseReason,
  });

  return {
    applied: true,
    thinkEnabled: constrained.thinkEnabled,
    level: constrained.level,
    decision: {
      mode: 'auto',
      capabilityMode: capability.mode,
      thinkEnabled: constrained.thinkEnabled,
      level: constrained.level,
      score,
      reason: constrained.reason,
      source: constrained.source,
      latencyMs: 0,
    },
  };
}

function buildClassifierUserContent(input: AutoThinkInput): string {
  const parts: string[] = [];
  if (input.planMode) parts.push('Mode: Plan (architecture/planning)');
  if (input.deepResearchMode) parts.push('Mode: Deep Research');
  if (input.voiceMode) parts.push('Mode: Voice Chat (prefer low latency)');
  if (input.attachmentsCount && input.attachmentsCount > 0) {
    parts.push(
      `Attachments: ${input.attachmentsCount}${input.hasCodeOrDocAttachments ? ' (includes code/document)' : ''}`
    );
  }
  if (input.quotesCount && input.quotesCount > 0) {
    parts.push(`Quoted excerpts: ${input.quotesCount}`);
  }
  const text = (input.promptText || '').trim();
  if (text.length < 120 && input.previousAssistantText && input.previousAssistantText.trim()) {
    const snippet = input.previousAssistantText.replace(/\s+/g, ' ').trim().slice(0, 180);
    parts.push(`Previous assistant reply snippet: "${snippet}"`);
  }
  parts.push(`User query:\n${text.slice(0, 2000) || '(attachment-only request)'}`);
  return parts.join('\n');
}

function buildClassifierSystemPrompt(
  capability: ModelThinkingCapability,
  sensitivity: AutoThinkSensitivity
): string {
  const biasLine =
    sensitivity === 'conservative'
      ? 'Bias: prefer skipping/lowering thinking unless the query genuinely needs multi-step reasoning.'
      : sensitivity === 'thorough'
      ? 'Bias: when unsure, prefer enabling or stepping up thinking for better accuracy.'
      : 'Bias: balanced between speed and accuracy.';

  if (capability.mode === 'toggle') {
    return [
      'Query-complexity router. 0=direct reply (no thinking), 1=extended thinking.',
      biasLine,
      '"What is the capital of France?" -> 0',
      '"Translate good morning to Spanish" -> 0',
      '"A bat and ball cost $1.10; bat costs $1 more than ball. Ball cost?" -> 1',
      '"Fix why my async cache drops updates under load" -> 1',
      'Reply with a single digit only: 0 or 1.',
    ].join('\n');
  }

  const levelDescriptions: Record<ThinkingEffort, string> = {
    off: 'greetings, simple facts, translations, trivial rewrites',
    minimal: 'greetings, simple facts, translations, quick one-liners',
    low: 'straightforward explanations, short summaries, single-step tasks',
    medium: 'standard coding, debugging, comparisons, multi-part requests, docs',
    high: 'formal math/proofs, tricky riddles, concurrency/security audits, architecture',
  };
  const validLevels = capability.levels;
  const indices = validLevels.map((_, idx) => idx);
  const rubric = validLevels.map((l, idx) => `${idx}=${l}: ${levelDescriptions[l]}`).join('\n');
  return [
    'Query-complexity router. Pick the single best reasoning effort digit:',
    biasLine,
    rubric,
    `Reply with a single digit only (${indices.join(', ')}).`,
  ].join('\n');
}

function buildInlineCacheClassifierPrompt(
  capability: ModelThinkingCapability,
  sensitivity: AutoThinkSensitivity
): string {
  const biasNote =
    sensitivity === 'conservative'
      ? ' Prefer lower effort when borderline.'
      : sensitivity === 'thorough'
      ? ' Prefer higher effort when borderline.'
      : '';
  if (capability.mode === 'toggle') {
    return `[INTERNAL ROUTER — do not answer the conversation. Reply with 1 digit only: 0=no thinking, 1=use thinking.${biasNote}]`;
  }
  return `[INTERNAL ROUTER — do not answer the conversation. Reply with 1 digit only (${capability.levels
    .map((l, i) => `${i}=${l}`)
    .join(', ')}).${biasNote}]`;
}

function buildOllamaFormatSchema(capability: ModelThinkingCapability): Record<string, unknown> {
  if (capability.mode === 'toggle') {
    return { type: 'integer', enum: [0, 1] };
  }
  return { type: 'integer', enum: capability.levels.map((_, idx) => idx) };
}

interface ParsedAiClassification {
  thinkEnabled: boolean;
  level: ThinkingEffort;
  reason: string;
}

function parseAiClassification(
  rawText: string,
  capability: ModelThinkingCapability
): ParsedAiClassification | null {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (!cleaned) return null;

  // 0) Fast 1-token single-digit classification (0/1 or level index 0..N-1)
  const digitMatch = cleaned.length <= 16 ? cleaned.match(/^\s*(\d)(?:\b|[.\s]|$)/) : null;
  const exactIntMatch = cleaned.match(/^\s*(\d+)\s*$/);
  const rawDigit = exactIntMatch ? exactIntMatch[1] : digitMatch ? digitMatch[1] : null;
  if (rawDigit !== null) {
    const idx = Number.parseInt(rawDigit, 10);
    if (capability.mode === 'toggle' && (idx === 0 || idx === 1)) {
      return {
        thinkEnabled: idx === 1,
        level: idx === 1 ? 'medium' : 'off',
        reason: 'AI complexity check',
      };
    }
    if (capability.mode === 'levels' && idx >= 0 && idx < capability.levels.length) {
      const level = capability.levels[idx];
      return {
        thinkEnabled: level !== 'off',
        level,
        reason: 'AI complexity check',
      };
    }
  }

  // 1) Legacy JSON object parse (handles raw JSON or fenced JSON with optional reason)
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const obj = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const reason =
        typeof obj.reason === 'string' && obj.reason.trim()
          ? obj.reason.trim().slice(0, 64)
          : 'AI complexity check';
      if (capability.mode === 'toggle' && typeof obj.think === 'boolean') {
        return {
          thinkEnabled: obj.think,
          level: obj.think ? 'medium' : 'off',
          reason,
        };
      }
      if (capability.mode === 'levels' && typeof obj.level === 'string') {
        const lower = obj.level.trim().toLowerCase();
        if (isThinkingEffort(lower)) {
          const clamped = clampThinkingLevelForCapability(lower, capability, lower !== 'off');
          return {
            thinkEnabled: clamped !== 'off',
            level: clamped,
            reason,
          };
        }
      }
    } catch {
      // Fall through to bare token check
    }
  }

  // 2) Safe bare-token fallback (only exact single-word / short labels)
  const lower = cleaned.toLowerCase();
  if (capability.mode === 'toggle') {
    if (/\b(?:true|on|yes)\b/.test(lower) && !/\b(?:false|off|no)\b/.test(lower)) {
      return { thinkEnabled: true, level: 'medium', reason: 'AI complexity check' };
    }
    if (/\b(?:false|off|no)\b/.test(lower) && !/\b(?:true|on|yes)\b/.test(lower)) {
      return { thinkEnabled: false, level: 'off', reason: 'AI complexity check' };
    }
    return null;
  }

  const matchedLevel = capability.levels.find((lvl) => new RegExp(`\\b${lvl}\\b`, 'i').test(lower));
  if (matchedLevel) {
    return {
      thinkEnabled: matchedLevel !== 'off',
      level: matchedLevel,
      reason: 'AI complexity check',
    };
  }
  return null;
}

function pickBestProbabilityClass(
  probabilities: Record<string, number>,
  capability: ModelThinkingCapability
): ParsedAiClassification | null {
  let bestKey = '';
  let bestProb = -1;
  for (const [k, v] of Object.entries(probabilities)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > bestProb) {
      bestProb = v;
      bestKey = k.trim().toLowerCase();
    }
  }
  if (!bestKey) return null;
  const pct = Math.round(Math.max(0, Math.min(1, bestProb)) * 100);
  if (capability.mode === 'toggle') {
    if (bestKey === 'on' || bestKey === 'true' || bestKey === 'think') {
      return { thinkEnabled: true, level: 'medium', reason: `Decision model (${pct}%)` };
    }
    if (bestKey === 'off' || bestKey === 'false' || bestKey === 'direct') {
      return { thinkEnabled: false, level: 'off', reason: `Decision model (${pct}%)` };
    }
    return null;
  }
  if (isThinkingEffort(bestKey)) {
    const clamped = clampThinkingLevelForCapability(bestKey, capability, bestKey !== 'off');
    return {
      thinkEnabled: clamped !== 'off',
      level: clamped,
      reason: `Decision model (${pct}%)`,
    };
  }
  return null;
}

function mapUniversalThinkingProbabilities(
  probabilities: Record<string, number>,
  capability: ModelThinkingCapability,
  sensitivity: AutoThinkSensitivity
): ParsedAiClassification | null {
  const clean = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const rawOff = clean(probabilities.off);
  const rawLow = clean(probabilities.low);
  const rawMed = clean(probabilities.medium);
  const rawHigh = clean(probabilities.high);
  const total = rawOff + rawLow + rawMed + rawHigh;
  if (total <= 0) return null;

  const pOff = rawOff / total;
  const pLow = rawLow / total;
  const pMed = rawMed / total;
  const pHigh = rawHigh / total;

  if (capability.mode === 'toggle') {
    const pThink = pMed + pHigh + 0.35 * pLow;
    const threshold =
      sensitivity === 'conservative' ? 0.58 : sensitivity === 'thorough' ? 0.32 : 0.45;
    const thinkEnabled = pThink >= threshold;
    const pct = Math.round((thinkEnabled ? pThink : 1 - pThink) * 100);
    return {
      thinkEnabled,
      level: thinkEnabled ? 'medium' : 'off',
      reason: `Merged System One (${pct}%)`,
    };
  }

  const expectedScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(pOff * 0 + pLow * 30 + pMed * 58 + pHigh * 90 + SENSITIVITY_BIAS[sensitivity])
    )
  );
  const mapped = mapScoreToCapability(expectedScore, capability);
  return {
    thinkEnabled: mapped.thinkEnabled,
    level: mapped.level,
    reason: 'Merged System One',
  };
}

function getDecisionCacheKey(
  params: ResolveAutoThinkingAsyncParams,
  classifierMode: AutoThinkClassifierMode,
  sensitivity: AutoThinkSensitivity
): string {
  const trimmed = (params.promptText || '').trim();
  const prevSnippet =
    trimmed.length < 120 && params.previousAssistantText
      ? params.previousAssistantText.replace(/\s+/g, ' ').trim().slice(0, 120)
      : '';
  return JSON.stringify([
    getProbeCacheKey(params.settings, params.model),
    params.capability.mode,
    params.capability.levels.join(','),
    classifierMode,
    sensitivity,
    params.settings.modelRouting?.decisionModel || '',
    trimmed.slice(0, 2000),
    params.attachmentsCount || 0,
    Boolean(params.hasCodeOrDocAttachments),
    params.quotesCount || 0,
    prevSnippet,
    Boolean(params.planMode),
    Boolean(params.deepResearchMode),
    Boolean(params.voiceMode),
    params.regenerateModifier || '',
  ]);
}

function getCachedDecision(key: string): AutoThinkResolution | null {
  const entry = decisionResultCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    decisionResultCache.delete(key);
    return null;
  }
  // Refresh insertion order for simple LRU eviction.
  decisionResultCache.delete(key);
  decisionResultCache.set(key, entry);
  return {
    ...entry.resolution,
    ...(entry.resolution.decision
      ? { decision: { ...entry.resolution.decision, latencyMs: 0 } }
      : {}),
  };
}

function setCachedDecision(key: string, resolution: AutoThinkResolution): void {
  if (decisionResultCache.size >= DECISION_CACHE_MAX_ENTRIES) {
    const oldestKey = decisionResultCache.keys().next().value;
    if (oldestKey !== undefined) decisionResultCache.delete(oldestKey);
  }
  decisionResultCache.set(key, {
    resolution: {
      ...resolution,
      ...(resolution.decision ? { decision: { ...resolution.decision } } : {}),
    },
    expiresAt: Date.now() + DECISION_CACHE_TTL_MS,
  });
}

function buildDecisionCandidates(capability: ModelThinkingCapability): Array<{
  key: string;
  label: string;
  description: string;
}> {
  if (capability.mode === 'toggle') {
    return [
      {
        key: 'off',
        label: 'Direct',
        description:
          'Simple greetings, factual lookups, translations, quick rewrites, or straightforward single-step requests that do not benefit from extended reasoning.',
      },
      {
        key: 'on',
        label: 'Think',
        description:
          'Math, logic puzzles/riddles, coding/debugging, architecture trade-offs, multi-constraint tasks, or analyzing complex documents.',
      },
    ];
  }
  const descriptions: Record<ThinkingEffort, string> = {
    off: 'Trivial greetings, simple factual lookups, translations, or quick rewrites needing zero extended reasoning.',
    minimal: 'Trivial greetings, simple factual lookups, translations, or quick one-line responses.',
    low: 'Straightforward explanations, brief summaries, or simple single-step questions.',
    medium: 'Standard coding, debugging, comparisons, multi-part prompts, or analyzing attached documents.',
    high: 'Formal proofs, math, tricky reasoning traps, concurrency/security audits, or complex architecture design.',
  };
  return capability.levels.map((level) => ({
    key: level,
    label: THINKING_LEVEL_META[level].label,
    description: descriptions[level],
  }));
}

async function classifyWithDecisionModel(params: {
  input: AutoThinkInput;
  settings: InferenceSettings;
  decisionModelSpec: ReturnType<typeof parseDecisionModelSpec>;
  signal: AbortSignal;
  fetchFn: typeof fetch;
}): Promise<ParsedAiClassification | null> {
  const { input, settings, decisionModelSpec, signal, fetchFn } = params;
  const candidates = buildDecisionCandidates(input.capability);
  const stateText = buildClassifierUserContent(input);

  // 1) Cloud Gemini Decisions API
  if (decisionModelSpec.kind === 'gemini') {
    const res = await fetchFn('/api/routing/decide', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({
        decisionModel: decisionModelSpec.model,
        promptText: stateText,
        executionMode: input.deepResearchMode
          ? 'research'
          : input.planMode
          ? 'plan'
          : input.voiceMode
          ? 'voice'
          : 'chat',
        hasImages: Boolean((input.attachmentsCount || 0) > 0 && !input.hasCodeOrDocAttachments),
        candidates: candidates.map((c) => ({
          key: c.key,
          label: c.label,
          model: decisionModelSpec.model,
          description: c.description,
        })),
      }),
      signal,
    });
    if (!res.ok) return null;
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean;
      probabilities?: Record<string, number>;
    } | null;
    if (!payload?.ok || !payload.probabilities) return null;
    return pickBestProbabilityClass(payload.probabilities, input.capability);
  }

  // 2) Local Ollama Decision Model
  if (decisionModelSpec.kind === 'ollama') {
    const cleanEndpoint = (settings.endpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
    const useProxy = (settings.transport || 'proxy') === 'proxy';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (useProxy) {
      headers['x-ollama-url'] = cleanEndpoint;
      Object.assign(headers, foundryAuthHeaders());
    }

    if (isOllamaSystemOneDecisionModel(decisionModelSpec.model)) {
      const url = useProxy ? '/api/ollama/systemone' : `${cleanEndpoint}/v1/systemone`;
      const criteria: Record<string, string> = {};
      for (const c of candidates) criteria[c.key] = c.description;
      const res = await fetchFn(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: decisionModelSpec.model,
          state: stateText,
          questions: {
            route_lane: {
              type: 'choice',
              instructions:
                input.capability.mode === 'toggle'
                  ? 'Should the model use extended chain-of-thought thinking for this user request?'
                  : 'Which reasoning effort level best matches the complexity of this user request?',
              criteria,
            },
          },
        }),
        signal,
      });
      if (!res.ok) return null;
      const payload = await res.json().catch(() => null);
      const parsed = parseOllamaSystemOneResponse(
        payload,
        candidates.map((c) => c.key)
      );
      if (!parsed.ok) return null;
      return pickBestProbabilityClass(parsed.probabilities, input.capability);
    }

    // Standard lightweight Ollama decision model
    const url = useProxy ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
    const sensitivity: AutoThinkSensitivity = input.sensitivity || 'balanced';
    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: decisionModelSpec.model,
        stream: false,
        think: false,
        format: buildOllamaFormatSchema(input.capability),
        messages: [
          { role: 'system', content: buildClassifierSystemPrompt(input.capability, sensitivity) },
          { role: 'user', content: stateText },
        ],
        options: {
          temperature: 0,
          num_predict: 4,
          num_ctx: 2048,
        },
      }),
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      message?: { content?: string };
      response?: string;
    } | null;
    const raw =
      typeof data?.message?.content === 'string'
        ? data.message.content
        : typeof data?.response === 'string'
        ? data.response
        : '';
    return parseAiClassification(raw, input.capability);
  }

  return null;
}

async function classifyWithActiveModel(params: {
  input: AutoThinkInput;
  model: string;
  settings: InferenceSettings;
  cachePrefix?: OllamaCachePrefix;
  fastCloudSibling?: string | null;
  canProbeActiveModel?: boolean;
  signal: AbortSignal;
  fetchFn: typeof fetch;
}): Promise<ParsedAiClassification | null> {
  const {
    input,
    model,
    settings,
    cachePrefix,
    fastCloudSibling,
    canProbeActiveModel = true,
    signal,
    fetchFn,
  } = params;
  const { capability } = input;
  const sensitivity: AutoThinkSensitivity = input.sensitivity || 'balanced';
  const provider = settings.provider || 'ollama';
  const probeKey = getProbeCacheKey(settings, model);
  if (provider !== 'cloud' && probeIgnoresDisableModels.has(probeKey)) return null;

  const sysPrompt = buildClassifierSystemPrompt(capability, sensitivity);
  const userContent = buildClassifierUserContent(input);

  if (provider === 'ollama') {
    const cleanEndpoint = (settings.endpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
    const useProxy = (settings.transport || 'proxy') === 'proxy';
    const url = useProxy ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (useProxy) {
      headers['x-ollama-url'] = cleanEndpoint;
      Object.assign(headers, foundryAuthHeaders());
    }

    const numCtx = settings.numCtx || 4096;
    const usePrefix = canReuseAuxiliaryCachePrefix(cachePrefix, numCtx, 256);
    const messages = usePrefix
      ? [
          ...cachePrefix.wireMessages,
          {
            role: 'user' as const,
            content: `${buildInlineCacheClassifierPrompt(capability, sensitivity)}\n\n${userContent}`,
          },
        ]
      : [
          { role: 'system' as const, content: sysPrompt },
          { role: 'user' as const, content: userContent },
        ];

    const body: Record<string, unknown> = {
      model,
      stream: false,
      format: buildOllamaFormatSchema(capability),
      think: capability.canDisable ? false : 'low',
      messages,
      options: {
        temperature: 0,
        // Keep num_ctx identical to the main turn so Ollama does not reload the runner or KV cache.
        num_ctx: numCtx,
        num_predict: 4,
      },
    };
    if (usePrefix && cachePrefix.tools && cachePrefix.tools.length > 0) {
      body.tools = cachePrefix.tools;
    }

    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      message?: { content?: string; thinking?: string };
      response?: string;
      thinking?: string;
    } | null;
    const content = String(data?.message?.content ?? data?.response ?? '').trim();
    const thinking = String(data?.message?.thinking ?? data?.thinking ?? '').trim();
    if (
      (!content && thinking.length > 0) ||
      (content.startsWith('<think>') && !content.includes('</think>'))
    ) {
      // Model/template ignored think: false — skip future probes for this model in this session.
      probeIgnoresDisableModels.add(probeKey);
      return null;
    }
    return parseAiClassification(content, capability);
  }

  if (provider === 'openai') {
    const raw = await completeOpenAiChat({
      model,
      settings,
      temperature: 0,
      maxTokens: 6,
      disableThinking: true,
      signal,
      fetchImpl: fetchFn,
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userContent },
      ],
    });
    if (raw.startsWith('<think>') && !raw.includes('</think>')) {
      probeIgnoresDisableModels.add(probeKey);
      return null;
    }
    return parseAiClassification(raw, capability);
  }

  if (provider === 'cloud') {
    if (fastCloudSibling) {
      try {
        const siblingRaw = await completeCloudChat({
          model: fastCloudSibling,
          settings,
          temperature: 0,
          maxTokens: 8,
          thinkingLevel: 'off',
          signal,
          fetchImpl: fetchFn,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userContent },
          ],
        });
        const parsedSibling = siblingRaw ? parseAiClassification(siblingRaw, capability) : null;
        if (parsedSibling) return parsedSibling;
        if (!signal.aborted) {
          unavailableCloudProbeModels.add(getProbeCacheKey(settings, fastCloudSibling));
        }
      } catch {
        if (!signal.aborted) {
          unavailableCloudProbeModels.add(getProbeCacheKey(settings, fastCloudSibling));
        }
      }
      if (signal.aborted || !canProbeActiveModel) {
        return null;
      }
    }

    if (!canProbeActiveModel) return null;
    const raw = await completeCloudChat({
      model,
      settings,
      temperature: 0,
      maxTokens: 8,
      thinkingLevel: capability.canDisable ? 'off' : 'minimal',
      signal,
      fetchImpl: fetchFn,
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userContent },
      ],
    });
    return parseAiClassification(raw, capability);
  }

  return null;
}

/**
 * Resolves Auto Think using a fast multi-stage hybrid strategy:
 * 0. Instant pre-gate (< 1ms) for unsupported models, explicit user cues, Deep Research, and trivial pleasantries.
 * 0.5. Merged single-pass System One probabilities (when supplied by model routing) + heuristic confidence band in `'auto'` mode.
 * 1. Compact 1-token AI classification (Decision Model -> fast cloud sibling / zero-VRAM-swap Active Model probe with KV-cache reuse + LRU cache).
 * 2. Deterministic local heuristic fallback on error, timeout, Demo Mode, or ineligible low-minimum models.
 */
export async function resolveAutoThinkingAsync(
  params: ResolveAutoThinkingAsyncParams
): Promise<AutoThinkResolution> {
  const { capability } = params;
  if (capability.mode === 'none') {
    return { applied: false, thinkEnabled: false, level: 'off' };
  }

  const preGate = evaluateAutoThinkPreGate(params);
  if (preGate) return preGate;

  const classifierMode: AutoThinkClassifierMode =
    params.classifierMode || params.settings.autoThinkClassifier || 'auto';
  const sensitivity: AutoThinkSensitivity =
    params.sensitivity || params.settings.autoThinkSensitivity || 'balanced';

  const heuristicRef = evaluateHeuristicAutoThinking({ ...params, sensitivity });

  if (params.settings.demoMode || classifierMode === 'heuristic') {
    return heuristicRef;
  }

  // Stage 0.5a: Reuse merged single-pass Ollama System One thinking probabilities (0 extra requests).
  if (
    params.precomputedThinkingProbabilities &&
    (classifierMode === 'auto' || classifierMode === 'decision_model')
  ) {
    const merged = mapUniversalThinkingProbabilities(
      params.precomputedThinkingProbabilities,
      capability,
      sensitivity
    );
    if (merged) {
      const constrained = applyContextualConstraints({
        base: { thinkEnabled: merged.thinkEnabled, level: merged.level },
        capability,
        planMode: params.planMode,
        deepResearchMode: params.deepResearchMode,
        voiceMode: params.voiceMode,
        regenerateModifier: params.regenerateModifier,
        heuristicScore: heuristicRef.decision?.score,
        baseSource: 'decision_model',
        baseReason: merged.reason,
      });
      return {
        applied: true,
        thinkEnabled: constrained.thinkEnabled,
        level: constrained.level,
        decision: {
          mode: 'auto',
          capabilityMode: capability.mode,
          thinkEnabled: constrained.thinkEnabled,
          level: constrained.level,
          score: heuristicRef.decision?.score,
          reason: constrained.reason,
          source: constrained.source,
          latencyMs: 0,
        },
      };
    }
  }

  // Stage 0.5b: Heuristic confidence band in 'auto' mode (skips AI call for unmistakable extremes).
  if (classifierMode === 'auto') {
    const text = (params.promptText || '').trim();
    const words = text ? text.split(/\s+/).length : 0;
    const score = heuristicRef.decision?.score ?? 50;
    const isConfidentLow =
      SIMPLE_LOOKUP_RE.test(text) &&
      !MATH_PROOF_RE.test(text) &&
      !HARD_SYSTEMS_RE.test(text) &&
      !CODING_DEBUG_RE.test(text) &&
      !ANALYSIS_MULTI_RE.test(text) &&
      !params.planMode &&
      !params.deepResearchMode &&
      (params.attachmentsCount || 0) === 0 &&
      (params.quotesCount || 0) === 0 &&
      words >= 3 &&
      words <= 18 &&
      !SHORT_FOLLOWUP_REASON_RE.test(text) &&
      score <= 12;

    if (isConfidentLow) {
      return {
        ...heuristicRef,
        decision: {
          ...(heuristicRef.decision ?? {
            mode: 'auto',
            capabilityMode: capability.mode,
            thinkEnabled: heuristicRef.thinkEnabled,
            level: heuristicRef.level,
          }),
          source: 'fast_path',
          reason: 'Clear simple lookup',
          latencyMs: 0,
        },
      };
    }

    if (score >= 82) {
      const existingSource = heuristicRef.decision?.source;
      return {
        ...heuristicRef,
        decision: {
          ...(heuristicRef.decision ?? {
            mode: 'auto',
            capabilityMode: capability.mode,
            thinkEnabled: heuristicRef.thinkEnabled,
            level: heuristicRef.level,
          }),
          source: existingSource === 'voice_cap' ? 'voice_cap' : 'fast_path',
          latencyMs: 0,
        },
      };
    }
  }

  const fetchFn = params.fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return heuristicRef;
  }

  const configuredDecisionModel = params.settings.modelRouting?.decisionModel || '';
  const decisionSpec = parseDecisionModelSpec(configuredDecisionModel);
  const hasDecisionModel = decisionSpec.kind !== 'heuristic';

  const fastCloudSibling = resolveFastCloudProbeModel(
    params.settings,
    params.model,
    classifierMode
  );
  const canProbeActiveModel =
    (capability.canDisable || capability.levels.includes('minimal')) &&
    !probeIgnoresDisableModels.has(getProbeCacheKey(params.settings, params.model));

  let useDecision = false;
  let useActiveModel = false;

  if (classifierMode === 'decision_model') {
    useDecision = hasDecisionModel;
  } else if (classifierMode === 'active_model') {
    useActiveModel = canProbeActiveModel;
  } else {
    // 'auto': prefer configured Decision Model, otherwise fast cloud sibling or active model probe
    if (hasDecisionModel) {
      useDecision = true;
    } else if (canProbeActiveModel || Boolean(fastCloudSibling)) {
      useActiveModel = true;
    }
  }

  if (!useDecision && !useActiveModel) {
    return heuristicRef;
  }

  const cacheKey = getDecisionCacheKey(params, classifierMode, sensitivity);
  const cached = getCachedDecision(cacheKey);
  if (cached) return cached;

  const startedAt = Date.now();
  const timeoutMs = params.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const onParentAbort = () => timeoutController.abort();
  params.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const aiResult = useDecision
      ? await classifyWithDecisionModel({
          input: { ...params, sensitivity },
          settings: params.settings,
          decisionModelSpec: decisionSpec,
          signal: timeoutController.signal,
          fetchFn,
        })
      : await classifyWithActiveModel({
          input: { ...params, sensitivity },
          model: params.model,
          settings: params.settings,
          cachePrefix: params.cachePrefix,
          fastCloudSibling,
          canProbeActiveModel,
          signal: timeoutController.signal,
          fetchFn,
        });

    if (!aiResult) {
      return heuristicRef;
    }

    const constrained = applyContextualConstraints({
      base: { thinkEnabled: aiResult.thinkEnabled, level: aiResult.level },
      capability,
      planMode: params.planMode,
      deepResearchMode: params.deepResearchMode,
      voiceMode: params.voiceMode,
      regenerateModifier: params.regenerateModifier,
      heuristicScore: heuristicRef.decision?.score,
      baseSource: useDecision ? 'decision_model' : 'active_model',
      baseReason: aiResult.reason,
    });

    const resolution: AutoThinkResolution = {
      applied: true,
      thinkEnabled: constrained.thinkEnabled,
      level: constrained.level,
      decision: {
        mode: 'auto',
        capabilityMode: capability.mode,
        thinkEnabled: constrained.thinkEnabled,
        level: constrained.level,
        score: heuristicRef.decision?.score,
        reason: constrained.reason,
        source: constrained.source,
        latencyMs: Math.max(0, Date.now() - startedAt),
      },
    };
    setCachedDecision(cacheKey, resolution);
    return resolution;
  } catch {
    return heuristicRef;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Formats a concise badge label for an Auto Think decision (`Auto · Think`, `Auto · Direct`, `Auto · High`, etc.).
 */
export function formatThinkingDecisionLabel(
  decision: Pick<MessageThinkingDecision, 'capabilityMode' | 'thinkEnabled' | 'level'>
): string {
  if (decision.capabilityMode === 'toggle') {
    return decision.thinkEnabled ? 'Auto · Think' : 'Auto · Direct';
  }
  if (decision.capabilityMode === 'levels') {
    if (!decision.thinkEnabled || decision.level === 'off') {
      return 'Auto · Direct';
    }
    const short = THINKING_LEVEL_META[decision.level]?.shortLabel || decision.level;
    return `Auto · ${short}`;
  }
  return 'Auto';
}
