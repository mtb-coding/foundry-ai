import type {
  DecisionModelId,
  InferenceSettings,
  OllamaModelInfo,
  OpenAiProviderPreset,
  RoutingAmbiguityPolicy,
} from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';
import { resolveModelThinkingCapability } from './thinkingLevels';

export type RoutingTask = 'chat' | 'coding' | 'reasoning' | 'fast' | 'vision';

export interface OpenAiPresetDefinition {
  id: OpenAiProviderPreset;
  label: string;
  defaultEndpoint: string;
  requiresApiKey: boolean;
  description: string;
}

export const OPENAI_PROVIDER_PRESETS: Record<OpenAiProviderPreset, OpenAiPresetDefinition> = {
  lmstudio: {
    id: 'lmstudio',
    label: 'LM Studio',
    defaultEndpoint: 'http://127.0.0.1:1234/v1',
    requiresApiKey: false,
    description: 'Local OpenAI-compatible server bundled with LM Studio',
  },
  llamacpp: {
    id: 'llamacpp',
    label: 'llama.cpp',
    defaultEndpoint: 'http://127.0.0.1:8080/v1',
    requiresApiKey: false,
    description: 'Local llama-server with OpenAI chat completions API',
  },
  vllm: {
    id: 'vllm',
    label: 'vLLM',
    defaultEndpoint: 'http://127.0.0.1:8000/v1',
    requiresApiKey: false,
    description: 'High-throughput vLLM OpenAI-compatible serving engine',
  },
  mlx: {
    id: 'mlx',
    label: 'MLX Server',
    defaultEndpoint: 'http://127.0.0.1:8080/v1',
    requiresApiKey: false,
    description: 'Apple Silicon mlx_lm.server OpenAI-compatible endpoint',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultEndpoint: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    description: 'Multi-provider cloud router (requires API key)',
  },
  custom: {
    id: 'custom',
    label: 'Custom Local API',
    defaultEndpoint: 'http://127.0.0.1:1234/v1',
    requiresApiKey: false,
    description: 'Any local OpenAI-compatible /v1/chat/completions endpoint',
  },
};

export const LOCAL_OPENAI_PRESET_KEYS: OpenAiProviderPreset[] = [
  'lmstudio',
  'llamacpp',
  'vllm',
  'mlx',
  'custom',
];

export const CLOUD_PROVIDER_LABELS: Record<
  import('../types/harness').CloudProviderId,
  { label: string; shortLabel: string; envVar: string }
> = {
  gemini: { label: 'Google Gemini', shortLabel: 'Gemini', envVar: 'GEMINI_API_KEY' },
  openai: { label: 'OpenAI', shortLabel: 'OpenAI', envVar: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic Claude', shortLabel: 'Claude', envVar: 'ANTHROPIC_API_KEY' },
  openrouter: { label: 'OpenRouter', shortLabel: 'OpenRouter', envVar: 'OPENROUTER_API_KEY' },
  groq: { label: 'Groq', shortLabel: 'Groq', envVar: 'GROQ_API_KEY' },
  deepseek: { label: 'DeepSeek', shortLabel: 'DeepSeek', envVar: 'DEEPSEEK_API_KEY' },
  mistral: { label: 'Mistral AI', shortLabel: 'Mistral', envVar: 'MISTRAL_API_KEY' },
  xai: { label: 'xAI Grok', shortLabel: 'xAI', envVar: 'XAI_API_KEY' },
  together: { label: 'Together AI', shortLabel: 'Together', envVar: 'TOGETHER_API_KEY' },
  custom_cloud: { label: 'Custom Cloud API', shortLabel: 'Custom Cloud', envVar: 'CUSTOM_CLOUD_API_KEY' },
};

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.55;
export const DEFAULT_TIE_MARGIN = 0.12;
export const DEFAULT_AMBIGUITY_POLICY: RoutingAmbiguityPolicy = 'ask_user';
export const EXACT_TIE_EPSILON = 0.015;

export interface DecisionModelOption {
  id: DecisionModelId;
  label: string;
  description: string;
}

export const DECISION_MODEL_OPTIONS: DecisionModelOption[] = [
  {
    id: '',
    label: 'None (Local heuristics)',
    description: 'Zero model calls — deterministic local signal scoring with tie detection.',
  },
  {
    id: 'gemini-decision-2',
    label: 'gemini-decision-2 (Cloud Decisions API)',
    description: 'Calibrated zero-output-token Gemini Decisions API classifier for multi-lane routing.',
  },
  {
    id: 'gemini-decision-1',
    label: 'gemini-decision-1 (Cloud Decisions API)',
    description: 'Legacy Gemini Decisions API classifier.',
  },
];

export interface ParsedDecisionModelSpec {
  kind: 'heuristic' | 'ollama' | 'gemini';
  model: string;
  displayLabel: string;
}

export function formatOllamaDecisionModelId(modelName: string): DecisionModelId {
  const trimmed = modelName.trim();
  return trimmed ? (`ollama:${trimmed}` as DecisionModelId) : '';
}

export function parseDecisionModelSpec(id?: string): ParsedDecisionModelSpec {
  const trimmed = (id || '').trim();
  if (!trimmed || trimmed === 'heuristic') {
    return { kind: 'heuristic', model: '', displayLabel: 'Local heuristics' };
  }
  if (trimmed === 'gemini-decision-2' || trimmed === 'gemini-decision-1') {
    return { kind: 'gemini', model: trimmed, displayLabel: trimmed };
  }
  if (trimmed.startsWith('ollama:')) {
    const model = trimmed.slice('ollama:'.length).trim();
    if (!model) {
      return { kind: 'heuristic', model: '', displayLabel: 'Local heuristics' };
    }
    return { kind: 'ollama', model, displayLabel: `${model} (Ollama)` };
  }
  // Treat any other bare model tag as a local Ollama decision model.
  return { kind: 'ollama', model: trimmed, displayLabel: `${trimmed} (Ollama)` };
}

const SYSTEM_ONE_DECISION_MODEL_RE = /^(?:[^/]+\/)?(?:d3(?::|$)|.*systemone)/i;

const DEDICATED_DECISION_MODEL_RE =
  /(?:router|decision|classif|guard|functiongemma|rerank|triage|judge|selector)/i;

/**
 * Detects Ollama's native System One decision models (such as `d3:2b`, `d3:4b`, `d3:9b`, `d3:27b`)
 * that run single-pass structured classifications on `/v1/systemone` rather than `/api/chat`.
 */
export function isOllamaSystemOneDecisionModel(modelName: string): boolean {
  return SYSTEM_ONE_DECISION_MODEL_RE.test((modelName || '').trim());
}

/**
 * Classifies an installed Ollama model as either a dedicated System One / router / classifier model
 * or a lightweight (<= 4.5B) model well-suited for fast local routing decisions.
 */
export function isLikelyLocalDecisionModel(
  model: Pick<OllamaModelInfo, 'name' | 'parameterSize'>
): 'systemone' | 'dedicated' | 'lightweight' | null {
  if (isOllamaSystemOneDecisionModel(model.name)) return 'systemone';
  if (DEDICATED_DECISION_MODEL_RE.test(model.name)) return 'dedicated';
  const billions = parseParameterBillions(model.parameterSize, model.name);
  if (billions > 0 && billions <= 4.5) return 'lightweight';
  return null;
}

export const ROUTING_LANE_META: Record<
  RoutingTask,
  {
    key: string;
    label: string;
    shortLabel: string;
    criteriaDescription: string;
    strengthRank: number;
  }
> = {
  coding: {
    key: 'coding',
    label: 'Coding',
    shortLabel: 'Code',
    criteriaDescription:
      'Writing, debugging, refactoring, testing, reviewing, or explaining source code, diffs, scripts, SQL, or shell/build errors.',
    strengthRank: 3,
  },
  reasoning: {
    key: 'reasoning',
    label: 'Reasoning',
    shortLabel: 'Reason',
    criteriaDescription:
      'Deep multi-step reasoning, mathematics, formal proofs, algorithm/complexity analysis, system architecture trade-offs, or research synthesis.',
    strengthRank: 4,
  },
  vision: {
    key: 'vision',
    label: 'Vision',
    shortLabel: 'Vision',
    criteriaDescription:
      'Inspecting attached images, screenshots, UI mockups, charts, diagrams, or performing OCR on visual inputs.',
    strengthRank: 3,
  },
  fast: {
    key: 'fast',
    label: 'Fast',
    shortLabel: 'Fast',
    criteriaDescription:
      'Short, simple, low-complexity lookups, greetings, quick definitions, translations, or brief one-step summaries.',
    strengthRank: 1,
  },
  chat: {
    key: 'general',
    label: 'Default Chat',
    shortLabel: 'Default',
    criteriaDescription:
      'General conversation, open-ended writing, or mixed requests that fit the active default model without needing a specialist lane.',
    strengthRank: 2,
  },
};

/**
 * Resolves the effective runtime provider while enforcing that cloud providers
 * remain strictly disabled unless `cloudProvidersEnabled` is explicitly turned on.
 */
export function resolveEffectiveProvider(
  settings: Pick<InferenceSettings, 'provider' | 'cloudProvidersEnabled'>
): 'ollama' | 'cloud' | 'openai' {
  if (settings.provider === 'cloud') {
    return settings.cloudProvidersEnabled === true ? 'cloud' : 'ollama';
  }
  if (settings.provider === 'openai') return 'openai';
  return 'ollama';
}

export interface ResolveRoutedModelParams {
  task: RoutingTask;
  activeModel: string;
  settings: Pick<InferenceSettings, 'provider' | 'modelRouting'>;
  availableModels?: readonly OllamaModelInfo[];
}

export interface RoutedModelResolution {
  model: string;
  routed: boolean;
  task: RoutingTask;
}

/**
 * Resolves the target model for a given task (`chat`, `coding`, `reasoning`, `fast`, `vision`)
 * based on user model-routing settings. Falls back safely to `activeModel` when
 * routing is disabled, unconfigured, or (for Ollama) the configured model is not installed.
 */
export function resolveRoutedModel(params: ResolveRoutedModelParams): RoutedModelResolution {
  const { task, activeModel, settings, availableModels } = params;
  const routing = settings.modelRouting;
  if (!routing || !routing.enabled || task === 'chat') {
    return { model: activeModel, routed: false, task };
  }

  let candidate = '';
  if (task === 'fast') {
    candidate = (routing.fastModel || '').trim();
  } else if (task === 'coding') {
    candidate = (routing.codingModel || '').trim();
  } else if (task === 'reasoning') {
    candidate = (routing.reasoningModel || '').trim();
  } else if (task === 'vision') {
    candidate = (routing.visionModel || '').trim();
  }

  if (!candidate || candidate === activeModel) {
    return { model: activeModel, routed: false, task };
  }

  // For Ollama, guard against stale/uninstalled model names if we have the installed list.
  if (
    (settings.provider || 'ollama') === 'ollama' &&
    availableModels &&
    availableModels.length > 0 &&
    !availableModels.some((m) => m.name === candidate)
  ) {
    return { model: activeModel, routed: false, task };
  }

  return { model: candidate, routed: true, task };
}

/**
 * Extracts approximate parameter count in billions (e.g. "32B" -> 32, "deepseek-r1:14b" -> 14)
 * for deterministic capability tie-breaking instead of alphabetical bias.
 */
export function parseParameterBillions(parameterSize?: string, modelName?: string): number {
  const sources = [parameterSize || '', modelName || ''];
  for (const src of sources) {
    const m = src.match(/(\d+(?:\.\d+)?)\s*([bm])\b/i);
    if (m) {
      const value = Number(m[1]);
      if (Number.isFinite(value) && value > 0) {
        return m[2].toLowerCase() === 'm' ? value / 1000 : value;
      }
    }
  }
  return 0;
}

export interface RoutingCandidate {
  /** Option key sent to the decision model (e.g. 'coding', 'reasoning', 'fast', 'vision', 'general'). */
  key: string;
  task: RoutingTask;
  model: string;
  label: string;
  criteriaDescription: string;
  parameterSize?: string;
  parameterBillions: number;
  isReasoning?: boolean;
  isVision?: boolean;
  isActiveDefault: boolean;
}

export interface RoutingContender {
  key: string;
  task: RoutingTask;
  model: string;
  label: string;
  probability: number;
  parameterSize?: string;
  parameterBillions: number;
  isActiveDefault: boolean;
}

export type RoutingAmbiguityKind = 'exact_tie' | 'close_margin' | 'low_confidence';

export interface RoutingDecisionOutcome {
  status: 'routed' | 'default' | 'ambiguous_resolved' | 'needs_disambiguation';
  selectedModel: string;
  selectedTask: RoutingTask;
  routed: boolean;
  isAmbiguous: boolean;
  ambiguityKind?: RoutingAmbiguityKind;
  confidence: number;
  margin: number;
  needsSpecialistProbability?: number;
  thinkingDepthProbabilities?: Record<'off' | 'low' | 'medium' | 'high', number>;
  decisionModel: DecisionModelId | 'heuristic';
  reason: string;
  contenders: RoutingContender[];
  tiedContenders: RoutingContender[];
  decisionError?: string;
  latencyMs?: number;
}

/**
 * Builds the list of active routing candidates from configured local model lanes plus the
 * active default model (`general`). Only includes installed models when an Ollama model list is supplied.
 */
export function buildLocalRoutingCandidates(params: {
  activeModel: string;
  settings: Pick<InferenceSettings, 'provider' | 'modelRouting'>;
  availableModels?: readonly OllamaModelInfo[];
  hasImages?: boolean;
}): RoutingCandidate[] {
  const { activeModel, settings, availableModels, hasImages } = params;
  const routing = settings.modelRouting;
  const isOllama = (settings.provider || 'ollama') === 'ollama';
  const modelMap = new Map<string, OllamaModelInfo>();
  if (availableModels) {
    for (const m of availableModels) {
      modelMap.set(m.name, m);
    }
  }

  const isModelUsable = (name: string): boolean => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    if (isOllama && availableModels && availableModels.length > 0) {
      return modelMap.has(trimmed);
    }
    return true;
  };

  const candidates: RoutingCandidate[] = [];
  const specialistLanes: Array<{ task: Exclude<RoutingTask, 'chat'>; model?: string }> = [
    { task: 'coding', model: routing?.codingModel },
    { task: 'reasoning', model: routing?.reasoningModel },
    { task: 'vision', model: routing?.visionModel },
    { task: 'fast', model: routing?.fastModel },
  ];

  for (const lane of specialistLanes) {
    // Only include vision lane in text-only turns if images are present (avoids wasting probability mass on vision when there's no image).
    if (lane.task === 'vision' && hasImages === false) continue;
    const rawName = (lane.model || '').trim();
    if (!rawName || !isModelUsable(rawName)) continue;
    const info = modelMap.get(rawName);
    const meta = ROUTING_LANE_META[lane.task];
    candidates.push({
      key: meta.key,
      task: lane.task,
      model: rawName,
      label: meta.label,
      criteriaDescription: `${meta.criteriaDescription} Target local model: ${rawName}.`,
      parameterSize: info?.parameterSize,
      parameterBillions: parseParameterBillions(info?.parameterSize, rawName),
      isReasoning: info?.isReasoning,
      isVision: info?.isVision,
      isActiveDefault: rawName === activeModel,
    });
  }

  // Always include the default active model as `general` so unmatched inputs have a clean catch-all.
  const activeInfo = modelMap.get(activeModel);
  const generalMeta = ROUTING_LANE_META.chat;
  candidates.push({
    key: generalMeta.key,
    task: 'chat',
    model: activeModel,
    label: generalMeta.label,
    criteriaDescription: `${generalMeta.criteriaDescription} Active model: ${activeModel}.`,
    parameterSize: activeInfo?.parameterSize,
    parameterBillions: parseParameterBillions(activeInfo?.parameterSize, activeModel),
    isReasoning: activeInfo?.isReasoning,
    isVision: activeInfo?.isVision,
    isActiveDefault: true,
  });

  return candidates;
}

function compareContenderStrength(a: RoutingContender, b: RoutingContender): number {
  if (b.parameterBillions !== a.parameterBillions) {
    return b.parameterBillions - a.parameterBillions;
  }
  const rankDiff = ROUTING_LANE_META[b.task].strengthRank - ROUTING_LANE_META[a.task].strengthRank;
  if (rankDiff !== 0) return rankDiff;
  if (a.isActiveDefault !== b.isActiveDefault) {
    return a.isActiveDefault ? -1 : 1;
  }
  return a.model.localeCompare(b.model);
}

function formatPct(p: number): string {
  return `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
}

/**
 * Evaluates calibrated option probabilities (from `gemini-decision-2`, `gemini-decision-1`,
 * or local heuristics) and resolves ties/ambiguities cleanly WITHOUT relying on the API's
 * alphabetical tie-breaking order.
 */
export function evaluateRoutingDecision(params: {
  probabilities: Record<string, number>;
  confidence?: number;
  needsSpecialistProbability?: number;
  candidates: RoutingCandidate[];
  activeModel: string;
  confidenceThreshold?: number;
  tieMargin?: number;
  ambiguityPolicy?: RoutingAmbiguityPolicy;
  decisionModel: DecisionModelId | 'heuristic';
  latencyMs?: number;
}): RoutingDecisionOutcome {
  const {
    probabilities,
    needsSpecialistProbability,
    candidates,
    activeModel,
    decisionModel,
    latencyMs,
  } = params;

  const confidenceThreshold = Math.max(
    0.35,
    Math.min(0.95, params.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD)
  );
  const tieMargin = Math.max(0.02, Math.min(0.35, params.tieMargin ?? DEFAULT_TIE_MARGIN));
  const ambiguityPolicy = params.ambiguityPolicy ?? DEFAULT_AMBIGUITY_POLICY;

  if (candidates.length === 0) {
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      needsSpecialistProbability,
      decisionModel,
      reason: 'No specialized routing lanes configured.',
      contenders: [],
      tiedContenders: [],
      latencyMs,
    };
  }

  // Normalize probabilities across valid candidate keys only.
  const rawEntries = candidates.map((c) => {
    const val = Number(probabilities[c.key]);
    return {
      candidate: c,
      raw: Number.isFinite(val) && val > 0 ? val : 0,
    };
  });
  const totalRaw = rawEntries.reduce((sum, e) => sum + e.raw, 0);
  const contenders: RoutingContender[] = rawEntries.map(({ candidate, raw }) => ({
    key: candidate.key,
    task: candidate.task,
    model: candidate.model,
    label: candidate.label,
    probability: totalRaw > 0 ? raw / totalRaw : 1 / candidates.length,
    parameterSize: candidate.parameterSize,
    parameterBillions: candidate.parameterBillions,
    isActiveDefault: candidate.isActiveDefault,
  }));

  // Collapse lanes that map to the exact same local model so two lanes pointing to one model never look like a tie.
  const byModel = new Map<string, RoutingContender>();
  for (const item of contenders) {
    const existing = byModel.get(item.model);
    if (!existing) {
      byModel.set(item.model, { ...item });
    } else {
      const mergedProb = existing.probability + item.probability;
      // Keep the lane metadata of whichever lane contributed higher probability (preferring specialist over general on equal split).
      const preferNew =
        item.probability > existing.probability ||
        (Math.abs(item.probability - existing.probability) <= 1e-6 &&
          existing.task === 'chat' &&
          item.task !== 'chat');
      byModel.set(item.model, {
        ...(preferNew ? item : existing),
        probability: mergedProb,
        isActiveDefault: existing.isActiveDefault || item.isActiveDefault,
      });
    }
  }

  const distinctContenders = Array.from(byModel.values()).sort((a, b) => {
    const diff = b.probability - a.probability;
    if (Math.abs(diff) > 1e-6) return diff;
    return compareContenderStrength(a, b);
  });

  if (distinctContenders.length <= 1) {
    const only = distinctContenders[0];
    return {
      status: 'default',
      selectedModel: only?.model || activeModel,
      selectedTask: only?.task || 'chat',
      routed: Boolean(only && only.model !== activeModel),
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      needsSpecialistProbability,
      decisionModel,
      reason: 'All configured lanes resolve to the same local model.',
      contenders: distinctContenders,
      tiedContenders: [],
      latencyMs,
    };
  }

  const top1 = distinctContenders[0];
  const top2 = distinctContenders[1];
  const margin = Math.max(0, top1.probability - top2.probability);
  const topConfidence =
    typeof params.confidence === 'number' && Number.isFinite(params.confidence) && distinctContenders.length === contenders.length
      ? Math.max(top1.probability, Math.min(1, params.confidence))
      : top1.probability;

  // Detect ties & ambiguities cleanly:
  // 1. Exact tie (within 1.5 percentage points)
  // 2. Close margin (`p1 - p2 < tieMargin`)
  // 3. Low confidence (`top1.probability < confidenceThreshold`) or weak specialist gate
  let ambiguityKind: RoutingAmbiguityKind | undefined;
  if (margin <= EXACT_TIE_EPSILON) {
    ambiguityKind = 'exact_tie';
  } else if (margin < tieMargin) {
    ambiguityKind = 'close_margin';
  } else if (top1.probability < confidenceThreshold) {
    ambiguityKind = 'low_confidence';
  } else if (
    top1.task !== 'chat' &&
    typeof needsSpecialistProbability === 'number' &&
    Number.isFinite(needsSpecialistProbability) &&
    needsSpecialistProbability < 0.42
  ) {
    ambiguityKind = 'low_confidence';
  }

  if (!ambiguityKind) {
    const isDefault = top1.model === activeModel || top1.task === 'chat';
    return {
      status: isDefault ? 'default' : 'routed',
      selectedModel: top1.model,
      selectedTask: top1.task,
      routed: !isDefault,
      isAmbiguous: false,
      confidence: topConfidence,
      margin,
      needsSpecialistProbability,
      decisionModel,
      reason: isDefault
        ? `Kept active model (${top1.label} ${formatPct(top1.probability)})`
        : `Routed to ${top1.label} (${formatPct(top1.probability)})`,
      contenders: distinctContenders,
      tiedContenders: [],
      latencyMs,
    };
  }

  // Collect all contenders close enough to top1 to participate in the tie/ambiguity (at least top 2, up to 3).
  const closeGroup = distinctContenders
    .filter((c, idx) => idx < 2 || top1.probability - c.probability <= tieMargin)
    .slice(0, 3);

  const tieSummary =
    ambiguityKind === 'exact_tie'
      ? `Tie between ${closeGroup[0].label} (${formatPct(closeGroup[0].probability)}) and ${closeGroup[1].label} (${formatPct(closeGroup[1].probability)})`
      : ambiguityKind === 'close_margin'
      ? `Close match: ${closeGroup[0].label} (${formatPct(closeGroup[0].probability)}) vs ${closeGroup[1].label} (${formatPct(closeGroup[1].probability)})`
      : `Low routing confidence (${closeGroup[0].label} ${formatPct(closeGroup[0].probability)})`;

  if (ambiguityPolicy === 'fallback_active') {
    return {
      status: 'ambiguous_resolved',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: true,
      ambiguityKind,
      confidence: topConfidence,
      margin,
      needsSpecialistProbability,
      decisionModel,
      reason: `${tieSummary} · kept active model`,
      contenders: distinctContenders,
      tiedContenders: closeGroup,
      latencyMs,
    };
  }

  if (ambiguityPolicy === 'prefer_stronger') {
    const strongest = [...closeGroup].sort(compareContenderStrength)[0];
    return {
      status: 'ambiguous_resolved',
      selectedModel: strongest.model,
      selectedTask: strongest.task,
      routed: strongest.model !== activeModel,
      isAmbiguous: true,
      ambiguityKind,
      confidence: topConfidence,
      margin,
      needsSpecialistProbability,
      decisionModel,
      reason: `${tieSummary} · preferred stronger model (${strongest.model})`,
      contenders: distinctContenders,
      tiedContenders: closeGroup,
      latencyMs,
    };
  }

  // Default: `ask_user` — surface a clean disambiguation prompt so the user picks between tied local models.
  return {
    status: 'needs_disambiguation',
    selectedModel: activeModel,
    selectedTask: top1.task,
    routed: false,
    isAmbiguous: true,
    ambiguityKind,
    confidence: topConfidence,
    margin,
    needsSpecialistProbability,
    decisionModel,
    reason: tieSummary,
    contenders: distinctContenders,
    tiedContenders: closeGroup,
    latencyMs,
  };
}

const CODING_INTENT_RE =
  /\b(code|bug|fix|refactor|implement|patch|diff|function|class|component|hook|test|tests|unit test|lint|compile|build|typescript|javascript|python|rust|golang|sql|regex|dockerfile|html|css|react|vite|express|endpoint|api|schema|migration|debug|traceback|stack ?trace|syntax error)\b|```|(?:^|[\s(`"'/])[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|pyi|rs|go|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|swift|scala|sh|bash|zsh|sql|html|css|scss|less|vue|svelte|json|yaml|yml|toml|xml|tf|hcl|proto|graphql|gql|ini|cfg|conf|env)\b/i;

const CODING_SIGNAL_PATTERNS: RegExp[] = [
  /```/,
  /(?:^|[\s(`"'/])[\w.-]+\.(?:ts|tsx|js|jsx|py|rs|go|java|cpp|c|h|cs|rb|php|swift|sql|html|css|json|yaml|yml|toml)\b/i,
  /\b(refactor|implement|debug|traceback|stack ?trace|syntax error|unit test|compile|lint|patch|diff)\b/i,
  /\b(typescript|javascript|python|rust|golang|react|vite|express|sql|regex|dockerfile|component|hook|function|endpoint|migration|schema)\b/i,
  /\b(code|bug|fix|build|test|tests|api|class)\b/i,
];

const REASONING_SIGNAL_PATTERNS: RegExp[] = [
  /\b(prove|proof|theorem|derive|derivation|formal|invariant|linearizab\w*|big-?o|time complexity|space complexity|asymptotic)\b/i,
  /\b(architect\w*|trade-?offs?|compare|comparison|evaluate|root cause|first principles|benchmark|rigorous|strategy|design doc)\b/i,
  /\b(math\w*|equation|integral|probability|bayesian|optimization|algorithm\w*|deadlock|race condition|concurrency|distributed)\b/i,
  /\b(analyze|analysis|explain why|step-by-step|deep dive|pros and cons|implications)\b/i,
];

const FAST_INTENT_RE =
  /^\s*(hi|hello|hey|thanks|thank you|what is|define|translate|summarize|tldr|tl;dr|convert|how do you spell|when was|who is)\b/i;

/**
 * Heuristic classifier to decide whether an interactive user turn should route to
 * the configured vision model, coding model, reasoning model, fast model, or primary chat model.
 */
export function inferTurnRoutingTask(params: {
  promptText: string;
  hasImages?: boolean;
  planMode?: boolean;
  deepResearchMode?: boolean;
}): RoutingTask {
  if (params.hasImages) return 'vision';
  if (!params.planMode && CODING_INTENT_RE.test(params.promptText || '')) {
    return 'coding';
  }
  return 'chat';
}

/**
 * Deterministic local heuristic router used when no decision model is specified.
 * Scores all configured lanes and feeds the normalized distribution into
 * `evaluateRoutingDecision`, so mixed/ambiguous prompts trigger the exact same tie handling.
 */
export function evaluateHeuristicRouting(params: {
  promptText: string;
  hasImages?: boolean;
  planMode?: boolean;
  deepResearchMode?: boolean;
  activeModel: string;
  settings: Pick<InferenceSettings, 'provider' | 'modelRouting'>;
  availableModels?: readonly OllamaModelInfo[];
  decisionModelOverride?: DecisionModelId | 'heuristic';
}): RoutingDecisionOutcome {
  const {
    promptText,
    hasImages,
    planMode,
    deepResearchMode,
    activeModel,
    settings,
    availableModels,
    decisionModelOverride,
  } = params;
  const routing = settings.modelRouting;
  if (!routing?.enabled) {
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      decisionModel: decisionModelOverride || 'heuristic',
      reason: 'Model routing is disabled.',
      contenders: [],
      tiedContenders: [],
    };
  }

  const candidates = buildLocalRoutingCandidates({
    activeModel,
    settings,
    availableModels,
    hasImages,
  });

  const hasDistinctSpecialist = candidates.some((c) => c.model !== activeModel);
  if (!hasDistinctSpecialist) {
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      decisionModel: 'heuristic',
      reason: 'No distinct specialist local models configured.',
      contenders: [],
      tiedContenders: [],
    };
  }

  const text = (promptText || '').trim();
  const codingHits = CODING_SIGNAL_PATTERNS.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);
  const reasoningHits = REASONING_SIGNAL_PATTERNS.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);

  const weights: Record<string, number> = {
    general: 0.45,
  };

  if (candidates.some((c) => c.key === 'vision')) {
    weights.vision = hasImages ? 3.2 : 0.05;
  }

  if (candidates.some((c) => c.key === 'coding')) {
    let score = 0.25 + codingHits * 1.15;
    if (hasImages && codingHits > 0) {
      // Screenshot of code/UI error -> genuine contention between vision & coding
      score = Math.max(score, 3.0);
    }
    weights.coding = score;
  }

  if (candidates.some((c) => c.key === 'reasoning')) {
    let score = 0.25 + reasoningHits * 1.15;
    if (planMode) score += 1.4;
    if (deepResearchMode) score += 1.8;
    weights.reasoning = score;
  }

  if (candidates.some((c) => c.key === 'fast')) {
    const isShortSimple =
      !hasImages &&
      !planMode &&
      !deepResearchMode &&
      codingHits === 0 &&
      reasoningHits === 0 &&
      text.length > 0 &&
      text.length <= 100 &&
      (FAST_INTENT_RE.test(text) || text.split(/\s+/).length <= 10);
    weights.fast = isShortSimple ? 2.6 : 0.2;
  }

  // If no strong specialist signal fired, boost general so ordinary chat stays confidently on activeModel.
  const maxSpecialist = Math.max(
    weights.coding || 0,
    weights.reasoning || 0,
    weights.vision || 0,
    weights.fast || 0
  );
  if (maxSpecialist < 1.0) {
    weights.general = 2.8;
  }

  const total = Object.entries(weights).reduce(
    (sum, [k, v]) => (candidates.some((c) => c.key === k) ? sum + v : sum),
    0
  );
  const probabilities: Record<string, number> = {};
  for (const c of candidates) {
    probabilities[c.key] = total > 0 ? (weights[c.key] || 0) / total : 1 / candidates.length;
  }

  return evaluateRoutingDecision({
    probabilities,
    candidates,
    activeModel,
    confidenceThreshold: routing.confidenceThreshold,
    tieMargin: routing.tieMargin,
    ambiguityPolicy: routing.ambiguityPolicy,
    decisionModel: decisionModelOverride || 'heuristic',
  });
}

export interface OllamaLogprobEntry {
  token?: string;
  logprob?: number;
  top_logprobs?: Array<{ token?: string; logprob?: number }>;
}

export type ParsedOllamaDecisionResult =
  | {
      ok: true;
      probabilities: Record<string, number>;
      needsSpecialistProbability?: number;
    }
  | {
      ok: false;
      error: string;
    };

const LANE_KEY_ALIASES: Record<string, string> = {
  code: 'coding',
  coder: 'coding',
  coding: 'coding',
  programming: 'coding',
  debug: 'coding',
  reason: 'reasoning',
  reasoning: 'reasoning',
  math: 'reasoning',
  analysis: 'reasoning',
  think: 'reasoning',
  fast: 'fast',
  quick: 'fast',
  light: 'fast',
  small: 'fast',
  vision: 'vision',
  image: 'vision',
  multimodal: 'vision',
  visual: 'vision',
  general: 'general',
  default: 'general',
  chat: 'general',
};

function matchCandidateKey(raw: string, candidateKeys: readonly string[]): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^["'`[{(\s]+|["'`\]}),.:;\s]+$/g, '');
  if (!cleaned) return null;
  const exact = candidateKeys.find((k) => k.toLowerCase() === cleaned);
  if (exact) return exact;
  const aliased = LANE_KEY_ALIASES[cleaned];
  if (aliased) {
    const matchedAlias = candidateKeys.find((k) => k.toLowerCase() === aliased);
    if (matchedAlias) return matchedAlias;
  }
  return null;
}

function normalizeProbabilityMap(
  rawScores: Record<string, number>,
  candidateKeys: readonly string[]
): Record<string, number> | null {
  const nonNeg: Record<string, number> = {};
  let sum = 0;
  for (const key of candidateKeys) {
    const val = rawScores[key];
    const safe = typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
    nonNeg[key] = safe;
    sum += safe;
  }
  if (sum <= 0) return null;
  const out: Record<string, number> = {};
  for (const key of candidateKeys) {
    out[key] = nonNeg[key] / sum;
  }
  return out;
}

function extractNeedsSpecialistProb(parsed: Record<string, unknown>): number | undefined {
  const raw = parsed.needs_specialist ?? parsed.needsSpecialist ?? parsed.specialist;
  if (typeof raw === 'boolean') return raw ? 0.9 : 0.1;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw > 1 && raw <= 100) return Math.min(1, Math.max(0, raw / 100));
    return Math.min(1, Math.max(0, raw));
  }
  return undefined;
}

function extractJsonObjectFromText(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Fall through to substring extraction.
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
        return sliced as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractLogprobProbabilities(
  logprobs: readonly OllamaLogprobEntry[] | undefined,
  candidateKeys: readonly string[]
): Record<string, number> | null {
  if (!Array.isArray(logprobs) || logprobs.length === 0) return null;
  for (const entry of logprobs) {
    const top = Array.isArray(entry?.top_logprobs) ? entry.top_logprobs : [];
    if (top.length === 0) continue;
    const weights: Record<string, number> = {};
    let matchedCount = 0;
    for (const item of top) {
      if (typeof item?.token !== 'string' || typeof item?.logprob !== 'number') continue;
      const key = matchCandidateKey(item.token, candidateKeys);
      if (!key) continue;
      const prob = Math.exp(item.logprob);
      if (Number.isFinite(prob) && prob > 0) {
        weights[key] = (weights[key] || 0) + prob;
        matchedCount += 1;
      }
    }
    if (matchedCount >= 1) {
      return normalizeProbabilityMap(weights, candidateKeys);
    }
  }
  return null;
}

export type ParsedSystemOneDecisionResult =
  | {
      ok: true;
      probabilities: Record<string, number>;
      confidence?: number;
      needsSpecialistProbability?: number;
      thinkingDepthProbabilities?: Record<'off' | 'low' | 'medium' | 'high', number>;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Builds an Ollama System One (`/v1/systemone`) request payload for native local decision models
 * such as `d3:2b`, `d3:4b`, `d3:9b`, and `d3:27b` (text + multimodal images).
 */
export function buildOllamaSystemOneRequestPayload(params: {
  model: string;
  promptText: string;
  executionMode?: string;
  hasImages?: boolean;
  imagePreviews?: Array<{ base64: string; mimeType: string }>;
  candidates: readonly RoutingCandidate[];
  includeThinkingDepth?: boolean;
}): Record<string, unknown> {
  const {
    model,
    promptText,
    executionMode = 'agent',
    hasImages = false,
    imagePreviews = [],
    candidates,
    includeThinkingDepth = false,
  } = params;

  const criteria: Record<string, string> = {};
  for (const c of candidates) {
    criteria[c.key] = c.criteriaDescription;
  }

  const state = [
    `Execution mode: ${executionMode}`,
    `Attached images: ${hasImages ? 'yes' : 'no'}`,
    `User request:\n${(promptText || '').trim().slice(0, 12_000) || '(image-only request)'}`,
  ].join('\n');

  const cleanImages = hasImages
    ? imagePreviews
        .slice(0, 2)
        .map((img) => (img.base64 || '').replace(/^data:[^;]+;base64,/i, '').trim())
        .filter(Boolean)
    : [];

  return {
    model,
    state,
    ...(cleanImages.length > 0 ? { images: cleanImages } : {}),
    questions: {
      route_lane: {
        type: 'choice',
        instructions:
          'Which configured local model lane is the single best match to handle this user request?',
        criteria,
      },
      needs_specialist: {
        type: 'noul',
        instructions:
          'Does this user request clearly benefit from a specialized local model (coding, deep reasoning, vision, or fast simple lookup) rather than the default general chat model?',
        criteria: {
          true: 'Clearly aligns with a specialized capability such as coding/debugging, deep multi-step reasoning/math, image inspection, or a very simple fast lookup.',
          false:
            'General open-ended conversation, ambiguous/mixed intent, or fits the active default model equally well.',
        },
      },
      ...(includeThinkingDepth
        ? {
            thinking_depth: {
              type: 'choice',
              instructions:
                'How much extended chain-of-thought reasoning depth does this user request need?',
              criteria: {
                off: 'Trivial greetings, simple factual lookups, translations, or quick rewrites needing zero extended reasoning.',
                low: 'Straightforward explanations, brief summaries, or simple single-step questions.',
                medium:
                  'Standard coding, debugging, comparisons, multi-part prompts, or analyzing attached documents.',
                high: 'Formal proofs, math, tricky reasoning traps/riddles, concurrency/security audits, or complex architecture design.',
              },
            },
          }
        : {}),
    },
  };
}

/**
 * Parses an Ollama `/v1/systemone` response (`{ answers: { route_lane, needs_specialist } }`)
 * into normalized per-lane probabilities and optional calibrated confidence / specialist scores.
 */
export function parseOllamaSystemOneResponse(
  payload: unknown,
  candidateKeys: readonly string[]
): ParsedSystemOneDecisionResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Ollama /v1/systemone returned an empty or invalid JSON object.' };
  }
  const answers = (payload as { answers?: Record<string, unknown> }).answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { ok: false, error: 'Ollama /v1/systemone response is missing `answers`.' };
  }

  const laneAnswer = answers.route_lane as
    | {
        type?: string;
        choice?: string;
        probabilities?: Record<string, number>;
        confidence?: number;
      }
    | undefined;
  const specialistAnswer = answers.needs_specialist as
    | {
        type?: string;
        noul?: number;
        probability?: number;
      }
    | undefined;

  if (!laneAnswer || typeof laneAnswer !== 'object') {
    return { ok: false, error: 'Ollama /v1/systemone response is missing `answers.route_lane`.' };
  }

  let probabilities: Record<string, number> | null = null;
  if (
    laneAnswer.probabilities &&
    typeof laneAnswer.probabilities === 'object' &&
    !Array.isArray(laneAnswer.probabilities)
  ) {
    const mapped: Record<string, number> = {};
    for (const [k, v] of Object.entries(laneAnswer.probabilities)) {
      const key = matchCandidateKey(k, candidateKeys);
      const num = typeof v === 'number' ? v : Number(v);
      if (key && Number.isFinite(num) && num >= 0) {
        mapped[key] = (mapped[key] || 0) + num;
      }
    }
    probabilities = normalizeProbabilityMap(mapped, candidateKeys);
  }

  if (!probabilities && typeof laneAnswer.choice === 'string') {
    const chosen = matchCandidateKey(laneAnswer.choice, candidateKeys);
    if (chosen) {
      const conf =
        typeof laneAnswer.confidence === 'number' && Number.isFinite(laneAnswer.confidence)
          ? Math.min(0.99, Math.max(0.1, laneAnswer.confidence))
          : 0.82;
      const others = candidateKeys.filter((k) => k !== chosen);
      probabilities = {};
      for (const k of candidateKeys) {
        probabilities[k] = k === chosen ? conf : others.length > 0 ? (1 - conf) / others.length : 0;
      }
    }
  }

  if (!probabilities) {
    return {
      ok: false,
      error: 'Ollama /v1/systemone did not return valid lane probabilities.',
    };
  }

  const confidence =
    typeof laneAnswer.confidence === 'number' && Number.isFinite(laneAnswer.confidence)
      ? Math.min(1, Math.max(0, laneAnswer.confidence))
      : undefined;
  const rawNoul =
    typeof specialistAnswer?.noul === 'number'
      ? specialistAnswer.noul
      : typeof specialistAnswer?.probability === 'number'
      ? specialistAnswer.probability
      : undefined;
  const needsSpecialistProbability =
    typeof rawNoul === 'number' && Number.isFinite(rawNoul)
      ? Math.min(1, Math.max(0, rawNoul))
      : undefined;

  const thinkingKeys = ['off', 'low', 'medium', 'high'] as const;
  const thinkingAnswer = answers.thinking_depth as
    | {
        type?: string;
        choice?: string;
        probabilities?: Record<string, number>;
        confidence?: number;
      }
    | undefined;
  let thinkingDepthProbabilities: Record<'off' | 'low' | 'medium' | 'high', number> | undefined;
  if (thinkingAnswer && typeof thinkingAnswer === 'object') {
    let parsedThinking: Record<string, number> | null = null;
    if (
      thinkingAnswer.probabilities &&
      typeof thinkingAnswer.probabilities === 'object' &&
      !Array.isArray(thinkingAnswer.probabilities)
    ) {
      const mapped: Record<string, number> = {};
      for (const [k, v] of Object.entries(thinkingAnswer.probabilities)) {
        const key = matchCandidateKey(k, thinkingKeys);
        const num = typeof v === 'number' ? v : Number(v);
        if (key && Number.isFinite(num) && num >= 0) {
          mapped[key] = (mapped[key] || 0) + num;
        }
      }
      parsedThinking = normalizeProbabilityMap(mapped, thinkingKeys);
    }
    if (!parsedThinking && typeof thinkingAnswer.choice === 'string') {
      const chosen = matchCandidateKey(thinkingAnswer.choice, thinkingKeys);
      if (chosen) {
        const conf =
          typeof thinkingAnswer.confidence === 'number' && Number.isFinite(thinkingAnswer.confidence)
            ? Math.min(0.99, Math.max(0.1, thinkingAnswer.confidence))
            : 0.82;
        const others = thinkingKeys.filter((k) => k !== chosen);
        parsedThinking = {};
        for (const k of thinkingKeys) {
          parsedThinking[k] = k === chosen ? conf : (1 - conf) / others.length;
        }
      }
    }
    if (parsedThinking) {
      thinkingDepthProbabilities = {
        off: parsedThinking.off ?? 0,
        low: parsedThinking.low ?? 0,
        medium: parsedThinking.medium ?? 0,
        high: parsedThinking.high ?? 0,
      };
    }
  }

  return {
    ok: true,
    probabilities,
    confidence,
    needsSpecialistProbability,
    ...(thinkingDepthProbabilities ? { thinkingDepthProbabilities } : {}),
  };
}

/**
 * Builds an Ollama `/api/chat` payload for a local Ollama decision / router model.
 * Uses structured JSON schema output by default so any local Ollama model returns
 * calibrated per-lane scores and preserves ties cleanly.
 */
export function buildOllamaDecisionRequestPayload(params: {
  model: string;
  promptText: string;
  executionMode?: string;
  hasImages?: boolean;
  imagePreviews?: Array<{ base64: string; mimeType: string }>;
  decisionModelSupportsVision?: boolean;
  candidates: readonly RoutingCandidate[];
  numCtx?: number;
  useJsonSchema?: boolean;
}): Record<string, unknown> {
  const {
    model,
    promptText,
    executionMode = 'agent',
    hasImages = false,
    imagePreviews = [],
    decisionModelSupportsVision = false,
    candidates,
    numCtx,
    useJsonSchema = true,
  } = params;

  const laneGuide = candidates
    .map((c) => `- "${c.key}" (${c.label} -> ${c.model}): ${c.criteriaDescription}`)
    .join('\n');

  const systemPrompt = [
    'You are a calibrated local model routing classifier.',
    'Score how well each candidate lane matches the user request.',
    'Candidate lanes:',
    laneGuide,
    'Rules:',
    '- Return a JSON object with `scores` (a number from 0.0 to 1.0 for every lane key, summing to 1.0) and `needs_specialist` (0.0 to 1.0).',
    '- If two or more lanes fit equally well (for example, a request needing both code debugging AND formal math/complexity proof), assign equal or near-equal scores to those tied lanes instead of arbitrarily favoring one.',
    '- Output JSON only with no explanation.',
  ].join('\n');

  const userContent = [
    `Execution mode: ${executionMode}`,
    `Attached images: ${hasImages ? 'yes' : 'no'}`,
    `User request:\n${(promptText || '').trim().slice(0, 6000) || '(image-only request)'}`,
  ].join('\n');

  const userMessage: Record<string, unknown> = {
    role: 'user',
    content: userContent,
  };

  if (hasImages && decisionModelSupportsVision && imagePreviews.length > 0) {
    const cleanImages = imagePreviews
      .slice(0, 2)
      .map((img) => img.base64.replace(/^data:[^;]+;base64,/i, '').trim())
      .filter(Boolean);
    if (cleanImages.length > 0) {
      userMessage.images = cleanImages;
    }
  }

  const scoreProperties: Record<string, { type: 'number' }> = {};
  const requiredScoreKeys: string[] = [];
  for (const c of candidates) {
    scoreProperties[c.key] = { type: 'number' };
    requiredScoreKeys.push(c.key);
  }

  const body: Record<string, unknown> = {
    model,
    stream: false,
    messages: [
      { role: 'system', content: systemPrompt },
      userMessage,
    ],
    options: {
      temperature: 0,
      num_predict: 180,
      ...(numCtx && Number.isFinite(numCtx) ? { num_ctx: Math.min(Math.max(numCtx, 1024), 4096) } : {}),
    },
  };

  if (useJsonSchema) {
    body.format = {
      type: 'object',
      properties: {
        scores: {
          type: 'object',
          properties: scoreProperties,
          required: requiredScoreKeys,
        },
        needs_specialist: { type: 'number' },
      },
      required: ['scores', 'needs_specialist'],
    };
  }

  if (resolveModelThinkingCapability({ model }).mode !== 'none') {
    body.think = false;
  }

  return body;
}

/**
 * Parses the response of any local Ollama decision/router model into a normalized
 * probability distribution over `candidateKeys`, supporting:
 * 1. Structured `{ scores: { ... }, needs_specialist }` JSON (0..1 or 0..100)
 * 2. Flat `{ coding: 0.5, reasoning: 0.5 }` score maps
 * 3. Explicit ties (`{ choices: ["coding", "reasoning"] }`, `{ choice, runner_up }`)
 * 4. Single-choice outputs (`{ route: "coding", confidence: 0.85 }` or bare `"coding"`)
 * 5. Optional Ollama `logprobs` token probabilities
 */
export function parseOllamaDecisionResponse(
  rawText: string,
  candidateKeys: readonly string[],
  logprobs?: readonly OllamaLogprobEntry[]
): ParsedOllamaDecisionResult {
  if (candidateKeys.length === 0) {
    return { ok: false, error: 'No routing candidate keys provided.' };
  }

  // Strip leaked <think> blocks and markdown code fences.
  const cleanedText = (rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, '$1')
    .trim();

  const parsed = extractJsonObjectFromText(cleanedText);
  if (parsed) {
    const needsSpecialistProbability = extractNeedsSpecialistProb(parsed);

    // 1. Nested `scores` / `probabilities` / `weights` map.
    const nestedMap =
      (parsed.scores && typeof parsed.scores === 'object' && !Array.isArray(parsed.scores)
        ? (parsed.scores as Record<string, unknown>)
        : null) ||
      (parsed.probabilities &&
      typeof parsed.probabilities === 'object' &&
      !Array.isArray(parsed.probabilities)
        ? (parsed.probabilities as Record<string, unknown>)
        : null) ||
      (parsed.weights && typeof parsed.weights === 'object' && !Array.isArray(parsed.weights)
        ? (parsed.weights as Record<string, unknown>)
        : null);

    if (nestedMap) {
      const mapped: Record<string, number> = {};
      for (const [k, v] of Object.entries(nestedMap)) {
        const key = matchCandidateKey(k, candidateKeys);
        const num = typeof v === 'number' ? v : Number(v);
        if (key && Number.isFinite(num) && num >= 0) {
          mapped[key] = (mapped[key] || 0) + num;
        }
      }
      const normalized = normalizeProbabilityMap(mapped, candidateKeys);
      if (normalized) {
        return { ok: true, probabilities: normalized, needsSpecialistProbability };
      }
    }

    // 2. Flat top-level map of candidate keys to numbers.
    const flatMapped: Record<string, number> = {};
    let flatMatches = 0;
    for (const [k, v] of Object.entries(parsed)) {
      const key = matchCandidateKey(k, candidateKeys);
      const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      if (key && Number.isFinite(num) && num >= 0) {
        flatMapped[key] = (flatMapped[key] || 0) + num;
        flatMatches += 1;
      }
    }
    if (flatMatches >= 1) {
      const normalized = normalizeProbabilityMap(flatMapped, candidateKeys);
      if (normalized) {
        return { ok: true, probabilities: normalized, needsSpecialistProbability };
      }
    }

    // 3. Explicit multi-choice / tie array (`choices`, `ties`, `tied`, `routes`).
    const multiArr = parsed.choices ?? parsed.ties ?? parsed.tied ?? parsed.routes;
    if (Array.isArray(multiArr) && multiArr.length > 0) {
      const matchedKeys = Array.from(
        new Set(
          multiArr
            .map((item) => (typeof item === 'string' ? matchCandidateKey(item, candidateKeys) : null))
            .filter((k): k is string => Boolean(k))
        )
      );
      if (matchedKeys.length >= 2) {
        const share = 1 / matchedKeys.length;
        const probs: Record<string, number> = {};
        for (const k of candidateKeys) {
          probs[k] = matchedKeys.includes(k) ? share : 0;
        }
        return { ok: true, probabilities: probs, needsSpecialistProbability };
      }
    }

    // 4. Single discrete choice (`choice`, `route`, `lane`, `selected`, `task`, `category`, `decision`).
    const rawChoice =
      parsed.choice ??
      parsed.route ??
      parsed.lane ??
      parsed.selected ??
      parsed.task ??
      parsed.category ??
      parsed.decision;
    if (typeof rawChoice === 'string') {
      const primaryKey = matchCandidateKey(rawChoice, candidateKeys);
      if (primaryKey) {
        // Check if runner-up / tie partner is also specified.
        const rawSecond = parsed.runner_up ?? parsed.runnerUp ?? parsed.second ?? parsed.tie_with;
        const secondKey =
          typeof rawSecond === 'string' ? matchCandidateKey(rawSecond, candidateKeys) : null;
        const rawConf = parsed.confidence ?? parsed.probability ?? parsed.score;
        let conf =
          typeof rawConf === 'number' && Number.isFinite(rawConf)
            ? rawConf > 1 && rawConf <= 100
              ? rawConf / 100
              : rawConf
            : undefined;
        if (conf !== undefined) {
          conf = Math.min(0.99, Math.max(0.05, conf));
        }

        if (secondKey && secondKey !== primaryKey && (parsed.tie === true || (conf !== undefined && conf <= 0.55))) {
          const probs: Record<string, number> = {};
          for (const k of candidateKeys) {
            probs[k] = k === primaryKey || k === secondKey ? 0.5 : 0;
          }
          return { ok: true, probabilities: probs, needsSpecialistProbability };
        }

        // If Ollama returned logprobs matching candidates, prefer real logprob calibration over synthetic spread.
        const logprobDist = extractLogprobProbabilities(logprobs, candidateKeys);
        if (logprobDist && conf === undefined) {
          return { ok: true, probabilities: logprobDist, needsSpecialistProbability };
        }

        const effectiveConf = conf ?? 0.82;
        const remainder = Math.max(0, 1 - effectiveConf);
        const others = candidateKeys.filter((k) => k !== primaryKey);
        const probs: Record<string, number> = {};
        for (const k of candidateKeys) {
          if (k === primaryKey) {
            probs[k] = effectiveConf;
          } else if (secondKey && k === secondKey) {
            probs[k] = remainder * (others.length === 1 ? 1 : 0.75);
          } else {
            const restCount = secondKey ? Math.max(1, others.length - 1) : others.length;
            const restPool = secondKey ? remainder * 0.25 : remainder;
            probs[k] = restCount > 0 ? restPool / restCount : 0;
          }
        }
        return { ok: true, probabilities: probs, needsSpecialistProbability };
      }
    }
  }

  // 5. Logprobs fallback when text isn't JSON.
  const fromLogprobs = extractLogprobProbabilities(logprobs, candidateKeys);
  if (fromLogprobs) {
    return { ok: true, probabilities: fromLogprobs };
  }

  // 6. Plain-text fallback for specialized Ollama router Modelfiles (e.g., outputting bare "coding" or "coding / reasoning").
  if (cleanedText.length > 0 && cleanedText.length <= 160) {
    const lower = cleanedText.toLowerCase();
    const matchedKeys: string[] = [];
    for (const key of candidateKeys) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
        matchedKeys.push(key);
      }
    }
    if (matchedKeys.length === 1) {
      const winner = matchedKeys[0];
      const others = candidateKeys.filter((k) => k !== winner);
      const probs: Record<string, number> = {};
      for (const k of candidateKeys) {
        probs[k] = k === winner ? 0.82 : others.length > 0 ? 0.18 / others.length : 0;
      }
      return { ok: true, probabilities: probs };
    }
    if (matchedKeys.length >= 2) {
      // Two or more lane keys named in a short response (e.g. "tie: coding or reasoning") -> exact tie.
      const share = 1 / matchedKeys.length;
      const probs: Record<string, number> = {};
      for (const k of candidateKeys) {
        probs[k] = matchedKeys.includes(k) ? share : 0;
      }
      return { ok: true, probabilities: probs };
    }
  }

  return {
    ok: false,
    error: 'Local Ollama decision model returned an unrecognized routing response.',
  };
}

export interface RoutingStatusResponse {
  ok: boolean;
  geminiDecisionAvailable: boolean;
  supportedDecisionModels: Array<'gemini-decision-2' | 'gemini-decision-1'>;
}

export async function fetchRoutingStatus(): Promise<RoutingStatusResponse> {
  try {
    const res = await fetch('/api/routing/status', {
      headers: foundryAuthHeaders(),
    });
    if (!res.ok) {
      return {
        ok: false,
        geminiDecisionAvailable: false,
        supportedDecisionModels: ['gemini-decision-2', 'gemini-decision-1'],
      };
    }
    const data = await res.json();
    return {
      ok: Boolean(data?.ok),
      geminiDecisionAvailable: Boolean(data?.geminiDecisionAvailable),
      supportedDecisionModels: Array.isArray(data?.supportedDecisionModels)
        ? data.supportedDecisionModels
        : ['gemini-decision-2', 'gemini-decision-1'],
    };
  } catch {
    return {
      ok: false,
      geminiDecisionAvailable: false,
      supportedDecisionModels: ['gemini-decision-2', 'gemini-decision-1'],
    };
  }
}

/**
 * Runs local model routing for a turn:
 * - When a local Ollama decision model (`ollama:<model>`) is specified, queries Ollama `/api/chat`
 *   with structured score output (falling back cleanly to plain output for custom router Modelfiles)
 *   and runs tie/ambiguity calibration on the returned distribution.
 * - When a Gemini decision model (`gemini-decision-2` / `gemini-decision-1`) is specified,
 *   queries `/api/routing/decide` (server-side `ai.decisions.create`).
 * - When no decision model is specified (`''`), runs deterministic local heuristic routing.
 */
export async function decideLocalModelRoute(params: {
  promptText: string;
  hasImages?: boolean;
  imagePreviews?: Array<{ base64: string; mimeType: string }>;
  executionMode?: 'agent' | 'plan' | 'research' | 'chat';
  activeModel: string;
  settings: Pick<
    InferenceSettings,
    'provider' | 'modelRouting' | 'endpoint' | 'transport' | 'demoMode' | 'numCtx'
  >;
  availableModels?: readonly OllamaModelInfo[];
  includeThinkingDepth?: boolean;
  signal?: AbortSignal;
}): Promise<RoutingDecisionOutcome> {
  const {
    promptText,
    hasImages,
    imagePreviews,
    executionMode = 'agent',
    activeModel,
    settings,
    availableModels,
    includeThinkingDepth = false,
    signal,
  } = params;
  const routing = settings.modelRouting;

  if (!routing?.enabled) {
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      decisionModel: 'heuristic',
      reason: 'Model routing is disabled.',
      contenders: [],
      tiedContenders: [],
    };
  }

  const candidates = buildLocalRoutingCandidates({
    activeModel,
    settings,
    availableModels,
    hasImages,
  });
  const hasDistinctSpecialist = candidates.some((c) => c.model !== activeModel);
  if (!hasDistinctSpecialist) {
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 1,
      margin: 1,
      decisionModel: routing.decisionModel || 'heuristic',
      reason: 'Configure at least one specialist local model different from your active model.',
      contenders: [],
      tiedContenders: [],
    };
  }

  const specifiedDecisionModel = routing.decisionModel || '';
  const spec = parseDecisionModelSpec(specifiedDecisionModel);

  if (spec.kind === 'heuristic') {
    return evaluateHeuristicRouting({
      promptText,
      hasImages,
      planMode: executionMode === 'plan',
      deepResearchMode: executionMode === 'research',
      activeModel,
      settings,
      availableModels,
    });
  }

  // Local Ollama decision model path.
  if (spec.kind === 'ollama') {
    if (settings.demoMode) {
      return evaluateHeuristicRouting({
        promptText,
        hasImages,
        planMode: executionMode === 'plan',
        deepResearchMode: executionMode === 'research',
        activeModel,
        settings,
        availableModels,
        decisionModelOverride: specifiedDecisionModel,
      });
    }

    const startedAt = Date.now();
    const cleanEndpoint = (settings.endpoint || 'http://127.0.0.1:11434')
      .trim()
      .replace(/\/+$/, '');
    const useProxy = (settings.transport || 'proxy') === 'proxy';
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (useProxy) {
      headers['x-ollama-url'] = cleanEndpoint;
      Object.assign(headers, foundryAuthHeaders());
    }

    const decisionModelInfo = availableModels?.find((m) => m.name === spec.model);
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timeoutId = setTimeout(() => controller.abort(), 18_000);

    // Native Ollama System One endpoint (`/v1/systemone`) for `d3` decision models (`d3:2b`, `d3:4b`, `d3:9b`, `d3:27b`).
    if (isOllamaSystemOneDecisionModel(spec.model)) {
      const systemOneUrl = useProxy
        ? '/api/ollama/systemone'
        : `${cleanEndpoint}/v1/systemone`;
      try {
        const payload = buildOllamaSystemOneRequestPayload({
          model: spec.model,
          promptText,
          executionMode,
          hasImages,
          imagePreviews,
          candidates,
          includeThinkingDepth,
        });
        const res = await fetch(systemOneUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errPayload = await res.json().catch(() => null);
          const errText =
            typeof errPayload?.error === 'string' && errPayload.error.trim()
              ? errPayload.error.trim()
              : res.status === 404
              ? 'Ollama server does not expose /v1/systemone (requires Ollama >= 0.40.9 for d3 decision models).'
              : `Ollama /v1/systemone returned HTTP ${res.status}.`;
          return {
            status: 'default',
            selectedModel: activeModel,
            selectedTask: 'chat',
            routed: false,
            isAmbiguous: false,
            confidence: 0,
            margin: 0,
            decisionModel: specifiedDecisionModel,
            reason: `Local decision model "${spec.model}" unavailable — kept active model.`,
            decisionError: errText,
            contenders: [],
            tiedContenders: [],
            latencyMs: Date.now() - startedAt,
          };
        }

        const data = await res.json().catch(() => null);
        const parsed = parseOllamaSystemOneResponse(
          data,
          candidates.map((c) => c.key)
        );
        if (!parsed.ok) {
          return {
            status: 'default',
            selectedModel: activeModel,
            selectedTask: 'chat',
            routed: false,
            isAmbiguous: false,
            confidence: 0,
            margin: 0,
            decisionModel: specifiedDecisionModel,
            reason: `Local decision model "${spec.model}" output could not be parsed — kept active model.`,
            decisionError: parsed.error,
            contenders: [],
            tiedContenders: [],
            latencyMs: Date.now() - startedAt,
          };
        }

        return {
          ...evaluateRoutingDecision({
            probabilities: parsed.probabilities,
            confidence: parsed.confidence,
            needsSpecialistProbability: parsed.needsSpecialistProbability,
            candidates,
            activeModel,
            confidenceThreshold: routing.confidenceThreshold,
            tieMargin: routing.tieMargin,
            ambiguityPolicy: routing.ambiguityPolicy,
            decisionModel: specifiedDecisionModel,
            latencyMs: Date.now() - startedAt,
          }),
          ...(parsed.thinkingDepthProbabilities
            ? { thinkingDepthProbabilities: parsed.thinkingDepthProbabilities }
            : {}),
        };
      } catch (err) {
        const errorMsg =
          err instanceof Error && err.name === 'AbortError'
            ? `Local decision model "${spec.model}" timed out.`
            : err instanceof Error
            ? err.message
            : 'Unable to reach local Ollama /v1/systemone endpoint.';
        return {
          status: 'default',
          selectedModel: activeModel,
          selectedTask: 'chat',
          routed: false,
          isAmbiguous: false,
          confidence: 0,
          margin: 0,
          decisionModel: specifiedDecisionModel,
          reason: `Local decision model "${spec.model}" failed — kept active model.`,
          decisionError: errorMsg,
          contenders: [],
          tiedContenders: [],
          latencyMs: Date.now() - startedAt,
        };
      } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onParentAbort);
      }
    }

    const url = useProxy ? '/api/ollama/chat' : `${cleanEndpoint}/api/chat`;
    const invokeOllama = async (useJsonSchema: boolean) => {
      const payload = buildOllamaDecisionRequestPayload({
        model: spec.model,
        promptText,
        executionMode,
        hasImages,
        imagePreviews,
        decisionModelSupportsVision: Boolean(decisionModelInfo?.isVision),
        candidates,
        numCtx: settings.numCtx,
        useJsonSchema,
      });
      return fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    };

    try {
      let res = await invokeOllama(true);
      if (res.status === 400) {
        const errText = await res.clone().text().catch(() => '');
        if (/format|schema|json/i.test(errText)) {
          res = await invokeOllama(false);
        }
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          status: 'default',
          selectedModel: activeModel,
          selectedTask: 'chat',
          routed: false,
          isAmbiguous: false,
          confidence: 0,
          margin: 0,
          decisionModel: specifiedDecisionModel,
          reason: `Local decision model "${spec.model}" unavailable — kept active model.`,
          decisionError: errText.trim() || `Ollama returned HTTP ${res.status}.`,
          contenders: [],
          tiedContenders: [],
          latencyMs: Date.now() - startedAt,
        };
      }

      const data = await res.json().catch(() => null);
      const rawContent =
        typeof data?.message?.content === 'string'
          ? data.message.content
          : typeof data?.response === 'string'
          ? data.response
          : '';
      const logprobs = Array.isArray(data?.logprobs)
        ? (data.logprobs as OllamaLogprobEntry[])
        : undefined;

      const parsed = parseOllamaDecisionResponse(
        rawContent,
        candidates.map((c) => c.key),
        logprobs
      );

      if (!parsed.ok) {
        return {
          status: 'default',
          selectedModel: activeModel,
          selectedTask: 'chat',
          routed: false,
          isAmbiguous: false,
          confidence: 0,
          margin: 0,
          decisionModel: specifiedDecisionModel,
          reason: `Local decision model "${spec.model}" output could not be parsed — kept active model.`,
          decisionError: parsed.error,
          contenders: [],
          tiedContenders: [],
          latencyMs: Date.now() - startedAt,
        };
      }

      return evaluateRoutingDecision({
        probabilities: parsed.probabilities,
        needsSpecialistProbability: parsed.needsSpecialistProbability,
        candidates,
        activeModel,
        confidenceThreshold: routing.confidenceThreshold,
        tieMargin: routing.tieMargin,
        ambiguityPolicy: routing.ambiguityPolicy,
        decisionModel: specifiedDecisionModel,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      const errorMsg =
        err instanceof Error && err.name === 'AbortError'
          ? `Local decision model "${spec.model}" timed out.`
          : err instanceof Error
          ? err.message
          : 'Unable to reach local Ollama server for routing decision.';
      return {
        status: 'default',
        selectedModel: activeModel,
        selectedTask: 'chat',
        routed: false,
        isAmbiguous: false,
        confidence: 0,
        margin: 0,
        decisionModel: specifiedDecisionModel,
        reason: `Local decision model "${spec.model}" failed — kept active model.`,
        decisionError: errorMsg,
        contenders: [],
        tiedContenders: [],
        latencyMs: Date.now() - startedAt,
      };
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  // Call the server-side Gemini Decisions API route.
  const startedAt = Date.now();
  try {
    const res = await fetch('/api/routing/decide', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...foundryAuthHeaders(),
      },
      body: JSON.stringify({
        decisionModel: spec.model,
        promptText,
        executionMode,
        hasImages: Boolean(hasImages),
        images: (imagePreviews || []).slice(0, 2),
        candidates: candidates.map((c) => ({
          key: c.key,
          label: c.label,
          model: c.model,
          description: c.criteriaDescription,
        })),
      }),
      signal,
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload?.ok || !payload?.probabilities) {
      const errorMsg =
        typeof payload?.error === 'string' && payload.error.trim()
          ? payload.error.trim()
          : `Decision model request failed (HTTP ${res.status}).`;
      return {
        status: 'default',
        selectedModel: activeModel,
        selectedTask: 'chat',
        routed: false,
        isAmbiguous: false,
        confidence: 0,
        margin: 0,
        decisionModel: specifiedDecisionModel,
        reason: `Decision model unavailable — kept active model.`,
        decisionError: errorMsg,
        contenders: [],
        tiedContenders: [],
        latencyMs: Date.now() - startedAt,
      };
    }

    return evaluateRoutingDecision({
      probabilities: payload.probabilities as Record<string, number>,
      confidence: typeof payload.confidence === 'number' ? payload.confidence : undefined,
      needsSpecialistProbability:
        typeof payload.needsSpecialistProbability === 'number'
          ? payload.needsSpecialistProbability
          : undefined,
      candidates,
      activeModel,
      confidenceThreshold: routing.confidenceThreshold,
      tieMargin: routing.tieMargin,
      ambiguityPolicy: routing.ambiguityPolicy,
      decisionModel: specifiedDecisionModel,
      latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : Date.now() - startedAt,
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Network error calling decision router.';
    return {
      status: 'default',
      selectedModel: activeModel,
      selectedTask: 'chat',
      routed: false,
      isAmbiguous: false,
      confidence: 0,
      margin: 0,
      decisionModel: specifiedDecisionModel,
      reason: 'Decision model request failed — kept active model.',
      decisionError: errorMsg,
      contenders: [],
      tiedContenders: [],
      latencyMs: Date.now() - startedAt,
    };
  }
}
