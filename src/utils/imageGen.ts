export type ImageGenBackendKind =
  | 'comfyui'
  | 'a1111'
  | 'openai_local'
  | 'ollama'
  | 'cloud';

export type ImageGenCloudProvider =
  | 'gemini'
  | 'openai'
  | 'xai'
  | 'together'
  | 'openrouter'
  | 'custom_cloud';

export type ImageGenAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3';

export interface ImageGenSettings {
  /** Opt-in toggle for image generation (off by default so Agent Mode prompt stays lean). */
  enabled: boolean;
  /** Active image backend adapter. */
  backend: ImageGenBackendKind;
  /** Base URL for local backends (ComfyUI, A1111/Forge, OpenAI-compat local, Ollama) or Custom Cloud HTTPS endpoint. */
  endpoint: string;
  /** Optional checkpoint / model identifier (auto-selected when empty where supported). */
  model: string;
  /** Selected cloud provider when backend === 'cloud'. */
  cloudProvider: ImageGenCloudProvider;
  /** Default aspect ratio for generated images. */
  aspectRatio: ImageGenAspectRatio;
  /** Optional explicit WxH size string (e.g. "1024x1024"); derived from aspectRatio when omitted. */
  size: string;
  /** Sampling steps for local diffusion backends (ComfyUI / A1111). */
  steps: number;
  /** Optional default negative prompt for local diffusion backends. */
  negativePrompt: string;
  /** Optional custom ComfyUI API workflow JSON template supporting __FOUNDRY_*__ placeholders. */
  comfyWorkflowJson: string;
}

export interface ImageGenHealthResult {
  ok: boolean;
  backend: ImageGenBackendKind;
  detail: string;
  latencyMs?: number;
  configured?: boolean;
  modelsCount?: number;
}

export interface ImageGenModelsResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export interface ImageGenRequestOptions {
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  size?: string;
  steps?: number;
  seed?: number;
  model?: string;
  settings: ImageGenSettings;
}

export interface ImageGenResult {
  ok: boolean;
  dataUrl?: string;
  base64?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  filename?: string;
  durationMs?: number;
  model?: string;
  backend?: ImageGenBackendKind;
  error?: string;
}

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB cap

export const UNSUPPORTED_CLOUD_IMAGE_PROVIDERS_NOTE =
  'Cloud image generation uses server-side environment keys only. Anthropic, Groq, DeepSeek, and Mistral do not expose native image-generation endpoints and are omitted.';

export const IMAGE_GEN_CLOUD_PROVIDERS: ReadonlyArray<{
  id: ImageGenCloudProvider;
  label: string;
  envVar: string;
  defaultModel: string;
  models: readonly string[];
}> = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    defaultModel: 'gemini-3.1-flash-lite-image',
    models: ['gemini-3.1-flash-lite-image', 'gemini-nano-banana-3'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    defaultModel: 'gpt-image-1',
    models: ['gpt-image-1', 'dall-e-3'],
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    envVar: 'XAI_API_KEY',
    defaultModel: 'grok-2-image',
    models: ['grok-2-image'],
  },
  {
    id: 'together',
    label: 'Together AI',
    envVar: 'TOGETHER_API_KEY',
    defaultModel: 'black-forest-labs/FLUX.1-schnell-Free',
    models: [
      'black-forest-labs/FLUX.1-schnell-Free',
      'black-forest-labs/FLUX.1-schnell',
      'black-forest-labs/FLUX.1-dev',
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    defaultModel: 'google/gemini-2.5-flash-image-preview',
    models: ['google/gemini-2.5-flash-image-preview', 'black-forest-labs/flux.2-pro'],
  },
  {
    id: 'custom_cloud',
    label: 'Custom OpenAI-Compatible Cloud',
    envVar: 'CUSTOM_CLOUD_API_KEY',
    defaultModel: 'gpt-image-1',
    models: ['gpt-image-1'],
  },
];

export const IMAGE_GEN_ASPECT_RATIOS: readonly ImageGenAspectRatio[] = [
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
];

export const DEFAULT_IMAGE_GEN_SETTINGS: ImageGenSettings = {
  enabled: false,
  backend: 'comfyui',
  endpoint: 'http://127.0.0.1:8188',
  model: '',
  cloudProvider: 'gemini',
  aspectRatio: '1:1',
  size: '1024x1024',
  steps: 20,
  negativePrompt: '',
  comfyWorkflowJson: '',
};

const VALID_BACKENDS = new Set<ImageGenBackendKind>([
  'comfyui',
  'a1111',
  'openai_local',
  'ollama',
  'cloud',
]);

const VALID_CLOUD_PROVIDERS = new Set<ImageGenCloudProvider>([
  'gemini',
  'openai',
  'xai',
  'together',
  'openrouter',
  'custom_cloud',
]);

export function defaultEndpointForImageBackend(backend: ImageGenBackendKind): string {
  switch (backend) {
    case 'comfyui':
      return 'http://127.0.0.1:8188';
    case 'a1111':
      return 'http://127.0.0.1:7860';
    case 'openai_local':
      return 'http://127.0.0.1:8080/v1';
    case 'ollama':
      return 'http://127.0.0.1:11434';
    case 'cloud':
      return '';
  }
}

export function defaultModelForImageCloudProvider(provider: ImageGenCloudProvider): string {
  const entry = IMAGE_GEN_CLOUD_PROVIDERS.find((p) => p.id === provider);
  return entry?.defaultModel || 'gemini-3.1-flash-lite-image';
}

export function isValidImageAspectRatio(value: unknown): value is ImageGenAspectRatio {
  return (
    typeof value === 'string' &&
    (IMAGE_GEN_ASPECT_RATIOS as readonly string[]).includes(value.trim())
  );
}

export function normalizeImageGenSettings(
  raw?: Partial<ImageGenSettings> | null
): ImageGenSettings {
  const backend: ImageGenBackendKind =
    raw?.backend && VALID_BACKENDS.has(raw.backend)
      ? raw.backend
      : DEFAULT_IMAGE_GEN_SETTINGS.backend;

  const cloudProvider: ImageGenCloudProvider =
    raw?.cloudProvider && VALID_CLOUD_PROVIDERS.has(raw.cloudProvider)
      ? raw.cloudProvider
      : DEFAULT_IMAGE_GEN_SETTINGS.cloudProvider;

  const aspectRatio: ImageGenAspectRatio = isValidImageAspectRatio(raw?.aspectRatio)
    ? raw.aspectRatio
    : DEFAULT_IMAGE_GEN_SETTINGS.aspectRatio;

  const stepsNum = Number(raw?.steps);
  const steps =
    Number.isFinite(stepsNum) && stepsNum >= 1
      ? Math.min(100, Math.max(1, Math.round(stepsNum)))
      : DEFAULT_IMAGE_GEN_SETTINGS.steps;

  const endpoint =
    typeof raw?.endpoint === 'string' && raw.endpoint.trim()
      ? raw.endpoint.trim()
      : defaultEndpointForImageBackend(backend);

  const dims = resolveImageDimensions(aspectRatio, typeof raw?.size === 'string' ? raw.size : '');

  return {
    enabled: Boolean(raw?.enabled),
    backend,
    endpoint,
    model: typeof raw?.model === 'string' ? raw.model.trim() : '',
    cloudProvider,
    aspectRatio,
    size: `${dims.width}x${dims.height}`,
    steps,
    negativePrompt: typeof raw?.negativePrompt === 'string' ? raw.negativePrompt.trim() : '',
    comfyWorkflowJson:
      typeof raw?.comfyWorkflowJson === 'string' ? raw.comfyWorkflowJson : '',
  };
}

const ASPECT_RATIO_DIMENSIONS: Record<ImageGenAspectRatio, { width: number; height: number }> = {
  '1:1': { width: 1024, height: 1024 },
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
  '4:3': { width: 1152, height: 896 },
  '3:4': { width: 896, height: 1152 },
  '3:2': { width: 1216, height: 832 },
  '2:3': { width: 832, height: 1216 },
};

/**
 * Resolves explicit "WxH" size or aspect ratio into bounded, multiple-of-64 dimensions
 * compatible with Stable Diffusion, Flux, ComfyUI, and OpenAI image APIs.
 */
export function resolveImageDimensions(
  aspectRatio?: string,
  size?: string
): { width: number; height: number; aspectRatio: ImageGenAspectRatio } {
  const cleanSize = (size || '').trim();
  const sizeMatch = cleanSize.match(/^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i);
  if (sizeMatch) {
    const rawW = Number(sizeMatch[1]);
    const rawH = Number(sizeMatch[2]);
    if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW >= 256 && rawH >= 256) {
      const clampedW = Math.min(2048, Math.max(256, Math.round(rawW / 64) * 64));
      const clampedH = Math.min(2048, Math.max(256, Math.round(rawH / 64) * 64));
      const ratio = clampedW / clampedH;
      const inferredAspect: ImageGenAspectRatio =
        ratio > 1.6
          ? '16:9'
          : ratio > 1.38
          ? '3:2'
          : ratio > 1.15
          ? '4:3'
          : ratio < 0.62
          ? '9:16'
          : ratio < 0.72
          ? '2:3'
          : ratio < 0.87
          ? '3:4'
          : '1:1';
      return {
        width: clampedW,
        height: clampedH,
        aspectRatio: isValidImageAspectRatio(aspectRatio) ? aspectRatio : inferredAspect,
      };
    }
  }

  const normalizedRatio: ImageGenAspectRatio = isValidImageAspectRatio(aspectRatio)
    ? aspectRatio
    : '1:1';
  const preset = ASPECT_RATIO_DIMENSIONS[normalizedRatio];
  return {
    width: preset.width,
    height: preset.height,
    aspectRatio: normalizedRatio,
  };
}

export interface ComfyPlaceholderParams {
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  model: string;
}

/**
 * Builds a clean, standard ComfyUI API txt2img graph compatible with SD 1.5 / SDXL / Juggernaut checkpoints.
 */
export function buildDefaultComfyWorkflow(params: ComfyPlaceholderParams): Record<string, unknown> {
  return {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: params.seed,
        steps: params.steps,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: {
        ckpt_name: params.model,
      },
    },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: {
        width: params.width,
        height: params.height,
        batch_size: 1,
      },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['4', 1],
      },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.negativePrompt || '',
        clip: ['4', 1],
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['3', 0],
        vae: ['4', 2],
      },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: 'foundry',
        images: ['8', 0],
      },
    },
  };
}

/**
 * Safely substitutes Foundry placeholders inside a user-supplied ComfyUI API workflow JSON
 * by walking parsed JSON values (never blind string concatenation that could corrupt JSON).
 */
export function injectComfyWorkflowPlaceholders(
  rawWorkflowJson: string,
  params: ComfyPlaceholderParams
): { ok: true; workflow: Record<string, unknown> } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawWorkflowJson);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid ComfyUI workflow JSON: ${err instanceof Error ? err.message : 'parse error'}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'ComfyUI workflow JSON must be an object mapping node IDs to node definitions.',
    };
  }

  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (value === '__FOUNDRY_WIDTH__') return params.width;
      if (value === '__FOUNDRY_HEIGHT__') return params.height;
      if (value === '__FOUNDRY_STEPS__') return params.steps;
      if (value === '__FOUNDRY_SEED__') return params.seed;
      return value
        .replace(/__FOUNDRY_PROMPT__/g, params.prompt)
        .replace(/__FOUNDRY_NEGATIVE__/g, params.negativePrompt || '')
        .replace(/__FOUNDRY_MODEL__/g, params.model)
        .replace(/__FOUNDRY_WIDTH__/g, String(params.width))
        .replace(/__FOUNDRY_HEIGHT__/g, String(params.height))
        .replace(/__FOUNDRY_STEPS__/g, String(params.steps))
        .replace(/__FOUNDRY_SEED__/g, String(params.seed));
    }
    if (Array.isArray(value)) {
      return value.map(walk);
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return value;
  };

  return {
    ok: true,
    workflow: walk(parsed) as Record<string, unknown>,
  };
}

export function extensionForImageMime(mimeType: string): string {
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  if (clean === 'image/jpeg') return 'jpg';
  if (clean === 'image/webp') return 'webp';
  return 'png';
}

/**
 * Validates generated image MIME type (PNG, JPEG, or WebP only) and enforces the 20 MB size cap.
 */
export function validateGeneratedImagePayload(
  mimeType: string,
  byteLength: number
): { ok: true; mimeType: string } | { ok: false; error: string } {
  const normalized = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(normalized)) {
    return {
      ok: false,
      error: `Unsupported image MIME type "${normalized || 'unknown'}". Only PNG, JPEG, and WebP images are permitted.`,
    };
  }
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    return {
      ok: false,
      error: 'Image backend returned an empty image payload.',
    };
  }
  if (byteLength > MAX_GENERATED_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Generated image exceeds the ${Math.round(MAX_GENERATED_IMAGE_BYTES / (1024 * 1024))} MB safety limit.`,
    };
  }
  return { ok: true, mimeType: normalized };
}

/**
 * Parses a leading `/image <prompt>` (or `/img <prompt>`) composer command.
 * Returns null if the message does not start with `/image` or `/img`.
 */
export function parseImageSlashCommand(input: string): {
  command: string;
  prompt: string;
  aspectRatio?: ImageGenAspectRatio;
} | null {
  const trimmed = (input || '').trimStart();
  const match = trimmed.match(/^\/(image|img|imagine)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;

  let prompt = (match[2] || '').trim();
  let aspectRatio: ImageGenAspectRatio | undefined;

  // Optional inline ratio flag like `--ar 16:9` or `--ratio 4:3`
  const arMatch = prompt.match(/(?:^|\s)--(?:ar|ratio)\s+(\d+:\d+)(?=\s|$)/i);
  if (arMatch && isValidImageAspectRatio(arMatch[1])) {
    aspectRatio = arMatch[1];
    prompt = prompt.replace(arMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  return {
    command: match[1].toLowerCase(),
    prompt,
    aspectRatio,
  };
}
