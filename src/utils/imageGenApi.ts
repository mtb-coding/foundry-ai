import { foundryAuthHeaders } from './foundryAuth';
import type {
  ImageGenHealthResult,
  ImageGenModelsResult,
  ImageGenRequestOptions,
  ImageGenResult,
  ImageGenSettings,
} from './imageGen';

export async function checkImageGenHealth(
  settings: ImageGenSettings,
  signal?: AbortSignal
): Promise<ImageGenHealthResult> {
  const resp = await fetch('/api/images/health', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...foundryAuthHeaders(),
    },
    body: JSON.stringify({ settings }),
    signal,
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<ImageGenHealthResult> & {
    error?: string;
  };
  return {
    ok: Boolean(data.ok),
    backend: data.backend || settings.backend,
    detail: data.detail || data.error || `HTTP ${resp.status}`,
    latencyMs: data.latencyMs,
    configured: data.configured,
    modelsCount: data.modelsCount,
  };
}

export async function fetchImageGenModels(
  settings: ImageGenSettings,
  signal?: AbortSignal
): Promise<ImageGenModelsResult> {
  const resp = await fetch('/api/images/models', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...foundryAuthHeaders(),
    },
    body: JSON.stringify({ settings }),
    signal,
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<ImageGenModelsResult>;
  return {
    ok: Boolean(resp.ok && data.ok),
    models: Array.isArray(data.models) ? data.models : [],
    error: data.error,
  };
}

export async function generateImageViaFoundry(
  options: ImageGenRequestOptions,
  signal?: AbortSignal
): Promise<ImageGenResult> {
  const resp = await fetch('/api/images/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...foundryAuthHeaders(),
    },
    body: JSON.stringify({
      prompt: options.prompt,
      negativePrompt: options.negativePrompt,
      aspectRatio: options.aspectRatio,
      size: options.size,
      steps: options.steps,
      seed: options.seed,
      model: options.model,
      referenceImage: options.referenceImage,
      strength: options.strength,
      settings: options.settings,
    }),
    signal,
  });
  const data = (await resp.json().catch(() => ({}))) as ImageGenResult;
  if (!resp.ok || !data.ok) {
    return {
      ok: false,
      error: data.error || `Image generation failed (HTTP ${resp.status}).`,
      durationMs: data.durationMs,
    };
  }
  return data;
}
