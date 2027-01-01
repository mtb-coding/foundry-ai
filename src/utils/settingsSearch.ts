export type SettingsNavGroup = 'everyday' | 'advanced';

export interface SettingsSectionMeta {
  id: string;
  label: string;
  group: SettingsNavGroup;
  summary: string;
  keywords: readonly string[];
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: 'settings-sec-provider',
    label: 'Provider & Models',
    group: 'everyday',
    summary: 'Ollama, LM Studio, llama.cpp, vLLM, cloud APIs, model downloads & memory usage',
    keywords: [
      'provider',
      'ollama',
      'endpoint',
      'url',
      'connection',
      'demo',
      'cloud',
      'openai',
      'anthropic',
      'gemini',
      'lm studio',
      'llama.cpp',
      'llama-server',
      'models.ini',
      'preset',
      'flash attention',
      'memory margin',
      'router',
      'vllm',
      'mlx',
      'pull',
      'download',
      'delete',
      'load',
      'unload',
      'running',
      'vram',
      'models',
      'api key',
      'local',
    ],
  },
  {
    id: 'settings-sec-voice',
    label: 'Voice & Audio',
    group: 'everyday',
    summary: 'Speech-to-text dictation, read aloud TTS, microphone calibration & live voice chat',
    keywords: [
      'voice',
      'audio',
      'tts',
      'stt',
      'speech',
      'whisper',
      'kokoro',
      'piper',
      'microphone',
      'mic',
      'speaker',
      'dictation',
      'read aloud',
      'vad',
      'language',
      'sound',
      'chime',
      'notification',
    ],
  },
  {
    id: 'settings-sec-imagegen',
    label: 'Image Generation',
    group: 'everyday',
    summary: 'ComfyUI, Automatic1111/Forge, local OpenAI image servers, Ollama & opt-in cloud image models',
    keywords: [
      'image',
      'images',
      'image generation',
      'comfyui',
      'automatic1111',
      'a1111',
      'forge',
      'stable diffusion',
      'flux',
      'sdxl',
      'gemini',
      'dall-e',
      'gpt-image',
      'grok',
      'together',
      'openrouter',
      'workflow',
      'aspect ratio',
    ],
  },
  {
    id: 'settings-sec-memory',
    label: 'Memory',
    group: 'everyday',
    summary: 'Long-term user preferences, automatic memory capture & persistence',
    keywords: [
      'memory',
      'remember',
      'preferences',
      'facts',
      'long-term',
      'context',
      'recall',
      'personalization',
    ],
  },
  {
    id: 'settings-sec-profiles',
    label: 'Profiles',
    group: 'everyday',
    summary: 'Model personas, custom instructions, temperature & default behaviors',
    keywords: [
      'profile',
      'profiles',
      'persona',
      'custom instructions',
      'preset',
      'engineer',
      'writer',
      'analyst',
    ],
  },
  {
    id: 'settings-sec-appearance',
    label: 'Appearance',
    group: 'everyday',
    summary: 'Dark or light mode and Studio theme presets (Warm Studio, Nordic Slate, Botanical Ink, Classic)',
    keywords: [
      'theme',
      'appearance',
      'dark',
      'light',
      'mode',
      'preset',
      'presets',
      'palette',
      'colors',
      'warm studio',
      'nordic slate',
      'botanical ink',
      'classic monochrome',
      'styling',
    ],
  },
  {
    id: 'settings-sec-agent',
    label: 'Agent & Python',
    group: 'advanced',
    summary: 'Python scratchpad, pip libraries, sandbox mode, command approvals, auto-verify & MCP',
    keywords: [
      'agent',
      'python',
      'pip',
      'numpy',
      'matplotlib',
      'pandas',
      'scipy',
      'sympy',
      'chart',
      'graph',
      'safety',
      'sandbox',
      'docker',
      'approval',
      'rules',
      'allowlist',
      'denylist',
      'auto-verify',
      'verify',
      'mcp',
      'tools',
      'subagent',
      'web search',
      'searxng',
      'brave',
      'tavily',
      'chime',
      'completion',
    ],
  },
  {
    id: 'settings-sec-inference',
    label: 'Inference & Prompt',
    group: 'advanced',
    summary: 'Temperature, context window (num_ctx), thinking mode & live System Prompt preview',
    keywords: [
      'inference',
      'temperature',
      'top_p',
      'context',
      'num_ctx',
      'tokens',
      'thinking',
      'auto think',
      'adaptive',
      'complexity',
      'reasoning',
      'effort',
      'system prompt',
      'preview',
      'kv cache',
      'keep_alive',
      'compaction',
    ],
  },
  {
    id: 'settings-sec-routing',
    label: 'Model Routing',
    group: 'advanced',
    summary: 'Automatic model lanes for fast chat, coding, vision & reasoning tasks',
    keywords: [
      'routing',
      'router',
      'lane',
      'auto',
      'classifier',
      'confidence',
      'ambiguity',
      'multi-model',
    ],
  },
  {
    id: 'settings-sec-rag',
    label: 'Embeddings & RAG',
    group: 'advanced',
    summary: 'Semantic search embedding model & document chunk retrieval',
    keywords: [
      'embeddings',
      'embedding',
      'rag',
      'semantic',
      'vector',
      'nomic',
      'mxbai',
      'bge',
      'retrieval',
      'search',
    ],
  },
  {
    id: 'settings-sec-workspace',
    label: 'Workspace',
    group: 'advanced',
    summary: 'Project folder defaults, patch approval & developer tools',
    keywords: [
      'workspace',
      'folder',
      'directory',
      'files',
      'patch',
      'git',
      'terminal',
      'developer',
      'everyday',
    ],
  },
];

export interface FilteredSettingsResult {
  everyday: SettingsSectionMeta[];
  advanced: SettingsSectionMeta[];
  matchedIds: Set<string>;
  totalMatches: number;
  isFiltered: boolean;
}

/**
 * Filters Settings sections cleanly against a live search query, preserving Everyday vs. Advanced groups.
 */
export function filterSettingsSections(rawQuery: string): FilteredSettingsResult {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    const everyday = SETTINGS_SECTIONS.filter((s) => s.group === 'everyday');
    const advanced = SETTINGS_SECTIONS.filter((s) => s.group === 'advanced');
    return {
      everyday,
      advanced,
      matchedIds: new Set(SETTINGS_SECTIONS.map((s) => s.id)),
      totalMatches: SETTINGS_SECTIONS.length,
      isFiltered: false,
    };
  }

  const matched = SETTINGS_SECTIONS.filter((sec) => {
    const haystack = `${sec.label} ${sec.summary} ${sec.keywords.join(' ')}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });

  return {
    everyday: matched.filter((s) => s.group === 'everyday'),
    advanced: matched.filter((s) => s.group === 'advanced'),
    matchedIds: new Set(matched.map((s) => s.id)),
    totalMatches: matched.length,
    isFiltered: true,
  };
}
