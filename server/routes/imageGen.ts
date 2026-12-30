import { Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  normalizeSafeCloudBase,
  normalizeSafeOllamaBase,
  normalizeSafeOpenAiBase,
  normalizeSafeVoiceBase,
} from '../lib/localSecurity';
import { sanitizeCloudErrorMessage } from '../lib/cloudProviders';
import { validatePublicFetchUrl } from '../lib/webTools';
import {
  MAX_GENERATED_IMAGE_BYTES,
  buildDefaultComfyImg2ImgWorkflow,
  buildDefaultComfyWorkflow,
  defaultEndpointForImageBackend,
  defaultModelForImageCloudProvider,
  extensionForImageMime,
  injectComfyWorkflowPlaceholders,
  normalizeImageGenSettings,
  resolveImageDimensions,
  validateGeneratedImagePayload,
  type ImageGenBackendKind,
  type ImageGenCloudProvider,
  type ImageGenSettings,
  type ImageReferenceInput,
} from '../../src/utils/imageGen';

function resolveLocalImageBase(backend: ImageGenBackendKind, rawEndpoint: string): string | null {
  const fallback = defaultEndpointForImageBackend(backend);
  const candidate = (rawEndpoint || fallback).trim();
  if (!candidate) return null;
  if (backend === 'ollama') {
    return normalizeSafeOllamaBase(candidate, fallback);
  }
  if (backend === 'openai_local') {
    return normalizeSafeOpenAiBase(candidate, fallback);
  }
  return normalizeSafeVoiceBase(candidate);
}

function getCloudImageEnvVar(provider: ImageGenCloudProvider): string {
  switch (provider) {
    case 'gemini':
      return 'GEMINI_API_KEY';
    case 'openai':
      return 'OPENAI_API_KEY';
    case 'xai':
      return 'XAI_API_KEY';
    case 'together':
      return 'TOGETHER_API_KEY';
    case 'openrouter':
      return 'OPENROUTER_API_KEY';
    case 'custom_cloud':
      return 'CUSTOM_CLOUD_API_KEY';
  }
}

function getCloudImageApiKey(provider: ImageGenCloudProvider): string {
  const envVar = getCloudImageEnvVar(provider);
  return (process.env[envVar] || '').trim();
}

async function resolveVerifiedCustomCloudImageBase(rawEndpoint?: string): Promise<string | null> {
  const serverPinned = (process.env.CUSTOM_CLOUD_BASE_URL || '').trim();
  const candidate = serverPinned || (rawEndpoint || '').trim();
  const normalized = normalizeSafeCloudBase(candidate);
  if (!normalized) return null;
  const dnsCheck = await validatePublicFetchUrl(normalized);
  if (!dnsCheck.ok) return null;
  return normalized;
}

function sniffImageMimeFromBytes(buf: Buffer, fallbackMime = 'image/png'): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return fallbackMime;
}

async function readResponseBufferCapped(resp: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = resp.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(
        `Generated image exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`
      );
    }
  }
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(
        `Generated image exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`
      );
    }
    return buf;
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(
            `Generated image exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), total);
}

interface ValidatedReferenceImage {
  buffer: Buffer;
  base64: string;
  mimeType: string;
  filename: string;
}

function parseValidatedReferenceImage(
  raw: unknown
): { ok: true; value: ValidatedReferenceImage | undefined } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: true, value: undefined };
  const rec = raw as Partial<ImageReferenceInput>;
  const rawB64 = typeof rec.base64 === 'string' ? rec.base64.trim() : '';
  if (!rawB64) return { ok: true, value: undefined };

  const cleanB64 = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
  // Fast pre-check before allocating full Buffer (base64 expands ~4/3x)
  if (cleanB64.length > Math.ceil((MAX_GENERATED_IMAGE_BYTES * 4) / 3) + 64) {
    return {
      ok: false,
      error: `Reference image exceeds the ${Math.round(MAX_GENERATED_IMAGE_BYTES / (1024 * 1024))} MB safety limit.`,
    };
  }
  const buffer = Buffer.from(cleanB64, 'base64');
  const declaredMime = typeof rec.mimeType === 'string' ? rec.mimeType.trim() : 'image/png';
  const sniffedMime = sniffImageMimeFromBytes(buffer, declaredMime);
  const check = validateGeneratedImagePayload(sniffedMime, buffer.byteLength);
  if (!check.ok) {
    return { ok: false, error: `Invalid reference image: ${check.error}` };
  }
  const ext = extensionForImageMime(check.mimeType);
  const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
  const safeStem = rawName
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.[a-z0-9]+$/i, '')
    .slice(0, 40);
  return {
    ok: true,
    value: {
      buffer,
      base64: buffer.toString('base64'),
      mimeType: check.mimeType,
      filename: `${safeStem || 'reference'}.${ext}`,
    },
  };
}

function makeSlugFilename(prompt: string, mimeType: string): string {
  const slug = (prompt || 'generated-image')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const ext = extensionForImageMime(mimeType);
  return `${slug || 'generated-image'}.${ext}`;
}

function createAbortLinkedToReq(req: import('express').Request, timeoutMs: number): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onClose = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  req.on('close', onClose);
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) controller.abort();
  }, timeoutMs);

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      req.off('close', onClose);
    },
  };
}

async function fetchJsonSafe(
  url: string,
  init: RequestInit,
  apiKeyToRedact?: string
): Promise<{ ok: boolean; status: number; data: unknown; errorText: string }> {
  const resp = await fetch(url, { ...init, redirect: 'error' });
  const text = await resp.text();
  if (!resp.ok) {
    return {
      ok: false,
      status: resp.status,
      data: null,
      errorText: sanitizeCloudErrorMessage(text || `HTTP ${resp.status}`, apiKeyToRedact),
    };
  }
  try {
    return { ok: true, status: resp.status, data: text ? JSON.parse(text) : {}, errorText: '' };
  } catch {
    return { ok: true, status: resp.status, data: text, errorText: '' };
  }
}

async function fetchComfyCheckpoints(baseUrl: string, signal: AbortSignal): Promise<string[]> {
  const resp = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, {
    method: 'GET',
    signal,
    redirect: 'error',
  });
  if (!resp.ok) return [];
  const data = (await resp.json()) as {
    CheckpointLoaderSimple?: {
      input?: { required?: { ckpt_name?: [string[]] } };
    };
  };
  const list = data?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

async function uploadComfyReferenceImage(
  baseUrl: string,
  ref: ValidatedReferenceImage,
  signal: AbortSignal
): Promise<string> {
  const form = new FormData();
  const copy = new Uint8Array(ref.buffer.byteLength);
  copy.set(ref.buffer);
  form.append('image', new Blob([copy.buffer], { type: ref.mimeType }), ref.filename);
  form.append('type', 'input');
  form.append('overwrite', 'true');

  const resp = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
    signal,
    redirect: 'error',
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`ComfyUI /upload/image failed (${resp.status}): ${text.slice(0, 200)}`);
  }
  try {
    const data = JSON.parse(text) as { name?: string; subfolder?: string };
    if (data?.name) {
      return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
    }
  } catch {
    // fall back to uploaded filename
  }
  return ref.filename;
}

async function generateViaComfyUi(
  baseUrl: string,
  settings: ImageGenSettings,
  prompt: string,
  negativePrompt: string,
  width: number,
  height: number,
  steps: number,
  seed: number,
  signal: AbortSignal,
  referenceImage?: ValidatedReferenceImage,
  strength = 0.65
): Promise<{ buffer: Buffer; mimeType: string; model: string }> {
  let model = settings.model.trim();
  if (!model) {
    const ckpts = await fetchComfyCheckpoints(baseUrl, signal);
    if (ckpts.length > 0) {
      model = ckpts[0];
    } else if (!settings.comfyWorkflowJson.trim()) {
      throw new Error(
        'No ComfyUI checkpoint model found. Load a checkpoint in ComfyUI or specify a model / workflow JSON in Settings → Image Generation.'
      );
    }
  }

  let uploadedRefName: string | undefined;
  if (referenceImage) {
    uploadedRefName = await uploadComfyReferenceImage(baseUrl, referenceImage, signal);
  }

  let workflow: Record<string, unknown>;
  if (settings.comfyWorkflowJson.trim()) {
    const injected = injectComfyWorkflowPlaceholders(settings.comfyWorkflowJson, {
      prompt,
      negativePrompt,
      width,
      height,
      steps,
      seed,
      model,
      referenceImageFilename: uploadedRefName,
      denoise: referenceImage ? strength : 1,
    });
    if (!injected.ok) {
      throw new Error(injected.error);
    }
    workflow = injected.workflow;
  } else if (uploadedRefName) {
    workflow = buildDefaultComfyImg2ImgWorkflow({
      prompt,
      negativePrompt,
      width,
      height,
      steps,
      seed,
      model,
      referenceImageFilename: uploadedRefName,
      denoise: strength,
    });
  } else {
    workflow = buildDefaultComfyWorkflow({
      prompt,
      negativePrompt,
      width,
      height,
      steps,
      seed,
      model,
    });
  }

  const enqueueRes = await fetchJsonSafe(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }),
    signal,
  });
  if (!enqueueRes.ok) {
    throw new Error(`ComfyUI rejected prompt (${enqueueRes.status}): ${enqueueRes.errorText}`);
  }
  const promptId = (enqueueRes.data as { prompt_id?: string })?.prompt_id;
  if (!promptId) {
    throw new Error('ComfyUI did not return a prompt_id.');
  }

  const deadline = Date.now() + 180_000;
  let imageRef: { filename: string; subfolder?: string; type?: string } | null = null;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new Error('Image generation cancelled.');
    }
    await new Promise((r) => setTimeout(r, 700));
    const histRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
      method: 'GET',
      signal,
      redirect: 'error',
    });
    if (!histRes.ok) continue;
    const histData = (await histRes.json()) as Record<
      string,
      {
        status?: { status_str?: string; messages?: unknown[] };
        outputs?: Record<
          string,
          { images?: Array<{ filename: string; subfolder?: string; type?: string }> }
        >;
      }
    >;
    const entry = histData?.[promptId];
    if (!entry) continue;
    if (entry.status?.status_str === 'error') {
      throw new Error('ComfyUI execution failed while running the workflow.');
    }
    const outputs = entry.outputs || {};
    for (const nodeOut of Object.values(outputs)) {
      if (Array.isArray(nodeOut?.images) && nodeOut.images.length > 0) {
        imageRef = nodeOut.images[0];
        break;
      }
    }
    if (imageRef) break;
  }

  if (!imageRef) {
    throw new Error('Timed out waiting for ComfyUI to finish rendering the image.');
  }

  const viewUrl = new URL(`${baseUrl}/view`);
  viewUrl.searchParams.set('filename', imageRef.filename);
  if (imageRef.subfolder) viewUrl.searchParams.set('subfolder', imageRef.subfolder);
  viewUrl.searchParams.set('type', imageRef.type || 'output');

  const imgResp = await fetch(viewUrl.toString(), {
    method: 'GET',
    signal,
    redirect: 'error',
  });
  if (!imgResp.ok) {
    throw new Error(`ComfyUI /view returned HTTP ${imgResp.status}`);
  }
  const buf = await readResponseBufferCapped(imgResp, MAX_GENERATED_IMAGE_BYTES);
  const mime = sniffImageMimeFromBytes(
    buf,
    imgResp.headers.get('content-type') || 'image/png'
  );
  return { buffer: buf, mimeType: mime, model: model || 'comfyui-workflow' };
}

async function generateViaA1111(
  baseUrl: string,
  settings: ImageGenSettings,
  prompt: string,
  negativePrompt: string,
  width: number,
  height: number,
  steps: number,
  seed: number,
  signal: AbortSignal,
  referenceImage?: ValidatedReferenceImage,
  strength = 0.65
): Promise<{ buffer: Buffer; mimeType: string; model: string }> {
  const payload: Record<string, unknown> = {
    prompt,
    negative_prompt: negativePrompt,
    width,
    height,
    steps,
    seed,
  };
  if (referenceImage) {
    payload.init_images = [`data:${referenceImage.mimeType};base64,${referenceImage.base64}`];
    payload.denoising_strength = strength;
  }
  if (settings.model.trim()) {
    payload.override_settings = { sd_model_checkpoint: settings.model.trim() };
  }

  const endpoint = referenceImage ? `${baseUrl}/sdapi/v1/img2img` : `${baseUrl}/sdapi/v1/txt2img`;
  const res = await fetchJsonSafe(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Automatic1111/Forge error (${res.status}): ${res.errorText}`);
  }
  const images = (res.data as { images?: string[] })?.images;
  if (!Array.isArray(images) || !images[0]) {
    throw new Error('Automatic1111/Forge returned no images.');
  }
  const b64 = images[0].replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
  const buf = Buffer.from(b64, 'base64');
  const mime = sniffImageMimeFromBytes(buf, 'image/png');
  return { buffer: buf, mimeType: mime, model: settings.model.trim() || 'sd-webui' };
}

async function generateViaOpenAiCompatibleImages(
  baseUrl: string,
  apiKey: string | undefined,
  model: string,
  prompt: string,
  size: string,
  signal: AbortSignal,
  extraHeaders: Record<string, string> = {},
  allowRemoteImageUrl = false,
  referenceImage?: ValidatedReferenceImage
): Promise<{ buffer: Buffer; mimeType: string; model: string }> {
  const headers: Record<string, string> = {
    ...extraHeaders,
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  let res: { ok: boolean; status: number; data: unknown; errorText: string };

  if (referenceImage) {
    const buildEditForm = (includeResponseFormat: boolean): FormData => {
      const form = new FormData();
      const copy = new Uint8Array(referenceImage.buffer.byteLength);
      copy.set(referenceImage.buffer);
      form.append(
        'image',
        new Blob([copy.buffer], { type: referenceImage.mimeType }),
        referenceImage.filename
      );
      form.append('model', model);
      form.append('prompt', prompt);
      form.append('n', '1');
      form.append('size', size);
      if (includeResponseFormat) {
        form.append('response_format', 'b64_json');
      }
      return form;
    };

    res = await fetchJsonSafe(
      `${baseUrl}/images/edits`,
      {
        method: 'POST',
        headers,
        body: buildEditForm(true),
        signal,
      },
      apiKey
    );

    if (!res.ok && res.status === 400 && /response_format|unknown parameter/i.test(res.errorText)) {
      res = await fetchJsonSafe(
        `${baseUrl}/images/edits`,
        {
          method: 'POST',
          headers,
          body: buildEditForm(false),
          signal,
        },
        apiKey
      );
    }
  } else {
    const jsonHeaders = { 'Content-Type': 'application/json', ...headers };
    const body: Record<string, unknown> = {
      model,
      prompt,
      n: 1,
      size,
      response_format: 'b64_json',
    };

    res = await fetchJsonSafe(
      `${baseUrl}/images/generations`,
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify(body),
        signal,
      },
      apiKey
    );

    // Some providers (e.g. gpt-image-1 or custom endpoints) reject response_format
    if (!res.ok && res.status === 400 && /response_format|unknown parameter/i.test(res.errorText)) {
      const retryBody = { model, prompt, n: 1, size };
      res = await fetchJsonSafe(
        `${baseUrl}/images/generations`,
        {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify(retryBody),
          signal,
        },
        apiKey
      );
    }
  }

  if (!res.ok) {
    throw new Error(`Image endpoint returned HTTP ${res.status}: ${res.errorText}`);
  }

  const first = (res.data as { data?: Array<{ b64_json?: string; url?: string }> })?.data?.[0];
  if (first?.b64_json) {
    const buf = Buffer.from(first.b64_json, 'base64');
    return { buffer: buf, mimeType: sniffImageMimeFromBytes(buf, 'image/png'), model };
  }

  if (first?.url) {
    const parsedImgUrl = new URL(first.url);
    const parsedBase = new URL(baseUrl);
    if (!allowRemoteImageUrl && parsedImgUrl.origin !== parsedBase.origin) {
      throw new Error(
        'Local image endpoint returned a cross-origin image URL; configure it to return b64_json or same-origin URLs.'
      );
    }
    if (allowRemoteImageUrl) {
      const dnsCheck = await validatePublicFetchUrl(parsedImgUrl.toString());
      if (!dnsCheck.ok) {
        throw new Error('Blocked unsafe image download URL from remote provider.');
      }
    }
    const imgResp = await fetch(parsedImgUrl.toString(), {
      method: 'GET',
      signal,
      redirect: 'error',
    });
    if (!imgResp.ok) {
      throw new Error(`Failed to fetch generated image URL (HTTP ${imgResp.status}).`);
    }
    const buf = await readResponseBufferCapped(imgResp, MAX_GENERATED_IMAGE_BYTES);
    const mime = sniffImageMimeFromBytes(
      buf,
      imgResp.headers.get('content-type') || 'image/png'
    );
    return { buffer: buf, mimeType: mime, model };
  }

  throw new Error('Image endpoint returned neither b64_json nor an image URL.');
}

async function generateViaGeminiCloud(
  apiKey: string,
  model: string,
  prompt: string,
  aspectRatio: string,
  referenceImage?: ValidatedReferenceImage
): Promise<{ buffer: Buffer; mimeType: string; model: string }> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 120_000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const resolvedModel = model || 'gemini-3.1-flash-lite-image';
  const inputPayload = referenceImage
    ? [
        {
          type: 'image' as const,
          data: referenceImage.base64,
          mime_type: referenceImage.mimeType,
        },
        {
          type: 'text' as const,
          text: prompt,
        },
      ]
    : prompt;

  const interaction = await ai.interactions.create({
    model: resolvedModel,
    input: inputPayload,
    response_format: {
      type: 'image',
      aspect_ratio: aspectRatio as '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3',
    },
    store: false,
  });

  const extractImageCandidate = (
    rawData: unknown,
    rawMime: unknown
  ): { buffer: Buffer; mimeType: string; model: string } | null => {
    if (typeof rawData !== 'string' || rawData.length === 0) return null;
    const cleanB64 = rawData.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.byteLength === 0) return null;
    const mime = sniffImageMimeFromBytes(
      buf,
      typeof rawMime === 'string' && rawMime.trim() ? rawMime.trim() : 'image/png'
    );
    return { buffer: buf, mimeType: mime, model: resolvedModel };
  };

  const payload = interaction as unknown as {
    output_image?: { data?: unknown; mime_type?: unknown };
    steps?: Array<{
      type?: unknown;
      content?: Array<{ type?: unknown; data?: unknown; mime_type?: unknown }>;
    }>;
    outputs?: Array<{ type?: unknown; data?: unknown; mime_type?: unknown }>;
  };

  // 1. Primary @google/genai Interactions API image field
  const direct = extractImageCandidate(payload.output_image?.data, payload.output_image?.mime_type);
  if (direct) return direct;

  // 2. Standard Interactions API steps[].content[] image blocks
  if (Array.isArray(payload.steps)) {
    for (const step of payload.steps) {
      if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
      for (const block of step.content) {
        if (block?.type === 'image') {
          const fromStep = extractImageCandidate(block.data, block.mime_type);
          if (fromStep) return fromStep;
        }
      }
    }
  }

  // 3. Fallback for legacy/compatibility outputs[] shape
  if (Array.isArray(payload.outputs)) {
    for (const output of payload.outputs) {
      if (output?.type === 'image') {
        const fromOutput = extractImageCandidate(output.data, output.mime_type);
        if (fromOutput) return fromOutput;
      }
    }
  }

  throw new Error('Gemini did not return an image output for this prompt.');
}

async function generateViaOpenRouterCloud(
  apiKey: string,
  model: string,
  prompt: string,
  aspectRatio: string,
  signal: AbortSignal,
  referenceImage?: ValidatedReferenceImage
): Promise<{ buffer: Buffer; mimeType: string; model: string }> {
  const userContent = referenceImage
    ? [
        { type: 'text', text: prompt },
        {
          type: 'image_url',
          image_url: {
            url: `data:${referenceImage.mimeType};base64,${referenceImage.base64}`,
          },
        },
      ]
    : prompt;

  const res = await fetchJsonSafe(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
        'X-Title': 'Foundry Studio',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: userContent }],
        modalities: ['image', 'text'],
        image_config: { aspect_ratio: aspectRatio },
      }),
      signal,
    },
    apiKey
  );
  if (!res.ok) {
    throw new Error(`OpenRouter image error (${res.status}): ${res.errorText}`);
  }
  const msg = (
    res.data as {
      choices?: Array<{
        message?: {
          images?: Array<{ image_url?: { url?: string } }>;
        };
      }>;
    }
  )?.choices?.[0]?.message;
  const dataUrl = msg?.images?.[0]?.image_url?.url || '';
  const dataMatch = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!dataMatch) {
    throw new Error('OpenRouter did not return a base64 image payload for this model.');
  }
  const buf = Buffer.from(dataMatch[2].replace(/\s+/g, ''), 'base64');
  return {
    buffer: buf,
    mimeType: sniffImageMimeFromBytes(buf, dataMatch[1]),
    model,
  };
}

export function createImageGenRouter(): Router {
  const router = Router();

  router.post('/health', async (req, res) => {
    const startedAt = Date.now();
    const settings = normalizeImageGenSettings(req.body?.settings as Partial<ImageGenSettings>);
    const { controller, cleanup } = createAbortLinkedToReq(req, 8_000);
    try {
      if (settings.backend === 'cloud') {
        const apiKey = getCloudImageApiKey(settings.cloudProvider);
        const envVar = getCloudImageEnvVar(settings.cloudProvider);
        if (!apiKey) {
          res.json({
            ok: false,
            backend: 'cloud',
            configured: false,
            detail: `Missing server environment variable ${envVar}.`,
            latencyMs: Date.now() - startedAt,
          });
          return;
        }
        if (settings.cloudProvider === 'custom_cloud') {
          const verified = await resolveVerifiedCustomCloudImageBase(settings.endpoint);
          if (!verified) {
            res.json({
              ok: false,
              backend: 'cloud',
              configured: false,
              detail:
                'Provide a valid public HTTPS base URL or configure CUSTOM_CLOUD_BASE_URL on the server.',
              latencyMs: Date.now() - startedAt,
            });
            return;
          }
        }
        res.json({
          ok: true,
          backend: 'cloud',
          configured: true,
          detail: `${settings.cloudProvider} image key is configured on the server.`,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      const baseUrl = resolveLocalImageBase(settings.backend, settings.endpoint);
      if (!baseUrl) {
        res.status(400).json({
          ok: false,
          backend: settings.backend,
          detail: 'Invalid or blocked local image server URL.',
        });
        return;
      }

      if (settings.backend === 'comfyui') {
        const resp = await fetch(`${baseUrl}/system_stats`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`ComfyUI returned HTTP ${resp.status}`);
        const ckpts = await fetchComfyCheckpoints(baseUrl, controller.signal).catch(() => []);
        res.json({
          ok: true,
          backend: 'comfyui',
          modelsCount: ckpts.length,
          detail: `ComfyUI reachable (${ckpts.length} checkpoint${ckpts.length === 1 ? '' : 's'})`,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      if (settings.backend === 'a1111') {
        const resp = await fetch(`${baseUrl}/sdapi/v1/sd-models`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`Automatic1111/Forge returned HTTP ${resp.status}`);
        const list = (await resp.json()) as unknown[];
        const count = Array.isArray(list) ? list.length : 0;
        res.json({
          ok: true,
          backend: 'a1111',
          modelsCount: count,
          detail: `Automatic1111/Forge reachable (${count} model${count === 1 ? '' : 's'})`,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      if (settings.backend === 'ollama') {
        const resp = await fetch(`${baseUrl}/api/tags`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`Ollama returned HTTP ${resp.status}`);
        const data = (await resp.json()) as { models?: unknown[] };
        const count = Array.isArray(data?.models) ? data.models.length : 0;
        res.json({
          ok: true,
          backend: 'ollama',
          modelsCount: count,
          detail: `Ollama reachable (${count} local model${count === 1 ? '' : 's'})`,
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      // openai_local
      const resp = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
      });
      if (!resp.ok) throw new Error(`Local OpenAI-compatible image server returned HTTP ${resp.status}`);
      const data = (await resp.json()) as { data?: unknown[] };
      const count = Array.isArray(data?.data) ? data.data.length : 0;
      res.json({
        ok: true,
        backend: 'openai_local',
        modelsCount: count,
        detail: `Local image server reachable (${count} model${count === 1 ? '' : 's'})`,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err) {
      res.json({
        ok: false,
        backend: settings.backend,
        detail: err instanceof Error ? err.message : 'Could not reach image backend.',
        latencyMs: Date.now() - startedAt,
      });
    } finally {
      cleanup();
    }
  });

  router.post('/models', async (req, res) => {
    const settings = normalizeImageGenSettings(req.body?.settings as Partial<ImageGenSettings>);
    const { controller, cleanup } = createAbortLinkedToReq(req, 10_000);
    try {
      if (settings.backend === 'cloud') {
        const { IMAGE_GEN_CLOUD_PROVIDERS } = await import('../../src/utils/imageGen');
        const entry = IMAGE_GEN_CLOUD_PROVIDERS.find((p) => p.id === settings.cloudProvider);
        res.json({ ok: true, models: entry ? [...entry.models] : [] });
        return;
      }

      const baseUrl = resolveLocalImageBase(settings.backend, settings.endpoint);
      if (!baseUrl) {
        res.status(400).json({ ok: false, models: [], error: 'Invalid local image server URL.' });
        return;
      }

      if (settings.backend === 'comfyui') {
        const models = await fetchComfyCheckpoints(baseUrl, controller.signal);
        res.json({ ok: true, models });
        return;
      }

      if (settings.backend === 'a1111') {
        const resp = await fetch(`${baseUrl}/sdapi/v1/sd-models`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as Array<{ title?: string; model_name?: string }>;
        const models = Array.isArray(data)
          ? data.map((m) => m.title || m.model_name || '').filter(Boolean)
          : [];
        res.json({ ok: true, models });
        return;
      }

      if (settings.backend === 'ollama') {
        const resp = await fetch(`${baseUrl}/api/tags`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'error',
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as { models?: Array<{ name?: string }> };
        const models = Array.isArray(data?.models)
          ? data.models.map((m) => m.name || '').filter(Boolean)
          : [];
        res.json({ ok: true, models });
        return;
      }

      const resp = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { data?: Array<{ id?: string }> };
      const models = Array.isArray(data?.data)
        ? data.data.map((m) => m.id || '').filter(Boolean)
        : [];
      res.json({ ok: true, models });
    } catch (err) {
      res.status(502).json({
        ok: false,
        models: [],
        error: err instanceof Error ? err.message : 'Failed to list image models.',
      });
    } finally {
      cleanup();
    }
  });

  router.post('/generate', async (req, res) => {
    const startedAt = Date.now();
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ ok: false, error: 'Provide a non-empty image generation prompt.' });
      return;
    }

    const settings = normalizeImageGenSettings(req.body?.settings as Partial<ImageGenSettings>);
    if (typeof req.body?.model === 'string' && req.body.model.trim()) {
      settings.model = req.body.model.trim();
    }
    const negativePrompt =
      typeof req.body?.negativePrompt === 'string'
        ? req.body.negativePrompt.trim()
        : settings.negativePrompt;

    const explicitAspectRatio =
      typeof req.body?.aspectRatio === 'string' && req.body.aspectRatio.trim()
        ? req.body.aspectRatio.trim()
        : undefined;
    const explicitSize =
      typeof req.body?.size === 'string' && req.body.size.trim()
        ? req.body.size.trim()
        : undefined;
    const dims = resolveImageDimensions(
      explicitAspectRatio || settings.aspectRatio,
      explicitSize ?? (explicitAspectRatio ? undefined : settings.size)
    );
    const stepsRaw = Number(req.body?.steps);
    const steps =
      Number.isFinite(stepsRaw) && stepsRaw >= 1
        ? Math.min(100, Math.max(1, Math.round(stepsRaw)))
        : settings.steps;
    const seedRaw = Number(req.body?.seed);
    const seed =
      Number.isFinite(seedRaw) && seedRaw >= 0
        ? Math.floor(seedRaw)
        : Math.floor(Math.random() * 2_147_483_647);

    const strengthRaw = Number(req.body?.strength);
    const strength =
      Number.isFinite(strengthRaw) && strengthRaw > 0
        ? Math.min(1, Math.max(0.05, strengthRaw))
        : 0.65;

    const parsedRef = parseValidatedReferenceImage(req.body?.referenceImage);
    if (!parsedRef.ok) {
      res.status(400).json({ ok: false, error: parsedRef.error });
      return;
    }
    const referenceImage = parsedRef.value;

    const { controller, cleanup } = createAbortLinkedToReq(req, 180_000);
    try {
      let generated: { buffer: Buffer; mimeType: string; model: string };

      if (settings.backend === 'cloud') {
        const provider = settings.cloudProvider;
        const apiKey = getCloudImageApiKey(provider);
        const envVar = getCloudImageEnvVar(provider);
        if (!apiKey) {
          res.status(401).json({
            ok: false,
            error: `Missing server environment variable ${envVar} for ${provider} image generation.`,
          });
          return;
        }
        const model = settings.model || defaultModelForImageCloudProvider(provider);

        if (provider === 'gemini') {
          generated = await generateViaGeminiCloud(
            apiKey,
            model,
            prompt,
            dims.aspectRatio,
            referenceImage
          );
        } else if (provider === 'openrouter') {
          generated = await generateViaOpenRouterCloud(
            apiKey,
            model,
            prompt,
            dims.aspectRatio,
            controller.signal,
            referenceImage
          );
        } else if (provider === 'openai') {
          generated = await generateViaOpenAiCompatibleImages(
            'https://api.openai.com/v1',
            apiKey,
            model,
            prompt,
            `${dims.width}x${dims.height}`,
            controller.signal,
            {},
            true,
            referenceImage
          );
        } else if (provider === 'xai' || provider === 'together') {
          if (referenceImage) {
            res.status(400).json({
              ok: false,
              error: `${provider === 'xai' ? 'xAI' : 'Together AI'} text-to-image endpoints do not support direct reference image editing here. Switch to Gemini, OpenAI, OpenRouter, ComfyUI, or Automatic1111/Forge for image edits.`,
            });
            return;
          }
          generated = await generateViaOpenAiCompatibleImages(
            provider === 'xai' ? 'https://api.x.ai/v1' : 'https://api.together.xyz/v1',
            apiKey,
            model,
            prompt,
            `${dims.width}x${dims.height}`,
            controller.signal,
            {},
            true
          );
        } else {
          const verifiedBase = await resolveVerifiedCustomCloudImageBase(settings.endpoint);
          if (!verifiedBase) {
            res.status(400).json({
              ok: false,
              error:
                'Provide a valid public HTTPS base URL for Custom Cloud or configure CUSTOM_CLOUD_BASE_URL on the server.',
            });
            return;
          }
          generated = await generateViaOpenAiCompatibleImages(
            verifiedBase,
            apiKey,
            model,
            prompt,
            `${dims.width}x${dims.height}`,
            controller.signal,
            {},
            true,
            referenceImage
          );
        }
      } else {
        const baseUrl = resolveLocalImageBase(settings.backend, settings.endpoint);
        if (!baseUrl) {
          res.status(400).json({
            ok: false,
            error: 'Invalid or blocked local image server URL.',
          });
          return;
        }

        if (settings.backend === 'comfyui') {
          generated = await generateViaComfyUi(
            baseUrl,
            settings,
            prompt,
            negativePrompt,
            dims.width,
            dims.height,
            steps,
            seed,
            controller.signal,
            referenceImage,
            strength
          );
        } else if (settings.backend === 'a1111') {
          generated = await generateViaA1111(
            baseUrl,
            settings,
            prompt,
            negativePrompt,
            dims.width,
            dims.height,
            steps,
            seed,
            controller.signal,
            referenceImage,
            strength
          );
        } else if (settings.backend === 'openai_local') {
          const localKey = (process.env.OPENAI_COMPAT_API_KEY || '').trim() || undefined;
          generated = await generateViaOpenAiCompatibleImages(
            baseUrl,
            localKey,
            settings.model || 'sd-xl',
            prompt,
            `${dims.width}x${dims.height}`,
            controller.signal,
            {},
            false,
            referenceImage
          );
        } else {
          // Experimental Ollama image generation
          const model = settings.model.trim();
          if (!model) {
            throw new Error(
              'Select an Ollama image-capable model in Settings → Image Generation before generating.'
            );
          }
          const resp = await fetchJsonSafe(`${baseUrl}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              prompt,
              stream: false,
              ...(referenceImage ? { images: [referenceImage.base64] } : {}),
            }),
            signal: controller.signal,
          });
          if (!resp.ok) {
            throw new Error(`Ollama image request failed (${resp.status}): ${resp.errorText}`);
          }
          const body = resp.data as { image?: string; images?: string[] };
          const rawB64 = body?.image || (Array.isArray(body?.images) ? body.images[0] : '');
          if (!rawB64) {
            throw new Error(
              `Ollama model "${model}" did not return image bytes. Ensure you selected an Ollama image-generation build/model, or use ComfyUI / Automatic1111.`
            );
          }
          const buf = Buffer.from(
            rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, ''),
            'base64'
          );
          generated = {
            buffer: buf,
            mimeType: sniffImageMimeFromBytes(buf, 'image/png'),
            model,
          };
        }
      }

      const validation = validateGeneratedImagePayload(
        generated.mimeType,
        generated.buffer.byteLength
      );
      if (!validation.ok) {
        res.status(422).json({ ok: false, error: validation.error });
        return;
      }

      const base64 = generated.buffer.toString('base64');
      const dataUrl = `data:${validation.mimeType};base64,${base64}`;
      const filename = makeSlugFilename(prompt, validation.mimeType);

      res.json({
        ok: true,
        dataUrl,
        base64,
        mimeType: validation.mimeType,
        width: dims.width,
        height: dims.height,
        filename,
        durationMs: Date.now() - startedAt,
        model: generated.model,
        backend: settings.backend,
      });
    } catch (err) {
      const apiKey = settings.backend === 'cloud' ? getCloudImageApiKey(settings.cloudProvider) : undefined;
      const msg = sanitizeCloudErrorMessage(
        err instanceof Error ? err.message : 'Image generation failed.',
        apiKey
      );
      const status = /cancelled|aborted/i.test(msg) ? 499 : /missing server environment/i.test(msg) ? 401 : 502;
      res.status(status).json({
        ok: false,
        error: msg,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      cleanup();
    }
  });

  return router;
}
