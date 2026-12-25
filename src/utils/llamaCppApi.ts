import type { InferenceSettings } from '../types/harness';
import { foundryAuthHeaders } from './foundryAuth';
import { normalizeOpenAiEndpoint } from './openaiClient';
import {
  deriveLlamaServerOrigin,
  parseLlamaPropsResponse,
  parseLlamaRouterModelsResponse,
  type LlamaCppManagedStatus,
  type LlamaCppPropsInfo,
  type LlamaCppRouterModel,
  type LlamaCppScannedCapability,
  type LlamaCppServerConfig,
} from './llamaCppManager';

function buildLlamaProxyHeaders(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>
): { useProxy: boolean; origin: string | null; headers: Record<string, string> } {
  const cleanEndpoint = normalizeOpenAiEndpoint(settings.openaiEndpoint);
  const origin = deriveLlamaServerOrigin(cleanEndpoint);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (settings.transport === 'proxy') {
    headers['x-openai-url'] = cleanEndpoint;
    Object.assign(headers, foundryAuthHeaders());
    return { useProxy: true, origin, headers };
  }
  return { useProxy: false, origin, headers };
}

export async function fetchLlamaCppProps(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>,
  model?: string
): Promise<{ ok: boolean; props: LlamaCppPropsInfo; error?: string }> {
  const { useProxy, origin, headers } = buildLlamaProxyHeaders(settings);
  if (!origin) {
    return { ok: false, props: {}, error: 'Invalid llama.cpp endpoint URL.' };
  }
  const query = model && model.trim() ? `?model=${encodeURIComponent(model.trim())}` : '';
  const url = useProxy ? `/api/llamacpp/props${query}` : `${origin}/props${query}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return { ok: false, props: {}, error: errText || `HTTP ${res.status}` };
    }
    const raw = await res.json().catch(() => null);
    return { ok: true, props: parseLlamaPropsResponse(raw) };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      props: {},
      error: err instanceof Error ? err.message : 'Unable to query llama-server /props',
    };
  }
}

export async function fetchLlamaCppRouterModels(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>
): Promise<{ ok: boolean; models: LlamaCppRouterModel[]; error?: string }> {
  const { useProxy, origin, headers } = buildLlamaProxyHeaders(settings);
  if (!origin) {
    return { ok: false, models: [], error: 'Invalid llama.cpp endpoint URL.' };
  }
  const url = useProxy ? '/api/llamacpp/models' : `${origin}/models`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return { ok: false, models: [], error: errText || `HTTP ${res.status}` };
    }
    const raw = await res.json().catch(() => null);
    return { ok: true, models: parseLlamaRouterModelsResponse(raw) };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      models: [],
      error: err instanceof Error ? err.message : 'Unable to query llama-server /models',
    };
  }
}

export async function loadLlamaCppModel(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>,
  model: string
): Promise<{ ok: boolean; error?: string }> {
  const { useProxy, origin, headers } = buildLlamaProxyHeaders(settings);
  if (!origin) return { ok: false, error: 'Invalid llama.cpp endpoint URL.' };
  const url = useProxy ? '/api/llamacpp/models/load' : `${origin}/models/load`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => `HTTP ${res.status}`);
      return { ok: false, error: text || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load model',
    };
  }
}

export async function unloadLlamaCppModel(
  settings: Pick<InferenceSettings, 'transport' | 'openaiEndpoint'>,
  model: string
): Promise<{ ok: boolean; error?: string }> {
  const { useProxy, origin, headers } = buildLlamaProxyHeaders(settings);
  if (!origin) return { ok: false, error: 'Invalid llama.cpp endpoint URL.' };
  const url = useProxy ? '/api/llamacpp/models/unload' : `${origin}/models/unload`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => `HTTP ${res.status}`);
      return { ok: false, error: text || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to unload model',
    };
  }
}

export async function fetchLlamaCppServerStatus(
  config?: Partial<LlamaCppServerConfig>
): Promise<{ ok: boolean; status?: LlamaCppManagedStatus; error?: string }> {
  try {
    const res = await fetch('/api/llamacpp/server/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ config }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: LlamaCppManagedStatus;
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, status: data.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Foundry backend',
    };
  }
}

export async function saveLlamaCppPresetFile(
  config: LlamaCppServerConfig
): Promise<{
  ok: boolean;
  presetPath?: string;
  iniContent?: string;
  commandPreview?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/llamacpp/server/preset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ config }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      presetPath?: string;
      iniContent?: string;
      commandPreview?: string;
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      presetPath: data.presetPath,
      iniContent: data.iniContent,
      commandPreview: data.commandPreview,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to save models.ini preset',
    };
  }
}

export async function saveLlamaCppConfig(
  config: LlamaCppServerConfig
): Promise<{
  ok: boolean;
  status?: LlamaCppManagedStatus;
  presetPath?: string;
  commandPreview?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/llamacpp/server/save-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ config }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: LlamaCppManagedStatus;
      presetPath?: string;
      commandPreview?: string;
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: data.status,
      presetPath: data.presetPath,
      commandPreview: data.commandPreview,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to save llama.cpp settings',
    };
  }
}

export async function exportLlamaCppLaunchScript(
  platform: 'win' | 'unix',
  config?: LlamaCppServerConfig
): Promise<{
  ok: boolean;
  filename?: string;
  content?: string;
  platform?: 'win' | 'unix';
  error?: string;
}> {
  try {
    const res = await fetch('/api/llamacpp/server/export-script', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({ platform, ...(config ? { config } : {}) }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      filename?: string;
      content?: string;
      platform?: 'win' | 'unix';
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      filename: data.filename,
      content: data.content,
      platform: data.platform,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to export launch script',
    };
  }
}

export async function startLlamaCppServer(
  config?: LlamaCppServerConfig,
  restart = false
): Promise<{ ok: boolean; adopted?: boolean; status?: LlamaCppManagedStatus; error?: string }> {
  try {
    const res = await fetch(restart ? '/api/llamacpp/server/restart' : '/api/llamacpp/server/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify(config ? { config } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      adopted?: boolean;
      status?: LlamaCppManagedStatus;
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, status: data.status, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, adopted: Boolean(data.adopted), status: data.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to start llama-server',
    };
  }
}

export async function stopLlamaCppServer(): Promise<{
  ok: boolean;
  status?: LlamaCppManagedStatus;
  error?: string;
}> {
  try {
    const res = await fetch('/api/llamacpp/server/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify({}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      status?: LlamaCppManagedStatus;
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, status: data.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to stop llama-server',
    };
  }
}

export async function scanLlamaCppCapabilities(params: {
  modelsDir?: string;
  modelPaths?: Record<string, string>;
}): Promise<{ ok: boolean; entries: LlamaCppScannedCapability[]; error?: string }> {
  try {
    const res = await fetch('/api/llamacpp/capabilities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...foundryAuthHeaders() },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      entries?: LlamaCppScannedCapability[];
      error?: string;
    };
    if (!res.ok || data.ok === false) {
      return { ok: false, entries: [], error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, entries: Array.isArray(data.entries) ? data.entries : [] };
  } catch (err) {
    return {
      ok: false,
      entries: [],
      error: err instanceof Error ? err.message : 'Failed to scan GGUF capabilities',
    };
  }
}
