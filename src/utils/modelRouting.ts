import type {
  InferenceSettings,
  OllamaModelInfo,
  OpenAiProviderPreset,
} from '../types/harness';

export type RoutingTask = 'chat' | 'coding' | 'fast' | 'vision';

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
 * Resolves the target model for a given task (`chat`, `coding`, `fast`, `vision`)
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

const CODING_INTENT_RE =
  /\b(code|bug|fix|refactor|implement|patch|diff|function|class|component|hook|test|tests|unit test|lint|compile|build|typescript|javascript|python|rust|golang|sql|regex|dockerfile|html|css|react|vite|express|endpoint|api|schema|migration|debug|traceback|stack ?trace|syntax error)\b|```|(?:^|[\s(`"'/])[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|pyi|rs|go|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|swift|scala|sh|bash|zsh|sql|html|css|scss|less|vue|svelte|json|yaml|yml|toml|xml|tf|hcl|proto|graphql|gql|ini|cfg|conf|env)\b/i;

/**
 * Heuristic classifier to decide whether an interactive user turn should route to
 * the configured vision model, coding model, or primary chat model.
 */
export function inferTurnRoutingTask(params: {
  promptText: string;
  hasImages?: boolean;
  planMode?: boolean;
}): RoutingTask {
  if (params.hasImages) return 'vision';
  if (!params.planMode && CODING_INTENT_RE.test(params.promptText || '')) {
    return 'coding';
  }
  return 'chat';
}
